"""Regression tests for P2 Wave 2B: R-M21 (U3 persistent SQLite & load_error 503) and R-L07 (core)."""
from __future__ import annotations

from contextlib import closing
import gc
from pathlib import Path
import shutil
import sqlite3
import tempfile
import threading
import time
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
from weakref import WeakValueDictionary

from cryptography.fernet import Fernet

from activities.seven_day.plugin import Storage as SevenDayStorage
from workspace.accounts.credentials import CredentialCache, _WeakRLock
from workspace.accounts.pool import UnifiedLogins, accounts_load_error
from workspace.accounts.storage import DatabaseLoginStorage, LoginStorageError
from workspace.clients import android_runtime
from workspace_test_support import create_app


ROOT = Path(__file__).resolve().parents[1]


class PersistentSqliteStorageTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.db_path = Path(self.temp.name) / 'accounts.sqlite3'
        self.codec = Fernet(Fernet.generate_key())
        self.storage = DatabaseLoginStorage(
            self.db_path,
            protect=self.codec.encrypt,
            unprotect=self.codec.decrypt,
        )
        self.addCleanup(self.storage.close)

    def test_pragmas_persistent_connection_reuse_and_clean_close(self):
        with self.storage._connect() as conn:
            self.assertEqual(conn.execute('PRAGMA synchronous').fetchone()[0], 1)
            self.assertEqual(conn.execute('PRAGMA busy_timeout').fetchone()[0], 5000)
            self.assertEqual(conn.execute('PRAGMA journal_mode').fetchone()[0].lower(), 'wal')
            self.assertIsNone(conn.isolation_level)

        initial_conn = self.storage._conn
        self.assertIsNotNone(initial_conn)

        self.storage.save_activity_data('reuse-check', {'step': 1})
        self.assertIs(self.storage._conn, initial_conn)
        self.assertEqual(self.storage.load_activity_data('reuse-check'), {'step': 1})
        self.assertIs(self.storage._conn, initial_conn)

        # close() releases handle cleanly and is idempotent.
        self.storage.close()
        self.assertIsNone(self.storage._conn)
        self.storage.close()
        self.assertIsNone(self.storage._conn)

        # Subsequent operations reconnect cleanly on demand.
        self.assertEqual(self.storage.load_activity_data('reuse-check'), {'step': 1})
        self.assertIsNotNone(self.storage._conn)
        self.assertIsNot(self.storage._conn, initial_conn)

        # Close and verify directory removal works without any locked handles.
        isolated_dir = Path(tempfile.mkdtemp())
        isolated_path = isolated_dir / 'isolated.sqlite3'
        isolated = DatabaseLoginStorage(
            isolated_path,
            protect=self.codec.encrypt,
            unprotect=self.codec.decrypt,
        )
        isolated.save_activity_data('k', {'v': 1})
        isolated.close()
        self.assertIsNone(isolated._conn)
        shutil.rmtree(isolated_dir)
        self.assertFalse(isolated_dir.exists())

    def test_reconnects_after_externally_closed_or_broken_connection(self):
        self.storage.save_activity_data('resilient', {'v': 1})
        old_conn = self.storage._conn
        self.assertIsNotNone(old_conn)
        old_conn.close()

        # Next read detects closed handle and reconnects cleanly.
        self.assertEqual(self.storage.load_activity_data('resilient'), {'v': 1})
        self.assertIsNotNone(self.storage._conn)
        self.assertIsNot(self.storage._conn, old_conn)

        # Operational error inside write rolls back and resets connection so subsequent writes recover.
        broken_conn = self.storage._conn
        with self.assertRaises(LoginStorageError):
            with self.storage._write_tx('write failed') as conn:
                conn.execute('INSERT INTO nonexistent_table VALUES (1)')
        self.assertIsNone(self.storage._conn)
        self.storage.save_activity_data('resilient', {'v': 2})
        self.assertEqual(self.storage.load_activity_data('resilient'), {'v': 2})
        self.assertIsNot(self.storage._conn, broken_conn)

    def test_multi_connection_concurrent_read_write_stress_zero_sqlite_busy(self):
        # 4 independent DatabaseLoginStorage connections + 4 threads on the shared storage
        # hammering reads and writes concurrently on the same WAL SQLite file.
        storages = [
            DatabaseLoginStorage(
                self.db_path,
                protect=self.codec.encrypt,
                unprotect=self.codec.decrypt,
            )
            for _ in range(4)
        ]
        for st in storages:
            self.addCleanup(st.close)

        workers_total = 8
        iterations = 40
        barrier = threading.Barrier(workers_total)
        errors: list[tuple[int, Exception]] = []
        errors_lock = threading.Lock()

        def run_worker(worker_id: int) -> None:
            st = storages[worker_id] if worker_id < 4 else self.storage
            try:
                barrier.wait(timeout=5)
                for step in range(iterations):
                    key = f'stress-w{worker_id}'
                    # Interleave read -> write -> read to stress WAL contention.
                    st.load_activity_data(key)
                    st.save_activity_data(key, {'worker': worker_id, 'step': step})
                    st.save_credentials(f'scope-{worker_id % 2}', f'login-{worker_id}', {'step': step})
                    loaded = st.load_activity_data(key)
                    if loaded != {'worker': worker_id, 'step': step}:
                        raise AssertionError(f'Unexpected payload for {key}: {loaded}')
            except Exception as exc:
                with errors_lock:
                    errors.append((worker_id, exc))

        threads = [threading.Thread(target=run_worker, args=(i,)) for i in range(workers_total)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=30)
            self.assertFalse(thread.is_alive(), 'Worker thread timed out')

        self.assertEqual(errors, [], f'Concurrent SQLite errors: {errors}')
        for worker_id in range(workers_total):
            self.assertEqual(
                self.storage.load_activity_data(f'stress-w{worker_id}'),
                {'worker': worker_id, 'step': iterations - 1},
            )
            self.assertEqual(
                self.storage.load_credentials(f'scope-{worker_id % 2}', f'login-{worker_id}'),
                {'step': iterations - 1},
            )

    def test_seven_day_legacy_table_migration_works_with_persistent_connect(self):
        legacy_payload = self.codec.encrypt(b'{"settings": {"enabled": true}, "observations": {"acc": {"days": 3}}}')
        with closing(sqlite3.connect(self.db_path)) as conn, conn:
            conn.execute('CREATE TABLE seven_day_data (id INTEGER PRIMARY KEY CHECK(id=1), payload BLOB NOT NULL)')
            conn.execute('INSERT INTO seven_day_data(id, payload) VALUES(1, ?)', (legacy_payload,))

        seven_storage = SevenDayStorage(self.storage)
        self.assertEqual(seven_storage.load_error, '')
        self.assertEqual(
            seven_storage.load_seven_day_data(),
            {'settings': {'enabled': True}, 'observations': {'acc': {'days': 3}}},
        )
        with self.storage._connect() as conn:
            exists = conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='seven_day_data'"
            ).fetchone()
        self.assertIsNone(exists)

    def test_shutdown_hooks_close_database(self):
        app = create_app(enable_recharge=False, database_path=self.db_path)
        db = app.extensions['database']
        self.assertIsInstance(db, DatabaseLoginStorage)
        self.addCleanup(db.close)
        self.addCleanup(app.extensions['platform_manager'].shutdown)
        self.addCleanup(app.extensions['checkin_scheduler'].shutdown)
        self.addCleanup(app.extensions['monthly_coupon_scheduler'].shutdown)
        self.addCleanup(app.extensions['star_day_scheduler'].shutdown)
        self.addCleanup(app.extensions['net_age_surprise_scheduler'].shutdown)
        self.addCleanup(app.extensions['lingxi_scheduler'].shutdown)
        self.addCleanup(app.extensions['update_checker'].shutdown)
        self.assertIsNotNone(db._conn)

        # Verify android_runtime.stop() closes the database handle after stopping server & schedulers.
        fake_app = SimpleNamespace(
            extensions={
                'database': db,
                'session_maintenance': Mock(),
                'lingxi_scheduler': Mock(),
                'checkin_scheduler': Mock(),
                'monthly_coupon_scheduler': Mock(),
                'star_day_scheduler': Mock(),
                'net_age_surprise_scheduler': Mock(),
                'platform_manager': Mock(),
                'update_checker': Mock(),
                'recharge_app': SimpleNamespace(extensions={'scheduler': Mock()}),
            }
        )
        fake_server = Mock()
        with patch.object(android_runtime, '_app', fake_app), patch.object(android_runtime, '_server', fake_server):
            android_runtime.stop()
        fake_server.close.assert_called_once()
        self.assertIsNone(db._conn)

        # Verify CLI, desktop, and Android shutdown paths delegate to workspace.lifecycle.stop_runtime_services.
        from workspace.lifecycle import stop_runtime_services
        for rel in ('app.py', 'desktop.py', 'workspace/clients/android_runtime.py'):
            self.assertIn('stop_runtime_services(', (ROOT / rel).read_text('utf-8'), rel)
        self.assertIn('database.close', (ROOT / 'workspace/lifecycle.py').read_text('utf-8'))
        direct_db = DatabaseLoginStorage(self.db_path)
        self.addCleanup(direct_db.close)
        self.assertIsNotNone(direct_db._conn)
        stop_runtime_services(SimpleNamespace(extensions={'database': direct_db}))
        self.assertIsNone(direct_db._conn)


class LoadErrorProtectionTests(unittest.TestCase):
    def test_accounts_load_error_hardened_against_none(self):
        self.assertEqual(accounts_load_error(None), '')
        self.assertEqual(accounts_load_error(lambda: []), '')
        self.assertEqual(accounts_load_error(SimpleNamespace(load_error=None)), '')
        self.assertEqual(accounts_load_error(Mock(load_error=None)), '')

        class _Owner:
            load_error = None
            def provider(self):
                return []

        self.assertEqual(accounts_load_error(_Owner().provider), '')
        self.assertEqual(accounts_load_error(SimpleNamespace(load_error='db broken')), 'db broken')

    def test_remember_and_login_write_routes_fail_closed_with_503_on_load_error(self):
        with tempfile.TemporaryDirectory() as folder:
            db_path = Path(folder) / 'accounts.sqlite3'
            seed = DatabaseLoginStorage(db_path)
            seed_pool = UnifiedLogins(seed)
            original = seed_pool.remember('19900000001', 'JSESSIONID=seed-cookie', {}, 'seed-token', '主号')
            seed.close()

            # Corrupt the persisted account_sessions payload so startup enters load_error protection.
            corrupt_blob = b'corrupt-account-row'
            with closing(sqlite3.connect(db_path)) as conn, conn:
                conn.execute('UPDATE account_sessions SET payload=? WHERE login_id=?', (corrupt_blob, original.id))

            app = create_app(enable_recharge=False, database_path=db_path)
            app.testing = True
            self.addCleanup(app.extensions['database'].close)
            self.addCleanup(app.extensions['platform_manager'].shutdown)
            self.addCleanup(app.extensions['checkin_scheduler'].shutdown)
            self.addCleanup(app.extensions['monthly_coupon_scheduler'].shutdown)
            self.addCleanup(app.extensions['star_day_scheduler'].shutdown)
            self.addCleanup(app.extensions['net_age_surprise_scheduler'].shutdown)
            self.addCleanup(app.extensions['lingxi_scheduler'].shutdown)
            self.addCleanup(app.extensions['update_checker'].shutdown)

            unified = app.extensions['unified_logins']
            self.assertTrue(unified.load_error)

            # Direct remember() raises LoginStorageError without mutating memory or DB.
            with self.assertRaises(LoginStorageError):
                unified.remember('19900000002', 'JSESSIONID=new', {}, 'new-token', '新号')
            self.assertEqual(unified.records, {})

            client = app.test_client()
            with patch('app.AppLoginSession') as session_cls:
                for route, payload in (
                    ('/api/logins/sms', {'phone': '19900000002'}),
                    ('/api/login/sms', {'phone': '19900000002'}),
                    ('/api/logins/relogin/sms', {'id': original.id}),
                    ('/api/logins/login', {'phone': '19900000002', 'code': '123456', 'name': '新号'}),
                    ('/api/login', {'phone': '19900000002', 'code': '123456'}),
                    ('/api/logins/relogin', {'id': original.id, 'code': '123456'}),
                    ('/api/logins/rename', {'id': original.id, 'name': '改名'}),
                    ('/api/logins/logout', {'id': original.id}),
                ):
                    with self.subTest(route=route):
                        resp = client.post(route, json=payload)
                        self.assertEqual(resp.status_code, 503)
                        self.assertTrue(resp.is_json)
                        self.assertIn(unified.load_error, resp.json['error'])
                session_cls.assert_not_called()

            # Original DB row must be completely preserved.
            with closing(sqlite3.connect(db_path)) as conn:
                rows = conn.execute('SELECT login_id, payload FROM account_sessions').fetchall()
            self.assertEqual(rows, [(original.id, corrupt_blob)])


class WeakRLockAndCleanupTests(unittest.TestCase):
    def test_project_root_local_directory_does_not_exist(self):
        self.assertFalse((ROOT / '.local').exists())

    def test_weak_rlock_reentrancy_and_acquire_release(self):
        lock = _WeakRLock()
        with lock:
            with lock:
                self.assertTrue(lock.acquire(blocking=False))
                lock.release()

    def test_pool_phone_locks_mutual_exclusion_and_gc_reclamation(self):
        pool = UnifiedLogins()
        self.assertIsInstance(pool.phone_locks, WeakValueDictionary)

        phone = '19900000088'
        active = 0
        overlap_detected = False
        counter = 0
        workers = 8
        rounds = 30
        barrier = threading.Barrier(workers)

        def worker():
            nonlocal active, overlap_detected, counter
            barrier.wait(timeout=5)
            for _ in range(rounds):
                with pool.phone_lock(phone):
                    active += 1
                    if active > 1:
                        overlap_detected = True
                    current = counter
                    time.sleep(0.0005)
                    counter = current + 1
                    active -= 1

        threads = [threading.Thread(target=worker) for _ in range(workers)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=15)
            self.assertFalse(thread.is_alive())

        self.assertFalse(overlap_detected)
        self.assertEqual(counter, workers * rounds)

        # While a holder keeps a reference, GC must not collect the lock and callers share the same lock.
        held = pool.phone_lock('19900000099')
        gc.collect()
        self.assertIs(pool.phone_lock('19900000099'), held)
        del held

        # Create many transient phone locks, exit all holders, and verify full GC reclamation.
        for idx in range(50):
            with pool.phone_lock(f'1990000{idx:04d}'):
                pass
        gc.collect()
        self.assertEqual(len(pool.phone_locks), 0)

    def test_credential_cache_locks_mutual_exclusion_and_gc_reclamation(self):
        cache = CredentialCache()
        self.assertIsInstance(cache.locks, WeakValueDictionary)

        scope, login_id = 'test-scope', 'acc-1'
        active = 0
        overlap_detected = False
        counter = 0
        workers = 8
        rounds = 30
        barrier = threading.Barrier(workers)

        def worker():
            nonlocal active, overlap_detected, counter
            barrier.wait(timeout=5)
            for _ in range(rounds):
                with cache._key_lock(scope, login_id):
                    active += 1
                    if active > 1:
                        overlap_detected = True
                    current = counter
                    time.sleep(0.0005)
                    counter = current + 1
                    active -= 1

        threads = [threading.Thread(target=worker) for _ in range(workers)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=15)
            self.assertFalse(thread.is_alive())

        self.assertFalse(overlap_detected)
        self.assertEqual(counter, workers * rounds)

        held = cache._key_lock('held-scope', 'acc-2')
        gc.collect()
        self.assertIs(cache._key_lock('held-scope', 'acc-2'), held)
        del held

        for idx in range(50):
            with cache._key_lock(f'scope-{idx}', f'login-{idx}'):
                pass
        gc.collect()
        self.assertEqual(len(cache.locks), 0)

    def test_phone_lock_not_held_during_slow_check_verify_or_login_restored_callback(self):
        app = create_app(enable_recharge=False)
        app.testing = True
        self.addCleanup(app.extensions['platform_manager'].shutdown)
        self.addCleanup(app.extensions['checkin_scheduler'].shutdown)
        self.addCleanup(app.extensions['monthly_coupon_scheduler'].shutdown)
        self.addCleanup(app.extensions['star_day_scheduler'].shutdown)
        self.addCleanup(app.extensions['net_age_surprise_scheduler'].shutdown)
        self.addCleanup(app.extensions['lingxi_scheduler'].shutdown)
        self.addCleanup(app.extensions['update_checker'].shutdown)

        pool = app.extensions['unified_logins']
        saved = pool.remember('19900000011', 'JSESSIONID=c1', {}, 'tok-1', '测试号')
        client = app.test_client()

        def probe_phone_lock_free(phone: str) -> bool:
            outcome = {}

            def check():
                lock = pool.phone_lock(phone)
                acquired = lock.acquire(blocking=False)
                if acquired:
                    lock.release()
                outcome['free'] = acquired

            t = threading.Thread(target=check)
            t.start()
            t.join(timeout=2)
            return outcome['free']

        # 1. /api/logins/check must not hold phone_lock during slow verify_token.
        free_during_verify = []
        with patch('app.AppLoginSession.refresh', autospec=True, side_effect=lambda flow: flow.cookie), \
                patch('app.verify_token', side_effect=lambda _tok: free_during_verify.append(probe_phone_lock_free(saved.phone))):
            resp = client.post('/api/logins/check', json={'id': saved.id})
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(free_during_verify, [True])

        # 2. /api/logins/login must invoke platforms.login_restored outside phone_lock.
        free_during_restored = []
        flow = Mock(user_info={}, phone='19900000022', sms_sent_at=time.monotonic(), sms_request_id='r1')
        flow.login.return_value = 'JSESSIONID=new-c'
        flow.export_context.return_value = {'device_id': 'dev-22'}
        with patch('app.AppLoginSession', return_value=flow), \
                patch('app.exchange_cookie', return_value='new-tok'), \
                patch('app.verify_token'), \
                patch.object(
                    app.extensions['platform_manager'],
                    'login_restored',
                    side_effect=lambda _lid: free_during_restored.append(probe_phone_lock_free('19900000022')),
                ):
            resp = client.post('/api/logins/login', json={'phone': '19900000022', 'code': '123456', 'name': '新号'})
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(free_during_restored, [True])


if __name__ == '__main__':
    unittest.main()
