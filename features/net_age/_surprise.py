"""Net-age surprise blind-box lottery mixin."""
from contextlib import contextmanager
from copy import deepcopy
import json
import secrets

from activities.coc_client import CocError
from activities.net_age_surprise_protocol import (
    GETTOKEN_URL as SURPRISE_GETTOKEN,
    SurpriseProtocolError,
    SurpriseWheel,
)
from recharge.cmcc import mask_phone
from ._common import (
    ORIGIN,
    SURPRISE_DRAWS_SCOPE,
    SURPRISE_ENTRY,
    SURPRISE_ID,
    SURPRISE_LOTTERY,
    SURPRISE_SCOPE,
    SURPRISE_UA,
)


def _s():
    from . import service
    return service


class NetAgeSurpriseMixin:
    @staticmethod
    def _surprise_request(session, path, payload, *, mutation=False, headers=None):
        try:
            response = session.post(ORIGIN + path, json=payload, headers=headers or {}, timeout=(5, 12), allow_redirects=False)
        except _s().requests.RequestsError as error:
            raise CocError('连接官方网龄惊喜礼失败，请稍后核对', 'SURPRISE_NETWORK', uncertain=mutation) from error
        if response.status_code == 401:
            raise CocError('惊喜礼会话已失效', 'SURPRISE_SESSION_EXPIRED', 401)
        if response.status_code == 429:
            raise CocError('官方请求频繁，已暂停自动抽奖', 'SURPRISE_RATE_LIMITED', 429)
        if response.status_code != 200:
            raise CocError(f'官方惊喜礼接口 HTTP {response.status_code}', 'SURPRISE_HTTP', uncertain=mutation)
        try:
            result = response.json()
        except ValueError as error:
            raise CocError('官方惊喜礼响应格式异常', 'SURPRISE_FORMAT', uncertain=mutation) from error
        if not isinstance(result, dict):
            raise CocError('官方惊喜礼响应格式异常', 'SURPRISE_FORMAT', uncertain=mutation)
        return result

    def _authorize_surprise(self, login_id, snapshot, session):
        phone = mask_phone(snapshot['phone'])
        with self.connected(login_id) as activity:
            if activity.user.get('maskedMobile') != phone:
                raise CocError('网龄会话账号与所选号码不一致', 'SURPRISE_ACCOUNT_MISMATCH', 409)
            token = activity.user.get('token')
            if not token:
                raise CocError('官方网龄会话未提供惊喜礼授权', 'SURPRISE_AUTH_REQUIRED', 401)
            activity.post('user/authenticationLogin', {'token': token}, mutation=True)
            result = activity.post('user/getCmPassPortTokenByUid', {'token': token, 'targetSourceId': '056002'}, mutation=True)
        ticket = result.get('cmPassPortToken') if isinstance(result, dict) else None
        if not ticket:
            raise CocError('官方未发放惊喜礼授权凭据', 'SURPRISE_AUTH_REQUIRED', 401)
        result = self._surprise_request(session, '/coc3/gr/login/ssoRights/userLoginV2', {
            'ticket': ticket, 'ticketType': 8, 'businessType': 'RIGHTS_MARKET', 'wxoaType': '',
            'm1': '', 'm2': '', 's1': '', 's2': '', 'from': '',
        })
        if str(result.get('code')) != '0':
            raise CocError('官方惊喜礼授权未通过，请在中国移动 APP 核对登录', 'SURPRISE_AUTH_REQUIRED', 401)
        user = result.get('data')
        if not isinstance(user, dict) or user.get('mobileMask') != phone or not user.get('token'):
            raise CocError('官方惊喜礼账号绑定未通过', 'SURPRISE_ACCOUNT_MISMATCH', 409)
        session.headers['phone'] = user['token']
        return {}

    def _read_surprise(self, session, path, payload):
        def read():
            response = self._surprise_request(session, SURPRISE_LOTTERY + path, payload)
            data = response.get('data')
            code = data.get('resultCode') if isinstance(data, dict) else None
            if str(code) == '-516' or str(response.get('code')) == '-516':
                raise CocError('惊喜礼会话已失效', 'SURPRISE_SESSION_EXPIRED', 401)
            if str(response.get('code')) != '200' or code not in (None, 0, '0'):
                raise CocError('官方尚未返回惊喜礼查询结果', 'SURPRISE_FAILED')
            return data

        try:
            return read()
        except CocError as error:
            if error.code != 'SURPRISE_SESSION_EXPIRED' or not self.cache.recover(session):
                raise
        return read()

    @contextmanager
    def _surprise_session(self, login_id):
        snapshot = self.credentials(login_id)
        if snapshot is None:
            raise CocError('请先恢复该共享账号登录', 'APP_LOGIN_REQUIRED', 401)
        with _s().requests.Session(impersonate='chrome150',default_headers=False) as session:
            session.headers.update({'Origin': ORIGIN, 'Referer': SURPRISE_ENTRY,
                'User-Agent':SURPRISE_UA,'Accept':'application/json, text/plain, */*',
                'Content-Type':'application/json;charset=UTF-8','Accept-Language':'zh-CN,zh;q=0.9'})
            self.cache.connect(SURPRISE_SCOPE, snapshot, session,
                               lambda: self._authorize_surprise(login_id, snapshot, session), headers=('phone',))
            try:
                yield snapshot,session
            finally:
                self.cache.sync(session)

    def _surprise_snapshot(self, session):
        remaining = self._read_surprise(session, 'residueLotteryCount', {'activityId': int(SURPRISE_ID)})
        if type(remaining) is not int or remaining < 0:
            raise CocError('官方抽奖次数格式异常', 'SURPRISE_FORMAT')
        awards = self._read_surprise(session, 'lotteryList', {'activityIds': [int(SURPRISE_ID)],
                                                             'pageIndex': 1, 'pageSize': 10, 'lotteryFlag': False})
        if not isinstance(awards, dict) or not (isinstance(awards.get('list'), list)
                                                or awards.get('list') is None and str(awards.get('total')) == '0'):
            raise CocError('官方奖品记录格式异常', 'SURPRISE_FORMAT')
        prizes = [{'name': str(item.get('showName') or item.get('salesUnitName'))[:120],
                   'date': str(item.get('createTime') or '')[:30]}
                  for item in awards.get('list') or [] if isinstance(item, dict) and str(item.get('salesUnitId')) != '-1'
                  and (item.get('showName') or item.get('salesUnitName'))]
        return {'remaining':remaining,'prizes':prizes,
                'record_ids':{str(item['id']) for item in awards.get('list') or [] if isinstance(item,dict) and item.get('id') is not None}}

    def surprise_details(self, login_id):
        with self.account_lock(login_id),self._surprise_session(login_id) as (_,session):
            state=self._surprise_snapshot(session)
            return {key:state[key] for key in ('remaining','prizes')}

    def _save_surprise_draw(self, login_id, record):
        if isinstance(record, dict) and isinstance(record.get('outcomes'), list) and len(record['outcomes']) > 60:
            record = {**record, 'outcomes': record['outcomes'][-60:]}
        with self.lock:
            updated={**self.surprise_draws,login_id:record}
            if self.storage:self.storage.save_activity_data(SURPRISE_DRAWS_SCOPE,updated)
            self.surprise_draws=updated

    def surprise_progress(self, login_id):
        """Read confirmed local progress, including draws before a later failure."""
        with self.lock:
            saved=deepcopy(self.surprise_draws.get(login_id,{}))
        day=self.now().date().isoformat()
        if not str(saved.get('checked_at','')).startswith(day):return {}
        return {'remaining':saved.get('remaining'),'prizes':saved.get('prizes',[]),
            'draws':[outcome for outcome in saved.get('outcomes',[])
                if str(outcome.get('confirmed_at','')).startswith(day)]}

    @staticmethod
    def _surprise_outcome(response):
        data=response.get('data')
        sales=data.get('activitySales') if isinstance(data,dict) else None
        record=data.get('lotteryRecord') if isinstance(data,dict) else None
        if not isinstance(sales,dict) or not isinstance(record,dict) or record.get('id') is None:
            raise CocError('官方未返回完整抽奖回执，已停止后续抽奖','SURPRISE_RESULT_UNCERTAIN',uncertain=True)
        unit=str(sales.get('salesUnitId'))
        if unit not in ('-1','-2','-3') and not unit.isdigit():
            raise CocError('官方奖品类型暂无法确认，已停止后续抽奖','SURPRISE_RESULT_UNCERTAIN',uncertain=True)
        return {'record_id':str(record['id']),'won':unit!='-1',
            'name':str(sales.get('showName') or sales.get('salesUnitName') or ('未中奖' if unit=='-1' else '奖品信息待核对'))[:120],
            'date':str(record.get('createTime') or '')[:30],'needs_address':unit=='-2','confirmed':False}

    def auto_surprise(self, login_id):
        """Use only confirmed available chances; never replay an uncertain draw."""
        with self.account_lock(login_id):
            if self.busy_login(login_id):
                raise CocError('该账号正在验证网龄权益，请完成或取消后再抽奖','ACCOUNT_BUSY',409)
            with self._surprise_session(login_id) as (snapshot,session):
                state=self._surprise_snapshot(session)
                saved=deepcopy(self.surprise_draws.get(login_id,{}))
                pending=saved.get('pending')
                draws=[]
                if pending:
                    outcome=pending.get('outcome')
                    if (outcome and outcome['record_id'] in state['record_ids']
                            and state['remaining']<pending['before_remaining']):
                        outcome={**outcome,'confirmed':True,'confirmed_at':self.now().isoformat()}
                        draws.append(outcome)
                        saved['outcomes']=[*saved.get('outcomes',[]),outcome][-60:]
                        saved['pending']=None
                        self._save_surprise_draw(login_id,saved)
                    else:
                        raise CocError('上次抽奖结果仍待官方核对，未重复提交','SURPRISE_RESULT_UNCERTAIN',uncertain=True)
                initial=state['remaining']
                saved.update(remaining=state['remaining'],prizes=state['prizes'],checked_at=self.now().isoformat())
                wheel=None
                for _ in range(initial):
                    if state['remaining']==0:break
                    if not _s().feature_running():raise CocError('网龄已关闭，抽奖已停止','FEATURE_DISABLED',423)
                    current=self.credentials(login_id)
                    if current is None or current['phone']!=snapshot['phone']:
                        raise CocError('账号已退出或切换，本次不再提交抽奖','APP_CREDENTIALS_CHANGED',409)
                    if wheel is None or wheel.token!=session.headers['phone']:
                        cookies=[{'name':c.name,'value':c.value,
                            'httpOnly':str(c._rest.get('http_only','')).lower() in ('true','1') or
                                'http_only' not in c._rest and c.has_nonstandard_attr('HttpOnly')}
                            for c in session.cookies.jar if not c.is_expired()]
                        wheel_kwargs = {'storage': self.storage, 'cookies': cookies}
                        if self.surprise_wheel_factory is SurpriseWheel:
                            wheel_kwargs['account_key'] = login_id
                        wheel=self.surprise_wheel_factory(session.headers['phone'],SURPRISE_UA,SURPRISE_ENTRY,
                            **wheel_kwargs)
                    def device_request(body,headers):
                        return self._surprise_request(session,SURPRISE_GETTOKEN[len(ORIGIN):],body,headers=headers)
                    try:
                        signed=wheel.sign(transport=device_request)
                    except SurpriseProtocolError as error:
                        raise CocError(str(error),error.code,error.status) from error
                    headers={'wasmParams':json.dumps(signed['wasm_params'],separators=(',',':')),'gr-risk-p3':''}
                    payload={'activityId':int(SURPRISE_ID),'channelNo':'P00000122499','referer':'wljxmh','operDfp':None}
                    pending={'attempt_id':secrets.token_hex(16),'created_at':self.now().isoformat(),
                             'before_remaining':state['remaining'],'outcome':None}
                    saved['pending']=pending
                    self._save_surprise_draw(login_id,saved)
                    response=self._surprise_request(session,SURPRISE_LOTTERY+'lottery',payload,mutation=True,headers=headers)
                    code=str(response.get('code'))
                    data=response.get('data')
                    if code!='60000':
                        if response.get('code') is None or code in ('0','200'):
                            raise CocError('官方抽奖回执无法确认，未重复提交','SURPRISE_RESULT_UNCERTAIN',uncertain=True)
                        # An explicit rejection is not an uncertain submission.
                        saved['pending']=None
                        self._save_surprise_draw(login_id,saved)
                        if code=='-516':
                            self.cache.invalidate(session)
                            raise CocError('惊喜礼登录已失效，本次未重放抽奖','SURPRISE_SESSION_EXPIRED',401)
                        if isinstance(data,dict) and data.get('risk'):
                            raise CocError('官方要求进一步验证，自动抽奖已暂停','SURPRISE_VERIFICATION_REQUIRED',409)
                        if code=='-105':raise CocError('官方提示抽奖过于频繁，已暂停','SURPRISE_RATE_LIMITED',429)
                        if code=='-60001':raise CocError('官方活动未在进行中','ACTIVITY_CLOSED',409)
                        if code in ('-70039','-61014','-61015','-16'):
                            raise CocError('官方确认当前暂无可抽取的奖品，自动任务已暂停','SURPRISE_INELIGIBLE',409)
                        raise CocError('官方未接受本次抽奖（'+code[:32]+'），自动任务已暂停','SURPRISE_REJECTED',409)
                    outcome=self._surprise_outcome(response)
                    saved['pending']={**pending,'outcome':outcome}
                    self._save_surprise_draw(login_id,saved)
                    after=self._surprise_snapshot(session)
                    if after['remaining']>=state['remaining'] or outcome['record_id'] not in after['record_ids']:
                        raise CocError('官方已返回抽奖回执，次数或奖品记录尚未同步；未继续提交','SURPRISE_RESULT_UNCERTAIN',uncertain=True)
                    outcome={**outcome,'confirmed':True,'confirmed_at':self.now().isoformat()}
                    draws.append(outcome)
                    saved['outcomes']=[*saved.get('outcomes',[]),outcome][-60:]
                    saved.update(pending=None,remaining=after['remaining'],prizes=after['prizes'],checked_at=self.now().isoformat())
                    self._save_surprise_draw(login_id,saved)
                    state=after
                    if state['remaining']>0:
                        if not _s().feature_running():raise CocError('网龄已关闭，后续抽奖已停止','FEATURE_DISABLED',423)
                        _s().time.sleep(1)
                saved.update(remaining=state['remaining'],prizes=state['prizes'],checked_at=self.now().isoformat())
                self._save_surprise_draw(login_id,saved)
                return {'remaining':state['remaining'],'draws':draws,'prizes':state['prizes'],
                    'message':('今日已核对，暂无可用抽奖次数。' if not draws else f'已核对完成 {len(draws)} 次抽奖，剩余 {state["remaining"]} 次。')}

