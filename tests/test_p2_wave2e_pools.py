"""Regression tests for P2 Wave 2E (R-M27): bounded concurrency & shared regular background pool."""
from __future__ import annotations

import ast
from pathlib import Path
import subprocess
import sys
import tempfile
from threading import Event, Lock
import time
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import activities
from activities.checkin_common.scheduler import WebCheckinScheduler
from activities.daily_gold.scheduler import DailyGoldScheduler
from activities.seven_day.scheduler import SevenDayScheduler
from activities.sunday_drama.scheduler import DramaScheduler
from app import create_app as create_workspace_app
from features.checkin.beans import CheckinBeans
from features.monthly_coupon.scheduler import MonthlyCouponScheduler
from features.net_age.surprise_scheduler import SurpriseScheduler
from recharge.accounts import AccountManager
from recharge.app import create_app as create_recharge_app
from recharge.checkin import ContinuousCheckin
from workspace.clients import android_runtime
from workspace.feature_runtime import (
    DEFAULT_REGULAR_POOL_WORKERS,
    SharedBackgroundPool,
    SharedExecutorLease,
    ThreadPoolExecutor,
    create_regular_executor,
    feature_running,
    feature_scope,
)

REPO_ROOT = Path(__file__).resolve().parents[1]
LEGACY_ALIAS_MODULES = frozenset({
    'checkin_flash',
    'monthly_coupon_auth',
    'feature_runtime',
    'http_transport',
    'credential_cache',
    'app_login',
    'login_storage',
})


class Wave2EPoolTests(unittest.TestCase):
    def _shutdown_app(self, app):
        recharge = app.extensions.get('recharge_app')
        actions = [
            lambda: app.extensions['update_checker'].shutdown(),
            lambda: app.extensions['session_maintenance'].stop(),
            lambda: app.extensions['lingxi_scheduler'].shutdown(),
            lambda: app.extensions['checkin_scheduler'].shutdown(),
            lambda: app.extensions['monthly_coupon_scheduler'].shutdown(),
            lambda: app.extensions['star_day_scheduler'].shutdown(),
            lambda: app.extensions['net_age_surprise_scheduler'].shutdown(),
            lambda: app.extensions['platform_manager'].shutdown(),
        ]
        if recharge is not None:
            actions.append(lambda: recharge.extensions['scheduler'].stop())
        if app.extensions.get('regular_executor') is not None:
            actions.append(lambda: app.extensions['regular_executor'].shutdown(wait=False, cancel_futures=True))
        if app.extensions.get('database') is not None:
            actions.append(lambda: app.extensions['database'].close())
        for action in actions:
            action()

    def test_recharge_batch_accounts_caps_max_workers_to_eight(self):
        lock = Lock()
        active = 0
        peak = 0

        def fake_client_factory(profile_dir=None):
            client = Mock()
            client.operation_lock = Lock()
            client.mode = 'cookie'
            client.app_material = None

            def refresh():
                nonlocal active, peak
                with lock:
                    active += 1
                    peak = max(peak, active)
                try:
                    time.sleep(0.02)
                    return {'authenticated': True, 'mode': 'cookie', 'phone': '138****0000'}
                finally:
                    with lock:
                        active -= 1

            client.refresh.side_effect = refresh
            return client

        manager = AccountManager(storage=None, client_factory=fake_client_factory)
        ids = ['default']
        for idx in range(1, 12):
            ids.append(manager.add(f'账号 {idx + 1}').id)
        self.assertEqual(len(ids), 12)

        recharge_app = create_recharge_app(manager=manager)
        recharge_app.testing = True
        self.addCleanup(recharge_app.extensions['scheduler'].stop)
        client = recharge_app.test_client()
        client.get('/')
        with client.session_transaction() as state:
            csrf = state['csrf']

        seen_max_workers = []
        real_executor = ThreadPoolExecutor

        def recording_executor(*args, **kwargs):
            seen_max_workers.append(kwargs.get('max_workers', args[0] if args else None))
            return real_executor(*args, **kwargs)

        with patch('recharge.app.ThreadPoolExecutor', side_effect=recording_executor):
            response = client.post(
                '/api/accounts/batch',
                json={'account_ids': ids, 'operation': 'refresh'},
                headers={'X-CSRF-Token': csrf},
            )
            self.assertEqual(response.status_code, 200)
            self.assertEqual(len(response.json['results']), 12)
            self.assertTrue(all(row['ok'] for row in response.json['results']))

            small_response = client.post(
                '/api/accounts/batch',
                json={'account_ids': ids[:3], 'operation': 'refresh'},
                headers={'X-CSRF-Token': csrf},
            )
            self.assertEqual(small_response.status_code, 200)
            self.assertEqual(len(small_response.json['results']), 3)

        self.assertEqual(seen_max_workers, [8, 3])
        self.assertLessEqual(peak, 8)
        self.assertGreaterEqual(peak, 2)

    def test_create_app_wires_all_regular_schedulers_to_shared_pool_and_keeps_grabbing_separate(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        root = Path(folder.name)
        app = create_workspace_app(
            enable_recharge=True,
            database_path=root / 'accounts.sqlite3',
            recharge_data_dir=root / 'recharge',
        )
        self.addCleanup(self._shutdown_app, app)

        regular_pool = app.extensions['regular_executor']
        self.assertIsInstance(regular_pool, SharedBackgroundPool)
        self.assertEqual(regular_pool.max_workers, DEFAULT_REGULAR_POOL_WORKERS)
        self.assertEqual(regular_pool.max_workers, 16)
        self.assertEqual(regular_pool._thread_name_prefix, 'regular-bg')

        platforms = app.extensions['platform_manager'].platforms
        cloud_tasks = platforms['cloud-tasks']['controller'].scheduler
        daily_gold = platforms['daily-gold']['controller'].scheduler
        lingxi_kouling = platforms['lingxi-kouling']['controller'].scheduler
        seven_day = platforms['seven-day']['controller'].scheduler
        sunday_drama = platforms['sunday-drama']['controller'].scheduler
        wechat_checkin = platforms['wechat-checkin']['controller'].scheduler

        regular_bindings = [
            ('monthly_coupon', app.extensions['monthly_coupon_scheduler'], 'executor', '_owns_executor'),
            ('checkin_beans', app.extensions['checkin_beans'], 'executor', '_owns_executor'),
            ('net_age_surprise', app.extensions['net_age_surprise_scheduler'], 'executor', '_owns_executor'),
            ('recharge_checkin', app.extensions['recharge_app'].extensions['continuous_checkin'], 'pool', '_owns_executor'),
            ('cloud_tasks_work', cloud_tasks, 'executor', '_owns_executor'),
            ('cloud_tasks_read', cloud_tasks, 'read_executor', '_owns_read_executor'),
            ('daily_gold', daily_gold, 'executor', '_owns_executor'),
            ('lingxi_kouling_work', lingxi_kouling, 'executor', '_owns_executor'),
            ('lingxi_kouling_read', lingxi_kouling, 'read_executor', '_owns_read_executor'),
            ('seven_day', seven_day, 'executor', '_owns_executor'),
            ('sunday_drama_work', sunday_drama, 'executor', '_owns_executor'),
            ('sunday_drama_read', sunday_drama, 'read_executor', '_owns_read_executor'),
            ('wechat_checkin', wechat_checkin, 'executor', '_owns_executor'),
        ]

        backing_regular_pools = set()
        for name, scheduler, attr, owns_attr in regular_bindings:
            with self.subTest(scheduler=name):
                handle = getattr(scheduler, attr)
                self.assertIsInstance(handle, SharedExecutorLease)
                self.assertIs(handle.pool, regular_pool)
                self.assertFalse(getattr(scheduler, owns_attr))
                backing_regular_pools.add(handle.pool)

        self.assertEqual(len(backing_regular_pools), 1)
        regular_capacity = sum(pool._max_workers for pool in backing_regular_pools)
        self.assertEqual(regular_capacity, 16)
        self.assertLessEqual(regular_capacity, 16)

        # Grabbing / flash-sale pools MUST remain dedicated and completely separate.
        checkin_exec = app.extensions['checkin_scheduler'].executor
        star_day_exec = app.extensions['star_day_scheduler'].executor
        self.assertNotIsInstance(checkin_exec, SharedExecutorLease)
        self.assertNotIsInstance(star_day_exec, SharedExecutorLease)
        self.assertIsNot(checkin_exec, regular_pool)
        self.assertIsNot(star_day_exec, regular_pool)
        self.assertIsNot(checkin_exec, star_day_exec)
        self.assertEqual(checkin_exec._max_workers, 12)
        self.assertEqual(star_day_exec._max_workers, 12)

        # Total resident pool count converges from 11 pools (75 workers) to 3 pools (16 regular + 24 grabbing = 40).
        all_resident_pools = {regular_pool, checkin_exec, star_day_exec}
        self.assertEqual(len(all_resident_pools), 3)
        self.assertEqual(sum(pool._max_workers for pool in all_resident_pools), 40)

        # LingxiScheduler retains independent 1..1024 configurable concurrency.
        lingxi = app.extensions['lingxi_scheduler']
        self.assertEqual(lingxi.update_settings({'concurrency': 1024})['concurrency'], 1024)
        self.assertEqual(lingxi.update_settings({'concurrency': 1})['concurrency'], 1)

    def test_deleting_or_stopping_one_plugin_never_kills_shared_pool_for_others(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        root = Path(folder.name)
        app = create_workspace_app(
            enable_recharge=True,
            database_path=root / 'accounts.sqlite3',
            recharge_data_dir=root / 'recharge',
        )
        self.addCleanup(self._shutdown_app, app)

        regular_pool = app.extensions['regular_executor']
        platform_manager = app.extensions['platform_manager']
        daily_gold_scheduler = platform_manager.platforms['daily-gold']['controller'].scheduler
        monthly_scheduler = app.extensions['monthly_coupon_scheduler']
        beans = app.extensions['checkin_beans']
        surprise = app.extensions['net_age_surprise_scheduler']
        continuous = app.extensions['recharge_app'].extensions['continuous_checkin']
        seven_day_scheduler = platform_manager.platforms['seven-day']['controller'].scheduler
        drama_scheduler = platform_manager.platforms['sunday-drama']['controller'].scheduler
        wechat_scheduler = platform_manager.platforms['wechat-checkin']['controller'].scheduler

        started = Event()
        release = Event()

        def slow_daily_gold_job():
            started.set()
            release.wait(timeout=2)
            return 'daily-gold-finished'

        in_flight = daily_gold_scheduler.executor.submit(slow_daily_gold_job)
        self.assertTrue(started.wait(timeout=2))
        release.set()

        # Deleting daily-gold calls controller.stop(wait=True) -> daily_gold.shutdown(wait=True).
        platform_manager.delete('daily-gold')
        self.assertEqual(in_flight.result(timeout=2), 'daily-gold-finished')
        self.assertTrue(daily_gold_scheduler.executor._shutdown)
        with self.assertRaises(RuntimeError):
            daily_gold_scheduler.executor.submit(lambda: None)

        # Shared pool and all remaining regular schedulers remain healthy and runnable.
        self.assertFalse(regular_pool._shutdown)
        remaining = [
            ('monthly', monthly_scheduler.executor),
            ('beans', beans.executor),
            ('surprise', surprise.executor),
            ('continuous', continuous.pool),
            ('seven_day', seven_day_scheduler.executor),
            ('drama_work', drama_scheduler.executor),
            ('drama_read', drama_scheduler.read_executor),
            ('wechat', wechat_scheduler.executor),
        ]
        for label, handle in remaining:
            with self.subTest(remaining=label):
                self.assertFalse(handle._shutdown)
                self.assertEqual(handle.submit(lambda x=label: x).result(timeout=2), label)

    def test_shared_lease_shutdown_cancels_only_its_own_pending_futures(self):
        pool = create_regular_executor(max_workers=1)
        self.addCleanup(pool.shutdown, wait=False, cancel_futures=True)
        lease_a = pool.lease('a')
        lease_b = pool.lease('b')

        gate = Event()
        entered = Event()

        def blocker():
            entered.set()
            gate.wait(timeout=2)
            return 'unblocked'

        first = lease_b.submit(blocker)
        self.assertTrue(entered.wait(timeout=2))
        queued_a = lease_a.submit(lambda: 'should-cancel')
        queued_b = lease_b.submit(lambda: 'should-run')

        lease_a.shutdown(wait=False, cancel_futures=True)
        self.assertTrue(lease_a._shutdown)
        self.assertTrue(queued_a.cancelled())
        self.assertFalse(queued_b.cancelled())
        self.assertFalse(lease_b._shutdown)
        self.assertFalse(pool._shutdown)

        gate.set()
        self.assertEqual(first.result(timeout=2), 'unblocked')
        self.assertEqual(queued_b.result(timeout=2), 'should-run')

    def test_full_shutdown_and_android_stop_close_regular_executor_after_schedulers(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        root = Path(folder.name)
        app = create_workspace_app(
            enable_recharge=True,
            database_path=root / 'accounts.sqlite3',
            recharge_data_dir=root / 'recharge',
        )
        regular_pool = app.extensions['regular_executor']
        recharge_scheduler = app.extensions['recharge_app'].extensions['scheduler']

        app.extensions['update_checker'].shutdown()
        app.extensions['session_maintenance'].stop()
        app.extensions['lingxi_scheduler'].shutdown()
        app.extensions['checkin_scheduler'].shutdown()
        app.extensions['monthly_coupon_scheduler'].shutdown()
        app.extensions['star_day_scheduler'].shutdown()
        app.extensions['net_age_surprise_scheduler'].shutdown()
        app.extensions['platform_manager'].shutdown()
        recharge_scheduler.stop()

        # Individual scheduler shutdowns closed their leases, NOT the shared pool itself.
        self.assertTrue(app.extensions['checkin_beans'].executor._shutdown)
        self.assertTrue(app.extensions['monthly_coupon_scheduler'].executor._shutdown)
        self.assertTrue(recharge_scheduler.daily.pool._shutdown)
        self.assertFalse(regular_pool._shutdown)

        # App-level teardown shuts down regular_executor cleanly & idempotently.
        regular_pool.shutdown(wait=False, cancel_futures=True)
        regular_pool.shutdown(wait=False, cancel_futures=True)
        self.assertTrue(regular_pool._shutdown)
        with self.assertRaises(RuntimeError):
            regular_pool.submit(lambda: None)
        app.extensions['database'].close()

        # Verify android_runtime.stop() shuts down regular_executor AFTER schedulers and BEFORE server/database.
        events = []

        def recorder(name):
            return lambda *args, **kwargs: events.append(name)

        fake_app = SimpleNamespace(extensions={
            'session_maintenance': SimpleNamespace(stop=recorder('session_maintenance')),
            'lingxi_scheduler': SimpleNamespace(shutdown=recorder('lingxi_scheduler')),
            'checkin_scheduler': SimpleNamespace(shutdown=recorder('checkin_scheduler')),
            'monthly_coupon_scheduler': SimpleNamespace(shutdown=recorder('monthly_coupon_scheduler')),
            'star_day_scheduler': SimpleNamespace(shutdown=recorder('star_day_scheduler')),
            'net_age_surprise_scheduler': SimpleNamespace(shutdown=recorder('net_age_surprise_scheduler')),
            'platform_manager': SimpleNamespace(shutdown=recorder('platform_manager')),
            'update_checker': SimpleNamespace(shutdown=recorder('update_checker')),
            'recharge_app': SimpleNamespace(extensions={'scheduler': SimpleNamespace(stop=recorder('recharge_scheduler'))}),
            'regular_executor': SimpleNamespace(shutdown=recorder('regular_executor')),
            'database': SimpleNamespace(close=recorder('database')),
        })
        fake_server = SimpleNamespace(close=recorder('server'))
        with patch.object(android_runtime, '_app', fake_app), patch.object(android_runtime, '_server', fake_server):
            android_runtime.stop()

        self.assertIn('regular_executor', events)
        reg_idx = events.index('regular_executor')
        self.assertGreater(reg_idx, events.index('platform_manager'))
        self.assertGreater(reg_idx, events.index('recharge_scheduler'))
        self.assertLess(reg_idx, events.index('server'))
        self.assertLess(reg_idx, events.index('database'))

    def test_standalone_vs_injected_executor_ownership_and_feature_context_propagation(self):
        # 1. Standalone instantiations own and shut down their local pools.
        standalone = [
            ('monthly', MonthlyCouponScheduler(lambda _id: {}, lambda: [], Mock()), 'executor'),
            ('beans', CheckinBeans(Mock(), storage=None), 'executor'),
            ('surprise', SurpriseScheduler(Mock(), lambda: []), 'executor'),
            ('continuous', ContinuousCheckin(lambda: [], lambda _item: None), 'pool'),
            ('daily_gold', DailyGoldScheduler(lambda _id: {}, lambda: []), 'executor'),
            ('seven_day', SevenDayScheduler(lambda _id: {}, lambda: []), 'executor'),
            ('drama', DramaScheduler(lambda: [], Mock(), Mock(), None), 'executor'),
            ('web_checkin', WebCheckinScheduler(lambda _id: {}, lambda: []), 'executor'),
        ]
        for label, scheduler, attr in standalone:
            with self.subTest(standalone=label):
                self.assertTrue(scheduler._owns_executor)
                scheduler.shutdown()
                self.assertTrue(getattr(scheduler, attr)._shutdown)
                if label == 'drama':
                    self.assertTrue(scheduler._owns_read_executor)
                    self.assertTrue(scheduler.read_executor._shutdown)

        # 2. Externally injected plain ThreadPoolExecutor is NOT owned and NOT shut down by schedulers.
        external = ThreadPoolExecutor(max_workers=2, thread_name_prefix='external-test')
        self.addCleanup(external.shutdown, wait=False, cancel_futures=True)
        injected = [
            ('monthly', MonthlyCouponScheduler(lambda _id: {}, lambda: [], Mock(), executor=external)),
            ('beans', CheckinBeans(Mock(), storage=None, executor=external)),
            ('surprise', SurpriseScheduler(Mock(), lambda: [], executor=external)),
            ('continuous', ContinuousCheckin(lambda: [], lambda _item: None, executor=external)),
            ('daily_gold', DailyGoldScheduler(lambda _id: {}, lambda: [], executor=external)),
            ('seven_day', SevenDayScheduler(lambda _id: {}, lambda: [], executor=external)),
            ('drama', DramaScheduler(lambda: [], Mock(), Mock(), None, executor=external)),
            ('web_checkin', WebCheckinScheduler(lambda _id: {}, lambda: [], executor=external)),
        ]
        for label, scheduler in injected:
            with self.subTest(injected=label):
                self.assertFalse(scheduler._owns_executor)
                scheduler.shutdown()
                self.assertFalse(external._shutdown)
        self.assertEqual(external.submit(lambda: 'still-open').result(timeout=2), 'still-open')

        # 3. Feature context propagates through SharedBackgroundPool leases.
        shared = create_regular_executor(max_workers=2)
        self.addCleanup(shared.shutdown, wait=False, cancel_futures=True)
        lease = shared.lease('ctx-test')
        disabled_permission = SimpleNamespace(allowed=lambda: False)
        enabled_permission = SimpleNamespace(allowed=lambda: True)
        with feature_scope(disabled_permission):
            self.assertFalse(lease.submit(feature_running).result(timeout=2))
        with feature_scope(enabled_permission):
            self.assertTrue(lease.submit(feature_running).result(timeout=2))

    def test_daily_gold_and_seven_day_use_explicit_imports_while_preserving_format1_aliases(self):
        # Verify activities/__init__.py Format-1 compatibility aliases remain intact.
        for alias in LEGACY_ALIAS_MODULES:
            self.assertIn(alias, sys.modules, f'activities/__init__.py must retain {alias} alias for Format-1 plugins')
        self.assertIsNotNone(activities)

        # Verify AST of daily_gold/*.py and seven_day/*.py has ZERO bare legacy alias imports.
        checked_files = 0
        for package in ('daily_gold', 'seven_day'):
            for py_file in sorted((REPO_ROOT / 'activities' / package).glob('*.py')):
                checked_files += 1
                tree = ast.parse(py_file.read_text('utf-8'), filename=str(py_file))
                for node in ast.walk(tree):
                    if isinstance(node, ast.Import):
                        for alias in node.names:
                            root_name = alias.name.split('.')[0]
                            self.assertNotIn(root_name, LEGACY_ALIAS_MODULES, f'{py_file}: bare import {alias.name}')
                    elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
                        root_name = node.module.split('.')[0]
                        self.assertNotIn(root_name, LEGACY_ALIAS_MODULES, f'{py_file}: bare from {node.module} import ...')
        self.assertGreaterEqual(checked_files, 8)

        # Verify daily_gold and seven_day import cleanly in a fresh interpreter
        # even after stripping all legacy sys.modules aliases.
        probe = (
            "import importlib, sys, activities\n"
            f"for alias in {sorted(LEGACY_ALIAS_MODULES)!r}:\n"
            "    sys.modules.pop(alias, None)\n"
            "for mod in (\n"
            "    'activities.daily_gold.client',\n"
            "    'activities.daily_gold.scheduler',\n"
            "    'activities.daily_gold.plugin',\n"
            "    'activities.seven_day.client',\n"
            "    'activities.seven_day.scheduler',\n"
            "    'activities.seven_day.plugin',\n"
            "):\n"
            "    importlib.import_module(mod)\n"
            f"for alias in {sorted(LEGACY_ALIAS_MODULES)!r}:\n"
            "    assert alias not in sys.modules, f'unexpected legacy alias import: {alias}'\n"
        )
        proc = subprocess.run(
            [sys.executable, '-c', probe],
            cwd=str(REPO_ROOT),
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr or proc.stdout)


if __name__ == '__main__':
    unittest.main()
