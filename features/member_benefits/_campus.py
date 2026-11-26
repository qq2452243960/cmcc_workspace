"""Campus and Platinum zero-cost gift-bag claim mixin."""
from copy import copy
import re
from features.member_benefits.protocol import CampusRiskProtocol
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


class CampusMixin:
    def _campus_benefit(self, session, member_id, *, recover=True):
        members = _s()._list_members(self._catalog(session, recover=recover), include_source=True)
        return next((benefit for member in members if member['id'] == member_id
                     for benefit in member['benefits'] if benefit.get('claim_flow') == 'campus'), None)

    def _campus_product(self, session, member_id, sku_id, *, recover=True, check_completed=False):
        benefit = self._campus_benefit(session, member_id, recover=recover)
        if check_completed and benefit and sku_id in benefit['_source']['ordered_ids']:
            return None, '', '', None
        if (not benefit or benefit['_source']['status'] != '1' or not benefit['remaining']
                or sku_id in benefit['_source']['ordered_ids']):
            raise _s().MemberBenefitsError('当前会员没有可领取的福袋次数。', 'MEMBER_NOT_ELIGIBLE', 409)
        selection = self._benefit_offers(session, benefit, member_id, recover=recover, include_rule=True)
        if not any(offer['id'] == sku_id and offer.get('can_claim') for offer in selection['offers']):
            raise _s().MemberBenefitsError('请选择此会员可免费领取的福袋商品。', 'MEMBER_OFFER_NOT_FOUND', 404)
        activity_id = benefit['_source']['activity_id']
        mutex = self._read(session, '/coc3/coc3-market-activity/api/activity/checkActivityMutex',
                           recover=recover, activityId=activity_id, memberId=member_id)
        if not isinstance(mutex, dict) or str(mutex.get('status')) != '0':
            message = mutex.get('mutexRemind') if isinstance(mutex, dict) else None
            raise _s().MemberBenefitsError(str(message or '官方要求确认活动限制，本次未进入领取验证。'),
                                      'MEMBER_VERIFICATION', 409)
        result = self._check_sku(session, activity_id, sku_id, recover=recover, memberId=member_id)
        if not result['eligible']:
            raise _s().MemberBenefitsError(result['message'], 'MEMBER_NOT_ELIGIBLE', 409)
        detail = self._read(session, _s().PRODUCT_DETAIL, recover=recover, id=sku_id, isNeedDesc='false')
        if (not isinstance(detail, dict) or _s()._public_id(detail.get('id')) != sku_id
                or _s()._count(detail.get('price')) != 0 or str(detail.get('paytype')) != '1'
                or detail.get('newSku') or detail.get('accountType') not in (None, '', 0, '0', 17, '17')):
            raise _s().MemberBenefitsError('该商品需要额外订购或绑定验证，本次未发送验证码。', 'MEMBER_VERIFICATION', 409)
        binding = ''
        if str(detail.get('accountType')) == '17':
            account = self._read(session, '/coc3/coc3-market/arrange/queryPhoneBindInfo', recover=recover, id=sku_id)
            if not isinstance(account, dict) or not (account.get('nickname') or account.get('sensiveMobile')):
                raise _s().MemberBenefitsError('官方未确认该商品的到账账号。', 'MEMBER_VERIFICATION', 409)
            binding = '权益将发放至：' + str(account.get('nickname') or account['sensiveMobile'])
        restriction = self._request(session, 'POST', '/coc3/coc3-market-order/api/external/black/checkBlacklist',
                                    json={'skuId': int(sku_id)})
        if not isinstance(restriction, dict) or str(restriction.get('isBlackList')) != '0':
            raise _s().MemberBenefitsError('官方订购限制核对未通过，本次未发送验证码。', 'MEMBER_NOT_ELIGIBLE', 409)
        return detail, binding, str(mutex.get('preRemind') or ''), selection.get('_rule_code')

    def campus_prepare(self, login_id, sku_id, *, member_id=None):
        if member_id is None:
            member_id = _s().CAMPUS_MEMBER
        period = self._starbucks_period()
        result_key = self._gift_bag_result_key(login_id, member_id)
        with self.claim_lock:
            if self.campus_results.get(result_key, {}).get('period') == period:
                raise _s().MemberBenefitsError('已有领取提交记录，请刷新核对官方状态。', 'MEMBER_CLAIM_PENDING', 409)
        with self._connected(login_id) as session:
            session.headers['Referer'] = (_s().PLATINUM_ENTRY if member_id == _s().PLATINUM_MEMBER else
                                          _s().CAMPUS_ENTRY + '&memberId=' + _s().CAMPUS_MEMBER)
            detail, binding, reminder, _ = self._campus_product(session, member_id, sku_id)
            phone = session._credential_binding[1]['phone']
        agreement = self._campus_agreement(detail, reminder)
        terms = _s().CampusPreparation(phone, member_id, sku_id, period, agreement, binding)
        with self.claim_lock:
            preparations = self.campus_prepared.get(login_id, {})
            preparations = {key: value for key, value in preparations.items() if value.period == period}
            preparation_id = next((key for key, value in preparations.items() if value == terms), None)
            if preparation_id is None:
                preparation_id = secrets.token_urlsafe(24)
                preparations = {key: value for key, value in preparations.items()
                                if (value.member_id, value.sku_id) != (member_id, sku_id)}
                preparations[preparation_id] = terms
            self.campus_prepared[login_id] = preparations
        return {'agreement': agreement, 'preparation_id': preparation_id,
                'agreement_name': str(detail.get('serviceAgreementName') or '业务受理说明'), 'binding': binding}

    @staticmethod
    def _campus_agreement(detail, reminder):
        agreement = _s()._product_agreement(detail)
        if not agreement:
            raise _s().MemberBenefitsError('官方未返回商品受理说明，本次未进入短信验证。', 'MEMBER_FORMAT', 409)
        return f'{reminder}\n\n{agreement}' if reminder else agreement

    def _campus_device(self, session, order, before_submit, *, login_id=None):
        try:
            kwargs = {'order': order, 'before_submit': before_submit}
            if login_id is not None and isinstance(self.campus_protocol, CampusRiskProtocol):
                kwargs['account_id'] = login_id
            result = self.campus_protocol.prepare(tuple(session.cookies.jar), session.headers['phone'],
                                                  session.headers['User-Agent'], session.headers['Referer'],
                                                  **kwargs)
        except CampusProtocolError as error:
            code = 'MEMBER_CLAIM_PENDING' if error.uncertain else 'MEMBER_VERIFICATION'
            raise _s().MemberBenefitsError(str(error), code, 409) from error
        for cookie in result['cookies']:
            session.cookies.set(cookie['name'], cookie['value'], domain=cookie['domain'],
                                path=cookie.get('path') or '/', secure=bool(cookie.get('secure')))
        return result

    def campus_sms(self, login_id, sku_id, preparation_id):
        period = self._starbucks_period()
        with self.claim_lock:
            preparation = self.campus_prepared.get(login_id, {}).get(preparation_id)
            if preparation is None or preparation.sku_id != sku_id or preparation.period != period:
                raise _s().MemberBenefitsError('商品受理说明已更新，请重新选择商品。', 'MEMBER_CLAIM_STALE', 409)
            member_id = preparation.member_id
            op_key = (login_id, member_id)
            result_key = self._gift_bag_result_key(login_id, member_id)
            previous = self.campus_operations.get(op_key, {})
            if self.campus_results.get(result_key, {}).get('period') == period:
                raise _s().MemberBenefitsError('已有领取提交记录，请刷新核对官方状态。', 'MEMBER_CLAIM_PENDING', 409)
            if previous.get('state') in ('sending', 'submitting'):
                raise _s().MemberBenefitsError('当前账号已有一笔福袋操作正在处理。', 'MEMBER_CLAIM_BUSY', 409)
            if 'sent_at' in previous and previous['sent_at'] + _s().CAMPUS_SMS_COOLDOWN > time.monotonic():
                if previous.get('state') == 'sent' and previous['preparation'] == preparation:
                    return {'operation_id': previous['id'], 'message': '请使用刚收到的福袋领取验证码。'}
                raise _s().MemberBenefitsError('请在 60 秒后重新获取验证码。', 'MEMBER_RATE_LIMIT', 429)
            operation = {'id': secrets.token_urlsafe(24), 'sku_id': sku_id, 'state': 'sending', 'period': period,
                         'preparation': preparation, 'result_key': result_key, 'op_key': op_key}
            self.campus_operations[op_key] = operation
        try:
            with self._connected(login_id) as session:
                session.headers['Referer'] = (_s().PLATINUM_ENTRY if member_id == _s().PLATINUM_MEMBER else
                                              _s().CAMPUS_ENTRY + '&memberId=' + _s().CAMPUS_MEMBER)
                detail, binding, reminder, rule_code = self._campus_product(session, member_id, sku_id)
                snapshot = session._credential_binding[1]
                if (snapshot['phone'] != preparation.phone or self._campus_agreement(detail, reminder) != preparation.agreement
                        or binding != preparation.binding):
                    raise _s().MemberBenefitsError('商品受理说明或账号已变化，请重新选择商品。', 'MEMBER_CLAIM_STALE', 409)
                token = session.headers['phone']
                operation['sent_at'] = time.monotonic()
                try:
                    self._request(session, 'POST', _s().CAMPUS_SMS, json={
                        'receivers': token, 'skuId': _s()._market_encrypt(f'{sku_id}_{time.time_ns() // 1_000_000}', b'72fc912ce498430d'),
                        'member': True, 'businessChannelCode': _s().CAMPUS_CHANNEL,
                    })
                except _s().MemberBenefitsError as error:
                    if error.code == 'MEMBER_SESSION_EXPIRED':
                        self.cache.invalidate(session)
                    raise
                scope, _, _, headers, generation = session._credential_binding
                operation.update(phone=snapshot['phone'], token=token, rule_code=rule_code,
                                 binding=(scope, snapshot, None, headers, generation),
                                 cookies=tuple(copy(cookie) for cookie in session.cookies.jar))
        except BaseException:
            with self.claim_lock:
                if previous.get('state') == 'sent' and 'sent_at' not in operation:
                    self.campus_operations[op_key] = previous
                else:
                    operation['state'] = 'failed'
            raise
        with self.claim_lock:
            operation['state'] = 'sent'
        return {'operation_id': operation['id'], 'message': '验证码已发送，请填写短信中的领取验证码。'}

    def _save_campus_result(self, operation, state):
        records = {key: row for key, row in self.campus_results.items() if row['period'] == operation['period']}
        result_key = operation['result_key']
        if state:
            records[result_key] = {'period': operation['period'], 'sku_id': operation['sku_id'], 'state': state}
        else:
            records.pop(result_key, None)
        if self.claim_storage:
            self.claim_storage.save_activity_data(_s().CAMPUS_CLAIMS, records)
        self.campus_results = records

    def campus_claim(self, login_id, operation_id, sms_code, *, resume=False):
        if not resume and not re.fullmatch(r'(?:[0-9]{4}|[0-9]{6})', sms_code):
            raise _s().MemberBenefitsError('请输入短信里的 4 位或 6 位验证码。', 'MEMBER_SMS_FORMAT', 400)
        snapshot = self.credentials(login_id)
        with self.claim_lock:
            operation = next((op for key, op in self.campus_operations.items()
                              if (key == login_id or (isinstance(key, tuple) and key[0] == login_id))
                              and op.get('id') == operation_id), {})
            if (operation.get('id') != operation_id or operation.get('state') != ('verification' if resume else 'sent')
                    or operation.get('period') != self._starbucks_period()
                    or not snapshot or operation['phone'] != snapshot['phone']):
                raise _s().MemberBenefitsError('当前福袋验证不可继续，请重新获取验证码。', 'MEMBER_CLAIM_STALE', 409)
            encrypted_sms = operation.pop('verification_sms') if resume else _s()._market_encrypt(sms_code, b'a4jdiq597p3gls0r')
            operation['state'] = 'submitting'
        preparation = operation['preparation']
        member_id = preparation.member_id
        platinum = member_id == _s().PLATINUM_MEMBER
        state = ''
        claimed = None
        retain_sms = False
        verification_pending = False
        attempt_recorded = False

        def record_order_attempt():
            nonlocal state, attempt_recorded
            with self.claim_lock:
                self._save_campus_result(operation, 'pending')
                state = 'pending'
                attempt_recorded = True

        try:
            entry = _s().PLATINUM_ENTRY if platinum else _s().CAMPUS_ENTRY + '&memberId=' + _s().CAMPUS_MEMBER
            with self.session_factory() as session:
                session.headers.update({'User-Agent': APP_UA, 'Origin': _s().ORIGIN, 'Referer': entry,
                                        'Accept': 'application/json', 'phone': operation['token']})
                for cookie in operation['cookies']:
                    session.cookies.jar.set_cookie(cookie)
                session._credential_binding = operation['binding']
                if resume:
                    detail, binding, reminder, _ = self._campus_product(session, member_id, preparation.sku_id,
                                                                        recover=False, check_completed=True)
                    if detail is None:
                        with self.claim_lock:
                            self._save_campus_result(operation, 'claimed')
                        state = 'claimed'
                        return {'state': state, 'claimed': True, 'status_label': '已领取',
                                'message': '官方已确认领取成功。'}
                    if self._campus_agreement(detail, reminder) != preparation.agreement or binding != preparation.binding:
                        raise _s().MemberBenefitsError('商品受理说明或到账账号已变化，请重新选择商品。', 'MEMBER_CLAIM_STALE', 409)
                order = {'skuId': int(operation['sku_id']), 'activityId': int(_s().PLATINUM_ACTIVITY if platinum else _s().CAMPUS_ACTIVITY),
                         'channelCode': _s().CAMPUS_CHANNEL, 'selfChannelCode': _s().CAMPUS_CHANNEL,
                         'smsCode': encrypted_sms, 'dealType': 0,
                         'referer': _s().PLATINUM_PAGE if platinum else _s().CAMPUS_PAGE, 'receipt': True, 'faultyReceipt': True}
                if platinum:
                    order['memberId'] = member_id
                    if operation['rule_code']:
                        order['ruleCode'] = operation['rule_code']
                try:
                    risk = self._campus_device(session, order, record_order_attempt, login_id=login_id)
                except _s().MemberBenefitsError as error:
                    if state:
                        raise
                    if error.code == 'MEMBER_SESSION_EXPIRED':
                        self.cache.invalidate(session)
                        raise
                    retain_sms = True
                    raise _s().MemberBenefitsError(f'设备校验未完成，尚未提交领取。{error}',
                                              'MEMBER_CAMPUS_DEVICE_UNAVAILABLE', error.status) from error
                operation['cookies'] = tuple(copy(cookie) for cookie in session.cookies.jar)
                try:
                    response = risk['order']
                    self._official_result(_s().CAMPUS_ORDER, response['status'], response['body'])
                except _s().MemberBenefitsError as error:
                    if error.code == 'MEMBER_SESSION_EXPIRED':
                        self.cache.invalidate(session)
                    raise
                state = 'submitted'
                try:
                    benefit = self._campus_benefit(session, member_id, recover=False)
                    if benefit and operation['sku_id'] in benefit['_source']['ordered_ids']:
                        claimed = True
                        state = 'claimed'
                except _s().MemberBenefitsError:
                    pass  # The order was accepted. A later overview read can confirm it.
        except _s().MemberBenefitsError as error:
            if not state or error.code in ('MEMBER_SMS_INVALID', 'MEMBER_CLAIM_REJECTED', 'MEMBER_VERIFICATION',
                                          'MEMBER_CAMPUS_DEVICE_REFUSED', 'MEMBER_RATE_LIMIT', 'MEMBER_SESSION_EXPIRED'):
                state = ''
                verification_pending = bool(error.verification_url) or (resume and retain_sms)
                error.resume_available = verification_pending
                retain_sms |= verification_pending or error.code == 'MEMBER_SMS_INVALID'
                raise
            if error.code == 'MEMBER_CLAIM_PENDING':
                raise
            raise _s().MemberBenefitsError('未收到官方领取结果，请刷新查看状态。', 'MEMBER_CLAIM_PENDING', 409) from error
        finally:
            with self.claim_lock:
                operation['state'] = state or ('verification' if verification_pending else 'sent' if retain_sms else 'failed')
                if verification_pending:
                    operation['verification_sms'] = encrypted_sms
                if not retain_sms:
                    for key in ('cookies', 'token', 'binding'):
                        del operation[key]
                if attempt_recorded and state != 'pending':
                    self._save_campus_result(operation, state)
                observed = self.availability.get(login_id)
                field = 'platinum' if platinum else 'campus'
                if state and observed and observed['period'] == operation['period'] and observed.get(field):
                    self._save_availability({**self.availability, login_id: {**observed, field: 0}})
        return {'state': state, 'claimed': claimed, 'status_label': '已领取' if claimed else '领取状态待核对',
                'message': '官方已确认领取成功。' if claimed else '官方已受理，请刷新核对发放状态。'}


