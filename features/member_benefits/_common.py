"""Shared constants, errors, dataclasses, and stateless helpers for member benefits."""
from base64 import b64encode
from dataclasses import dataclass
from hashlib import md5, sha256
from html import unescape
import json
import re
import secrets
import time
from urllib.parse import parse_qsl, urlencode, urljoin, urlsplit, urlunsplit

from cryptography.hazmat.primitives import padding
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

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
