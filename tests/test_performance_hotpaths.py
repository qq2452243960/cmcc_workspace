"""Regression tests for P1 Wave 1D (R-H19 & R-H20 / Unified Design U5)."""
from copy import deepcopy
from datetime import datetime, timedelta
import hashlib
import json
import os
import socket
import socketserver
from threading import Event, RLock, Thread
import time
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from flask import Flask

import activities.net_age_transport as net_age_transport
from activities.daily_gold.client import DEFAULT_CAMPAIGN as DAILY_GOLD_CAMPAIGN
from activities.daily_gold.scheduler import DailyGoldScheduler, DEFAULT_SETTINGS as DAILY_GOLD_SETTINGS
from activities.seven_day.client import DEFAULT_CAMPAIGN as SEVEN_DAY_CAMPAIGN
from activities.seven_day.scheduler import SevenDayScheduler
from features.checkin.flash import PREPARE_SECONDS
from features.checkin.scheduler import CheckinScheduler
from features.coupons.use import CouponUseManager
from features.lingxi.scheduler import LingxiScheduler
from features.monthly_coupon.scheduler import MonthlyCouponScheduler
from features.star_day.scheduler import StarDayScheduler
from recharge.checkin import ContinuousCheckin
from recharge.cmcc import SHANGHAI
from workspace.navigation_status import failure_counts, register_navigation_status
from workspace.network_access import (
    SCAN_INTERVAL,
    STATUS_CACHE_TTL,
    NetworkSettings,
    classify_access_host,
    create_http_server,
    register_network,
)


NOW = datetime(2026, 11, 6, 12, 0, 0, tzinfo=SHANGHAI)


class _InlineExecutor:
    def submit(self, fn, *args, **kwargs):
        fn(*args, **kwargs)

    def shutdown(self, **kwargs):
        pass


class _TrackingRLock:
    """Tracks lock acquisitions and asserts zero nested lock acquisitions across owners."""

    active_owners = []
    max_distinct_owners = 0

    def __init__(self, name):
        self.name = name
        self._lock = RLock()

    def __enter__(self):
        self._lock.acquire()
        if self.name not in _TrackingRLock.active_owners:
            _TrackingRLock.active_owners.append(self.name)
            _TrackingRLock.max_distinct_owners = max(
                _TrackingRLock.max_distinct_owners, len(_TrackingRLock.active_owners)
            )
        return self

    def __exit__(self, exc_type, exc, tb):
        if self.name in _TrackingRLock.active_owners:
            _TrackingRLock.active_owners.remove(self.name)
        self._lock.release()


class RH19ZeroDeepcopyHotPathsTests(unittest.TestCase):
    def test_1_checkin_scheduler_tick_does_zero_deepcopy_on_idle_and_cooldown(self):
        now = datetime(2026, 11, 6, 7, 30, 0, tzinfo=SHANGHAI)
        accounts = [{'id': 'a', 'status': 'active', 'credential_revision': 1}]
        scheduler = CheckinScheduler(lambda _: {}, lambda: accounts, now=lambda: now)
        self.addCleanup(scheduler.shutdown)
        scheduler._ensure_accounts(accounts)
        for task in scheduler.data['tasks'].values():
            task['history'] = [{'time': now.isoformat(), 'state': 'ok', 'attempts': list(range(20))} for _ in range(120)]
        scheduler.data['daily']['a:signin:20261106'] = {
            'time': (now + timedelta(minutes=31)).isoformat(),
            'state': 'failed',
            'submitted': False,
            'message': 'transient',
            'credential_revision': 1,
            'attempts': list(range(50)),
        }

        with patch('features.checkin.scheduler.deepcopy', wraps=deepcopy) as spy:
            # Before 08:00 signin_time & hours before 12:00 flash
            scheduler.tick()
            self.assertEqual(spy.call_count, 0)

            # After 08:00 but within 300s retry cooldown
            now = datetime(2026, 11, 6, 8, 2, 0, tzinfo=SHANGHAI)
            scheduler.tick()
            self.assertEqual(spy.call_count, 0)

            # Already signed today
            scheduler.data['observations']['a'] = {'date': '20261106', 'today_state': 'signed'}
            now = datetime(2026, 11, 6, 9, 0, 0, tzinfo=SHANGHAI)
            scheduler.tick()
            self.assertEqual(spy.call_count, 0)

    def test_2_star_day_scheduler_tick_zero_deepcopy_and_locks_accounts_in_prepare_window(self):
        now = datetime(2026, 11, 6, 9, 0, 0, tzinfo=SHANGHAI)
        accounts = [{'id': 'a', 'status': 'active', 'credential_revision': 1}]
        scheduler = StarDayScheduler(lambda _: {}, lambda: accounts, now=lambda: now)
        self.addCleanup(scheduler.shutdown)
        scheduler.data['accounts']['a'] = {
            'observation': {'date': '20261106', 'today_state': 'signed', 'month_claimed': False},
            'history': [{'time': now.isoformat(), 'attempts': list(range(20))} for _ in range(90)],
            'last_run_at': now.isoformat(),
            'message': 'ok',
            'attempt_revision': 1,
            'prepared_date': '2026-11-06',
        }
        scheduler.data['jobs']['j1'] = {
            'id': 'j1',
            'product_id': 'p1',
            'phase': 1,
            'product_name': '测试权益',
            'at': datetime(2026, 11, 6, 10, 0, 0, tzinfo=SHANGHAI).isoformat(),
            'enabled': True,
            'state': 'waiting',
            'immediate': False,
            'daily': True,
            'round_date': None,
            'login_ids': ['a'],
            'burst_count': 5,
            'burst_interval': 0,
            'burst_workers': 5,
            'offsets_ms': [0],
            'results': {},
        }

        with patch('features.star_day.scheduler.deepcopy', wraps=deepcopy) as spy:
            scheduler.tick()
            self.assertEqual(spy.call_count, 0)

            # Enter session_prepare_time (09:30) window: verify self.lock is held when reading self.data['accounts']
            now = datetime(2026, 11, 6, 9, 30, 15, tzinfo=SHANGHAI)
            lock_held_on_accounts_read = []
            held = [0]

            class _LockProbe:
                def __enter__(self_inner):
                    held[0] += 1
                    return self_inner

                def __exit__(self_inner, exc_type, exc, tb):
                    held[0] -= 1

            class _AccountsDict(dict):
                def get(self_inner, *args, **kwargs):
                    lock_held_on_accounts_read.append(held[0] > 0)
                    return super().get(*args, **kwargs)

            scheduler.lock = _LockProbe()
            scheduler.data['accounts'] = _AccountsDict(scheduler.data['accounts'])
            scheduler.tick()
            self.assertTrue(lock_held_on_accounts_read, 'Expected accounts read inside prepare window')
            self.assertTrue(all(lock_held_on_accounts_read), 'self.data["accounts"] read without self.lock!')
            self.assertEqual(spy.call_count, 0)

    def test_3_monthly_coupon_scheduler_tick_zero_deepcopy_on_idle(self):
        now = datetime(2026, 11, 6, 7, 0, 0, tzinfo=SHANGHAI)
        accounts = [{'id': 'a', 'status': 'active', 'credential_revision': 1}]
        scheduler = MonthlyCouponScheduler(lambda _: {}, lambda: accounts, Mock(), now=lambda: now)
        self.addCleanup(scheduler.shutdown)
        scheduler._ensure_accounts(accounts)
        scheduler.data['accounts']['a']['history'] = [{'time': now.isoformat(), 'message': 'ok'} for _ in range(90)]
        scheduler.data['accounts']['a']['observation'] = {'month': '202611', 'direct_receipt': {'big': list(range(100))}}

        with patch('features.monthly_coupon.scheduler.deepcopy', wraps=deepcopy) as spy:
            # Before 08:05 clock
            scheduler.tick()
            self.assertEqual(spy.call_count, 0)

            # After 08:05 clock and completed today
            now = datetime(2026, 11, 6, 9, 0, 0, tzinfo=SHANGHAI)
            scheduler.data['accounts']['a']['completed_date'] = '20261106'
            scheduler.tick()
            self.assertEqual(spy.call_count, 0)

            # Not completed today -> queues execution cleanly
            scheduler.data['accounts']['a'].pop('completed_date')
            with patch.object(scheduler, '_queue', return_value=True) as queue_mock:
                scheduler.tick()
                queue_mock.assert_called_once_with('a', execute=True)
            self.assertEqual(spy.call_count, 0)

    def test_4_recharge_checkin_tick_checks_enabled_and_time_first_with_zero_deepcopy(self):
        now = datetime(2026, 11, 6, 7, 0, 0, tzinfo=SHANGHAI)
        accounts_fn = Mock(return_value=[{'id': 'a', 'status': 'active', 'credential_revision': 1}])
        account_obj = SimpleNamespace(id='act-a', pool_login_id='a', client=SimpleNamespace(operation_lock=RLock()))
        daily = ContinuousCheckin(accounts_fn, lambda login: account_obj, now=lambda: now)
        self.addCleanup(daily.shutdown)
        daily.pool.shutdown()
        daily.pool = Mock()
        daily.data['settings'] = {'enabled': False, 'time': '08:00'}
        daily.data['records']['a'] = {
            'progress': {'date': '2026-11-06', 'month': '2026-11', 'action': 'done', 'received': False},
            'big_blob': list(range(500)),
        }

        with patch('recharge.checkin.deepcopy', wraps=deepcopy) as spy:
            # Disabled -> exits before calling self.accounts() and zero deepcopy
            daily.tick()
            accounts_fn.assert_not_called()
            self.assertEqual(spy.call_count, 0)

            # Enabled, but now < start_time -> exits before calling self.accounts() and zero deepcopy
            daily.data['settings']['enabled'] = True
            daily.next_scan = None
            daily.tick()
            accounts_fn.assert_not_called()
            self.assertEqual(spy.call_count, 0)

            # After start_time, already done -> zero deepcopy, no submit
            now = datetime(2026, 11, 6, 9, 0, 0, tzinfo=SHANGHAI)
            daily.next_scan = None
            daily.tick()
            accounts_fn.assert_called_once()
            daily.pool.submit.assert_not_called()
            self.assertEqual(spy.call_count, 0)

            # After start_time, eligible -> zero deepcopy, submits cleanly
            daily.data['records']['a']['progress']['action'] = 'sign'
            daily.next_scan = None
            daily.tick()
            daily.pool.submit.assert_called_once()
            self.assertEqual(spy.call_count, 0)

    def test_5_navigation_issues_zero_deepcopy_no_nested_locks_and_exact_counts(self):
        accounts = [
            {'id': 'a', 'status': 'active'},
            {'id': 'b', 'status': 'login_required'},
        ]
        snapshots = {
            'lingxi': {
                'j1': {'login_id': 'a', 'state': 'failed', 'history': list(range(50))},
                'j2': {'login_id': 'a', 'state': 'completed'},
            },
            'recharge': {
                'r1': {'state': 'failed', 'history': list(range(50))},
            },
            'wed_checkin': {
                'records': {'a': {'state': 'failed'}, 'b': {'state': 'ready'}},
            },
            'checkin': {
                'tasks': {
                    't1': {'login_id': 'a', 'kind': 'signin', 'enabled': True, 'state': 'failed', 'history': list(range(120))},
                    't2': {'login_id': 'a', 'kind': 'flash', 'enabled': True, 'state': 'failed', 'history': list(range(120))},
                },
                'observations': {'a': {'date': NOW.strftime('%Y%m%d'), 'today_state': 'signed', 'flash_state': 'ready'}},
            },
            'monthly': {
                'accounts': {
                    'a': {'auto_enabled': True, 'query_state': 'failed', 'history': list(range(90)),
                          'observation': {'month': NOW.strftime('%Y%m'), 'direct_state': 'failed'}},
                },
            },
            'star': {
                'accounts': {
                    'a': {'query_state': 'auth_failed', 'history': list(range(90)),
                          'observation': {'date': NOW.strftime('%Y%m%d'), 'today_state': 'signed', 'month_claimed': True}},
                    'b': {'query_state': 'rate_limited', 'observation': {}},
                },
                'jobs': {
                    'sj1': {'state': 'waiting', 'results_month': NOW.strftime('%Y%m'),
                            'results': {'b': {'state': 'failed'}}},
                },
            },
            'coupons': {
                'c1': {'login_id': 'a', 'coupon_id': 'occ', 'state': 'payment_required', 'category': 'fee'},
                'c2': {'login_id': 'a', 'coupon_id': 'unk', 'state': 'unknown', 'category': 'fee'},
            },
            'coupon_reminders': {
                'a': {
                    'checked_at': NOW.isoformat(),
                    'items': {
                        'good': {'qualifies': True, 'expires_at': '2099-01-01T00:00:00+08:00'},
                        'occ': {'qualifies': True, 'expires_at': ''},
                        'unp': {'qualifies': None, 'expires_at': ''},
                    },
                },
            },
        }
        _TrackingRLock.active_owners = []
        _TrackingRLock.max_distinct_owners = 0
        # Intentionally place coupon_reminders BEFORE coupons to test lock-order independence.
        sources = {}
        for key in ('coupon_reminders', 'lingxi', 'recharge', 'wed_checkin', 'checkin', 'monthly', 'star', 'coupons'):
            owner = SimpleNamespace(lock=_TrackingRLock(key), payload=snapshots[key])
            sources[key] = (owner, 'payload')
        platforms = SimpleNamespace(lock=_TrackingRLock('platforms'), platforms={})

        app = Flask('nav-perf')
        register_navigation_status(app, lambda: accounts, sources, platforms)

        class _FrozenDatetime(datetime):
            @classmethod
            def now(cls, tz=None):
                return NOW

        with patch('copy.deepcopy', wraps=deepcopy) as global_deepcopy, \
             patch('workspace.navigation_status.datetime', _FrozenDatetime):
            resp = app.test_client().get('/api/navigation/issues')

        self.assertEqual(resp.status_code, 200)
        self.assertEqual(global_deepcopy.call_count, 0)
        self.assertLessEqual(_TrackingRLock.max_distinct_owners, 1, 'Locks must never be nested!')
        expected = failure_counts(accounts, snapshots, NOW)
        for path, value in expected.items():
            self.assertEqual(resp.json['counts'][path], value)
        self.assertEqual(resp.json['coupon_reminders']['total'], 1)
        self.assertEqual(resp.json['coupon_reminders']['accounts']['a']['unpriced'], 1)

    def test_6_coupons_use_query_and_bind_pending_are_lazy_copy(self):
        login_id = 'acc-1'
        known_key = hashlib.sha256(json.dumps([login_id, 'cpn-accepted'], separators=(',', ':')).encode()).hexdigest()
        bound_key = hashlib.sha256(json.dumps([login_id, 'cpn-bound'], separators=(',', ':')).encode()).hexdigest()
        unknown_key = hashlib.sha256(json.dumps([login_id, 'cpn-unknown'], separators=(',', ':')).encode()).hexdigest()
        legacy_key = hashlib.sha256(json.dumps([login_id, 'cpn-legacy'], separators=(',', ':')).encode()).hexdigest()

        saved_writes = []
        storage = SimpleNamespace(
            load_coupon_use_data=lambda: {
                known_key: {'state': 'accepted', 'login_id': login_id, 'coupon_id': 'cpn-accepted'},
                bound_key: {'state': 'payment_required', 'login_id': login_id, 'coupon_id': 'cpn-bound',
                            'payment_expires_at': time.time() + 1800},
            },
            save_coupon_use_data=lambda data: saved_writes.append(data),
            load_activity_data=lambda scope: None,
            save_activity_data=lambda scope, data: None,
        )
        manager = CouponUseManager(lambda _: {}, storage=storage)

        fake_result = {'items': [
            {'id': 'cpn-accepted', 'name': '已用券', 'status': 'used', 'category': 'fee'},
            {'id': 'cpn-other', 'name': '可用券', 'status': 'available', 'category': 'fee'},
        ]}

        with patch('features.coupons.use.CouponClient') as client_cls, \
             patch('features.coupons.use.deepcopy', wraps=deepcopy) as spy:
            client_cls.return_value.query.return_value = fake_result
            # 1. query() with no unknown -> accepted transition => 0 deepcopy, 0 saves
            out = manager.query(login_id, state='history')
            self.assertEqual(out, fake_result)
            self.assertEqual(spy.call_count, 0)
            self.assertEqual(len(saved_writes), 0)

            # 2. bind_pending() with already-bound payment_required => 0 deepcopy, 0 saves
            manager.bind_pending(login_id, [{'id': 'cpn-bound', 'name': '已绑定券'}])
            self.assertEqual(spy.call_count, 0)
            self.assertEqual(len(saved_writes), 0)

            # 3. query() with genuine unknown -> accepted transition => 1 lazy deepcopy + save
            manager.data[unknown_key] = {'state': 'unknown', 'login_id': login_id, 'coupon_id': 'cpn-unknown'}
            client_cls.return_value.query.return_value = {'items': [
                {'id': 'cpn-unknown', 'name': '核实券', 'status': 'used', 'category': 'flow'},
            ]}
            manager.query(login_id, state='history')
            self.assertEqual(spy.call_count, 1)
            self.assertEqual(len(saved_writes), 1)
            self.assertEqual(manager.data[unknown_key]['state'], 'accepted')

            # 4. bind_pending() with genuine legacy unbound payment_required => 1 lazy deepcopy + save
            manager.data[legacy_key] = {'state': 'payment_required', 'payment_expires_at': time.time() + 1800}
            manager.bind_pending(login_id, [{'id': 'cpn-legacy', 'name': '历史待付券'}])
            self.assertEqual(spy.call_count, 2)
            self.assertEqual(len(saved_writes), 2)
            self.assertEqual(manager.data[legacy_key]['login_id'], login_id)


class RH20DynamicSleepAndNetworkCacheTests(unittest.TestCase):
    def test_daily_gold_metadata_called_once_per_tick_and_precision_plus_wake(self):
        clock = [datetime(2026, 11, 6, 10, 0, 0, tzinfo=SHANGHAI)]
        accounts = [
            {'id': 'a', 'status': 'active', 'credential_revision': 1},
            {'id': 'b', 'status': 'active', 'credential_revision': 1},
            {'id': 'c', 'status': 'active', 'credential_revision': 1},
        ]
        scheduler = DailyGoldScheduler(
            lambda owner: {'id': owner, 'phone': '13800138000'},
            lambda: deepcopy(accounts),
            executor=_InlineExecutor(),
            config_loader=lambda: deepcopy(DAILY_GOLD_CAMPAIGN),
            now=lambda: clock[0],
        )
        self.addCleanup(scheduler.shutdown)
        for login_id in ('a', 'b', 'c'):
            scheduler._observe(login_id, {'date': '2026-11-06', 'signed': True, 'remaining': 0})

        with patch.object(scheduler, 'metadata', wraps=scheduler.metadata) as meta_spy:
            # First tick triggers config_loader AND checks 3 accounts -> strictly 1 metadata() call
            scheduler.tick()
            self.assertEqual(meta_spy.call_count, 1)
            # Second tick (config fresh) -> strictly 1 metadata() call
            scheduler.tick()
            self.assertEqual(meta_spy.call_count, 2)

        # Idle interval when done today -> sleeps full 5.0s
        self.assertEqual(scheduler._idle_interval(), 5.0)

        # Near start_time (0.08s away) -> switches to <= 0.1s precision
        clock[0] = datetime(2026, 11, 7, 0, 0, 0, 920000, tzinfo=SHANGHAI)
        interval = scheduler._idle_interval()
        self.assertGreaterEqual(interval, 0.05)
        self.assertLessEqual(interval, 0.1)

        # 0.1s retry interval precision (mark b & c done on 2026-11-07 so only 'a' has the 0.1s retry due)
        for login_id in ('b', 'c'):
            scheduler._observe(login_id, {'date': '2026-11-07', 'signed': True, 'remaining': 0})
        scheduler.data['settings']['interval_seconds'] = 0.1
        scheduler.data['attempts']['a'] = {
            '2026-11-07': {
                'state': 'failed',
                'count': 1,
                'finished_at': datetime(2026, 11, 7, 0, 0, 1, 0, tzinfo=SHANGHAI).isoformat(),
            }
        }
        clock[0] = datetime(2026, 11, 7, 0, 0, 1, 20000, tzinfo=SHANGHAI)
        retry_interval = scheduler._idle_interval()
        self.assertAlmostEqual(retry_interval, 0.08, places=2)
        # Verify 0.1s retry does NOT fire at 0.02s, and DOES fire at 0.10s
        with patch.object(scheduler, '_enqueue', return_value=True) as enq:
            scheduler.tick()
            enq.assert_not_called()
            clock[0] = datetime(2026, 11, 7, 0, 0, 1, 100000, tzinfo=SHANGHAI)
            scheduler.tick()
            enq.assert_called_once_with('a', 'automatic')

        # Real background loop wakes immediately (< 0.2s) from 5s idle sleep on wake.set() / login_restored()
        clock[0] = datetime(2026, 11, 6, 10, 0, 0, tzinfo=SHANGHAI)
        tick_calls = []
        first_tick_done = Event()
        second_tick_done = Event()
        orig_tick = scheduler.tick

        def tracked_tick():
            tick_calls.append(time.monotonic())
            orig_tick()
            if len(tick_calls) == 1:
                first_tick_done.set()
            elif len(tick_calls) >= 2:
                second_tick_done.set()

        scheduler.tick = tracked_tick
        scheduler.start()
        self.assertTrue(first_tick_done.wait(1.0))
        time.sleep(0.05)
        t0 = time.monotonic()
        scheduler.login_restored('a')
        self.assertTrue(second_tick_done.wait(0.25), 'DailyGoldScheduler did not wake immediately on login_restored')
        self.assertLess(time.monotonic() - t0, 0.25)

    def test_network_access_server_none_ttl_cache_refresh_and_s03_boundary(self):
        # Verify S-03 boundaries remain strictly intact
        self.assertTrue(classify_access_host('workspace.example.com:5500')[0])
        default_mgr = NetworkSettings()
        self.assertTrue(default_mgr.settings['ipv4'])
        self.assertTrue(default_mgr.settings['ipv6'])
        self.assertEqual(SCAN_INTERVAL, 10.0)
        self.assertEqual(STATUS_CACHE_TTL, 10.0)

        # Docker / Android simulation: self.server is None
        app = Flask('network-cache-test')
        manager = register_network(app, None)
        manager.attach(5500, [('0.0.0.0', 5500)], override='environment')
        self.assertIsNone(manager.server)
        client = app.test_client()

        mono = [100.0]
        scan_rows = [[{'address': '192.168.10.5', 'family': 'ipv4', 'interface_id': 'eth0', 'interface_name': 'eth0'}]]

        def fake_scan():
            return deepcopy(scan_rows[0])

        with patch('workspace.network_access.interface_addresses', side_effect=fake_scan) as scan_mock, \
             patch('workspace.network_access.time.monotonic', side_effect=lambda: mono[0]):
            r1 = client.get('/api/network/status')
            self.assertEqual(r1.status_code, 200)
            self.assertEqual(r1.json['ipv4'], ['http://192.168.10.5:5500/'])
            self.assertEqual(scan_mock.call_count, 1)

            # Within 10s TTL -> hits cache without rescanning OS
            mono[0] = 105.0
            scan_rows[0] = [{'address': '192.168.10.99', 'family': 'ipv4', 'interface_id': 'eth0', 'interface_name': 'eth0'}]
            r2 = client.get('/api/network/status')
            self.assertEqual(r2.json['ipv4'], ['http://192.168.10.5:5500/'])
            self.assertEqual(scan_mock.call_count, 1)

            # Manual ?refresh=1 -> forces OS rescan and updates cache
            r3 = client.get('/api/network/status?refresh=1')
            self.assertEqual(r3.json['ipv4'], ['http://192.168.10.99:5500/'])
            self.assertEqual(scan_mock.call_count, 2)

            # Still cached at +5s after refresh
            mono[0] = 110.0
            r4 = client.get('/api/network/status')
            self.assertEqual(r4.json['ipv4'], ['http://192.168.10.99:5500/'])
            self.assertEqual(scan_mock.call_count, 2)

            # After 10s TTL expires -> rescans automatically
            mono[0] = 116.0
            scan_rows[0] = [{'address': '192.168.10.120', 'family': 'ipv4', 'interface_id': 'eth0', 'interface_name': 'eth0'}]
            r5 = client.get('/api/network/status')
            self.assertEqual(r5.json['ipv4'], ['http://192.168.10.120:5500/'])
            self.assertEqual(scan_mock.call_count, 3)

    def test_managed_http_server_close_wakes_asyncore_via_pull_trigger(self):
        app = Flask('trigger-wake')
        manager = register_network(app, None)
        manager.update({'ipv4': False, 'ipv6': False})
        with patch.dict(os.environ), patch('workspace.network_access.interface_addresses', return_value=[]):
            os.environ.pop('LINGXI_HOST', None)
            server = create_http_server(app, 0)
            worker = Thread(target=server.run, daemon=True)
            worker.start()
            # Give asyncore.loop(timeout=1.0) time to enter select/poll wait
            time.sleep(0.1)
            t0 = time.monotonic()
            server.close()
            worker.join(timeout=2.0)
            elapsed = time.monotonic() - t0
            self.assertFalse(worker.is_alive())
            self.assertLess(elapsed, 0.5, 'close() must wake asyncore.loop(timeout=1.0) immediately via pull_trigger')

    def test_net_age_transport_sets_30s_timeout_and_exits_on_stalled_write(self):
        self.assertEqual(net_age_transport.TUNNEL_IO_TIMEOUT, 30)

        # Verify _Tunnel applies TUNNEL_IO_TIMEOUT to both sockets and exits cleanly on write timeout
        client_a, client_b = socket.socketpair()
        up_a, up_b = socket.socketpair()
        self.addCleanup(client_a.close)
        self.addCleanup(client_b.close)
        self.addCleanup(up_a.close)
        self.addCleanup(up_b.close)

        recorded_timeouts = []
        up_closed = Event()

        class _StallingUpstream:
            def __init__(self, sock):
                self._sock = sock

            def fileno(self):
                return self._sock.fileno()

            def settimeout(self, value):
                recorded_timeouts.append(('upstream', value))
                self._sock.settimeout(value)

            def recv(self, size):
                return self._sock.recv(size)

            def sendall(self, data):
                raise socket.timeout('simulated stalled write')

            def close(self):
                up_closed.set()
                self._sock.close()

        class _ClientWrapper:
            def __init__(self, sock):
                self._sock = sock

            def fileno(self):
                return self._sock.fileno()

            def settimeout(self, value):
                recorded_timeouts.append(('client', value))
                self._sock.settimeout(value)

            def recv(self, size):
                return self._sock.recv(size)

            def sendall(self, data):
                return self._sock.sendall(data)

            def close(self):
                self._sock.close()

        client_wrap = _ClientWrapper(client_b)
        upstream_wrap = _StallingUpstream(up_a)

        def run_handler():
            handler = object.__new__(net_age_transport._Tunnel)
            handler.request = client_wrap
            handler.handle()

        with patch('activities.net_age_transport.socket.create_connection', return_value=upstream_wrap):
            t = Thread(target=run_handler, daemon=True)
            t.start()
            client_a.sendall(f'CONNECT {net_age_transport.TARGET}:443 HTTP/1.1\r\nHost: {net_age_transport.TARGET}\r\n\r\n'.encode())
            client_a.settimeout(2.0)
            resp = client_a.recv(1024)
            self.assertIn(b'200 Connection Established', resp)
            # Trigger forwarding -> _StallingUpstream.sendall raises socket.timeout
            client_a.sendall(b'payload')
            t.join(timeout=2.0)
            self.assertFalse(t.is_alive(), 'Tunnel thread leaked on stalled write')
            self.assertTrue(up_closed.is_set(), 'Upstream socket was not closed')

        self.assertIn(('client', 30), recorded_timeouts)
        self.assertIn(('upstream', 30), recorded_timeouts)

        # Verify _proxy() configures poll_interval=1.0
        with patch.object(net_age_transport, '_relay', None), \
             patch('activities.net_age_transport._Relay') as relay_cls, \
             patch('activities.net_age_transport.Thread') as thread_cls:
            relay_cls.return_value.server_address = ('127.0.0.1', 55555)
            url = net_age_transport._proxy()
            self.assertEqual(url, 'http://127.0.0.1:55555')
            self.assertEqual(thread_cls.call_args.kwargs['kwargs'], {'poll_interval': 1.0})

    def test_lingxi_checkin_star_day_seven_day_dynamic_sleep_and_immediate_wake(self):
        # 1. LingxiScheduler: idle -> 5.0s; task due in 33s -> 0.2s; task due in 38s -> 5.0s; wake < 0.2s
        clock = [NOW]
        lingxi = LingxiScheduler(
            lambda _: None,
            lambda *_: iter(()),
            lambda login_id: {'id': login_id, 'status': 'active', 'name': 'A', 'phone_masked': '138****0000'},
            now=lambda: clock[0],
        )
        self.addCleanup(lingxi.shutdown)
        self.assertEqual(lingxi._idle_interval(), 5.0)
        lingxi.jobs['a' * 32] = {
            'id': 'a' * 32, 'login_id': 'a', 'enabled': True, 'state': 'waiting',
            'next_run_at': (NOW + timedelta(seconds=33)).isoformat(),
            'run_at': (NOW + timedelta(seconds=33)).isoformat(),
        }
        self.assertEqual(lingxi._idle_interval(), 0.2)
        lingxi.jobs['a' * 32]['next_run_at'] = (NOW + timedelta(seconds=32)).isoformat()
        self.assertEqual(lingxi._idle_interval(), 0.2)
        lingxi.jobs['a' * 32]['next_run_at'] = (NOW + timedelta(seconds=36)).isoformat()
        self.assertEqual(lingxi._idle_interval(), 5.0)
        lingxi.jobs.clear()

        self._assert_wakes_immediately(lingxi, lambda: lingxi.wake.set())

        # 2. CheckinScheduler: idle -> 5.0s; flash in PREPARE_SECONDS+10 -> 0.5s; signin in 30s -> 0.5s; wake < 0.2s
        c_clock = [datetime(2026, 11, 6, 6, 0, 0, tzinfo=SHANGHAI)]
        c_accounts = [{'id': 'a', 'status': 'active', 'credential_revision': 1}]
        checkin = CheckinScheduler(lambda _: {}, lambda: c_accounts, now=lambda: c_clock[0])
        self.addCleanup(checkin.shutdown)
        checkin._ensure_accounts(c_accounts)
        self.assertEqual(checkin._idle_interval(), 5.0)
        # Near 08:00 signin (30s away)
        c_clock[0] = datetime(2026, 11, 6, 7, 59, 30, tzinfo=SHANGHAI)
        self.assertEqual(checkin._idle_interval(), 0.5)
        # Near 12:00 flash (within PREPARE_SECONDS + 15)
        c_clock[0] = datetime(2026, 11, 6, 12, 0, 0, tzinfo=SHANGHAI) - timedelta(seconds=PREPARE_SECONDS + 10)
        self.assertEqual(checkin._idle_interval(), 0.5)
        c_clock[0] = datetime(2026, 11, 6, 6, 0, 0, tzinfo=SHANGHAI)
        self._assert_wakes_immediately(checkin, lambda: checkin.wake.set(), skip_first=True)

        # 3. StarDayScheduler: idle -> 5.0s; prepare window / rush window / immediate -> 0.5s; wake < 0.2s
        s_clock = [datetime(2026, 11, 6, 6, 0, 0, tzinfo=SHANGHAI)]
        star = StarDayScheduler(lambda _: {}, lambda: [], now=lambda: s_clock[0])
        self.addCleanup(star.shutdown)
        self.assertEqual(star._idle_interval(), 5.0)
        # 30s before 09:30 session_prepare_time
        s_clock[0] = datetime(2026, 11, 6, 9, 29, 30, tzinfo=SHANGHAI)
        self.assertEqual(star._idle_interval(), 0.5)
        # 40s before 10:00 scheduled job
        s_clock[0] = datetime(2026, 11, 6, 9, 59, 20, tzinfo=SHANGHAI)
        star.data['jobs']['j1'] = {'id': 'j1', 'enabled': True, 'immediate': False,
                                   'at': datetime(2026, 11, 6, 10, 0, 0, tzinfo=SHANGHAI).isoformat()}
        self.assertEqual(star._idle_interval(), 0.5)
        # Idle again
        star.data['jobs'].clear()
        s_clock[0] = datetime(2026, 11, 6, 6, 0, 0, tzinfo=SHANGHAI)
        self.assertEqual(star._idle_interval(), 5.0)
        self._assert_wakes_immediately(star, lambda: star.wake.set())

        # 4. SevenDayScheduler: idle -> 5.0s; midnight prewarm / signin_time -> 0.5s; wake < 0.2s
        sd_clock = [datetime(2026, 11, 6, 12, 0, 0, tzinfo=SHANGHAI)]
        seven = SevenDayScheduler(
            lambda _: {}, lambda: [],
            config_loader=lambda: deepcopy(SEVEN_DAY_CAMPAIGN),
            now=lambda: sd_clock[0],
        )
        self.addCleanup(seven.shutdown)
        self.assertEqual(seven._idle_interval(), 5.0)
        # 45s before midnight draw prewarm
        sd_clock[0] = datetime(2026, 11, 6, 23, 59, 15, tzinfo=SHANGHAI)
        self.assertEqual(seven._idle_interval(), 0.5)
        # 30s before 00:01 signin_time
        sd_clock[0] = datetime(2026, 11, 6, 0, 0, 30, tzinfo=SHANGHAI)
        self.assertEqual(seven._idle_interval(), 0.5)
        # Idle again
        sd_clock[0] = datetime(2026, 11, 6, 12, 0, 0, tzinfo=SHANGHAI)
        self.assertEqual(seven._idle_interval(), 5.0)
        self._assert_wakes_immediately(seven, lambda: seven.wake.set())

    def _assert_wakes_immediately(self, scheduler, trigger_wake, *, skip_first=False):
        ticks = []
        first = Event()
        woken = Event()
        target_after_wake = 2

        def fake_tick():
            ticks.append(time.monotonic())
            if len(ticks) == 1:
                first.set()
            elif len(ticks) >= target_after_wake:
                woken.set()

        scheduler.tick = fake_tick
        if skip_first:
            # CheckinScheduler.start() calls check_startup() -> tick() once before sleeping.
            scheduler.check_startup = fake_tick
        scheduler.start()
        self.assertTrue(first.wait(1.0), f'{type(scheduler).__name__} initial tick did not run')
        time.sleep(0.05)
        t0 = time.monotonic()
        trigger_wake()
        self.assertTrue(woken.wait(0.25), f'{type(scheduler).__name__} did not wake from idle sleep')
        self.assertLess(time.monotonic() - t0, 0.25)
        t_stop = time.monotonic()
        scheduler.shutdown()
        self.assertLess(time.monotonic() - t_stop, 0.5)


if __name__ == '__main__':
    unittest.main()
