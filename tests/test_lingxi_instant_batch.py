"""Tests for /lingxi instant multi-account broadcast runner and HTTP endpoints."""
from __future__ import annotations

import threading
import time
import unittest
from unittest.mock import Mock, patch

from features.lingxi.instant_batch import LingxiInstantBatchRunner
from features.lingxi.scheduler import TaskError
from workspace_test_support import create_app


class InstantBatchRunnerTests(unittest.TestCase):
    def setUp(self):
        self.accounts = {
            'a' * 32: {'name': '主号', 'phone_masked': '138****0001', 'status': 'active'},
            'b' * 32: {'name': '副号', 'phone_masked': '138****0002', 'status': 'active'},
            'c' * 32: {'name': '失效号', 'phone_masked': '138****0003', 'status': 'login_required'},
        }
        self.prepare = Mock()
        self.runner = LingxiInstantBatchRunner(
            self.prepare,
            self._ok_send,
            lambda lid: self.accounts.get(lid),
            lambda: 4,
        )
        self.addCleanup(self.runner.shutdown)

    def _ok_send(self, login_id, content, on_sent):
        on_sent()
        yield {'type': 'delta', 'text': f'{login_id[:4]}:{content}'}
        yield {'type': 'done'}

    def _wait_done(self, batch_id: str, timeout: float = 4.0) -> dict:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            snap = self.runner.snapshot(batch_id)
            if snap['state'] not in ('running', 'stopping'):
                return snap
            time.sleep(0.01)
        self.fail('batch did not finish in time')

    def test_validates_inputs_and_broadcasts_single_content_to_multiple_accounts(self):
        for bad in (
            {'content': '', 'login_ids': ['a' * 32]},
            {'content': 'x' * 8001, 'login_ids': ['a' * 32]},
            {'content': '#甘蔗节节高', 'login_ids': []},
            {'content': '#甘蔗节节高', 'login_ids': ['c' * 32]},
            {'content': '#甘蔗节节高', 'login_ids': ['missing']},
        ):
            with self.subTest(bad=bad), self.assertRaises(TaskError):
                self.runner.start(bad)

        started = self.runner.start({
            'content': '#甘蔗节节高',
            'login_ids': ['a' * 32, 'b' * 32, 'a' * 32],
            'title': '10点场',
            'description': "<a href='x'>活动说明</a>",
        })
        self.assertEqual(started['total'], 2)
        self.assertEqual(started['description'], '活动说明')
        done = self._wait_done(started['id'])
        self.assertEqual(done['state'], 'completed')
        self.assertEqual(done['success_count'], 2)
        self.assertEqual(self.prepare.call_count, 2)
        texts = {item['login_id']: item['text'] for item in done['items']}
        self.assertEqual(texts['a' * 32], 'aaaa:#甘蔗节节高')
        self.assertEqual(texts['b' * 32], 'bbbb:#甘蔗节节高')

    def test_single_account_failure_is_isolated(self):
        def partial_prepare(login_id):
            if login_id == 'a' * 32:
                raise TaskError('主号校验失败')

        self.runner.prepare = partial_prepare
        started = self.runner.start({'content': '#甘蔗节节高', 'login_ids': ['a' * 32, 'b' * 32]})
        done = self._wait_done(started['id'])
        self.assertEqual(done['state'], 'partial')
        self.assertEqual(done['success_count'], 1)
        self.assertEqual(done['failed_count'], 1)
        by_id = {i['login_id']: i for i in done['items']}
        self.assertEqual(by_id['a' * 32]['status'], 'failed')
        self.assertIn('主号校验失败', by_id['a' * 32]['error'])
        self.assertEqual(by_id['b' * 32]['status'], 'success')

    def test_stop_cancels_waiting_accounts_and_keeps_inflight_reply(self):
        sent = threading.Event()
        release = threading.Event()
        self.addCleanup(release.set)
        self.runner.concurrency_getter = lambda: 1

        def slow_send(login_id, content, on_sent):
            on_sent()
            sent.set()
            release.wait(3)
            yield {'type': 'delta', 'text': '已保留回复'}
            yield {'type': 'done'}

        self.runner.send = slow_send
        started = self.runner.start({'content': '#甘蔗节节高', 'login_ids': ['a' * 32, 'b' * 32]})
        self.assertTrue(sent.wait(2))
        self.runner.stop(started['id'])
        release.set()
        done = self._wait_done(started['id'])
        self.assertEqual(done['state'], 'cancelled')
        self.assertEqual(done['success_count'], 1)
        self.assertEqual(done['cancelled_count'], 1)
        by_id = {i['login_id']: i for i in done['items']}
        self.assertEqual(by_id['a' * 32]['text'], '已保留回复')
        self.assertEqual(by_id['b' * 32]['status'], 'cancelled')


class InstantBatchWebTests(unittest.TestCase):
    def setUp(self):
        self.app = create_app()
        self.app.testing = True
        self.http = self.app.test_client()
        self.pool = self.app.extensions['unified_logins']
        self.acc1 = self.pool.remember('19900000001', 'JSESSIONID=u1', {}, 'tok-1', '主号')
        self.acc2 = self.pool.remember('19900000002', 'JSESSIONID=u2', {}, 'tok-2', '副号')

    @patch('app.verify_token')
    def test_batch_routes_and_feature_gate_and_csrf(self, _verify):
        def fake_chat(account, message, *, before_send):
            before_send()
            yield {'type': 'delta', 'text': f'ok:{message}'}
            yield {'type': 'done'}

        # Bad origin rejected (403)
        resp = self.http.post(
            '/api/lingxi/chat/batch/start',
            json={'content': '#甘蔗节节高', 'login_ids': [self.acc1.id]},
            headers={'Origin': 'https://evil.example'},
        )
        self.assertEqual(resp.status_code, 403)

        with patch('app.chat', side_effect=fake_chat):
            start_resp = self.http.post(
                '/api/lingxi/chat/batch/start',
                json={'content': '#甘蔗节节高', 'login_ids': [self.acc1.id, self.acc2.id]},
            )
            self.assertEqual(start_resp.status_code, 200)
            batch_id = start_resp.json['batch']['id']
            deadline = time.monotonic() + 3
            final = None
            while time.monotonic() < deadline:
                snap = self.http.get(f'/api/lingxi/chat/batch/{batch_id}').json['batch']
                if snap['state'] not in ('running', 'stopping'):
                    final = snap
                    break
                time.sleep(0.01)
        self.assertIsNotNone(final)
        self.assertEqual(final['state'], 'completed')
        self.assertEqual(final['success_count'], 2)

        # Disabling lingxi feature blocks batch route with 423
        self.app.extensions['feature_control'].set_enabled('lingxi', False)
        blocked = self.http.post(
            '/api/lingxi/chat/batch/start',
            json={'content': '#甘蔗节节高', 'login_ids': [self.acc1.id]},
        )
        self.assertEqual(blocked.status_code, 423)


if __name__ == '__main__':
    unittest.main()
