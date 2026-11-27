"""Regression tests for R-H13: storage error convergence, startup resilience, and AccessSecurity fail-closed."""
from __future__ import annotations

from contextlib import closing
from pathlib import Path
import sqlite3
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from app import create_app
from activities import net_age_surprise_protocol as surprise_protocol
from activities.seven_day.plugin import Storage as SevenDayStorage
from activities.sunday_drama.scheduler import DramaScheduler
from activities.wechat_checkin.plugin import ACCOUNTS_KEY as WECHAT_ACCOUNTS_KEY, Controller as WechatController
from features.checkin.partner_logins import PROFILE_KEY as PARTNER_PROFILE_KEY, PartnerLogins
from features.coupons.native_device import NativeRechargeDevices, SCOPE as NATIVE_DEVICE_SCOPE
from features.coupons.notices import CouponNotices, SCOPE as NOTICES_SCOPE
from features.coupons.recharge_device import RechargeDevices, SCOPE as RECHARGE_DEVICE_SCOPE
from features.coupons.reminders import CouponReminders, SCOPE as REMINDERS_SCOPE
from features.coupons.use import CouponUseManager
from features.member_benefits.service import (
    CAMPUS_CLAIMS,
    DISCOUNT_CLAIMS,
    MEMBER_AVAILABILITY,
    MemberBenefits,
    STARBUCKS_CLAIMS,
    SUIXIN_CLAIMS,
)
from features.mobile_rights import MobileRightsManager
from features.net_age.service import (
    AVAILABILITY_SCOPE as NET_AGE_AVAILABILITY_SCOPE,
    DEVICE_COOKIES_SCOPE as NET_AGE_DEVICE_COOKIES_SCOPE,
    NetAge,
    SURPRISE_DRAWS_SCOPE as NET_AGE_SURPRISE_DRAWS_SCOPE,
)
from recharge.checkin import ContinuousCheckin
from workspace.access_security import AccessError, AccessSecurity
from workspace.accounts.credentials import CredentialCache
from workspace.accounts.storage import DatabaseLoginStorage, LoginStorageError
from workspace.feature_control import FeatureControl
from workspace.network_access import NetworkSettings
from workspace.platform_manager import PlatformManager
from workspace.update_checker import UpdateChecker

SAMPLE_ACCOUNT = {
    'id': 'a' * 32,
    'phone': '19900000001',
    'name': '测试号',
    'cookie': 'JSESSIONID=test-cookie',
    'profile': {'provinceCode': '100'},
    'token': 'test-token',
    'status': 'active',
}
SAMPLE_ACTIVITY_ACCOUNT = {
    'id': 'default',
    'name': '账号 1',
    'pool_login_id': 'a' * 32,
    'phone_masked': '199****0001',
}
SAMPLE_LINGXI_TASK = {
    'id': 'b' * 32,
    'login_id': 'a' * 32,
    'content': 'hello',
    'repeat_count': 1,
    'interval': 1.0,
    'run_at': '2030-01-01T08:00:00+08:00',
    'next_run_at': '2030-01-01T08:00:00+08:00',
    'weekly': False,
    'state': 'scheduled',
    'attempts': [],
}
ALL_35_METHODS = (
    ('load_activity_data', ('demo-platform',), {}),
    ('load_access_security', (), {}),
    ('save_access_security', ({'password_hash': '', 'secret': 's', 'revision': 'r', 'failures': 0, 'next_attempt_at': 0},), {}),
    ('load_update_check', (), {}),
    ('load_network_settings', (), {}),
    ('save_network_settings', ({'ipv4': True, 'ipv6': True},), {}),
    ('save_update_check', ({'etag': 'e1'},), {}),
    ('credential_scopes', ('a' * 32,), {}),
    ('load_credentials', ('scope-a', 'a' * 32), {}),
    ('save_credentials', ('scope-a', 'a' * 32, {'token': 't'}), {}),
    ('delete_credentials', (), {'login_id': 'a' * 32, 'scope': 'scope-a'}),
    ('save_activity_data', ('demo-platform', {'ok': True}), {}),
    ('delete_activity_data', ('demo-platform',), {}),
    ('activity_data_keys', ('demo-',), {}),
    ('delete_activity_data_prefix', ('demo-',), {}),
    ('load_platform_registry', (), {}),
    ('save_platform_registry', ({'demo': {'deleted_at': '2026-01-01'}},), {}),
    ('load_checkin_data', (), {}),
    ('load_coupon_use_data', (), {}),
    ('save_coupon_use_data', ({'k': {'state': 'accepted'}},), {}),
    ('load_monthly_coupon_data', (), {}),
    ('save_monthly_coupon_data', ({'accounts': {}, 'actions': {}},), {}),
    ('load_star_day_data', (), {}),
    ('save_star_day_data', ({'settings': {}, 'accounts': {}, 'actions': {}, 'jobs': {}},), {}),
    ('save_checkin_data', ({'accounts': {}},), {}),
    ('load', (), {}),
    ('save', ([SAMPLE_ACCOUNT],), {}),
    ('load_accounts', (), {}),
    ('save_accounts', ([SAMPLE_ACTIVITY_ACCOUNT],), {}),
    ('load_lingxi_tasks', (), {}),
    ('save_lingxi_tasks', ([SAMPLE_LINGXI_TASK],), {}),
    ('delete_lingxi_task', ('b' * 32,), {}),
    ('delete_lingxi_tasks', (['b' * 32],), {}),
    ('load_lingxi_concurrency', (), {}),
    ('save_lingxi_concurrency', (16,), {}),
)

ENCRYPTED_SAVE_METHODS = (
    ('save_access_security', ({'bad': object()},), {}),
    ('save_credentials', ('scope-a', 'a' * 32, {'bad': object()}), {}),
    ('save_activity_data', ('demo-platform', {'bad': object()}), {}),
    ('save_platform_registry', ({'bad': object()},), {}),
    ('save_coupon_use_data', ({'bad': object()},), {}),
    ('save_monthly_coupon_data', ({'bad': object()},), {}),
    ('save_star_day_data', ({'bad': object()},), {}),
    ('save_checkin_data', ({'bad': object()},), {}),
    ('save', ([{**SAMPLE_ACCOUNT, 'bad': object()}],), {}),
    ('save_lingxi_tasks', ([{**SAMPLE_LINGXI_TASK, 'bad': object()}],), {}),
)

ENCRYPTED_LOAD_METHODS = (
    ('load_activity_data', ('demo-platform',)),
    ('load_access_security', ()),
    ('load_credentials', ('scope-a', 'a' * 32)),
    ('load_platform_registry', ()),
    ('load_checkin_data', ()),
    ('load_coupon_use_data', ()),
    ('load_monthly_coupon_data', ()),
    ('load_star_day_data', ()),
    ('load', ()),
    ('load_lingxi_tasks', ()),
)


class StorageAllMethodsErrorConvergenceTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.path = Path(self.directory.name) / 'accounts.sqlite3'
        self.storage = DatabaseLoginStorage(self.path)
        self.addCleanup(self.storage.close)

    def _seed_all_tables(self):
        self.storage.save_activity_data('demo-platform', {'ok': True})
        self.storage.save_access_security({
            'password_hash': 'hash', 'secret': 's' * 32, 'revision': 'r' * 16, 'failures': 0, 'next_attempt_at': 0,
        })
        self.storage.save_update_check({'etag': 'e1'})
        self.storage.save_network_settings({'ipv4': True, 'ipv6': True})
        self.storage.save_credentials('scope-a', 'a' * 32, {'token': 't'})
        self.storage.save_platform_registry({'demo': {'deleted_at': '2026-01-01'}})
        self.storage.save_checkin_data({'accounts': {}})
        self.storage.save_coupon_use_data({'k': {'state': 'accepted'}})
        self.storage.save_monthly_coupon_data({'accounts': {}, 'actions': {}})
        self.storage.save_star_day_data({'settings': {}, 'accounts': {}, 'actions': {}, 'jobs': {}})
        self.storage.save([SAMPLE_ACCOUNT])
        self.storage.save_accounts([SAMPLE_ACTIVITY_ACCOUNT])
        self.storage.save_lingxi_tasks([SAMPLE_LINGXI_TASK])
        self.storage.save_lingxi_concurrency(32)

    def test_all_35_public_methods_are_accounted_for(self):
        public_methods = {
            name for name, value in vars(DatabaseLoginStorage).items()
            if not name.startswith('_') and callable(value) and name != 'close'
        }
        tested_methods = {name for name, _, _ in ALL_35_METHODS}
        self.assertEqual(len(ALL_35_METHODS), 35)
        self.assertEqual(public_methods, tested_methods)

    def test_all_35_methods_converge_injected_errors_to_login_storage_error(self):
        errors = (
            OSError('permission denied'),
            TypeError('bad type'),
            ValueError('bad value'),
            UnicodeError('bad unicode'),
            sqlite3.OperationalError('database is locked'),
            LoginStorageError('existing storage error'),
        )
        for error in errors:
            for name, args, kwargs in ALL_35_METHODS:
                with self.subTest(method=name, error=type(error).__name__):
                    with patch.object(self.storage, '_connect', side_effect=error):
                        with self.assertRaises(LoginStorageError) as raised:
                            getattr(self.storage, name)(*args, **kwargs)
                        if isinstance(error, LoginStorageError):
                            self.assertIs(raised.exception, error)

    def test_activity_data_prefix_invalid_arguments_converge_to_login_storage_error(self):
        with self.assertRaises(LoginStorageError):
            self.storage.activity_data_keys(123)  # type: ignore[arg-type]
        with self.assertRaises(LoginStorageError):
            self.storage.delete_activity_data_prefix('')
        with self.assertRaises(LoginStorageError):
            self.storage.delete_activity_data_prefix(None)  # type: ignore[arg-type]

    def test_save_methods_converge_json_and_protect_failures_inside_try(self):
        for name, bad_args, kwargs in ENCRYPTED_SAVE_METHODS:
            with self.subTest(method=name, case='json_type_error'):
                with self.assertRaises(LoginStorageError):
                    getattr(self.storage, name)(*bad_args, **kwargs)

        for name in ('save_network_settings', 'save_update_check'):
            with self.subTest(method=name, case='json_type_error'):
                with self.assertRaises(LoginStorageError):
                    getattr(self.storage, name)({'bad': object()})

        protect_cases = (
            ('protect_oserror', Mock(side_effect=OSError('key io error'))),
            ('protect_valueerror', Mock(side_effect=ValueError('bad key'))),
            ('protect_typeerror', Mock(side_effect=TypeError('bad type'))),
            ('protect_unicodeerror', Mock(side_effect=UnicodeError('bad utf8'))),
            ('protect_storage_error', Mock(side_effect=LoginStorageError('vault missing'))),
            ('protect_non_bytes', Mock(return_value='not-bytes')),
        )
        valid_calls = {name: (args, kwargs) for name, args, kwargs in ALL_35_METHODS}
        for name, _, _ in ENCRYPTED_SAVE_METHODS:
            args, kwargs = valid_calls[name]
            for label, fake_protect in protect_cases:
                with self.subTest(method=name, case=label):
                    with patch.object(self.storage, 'protect', fake_protect):
                        with self.assertRaises(LoginStorageError):
                            getattr(self.storage, name)(*args, **kwargs)

    def test_load_methods_converge_unprotect_and_decode_failures(self):
        self._seed_all_tables()
        unprotect_cases = (
            ('unprotect_oserror', Mock(side_effect=OSError('io error'))),
            ('unprotect_valueerror', Mock(side_effect=ValueError('bad cipher'))),
            ('unprotect_typeerror', Mock(side_effect=TypeError('bad type'))),
            ('unprotect_unicodeerror', Mock(side_effect=UnicodeError('bad utf8'))),
            ('unprotect_storage_error', Mock(side_effect=LoginStorageError('cannot decrypt'))),
            ('invalid_utf8', Mock(return_value=b'\xff\xfe\xfd')),
            ('invalid_json', Mock(return_value=b'{not-json')),
            ('non_bytes', Mock(return_value='not-bytes')),
        )
        for name, args in ENCRYPTED_LOAD_METHODS:
            for label, fake_unprotect in unprotect_cases:
                with self.subTest(method=name, case=label):
                    with patch.object(self.storage, 'unprotect', fake_unprotect):
                        with self.assertRaises(LoginStorageError):
                            getattr(self.storage, name)(*args)

    def test_plaintext_json_and_legacy_access_loads_converge_to_login_storage_error(self):
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("INSERT OR REPLACE INTO update_check(id,payload) VALUES(1, '{bad')")
            db.execute("INSERT OR REPLACE INTO network_settings(id,payload) VALUES(1, '{bad')")
            db.execute("INSERT OR REPLACE INTO access_security(id,payload) VALUES(1, 'enc:!!!not-base64!!!')")
        with self.assertRaises(LoginStorageError):
            self.storage.load_update_check()
        with self.assertRaises(LoginStorageError):
            self.storage.load_network_settings()
        with self.assertRaises(LoginStorageError):
            self.storage.load_access_security()

        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute('INSERT OR REPLACE INTO access_security(id,payload) VALUES(1, ?)', (b'raw-corrupt-bytes',))
        with self.assertRaises(LoginStorageError):
            self.storage.load_access_security()

    def test_tighten_database_files_tolerates_missing_wal_and_shm(self):
        wal = self.path.with_name(self.path.name + '-wal')
        shm = self.path.with_name(self.path.name + '-shm')
        wal.unlink(missing_ok=True)
        shm.unlink(missing_ok=True)
        self.storage._tighten_database_files()
        self.storage.save_activity_data('toctou-check', {'ok': True})
        self.assertEqual(self.storage.load_activity_data('toctou-check'), {'ok': True})


class CorruptedTableStartupResilienceTests(unittest.TestCase):
    def _new_db_dir(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        folder = Path(directory.name)
        db_path = folder / 'accounts.sqlite3'
        recharge_dir = folder / 'recharge'
        storage = DatabaseLoginStorage(db_path)
        self.addCleanup(storage.close)
        return db_path, recharge_dir, storage

    def test_create_app_survives_corruption_of_every_encrypted_and_json_table(self):
        corrupt_blob = b'corrupt-ciphertext-payload'
        activity_keys = (
            'feature-switches',
            'feature-order',
            WECHAT_ACCOUNTS_KEY,
            'wechat-checkin',
            STARBUCKS_CLAIMS,
            SUIXIN_CLAIMS,
            CAMPUS_CLAIMS,
            DISCOUNT_CLAIMS,
            MEMBER_AVAILABILITY,
            'net-age-submissions',
            NET_AGE_AVAILABILITY_SCOPE,
            NET_AGE_DEVICE_COOKIES_SCOPE,
            NET_AGE_SURPRISE_DRAWS_SCOPE,
            'net-age-surprise-scheduler',
            'wed-checkin',
            'sunday-drama',
            PARTNER_PROFILE_KEY,
            NOTICES_SCOPE,
            'mobile-rights',
            NATIVE_DEVICE_SCOPE,
            RECHARGE_DEVICE_SCOPE,
            REMINDERS_SCOPE,
            'seven-day',
            'daily-gold',
            'checkin-bean-tasks',
        )
        cases = [
            ('account_sessions', 'INSERT OR REPLACE INTO account_sessions(login_id,name,phone_masked,payload) VALUES(?,?,?,?)',
             ('a' * 32, '测试', '199****0001', corrupt_blob), 'SELECT payload FROM account_sessions WHERE login_id=?', ('a' * 32,), corrupt_blob),
            ('lingxi_tasks', 'INSERT OR REPLACE INTO lingxi_tasks(task_id,payload) VALUES(?,?)',
             ('b' * 32, corrupt_blob), 'SELECT payload FROM lingxi_tasks WHERE task_id=?', ('b' * 32,), corrupt_blob),
            ('checkin_data', 'INSERT OR REPLACE INTO checkin_data(id,payload) VALUES(1,?)',
             (corrupt_blob,), 'SELECT payload FROM checkin_data WHERE id=1', (), corrupt_blob),
            ('monthly_coupon_data', 'INSERT OR REPLACE INTO monthly_coupon_data(id,payload) VALUES(1,?)',
             (corrupt_blob,), 'SELECT payload FROM monthly_coupon_data WHERE id=1', (), corrupt_blob),
            ('star_day_data', 'INSERT OR REPLACE INTO star_day_data(id,payload) VALUES(1,?)',
             (corrupt_blob,), 'SELECT payload FROM star_day_data WHERE id=1', (), corrupt_blob),
            ('credential_sessions', 'INSERT OR REPLACE INTO credential_sessions(scope,login_id,payload) VALUES(?,?,?)',
             ('partner:taobao', 'a' * 32, corrupt_blob), 'SELECT payload FROM credential_sessions WHERE scope=? AND login_id=?',
             ('partner:taobao', 'a' * 32), corrupt_blob),
            ('platform_registry', 'INSERT OR REPLACE INTO platform_registry(id,payload) VALUES(1,?)',
             (corrupt_blob,), 'SELECT payload FROM platform_registry WHERE id=1', (), corrupt_blob),
            ('coupon_use_data', 'INSERT OR REPLACE INTO coupon_use_data(id,payload) VALUES(1,?)',
             (corrupt_blob,), 'SELECT payload FROM coupon_use_data WHERE id=1', (), corrupt_blob),
            ('access_security', 'INSERT OR REPLACE INTO access_security(id,payload) VALUES(1,?)',
             ('enc:corrupt-access-ciphertext!',), 'SELECT payload FROM access_security WHERE id=1', (), 'enc:corrupt-access-ciphertext!'),
            ('update_check', 'INSERT OR REPLACE INTO update_check(id,payload) VALUES(1,?)',
             ('{corrupt-json',), 'SELECT payload FROM update_check WHERE id=1', (), '{corrupt-json'),
            ('network_settings', 'INSERT OR REPLACE INTO network_settings(id,payload) VALUES(1,?)',
             ('{corrupt-json',), 'SELECT payload FROM network_settings WHERE id=1', (), '{corrupt-json'),
        ]
        for key in activity_keys:
            cases.append((
                f'activity_state:{key}',
                'INSERT OR REPLACE INTO activity_state(platform_id,payload) VALUES(?,?)',
                (key, corrupt_blob),
                'SELECT payload FROM activity_state WHERE platform_id=?',
                (key,),
                corrupt_blob,
            ))

        for label, insert_sql, insert_args, select_sql, select_args, expected in cases:
            with self.subTest(table=label):
                db_path, recharge_dir, storage = self._new_db_dir()
                # Also seed an active account when testing credential_sessions so PartnerLogins.__init__ probes it.
                if label == 'credential_sessions':
                    storage.save([SAMPLE_ACCOUNT])
                with closing(sqlite3.connect(db_path)) as db, db:
                    db.execute(insert_sql, insert_args)

                app = create_app(enable_recharge=True, database_path=db_path, recharge_data_dir=recharge_dir)
                self.addCleanup(app.extensions['platform_manager'].shutdown)
                self.addCleanup(app.extensions['recharge_app'].extensions['continuous_checkin'].shutdown)

                with closing(sqlite3.connect(db_path)) as db:
                    row = db.execute(select_sql, select_args).fetchone()
                self.assertIsNotNone(row)
                self.assertEqual(row[0], expected)

    def test_corrupted_legacy_seven_day_table_does_not_crash_or_drop_table(self):
        db_path, recharge_dir, _ = self._new_db_dir()
        with closing(sqlite3.connect(db_path)) as db, db:
            db.execute('CREATE TABLE seven_day_data (id INTEGER PRIMARY KEY CHECK(id=1), payload BLOB NOT NULL)')
            db.execute('INSERT INTO seven_day_data(id, payload) VALUES(1, ?)', (b'corrupt-legacy-seven-day',))

        app = create_app(enable_recharge=True, database_path=db_path, recharge_data_dir=recharge_dir)
        self.addCleanup(app.extensions['platform_manager'].shutdown)
        self.addCleanup(app.extensions['recharge_app'].extensions['continuous_checkin'].shutdown)

        with closing(sqlite3.connect(db_path)) as db:
            row = db.execute('SELECT payload FROM seven_day_data WHERE id=1').fetchone()
        self.assertEqual(row, (b'corrupt-legacy-seven-day',))

        storage = DatabaseLoginStorage(db_path)
        self.addCleanup(storage.close)
        seven_day_storage = SevenDayStorage(storage)
        self.assertTrue(seven_day_storage.load_error)
        with self.assertRaises(LoginStorageError):
            seven_day_storage.load_seven_day_data()
        with self.assertRaises(LoginStorageError):
            seven_day_storage.save_seven_day_data({'settings': {}})


class AccessSecurityFailClosedTests(unittest.TestCase):
    PASSWORD = 'workspace-secure-password-123'

    def test_corrupted_access_security_fails_closed_with_503_and_preserves_db_row(self):
        corrupted_payloads = (
            ('encrypted_text_corrupt', 'enc:AAAA-corrupt-ciphertext!'),
            ('raw_bytes_corrupt', b'corrupt-access-security-bytes'),
            ('invalid_json_text', '{broken-json'),
            ('missing_required_fields', '{"password_hash": ""}'),
        )
        for label, corrupt_value in corrupted_payloads:
            with self.subTest(case=label), tempfile.TemporaryDirectory() as folder:
                db_path = Path(folder) / 'accounts.sqlite3'
                recharge_dir = Path(folder) / 'recharge'
                init_storage = DatabaseLoginStorage(db_path)
                self.addCleanup(init_storage.close)
                seeded = AccessSecurity(init_storage)
                old_token = seeded.set_password(self.PASSWORD, '')

                with closing(sqlite3.connect(db_path)) as db, db:
                    db.execute('UPDATE access_security SET payload=? WHERE id=1', (corrupt_value,))

                app = create_app(enable_recharge=True, database_path=db_path, recharge_data_dir=recharge_dir)
                self.addCleanup(app.extensions['platform_manager'].shutdown)
                self.addCleanup(app.extensions['recharge_app'].extensions['continuous_checkin'].shutdown)
                security = app.extensions['access_security']
                self.assertTrue(security.load_error)
                self.assertIsNone(security.data)
                self.assertFalse(security.authenticated(old_token))

                client = app.test_client()
                client.set_cookie('workspace_access', old_token)

                # Business pages and /access must fail closed with 503.
                for page_path in ('/', '/coupons', '/accounts', '/platforms', '/recharge/', '/net-age', '/access'):
                    response = client.get(page_path)
                    self.assertEqual(response.status_code, 503, f'{label}:{page_path}')
                    self.assertEqual(response.headers['Cache-Control'], 'no-store')
                    self.assertIn('数据目录', response.get_data(as_text=True))

                # Business APIs, /api/access/status, /api/access/login, /api/access/password must all fail closed with 503.
                for api_path in ('/api/logins', '/api/platforms', '/api/features', '/recharge/api/accounts', '/api/access/status'):
                    response = client.get(api_path)
                    self.assertEqual(response.status_code, 503, f'{label}:{api_path}')
                    self.assertEqual(response.json['code'], 'ACCESS_STORAGE_ERROR')
                    self.assertNotIn('configured', response.json)

                for post_path, body in (
                    ('/api/access/password', {'password': 'new-password-123', 'confirmation': 'new-password-123'}),
                    ('/api/access/login', {'password': self.PASSWORD}),
                    ('/api/logins', {}),
                ):
                    for overrides in ({'REMOTE_ADDR': '127.0.0.1'}, {'REMOTE_ADDR': '192.168.31.90'}):
                        base = 'http://127.0.0.1:5500' if overrides['REMOTE_ADDR'] == '127.0.0.1' else 'http://192.168.31.176:5500'
                        response = client.post(
                            post_path,
                            json=body,
                            base_url=base,
                            environ_overrides=overrides,
                            headers={'Origin': base},
                        )
                        self.assertEqual(response.status_code, 503, f'{label}:{post_path}:{overrides}')
                        self.assertEqual(response.json['code'], 'ACCESS_STORAGE_ERROR')

                # Direct security methods must also fail closed and never overwrite SQLite.
                with self.assertRaises(AccessError) as status_err:
                    security.status(True, old_token)
                self.assertEqual(status_err.exception.status, 503)
                with self.assertRaises(AccessError) as login_err:
                    security.login(self.PASSWORD)
                self.assertEqual(login_err.exception.status, 503)
                with self.assertRaises(AccessError) as set_err:
                    security.set_password('new-password-123', '')
                self.assertEqual(set_err.exception.status, 503)
                with self.assertRaises(LoginStorageError):
                    security._save()

                with closing(sqlite3.connect(db_path)) as db:
                    row = db.execute('SELECT payload FROM access_security WHERE id=1').fetchone()
                self.assertEqual(row, (corrupt_value,))


class ModuleWriteGuardTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.db_path = Path(self.directory.name) / 'accounts.sqlite3'
        self.storage = DatabaseLoginStorage(self.db_path)
        self.addCleanup(self.storage.close)

    def _corrupt_activity(self, key: str, blob: bytes = b'corrupt-activity-blob') -> bytes:
        with closing(sqlite3.connect(self.db_path)) as db, db:
            db.execute('INSERT OR REPLACE INTO activity_state(platform_id,payload) VALUES(?,?)', (key, blob))
        return blob

    def _read_activity_raw(self, key: str):
        with closing(sqlite3.connect(self.db_path)) as db:
            row = db.execute('SELECT payload FROM activity_state WHERE platform_id=?', (key,)).fetchone()
        return row[0] if row else None

    def test_feature_control_blocks_writes_when_corrupted(self):
        from flask import Flask

        raw_switches = self._corrupt_activity('feature-switches')
        app = Flask('fc-resilience')
        fc = FeatureControl(app, self.storage)
        self.assertTrue(fc.load_error)
        with self.assertRaises(LoginStorageError):
            fc.set_enabled('star-day', False)
        self.assertEqual(self._read_activity_raw('feature-switches'), raw_switches)

        raw_order = self._corrupt_activity('feature-order')
        app2 = Flask('fc-resilience-order')
        @app2.errorhandler(LoginStorageError)
        def _err(error):
            return {'error': str(error)}, 503
        fc2 = FeatureControl(app2, self.storage)
        self.assertTrue(fc2.load_error)
        resp = app2.test_client().post('/api/features/order', json={'feature_ids': fc2.default_order()})
        self.assertEqual(resp.status_code, 503)
        self.assertEqual(self._read_activity_raw('feature-order'), raw_order)

    def test_platform_manager_blocks_delete_and_install_when_registry_corrupted(self):
        with closing(sqlite3.connect(self.db_path)) as db, db:
            db.execute('INSERT OR REPLACE INTO platform_registry(id,payload) VALUES(1,?)', (b'corrupt-registry',))
        app = create_app(
            enable_recharge=True,
            database_path=self.db_path,
            recharge_data_dir=Path(self.directory.name) / 'recharge',
        )
        pm = app.extensions['platform_manager']
        self.addCleanup(pm.shutdown)
        self.addCleanup(app.extensions['recharge_app'].extensions['continuous_checkin'].shutdown)
        self.assertTrue(pm.load_error)
        with self.assertRaises(LoginStorageError):
            pm.delete('sunday-drama')
        with self.assertRaises(LoginStorageError):
            pm.install(b'fake-zip')
        with closing(sqlite3.connect(self.db_path)) as db:
            self.assertEqual(db.execute('SELECT payload FROM platform_registry WHERE id=1').fetchone()[0], b'corrupt-registry')

    def test_wechat_controller_blocks_writes_and_prevents_scheduler_pruning(self):
        self.storage.save_activity_data('wechat-checkin', {
            'settings': {'enabled': True, 'time': '08:00'},
            'observations': {'wx-123': {'today_signed': True}},
            'records': {'wx-123': [{'state': 'ok'}]},
            'attempts': {},
        })
        raw_accounts = self._corrupt_activity(WECHAT_ACCOUNTS_KEY)
        controller = WechatController(lambda _id: None, lambda: [], self.storage)
        self.addCleanup(controller.stop)
        self.assertTrue(controller.load_error)
        with self.assertRaises(LoginStorageError):
            controller.add_account(phone='19900000001', label='测试')
        with self.assertRaises(LoginStorageError):
            controller._save_phones()
        self.assertEqual(self._read_activity_raw(WECHAT_ACCOUNTS_KEY), raw_accounts)
        # WebCheckinScheduler must not have pruned existing wechat-checkin records when accounts failed to load.
        persisted = self.storage.load_activity_data('wechat-checkin')
        self.assertIn('wx-123', persisted['observations'])

    def test_coupon_use_and_helpers_block_writes_when_corrupted(self):
        with closing(sqlite3.connect(self.db_path)) as db, db:
            db.execute('INSERT OR REPLACE INTO coupon_use_data(id,payload) VALUES(1,?)', (b'corrupt-coupon-use',))
        raw_reminders = self._corrupt_activity(REMINDERS_SCOPE)
        raw_device = self._corrupt_activity(RECHARGE_DEVICE_SCOPE)
        raw_native = self._corrupt_activity(NATIVE_DEVICE_SCOPE)
        raw_notices = self._corrupt_activity(NOTICES_SCOPE)

        manager = CouponUseManager(lambda _id: None, self.storage)
        self.assertTrue(manager.load_error)
        with self.assertRaises(LoginStorageError):
            manager._save({'x': {'state': 'accepted'}})
        with closing(sqlite3.connect(self.db_path)) as db:
            self.assertEqual(db.execute('SELECT payload FROM coupon_use_data WHERE id=1').fetchone()[0], b'corrupt-coupon-use')

        reminders = CouponReminders(self.storage)
        self.assertTrue(reminders.load_error)
        with self.assertRaises(LoginStorageError):
            reminders.forget('a' * 32)
        with self.assertRaises(LoginStorageError):
            reminders._save({'a': {}})
        self.assertEqual(self._read_activity_raw(REMINDERS_SCOPE), raw_reminders)

        devices = RechargeDevices(self.storage)
        self.assertTrue(devices.load_error)
        with self.assertRaises(LoginStorageError):
            devices._store('a' * 32, {'token': 't'}, 0)
        with self.assertRaises(LoginStorageError):
            devices.forget('a' * 32)
        self.assertEqual(self._read_activity_raw(RECHARGE_DEVICE_SCOPE), raw_device)

        native = NativeRechargeDevices(lambda _id: None, self.storage)
        self.assertTrue(native.load_error)
        with self.assertRaises(LoginStorageError):
            native._save('a' * 32, {'token': 't'}, 0)
        with self.assertRaises(LoginStorageError):
            native.forget('a' * 32)
        self.assertEqual(self._read_activity_raw(NATIVE_DEVICE_SCOPE), raw_native)

        notices = CouponNotices(lambda: [], CredentialCache(self.storage), self.storage)
        self.assertTrue(notices.load_error)
        with self.assertRaises(LoginStorageError):
            notices._save()
        self.assertEqual(self._read_activity_raw(NOTICES_SCOPE), raw_notices)

    def test_member_benefits_and_net_age_and_mobile_rights_block_writes(self):
        raw_mb = self._corrupt_activity(STARBUCKS_CLAIMS)
        mb = MemberBenefits(lambda _id: None, CredentialCache(self.storage))
        self.assertTrue(mb.load_error)
        with self.assertRaises(LoginStorageError):
            mb._save_availability({'a': {'period': '2026-11'}})
        with self.assertRaises(LoginStorageError):
            mb._remember_starbucks_result('a', '2026-11', 'submitted')
        with self.assertRaises(LoginStorageError):
            mb._save_suixin_result('a', 'k', '2026-11', 'o')
        with self.assertRaises(LoginStorageError):
            mb._save_campus_result({'period': '2026-11', 'result_key': 'a', 'sku_id': '1'}, 'submitted')
        with self.assertRaises(LoginStorageError):
            mb._save_discount_result({'period': '2026-11', 'result_key': 'a', 'preparation': SimpleNamespace(sku_id='1')}, 'submitted')
        self.assertEqual(self._read_activity_raw(STARBUCKS_CLAIMS), raw_mb)

        raw_na = self._corrupt_activity('net-age-submissions')
        na = NetAge(lambda _id: None, lambda: [], CredentialCache(self.storage), self.storage, None)
        self.assertTrue(na.load_error)
        with self.assertRaises(LoginStorageError):
            na.mark('a', 'flow', {'period': '2026-11'})
        with self.assertRaises(LoginStorageError):
            na.save_device_cookies('a', [])
        with self.assertRaises(LoginStorageError):
            na._save_availability('a', {'month': '2026-11'})
        with self.assertRaises(LoginStorageError):
            na._save_surprise_draw('a', {'remaining': 0})
        with self.assertRaises(LoginStorageError):
            na.save_crypto_exchange('a', SimpleNamespace(last_wheel_exchange={'k': 'v'}))
        with self.assertRaises(LoginStorageError):
            na.forget('a')
        self.assertEqual(self._read_activity_raw('net-age-submissions'), raw_na)

        raw_mr = self._corrupt_activity('mobile-rights')
        mr = MobileRightsManager(lambda: [], lambda _id: None, storage=self.storage)
        self.assertTrue(mr.load_error)
        with self.assertRaises(LoginStorageError):
            mr._save()
        with self.assertRaises(LoginStorageError):
            mr._before_claim('a', 'order-1')
        with self.assertRaises(LoginStorageError):
            mr._finish_claim('a', 'order-1', {'status': 'ok'})
        with self.assertRaises(LoginStorageError):
            mr.forget('a')
        self.assertEqual(self._read_activity_raw('mobile-rights'), raw_mr)

    def test_wednesday_checkin_drama_partner_network_updates_block_writes(self):
        raw_wed = self._corrupt_activity('wed-checkin')
        wed = ContinuousCheckin(lambda: [], lambda _login: None, storage=self.storage)
        self.addCleanup(wed.shutdown)
        self.assertTrue(wed.load_error)
        self.assertEqual(wed.snapshots()['records'], {})
        wed.tick()
        with self.assertRaises(LoginStorageError):
            wed.configure({'enabled': False, 'time': '08:00'})
        with self.assertRaises(LoginStorageError):
            wed._update('a', state='ready')
        with self.assertRaises(LoginStorageError):
            wed.forget('a')
        self.assertEqual(self._read_activity_raw('wed-checkin'), raw_wed)

        raw_drama = self._corrupt_activity('sunday-drama')
        drama = DramaScheduler(lambda: [], lambda _id: None, lambda _id: None, self.storage)
        self.addCleanup(drama.shutdown)
        self.assertTrue(drama.load_error)
        drama.tick()
        with self.assertRaises(LoginStorageError):
            drama.settings({'enabled': False, 'task_time': '00:05', 'draw_time': '00:10', 'video_enabled': True})
        with self.assertRaises(LoginStorageError):
            drama.forget('a')
        self.assertEqual(self._read_activity_raw('sunday-drama'), raw_drama)

        raw_partner = self._corrupt_activity(PARTNER_PROFILE_KEY)
        beans = SimpleNamespace(login_maintenance=None)
        partner = PartnerLogins(lambda: [], lambda _id: None, CredentialCache(self.storage), beans)
        self.assertTrue(partner.load_error)
        with self.assertRaises(LoginStorageError):
            partner._record('a', 'taobao', {'uid': '1234'})
        self.assertEqual(self._read_activity_raw(PARTNER_PROFILE_KEY), raw_partner)

        with closing(sqlite3.connect(self.db_path)) as db, db:
            db.execute("INSERT OR REPLACE INTO network_settings(id,payload) VALUES(1, '{corrupt')")
        net = NetworkSettings(self.storage)
        self.assertTrue(net.load_error)
        self.assertEqual(net.settings, {'ipv4': True, 'ipv6': True, 'custom': False, 'addresses': []})
        with self.assertRaises(LoginStorageError):
            net.update({'ipv4': False, 'ipv6': True})
        with self.assertRaises(LoginStorageError):
            net._save(net.settings, {})
        with closing(sqlite3.connect(self.db_path)) as db:
            self.assertEqual(db.execute('SELECT payload FROM network_settings WHERE id=1').fetchone()[0], '{corrupt')

        with closing(sqlite3.connect(self.db_path)) as db, db:
            db.execute("INSERT OR REPLACE INTO update_check(id,payload) VALUES(1, '{corrupt')")
        checker = UpdateChecker(self.storage, fetcher=Mock(side_effect=AssertionError('must not fetch')))
        self.assertTrue(checker.load_error)
        self.assertFalse(checker.checking)
        self.assertIn(checker.load_error, checker.status()['error'])
        with self.assertRaises(LoginStorageError):
            checker.request_check(force=True)
        self.assertFalse(checker.checking)
        with self.assertRaises(LoginStorageError):
            checker._save()
        with closing(sqlite3.connect(self.db_path)) as db:
            self.assertEqual(db.execute('SELECT payload FROM update_check WHERE id=1').fetchone()[0], '{corrupt')

    def test_surprise_wheel_handles_corrupted_state_without_overwriting_db(self):
        token = 'test-benefit-token'
        ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
        page = 'https://dev.coc.10086.cn/coc3/canvas/rightsmarket-h5-canvas/online/wljxmh'
        # Probe the scope key first without storage, then corrupt that scope in SQLite.
        probe = surprise_protocol.SurpriseWheel(token, ua, page, account_key='acc-corrupt')
        scope = probe.scope
        raw = self._corrupt_activity(scope, b'corrupt-surprise-wheel')

        wheel = surprise_protocol.SurpriseWheel(token, ua, page, storage=self.storage, account_key='acc-corrupt')
        self.assertTrue(wheel.load_error)
        result = wheel.sign({'choice': 1}, transport=lambda _body, _headers: {'code': '0', 'data': 'device-token-1'})
        self.assertEqual(result['device_token'], 'device-token-1')
        wheel.invalidate()
        self.assertEqual(self._read_activity_raw(scope), raw)


if __name__ == '__main__':
    unittest.main()
