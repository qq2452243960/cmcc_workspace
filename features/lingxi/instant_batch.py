"""Instant chat multi-account broadcast runner: send one chosen API message across selected shared accounts."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from datetime import datetime
import json
import secrets
import threading
import time

from features.lingxi.content_source import (
    MAX_CONTENT_LENGTH,
    MAX_TITLE_LENGTH,
    SHANGHAI,
    TaskError,
    sanitize_description_text,
)
from workspace.feature_runtime import feature_running

MAX_REPLY = 24000
MAX_RETAINED_BATCHES = 5
MAX_ACCOUNT_PARALLEL = 4


class LingxiInstantBatchRunner:
    """In-memory bounded multi-account broadcast runner for /lingxi instant chat."""

    def __init__(self, prepare, send, account_info, concurrency_getter=None, *, now=None):
        self.prepare = prepare
        self.send = send
        self.account_info = account_info
        self.concurrency_getter = concurrency_getter or (lambda: MAX_ACCOUNT_PARALLEL)
        self.now = now or (lambda: datetime.now(SHANGHAI))
        self.lock = threading.RLock()
        self.shutdown_event = threading.Event()
        self.cancellations: dict[str, threading.Event] = {}
        self.batches: dict[str, dict] = {}
        self._login_cancels: dict[tuple[str, str], threading.Event] = {}
        self._order: list[str] = []

    def _prune_locked(self) -> None:
        finished = [bid for bid in self._order if bid in self.batches and self.batches[bid]['state'] not in ('running', 'stopping')]
        while len(finished) > MAX_RETAINED_BATCHES:
            victim = finished.pop(0)
            self.batches.pop(victim, None)
            self.cancellations.pop(victim, None)
            if victim in self._order:
                self._order.remove(victim)

    def start(self, data: dict) -> dict:
        if not isinstance(data, dict):
            raise TaskError('请提供有效的批量发送参数。')
        raw_content = data.get('content')
        if not isinstance(raw_content, str) or not 1 <= len(raw_content.strip()) <= MAX_CONTENT_LENGTH:
            raise TaskError('发送内容须为 1～8000 个字符。')
        content = raw_content.strip()

        raw_ids = data.get('login_ids')
        if not isinstance(raw_ids, list) or not raw_ids or any(not isinstance(lid, str) or not lid for lid in raw_ids):
            raise TaskError('请至少选择一个有效的共享账号。')
        login_ids = list(dict.fromkeys(raw_ids))

        items = []
        for login_id in login_ids:
            info = self.account_info(login_id)
            if not info or info.get('status') == 'login_required':
                raise TaskError('所选账号需要登录，请先打开账号管理。')
            items.append({
                'login_id': login_id,
                'account_name': info.get('name') or info.get('phone_masked') or '共享账号',
                'phone_masked': info.get('phone_masked', ''),
                'status': 'waiting',
                'sent_at': None,
                'finished_at': None,
                'text': '',
                'cards': [],
                'truncated': False,
                'error': '',
            })

        title = data.get('title')
        title_clean = title.strip()[:MAX_TITLE_LENGTH] if isinstance(title, str) and title.strip() else ''
        description = sanitize_description_text(data.get('description'))

        batch_id = secrets.token_hex(12)
        stamp = self.now().isoformat()
        cancel = threading.Event()
        batch = {
            'id': batch_id,
            'state': 'running',
            'title': title_clean,
            'content': content,
            'description': description,
            'created_at': stamp,
            'updated_at': stamp,
            'finished_at': None,
            'items': items,
        }
        with self.lock:
            self._prune_locked()
            self.batches[batch_id] = batch
            self.cancellations[batch_id] = cancel
            self._order.append(batch_id)
            for item in items:
                self._login_cancels[(batch_id, item['login_id'])] = threading.Event()
            snap = self._format_snapshot_locked(batch)

        threading.Thread(
            target=self._run_batch,
            args=(batch_id, cancel),
            daemon=True,
            name='lingxi-batch-' + batch_id[:6],
        ).start()
        return snap

    def _format_snapshot_locked(self, batch: dict) -> dict:
        items = batch['items']
        return deepcopy({
            **batch,
            'total': len(items),
            'waiting_count': sum(i['status'] == 'waiting' for i in items),
            'sending_count': sum(i['status'] in ('preparing', 'receiving') for i in items),
            'success_count': sum(i['status'] == 'success' for i in items),
            'failed_count': sum(i['status'] == 'failed' for i in items),
            'cancelled_count': sum(i['status'] == 'cancelled' for i in items),
        })

    def snapshot(self, batch_id: str) -> dict:
        with self.lock:
            batch = self.batches.get(batch_id)
            if batch is None:
                raise TaskError('批量发送批次不存在或已清理。', 404)
            return self._format_snapshot_locked(batch)

    def stop(self, batch_id: str) -> dict:
        with self.lock:
            batch = self.batches.get(batch_id)
            if batch is None:
                raise TaskError('批量发送批次不存在。', 404)
            cancel = self.cancellations.get(batch_id)
            if cancel is not None:
                cancel.set()
            if batch['state'] == 'running':
                batch['state'] = 'stopping'
            for item in batch['items']:
                if item['status'] == 'waiting':
                    item['status'] = 'cancelled'
                    item['error'] = '已停止，本次未发送'
                    item['finished_at'] = self.now().isoformat()
            batch['updated_at'] = self.now().isoformat()
            return self._format_snapshot_locked(batch)

    def cancel_login(self, login_id: str) -> None:
        with self.lock:
            for (batch_id, lid), ev in list(self._login_cancels.items()):
                if lid == login_id:
                    ev.set()
                    batch = self.batches.get(batch_id)
                    if batch is not None:
                        for item in batch['items']:
                            if item['login_id'] == login_id and item['status'] == 'waiting':
                                item['status'] = 'cancelled'
                                item['error'] = '账号已退出，本次未发送'
                                item['finished_at'] = self.now().isoformat()

    def shutdown(self) -> None:
        with self.lock:
            self.shutdown_event.set()
            for cancel in self.cancellations.values():
                cancel.set()

    def _run_batch(self, batch_id: str, cancel: threading.Event) -> None:
        with self.lock:
            batch = self.batches[batch_id]
            content = batch['content']
            login_ids = [item['login_id'] for item in batch['items']]
        max_workers = max(1, min(len(login_ids), MAX_ACCOUNT_PARALLEL, int(self.concurrency_getter() or MAX_ACCOUNT_PARALLEL)))
        try:
            with ThreadPoolExecutor(max_workers=max_workers, thread_name_prefix='lingxi-batch-acc') as pool:
                futures = [pool.submit(self._run_one, batch_id, login_id, content, cancel) for login_id in login_ids]
                for future in futures:
                    future.result()
        finally:
            with self.lock:
                batch = self.batches.get(batch_id)
                if batch is not None:
                    for item in batch['items']:
                        if item['status'] == 'waiting':
                            item['status'] = 'cancelled'
                            item['error'] = '已停止，本次未发送'
                            item['finished_at'] = self.now().isoformat()
                    succeeded = sum(i['status'] == 'success' for i in batch['items'])
                    total = len(batch['items'])
                    if self.shutdown_event.is_set():
                        batch['state'] = 'interrupted'
                    elif cancel.is_set():
                        batch['state'] = 'cancelled'
                    elif succeeded == total:
                        batch['state'] = 'completed'
                    elif succeeded > 0:
                        batch['state'] = 'partial'
                    else:
                        batch['state'] = 'failed'
                    batch['finished_at'] = self.now().isoformat()
                    batch['updated_at'] = batch['finished_at']
                for lid in login_ids:
                    self._login_cancels.pop((batch_id, lid), None)
                self._prune_locked()

    def _run_one(self, batch_id: str, login_id: str, content: str, batch_cancel: threading.Event) -> None:
        with self.lock:
            batch = self.batches.get(batch_id)
            if batch is None:
                return
            item = next((entry for entry in batch['items'] if entry['login_id'] == login_id), None)
            login_cancel = self._login_cancels.get((batch_id, login_id))
            if item is None or item['status'] != 'waiting':
                return
            if batch_cancel.is_set() or (login_cancel and login_cancel.is_set()) or self.shutdown_event.is_set() or not feature_running():
                item['status'] = 'cancelled'
                item['error'] = '已停止，本次未发送'
                item['finished_at'] = self.now().isoformat()
                batch['updated_at'] = item['finished_at']
                return
            item['status'] = 'preparing'
            batch['updated_at'] = self.now().isoformat()

        stream = None
        started = time.monotonic()
        received = False
        try:
            self.prepare(login_id)
            if batch_cancel.is_set() or (login_cancel and login_cancel.is_set()) or self.shutdown_event.is_set() or not feature_running():
                raise TaskError('已停止，本次未发送')

            def on_sent():
                with self.lock:
                    if batch_cancel.is_set() or (login_cancel and login_cancel.is_set()) or self.shutdown_event.is_set() or not feature_running():
                        raise TaskError('已停止，本次未发送')
                    item['status'] = 'receiving'
                    item['sent_at'] = self.now().isoformat()
                    batch['updated_at'] = item['sent_at']

            stream = self.send(login_id, content, on_sent)
            for event in stream:
                if time.monotonic() - started > 180:
                    raise TaskError('回复接收超时，已保留收到的内容')
                with self.lock:
                    kind = event.get('type')
                    if kind == 'delta':
                        text = str(event.get('text', ''))
                        item['text'] = (item['text'] + text)[:MAX_REPLY]
                        if len(item['text']) == MAX_REPLY:
                            item['truncated'] = True
                    elif kind == 'clear':
                        item['text'] = ''
                        item['cards'] = []
                    elif kind == 'card' and len(item['cards']) < 4:
                        item['cards'].append(json.dumps(event.get('content'), ensure_ascii=False)[:2000])
                    elif kind == 'done':
                        received = True
                    elif kind == 'error':
                        raise TaskError('灵犀返回错误，未自动重发')
            with self.lock:
                item['status'] = 'success' if received else 'failed'
                if not received:
                    item['error'] = '未收到完整回复，未自动重发'
        except Exception as error:
            with self.lock:
                cancelled = (batch_cancel.is_set() or (login_cancel is not None and login_cancel.is_set())) and not item.get('sent_at')
                item['status'] = 'cancelled' if cancelled else 'failed'
                item['error'] = str(error) if isinstance(error, TaskError) else '发送或接收失败，已保留收到的内容；未自动重发'
        finally:
            if stream is not None and hasattr(stream, 'close'):
                try:
                    stream.close()
                except Exception:
                    with self.lock:
                        item['status'] = 'failed'
                        item['error'] = '回复连接关闭异常，已保留收到的内容'
            with self.lock:
                item['finished_at'] = self.now().isoformat()
                batch['updated_at'] = item['finished_at']
