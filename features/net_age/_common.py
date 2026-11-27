"""Shared constants and stateless helpers for China Mobile net-age benefits."""
import re

from activities.coc_client import CocError, ORIGIN

PAGE_ID = '1879720710683729920'
CHANNEL = 'P00000001090'
ENTRY = f'{ORIGIN}/coc/web6/ageFeedbackV2/?pageId={PAGE_ID}&channelId={CHANNEL}'
APP_ENTRY = ENTRY + '&iteration=true'
CONFIG_URL = f'https://res.coc.10086.cn/res/cdn/coc1/fixedPath/{PAGE_ID}.js'
FLOW_IDS = ('1920407540822495232', '1920408316635406336', '1920408673400066048')
FLOW_CODES = ('130000006837', '130000006838', '130000006839')
MEMBER_ID = '1920404735896162304'
MEMBER_HISTORY_IDS = (MEMBER_ID, '1917144860071563264')
MEMBER_ALREADY_CLAIMED = '1000007087'
CLAIM_FAILED = '10'
FLOW_BUSY_NOTICE = '官方提示活动太火爆了，请稍后再试'
FLOW_FAILURE_NOTICE = '本次领取失败'
FLOW_PROBE_CODE = '123456'
ENCRYPTION_FAILED = '官方加密参数校验失败（10）'
BIRTHDAY_FAILURE_NOTICE = '官方返回领取失败（10）'
MEMBER_FAILURE_NO_ORDER = ENCRYPTION_FAILED
WASM_PROFILE = 'node-webview-v5'
PYTHON_PROFILE = 'python-net-age-v1'
MEMBER_PYTHON_PROFILE = 'python-net-age-member-v6'
BIRTHDAY_PYTHON_PROFILE = 'python-net-age-birthday-v1'
DEVICE_COOKIES_SCOPE = 'net-age-device-cookies'
AI_IDS = ('1920409168738979840', '1920410150969118720')
BIRTH_IDS = ('1920398686957129728', '1920402448994754560')
BIRTH_COUPONS = (
    ('phone', '话费充值满减券', '130000006303', 5, {str(count) * 6: count for count in range(1, 7)}),
    ('cinema', '电影票抵扣券', '200000043066', 30, {'1111': 1, '2222': 2, '3333': 1, '4444': 2}),
)
SURPRISE_ID = '16096'
SURPRISE_ENTRY = ORIGIN + '/coc3/canvas/rightsmarket-h5-canvas/online/wljxmh?channelCode=P00000122499'
SURPRISE_SCOPE = 'rights-market:net-age-surprise'
SURPRISE_LOTTERY = '/coc3/coc3-market-activity/cmpp-manage/lottery/'
SURPRISE_DRAWS_SCOPE = 'net-age-surprise-draws'
SURPRISE_UA = ('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
               '(KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36')
ORDER_IDS = [*FLOW_IDS, *MEMBER_HISTORY_IDS, *AI_IDS, *BIRTH_IDS]
BADGE_GROUPS = ('member', 'birthday')
BADGE_ORDER_IDS = [*MEMBER_HISTORY_IDS, *BIRTH_IDS]
AVAILABILITY_SCOPE = 'net-age-availability'
RETRY_GROUPS = ('flow', 'member', 'birthday')
_EXCHANGE_SENSITIVE_KEYS = frozenset({
    'cookie', 'set-cookie', 'user-token', 'authorization', 'phone', 'mobile',
    'token', 'coc-aurora', 'coc-meteor', 'accesstoken', 'smscode', 'risktoken',
    'jsessionid', 'uid',
})

# Product-code aliases also appear in order history when an offer is replaced.
AI_OFFERS = (
    ('tools', 'AI 工具', '1920409785622544384', ('200000043068', '200000046591')),
    ('create', 'AI 创作', '1943612386680303616', ('200000043097', '200000043072', '200000046593')),
    ('sport', 'AI 赛事', '1940714322694389760', ('200000043084', '200000034618', '200000046594')),
    ('call', 'AI 通话', '1940714322711166976', ('200000043095', '200000043067', '200000043069', '200000046592')),
)
AI_HIGH_SKUS = ('1920410151036227584', '1943612369417064448', '1940714346484817920', '1940714346509983744')
MEMBER_OFFERS = (
    ('new-call', '玩转新通话', '200000043094', '2102216125856206848', '67136', '1006'),
    ('migu-video', '咪咕视频', '200000043084', '2102310701592678400', '67164', '1007'),
    ('ringtone', '视频彩铃', '200000047332', '2102216125831041024', '67133', '1008'),
    ('migu-game', '咪咕游戏', '200000047333', '2102216125877178368', '67132', '1009'),
    ('cloud', '移动云盘', '200000047331', '2102216125889761280', '67134', '1010'),
    ('iqiyi', '爱奇艺', '200000034555', '1920407016246972416', '58876', '200000034555'),
    ('youku', '优酷视频', '200000034557', '1920407227344568320', '58878', '200000034557'),
    ('mango', '芒果 TV', '200000034564', '1920755073566576640', '59011', '200000034564'),
    ('bilibili', '哔哩哔哩', '200000034558', '2027191931370758144', '63992', '200000034558'),
    ('qq-music', 'QQ 音乐', '200000034571', '1920407115767119872', '58877', '200000034571'),
)
MEMBER_HISTORY_ALIASES = {
    'bilibili': (('2025999800006825',), ('2026483731145236480', '1917144860163837777', '1917144860163837952')),
}


def _order_rows(data, ids):
    grouped = data.get('activityOrderDTO') if isinstance(data, dict) else None
    if grouped is None and isinstance(data, dict) and str(data.get('total')) == '0':
        grouped = {}
    if not isinstance(grouped, dict):
        raise CocError('官方未返回完整领取记录', 'ORDER_FORMAT')
    rows = []
    for activity in ids:
        values = grouped.get(activity) or []
        if not isinstance(values, list) or any(not isinstance(row, dict) for row in values):
            raise CocError('官方返回的领取记录格式异常', 'ORDER_FORMAT')
        rows.extend({**row, 'activity_id': activity} for row in values)
    return rows


def _received(orders, offer):
    return any(row['activity_id'] in offer.get('history_ids', (offer['activity'],)) and
               (str(row.get('prizeId')) in offer['prizes'] or str(row.get('skuCode')) in offer['products']) for row in orders)


def _wrong_sms(error):
    return (error.code == CLAIM_FAILED and not any(text in str(error) for text in ('图形','图验','滑块'))
            and any(text in str(error) for text in ('验证码输入有误', '验证码错误'))
            or error.code == '1000009990' and '短信验证码校验失败' in str(error))


def _claim_error_details(error, sensitive_values):
    detail = error.internal_message
    for value in sensitive_values:
        if isinstance(value, str) and len(value) >= 4:
            detail = detail.replace(value, '***')
    detail = re.sub(r'(?<!\d)1[3-9]\d{9}(?!\d)', '***', detail)
    # Omit opaque identifiers and free-standing verification codes from the explanation.
    detail = re.sub(r'(?<![A-Za-z0-9])(?:[A-Za-z0-9_+/.=-]{24,}|[0-9]{6})(?![A-Za-z0-9])', '***', detail)
    detail = ' '.join(detail.split())[:200]
    details = {}
    if detail and detail.strip('！!。 ') != '领取失败':
        details['response_detail'] = detail
    if error.trace_id:
        details['trace_id'] = error.trace_id
    return details
