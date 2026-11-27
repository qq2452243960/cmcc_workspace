from __future__ import annotations

import hmac
import json
import logging
import secrets
import re
import time
from pathlib import Path
from threading import Lock, RLock

from flask import Flask, Response, jsonify, request, session, stream_with_context, send_from_directory
from workspace.http_transport import RequestException

from features.lingxi.client import Account, LingxiError, chat, exchange_cookie, verify_token
from workspace.accounts.login import AppLoginError, AppLoginSession, AppCredentialError, SMS_VALID_SECONDS
from workspace.accounts.pool import SessionMaintenance, UnifiedLogins
from workspace.accounts.storage import DatabaseLoginStorage, LoginStorageError
from features.information import register_information
from features.mobile_rights import register_mobile_rights
from features.member_benefits.service import register_member_benefits
from features.net_age.service import register_net_age
from recharge.cmcc import ActivityError, forget_device_state
from features.lingxi.scheduler import LingxiScheduler, TaskError
from features.checkin.beans import CheckinBeans
from features.checkin.client import CheckinError, CheckinClient
from features.checkin.scheduler import CheckinScheduler, CheckinTaskError
from features.monthly_coupon.auth import MonthlyCouponAuthError
from features.monthly_coupon.client import MonthlyCouponClient
from features.monthly_coupon.scheduler import MonthlyCouponScheduler, MonthlyTaskError
from features.star_day.client import StarDayError
from features.star_day.auth import StarDayAuthError
from features.star_day.scheduler import StarDayScheduler
from workspace.accounts.credentials import CredentialCache
from workspace.platform_manager import PACKAGE_UPLOAD_PATH, PlatformManager
from workspace.feature_control import FeatureControl
from workspace.feature_runtime import create_regular_executor, regular_executor_scope
import activities
from features.coupons.client import CouponError, SORTS as COUPON_SORTS
from features.coupons.use import CouponUseManager
from features.coupons.native_device import NativeRechargeDevices
from features.coupons.native_captcha import RechargeCaptcha
from features.coupons.notices import CouponNotices
from features.coupons.captcha import register_coupon_captcha
from runtime_paths import DATA_DIR,RECHARGE_DATA_DIR,prepare_runtime_data
from workspace.access_security import AccessGate, register_access
from workspace.update_checker import register_updates
from workspace.network_access import register_network
from workspace.ui_assets import apply_ui_response_headers, install_ui_assets, render_ui_page


def create_app(*, enable_recharge=False, recharge_manager=None, recharge_scheduler=None, database_path=None, recharge_data_dir=None):
    app = Flask(__name__)
    app.config.update(
        SECRET_KEY=secrets.token_bytes(32),
        MAX_CONTENT_LENGTH=64 * 1024,
        SESSION_COOKIE_HTTPONLY=True,
        SESSION_COOKIE_SAMESITE="Strict",
    )
    register_coupon_captcha(app)
    accounts: dict[str, Account] = {}
    accounts_seen: dict[str, float] = {}
    accounts_lock = RLock()
    chat_states: dict[tuple[str, str], Account] = {}
    management_locks = {}
    lingxi_auth_locks = {}
    login_flows: dict[str, AppLoginSession] = {}
    database = DatabaseLoginStorage(database_path) if database_path is not None else None
    app.extensions['database'] = database
    regular_executor = create_regular_executor()
    app.extensions['regular_executor'] = regular_executor
    features = FeatureControl(app, database)
    access_security = register_access(app, database)
    network = register_network(app, database)
    register_updates(app, database)
    install_ui_assets(app)
    credential_cache = CredentialCache(database)
    app.extensions['credential_cache'] = credential_cache
    unified = UnifiedLogins(database)
    app.extensions["lingxi_accounts"] = accounts
    app.extensions['unified_logins'] = unified
    app.extensions['lingxi_chat_states'] = chat_states

    class _AccountsView:
        def __init__(self, provider):
            self._provider = provider
        @property
        def load_error(self):
            return unified.load_error
        def __call__(self):
            return self._provider()

    def shared_credentials(login_id):
        # Business consumers never acquire a phone lock while holding their
        # operation lock. Rotation is committed atomically in the pool.
        with unified.lock:
            saved = unified.get_id(login_id)
            if saved is not None and saved.status == 'login_required':
                raise ActivityError('APP 会话需要重新验证，请打开账号管理','APP_LOGIN_REQUIRED',401)
            value = unified.credentials(login_id)
            return {**value,'id':login_id} if value is not None else None

    def all_chat_accounts():
        with accounts_lock:
            return list({id(a): a for a in [*accounts.values(), *chat_states.values()]}.values())

    def state_for(saved):
        account()
        key = (session['sid'], saved.id)
        with accounts_lock:
            if key not in chat_states:
                target = Account(auth_code=saved.token, verified=bool(saved.token), app_cookie=saved.cookie,
                                 app_phone=saved.phone, app_profile=dict(saved.profile))
                chat_states[key] = target
            target = chat_states[key]
            target.app_cookie, target.app_profile = saved.cookie, dict(saved.profile)
            target.auth_code, target.verified = saved.token, bool(saved.token)
            return target

    def apply_login(current, record):
        target = state_for(record)
        # Updating credentials never resets this phone's conversation session.
        target.auth_code, target.verified = record.token, True
        target.app_cookie, target.app_phone = record.cookie, record.phone
        target.app_profile = dict(record.profile)
        with accounts_lock:
            accounts[session['sid']] = target
        session['login_id'] = record.id
        return target

    def sync_chat_credentials(saved):
        for logged in all_chat_accounts():
            if logged.app_phone == saved.phone and not logged.lock.locked():
                logged.auth_code, logged.verified = saved.token, bool(saved.token)
                logged.app_cookie, logged.app_profile = saved.cookie, dict(saved.profile)

    def app_verification_busy(login_id, *, relogin=False):
        return (app.extensions['services_queries'].cancellations.busy_login(login_id)
                or app.extensions['net_age'].busy_login(login_id)
                or app.extensions['member_benefits'].busy_login(login_id)
                or app.extensions['mobile_rights'].verification_busy(login_id)
                or coupon_uses.busy_login(login_id, discard_previews=relogin))

    def refresh_app_credentials(saved, *, force=False, expired_cookie=None):
        with unified.phone_lock(saved.phone):
            if app_verification_busy(saved.id):
                return
            snapshot = unified.credentials(saved.id)
            if snapshot is None:
                raise AppCredentialError('账号已退出，请重新选择账号。',login_required=True)
            if expired_cookie is not None and snapshot['cookie'] != expired_cookie:
                return  # Another request already replaced the rejected primary session.
            if not force and time.time() - snapshot['app_context'].get('refreshed_at',0) < 600:
                return
            revision = snapshot['credential_revision']
            flow = AppLoginSession.from_credentials(snapshot)
            try:
                if expired_cookie is not None:
                    flow.refresh(force_identity=True)
                else:
                    flow.refresh()
            except AppLoginError as exc:
                required = isinstance(exc,AppCredentialError) and exc.login_required
                unified.mark(saved,'login_required' if required else 'active',str(exc),expected_revision=revision)
                raise
            updated = unified.rotate_credentials(saved.phone,expected_revision=revision,cookie=flow.cookie,
                        app_context=flow.export_context(),profile=flow.user_info)
            if updated is None:
                raise AppCredentialError('账号凭据已变更，请重试。')
            app.extensions['session_maintenance'].due.pop(saved.id,None)

    @features.scoped('lingxi', skip_disabled=True)
    def ensure_token(saved, *, refresh=False):
        # Only APP renewal needs the shared phone lock. Slow Lingxi verification
        # uses its own lock so wallet/OTP operations remain independent.
        if refresh or saved.app_context.get('device_id'):
            refresh_app_credentials(saved,force=refresh)
        with accounts_lock:
            token_lock = lingxi_auth_locks.setdefault(saved.id,RLock())
        for attempt in range(2):
            retry = False
            with token_lock:
                snapshot = unified.credentials(saved.id)
                if snapshot is None:
                    raise AppCredentialError('账号已退出。',login_required=True)
                revision = snapshot['credential_revision']
                with unified.lock:
                    token = saved.token
                try:
                    if not token:
                        token = exchange_cookie(snapshot['cookie'])
                        verify_token(token)
                        verified_at = time.time()
                    elif refresh or time.time()-saved.app_context.get('lingxi_verified_at',0) >= 600:
                        try:
                            verify_token(token)
                        except LingxiError as exc:
                            if not exc.authentication:
                                raise
                            token = exchange_cookie(snapshot['cookie'])
                            verify_token(token)
                        verified_at = time.time()
                    else:
                        verified_at = saved.app_context.get('lingxi_verified_at',0)
                except LingxiError as exc:
                    if exc.authentication and attempt == 0 and not refresh:
                        retry = True
                    else:
                        unified.mark(saved,'active','灵犀会话将在使用时重连，其他功能可继续使用',expected_revision=revision)
                        raise
                if not retry:
                    with unified.lock:
                        if unified.get(saved.phone) is not saved:
                            raise AppCredentialError('账号已退出。',login_required=True)
                        if saved.credential_revision != revision:
                            continue
                        changed = saved.token != token
                        saved.token = token
                        changed = changed or saved.app_context.get('lingxi_verified_at') != verified_at
                        saved.app_context['lingxi_verified_at'] = verified_at
                        unified.mark(saved,'active','APP 会话已维护，业务使用最新凭据',expected_revision=revision)
                        if changed:
                            unified.save()
                    sync_chat_credentials(saved)
                    return
            if retry:
                refresh_app_credentials(saved,force=True)
        raise AppCredentialError('账号凭据更新中，请稍后重试。')

    def reuse_login(current, saved, activate=True):
        ensure_token(saved)
        return apply_login(current, saved) if activate else current

    def request_chat_account():
        data = request.get_json(silent=True) if request.is_json else {}
        login_id = request.args.get('login_id') or (data.get('login_id') if isinstance(data, dict) else None)
        if login_id:
            saved = unified.get_id(login_id)
            return state_for(saved) if saved else None
        return account()

    def login_operation_lock(current, manage):
        if not manage:
            return current.lock
        with accounts_lock:
            return management_locks.setdefault(session['sid'], Lock())

    def _prune_ephemeral_sessions():
        now_ts = time.monotonic()
        cutoff = now_ts - 7200
        idle_sids = [sid for sid, seen in list(accounts_seen.items())
                     if seen < cutoff and sid in accounts and not accounts[sid].lock.locked()
                     and not (sid in management_locks and management_locks[sid].locked())]
        if len(accounts) - len(idle_sids) > 256:
            remaining = sorted((seen, sid) for sid, seen in accounts_seen.items()
                               if sid not in idle_sids and sid in accounts
                               and not accounts[sid].lock.locked()
                               and not (sid in management_locks and management_locks[sid].locked()))
            idle_sids.extend(sid for _, sid in remaining[:len(accounts) - len(idle_sids) - 256])
        for sid in idle_sids:
            accounts.pop(sid, None)
            accounts_seen.pop(sid, None)
            management_locks.pop(sid, None)
            login_flows.pop(sid, None)
            for key in [k for k in chat_states if k[0] == sid and not chat_states[k].lock.locked()]:
                chat_states.pop(key, None)

    def account():
        sid = session.get("sid")
        with accounts_lock:
            if sid not in accounts:
                _prune_ephemeral_sessions()
                sid = secrets.token_hex(24)
                session["sid"] = sid
                accounts[sid] = Account()
            accounts_seen[sid] = time.monotonic()
            return accounts[sid]

    CSRF_EXEMPT_DESKTOP_PATHS = frozenset(('/_desktop/open', '/_desktop/quit'))
    CSRF_EXEMPT_PREFIXES = ('/coupon-verification/', '/login-verification/')

    def workspace_csrf_token():
        token = session.get('workspace_csrf_token')
        if not isinstance(token, str) or not token:
            token = secrets.token_urlsafe(32)
            session['workspace_csrf_token'] = token
        return token

    app.add_template_global(workspace_csrf_token, name='workspace_csrf_token')
    app.add_template_global(workspace_csrf_token, name='csrf_token')

    @app.get('/api/csrf')
    def workspace_csrf():
        response = jsonify(csrf_token=workspace_csrf_token())
        response.headers['Cache-Control'] = 'no-store'
        return response

    @app.before_request
    def local_network_access():
        origin = request.headers.get("Origin")
        expected_origin = request.host_url.rstrip("/")
        if origin and origin.rstrip("/") != expected_origin:
            return jsonify(error="请求来源不正确。"), 403
        if request.method not in ("GET", "HEAD", "OPTIONS"):
            csrf_exempt = (
                (request.method == "POST" and request.path in CSRF_EXEMPT_DESKTOP_PATHS)
                or request.path.startswith(CSRF_EXEMPT_PREFIXES)
            )
            if not csrf_exempt:
                expected_csrf = session.get("workspace_csrf_token", "")
                provided_csrf = request.headers.get("X-CSRF-Token", "")
                if (
                    not isinstance(expected_csrf, str)
                    or not expected_csrf
                    or not provided_csrf
                    or not hmac.compare_digest(expected_csrf, provided_csrf)
                ):
                    return jsonify(error="页面安全校验已过期，请重试。", code="CSRF_REJECTED"), 403
        if request.method == "POST":
            if request.path == PACKAGE_UPLOAD_PATH:
                if not origin or origin.rstrip("/") != expected_origin:
                    return jsonify(error="请求来源不正确。"), 403
                return None  # The local package endpoint accepts a bounded ZIP body.
            if request.path.startswith(CSRF_EXEMPT_PREFIXES):
                return None  # The fixed verification gateway validates its SDK form bodies.
            if not request.is_json:
                return jsonify(error="请使用 JSON 请求。"), 415
            if not isinstance(request.get_json(silent=True), dict):
                return jsonify(error="请使用 JSON 对象。"), 400

    @app.after_request
    def headers(response):
        response.headers["Cache-Control"] = "no-store"
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; script-src 'self'; style-src 'self'; "
            "connect-src 'self'; img-src 'self' data: https:; frame-ancestors 'none'"
        )
        if request.path.startswith(CSRF_EXEMPT_PREFIXES):
            response.headers['Content-Security-Policy'] = (
                "default-src 'none'; sandbox; frame-ancestors 'none'"
            )
        elif request.path in ('/static/coupon-captcha.html', '/static/login-captcha.html'):
            response.headers['Content-Security-Policy'] = (
                "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
                "connect-src 'self'; img-src 'self' data: blob:; frame-ancestors 'self'"
            )
        elif request.path == '/static/coupon-risk.html':
            response.headers['Content-Security-Policy'] = (
                "default-src 'none'; script-src 'self' 'sha256-jaXSMZkH6ElxynB94tatvuV5ECHT5Cc1Pbwl6nn3qK8='; "
                "connect-src 'self'; frame-ancestors 'self'; base-uri 'none'; object-src 'none'"
            )
        apply_ui_response_headers(response)
        return response

    @app.get("/")
    def index():
        account()
        return render_ui_page("home", "home.html", title="工作台 · 本地工具台", workspace="home")

    @app.get('/favicon.ico')
    def favicon():return send_from_directory(app.static_folder,'app.ico',mimetype='image/x-icon')

    @app.get('/accounts')
    def account_center():
        account()
        return render_ui_page('accounts', 'accounts.html', title='账号管理 · 本地工具台', workspace='accounts')

    @app.get('/lingxi')
    def lingxi_page():
        account()
        return render_ui_page('lingxi-chat', 'index.html', title='灵犀 · 文字助手', workspace='chat', feature='lingxi')

    @app.get('/lingxi/tasks')
    def lingxi_tasks_page():
        return render_ui_page("lingxi-tasks", "lingxi_tasks.html", title="定时发送 · 灵犀", workspace="lingxi-tasks", feature="lingxi")

    @app.get('/checkin')
    def checkin_page():
        return render_ui_page(
            'checkin',
            'checkin.html',
            title='签到有礼 · 本地工具台',
            workspace='checkin',
            feature='checkin',
            page_context={'partnerLoginsEnabled': bool(app.config.get('PARTNER_LOGINS_ENABLED'))},
        )

    @app.get('/monthly-coupon')
    def monthly_coupon_page():
        return render_ui_page(
            'monthly-coupon',
            'monthly_coupon.html',
            title='每月话费券 · 本地工具台',
            workspace='monthly-coupon',
            feature='monthly-coupon',
        )

    @app.errorhandler(MonthlyTaskError)
    @app.errorhandler(MonthlyCouponAuthError)
    def monthly_coupon_error(error):
        return jsonify(error=str(error)), error.status

    @app.get('/api/monthly-coupon/status')
    def monthly_coupon_status():
        return jsonify(monthly_scheduler.status())

    @app.post('/api/monthly-coupon/run')
    def run_monthly_coupon():
        return jsonify(message=monthly_scheduler.run(request.get_json().get('login_ids')))

    @app.post('/api/monthly-coupon/settings')
    def save_monthly_coupon_settings():
        return jsonify(message=monthly_scheduler.settings(request.get_json()))

    @app.post('/api/monthly-coupon/page')
    def save_monthly_coupon_page():
        return jsonify(monthly_scheduler.update_page(request.get_json()))

    @app.errorhandler(CheckinTaskError)
    def checkin_task_error(error):
        return jsonify(error=str(error)), error.status

    @app.get('/coupons')
    def coupons_page():
        return render_ui_page(
            'coupons',
            'coupons.html',
            title='我的卡券 · 本地工具台',
            workspace='coupons',
            feature='coupons',
        )

    @app.errorhandler(CouponError)
    def coupon_error(error):
        result = {'error':str(error), 'code':error.code}
        login_id = request.args.get('login_id') or (request.get_json(silent=True) or {}).get('login_id')
        saved = unified.get_id(login_id)
        if saved is not None:
            if error.code == 'APP_SESSION_EXPIRED':
                unified.mark(saved,'login_required',str(error),expected_revision=error.credential_revision)
            result['account'] = saved.public()
        return jsonify(result), error.status

    @app.get('/api/coupons/accounts')
    def coupon_accounts():
        return jsonify(accounts=unified.public(), reminders=coupon_reminder_summary())

    def notice_snapshots():
        with unified.lock:
            return [{**unified.credentials(saved.id),'id':saved.id} for saved in unified.records.values()]

    coupon_notices=CouponNotices(notice_snapshots,credential_cache,database)
    app.extensions['coupon_notices']=coupon_notices

    @app.get('/api/coupons/notices')
    def notices_status():
        return jsonify(coupon_notices.get())

    def coupon_credentials(login_id):
        with unified.lock:
            saved = unified.get_id(login_id)
            if saved is None:
                raise CouponError('请选择共享账号池中的账号。', 'ACCOUNT_NOT_FOUND', 404)
            if saved.status != 'active':
                raise CouponError('此账号尚未就绪，请从左侧账号管理恢复登录。', 'APP_LOGIN_REQUIRED', 401)
            return {**unified.credentials(login_id),'id':login_id}

    def recover_coupon_app(login_id, snapshot):
        saved = unified.get_id(login_id)
        if saved is None:
            raise CouponError('账号已退出，请重新选择账号。','ACCOUNT_NOT_FOUND',404)
        with unified.phone_lock(saved.phone):
            if app_verification_busy(login_id):
                raise CouponError('该账号正在验证码或用券流程中，请完成后再恢复登录。','ACCOUNT_BUSY',409)
            try:
                refresh_app_credentials(saved,force=True,expired_cookie=snapshot['cookie'])
            except AppLoginError as error:
                required = isinstance(error,AppCredentialError) and error.login_required
                raise CouponError(str(error),'APP_LOGIN_REQUIRED' if required else 'APP_REFRESH_FAILED',401 if required else 502) from error

    # The wallet entry's public deep-link channel applies independently of
    # the account's private APP login cookie.
    coupon_recharge_devices=NativeRechargeDevices(coupon_credentials,database)
    coupon_uses = CouponUseManager(coupon_credentials, storage=database,
        payment_credentials_provider_by_id=unified.credentials,
        wallet_entry='https://touch.10086.cn/i/mobile/mycoupons.html?channelId=P00000004912',credential_cache=credential_cache,
        app_session_recover=recover_coupon_app,
        recharge_devices=coupon_recharge_devices,
        recharge_captcha=RechargeCaptcha(devices=coupon_recharge_devices.legacy))
    app.extensions['coupon_uses'] = coupon_uses

    def coupon_reminder_summary():
        with coupon_uses.lock:
            submissions = dict(coupon_uses.data)
        return coupon_uses.reminders.summary([row['id'] for row in unified.public()], submissions)

    @app.post('/api/coupons/use/prepare')
    def coupon_use_prepare():
        payload = request.get_json()
        saved = unified.get_id(payload.get('login_id', ''))
        if saved is None:
            raise CouponError('请选择账号及卡券。', 'INVALID_SELECTION', 400)
        return jsonify(coupon_uses.prepare(saved.id, payload.get('coupon_id', ''), retry=payload.get('retry', False)))

    @app.post('/api/coupons/use/sms')
    def coupon_use_sms():
        return jsonify(coupon_uses.sms(request.get_json().get('operation_id', '')))

    @app.post('/api/coupons/use/confirm')
    def coupon_use_confirm():
        payload = request.get_json()
        return jsonify(coupon_uses.confirm(payload.get('operation_id', ''),
            sms_code=payload.get('sms_code', ''), charge_amount=payload.get('charge_amount', ''),
            captcha_token=payload.get('captcha_token', ''), risk_token=payload.get('risk_token', ''),
            risk_lid=payload.get('risk_lid', ''), prepare_risk=payload.get('prepare_risk', False),
            browser_user_agent=request.headers.get('User-Agent', '')))

    @app.get('/api/coupons')
    def coupon_list():
        login_id = request.args.get('login_id', '')
        state, sort = request.args.get('state', 'available'), request.args.get('sort', 'default')
        page = request.args.get('page', '1')
        if state not in ('available', 'history') or sort not in COUPON_SORTS or not re.fullmatch(r'[1-9]\d{0,3}', page):
            raise CouponError('卡券筛选或页码无效，请刷新后重试。', 'INVALID_QUERY', 400)
        saved = unified.get_id(login_id)
        if saved is None:
            raise CouponError('请选择共享账号池中的账号。', 'ACCOUNT_NOT_FOUND', 404)
        result = coupon_uses.query(login_id, state=state, page=int(page), sort=sort)
        coupon_uses.bind_pending(login_id, result['items'])
        result['pending_orders'] = coupon_uses.pending(login_id)
        result['reminder'] = coupon_reminder_summary()['accounts'].get(login_id)
        return jsonify(result)

    @app.get('/api/coupons/pending')
    def coupon_pending():
        login_id = request.args.get('login_id', '')
        if unified.get_id(login_id) is None:
            raise CouponError('请选择共享账号池中的账号。', 'ACCOUNT_NOT_FOUND', 404)
        return jsonify(pending_orders=coupon_uses.pending(login_id))

    @app.post('/api/coupons/use/payment')
    def coupon_payment():
        payload = request.get_json()
        login_id = payload.get('login_id', '')
        saved = unified.get_id(login_id)
        if saved is None:
            raise CouponError('请选择共享账号池中的账号。', 'ACCOUNT_NOT_FOUND', 404)
        result = coupon_uses.payment(login_id, payload.get('order_id', ''),
                                     refresh=payload.get('refresh', False),
                                     captcha_token=payload.get('captcha_token', ''))
        if result.get('state') in ('closed', 'verification_required', 'order_status'):
            if result.get('state') == 'verification_required':
                app.extensions['coupon_captcha_app_ids'].add(result['challenge']['app_id'])
            return jsonify(result)
        import base64
        import io
        import qrcode
        from qrcode.image.svg import SvgPathImage
        image = qrcode.make(result['payment_url'], image_factory=SvgPathImage, box_size=8, border=3)
        output = io.BytesIO()
        image.save(output)
        result['qr_image'] = 'data:image/svg+xml;base64,' + base64.b64encode(output.getvalue()).decode()
        return jsonify(result)

    @app.post('/api/coupons/use/order')
    def coupon_order_action():
        payload = request.get_json()
        login_id, action = payload.get('login_id'), payload.get('action')
        if not isinstance(login_id, str) or action not in ('status', 'cancel', 'locked'):
            raise CouponError('请选择有效的订单操作。', 'INVALID_ORDER', 400)
        saved = unified.get_id(login_id)
        if saved is None:
            raise CouponError('请选择共享账号池中的账号。', 'ACCOUNT_NOT_FOUND', 404)
        if action == 'status':
            return jsonify(coupon_uses.order_status(login_id, payload.get('order_id', '')))
        if action == 'cancel':
            return jsonify(coupon_uses.cancel_order(login_id, payload.get('order_id', '')))
        return jsonify(coupon_uses.inspect_locked_coupon(login_id, payload.get('coupon_id', '')))

    @app.errorhandler(LoginStorageError)
    def account_database_error(error):
        return jsonify(error=str(error)), 503

    @app.get('/api/checkin/status')
    def checkin_status():
        if login_id := request.args.get('login_id'):
            checkin_scheduler.refresh_account(login_id)
        return jsonify(**checkin_scheduler.status(), team_awards=checkin_teams.award_status())

    @app.route('/api/checkin/beans', methods=['GET', 'POST'])
    def checkin_bean_rewards():
        if request.method == 'GET':
            login_id, kind, item_id, cost = request.args.get('login_id'), None, None, None
        else:
            payload = request.get_json(silent=True)
            if not isinstance(payload, dict):
                return jsonify(error='请提供要操作的任务或奖品。'), 400
            login_id, kind = payload.get('login_id'), payload.get('kind')
            item_id, cost = payload.get('item_id'), payload.get('cost')
            if (kind not in ('claim', 'redeem') or not isinstance(item_id, str) or not item_id
                    or kind == 'redeem' and not isinstance(cost, str)):
                return jsonify(error='请选择并确认要操作的任务或奖品。'), 400
        if not isinstance(login_id, str) or not login_id:
            return jsonify(error='请选择共享账号。'), 400
        try:
            return jsonify(checkin_beans.run(login_id, kind=kind, item_id=item_id, cost=cost))
        except CheckinError as error:
            return jsonify(error=str(error), code=error.code, uncertain=error.uncertain), error.status

    @app.post('/api/checkin/teams/awards')
    def checkin_team_awards():
        return jsonify(queued=checkin_teams.queue_awards(immediate=True))

    @app.route('/api/checkin/beans/tasks', methods=['GET', 'POST'])
    def checkin_bean_tasks():
        if request.method == 'POST':
            payload = request.get_json(silent=True)
            if not isinstance(payload, dict):
                return jsonify(error='请提供有效的任务执行参数。'), 400
            login_id = payload.get('login_id')
            if login_id is not None and (not isinstance(login_id, str) or unified.get_id(login_id) is None):
                return jsonify(error='请选择有效共享账号。'), 400
            return jsonify(queued=checkin_beans.queue(login_id))
        return jsonify(checkin_beans.task_status())

    @app.post('/api/checkin/teams/preview')
    def preview_checkin_teams():
        return jsonify(checkin_teams.preview())

    @app.post('/api/checkin/teams/join')
    def join_checkin_teams():
        return jsonify(checkin_teams.apply(request.get_json().get('plan_id')))

    @app.get('/star-day')
    def star_day_page():
        return render_ui_page(
            'star-day',
            'star_day.html',
            title='星动日 · 本地工具台',
            workspace='star-day',
            feature='star-day',
        )

    @app.errorhandler(StarDayAuthError)
    @app.errorhandler(StarDayError)
    def star_day_error(error):
        return jsonify(error=str(error), code=error.code), error.status

    @app.get('/api/star-day/status')
    def star_day_status():
        return jsonify(star_scheduler.status())

    @app.post('/api/star-day/open')
    def star_day_open():
        star_scheduler.open_page()
        return jsonify(message='活动凭据检查已安排')

    @app.post('/api/star-day/login/sms')
    def star_day_send_sms():
        return jsonify(star_scheduler.sms.send(star_scheduler.sms_snapshot(request.get_json().get('login_id'))))

    @app.post('/api/star-day/login/submit')
    def star_day_sms_login():
        return jsonify(star_scheduler.sms_login(request.get_json()))

    @app.post('/api/star-day/settings')
    def star_day_settings():
        return jsonify(message=star_scheduler.settings(request.get_json()))

    @app.post('/api/star-day/calibrate')
    def star_day_calibrate():
        return jsonify(star_scheduler.calibrate())

    @app.post('/api/star-day/signin')
    def star_day_signin():
        return jsonify(message=star_scheduler.run(request.get_json().get('login_ids')))

    @app.post('/api/star-day/recheck')
    def star_day_recheck():
        return jsonify(message=star_scheduler.run(request.get_json().get('login_ids'), inspect=True))

    @app.get('/api/star-day/products')
    def star_day_products():
        return jsonify(products=star_scheduler.products(request.args.get('login_id')))

    @app.post('/api/star-day/jobs')
    def star_day_schedule():
        return jsonify(star_scheduler.schedule(request.get_json()))

    @app.post('/api/star-day/claim')
    def star_day_claim():
        return jsonify(star_scheduler.schedule(request.get_json(), immediate=True))

    @app.get('/api/star-day/gift/options')
    def star_day_gift_options():
        return jsonify(star_scheduler.gift_options(request.args.get('login_id')))

    @app.post('/api/star-day/gift')
    def star_day_gift():
        payload = request.get_json()
        if not isinstance(payload.get('recipient'), dict):
            raise StarDayError('请选择赠送接收人。', 'INVALID_RECIPIENT', 400)
        mode = payload.get('mode', 'now')
        if mode not in ('now','daily'):
            raise StarDayError('请选择立即赠送或每天 10:00 抢购赠送。', 'INVALID_MODE', 400)
        return jsonify(star_scheduler.schedule(payload, immediate=mode == 'now'))

    @app.post('/api/star-day/jobs/stop')
    def star_day_stop():
        star_scheduler.stop(request.get_json().get('id'))
        return jsonify(message='任务已停止并移除。')

    @app.post('/api/checkin/settings')
    def save_checkin_settings():
        return jsonify(checkin_scheduler.update_settings(request.get_json()))

    @app.post('/api/checkin/tasks/save')
    def save_checkin_tasks():
        return jsonify(message=checkin_scheduler.save(request.get_json()))

    @app.post('/api/checkin/tasks/stop')
    def stop_checkin_tasks():
        checkin_scheduler.stop(request.get_json().get('ids'))
        return jsonify(message='已停止所选任务，已发出的请求会保留结果')

    @app.post('/api/checkin/run')
    def run_checkin():
        data = request.get_json()
        if data.get('kind') != 'signin':
            return jsonify(error='此入口仅执行每日签到。'), 400
        return jsonify(message=checkin_scheduler.run(data.get('login_ids')))

    @app.errorhandler(TaskError)
    def lingxi_task_error(error):
        return jsonify(error=str(error)),error.status

    @app.get('/api/lingxi/tasks')
    def lingxi_tasks():
        return jsonify(tasks=lingxi_scheduler.snapshots(),warning=lingxi_scheduler.warning,
                       server_time=lingxi_scheduler.now().isoformat(),settings=lingxi_scheduler.settings())

    @app.get('/api/lingxi/settings')
    def lingxi_settings():
        return jsonify(settings=lingxi_scheduler.settings())

    @app.post('/api/lingxi/settings')
    def save_lingxi_settings():
        return jsonify(settings=lingxi_scheduler.update_settings(request.get_json()),message='发送设置已保存并立即生效')

    @app.get('/api/lingxi/tasks/<task_id>')
    def lingxi_task_detail(task_id):
        tasks=lingxi_scheduler.snapshots(task_id)
        if not tasks:raise TaskError('任务不存在。',404)
        return jsonify(task=tasks[0])

    @app.post('/api/lingxi/tasks/save')
    def save_lingxi_task():
        ids=lingxi_scheduler.save(request.get_json())
        return jsonify(ids=ids,message='已保存灵犀定时发送任务')

    @app.post('/api/lingxi/tasks/stop')
    def stop_lingxi_task():
        lingxi_scheduler.stop(request.get_json().get('id'))
        return jsonify(message='已停止后续发送，已发出的请求继续保留回复')

    @app.post('/api/lingxi/tasks/stop-batch')
    def stop_lingxi_tasks():
        ids=lingxi_scheduler.stop_batch(request.get_json())
        return jsonify(ids=ids,message=f'已停止 {len(ids)} 项任务；正在接收的回复会保留，结束后可删除')

    @app.post('/api/lingxi/tasks/adjust')
    def adjust_lingxi_tasks():
        ids=lingxi_scheduler.adjust_batch(request.get_json())
        return jsonify(ids=ids,message=f'已调整 {len(ids)} 项任务')

    @app.post('/api/lingxi/tasks/delete')
    def delete_lingxi_task():
        lingxi_scheduler.delete(request.get_json().get('id'))
        return jsonify(message='任务已删除')

    @app.post('/api/lingxi/tasks/delete-batch')
    def delete_lingxi_tasks():
        ids=lingxi_scheduler.delete_batch(request.get_json())
        return jsonify(ids=ids,message=f'已删除 {len(ids)} 项任务及执行记录')

    @app.get("/api/status")
    def status():
        current = request_chat_account()
        return jsonify(**(current.status() if current else Account().status()))

    @app.get('/api/logins')
    def saved_logins():
        selected = unified.get(account().app_phone)
        return jsonify(accounts=unified.public(), active_id=selected.id if selected else '',
                       storage='sqlite' if database is not None else 'memory', warning=unified.warning)

    @app.post('/api/login/select')
    def select_login():
        data = request.get_json(silent=True) or {}
        saved = unified.get_id(data.get('id'))
        if saved is None:
            return jsonify(error='该账号登录态不存在，请重新短信登录。'), 400
        current = state_for(saved)
        held_lock = current.lock
        if not held_lock.acquire(blocking=False):
            return jsonify(error='这个账号正在接收回复，请稍后切换。'), 409
        try:
            with unified.phone_lock(saved.phone):
                current = reuse_login(current, saved)
            return jsonify(**current.status(), login_id=saved.id)
        except (LingxiError,AppLoginError) as exc:
            return jsonify(error=str(exc)), 400
        except RequestException:
            return jsonify(error='连接登录验证服务失败，请稍后重试。'), 502
        finally:
            held_lock.release()

    def login_flow():
        account()
        sid = session["sid"]
        with accounts_lock:
            if sid not in login_flows:
                login_flows[sid] = AppLoginSession()
            return login_flows[sid]

    @app.post("/api/logins/sms")
    @app.post("/api/login/sms")
    @app.post('/api/logins/relogin/sms')
    def send_login_sms():
        if unified.load_error:
            raise LoginStorageError(unified.load_error)
        value = request.get_json(silent=True)
        relogin = request.path == '/api/logins/relogin/sms'
        target = unified.get_id(value.get('id')) if relogin else None
        if relogin and target is None:
            return jsonify(error='账号已退出，请重新添加账号。'), 404
        phone = target.phone if relogin else value.get('phone')
        if not relogin and (not isinstance(phone, str) or not re.fullmatch(r'1[3-9][0-9]{9}', phone)):
            return jsonify(error='请输入正确的 11 位手机号。'), 400
        manage = request.path.startswith('/api/logins/')
        force = value.get('force') is True
        request_id = value.get('sms_request_id')
        want_resend = value.get('resend') is True
        current = account()
        flow = None
        held_lock = login_operation_lock(current, manage)
        if not held_lock.acquire(blocking=False):
            return jsonify(error="正在登录或接收回复，请稍候。"), 409
        try:
            status_code = 200
            with unified.phone_lock(phone):
                saved = unified.get(phone)
                if relogin and saved is not target:
                    response_payload, status_code = {'error': '账号已退出，请重新添加账号。'}, 404
                else:
                    reauthenticate = saved and (saved.status == 'login_required' or relogin and force)
                    if saved and app_verification_busy(saved.id, relogin=bool(relogin and reauthenticate)):
                        response_payload, status_code = {
                            'error': '该账号正在用券或业务退订验证中，请完成后再重新登录。',
                            'code': 'ACCOUNT_BUSY',
                        }, 409
                    else:
                        reused_payload = None
                        if saved and not reauthenticate:
                            try:
                                current = reuse_login(current, saved, activate=not manage)
                                reused_payload = (
                                    {'reused': True, 'account': saved.public()}
                                    if manage
                                    else {'reused': True, **current.status()}
                                )
                            except LingxiError as exc:
                                raise
                            except AppCredentialError as exc:
                                if not exc.login_required:
                                    raise
                        if reused_payload is not None:
                            response_payload = reused_payload
                        else:
                            with unified.lock:
                                flow = unified.pending.get(phone)
                            if flow is None or time.monotonic() - flow.sms_sent_at >= SMS_VALID_SECONDS:
                                device_id = flow.device_id if flow is not None else saved.app_context.get('device_id') if saved else None
                                flow = AppLoginSession()
                                if device_id:
                                    flow.device_id = device_id
                                with unified.lock:
                                    unified.pending[phone] = flow
                            with accounts_lock:
                                login_flows[session['sid']] = flow
                            resend = want_resend and (request_id is None or request_id == flow.sms_request_id)
                            if flow.phone == phone and not resend:
                                response_payload = flow.sms_status(reused=True)
                            else:
                                response_payload = flow.send_sms(phone)
            return jsonify(**response_payload), status_code
        except AppLoginError as exc:
            return jsonify(error=str(exc), code=exc.code, retry_after=exc.retry_after), 400
        except LingxiError as exc:
            return jsonify(error=str(exc)), 400
        except RequestException:
            return jsonify(error='连接登录验证服务失败，请稍后重试。'), 502
        finally:
            held_lock.release()

    @app.post("/api/logins/login")
    @app.post("/api/login")
    @app.post('/api/logins/relogin')
    def login():
        if unified.load_error:
            raise LoginStorageError(unified.load_error)
        app_login_complete = False
        value = request.get_json(silent=True)
        relogin = request.path == '/api/logins/relogin'
        target = unified.get_id(value.get('id')) if relogin else None
        if relogin and target is None:
            return jsonify(error='账号已退出，请重新添加账号。'), 404
        phone, code = target.phone if relogin else value.get('phone'), value.get('code')
        if not isinstance(phone, str) or not isinstance(code, str):
            return jsonify(error="请输入手机号和短信验证码。"), 400
        name = '' if relogin else value.get('name','')
        if not isinstance(name, str) or len(name.strip()) > 40:
            return jsonify(error="账号备注最多 40 个字。"), 400
        stripped_name = name.strip()
        manage = request.path.startswith('/api/logins/')
        force = value.get('force') is True
        request_id = value.get('sms_request_id')
        captcha = ({'risk_token': value.get('risk_token', ''), 'challenge_id': value.get('challenge_id', '')}
                   if 'risk_token' in value or 'challenge_id' in value else {})
        current = account()
        held_lock = login_operation_lock(current, manage)
        if not held_lock.acquire(blocking=False):
            return jsonify(error="正在登录或接收回复，请稍候。"), 409
        try:
            restored_id = None
            error_result = None
            with unified.phone_lock(phone):
                saved = unified.get(phone)
                if relogin and saved is not target:
                    error_result = ({'error': '账号已退出，请重新添加账号。'}, 404)
                else:
                    reauthenticate = saved and (saved.status == 'login_required' or relogin and force)
                    if saved and app_verification_busy(saved.id, relogin=bool(relogin and reauthenticate)):
                        error_result = ({
                            'error': '该账号正在用券或业务退订验证中，请完成后再重新登录。',
                            'code': 'ACCOUNT_BUSY',
                        }, 409)
                    elif saved and not reauthenticate:
                        current = reuse_login(current, saved, activate=not manage)
                    else:
                        with unified.lock:
                            pending = unified.pending.get(phone)
                        if request_id is not None and (pending is None or request_id != pending.sms_request_id):
                            latest = (pending.sms_status(reused=True) if pending is not None and pending.phone == phone
                                      and time.monotonic() - pending.sms_sent_at < SMS_VALID_SECONDS else None)
                            message = '验证码已更新，请填写最近收到的验证码。' if latest else '本次验证码已失效，请重新获取。'
                            error_result = ({'error': message, 'code': 'SMS_FLOW_CHANGED', 'sms': latest}, 409)
                        else:
                            flow = pending if pending is not None else login_flow()
                            cookie = flow.login(phone, code, **captcha)
                            app_login_complete = True
                            token = ''
                            if features.enabled('lingxi'):
                                from workspace.feature_runtime import FeatureLease, feature_scope
                                with feature_scope(FeatureLease(features, 'lingxi')):
                                    token = exchange_cookie(cookie)
                                    verify_token(token)
                            profile = dict(flow.user_info) if isinstance(flow.user_info, dict) else {}
                            context = flow.export_context()
                            saved = unified.remember(phone, cookie, profile, token, stripped_name,
                                                     app_context=context if isinstance(context,dict) else None)
                            app.extensions['session_maintenance'].due.pop(saved.id, None)
                            restored_id = saved.id
                            if not manage:
                                current = apply_login(current, saved)
            if error_result is not None:
                return jsonify(**error_result[0]), error_result[1]
            with accounts_lock:
                login_flows.pop(session["sid"], None)
            if restored_id is not None:
                platforms.login_restored(restored_id)
                if restored := app.extensions.get('net_age_surprise_login_restored'):
                    restored(restored_id)
            return jsonify(account=saved.public(), message='账号已重新登录，任务绑定和备注已保留' if relogin else '账号已加入共享账号池') if manage else jsonify(**current.status(), login_id=saved.id)
        except AppLoginError as exc:
            return jsonify(error=str(exc), code=exc.code, challenge=exc.challenge), 400
        except LingxiError as exc:
            return jsonify(error=str(exc), app_login_complete=app_login_complete), 400
        except RequestException:
            return jsonify(error="连接灵犀登录服务失败，请稍后重试。", app_login_complete=app_login_complete), 502
        finally:
            held_lock.release()

    @app.post('/api/logins/rename')
    def rename_login():
        if unified.load_error:
            raise LoginStorageError(unified.load_error)
        data = request.get_json(silent=True) or {}
        saved = unified.get_id(data.get('id'))
        name = data.get('name', '')
        if saved is None or not isinstance(name, str) or len(name.strip()) > 40:
            return jsonify(error='请选择账号，备注最多 40 个字。'), 400
        with unified.lock:
            saved.name = name.strip()
            unified.save()
        return jsonify(account=saved.public())

    @app.post('/api/logins/check')
    def check_login():
        data = request.get_json(silent=True) or {}
        saved = unified.get_id(data.get('id'))
        if saved is None:
            return jsonify(error='账号已退出，请重新登录。'), 400
        try:
            if not features.enabled('lingxi'):
                refresh_app_credentials(saved,force=True)
            ensure_token(saved,refresh=True)
            restore_activity_sessions(saved)
            return jsonify(account=saved.public(), message='登录态有效，关联活动会话已恢复')
        except (LingxiError,AppLoginError) as exc:
            return jsonify(error=str(exc)), 400
        except RequestException:
            return jsonify(error='连接验证服务失败，请稍后重试。'), 502
        except ActivityError as exc:
            return jsonify(error=str(exc)), exc.status

    def clear_login_states(phone):
        with unified.phone_lock(phone):
            saved = unified.get(phone)
            try:
                if saved is not None:
                    login_id = saved.id
                    app.extensions['mobile_rights'].forget(login_id)
                    app.extensions['member_benefits'].forget(login_id, phone=phone)
                    app.extensions['net_age'].forget(login_id, phone=phone)
                    app.extensions['net_age_surprise_scheduler'].forget(login_id)
                    app.extensions['services_queries'].cancellations.forget(login_id)
                    if 'partner_logins' in app.extensions:
                        app.extensions['partner_logins'].forget(login_id)
                    platforms.forget(login_id)
                    star_scheduler.forget(login_id)
                    monthly_scheduler.forget(login_id)
                    checkin_scheduler.forget(login_id)
                    checkin_beans.forget(login_id, phone=phone)
                    lingxi_scheduler.cancel_login(login_id)
                    coupon_uses.forget(login_id)
                    if enable_recharge:
                        continuous_checkin = recharge.extensions.get('continuous_checkin')
                        if continuous_checkin is not None:
                            continuous_checkin.forget(login_id)
                    forget_device_state(database, phone, login_id=login_id)
                    credential_cache.forget(login_id)
                else:
                    forget_device_state(database, phone)
                unified.forget(phone)
            except ActivityError:
                raise
            except LoginStorageError as exc:
                raise ActivityError(str(exc), 'STORAGE_ERROR', 503) from exc
            except Exception as exc:
                if getattr(exc, 'status', None) == 409:
                    code = getattr(exc, 'code', None)
                    raise ActivityError(str(exc), code if isinstance(code, str) and code else 'ACCOUNT_BUSY', 409) from exc
                raise
            if saved is not None:
                with accounts_lock:
                    lingxi_auth_locks.pop(login_id, None)
                    for key in [k for k in chat_states if k[1] == login_id]:
                        chat_states.pop(key).clear()
        for logged in all_chat_accounts():
            if logged.app_phone == phone:
                logged.clear()

    def logout_busy_error(saved):
        if app.extensions['mobile_rights'].busy_login(saved.id):
            return '该账号正在连接权益会话、领取权益或发送活动验证码，请完成后退出。', 'ACCOUNT_BUSY'
        if app_verification_busy(saved.id):
            return '该账号正在用券、会员领取、网龄或业务退订验证中，请完成后退出。', 'ACCOUNT_BUSY'
        if app.extensions['net_age_surprise_scheduler'].busy_login(saved.id):
            return '该账号正在执行网龄惊喜盲盒任务，请完成后退出。', 'ACCOUNT_BUSY'
        if platforms.busy_login(saved.id):
            return '该账号正在执行活动或短信验证，请完成后退出。', 'ACCOUNT_BUSY'
        if star_scheduler.busy_login(saved.id):
            return '该账号正在执行星动日任务，请完成后退出。', 'ACCOUNT_BUSY'
        if monthly_scheduler.busy_login(saved.id):
            return '该账号正在执行每月话费券，请完成后退出。', 'ACCOUNT_BUSY'
        if checkin_scheduler.busy_login(saved.id):
            return '该账号正在签到或领取，请完成后退出。', 'ACCOUNT_BUSY'
        if checkin_beans.busy_login(saved.id):
            return '该账号正在执行 AI 豆任务，请完成后退出。', 'ACCOUNT_BUSY'
        if any(a.app_phone == saved.phone and a.lock.locked() for a in all_chat_accounts()):
            return '该账号正在接收回复，请稍后退出。', 'ACCOUNT_BUSY'
        return None

    def forget_app_login(phone):
        with unified.phone_lock(phone):
            forget_locked_app_login(phone)

    def forget_locked_app_login(phone):
        saved = unified.get(phone)
        if saved is not None:
            busy = logout_busy_error(saved)
            if busy is not None:
                raise ActivityError(busy[0], busy[1], 409)
        elif any(a.app_phone == phone and a.lock.locked() for a in all_chat_accounts()):
            # The caller's own logout holds no account lock.
            raise ActivityError('该账号正在接收回复或登录，请完成后退出。', 'ACCOUNT_BUSY', 409)
        if not enable_recharge:
            clear_login_states(phone)
            return
        manager = recharge.extensions['accounts']
        scheduler = recharge.extensions['scheduler']
        continuous_checkin = recharge.extensions.get('continuous_checkin')
        linked = [a for a in manager.accounts.values() if saved and a.pool_login_id == saved.id
                  or a.client.app_material and a.client.app_material.get('phone') == phone]
        if any(scheduler.busy(a.id) for a in linked) or (
                continuous_checkin is not None and saved is not None and saved.id in continuous_checkin.active):
            raise ActivityError('请先停止该账号的活动任务，再退出统一登录。', 'JOB_RUNNING', 409)
        held = []
        try:
            for linked_account in linked:
                if not linked_account.client.operation_lock.acquire(blocking=False):
                    raise ActivityError('该账号会话正在恢复或查询，请完成后退出。', 'ACCOUNT_BUSY', 409)
                held.append(linked_account.client.operation_lock)
            for linked_account in linked:
                removing = linked_account.id != 'default' and len(manager.accounts) > 1
                with scheduler.lock:
                    managed_job = bool(scheduler.jobs.get(linked_account.id, {}).get('managed'))
                if removing or managed_job:
                    scheduler.remove(linked_account.id)
                else:
                    scheduler.cancel([linked_account.id])
                linked_account.pool_login_id = ''
                if removing:
                    manager.remove(linked_account.id)
                else:
                    linked_account.client.logout()
                    if linked_account.id == 'default':
                        linked_account.name = '账号 1'
                    manager.update(linked_account, {'authenticated': False, 'mode': 'none', 'phone': '', 'session_status': 'login_required'})
            clear_login_states(phone)
        except LoginStorageError as exc:
            raise ActivityError(str(exc), 'STORAGE_ERROR', 503) from exc
        finally:
            for lock in reversed(held):
                lock.release()

    @app.post('/api/logins/logout')
    def logout_managed_login():
        if unified.load_error:
            raise LoginStorageError(unified.load_error)
        data = request.get_json(silent=True) or {}
        saved = unified.get_id(data.get('id'))
        if saved is None:
            return jsonify(error='账号已退出。'), 400
        try:
            forget_app_login(saved.phone)
        except ActivityError as exc:
            return jsonify(error=str(exc), code=exc.code), exc.status
        return jsonify(accounts=unified.public())

    @app.post("/api/logout")
    def logout():
        current = account()
        if current.lock.locked():
            return jsonify(error="请先停止接收当前回复。"), 409
        if current.app_phone:
            if unified.load_error:
                raise LoginStorageError(unified.load_error)
            try:
                forget_app_login(current.app_phone)
            except ActivityError as exc:
                return jsonify(error=str(exc), code=exc.code), exc.status
        current.clear()
        with accounts_lock:
            login_flows.pop(session["sid"], None)
        return jsonify(**current.status())

    @app.post("/api/conversation/new")
    def new_conversation():
        current = request_chat_account()
        if current is None:
            return jsonify(error="请先选择已登录账号。"), 401
        if current.lock.locked():
            return jsonify(error="请先停止接收当前回复。"), 409
        current.session_id = secrets.token_hex(16)
        return jsonify(ok=True)

    @app.post("/api/chat")
    def send_message():
        value = request.get_json(silent=True)
        message = value.get("message") if isinstance(value, dict) else None
        if not isinstance(message, str) or not message.strip() or len(message) > 8000:
            return jsonify(error="请输入 1 到 8000 个字符的文字。"), 400
        current = request_chat_account()
        if current is None:
            return jsonify(error="请先输入手机号和验证码登录。"), 401
        saved = unified.get(current.app_phone) if current.app_phone else None
        if not current.auth_code and saved is None:
            return jsonify(error="请先输入手机号和验证码登录。"), 401
        if saved:
            try:
                with unified.phone_lock(saved.phone):
                    if saved.status != 'active' or time.time() - saved.checked_at > 300:
                        ensure_token(saved)
                    current.auth_code, current.verified = saved.token, True
                    current.app_cookie, current.app_profile = saved.cookie, dict(saved.profile)
            except AppLoginError as exc:
                return jsonify(error=str(exc)), 401 if isinstance(exc,AppCredentialError) and exc.login_required else 502
            except LingxiError as exc:
                return jsonify(error=str(exc)), 401 if exc.authentication else 502
            except RequestException:
                return jsonify(error='暂时无法验证会话，请稍后重试。'), 502

        def events():
            used_token = current.auth_code
            try:
                for item in chat(current, message.strip()):
                    yield "data: " + json.dumps(item, ensure_ascii=False) + "\n\n"
            except LingxiError as exc:
                if exc.authentication and saved:
                    with unified.lock:
                        if saved.token == used_token:
                            saved.token = ''
                            saved.app_context['lingxi_verified_at'] = 0
                            unified.save()
                    unified.mark(saved, 'active', '灵犀会话将在使用时重连，其他功能可继续使用')
                yield "data: " + json.dumps({"type": "error", "message": str(exc), "authentication": exc.authentication}, ensure_ascii=False) + "\n\n"
            except (RequestException, UnicodeError):
                yield 'data: {"type":"error","message":"网络连接中断，请重试。"}\n\n'

        return Response(stream_with_context(events()), mimetype="text/event-stream", headers={"X-Accel-Buffering": "no"})

    if enable_recharge:
        from werkzeug.middleware.dispatcher import DispatcherMiddleware
        from recharge.app import create_app as create_recharge_app
        from recharge.accounts import AccountManager

        def current_app_login(login_id=None):
            if login_id:
                saved = unified.get_id(login_id)
                value = unified.credentials(saved.id) if saved and saved.status != 'login_required' else None
                return {key:value[key] for key in ('cookie','phone','profile')} if value else None
            # The mounted app has a distinct CSRF session. Resolve only this
            # browser's signed Lingxi session; never select another browser's account.
            browser_session = app.session_interface.open_session(app, request)
            if browser_session is None:
                return None
            with accounts_lock:
                logged = accounts.get(browser_session.get('sid'))
                if not logged:
                    return None
                saved = unified.get(logged.app_phone)
            return current_app_login(saved.id) if saved else None

        if database is not None or recharge_data_dir is not None:
            activity_data=Path(recharge_data_dir) if recharge_data_dir is not None else Path(database_path).resolve().parent/'recharge'
            if recharge_manager is None:
                recharge_manager = AccountManager(storage=activity_data/'accounts.json', database=database)
            if recharge_scheduler is None:
                from recharge.scheduler import ClaimScheduler
                recharge_scheduler=ClaimScheduler(recharge_manager,storage=activity_data/'schedules.json')
        def prepare_recharge_account(account):
            saved = unified.get_id(account.pool_login_id)
            if saved is None or saved.status != 'active':
                raise ActivityError('共享账号需要重新登录。', 'APP_LOGIN_REQUIRED', 401)
            try:
                refresh_app_credentials(saved)
            except (AppLoginError, RequestException) as error:
                required = isinstance(error, AppCredentialError) and error.login_required
                raise ActivityError(str(error), 'APP_LOGIN_REQUIRED' if required else 'APP_REFRESH_FAILED',
                                    401 if required else 502, retryable=not required) from error

        recharge = create_recharge_app(manager=recharge_manager, scheduler=recharge_scheduler,
                                      app_login_provider=current_app_login, app_logout_provider=forget_app_login,
                                      app_accounts_provider=_AccountsView(unified.public), app_credentials_provider=shared_credentials,credential_cache=credential_cache,
                                      app_prepare_provider=prepare_recharge_account,
                                      regular_executor=regular_executor)
        recharge.config.update(SESSION_COOKIE_NAME='recharge_session', SESSION_COOKIE_PATH='/recharge', WORKSPACE_ACCESS_GUARDED=True)
        app.extensions['recharge_app'] = recharge
        features.install_gate(recharge, fixed_id='recharge')
        recharge.add_template_global(network.sidebar, name='workspace_network')
        app.wsgi_app = DispatcherMiddleware(app.wsgi_app, {'/recharge': recharge})

    @features.scoped('recharge', skip_disabled=True)
    def restore_activity_sessions(saved):
        if not enable_recharge or not features.enabled('recharge'):
            return
        manager, scheduler = recharge.extensions['accounts'], recharge.extensions['scheduler']
        for linked in list(manager.accounts.values()):
            if linked.pool_login_id != saved.id:
                continue
            if scheduler.snapshots().get(linked.id, {}).get('managed'):
                # Fixed Wednesday workers prepare their own activity session
                # at 07:55. Other businesses do not depend on this restoration.
                continue
            if scheduler.busy(linked.id) or not linked.client.operation_lock.acquire(blocking=False):
                continue
            try:
                linked.client.app_credentials_provider = lambda login_id=saved.id: shared_credentials(login_id)
                snapshot = unified.credentials(saved.id)
                if snapshot is None:
                    continue
                material = linked.client.app_material
                if linked.client.mode != 'app' or not material or material.get('phone') != snapshot['phone']:
                    state = linked.client.connect_app(snapshot['cookie'],snapshot['phone'],snapshot['profile'])
                else:
                    state = linked.client.public_identity(linked.client.cached_user) if linked.client.cached_user is not None else linked.client.identity()
                    if not state.get('authenticated'):
                        state = linked.client.renew_app_session()
                linked.name = saved.name or saved.public()['phone_masked']
                manager.update(linked, {**state, 'session_status':'active'})
            except ActivityError as error:
                manager.update(linked, {'authenticated':False, 'session_status':'retry'}, error=error)
                raise
            finally:
                linked.client.operation_lock.release()

    def maintain_login(saved):
        with unified.phone_lock(saved.phone):
            if unified.get(saved.phone) is not saved:
                return True
            if lingxi_scheduler.busy_login(saved.id):
                return False
            if star_scheduler.busy_login(saved.id):
                return False
            if platforms.busy_login(saved.id):
                return False
            if checkin_scheduler.busy_login(saved.id):
                return False
            if monthly_scheduler.busy_login(saved.id):
                return False
            if app.extensions['mobile_rights'].busy_login(saved.id):
                return False
            if app_verification_busy(saved.id):
                return False
            if enable_recharge:
                activity_manager = recharge.extensions['accounts']
                activity_scheduler = recharge.extensions['scheduler']
                if any(a.pool_login_id == saved.id and activity_scheduler.busy(a.id)
                       for a in list(activity_manager.accounts.values())):
                    return False
            if any(a.app_phone == saved.phone and a.lock.locked() for a in all_chat_accounts()):
                return False
        # Only the primary APP refresh takes the phone lock. Business SSO
        # checks use their own sessions and cannot hold up another feature.
        errors = []
        try:
            refresh_app_credentials(saved)
            if features.enabled('lingxi'):
                ensure_token(saved)
        except (LingxiError,AppLoginError,RequestException) as error:
            errors.append(error)
        if not any(isinstance(e,AppCredentialError) and e.login_required for e in errors):
            try:
                restore_activity_sessions(saved)
            except ActivityError as error:
                errors.append(error)
        if errors:
            required = next((e for e in errors if isinstance(e,AppCredentialError) and e.login_required),None)
            if not required:
                unified.mark(saved, 'active','后台维护暂未完成，将自动重试；其他功能可继续使用')
            if required and enable_recharge:
                manager = recharge.extensions['accounts']
                for linked in list(manager.accounts.values()):
                    if linked.pool_login_id == saved.id:
                        manager.update(linked,{'authenticated':False,'session_status':'login_required'},
                            error=ActivityError(str(required),'APP_LOGIN_REQUIRED',401))
            return False
        return True

    def prepare_scheduled_chat(login_id):
        saved=unified.get_id(login_id)
        if saved is None:raise TaskError('账号已退出，请重新登录后预约')
        with unified.phone_lock(saved.phone):
            if saved.status=='login_required':raise TaskError('账号需要重新验证，请打开账号管理')
            try:ensure_token(saved)
            except (AppLoginError,LingxiError,RequestException) as error:
                raise TaskError('账号校验未通过，请校验并重连后重新预约') from error

    def send_scheduled_chat(login_id,content,on_sent):
        def ready_credentials():
            with unified.lock:
                current=unified.get_id(login_id)
                if current is None:
                    raise TaskError('共享账号已退出，本次未发送')
                if current.status=='login_required':
                    raise TaskError('共享账号需要重新验证，本次未发送')
                missing=not current.token
            if missing:
                try:ensure_token(current)
                except (AppLoginError,LingxiError,RequestException) as error:
                    raise TaskError('共享账号恢复未完成，本次未发送') from error
            with unified.lock:
                current=unified.get_id(login_id)
                if current is None or current.status=='login_required' or not current.token:
                    raise TaskError('共享账号恢复未完成，本次未发送')
                return current,current.credential_revision,current.token

        saved,revision,token=ready_credentials()
        target=Account(auth_code=token,verified=True,app_phone=saved.phone)
        # Independent conversations allow the next scheduled request to start
        # while the previous one is still streaming its reply.
        def before_send():
            nonlocal saved,revision,token
            with unified.lock:
                current=unified.get_id(login_id)
                if current is None or current.status=='login_required' or not current.token:
                    raise TaskError('共享账号已退出或正在更新，本次未发送')
                saved,revision,token=current,current.credential_revision,current.token
                target.auth_code=token
                on_sent()
        try:yield from chat(target,content,before_send=before_send)
        except LingxiError as error:
            if error.authentication:
                with unified.lock:
                    if saved.token==token:
                        saved.token = ''
                        saved.app_context['lingxi_verified_at'] = 0
                        unified.save()
                        unified.mark(saved,'active','定时消息鉴权失败，将在后台维护；其他功能可继续使用',expected_revision=revision)
                        app.extensions['session_maintenance'].due.pop(saved.id,None)
            raise TaskError('灵犀发送或接收失败，已保留收到的内容，本次未自动重发') from error
        except RequestException as error:
            raise TaskError('网络连接中断，已保留收到的内容，本次未自动重发') from error

    def scheduled_account_info(login_id):
        with unified.lock:
            saved=unified.get_id(login_id)
            return saved.public() if saved else None

    lingxi_scheduler=LingxiScheduler(prepare_scheduled_chat,send_scheduled_chat,scheduled_account_info,storage=database)
    app.extensions['lingxi_scheduler']=lingxi_scheduler
    def checkin_credentials(login_id):
        with unified.lock:
            saved = unified.get_id(login_id)
            if saved is None:
                raise CheckinError('共享账号需要重新登录，请在账号管理填写验证码。', 'APP_LOGIN_REQUIRED', 401)
            snapshot = {**unified.credentials(login_id), 'id': login_id, 'primary_status': saved.status}
            if saved.status == 'login_required' and credential_cache.load('qwhdmark:1021122301', snapshot) is None:
                raise CheckinError('APP 及签到活动均需要恢复登录，请在账号管理验证。', 'APP_LOGIN_REQUIRED', 401)
            return snapshot

    def _checkin_accounts():
        result = unified.public()
        for item in result:
            if item['status'] == 'login_required':
                snapshot = unified.credentials(item['id'])
                if snapshot is not None and credential_cache.load('qwhdmark:1021122301', {**snapshot, 'id': item['id']}) is not None:
                    item.update(status='active', activity_session_valid=True, app_login_required=True)
        return result

    checkin_accounts = _AccountsView(_checkin_accounts)

    checkin_scheduler = CheckinScheduler(checkin_credentials, checkin_accounts, storage=database,
        client_factory=lambda provider:CheckinClient(provider,credential_cache=credential_cache))
    app.extensions['checkin_scheduler'] = checkin_scheduler
    def bean_query(login_id, kind):
        from features.information.bills import BillError
        from features.information.usage import UsageError
        from features.information.services import ServicesError
        try:
            if kind == 'usage':
                return app.extensions['usage_queries'].query(login_id)
            if kind == 'overview':
                app.extensions['usage_queries'].query(login_id)
                app.extensions['services_queries'].query(login_id)
            queries = app.extensions['bill_queries']
            result = queries.query(login_id, queries.months()[0])
            if kind == 'balance' and result['balance'] is None:
                raise CheckinError('未查到真实余额，未提交任务完成记录。', 'BALANCE_QUERY_FAILED')
            return result
        except (BillError, UsageError, ServicesError) as error:
            raise CheckinError(str(error), error.code, error.status) from error

    from features.checkin.video import CheckinVideo
    from features.checkin.cloud import CheckinCloud
    from features.checkin.migu import CheckinMigu
    from features.checkin.baidu_map import CheckinBaiduMap
    from features.checkin.taobao import CheckinTaobao
    from features.checkin.cainiao import CheckinCainiao
    checkin_beans = CheckinBeans(checkin_scheduler, database, query=bean_query,
        video_factory=lambda login_id: CheckinVideo(lambda:checkin_credentials(login_id), credential_cache,
            recover=lambda snapshot:app.extensions['app_identity_recover'](snapshot)),
        cloud_factory=lambda login_id: CheckinCloud(lambda:checkin_credentials(login_id), credential_cache,
            recover=lambda snapshot:app.extensions['app_identity_recover'](snapshot)),
        migu_factory=lambda login_id: CheckinMigu(lambda:checkin_credentials(login_id), credential_cache),
        baidu_map_factory=lambda login_id: CheckinBaiduMap(lambda:checkin_credentials(login_id), credential_cache),
        taobao_factory=lambda login_id: CheckinTaobao(lambda:checkin_credentials(login_id), credential_cache),
        cainiao_factory=lambda login_id: CheckinCainiao(lambda:checkin_credentials(login_id), credential_cache),
        executor=regular_executor)
    checkin_scheduler.beans = checkin_beans
    app.extensions['checkin_beans'] = checkin_beans
    from features.checkin.partner_logins import register_partner_logins
    register_partner_logins(app,unified.public,unified.credentials,credential_cache,checkin_beans)
    from features.checkin.teams import CheckinTeams
    checkin_teams = CheckinTeams(checkin_scheduler)
    checkin_scheduler.team_awards = checkin_teams
    app.extensions['checkin_teams'] = checkin_teams
    from features.monthly_coupon.auth import PLATFORM as MONTHLY_PLATFORM

    def monthly_credentials(login_id):
        with unified.lock:
            saved = unified.get_id(login_id)
            if saved is None:
                raise MonthlyCouponAuthError('共享账号需要重新登录，请在账号管理填写验证码。', 'APP_LOGIN_REQUIRED', 401)
            snapshot = {**unified.credentials(login_id), 'id': login_id, 'primary_status': saved.status}
            if saved.status == 'login_required' and credential_cache.load(MONTHLY_PLATFORM, snapshot) is None:
                raise MonthlyCouponAuthError('共享账号需要重新登录，请在账号管理填写验证码。', 'APP_LOGIN_REQUIRED', 401)
            return snapshot

    def _monthly_accounts():
        result = unified.public()
        for item in result:
            if item['status'] == 'login_required':
                snapshot = unified.credentials(item['id'])
                if snapshot is not None and credential_cache.load(MONTHLY_PLATFORM, {**snapshot, 'id': item['id']}) is not None:
                    item.update(status='active', activity_session_valid=True, app_login_required=True)
        return result

    monthly_accounts = _AccountsView(_monthly_accounts)

    monthly_scheduler = MonthlyCouponScheduler(monthly_credentials, monthly_accounts,
        lambda provider,**kwargs:MonthlyCouponClient(provider,credential_cache=credential_cache,**kwargs),
        storage=database, executor=regular_executor)
    app.extensions['monthly_coupon_scheduler'] = monthly_scheduler
    def star_credentials(login_id):
        with unified.lock:
            saved = unified.get_id(login_id)
            if saved is None:
                raise StarDayError('共享账号需要重新登录，请在账号管理填写验证码。', 'APP_LOGIN_REQUIRED', 401)
            return {**unified.credentials(login_id), 'id':login_id, 'status':saved.status}

    star_scheduler = StarDayScheduler(star_credentials, _AccountsView(unified.public), storage=database)
    app.extensions['star_day_scheduler'] = star_scheduler
    def activity_credentials(login_id, *, allow_cached=False):
        with unified.lock:
            saved = unified.get_id(login_id)
            if saved is None or not allow_cached and saved.status != 'active':
                return None
            return {**unified.credentials(login_id),'id':login_id,'primary_status':saved.status}

    def recover_activity_identity(snapshot):
        saved = unified.get(snapshot['phone'])
        if saved is None:
            raise AppCredentialError('账号已退出，请重新选择账号。',login_required=True)
        with unified.phone_lock(saved.phone):
            if app_verification_busy(saved.id) or monthly_scheduler.busy_login(saved.id):
                raise AppCredentialError('该账号正在用券或短信验证中，请完成后再恢复 APP 会话。')
            refresh_app_credentials(saved,force=True,expired_cookie=snapshot['cookie'])
    app.extensions['app_identity_recover'] = recover_activity_identity

    def accept_bill_credentials(snapshot, flow):
        updated = unified.rotate_credentials(snapshot['phone'], expected_revision=snapshot['credential_revision'],
            cookie=flow.cookie, app_context=flow.export_context(), profile=flow.user_info)
        if updated is not None:
            sync_chat_credentials(updated)

    register_information(app, unified.public, unified.credentials, recover=recover_activity_identity,
                         accept_credentials=accept_bill_credentials)
    register_member_benefits(app, unified.credentials, credential_cache, recover=recover_activity_identity)
    with regular_executor_scope(regular_executor):
        register_net_age(app, lambda login_id:activity_credentials(login_id, allow_cached=True),
                         unified.public, credential_cache, database, recover_activity_identity)
    register_mobile_rights(app, unified.public, unified.credentials, storage=database, cache=credential_cache,
                           recover=recover_activity_identity, accept_credentials=accept_bill_credentials)

    platforms = PlatformManager(app, root_dir=Path(activities.__file__).resolve().parent,
                                package_dir=Path(database_path).resolve().parent/'activity-plugins' if database_path is not None else None,
                                storage=database, credentials=activity_credentials, accounts=_AccountsView(unified.public),
                                features=features, regular_executor=regular_executor)
    app.extensions['platform_manager'] = platforms
    features.bind_scheduler('lingxi', lingxi_scheduler, background=('tick',), workers=('_worker','_send_one'))
    features.bind_scheduler('checkin', checkin_scheduler, background=('tick','check_startup','_enqueue'), workers=('_perform','_refresh'))
    features.bind_scheduler('checkin', checkin_beans, background=('tick','queue'), workers=('_perform_tasks',))
    features.bind_scheduler('monthly-coupon', monthly_scheduler, background=('tick','check_startup','_queue'), workers=('_perform',))
    features.bind_scheduler('star-day', star_scheduler, background=('tick','_queue'), workers=('_perform','calibrate'))
    features.bind_scheduler('net-age', app.extensions['net_age_surprise_scheduler'],
        background=('tick','login_restored'),workers=('_perform',))
    if enable_recharge:
        features.bind_scheduler('recharge', recharge.extensions['scheduler'],
            background=('tick','_sync_automatic'), workers=('_worker','_run_attempts'))
    from workspace.navigation_status import register_navigation_status
    issue_sources = {'lingxi': (lingxi_scheduler,'jobs'), 'checkin': (checkin_scheduler,'data'),
        'monthly': (monthly_scheduler,'data'), 'star': (star_scheduler,'data'), 'coupons': (coupon_uses,'data'),
        'coupon_reminders': (coupon_uses.reminders,'data')}
    if enable_recharge:
        issue_sources['recharge'] = (recharge.extensions['scheduler'],'jobs')
        issue_sources['wed_checkin'] = (recharge.extensions['continuous_checkin'],'data')
    register_navigation_status(app,unified.public,issue_sources,platforms)
    app.extensions['session_maintenance'] = SessionMaintenance(unified, maintain_login)
    app.wsgi_app = AccessGate(
        app.wsgi_app,
        access_security,
        manifest_path_getter=lambda: app.config.get('UI_MANIFEST_PATH'),
    )
    return app


_default_app = None


def get_app():
    global _default_app
    if _default_app is None:
        prepare_runtime_data()
        _default_app = create_app(
            enable_recharge=True,
            database_path=DATA_DIR / 'accounts.sqlite3',
            recharge_data_dir=RECHARGE_DATA_DIR,
        )
    return _default_app


def __getattr__(name):
    if name == 'app':
        return get_app()
    raise AttributeError(f'module {__name__!r} has no attribute {name!r}')


if __name__ == "__main__":
    import signal
    from workspace.network_access import create_http_server

    application = get_app()
    server = create_http_server(application)

    def _shutdown_signal(*_):
        server.close()

    for _sig in (signal.SIGINT, signal.SIGTERM):
        try:
            signal.signal(_sig, _shutdown_signal)
        except (ValueError, OSError):
            pass

    application.extensions['update_checker'].start()
    application.extensions['session_maintenance'].start()
    application.extensions['lingxi_scheduler'].start()
    application.extensions['checkin_scheduler'].start()
    application.extensions['monthly_coupon_scheduler'].start()
    application.extensions['star_day_scheduler'].start()
    application.extensions['net_age_surprise_scheduler'].start()
    application.extensions['platform_manager'].start()
    application.extensions['recharge_app'].extensions['scheduler'].start()
    print(f'本地工具台已启动：IPv4 http://127.0.0.1:{server.effective_port}/ · IPv6 http://[::1]:{server.effective_port}/', flush=True)
    try:
        server.run()
    finally:
        logger = logging.getLogger(__name__)
        for name, action in (
            ('update_checker', lambda: application.extensions['update_checker'].shutdown()),
            ('session_maintenance', lambda: application.extensions['session_maintenance'].stop()),
            ('lingxi_scheduler', lambda: application.extensions['lingxi_scheduler'].shutdown()),
            ('checkin_scheduler', lambda: application.extensions['checkin_scheduler'].shutdown()),
            ('monthly_coupon_scheduler', lambda: application.extensions['monthly_coupon_scheduler'].shutdown()),
            ('star_day_scheduler', lambda: application.extensions['star_day_scheduler'].shutdown()),
            ('net_age_surprise_scheduler', lambda: application.extensions['net_age_surprise_scheduler'].shutdown()),
            ('platform_manager', lambda: application.extensions['platform_manager'].shutdown()),
            ('recharge_scheduler', lambda: application.extensions['recharge_app'].extensions['scheduler'].stop()),
            ('regular_executor', lambda: application.extensions['regular_executor'].shutdown(wait=False, cancel_futures=True) if application.extensions.get('regular_executor') is not None else None),
            ('server', server.close),
            ('database', lambda: application.extensions['database'].close() if application.extensions.get('database') is not None else None),
        ):
            try:
                action()
            except Exception:
                logger.exception('停止服务组件失败：%s', name)
