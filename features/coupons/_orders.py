"""Coupon recharge order status, cancellation, and payment mixin."""
from copy import deepcopy
import hashlib
import logging
import re
from threading import RLock
from urllib.parse import urlsplit

from features.coupons.alipay import CouponAlipayError
from features.coupons.native_captcha import RechargeCaptchaError
from ._common import CouponError, CouponUseError, _json, _money


def _u():
    from . import use
    return use


class CouponOrdersMixin:
    def _payment_order(self, login_id, order_id):
        self._expire_pending()
        with self.lock:
            record = next((deepcopy(row) for row in self.data.values()
                           if row.get('login_id') == login_id and row.get('order_id') == order_id), None)
        if record is None or record['state'] not in ('payment_required', 'closed'):
            raise CouponUseError('未找到此账号的待支付订单，请刷新卡券列表。', 'ORDER_NOT_FOUND', 404)
        return record

    def _record_payment(self, login_id, order_id, official_result):
        with self.lock:
            updated = deepcopy(self.data)
            for row in updated.values():
                if row.get('order_id') != order_id or row.get('login_id') != login_id or row['state'] != 'payment_required':
                    continue
                if official_result.get('payable') is True:
                    row.pop('payment_status', None)
                else:
                    row.pop('payment', None)
                    self.payment_challenges.pop((login_id, order_id), None)
                    if official_result['state'] == 'closed':
                        row.pop('payment_status', None)
                        row.update(state='closed', result=official_result, closed_at=_u().time.time(),
                                   closed_reason='provider_closed')
                    else:
                        row['payment_status'] = official_result
                self._save(updated)
                return

    def _prune_locked_orders_locked(self, now):
        for item_key, entry in list(self.locked_orders.items()):
            if entry['expires'] <= now:
                self.locked_orders.pop(item_key, None)

    def _order_lock(self, login_id, order_id):
        key = login_id, order_id
        with self.lock:
            self._prune_locked_orders_locked(_u().time.monotonic())
            known = any(row.get('login_id') == login_id and row.get('order_id') == order_id
                        and row['state'] in ('payment_required', 'closed') for row in self.data.values())
            if not known and key not in self.locked_orders:
                raise CouponUseError('未找到此账号的待支付订单，请刷新卡券列表。', 'ORDER_NOT_FOUND', 404)
            return self.payment_locks.setdefault(key, RLock())

    def order_status(self, login_id, order_id):
        if not isinstance(login_id, str) or not login_id or not isinstance(order_id, str) or not 1 <= len(order_id) <= 128:
            raise CouponUseError('请选择待核对的充值订单。', 'INVALID_ORDER', 400)
        order_lock = self._order_lock(login_id, order_id)
        with order_lock:
            record = self._payment_order(login_id, order_id)
            snapshot = self.payment_credentials(login_id)
            if snapshot is None:
                raise CouponUseError('账号已退出，请重新添加账号。', 'APP_LOGIN_REQUIRED', 401)
            expected_amount = record.get('chose_amount') or record.get('charge_amount')
            summary = _u().CouponCashierH5(lambda: {**snapshot, 'id': login_id},
                                      credential_cache=self.credential_cache).inspect_order(
                                          order_id, expected_amount=expected_amount)
            description = re.sub(r'1[3-9]\d{9}', lambda m: m[0][:3]+'****'+m[0][-4:], summary['status_description'])[:100]
            result = {'state': 'closed' if summary['closed'] else 'order_status',
                      'payable': summary['payable'], 'message': '官方订单状态：'+description+'。'}
            if result['state'] == 'closed' or not result['payable'] or record.get('payment_status'):
                self._record_payment(login_id, order_id, result)
            return result

    def _expected_coupon_ids(self, login_id, coupon_id, record, snapshot):
        def collect(source):
            if not isinstance(source, dict):
                return []
            return [
                str(value).strip()
                for field in ('pCardNo', 'pcardNo', 'pcardId', 'pCardId')
                for value in (source.get(field),)
                if isinstance(value, (str, int)) and not isinstance(value, bool) and str(value).strip()
            ]

        found = collect(record)
        with self.lock:
            for operation in reversed(list(self.operations.values())):
                if operation.login_id == login_id and operation.coupon_id == coupon_id:
                    found.extend(collect(getattr(operation, 'row', None)))
            active_op = next(
                (item for item in reversed(list(self.operations.values()))
                 if item.login_id == login_id and item.context is not None and item.result is None),
                None,
            )
        queried_wallet = False
        if (not found and isinstance(snapshot, dict)
                and re.fullmatch(r'1[3-9]\d{9}', str(snapshot.get('phone', '')))
                and isinstance(snapshot.get('cookie'), str) and 'JSESSIONID=' in snapshot['cookie']):
            def capture(items, raw_items, *_):
                for item, raw in zip(items, raw_items):
                    if item.get('id') == coupon_id:
                        found.extend(collect(raw))

            client = _u().CouponClient(
                lambda: self.credentials(login_id),
                entry=self.wallet_entry,
                credential_cache=self.credential_cache,
                app_session_recover=(lambda snap: self.app_session_recover(login_id, snap)) if self.app_session_recover else None,
            )
            if active_op is not None:
                with active_op.lock:
                    if active_op.context is not None and active_op.result is None and _u().time.monotonic() < active_op.expires:
                        queried_wallet = True
                        try:
                            client.query(
                                state='available',
                                wallet_session=(active_op.client, active_op.user, active_op.current),
                                observe=capture,
                            )
                        except CouponError as error:
                            logging.getLogger(__name__).warning('coupon_locked_id_lookup_failed %s', _json({'code': error.code}))
            if not queried_wallet:
                queried_wallet = True
                try:
                    client.query(state='available', observe=capture)
                except CouponError as error:
                    logging.getLogger(__name__).warning('coupon_locked_id_lookup_failed %s', _json({'code': error.code}))
        return tuple(dict.fromkeys(found)), queried_wallet

    def inspect_locked_coupon(self, login_id, coupon_id):
        if not isinstance(login_id, str) or not login_id or not isinstance(coupon_id, str) or not re.fullmatch(r'[0-9a-f]{24}', coupon_id):
            raise CouponUseError('请选择账号及已锁定的话费券。', 'INVALID_SELECTION', 400)
        self._expire_pending()
        key = hashlib.sha256(_json([login_id, coupon_id]).encode()).hexdigest()
        with self.lock:
            record = deepcopy(self.data.get(key))
            if record and record['state'] == 'payment_required':
                return {'state': 'payment_required', 'order': {'order_id': record['order_id'],
                        'coupon_name': record.get('coupon_name', ''), 'amount': record.get('charge_amount'),
                        'status_message': (record.get('payment_status') or {}).get('message')}}
            hint = (record or {}).get('order_id') or next(
                (row.get('order_id') for row in reversed(list(self.data.values()))
                 if row.get('login_id') == login_id and row.get('coupon_id') == coupon_id and row.get('order_id')), '')
        snapshot = self.credentials(login_id)
        if hint:
            expected_coupon_ids = ()
        else:
            expected_coupon_ids, queried_wallet = self._expected_coupon_ids(login_id, coupon_id, record, snapshot)
            if queried_wallet:
                latest = self.credentials(login_id)
                if isinstance(latest, dict):
                    snapshot = latest
        order = _u().CouponCashierH5(lambda: snapshot, credential_cache=self.credential_cache).inspect_locked_order(
            order_id=hint, expected_coupon_ids=expected_coupon_ids,
        )
        if order is None:
            return {'state': 'locked_status', 'cancellable': False,
                    'message': '最近 48 小时充值订单中未找到关联记录。未付款且未取消的订单可能占用原券最长 48 小时；若刚取消或超时未付，请等待官方自动退回。'}
        masked = snapshot['phone'][:3]+'****'+snapshot['phone'][-4:]
        description = re.sub(r'1[3-9]\d{9}', masked, order['status_description'])[:100]
        can_cancel = bool(
            order.get('cancellable', False)
            and (order.get('coupon_linked', False) or order.get('matched_local', False))
        )
        if can_cancel:
            with self.lock:
                self.locked_orders[(login_id, order['order_id'])] = {
                    'expires': _u().time.monotonic() + 600,
                    'amount': order.get('amount'),
                }
            message = '官方订单当前仍为“'+description+'”，正在占用此话费券。本地 30 分钟付款窗口已结束时不可延长或重新获取支付链接；如需释放原券，可点击下方“取消订单”。'
        elif order.get('closed'):
            if order.get('status') == '24':
                message = '官方订单状态：'+description+'。此订单因超过 30 分钟未付款由系统自动撤销（非有效期内手动取消），中国移动卡券中心不会即时解锁，需等待官方后台对账自动退回（最长 48 小时），本地无法强制解除服务端锁定。'
            else:
                message = '官方订单状态：'+description+'。该订单已关闭，无需重复取消；若原券尚未同步解锁，中国移动后台最长在 48 小时内自动退回。'
        else:
            message = '官方订单状态：'+description+'。当前不可取消或未确认与本券关联，请以官方订单处理结果为准。'
        return {'state': 'locked_status', 'order_id': order['order_id'], 'amount': order['amount'],
                'credit_amount': order['credit_amount'], 'created_at_text': order['created_at_text'],
                'status_description': description, 'cancellable': can_cancel, 'message': message}

    def cancel_order(self, login_id, order_id):
        if not isinstance(login_id, str) or not login_id or not isinstance(order_id, str) or not 1 <= len(order_id) <= 128:
            raise CouponUseError('请选择待取消的充值订单。', 'INVALID_ORDER', 400)
        key = login_id, order_id
        try:
            order_lock = self._order_lock(login_id, order_id)
        except CouponUseError:
            raise CouponUseError('未找到此账号可取消的充值订单，请先刷新或核对原订单。', 'ORDER_NOT_FOUND', 404)
        with order_lock:
            self._expire_pending()
            with self.lock:
                self._prune_locked_orders_locked(_u().time.monotonic())
                record = next((deepcopy(row) for row in self.data.values()
                               if row.get('login_id') == login_id and row.get('order_id') == order_id), None)
                locked_entry = self.locked_orders.get(key)
                locked_allowed = locked_entry is not None
            if (record is None or record['state'] not in ('payment_required', 'closed')) and not locked_allowed:
                raise CouponUseError('未找到此账号可取消的充值订单，请先刷新或核对原订单。', 'ORDER_NOT_FOUND', 404)
            snapshot = self.payment_credentials(login_id)
            if snapshot is None:
                raise CouponUseError('账号已退出，请重新添加账号。', 'APP_LOGIN_REQUIRED', 401)
            expected_amount = ((record.get('chose_amount') or record.get('charge_amount')) if record else
                               locked_entry.get('amount'))
            summary = _u().CouponCashierH5(lambda: {**snapshot, 'id': login_id},
                                      credential_cache=self.credential_cache).cancel_order(
                                          order_id, expected_amount=expected_amount)
            description = re.sub(r'1[3-9]\d{9}', lambda m: m[0][:3]+'****'+m[0][-4:], summary['status_description'])[:100]
            cancelled = not summary.get('already_closed')
            message = ('订单已取消（官方状态：'+description+'），已移出待支付列表；若卡券尚未即时恢复，官方系统最长在 48 小时内自动退回。'
                       if cancelled else
                       '官方订单已关闭（'+description+'），无需重复取消；若原券仍显示锁定，官方系统最长在 48 小时内自动退回。')
            result = {'state': 'closed', 'cancelled': cancelled, 'order_id': order_id, 'message': message}
            with self.lock:
                self.locked_orders.pop(key, None)
                self.payment_challenges.pop(key, None)
                updated = deepcopy(self.data)
                changed = False
                for row in updated.values():
                    if row.get('login_id') == login_id and row.get('order_id') == order_id and row['state'] == 'payment_required':
                        row.pop('payment', None)
                        row.pop('payment_status', None)
                        row.update(state='closed', result=result, closed_at=_u().time.time(),
                                   closed_reason='order_cancelled' if cancelled else 'provider_closed')
                        changed = True
                if changed:
                    self._save(updated)
            return result

    def payment(self, login_id, order_id, *, refresh=False, captcha_token=''):
        if (not isinstance(login_id, str) or not isinstance(order_id, str) or not isinstance(refresh, bool)
                or not isinstance(captcha_token, str) or len(captcha_token) > 4096):
            raise CouponUseError('请选择本机已生成的待支付订单。', 'INVALID_ORDER', 400)
        key = login_id, order_id
        order_lock = self._order_lock(login_id, order_id)
        with order_lock:
            with self.lock:
                self.payment_running.add(key)
            try:
                return self._payment(login_id, order_id, refresh=refresh, captcha_token=captcha_token)
            finally:
                with self.lock:
                    self.payment_running.discard(key)

    def _auto_payment_token(self, login_id, challenge):
        if self.recharge_captcha is None or challenge.get('auto_attempted'):
            return ''
        challenge['auto_attempted'] = True
        try:
            return self.recharge_captcha.solve_payment(login_id=login_id, **challenge['config'])
        except RechargeCaptchaError as error:
            challenge['auto_error'] = str(error)
            logging.getLogger(__name__).warning('coupon_payment_auto_captcha_failed %s', _json({'code':error.code}))
            return ''

    def _payment(self, login_id, order_id, *, refresh, captcha_token=''):
        record = self._payment_order(login_id, order_id)
        if record['state'] == 'closed':
            return deepcopy(record['result'])
        if record.get('payment_status'):
            return deepcopy(record['payment_status'])
        with self.lock:
            challenge = self.payment_challenges.get((login_id, order_id))
        if challenge is not None:
            snapshot = self.payment_credentials(login_id)
            if snapshot is None:
                raise CouponUseError('账号已退出，请重新添加账号。', 'APP_LOGIN_REQUIRED', 401)
            quote_phone = challenge['quote'].get('phone')
            if quote_phone and snapshot.get('phone') and quote_phone != snapshot['phone']:
                with self.lock:
                    self.payment_challenges.pop((login_id, order_id), None)
                challenge = None
        if not captcha_token and challenge is not None and _u().time.monotonic() < challenge['expires']:
            captcha_token = self._auto_payment_token(login_id, challenge)
            if not captcha_token:
                message = challenge.get('auto_error') or '请完成支付阶段的滑块验证。'
                return {'state': 'verification_required', 'verification': 'captcha',
                        'challenge': challenge['config'], 'message': message}
        with self.lock:
            if captcha_token:
                if challenge is None or _u().time.monotonic() >= challenge['expires']:
                    raise CouponUseError('支付验证已失效，请重新获取新的滑块。', 'PAYMENT_CAPTCHA_EXPIRED', 409)
                self.payment_challenges.pop((login_id, order_id))
        saved_payment = record.get('payment')
        credit_fields = {'credit_amount': record['credit_amount']} if record.get('credit_amount') is not None else {}
        if saved_payment and not refresh:
            url = urlsplit(saved_payment.get('payment_url', ''))
            if (url.scheme == 'https' and url.hostname
                    and (url.hostname == 'alipay.com' or url.hostname.endswith('.alipay.com'))):
                return {**saved_payment, **credit_fields}
        client = _u().CouponAlipay(lambda: self.payment_credentials(login_id))
        try:
            # Old records did not save the charge amount. Read the official
            # quote for this bound order rather than infer it from the coupon.
            expected = (_money(record['charge_amount'])*100 if record.get('charge_amount') is not None
                        else _money(challenge['quote']['amount'] if captcha_token
                                    else client.query_order(order_id)['amount']))
            sock = _u().socket
            with sock.socket(sock.AF_INET, sock.SOCK_DGRAM) as route:
                route.connect(('pay.shop.10086.cn', 443))
                local_ip = route.getsockname()[0]
            options = {'verify_key': captcha_token, 'verified_quote': challenge['quote']} if captcha_token else {}
            payment = client.get_payment(order_id, expected_amount=str(expected), ip_address=local_ip, **options)
        except OSError as error:
            raise CouponUseError('无法取得本机网络地址，请检查网络后重新获取支付链接。', 'PAYMENT_NETWORK') from error
        except CouponAlipayError as error:
            if error.code == 'ALIPAY_VERIFICATION_REQUIRED':
                with self.lock:
                    self.payment_challenges[(login_id, order_id)] = {
                        'config': error.challenge, 'quote': error.quote, 'expires': _u().time.monotonic()+600,
                        'auto_attempted': bool(captcha_token)}
                if self.recharge_captcha is not None and not captcha_token:
                    return self._payment(login_id, order_id, refresh=refresh)
                return {'state': 'verification_required', 'verification': 'captcha',
                        'challenge': error.challenge, 'message': str(error)}
            if not getattr(error, 'safe', {}).get('closed'):
                raise
            result = {'state': 'closed', 'message': '此订单已超时关闭，请刷新卡券后重新生成订单。'}
            self._record_payment(login_id, order_id, result)
            return result
        if payment.get('payment_type') != 'alipay_web':
            raise CouponUseError('该订单返回的支付宝通道暂不支持直接打开，请在 APP 继续支付。', 'PAYMENT_ROUTE_UNSUPPORTED', 409)
        result = {'state': 'payment_required', 'order_id': order_id,
                'amount': format(expected/100, '.2f'), 'account_masked': payment['account_masked'],
                'payment_type': payment['payment_type'], 'payment_url': payment['payment_url'], **credit_fields}
        with self.lock:
            self.payment_challenges.pop((login_id, order_id), None)
            updated = deepcopy(self.data)
            for row in updated.values():
                if (row.get('order_id') == order_id and row.get('login_id') == login_id
                        and row['state'] == 'payment_required' and not row.get('payment_status')):
                    row.update(payment=result, charge_amount=result['amount'])
            self._save(updated)
        return result

