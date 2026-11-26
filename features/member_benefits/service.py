"""China Mobile membership eligibility and user-confirmed claims."""
from base64 import b64encode
from contextlib import contextmanager
from copy import copy
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from hashlib import md5, sha256
from html import unescape
import json
import os
import re
import secrets
from threading import RLock
import time
from urllib.parse import parse_qsl, urlencode, urljoin, urlsplit, urlunsplit

from cryptography.hazmat.primitives import padding
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from flask import jsonify, render_template, request

from workspace.accounts.login import AppLoginError, AppLoginSession
from workspace.http_transport import RequestException, requests
from features.member_benefits.protocol import CampusProtocolError, CampusRiskProtocol
from features.monthly_coupon.auth import APP_TOKEN_PATH
from recharge.cmcc import APP_UA
from ._campus import CampusMixin
from ._discount import DiscountMixin
from ._routes import register_member_benefits
from ._starbucks import StarbucksMixin
from ._suixin import SuixinMixin


ORIGIN = 'https://dev.coc.10086.cn'
ENTRY = ORIGIN + '/coc3/canvas/rightsmarket-h5-canvas/online/wdqy?channelCode=P00000127028'
STARBUCKS = ORIGIN + '/coc3/canvas/rightsmarket-h5-canvas/online/xbkqy?channelCode=P00000111444'
STARBUCKS_COUPONS = ORIGIN + '/coc3/canvas/rightsget-h5-canvas/online/xbklhhyst?sourceid=056002'
STARBUCKS_COUPON_BUSINESS_TYPE = '1335'
STARBUCKS_COUPON_RULE = '738964678668390400'
STARBUCKS_SOURCE_ID = '056002'
STARBUCKS_CLAIM_SCOPE = 'national-rights-market:starbucks-claim'
STARBUCKS_CLAIMS = 'starbucks-claims'
MEMBER_AVAILABILITY = 'member-benefits-availability'
STARBUCKS_SMS_COOLDOWN = 60
STARBUCKS_STATUS_LABELS = {True: '已领取', False: '未领取', None: '领取状态查询失败'}
STARBUCKS_SIGNATURE_SALT = '7C9408E2E22ED1329A72837709851954'
STARBUCKS_ORDER_KEY = b'CHINAMOBILENEWGENERATIONCUSTOMER'
# The published xbkqy page uses this activity and SKU for its separate data package.
STARBUCKS_DATA_ACTIVITY = '15426'
STARBUCKS_DATA_SKU = '202'
CAMPUS_MEMBER = '1055'
CAMPUS_ACTIVITY = '12502'
CAMPUS_CHANNEL = 'P00000011939'
CAMPUS_PAGE = 'zeromzone'
CAMPUS_ENTRY = ORIGIN + '/coc3/canvas/rightsmarket-h5-canvas/online/' + CAMPUS_PAGE + '?channelCode=' + CAMPUS_CHANNEL
CAMPUS_SMS = '/coc3/coc3-market/api/sms/qwSendSmsCode'
CAMPUS_ORDER = '/coc3/coc3-market-order/api/external/order/placeOrder.do'
CAMPUS_CLAIMS = 'member-campus-claims'
CAMPUS_SMS_COOLDOWN = 60
PLATINUM_MEMBER = '1'
PLATINUM_ACTIVITY = '10164'
PLATINUM_PAGE = 'zero'
PLATINUM_ENTRY = ORIGIN + '/coc3/canvas/rightsmarket-h5-canvas/online/' + PLATINUM_PAGE + '?memberId=' + PLATINUM_MEMBER
PLATINUM_STRATEGY_GROUP = 'UC000202505120075'  # Official zero page's CardVoucher3column policy.
GUIZHOU_PLATINUM_MEMBER = '1447'
GUIZHOU_SUPERMARKET_GIFT_BAG = ('1452', '17230')
GUIZHOU_GIFT_BAG_HINT = '请去黔心选小程序领取该权益'
DISCOUNT_CLAIMS = 'member-discount-claims'
DISCOUNT_SMS_COOLDOWN = 60
DISCOUNT_STRATEGY_GROUP = 'UC000202505120076'  # Official halfprize page's CardVoucher3column policy.
AUTH = '/coc3/gr/login/ssoRights/userLoginV2'
CATALOG = '/coc3/coc3-market-activity/api/activity/getActivityGroupAndProductInfo'
ACTIVITY_OFFERS = '/coc3/coc3-market-activity/arrange/getProductByActivityId'
GROUP_OFFERS = '/coc3/coc3-market/arrange/getProductByGroupIdInTrimester'
ELIGIBILITY = '/coc3/coc3-market-activity/arrange/checkQualificByActivityId/v3'
PRODUCT_DETAIL = '/coc3/coc3-market/arrange/getProductDetailById'
PRODUCTS = '/coc3/gateway-route/gr-rights/rights/market/user/'
SUIXIN_PORTAL = ORIGIN + '/coc3/gr/static-2c/rightsget/'
SUIXIN_PUBLIC = '/coc3/gr/rights/'
SESSION_SCOPE = 'national-rights-market:member-benefits'
SUIXIN_SCOPE = 'national-rights-market:suixin'
SUIXIN_BUSINESS_TYPE = '8'
SUIXIN_ENTRY = SUIXIN_PORTAL + '#/rightsbaw?sourceid=056002'
SUIXIN_ORDER = SUIXIN_PUBLIC + 'orderRightsByEncrypt'
SUIXIN_VERIFICATION_SMS = SUIXIN_PUBLIC + 'sms/send/sms/by/token'
SUIXIN_CLAIMS = 'member-suixin-claims'
PUBLIC_PARAMETERS = {'channelCode', 'channelId', 'memberId', 'activityId', 'pageId',
                     'skuId', 'goodsId', 'productId', 'groupId', 'sellerId'}


class MemberBenefitsError(Exception):
    def __init__(self, message, code, status=502, *, verification_url=None, resume_available=False, verification_sms=False):
        super().__init__(message)
        self.code, self.status = code, status
        self.verification_url = verification_url
        self.resume_available = resume_available
        self.verification_sms = verification_sms


@dataclass(frozen=True)
class CampusPreparation:
    phone: str
    member_id: str
    sku_id: str
    period: str
    agreement: str
    binding: str


@dataclass(frozen=True)
class DiscountPreparation:
    phone: str
    member_id: str
    benefit_key: str
    activity_id: str
    sku_id: str
    period: str
    price_cents: int
    agreement: str
    page_url: str


def _official_link(value, fallback):
    if not isinstance(value, str) or not value:
        return fallback
    try:
        parts = urlsplit(urljoin(ORIGIN, value))
    except ValueError:
        return fallback
    if (parts.scheme != 'https' or not (parts.hostname or '').endswith('.10086.cn')
            or parts.netloc != parts.hostname or parts.path == '/activity/transit/transferDownload.html'):
        return fallback
    params = [(key, value) for key, value in parse_qsl(parts.query) if key in PUBLIC_PARAMETERS]
    return urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(params), ''))


def _public_id(value):
    candidate = str(value or '')
    return candidate if re.fullmatch(r'[A-Za-z0-9_-]{1,80}', candidate) else ''


def _market_verification_url(value):
    if not isinstance(value, str) or re.search(r'[\x00-\x20\x7f\\]', value):
        return None
    try:
        parts = urlsplit(value)
    except ValueError:
        return None
    routes = {'/voiceCaptcha', '/smsCaptcha', '/imgCaptcha', '/wordCaptcha', '/idiomCaptcha',
              '/identityCaptcha', '/faceVerify', '/riskVerify', '/puzzleVerify'}
    if ((parts.scheme, parts.netloc, parts.path) == ('https', 'dev.coc.10086.cn', '/coc3/gr/static-2c/risk-verify/')
            and parts.fragment.partition('?')[0] in routes):
        return value
    return None


def _count(value):
    text = str(value)
    return int(text) if re.fullmatch(r'[0-9]{1,8}', text) else None


def _product_agreement(detail):
    content = detail.get('serviceAgreementContent') or detail.get('priceExplain') or ''
    return ' '.join(unescape(re.sub(r'<[^>]+>', ' ', str(content))).split())


def _starbucks_signed_headers(token, *, nonce=None):
    timestamp = str(time.time_ns() // 1_000_000)
    nonce = secrets.token_hex(8) if nonce is None else nonce
    signature = md5(f'{timestamp}{STARBUCKS_SIGNATURE_SALT}{nonce}'.encode('ascii')).hexdigest()
    return {
        'Accept': 'application/json, text/plain, */*',
        'Content-Type': 'application/json;charset=UTF-8',
        'innerToken': token,
        'token': token,
        'timestamp': timestamp,
        'randomstr': nonce,
        'signature': signature,
    }


def _rights_ciphertext(payload):
    body = json.dumps(payload, ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode('utf-8')
    padder = padding.PKCS7(128).padder()
    encryptor = Cipher(algorithms.AES(STARBUCKS_ORDER_KEY), modes.ECB()).encryptor()
    return b64encode(encryptor.update(padder.update(body) + padder.finalize()) + encryptor.finalize()).decode('ascii')


def _market_encrypt(value, key):
    body = value.encode('utf-8')
    cipher = Cipher(algorithms.AES(key), modes.CBC(key)).encryptor()
    return b64encode(cipher.update(body + b'\0' * (-len(body) % 16)) + cipher.finalize()).decode('ascii')


def _list_members(data, *, include_source=False):
    rows = data.get('vipInfoList')
    if not isinstance(rows, list):
        raise MemberBenefitsError('官方没有返回会员清单，请稍后刷新。', 'MEMBER_FORMAT')
    members = []
    for member in rows:
        if not isinstance(member, dict):
            continue
        member_id = _public_id(member.get('memberId'))
        if not member_id:
            continue
        member_link = ENTRY + '&' + urlencode({'memberId': member_id})
        benefits = []
        for item in member.get('activityInfoList') or []:
            name = str(item.get('activityShowName') or '')
            if '星巴克礼包' in name:
                kind, fallback = '礼包', STARBUCKS
            elif '福袋' in name:
                kind, fallback = '福袋', member_link
            elif re.search(r'[五5]折购', name):
                kind, fallback = '五折购', member_link
            else:
                continue
            activity_id = _public_id(item.get('activityId'))
            campus = member_id == CAMPUS_MEMBER and activity_id == CAMPUS_ACTIVITY and kind == '福袋'
            platinum = member_id == PLATINUM_MEMBER and activity_id == PLATINUM_ACTIVITY and kind == '福袋'
            folder_id = _public_id(item.get('folderId'))
            key = sha256(f'{activity_id}|{folder_id}|{name}'.encode()).hexdigest()[:24]
            source = member.get('skuSimpleVoList' if folder_id else 'activityProductList') or []
            offers = []
            if activity_id:
                for offer in member.get('activityProductList') or []:
                    if _public_id(offer.get('aid')) != activity_id:
                        continue
                    title = str(offer.get('showName') or offer.get('name') or '')
                    price = _count(offer.get('price'))
                    if title:
                        offers.append({'name': title[:120], 'price_cents': price})
            benefit = {
                'key': key, 'can_inspect': kind == '礼包' or bool(activity_id or folder_id or offers),
                'name': name[:120], 'kind': kind, 'remaining': _count(item.get('monthRemainTime')),
                'claimed': str(item.get('status')) == '2', 'offers': offers[:12],
                'url': CAMPUS_ENTRY + '&memberId=' + CAMPUS_MEMBER if campus else _official_link(item.get('activityUrl'), fallback),
            }
            if campus or platinum:
                benefit['claim_flow'] = 'campus'
            if kind == '福袋' and (member_id == GUIZHOU_PLATINUM_MEMBER
                                  or (member_id, activity_id) == GUIZHOU_SUPERMARKET_GIFT_BAG):
                benefit['can_inspect'] = False
                benefit['claim_hint'] = GUIZHOU_GIFT_BAG_HINT
            if include_source:
                benefit['_source'] = {
                    'activity_id': activity_id, 'folder_id': folder_id,
                    'mark_type': str(item.get('markType', '')),
                    'ordered_ids': tuple(dict.fromkeys(sku for value in item.get('orderSkuList') or []
                                                       if (sku := _public_id(value)).isdigit())),
                    'status': str(item.get('status')),
                    'offers': [offer for offer in source
                               if activity_id and _public_id(offer.get('aid')) == activity_id],
                }
            benefits.append(benefit)
        members.append({
            'id': member_id, 'name': str(member.get('vipName') or member.get('showName') or '会员')[:120],
            'benefits': benefits, 'url': member_link,
        })
    return members


class MemberBenefits(StarbucksMixin, SuixinMixin, CampusMixin, DiscountMixin):
    def __init__(self, credentials, cache, *, session_factory=None, app_factory=AppLoginSession.from_credentials,
                 recover=None, campus_protocol=None):
        self.credentials, self.cache = credentials, cache
        self.session_factory = session_factory or (lambda: requests.Session(impersonate='chrome', trust_env=False))
        self.app_factory = app_factory
        self.recover = recover
        self.campus_protocol = campus_protocol or CampusRiskProtocol(cache.storage)
        self.claim_lock = RLock()
        self.claims = {}
        self.claim_storage = cache.storage
        self.claim_results = self.claim_storage.load_activity_data(STARBUCKS_CLAIMS) if self.claim_storage else None
        self.claim_results = self.claim_results or {}
        self.suixin_operations = {}
        self.suixin_results = (self.claim_storage.load_activity_data(SUIXIN_CLAIMS) or {}) if self.claim_storage else {}
        self.campus_operations = {}
        self.campus_prepared = {}
        self.campus_results = (self.claim_storage.load_activity_data(CAMPUS_CLAIMS) or {}) if self.claim_storage else {}
        self.discount_operations = {}
        self.discount_prepared = {}
        self.discount_results = (self.claim_storage.load_activity_data(DISCOUNT_CLAIMS) or {}) if self.claim_storage else {}
        self.availability = (self.claim_storage.load_activity_data(MEMBER_AVAILABILITY) or {}) if self.claim_storage else {}

    def busy_login(self, login_id):
        with self.claim_lock:
            active_states = {'sending', 'sent', 'submitting', 'verification'}
            if self.claims.get(login_id, {}).get('state') in active_states:
                return True
            if any(op.get('state') in active_states for key, op in self.campus_operations.items()
                   if key == login_id or (isinstance(key, tuple) and key[0] == login_id)):
                return True
            if self.discount_operations.get(login_id, {}).get('state') in active_states:
                return True
            if any(op.get('state') in active_states for op in self.suixin_operations.values()
                   if isinstance(op, dict) and op.get('login_id') == login_id):
                return True
            return False

    def forget(self, login_id):
        if self.busy_login(login_id):
            raise MemberBenefitsError('该账号正在会员权益验证或领取中，请完成后退出。', 'MEMBER_CLAIM_BUSY', 409)
        with self.claim_lock:
            self.claims.pop(login_id, None)
            self.campus_prepared.pop(login_id, None)
            for key in [k for k in self.campus_operations if k == login_id or (isinstance(k, tuple) and k[0] == login_id)]:
                self.campus_operations.pop(key, None)
            self.discount_operations.pop(login_id, None)
            self.discount_prepared.pop(login_id, None)
            for key in [k for k, op in self.suixin_operations.items() if isinstance(op, dict) and op.get('login_id') == login_id]:
                self.suixin_operations.pop(key, None)
            if login_id in self.availability:
                updated = {k: v for k, v in self.availability.items() if k != login_id}
                if self.claim_storage:
                    self.claim_storage.save_activity_data(MEMBER_AVAILABILITY, updated)
                self.availability = updated
        for scope in (SESSION_SCOPE, SUIXIN_SCOPE, STARBUCKS_CLAIM_SCOPE):
            self.cache.forget(login_id, scope=scope)

    def busy_login(self, login_id):
        active_states = {'sending', 'sent', 'submitting', 'verification', 'sending_verification_sms', 'verification_sms'}
        with self.claim_lock:
            if (self.claims.get(login_id) or {}).get('state') in active_states:
                return True
            if any(op.get('state') in active_states for key, op in self.campus_operations.items()
                   if key == login_id or (isinstance(key, tuple) and key[0] == login_id)):
                return True
            if (self.discount_operations.get(login_id) or {}).get('state') in active_states:
                return True
            if (self.suixin_operations.get(login_id) or {}).get('state') in active_states:
                return True
            return False

    def forget(self, login_id):
        with self.claim_lock:
            if self.busy_login(login_id):
                raise MemberBenefitsError('该账号正在领取会员权益或短信验证中，请完成后退出。', 'MEMBER_CLAIM_BUSY', 409)
            self.claims.pop(login_id, None)
            self.campus_prepared.pop(login_id, None)
            for key in [k for k in self.campus_operations if k == login_id or (isinstance(k, tuple) and k[0] == login_id)]:
                self.campus_operations.pop(key, None)
            self.discount_prepared.pop(login_id, None)
            self.discount_operations.pop(login_id, None)
            self.suixin_operations.pop(login_id, None)
            if login_id in self.availability:
                updated_avail = {k: v for k, v in self.availability.items() if k != login_id}
                if self.claim_storage:
                    self.claim_storage.save_activity_data(MEMBER_AVAILABILITY, updated_avail)
                self.availability = updated_avail
            for attr, scope in (('claim_results', STARBUCKS_CLAIMS), ('campus_results', CAMPUS_CLAIMS),
                                ('discount_results', DISCOUNT_CLAIMS), ('suixin_results', SUIXIN_CLAIMS)):
                current = getattr(self, attr)
                filtered = {k: v for k, v in current.items()
                            if k != login_id and not str(k).startswith((login_id + ':', login_id + '|'))}
                if len(filtered) != len(current):
                    if self.claim_storage:
                        self.claim_storage.save_activity_data(scope, filtered)
                    setattr(self, attr, filtered)
        for scope in (SESSION_SCOPE, SUIXIN_SCOPE, STARBUCKS_CLAIM_SCOPE):
            self.cache.forget(login_id, scope=scope)

    def _request(self, session, method, path, **kwargs):
        try:
            response = session.request(method, ORIGIN + path, timeout=(7, 18), allow_redirects=False, **kwargs)
        except RequestException as error:
            raise MemberBenefitsError('暂时无法连接官方会员权益。', 'MEMBER_NETWORK') from error
        if response.status_code != 200:
            return self._official_result(path, response.status_code, None)
        try:
            value = response.json()
        except ValueError as error:
            raise MemberBenefitsError('官方会员权益响应格式有误。', 'MEMBER_FORMAT') from error
        return self._official_result(path, response.status_code, value)

    def _official_result(self, path, status_code, value):
        market_order = path == CAMPUS_ORDER
        if status_code == 429:
            raise MemberBenefitsError('官方请求频繁，请稍后再试。', 'MEMBER_RATE_LIMIT', 429)
        if path in (CAMPUS_ORDER, SUIXIN_ORDER) and 300 <= status_code < 400:
            raise MemberBenefitsError('领取提交后收到跳转，官方结果待核对。', 'MEMBER_ORDER_REDIRECT', 502)
        if status_code == 401 or 300 <= status_code < 400:
            raise MemberBenefitsError('会员权益会话已失效。', 'MEMBER_SESSION_EXPIRED', 401)
        if status_code != 200 and not (market_order and 200 < status_code < 300):
            raise MemberBenefitsError('官方会员权益暂时未返回数据。', 'MEMBER_HTTP')
        if market_order and status_code == 200 and value is None:
            return None
        if not isinstance(value, dict):
            raise MemberBenefitsError('官方会员权益响应格式有误。', 'MEMBER_FORMAT')
        code = (str(value.get('resultCode', value.get('code', ''))) if market_order else
                str(value.get('code', value.get('resultCode', ''))))
        data = value.get('data')
        order_request = path in (SUIXIN_ORDER, SUIXIN_PUBLIC + 'orderRightsWithSmsByEncrypt', CAMPUS_ORDER)
        sms_request = path.endswith('/sms/sendSmsCode') or path in (CAMPUS_SMS, SUIXIN_VERIFICATION_SMS)
        challenge = isinstance(data, dict) and data.get('risk')
        verification_url = _market_verification_url(data.get('url')) if market_order and challenge else None
        if market_order and (value.get('explain') == 'SCORE_REFUSE' or
                             isinstance(data, dict) and data.get('explain') == 'SCORE_REFUSE'):
            message = '官方设备校验未通过，本次领取未获确认。'
            if '频繁' in str(value.get('msg') or value.get('message') or ''):
                message += '官方提示访问过于频繁，请稍后再试。'
            reason = _public_id(code)
            if reason:
                message += f'（{reason}）'
            raise MemberBenefitsError(message, 'MEMBER_CAMPUS_DEVICE_REFUSED', 409, verification_url=verification_url)
        if path == SUIXIN_ORDER and (challenge or code in ('10', '40003', '40013')):
            fields = data if isinstance(data, dict) else {}
            risk_info = fields.get('riskInfo')
            url = _market_verification_url(fields.get('url'))
            if not url and isinstance(risk_info, dict):
                url = _market_verification_url(risk_info.get('riskUrl'))
            needs_sms = not url and code in ('40003', '40013')
            message = '官方要求进行额外的 6 位短信验证。' if needs_sms else (
                '官方要求进一步验证，本次领取尚未完成。' if url else '官方要求进一步验证，但未提供可打开的验证链接。')
            error = MemberBenefitsError(message, 'MEMBER_VERIFICATION', 409, verification_url=url,
                                        verification_sms=needs_sms)
            error.business_unique_id = _public_id(fields.get('businessUniqueId'))
            raise error
        if code == '10' or (order_request and (code in ('40003', '40013') or challenge)):
            message = '官方要求验证，请在中国移动 APP 处理。'
            if path == CAMPUS_ORDER:
                reason = re.sub(r'[^A-Za-z0-9_-]', '', code)[:24]
                if isinstance(data, dict) and data.get('explain') == 'ORDER_REFUSE':
                    message = '官方拒绝领取，本月订购次数可能已达上限。请刷新核对领取记录。'
                    verification_url = None
                else:
                    message = ('官方要求进一步验证，本次领取未获确认。' if verification_url else
                               '官方未返回可打开的验证入口，本次领取未获确认。')
                if reason:
                    message += f'（{reason}）'
            raise MemberBenefitsError(message, 'MEMBER_VERIFICATION', 409, verification_url=verification_url)
        if code == '100026' and path == SUIXIN_PUBLIC + 'checkTokenAndBusinessType':
            raise MemberBenefitsError('官方未确认此账号已开通对应权益。', 'MEMBER_NOT_ELIGIBLE', 409)
        if code in ('40006', '-516', '926') or (code == '100002' and path.startswith((PRODUCTS, SUIXIN_PUBLIC))):
            raise MemberBenefitsError('官方会员权益会话已失效。', 'MEMBER_SESSION_EXPIRED', 401)
        if code in ('999', '-800', '429') or (order_request and any(
                '请求频繁' in str(value.get(field) or '') or '访问过于频繁' in str(value.get(field) or '')
                for field in ('message', 'msg'))):
            raise MemberBenefitsError('官方请求频繁，请稍后再试。', 'MEMBER_RATE_LIMIT', 429)
        if path in (CAMPUS_ORDER, SUIXIN_ORDER) and code == '-1006':
            raise MemberBenefitsError('验证码错误，请核对短信后重新输入。', 'MEMBER_SMS_INVALID', 409)
        if sms_request and code == '40001':
            raise MemberBenefitsError('官方拒绝发送验证码（40001，请求参数错误）。本次尚未进入短信验证。',
                                      'MEMBER_SMS_BAD_REQUEST', 409)
        if market_order and code == '0' and 'resultCode' not in value:
            raise MemberBenefitsError('官方订单回执缺少有效结果码。', 'MEMBER_FORMAT')
        if code and code != '0' and (order_request or sms_request):
            public_code = _public_id(code)
            suffix = f'（{public_code}）' if public_code else ''
            reason = re.sub(r'[^\u4e00-\u9fff，。！？、：；（） ]', '', str(value.get('message') or value.get('msg') or ''))[:80]
            message = f'官方未通过本次请求{suffix}。'
            if reason:
                message += reason
            raise MemberBenefitsError(message, 'MEMBER_CLAIM_REJECTED', 409)
        if code not in ('0', '200'):
            raise MemberBenefitsError('官方暂未返回会员权益，请稍后查询。', 'MEMBER_UPSTREAM')
        return data

    def _login(self, session, snapshot, *, business_type='RIGHTS_MARKET', token_header='phone', starbucks_claim=False):
        cookie = snapshot.get('cookie') or ''
        if not re.search(r'(?:^|;)\s*JSESSIONID=', cookie, re.I):
            raise MemberBenefitsError('请先在账号管理恢复 APP 登录。', 'MEMBER_LOGIN_REQUIRED', 401)
        ticket = cookie
        if starbucks_claim:
            try:
                ticket, cookie = self._starbucks_ticket(snapshot)
            except MemberBenefitsError as error:
                if error.code != 'MEMBER_LOGIN_REQUIRED' or self.recover is None:
                    raise
                try:
                    self.recover(snapshot)
                except AppLoginError as recovery_error:
                    required = getattr(recovery_error, 'login_required', False)
                    code, status = ('MEMBER_LOGIN_REQUIRED', 401) if required else ('MEMBER_APP_TICKET_FAILED', 409)
                    raise MemberBenefitsError(str(recovery_error), code, status) from recovery_error
                updated = self.credentials(snapshot['id'])
                if not updated or updated['phone'] != snapshot['phone']:
                    raise MemberBenefitsError('账号已退出，请重新选择账号。', 'MEMBER_ACCOUNT_NOT_FOUND', 404)
                ticket, cookie = self._starbucks_ticket(updated)
        data = self._request(session, 'POST', AUTH, json={
            'ticket': ticket, 'ticketType': 11, 'businessType': business_type, 'wxoaType': '',
            'm1': '', 'm2': '', 's1': '', 's2': '', 'from': '', 'jsid': cookie,
            **({'smsCode': ''} if business_type == 'NEW_RIGHTS_PORTAL' else {}),
        })
        phone = snapshot['phone']
        if (not isinstance(data, dict) or not isinstance(data.get('token'), str) or not data['token']
                or data.get('mobileMask') != phone[:3] + '****' + phone[-4:]):
            raise MemberBenefitsError('官方认证未确认当前账号身份。', 'MEMBER_ACCOUNT_MISMATCH', 409)
        session.headers[token_header] = data['token']
        return {}

    def _products(self, session, *, include_source=False):
        try:
            return self._fetch_products(session, include_source=include_source)
        except MemberBenefitsError as error:
            if error.code != 'MEMBER_SESSION_EXPIRED' or not self.cache.recover(session):
                raise
        return self._fetch_products(session, include_source=include_source)

    def _fetch_products(self, session, *, include_source=False):
        payload = {'token': session.headers['phone'], 'channelId': '100000120'}
        rules = self._request(session, 'POST', PRODUCTS + 'bizInfo/get', json=payload)
        if rules is None:
            return []
        if not isinstance(rules, list):
            raise MemberBenefitsError('未能核对全网随心系。', 'MEMBER_FORMAT')
        types = {str(row['bizType']): row for row in rules if row.get('bizType') is not None}
        if not types:
            return []
        goods = self._request(session, 'POST', PRODUCTS + 'goodsInfo/get',
                              json={**payload, 'bizTypeList': [row['bizType'] for row in types.values()]})
        if goods is None:
            return []
        if not isinstance(goods, list):
            raise MemberBenefitsError('未能核对全网随心系。', 'MEMBER_FORMAT')
        result = []
        for item in goods:
            rule = types.get(str(item.get('bizType')))
            if rule is None or str(item.get('isOrder')) not in ('0', '4'):
                continue
            row = {**item, **rule}
            name = str(row.get('bizName') or '')
            if '全网随心' not in name:
                continue
            remaining = _count(row.get('currentRemainNum')) if str(row['isOrder']) == '0' else None
            if remaining is None:
                status, label = 'unknown', '领取状态未核实'
            elif remaining == 0:
                status, label = 'claimed', '已领取'
            else:
                status, label = 'available', f'剩余 {remaining} 次'
            product = {
                'key': str(item['bizType']), 'name': name[:120],
                'detail': str(row.get('subtitle') or '')[:160],
                'claim_status': status, 'claim_label': label, 'remaining': remaining,
            }
            if include_source:
                link = str(row.get('receiveUrl') or '')
                page, _, fragment = link.partition('#')
                product['_public_catalogue'] = (page.partition('?')[0] == SUIXIN_PORTAL
                                                and fragment.partition('?')[0] == '/rightsbaw')
            result.append(product)
        return result

    @contextmanager
    def _connected(self, login_id, *, rights_entry=None, starbucks_claim=False):
        snapshot = self.credentials(login_id)
        if snapshot is None:
            raise MemberBenefitsError('请选择共享账号池中的账号。', 'MEMBER_ACCOUNT_NOT_FOUND', 404)
        snapshot = {**snapshot, 'id': login_id}
        scope, entry, business_type, token_header = (
            (SUIXIN_SCOPE, rights_entry, 'NEW_RIGHTS_PORTAL', 'innerToken') if rights_entry else
            (SESSION_SCOPE, ENTRY, 'RIGHTS_MARKET', 'phone')
        )
        if starbucks_claim:
            scope = STARBUCKS_CLAIM_SCOPE
        with self.session_factory() as session:
            session.headers.update({'User-Agent': APP_UA, 'Origin': ORIGIN, 'Referer': entry,
                                    'Accept': 'application/json'})
            self.cache.connect(scope, snapshot, session,
                               lambda: self._login(session, snapshot, business_type=business_type,
                                                   token_header=token_header, starbucks_claim=starbucks_claim),
                               headers=(token_header,))
            yield session
            self.cache.sync(session)

    def _read(self, session, path, *, recover=True, referer=None, **params):
        params['t'] = int(time.time())
        headers = {'Referer': referer} if referer else None
        try:
            return self._request(session, 'GET', path, params=params, headers=headers)
        except MemberBenefitsError as error:
            if not recover or error.code != 'MEMBER_SESSION_EXPIRED' or not self.cache.recover(session):
                raise
        return self._request(session, 'GET', path, params=params, headers=headers)

    def _catalog(self, session, *, recover=True):
        data = self._read(session, CATALOG, recover=recover, requestSource=1)
        if not isinstance(data, dict):
            raise MemberBenefitsError('未能读取官方会员清单。', 'MEMBER_FORMAT')
        return data

    def query(self, login_id):
        with self._connected(login_id) as session:
            try:
                products, product_note = self._products(session, include_source=True), ''
            except MemberBenefitsError as error:
                if error.code == 'MEMBER_SESSION_EXPIRED' or 'phone' not in session.headers:
                    raise
                products, product_note = [], str(error)
            # An expired session can return a successful-looking guest catalogue.
            members = _list_members(self._catalog(session), include_source=True)
            claimed_names = {}
            lookup_claimed_names = True
            for member in members:
                for benefit in member['benefits']:
                    if (benefit['kind'] != '礼包' and benefit['can_inspect']
                            and not benefit['claimed'] and benefit['remaining'] != 0):
                        try:
                            benefit['selection'] = self._benefit_offers(session, benefit, member['id'])
                        except MemberBenefitsError as error:
                            benefit['selection_error'] = str(error)
                    if benefit.get('claim_flow') == 'campus':
                        with self.claim_lock:
                            pending = self.campus_results.get(self._gift_bag_result_key(login_id, member['id']), {})
                        if pending.get('period') == self._starbucks_period():
                            if pending['sku_id'] in benefit['_source']['ordered_ids']:
                                benefit['claimed'] = True
                            elif not benefit['claimed']:
                                benefit.update(claim_pending=True, status_message='已有领取提交记录，请刷新核对官方状态。')
                    if benefit['kind'] == '五折购':
                        discount_key = self._discount_result_key(
                            login_id, member['id'], benefit['_source']['activity_id'])
                        with self.claim_lock:
                            pending = self.discount_results.get(discount_key, {})
                        if pending.get('period') == self._starbucks_period():
                            if pending['sku_id'] in benefit['_source']['ordered_ids']:
                                benefit['claimed'] = True
                            elif not benefit['claimed']:
                                benefit.update(claim_pending=True,
                                               status_message='已有订购提交记录，请刷新核对官方状态。')
                    source = benefit.pop('_source')
                    if benefit['claimed'] and benefit['kind'] != '礼包':
                        for offer in source['offers']:
                            sku = _public_id(offer.get('skuid'))
                            if sku in source['ordered_ids'] and (name := offer.get('showName') or offer.get('name')):
                                claimed_names[sku] = str(name)[:120]
                        for sku in source['ordered_ids']:
                            if not lookup_claimed_names or sku in claimed_names:
                                continue
                            claimed_names[sku] = ''
                            try:
                                detail = self._read(session, PRODUCT_DETAIL, recover=False, id=sku, isNeedDesc='false')
                            except MemberBenefitsError as error:
                                lookup_claimed_names = error.code not in ('MEMBER_RATE_LIMIT', 'MEMBER_SESSION_EXPIRED')
                            else:
                                if isinstance(detail, dict) and _public_id(detail.get('id')) == sku:
                                    claimed_names[sku] = str(detail.get('showName') or detail.get('name') or '')[:120]
                        benefit['claimed_products'] = list(dict.fromkeys(
                            claimed_names[sku] for sku in source['ordered_ids'] if claimed_names.get(sku)))
                if member['id'] == GUIZHOU_PLATINUM_MEMBER and not any(
                        benefit['kind'] == '福袋' for benefit in member['benefits']):
                    member['benefits'].append({
                        'key': 'guizhou-platinum-gift', 'kind': '福袋', 'name': '权益福袋',
                        'remaining': None, 'claimed': False, 'can_inspect': False, 'offers': [],
                        'claim_hint': GUIZHOU_GIFT_BAG_HINT,
                    })
        starbucks = [benefit for member in members for benefit in member['benefits'] if benefit['kind'] == '礼包']
        if starbucks:
            status = self._starbucks_status(login_id)
            for benefit in starbucks:
                benefit.update(status)
        products = [self._suixin_details(login_id, product) for product in products]
        unclaimed = [benefit for member in members for benefit in member['benefits']
                     if benefit['kind'] not in ('礼包', '五折购') and not benefit['claimed']
                     and not benefit.get('claim_pending')]
        other_count = sum(benefit['remaining'] or 0 for benefit in unclaimed if benefit.get('claim_flow') != 'campus')
        gift_counts = {'campus': 0, 'platinum': 0}
        for member in members:
            field = 'platinum' if member['id'] == PLATINUM_MEMBER else 'campus'
            gift_counts[field] += sum(benefit['remaining'] or 0 for benefit in member['benefits']
                                      if benefit.get('claim_flow') == 'campus' and not benefit['claimed']
                                      and not benefit.get('claim_pending'))
        other_count += sum(product['remaining'] or 0 for product in products if product['claim_status'] == 'available')
        starbucks_count = max((benefit['remaining'] for benefit in starbucks if benefit.get('available')), default=0)
        with self.claim_lock:
            period = self._starbucks_period()
            records = {key: row for key, row in self.availability.items() if row['period'] == period}
            result = self.claim_results.get(login_id, {})
            if result.get('period') == period:
                starbucks_count = 0
            for member_id, field in ((CAMPUS_MEMBER, 'campus'), (PLATINUM_MEMBER, 'platinum')):
                if self.campus_results.get(self._gift_bag_result_key(login_id, member_id), {}).get('period') == period:
                    gift_counts[field] = 0
            records[login_id] = {'period': period, 'other_claims': other_count, 'starbucks': starbucks_count,
                                 **gift_counts}
            self._save_availability(records)
        return {'members': members, 'products': products, 'product_note': product_note}

    def _save_availability(self, records):
        if records == self.availability:
            return
        if self.claim_storage:
            self.claim_storage.save_activity_data(MEMBER_AVAILABILITY, records)
        self.availability = records

    @staticmethod
    def _discount_result_key(login_id, member_id, activity_id):
        return '|'.join((login_id, member_id, activity_id))

    @staticmethod
    def _gift_bag_result_key(login_id, member_id):
        return login_id if member_id == CAMPUS_MEMBER else f'{login_id}|{member_id}'

    def available_counts(self, account_ids):
        period = self._starbucks_period()
        with self.claim_lock:
            # Old 'other' totals include discounts and cannot be separated until the account is queried again.
            return {key: row.get('other_claims', 0) + row['starbucks'] + row.get('campus', 0) + row.get('platinum', 0)
                    for key, row in self.availability.items() if key in account_ids and row['period'] == period}

    def available_count(self, account_ids):
        return sum(self.available_counts(account_ids).values())

    def _account_rights(self, login_id, business_type, *, entry, rule_chain=None):
        with self._connected(login_id, rights_entry=entry) as session:
            return self._read_account_rights(session, business_type, rule_chain)

    def _read_account_rights(self, session, business_type, rule_chain):
        try:
            return self._fetch_account_rights(session, business_type, rule_chain)
        except MemberBenefitsError as error:
            if error.code != 'MEMBER_SESSION_EXPIRED' or not self.cache.recover(session):
                raise
        return self._fetch_account_rights(session, business_type, rule_chain)

    def _fetch_account_rights(self, session, business_type, rule_chain):
        token = session.headers['innerToken']
        params = {'businessType': business_type, 'token': token}
        headers = {'token': token}
        if rule_chain:
            self._request(session, 'POST', SUIXIN_PUBLIC + 'checkTokenAndBusinessType', headers=headers, json=params)
        activities = self._request(session, 'POST', SUIXIN_PUBLIC + 'getActIds', headers=headers, json=params)
        if not isinstance(activities, list):
            raise MemberBenefitsError('官方未返回当前账号的权益活动。', 'MEMBER_FORMAT')
        options = []
        activity_by_id = {activity_id: activity for activity in activities
                          if (activity_id := _public_id(activity.get('actId')))}
        for activity_id, activity in activity_by_id.items():
            catalogue = self._request(session, 'POST', SUIXIN_PUBLIC + 'geRightsList',
                                      headers=headers, json={**params, 'actId': activity_id})
            if rule_chain and str((catalogue or {}).get('ruleChainId')) != rule_chain:
                continue
            for floor in (catalogue or {}).get('floorInfoList') or []:
                remaining = _count(floor.get('currentRemainNum'))
                for offer in floor.get('goodsList') or []:
                    if name := offer.get('goodsName'):
                        price = str(offer.get('discountPrice', ''))
                        order_status = str(offer.get('goodsOrderStat'))
                        option = {
                            'name': str(name)[:120],
                            'detail': str(floor.get('floorName') or activity.get('actName') or '')[:80],
                            'price': price if re.fullmatch(r'[0-9]{1,8}(?:\.[0-9]{1,2})?', price) else None,
                            'remaining': remaining,
                            'claimed': order_status == '2',
                            'available': remaining is not None and remaining > 0 and order_status == '1',
                        }
                        if rule_chain == STARBUCKS_COUPON_RULE or business_type == SUIXIN_BUSINESS_TYPE:
                            if rule_chain == STARBUCKS_COUPON_RULE:
                                option['claimed'] = {'1': False, '2': True}.get(order_status)
                            sku_id = _public_id(offer.get('skuId'))
                            option['_order'] = {
                                'accountType': str(offer.get('accountType') or ('MOBILE' if rule_chain else '')),
                                'goodsName': option['name'],
                                'goodsId': _public_id(offer.get('goodsId')),
                                'skuId': int(sku_id) if sku_id.isdigit() else None,
                                'actId': activity_id,
                                'corGoodsId': _public_id((catalogue or {}).get('corGoodsId') or activity.get('corGoodsId')),
                                'businessType': business_type,
                            }
                        if business_type == SUIXIN_BUSINESS_TYPE:
                            order = option['_order']
                            option['id'] = sha256(json.dumps([order[key] for key in
                                ('actId', 'corGoodsId', 'goodsId', 'skuId')]).encode()).hexdigest()[:24]
                            option['_agreement'] = _product_agreement({'serviceAgreementContent': offer.get('goodsDescrip')})
                        options.append(option)
        return options

