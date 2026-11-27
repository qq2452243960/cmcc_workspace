"""Isolated WeChat channel; all activity requests run in Python."""
from copy import deepcopy
from hashlib import sha256
import inspect
import re
from threading import RLock

from flask import Blueprint, jsonify, render_template, request
from credential_cache import CredentialCache
from workspace.accounts.storage import LoginStorageError
from activities.checkin_common.client import WebCheckinClient, WebCheckinError, WebLoginManager
from activities.checkin_common.scheduler import WebCheckinScheduler

SCOPE = 'wechat-checkin:1021122301'
ACCOUNTS_KEY = 'wechat-checkin-accounts'
WECHAT_UA = ('Mozilla/5.0 (Linux; Android 16; 2210132C; wv) AppleWebKit/537.36 '
             '(KHTML, like Gecko) Version/4.0 Chrome/133.0.6943.143 Mobile Safari/537.36 '
             'MicroMessenger/8.0.63 WeChat/arm64 Weixin NetType/WIFI Language/zh_CN')


def _mask_phone(phone):
    return phone[:3] + '****' + phone[-4:]


def _phone_id(phone):
    return 'wx-' + sha256(phone.encode()).hexdigest()[:16]


def client_for(provider, cache):
    return WebCheckinClient(provider, credential_cache=cache, scope=SCOPE,
                           channel='wechat', user_agent=WECHAT_UA)


class WechatLoginManager(WebLoginManager):
    def __init__(self, credentials, cache, **kwargs):
        super().__init__(credentials,cache,scope=SCOPE,channel='wechat',user_agent=WECHAT_UA,**kwargs)


class Controller:
    cleanup_storage_keys = ('wechat-checkin', ACCOUNTS_KEY)
    cleanup_storage_prefixes = ()
    cleanup_credential_scopes = ('wechat-checkin', SCOPE)

    def __init__(self, credentials, accounts, database):
        self.deleted = False
        self.database = database
        self.shared_credentials = credentials
        self._shared_cred = self._bind_shared_credentials(credentials)
        self.shared_accounts = accounts
        self.cache = CredentialCache(database)
        self.lock, self.auth_busy = RLock(), set()
        self.load_error = ''
        self.phones = {}
        self._load_phones()
        self.login = WechatLoginManager(self._credentials, self.cache)
        self.scheduler = WebCheckinScheduler(
            self._credentials, self._accounts, storage=database, platform_id='wechat-checkin',
            client_factory=lambda provider: client_for(provider, self.cache),
            independent=True, shared_references=self.shared_references,
        )

    @staticmethod
    def _bind_shared_credentials(credentials):
        if not callable(credentials):
            return lambda _account_id: None
        supports_allow_cached = False
        try:
            params = inspect.signature(credentials).parameters
            allow_param = params.get('allow_cached')
            supports_allow_cached = (
                (allow_param is not None and allow_param.kind in (
                    inspect.Parameter.POSITIONAL_OR_KEYWORD,
                    inspect.Parameter.KEYWORD_ONLY,
                ))
                or any(param.kind is inspect.Parameter.VAR_KEYWORD for param in params.values())
            )
        except (TypeError, ValueError):
            supports_allow_cached = False
        if supports_allow_cached:
            return lambda account_id: credentials(account_id, allow_cached=True)
        return credentials

    def _load_phones(self):
        if self.database is None:
            return
        try:
            saved = self.database.load_activity_data(ACCOUNTS_KEY)
            if saved is not None and not isinstance(saved, dict):
                raise ValueError('微信签到号码列表格式无效，已保留原数据库。')
        except (LoginStorageError, ValueError) as error:
            self.load_error = str(error)
            return
        if isinstance(saved, dict):
            for key, item in saved.items():
                if isinstance(item, dict) and re.fullmatch(r'1[3-9]\d{9}', str(item.get('phone', ''))):
                    phone = str(item['phone'])
                    label = str(item.get('label') or '').strip()[:40]
                    self.phones[key] = {'id': key, 'phone': phone, 'label': label}

    def _save_phones(self, phones=None):
        if self.load_error:
            raise LoginStorageError(self.load_error)
        if self.database is not None:
            self.database.save_activity_data(ACCOUNTS_KEY, deepcopy(self.phones if phones is None else phones))

    def _credentials(self, account_id):
        with self.lock:
            entry = self.phones.get(account_id)
        if entry is not None:
            return {'id': entry['id'], 'phone': entry['phone']}
        return None

    def _accounts(self):
        with self.lock:
            entries = list(self.phones.values())
        rows = []
        for entry in entries:
            snapshot = {'id': entry['id'], 'phone': entry['phone']}
            try:
                logged_in = self.cache.load(SCOPE, snapshot) is not None
            except LoginStorageError:
                logged_in = False
            masked = _mask_phone(entry['phone'])
            rows.append({
                'id': entry['id'],
                'name': entry['label'] or masked,
                'phone_masked': masked,
                'status': 'active',
                'channel_logged_in': logged_in,
            })
        return rows

    def shared_references(self):
        if not callable(self.shared_accounts):
            return []
        with self.lock:
            existing_phones = {item['phone'] for item in self.phones.values()}
        refs = []
        for account in self.shared_accounts():
            cred = self._shared_cred(account['id'])
            phone = str(cred.get('phone', '')) if isinstance(cred, dict) else ''
            if phone and phone in existing_phones:
                continue
            refs.append({
                'id': account['id'],
                'label': account.get('name') or account.get('phone_masked', ''),
                'phone_masked': account.get('phone_masked', ''),
            })
        return refs

    def add_account(self, *, phone='', label='', shared_id=''):
        phone = str(phone or '').strip()
        label = str(label or '').strip()[:40]
        if shared_id and not phone:
            cred = self._shared_cred(shared_id)
            if not isinstance(cred, dict) or not re.fullmatch(r'1[3-9]\d{9}', str(cred.get('phone', ''))):
                raise WebCheckinError('未找到该参考账号的有效手机号，请手动输入手机号。', 'ACCOUNT_MISSING', 404)
            phone = str(cred['phone'])
            if not label and callable(self.shared_accounts):
                ref = next((a for a in self.shared_accounts() if a['id'] == shared_id), None)
                if ref:
                    label = str(ref.get('name') or '').strip()[:40]
        if not re.fullmatch(r'1[3-9]\d{9}', phone):
            raise WebCheckinError('请输入有效的 11 位中国大陆手机号。', 'INVALID_PHONE', 400)
        account_id = _phone_id(phone)
        with self.lock:
            if self.load_error:
                raise LoginStorageError(self.load_error)
            if account_id in self.phones:
                if label and not self.phones[account_id]['label']:
                    updated = deepcopy(self.phones)
                    updated[account_id]['label'] = label
                    self._save_phones(updated)
                    self.phones = updated
                entry = dict(self.phones[account_id])
            else:
                entry = {'id': account_id, 'phone': phone, 'label': label}
                updated = {**self.phones, account_id: entry}
                self._save_phones(updated)
                self.phones = updated
        return {'id': entry['id'], 'label': entry['label'] or _mask_phone(phone),
                'phone_masked': _mask_phone(phone), 'message': '手机号已加入微信渠道独立列表，请使用短信登录。'}

    def remove_account(self, account_id):
        if not isinstance(account_id, str) or not account_id:
            raise WebCheckinError('请选择需要移除的微信渠道号码。', 'INVALID_OPERATION', 400)
        with self.lock:
            if self.load_error:
                raise LoginStorageError(self.load_error)
            if account_id not in self.phones:
                raise WebCheckinError('该号码不在微信渠道列表中。', 'ACCOUNT_MISSING', 404)
            if account_id in self.auth_busy or self.scheduler.busy_login(account_id):
                raise WebCheckinError('该号码正在登录或签到，请稍候再移除。', 'ACCOUNT_BUSY', 409)
            updated = {key: value for key, value in self.phones.items() if key != account_id}
            self._save_phones(updated)
            self.phones = updated
        self.scheduler.forget(account_id)
        self.login.forget(account_id)
        return {'message': '已从微信渠道移除该号码及本渠道记录。'}

    def _ensure_auth_account(self, account_id):
        with self.lock:
            if account_id in self.phones:
                return account_id
        # Backward-compatible path when caller passes a reference ID directly.
        cred = self._shared_cred(account_id)
        if isinstance(cred, dict) and re.fullmatch(r'1[3-9]\d{9}', str(cred.get('phone', ''))):
            return self.add_account(shared_id=account_id)['id']
        raise WebCheckinError('该渠道号码不存在，请先添加手机号。', 'ACCOUNT_MISSING', 404)

    def metadata(self):
        return {'active':not self.deleted,'ended':False,'server_time':self.scheduler.now().isoformat()}

    def busy_login(self, login_id):
        # WeChat channel is completely independent of the shared APP account pool.
        return False

    def forget(self, login_id):
        # Exiting or rotating a shared APP account must never clear WeChat channel state.
        return None

    def stop(self, wait=True):
        self.scheduler.shutdown(wait=wait)
        self.login.close()
        if self.deleted:
            with self.lock:
                self.phones.clear()
            self.cache.forget(scope=SCOPE)


def register(app, credentials, accounts, storage):
    controller = Controller(credentials,accounts,storage)
    blueprint = Blueprint('wechat_checkin',__name__,template_folder='templates',
        static_folder='static',static_url_path='/activities/wechat-checkin/static')

    @blueprint.before_request
    def available():
        if controller.deleted:
            raise WebCheckinError('微信签到渠道已永久移除。','PLATFORM_DELETED',410)

    @blueprint.errorhandler(WebCheckinError)
    def error_handler(error):
        value = {'error':str(error),'code':error.code}
        if hasattr(error,'retry_after'):
            value['retry_after'] = error.retry_after
        return jsonify(value),error.status

    @blueprint.get('/checkin/wechat')
    def page():
        return render_template('web_checkin.html',wechat=True)

    @blueprint.get('/api/checkin-wechat/status')
    def status():
        return jsonify(controller.scheduler.status())

    @blueprint.post('/api/checkin-wechat/accounts')
    def add_account():
        payload = request.get_json(silent=True)
        if not isinstance(payload, dict):
            raise WebCheckinError('请输入手机号或选择参考号码。', 'INVALID_OPERATION', 400)
        return jsonify(controller.add_account(
            phone=payload.get('phone', ''),
            label=payload.get('label', ''),
            shared_id=payload.get('shared_id', ''),
        ))

    @blueprint.post('/api/checkin-wechat/accounts/remove')
    def remove_account():
        payload = request.get_json(silent=True)
        if not isinstance(payload, dict):
            raise WebCheckinError('请选择需要移除的号码。', 'INVALID_OPERATION', 400)
        return jsonify(controller.remove_account(payload.get('id')))

    @blueprint.post('/api/checkin-wechat/settings')
    def settings():
        return jsonify(controller.scheduler.update_settings(request.get_json()))

    @blueprint.post('/api/checkin-wechat/run')
    def run():
        payload = request.get_json()
        if not isinstance(payload,dict):
            raise WebCheckinError('请选择需要处理的账号。','INVALID_OPERATION',400)
        return jsonify(controller.scheduler.run(payload.get('id'),payload.get('kind','refresh')))

    @blueprint.post('/api/checkin-wechat/sms')
    @blueprint.post('/api/checkin-wechat/login')
    def authenticate():
        payload = request.get_json()
        if not isinstance(payload,dict) or not isinstance(payload.get('id'),str):
            raise WebCheckinError('请选择需要登录的微信渠道号码。','INVALID_OPERATION',400)
        login_id = controller._ensure_auth_account(payload['id'])
        with controller.lock:
            if login_id in controller.auth_busy or controller.scheduler.busy_login(login_id):
                raise WebCheckinError('该号码正在处理登录或签到，请稍候。','ACCOUNT_BUSY',409)
            controller.auth_busy.add(login_id)
        try:
            if request.path.endswith('/sms'):
                return jsonify(controller.login.sms(login_id))
            result = controller.login.login(login_id,payload.get('code'))
            controller.scheduler.logged_in(login_id)
            return jsonify(result)
        finally:
            with controller.lock:
                controller.auth_busy.discard(login_id)

    app.register_blueprint(blueprint)
    return controller
