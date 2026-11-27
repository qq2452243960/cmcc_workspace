"""NetAgeClient protocol and catalog/order reader."""
from http.client import HTTPException
import json
import re
import ssl
from types import SimpleNamespace
from urllib.parse import urlsplit
from urllib.request import Request

from activities.coc_client import COC_SCOPE, CocClient, CocError
from activities.net_age_member_state import MemberPageState, PREFIX as MEMBER_GIO_PREFIX
from activities.net_age_protocol import (
    BIRTHDAY_PROFILE,
    MEMBER_H5_HEADERS,
    MEMBER_PROFILE,
    MOBILE_APP_HEADERS,
    MOBILE_H5_HEADERS,
    PythonWheel,
)
from activities.net_age_transport import NetAgeSession
from recharge.cmcc import mask_phone
from ._common import (
    AI_HIGH_SKUS,
    AI_IDS,
    AI_OFFERS,
    APP_ENTRY,
    BADGE_GROUPS,
    BADGE_ORDER_IDS,
    BIRTH_COUPONS,
    BIRTH_IDS,
    ENTRY,
    FLOW_CODES,
    FLOW_IDS,
    MEMBER_HISTORY_ALIASES,
    MEMBER_HISTORY_IDS,
    MEMBER_ID,
    MEMBER_OFFERS,
    ORDER_IDS,
    SURPRISE_ID,
    _order_rows,
    _received,
)


def _s():
    from . import service
    return service


class NetAgeClient(CocClient):
    def __init__(self, provider, cache, recover, *, app_auth=False, member=False, birthday=False,
                 device_cookies=None, save_device_cookies=None):
        self.member = member
        self.birthday = birthday
        self.h5 = member or birthday
        app_auth = app_auth or self.h5
        self.device_cookies=device_cookies or []
        self.save_device_cookies=save_device_cookies
        self.member_page_state=None
        self.member_page_checked=False
        super().__init__(provider, entry=APP_ENTRY if app_auth else ENTRY,
                         credential_cache=cache, app_session_recover=recover,
                         session_factory=(lambda:NetAgeSession(member=True)) if self.h5 else
                             NetAgeSession if app_auth else lambda:_s().requests.Session(impersonate='chrome131_android'),
                         credential_scope=COC_SCOPE,
                         credential_aliases=('net-age', 'net-age-ydrz'),
                         app_token_source='056002' if app_auth else None,
                         request_headers=MEMBER_H5_HEADERS if self.h5 else MOBILE_H5_HEADERS if app_auth else MOBILE_APP_HEADERS)

    def connect(self):
        super().connect()
        if self.h5:
            self.member_page_state=None
            self.member_page_checked=False
            self.client.net_age_user_id=str(self.user.get('userId',''))
            self._apply_wheel_result({'cookies':self.device_cookies})
            try:
                response=self.client.get(APP_ENTRY,headers={
                    'Accept':'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                    'Sec-Fetch-Dest':'document','Sec-Fetch-Mode':'navigate','Sec-Fetch-User':'?1',
                    'Upgrade-Insecure-Requests':'1'},timeout=(5,12),allow_redirects=False)
            except _s().requests.RequestsError as error:
                raise CocError('官方网龄领取页面准备失败，请稍后重试', 'MEMBER_PAGE_NETWORK') from error
            if response.status_code!=200:
                raise CocError('官方网龄领取页面 HTTP '+str(response.status_code), 'MEMBER_PAGE_HTTP')
        return self

    def post(self, path, payload, **kwargs):
        result=super().post(path,payload,**kwargs)
        if self.h5 and path=='user/auth/checkSliderImg':
            # A fresh slider issues a new RiskToken. A previous submission's
            # device envelope must not be paired with this new verification.
            if self.wheel_runtime is not None and self.wheel_runtime.token:
                self.wheel_runtime.close()
                self.wheel_runtime=None
            if self.credential_cache is not None:
                self.credential_cache.sync(self.client)
        return result

    def _ensure_page_cookies(self):
        if not self.h5:
            return super()._ensure_page_cookies()
        if self.member_page_state is not None:
            return
        self.member_page_state=MemberPageState(self.device_cookies,
            self.user.get('maskedMobile') or mask_phone(self.snapshot['phone']))
        retained=[cookie for cookie in self.client.cookies.jar
                  if cookie.name!='gdp_user_id' and not cookie.name.startswith(MEMBER_GIO_PREFIX)]
        self.client.cookies.clear()
        self.device_cookies=self.member_page_state.cookies()
        self._apply_wheel_result({'cookies':self.device_cookies})
        for cookie in retained:
            self.client.cookies.jar.set_cookie(cookie)
        if self.save_device_cookies is not None:
            self.save_device_cookies(self.device_cookies)

    def prepare_wheel(self, *, flow_slide_provinces='', probe=False):
        from activities.coc_wheel import SevenDayCryptoError
        try:
            if not self.h5 and self.wheel_runtime is not None:
                self.wheel_runtime.close()
                self.wheel_runtime=None
            if self.wheel_runtime is None:
                self.wheel_runtime = (PythonWheel(BIRTHDAY_PROFILE if self.birthday else MEMBER_PROFILE,
                    clock=self.client.business_time_ms) if self.h5 else PythonWheel())
            environment = self.environment('mobile')
            if self.h5:
                if not self.member_page_checked:
                    # The official page performs this account-bound query
                    # before its first slider. Doing it after a rejected
                    # submission did not restore the failed session.
                    self.post('activities/growth/query/evaluate',{})
                    self.member_page_checked=True
                    environment=self.environment('mobile')
                environment['local_storage'].update(self.member_page_state.local_storage)
                environment['member_page_checked']=self.member_page_checked
            environment['flow_slide_provinces'] = flow_slide_provinces
            environment['probe'] = probe
            environment['clock_source']=('official-risk-token'
                if self.h5 and self.client._clock_sample is not None else 'local')
            if not self.h5 and self.credential_cache is not None:
                rights = self.credential_cache.load('national-rights-market:member-benefits', self.snapshot)
                token = rights.get('headers', {}).get('phone') if isinstance(rights, dict) else None
                if isinstance(token, str) and token:
                    environment['local_storage']['canvasworkbenchweb_auth'] = json.dumps({
                        'user_info': {'phone':token, 'phoneMask':self.user.get('maskedMobile', '')},
                    }, separators=(',', ':'))
            result = self.wheel_runtime.prepare(self._wheel_cookies, self.client.headers['User-Agent'],
                                                environment)
        except SevenDayCryptoError as error:
            raise CocError(str(error), error.code, error.status) from error
        self._apply_wheel_result(result)

    def orders(self, ids, *, recover=True):
        return _order_rows(self.post('activities/prize/activityOrderListNew', {'activityIds': ids}, recover=recover), ids)

    def python_business_post(self, url, *, headers, timeout, allow_redirects, **wire):
        """Diagnostic transport: gDT stays on the established account session.

        Python's HTTPSConnection does not follow redirects. Certificate and
        hostname validation stay enabled; the current account's cookie jar is
        used unchanged and receives any official Set-Cookie response.
        """
        parsed = urlsplit(url)
        body = wire['data'] if 'data' in wire else json.dumps(wire['json'], separators=(',', ':'))
        body = body.encode('utf-8') if isinstance(body, str) else body
        request = Request(url, data=body, headers={**dict(self.client.headers), **headers}, method='POST')
        self.client.cookies.jar.add_cookie_header(request)
        sent_headers = {**dict(request.header_items()), 'Host':parsed.netloc,
                        'Content-Length':str(len(body)), 'Accept-Encoding':'identity'}
        connection = _s().HTTPSConnection(parsed.hostname, parsed.port or 443,
                                     timeout=timeout[1], context=ssl.create_default_context())
        capture = self.last_wheel_exchange['claim']
        capture.update(transport='python-https-http1', sent_headers=sent_headers)
        try:
            connection.request('POST', parsed.path + ('?'+parsed.query if parsed.query else ''),
                               body=body, headers=sent_headers)
            response = connection.getresponse()
            self.client.cookies.jar.extract_cookies(response, request)
            raw = response.read()
            return SimpleNamespace(status_code=response.status, headers=response.headers,
                                   json=lambda:json.loads(raw))
        except (HTTPException, OSError) as error:
            raise _s().requests.RequestsError('Python 验证通道连接未完成') from error
        finally:
            connection.close()

    def surprise_chances(self):
        data = self.post('activities/prize/remainingQueryTimes', {'activityIds': [SURPRISE_ID]})
        try:
            body = data['contractRoot']['body']
            count = body['data'][0]['remainNum']
            if str(body['resultCode']) == '0' and re.fullmatch(r'\d+', str(count)):
                return int(count)
        except (KeyError, TypeError, IndexError):
            pass
        raise CocError('官方未返回有效的惊喜礼次数', 'SURPRISE_FORMAT')

    def inspect(self, now, *, recover=True, badges_only=False):
        profile = self.post('activities/common/queryUserInfo', {}, recover=recover)
        growth = self.post('activities/growth/query', {'touchCode': self.channel, 'provinceCode': self.user.get('provinceCode', '')},
                           recover=recover)
        level = growth.get('level') if isinstance(growth, dict) else None
        if not isinstance(profile, dict) or not isinstance(level, str):
            raise CocError('官方未返回完整的网龄资格', 'PROFILE_FORMAT')
        orders = self.orders(BADGE_ORDER_IDS if badges_only else ORDER_IDS, recover=recover)
        month = now.strftime('%Y-%m')
        year = now.strftime('%Y-')
        current = [row for row in orders if str(row.get('createTime', '')).startswith(month)]
        annual = [row for row in orders if str(row.get('createTime', '')).startswith(year)]
        rank = int(level[1]) if level in ('V1', 'V2', 'V3', 'V4', 'V5') else 0
        years = re.match(r'(\d+)年', str(profile.get('userChinaMobileage', '')))
        birth_date = str(profile.get('userBegin', ''))
        prior_member_orders = (
            row for row in orders if row['activity_id'] in MEMBER_HISTORY_IDS
            and isinstance(row.get('createTime'), str) and len(row['createTime']) >= 10
            and row['createTime'][:7] < month
        )
        rows = self.benefits(rank, years, profile.get('isBirthMonth'), current, annual,
                             prior_member_orders=prior_member_orders if not badges_only else ())
        if badges_only:
            rows = {group: rows[group] for group in BADGE_GROUPS}
        return {'level': level, 'age': str(profile.get('userChinaMobileage', '')),
                'birthday': f'{birth_date[4:6]}月{birth_date[6:8]}日' if re.fullmatch(r'\d{8}', birth_date) else '',
                'rows': rows}

    def benefits(self, rank, years, birth_month, current, annual, *, prior_member_orders=()):
        flow_tier = 0 if rank < 3 else 1 if rank < 5 else 2
        flow_orders = [row for row in current if row['activity_id'] in FLOW_IDS]
        flow_receipt = max((row for row in flow_orders if str(row.get('skuCode')) in FLOW_CODES),
                           key=lambda row: row.get('createTime', ''), default=None)
        flow_amount = FLOW_CODES.index(str(flow_receipt['skuCode'])) + 1 if flow_receipt else flow_tier + 1
        flow_name = f'{flow_amount}GB 流量月包券'
        flow = self.row(flow_name, rank > 0, flow_receipt is not None, flow_orders, [
            dict(id='monthly', name=flow_name, activity=FLOW_IDS[flow_tier], prizes=(), products=FLOW_CODES,
                 sms_product=FLOW_CODES[flow_tier], mode='sms', history_ids=FLOW_IDS)],
            has_period_orders=bool(flow_orders))
        if flow_orders and flow_receipt is None:
            flow.update(status='结果待确认', description='发现本月官方流量订单，领取内容待核对',
                        available=False, recheck=True)
        member_offers = []
        for key, name, product, sku, right, sms in MEMBER_OFFERS:
            product_aliases, prize_aliases = MEMBER_HISTORY_ALIASES.get(key, ((), ()))
            member_offers.append(dict(id=key, name=name, prizes=(sku, *prize_aliases), products=(product, *product_aliases),
                                      sms_product=sms, sku=sku, right=right, activity=MEMBER_ID,
                                      history_ids=MEMBER_HISTORY_IDS, mode='sms'))
        if self.user.get('provinceCode') in ('898','431','871','531','351','791','471','230'):
            member_offers[2].update(sku='2084941388956573696', right='66096', sms_product='1003',
                                    prizes=('2084941388956573696','2102216125831041024'),
                                    products=('200000034817','200000047332'))
        member_claimed = any(_received(current, offer) for offer in member_offers)
        member_has_order = any(row['activity_id'] in MEMBER_HISTORY_IDS for row in current)
        member = self.row('每月任选 1 款', rank == 5, member_claimed, current, member_offers,
                          unavailable='成长等级 V5 可领', has_period_orders=member_has_order)
        if not member_claimed:
            if member_has_order:
                member.update(status='结果待确认', description='发现本月官方订单，会员名称待核对',
                              available=False, recheck=True)
            latest = max(((order, offer) for order in prior_member_orders for offer in member_offers
                          if _received((order,), offer)), key=lambda match: match[0]['createTime'], default=None)
            if latest:
                order, offer = latest
                member['last_received'] = {'name': order.get('skuName') or offer['name'], 'date': order['createTime'][:10]}
        ai_tier = int(rank >= 3)
        ai_offers = [dict(id=key, name=name, activity=AI_IDS[ai_tier],
                          sku=AI_HIGH_SKUS[index] if ai_tier else sku, prizes=(sku, AI_HIGH_SKUS[index]),
                          products=products, mode='direct', history_ids=AI_IDS)
                     for index, (key, name, sku, products) in enumerate(AI_OFFERS)]
        ai_limit = (1 + ai_tier) if rank else 0
        ai_used = sum(_received(current, offer) for offer in ai_offers)
        birthday_claimed = False
        birthday_ready = bool(years and int(years[1]) >= 1 and birth_month in (True, '1'))
        birthday_offers = []
        for activity, (key, name, sms, amount, counts) in zip(BIRTH_IDS, BIRTH_COUPONS):
            orders = (order for order in annual if order['activity_id'] == activity and str(order.get('skuCode')) in counts)
            latest = max(orders, key=lambda order: order['createTime'], default=None)
            if latest is not None:
                count = counts[str(latest['skuCode'])]
                name = f'{count} 张 {amount} 元{name}'
                minimum = re.search(r'充值\s*(\d+(?:\.\d+)?)\s*元?\s*立减', str(latest.get('skuName', ''))) if key == 'phone' else None
                if minimum:
                    name += f'（满 {minimum[1]} 元可用）'
                birthday_claimed = True
            birthday_offers.append(dict(id=key, name=name, activity=activity, mode='sms', prizes=(),
                                        sms_product=sms, products=tuple(counts)))
        birthday_has_order = any(order['activity_id'] in BIRTH_IDS for order in annual)
        birthday = self.row('生日月任选一款', birthday_ready, birthday_claimed, annual, birthday_offers,
                            unavailable='本月不可领取', has_period_orders=birthday_has_order)
        if birthday_has_order and not birthday_claimed:
            birthday.update(status='结果待确认', description='今年已有官方生日礼订单，领取内容待核对',
                            available=False, recheck=True)
        return {
            'flow': flow,
            'member': member,
            'ai': self.row(f'本月已选 {ai_used}/{ai_limit} 款', rank > 0, bool(ai_limit and ai_used >= ai_limit),
                           current, ai_offers),
            'birthday': birthday,
        }

    @staticmethod
    def row(description, eligible, claimed, orders, offers, *, unavailable='当前账号暂无资格', has_period_orders=False):
        confirmed = [offer for offer in offers if _received(orders, offer)]
        return {'description': description, 'status': '已领取' if claimed else '可领取' if eligible else unavailable,
                'offers': [{**offer, 'received': offer in confirmed} for offer in offers] if eligible or claimed else [],
                'available': eligible and not claimed, 'has_period_orders': has_period_orders}

