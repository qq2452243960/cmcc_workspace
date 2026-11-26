"""Starbucks membership coupon claim mixin."""
from copy import copy
import re
from recharge.cmcc import APP_UA
from datetime import datetime, timedelta, timezone
import json
import secrets
import time
from urllib.parse import parse_qsl, urlsplit

from features.member_benefits.protocol import CampusProtocolError
from workspace.accounts.login import AppLoginError
from workspace.http_transport import RequestException

def _s():
    from . import service
    return service


class StarbucksMixin:
    def _starbucks_ticket(self, snapshot):
        try:
            flow = self.app_factory(snapshot)
            _, result, _ = flow.call(_s().APP_TOKEN_PATH, {
                'sourceId': _s().STARBUCKS_SOURCE_ID, 'url': _s().STARBUCKS_COUPONS, 'cellNum': snapshot['phone'],
            })
        except AppLoginError as error:
            raise _s().MemberBenefitsError('无法连接 APP 权益认证，请稍后再试。', 'MEMBER_APP_TICKET_FAILED') from error
        if str(result.get('retCode')) in ('410000', '420000', '400007', '400009'):
            raise _s().MemberBenefitsError('APP 登录需要恢复，请在账号管理重新登录。', 'MEMBER_LOGIN_REQUIRED', 401)
        if str(result.get('retCode')) != '000000':
            raise _s().MemberBenefitsError('官方未签发星巴克活动凭证。', 'MEMBER_APP_TICKET_FAILED', 409)
        body = result.get('rspBody')
        if isinstance(body, str):
            try:
                body = json.loads(body)
            except ValueError as error:
                raise _s().MemberBenefitsError('官方活动凭证格式无法识别。', 'MEMBER_FORMAT') from error
        ticket = body.get('token') if isinstance(body, dict) else None
        if not isinstance(ticket, str) or not ticket:
            raise _s().MemberBenefitsError('官方未签发星巴克活动凭证。', 'MEMBER_APP_TICKET_FAILED', 409)
        return ticket, flow.cookie

    def _starbucks_coupon(self, options):
        return next((option for option in options if re.fullmatch(r'星巴克\s*24\s*元会员礼包', option['name'])), None)

    def _starbucks_status(self, login_id):
        try:
            official = self._starbucks_coupon(self._account_rights(
                login_id, _s().STARBUCKS_COUPON_BUSINESS_TYPE, entry=_s().STARBUCKS_COUPONS, rule_chain=_s().STARBUCKS_COUPON_RULE))
        except _s().MemberBenefitsError as error:
            return {'claimed': None, 'status_label': str(error)}
        if official is None or official['claimed'] is None:
            return {'claimed': None, 'status_label': _s().STARBUCKS_STATUS_LABELS[None]}
        claimed = official['claimed']
        result = self.claim_results.get(login_id, {})
        pending = not claimed and result.get('period') == self._starbucks_period()
        return {
            'claimed': claimed, 'status_label': _s().STARBUCKS_STATUS_LABELS[claimed],
            'claimed_products': [official['name']] if claimed else [],
            'price': official['price'], 'remaining': official['remaining'],
            'available': official['available'] and not pending,
            'can_claim': self._can_claim_starbucks(official) and not pending,
            'submitted': pending and result['state'] == 'submitted',
            'status_message': '本月已有领取提交记录，请刷新查看官方状态。' if pending else '',
        }

    def _can_claim_starbucks(self, offer):
        return bool(offer and offer['available'] and offer['price'] in ('0', '0.0', '0.00')
                    and offer['_order']['accountType'] == 'MOBILE'
                    and all(offer['_order'][key] for key in ('goodsId', 'skuId', 'corGoodsId')))

    def _starbucks_period(self):
        return datetime.now(timezone(timedelta(hours=8))).strftime('%Y-%m')

    def _remember_starbucks_result(self, login_id, period, state):
        results = {key: value for key, value in self.claim_results.items() if value['period'] == period}
        if state:
            results[login_id] = {'period': period, 'state': state}
        else:
            results.pop(login_id, None)
        if self.claim_storage:
            self.claim_storage.save_activity_data(_s().STARBUCKS_CLAIMS, results)
        self.claim_results = results

    def starbucks_sms(self, login_id):
        period = self._starbucks_period()
        with self.claim_lock:
            previous = self.claims.get(login_id, {})
            if previous.get('state') in ('sending', 'submitting'):
                raise _s().MemberBenefitsError('当前账号已有一笔领取操作正在处理。', 'MEMBER_CLAIM_BUSY', 409)
            result = self.claim_results.get(login_id, {})
            if result.get('period') == period:
                raise _s().MemberBenefitsError('本月已有领取提交记录，请查看官方领取状态。', 'MEMBER_CLAIM_PENDING', 409)
            if 'sent_at' in previous and previous['sent_at'] + _s().STARBUCKS_SMS_COOLDOWN > time.monotonic():
                if previous.get('state') == 'sent':
                    return {'operation_id': previous['id'], 'message': '请使用刚收到的领取验证码。'}
                if previous.get('state') == 'sms_rejected':
                    raise _s().MemberBenefitsError(previous['message'], previous['error_code'], 409)
                raise _s().MemberBenefitsError('本次验证码发送结果待核对，请稍后再试。', 'MEMBER_CLAIM_BUSY', 409)
            operation = {'id': secrets.token_urlsafe(24), 'state': 'sending', 'period': period}
            self.claims[login_id] = operation

        try:
            with self._connected(login_id, rights_entry=_s().STARBUCKS_COUPONS, starbucks_claim=True) as session:
                try:
                    offer = self._starbucks_coupon(self._read_account_rights(
                        session, _s().STARBUCKS_COUPON_BUSINESS_TYPE, _s().STARBUCKS_COUPON_RULE))
                except _s().MemberBenefitsError as error:
                    if error.code != 'MEMBER_SESSION_EXPIRED':
                        raise
                    self.cache.invalidate(session)
                    raise _s().MemberBenefitsError('星巴克领取会话恢复未通过，本次未发送验证码。',
                                              'MEMBER_STARBUCKS_SESSION_EXPIRED', 409) from error
                if not self._can_claim_starbucks(offer):
                    raise _s().MemberBenefitsError('官方未确认当前账号可免费领取此礼包。', 'MEMBER_NOT_ELIGIBLE', 409)
                order = offer['_order']
                token = session.headers['innerToken']
                operation['sent_at'] = time.monotonic()
                try:
                    self._request(session, 'POST', _s().SUIXIN_PUBLIC + 'sms/sendSmsCode',
                                  headers=_s()._starbucks_signed_headers(token),
                                  json={'businessType': order['businessType'], 'sceneType': 'COMMON_ORDER',
                                        'goodsId': order['goodsId'], 'skuId': order['skuId'],
                                        'goodsName': order['goodsName'], 'token': token,
                                        'frontOrderUrl': _s().STARBUCKS_COUPONS, 'channelId': '', 'from': ''})
                except _s().MemberBenefitsError as error:
                    if error.code != 'MEMBER_SESSION_EXPIRED':
                        raise
                    self.cache.invalidate(session)
                    raise _s().MemberBenefitsError('官方发码时拒绝了星巴克领取会话。请稍后重新获取验证码。',
                                              'MEMBER_STARBUCKS_SMS_SESSION_EXPIRED', 409) from error
                cookies = tuple(copy(cookie) for cookie in session.cookies.jar)
                snapshot = session._credential_binding[1]
        except _s().MemberBenefitsError as error:
            with self.claim_lock:
                if error.code in ('MEMBER_SMS_BAD_REQUEST', 'MEMBER_STARBUCKS_SMS_SESSION_EXPIRED'):
                    operation.update(state='sms_rejected', message=str(error), error_code=error.code)
                else:
                    operation['state'] = 'sms_unconfirmed'
            raise

        with self.claim_lock:
            operation.update(state='sent', order=order, token=token, cookies=cookies, phone=snapshot['phone'])
        return {'operation_id': operation['id'], 'message': '验证码已发送，请填写短信中的领取验证码。'}

    def starbucks_claim(self, login_id, operation_id, sms_code):
        if not re.fullmatch(r'(?:[0-9]{4}|[0-9]{6})', sms_code or ''):
            raise _s().MemberBenefitsError('请输入短信里的 4 位或 6 位验证码。', 'MEMBER_SMS_FORMAT', 400)
        snapshot = self.credentials(login_id)
        with self.claim_lock:
            operation = self.claims.get(login_id, {})
            if (operation.get('id') != operation_id or operation.get('state') != 'sent'
                    or operation.get('period') != self._starbucks_period()
                    or not snapshot or snapshot['phone'] != operation['phone']):
                raise _s().MemberBenefitsError('当前领取验证不可继续，请重新核对资格。', 'MEMBER_CLAIM_STALE', 409)
            self._remember_starbucks_result(login_id, operation['period'], 'pending')
            operation['state'] = 'submitting'
            token, cookies = operation.pop('token'), operation.pop('cookies')
            order = operation['order']

        state = 'pending'
        claimed = None
        try:
            payload = {'actName': None, **order, 'userId': '', 'smsCode': sms_code, 'token': token,
                       'frontOrderUrl': _s().STARBUCKS_COUPONS, 'sellerId': '', 'sellerMobile': '',
                       'operDfp': '', 'channelId': '', 'from': ''}
            with self.session_factory() as session:
                session.headers.update({'User-Agent': APP_UA, 'Origin': _s().ORIGIN, 'Referer': _s().STARBUCKS_COUPONS,
                                        'Accept': 'application/json', 'innerToken': token})
                for cookie in cookies:
                    session.cookies.jar.set_cookie(cookie)
                self._request(session, 'POST', _s().SUIXIN_PUBLIC + 'orderRightsWithSmsByEncrypt',
                              headers=_s()._starbucks_signed_headers(token),
                              json={'ciphertext': _s()._rights_ciphertext(payload)})
                state = 'submitted'
                try:
                    offer = self._starbucks_coupon(self._fetch_account_rights(
                        session, _s().STARBUCKS_COUPON_BUSINESS_TYPE, _s().STARBUCKS_COUPON_RULE))
                    if offer and all(
                            offer['_order'][key] == order[key] for key in ('goodsId', 'skuId', 'actId')):
                        claimed = offer['claimed']
                        if claimed:
                            state = 'claimed'
                except _s().MemberBenefitsError:
                    pass  # The order was accepted. Its final status can be queried in the dialog.
        except _s().MemberBenefitsError as error:
            if error.code in ('MEMBER_CLAIM_REJECTED', 'MEMBER_VERIFICATION', 'MEMBER_RATE_LIMIT', 'MEMBER_SESSION_EXPIRED'):
                state = ''
                raise
            raise _s().MemberBenefitsError('未收到官方领取结果，请刷新查看官方状态。', 'MEMBER_CLAIM_PENDING', 409) from error
        finally:
            with self.claim_lock:
                operation['state'] = state
                self._remember_starbucks_result(login_id, operation['period'], state)
                observed = self.availability.get(login_id)
                if state and observed and observed['period'] == operation['period']:
                    self._save_availability({**self.availability, login_id: {**observed, 'starbucks': 0}})

        label = _s().STARBUCKS_STATUS_LABELS[claimed]
        return {'state': state, 'claimed': claimed, 'status_label': label,
                'claimed_products': [order['goodsName']] if claimed else [],
                'message': ('官方已确认领取成功。' if claimed else f'官方已受理。{label}，请稍后刷新。')}


