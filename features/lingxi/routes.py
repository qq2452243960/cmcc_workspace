"""Lingxi chat, SSE streaming, instant multi-account broadcast, scheduled messaging assembly, and HTTP routes."""
from __future__ import annotations

import json
import secrets
import threading
import time

from flask import Response, jsonify, request, stream_with_context

from features.lingxi.client import Account, LingxiError
from features.lingxi.content_source import ContentFetchCoordinator, sanitize_url_for_display, validate_api_source
from features.lingxi.instant_batch import LingxiInstantBatchRunner
from features.lingxi.scheduler import LingxiScheduler, TaskError
from workspace.accounts.login import AppCredentialError, AppLoginError
from workspace.http_transport import RequestException
from workspace.ui_assets import render_ui_page


def register_lingxi(app, coordinator, *, database, chat_fn=None):
    """Assemble LingxiScheduler (1..1024 independent concurrency), instant batch runner, and HTTP routes."""
    unified = coordinator.unified
    chat_call = chat_fn or coordinator.bindings.chat

    def prepare_scheduled_chat(login_id):
        saved = unified.get_id(login_id)
        if saved is None:
            raise TaskError('账号已退出，请重新登录后预约')
        with unified.phone_lock(saved.phone):
            if saved.status == 'login_required':
                raise TaskError('账号需要重新验证，请打开账号管理')
            try:
                coordinator.ensure_token(saved)
            except (AppLoginError, LingxiError, RequestException) as error:
                raise TaskError('账号校验未通过，请校验并重连后重新预约') from error

    def send_scheduled_chat(login_id, content, on_sent):
        def ready_credentials():
            with unified.lock:
                current = unified.get_id(login_id)
                if current is None:
                    raise TaskError('共享账号已退出，本次未发送')
                if current.status == 'login_required':
                    raise TaskError('共享账号需要重新验证，本次未发送')
                missing = not current.token
            if missing:
                try:
                    coordinator.ensure_token(current)
                except (AppLoginError, LingxiError, RequestException) as error:
                    raise TaskError('共享账号恢复未完成，本次未发送') from error
            with unified.lock:
                current = unified.get_id(login_id)
                if current is None or current.status == 'login_required' or not current.token:
                    raise TaskError('共享账号恢复未完成，本次未发送')
                return current, current.credential_revision, current.token

        saved, revision, token = ready_credentials()
        target = Account(auth_code=token, verified=True, app_phone=saved.phone)

        # Independent conversations allow the next scheduled request to start
        # while the previous one is still streaming its reply.
        def before_send():
            nonlocal saved, revision, token
            with unified.lock:
                current = unified.get_id(login_id)
                if current is None or current.status == 'login_required' or not current.token:
                    raise TaskError('共享账号已退出或正在更新，本次未发送')
                saved, revision, token = current, current.credential_revision, current.token
                target.auth_code = token
                on_sent()

        try:
            yield from chat_call(target, content, before_send=before_send)
        except LingxiError as error:
            if error.authentication:
                with unified.lock:
                    if saved.token == token:
                        saved.token = ''
                        saved.app_context['lingxi_verified_at'] = 0
                        unified.save()
                        unified.mark(
                            saved,
                            'active',
                            '定时消息鉴权失败，将在后台维护；其他功能可继续使用',
                            expected_revision=revision,
                        )
                        app.extensions['session_maintenance'].due.pop(saved.id, None)
            raise TaskError('灵犀发送或接收失败，已保留收到的内容，本次未自动重发') from error
        except RequestException as error:
            raise TaskError('网络连接中断，已保留收到的内容，本次未自动重发') from error

    def scheduled_account_info(login_id):
        with unified.lock:
            saved = unified.get_id(login_id)
            return saved.public() if saved else None

    content_fetcher = ContentFetchCoordinator()
    lingxi_scheduler = LingxiScheduler(
        prepare_scheduled_chat,
        send_scheduled_chat,
        scheduled_account_info,
        storage=database,
        accounts_provider=unified.public,
        content_fetcher=content_fetcher,
    )
    instant_batch = LingxiInstantBatchRunner(
        prepare_scheduled_chat,
        send_scheduled_chat,
        scheduled_account_info,
        lambda: lingxi_scheduler.concurrency,
    )
    app.extensions['lingxi_scheduler'] = lingxi_scheduler
    app.extensions['lingxi_batch_runner'] = instant_batch
    test_semaphore = threading.Semaphore(4)

    def _cancel_login_all(login_id, _phone):
        lingxi_scheduler.cancel_login(login_id)
        instant_batch.cancel_login(login_id)

    coordinator.register_logout_cleaner(_cancel_login_all)
    coordinator.register_maintain_busy(lambda login_id: lingxi_scheduler.busy_login(login_id))
    coordinator.register_login_restored_hook(lingxi_scheduler.on_login_restored)

    @app.get('/lingxi')
    def lingxi_page():
        coordinator.account()
        return render_ui_page('lingxi-chat', 'index.html', title='灵犀 · 文字助手', workspace='chat', feature='lingxi')

    @app.get('/lingxi/tasks')
    def lingxi_tasks_page():
        return render_ui_page(
            'lingxi-tasks',
            'lingxi_tasks.html',
            title='定时发送 · 灵犀',
            workspace='lingxi-tasks',
            feature='lingxi',
        )

    @app.errorhandler(TaskError)
    def lingxi_task_error(error):
        return jsonify(error=str(error)), error.status

    @app.get('/api/lingxi/tasks')
    def lingxi_tasks():
        return jsonify(
            tasks=lingxi_scheduler.snapshots(),
            warning=lingxi_scheduler.warning,
            server_time=lingxi_scheduler.now().isoformat(),
            settings=lingxi_scheduler.settings(),
            api_sync=lingxi_scheduler.api_sync_status(include_url=False),
        )

    @app.get('/api/lingxi/settings')
    def lingxi_settings():
        return jsonify(
            settings=lingxi_scheduler.settings(),
            api_sync=lingxi_scheduler.api_sync_status(include_url=True),
        )

    @app.post('/api/lingxi/settings')
    def save_lingxi_settings():
        settings = lingxi_scheduler.update_settings(request.get_json())
        return jsonify(
            settings=settings,
            api_sync=lingxi_scheduler.api_sync_status(include_url=True),
            message='发送设置已保存并立即生效',
        )

    @app.post('/api/lingxi/settings/sync-now')
    def sync_lingxi_settings_now():
        summary = lingxi_scheduler.sync_from_api_now()
        return jsonify(
            api_sync=lingxi_scheduler.api_sync_status(include_url=True),
            summary=summary,
            message=summary.get('message') or '已完成 API 任务同步',
        )

    @app.post('/api/lingxi/content-source/test')
    def test_lingxi_content_source():
        payload = request.get_json()
        purpose = payload.get('purpose', 'content')
        if purpose not in ('content', 'schedule', 'feed'):
            raise TaskError('测试用途参数无效。')
        raw_source = payload.get('source') if isinstance(payload.get('source'), dict) else payload
        source = validate_api_source(raw_source, purpose=purpose)
        if not test_semaphore.acquire(blocking=False):
            raise TaskError('同时进行的 API 测试请求过多，请稍候重试。', 429)
        try:
            if purpose == 'feed':
                res = content_fetcher.resolve_feed(source, use_cache=False)
                return jsonify(
                    ok=True,
                    purpose=purpose,
                    url_display=sanitize_url_for_display(source['url']),
                    items=res['items'],
                    description=res['description'],
                    updated_at=res['updated_at'],
                    message=res['message'],
                    http_status=res['http_status'],
                    elapsed_ms=res['elapsed_ms'],
                )
            if purpose == 'schedule':
                res = content_fetcher.resolve_schedule(source, use_cache=False)
                return jsonify(
                    ok=True,
                    purpose=purpose,
                    url_display=sanitize_url_for_display(source['url']),
                    run_at=res['run_at'],
                    title=res['title'],
                    description=res['description'],
                    item_id=res['item_id'],
                    updated_at=res['updated_at'],
                    http_status=res['http_status'],
                    elapsed_ms=res['elapsed_ms'],
                )
            res = content_fetcher.resolve_content(source, use_cache=False)
            return jsonify(
                ok=True,
                purpose=purpose,
                url_display=sanitize_url_for_display(source['url']),
                text=res['text'],
                length=len(res['text']),
                title=res['title'],
                description=res['description'],
                item_id=res['item_id'],
                updated_at=res['updated_at'],
                http_status=res['http_status'],
                elapsed_ms=res['elapsed_ms'],
            )
        finally:
            test_semaphore.release()

    @app.get('/api/lingxi/tasks/<task_id>')
    def lingxi_task_detail(task_id):
        tasks = lingxi_scheduler.snapshots(task_id)
        if not tasks:
            raise TaskError('任务不存在。', 404)
        return jsonify(task=tasks[0])

    @app.post('/api/lingxi/tasks/save')
    def save_lingxi_task():
        ids = lingxi_scheduler.save(request.get_json())
        return jsonify(ids=ids, message='已保存灵犀定时发送任务')

    @app.post('/api/lingxi/tasks/sync-schedule')
    def sync_lingxi_task_schedules():
        result = lingxi_scheduler.sync_schedule(request.get_json())
        parts = []
        if result['updated']:
            parts.append(f'已更新 {result["updated"]} 项')
        if result['unchanged']:
            parts.append(f'无变化 {result["unchanged"]} 项')
        if result['failed']:
            parts.append(f'失败 {result["failed"]} 项（已保留原时间）')
        return jsonify(**result, message='，'.join(parts) if parts else '没有待同步的 API 时间任务')

    @app.post('/api/lingxi/tasks/stop')
    def stop_lingxi_task():
        lingxi_scheduler.stop(request.get_json().get('id'))
        return jsonify(message='已停止后续发送，已发出的请求继续保留回复')

    @app.post('/api/lingxi/tasks/stop-batch')
    def stop_lingxi_tasks():
        ids = lingxi_scheduler.stop_batch(request.get_json())
        return jsonify(ids=ids, message=f'已停止 {len(ids)} 项任务；正在接收的回复会保留，结束后可删除')

    @app.post('/api/lingxi/tasks/adjust')
    def adjust_lingxi_tasks():
        ids = lingxi_scheduler.adjust_batch(request.get_json())
        return jsonify(ids=ids, message=f'已调整 {len(ids)} 项任务')

    @app.post('/api/lingxi/tasks/delete')
    def delete_lingxi_task():
        lingxi_scheduler.delete(request.get_json().get('id'))
        return jsonify(message='任务已删除')

    @app.post('/api/lingxi/tasks/delete-batch')
    def delete_lingxi_tasks():
        ids = lingxi_scheduler.delete_batch(request.get_json())
        return jsonify(ids=ids, message=f'已删除 {len(ids)} 项任务及执行记录')

    @app.post('/api/lingxi/chat/batch/start')
    def start_lingxi_chat_batch():
        batch = instant_batch.start(request.get_json())
        return jsonify(batch=batch, message=f'已开始向 {batch["total"]} 个账号批量发送')

    @app.get('/api/lingxi/chat/batch/<batch_id>')
    def get_lingxi_chat_batch(batch_id):
        return jsonify(batch=instant_batch.snapshot(batch_id))

    @app.post('/api/lingxi/chat/batch/<batch_id>/stop')
    def stop_lingxi_chat_batch(batch_id):
        batch = instant_batch.stop(batch_id)
        return jsonify(batch=batch, message='已停止未发出的账号，正在接收的回复将继续保留')

    @app.get('/api/status')
    def status():
        current = coordinator.request_chat_account()
        return jsonify(**(current.status() if current else Account().status()))

    @app.post('/api/conversation/new')
    def new_conversation():
        current = coordinator.request_chat_account()
        if current is None:
            return jsonify(error='请先选择已登录账号。'), 401
        if current.lock.locked():
            return jsonify(error='请先停止接收当前回复。'), 409
        current.session_id = secrets.token_hex(16)
        return jsonify(ok=True)

    @app.post('/api/chat')
    def send_message():
        value = request.get_json(silent=True)
        message = value.get('message') if isinstance(value, dict) else None
        if not isinstance(message, str) or not message.strip() or len(message) > 8000:
            return jsonify(error='请输入 1 到 8000 个字符的文字。'), 400
        current = coordinator.request_chat_account()
        if current is None:
            return jsonify(error='请先输入手机号和验证码登录。'), 401
        saved = unified.get(current.app_phone) if current.app_phone else None
        if not current.auth_code and saved is None:
            return jsonify(error='请先输入手机号和验证码登录。'), 401
        if saved:
            try:
                with unified.phone_lock(saved.phone):
                    if saved.status != 'active' or time.time() - saved.checked_at > 300:
                        coordinator.ensure_token(saved)
                    current.auth_code, current.verified = saved.token, True
                    current.app_cookie, current.app_profile = saved.cookie, dict(saved.profile)
            except AppLoginError as exc:
                return jsonify(error=str(exc)), 401 if isinstance(exc, AppCredentialError) and exc.login_required else 502
            except LingxiError as exc:
                return jsonify(error=str(exc)), 401 if exc.authentication else 502
            except RequestException:
                return jsonify(error='暂时无法验证会话，请稍后重试。'), 502

        def events():
            used_token = current.auth_code
            try:
                for item in chat_call(current, message.strip()):
                    yield 'data: ' + json.dumps(item, ensure_ascii=False) + '\n\n'
            except LingxiError as exc:
                if exc.authentication and saved:
                    with unified.lock:
                        if saved.token == used_token:
                            saved.token = ''
                            saved.app_context['lingxi_verified_at'] = 0
                            unified.save()
                    unified.mark(saved, 'active', '灵犀会话将在使用时重连，其他功能可继续使用')
                yield (
                    'data: '
                    + json.dumps({'type': 'error', 'message': str(exc), 'authentication': exc.authentication}, ensure_ascii=False)
                    + '\n\n'
                )
            except (RequestException, UnicodeError):
                yield 'data: {"type":"error","message":"网络连接中断，请重试。"}\n\n'

        return Response(stream_with_context(events()), mimetype='text/event-stream', headers={'X-Accel-Buffering': 'no'})

    return lingxi_scheduler
