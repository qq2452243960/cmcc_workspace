"""Unit tests for workspace/file_security.py (U2) and R-H16 permission tightening."""
from __future__ import annotations

from contextlib import closing
import ctypes
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from cryptography.fernet import Fernet

from desktop import write_control_file
from features.member_benefits.risk_runtime import _save_dfp_state
from recharge.accounts import atomic_json
from workspace import file_security
from workspace.accounts.credential_protection import FileCredentialCipher
from workspace.accounts.storage import DatabaseLoginStorage
from workspace.data_directory import migrate_data
from workspace.file_security import (
    DACL_SECURITY_INFORMATION,
    ERROR_FILE_NOT_FOUND,
    ERROR_INVALID_FUNCTION,
    ERROR_NOT_SUPPORTED,
    ERROR_PATH_NOT_FOUND,
    PROTECTED_DACL_SECURITY_INFORMATION,
    SDDL_REVISION_1,
    SE_FILE_OBJECT,
    TOKEN_QUERY,
    TOKEN_USER_INFO_CLASS,
    _TokenUser,
    atomic_write_bytes,
    atomic_write_json,
    tighten_private_path,
)


class _FakeWin32Acl:
    """In-memory mock of advapi32.dll and kernel32.dll for cross-platform NTFS ACL testing."""

    def __init__(self, *, sid: str = 'S-1-5-21-1000-2000-3000-1001', set_status: int = 0):
        self.sid = sid
        self.set_status = set_status
        self._sid_buf = ctypes.create_unicode_buffer(sid)
        self.sid_addr = ctypes.addressof(self._sid_buf)
        self.token_handle = 0x2222
        self.sd_addr = 0x4444
        self.dacl_addr = 0x5555
        self.sddl_calls: list[tuple[str, int]] = []
        self.set_calls: list[tuple] = []
        self.closed_handles: list[int] = []
        self.freed_ptrs: list[int] = []

        self.kernel32 = SimpleNamespace(
            GetCurrentProcess=self._fn(self._get_current_process),
            CloseHandle=self._fn(self._close_handle),
            LocalFree=self._fn(self._local_free),
        )
        self.advapi32 = SimpleNamespace(
            OpenProcessToken=self._fn(self._open_process_token),
            GetTokenInformation=self._fn(self._get_token_information),
            ConvertSidToStringSidW=self._fn(self._convert_sid_to_string),
            ConvertStringSecurityDescriptorToSecurityDescriptorW=self._fn(self._convert_sddl),
            GetSecurityDescriptorDacl=self._fn(self._get_sd_dacl),
            SetNamedSecurityInfoW=self._fn(self._set_named_security_info),
        )

    @staticmethod
    def _fn(func):
        class _Callable:
            def __call__(self, *args):
                return func(*args)
        return _Callable()

    def win_dll(self, name: str, use_last_error: bool = False):
        if name.lower().startswith('advapi32'):
            return self.advapi32
        if name.lower().startswith('kernel32'):
            return self.kernel32
        raise AssertionError(f'Unexpected DLL requested: {name}')

    def _get_current_process(self):
        return 0x1111

    def _close_handle(self, handle):
        self.closed_handles.append(handle.value if hasattr(handle, 'value') else handle)
        return 1

    def _local_free(self, ptr):
        self.freed_ptrs.append(ptr.value if hasattr(ptr, 'value') else ptr)
        return None

    def _open_process_token(self, process, access, token_ref):
        assert process == 0x1111
        assert access == TOKEN_QUERY
        token_ref._obj.value = self.token_handle
        return 1

    def _get_token_information(self, token, info_class, buf, length, needed_ref):
        assert (token.value if hasattr(token, 'value') else token) == self.token_handle
        assert info_class == TOKEN_USER_INFO_CLASS
        required = ctypes.sizeof(_TokenUser)
        needed_ref._obj.value = required
        if buf is None or length == 0:
            return 0
        token_user = ctypes.cast(buf, ctypes.POINTER(_TokenUser)).contents
        token_user.User.Sid = 0x3333
        token_user.User.Attributes = 0
        return 1

    def _convert_sid_to_string(self, sid_ptr, str_ptr_ref):
        assert sid_ptr == 0x3333
        str_ptr_ref._obj.value = self.sid_addr
        return 1

    def _convert_sddl(self, sddl, revision, sd_ref, size_ref):
        self.sddl_calls.append((sddl, revision))
        sd_ref._obj.value = self.sd_addr
        return 1

    def _get_sd_dacl(self, sd_ptr, present_ref, dacl_ref, defaulted_ref):
        assert sd_ptr.value == self.sd_addr
        present_ref._obj.value = 1
        dacl_ref._obj.value = self.dacl_addr
        defaulted_ref._obj.value = 0
        return 1

    def _set_named_security_info(self, path, obj_type, sec_info, owner, group, dacl, sacl):
        self.set_calls.append((path, obj_type, sec_info, owner, group, dacl.value, sacl))
        return self.set_status


@unittest.skipIf(os.name == 'nt', 'POSIX permission tests')
class PosixFileSecurityTests(unittest.TestCase):
    def test_existing_0644_credentials_key_tightened_to_0600_on_read(self):
        with tempfile.TemporaryDirectory() as root:
            data_dir = Path(root) / 'data'
            data_dir.mkdir(mode=0o755)
            os.chmod(data_dir, 0o755)
            key_path = data_dir / 'credentials.key'
            raw_key = Fernet.generate_key()
            key_path.write_bytes(raw_key)
            os.chmod(key_path, 0o644)
            self.assertEqual(key_path.stat().st_mode & 0o777, 0o644)

            observed_modes_before_read: list[int] = []
            original_read_bytes = Path.read_bytes

            def checked_read_bytes(path_obj: Path) -> bytes:
                if path_obj == key_path:
                    observed_modes_before_read.append(path_obj.stat().st_mode & 0o777)
                return original_read_bytes(path_obj)

            with patch.object(Path, 'read_bytes', checked_read_bytes):
                cipher = FileCredentialCipher(key_path, create=False)

            self.assertEqual(observed_modes_before_read, [0o600])
            self.assertEqual(key_path.stat().st_mode & 0o777, 0o600)
            self.assertEqual(data_dir.stat().st_mode & 0o777, 0o700)
            self.assertEqual(cipher.decrypt(cipher.encrypt(b'secret')), b'secret')

            # Also verify create=True tightens an existing 0644 key without replacing it.
            os.chmod(key_path, 0o644)
            reopened = FileCredentialCipher(key_path, create=True)
            self.assertEqual(key_path.stat().st_mode & 0o777, 0o600)
            self.assertEqual(key_path.read_bytes(), raw_key)
            self.assertEqual(reopened.decrypt(cipher.encrypt(b'same-key')), b'same-key')

    def test_atomic_write_json_sets_0600_calls_fsync_and_cleans_up_on_failure(self):
        with tempfile.TemporaryDirectory() as root:
            parent = Path(root) / 'private-dir'
            target = parent / 'state.json'

            with patch.object(file_security.os, 'fsync', wraps=os.fsync) as fsync_spy:
                atomic_write_json(target, {'token': '初值'}, indent=2, trailing_newline=True, private=True)

            fsync_spy.assert_called_once()
            self.assertEqual(parent.stat().st_mode & 0o777, 0o700)
            self.assertEqual(target.stat().st_mode & 0o777, 0o600)
            raw_text = target.read_text(encoding='utf-8')
            self.assertTrue(raw_text.endswith('\n'))
            self.assertEqual(json.loads(raw_text), {'token': '初值'})
            self.assertEqual([p.name for p in parent.iterdir()], ['state.json'])

            # Failure during os.replace leaves original intact and removes temp file.
            with patch.object(file_security.os, 'replace', side_effect=OSError('replace failed')):
                with self.assertRaises(OSError):
                    atomic_write_json(target, {'token': 'broken'}, private=True)
            self.assertEqual(json.loads(target.read_text(encoding='utf-8')), {'token': '初值'})
            self.assertEqual([p.name for p in parent.iterdir()], ['state.json'])

            # Failure during os.fsync leaves original intact and removes temp file.
            with patch.object(file_security.os, 'fsync', side_effect=OSError('fsync failed')):
                with self.assertRaises(OSError):
                    atomic_write_json(target, {'token': 'broken-fsync'}, private=True)
            self.assertEqual(json.loads(target.read_text(encoding='utf-8')), {'token': '初值'})
            self.assertEqual([p.name for p in parent.iterdir()], ['state.json'])

    def test_recharge_atomic_json_and_dfp_state_use_atomic_write_json(self):
        with tempfile.TemporaryDirectory() as root:
            recharge_file = Path(root) / 'recharge' / 'schedules.json'
            with patch.object(file_security.os, 'fsync', wraps=os.fsync) as fsync_spy:
                atomic_json(recharge_file, {'jobs': []})
            fsync_spy.assert_called_once()
            self.assertEqual(recharge_file.parent.stat().st_mode & 0o777, 0o700)
            self.assertEqual(recharge_file.stat().st_mode & 0o777, 0o600)

            with patch.object(file_security.os, 'replace', side_effect=OSError('disk full')):
                with self.assertRaises(OSError):
                    atomic_json(recharge_file, {'jobs': ['fail']})
            self.assertEqual([p.name for p in recharge_file.parent.iterdir()], ['schedules.json'])

            dfp_file = Path(root) / 'member-benefits' / 'dfp-state.json'
            with patch.object(file_security.os, 'fsync', wraps=os.fsync) as dfp_fsync:
                saved = _save_dfp_state(dfp_file, 'fp-1', 'c' * 45)
            self.assertTrue(saved)
            dfp_fsync.assert_called_once()
            self.assertEqual(dfp_file.stat().st_mode & 0o777, 0o600)
            self.assertTrue(dfp_file.read_text(encoding='utf-8').endswith('\n'))

            with patch.object(file_security.os, 'fsync', side_effect=OSError('io error')):
                with self.assertRaises(OSError):
                    _save_dfp_state(dfp_file, 'fp-1', 'd' * 45)
            self.assertEqual([p.name for p in dfp_file.parent.iterdir()], ['dfp-state.json'])

            control_file = Path(root) / 'desktop' / 'desktop-instance.json'
            with patch.object(file_security.os, 'fsync', wraps=os.fsync) as ctl_fsync:
                write_control_file(control_file, {'port': 5500, 'token': 'secret-bearer-v1'})
            ctl_fsync.assert_called_once()
            self.assertEqual(control_file.parent.stat().st_mode & 0o777, 0o700)
            self.assertEqual(control_file.stat().st_mode & 0o777, 0o600)
            self.assertEqual(json.loads(control_file.read_text(encoding='utf-8'))['token'], 'secret-bearer-v1')

            for hook in ('replace', 'fsync'):
                with patch.object(file_security.os, hook, side_effect=OSError(f'{hook} failed')):
                    with self.assertRaises(OSError):
                        write_control_file(control_file, {'port': 5500, 'token': 'leaked-temp-token'})
                self.assertEqual([p.name for p in control_file.parent.iterdir()], ['desktop-instance.json'])
                self.assertEqual(json.loads(control_file.read_text(encoding='utf-8'))['token'], 'secret-bearer-v1')

    def test_sqlite_wal_and_shm_tightened_to_0600_after_write(self):
        with tempfile.TemporaryDirectory() as root:
            db_path = Path(root) / 'accounts.sqlite3'
            storage = DatabaseLoginStorage(db_path)

            # Hold a read transaction open so SQLite retains -wal and -shm after write commits.
            with closing(sqlite3.connect(db_path)) as reader:
                reader.execute('BEGIN')
                reader.execute('SELECT COUNT(*) FROM account_sessions').fetchone()

                storage.save([{'id': 'acc-wal', 'phone': '13800138000', 'cookie': 'JSESSIONID=wal-secret'}])
                wal_path = db_path.with_name(db_path.name + '-wal')
                shm_path = db_path.with_name(db_path.name + '-shm')
                self.assertTrue(wal_path.exists(), 'WAL file must exist while reader holds snapshot')
                self.assertTrue(shm_path.exists(), 'SHM file must exist while reader holds snapshot')
                self.assertEqual(db_path.stat().st_mode & 0o777, 0o600)
                self.assertEqual(wal_path.stat().st_mode & 0o777, 0o600)
                self.assertEqual(shm_path.stat().st_mode & 0o777, 0o600)

                # Even if WAL/SHM were loosened externally, the next write re-tightens them.
                os.chmod(wal_path, 0o644)
                os.chmod(shm_path, 0o644)
                storage.save_update_check({'checked_at': '2026-11-27'})
                self.assertEqual(wal_path.stat().st_mode & 0o777, 0o600)
                self.assertEqual(shm_path.stat().st_mode & 0o777, 0o600)

    def test_tighten_private_path_missing_respects_ignore_missing_without_toctou(self):
        with tempfile.TemporaryDirectory() as root:
            missing = Path(root) / 'does-not-exist.dat'
            with patch.object(Path, 'exists', side_effect=AssertionError('must not call exists() before chmod()')):
                tighten_private_path(missing, is_dir=False, ignore_missing=True)
                with self.assertRaises(FileNotFoundError):
                    tighten_private_path(missing, is_dir=False, ignore_missing=False)

    def test_data_directory_and_runtime_paths_tighten_permissions(self):
        with tempfile.TemporaryDirectory() as root:
            source = Path(root) / 'old'
            target = Path(root) / 'new'
            source.mkdir(mode=0o755)
            with closing(sqlite3.connect(source / 'accounts.sqlite3')) as db:
                db.execute('CREATE TABLE account_sessions(login_id TEXT PRIMARY KEY, payload BLOB)')
                db.commit()
            (source / 'credentials.key').write_bytes(Fernet.generate_key())
            os.chmod(source / 'credentials.key', 0o644)

            report = migrate_data(source, target)
            self.assertEqual(target.stat().st_mode & 0o777, 0o700)
            self.assertEqual((target / 'accounts.sqlite3').stat().st_mode & 0o777, 0o600)
            self.assertEqual((target / 'credentials.key').stat().st_mode & 0o777, 0o600)
            backup_dir = Path(report['original_database_backup']).parent
            self.assertEqual(backup_dir.stat().st_mode & 0o777, 0o700)
            self.assertEqual((backup_dir / 'migration.json').stat().st_mode & 0o777, 0o600)

            loose_dir = Path(root) / 'loose-data'
            loose_dir.mkdir(mode=0o755)
            os.chmod(loose_dir, 0o755)
            subprocess.run(
                [sys.executable, '-c', 'from runtime_paths import prepare_runtime_data; prepare_runtime_data()'],
                env={**os.environ, 'LINGXI_DATA_DIR': str(loose_dir)},
                check=True,
            )
            self.assertEqual(loose_dir.stat().st_mode & 0o777, 0o700)


class WindowsAclMockTests(unittest.TestCase):
    def _run_mocked(self, path: Path, *, is_dir: bool, ignore_missing: bool = True, set_status: int = 0):
        fake = _FakeWin32Acl(set_status=set_status)
        with (
            patch.object(file_security.os, 'name', 'nt'),
            patch.object(file_security.ctypes, 'WinDLL', fake.win_dll, create=True),
            patch.object(file_security.ctypes, 'get_last_error', lambda: 0, create=True),
        ):
            tighten_private_path(path, is_dir=is_dir, ignore_missing=ignore_missing)
        return fake

    def test_directory_sddl_and_protected_dacl_flag_and_handle_cleanup(self):
        target = r'C:\Users\alice\AppData\Local\LingxiWorkspace\data'
        fake = self._run_mocked(target, is_dir=True, ignore_missing=False)

        self.assertEqual(
            fake.sddl_calls,
            [(f'D:P(A;OICI;FA;;;{fake.sid})(A;OICI;FA;;;SY)', SDDL_REVISION_1)],
        )
        self.assertEqual(
            fake.set_calls,
            [(
                target,
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
                None,
                None,
                fake.dacl_addr,
                None,
            )],
        )
        self.assertEqual(fake.closed_handles, [fake.token_handle])
        self.assertEqual(fake.freed_ptrs, [fake.sid_addr, fake.sd_addr])

    def test_file_sddl_and_protected_dacl_flag(self):
        target = r'C:\Users\alice\AppData\Local\LingxiWorkspace\data\desktop-instance.json'
        fake = self._run_mocked(target, is_dir=False, ignore_missing=False)

        self.assertEqual(
            fake.sddl_calls,
            [(f'D:P(A;;FA;;;{fake.sid})(A;;FA;;;SY)', SDDL_REVISION_1)],
        )
        self.assertEqual(
            fake.set_calls[0][2],
            DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
        )
        self.assertEqual(fake.closed_handles, [fake.token_handle])
        self.assertEqual(fake.freed_ptrs, [fake.sid_addr, fake.sd_addr])

    def test_fat32_exfat_unsupported_acl_errors_are_ignored(self):
        target = r'E:\portable\data'
        for code in (ERROR_NOT_SUPPORTED, ERROR_INVALID_FUNCTION):
            with self.subTest(winerror=code):
                fake = self._run_mocked(target, is_dir=True, ignore_missing=False, set_status=code)
                self.assertEqual(fake.closed_handles, [fake.token_handle])
                self.assertEqual(fake.freed_ptrs, [fake.sid_addr, fake.sd_addr])

    def test_missing_path_errors_respect_ignore_missing(self):
        target = r'C:\Users\alice\AppData\Local\LingxiWorkspace\data\accounts.sqlite3-wal'
        for code in (ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND):
            with self.subTest(winerror=code):
                fake = self._run_mocked(target, is_dir=False, ignore_missing=True, set_status=code)
                self.assertEqual(fake.closed_handles, [fake.token_handle])
                self.assertEqual(fake.freed_ptrs, [fake.sid_addr, fake.sd_addr])

                with self.assertRaises(FileNotFoundError) as raised:
                    self._run_mocked(target, is_dir=False, ignore_missing=False, set_status=code)
                self.assertEqual(getattr(raised.exception, 'winerror', None), code)

    def test_unexpected_win32_error_raises_and_releases_handles(self):
        fake = _FakeWin32Acl(set_status=5)  # ERROR_ACCESS_DENIED
        with (
            patch.object(file_security.os, 'name', 'nt'),
            patch.object(file_security.ctypes, 'WinDLL', fake.win_dll, create=True),
            patch.object(file_security.ctypes, 'get_last_error', lambda: 5, create=True),
        ):
            with self.assertRaises(OSError) as raised:
                tighten_private_path(r'C:\restricted\file', is_dir=False, ignore_missing=True)
        self.assertEqual(getattr(raised.exception, 'winerror', None), 5)
        self.assertEqual(fake.closed_handles, [fake.token_handle])
        self.assertEqual(fake.freed_ptrs, [fake.sid_addr, fake.sd_addr])


@unittest.skipUnless(os.name == 'nt', 'Windows NTFS only')
class RealWindowsNtfsAclTests(unittest.TestCase):
    def test_real_ntfs_protected_dacl_strips_inheritance(self):
        with tempfile.TemporaryDirectory() as root:
            private_dir = Path(root) / 'private'
            private_dir.mkdir()
            tighten_private_path(private_dir, is_dir=True, ignore_missing=False)
            secret_file = private_dir / 'desktop-instance.json'
            atomic_write_json(secret_file, {'token': 'ntfs-check'}, private=True)

            # Verify no inherited ACE markers "(I)" remain and current user can read the file.
            self.assertEqual(json.loads(secret_file.read_text(encoding='utf-8')), {'token': 'ntfs-check'})
            dir_acl = subprocess.run(['icacls', str(private_dir)], capture_output=True, text=True, check=True).stdout
            file_acl = subprocess.run(['icacls', str(secret_file)], capture_output=True, text=True, check=True).stdout
            self.assertNotIn('(I)', dir_acl)
            self.assertNotIn('(I)', file_acl)


if __name__ == '__main__':
    unittest.main()
