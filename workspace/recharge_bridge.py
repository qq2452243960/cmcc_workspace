"""Wednesday recharge WSGI sub-app mount and session/logout/maintenance bridge."""
from __future__ import annotations

from pathlib import Path

from flask import request
from werkzeug.middleware.dispatcher import DispatcherMiddleware

from recharge.accounts import AccountManager
from recharge.app import create_app as create_recharge_app
from recharge.cmcc import ActivityError
from recharge.scheduler import ClaimScheduler
from workspace.accounts.login import AppCredentialError, AppLoginError
from workspace.accounts.storage import LoginStorageError
from workspace.http_transport import RequestException


def register_recharge_bridge(
    app,
    coordinator,
    *,
    network,
    database,
    database_path,
    recharge_data_dir,
    recharge_manager,
    recharge_scheduler,
    regular_executor,
):
    """Mount /recharge WSGI sub-app and register logout/restore/maintenance hooks onto coordinator."""
    unified = coordinator.unified
    features = coordinator.features
    credential_cache = coordinator.credential_cache

    def current_app_login(login_id=None):
        if login_id:
            saved = unified.get_id(login_id)
            value = unified.credentials(saved.id) if saved and saved.status != 'login_required' else None
            return {key: value[key] for key in ('cookie', 'phone', 'profile')} if value else None
        # The mounted app has a distinct CSRF session. Resolve only this
        # browser's signed Lingxi session; never select another browser's account.
        browser_session = app.session_interface.open_session(app, request)
        if browser_session is None:
            return None
        with coordinator.accounts_lock:
            logged = coordinator.accounts.get(browser_session.get('sid'))
            if not logged:
                return None
            saved = unified.get(logged.app_phone)
        return current_app_login(saved.id) if saved else None

    if database is not None or recharge_data_dir is not None:
        activity_data = (
            Path(recharge_data_dir)
            if recharge_data_dir is not None
            else Path(database_path).resolve().parent / 'recharge'
        )
        if recharge_manager is None:
            recharge_manager = AccountManager(storage=activity_data / 'accounts.json', database=database)
        if recharge_scheduler is None:
            recharge_scheduler = ClaimScheduler(recharge_manager, storage=activity_data / 'schedules.json')

    def prepare_recharge_account(account):
        saved = unified.get_id(account.pool_login_id)
        if saved is None or saved.status != 'active':
            raise ActivityError('共享账号需要重新登录。', 'APP_LOGIN_REQUIRED', 401)
        try:
            coordinator.refresh_app_credentials(saved)
        except (AppLoginError, RequestException) as error:
            required = isinstance(error, AppCredentialError) and error.login_required
            raise ActivityError(
                str(error),
                'APP_LOGIN_REQUIRED' if required else 'APP_REFRESH_FAILED',
                401 if required else 502,
                retryable=not required,
            ) from error

    recharge = create_recharge_app(
        manager=recharge_manager,
        scheduler=recharge_scheduler,
        app_login_provider=current_app_login,
        app_logout_provider=coordinator.forget_app_login,
        app_accounts_provider=coordinator.accounts_view(),
        app_credentials_provider=coordinator.shared_credentials,
        credential_cache=credential_cache,
        app_prepare_provider=prepare_recharge_account,
        regular_executor=regular_executor,
    )
    recharge.config.update(
        SESSION_COOKIE_NAME='recharge_session',
        SESSION_COOKIE_PATH='/recharge',
        WORKSPACE_ACCESS_GUARDED=True,
    )
    app.extensions['recharge_app'] = recharge
    features.install_gate(recharge, fixed_id='recharge')
    recharge.add_template_global(network.sidebar, name='workspace_network')
    app.wsgi_app = DispatcherMiddleware(app.wsgi_app, {'/recharge': recharge})

    def logout_recharge_login(phone, saved, clear_fn):
        manager = recharge.extensions['accounts']
        scheduler = recharge.extensions['scheduler']
        continuous_checkin = recharge.extensions.get('continuous_checkin')
        linked = [
            a for a in manager.accounts.values()
            if saved and a.pool_login_id == saved.id
            or a.client.app_material and a.client.app_material.get('phone') == phone
        ]
        if any(scheduler.busy(a.id) for a in linked) or (
            continuous_checkin is not None and saved is not None and saved.id in continuous_checkin.active
        ):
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
                    manager.update(
                        linked_account,
                        {'authenticated': False, 'mode': 'none', 'phone': '', 'session_status': 'login_required'},
                    )
            clear_fn(phone)
        except LoginStorageError as exc:
            raise ActivityError(str(exc), 'STORAGE_ERROR', 503) from exc
        finally:
            for lock in reversed(held):
                lock.release()

    @features.scoped('recharge', skip_disabled=True)
    def restore_activity_sessions(saved):
        if not features.enabled('recharge'):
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
                linked.client.app_credentials_provider = lambda login_id=saved.id: coordinator.shared_credentials(login_id)
                snapshot = unified.credentials(saved.id)
                if snapshot is None:
                    continue
                material = linked.client.app_material
                if linked.client.mode != 'app' or not material or material.get('phone') != snapshot['phone']:
                    state = linked.client.connect_app(snapshot['cookie'], snapshot['phone'], snapshot['profile'])
                else:
                    state = (
                        linked.client.public_identity(linked.client.cached_user)
                        if linked.client.cached_user is not None
                        else linked.client.identity()
                    )
                    if not state.get('authenticated'):
                        state = linked.client.renew_app_session()
                linked.name = saved.name or saved.public()['phone_masked']
                manager.update(linked, {**state, 'session_status': 'active'})
            except ActivityError as error:
                manager.update(linked, {'authenticated': False, 'session_status': 'retry'}, error=error)
                raise
            finally:
                linked.client.operation_lock.release()

    def mark_recharge_login_required(saved, required):
        manager = recharge.extensions['accounts']
        for linked in list(manager.accounts.values()):
            if linked.pool_login_id == saved.id:
                manager.update(
                    linked,
                    {'authenticated': False, 'session_status': 'login_required'},
                    error=ActivityError(str(required), 'APP_LOGIN_REQUIRED', 401),
                )

    coordinator.register_recharge_hooks(
        logout_handler=logout_recharge_login,
        restore_sessions=restore_activity_sessions,
        on_login_required=mark_recharge_login_required,
    )
    coordinator.register_logout_cleaner(
        lambda login_id, _phone: recharge.extensions['continuous_checkin'].forget(login_id)
        if recharge.extensions.get('continuous_checkin') is not None
        else None
    )
    coordinator.register_maintain_busy(
        lambda login_id: any(
            a.pool_login_id == login_id and recharge.extensions['scheduler'].busy(a.id)
            for a in list(recharge.extensions['accounts'].accounts.values())
        )
    )
    return recharge
