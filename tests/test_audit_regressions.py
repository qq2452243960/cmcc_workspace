"""Targeted regression tests covering fixes from fix/PROJECT_AUDIT_REPORT.md and fix/REMEDIATION_PLAN.md."""
from contextlib import contextmanager
from datetime import datetime
import io
import json
import os
from pathlib import Path
import struct
import tempfile
from threading import Event, RLock
import time
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
import zipfile

from activities.checkin_common.scheduler import WebCheckinScheduler
from activities.daily_gold.scheduler import (
    DEFAULT_SETTINGS as DAILY_GOLD_SETTINGS,
    DailyGoldScheduler,
)
from activities.seven_day.plugin import Storage as SevenDayStorage
from activities.seven_day.scheduler import (
    DEFAULT_SETTINGS as SEVEN_DAY_SETTINGS,
    SevenDayScheduler,
)
import activity_packages
from activity_packages import ActivityPackages, MAX_EXPANDED, MAX_FILES, PlatformError, _extract
from app import create_app as create_workspace_app
from features.checkin.scheduler import CheckinScheduler
from features.coupons.cashier_h5 import CouponCashierError, CouponCashierH5
from features.coupons.client import CouponError
from features.monthly_coupon.client import MonthlyCouponClient
from features.net_age.service import CHANNEL as NET_AGE_CHANNEL, NetAge, NetAgeClient, Verification
from features.star_day.scheduler import StarDayScheduler
from recharge.accounts import AccountManager
from recharge.checkin import ContinuousCheckin
from recharge.cmcc import SHANGHAI
from recharge.scheduler import ClaimScheduler
from workspace.accounts.pool import UnifiedLogins, accounts_load_error
from workspace.accounts.storage import DatabaseLoginStorage, LoginStorageError
from workspace.http_transport import requests as http_requests
from workspace_test_support import PASSWORD, create_app


class AuditRegressionTests(unittest.TestCase):
    def test_s02_package_upload_requires_same_origin_header(self):
        app = create_app(enable_recharge=False)
        app.testing = True
        client = app.test_client()
        response = client.post(
            '/api/platforms/packages',
            data=b'PK\x05\x06' + b'\x00' * 18,
            content_type='application/zip',
        )
        self.assertEqual(response.status_code, 403)
        self.assertIn('请求来源', response.json['error'])

    def test_s05_rejects_lzma_zip(self):
        with tempfile.TemporaryDirectory() as tmp:
            buf = io.BytesIO()
            with zipfile.ZipFile(buf, 'w', compression=zipfile.ZIP_LZMA) as archive:
                archive.writestr('demo/manifest.json', '{}')
            with self.assertRaises(PlatformError):
                _extract(buf.getvalue(), Path(tmp))

    def test_b02_cashier_http_200_return_code_401_raises_session_expired(self):
        class FakeResponse:
            status_code = 200
            def json(self):
                return {'returnCode': '401', 'returnMsg': 'token expired'}
        http = Mock()
        http.cookies = {'JSESSIONID': 'sess'}
        http.post.return_value = FakeResponse()
        flow = SimpleNamespace(
            client=http,
            xk='xk',
            bearer='Bearer test',
            snapshot={'cookie': 'JSESSIONID=x'},
            current=lambda: None,
        )
        with self.assertRaises(CouponCashierError) as raised:
            CouponCashierH5._request(flow, '/dummy', {})
        self.assertEqual(raised.exception.code, 'CASHIER_SESSION_EXPIRED')
        self.assertEqual(raised.exception.status, 401)

    def test_b08_monthly_coupon_code_902_records_cleared_action(self):
        @contextmanager
        def fake_session(_provider, _entry):
            yield SimpleNamespace(headers={}, cookies={}), {'phone': '13900001111'}
        client = MonthlyCouponClient(
            lambda: {'phone': '13900001111', 'cookie': 'JSESSIONID=x'},
            session_provider=fake_session,
        )
        inspect_state = {
            'date': '2026-11-27', 'month': '2026-11',
            'direct_state': 'available', 'bonus_state': 'claimed',
            'punch_days': 3, 'punched_today': True,
            'tasks': [{'id': 'bill', 'done': True}, {'id': 'signin', 'done': True}, {'id': 'age', 'done': True}],
            'direct_message': '', 'bonus_message': '',
            'direct_prize': '', 'bonus_prize': '',
            'direct_receipt': None, 'bonus_receipt': None,
            'task_url': '', 'task_state': 'completed',
        }
        stocks = {'direct': 5, 'bonus': 0}
        client._inspect = Mock(return_value=(dict(inspect_state), dict(stocks)))
        client._get = Mock(return_value=({'code': 902, 'msg': '奖品已领完'}, {}))
        client.execute(before_submit=lambda _a, _p: True)
        self.assertIn(('direct', '2026-11'), client.cleared_actions)

    def test_b09_checkin_unsigned_refresh_clears_uncertain_marker(self):
        now = datetime(2026, 11, 27, 10, 0, tzinfo=SHANGHAI)
        today = '20261127'
        fake_client = Mock()
        fake_client.inspect.return_value = {
            'date': today, 'today_state': 'unsigned', 'month_days': 5,
            'message': '今日尚未签到', 'tasks': [], 'flash_products': [],
        }
        scheduler = CheckinScheduler(
            lambda _id: {'phone': '13900001111', 'cookie': 'JSESSIONID=x', 'status': 'active'},
            lambda: [{'id': 'acc-1', 'name': '测试', 'phone_masked': '139****1111', 'status': 'active'}],
            client_factory=lambda _prov: fake_client,
            now=lambda: now,
        )
        scheduler.data['daily'][f'acc-1:signin:{today}'] = {
            'date': today, 'state': 'uncertain', 'submitted': True, 'uncertain': True,
        }
        lock = scheduler.account_locks.setdefault('acc-1', RLock())
        scheduler._refresh('acc-1', lock, explicit=True)
        record = scheduler.data['daily'][f'acc-1:signin:{today}']
        self.assertFalse(record['uncertain'])
        self.assertFalse(record['submitted'])

    def test_c01_wechat_checkin_is_independent_of_shared_account_pool(self):
        app = create_app(enable_recharge=False)
        app.testing = True
        client = app.test_client()
        store = app.extensions['unified_logins']
        shared = store.remember('13900002222', 'JSESSIONID=shared-cookie', {}, 'tok', '共享号')
        add_resp = client.post('/api/checkin-wechat/accounts', json={'phone': '13800009999', 'label': '独立微信号'})
        self.assertEqual(add_resp.status_code, 200)
        wx_id = add_resp.json['id']
        self.assertTrue(wx_id.startswith('wx-'))
        # Shared logout must NOT touch WeChat standalone accounts
        logout_resp = client.post('/api/logins/logout', json={'id': shared.id})
        self.assertEqual(logout_resp.status_code, 200)
        status = client.get('/api/checkin-wechat/status').json
        self.assertTrue(any(acc['id'] == wx_id for acc in status['accounts']))

    def _open_storage(self, path: Path) -> DatabaseLoginStorage:
        storage = DatabaseLoginStorage(path)
        if hasattr(storage, 'close'):
            self.addCleanup(storage.close)
        return storage

    def test_r_c01_net_age_real_storage_no_typeerror_and_redacted(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        db_path = Path(tmp.name) / 'accounts.sqlite3'
        storage = self._open_storage(db_path)
        now = datetime(2026, 11, 27, 10, 0, tzinfo=SHANGHAI)
        snapshot = {
            'id': 'acct-rc01',
            'phone': '13800138000',
            'cookie': 'JSESSIONID=raw-app-jsid; UID=raw-app-uid',
        }
        service = NetAge(lambda _: snapshot, lambda: [snapshot], None, storage, None, now=lambda: now)

        # 1. Direct save_crypto_exchange with sensitive headers, cookie dicts, and nested jsonExtParam.
        direct_exchange = {
            'headers': {
                'Cookie': 'User-Token=direct-hdr-ut; JSESSIONID=direct-hdr-jsid',
                'Set-Cookie': 'RiskToken=direct-set-cookie-rt; HttpOnly',
                'User-Token': 'direct-header-user-token',
                'Authorization': 'Bearer direct-auth-secret',
                'coc-aurora': 'direct-aurora-secret',
                'coc-meteor': 'direct-meteor-secret',
                'JSESSIONID': 'direct-jsid-header',
                'UID': 'direct-uid-header',
                'X-Safe': 'keep-me',
            },
            'cookies': [
                {'name': 'User-Token', 'value': 'direct-cookie-ut'},
                {'name': 'RiskToken', 'value': 'direct-cookie-rt'},
                {'name': 'JSESSIONID', 'value': 'direct-cookie-jsid'},
                {'name': 'UID', 'value': 'direct-cookie-uid'},
            ],
            'verification': {
                'request_payload': {
                    'lotteryId': 'lot-1',
                    'jsonExtParam': json.dumps({
                        'smsCode': '654321',
                        'accessToken': 'direct-slider-access',
                        'riskToken': 'direct-ext-risk',
                        'phone': '13800138000',
                        'mobile': '13900139000',
                        'token': 'direct-plain-token',
                        'touchCode': NET_AGE_CHANNEL,
                    }, separators=(',', ':')),
                },
            },
        }
        service.save_crypto_exchange(
            'acct-direct',
            SimpleNamespace(last_wheel_exchange=direct_exchange, last_wheel_diagnostic={'runtime': 'python'}),
        )

        direct_persisted = self._open_storage(db_path).load_activity_data('net-age-crypto:acct-direct')
        self.assertIsInstance(direct_persisted, dict)
        self.assertFalse(direct_persisted['diagnostic_only'])
        direct_dumped = json.dumps(direct_persisted, ensure_ascii=False)
        for secret in (
            'direct-hdr-ut', 'direct-hdr-jsid', 'direct-set-cookie-rt',
            'direct-header-user-token', 'direct-auth-secret',
            'direct-aurora-secret', 'direct-meteor-secret',
            'direct-jsid-header', 'direct-uid-header',
            'direct-cookie-ut', 'direct-cookie-rt', 'direct-cookie-jsid', 'direct-cookie-uid',
            '654321', 'direct-slider-access', 'direct-ext-risk',
            '13800138000', '13900139000', 'direct-plain-token',
        ):
            self.assertNotIn(secret, direct_dumped)
        self.assertEqual(direct_persisted['exchange']['headers']['X-Safe'], 'keep-me')
        self.assertEqual(
            {c['name']: c['value'] for c in direct_persisted['exchange']['cookies']},
            {
                'User-Token': f"[redacted len={len('direct-cookie-ut')}]",
                'RiskToken': f"[redacted len={len('direct-cookie-rt')}]",
                'JSESSIONID': f"[redacted len={len('direct-cookie-jsid')}]",
                'UID': f"[redacted len={len('direct-cookie-uid')}]",
            },
        )
        direct_ext = json.loads(direct_persisted['exchange']['verification']['request_payload']['jsonExtParam'])
        self.assertEqual(direct_ext['smsCode'], '[redacted len=6]')
        self.assertEqual(direct_ext['accessToken'], f"[redacted len={len('direct-slider-access')}]")
        self.assertEqual(direct_ext['touchCode'], NET_AGE_CHANNEL)

        # 2. End-to-end probe_flow hitting finally -> save_crypto_exchange against real SQLite.
        client = NetAgeClient(lambda: snapshot, None, None, member=True)
        client.snapshot = snapshot
        client.user = {'provinceCode': '851', 'userId': 'official-user'}
        cookies = http_requests.Cookies()
        cookies.set('User-Token', 'probe-cookie-ut', domain='dev.coc.10086.cn', path='/')
        cookies.set('RiskToken', 'probe-cookie-rt', domain='dev.coc.10086.cn', path='/')
        cookies.set('JSESSIONID', 'probe-cookie-jsid', domain='dev.coc.10086.cn', path='/')
        cookies.set('UID', 'probe-cookie-uid', domain='dev.coc.10086.cn', path='/')
        session = Mock(
            headers={
                'User-Agent': 'test-agent',
                'Cookie': 'User-Token=probe-hdr-ut; JSESSIONID=probe-hdr-jsid',
                'User-Token': 'probe-hdr-user-token',
                'Authorization': 'Bearer probe-auth-secret',
            },
            cookies=cookies,
            net_age_transport_profile='member-h5-test',
            close=Mock(),
        )
        response = Mock(
            status_code=200,
            headers={'Set-Cookie': 'RiskToken=probe-set-cookie-rt; HttpOnly', 'trace-id': 'rc01-trace'},
        )
        response.json.return_value = {'code': '1000009990', 'message': '图验校验成功，短信验证码校验失败！'}
        session.post.return_value = response
        client.client = session

        def fake_wheel_request(_payload, _env, _encrypt):
            client.last_wheel_exchange['device'] = {
                'request': {'cocEnContent': 'cipher-device'},
                'headers': {'coc-aurora': 'probe-dev-aurora', 'Cookie': 'JSESSIONID=probe-dev-jsid'},
                'response': {'code': '0', 'token': 'probe-dev-token', 'phone': '13800138000'},
            }
            client.last_wheel_diagnostic = {'runtime': 'python', 'body_length': 16}
            return {'cocEnContent': 'cipher-claim'}, {
                'coc-aurora': 'probe-claim-aurora',
                'coc-meteor': 'probe-claim-meteor',
            }

        rows = client.benefits(5, None, False, [], [])
        offer = next(item for item in rows['member']['offers'] if item['id'] == 'bilibili')
        operation = Verification(
            id='op-rc01', client=client, group='member', offer=offer, period='2026-11',
            deadline=time.monotonic() + 300, needs_slider=True,
            access_token='probe-slider-secret', probe=True,
        )
        with patch.object(client, 'prepare_wheel'), patch.object(client, 'wheel_request', side_effect=fake_wheel_request):
            result = service.probe_flow('acct-rc01', operation)

        self.assertTrue(result['diagnostic_only'])
        self.assertTrue(result['passed'])
        self.assertFalse(result['confirmed'])

        probe_persisted = self._open_storage(db_path).load_activity_data('net-age-crypto:acct-rc01')
        self.assertIsInstance(probe_persisted, dict)
        self.assertTrue(probe_persisted['diagnostic_only'])
        probe_dumped = json.dumps(probe_persisted, ensure_ascii=False)
        for secret in (
            'probe-cookie-ut', 'probe-cookie-rt', 'probe-cookie-jsid', 'probe-cookie-uid',
            'probe-hdr-ut', 'probe-hdr-jsid', 'probe-hdr-user-token', 'probe-auth-secret',
            'probe-set-cookie-rt', 'probe-dev-aurora', 'probe-dev-jsid', 'probe-dev-token',
            'probe-claim-aurora', 'probe-claim-meteor', 'probe-slider-secret',
            '123456', '13800138000',
        ):
            self.assertNotIn(secret, probe_dumped)
        probe_ext = json.loads(probe_persisted['exchange']['verification']['request_payload']['jsonExtParam'])
        self.assertEqual(probe_ext['smsCode'], '[redacted len=6]')
        self.assertEqual(probe_ext['accessToken'], f"[redacted len={len('probe-slider-secret')}]")

    def test_r_c02_full_app_shutdown_and_continuous_checkin(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)

        # Standalone ContinuousCheckin with Event must not shadow .shutdown().
        stop_event = Event()
        standalone = ContinuousCheckin(lambda: [], lambda _item: None, shutdown=stop_event)
        self.assertTrue(callable(standalone.shutdown))
        self.assertIs(standalone._shutdown_event, stop_event)
        standalone.shutdown()
        self.assertTrue(standalone.pool._shutdown)

        app = create_app(
            enable_recharge=True,
            database_path=root / 'accounts.sqlite3',
            recharge_data_dir=root / 'recharge',
        )
        storage = app.extensions['unified_logins'].storage
        if storage is not None and hasattr(storage, 'close'):
            self.addCleanup(storage.close)

        # Prevent background startup threads from attempting outbound network calls,
        # while verifying update_checker's _check_thread is cleanly joined on shutdown.
        update_check_started = Event()

        def fake_update_fetcher(_etag):
            update_check_started.set()
            return False, ''

        app.extensions['update_checker'].fetcher = fake_update_fetcher
        for entry in app.extensions['platform_manager'].platforms.values():
            controller = entry.get('controller')
            if controller is not None and hasattr(controller, 'scheduler') and hasattr(controller.scheduler, 'config_loader'):
                controller.scheduler.config_loader = lambda: {}

        recharge_scheduler = app.extensions['recharge_app'].extensions['scheduler']
        continuous_checkin = app.extensions['recharge_app'].extensions['continuous_checkin']
        self.assertIs(recharge_scheduler.daily, continuous_checkin)
        self.assertTrue(callable(continuous_checkin.shutdown))

        star_scheduler = app.extensions['star_day_scheduler']
        cached_session = Mock()
        pending_sms_session = Mock()
        star_scheduler.sessions.clients['acct-1'] = ({'phone': '13800000001'}, cached_session)
        star_scheduler.sms.pending['acct-1'] = {
            'client': pending_sms_session, 'phone': '13800000001', 'sent_at': 0, 'sent': True,
        }

        try:
            app.extensions['update_checker'].start()
            self.assertTrue(update_check_started.wait(timeout=2))
            app.extensions['session_maintenance'].start()
            app.extensions['lingxi_scheduler'].start()
            app.extensions['checkin_scheduler'].start()
            app.extensions['monthly_coupon_scheduler'].start()
            star_scheduler.start()
            app.extensions['net_age_surprise_scheduler'].start()
            app.extensions['platform_manager'].start()
            recharge_scheduler.start()
        finally:
            app.extensions['update_checker'].shutdown()
            app.extensions['session_maintenance'].stop()
            app.extensions['lingxi_scheduler'].shutdown()
            app.extensions['checkin_scheduler'].shutdown()
            app.extensions['monthly_coupon_scheduler'].shutdown()
            star_scheduler.shutdown()
            app.extensions['net_age_surprise_scheduler'].shutdown()
            app.extensions['platform_manager'].shutdown()
            recharge_scheduler.stop()
            if app.extensions.get('regular_executor') is not None:
                app.extensions['regular_executor'].shutdown(wait=False, cancel_futures=True)

        self.assertTrue(recharge_scheduler.shutdown_event.is_set())
        self.assertTrue(continuous_checkin.pool._shutdown)
        self.assertTrue(app.extensions['checkin_scheduler'].executor._shutdown)
        self.assertTrue(app.extensions['checkin_beans'].executor._shutdown)
        self.assertTrue(app.extensions['monthly_coupon_scheduler'].executor._shutdown)
        self.assertTrue(star_scheduler.executor._shutdown)
        cached_session.close.assert_called_once()
        pending_sms_session.close.assert_called_once()
        self.assertEqual(star_scheduler.sessions.clients, {})
        self.assertEqual(star_scheduler.sms.pending, {})
        self.assertTrue(app.extensions['platform_manager'].quit.is_set())
        self.assertTrue(app.extensions['lingxi_scheduler'].shutdown_event.is_set())
        self.assertTrue(app.extensions['net_age_surprise_scheduler'].quit.is_set())
        checker = app.extensions['update_checker']
        self.assertTrue(checker.quit.is_set())
        self.assertIsNotNone(checker.thread)
        self.assertFalse(checker.thread.is_alive())
        if checker._check_thread is not None:
            self.assertFalse(checker._check_thread.is_alive())
        self.assertTrue(app.extensions['session_maintenance'].stopping.is_set())

    def test_r_c04_docker_spoofed_host_rejected_on_all_plugin_management_routes(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        db_path = Path(tmp.name) / 'accounts.sqlite3'
        app = create_workspace_app(enable_recharge=False, database_path=db_path)
        app.testing = True
        app.extensions['access_security'].set_password(PASSWORD, PASSWORD)
        storage = app.extensions['unified_logins'].storage
        if storage is not None and hasattr(storage, 'close'):
            self.addCleanup(storage.close)
        self.addCleanup(app.extensions['platform_manager'].shutdown)
        self.addCleanup(app.extensions['checkin_scheduler'].shutdown)
        self.addCleanup(app.extensions['monthly_coupon_scheduler'].shutdown)
        self.addCleanup(app.extensions['star_day_scheduler'].shutdown)
        self.addCleanup(app.extensions['net_age_surprise_scheduler'].shutdown)
        self.addCleanup(app.extensions['lingxi_scheduler'].shutdown)

        self.assertIsNotNone(app.extensions['platform_manager'].packages)

        # Build a valid minimal ZIP payload so rejections are guaranteed to hit the 403 management gate.
        zip_buf = io.BytesIO()
        with zipfile.ZipFile(zip_buf, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
            archive.writestr('demo/manifest.json', json.dumps({
                'format_version': 1, 'id': 'spoof-demo', 'version': '1.0.0',
                'title': '伪造测试包', 'module': 'activities.demo.plugin',
                'home': '/spoof-demo', 'temporary': True,
            }))
            archive.writestr('demo/__init__.py', '')
            archive.writestr('demo/plugin.py', 'def register(app, credentials, accounts, storage): pass\n')
        archive_bytes = zip_buf.getvalue()

        spoofed_headers = {'Host': '127.0.0.1:5500', 'Origin': 'http://127.0.0.1:5500'}
        docker_client = app.test_client()
        docker_csrf = docker_client.get(
            '/api/csrf',
            headers=spoofed_headers,
            base_url='http://127.0.0.1:5500',
            environ_overrides={'REMOTE_ADDR': '172.17.0.1'},
        ).json['csrf_token']
        docker_headers = {**spoofed_headers, 'X-CSRF-Token': docker_csrf}
        with patch.dict(os.environ, {'LINGXI_DOCKER': '1'}):
            login_resp = docker_client.post(
                '/api/access/login',
                json={'password': PASSWORD},
                headers=docker_headers,
                base_url='http://127.0.0.1:5500',
                environ_overrides={'REMOTE_ADDR': '172.17.0.1'},
            )
            self.assertEqual(login_resp.status_code, 200)
            status_resp = docker_client.get(
                '/api/access/status',
                headers=spoofed_headers,
                base_url='http://127.0.0.1:5500',
                environ_overrides={'REMOTE_ADDR': '172.17.0.1'},
            )
            self.assertTrue(status_resp.json['authenticated'])
            self.assertFalse(status_resp.json['local'])

            for peer in ('172.17.0.1', '::ffff:172.17.0.1'):
                remote = dict(base_url='http://127.0.0.1:5500', environ_overrides={'REMOTE_ADDR': peer})
                with self.subTest(remote_addr=peer):
                    upload_resp = docker_client.post(
                        '/api/platforms/packages',
                        data=archive_bytes,
                        content_type='application/zip',
                        headers=docker_headers,
                        **remote,
                    )
                    self.assertEqual(upload_resp.status_code, 403)
                    self.assertIn('本机工具台', upload_resp.json['error'])

                    export_resp = docker_client.get(
                        '/api/platforms/daily-gold/package',
                        headers=spoofed_headers,
                        **remote,
                    )
                    self.assertEqual(export_resp.status_code, 403)
                    self.assertIn('本机工具台', export_resp.json['error'])

                    delete_resp = docker_client.post(
                        '/api/platforms/daily-gold/delete',
                        json={'confirmation': 'daily-gold'},
                        headers=docker_headers,
                        **remote,
                    )
                    self.assertEqual(delete_resp.status_code, 403)
                    self.assertIn('本机工具台', delete_resp.json['error'])

        # Genuine loopback management remains operational and daily-gold was not deleted.
        local_client = app.test_client()
        local_req = dict(base_url='http://127.0.0.1:5500', environ_overrides={'REMOTE_ADDR': '127.0.0.1'})
        local_csrf = local_client.get('/api/csrf', headers=spoofed_headers, **local_req).json['csrf_token']
        self.assertEqual(
            local_client.post('/api/access/login', json={'password': PASSWORD},
                              headers={**spoofed_headers, 'X-CSRF-Token': local_csrf}, **local_req).status_code,
            200,
        )
        with local_client.get('/api/platforms/daily-gold/package', headers=spoofed_headers, **local_req) as ok_export:
            self.assertEqual(ok_export.status_code, 200)
        rows = {row['id']: row for row in app.extensions['platform_manager'].public()}
        self.assertEqual(rows['daily-gold']['state'], 'running')

    def test_r_c05_all_schedulers_preserve_persisted_data_on_load_error(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        db_path = root / 'accounts.sqlite3'
        storage = self._open_storage(db_path)
        now = datetime(2026, 11, 27, 10, 0, tzinfo=SHANGHAI)
        login_id = 'a' * 32

        unified = UnifiedLogins()
        unified.load_error = '加密账号内容无效'
        self.assertEqual(unified.public(), [])

        class _AccountsView:
            def __init__(self, provider):
                self._provider = provider

            @property
            def load_error(self):
                return unified.load_error

            def __call__(self):
                return self._provider()

        accounts_view = _AccountsView(unified.public)
        self.assertEqual(accounts_load_error(accounts_view), '加密账号内容无效')
        self.assertEqual(accounts_load_error(unified.public), '加密账号内容无效')

        no_network_config = Mock(side_effect=AssertionError('must not invoke network config_loader on load_error'))

        # 1. StarDayScheduler
        star_data = {
            'settings': {'signin_enabled': True, 'signin_time': '00:01', 'session_prepare_time': '09:30'},
            'accounts': {
                login_id: {
                    'observation': {'date': '20261127', 'today_state': 'signed'},
                    'history': [{'time': now.isoformat(), 'message': '已签到'}],
                    'last_run_at': now.isoformat(), 'message': '今日已签到', 'attempt_revision': 1,
                },
            },
            'actions': {
                f'{login_id}:signin:20261127': {'submitted': True, 'confirmed': True, 'time': now.isoformat()},
                f'{login_id}:benefit:202611': {'submitted': True, 'confirmed': True, 'time': now.isoformat()},
            },
            'jobs': {
                'job-rc05': {
                    'id': 'job-rc05', 'product_id': 'prod-1', 'phase': 1, 'product_name': '月度权益',
                    'at': datetime(2026, 11, 28, 10, 0, tzinfo=SHANGHAI).isoformat(),
                    'enabled': True, 'state': 'waiting', 'immediate': False, 'daily': True,
                    'round_date': None, 'login_ids': [login_id],
                    'burst_count': 1, 'burst_interval': 0, 'burst_workers': 1, 'offsets_ms': [0],
                    'results': {login_id: {'state': 'ready', 'message': '等待开抢'}},
                },
            },
        }
        storage.save_star_day_data(star_data)
        star = StarDayScheduler(lambda _: {}, accounts_view, storage=storage, now=lambda: now)
        self.addCleanup(star.shutdown)
        for _ in range(3):
            star.tick()
        star_reloaded = self._open_storage(db_path).load_star_day_data()
        for source in (star.data, star_reloaded):
            self.assertEqual(source['accounts'], star_data['accounts'])
            self.assertEqual(source['actions'], star_data['actions'])
            self.assertIn('job-rc05', source['jobs'])
            self.assertEqual(source['jobs']['job-rc05']['login_ids'], [login_id])
            self.assertEqual(source['jobs']['job-rc05']['results'], star_data['jobs']['job-rc05']['results'])

        # 2. DailyGoldScheduler
        gold_data = {
            'settings': dict(DAILY_GOLD_SETTINGS),
            'campaign': {'start_at': '2026-11-01T00:00:00+08:00', 'end_at': '2026-12-31T23:59:59+08:00', 'title': '天天转金喜'},
            'observations': {login_id: {'date': '2026-11-27', 'signed': True}},
            'attempts': {login_id: {'2026-11-27': {'state': 'signed', 'count': 1, 'submitted': True}}},
            'records': {login_id: [{'at': now.isoformat(), 'state': 'signed', 'message': '已签到'}]},
            'config_check_after': None,
        }
        storage.save_activity_data('daily-gold', gold_data)
        gold = DailyGoldScheduler(
            lambda _: {}, accounts_view, storage=storage, config_loader=no_network_config, now=lambda: now,
        )
        self.addCleanup(gold.shutdown)
        for _ in range(3):
            gold.tick()
        gold_reloaded = self._open_storage(db_path).load_activity_data('daily-gold')
        for source in (gold.data, gold_reloaded):
            self.assertEqual(source['observations'], gold_data['observations'])
            self.assertEqual(source['attempts'], gold_data['attempts'])
            self.assertEqual(source['records'], gold_data['records'])

        # 3. SevenDayScheduler
        seven_storage = SevenDayStorage(storage)
        seven_data = {
            'settings': dict(SEVEN_DAY_SETTINGS),
            'campaign': {'start_at': '2026-11-01T00:00:00+08:00', 'end_at': '2026-12-31T23:59:59+08:00', 'title': '七日打卡'},
            'observations': {login_id: {'date': '2026-11-27', 'checked_today': True, 'chances': 0}},
            'records': {login_id: {'2026-11-27': {'signin': {'confirmed': True, 'message': '已打卡'}}}},
            'attempts': {login_id: {'2026-11-27': {'state': 'success', 'failed_attempts': 0}}},
        }
        seven_storage.save_seven_day_data(seven_data)
        seven = SevenDayScheduler(
            lambda _: {}, accounts_view, storage=seven_storage, config_loader=no_network_config, now=lambda: now,
        )
        self.addCleanup(seven.shutdown)
        for _ in range(3):
            seven.tick()
        seven_reloaded = SevenDayStorage(self._open_storage(db_path)).load_seven_day_data()
        for source in (seven.data, seven_reloaded):
            self.assertEqual(source['observations'], seven_data['observations'])
            self.assertEqual(source['records'], seven_data['records'])
            self.assertEqual(source['attempts'], seven_data['attempts'])
        no_network_config.assert_not_called()

        # 4. ClaimScheduler (persisted recharge/accounts.json + schedules.json)
        manager = AccountManager(storage=root / 'accounts.json', database=storage)
        acct = manager.get()
        acct.pool_login_id = login_id
        manager.save()
        schedules_path = root / 'schedules.json'
        seed_scheduler = ClaimScheduler(manager, storage=schedules_path, now=lambda: now)
        expected_job = {
            'account_id': acct.id, 'managed': True, 'enabled': True, 'state': 'waiting',
            'run_at': now.isoformat(), 'next_run_at': now.isoformat(),
            'weekly': True, 'immediate': False,
            'interval_min': 0.2, 'interval_max': 1.0, 'max_attempts': 20,
            'attempts': 0, 'submissions': 0, 'history': [], 'result': None, 'message': '等待周三自动领取',
        }
        seed_scheduler.jobs[acct.id] = dict(expected_job)
        seed_scheduler._save()

        claim = ClaimScheduler(manager, storage=schedules_path, now=lambda: now)
        self.addCleanup(claim.stop)
        claim.configure_automatic(accounts_view, lambda _item: acct)
        for _ in range(3):
            claim._sync_automatic()
            claim.tick()
        self.assertEqual(claim.jobs[acct.id], expected_job)
        disk_jobs = {item['account_id']: item for item in json.loads(schedules_path.read_text('utf-8'))['jobs']}
        self.assertEqual(disk_jobs[acct.id], expected_job)

        # 5. ContinuousCheckin
        wed_data = {
            'settings': {'enabled': True, 'time': '00:01'},
            'records': {login_id: {'date': '2026-11-27', 'today_signed': True, 'streak': 3}},
        }
        storage.save_activity_data('wed-checkin', wed_data)
        wed = ContinuousCheckin(accounts_view, lambda _item: acct, storage=storage, now=lambda: now)
        self.addCleanup(wed.shutdown)
        for _ in range(3):
            snap = wed.snapshots()
            wed.tick()
            self.assertEqual(snap['records'], wed_data['records'])
        wed_reloaded = self._open_storage(db_path).load_activity_data('wed-checkin')
        self.assertEqual(wed_reloaded['records'], wed_data['records'])

        # 6. CheckinScheduler (using bound method unified.public directly)
        checkin_data = {
            'tasks': {
                'task-1': {
                    'id': 'task-1', 'login_id': login_id, 'kind': 'signin', 'enabled': True,
                    'state': 'waiting', 'clock': '08:00', 'product_id': '',
                    'next_run_at': now.isoformat(), 'last_run_at': None, 'message': '等待执行', 'history': [],
                },
            },
            'observations': {login_id: {'date': '20261127', 'today_state': 'signed'}},
            'daily': {
                f'{login_id}:signin:20261127': {
                    'time': now.isoformat(), 'state': 'signed', 'submitted': True, 'message': '已签到',
                },
            },
            'settings': {'burst_workers': 4},
        }
        storage.save_checkin_data(checkin_data)
        checkin = CheckinScheduler(lambda _: {}, unified.public, storage=storage, now=lambda: now)
        self.addCleanup(checkin.shutdown)
        for _ in range(3):
            checkin.tick()
        checkin_reloaded = self._open_storage(db_path).load_checkin_data()
        for source in (checkin.data, checkin_reloaded):
            self.assertEqual(source['tasks'], checkin_data['tasks'])
            self.assertEqual(source['observations'], checkin_data['observations'])
            self.assertEqual(source['daily'], checkin_data['daily'])

        # 7. WebCheckinScheduler (using bound method unified.public directly)
        web_data = {
            'settings': {'enabled': True, 'time': '08:00'},
            'observations': {login_id: {'today_signed': True, 'sign_date': '2026-11-27'}},
            'records': {login_id: [{'kind': 'signin', 'state': 'signed', 'message': '已签到', 'at': now.isoformat()}]},
            'attempts': {login_id: {'2026-11-27': {'state': 'signed', 'submitted': True}}},
        }
        storage.save_activity_data('web-checkin', web_data)
        web = WebCheckinScheduler(lambda _: {}, unified.public, storage=storage, now=lambda: now)
        self.addCleanup(web.shutdown)
        for _ in range(3):
            web.tick()
        web_reloaded = self._open_storage(db_path).load_activity_data('web-checkin')
        for source in (web.data, web_reloaded):
            self.assertEqual(source['observations'], web_data['observations'])
            self.assertEqual(source['records'], web_data['records'])
            self.assertEqual(source['attempts'], web_data['attempts'])

    def test_r_m15_streaming_zip_bomb_aborts_and_leaves_zero_junk(self):
        # 1. High-ratio DEFLATE ZIP bomb (> MAX_EXPANDED = 48 MiB) compresses to ~50 KiB.
        bomb_raw = b'\x00' * (MAX_EXPANDED + 1024 * 1024)
        bomb_buf = io.BytesIO()
        with zipfile.ZipFile(bomb_buf, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
            archive.writestr('bomb/payload.txt', bomb_raw)
        bomb_bytes = bomb_buf.getvalue()
        self.assertLess(len(bomb_bytes), 256 * 1024)

        with self.subTest(case='high_ratio_deflate_bomb'):
            with tempfile.TemporaryDirectory() as tmp:
                stage = Path(tmp) / 'stage'
                stage.mkdir()
                with self.assertRaises(PlatformError) as raised:
                    _extract(bomb_bytes, stage)
                self.assertIn('48 MB', str(raised.exception))
                self.assertEqual(list(stage.iterdir()), [])

                install_root = Path(tmp) / 'installed'
                with self.assertRaises(PlatformError):
                    ActivityPackages(install_root).install(bomb_bytes, lambda _m: None)
                self.assertEqual(list(install_root.iterdir()), [])

        # 2. Forged-header DEFLATE ZIP bomb (central/local file_size spoofed to 16 bytes).
        forged_data = bytearray(bomb_bytes)
        lfh_offset = forged_data.index(b'PK\x03\x04')
        cdh_offset = forged_data.index(b'PK\x01\x02')
        struct.pack_into('<I', forged_data, lfh_offset + 22, 16)
        struct.pack_into('<I', forged_data, cdh_offset + 24, 16)
        forged_bytes = bytes(forged_data)
        with zipfile.ZipFile(io.BytesIO(forged_bytes)) as check_zip:
            self.assertEqual(check_zip.infolist()[0].file_size, 16)

        with self.subTest(case='forged_header_deflate_bomb'):
            with tempfile.TemporaryDirectory() as tmp:
                stage = Path(tmp) / 'stage'
                stage.mkdir()
                with self.assertRaises(PlatformError):
                    _extract(forged_bytes, stage)
                written_bytes = sum(p.stat().st_size for p in stage.rglob('*') if p.is_file())
                self.assertEqual(written_bytes, 0)

                install_root = Path(tmp) / 'installed'
                with self.assertRaises(PlatformError):
                    ActivityPackages(install_root).install(forged_bytes, lambda _m: None)
                self.assertEqual(list(install_root.iterdir()), [])

        # 3. Mid-stream chunk-by-chunk abort at `expanded > MAX_EXPANDED` with zero leftover junk in install root.
        stream_raw = b'A' * (256 * 1024)
        stream_buf = io.BytesIO()
        with zipfile.ZipFile(stream_buf, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
            archive.writestr('bomb/payload.txt', stream_raw)
        stream_bytes = bytearray(stream_buf.getvalue())
        stream_lfh = stream_bytes.index(b'PK\x03\x04')
        stream_cdh = stream_bytes.index(b'PK\x01\x02')
        struct.pack_into('<I', stream_bytes, stream_lfh + 22, 16)
        struct.pack_into('<I', stream_bytes, stream_cdh + 24, 16)
        stream_forged = bytes(stream_bytes)

        orig_zip_open = zipfile.ZipFile.open

        def uncapped_deflate_open(zf_self, name, mode='r', pwd=None, *, force_zip64=False):
            handle = orig_zip_open(zf_self, name, mode=mode, pwd=pwd, force_zip64=force_zip64)
            handle._left = len(stream_raw)
            return handle

        with self.subTest(case='mid_stream_byte_limit_abort'):
            limit_bytes = 128 * 1024
            with patch.object(activity_packages, 'MAX_EXPANDED', limit_bytes), \
                 patch.object(zipfile.ZipFile, 'open', uncapped_deflate_open):
                with tempfile.TemporaryDirectory() as tmp:
                    stage = Path(tmp) / 'stage'
                    stage.mkdir()
                    with self.assertRaises(PlatformError) as raised:
                        _extract(stream_forged, stage)
                    self.assertIn('48 MB', str(raised.exception))
                    written = sum(p.stat().st_size for p in stage.rglob('*') if p.is_file())
                    self.assertLessEqual(written, limit_bytes)
                    self.assertLess(written, len(stream_raw))

                    install_root = Path(tmp) / 'installed'
                    with self.assertRaises(PlatformError):
                        ActivityPackages(install_root).install(stream_forged, lambda _m: None)
                    self.assertEqual(list(install_root.iterdir()), [])

        # 4. File-count bomb (MAX_FILES + 1 = 513 entries).
        count_buf = io.BytesIO()
        with zipfile.ZipFile(count_buf, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
            for idx in range(MAX_FILES + 1):
                archive.writestr(f'bomb/f{idx:04d}.txt', 'x')
        count_bytes = count_buf.getvalue()

        with self.subTest(case='file_count_bomb'):
            with tempfile.TemporaryDirectory() as tmp:
                stage = Path(tmp) / 'stage'
                stage.mkdir()
                with self.assertRaises(PlatformError) as raised:
                    _extract(count_bytes, stage)
                self.assertIn('512', str(raised.exception))
                self.assertEqual(list(stage.iterdir()), [])

                install_root = Path(tmp) / 'installed'
                with self.assertRaises(PlatformError):
                    ActivityPackages(install_root).install(count_bytes, lambda _m: None)
                self.assertEqual(list(install_root.iterdir()), [])

    def test_r_m15_round2_smoke_rc01_to_rc05_intact_on_real_sqlite(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        db_path = root / 'accounts.sqlite3'

        app = create_workspace_app(
            enable_recharge=True,
            database_path=db_path,
            recharge_data_dir=root / 'recharge',
        )
        app.testing = True
        app.extensions['access_security'].set_password(PASSWORD, PASSWORD)
        storage = app.extensions['unified_logins'].storage
        self.assertIsInstance(storage, DatabaseLoginStorage)
        self.addCleanup(storage.close)

        # Keep all background hooks offline.
        update_check_done = Event()

        def offline_fetcher(_etag):
            update_check_done.set()
            return False, ''

        app.extensions['update_checker'].fetcher = offline_fetcher
        for entry in app.extensions['platform_manager'].platforms.values():
            controller = entry.get('controller')
            if controller is not None and hasattr(controller, 'scheduler') and hasattr(controller.scheduler, 'config_loader'):
                controller.scheduler.config_loader = lambda: {}

        unified = app.extensions['unified_logins']
        saved = unified.remember('13800138088', 'JSESSIONID=mock-smoke-cookie', {}, 'mock-smoke-token', '冒烟账号')

        # R-C01: NetAge save_crypto_exchange works against real SQLite with full secret redaction.
        app.extensions['net_age'].save_crypto_exchange(
            saved.id,
            SimpleNamespace(
                last_wheel_exchange={
                    'headers': {
                        'User-Token': 'smoke-user-token-secret',
                        'coc-aurora': 'smoke-aurora-secret',
                        'X-Safe': 'ok',
                    },
                    'verification': {
                        'request_payload': {
                            'jsonExtParam': json.dumps({
                                'smsCode': '246810',
                                'accessToken': 'smoke-slider-secret',
                                'phone': '13800138088',
                            }),
                        },
                    },
                },
                last_wheel_diagnostic={'runtime': 'python'},
            ),
        )
        reloaded_net_age = self._open_storage(db_path).load_activity_data(f'net-age-crypto:{saved.id}')
        self.assertIsInstance(reloaded_net_age, dict)
        dumped_net_age = json.dumps(reloaded_net_age, ensure_ascii=False)
        for secret in ('smoke-user-token-secret', 'smoke-aurora-secret', '246810', 'smoke-slider-secret', '13800138088'):
            self.assertNotIn(secret, dumped_net_age)
        self.assertEqual(reloaded_net_age['exchange']['headers']['X-Safe'], 'ok')

        # R-C03 (backend contract): 401 APP_SESSION_EXPIRED marks account and returns account payload cleanly once.
        local_headers = {'Host': '127.0.0.1:5500', 'Origin': 'http://127.0.0.1:5500'}
        local_req = dict(base_url='http://127.0.0.1:5500', environ_overrides={'REMOTE_ADDR': '127.0.0.1'})
        local_client = app.test_client()
        local_csrf = local_client.get('/api/csrf', headers=local_headers, **local_req).json['csrf_token']
        self.assertEqual(
            local_client.post(
                '/api/access/login',
                json={'password': PASSWORD},
                headers={**local_headers, 'X-CSRF-Token': local_csrf},
                **local_req,
            ).status_code,
            200,
        )
        expired_err = CouponError('APP 登录已失效，请重新登录。', 'APP_SESSION_EXPIRED', 401)
        expired_err.credential_revision = saved.credential_revision
        with patch.object(app.extensions['coupon_uses'], 'prepare', side_effect=expired_err) as prepare_mock:
            prep_resp = local_client.post(
                '/api/coupons/use/prepare',
                json={'login_id': saved.id, 'coupon_id': 'c' * 24},
                headers={**local_headers, 'X-CSRF-Token': local_csrf},
                **local_req,
            )
        self.assertEqual(prep_resp.status_code, 401)
        self.assertEqual(prep_resp.json['code'], 'APP_SESSION_EXPIRED')
        self.assertEqual(prep_resp.json['account']['id'], saved.id)
        self.assertEqual(prep_resp.json['account']['status'], 'login_required')
        prepare_mock.assert_called_once()

        # R-C04: Docker spoofed Host/Origin from 172.17.0.1 still blocked 403 on plugin management routes.
        docker_client = app.test_client()
        docker_req = dict(base_url='http://127.0.0.1:5500', environ_overrides={'REMOTE_ADDR': '172.17.0.1'})
        docker_csrf = docker_client.get('/api/csrf', headers=local_headers, **docker_req).json['csrf_token']
        docker_headers = {**local_headers, 'X-CSRF-Token': docker_csrf}
        with patch.dict(os.environ, {'LINGXI_DOCKER': '1'}):
            self.assertEqual(
                docker_client.post('/api/access/login', json={'password': PASSWORD}, headers=docker_headers, **docker_req).status_code,
                200,
            )
            upload_403 = docker_client.post(
                '/api/platforms/packages',
                data=b'PK\x05\x06' + b'\x00' * 18,
                content_type='application/zip',
                headers=docker_headers,
                **docker_req,
            )
            export_403 = docker_client.get('/api/platforms/daily-gold/package', headers=local_headers, **docker_req)
            delete_403 = docker_client.post(
                '/api/platforms/daily-gold/delete',
                json={'confirmation': 'daily-gold'},
                headers=docker_headers,
                **docker_req,
            )
        for resp in (upload_403, export_403, delete_403):
            self.assertEqual(resp.status_code, 403)
            self.assertIn('本机工具台', resp.json['error'])

        # R-C05 (+ R-M21): load_error preserves persisted scheduler records and fails closed on writes (503).
        now = datetime(2026, 11, 27, 10, 0, tzinfo=SHANGHAI)
        star_scheduler = app.extensions['star_day_scheduler']
        star_scheduler.data['actions'][f'{saved.id}:signin:20261127'] = {
            'submitted': True, 'confirmed': True, 'time': now.isoformat(),
        }
        storage.save_star_day_data(star_scheduler.data)
        checkin_scheduler = app.extensions['checkin_scheduler']
        checkin_scheduler.data['daily'][f'{saved.id}:signin:20261127'] = {
            'time': now.isoformat(), 'state': 'signed', 'submitted': True, 'message': '已签到',
        }
        storage.save_checkin_data(checkin_scheduler.data)
        continuous_checkin = app.extensions['recharge_app'].extensions['continuous_checkin']
        continuous_checkin.data['records'][saved.id] = {
            'date': '2026-11-27', 'today_signed': True, 'streak': 2,
        }
        storage.save_activity_data('wed-checkin', continuous_checkin.data)

        unified.load_error = '主账号库解密失败'
        star_scheduler.tick()
        checkin_scheduler.tick()
        continuous_checkin.tick()
        app.extensions['recharge_app'].extensions['scheduler'].tick()

        recheck_db = self._open_storage(db_path)
        self.assertIn(f'{saved.id}:signin:20261127', recheck_db.load_star_day_data()['actions'])
        self.assertIn(f'{saved.id}:signin:20261127', recheck_db.load_checkin_data()['daily'])
        self.assertIn(saved.id, recheck_db.load_activity_data('wed-checkin')['records'])
        with self.assertRaises(LoginStorageError):
            unified.remember('13900139099', 'JSESSIONID=blocked', {}, 'tok', '阻断号')
        rename_503 = local_client.post(
            '/api/logins/rename',
            json={'id': saved.id, 'name': '不应落盘'},
            headers={**local_headers, 'X-CSRF-Token': local_csrf},
            **local_req,
        )
        self.assertEqual(rename_503.status_code, 503)

        # R-C02: Full app background lifecycle start & shutdown completes cleanly with zero leaked update threads.
        recharge_scheduler = app.extensions['recharge_app'].extensions['scheduler']
        self.assertTrue(callable(continuous_checkin.shutdown))
        try:
            app.extensions['update_checker'].start()
            self.assertTrue(update_check_done.wait(timeout=2))
            app.extensions['session_maintenance'].start()
            app.extensions['lingxi_scheduler'].start()
            checkin_scheduler.start()
            app.extensions['monthly_coupon_scheduler'].start()
            star_scheduler.start()
            app.extensions['net_age_surprise_scheduler'].start()
            app.extensions['platform_manager'].start()
            recharge_scheduler.start()
        finally:
            app.extensions['update_checker'].shutdown()
            app.extensions['session_maintenance'].stop()
            app.extensions['lingxi_scheduler'].shutdown()
            checkin_scheduler.shutdown()
            app.extensions['monthly_coupon_scheduler'].shutdown()
            star_scheduler.shutdown()
            app.extensions['net_age_surprise_scheduler'].shutdown()
            app.extensions['platform_manager'].shutdown()
            recharge_scheduler.stop()
            if app.extensions.get('regular_executor') is not None:
                app.extensions['regular_executor'].shutdown(wait=False, cancel_futures=True)

        checker = app.extensions['update_checker']
        self.assertTrue(checker.quit.is_set())
        self.assertFalse(checker.thread.is_alive())
        if checker._check_thread is not None:
            self.assertFalse(checker._check_thread.is_alive())
        self.assertTrue(continuous_checkin.pool._shutdown)
        self.assertTrue(checkin_scheduler.executor._shutdown)
        self.assertTrue(app.extensions['checkin_beans'].executor._shutdown)
        self.assertTrue(star_scheduler.executor._shutdown)
        self.assertTrue(recharge_scheduler.shutdown_event.is_set())


if __name__ == '__main__':
    unittest.main()
