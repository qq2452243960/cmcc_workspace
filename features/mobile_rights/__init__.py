"""Shared-account mobile rights, New Youth coupons and AI bean operations."""
from concurrent.futures import Future
from copy import deepcopy
from dataclasses import dataclass, field
import re
import secrets
from threading import RLock

from flask import jsonify, render_template, request

from workspace.accounts.credentials import CredentialCache
from workspace.http_transport import RequestException
from workspace.accounts.storage import LoginStorageError
from features.monthly_coupon.auth import GUIZHOU_PROVINCE_CODES
from .auth import SCOPE, MobileRightsError, wap_session
from .client import RightsClient
from .points import PointClaim, PointClaimError
from .youth import NewYouthClient, XQNError


@dataclass
class RightsContext:
    login_id: str
    phone: str = field(repr=False)
    session: object = field(repr=False)
    extra_sessions: list = field(default_factory=list, repr=False)
    rights: object = None
    youth: object = None
    points: object = None
    coupons: dict = field(default_factory=dict)
    active: int = 0
    writing: int = 0
    retired: bool = False

    def close(self):
        self.session.close()
        for item in self.extra_sessions:
            item.close()


def _clone_session(session):
    from copy import copy
    from workspace.http_transport import requests as _requests
    if type(session) is not _requests.Session or any(attr in session.__dict__ for attr in ('get', 'post', 'request')):
        return session
    cloned = _requests.Session(impersonate='chrome')
    cloned.headers.update(session.headers)
    for cookie in session.cookies.jar:
        cloned.cookies.jar.set_cookie(copy(cookie))
    if hasattr(session, '_credential_binding'):
        cloned._credential_binding = session._credential_binding
    return cloned


class MobileRightsManager:
    def __init__(self, accounts, credentials, *, storage=None, cache=None, recover=None, accept_credentials=None,
                 connector=wap_session):
        self.accounts,self.credentials,self.storage = accounts,credentials,storage
        self.cache = cache or CredentialCache(storage)
        self.recover,self.accept_credentials,self.connector = recover,accept_credentials,connector
        self.lock,self.contexts,self.pending = RLock(),{},{}
        self.load_error = ''
        self.data = {'tracked': {}, 'attempts': {}}
        if storage is not None:
            try:
                saved = storage.load_activity_data('mobile-rights')
                if saved is not None:
                    if (not isinstance(saved, dict) or set(saved) != {'tracked', 'attempts'}
                            or not isinstance(saved['tracked'], dict) or not isinstance(saved['attempts'], dict)):
                        raise ValueError('移动权益本机记录格式异常，已保留原数据。')
                    self.data = saved
            except (LoginStorageError, ValueError) as error:
                self.load_error = str(error)

    def _save(self, data=None):
        if self.load_error:
            raise LoginStorageError(self.load_error)
        if data is None:data=self.data
        if self.storage:self.storage.save_activity_data('mobile-rights',data)
        self.data=data

    def _snapshot(self, login_id):
        snapshot=self.credentials(login_id)
        if snapshot is None:
            raise MobileRightsError('账号已退出，请重新选择共享账号。','ACCOUNT_NOT_FOUND',404)
        return {**snapshot,'id':login_id}

    def _current(self, context):
        with self.lock:current=self.contexts.get(context.login_id) is context
        snapshot=self.credentials(context.login_id)
        return current and snapshot is not None and snapshot['phone']==context.phone

    def _context(self, login_id):
        snapshot=self._snapshot(login_id)
        with self.lock:
            current=self.contexts.get(login_id)
            if current is not None and current.phone==snapshot['phone']:
                return current
            future=self.pending.get(login_id)
            leader=future is None
            if leader:future=self.pending[login_id]=Future()
        if not leader:return future.result()
        session=None
        try:
            def recover(old):
                if self.recover is None:raise MobileRightsError('请先在账号管理恢复 APP 登录。','APP_LOGIN_REQUIRED',401,authentication=True)
                self.recover(old)
                latest=self._snapshot(login_id)
                if latest['phone']!=snapshot['phone']:raise MobileRightsError('账号身份已变化，请重新选择。','ACCOUNT_MISMATCH',409)
                return latest
            session=self.connector(snapshot,self.cache,recover=recover,accept_credentials=self.accept_credentials)
            youth_session=_clone_session(session)
            points_session=_clone_session(session)
            extra=[s for s in (youth_session,points_session) if s is not session]
            context=RightsContext(login_id,snapshot['phone'],session,extra_sessions=extra)
            context.rights=RightsClient(session,context.phone,
                before_claim=lambda order:self._before_claim(login_id,order),
                finish_claim=lambda order,result:self._finish_claim(login_id,order,result),
                claimed=lambda order:self._claimed(login_id,order))
            context.youth=NewYouthClient(youth_session)
            context.points=PointClaim(points_session,is_current=lambda:self._current(context))
            latest=self._snapshot(login_id)
            if latest['phone']!=context.phone:
                context.close();raise MobileRightsError('账号身份已变化，未继续使用原会话。','ACCOUNT_MISMATCH',409)
            with self.lock:self.contexts[login_id]=context
            future.set_result(context)
            return context
        except Exception as error:
            if session is not None:
                if 'context' in locals():context.close()
                else:session.close()
            future.set_exception(error);raise
        finally:
            with self.lock:self.pending.pop(login_id,None)

    def _claimed(self,login_id,order):
        with self.lock:return deepcopy(self.data['attempts'].get(login_id,{}).get(order))

    def _before_claim(self,login_id,order):
        with self.lock:
            if self.load_error:
                raise LoginStorageError(self.load_error)
            if order in self.data['attempts'].get(login_id,{}):
                raise MobileRightsError('此权益已提交领取，请先核对官方进度。','RIGHTS_ALREADY_SUBMITTED',409)
            updated=deepcopy(self.data)
            updated['attempts'].setdefault(login_id,{})[order]={'status':'unknown','message':'领取请求已发出，请核对官方结果。'}
            self._save(updated)

    def _finish_claim(self,login_id,order,result):
        with self.lock:
            if self.load_error:
                raise LoginStorageError(self.load_error)
            updated=deepcopy(self.data)
            attempts=updated['attempts'].setdefault(login_id,{})
            if result is None:attempts.pop(order,None)
            else:attempts[order]=deepcopy(result)
            self._save(updated)

    def verification_busy(self,login_id):
        with self.lock:
            context=self.contexts.get(login_id)
            return bool(context and (context.writing or context.youth._selected is not None))

    def busy_login(self,login_id):
        with self.lock:
            return login_id in self.pending or self.verification_busy(login_id)

    def forget(self,login_id):
        with self.lock:
            context=self.contexts.pop(login_id,None)
            if context:context.retired=True
            if self.load_error:
                if context and not context.active:
                    context.close()
                raise LoginStorageError(self.load_error)
            updated=deepcopy(self.data)
            updated['tracked'].pop(login_id,None)
            updated['attempts'].pop(login_id,None)
            try:
                self._save(updated)
            except LoginStorageError:
                if context and not context.active:
                    context.close()
                raise
        if context and not context.active:context.close()
        self.cache.forget(login_id,scope=SCOPE)

    def _retire(self,context):
        with self.lock:
            if self.contexts.get(context.login_id) is not context:return
            if context.writing or context.youth._selected is not None:
                raise MobileRightsError('该账号有正在进行的领取或活动验证码，本次未替换权益会话。','WAP_SESSION_BUSY',409)
            self.cache.invalidate(context.session)
            self.contexts.pop(context.login_id,None);context.retired=True
        if not context.active:context.close()

    def perform(self,login_id,kind,operation,*,write=False):
        for attempt in range(2):
            context=self._context(login_id)
            with self.lock:
                context.active+=1
                if write:context.writing+=1
            error=None
            try:
                result=operation(context)
                if not self._current(context):raise MobileRightsError('账号已退出或权益会话已更新，本次结果未应用。','WAP_CONTEXT_CHANGED',409)
                active_session=(context.youth.ss if kind=='youth' else context.points.ss if kind=='points' else context.session)
                self.cache.sync(active_session)
                return result
            except (XQNError,PointClaimError) as source:
                status=source.code if source.code in (400,401,409,429,502,503) else 502
                if '频繁' in str(source):status=429
                message=str(source)+('；尝试更换服务ip再试。' if status==429 and '更换服务ip' not in str(source) else '')
                error=MobileRightsError(message,'WAP_LOGIN_REQUIRED' if status==401 else kind.upper()+'_FAILED',status,authentication=status==401,retry_after=getattr(source,'retry_after',None))
            except MobileRightsError as source:error=source
            except RequestException as source:error=MobileRightsError('连接移动权益服务失败，请稍后查询核对。','WAP_NETWORK')
            finally:
                with self.lock:
                    context.active-=1
                    if write:context.writing-=1
                    close=context.retired and context.active==0
                if close:context.close()
            if not write and not attempt and error.authentication:
                self._retire(context);continue
            raise error

    def query(self,login_id):
        with self.lock:tracked=list(self.data['tracked'].get(login_id,[]))
        return self.perform(login_id,'rights',lambda context:context.rights.query(tracked))

    def claim(self,login_id,action):
        return self.perform(login_id,'rights',lambda context:context.rights.claim(action),write=True)

    def youth_query(self,login_id):
        def operation(context):
            values=context.youth.getInfo_xqn()
            with self.lock:
                existing_keys={(v['v_id'],v['coupon_id']):k for k,v in context.coupons.items()}
                coupons={}
                for value in values:
                    pair=(value['v_id'],value['coupon_id'])
                    key=existing_keys.get(pair) or secrets.token_urlsafe(18)
                    coupons[key]=value
                context.coupons=coupons
            return {'coupons':[{'id':key,'name':value['product_name']} for key,value in coupons.items()]}
        return self.perform(login_id,'youth',operation)

    def youth_sms(self,login_id,coupon_id):
        def operation(context):
            coupon=context.coupons.get(coupon_id)
            if coupon is None:raise MobileRightsError('请先查询并选择本账号的新青年兑换券。','YOUTH_COUPON_NOT_FOUND',409)
            return context.youth.send_sms(coupon['v_id'],coupon['coupon_id'])
        return self.perform(login_id,'youth',operation,write=True)

    def youth_claim(self,login_id,coupon_id,code):
        def operation(context):
            coupon=context.coupons.get(coupon_id)
            if coupon is None:raise MobileRightsError('所选兑换券已更新，请重新查询。','YOUTH_COUPON_NOT_FOUND',409)
            message=context.youth.lq_xqn(code,coupon['v_id'],coupon['coupon_id'])
            context.coupons.pop(coupon_id,None)
            return {'status':'success','message':message}
        return self.perform(login_id,'youth',operation,write=True)

    def point_query(self,login_id):
        return self.perform(login_id,'points',lambda context:context.points.get_info())

    def point_claim(self,login_id,claim_id):
        return self.perform(login_id,'points',lambda context:context.points.claim(claim_id),write=True)

    def track_many(self,login_id,names):
        self._snapshot(login_id)
        with self.lock:
            tracked=self.data['tracked']
            existing=tracked.get(login_id,[])
            known=set(existing)
            new_names=list(dict.fromkeys(name for name in names if name not in known))
            updated=[*existing,*new_names]
            if new_names:self._save({**self.data,'tracked':{**tracked,login_id:updated}})
            return {'tracked':updated,'added':len(new_names)}

    def track(self,login_id,name,enabled):
        if enabled:return {'tracked':self.track_many(login_id,[name])['tracked']}
        self._snapshot(login_id)
        with self.lock:
            names=list(self.data['tracked'].get(login_id,[]))
            if name not in names:return {'tracked':names}
        result=self.perform(login_id,'rights',lambda context:context.rights.query(update_actions=False))
        if any(item['name']==name for item in result['items']):
            raise MobileRightsError('本月已有该权益的官方订单，不能移除记录。','RIGHTS_ORDER_EXISTS',409)
        if not result['complete']:
            raise MobileRightsError('本月权益尚未查全，确认未发放后才能移除记录。','RIGHTS_QUERY_INCOMPLETE',409)
        with self.lock:
            if self.load_error:
                raise LoginStorageError(self.load_error)
            names=[value for value in self.data['tracked'].get(login_id,[]) if value!=name]
            updated=deepcopy(self.data)
            updated['tracked'][login_id]=names
            self._save(updated)
            return {'tracked':names}


def register_mobile_rights(app,accounts,credentials,*,storage=None,cache=None,recover=None,accept_credentials=None):
    manager=MobileRightsManager(accounts,credentials,storage=storage,cache=cache,recover=recover,accept_credentials=accept_credentials)
    app.extensions['mobile_rights']=manager

    @app.get('/mobile-rights')
    def mobile_rights_page():
        from workspace.ui_assets import render_ui_page
        return render_ui_page(
            'mobile-rights',
            'mobile_rights.html',
            title='权益领取 · 本地工具台',
            workspace='mobile-rights',
            feature='mobile-rights',
        )

    @app.get('/api/mobile-rights/accounts')
    def mobile_rights_accounts():
        rows=deepcopy(accounts())
        for row in rows:
            snapshot=credentials(row['id'])
            province=str(((snapshot or {}).get('profile') or {}).get('provinceCode') or '').strip()
            if province and province not in GUIZHOU_PROVINCE_CODES:
                row['eligible']=False
        return jsonify(accounts=rows)

    @app.post('/api/mobile-rights/<operation>')
    def mobile_rights_action(operation):
        payload=request.get_json(silent=True)
        operations={'query':('login_id',),'claim':('login_id','id'),'youth-query':('login_id',),'youth-sms':('login_id','id'),
                    'youth-claim':('login_id','id','code'),'points-query':('login_id',),'points-claim':('login_id','id'),
                    'track':('login_id',),'track-batch':('login_id',)}
        if operation not in operations:return jsonify(error='操作不存在。',code='NOT_FOUND'),404
        if not isinstance(payload,dict) or any(not isinstance(payload.get(key),str) or not payload[key].strip() for key in operations[operation]):
            return jsonify(error='请提供当前账号和有效操作参数。',code='INVALID_REQUEST'),400
        login_id=payload['login_id']
        if not any(account['id']==login_id for account in accounts()):return jsonify(error='请选择已有共享账号。',code='ACCOUNT_NOT_FOUND'),404
        if operation in ('track','track-batch'):
            names=payload.get('names') if operation=='track-batch' else [payload.get('name')]
            if (not isinstance(names,list) or not names or any(not isinstance(name,str) or not name.strip()
                    or len(name)>512 or any(ord(c)<32 for c in name) for name in names)
                    or operation=='track' and type(payload.get('enabled')) is not bool):
                return jsonify(error='请填写有效权益名称和记录状态。',code='INVALID_REQUEST'),400
            names=[name.strip() for name in names]
        try:
            if operation=='query':result=manager.query(login_id)
            elif operation=='claim':result=manager.claim(login_id,payload['id'])
            elif operation=='youth-query':result=manager.youth_query(login_id)
            elif operation=='youth-sms':result=manager.youth_sms(login_id,payload['id'])
            elif operation=='youth-claim':result=manager.youth_claim(login_id,payload['id'],payload['code'])
            elif operation=='points-query':result=manager.point_query(login_id)
            elif operation=='points-claim':result=manager.point_claim(login_id,payload['id'])
            elif operation=='track-batch':result=manager.track_many(login_id,names)
            else:result=manager.track(login_id,names[0],payload['enabled'])
            return jsonify(result)
        except MobileRightsError as error:
            message=re.sub(r'(?<!\d)(1[3-9]\d)\d{4}(\d{4})(?!\d)',r'\1****\2',str(error))
            return jsonify(error=message,code=error.code,retry_after=error.retry_after),error.status
