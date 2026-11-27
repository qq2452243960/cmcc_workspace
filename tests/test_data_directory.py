from contextlib import closing
from datetime import datetime
import errno
import json
from pathlib import Path
import re
import shutil
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from workspace.data_directory import (
    DataDirectoryError,
    _open_readonly_sqlite,
    database_digest,
    migrate_data,
    prepare_default_data,
)


class DataDirectoryTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name).resolve();self.source=self.root/'project/.local';self.target=self.root/'user/data'
        self.source.mkdir(parents=True)

    def database(self,folder,account='existing'):
        folder.mkdir(parents=True,exist_ok=True)
        with closing(sqlite3.connect(folder/'accounts.sqlite3')) as db:
            db.execute('CREATE TABLE account_sessions(login_id TEXT PRIMARY KEY,payload BLOB)')
            db.execute('CREATE TABLE credential_sessions(scope TEXT,login_id TEXT,payload BLOB)')
            db.execute('CREATE TABLE tasks(id TEXT,payload TEXT)')
            if account:
                db.execute('INSERT INTO account_sessions VALUES(?,?)',(account,b'opaque-encrypted-original'))
                db.execute('INSERT INTO credential_sessions VALUES(?,?,?)',('partner',account,b'opaque-partner-session'))
            db.execute('INSERT INTO tasks VALUES(?,?)',('scheduled','{"clock":"08:00:00","burst_count":40,"burst_interval":0.05}'))
            db.commit()

    def test_migrates_accounts_credentials_schedules_and_private_backups_without_loss(self):
        self.database(self.source)
        private=self.source/'audit/account.dpapi';private.parent.mkdir();private.write_bytes(b'encrypted-private-evidence')
        recharge=self.root/'project/recharge/.local';recharge.mkdir(parents=True)
        (recharge/'schedules.json').write_text('{"unchanged":true}')
        for name in ('member-benefits','mobile-rights'):
            (self.source/name).mkdir();(self.source/name/'private-state.json').write_text('{"unchanged":true}')
        report=migrate_data(self.source,self.target,recharge_source=recharge,private_files=[private])
        with closing(sqlite3.connect(self.target/'accounts.sqlite3')) as db:
            self.assertEqual(db.execute('SELECT * FROM account_sessions').fetchall(),[('existing',b'opaque-encrypted-original')])
            self.assertEqual(db.execute('SELECT payload FROM credential_sessions').fetchone()[0],b'opaque-partner-session')
            self.assertEqual(json.loads(db.execute('SELECT payload FROM tasks').fetchone()[0])['burst_interval'],.05)
        self.assertFalse((self.source/'accounts.sqlite3').exists());self.assertTrue(Path(report['original_database_backup']).is_file())
        self.assertEqual((self.target/'recharge/schedules.json').read_text(),'{"unchanged":true}')
        self.assertEqual((self.target/'private-backups/audit/account.dpapi').read_bytes(),b'encrypted-private-evidence')
        for name in ('member-benefits','mobile-rights'):
            self.assertFalse((self.source/name).exists())
            self.assertEqual((self.target/name/'private-state.json').read_text(),'{"unchanged":true}')
        self.assertFalse(private.exists())

    def test_existing_target_is_not_overwritten(self):
        self.database(self.source,'old');self.database(self.target,'new')
        before=(self.target/'accounts.sqlite3').read_bytes()
        with self.assertRaises(DataDirectoryError):migrate_data(self.source,self.target)
        self.assertEqual((self.target/'accounts.sqlite3').read_bytes(),before)
        self.assertTrue((self.source/'accounts.sqlite3').is_file())

    def test_running_client_stops_migration_before_copy(self):
        self.database(self.source);(self.source/'desktop-instance.json').write_text('{}')
        with self.assertRaises(DataDirectoryError):migrate_data(self.source,self.target)
        self.assertFalse((self.target/'accounts.sqlite3').exists())

    def test_old_packaged_directory_can_migrate_into_its_data_child(self):
        old=self.root/'user';self.database(old)
        report=migrate_data(old,old/'data')
        self.assertEqual(report['tables']['account_sessions'],1)
        self.assertTrue((old/'data/accounts.sqlite3').exists());self.assertFalse((old/'accounts.sqlite3').exists())

    def test_two_populated_legacy_databases_are_not_implicitly_merged(self):
        self.database(self.source,'developer');legacy=self.root/'old-client';self.database(legacy,'client')
        with self.assertRaises(DataDirectoryError):prepare_default_data(self.source.parent,self.target,legacy)
        self.assertTrue((self.source/'accounts.sqlite3').exists());self.assertTrue((legacy/'accounts.sqlite3').exists())

    def test_existing_new_directory_is_reused_without_importing_legacy_again(self):
        self.database(self.source,'old');self.database(self.target,'current')
        prepare_default_data(self.source.parent,self.target,self.root/'legacy')
        with closing(sqlite3.connect(self.target/'accounts.sqlite3')) as db:
            self.assertEqual(db.execute('SELECT login_id FROM account_sessions').fetchone()[0],'current')

    def test_independent_activity_login_is_not_mistaken_for_an_empty_database(self):
        self.database(self.source,account=None);legacy=self.root/'old-client';self.database(legacy,account=None)
        with closing(sqlite3.connect(legacy/'accounts.sqlite3')) as db:
            db.execute('CREATE TABLE activity_state(platform_id TEXT,payload BLOB)')
            db.execute('INSERT INTO activity_state VALUES(?,?)',('wechat-checkin',b'opaque-independent-login'));db.commit()
        prepare_default_data(self.source.parent,self.target,legacy)
        with closing(sqlite3.connect(self.target/'accounts.sqlite3')) as db:
            self.assertEqual(db.execute('SELECT payload FROM activity_state').fetchone()[0],b'opaque-independent-login')
        self.assertTrue((self.source/'accounts.sqlite3').exists())

    def test_linux_credentials_key_migrates_with_strict_permissions_and_backup(self):
        self.database(self.source)
        (self.source/'credentials.key').write_bytes(b'linux-fernet-key-material-0123456789abcdef==')
        report=migrate_data(self.source,self.target)
        migrated_key=self.target/'credentials.key'
        self.assertEqual(migrated_key.read_bytes(),b'linux-fernet-key-material-0123456789abcdef==')
        self.assertEqual(migrated_key.stat().st_mode&0o777,0o600)
        self.assertFalse((self.source/'credentials.key').exists())
        backup_key=Path(report['original_database_backup']).with_name('credentials.key')
        self.assertEqual(backup_key.read_bytes(),b'linux-fernet-key-material-0123456789abcdef==')

    def test_migrating_temp_files_are_removed_on_digest_failure(self):
        self.database(self.source)
        (self.source/'credentials.key').write_bytes(b'key-material-for-digest-test')
        with patch('workspace.data_directory.database_digest', side_effect=['digest-old', 'digest-mismatch']):
            with self.assertRaises(DataDirectoryError):
                migrate_data(self.source, self.target)
        self.assertEqual(list(self.target.glob('*.migrating')), [])
        self.assertFalse((self.target/'accounts.sqlite3').exists())
        self.assertFalse((self.target/'credentials.key').exists())
        self.assertTrue((self.source/'accounts.sqlite3').is_file())
        self.assertTrue((self.source/'credentials.key').is_file())

    def test_exdev_cross_filesystem_move_and_full_retry_after_mid_migration_failure(self):
        self.database(self.source)
        (self.source/'credentials.key').write_bytes(b'exdev-key-material-0123456789abcdef==')
        recharge = self.root/'project/recharge/.local'
        recharge.mkdir(parents=True)
        (recharge/'schedules.json').write_text('{"job":"weekly"}', encoding='utf-8')
        for name in ('member-benefits', 'mobile-rights'):
            (self.source/name).mkdir()
            (self.source/name/'state.json').write_text(json.dumps({'dir': name}), encoding='utf-8')
        private = self.source/'audit/account.dpapi'
        private.parent.mkdir()
        private.write_bytes(b'exdev-private-backup-bytes')

        real_rename = Path.rename
        fail_member_benefits = [True]
        use_winerror_17 = [False]

        def simulated_rename(path_self, target):
            src_resolved = path_self.resolve()
            dst_resolved = Path(target).resolve()
            cross_tree = (
                (src_resolved.is_relative_to(self.source) or src_resolved.is_relative_to(recharge))
                and dst_resolved.is_relative_to(self.target)
            )
            if cross_tree:
                if fail_member_benefits[0] and src_resolved.name == 'member-benefits':
                    fail_member_benefits[0] = False
                    raise OSError(errno.EIO, 'simulated mid-migration io error')
                if use_winerror_17[0]:
                    err = OSError(errno.EIO, 'not same device')
                    err.winerror = 17
                    raise err
                raise OSError(errno.EXDEV, 'Invalid cross-device link')
            return real_rename(path_self, target)

        with patch.object(Path, 'rename', simulated_rename):
            with self.assertRaises(OSError):
                migrate_data(self.source, self.target, recharge_source=recharge, private_files=[private])
            # Commit point was NOT reached: accounts.sqlite3 and credentials.key do not exist yet,
            # no .migrating files remain, and remaining source artifacts are preserved for retry.
            self.assertFalse((self.target/'accounts.sqlite3').exists())
            self.assertFalse((self.target/'credentials.key').exists())
            self.assertEqual(list(self.target.glob('*.migrating')), [])
            self.assertTrue((self.source/'accounts.sqlite3').is_file())
            self.assertTrue((self.source/'credentials.key').is_file())
            self.assertTrue((self.source/'member-benefits').is_dir())
            self.assertTrue((self.source/'mobile-rights').is_dir())

            # Retry completes cleanly across filesystems (also exercising Windows winerror==17).
            use_winerror_17[0] = True
            report = migrate_data(self.source, self.target, recharge_source=recharge, private_files=[private])

        with closing(sqlite3.connect(self.target/'accounts.sqlite3')) as db:
            self.assertEqual(db.execute('SELECT * FROM account_sessions').fetchall(), [('existing', b'opaque-encrypted-original')])
        self.assertEqual((self.target/'credentials.key').read_bytes(), b'exdev-key-material-0123456789abcdef==')
        self.assertEqual((self.target/'credentials.key').stat().st_mode & 0o777, 0o600)
        self.assertEqual((self.target/'recharge/schedules.json').read_text(encoding='utf-8'), '{"job":"weekly"}')
        self.assertEqual((self.target/'member-benefits/state.json').read_text(encoding='utf-8'), '{"dir": "member-benefits"}')
        self.assertEqual((self.target/'mobile-rights/state.json').read_text(encoding='utf-8'), '{"dir": "mobile-rights"}')
        self.assertEqual((self.target/'private-backups/audit/account.dpapi').read_bytes(), b'exdev-private-backup-bytes')
        self.assertTrue(report['recharge_migrated'])
        self.assertFalse((self.source/'accounts.sqlite3').exists())
        self.assertFalse((self.source/'credentials.key').exists())
        self.assertFalse((self.source/'member-benefits').exists())
        self.assertFalse((self.source/'mobile-rights').exists())
        self.assertFalse(private.exists())
        backup_dir = Path(report['original_database_backup']).parent
        self.assertTrue((backup_dir/'migration.json').is_file())
        self.assertEqual(json.loads((backup_dir/'migration.json').read_text(encoding='utf-8'))['tables'], report['tables'])

    def test_readonly_wal_directory_migrates_all_uncheckpointed_rows_without_immutable_loss(self):
        live_dir = self.root/'wal-live'
        live_dir.mkdir()
        live_db = live_dir/'accounts.sqlite3'
        writer = sqlite3.connect(live_db)
        reader = None
        try:
            writer.execute('PRAGMA journal_mode=WAL')
            writer.execute('PRAGMA wal_autocheckpoint=0')
            writer.execute('CREATE TABLE account_sessions(login_id TEXT PRIMARY KEY, payload BLOB)')
            writer.execute('INSERT INTO account_sessions VALUES(?, ?)', ('committed-row', b'base'))
            writer.commit()
            writer.execute('PRAGMA wal_checkpoint(TRUNCATE)')

            # Keep a read transaction open so subsequent writes stay strictly inside -wal.
            reader = sqlite3.connect(live_db)
            reader.execute('BEGIN')
            reader.execute('SELECT * FROM account_sessions').fetchall()
            writer.execute('INSERT INTO account_sessions VALUES(?, ?)', ('wal-only-1', b'uncheckpointed-1'))
            writer.execute('INSERT INTO account_sessions VALUES(?, ?)', ('wal-only-2', b'uncheckpointed-2'))
            writer.commit()

            ro_source = self.root/'wal-readonly'
            ro_source.mkdir()
            for suffix in ('', '-wal', '-shm'):
                src = live_dir/('accounts.sqlite3' + suffix)
                if src.is_file():
                    shutil.copyfile(src, ro_source/('accounts.sqlite3' + suffix))
        finally:
            if reader is not None:
                reader.close()
            writer.close()

        ro_db = ro_source/'accounts.sqlite3'
        self.assertTrue((ro_source/'accounts.sqlite3-wal').is_file())
        # Sanity check: immutable=1 would silently drop both WAL rows.
        with closing(sqlite3.connect(ro_db.as_uri() + '?mode=ro&immutable=1', uri=True)) as bad:
            self.assertEqual([r[0] for r in bad.execute('SELECT login_id FROM account_sessions').fetchall()], ['committed-row'])

        real_connect = sqlite3.connect
        observed_uris = []

        def readonly_connect(target, *args, **kwargs):
            if isinstance(target, str):
                observed_uris.append(target)
                if target.startswith(ro_db.as_uri()):
                    self.assertNotIn('immutable=1', target)
                    raise sqlite3.OperationalError('attempt to write a readonly database')
            return real_connect(target, *args, **kwargs)

        with patch('workspace.data_directory.sqlite3.connect', side_effect=readonly_connect):
            report = migrate_data(ro_source, self.target)

        self.assertEqual(report['tables']['account_sessions'], 3)
        with closing(sqlite3.connect(self.target/'accounts.sqlite3')) as migrated:
            rows = migrated.execute('SELECT login_id, payload FROM account_sessions ORDER BY login_id').fetchall()
        self.assertEqual(rows, [
            ('committed-row', b'base'),
            ('wal-only-1', b'uncheckpointed-1'),
            ('wal-only-2', b'uncheckpointed-2'),
        ])

        # Also confirm the non-WAL fallback path uses immutable=1 cleanly when no -wal exists.
        plain_dir = self.root/'plain-ro'
        self.database(plain_dir, 'plain-only')
        plain_db = plain_dir/'accounts.sqlite3'
        self.assertFalse((plain_dir/'accounts.sqlite3-wal').exists())

        def plain_readonly_connect(target, *args, **kwargs):
            if isinstance(target, str) and target == plain_db.as_uri() + '?mode=ro':
                raise sqlite3.OperationalError('unable to open database file')
            return real_connect(target, *args, **kwargs)

        with patch('workspace.data_directory.sqlite3.connect', side_effect=plain_readonly_connect):
            with _open_readonly_sqlite(plain_db) as db:
                self.assertEqual(db.execute('SELECT login_id FROM account_sessions').fetchall(), [('plain-only',)])

    def test_same_second_double_migration_has_no_backup_collision(self):
        source1 = self.root/'src1'
        source2 = self.root/'src2'
        self.database(source1, 'acct-one')
        self.database(source2, 'acct-two')

        class FrozenDatetime(datetime):
            @classmethod
            def now(cls, tz=None):
                return cls(2026, 11, 27, 10, 0, 0, tzinfo=tz)

        with patch('workspace.data_directory.datetime', FrozenDatetime):
            report1 = migrate_data(source1, self.target)
            (self.target/'accounts.sqlite3').unlink()
            report2 = migrate_data(source2, self.target)

        backup1 = Path(report1['original_database_backup']).parent
        backup2 = Path(report2['original_database_backup']).parent
        self.assertNotEqual(backup1, backup2)
        self.assertRegex(backup1.name, r'^20261127-100000-[0-9a-f]{8}$')
        self.assertRegex(backup2.name, r'^20261127-100000-[0-9a-f]{8}$')
        self.assertTrue((backup1/'migration.json').is_file())
        self.assertTrue((backup2/'migration.json').is_file())


if __name__=='__main__':unittest.main()
