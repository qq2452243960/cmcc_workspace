"""Regression tests for P2 Wave 2A R-L01 daemon resilience and daily_gold restored handling."""
from copy import deepcopy
from datetime import datetime
import tempfile
from threading import Event
import unittest
from unittest.mock import Mock

from flask import Flask

from activities.checkin_common.scheduler import WebCheckinScheduler
from activities.daily_gold.client import DEFAULT_CAMPAIGN as DAILY_GOLD_CAMPAIGN
from activities.daily_gold.scheduler import DEFAULT_SETTINGS as DAILY_GOLD_SETTINGS, DailyGoldScheduler
from activities.seven_day.client import DEFAULT_CAMPAIGN as SEVEN_DAY_CAMPAIGN
from activities.seven_day.scheduler import SevenDayScheduler
from features.monthly_coupon.scheduler import MonthlyCouponScheduler
from features.star_day.scheduler import StarDayScheduler
from recharge.cmcc import SHANGHAI
from workspace.platform_manager import PlatformManager


NOW = datetime(2026, 11, 6, 12, 0, 0, tzinfo=SHANGHAI)


class InlineExecutor:
    def submit(self, function, *args):
        function(*args)

    def shutdown(self, **_kwargs):
        pass


class DaemonLoopResilienceTests(unittest.TestCase):
    def _assert_survives_runtime_error(self, owner, logger_name, *, fast_idle=False):
        calls = 0
        second_tick = Event()

        def flaky_tick():
            nonlocal calls
            calls += 1
            if calls == 1:
                raise RuntimeError('synthetic internal secret /tmp/private-token')
            second_tick.set()

        owner.tick = flaky_tick
        if fast_idle:
            owner._idle_interval = lambda: 0.02

        with self.assertLogs(logger_name, level='ERROR') as logs:
            owner.start()
            self.assertTrue(second_tick.wait(timeout=4), f'{logger_name} daemon thread died after RuntimeError')
            self.assertTrue(owner.thread.is_alive())
            self.assertGreaterEqual(calls, 2)
            self.assertTrue(owner.warning)
            self.assertNotIn('synthetic internal secret', owner.warning)
            self.assertNotIn('/tmp/private-token', owner.warning)
            owner.shutdown()

        self.assertTrue(any('RuntimeError' in entry for entry in logs.output))

    def test_daily_gold_daemon_survives_unexpected_exception(self):
        scheduler = DailyGoldScheduler(
            lambda _id: {'id': 'a', 'phone': '13800138000'},
            lambda: [],
            config_loader=lambda: deepcopy(DAILY_GOLD_CAMPAIGN),
            now=lambda: NOW,
            executor=InlineExecutor(),
        )
        self.addCleanup(scheduler.shutdown)
        self._assert_survives_runtime_error(scheduler, 'activities.daily_gold.scheduler', fast_idle=True)

    def test_seven_day_daemon_survives_unexpected_exception(self):
        scheduler = SevenDayScheduler(
            lambda _id: {'id': 'a', 'phone': '13800138000'},
            lambda: [],
            config_loader=lambda: deepcopy(SEVEN_DAY_CAMPAIGN),
            now=lambda: NOW,
            executor=InlineExecutor(),
        )
        self.addCleanup(scheduler.shutdown)
        self._assert_survives_runtime_error(scheduler, 'activities.seven_day.scheduler', fast_idle=True)

    def test_web_checkin_daemon_survives_unexpected_exception(self):
        scheduler = WebCheckinScheduler(
            lambda _id: {'id': 'a', 'phone': '13800138000'},
            lambda: [],
            now=lambda: NOW,
            executor=InlineExecutor(),
        )
        self.addCleanup(scheduler.shutdown)
        self._assert_survives_runtime_error(scheduler, 'activities.checkin_common.scheduler')

    def test_platform_manager_daemon_survives_unexpected_exception(self):
        with tempfile.TemporaryDirectory() as directory:
            manager = PlatformManager(Flask('test-platform-manager'), root_dir=directory, now=lambda: NOW)
            self.addCleanup(manager.shutdown)
            self._assert_survives_runtime_error(manager, 'workspace.platform_manager')

    def test_star_day_daemon_survives_unexpected_exception(self):
        scheduler = StarDayScheduler(
            lambda _id: {'id': 'a', 'phone': '13800138000'},
            lambda: [],
            now=lambda: NOW,
            executor=InlineExecutor(),
        )
        self.addCleanup(scheduler.shutdown)
        self._assert_survives_runtime_error(scheduler, 'features.star_day.scheduler', fast_idle=True)

    def test_monthly_coupon_daemon_survives_startup_and_loop_runtime_errors(self):
        # Case 1: first tick raises during check_startup(), loop must still enter and run tick 2.
        scheduler = MonthlyCouponScheduler(
            lambda _id: {'id': 'a', 'phone': '13800138000'},
            lambda: [],
            client_factory=Mock(),
            now=lambda: NOW,
            executor=InlineExecutor(),
        )
        self.addCleanup(scheduler.shutdown)
        self._assert_survives_runtime_error(scheduler, 'features.monthly_coupon.scheduler')

        # Case 2: check_startup() succeeds, first in-loop tick raises, loop must run next tick.
        scheduler2 = MonthlyCouponScheduler(
            lambda _id: {'id': 'a', 'phone': '13800138000'},
            lambda: [],
            client_factory=Mock(),
            now=lambda: NOW,
            executor=InlineExecutor(),
        )
        self.addCleanup(scheduler2.shutdown)
        scheduler2.check_startup = lambda: None
        self._assert_survives_runtime_error(scheduler2, 'features.monthly_coupon.scheduler')


class DailyGoldDisabledRestoredTests(unittest.TestCase):
    def setUp(self):
        self.clock = NOW
        self.accounts = [
            {'id': 'a', 'name': '0314', 'phone_masked': '182****0314', 'status': 'active', 'credential_revision': 1}
        ]
        self.calls = []

    def _factory(self, provider):
        owner = self

        class Client:
            def connect(self):
                owner.calls.append(('connect', provider()['id']))
                return self

            def observe(self):
                owner.calls.append(('observe', provider()['id']))
                return {'date': owner.clock.date().isoformat(), 'signed': False, 'remaining': 1, 'prizes': []}

            def signin(self):
                owner.calls.append(('signin', provider()['id']))
                return {'date': owner.clock.date().isoformat(), 'signed': True, 'remaining': 0, 'prizes': []}

            def close(self):
                owner.calls.append(('close', provider()['id']))

        return Client()

    def _scheduler(self):
        scheduler = DailyGoldScheduler(
            lambda owner: {'id': owner, 'phone': '13800138000'},
            lambda: deepcopy(self.accounts),
            client_factory=self._factory,
            config_loader=lambda: deepcopy(DAILY_GOLD_CAMPAIGN),
            now=lambda: self.clock,
            executor=InlineExecutor(),
        )
        self.addCleanup(scheduler.shutdown)
        scheduler.update_settings({**DAILY_GOLD_SETTINGS, 'enabled': False})
        return scheduler

    def test_disabled_without_recovery_sends_zero_requests(self):
        scheduler = self._scheduler()
        scheduler.tick()
        scheduler.tick()
        self.assertEqual(self.calls, [])
        self.assertEqual(scheduler._idle_interval(), 5.0)

    def test_disabled_consumes_login_restored_with_single_readonly_refresh(self):
        scheduler = self._scheduler()
        scheduler.login_restored('a')
        self.assertEqual(scheduler._idle_interval(), 0.05)
        scheduler.tick()
        self.assertEqual([call[0] for call in self.calls], ['connect', 'observe', 'close'])
        self.assertEqual(scheduler.restored, set())
        self.assertEqual(scheduler._idle_interval(), 5.0)
        # Subsequent tick with no new recovery sends zero requests.
        scheduler.tick()
        self.assertEqual([call[0] for call in self.calls], ['connect', 'observe', 'close'])

    def test_disabled_status_transition_triggers_readonly_refresh_only(self):
        self.accounts[0]['status'] = 'login_required'
        scheduler = self._scheduler()
        scheduler.tick()
        self.assertEqual(self.calls, [])
        self.accounts[0]['status'] = 'active'
        scheduler.tick()
        self.assertEqual([call[0] for call in self.calls], ['connect', 'observe', 'close'])
        scheduler.tick()
        self.assertEqual([call[0] for call in self.calls], ['connect', 'observe', 'close'])

    def test_disabled_completed_account_drains_restored_without_network(self):
        scheduler = self._scheduler()
        scheduler._observe('a', {'date': self.clock.date().isoformat(), 'signed': True, 'remaining': 0, 'prizes': []})
        scheduler.login_restored('a')
        scheduler.tick()
        self.assertEqual(scheduler.restored, set())
        self.assertEqual(self.calls, [])


if __name__ == '__main__':
    unittest.main()
