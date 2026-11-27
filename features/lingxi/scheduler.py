"""Persisted, bounded Lingxi bursts with optional HTTPS API content/schedule resolution and daily API task sync."""
from __future__ import annotations

from collections import deque
from copy import deepcopy
from datetime import datetime, timedelta
import json
import math
import re
import secrets
import threading
import time

from features.lingxi.content_source import (
    ContentFetchCoordinator,
    MAX_TITLE_LENGTH,
    SHANGHAI,
    TaskError,
    sanitize_description_text,
    source_summary,
    validate_api_source,
)
from workspace.accounts.storage import LoginStorageError
from workspace.feature_runtime import feature_running

ACTIVE = {'preparing', 'running', 'queued', 'receiving', 'stopping'}
MAX_REPLY = 24000
MAX_TASKS = 50
API_SETTINGS_KEY = 'lingxi-api-settings'
_HHMM_RE = re.compile(r'^([01]\d|2[0-3]):([0-5]\d)$')
_HHMMSS_RE = re.compile(r'^([01]\d|2[0-3]):([0-5]\d):([0-5]\d)$')


def _default_api_sync() -> dict:
    return {
        'enabled': False,
        'source': None,
        'fetch_time': '09:30',
        'default_run_time': '10:00:00',
        'default_repeat_count': 3,
        'default_interval': 1.0,
        'account_scope': 'all',
        'login_ids': [],
        'auto_fetch_content_before_send': False,
        'last_fetch_date': '',
        'last_fetched_at': '',
        'last_status': 'idle',
        'last_message': '',
        'last_description': '',
        'last_items': [],
    }


def parse_time(value):
    try:
        result = datetime.fromisoformat(str(value).replace('Z', '+00:00'))
        return (result.replace(tzinfo=SHANGHAI) if result.tzinfo is None else result).astimezone(SHANGHAI)
    except (ValueError, TypeError, OverflowError) as error:
        raise TaskError('请选择有效的发送时间（北京时间）。') from error


def validate_plan(data, now, *, content_fetcher=None):
    content_mode = data.get('content_mode', 'manual')
    if content_mode not in ('manual', 'api'):
        raise TaskError('发送内容来源方式无效。')

    if content_mode == 'manual':
        content_raw = data.get('content')
        if not isinstance(content_raw, str) or not 1 <= len(content_raw.strip()) <= 8000:
            raise TaskError('发送内容须为 1～8000 个字符。')
        content = content_raw.strip()
        content_source = None
    else:
        content = ''
        content_source = validate_api_source(data.get('content_source'), purpose='content')

    time_mode = data.get('time_mode', 'manual')
    if time_mode not in ('manual', 'api'):
        raise TaskError('发送时间来源方式无效。')

    title = data.get('title')
    title_clean = title.strip()[:MAX_TITLE_LENGTH] if isinstance(title, str) and title.strip() else ''
    description = sanitize_description_text(data.get('description'))

    schedule_source = None
    schedule_resolution = None
    if time_mode == 'manual':
        target = parse_time(data.get('run_at'))
    else:
        raw_sched = data.get('schedule_source')
        if isinstance(raw_sched, dict) and raw_sched.get('same_as_content'):
            if content_mode != 'api' or content_source is None:
                raise TaskError('启用与内容共用 API 时，发送内容须先切换为从 API 获取。')
            merged_sched = {
                'url': content_source['url'],
                'method': content_source['method'],
                'request_body': content_source.get('request_body'),
                'response_type': content_source['response_type'],
                'extract_path': raw_sched.get('extract_path', content_source.get('extract_path', '')),
                'item_id': raw_sched.get('item_id', content_source.get('item_id', '')),
                'item_index': raw_sched.get('item_index', content_source.get('item_index')),
                'timeout_seconds': content_source['timeout_seconds'],
                'same_as_content': True,
            }
            schedule_source = validate_api_source(merged_sched, purpose='schedule')
        else:
            schedule_source = validate_api_source(raw_sched, purpose='schedule')

        if data.get('_resolved_run_at'):
            target = parse_time(data['_resolved_run_at'])
            schedule_resolution = data.get('schedule_resolution')
        elif content_fetcher is not None:
            resolved = content_fetcher.resolve_schedule(schedule_source, use_cache=True)
            target = parse_time(resolved['run_at'])
            if not title_clean and resolved.get('title'):
                title_clean = resolved['title']
            if not description and resolved.get('description'):
                description = resolved['description']
            schedule_resolution = {
                'synced_at': resolved['fetched_at'],
                'previous_run_at': '',
                'resolved_run_at': target.isoformat(),
                'updated_at': resolved.get('updated_at', ''),
                'error': '',
            }
        else:
            target = parse_time(data.get('run_at'))

    if target <= now or target > now + timedelta(days=366):
        msg = (
            f'API 返回的发送时间（{target.strftime("%Y-%m-%d %H:%M:%S")}）须晚于当前时间且在一年内。'
            if time_mode == 'api'
            else '发送时间须晚于当前时间，且在一年内。'
        )
        raise TaskError(msg)

    count = data.get('repeat_count', 3)
    interval = data.get('interval', 1)
    if isinstance(count, bool) or not isinstance(count, int) or not 1 <= count <= 20:
        raise TaskError('发送次数须为 1～20 的整数。')
    if isinstance(interval, bool) or not isinstance(interval, (int, float)) or not math.isfinite(interval) or not 0.2 <= interval <= 3600:
        raise TaskError('发送间隔须为 0.2～3600 秒。')
    if (count - 1) * interval > 3600:
        raise TaskError('一轮发送的总时长不能超过 1 小时。')
    weekly = data.get('weekly', False)
    if not isinstance(weekly, bool):
        raise TaskError('重复方式无效。')

    return {
        'content_mode': content_mode,
        'content': content,
        'content_source': content_source,
        'time_mode': time_mode,
        'schedule_source': schedule_source,
        'schedule_resolution': schedule_resolution,
        'title': title_clean,
        'description': description,
        'repeat_count': count,
        'interval': float(interval),
        'run_at': target.isoformat(),
        'next_run_at': target.isoformat(),
        'weekly': weekly,
    }


def _validate_api_sync_update(data: dict, existing: dict) -> dict:
    if not isinstance(data, dict):
        raise TaskError('定时 API 获取设置格式无效。')
    merged = deepcopy(existing)

    enabled = data.get('enabled', merged['enabled'])
    if not isinstance(enabled, bool):
        raise TaskError('定时 API 获取开关无效。')

    fetch_time = data.get('fetch_time', merged['fetch_time'])
    if not isinstance(fetch_time, str) or not _HHMM_RE.fullmatch(fetch_time.strip()):
        raise TaskError('每日获取时间须为 HH:MM 格式（如 09:30）。')
    fetch_time = fetch_time.strip()

    default_run_time = data.get('default_run_time', merged['default_run_time'])
    if not isinstance(default_run_time, str) or not _HHMMSS_RE.fullmatch(default_run_time.strip()):
        raise TaskError('默认活动时间须精确到秒，为 HH:MM:SS 格式（如 10:00:00）。')
    default_run_time = default_run_time.strip()

    repeat_count = data.get('default_repeat_count', merged['default_repeat_count'])
    if isinstance(repeat_count, bool) or not isinstance(repeat_count, int) or not 1 <= repeat_count <= 20:
        raise TaskError('默认发送次数须为 1～20 的整数。')

    interval = data.get('default_interval', merged['default_interval'])
    if isinstance(interval, bool) or not isinstance(interval, (int, float)) or not math.isfinite(interval) or not 0.2 <= interval <= 3600:
        raise TaskError('默认发送间隔须为 0.2～3600 秒。')
    if (repeat_count - 1) * interval > 3600:
        raise TaskError('默认一轮发送总时长不能超过 1 小时。')

    account_scope = data.get('account_scope', merged['account_scope'])
    if account_scope not in ('all', 'selected'):
        raise TaskError('账号覆盖范围无效。')

    raw_login_ids = data.get('login_ids', merged['login_ids'])
    if not isinstance(raw_login_ids, list) or any(not isinstance(item, str) or not item for item in raw_login_ids):
        raise TaskError('指定账号列表格式无效。')
    login_ids = list(dict.fromkeys(raw_login_ids))
    if enabled and account_scope == 'selected' and not login_ids:
        raise TaskError('选择指定账号模式时，请至少勾选一个共享账号。')

    auto_before = data.get('auto_fetch_content_before_send', merged['auto_fetch_content_before_send'])
    if not isinstance(auto_before, bool):
        raise TaskError('发送前复核内容选项无效。')

    raw_source = data.get('source', merged['source'])
    if raw_source is None or (isinstance(raw_source, dict) and not str(raw_source.get('url') or '').strip()):
        if enabled:
            raise TaskError('开启每日定时获取前，请填写公网 HTTPS API 地址。')
        source = None
    else:
        source = validate_api_source(raw_source, purpose='feed')

    merged.update({
        'enabled': enabled,
        'source': source,
        'fetch_time': fetch_time,
        'default_run_time': default_run_time,
        'default_repeat_count': repeat_count,
        'default_interval': float(interval),
        'account_scope': account_scope,
        'login_ids': login_ids,
        'auto_fetch_content_before_send': auto_before,
    })
    return merged


def _resolution_summary(resolution: dict | None) -> dict | None:
    if not isinstance(resolution, dict):
        return None
    text = str(resolution.get('text') or '')
    return {
        'source': resolution.get('source', ''),
        'text_preview': text[:160],
        'fetched_at': resolution.get('fetched_at', ''),
        'elapsed_ms': resolution.get('elapsed_ms', 0),
        'http_status': resolution.get('http_status', 0),
        'cache_hit': bool(resolution.get('cache_hit')),
        'fallback_used': bool(resolution.get('fallback_used')),
        'error': str(resolution.get('error') or '')[:160],
    }


class LingxiScheduler:
    def __init__(self, prepare, send, account_info, *, storage=None, now=None, accounts_provider=None, content_fetcher=None):
        self.prepare, self.send, self.account_info = prepare, send, account_info
        self.accounts_provider = accounts_provider
        self.storage = storage
        self.now = now or (lambda: datetime.now(SHANGHAI))
        self.content_fetcher = content_fetcher or ContentFetchCoordinator(now=self.now)
        self.lock = threading.RLock()
        self.jobs = {}
        self.workers = {}
        self.cancellations = {}
        self.shutdown_event = threading.Event()
        self.wake = threading.Event()
        self.thread = None
        self.warning = ''
        self.load_error = ''
        self.condition = threading.Condition(self.lock)
        self.concurrency = 256
        self.running_requests = 0
        self.pending = deque()
        self.dispatcher = None
        self.api_sync = _default_api_sync()
        self._api_sync_running = False
        if storage is not None:
            try:
                configured = storage.load_lingxi_concurrency()
                if configured is not None:
                    self.concurrency = configured
                for job in storage.load_lingxi_tasks():
                    if (
                        not re.fullmatch('[a-f0-9]{32}', job.get('id', ''))
                        or not isinstance(job.get('login_id'), str)
                        or not 1 <= job.get('repeat_count', 0) <= 20
                        or not isinstance(job.get('content'), str)
                        or not isinstance(job.get('attempts', []), list)
                    ):
                        raise ValueError
                    mode = job.get('content_mode', 'manual')
                    if mode not in ('manual', 'api'):
                        raise ValueError
                    if mode == 'api' and not isinstance(job.get('content_source'), dict):
                        raise ValueError
                    job.setdefault('content_mode', 'manual')
                    job.setdefault('content_source', None)
                    job.setdefault('time_mode', 'manual')
                    job.setdefault('schedule_source', None)
                    job.setdefault('title', '')
                    job.setdefault('description', '')
                    job.setdefault('api_sync_key', '')
                    parse_time(job['next_run_at'] or job['run_at'])
                    if job.get('state') in ACTIVE:
                        for attempt in job.get('attempts', []):
                            if attempt['status'] in {'planned', 'queued', 'receiving'}:
                                attempt['status'] = 'interrupted'
                                attempt['error'] = '服务中断，未自动重发'
                        self._finish_locked(job, 'interrupted', '上次执行被中断，未补发')
                    self.jobs[job['id']] = job
            except (LoginStorageError, ValueError, KeyError, TypeError, TaskError):
                self.jobs = {}
                self.load_error = self.warning = '灵犀任务读取失败，已保留原数据；请检查数据库。'
            try:
                saved_sync = storage.load_activity_data(API_SETTINGS_KEY)
                if isinstance(saved_sync, dict):
                    merged = _default_api_sync()
                    for key in merged:
                        if key in saved_sync:
                            merged[key] = saved_sync[key]
                    self.api_sync = merged
            except (LoginStorageError, ValueError, TypeError):
                if not self.warning:
                    self.warning = '定时 API 获取配置读取失败，已恢复默认值。'

    def _persist_locked(self, job):
        if self.storage is None:
            return
        try:
            self.storage.save_lingxi_tasks([job])
            self.warning = ''
        except LoginStorageError as error:
            self.warning = str(error)
            raise TaskError(str(error), 503) from error

    def _persist_api_sync_locked(self, data=None):
        if self.storage is None:
            return
        target = self.api_sync if data is None else data
        try:
            self.storage.save_activity_data(API_SETTINGS_KEY, target)
            self.warning = ''
        except LoginStorageError as error:
            self.warning = str(error)
            raise TaskError(str(error), 503) from error

    def snapshots(self, detail_id=None):
        with self.lock:
            values = []
            for job in self.jobs.values():
                if detail_id is not None and job['id'] != detail_id:
                    continue
                previous = [attempt for run in job.get('history', []) for attempt in run['attempts']]
                valid = [
                    attempt for attempt in [*previous, *job['attempts']]
                    if attempt['status'] == 'success' and (attempt.get('text', '').strip() or attempt.get('cards'))
                ]
                latest = max(valid, key=lambda attempt: attempt.get('finished_at') or attempt.get('sent_at') or '', default=None)
                last_reply = None
                if latest:
                    last_reply = {
                        'text': (latest.get('text', '').strip() or '已收到卡片回复，点击“查看回复”展开。')[:500],
                        'index': latest['index'],
                        'finished_at': latest.get('finished_at'),
                    }
                if detail_id is not None:
                    values.append(deepcopy({
                        **job,
                        'last_reply': last_reply,
                        'content_source_summary': source_summary(job.get('content_source')),
                        'schedule_source_summary': source_summary(job.get('schedule_source')),
                        'content_resolution_summary': _resolution_summary(job.get('content_resolution')),
                    }))
                    continue
                values.append(deepcopy({
                    **job,
                    'last_reply': last_reply,
                    'content': job['content'][:160],
                    'description': '',
                    'has_description': bool(job.get('description')),
                    'content_source': None,
                    'schedule_source': None,
                    'content_resolution': None,
                    'content_source_summary': source_summary(job.get('content_source')),
                    'schedule_source_summary': source_summary(job.get('schedule_source')),
                    'content_resolution_summary': _resolution_summary(job.get('content_resolution')),
                    'history': [],
                    'attempts': [{k: v for k, v in a.items() if k not in {'text', 'cards'}} for a in job['attempts']],
                }))
        result = []
        for job in values:
            info = self.account_info(job['login_id']) or {}
            job['account_name'] = info.get('name') or info.get('phone_masked') or '已退出账号'
            job['phone_masked'] = info.get('phone_masked', '')
            job['account_status'] = info.get('status', 'missing')
            job['sent_count'] = sum(bool(a.get('sent_at')) for a in job['attempts'])
            job['success_count'] = sum(a['status'] == 'success' for a in job['attempts'])
            job['queued_count'] = sum(a['status'] == 'queued' for a in job['attempts'])
            result.append(job)
        return sorted(result, key=lambda j: (not j['enabled'], j.get('next_run_at') or j['run_at'], j['id']))

    def settings(self):
        with self.lock:
            return {'concurrency': self.concurrency, 'running': self.running_requests, 'queued': len(self.pending)}

    def api_sync_status(self, *, include_url: bool = True):
        with self.lock:
            cfg = deepcopy(self.api_sync)
            status = {
                'enabled': cfg['enabled'],
                'source_summary': source_summary(cfg['source']),
                'fetch_time': cfg['fetch_time'],
                'default_run_time': cfg['default_run_time'],
                'default_repeat_count': cfg['default_repeat_count'],
                'default_interval': cfg['default_interval'],
                'account_scope': cfg['account_scope'],
                'login_ids': cfg['login_ids'],
                'auto_fetch_content_before_send': cfg['auto_fetch_content_before_send'],
                'last_fetch_date': cfg['last_fetch_date'],
                'last_fetched_at': cfg['last_fetched_at'],
                'last_status': cfg['last_status'],
                'last_message': cfg['last_message'],
                'last_description': cfg['last_description'],
                'syncing': self._api_sync_running,
            }
            if include_url:
                status['source'] = cfg['source']
            return status

    def update_settings(self, data):
        if not isinstance(data, dict):
            raise TaskError('请提供有效的设置对象。')
        has_concurrency = 'concurrency' in data
        has_api_sync = 'api_sync' in data
        if not has_concurrency and not has_api_sync:
            raise TaskError('请提供并发上限或定时 API 获取设置。')

        new_concurrency = None
        if has_concurrency:
            value = data.get('concurrency')
            if isinstance(value, bool) or not isinstance(value, int) or not 1 <= value <= 1024:
                raise TaskError('并发上限须为 1～1024 的整数。')
            new_concurrency = value

        with self.condition:
            new_api_sync = None
            if has_api_sync:
                new_api_sync = _validate_api_sync_update(data['api_sync'], self.api_sync)
                if new_api_sync['account_scope'] == 'selected':
                    for lid in new_api_sync['login_ids']:
                        info = self.account_info(lid)
                        if not info or info.get('status') == 'login_required':
                            raise TaskError('所选定时获取账号需要登录，请先打开账号管理。')

            if new_concurrency is not None:
                if self.storage is not None:
                    try:
                        self.storage.save_lingxi_concurrency(new_concurrency)
                    except LoginStorageError as error:
                        raise TaskError(str(error), 503) from error
                self.concurrency = new_concurrency
                self.condition.notify_all()

            if new_api_sync is not None:
                self._persist_api_sync_locked(new_api_sync)
                self.api_sync = new_api_sync
        self.wake.set()
        return self.settings()

    def save(self, data):
        if self.load_error:
            raise TaskError(self.load_error, 503)
        plan = validate_plan(data, self.now(), content_fetcher=self.content_fetcher)
        ids = data.get('login_ids')
        if not isinstance(ids, list) or not ids or any(not isinstance(i, str) or not i for i in ids):
            raise TaskError('请至少选择一个共享账号。')
        ids = list(dict.fromkeys(ids))
        for login_id in ids:
            info = self.account_info(login_id)
            if not info or info.get('status') == 'login_required':
                raise TaskError('所选账号需要登录，请先打开账号管理。')
        edit_id = data.get('id')
        with self.lock:
            if edit_id:
                if len(ids) != 1 or edit_id not in self.jobs:
                    raise TaskError('编辑时请选择一个账号和有效任务。')
                if edit_id in self.workers:
                    raise TaskError('任务正在执行，请先停止并等待回复结束。', 409)
            elif len(self.jobs) + len(ids) > MAX_TASKS:
                raise TaskError('最多保留 50 项任务，请先删除已结束的任务。')
            stamp = self.now().isoformat()
            new = []
            for login_id in ids:
                previous = self.jobs.get(edit_id, {})
                job = {
                    **plan,
                    'id': edit_id or secrets.token_hex(16),
                    'login_id': login_id,
                    'enabled': True,
                    'state': 'waiting',
                    'message': '等待预约时间',
                    'attempts': [],
                    'content_resolution': None,
                    'api_sync_key': previous.get('api_sync_key', '') if edit_id else '',
                    'created_at': previous.get('created_at', stamp),
                    'updated_at': stamp,
                    'history': [],
                }
                new.append(job)
            if self.storage is not None:
                try:
                    self.storage.save_lingxi_tasks(new)
                except LoginStorageError as error:
                    raise TaskError(str(error), 503) from error
            for job in new:
                self.jobs[job['id']] = job
        self.wake.set()
        return [job['id'] for job in new]

    def adjust_batch(self, data):
        if self.load_error:
            raise TaskError(self.load_error, 503)
        ids = data.get('ids')
        changes = data.get('changes')
        if not isinstance(ids, list) or not ids or any(not isinstance(key, str) or not key for key in ids):
            raise TaskError('请勾选要调整的任务。')
        allowed_keys = {
            'content', 'content_mode', 'content_source',
            'run_at', 'time_mode', 'schedule_source',
            'repeat_count', 'interval', 'weekly', 'title', 'description',
        }
        if not isinstance(changes, dict) or not changes or changes.keys() - allowed_keys:
            raise TaskError('请选择要修改的内容、时间或发送设置。')
        ids = list(dict.fromkeys(ids))
        now = self.now()

        # Normalize implied mode transitions cleanly before validation.
        normalized_changes = dict(changes)
        if 'content' in normalized_changes and 'content_mode' not in normalized_changes and 'content_source' not in normalized_changes:
            normalized_changes['content_mode'] = 'manual'
            normalized_changes['content_source'] = None
        elif 'content_source' in normalized_changes and 'content_mode' not in normalized_changes:
            normalized_changes['content_mode'] = 'api'
            normalized_changes['content'] = ''
        if 'run_at' in normalized_changes and 'time_mode' not in normalized_changes and 'schedule_source' not in normalized_changes:
            normalized_changes['time_mode'] = 'manual'
            normalized_changes['schedule_source'] = None
        elif 'schedule_source' in normalized_changes and 'time_mode' not in normalized_changes:
            normalized_changes['time_mode'] = 'api'

        with self.lock:
            candidates = []
            for task_id in ids:
                job = self.jobs.get(task_id)
                if job is None:
                    raise TaskError('所选任务已被删除，请刷新列表。', 404)
                if not job['enabled'] or job['state'] != 'waiting' or task_id in self.workers:
                    raise TaskError('仅支持批量调整待执行任务，请刷新后重新选择。', 409)
                candidates.append(deepcopy(job))

        # Validate outside lock if schedule_source requires network fetch.
        needs_time_fetch = normalized_changes.get('time_mode') == 'api'
        validated_pairs = []
        for job in candidates:
            merged_input = {**job, 'run_at': job['next_run_at'], **normalized_changes}
            if not needs_time_fetch and merged_input.get('time_mode') == 'api':
                merged_input['_resolved_run_at'] = merged_input['run_at']
            plan = validate_plan(merged_input, now, content_fetcher=self.content_fetcher if needs_time_fetch else None)
            validated_pairs.append((job['id'], plan))

        with self.lock:
            updated = []
            for task_id, plan in validated_pairs:
                job = self.jobs.get(task_id)
                if job is None:
                    raise TaskError('所选任务已被删除，请刷新列表。', 404)
                if not job['enabled'] or job['state'] != 'waiting' or task_id in self.workers:
                    raise TaskError('仅支持批量调整待执行任务，请刷新后重新选择。', 409)
                item = {**job, 'updated_at': now.isoformat(), 'message': '预约已批量调整，等待执行'}
                for key in ('content_mode', 'content', 'content_source', 'repeat_count', 'interval', 'weekly', 'title', 'description'):
                    if key in normalized_changes:
                        item[key] = plan[key]
                if any(k in normalized_changes for k in ('run_at', 'time_mode', 'schedule_source')):
                    item['time_mode'] = plan['time_mode']
                    item['schedule_source'] = plan['schedule_source']
                    item['schedule_resolution'] = plan['schedule_resolution']
                    item['run_at'] = plan['run_at']
                    item['next_run_at'] = plan['run_at']
                updated.append(item)
            if self.storage is not None:
                try:
                    self.storage.save_lingxi_tasks(updated)
                except LoginStorageError as error:
                    raise TaskError(str(error), 503) from error
            for job in updated:
                self.jobs[job['id']] = job
        self.wake.set()
        return ids

    def sync_schedule(self, data=None):
        if self.load_error:
            raise TaskError(self.load_error, 503)
        raw_ids = data.get('ids') if isinstance(data, dict) else None
        with self.lock:
            if raw_ids is not None:
                if not isinstance(raw_ids, list) or not raw_ids or any(not isinstance(k, str) or not k for k in raw_ids):
                    raise TaskError('请勾选要同步时间的任务。')
                ids = list(dict.fromkeys(raw_ids))
                targets = []
                for task_id in ids:
                    job = self.jobs.get(task_id)
                    if job is None:
                        raise TaskError('所选任务已不存在，请刷新列表。', 404)
                    if not job['enabled'] or job['state'] != 'waiting' or task_id in self.workers:
                        raise TaskError('仅支持同步待执行任务的 API 时间。', 409)
                    if job.get('time_mode') != 'api' or not isinstance(job.get('schedule_source'), dict):
                        raise TaskError('所选任务未配置从 API 获取时间。')
                    targets.append((task_id, deepcopy(job['schedule_source']), job['next_run_at']))
            else:
                targets = [
                    (job['id'], deepcopy(job['schedule_source']), job['next_run_at'])
                    for job in self.jobs.values()
                    if job.get('enabled') and job.get('state') == 'waiting' and job['id'] not in self.workers
                    and job.get('time_mode') == 'api' and isinstance(job.get('schedule_source'), dict)
                ]
        if not targets:
            return {'updated': 0, 'unchanged': 0, 'failed': 0, 'results': []}

        fetched_map: dict[str, dict] = {}
        error_map: dict[str, str] = {}
        seen_batch: dict[str, dict] = {}
        now = self.now()
        for task_id, source, _prev in targets:
            cache_key = json.dumps(source, ensure_ascii=False, sort_keys=True)
            if cache_key in seen_batch:
                entry = seen_batch[cache_key]
                if entry['ok']:
                    fetched_map[task_id] = entry['data']
                else:
                    error_map[task_id] = entry['error']
                continue
            try:
                resolved = self.content_fetcher.resolve_schedule(source, use_cache=False)
                dt = parse_time(resolved['run_at'])
                if dt <= now or dt > now + timedelta(days=366):
                    raise TaskError(f'API 返回的时间（{dt.strftime("%Y-%m-%d %H:%M:%S")}）已过期或超出一年范围，已保留原预约时间。')
                seen_batch[cache_key] = {'ok': True, 'data': {**resolved, 'normalized_run_at': dt.isoformat()}}
                fetched_map[task_id] = seen_batch[cache_key]['data']
            except TaskError as error:
                seen_batch[cache_key] = {'ok': False, 'error': str(error)}
                error_map[task_id] = str(error)

        updated_count = unchanged_count = failed_count = 0
        results = []
        to_persist = []
        stamp = self.now().isoformat()
        with self.lock:
            for task_id, _source, _prev in targets:
                job = self.jobs.get(task_id)
                if job is None or not job['enabled'] or job['state'] != 'waiting' or task_id in self.workers:
                    continue
                if task_id in error_map:
                    failed_count += 1
                    job['schedule_resolution'] = {
                        'synced_at': stamp,
                        'previous_run_at': job['next_run_at'],
                        'resolved_run_at': job['next_run_at'],
                        'updated_at': '',
                        'error': error_map[task_id],
                    }
                    job['updated_at'] = stamp
                    to_persist.append(job)
                    results.append({'id': task_id, 'status': 'failed', 'error': error_map[task_id], 'next_run_at': job['next_run_at']})
                    continue
                resolved = fetched_map[task_id]
                new_run_at = resolved['normalized_run_at']
                old_run_at = job['next_run_at']
                changed = new_run_at != old_run_at
                job['schedule_resolution'] = {
                    'synced_at': resolved['fetched_at'],
                    'previous_run_at': old_run_at,
                    'resolved_run_at': new_run_at,
                    'updated_at': resolved.get('updated_at', ''),
                    'error': '',
                }
                if resolved.get('title'):
                    job['title'] = resolved['title']
                if resolved.get('description'):
                    job['description'] = resolved['description']
                if changed:
                    job['run_at'] = new_run_at
                    job['next_run_at'] = new_run_at
                    job['message'] = '已从 API 同步最新发送时间'
                    updated_count += 1
                else:
                    unchanged_count += 1
                job['updated_at'] = stamp
                to_persist.append(job)
                results.append({'id': task_id, 'status': 'updated' if changed else 'unchanged', 'next_run_at': new_run_at, 'error': ''})
            if to_persist and self.storage is not None:
                try:
                    self.storage.save_lingxi_tasks(to_persist)
                except LoginStorageError as error:
                    raise TaskError(str(error), 503) from error
        self.wake.set()
        return {'updated': updated_count, 'unchanged': unchanged_count, 'failed': failed_count, 'results': results}

    def _target_sync_login_ids(self, cfg: dict) -> list[str]:
        if cfg['account_scope'] == 'selected':
            return [
                lid for lid in cfg['login_ids']
                if (info := self.account_info(lid)) and info.get('status') != 'login_required'
            ]
        if self.accounts_provider is None:
            return []
        return [
            acc['id'] for acc in self.accounts_provider()
            if isinstance(acc, dict) and acc.get('id') and acc.get('status') != 'login_required'
        ]

    def _apply_synced_items_locked(self, items: list[dict], login_ids: list[str], cfg: dict, stamp: str) -> dict:
        created = updated = skipped_existing = 0
        cap_reached = False
        to_persist = []
        pending_new = 0
        source = cfg['source']
        for item in items:
            sync_key = item['api_sync_key']
            for login_id in login_ids:
                existing = next(
                    (j for j in self.jobs.values() if j['login_id'] == login_id and j.get('api_sync_key') == sync_key),
                    None,
                )
                content_mode = 'api' if cfg.get('auto_fetch_content_before_send') else 'manual'
                content_source = None
                content_text = item['content']
                if content_mode == 'api' and source is not None:
                    content_source = validate_api_source(
                        {
                            **source,
                            'item_id': item.get('item_id', ''),
                            'item_index': item.get('item_index'),
                            'fallback_content': item['content'],
                        },
                        purpose='content',
                    )
                    content_text = ''
                sched_source = None
                if source is not None:
                    sched_source = validate_api_source(
                        {
                            **source,
                            'item_id': item.get('item_id', ''),
                            'item_index': item.get('item_index'),
                            'same_as_content': content_mode == 'api',
                        },
                        purpose='schedule',
                    )
                if existing is not None:
                    if existing['enabled'] and existing['state'] == 'waiting' and existing['id'] not in self.workers:
                        existing.update({
                            'content_mode': content_mode,
                            'content': content_text,
                            'content_source': content_source,
                            'time_mode': 'api',
                            'schedule_source': sched_source,
                            'schedule_resolution': {
                                'synced_at': stamp,
                                'previous_run_at': existing['next_run_at'],
                                'resolved_run_at': item['run_at'],
                                'updated_at': item.get('updated_at', ''),
                                'error': '',
                            },
                            'title': item.get('title', ''),
                            'description': item.get('description', ''),
                            'repeat_count': item['repeat_count'],
                            'interval': item['interval'],
                            'weekly': item['weekly'],
                            'run_at': item['run_at'],
                            'next_run_at': item['run_at'],
                            'updated_at': stamp,
                            'message': '已从 API 同步最新任务信息',
                        })
                        to_persist.append(existing)
                        updated += 1
                    else:
                        skipped_existing += 1
                    continue
                if len(self.jobs) + pending_new >= MAX_TASKS:
                    cap_reached = True
                    break
                job = {
                    'id': secrets.token_hex(16),
                    'login_id': login_id,
                    'content_mode': content_mode,
                    'content': content_text,
                    'content_source': content_source,
                    'time_mode': 'api',
                    'schedule_source': sched_source,
                    'schedule_resolution': {
                        'synced_at': stamp,
                        'previous_run_at': '',
                        'resolved_run_at': item['run_at'],
                        'updated_at': item.get('updated_at', ''),
                        'error': '',
                    },
                    'title': item.get('title', ''),
                    'description': item.get('description', ''),
                    'api_sync_key': sync_key,
                    'repeat_count': item['repeat_count'],
                    'interval': item['interval'],
                    'run_at': item['run_at'],
                    'next_run_at': item['run_at'],
                    'weekly': item['weekly'],
                    'enabled': True,
                    'state': 'waiting',
                    'message': '已从 API 自动同步，等待预约时间',
                    'attempts': [],
                    'content_resolution': None,
                    'created_at': stamp,
                    'updated_at': stamp,
                    'history': [],
                }
                to_persist.append(job)
                pending_new += 1
                created += 1
            if cap_reached:
                break
        if to_persist:
            if self.storage is not None:
                try:
                    self.storage.save_lingxi_tasks(to_persist)
                except LoginStorageError as error:
                    raise TaskError(str(error), 503) from error
            for job in to_persist:
                self.jobs[job['id']] = job
        return {'created': created, 'updated': updated, 'skipped_existing': skipped_existing, 'cap_reached': cap_reached}

    def _run_api_sync(self, *, manual: bool = False) -> dict:
        with self.lock:
            cfg = deepcopy(self.api_sync)
            source = cfg.get('source')
        if source is None:
            with self.lock:
                self._api_sync_running = False
            if manual:
                raise TaskError('请先在发送设置中配置公网 HTTPS API 地址。')
            return {'status': 'idle', 'created': 0, 'updated': 0, 'skipped_expired': 0, 'skipped_existing': 0}

        now = self.now()
        today = now.strftime('%Y-%m-%d')
        stamp = now.isoformat()
        try:
            feed = self.content_fetcher.resolve_feed(source, use_cache=not manual)
            raw_items = feed.get('items') or []
            feed_desc = feed.get('description') or ''
            updated_at = feed.get('updated_at') or ''
            if not raw_items:
                msg = feed.get('message') or '今日暂无活动'
                with self.lock:
                    self.api_sync.update({
                        'last_fetch_date': today,
                        'last_fetched_at': stamp,
                        'last_status': 'empty',
                        'last_message': msg,
                        'last_description': feed_desc,
                        'last_items': [],
                    })
                    self._persist_api_sync_locked()
                return {'status': 'empty', 'message': msg, 'created': 0, 'updated': 0, 'skipped_expired': 0, 'skipped_existing': 0}

            normalized_items = []
            skipped_expired = 0
            for idx, item in enumerate(raw_items):
                content_val = str(item.get('content') or '').strip()
                if not content_val:
                    continue
                if item.get('run_at'):
                    target_dt = parse_time(item['run_at'])
                else:
                    target_dt = parse_time(f'{today}T{cfg["default_run_time"]}+08:00')
                if target_dt <= now or target_dt > now + timedelta(days=366):
                    skipped_expired += 1
                    continue
                rc = item.get('repeat_count', cfg['default_repeat_count'])
                iv = item.get('interval', cfg['default_interval'])
                if (rc - 1) * iv > 3600:
                    rc, iv = cfg['default_repeat_count'], cfg['default_interval']
                wk = item.get('weekly', False)
                item_id = str(item.get('id') or '').strip()
                sync_key = f'{target_dt.strftime("%Y-%m-%d")}:{item_id or target_dt.isoformat()}'
                normalized_items.append({
                    'api_sync_key': sync_key,
                    'item_id': item_id,
                    'item_index': None if item_id else idx,
                    'title': item.get('title') or '',
                    'description': item.get('description') or feed_desc,
                    'content': content_val,
                    'run_at': target_dt.isoformat(),
                    'repeat_count': rc,
                    'interval': float(iv),
                    'weekly': bool(wk),
                    'updated_at': updated_at,
                })

            login_ids = self._target_sync_login_ids(cfg)
            with self.lock:
                if normalized_items and login_ids:
                    counts = self._apply_synced_items_locked(normalized_items, login_ids, cfg, stamp)
                else:
                    counts = {'created': 0, 'updated': 0, 'skipped_existing': 0, 'cap_reached': False}

                if not normalized_items:
                    status = 'empty'
                    msg = f'接口返回 {len(raw_items)} 条活动，但均已过发送时间，未创建任务' if skipped_expired else '今日暂无有效活动内容'
                elif not login_ids:
                    status = 'synced'
                    msg = f'已获取 {len(normalized_items)} 项活动，但当前没有可用共享账号'
                else:
                    parts = []
                    if counts['created']:
                        parts.append(f'新建 {counts["created"]} 项')
                    if counts['updated']:
                        parts.append(f'更新 {counts["updated"]} 项')
                    if counts['skipped_existing']:
                        parts.append(f'跳过已存在 {counts["skipped_existing"]} 项')
                    if skipped_expired:
                        parts.append(f'忽略已过期 {skipped_expired} 条')
                    if counts['cap_reached']:
                        parts.append('已达 50 项任务上限')
                    status = 'synced'
                    msg = f'已同步 {len(normalized_items)} 条活动（覆盖 {len(login_ids)} 个账号）：' + ('，'.join(parts) or '无变更')

                self.api_sync.update({
                    'last_fetch_date': today,
                    'last_fetched_at': stamp,
                    'last_status': status,
                    'last_message': msg,
                    'last_description': normalized_items[0]['description'] if normalized_items else feed_desc,
                    'last_items': normalized_items,
                })
                self._persist_api_sync_locked()
            self.wake.set()
            return {'status': status, 'message': msg, 'skipped_expired': skipped_expired, **counts}
        except TaskError as error:
            with self.lock:
                self.api_sync.update({
                    'last_fetch_date': today,
                    'last_fetched_at': stamp,
                    'last_status': 'failed',
                    'last_message': str(error),
                })
                try:
                    self._persist_api_sync_locked()
                except TaskError:
                    pass
            if manual:
                raise
            return {'status': 'failed', 'message': str(error), 'created': 0, 'updated': 0, 'skipped_expired': 0, 'skipped_existing': 0}
        finally:
            with self.lock:
                self._api_sync_running = False

    def sync_from_api_now(self) -> dict:
        if self.load_error:
            raise TaskError(self.load_error, 503)
        with self.lock:
            if self._api_sync_running:
                raise TaskError('正在从 API 同步任务，请稍候。', 409)
            self._api_sync_running = True
        return self._run_api_sync(manual=True)

    def on_login_restored(self, login_id: str) -> None:
        if self.load_error or not login_id:
            return
        now = self.now()
        today = now.strftime('%Y-%m-%d')
        with self.lock:
            cfg = self.api_sync
            if not cfg.get('enabled') or cfg.get('account_scope') != 'all' or cfg.get('last_fetch_date') != today:
                return
            cached = cfg.get('last_items') or []
            future_items = [item for item in cached if parse_time(item['run_at']) > now]
            if not future_items:
                return
            info = self.account_info(login_id)
            if not info or info.get('status') == 'login_required':
                return
            try:
                self._apply_synced_items_locked(future_items, [login_id], cfg, now.isoformat())
            except TaskError:
                return
        self.wake.set()

    def stop(self, task_id):
        self.stop_batch({'ids': [task_id]})

    def stop_batch(self, data):
        ids = data.get('ids') if isinstance(data, dict) else None
        if not isinstance(ids, list) or not ids or any(not isinstance(key, str) or not key for key in ids):
            raise TaskError('请勾选要停止的任务。')
        ids = list(dict.fromkeys(ids))
        stopped = []
        with self.condition:
            jobs = []
            for task_id in ids:
                job = self.jobs.get(task_id)
                if job is None:
                    raise TaskError('所选任务已不存在，请刷新列表。', 404)
                jobs.append(job)
            for job in jobs:
                task_id = job['id']
                if not job['enabled'] and job['state'] not in ACTIVE and task_id not in self.workers:
                    continue
                job['enabled'] = False
                if task_id in self.cancellations:
                    self.cancellations[task_id].set()
                for attempt in job['attempts']:
                    if attempt['status'] in {'planned', 'queued'}:
                        attempt['status'] = 'cancelled'
                        attempt['error'] = '已停止，本次未发送'
                remaining = deque()
                for item in self.pending:
                    if item[0]['id'] == task_id:
                        item[-1].set()
                    else:
                        remaining.append(item)
                self.pending = remaining
                self.condition.notify_all()
                job['state'] = 'stopping' if task_id in self.workers else 'cancelled'
                job['message'] = '已停止后续发送，正在接收的回复将保留' if task_id in self.workers else '已停止'
                job['updated_at'] = self.now().isoformat()
                self._persist_locked(job)
                stopped.append(task_id)
        self.wake.set()
        return stopped

    def cancel_login(self, login_id):
        with self.lock:
            ids = [
                j['id'] for j in self.jobs.values()
                if j['login_id'] == login_id and (j['enabled'] or j['id'] in self.workers or j['state'] in ACTIVE)
            ]
        for task_id in ids:
            self.stop(task_id)

    def delete(self, task_id):
        self.delete_batch({'ids': [task_id]})

    def delete_batch(self, data):
        if self.load_error:
            raise TaskError(self.load_error, 503)
        ids = data.get('ids') if isinstance(data, dict) else None
        if not isinstance(ids, list) or not ids or any(not isinstance(key, str) or not key for key in ids):
            raise TaskError('请勾选要删除的任务。')
        ids = list(dict.fromkeys(ids))
        with self.lock:
            for task_id in ids:
                job = self.jobs.get(task_id)
                if job is None:
                    raise TaskError('所选任务已不存在，请刷新列表。', 404)
                if task_id in self.workers or job['state'] in ACTIVE:
                    raise TaskError('所选任务正在执行，请先停止并等待结束后删除。', 409)
            if self.storage is not None:
                try:
                    self.storage.delete_lingxi_tasks(ids)
                except LoginStorageError as error:
                    raise TaskError(str(error), 503) from error
            for task_id in ids:
                self.jobs.pop(task_id)
        self.wake.set()
        return ids

    def busy_login(self, login_id):
        with self.lock:
            return any(self.jobs[i]['login_id'] == login_id for i in self.workers)

    def _finish_locked(self, job, state, message):
        job['state'] = state
        job['message'] = message
        job['last_state'] = state
        job['finished_at'] = self.now().isoformat()
        job['updated_at'] = job['finished_at']
        if job.get('weekly') and job.get('enabled'):
            target = parse_time(job['next_run_at'] or job['run_at']) + timedelta(days=7)
            while target <= self.now():
                target += timedelta(days=7)
            job['next_run_at'] = target.isoformat()
            job['state'] = 'waiting'
            job['message'] = message + '；等待下周执行'
        else:
            job['enabled'] = False
        self._persist_locked(job)

    def _maybe_trigger_daily_api_sync_locked(self, now: datetime) -> None:
        cfg = self.api_sync
        if not cfg.get('enabled') or not cfg.get('source') or self._api_sync_running:
            return
        today = now.strftime('%Y-%m-%d')
        if cfg.get('last_fetch_date') == today:
            return
        match = _HHMM_RE.fullmatch(cfg.get('fetch_time', '09:30'))
        if not match:
            return
        due = now.replace(hour=int(match.group(1)), minute=int(match.group(2)), second=0, microsecond=0)
        if now < due:
            return
        cfg['last_fetch_date'] = today
        self._api_sync_running = True
        try:
            self._persist_api_sync_locked()
        except TaskError:
            self._api_sync_running = False
            return
        threading.Thread(target=self._run_api_sync, kwargs={'manual': False}, daemon=True, name='lingxi-api-sync').start()

    def tick(self):
        with self.lock:
            now = self.now()
            self._maybe_trigger_daily_api_sync_locked(now)
            for job in list(self.jobs.values()):
                if not job['enabled'] or job['id'] in self.workers:
                    continue
                target = parse_time(job['next_run_at'])
                if target < now - timedelta(seconds=2):
                    self._finish_locked(job, 'missed', '已错过预约时间，未补发')
                    continue
                if target - now > timedelta(seconds=30):
                    continue
                cancel = threading.Event()
                self.cancellations[job['id']] = cancel
                job['state'] = 'preparing'
                job['message'] = '正在校验共享账号'
                job['updated_at'] = now.isoformat()
                self._persist_locked(job)
                worker = threading.Thread(
                    target=self._worker,
                    args=(job['id'], target, cancel),
                    daemon=True,
                    name='lingxi-task-' + job['id'][:6],
                )
                self.workers[job['id']] = worker
                worker.start()

    def _wait_until(self, target, cancel):
        while not cancel.is_set() and not self.shutdown_event.is_set() and feature_running():
            remaining = (target - self.now()).total_seconds()
            if remaining <= 0:
                return True
            cancel.wait(min(remaining, 0.2))
        return False

    def _worker(self, task_id, target, cancel):
        sends = []
        failure_message = ''
        try:
            with self.lock:
                job = self.jobs[task_id]
                login_id = job['login_id']
                content_mode = job.get('content_mode', 'manual')
                content = job['content']
                content_source = deepcopy(job.get('content_source'))
                if job['attempts']:
                    job['history'] = (job.get('history', []) + [{
                        'run_at': job.get('active_run_at'),
                        'state': job.get('last_state'),
                        'content_resolution': deepcopy(job.get('content_resolution')),
                        'attempts': deepcopy(job['attempts']),
                    }])[-2:]
                job['active_run_at'] = target.isoformat()
                job['content_resolution'] = None
                job['attempts'] = [{
                    'index': i + 1,
                    'planned_at': (target + timedelta(seconds=i * job['interval'])).isoformat(),
                    'sent_at': None,
                    'status': 'planned',
                    'text': '',
                    'cards': [],
                    'error': '',
                } for i in range(job['repeat_count'])]
                self._persist_locked(job)

            if cancel.is_set() or self.shutdown_event.is_set() or not feature_running():
                raise TaskError('功能或任务已停止，本轮不再发送')
            self.prepare(login_id)

            send_content = content
            fallback_notice = ''
            if content_mode == 'api':
                fetch_before = content_source['fetch_before_seconds']
                fetch_at = target - timedelta(seconds=fetch_before)
                if self.now() < fetch_at:
                    with self.lock:
                        job['message'] = f'账号已就绪，将于预约前 {fetch_before} 秒从 API 获取内容'
                        job['updated_at'] = self.now().isoformat()
                        self._persist_locked(job)
                    if not self._wait_until(fetch_at, cancel):
                        raise TaskError('功能或任务已停止，本轮不再发送')
                with self.lock:
                    job['message'] = '正在从 API 获取发送内容'
                    job['updated_at'] = self.now().isoformat()
                    self._persist_locked(job)
                budget = min(content_source['timeout_seconds'], max(1.5, (target - self.now()).total_seconds() + 1.5))
                try:
                    resolved = self.content_fetcher.resolve_content(content_source, timeout=budget, cancel=cancel, use_cache=True)
                    send_content = resolved['text']
                    with self.lock:
                        job['content_resolution'] = {
                            'source': 'api',
                            'text': send_content,
                            'fetched_at': resolved['fetched_at'],
                            'elapsed_ms': resolved['elapsed_ms'],
                            'http_status': resolved['http_status'],
                            'cache_hit': resolved['cache_hit'],
                            'fallback_used': False,
                            'error': '',
                        }
                        if resolved.get('title'):
                            job['title'] = resolved['title']
                        if resolved.get('description'):
                            job['description'] = resolved['description']
                        self._persist_locked(job)
                except TaskError as error:
                    if cancel.is_set() or self.shutdown_event.is_set() or not feature_running():
                        raise TaskError('功能或任务已停止，本轮不再发送') from error
                    fallback = content_source.get('fallback_content', '')
                    if fallback:
                        send_content = fallback
                        fallback_notice = f'API 获取失败（{error}），已降级使用兜底内容'
                        with self.lock:
                            job['content_resolution'] = {
                                'source': 'fallback',
                                'text': fallback,
                                'fetched_at': self.now().isoformat(),
                                'elapsed_ms': 0,
                                'http_status': 0,
                                'cache_hit': False,
                                'fallback_used': True,
                                'error': str(error),
                            }
                            self._persist_locked(job)
                    else:
                        with self.lock:
                            job['content_resolution'] = {
                                'source': 'failed',
                                'text': '',
                                'fetched_at': self.now().isoformat(),
                                'elapsed_ms': 0,
                                'http_status': 0,
                                'cache_hit': False,
                                'fallback_used': False,
                                'error': str(error),
                            }
                            self._persist_locked(job)
                        raise TaskError(f'API 获取内容失败：{error}（未配置兜底，本轮未发送）') from error

            if (self.now() - target).total_seconds() > 2:
                raise TaskError('账号或内容准备已超过预约时间，本轮未发送')
            with self.lock:
                job['state'] = 'running'
                job['message'] = fallback_notice or ('账号与内容已就绪，等待预约时间' if content_mode == 'api' else '账号已就绪，等待预约时间')
                self._persist_locked(job)
            for attempt in job['attempts']:
                due = parse_time(attempt['planned_at'])
                if not self._wait_until(due, cancel):
                    break
                with self.condition:
                    if cancel.is_set() or self.shutdown_event.is_set() or not feature_running():
                        break
                    done = threading.Event()
                    attempt['status'] = 'queued'
                    attempt['queued_at'] = self.now().isoformat()
                    self._persist_locked(job)
                    self.pending.append((job, attempt, login_id, send_content, cancel, done))
                    sends.append(done)
                    if self.dispatcher is None:
                        self.dispatcher = threading.Thread(target=self._dispatch, daemon=True, name='lingxi-send-queue')
                        self.dispatcher.start()
                    self.condition.notify_all()
            with self.lock:
                if not cancel.is_set():
                    job['state'] = 'receiving' if any(a['status'] == 'receiving' for a in job['attempts']) else 'queued'
                    job['message'] = '发送计划已入队，等待发送或接收回复'
                    self._persist_locked(job)
        except Exception as error:
            with self.lock:
                job = self.jobs[task_id]
                failure_message = str(error) if isinstance(error, TaskError) else '账号准备失败，本轮未发送，请校验账号后重新预约'
                job['message'] = failure_message
                for attempt in job.get('attempts', []):
                    if attempt['status'] == 'planned':
                        attempt['status'] = 'failed'
                        attempt['error'] = failure_message
        finally:
            for done in sends:
                done.wait()
            with self.lock:
                job = self.jobs[task_id]
                for attempt in job.get('attempts', []):
                    if attempt['status'] in {'planned', 'queued'}:
                        attempt['status'] = 'cancelled'
                        attempt['error'] = '未发送'
                succeeded = sum(a['status'] == 'success' for a in job.get('attempts', []))
                state = 'cancelled' if cancel.is_set() else 'completed' if succeeded == job['repeat_count'] else 'partial' if succeeded else 'failed'
                if self.shutdown_event.is_set():
                    state = 'interrupted'
                    job['enabled'] = False
                summary = (
                    failure_message
                    if failure_message and succeeded == 0 and not cancel.is_set() and not self.shutdown_event.is_set()
                    else f'本轮收到 {succeeded}/{job["repeat_count"]} 次完整回复'
                )
                try:
                    self._finish_locked(job, state, summary)
                finally:
                    self.workers.pop(task_id, None)
                    self.cancellations.pop(task_id, None)
            self.wake.set()

    def _dispatch(self):
        while True:
            with self.condition:
                self.condition.wait_for(lambda: self.shutdown_event.is_set() or self.pending and self.running_requests < self.concurrency)
                if self.shutdown_event.is_set():
                    while self.pending:
                        job, attempt, _, _, _, done = self.pending.popleft()
                        attempt['status'] = 'interrupted'
                        attempt['error'] = '服务停止，排队请求未发送'
                        done.set()
                    self.condition.notify_all()
                    return
                item = self.pending.popleft()
                self.running_requests += 1
                self.condition.notify_all()
            threading.Thread(target=self._send_one, args=item, daemon=True).start()

    def _send_one(self, job, attempt, login_id, content, cancel, done):
        stream = None
        started = time.monotonic()
        received = False
        try:
            def on_sent():
                with self.lock:
                    if cancel.is_set() or self.shutdown_event.is_set() or not feature_running():
                        raise TaskError('已停止，本次未发送')
                    attempt['status'] = 'receiving'
                    attempt['sent_at'] = self.now().isoformat()
                    attempt['queue_wait_seconds'] = round((parse_time(attempt['sent_at']) - parse_time(attempt['queued_at'])).total_seconds(), 3)
                    job['state'] = 'receiving'
                    job['message'] = f'第 {attempt["index"]} 次已发起，正在接收回复'
                    job['updated_at'] = self.now().isoformat()
                    try:
                        self._persist_locked(job)
                    except TaskError:
                        attempt['sent_at'] = None
                        raise

            stream = self.send(login_id, content, on_sent)
            for event in stream:
                if time.monotonic() - started > 180:
                    raise TaskError('回复接收超时，已保留收到的内容')
                with self.lock:
                    kind = event.get('type')
                    if kind == 'delta':
                        text = str(event.get('text', ''))
                        attempt['text'] = (attempt['text'] + text)[:MAX_REPLY]
                        if len(attempt['text']) == MAX_REPLY:
                            attempt['truncated'] = True
                    elif kind == 'clear':
                        attempt['text'] = ''
                        attempt['cards'] = []
                    elif kind == 'card' and len(attempt['cards']) < 4:
                        attempt['cards'].append(json.dumps(event.get('content'), ensure_ascii=False)[:2000])
                    elif kind == 'done':
                        received = True
                    elif kind == 'error':
                        raise TaskError('灵犀返回错误，未自动重发')
            with self.lock:
                attempt['status'] = 'success' if received else 'failed'
                if not received:
                    attempt['error'] = '未收到完整回复，未自动重发'
        except Exception as error:
            with self.lock:
                attempt['status'] = 'cancelled' if cancel.is_set() and not attempt.get('sent_at') else 'failed'
                attempt['error'] = str(error) if isinstance(error, TaskError) else '发送或接收失败，已保留收到的内容；未自动重发'
        finally:
            if stream is not None and hasattr(stream, 'close'):
                try:
                    stream.close()
                except Exception:
                    with self.lock:
                        attempt['status'] = 'failed'
                        attempt['error'] = '回复连接关闭异常，已保留收到的内容'
            with self.condition:
                attempt['finished_at'] = self.now().isoformat()
                job['updated_at'] = attempt['finished_at']
                try:
                    self._persist_locked(job)
                finally:
                    self.running_requests -= 1
                    self.condition.notify_all()
                    done.set()

    def _idle_interval(self):
        if self.shutdown_event.is_set():
            return 0.0
        now = self.now()
        nearest = None
        with self.lock:
            for job in self.jobs.values():
                if not job.get('enabled') or job['id'] in self.workers:
                    continue
                target = parse_time(job['next_run_at'])
                delta = (target - now).total_seconds()
                if delta <= 35.0:
                    return 0.2
                if nearest is None or delta < nearest:
                    nearest = delta
        if nearest is None:
            return 5.0
        return min(max(0.2, nearest - 30.0), 5.0)

    def start(self):
        if self.thread and self.thread.is_alive():
            return
        self.thread = threading.Thread(target=self._loop, daemon=True, name='lingxi-scheduler')
        self.thread.start()

    def _loop(self):
        while not self.shutdown_event.is_set():
            self.wake.clear()
            try:
                self.tick()
            except Exception:
                self.warning = '任务维护暂时失败，请检查本地服务和数据库。'
            if self.shutdown_event.is_set():
                break
            self.wake.wait(self._idle_interval())

    def shutdown(self):
        with self.condition:
            self.shutdown_event.set()
            self.wake.set()
            self.condition.notify_all()
