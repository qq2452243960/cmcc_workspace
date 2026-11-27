"""Unit and cross-platform mock tests for R-H11 (U3): master-key split-encryption guard."""
from __future__ import annotations

from contextlib import closing
import os
from pathlib import Path
import re
import secrets
import sqlite3
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from workspace.accounts import credential_protection, macos_keychain, storage as account_storage
from workspace.accounts.credential_protection import LoginStorageError, _android_vault, _dpapi
from workspace.accounts.storage import DatabaseLoginStorage


class _FakeAndroidCredentialVault:
    """In-memory Python mirror of CredentialVault.java for Linux-hosted Android tests."""

    ALIAS = 'lingxi-accounts-v1'

    def __init__(self):
        self.keys: dict[str, bytes] = {}
        self.encrypt_calls: list[tuple[int, bool]] = []
        self.decrypt_calls: list[int] = []

    def _key(self, create: bool) -> bytes:
        if self.ALIAS not in self.keys:
            if not create:
                raise RuntimeError('java.lang.IllegalStateException: 主密钥不存在，无法解密或覆盖现有加密数据')
            self.keys[self.ALIAS] = AESGCM.generate_key(bit_length=256)
        return self.keys[self.ALIAS]

    def encrypt(self, plain: bytes, create: bool = True) -> bytes:
        self.encrypt_calls.append((len(plain), create))
        key = self._key(create)
        iv = secrets.token_bytes(12)
        return iv + AESGCM(key).encrypt(iv, plain, None)

    def decrypt(self, encrypted: bytes) -> bytes:
        self.decrypt_calls.append(-1 if encrypted is None else len(encrypted))
        if encrypted is None or len(encrypted) < 28:
            raise RuntimeError('java.lang.IllegalArgumentException: 加密内容长度无效')
        key = self._key(False)
        try:
            return AESGCM(key).decrypt(encrypted[:12], encrypted[12:], None)
        except InvalidTag as error:
            raise RuntimeError('javax.crypto.AEADBadTagException: Tag mismatch') from error


class MacOSKeychainVaultGuardTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.path = Path(self.directory.name) / 'accounts.sqlite3'
        self.keychain = Mock()
        self.keychain.read.return_value = None

        def add_key(key: bytes) -> bool:
            self.keychain.read.return_value = key
            return True

        self.keychain.add.side_effect = add_key
        self.enterContext(patch.object(account_storage, 'sys', SimpleNamespace(platform='darwin')))
        self.enterContext(patch.object(account_storage, 'os', SimpleNamespace(name='posix', environ={})))
        self.enterContext(patch.object(macos_keychain, '_keychain', return_value=self.keychain))

    def test_empty_db_creates_key_once_then_forbids_recreation_if_key_vanishes(self):
        storage = DatabaseLoginStorage(self.path)
        self.assertTrue(storage._allow_key_create)
        self.keychain.read.assert_not_called()
        self.keychain.add.assert_not_called()

        storage.save_activity_data('demo-activity', {'step': 1})
        self.assertFalse(storage._allow_key_create)
        self.keychain.add.assert_called_once()

        # Subsequent writes reuse the existing key without calling keychain.add again.
        storage.save_credentials('demo-scope', 'login-1', {'token': 'abc'})
        self.keychain.add.assert_called_once()
        self.assertEqual(storage.load_credentials('demo-scope', 'login-1'), {'token': 'abc'})

        # If the Keychain key vanishes mid-process, further saves must NOT recreate it.
        self.keychain.read.return_value = None
        with self.assertRaisesRegex(LoginStorageError, '找不到凭据加密密钥'):
            storage.save_activity_data('demo-activity', {'step': 2})
        with self.assertRaisesRegex(LoginStorageError, '找不到凭据加密密钥'):
            storage.load_activity_data('demo-activity')
        self.keychain.add.assert_called_once()

    def test_existing_db_with_missing_key_raises_on_load_and_save_without_creating_key(self):
        scenarios = (
            'account_sessions',
            'activity_state',
            'credential_sessions',
            'coupon_use_data',
            'access_security_enc_text',
            'access_security_legacy_bytes',
        )
        for scenario in scenarios:
            with self.subTest(scenario=scenario), tempfile.TemporaryDirectory() as folder:
                db_path = Path(folder) / 'accounts.sqlite3'
                self.keychain.read.return_value = None
                self.keychain.add.reset_mock()

                initial = DatabaseLoginStorage(db_path)
                if scenario == 'account_sessions':
                    initial.save([{'id': 'acc-1', 'phone': '19900000001', 'cookie': 'c=1'}])
                elif scenario == 'activity_state':
                    initial.save_activity_data('demo', {'ready': True})
                elif scenario == 'credential_sessions':
                    initial.save_credentials('scope-a', 'acc-1', {'token': 't1'})
                elif scenario == 'coupon_use_data':
                    initial.save_coupon_use_data({'orders': ['o1']})
                elif scenario == 'access_security_enc_text':
                    initial.save_access_security({'password_hash': 'h', 'secret': 's', 'revision': 'r'})
                elif scenario == 'access_security_legacy_bytes':
                    legacy_blob = initial.protect(b'{"password_hash":"h","secret":"s","revision":"r"}')
                    with closing(sqlite3.connect(db_path)) as conn, conn:
                        conn.execute('INSERT INTO access_security(id, payload) VALUES(1, ?)', (legacy_blob,))

                self.keychain.add.assert_called_once()
                self.keychain.read.return_value = None
                self.keychain.read.reset_mock()
                self.keychain.add.reset_mock()

                # Lazy binding: opening DatabaseLoginStorage must NOT hit Keychain yet.
                reopened = DatabaseLoginStorage(db_path)
                self.assertFalse(reopened._allow_key_create)
                self.keychain.read.assert_not_called()
                self.keychain.add.assert_not_called()

                # Both load_* and save_* must fail with LoginStorageError and NEVER call keychain.add.
                if scenario == 'account_sessions':
                    with self.assertRaises(LoginStorageError):
                        reopened.load()
                elif scenario == 'activity_state':
                    with self.assertRaises(LoginStorageError):
                        reopened.load_activity_data('demo')
                elif scenario == 'credential_sessions':
                    with self.assertRaises(LoginStorageError):
                        reopened.load_credentials('scope-a', 'acc-1')
                elif scenario == 'coupon_use_data':
                    with self.assertRaises(LoginStorageError):
                        reopened.load_coupon_use_data()
                else:
                    with self.assertRaises(LoginStorageError):
                        reopened.load_access_security()

                with self.assertRaises(LoginStorageError):
                    reopened.save([{'id': 'acc-2', 'phone': '19900000002', 'cookie': 'c=2'}])
                with self.assertRaises(LoginStorageError):
                    reopened.save_activity_data('demo', {'ready': False})
                with self.assertRaises(LoginStorageError):
                    reopened.save_access_security({'password_hash': 'new', 'secret': 's2', 'revision': 'r2'})
                self.keychain.add.assert_not_called()

    def test_legacy_plaintext_access_security_still_allows_initial_key_creation(self):
        with closing(sqlite3.connect(self.path)) as conn, conn:
            conn.execute('CREATE TABLE access_security (id INTEGER PRIMARY KEY CHECK(id=1), payload TEXT NOT NULL)')
            conn.execute('INSERT INTO access_security(id, payload) VALUES(1, ?)', ('{"password_hash":""}',))

        storage = DatabaseLoginStorage(self.path)
        self.assertTrue(storage._allow_key_create)
        storage.save_access_security({'password_hash': 'hashed', 'secret': 'sec', 'revision': 'rev'})
        self.assertFalse(storage._allow_key_create)
        self.keychain.add.assert_called_once()

    def test_macos_crypt_credentials_respects_create_flag_and_decrypt(self):
        with self.assertRaises(macos_keychain.KeychainError):
            macos_keychain.crypt_credentials(b'secret', decrypt=False, create=False)
        self.keychain.add.assert_not_called()

        fake_cipher = macos_keychain._FORMAT + (b'\x00' * (macos_keychain._NONCE_SIZE + macos_keychain._TAG_SIZE))
        with self.assertRaises(macos_keychain.KeychainError):
            macos_keychain.crypt_credentials(fake_cipher, decrypt=True, create=True)
        self.keychain.add.assert_not_called()


class AndroidCredentialVaultGuardTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.path = Path(self.directory.name) / 'accounts.sqlite3'
        self.vault = _FakeAndroidCredentialVault()
        fake_java = SimpleNamespace(
            jclass=lambda name: self.vault if name == 'cn.pppyl.lingxiworkspace.CredentialVault' else None
        )
        self.enterContext(patch.dict(sys.modules, {'java': fake_java}))
        self.enterContext(patch.dict(os.environ, {'LINGXI_ANDROID': '1'}))

    def test_android_empty_db_creates_key_once_then_passes_create_false(self):
        storage = DatabaseLoginStorage(self.path)
        self.assertTrue(storage._allow_key_create)
        self.assertEqual(self.vault.encrypt_calls, [])
        self.assertEqual(self.vault.keys, {})

        storage.save_credentials('scope-1', 'login-1', {'token': 'alpha'})
        self.assertFalse(storage._allow_key_create)
        self.assertEqual([c[1] for c in self.vault.encrypt_calls], [True])
        self.assertIn(self.vault.ALIAS, self.vault.keys)

        storage.save_activity_data('act-1', {'count': 2})
        self.assertEqual([c[1] for c in self.vault.encrypt_calls], [True, False])
        self.assertEqual(storage.load_credentials('scope-1', 'login-1'), {'token': 'alpha'})
        self.assertEqual(storage.load_activity_data('act-1'), {'count': 2})

    def test_android_existing_db_passes_create_false_and_never_creates_missing_key(self):
        for scenario in ('account_sessions', 'activity_state', 'access_security_enc', 'access_security_bytes'):
            with self.subTest(scenario=scenario), tempfile.TemporaryDirectory() as folder:
                db_path = Path(folder) / 'accounts.sqlite3'
                self.vault.keys.clear()
                self.vault.encrypt_calls.clear()
                self.vault.decrypt_calls.clear()

                initial = DatabaseLoginStorage(db_path)
                if scenario == 'account_sessions':
                    initial.save([{'id': 'acc-1', 'phone': '19900000001', 'cookie': 'c=1'}])
                elif scenario == 'activity_state':
                    initial.save_activity_data('demo', {'ok': True})
                elif scenario == 'access_security_enc':
                    initial.save_access_security({'password_hash': 'h', 'secret': 's', 'revision': 'r'})
                else:
                    blob = initial.protect(b'{"password_hash":"h","secret":"s","revision":"r"}')
                    with closing(sqlite3.connect(db_path)) as conn, conn:
                        conn.execute('INSERT INTO access_security(id, payload) VALUES(1, ?)', (blob,))

                # Wipe keystore alias to simulate key loss after OS/backup restore.
                self.vault.keys.clear()
                self.vault.encrypt_calls.clear()
                self.vault.decrypt_calls.clear()

                reopened = DatabaseLoginStorage(db_path)
                self.assertFalse(reopened._allow_key_create)
                self.assertEqual(self.vault.encrypt_calls, [])
                self.assertEqual(self.vault.decrypt_calls, [])

                if scenario == 'account_sessions':
                    with self.assertRaisesRegex(LoginStorageError, '主密钥不存在'):
                        reopened.load()
                elif scenario == 'activity_state':
                    with self.assertRaisesRegex(LoginStorageError, '主密钥不存在'):
                        reopened.load_activity_data('demo')
                else:
                    with self.assertRaisesRegex(LoginStorageError, '主密钥不存在'):
                        reopened.load_access_security()

                with self.assertRaisesRegex(LoginStorageError, '主密钥不存在'):
                    reopened.save_activity_data('demo', {'ok': False})
                with self.assertRaisesRegex(LoginStorageError, '主密钥不存在'):
                    reopened.save([{'id': 'acc-2', 'phone': '19900000002', 'cookie': 'c=2'}])

                # All encrypt attempts on reopened DB passed create=False and never created a key.
                self.assertTrue(self.vault.encrypt_calls)
                self.assertTrue(all(create is False for _, create in self.vault.encrypt_calls))
                self.assertEqual(self.vault.keys, {})

    def test_java_exceptions_wrapped_into_login_storage_error_everywhere(self):
        # Short ciphertext (< 28 bytes) rejected and wrapped without creating a key.
        for short_payload in (b'', b'short', b'x' * 27):
            with self.subTest(length=len(short_payload)):
                with self.assertRaisesRegex(LoginStorageError, '加密内容长度无效') as ctx:
                    _android_vault(short_payload, decrypt=True)
                self.assertIsInstance(ctx.exception.__cause__, RuntimeError)
                with self.assertRaisesRegex(LoginStorageError, '加密内容长度无效'):
                    _dpapi(short_payload, decrypt=True)
        self.assertEqual(self.vault.keys, {})

        # Arbitrary Java exceptions from encrypt/decrypt are wrapped in both storage.py and credential_protection.py.
        broken_vault = Mock()
        broken_vault.encrypt.side_effect = RuntimeError('java.security.KeyStoreException: keystore locked')
        broken_vault.decrypt.side_effect = RuntimeError('javax.crypto.AEADBadTagException: bad tag')
        fake_java = SimpleNamespace(jclass=lambda _name: broken_vault)
        with patch.dict(sys.modules, {'java': fake_java}):
            with self.assertRaisesRegex(LoginStorageError, 'keystore locked') as enc_ctx:
                _dpapi(b'plain', decrypt=False, create=False)
            self.assertIsInstance(enc_ctx.exception.__cause__, RuntimeError)
            broken_vault.encrypt.assert_called_once_with(b'plain', False)

            with self.assertRaisesRegex(LoginStorageError, 'bad tag') as dec_ctx:
                _dpapi(b'x' * 32, decrypt=True)
            self.assertIsInstance(dec_ctx.exception.__cause__, RuntimeError)

            storage = DatabaseLoginStorage(self.path)
            with self.assertRaisesRegex(LoginStorageError, 'keystore locked'):
                storage.save_activity_data('demo', {'a': 1})
            with self.assertRaisesRegex(LoginStorageError, 'bad tag'):
                storage.unprotect(b'x' * 32)

        # Existing LoginStorageError passes through unchanged.
        passthrough = Mock()
        passthrough.encrypt.side_effect = LoginStorageError('exact-passthrough-error')
        with patch.dict(sys.modules, {'java': SimpleNamespace(jclass=lambda _name: passthrough)}):
            with self.assertRaisesRegex(LoginStorageError, '^exact-passthrough-error$'):
                _android_vault(b'plain', decrypt=False, create=True)


@unittest.skipUnless(sys.platform.startswith('linux'), 'Linux FileCredentialCipher guard')
class LinuxHasDataGuardTests(unittest.TestCase):
    def test_missing_key_refuses_creation_for_legacy_bytes_and_enc_access_security(self):
        for legacy_bytes in (False, True):
            with self.subTest(legacy_bytes=legacy_bytes), tempfile.TemporaryDirectory() as folder:
                db_path = Path(folder) / 'accounts.sqlite3'
                key_path = Path(folder) / 'credentials.key'
                storage = DatabaseLoginStorage(db_path)
                if legacy_bytes:
                    blob = storage.protect(b'{"password_hash":"h","secret":"s","revision":"r"}')
                    with closing(sqlite3.connect(db_path)) as conn, conn:
                        conn.execute('INSERT INTO access_security(id, payload) VALUES(1, ?)', (blob,))
                else:
                    storage.save_access_security({'password_hash': 'h', 'secret': 's', 'revision': 'r'})
                key_path.unlink()

                with self.assertRaises(LoginStorageError):
                    DatabaseLoginStorage(db_path)
                self.assertFalse(key_path.exists())


class CredentialVaultJavaStaticInspectionTests(unittest.TestCase):
    def test_credential_vault_java_enforces_create_flag_and_min_length(self):
        java_path = (
            Path(__file__).resolve().parent.parent
            / 'android/app/src/main/java/cn/pppyl/lingxiworkspace/CredentialVault.java'
        )
        source = java_path.read_text(encoding='utf-8')

        # 1. key(boolean create) exists and legacy zero-arg key() is removed.
        self.assertRegex(source, r'private\s+static\s+synchronized\s+SecretKey\s+key\s*\(\s*boolean\s+create\s*\)')
        self.assertNotRegex(source, r'\bSecretKey\s+key\s*\(\s*\)')
        self.assertIn('!store.containsAlias(ALIAS)', source)
        self.assertIn('throw new IllegalStateException("主密钥不存在，无法解密或覆盖现有加密数据")', source)

        # Guard check must appear BEFORE KeyGenerator.generateKey().
        guard_pos = source.index('throw new IllegalStateException("主密钥不存在，无法解密或覆盖现有加密数据")')
        keygen_pos = source.index('generator.generateKey()')
        self.assertLess(guard_pos, keygen_pos)

        # 2. encrypt(byte[] plain) delegates to encrypt(plain, true); encrypt(byte[] plain, boolean create) calls key(create).
        self.assertRegex(
            source,
            r'public\s+static\s+byte\[\]\s+encrypt\s*\(\s*byte\[\]\s+plain\s*\)\s+throws\s+Exception\s*\{\s*return\s+encrypt\s*\(\s*plain\s*,\s*true\s*\)\s*;\s*\}',
        )
        self.assertRegex(
            source,
            r'public\s+static\s+byte\[\]\s+encrypt\s*\(\s*byte\[\]\s+plain\s*,\s*boolean\s+create\s*\)',
        )
        self.assertIn('key(create)', source)

        # 3. decrypt(byte[] encrypted) checks null / < 28 bytes BEFORE calling key(false).
        decrypt_match = re.search(
            r'public\s+static\s+byte\[\]\s+decrypt\s*\(\s*byte\[\]\s+encrypted\s*\)\s+throws\s+Exception\s*\{',
            source,
        )
        self.assertIsNotNone(decrypt_match)
        depth = 0
        start = decrypt_match.start()
        end = start
        for idx in range(decrypt_match.end() - 1, len(source)):
            if source[idx] == '{':
                depth += 1
            elif source[idx] == '}':
                depth -= 1
                if depth == 0:
                    end = idx + 1
                    break
        decrypt_body = source[start:end]
        self.assertIn('encrypted == null || encrypted.length < 28', decrypt_body)
        self.assertIn('throw new IllegalArgumentException("加密内容长度无效")', decrypt_body)
        self.assertIn('key(false)', decrypt_body)
        self.assertNotIn('key(true)', decrypt_body)
        self.assertLess(
            decrypt_body.index('encrypted.length < 28'),
            decrypt_body.index('key(false)'),
        )


if __name__ == '__main__':
    unittest.main()
