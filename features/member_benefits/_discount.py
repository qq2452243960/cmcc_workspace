"""Half-price discount claim and offer listing mixin."""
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


class DiscountMixin:
    def _discount_product(self, session, member_id, benefit_key, sku_id, *, recover=True, check_completed=False):
        members = _s()._list_members(self._catalog(session, recover=recover), include_source=True)
        benefit = next((row for member in members if member['id'] == member_id
                        for row in member['benefits'] if row['key'] == benefit_key), None)
        if (check_completed and benefit and benefit['kind'] == '五折购'
                and sku_id in benefit['_source']['ordered_ids']):
            return benefit, None, '', ''
        if (not benefit or benefit['kind'] != '五折购' or benefit['_source']['status'] != '1'
                or not benefit['remaining'] or sku_id in benefit['_source']['ordered_ids']):
            raise _s().MemberBenefitsError('当前账号没有可订购的五折购次数。', 'MEMBER_NOT_ELIGIBLE', 409)
        session.headers['Referer'] = benefit['url']
        selection = self._benefit_offers(session, benefit, member_id, recover=recover)
        if not any(offer['id'] == sku_id for offer in selection['offers']):
            raise _s().MemberBenefitsError('请选择当前五折购清单中的商品。', 'MEMBER_OFFER_NOT_FOUND', 404)
        activity_id = benefit['_source']['activity_id']
        mutex = self._read(session, '/coc3/coc3-market-activity/api/activity/checkActivityMutex',
                           recover=recover, activityId=activity_id, memberId=member_id)
        if not isinstance(mutex, dict) or str(mutex.get('status')) != '0':
            message = mutex.get('mutexRemind') if isinstance(mutex, dict) else None
            raise _s().MemberBenefitsError(str(message or '官方要求确认活动限制，本次未进入订购验证。'),
                                      'MEMBER_VERIFICATION', 409)
        eligibility = self._check_sku(session, activity_id, sku_id, recover=recover, memberId=member_id)
        if not eligibility['eligible']:
            raise _s().MemberBenefitsError(eligibility['message'], 'MEMBER_NOT_ELIGIBLE', 409)
        detail = self._read(session, _s().PRODUCT_DETAIL, recover=recover, id=sku_id, isNeedDesc='false')
        price = _s()._count(detail.get('price')) if isinstance(detail, dict) else None
        if (not isinstance(detail, dict) or _s()._public_id(detail.get('id')) != sku_id or price is None or price <= 0
                or str(detail.get('paytype')) != '1' or detail.get('newSku')
                or detail.get('accountType') not in (None, '', 0, '0')):
            raise _s().MemberBenefitsError('该商品的支付方式暂不支持本地订购。', 'MEMBER_VERIFICATION', 409)
        restriction = self._request(session, 'POST',
            '/coc3/coc3-market-order/api/external/black/checkBlacklist', json={'skuId': int(sku_id)})
        if not isinstance(restriction, dict) or str(restriction.get('isBlackList')) != '0':
            raise _s().MemberBenefitsError('官方订购限制核对未通过，本次未发送验证码。',
                                      'MEMBER_NOT_ELIGIBLE', 409)
        agreement = _s()._product_agreement(detail)
        if not agreement:
            raise _s().MemberBenefitsError('官方未返回商品受理说明，本次未进入短信验证。', 'MEMBER_FORMAT', 409)
        return benefit, detail, agreement, str(mutex.get('preRemind') or '')

    def discount_prepare(self, login_id, member_id, benefit_key, sku_id):
        period = self._starbucks_period()
        with self._connected(login_id) as session:
            benefit, detail, agreement, reminder = self._discount_product(
                session, member_id, benefit_key, sku_id)
            phone = session._credential_binding[1]['phone']
        page_url = benefit['url']
        price = _s()._count(detail['price'])
        terms = _s().DiscountPreparation(phone, member_id, benefit_key, benefit['_source']['activity_id'],
                                    sku_id, period, price, agreement, page_url)
        result_key = self._discount_result_key(login_id, member_id, terms.activity_id)
        with self.claim_lock:
            if self.discount_results.get(result_key, {}).get('period') == period:
                raise _s().MemberBenefitsError('已有订购提交记录，请刷新核对官方状态。',
                                          'MEMBER_CLAIM_PENDING', 409)
            preparations = {key: value for key, value in self.discount_prepared.get(login_id, {}).items()
                            if value.period == period}
            preparation_id = next((key for key, value in preparations.items() if value == terms), None)
            if preparation_id is None:
                preparation_id = secrets.token_urlsafe(24)
                preparations = {key: value for key, value in preparations.items()
                                if value.member_id != member_id or value.activity_id != terms.activity_id}
                preparations[preparation_id] = terms
            self.discount_prepared[login_id] = preparations
        return {'url': page_url, 'eligibility': {'eligible': True, 'message': '官方资格核对通过。'},
                'purchase_preview': {'price_cents': price,
                                     'agreement_name': str(detail.get('serviceAgreementName') or '业务受理说明')[:120],
                                     'agreement': f'{reminder}\n\n{agreement}' if reminder else agreement},
                'preparation_id': preparation_id}

    def discount_sms(self, login_id, sku_id, preparation_id):
        period = self._starbucks_period()
        with self.claim_lock:
            preparation = self.discount_prepared.get(login_id, {}).get(preparation_id)
            previous = self.discount_operations.get(login_id, {})
            if preparation is None or preparation.sku_id != sku_id or preparation.period != period:
                raise _s().MemberBenefitsError('商品价格或受理说明已更新，请重新选择。', 'MEMBER_CLAIM_STALE', 409)
            result_key = self._discount_result_key(login_id, preparation.member_id, preparation.activity_id)
            if self.discount_results.get(result_key, {}).get('period') == period:
                raise _s().MemberBenefitsError('已有订购提交记录，请刷新核对官方状态。',
                                          'MEMBER_CLAIM_PENDING', 409)
            if previous.get('state') in ('sending', 'submitting'):
                raise _s().MemberBenefitsError('当前账号已有一笔五折购正在处理。', 'MEMBER_CLAIM_BUSY', 409)
            if previous.get('sent_at', 0) + _s().DISCOUNT_SMS_COOLDOWN > time.monotonic():
                if (previous.get('state') == 'sent' and previous.get('preparation') == preparation
                        and previous.get('period') == period):
                    return {'operation_id': previous['id'], 'message': '请使用刚收到的订购验证码。'}
                raise _s().MemberBenefitsError('请在 60 秒后重新获取验证码。', 'MEMBER_RATE_LIMIT', 429)
            operation = {'id': secrets.token_urlsafe(24), 'state': 'sending', 'period': period,
                         'preparation': preparation, 'result_key': result_key}
            self.discount_operations[login_id] = operation
        try:
            with self._connected(login_id) as session:
                session.headers['Referer'] = preparation.page_url
                benefit, detail, agreement, _ = self._discount_product(
                    session, preparation.member_id, preparation.benefit_key, sku_id)
                snapshot = session._credential_binding[1]
                if (snapshot['phone'] != preparation.phone or benefit['url'] != preparation.page_url
                        or benefit['_source']['activity_id'] != preparation.activity_id
                        or _s()._count(detail.get('price')) != preparation.price_cents or agreement != preparation.agreement):
                    raise _s().MemberBenefitsError('商品价格或受理说明已更新，请重新核对。',
                                              'MEMBER_PRICE_CHANGED', 409)
                operation['sent_at'] = time.monotonic()
                self._request(session, 'POST', _s().CAMPUS_SMS, json={
                    'receivers': session.headers['phone'],
                    'skuId': _s()._market_encrypt(f'{sku_id}_{time.time_ns() // 1_000_000}', b'72fc912ce498430d'),
                    'member': True, 'businessChannelCode': _s().CAMPUS_CHANNEL,
                })
                scope, _, _, headers, generation = session._credential_binding
                operation.update(phone=snapshot['phone'], token=session.headers['phone'],
                                 binding=(scope, snapshot, None, headers, generation),
                                 cookies=tuple(copy(cookie) for cookie in session.cookies.jar))
        except BaseException:
            with self.claim_lock:
                operation['state'] = 'failed'
            raise
        with self.claim_lock:
            operation['state'] = 'sent'
        return {'operation_id': operation['id'], 'message': '验证码已发送，请填写短信中的订购验证码。'}

    def _save_discount_result(self, operation, state):
        records = {key: row for key, row in self.discount_results.items()
                   if row['period'] == operation['period']}
        if state:
            records[operation['result_key']] = {
                'period': operation['period'], 'sku_id': operation['preparation'].sku_id, 'state': state}
        else:
            records.pop(operation['result_key'], None)
        if self.claim_storage:
            self.claim_storage.save_activity_data(_s().DISCOUNT_CLAIMS, records)
        self.discount_results = records

    def discount_claim(self, login_id, operation_id, sms_code, *, resume=False):
        if not resume and not re.fullmatch(r'(?:[0-9]{4}|[0-9]{6})', sms_code):
            raise _s().MemberBenefitsError('请输入短信里的 4 位或 6 位验证码。', 'MEMBER_SMS_FORMAT', 400)
        snapshot = self.credentials(login_id)
        with self.claim_lock:
            operation = self.discount_operations.get(login_id, {})
            if (operation.get('id') != operation_id or operation.get('state') != ('verification' if resume else 'sent')
                    or operation.get('period') != self._starbucks_period() or not snapshot
                    or operation.get('phone') != snapshot['phone']):
                raise _s().MemberBenefitsError('当前五折购验证不可继续，请重新获取验证码。',
                                          'MEMBER_CLAIM_STALE', 409)
            encrypted_sms = operation.pop('verification_sms') if resume else _s()._market_encrypt(sms_code, b'a4jdiq597p3gls0r')
            operation['state'] = 'submitting'
        preparation = operation['preparation']
        state = ''
        claimed = None
        retain_sms = False
        verification_pending = False
        attempt_recorded = False

        def record_order_attempt():
            nonlocal state, attempt_recorded
            with self.claim_lock:
                self._save_discount_result(operation, 'pending')
                state = 'pending'
                attempt_recorded = True

        try:
            with self.session_factory() as session:
                session.headers.update({'User-Agent': APP_UA, 'Origin': _s().ORIGIN, 'Referer': preparation.page_url,
                                        'Accept': 'application/json', 'phone': operation['token']})
                for cookie in operation['cookies']:
                    session.cookies.jar.set_cookie(cookie)
                session._credential_binding = operation['binding']
                benefit, detail, agreement, _ = self._discount_product(
                    session, preparation.member_id, preparation.benefit_key,
                    preparation.sku_id, recover=False, check_completed=resume)
                if detail is None:
                    with self.claim_lock:
                        self._save_discount_result(operation, 'claimed')
                    state = 'claimed'
                    return {'state': state, 'claimed': True, 'status_label': '已订购',
                            'message': '官方已确认订购成功。'}
                if (benefit['url'] != preparation.page_url or
                        benefit['_source']['activity_id'] != preparation.activity_id or
                        _s()._count(detail.get('price')) != preparation.price_cents or agreement != preparation.agreement):
                    raise _s().MemberBenefitsError('商品价格或受理说明已更新，本次没有提交订购。',
                                              'MEMBER_PRICE_CHANGED', 409)
                order = {'skuId': int(preparation.sku_id), 'activityId': int(preparation.activity_id),
                         'memberId': preparation.member_id, 'channelCode': _s().CAMPUS_CHANNEL,
                         'selfChannelCode': _s().CAMPUS_CHANNEL,
                         'smsCode': encrypted_sms, 'dealType': 0,
                         'referer': urlsplit(preparation.page_url).path.rsplit('/', 1)[-1]}
                try:
                    risk = self._campus_device(session, order, record_order_attempt, login_id=login_id)
                except _s().MemberBenefitsError as error:
                    if state:
                        raise
                    retain_sms = True
                    raise _s().MemberBenefitsError(f'设备校验未完成，尚未提交订购。{error}',
                                              'MEMBER_CAMPUS_DEVICE_UNAVAILABLE', error.status) from error
                operation['cookies'] = tuple(copy(cookie) for cookie in session.cookies.jar)
                response = risk['order']
                self._official_result(_s().CAMPUS_ORDER, response['status'], response['body'])
                state = 'submitted'
                try:
                    current = next((row for member in _s()._list_members(
                        self._catalog(session, recover=False), include_source=True)
                        if member['id'] == preparation.member_id
                        for row in member['benefits'] if row['key'] == preparation.benefit_key), None)
                    if current and preparation.sku_id in current['_source']['ordered_ids']:
                        claimed = True
                        state = 'claimed'
                except _s().MemberBenefitsError:
                    pass
        except _s().MemberBenefitsError as error:
            if not state or error.code in ('MEMBER_SMS_INVALID', 'MEMBER_CLAIM_REJECTED', 'MEMBER_VERIFICATION',
                                          'MEMBER_CAMPUS_DEVICE_REFUSED', 'MEMBER_RATE_LIMIT',
                                          'MEMBER_SESSION_EXPIRED', 'MEMBER_PRICE_CHANGED'):
                state = ''
                verification_pending = bool(error.verification_url) or (resume and retain_sms)
                error.resume_available = verification_pending
                retain_sms |= verification_pending or error.code == 'MEMBER_SMS_INVALID'
                raise
            raise _s().MemberBenefitsError('未收到官方订购结果，请刷新核对状态。',
                                      'MEMBER_CLAIM_PENDING', 409) from error
        finally:
            with self.claim_lock:
                operation['state'] = state or ('verification' if verification_pending else 'sent' if retain_sms else 'failed')
                if verification_pending:
                    operation['verification_sms'] = encrypted_sms
                if not retain_sms:
                    for key in ('cookies', 'token', 'binding'):
                        operation.pop(key, None)
                if attempt_recorded and state != 'pending':
                    self._save_discount_result(operation, state)
        return {'state': state, 'claimed': claimed,
                'status_label': '已订购' if claimed else '订购状态待核对',
                'message': '官方已确认订购成功。' if claimed else '官方已受理，请刷新核对订购状态。'}

    def offers(self, login_id, member_id, benefit_key, sku_id=None):
        with self._connected(login_id) as session:
            members = _s()._list_members(self._catalog(session), include_source=True)
            benefit = next((row for member in members if member['id'] == member_id
                            for row in member['benefits'] if row['key'] == benefit_key), None)
            if not benefit or not benefit['can_inspect']:
                raise _s().MemberBenefitsError('官方已更新该权益，请刷新后再选择。', 'MEMBER_OFFER_NOT_FOUND', 404)
            if benefit['kind'] == '礼包':
                if sku_id is not None:
                    raise _s().MemberBenefitsError('请从星巴克专页选择要领取的权益。', 'MEMBER_OFFER_NOT_FOUND', 404)
                coupon = {
                    'name': '星巴克 8 元优惠券 × 3', 'url': _s().STARBUCKS_COUPONS,
                    'detail': '到账后 30 天内有效。首月主动领取，第 2 至 6 个月自动发放，第 7 个月起需主动领取。',
                    **self._starbucks_status(login_id),
                }
                data_package = {'name': '1 GB 通用流量日包', 'url': None, 'detail': '星巴克联合会员每月可领。'}
                try:
                    eligibility = self._check_sku(session, _s().STARBUCKS_DATA_ACTIVITY, _s().STARBUCKS_DATA_SKU)
                    data_package['available'] = eligibility['eligible']
                    if not eligibility['eligible']:
                        data_package['status_label'] = eligibility['message']
                except _s().MemberBenefitsError as error:
                    data_package['status_label'] = str(error)
                return {
                    'offers': [], 'can_check': False, 'url': _s().STARBUCKS,
                    'details': {
                        'message': coupon.get('status_message', ''),
                        'options': [coupon, data_package],
                    },
                }
            return self._benefit_offers(session, benefit, member_id, sku_id)

    def _benefit_offers(self, session, benefit, member_id, sku_id=None, *, recover=True, include_rule=False):
        source = benefit['_source']
        activity_id, folder_id = source['activity_id'], source['folder_id']
        raw_offers = source['offers']
        campus = benefit.get('claim_flow') == 'campus'
        platinum = campus and member_id == _s().PLATINUM_MEMBER
        discount = benefit['kind'] == '五折购'
        rule_code = None
        if (campus or discount) and activity_id:
            params = {'activityId': activity_id, 'selfChannelCode': _s().CAMPUS_CHANNEL,
                      'pcFlag': 0, 'joinActType': 3, 'memberId': member_id, 'from': 'page'}
            referer = None
            if platinum:
                referer = _s().PLATINUM_ENTRY
                params['strategyGroupCode'] = _s().PLATINUM_STRATEGY_GROUP
            elif discount:
                page = urlsplit(benefit['url'])
                if page.netloc == urlsplit(_s().ORIGIN).netloc:
                    referer = benefit['url']
                    params['selfChannelCode'] = dict(parse_qsl(page.query)).get('channelCode') or _s().CAMPUS_CHANNEL
                    if page.path.endswith('/halfprize'):
                        params['strategyGroupCode'] = _s().DISCOUNT_STRATEGY_GROUP
            data = self._read(session, _s().ACTIVITY_OFFERS, recover=recover, referer=referer, **params)
            raw_offers = data.get('list') if isinstance(data, dict) else None
            if (platinum or discount) and not isinstance(raw_offers, list):
                raise _s().MemberBenefitsError('官方未返回活动商品清单，请刷新后重试。', 'MEMBER_FORMAT')
            if platinum and include_rule:
                rule_code = data.get('ruleCode')
        elif folder_id:
            raw_offers = self._read(session, _s().GROUP_OFFERS, groupId=folder_id)
        elif not raw_offers:
            data = self._read(session, _s().ACTIVITY_OFFERS, activityId=activity_id)
            raw_offers = data.get('list') if isinstance(data, dict) else None
        if raw_offers is None:
            raw_offers = []
        if not isinstance(raw_offers, list):
            raise _s().MemberBenefitsError('官方没有返回可识别的权益清单。', 'MEMBER_FORMAT')
        offers = []
        for offer in raw_offers:
            offer_id = _s()._public_id(offer.get('skuid'))
            if offer_id and offer_id in source['ordered_ids']:
                continue
            title = str(offer.get('showName') or offer.get('name') or '')
            if title:
                option = {'id': offer_id, 'name': title[:120], 'price_cents': _s()._count(offer.get('price'))}
                if campus:
                    option['can_claim'] = bool(offer_id.isdigit() and option['price_cents'] == 0
                                               and str(offer.get('paytype')) == '1'
                                               and str(offer.get('joinStatus')) != '3'
                                               and str(offer.get('qualificationResult')) != '2'
                                               and offer.get('equityBindAccountType') in (None, '', 0, '0', 17, '17'))
                offers.append(option)
        can_check = bool(activity_id and (discount or benefit['kind'] == '福袋'
                                          and source['mark_type'] in ('1', '2', '6', '7'))
                         and not benefit['claimed'] and benefit['remaining'] != 0)
        result = {'offers': offers, 'can_check': can_check, 'url': benefit['url']}
        if rule_code:
            result['_rule_code'] = rule_code
        if sku_id is not None:
            if not can_check or not any(offer['id'] == sku_id for offer in offers):
                raise _s().MemberBenefitsError('该商品不在当前权益的可核对清单中。', 'MEMBER_OFFER_NOT_FOUND', 404)
            if discount and urlsplit(benefit['url']).netloc == urlsplit(_s().ORIGIN).netloc:
                session.headers['Referer'] = benefit['url']
            result['eligibility'] = self._check_sku(session, activity_id, sku_id, memberId=member_id)
            if discount and result['eligibility']['eligible']:
                result['eligibility']['message'] = '官方资格核对通过。'
                detail = self._read(session, _s().PRODUCT_DETAIL, id=sku_id, isNeedDesc='false')
                if not isinstance(detail, dict) or _s()._public_id(detail.get('id')) != sku_id:
                    raise _s().MemberBenefitsError('官方商品详情与所选商品不一致，请刷新后重试。', 'MEMBER_FORMAT')
                result['purchase_preview'] = {
                    'price_cents': _s()._count(detail.get('price')),
                    'agreement_name': str(detail.get('serviceAgreementName') or '业务受理说明')[:120],
                    'agreement': _s()._product_agreement(detail),
                }
        return result


