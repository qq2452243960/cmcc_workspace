"""Suixin membership claim mixin."""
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


class SuixinMixin:
    def _suixin_public_catalogue(self):
        # The official unauthenticated rightsbaw page provides general offers, not account eligibility.
        params = {'businessType': _s().SUIXIN_BUSINESS_TYPE, 'channelId': '', 'from': ''}
        with self.session_factory() as session:
            session.headers.update({'Origin': _s().ORIGIN, 'Referer': _s().SUIXIN_PORTAL, 'Accept': 'application/json'})
            activities = self._request(session, 'POST', _s().SUIXIN_PUBLIC + 'getActIdsNoLogin', json=params)
            options = []
            for activity in activities or []:
                catalogue = self._request(session, 'POST', _s().SUIXIN_PUBLIC + 'geRightsListNoLogin',
                                          json={**params, 'actId': activity['actId']})
                for floor in (catalogue or {}).get('floorInfoList') or []:
                    group = str(activity.get('actName') or floor.get('floorName') or '')
                    for offer in floor.get('goodsList') or []:
                        if name := offer.get('goodsName'):
                            options.append({'name': str(name)[:120], 'detail': group[:80]})
            return options

    def suixin(self, login_id, product_key):
        return self._suixin_details(login_id, self._suixin_product(login_id, product_key))

    def _suixin_product(self, login_id, product_key):
        with self._connected(login_id) as session:
            products = self._products(session, include_source=True)
        product = next((row for row in products if row['key'] == product_key), None)
        if product is None:
            raise _s().MemberBenefitsError('当前账号没有返回此权益，请刷新列表。', 'MEMBER_OFFER_NOT_FOUND', 404)
        return product

    @staticmethod
    def _can_claim_suixin(option):
        order = option['_order']
        return (option['available'] and option['price'] in ('0', '0.0', '0.00')
                and order['accountType'] == 'MOBILE' and bool(option['_agreement'])
                and all(order[key] for key in ('actId', 'corGoodsId', 'goodsId', 'skuId'))
                # The official page requires additional checks for these products.
                and (order['goodsId'], order['skuId']) not in {
                    ('2021999800006571', 2384), ('9990400200000080042', 2365), ('9990400200000080043', 2666),
                })

    def _save_suixin_result(self, login_id, product_key, period, offer_id, remaining=None):
        records = {key: row for key, row in self.suixin_results.items() if row['period'] == period}
        key = login_id + '|' + product_key
        if offer_id:
            records[key] = {'period': period, 'offer_id': offer_id, 'remaining': remaining}
        else:
            records.pop(key, None)
        if self.claim_storage:
            self.claim_storage.save_activity_data(_s().SUIXIN_CLAIMS, records)
        self.suixin_results = records

    def suixin_prepare(self, login_id, product_key, offer_id):
        product = self._suixin_product(login_id, product_key)
        if not product['_public_catalogue'] or product['claim_status'] != 'available':
            raise _s().MemberBenefitsError('官方未确认本账号还有可领的随心系权益。', 'MEMBER_NOT_ELIGIBLE', 409)
        period = self._starbucks_period()
        with self._connected(login_id, rights_entry=_s().SUIXIN_PORTAL) as session:
            options = self._read_account_rights(session, _s().SUIXIN_BUSINESS_TYPE, None)
            offer = next((item for item in options if item['id'] == offer_id), None)
            if not offer or not self._can_claim_suixin(offer):
                raise _s().MemberBenefitsError('这项权益当前不支持在本地领取，请重新选择。', 'MEMBER_NOT_ELIGIBLE', 409)
            phone = session._credential_binding[1]['phone']
        with self.claim_lock:
            self._check_suixin_pending(login_id, product_key, period)
            previous = self.suixin_operations.get(login_id, {})
            if (previous.get('state') in ('sending', 'submitting', 'sending_verification_sms') or
                    previous.get('state') in ('verification', 'verification_sms') and previous['period'] == period):
                raise _s().MemberBenefitsError('请先完成当前账号的随心系领取。', 'MEMBER_CLAIM_BUSY', 409)
            if previous.get('sent_at', 0) + _s().STARBUCKS_SMS_COOLDOWN > time.monotonic():
                if (previous.get('state') == 'sent' and previous['product_key'] == product_key
                        and previous['offer'] == offer and previous['phone'] == phone and previous['period'] == period):
                    operation = previous
                else:
                    raise _s().MemberBenefitsError('验证码发送间隔为 60 秒，请稍后再试。', 'MEMBER_RATE_LIMIT', 429)
            else:
                operation = {'id': secrets.token_urlsafe(24), 'state': 'prepared', 'period': period,
                             'phone': phone, 'product_key': product_key, 'offer': offer, 'remaining': product['remaining']}
                self.suixin_operations[login_id] = operation
        return {'operation_id': operation['id'], 'name': offer['name'], 'agreement': offer['_agreement']}

    def _check_suixin_pending(self, login_id, product_key, period):
        record = self.suixin_results.get(login_id + '|' + product_key, {})
        if record.get('period') == period:
            raise _s().MemberBenefitsError('已有随心系领取提交，请刷新核对官方记录。', 'MEMBER_CLAIM_PENDING', 409)

    def suixin_sms(self, login_id, operation_id):
        snapshot = self.credentials(login_id)
        with self.claim_lock:
            operation = self.suixin_operations.get(login_id, {})
            if (operation.get('id') != operation_id or operation.get('period') != self._starbucks_period()
                    or operation.get('state') not in ('prepared', 'sent') or not snapshot
                    or snapshot['phone'] != operation['phone']):
                raise _s().MemberBenefitsError('请重新选择随心系权益并确认说明。', 'MEMBER_CLAIM_STALE', 409)
            self._check_suixin_pending(login_id, operation['product_key'], operation['period'])
            if operation.get('sent_at', 0) + _s().STARBUCKS_SMS_COOLDOWN > time.monotonic():
                return {'operation_id': operation_id, 'message': '请使用刚收到的随心系验证码。'}
            operation['state'] = 'sending'
        try:
            with self._connected(login_id, rights_entry=_s().SUIXIN_PORTAL) as session:
                bound = operation['offer']
                offer = next((item for item in self._read_account_rights(session, _s().SUIXIN_BUSINESS_TYPE, None)
                              if item['id'] == bound['id']), None)
                if (not offer or not self._can_claim_suixin(offer) or offer['_order'] != bound['_order']
                        or offer['_agreement'] != bound['_agreement']
                        or session._credential_binding[1]['phone'] != operation['phone']):
                    raise _s().MemberBenefitsError('领取资格或说明已更新，请重新选择权益。', 'MEMBER_CLAIM_STALE', 409)
                token = session.headers['innerToken']
                operation['sent_at'] = time.monotonic()
                try:
                    self._request(session, 'POST', _s().SUIXIN_PUBLIC + 'sms/sendSmsCode',
                                  headers=_s()._starbucks_signed_headers(token, nonce=f'{secrets.randbits(56)}&*'),
                                  json={key: offer['_order'][key] for key in ('businessType', 'goodsId', 'skuId')} | {
                                      'sceneType': 'COMMON_ORDER', 'token': token, 'frontOrderUrl': _s().SUIXIN_ENTRY,
                                      'channelId': '', 'from': '',
                                  })
                except _s().MemberBenefitsError as error:
                    if error.code == 'MEMBER_SESSION_EXPIRED':
                        self.cache.invalidate(session)
                    raise
                cookies = tuple(copy(cookie) for cookie in session.cookies.jar)
        except BaseException:
            with self.claim_lock:
                operation['state'] = 'failed'
            raise
        with self.claim_lock:
            operation.update(state='sent', token=token, cookies=cookies)
        return {'operation_id': operation_id, 'message': '验证码已发送，请填写随心系领取短信中的 4 位验证码。'}

    def suixin_verification_sms(self, login_id, operation_id):
        snapshot = self.credentials(login_id)
        with self.claim_lock:
            operation = self.suixin_operations.get(login_id, {})
            if (operation.get('id') != operation_id or operation.get('state') != 'verification_sms'
                    or operation['period'] != self._starbucks_period() or not snapshot
                    or operation['phone'] != snapshot['phone']):
                raise _s().MemberBenefitsError('本次随心系验证已失效，请重新选择权益。', 'MEMBER_CLAIM_STALE', 409)
            if 'verification_sms_at' in operation and time.monotonic() - operation['verification_sms_at'] < _s().STARBUCKS_SMS_COOLDOWN:
                raise _s().MemberBenefitsError('请等待 60 秒后再获取验证短信。', 'MEMBER_RATE_LIMIT', 429)
            self._check_suixin_pending(login_id, operation['product_key'], operation['period'])
            operation.update(state='sending_verification_sms', verification_sms_at=time.monotonic(), verification_sms_sent=False)
        token = operation['token']
        try:
            with self.session_factory() as session:
                session.headers.update({'User-Agent': APP_UA, 'Origin': _s().ORIGIN, 'Referer': _s().SUIXIN_PORTAL,
                                        'Accept': 'application/json', 'innerToken': token})
                for cookie in operation['cookies']:
                    session.cookies.jar.set_cookie(cookie)
                self._request(session, 'POST', _s().SUIXIN_VERIFICATION_SMS,
                              headers=_s()._starbucks_signed_headers(token, nonce=f'{secrets.randbits(56)}&*'),
                              json={'businessType': _s().SUIXIN_BUSINESS_TYPE, 'token': token,
                                    'frontOrderUrl': _s().SUIXIN_ENTRY, 'channelId': '', 'from': ''})
                operation.update(verification_sms_sent=True, cookies=tuple(copy(cookie) for cookie in session.cookies.jar))
        finally:
            with self.claim_lock:
                operation['state'] = 'verification_sms'
        return {'message': '官方已发送验证短信，请填写新收到的 6 位验证码。'}

    def suixin_claim(self, login_id, operation_id, sms_code, *, resume=False, verification_sms=False):
        digits = 6 if verification_sms else 4
        if not resume and not re.fullmatch(rf'[0-9]{{{digits}}}', sms_code):
            raise _s().MemberBenefitsError(f'请输入短信里的 {digits} 位验证码。', 'MEMBER_SMS_FORMAT', 400)
        expected_state = 'verification' if resume else 'verification_sms' if verification_sms else 'sent'
        snapshot = self.credentials(login_id)
        with self.claim_lock:
            operation = self.suixin_operations.get(login_id, {})
            if (operation.get('id') != operation_id or operation.get('state') != expected_state
                    or operation.get('period') != self._starbucks_period() or not snapshot
                    or operation['phone'] != snapshot['phone']):
                raise _s().MemberBenefitsError('当前随心系验证码会话不可继续，请重新选择权益。', 'MEMBER_CLAIM_STALE', 409)
            if verification_sms and not operation['verification_sms_sent']:
                raise _s().MemberBenefitsError('请先获取 6 位验证短信。', 'MEMBER_VERIFICATION', 409, verification_sms=True)
            period, product_key = operation['period'], operation['product_key']
            self._check_suixin_pending(login_id, product_key, period)
            operation['state'] = 'submitting'
        offer, token = operation['offer'], operation['token']
        posted = False
        state = expected_state
        claimed = False
        try:
            with self.session_factory() as session:
                session.headers.update({'User-Agent': APP_UA, 'Origin': _s().ORIGIN, 'Referer': _s().SUIXIN_PORTAL,
                                        'Accept': 'application/json', 'innerToken': token})
                for cookie in operation['cookies']:
                    session.cookies.jar.set_cookie(cookie)
                options = self._fetch_account_rights(session, _s().SUIXIN_BUSINESS_TYPE, None)
                latest = next((item for item in options if item['id'] == offer['id']), None)
                if latest and latest['claimed']:
                    claimed = True
                    state = 'claimed'
                else:
                    if (not latest or not self._can_claim_suixin(latest) or latest['_order'] != offer['_order']
                            or latest['_agreement'] != offer['_agreement']):
                        raise _s().MemberBenefitsError('领取资格或说明已更新，请重新选择权益。', 'MEMBER_CLAIM_STALE', 409)
                    if resume:
                        unique_id = operation['business_unique_id']
                        status = self._request(session, 'POST', _s().SUIXIN_PUBLIC + 'risk/statusSync',
                                               headers=_s()._starbucks_signed_headers(token, nonce=f'{secrets.randbits(56)}&*'),
                                               json={'businessUniqueId': unique_id, 'token': token,
                                                     'frontOrderUrl': _s().SUIXIN_ENTRY, 'channelId': '', 'from': ''})
                        if not isinstance(status, dict) or status.get('riskStatus') != 'PASS':
                            state = 'verification'
                            raise _s().MemberBenefitsError('官方尚未确认验证通过，请完成验证后再继续。', 'MEMBER_VERIFICATION', 409,
                                                      verification_url=operation['verification_url'], resume_available=True)
                        payload = {**operation['payload'], 'uniqueId': unique_id}
                    else:
                        payload = {key: value for key, value in offer['_order'].items() if key != 'accountType'} | {
                            'price': offer['price'], 'userId': '', 'smsCode': sms_code, 'token': token,
                            'frontOrderUrl': _s().SUIXIN_ENTRY, 'channelId': '', 'from': '', 'sellerId': '', 'sellerMobile': '',
                            'operDfp': next((cookie.value for cookie in session.cookies.jar
                                             if cookie.name == 'BSFIT_DEVICEID' and cookie.domain.lstrip('.') in
                                             ('dev.coc.10086.cn', 'coc.10086.cn', '10086.cn')), ''),
                        }
                    with self.claim_lock:
                        self._save_suixin_result(login_id, product_key, period, offer['id'], operation['remaining'])
                        posted = True
                        state = 'pending'
                    try:
                        self._request(session, 'POST', _s().SUIXIN_ORDER,
                                      headers=_s()._starbucks_signed_headers(token, nonce=f'{secrets.randbits(56)}&*'),
                                      json={'ciphertext': _s()._rights_ciphertext(payload)})
                    finally:
                        operation['cookies'] = tuple(copy(cookie) for cookie in session.cookies.jar)
                    state = 'submitted'
                    try:
                        options = self._fetch_account_rights(session, _s().SUIXIN_BUSINESS_TYPE, None)
                        claimed = any(item['id'] == offer['id'] and item['claimed'] for item in options)
                    except _s().MemberBenefitsError:
                        pass  # Preserve the accepted submission until a later status read confirms it.
                    if claimed:
                        state = 'claimed'
        except _s().MemberBenefitsError as error:
            if posted and error.verification_url and error.business_unique_id:
                state = 'verification'
                operation.update(payload=payload, business_unique_id=error.business_unique_id,
                                 verification_url=error.verification_url)
                error.resume_available = True
            elif posted and error.verification_sms:
                state = 'verification_sms'
                if not verification_sms:
                    operation['verification_sms_sent'] = False
            elif error.code == 'MEMBER_SMS_INVALID':
                state = 'verification_sms' if verification_sms else 'sent'
                error.verification_sms = verification_sms
            elif posted and error.code in ('MEMBER_CLAIM_REJECTED', 'MEMBER_RATE_LIMIT',
                                           'MEMBER_SESSION_EXPIRED', 'MEMBER_VERIFICATION'):
                state = 'failed'
            elif posted:
                state = 'pending'
                raise _s().MemberBenefitsError('领取回执未确认，请刷新核对官方记录。', 'MEMBER_CLAIM_PENDING', 409) from error
            elif error.code in ('MEMBER_SESSION_EXPIRED', 'MEMBER_CLAIM_STALE'):
                state = 'failed'
            elif state == 'verification':
                error.resume_available = True
                error.verification_url = operation['verification_url']
            elif state == 'verification_sms':
                error.verification_sms = True
            raise
        finally:
            with self.claim_lock:
                operation['state'] = state
                if state not in ('sent', 'verification', 'verification_sms'):
                    for key in ('token', 'cookies', 'payload', 'business_unique_id', 'verification_url'):
                        operation.pop(key, None)
                if posted and state not in ('pending', 'submitted', 'claimed'):
                    self._save_suixin_result(login_id, product_key, period, '')
        return {'state': state, 'claimed': claimed, 'status_label': '已领取' if claimed else '领取状态待核对',
                'claimed_products': [offer['name']] if claimed else [],
                'message': '官方已确认领取。' if claimed else '官方已受理，请刷新核对领取状态。'}

    def _suixin_details(self, login_id, product):
        public_catalogue = product.pop('_public_catalogue')
        status = product['claim_status']
        message = {
            'available': '已查到剩余领取次数。具体可选权益和领取提交尚未接通。',
            'claimed': '官方目录显示本期已领取。',
            'unknown': '官方目录未确认当前账号的剩余领取次数。',
        }[status]
        options = []
        catalogue_kind = ''
        can_claim = False
        with self.claim_lock:
            period = self._starbucks_period()
            pending = self.suixin_results.get(login_id + '|' + product['key'], {})
            operation = self.suixin_operations.get(login_id, {})
            verification = ({'operation_id': operation['id'], 'url': operation['verification_url'],
                             'name': operation['offer']['name']}
                            if operation.get('state') == 'verification' and operation['period'] == period
                            and operation['product_key'] == product['key'] else None)
            if (operation.get('state') in ('verification_sms', 'sending_verification_sms')
                    and operation['period'] == period and operation['product_key'] == product['key']):
                verification = {'operation_id': operation['id'], 'name': operation['offer']['name'],
                                'sms': True, 'sms_sent': operation['verification_sms_sent']}
        if status in ('available', 'claimed') and public_catalogue:
            try:
                options = self._account_rights(login_id, _s().SUIXIN_BUSINESS_TYPE, entry=_s().SUIXIN_PORTAL)
                catalogue_kind = 'account'
                for option in options:
                    option['can_claim'] = self._can_claim_suixin(option)
                    del option['_order'], option['_agreement']
                can_claim = status == 'available' and any(option['can_claim'] for option in options)
                message = ('请选择一项权益领取。' if can_claim else
                           '官方显示本期已领取。' if status == 'claimed' else '当前商品暂不支持在工具台领取。')
            except _s().MemberBenefitsError as error:
                message = str(error)
                if status == 'available' and error.code in ('MEMBER_SESSION_EXPIRED', 'MEMBER_UPSTREAM', 'MEMBER_FORMAT'):
                    try:
                        options = self._suixin_public_catalogue()
                    except _s().MemberBenefitsError:
                        pass
                    if options:
                        catalogue_kind = 'public'
                        message = '以下为公开目录，本账号的领取资格尚待确认。'
        if pending.get('period') == period:
            confirmed = any(option.get('id') == pending['offer_id'] and option['claimed'] for option in options)
            remaining = product['remaining']
            if status == 'claimed' or (confirmed and remaining is not None and pending.get('remaining') is not None
                                       and remaining < pending['remaining']):
                with self.claim_lock:
                    if self.suixin_results.get(login_id + '|' + product['key']) is pending:
                        self._save_suixin_result(login_id, product['key'], period, '')
            elif confirmed and pending.get('remaining') == 1:
                product.update(claim_status='claimed', claim_label='已领取', remaining=0)
                can_claim, message, status = False, '', 'claimed'
            else:
                product.update(claim_status='pending', claim_label='领取状态待核对')
                can_claim, message = False, '已有随心系领取提交，请刷新核对官方记录。'
        if status == 'available' and verification:
            product['verification'] = verification
            can_claim, message = False, ''
        return {**product, 'options': options, 'catalogue_kind': catalogue_kind,
                'can_claim': can_claim, 'message': message}

    def _check_sku(self, session, activity_id, sku_id, *, recover=True, **params):
        data = self._read(session, _s().ELIGIBILITY, recover=recover, activityId=activity_id, skuId=sku_id, **params)
        row = next((item for item in data if isinstance(item, dict) and _s()._public_id(item.get('skuId')) == sku_id),
                   None) if isinstance(data, list) else None
        if (row is None and isinstance(data, list) and len(data) == 1
                and isinstance(data[0], dict) and data[0].get('skuId') is None):
            row = data[0]
        if row is None or row.get('skuResultCode') is None:
            raise _s().MemberBenefitsError('官方未确认领取资格。', 'MEMBER_FORMAT')
        eligible = str(row['skuResultCode']) == '0'
        message = '资格核对通过，请在官方页面完成确认。' if eligible else str(
            row.get('skuResultMsg') or '官方未允许领取。')[:160]
        return {'eligible': eligible, 'message': message}


