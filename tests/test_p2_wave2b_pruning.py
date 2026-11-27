"""Regression tests for P2 Wave 2B: R-M23 bounded persistence pruning & R-L07 SurpriseWheel lock fix."""
from __future__ import annotations

from contextlib import nullcontext
from copy import deepcopy
from datetime import datetime, timedelta
import hashlib
import json
from pathlib import Path
import tempfile
import threading
import time
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from activities import net_age_surprise_protocol as surprise_protocol
from activities.coc_client import CocError
from activities.daily_gold.scheduler import (
    DailyGoldScheduler,
    SCOPE as DAILY_GOLD_SCOPE,
)
from activities.seven_day.plugin import Storage as SevenDayStorage
from activities.seven_day.scheduler import SevenDayScheduler
from features.coupons.native_captcha import RechargeCaptchaError
from features.coupons.use import CouponUseManager, PAYMENT_WINDOW_SECONDS
from features.net_age.service import NetAge, SURPRISE_DRAWS_SCOPE, SURPRISE_LOTTERY
from features.net_age.surprise_scheduler import (
    SCOPE as SURPRISE_SCHEDULER_SCOPE,
    SurpriseScheduler,
)
from features.star_day.scheduler import StarDayScheduler
from recharge.cmcc import SHANGHAI
from workspace.accounts.storage import DatabaseLoginStorage, LoginStorageError
from workspace.http_transport import requests


UA = (
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
    '(KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36 Edg/157.0.0.0'
)
PAGE = (
    'https://dev.coc.10086.cn/coc3/canvas/rightsmarket-h5-canvas/online/zeromzone'
    '?channelCode=P00000011939&pageKey=3&pageRecorded=true'
)


class _SyncQueue:
    def __init__(self):
        self.jobs = []

    def submit(self, fn, *args):
        self.jobs.append((fn, args))

    def drain(self):
        while self.jobs:
            fn, args = self.jobs.pop(0)
            fn(*args)

    def shutdown(self, **_kwargs):
        pass


class BoundedPersistencePruningTests(unittest.TestCase):
    def _make_storage(self) -> DatabaseLoginStorage:
        tmpdir = tempfile.TemporaryDirectory()
        self.addCleanup(tmpdir.cleanup)
        storage = DatabaseLoginStorage(Path(tmpdir.name) / 'accounts.sqlite3')
        self.addCleanup(storage.close)
        return storage

    def test_1_coupons_prune_old_terminal_and_cap_previous_attempts_while_preserving_in_flight(self):
        storage = self._make_storage()
        now = 2_000_000_000.0
        old_ts = now - 405 * 86400
        recent_ts = now - 10 * 86400
        oversized_attempts = [
            {'operation_id': f'op-{i}', 'state': 'failed', 'result': None, 'created_at': old_ts + i}
            for i in range(25)
        ]

        seed = {
            'old-accepted': {'state': 'accepted', 'login_id': 'a', 'created_at': old_ts},
            'old-closed': {'state': 'closed', 'login_id': 'a', 'created_at': old_ts, 'closed_at': old_ts + 60},
            'old-failed': {'state': 'failed', 'login_id': 'a', 'updated_at': old_ts},
            'old-accepted-recent-verify': {
                'state': 'accepted', 'login_id': 'a', 'created_at': old_ts, 'verified_at': recent_ts,
            },
            'recent-accepted': {
                'state': 'accepted', 'login_id': 'a', 'created_at': recent_ts,
                'previous_attempts': deepcopy(oversized_attempts),
            },
            'old-unknown': {
                'state': 'unknown', 'login_id': 'a', 'created_at': old_ts,
                'previous_attempts': deepcopy(oversized_attempts),
            },
            'old-submitted': {
                'state': 'submitted', 'login_id': 'a', 'created_at': old_ts,
                'previous_attempts': deepcopy(oversized_attempts),
            },
            'old-payment-legacy': {
                'state': 'payment_required', 'login_id': 'a', 'order_id': 'ord-legacy',
                'updated_at': old_ts,
            },
            'old-payment-live': {
                'state': 'payment_required', 'login_id': 'a', 'order_id': 'ord-live',
                'created_at': old_ts, 'payment_expires_at': now + PAYMENT_WINDOW_SECONDS,
            },
        }
        storage.save_coupon_use_data(seed)

        with patch('features.coupons.use.time.time', return_value=now):
            manager = CouponUseManager(lambda _id: {'credential_revision': 1}, storage=storage)
            persisted = storage.load_coupon_use_data()

            # Old terminal records pruned
            self.assertNotIn('old-accepted', persisted)
            self.assertNotIn('old-closed', persisted)
            self.assertNotIn('old-failed', persisted)

            # Recent terminal + recently verified records preserved
            self.assertIn('old-accepted-recent-verify', persisted)
            self.assertIn('recent-accepted', persisted)

            # In-flight / unconfirmed / pending-payment records 100% preserved regardless of age
            self.assertIn('old-unknown', persisted)
            self.assertEqual(persisted['old-unknown']['state'], 'unknown')
            self.assertIn('old-submitted', persisted)
            self.assertEqual(persisted['old-submitted']['state'], 'unknown')
            self.assertIn('old-payment-legacy', persisted)
            self.assertEqual(persisted['old-payment-legacy']['state'], 'payment_required')
            self.assertIn('old-payment-live', persisted)
            self.assertEqual(persisted['old-payment-live']['state'], 'payment_required')

            # Sliding window for previous_attempts capped at 10 (keeping the newest 10)
            expected_ids = [f'op-{i}' for i in range(15, 25)]
            for key in ('recent-accepted', 'old-unknown', 'old-submitted'):
                self.assertEqual(len(persisted[key]['previous_attempts']), 10)
                self.assertEqual(
                    [item['operation_id'] for item in persisted[key]['previous_attempts']],
                    expected_ids,
                )

            # Direct _save must NEVER prune a live >400-day-old submitted record
            live = deepcopy(manager.data)
            live['live-old-submitted'] = {'state': 'submitted', 'login_id': 'a', 'created_at': old_ts}
            manager._save(live)
            after_save = storage.load_coupon_use_data()
            self.assertIn('live-old-submitted', after_save)
            self.assertEqual(after_save['live-old-submitted']['state'], 'submitted')

    def test_1b_coupon_redemption_append_paths_cap_previous_attempts_at_10(self):
        storage = self._make_storage()
        now = 2_000_000_000.0
        login_id = 'acc-a'
        coupon_id = 'a' * 24
        key = hashlib.sha256(json.dumps([login_id, coupon_id], separators=(',', ':')).encode()).hexdigest()
        prior_attempts = [
            {'operation_id': f'prev-{i}', 'state': 'failed', 'result': None, 'created_at': now - 100 + i}
            for i in range(25)
        ]

        # Path 1: _confirm auto-captcha failure branch in _redemption.py
        storage.save_coupon_use_data({
            key: {
                'state': 'failed', 'operation_id': 'prev-25', 'result': {'state': 'failed', 'code': 'OLD'},
                'created_at': now - 10, 'previous_attempts': deepcopy(prior_attempts),
            }
        })
        captcha = Mock()
        captcha.solve.side_effect = RechargeCaptchaError('验证码限流', 'CAPTCHA_RATE_LIMITED', remote_code=429)
        with patch('features.coupons.use.time.time', return_value=now):
            manager = CouponUseManager(lambda _id: {'credential_revision': 1}, storage=storage, recharge_captcha=captcha)
            row = {
                'pCardNo': 'PC1', 'couponValue': '50', 'valueFormat': '50', 'cardVersion': '1',
                'pCardType': 'hf01', 'busiType': 'hf01', 'smsCheck': '0', 'useChannel': '11',
                'stallName': '50元话费券',
            }
            rule = {'operateId': 'OP1', 'saleType': '10', 'saleCode': '50~50:5'}
            op = SimpleNamespace(
                id='op-captcha-fail', login_id=login_id, coupon_id=coupon_id, key=key,
                client=Mock(), user={'number': '13800138000', 'province': '100', 'msg_id': 'm', 'login_type': '0'},
                current=lambda: None, context=None, expires=time.monotonic() + 600,
                lock=threading.Lock(), kind='recharge', row=row, rule=rule, amount_rule={},
                choices=[{'value': '50', 'amount': 45, 'payment': '45.00', 'credit': '50.00',
                          'submit_amount': 45, 'special_reduction': None, 'label': '50'}],
                serial='', md5='', result=None, captcha_required=False, verified_sms=None,
                sdk_bound=False, risk_user_agent='', risk_token='', risk_callback_matches_c1=False,
                sms_sent=False, detail={}, retry_of=None, recharge_device={'prepared': True},
                auto_captcha_attempted=False, requires_sms=False, recharge_profile={},
                attribution={'wtAc': '_', 'wtAcId': 'w'}, uid='u1',
            )
            manager.operations[op.id] = op
            manager._row = Mock(return_value=row)
            manager._rule = Mock(return_value=rule)
            res = manager.confirm(op.id, charge_amount='50')
            self.assertEqual(res['state'], 'failed')
            saved_attempts = storage.load_coupon_use_data()[key]['previous_attempts']
            self.assertEqual(len(saved_attempts), 10)
            self.assertEqual(saved_attempts[-1]['operation_id'], 'prev-25')

            # Path 2: _confirm normal submission branch in _redemption.py
            manager.data[key]['previous_attempts'] = deepcopy(prior_attempts)
            op2 = SimpleNamespace(**{**op.__dict__, 'id': 'op-submit-ok', 'lock': threading.Lock(),
                                     'result': None, 'auto_captcha_attempted': False})
            manager.operations[op2.id] = op2
            manager.recharge_captcha = None
            manager._post = Mock(return_value={'orderId': 'ORD-999'})
            res2 = manager.confirm(op2.id, charge_amount='50')
            self.assertEqual(res2['state'], 'payment_required')
            saved_attempts2 = storage.load_coupon_use_data()[key]['previous_attempts']
            self.assertEqual(len(saved_attempts2), 10)
            self.assertEqual(saved_attempts2[-1]['operation_id'], 'op-captcha-fail')

    def test_2_surprise_wheel_history_truncated_to_20(self):
        storage = self._make_storage()
        account_key = 'acc-wheel-1'
        scope = surprise_protocol.SurpriseWheel.scope_for(account_key, UA, PAGE)
        seeded_history = [f'hist-{i:02d}' for i in range(40)]
        storage.save_activity_data(scope, {
            'device_token': '',
            'history': seeded_history,
            'account_key': account_key,
        })

        wheel = surprise_protocol.SurpriseWheel(
            'tok-a', UA, PAGE, clock=lambda: 1_795_259_680.0, storage=storage, account_key=account_key,
        )
        self.assertEqual(len(wheel._state.history), 20)
        self.assertEqual(wheel._state.history, seeded_history[-20:])

        wheel.sign(transport=lambda _b, _h: {'code': '0', 'success': True, 'data': 'new-device-token'})
        persisted = storage.load_activity_data(scope)
        self.assertEqual(len(persisted['history']), 20)
        self.assertEqual(persisted['history'], seeded_history[-19:] + ['new-device-token'])
        self.assertEqual(persisted['device_token'], 'new-device-token')

    def test_3_net_age_surprise_outcomes_capped_at_60_and_pending_preserved(self):
        storage = self._make_storage()
        now = datetime(2026, 11, 27, 10, 0, tzinfo=SHANGHAI)
        old_iso = (now - timedelta(days=410)).isoformat()
        seeded_outcomes = [
            {'record_id': f'old-{i}', 'won': False, 'name': '未中奖', 'confirmed': True, 'confirmed_at': old_iso}
            for i in range(100)
        ]
        pending_a = {
            'attempt_id': 'pend-a',
            'created_at': old_iso,
            'before_remaining': 2,
            'outcome': {'record_id': 'rec-pending-a', 'won': True, 'name': '流量券', 'date': '', 'needs_address': False, 'confirmed': False},
        }
        pending_b = {
            'attempt_id': 'pend-b-unconfirmed',
            'created_at': old_iso,
            'before_remaining': 1,
            'outcome': None,
        }
        storage.save_activity_data(SURPRISE_DRAWS_SCOPE, {
            'a': {'outcomes': deepcopy(seeded_outcomes), 'pending': deepcopy(pending_a)},
            'b': {'outcomes': deepcopy(seeded_outcomes), 'pending': deepcopy(pending_b)},
            'c': {'outcomes': deepcopy(seeded_outcomes), 'pending': None},
        })

        snapshots = {
            'a': {'id': 'a', 'phone': '13800138001'},
            'b': {'id': 'b', 'phone': '13800138002'},
            'c': {'id': 'c', 'phone': '13800138003'},
        }
        service = NetAge(lambda lid: snapshots[lid], lambda: [], None, storage, None)
        service.now = lambda: now
        session = SimpleNamespace(headers={'phone': 'market-tok'}, cookies=requests.Cookies())
        service._surprise_session = Mock(side_effect=lambda lid: nullcontext((snapshots[lid], session)))
        service.surprise_wheel_factory = Mock(
            return_value=SimpleNamespace(
                token='market-tok',
                sign=Mock(return_value={'wasm_params': ['rsa', 'ct'], 'device_token': 'dev-1'}),
            )
        )

        # Account a: reconciles pending_a (line 165) + performs one new draw (line 228)
        service._surprise_snapshot = Mock(side_effect=[
            {'remaining': 1, 'prizes': [], 'record_ids': {'rec-pending-a'}},
            {'remaining': 0, 'prizes': [], 'record_ids': {'rec-pending-a', 'rec-live-a'}},
        ])
        service._surprise_request = Mock(return_value={
            'code': 60000,
            'data': {
                'activitySales': {'salesUnitId': 23, 'showName': '测试券'},
                'lotteryRecord': {'id': 'rec-live-a', 'createTime': '2026-11-27 10:00:00'},
            },
        })
        result_a = service.auto_surprise('a')
        self.assertEqual(result_a['remaining'], 0)
        persisted = storage.load_activity_data(SURPRISE_DRAWS_SCOPE)
        self.assertEqual(len(persisted['a']['outcomes']), 60)
        self.assertEqual(
            [item['record_id'] for item in persisted['a']['outcomes'][-2:]],
            ['rec-pending-a', 'rec-live-a'],
        )
        self.assertEqual(persisted['a']['outcomes'][0]['record_id'], 'old-42')

        # Account b: >400-day-old unconfirmed pending MUST be preserved and block replay
        service._surprise_snapshot = Mock(return_value={'remaining': 1, 'prizes': [], 'record_ids': set()})
        with self.assertRaises(CocError) as caught:
            service.auto_surprise('b')
        self.assertTrue(caught.exception.uncertain)
        persisted = storage.load_activity_data(SURPRISE_DRAWS_SCOPE)
        self.assertEqual(persisted['b']['pending'], pending_b)

        # Account c: zero remaining still caps oversized outcomes on save
        service._surprise_snapshot = Mock(return_value={'remaining': 0, 'prizes': [], 'record_ids': set()})
        service.auto_surprise('c')
        persisted = storage.load_activity_data(SURPRISE_DRAWS_SCOPE)
        self.assertEqual(len(persisted['c']['outcomes']), 60)
        self.assertEqual(persisted['c']['outcomes'][0]['record_id'], 'old-40')

    def test_4_surprise_scheduler_prunes_old_terminal_records_and_preserves_unconfirmed(self):
        storage = self._make_storage()
        now = datetime(2026, 11, 27, 10, 0, tzinfo=SHANGHAI)
        old_day = (now.date() - timedelta(days=405)).isoformat()
        old_day_2 = (now.date() - timedelta(days=404)).isoformat()
        old_uncertain = (now.date() - timedelta(days=403)).isoformat()
        old_submitted = (now.date() - timedelta(days=402)).isoformat()
        old_unknown = (now.date() - timedelta(days=401)).isoformat()
        old_payment = (now.date() - timedelta(days=400)).isoformat()
        recent_day = (now.date() - timedelta(days=10)).isoformat()
        today = now.date().isoformat()

        storage.save_activity_data(SURPRISE_SCHEDULER_SCOPE, {
            'records': {
                'a': {
                    old_day: {'date': old_day, 'state': 'completed', 'uncertain': False, 'failure_kind': ''},
                    old_day_2: {'date': old_day_2, 'state': 'failed', 'uncertain': False, 'failure_kind': 'failed'},
                    old_uncertain: {'date': old_uncertain, 'state': 'failed', 'uncertain': True, 'failure_kind': 'uncertain'},
                    old_submitted: {'date': old_submitted, 'state': 'submitted', 'uncertain': False},
                    old_unknown: {'date': old_unknown, 'state': 'unknown', 'uncertain': False},
                    old_payment: {'date': old_payment, 'state': 'payment_required', 'uncertain': False},
                    recent_day: {'date': recent_day, 'state': 'completed', 'uncertain': False, 'failure_kind': ''},
                },
            },
            'readiness': {'a': 'active'},
            'restored': {},
        })

        queue = _SyncQueue()
        service = Mock()
        service.busy_login.return_value = False
        service.surprise_progress.return_value = {}
        service.auto_surprise.return_value = {'remaining': 0, 'draws': [], 'prizes': []}

        scheduler = SurpriseScheduler(
            service, lambda: [{'id': 'a', 'status': 'active', 'name': 'A'}],
            storage=storage, now=lambda: now, executor=queue,
        )
        scheduler.tick()
        queue.drain()

        persisted = storage.load_activity_data(SURPRISE_SCHEDULER_SCOPE)['records']['a']
        self.assertNotIn(old_day, persisted)
        self.assertNotIn(old_day_2, persisted)
        for kept_day in (old_uncertain, old_submitted, old_unknown, old_payment, recent_day, today):
            self.assertIn(kept_day, persisted)

    def test_5_daily_gold_prunes_old_terminal_attempts_and_preserves_unconfirmed(self):
        storage = self._make_storage()
        now = datetime(2026, 11, 27, 10, 0, tzinfo=SHANGHAI)
        old_signed = (now.date() - timedelta(days=410)).isoformat()
        old_completed = (now.date() - timedelta(days=409)).isoformat()
        old_failed = (now.date() - timedelta(days=408)).isoformat()
        old_uncertain = (now.date() - timedelta(days=407)).isoformat()
        old_submitted = (now.date() - timedelta(days=406)).isoformat()
        old_unknown = (now.date() - timedelta(days=405)).isoformat()
        old_payment = (now.date() - timedelta(days=404)).isoformat()
        recent_signed = (now.date() - timedelta(days=15)).isoformat()

        storage.save_activity_data(DAILY_GOLD_SCOPE, {
            'settings': {'enabled': True, 'start_time': '00:00:01', 'repeat_count': 5, 'interval_seconds': 1},
            'campaign': {'start_at': '2026-01-01T00:00:00+08:00', 'end_at': '2027-04-30T23:59:59+08:00'},
            'observations': {},
            'records': {},
            'config_check_after': None,
            'attempts': {
                'a': {
                    old_signed: {'state': 'signed', 'submitted': False, 'uncertain': False},
                    old_completed: {'state': 'completed', 'submitted': False, 'uncertain': False},
                    old_failed: {'state': 'failed', 'submitted': False, 'uncertain': False},
                    old_uncertain: {'state': 'uncertain', 'submitted': True, 'uncertain': True},
                    old_submitted: {'state': 'submitted', 'submitted': True, 'uncertain': False},
                    old_unknown: {'state': 'unknown', 'submitted': False, 'uncertain': False},
                    old_payment: {'state': 'payment_required', 'submitted': False, 'uncertain': False},
                    recent_signed: {'state': 'signed', 'submitted': False, 'uncertain': False},
                },
            },
        })

        DailyGoldScheduler(
            lambda _id: {'phone': '13800138000'},
            lambda: [{'id': 'a', 'status': 'active', 'name': 'A'}],
            storage=storage,
            now=lambda: now,
            executor=_SyncQueue(),
        )

        persisted = storage.load_activity_data(DAILY_GOLD_SCOPE)['attempts']['a']
        self.assertNotIn(old_signed, persisted)
        self.assertNotIn(old_completed, persisted)
        self.assertNotIn(old_failed, persisted)
        for kept_day in (old_uncertain, old_submitted, old_unknown, old_payment, recent_signed):
            self.assertIn(kept_day, persisted)

    def test_6_seven_day_prunes_old_terminal_records_and_attempts_while_preserving_unconfirmed(self):
        storage = self._make_storage()
        seven_storage = SevenDayStorage(storage)
        now = datetime(2026, 11, 27, 10, 0, tzinfo=SHANGHAI)
        old_terminal = (now.date() - timedelta(days=410)).isoformat()
        old_mixed = (now.date() - timedelta(days=409)).isoformat()
        old_uncertain = (now.date() - timedelta(days=408)).isoformat()
        old_unknown = (now.date() - timedelta(days=407)).isoformat()
        old_submitted = (now.date() - timedelta(days=406)).isoformat()
        old_payment = (now.date() - timedelta(days=405)).isoformat()
        recent_day = (now.date() - timedelta(days=10)).isoformat()
        today = now.date().isoformat()

        seven_storage.save_seven_day_data({
            'settings': {'signin_enabled': True, 'signin_time': '00:01', 'draw_enabled': True,
                         'burst_count': 5, 'burst_interval': .2, 'retry_interval_minutes': 5, 'max_attempts': 5},
            'observations': {},
            'campaign': {'start_at': '2026-01-01T00:00:00+08:00', 'end_at': '2027-11-30T23:59:59+08:00'},
            'records': {
                'a': {
                    old_terminal: {
                        'signin': {'submitted': True, 'confirmed': True, 'message': '已打卡'},
                        'refresh': {'message': '已刷新'},
                    },
                    old_mixed: {
                        'signin': {'submitted': True, 'confirmed': True, 'message': '已打卡'},
                        'claim': {'submitted': True, 'message': '领奖已提交，正在接收结果'},
                    },
                    old_uncertain: {'signin': {'submitted': True, 'uncertain': True, 'message': '待核实'}},
                    old_unknown: {'draw': {'state': 'unknown', 'message': '待核实'}},
                    old_submitted: {'draw': {'state': 'submitted', 'message': '提交中'}},
                    old_payment: {'draw': {'state': 'payment_required', 'message': '待支付'}},
                    recent_day: {'signin': {'confirmed': True, 'message': '近期打卡'}},
                },
            },
            'attempts': {
                'a': {
                    old_terminal: {'state': 'success', 'failed_attempts': 0},
                    old_mixed: {'state': 'failed', 'failed_attempts': 2},
                    old_uncertain: {'state': 'running', 'failed_attempts': 1},
                    old_submitted: {'state': 'submitted', 'failed_attempts': 1},
                    old_unknown: {'state': 'unknown', 'failed_attempts': 1},
                    old_payment: {'state': 'payment_required', 'failed_attempts': 1},
                    recent_day: {'state': 'success', 'failed_attempts': 0},
                },
            },
        })

        scheduler = SevenDayScheduler(
            lambda _id: {'phone': '13800138000'},
            lambda: [{'id': 'a', 'status': 'active', 'name': 'A'}],
            storage=seven_storage,
            now=lambda: now,
            executor=_SyncQueue(),
        )
        scheduler._record('a', 'refresh', message='trigger save')

        persisted = seven_storage.load_seven_day_data()
        records_a = persisted['records']['a']
        attempts_a = persisted['attempts']['a']

        self.assertNotIn(old_terminal, records_a)
        self.assertIn(old_mixed, records_a)
        self.assertNotIn('signin', records_a[old_mixed])
        self.assertIn('claim', records_a[old_mixed])
        for kept_day in (old_uncertain, old_unknown, old_submitted, old_payment, recent_day, today):
            self.assertIn(kept_day, records_a)

        self.assertNotIn(old_terminal, attempts_a)
        self.assertNotIn(old_mixed, attempts_a)
        for kept_day in (old_uncertain, old_submitted, old_unknown, old_payment, recent_day):
            self.assertIn(kept_day, attempts_a)

    def test_7_star_day_prunes_old_confirmed_actions_and_preserves_unconfirmed(self):
        storage = self._make_storage()
        now = datetime(2026, 11, 27, 10, 0, tzinfo=SHANGHAI)
        old_date = now - timedelta(days=405)
        old_day_key = f'a:signin:{old_date.strftime("%Y%m%d")}'
        old_month_key = f'a:benefit:{old_date.strftime("%Y%m")}'
        old_unconfirmed_day_key = f'a:signin:{(old_date - timedelta(days=1)).strftime("%Y%m%d")}'
        old_unconfirmed_month_key = f'a:benefit:{(old_date - timedelta(days=35)).strftime("%Y%m")}'
        recent_day_key = f'a:signin:{(now - timedelta(days=10)).strftime("%Y%m%d")}'
        recent_month_key = f'a:benefit:{now.strftime("%Y%m")}'

        storage.save_star_day_data({
            'settings': {'signin_enabled': True, 'signin_time': '00:01', 'session_prepare_time': '09:30'},
            'accounts': {'a': {'observation': {}, 'history': [], 'last_run_at': None, 'message': ''}},
            'jobs': {},
            'actions': {
                old_day_key: {'submitted': True, 'confirmed': True, 'time': old_date.isoformat()},
                old_month_key: {'submitted': True, 'confirmed': True, 'time': old_date.isoformat()},
                old_unconfirmed_day_key: {'submitted': True, 'time': old_date.isoformat()},
                old_unconfirmed_month_key: {'submitted': True, 'confirmed': False, 'time': old_date.isoformat()},
                recent_day_key: {'submitted': True, 'confirmed': True, 'time': now.isoformat()},
                recent_month_key: {'submitted': True, 'confirmed': True, 'time': now.isoformat()},
            },
        })

        scheduler = StarDayScheduler(
            lambda _id: {'phone': '13800138000', 'cookie': 'UID=1'},
            lambda: [{'id': 'a', 'status': 'active', 'name': 'A'}],
            storage=storage,
            executor=_SyncQueue(),
            now=lambda: now,
        )
        self.addCleanup(scheduler.shutdown)

        persisted_actions = storage.load_star_day_data()['actions']
        self.assertNotIn(old_day_key, persisted_actions)
        self.assertNotIn(old_month_key, persisted_actions)
        self.assertIn(old_unconfirmed_day_key, persisted_actions)
        self.assertIn(old_unconfirmed_month_key, persisted_actions)
        self.assertIn(recent_day_key, persisted_actions)
        self.assertIn(recent_month_key, persisted_actions)


class SurpriseWheelConcurrencyTests(unittest.TestCase):
    def test_init_does_not_hold_global_states_lock_across_sqlite_io(self):
        scope_a = surprise_protocol.SurpriseWheel.scope_for('acc-a', UA, PAGE)
        scope_b = surprise_protocol.SurpriseWheel.scope_for('acc-b', UA, PAGE)
        entered_a = threading.Event()
        release_a = threading.Event()

        class BlockingStorage:
            def load_activity_data(self, scope):
                if scope == scope_a:
                    entered_a.set()
                    if not release_a.wait(5):
                        raise TimeoutError('Thread A was not released')
                    return {'device_token': 'tok-from-a', 'history': ['tok-from-a'], 'account_key': 'acc-a'}
                if scope == scope_b:
                    return {'device_token': 'tok-from-b', 'history': ['tok-from-b'], 'account_key': 'acc-b'}
                return None

            def save_activity_data(self, _scope, _data):
                pass

        storage = BlockingStorage()
        result_a: dict[str, object] = {}

        def init_a():
            try:
                result_a['wheel'] = surprise_protocol.SurpriseWheel(
                    'user-tok-a', UA, PAGE, storage=storage, account_key='acc-a',
                )
            except BaseException as error:  # pragma: no cover
                result_a['error'] = error

        thread_a = threading.Thread(target=init_a)
        thread_a.start()
        try:
            self.assertTrue(entered_a.wait(5), 'Thread A never reached storage.load_activity_data')

            # While Thread A is blocked inside SQLite I/O for account A, Thread B must
            # initialize SurpriseWheel for account B immediately without waiting on _states_lock.
            result_b: dict[str, object] = {}
            done_b = threading.Event()

            def init_b():
                try:
                    result_b['wheel'] = surprise_protocol.SurpriseWheel(
                        'user-tok-b', UA, PAGE, storage=storage, account_key='acc-b',
                    )
                except BaseException as error:  # pragma: no cover
                    result_b['error'] = error
                finally:
                    done_b.set()

            thread_b = threading.Thread(target=init_b)
            thread_b.start()
            self.assertTrue(done_b.wait(1.0), 'Thread B was blocked by _states_lock during Thread A SQLite I/O')
            thread_b.join(timeout=1.0)
            self.assertNotIn('error', result_b)
            self.assertEqual(result_b['wheel']._state.token, 'tok-from-b')
        finally:
            release_a.set()
            thread_a.join(timeout=5.0)

        self.assertNotIn('error', result_a)
        self.assertEqual(result_a['wheel']._state.token, 'tok-from-a')

    def test_concurrent_init_same_scope_converges_on_single_device_state(self):
        barrier = threading.Barrier(2)

        class ConcurrentStorage:
            def load_activity_data(self, _scope):
                barrier.wait(5)
                return {'device_token': 'shared-tok', 'history': ['shared-tok'], 'account_key': 'acc-same'}

            def save_activity_data(self, _scope, _data):
                pass

        storage = ConcurrentStorage()
        wheels: list[surprise_protocol.SurpriseWheel] = []
        errors: list[BaseException] = []

        def worker():
            try:
                wheels.append(
                    surprise_protocol.SurpriseWheel(
                        'user-tok-same', UA, PAGE, storage=storage, account_key='acc-same',
                    )
                )
            except BaseException as error:  # pragma: no cover
                errors.append(error)

        threads = [threading.Thread(target=worker) for _ in range(2)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=5.0)

        self.assertEqual(errors, [])
        self.assertEqual(len(wheels), 2)
        self.assertIs(wheels[0]._state, wheels[1]._state)
        self.assertEqual(wheels[0]._state.token, 'shared-tok')

    def test_init_load_error_outside_lock_is_captured_and_does_not_overwrite_storage(self):
        saved_calls = []

        class FailingStorage:
            def load_activity_data(self, _scope):
                raise LoginStorageError('corrupt db')

            def save_activity_data(self, scope, data):
                saved_calls.append((scope, data))

        wheel = surprise_protocol.SurpriseWheel(
            'user-tok-err', UA, PAGE, storage=FailingStorage(), account_key='acc-err',
        )
        self.assertIn('corrupt db', wheel.load_error)
        self.assertEqual(wheel._state.load_error, wheel.load_error)
        wheel.invalidate()
        self.assertEqual(saved_calls, [])


if __name__ == '__main__':
    unittest.main()
