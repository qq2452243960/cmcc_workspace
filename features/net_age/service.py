"""China Mobile net-age benefits over the shared COC account session."""
from contextlib import contextmanager
from copy import deepcopy
from dataclasses import dataclass
from datetime import datetime
from http.client import HTTPException, HTTPSConnection
import json
import re
import secrets
import ssl
from threading import RLock
import time
from types import SimpleNamespace
from urllib.parse import urlsplit
from urllib.request import Request

from flask import jsonify, render_template, request

from activities.coc_client import ORIGIN, COC_SCOPE, CocClient, CocError
from activities.coc_slider import slide_position
from activities.net_age_protocol import MOBILE_APP_HEADERS, MOBILE_H5_HEADERS, MEMBER_H5_HEADERS, MEMBER_PROFILE, BIRTHDAY_PROFILE, PythonWheel
from activities.net_age_transport import NetAgeSession
from activities.net_age_member_state import MemberPageState, PREFIX as MEMBER_GIO_PREFIX
from activities.net_age_surprise_protocol import SurpriseWheel, SurpriseProtocolError, GETTOKEN_URL as SURPRISE_GETTOKEN
from workspace.feature_runtime import feature_running
from features.net_age.surprise_scheduler import SurpriseScheduler
from workspace.http_transport import requests
from recharge.cmcc import SHANGHAI, mask_phone
from ._client import NetAgeClient
from ._routes import register_net_age
from ._surprise import NetAgeSurpriseMixin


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


def _config():
    try:
        with requests.Session() as session:
            response = session.get(CONFIG_URL, params={'t': int(time.time() // 300)}, timeout=(5, 12))
            response.raise_for_status()
            match = re.search(r'\bconfigData\s*=\s*(\{[^\n]+\})', response.text)
        value = json.loads(match[1]) if match else {}
        if str(value.get('pageId')) != PAGE_ID:
            raise ValueError('unexpected page')
        return {key: item[key] for item in value['configItemList'] for key in item if key.startswith('configContent_')}
    except (requests.RequestsError, ValueError, KeyError, TypeError) as error:
        raise CocError('暂时无法核对官方领取配置，请稍后重试', 'CONFIG_FAILED') from error


@dataclass
class Verification:
    id: str
    client: object
    group: str
    offer: dict
    period: str
    deadline: float
    needs_slider: bool
    ordinate: int = 0
    challenge: str = ''
    access_token: str = ''
    sms_sent_at: float = 0
    sms_attempted_for_slider: bool = False
    retry: bool = False
    probe: bool = False
    probe_attempted: bool = False


class NetAge(NetAgeSurpriseMixin):
    def __init__(self, credentials, accounts, cache, storage, recover, *, now=None):
        self.credentials, self.accounts, self.cache, self.storage, self.recover = credentials, accounts, cache, storage, recover
        self.now = now or (lambda: datetime.now(SHANGHAI))
        self.lock = RLock()
        self.account_locks = {}
        self.pending = {}
        self.diagnostics = {}
        self.submissions = (storage.load_activity_data('net-age-submissions') or {}) if storage else {}
        self.availability = (storage.load_activity_data(AVAILABILITY_SCOPE) or {}) if storage else {}
        self.device_cookies=(storage.load_activity_data(DEVICE_COOKIES_SCOPE) or {}) if storage else {}
        self.surprise_draws=(storage.load_activity_data(SURPRISE_DRAWS_SCOPE) or {}) if storage else {}
        self.surprise_wheel_factory=SurpriseWheel

    def save_device_cookies(self, login_id, cookies):
        with self.lock:
            self.device_cookies={**self.device_cookies,login_id:cookies}
            if self.storage is not None:
                self.storage.save_activity_data(DEVICE_COOKIES_SCOPE,self.device_cookies)

    @contextmanager
    def connected(self, login_id):
        snapshot = self.credentials(login_id)
        app_auth = bool(self.cache is not None and snapshot is not None
                        and self.cache.load('net-age-ydrz', snapshot) is not None)
        client = NetAgeClient(lambda: self.credentials(login_id), self.cache, self.recover, app_auth=app_auth)
        try:
            yield client.connect()
        finally:
            client.close()

    def account_lock(self, login_id):
        with self.lock:
            return self.account_locks.setdefault(login_id, RLock())

    @staticmethod
    def period(group, now):
        return now.strftime('%Y' if group == 'birthday' else '%Y-%m')

    def mark(self, login_id, group, record):
        with self.lock:
            pending = {**self.submissions.get(login_id, {})}
            if record is None:
                pending.pop(group, None)
            else:
                pending[group] = record
            updated = {**self.submissions, login_id: pending}
            if self.storage:
                self.storage.save_activity_data('net-age-submissions', updated)
            self.submissions = updated

    def _prune_expired(self):
        now_mono = time.monotonic()
        expired = []
        with self.lock:
            for key, pending in list(self.pending.items()):
                if pending.deadline <= now_mono:
                    expired.append(self.pending.pop(key))
        for pending in expired:
            pending.client.close()

    def busy_login(self, login_id):
        self._prune_expired()
        with self.lock:
            pending = self.pending.get(login_id)
            return pending is not None and pending.deadline > time.monotonic()

    def close_verification(self, login_id):
        with self.lock:
            pending = self.pending.pop(login_id, None)
        if pending is not None:
            pending.client.close()

    def forget(self, login_id):
        if self.busy_login(login_id):
            raise CocError('该账号正在验证网龄权益，请完成后退出。', 'ACCOUNT_BUSY', 409)
        self.close_verification(login_id)
        with self.lock:
            self.diagnostics.pop(login_id, None)
            self.account_locks.pop(login_id, None)
            if login_id in self.submissions:
                updated = {k: v for k, v in self.submissions.items() if k != login_id}
                if self.storage:
                    self.storage.save_activity_data('net-age-submissions', updated)
                self.submissions = updated
            if login_id in self.availability:
                updated = {k: v for k, v in self.availability.items() if k != login_id}
                if self.storage:
                    self.storage.save_activity_data(AVAILABILITY_SCOPE, updated)
                self.availability = updated
            if login_id in self.device_cookies:
                updated = {k: v for k, v in self.device_cookies.items() if k != login_id}
                if self.storage:
                    self.storage.save_activity_data(DEVICE_COOKIES_SCOPE, updated)
                self.device_cookies = updated
            if login_id in self.surprise_draws:
                updated = {k: v for k, v in self.surprise_draws.items() if k != login_id}
                if self.storage:
                    self.storage.save_activity_data(SURPRISE_DRAWS_SCOPE, updated)
                self.surprise_draws = updated
            if self.storage is not None:
                if hasattr(self.storage, 'delete_activity_data'):
                    self.storage.delete_activity_data('net-age-crypto:' + login_id)
                else:
                    self.storage.save_activity_data('net-age-crypto:' + login_id, {})

    def record_diagnostic(self, login_id, stage, error):
        self.diagnostics[login_id] = {
            'stage': stage, 'code': error.code, 'message': str(error)[:300],
            'time': self.now().isoformat(),
        }

    def _sanitize_exchange(value):
        sensitive = {'cookie', 'set-cookie', 'user-token', 'authorization', 'phone', 'mobile', 'token'}
        if isinstance(value, dict):
            return {k: ('[redacted]' if str(k).lower() in sensitive else NetAge._sanitize_exchange(v))
                    for k, v in value.items()}
        if isinstance(value, list):
            return [NetAge._sanitize_exchange(item) for item in value]
        return value

    def save_crypto_exchange(self, login_id, client, *, probe=False):
        exchange = getattr(client, 'last_wheel_exchange', None)
        if self.storage is not None and isinstance(exchange, dict) and exchange:
            self.storage.save_activity_data('net-age-crypto:'+login_id,
                {'captured_at':self.now().isoformat(), 'diagnostic_only':probe,
                 'wheel_diagnostic':getattr(client, 'last_wheel_diagnostic', {}),
                 'exchange':self._sanitize_exchange(exchange)})

    def _save_availability(self, login_id, record):
        if record == self.availability.get(login_id):
            return
        updated = {**self.availability, login_id: record}
        if self.storage:
            self.storage.save_activity_data(AVAILABILITY_SCOPE, updated)
        self.availability = updated

    def available_counts(self, login_ids):
        now = self.now()
        month = now.strftime('%Y-%m')
        with self.lock:
            return {
                login_id: sum(
                    self.submissions.get(login_id, {}).get(group, {}).get('period') != self.period(group, now)
                    for group in record['groups']
                )
                for login_id, record in self.availability.items()
                if login_id in login_ids and record.get('month') == month and 'groups' in record
            }

    def check_availability(self, login_id):
        now = self.now()
        day = now.date().isoformat()
        with self.lock:
            record = self.availability.get(login_id, {})
            if record.get('attempt_day') == day or self.busy_login(login_id):
                return self.available_counts({login_id}).get(login_id)
        with self.connected(login_id) as client:
            rows = client.inspect(now, badges_only=True)['rows']
            count = self._record_availability(login_id, now, rows)
            with self.lock:
                current = self.availability.get(login_id, {})
                self._save_availability(login_id, {**current, 'attempt_day': day})
            return count

    @staticmethod
    def _can_prepare_again(group, row, record):
        if group not in RETRY_GROUPS or row['has_period_orders'] or record.get('accepted'):
            return False
        code = record.get('response_code')
        if group == 'birthday':
            return code in (CLAIM_FAILED, '1000008051')
        if group == 'flow':
            return code != MEMBER_ALREADY_CLAIMED
        if code == CLAIM_FAILED:
            return group == 'member' and record.get('wasm_profile') != MEMBER_PYTHON_PROFILE
        return code != MEMBER_ALREADY_CLAIMED

    def _record_availability(self, login_id, now, rows):
        with self.lock:
            available = [group for group in BADGE_GROUPS if rows[group]['available']]
            for group, row in rows.items():
                record = self.submissions.get(login_id, {}).get(group)
                if record and record['period'] == self.period(group, now):
                    if any(offer['received'] and (group in ('flow', 'member', 'birthday') or offer['id'] == record['choice'])
                           for offer in row['offers']):
                        self.mark(login_id, group, None)
                    elif group == 'member':
                        if record.get('accepted'):
                            name = next(name for key, name, *_ in MEMBER_OFFERS if key == record['choice'])
                            row.update(status='官方已受理', description=f'{name}领取记录待同步', recheck=True, available=False)
                        else:
                            status = '结果待确认'
                            reason = '本月暂未查到会员领取订单'
                            if row['has_period_orders']:
                                reason = '发现本月官方订单，会员名称待核对'
                            elif record.get('response_code') == MEMBER_ALREADY_CLAIMED:
                                reason = '官方提示请勿重复领取，会员记录待核对'
                            elif record.get('response_code') == CLAIM_FAILED:
                                status, reason = '上次领取失败', MEMBER_FAILURE_NO_ORDER
                                if detail := record.get('response_detail'):
                                    reason += f' · 官方说明 {detail}'
                                if trace_id := record.get('trace_id'):
                                    reason += f' · 追踪号 {trace_id}'
                            row.update(status=status, description=reason, recheck=True, available=False,
                                       retry_available=row['available'] and self._can_prepare_again(group, row, record))
                    elif group == 'flow':
                        has_orders = row['has_period_orders']
                        status = '结果待确认'
                        description = '已核对官方订单，本月暂未查到领取记录'
                        if has_orders:
                            description = row['description']
                        elif record.get('response_busy'):
                            status = '活动繁忙'
                            description = f'{FLOW_BUSY_NOTICE}。本月暂未查到领取记录'
                        elif record.get('response_code') == CLAIM_FAILED:
                            status = FLOW_FAILURE_NOTICE
                            description = ''
                        row.update(status=status, description=description,
                                   retry_available=row['available'] and self._can_prepare_again(group, row, record),
                                   recheck=True, available=False)
                    elif group == 'birthday':
                        status = '结果待确认'
                        description = '已查询官方订单，暂未查到领取记录'
                        if row['has_period_orders']:
                            description = row['description']
                        elif record.get('response_code') == MEMBER_ALREADY_CLAIMED:
                            description = '官方提示请勿重复领取，生日礼记录待核对'
                        elif record.get('response_code') == CLAIM_FAILED:
                            status = '上次领取失败'
                            description = BIRTHDAY_FAILURE_NOTICE
                            if detail := record.get('response_detail'):
                                description += f' · 官方说明 {detail}'
                            if trace_id := record.get('trace_id'):
                                description += f' · 追踪号 {trace_id}'
                        row.update(status=status, description=description, available=False, recheck=True,
                                   retry_available=row['available'] and self._can_prepare_again(group, row, record))
                    else:
                        row.update(status='结果待核对', available=False)
            previous = self.availability.get(login_id, {})
            stamp = now.isoformat()
            if stamp >= previous.get('checked_at', ''):
                self._save_availability(login_id, {'month': now.strftime('%Y-%m'), 'checked_at': stamp,
                    'attempt_day': max(now.date().isoformat(), previous.get('attempt_day', '')), 'groups': available})
            return self.available_counts({login_id}).get(login_id, 0)

    def status(self, login_id, client):
        now = self.now()
        value = client.inspect(now)
        value['available_count'] = self._record_availability(login_id, now, value['rows'])
        for row in value['rows'].values():
            row['offers'] = [{key: offer[key] for key in ('id', 'name', 'received', 'mode')} for offer in row['offers']]
        try:
            remaining = client.surprise_chances()
            surprise = {'status': f'专区剩余 {remaining} 次', 'section_remaining': remaining,
                        'description': '后台每日核对全部有效账号，按官方抽奖接口的实际可用次数自动抽取'}
        except CocError as error:
            surprise = {'status': '次数待查询', 'description': str(error)}
        value['rows']['surprise'] = surprise
        return value

    def _offer(self, client, login_id, group, choice, now, *, recover=True, retry=False):
        row = client.inspect(now, recover=recover)['rows'][group]
        offer = next((item for item in row['offers'] if item['id'] == choice and not item['received']), None)
        if not row['available'] or offer is None:
            raise CocError('当前选项不可领取，请刷新官方状态', 'NOT_AVAILABLE', 409)
        pending = self.submissions.get(login_id, {}).get(group, {})
        if (pending.get('period') == self.period(group, now)
                and not (retry and self._can_prepare_again(group, row, pending))):
            raise CocError('该权益有一笔结果待核对，请先刷新', 'SUBMISSION_PENDING', 409)
        client.post('activities/growth/verify/status', {}, recover=recover)
        return offer

    def begin(self, login_id, group, choice, *, retry=False, probe=False):
        if probe and group not in ('flow', 'member', 'birthday'):
            raise CocError('当前权益不支持不发短信验证', 'PROBE_UNSUPPORTED', 400)
        with self.account_lock(login_id):
            if self.busy_login(login_id):
                raise CocError('该账号有一笔正在验证的领取，请先完成或取消', 'ACCOUNT_BUSY', 409)
            self.close_verification(login_id)
            client = NetAgeClient(lambda: self.credentials(login_id), self.cache, self.recover,
                                  app_auth=group in ('flow', 'member', 'birthday'), **({
                                      'member':group=='member','birthday':group=='birthday',
                                      'device_cookies':self.device_cookies.get(login_id,[]),
                                      'save_device_cookies':lambda cookies:self.save_device_cookies(login_id,cookies)
                                  } if group in ('member','birthday') else {}))
            try:
                client.connect()
                now = self.now()
                offer = self._offer(client, login_id, group, choice, now, retry=retry or probe)
                if offer['mode'] == 'direct':
                    return self._submit(client, login_id, group, offer, self.period(group, now))
                needs_slider = group == 'member' or offer['activity'] == BIRTH_IDS[1]
                if group == 'flow':
                    provinces = str(_config().get('configContent_27', '')).split(',')
                    needs_slider = client.user.get('provinceCode') in {province.strip() for province in provinces}
                    if probe and needs_slider:
                        raise CocError('当前账号需要官方滑块，请先完成正常验证', 'SLIDER_REQUIRED', 409)
                    client.prepare_wheel(flow_slide_provinces=','.join(provinces), probe=probe)
                elif group in ('member','birthday'):
                    client.prepare_wheel()
                operation = Verification(secrets.token_urlsafe(18), client, group, offer, self.period(group, now),
                                         time.monotonic()+600, needs_slider, retry=retry, probe=probe)
                self.pending[login_id] = operation
                return {'operation': operation.id, 'needs_slider': needs_slider, 'offer': offer['name'], 'probe':probe,
                        'notice': '请确认当前手机号已绑定 QQ 音乐账号。领取会使用本月唯一名额。'
                                  if offer['id'] == 'qq-music' else ''}
            finally:
                if login_id not in self.pending:
                    client.close()

    def _slider_challenge(self, operation):
        client=operation.client
        data=client.post('user/auth/getSliderImg',{'mobilePhone':client.user.get('userId','')},mutation=True)
        if not isinstance(data,dict) or not all(data.get(key) for key in ('ground','patch','authToken')):
            raise CocError('官方没有返回可用的滑块验证','SLIDER_FORMAT')
        if not re.fullmatch(r'[0-9]{1,3}',str(data.get('ordinate'))):
            raise CocError('官方滑块位置格式异常','SLIDER_FORMAT')
        operation.ordinate=int(data['ordinate'])
        operation.challenge=data['authToken']
        operation.access_token=''
        return data

    def _check_slider(self, operation, position):
        if not operation.challenge:
            raise CocError('请先获取官方滑块','SLIDER_REQUIRED',409)
        token,operation.challenge=operation.challenge,''
        data=operation.client.post('user/auth/checkSliderImg',{'authToken':token,
            'ordinate':operation.ordinate,'abscissa':position},mutation=True)
        access=(data.get('accessToken') or data.get('token') or data.get('authToken')) if isinstance(data,dict) else None
        if not access:
            raise CocError('官方滑块验证凭证缺失，请重新验证','SLIDER_FORMAT')
        operation.access_token=access
        return {'message':'官方图形验证通过'}

    def _auto_slider(self, operation):
        data=self._slider_challenge(operation)
        position=slide_position(data['ground'],data['patch'])
        return self._check_slider(operation,position)

    def _check_member_orders(self, operation):
        orders=operation.client.orders(MEMBER_HISTORY_IDS,recover=False)
        if any(str(order.get('createTime') or '').startswith(operation.period) for order in orders):
            raise CocError('本月已有官方会员领取记录，请刷新核对','NOT_AVAILABLE',409)

    def _check_birthday_orders(self, operation):
        orders=operation.client.orders(BIRTH_IDS,recover=False)
        if any(str(order.get('createTime') or '').startswith(operation.period) for order in orders):
            raise CocError('今年已有官方生日礼领取记录，请刷新核对','NOT_AVAILABLE',409)

    def verification(self, login_id, operation_id, action, payload):
        with self.account_lock(login_id):
            operation = self.pending.get(login_id)
            if operation is None or operation.id != operation_id:
                raise CocError('请重新选择要领取的权益', 'VERIFICATION_MISSING', 409)
            if action == 'cancel' or not self.busy_login(login_id):
                self.close_verification(login_id)
                if action == 'cancel':
                    return {'ok': True}
                raise CocError('领取确认已超时，请重新选择权益', 'VERIFICATION_EXPIRED', 409)
            client = operation.client
            if action == 'probe':
                if not operation.probe:
                    raise CocError('请先选择仅验证模式', 'PROBE_REQUIRED', 409)
                if operation.period != self.period(operation.group, self.now()):
                    self.close_verification(login_id)
                    raise CocError('权益领取周期已变更，请重新查询', 'PERIOD_CHANGED', 409)
                transport = payload.get('transport', 'current')
                if transport not in ('current', 'python'):
                    raise CocError('请选择验证通道', 'PROBE_TRANSPORT', 400)
                if operation.group=='birthday' and not operation.needs_slider and transport!='current':
                    raise CocError('话费券请使用默认验证通道','PROBE_TRANSPORT',400)
                if operation.group in ('member','birthday'):
                    if operation.group=='member':self._check_member_orders(operation)
                    else:self._check_birthday_orders(operation)
                    if operation.needs_slider and not operation.access_token:
                        self._auto_slider(operation)
                elif operation.needs_slider and not operation.access_token:
                    raise CocError('请先完成官方滑块验证', 'SLIDER_REQUIRED', 409)
                return self.probe_flow(login_id, operation, transport=transport)
            if operation.probe and action not in ('challenge', 'slider', 'auto-slider'):
                raise CocError('仅验证模式不发送短信，也不提交真实验证码', 'PROBE_ONLY', 400)
            fresh_slider = operation.needs_slider and operation.group in ('member', 'birthday')
            if (action == 'sms' or (fresh_slider and action in ('challenge','auto-slider'))) and operation.sms_sent_at:
                if time.monotonic() - operation.sms_sent_at < 60:
                    raise CocError('请等待 60 秒后重新获取验证码', 'SMS_COOLDOWN', 409)
            if action in ('challenge','auto-slider'):
                operation.sms_attempted_for_slider = False
                if action=='auto-slider':
                    return self._auto_slider(operation)
                data=self._slider_challenge(operation)
                return {'ground': data['ground'], 'patch': data['patch'], 'ordinate': operation.ordinate}
            if action == 'slider':
                return self._check_slider(operation,payload['position'])
            if action == 'sms':
                if operation.needs_slider and not operation.access_token:
                    raise CocError('请先完成官方滑块验证','SLIDER_REQUIRED',409)
                if fresh_slider and operation.sms_attempted_for_slider:
                    raise CocError('请重新完成官方滑块验证后获取验证码', 'SLIDER_REQUIRED', 409)
                offer = operation.offer

                def record_sms_attempt():
                    operation.sms_sent_at = time.monotonic()
                    operation.sms_attempted_for_slider = operation.needs_slider

                touch_code = client.channel if isinstance(getattr(client, 'channel', None), str) else CHANNEL
                client.post('user/smsCode', {'mobile': client.user.get('maskedMobile', ''), 'userId': client.user.get('userId', ''),
                            'productCode': offer['sms_product'], 'pageId': PAGE_ID, 'touchCode': touch_code,
                            'smsCodeTypeEnum': '505'}, mutation=True,
                            before_submit=record_sms_attempt)
                return {'message': '官方已发送验证码'}
            if not operation.sms_sent_at or (fresh_slider and not operation.sms_attempted_for_slider):
                raise CocError('请先获取官方短信验证码', 'SMS_REQUIRED', 409)
            if operation.group!='member' and operation.needs_slider and not operation.access_token:
                raise CocError('请先完成官方滑块验证','SLIDER_REQUIRED',409)
            now = self.now()
            if operation.period != self.period(operation.group, now):
                self.close_verification(login_id)
                raise CocError('权益领取周期已变更，请重新查询', 'PERIOD_CHANGED', 409)
            # Monthly flow binds the inspected offer and initialized Wheel before
            # SMS. The official submit goes straight to gDT/claim in that session.
            offer = operation.offer
            keep_session=False
            prepared=False
            try:
                if operation.group not in ('flow','member'):
                    offer=self._offer(client,login_id,operation.group,operation.offer['id'],now,
                                      recover=False,retry=operation.retry)
                    if offer!=operation.offer:
                        raise CocError('官方权益已更新，请重新选择','OFFER_CHANGED',409)
                if operation.group == 'member':
                    self._check_member_orders(operation)
                    if not operation.access_token:
                        self._auto_slider(operation)
                    client.prepare_wheel()
                elif operation.group == 'birthday':
                    client.prepare_wheel()
                access,operation.access_token=operation.access_token,''
                prepared=True
                return self._submit(client, login_id, operation.group, offer, operation.period,
                                    code=payload['code'], access=access)
            except CocError as error:
                keep_session=operation.group=='member' and not error.uncertain and error.status not in (401,409,423) and (
                    not prepared or error.code in ('1000008051','GDT_REJECTED') or _wrong_sms(error))
                raise
            finally:
                if not keep_session:
                    self.close_verification(login_id)

    def probe_flow(self, login_id, operation, *, transport='current'):
        client, offer = operation.client, operation.offer
        if operation.probe_attempted or operation.group in ('member','birthday'):
            client.prepare_wheel(probe=True)
        operation.probe_attempted = True
        payload = {'lotteryId':offer['activity'], 'provinceCode':client.user.get('provinceCode', ''),
                   'jsonExtParam':json.dumps({'smsCode':FLOW_PROBE_CODE,
                       'touchCode':client.channel, 'productCode':offer['sms_product']}, separators=(',', ':'))}
        if operation.group == 'member':
            payload = {'lotteryId':offer['activity'], 'jsonExtParam':json.dumps({
                'activitySkuId':offer['sku'],'touchCode':client.channel,'smsCode':FLOW_PROBE_CODE,
                'productCode':offer['sms_product'],'rightSkuId':offer['right'],
                'accessToken':operation.access_token},separators=(',',':')),
                'provinceCode':client.user.get('provinceCode','')}
        wheel=True
        path='activities/prize/templatePrize/new'
        if operation.group=='birthday':
            wheel=offer['activity']!=BIRTH_IDS[0]
            extra={'smsCode':FLOW_PROBE_CODE,'productCode':offer['sms_product'],'touchCode':client.channel}
            if operation.needs_slider:extra['accessToken']=operation.access_token
            payload={'lotteryId' if wheel else 'activityId':offer['activity'],
                'jsonExtParam':json.dumps(extra,separators=(',',':')),'provinceCode':client.user.get('provinceCode','')}
            if not wheel:path='activities/prize/templatePrize'
        record = {'choice':offer['id'], 'period':operation.period, 'diagnostic_only':True}
        submitted = False

        def before_submit():
            nonlocal submitted
            if not feature_running():
                raise CocError('网龄已关闭，验证已停止', 'FEATURE_DISABLED', 423)
            submitted = True
            if operation.needs_slider:
                operation.access_token = ''
                operation.challenge = ''
            record['submitted_at'] = self.now().isoformat()

        try:
            if operation.group in ('member','birthday'):
                client.last_wheel_exchange['verification'] = {'request_payload':payload,
                    'path':path,
                    'transport_profile':getattr(client.client,'net_age_transport_profile',None)}
            client.post(path, payload, encryption='wheel' if wheel else 'aurora', mutation=True,
                        recover=False, before_submit=before_submit, wheel_environment='net-age-python',
                        request_sender=client.python_business_post if transport == 'python' and wheel else None)
        except CocError as error:
            if error.uncertain:
                if submitted:
                    self.mark(login_id, operation.group, {**record, 'response_code':error.code})
                self.close_verification(login_id)
                raise
            if error.status in (401, 409, 423):
                self.close_verification(login_id)
                raise
            passed = _wrong_sms(error)
            refresh_slider = operation.needs_slider and submitted
            return {'diagnostic_only':True, 'confirmed':False, 'passed':passed, 'code':error.code,
                    'message':('接口验证通过：' if passed else '接口验证未通过：')+str(error),
                    'trace_id':error.trace_id, 'transport':transport,'refresh_slider':refresh_slider}
        else:
            # Even a declared wrong test code must never turn an unexpected
            # acceptance into a claimed-success label or another submission.
            self.mark(login_id, operation.group, record)
            self.close_verification(login_id)
            return {'diagnostic_only':True, 'confirmed':False, 'stop':True,
                    'message':'官方返回受理，已停止验证，请核对订单'}
        finally:
            self.save_crypto_exchange(login_id, client, probe=True)

    def _submit(self, client, login_id, group, offer, period, *, code='', access=''):
        touch_code = client.channel if isinstance(getattr(client, 'channel', None), str) else CHANNEL
        if group == 'member':
            extra = {'activitySkuId': offer['sku'], 'touchCode': touch_code, 'smsCode': code,
                     'productCode': offer['sms_product'], 'rightSkuId': offer['right'], 'accessToken': access}
        elif group == 'birthday' and code:
            extra = {'smsCode': code, 'productCode': offer['sms_product'], 'touchCode': touch_code}
            if access:
                extra['accessToken'] = access
        elif code:
            extra = {'smsCode': code, 'touchCode': touch_code, 'productCode': offer['sms_product']}
            if access:
                extra['accessToken'] = access
        else:
            extra = {}
            if offer.get('sku'):
                extra['activitySkuId'] = offer['sku']
            extra['touchCode'] = touch_code
            if offer.get('right'):
                extra['rightSkuId'] = offer['right']
            if access:
                extra['accessToken'] = access
        wheel = bool(code) and offer['activity'] != BIRTH_IDS[0]
        path = 'activities/prize/templatePrize' + ('/new' if wheel else '')
        if wheel and group == 'flow':
            payload = {'lotteryId': offer['activity'], 'provinceCode': client.user.get('provinceCode', ''),
                       'jsonExtParam': json.dumps(extra, separators=(',', ':'))}
        elif wheel:
            payload = {'lotteryId': offer['activity'], 'jsonExtParam': json.dumps(extra, separators=(',', ':')),
                       'provinceCode': client.user.get('provinceCode', '')}
        else:
            payload = {'activityId': offer['activity'], 'provinceCode': client.user.get('provinceCode', ''),
                       'jsonExtParam': json.dumps(extra, separators=(',', ':'))}
        previous = self.submissions.get(login_id, {}).get(group)
        record = {'choice': offer['id'], 'period': period}
        wheel_environment = 'net-age-python' if group in ('flow', 'member', 'birthday') else 'mobile'
        if group == 'flow':
            record['business_request'] = {
                'method': 'POST',
                'offer_name': offer['name'],
                'activity_id': offer['activity'],
                'product_code': extra.get('productCode'),
                'channel_id': touch_code,
                'province_code': payload['provinceCode'],
            }
            transport_profile = getattr(client.client, 'net_age_transport_profile', None)
            if not isinstance(transport_profile, str):
                transport_profile = getattr(client.client, 'impersonate', None)
            if isinstance(transport_profile, str):
                record['business_request']['transport_profile'] = transport_profile
        if wheel:
            record['wasm_profile'] = (MEMBER_PYTHON_PROFILE if group=='member' else
                BIRTHDAY_PYTHON_PROFILE if group=='birthday' else PYTHON_PROFILE if group=='flow' else WASM_PROFILE)
            record['wheel_environment'] = wheel_environment
        if group in ('member','birthday'):
            client.last_wheel_exchange={'verification':{
                'request_payload':{**payload,'jsonExtParam':json.dumps({**extra,
                    'smsCode':code if code==FLOW_PROBE_CODE else '<provided>'},separators=(',',':'))},
                'path':path,'transport_profile':getattr(client.client,'net_age_transport_profile',None)}}
        submitted = False

        def before_submit():
            nonlocal submitted
            if not feature_running():
                raise CocError('网龄已关闭，领取流程已停止', 'FEATURE_DISABLED', 423)
            diagnostic = getattr(client, 'last_wheel_diagnostic', None)
            if isinstance(diagnostic, dict) and diagnostic:
                record['wheel_diagnostic'] = diagnostic
            record['submitted_at'] = self.now().isoformat()
            self.mark(login_id, group, record)
            submitted = True

        pending_message = '领取结果待核对，请稍后刷新'
        claim_failure = ''
        try:
            receipt = client.post(path, payload, encryption='wheel' if wheel else 'aurora',
                                  mutation=True, before_submit=before_submit,
                                  wheel_environment=wheel_environment)
        except CocError as error:
            if not submitted:
                raise
            if group in ('flow','birthday') and _wrong_sms(error):
                self.mark(login_id, group, previous)
                raise
            birthday_failed = group == 'birthday' and error.code == CLAIM_FAILED
            ambiguous = error.code == CLAIM_FAILED and str(error).startswith('领取失败')
            duplicate = group in ('flow', 'member', 'birthday') and error.code == MEMBER_ALREADY_CLAIMED
            flow_busy = group == 'flow' and not error.uncertain and (
                '活动太火爆了' in error.internal_message or '活动太火爆了' in str(error))
            if group == 'flow' and error.code == CLAIM_FAILED and not (flow_busy or error.uncertain):
                details = _claim_error_details(error, (code, access, client.user.get('token'), client.user.get('userId')))
                self.mark(login_id, group, {**record, 'response_code': error.code, **details})
                return {'message': FLOW_FAILURE_NOTICE, 'confirmed': False, 'code': CLAIM_FAILED}
            if not (birthday_failed or error.uncertain or error.code == 'UPSTREAM_FORMAT' or ambiguous or duplicate or flow_busy):
                self.mark(login_id, group, previous)
                raise
            failed = {**record, 'response_code': error.code}
            if error.trace_id:
                failed['trace_id'] = error.trace_id
            if duplicate:
                pending_message = '官方提示请勿重复领取，领取记录待核对'
            elif flow_busy:
                failed['response_busy'] = True
                pending_message = f'{FLOW_BUSY_NOTICE}。领取结果待核对'
            elif birthday_failed or (ambiguous and group == 'member'):
                details = _claim_error_details(error, (code, access, client.user.get('token'), client.user.get('userId')))
                failed.update(details)
                claim_failure = BIRTHDAY_FAILURE_NOTICE if birthday_failed else ENCRYPTION_FAILED
                if detail := details.get('response_detail'):
                    claim_failure += f' · 官方说明 {detail}'
                pending_message = f'{claim_failure}，订单暂未核对'
            self.mark(login_id, group, failed)
            if birthday_failed:
                if error.trace_id:
                    claim_failure += f' · 追踪号 {error.trace_id}'
                return {'message': claim_failure, 'confirmed': False, 'code': CLAIM_FAILED}
        else:
            if group == 'member' and isinstance(receipt, dict) and _received(({**receipt, 'activity_id': MEMBER_ID},), offer):
                self.mark(login_id, group, {**record, 'accepted': True})
                pending_message = '官方已受理会员领取，订单记录待同步'
        finally:
            if group in ('flow', 'member', 'birthday'):
                self.save_crypto_exchange(login_id, client)
        pending_result = {'message': pending_message, 'confirmed': False}
        try:
            history_ids = MEMBER_HISTORY_IDS if group == 'member' else BIRTH_IDS if group == 'birthday' else (offer['activity'],)
            orders = client.orders(list(history_ids), recover=False)
        except CocError:
            return pending_result
        period_orders = [item for item in orders if str(item.get('createTime', '')).startswith(period)]
        if _received(period_orders, offer):
            with self.lock:
                available = self.availability.get(login_id, {})
                if group in available.get('groups', ()):
                    self._save_availability(login_id, {**available, 'checked_at': self.now().isoformat(),
                        'groups': [remaining for remaining in available['groups'] if remaining != group]})
                self.mark(login_id, group, None)
            message = '官方记录已确认领取'
            if offer['id'] == 'qq-music':
                try:
                    binding = client.post('activities/growth/account/query', {'brand': 'QQ音乐'}, recover=False)
                except CocError:
                    binding = None
                nickname = binding.get('nickname') if isinstance(binding, dict) else None
                if isinstance(nickname, str) and nickname:
                    nickname = nickname if len(nickname) <= 10 else nickname[:6]+'****'
                    message += f'。发放账号：{nickname}'
                else:
                    message += '。QQ 音乐账号绑定状态待核对，请在 QQ 音乐确认到账。'
            return {'message': message, 'confirmed': True}
        if claim_failure:
            order_note = '本月已有会员订单，请核对领取内容' if period_orders else '本月暂未查到会员领取订单'
            pending_result['message'] = f'{claim_failure}，{order_note}'
        return pending_result

