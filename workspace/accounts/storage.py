"""SQLite account storage with credentials encrypted by the local platform."""
from __future__ import annotations

import base64
from contextlib import contextmanager
import json
import os
from pathlib import Path
import sqlite3
import sys
from threading import RLock

from workspace.accounts.credential_protection import FileCredentialCipher, LoginStorageError, _android_vault, _dpapi
from workspace.file_security import tighten_private_path

_ENCRYPTED_TEXT_PREFIX = 'enc:'
_STORAGE_ERRORS = (sqlite3.Error, OSError, ValueError, TypeError, UnicodeError)
_ENCRYPTED_TABLES = (
    'account_sessions', 'lingxi_tasks', 'checkin_data', 'monthly_coupon_data',
    'star_day_data', 'activity_state', 'credential_sessions', 'platform_registry', 'coupon_use_data',
)


def _crypt_credentials(data: bytes, *, decrypt=False, create=True) -> bytes:
    if os.environ.get('LINGXI_ANDROID') == '1':
        return _android_vault(data, decrypt=decrypt, create=create)
    if sys.platform == 'darwin':
        from .macos_keychain import KeychainError, crypt_credentials
        try:
            return crypt_credentials(data, decrypt=decrypt, create=create)
        except KeychainError as error:
            raise LoginStorageError(str(error)) from error
    if os.name != 'nt':
        raise LoginStorageError('当前系统不支持本机凭据加密，账号仅保留在内存中。')
    return _dpapi(data, decrypt=decrypt)


class DatabaseLoginStorage:
    def __init__(self, path, *, protect=None, unprotect=None):
        self.path = Path(path)
        self._allow_key_create = False
        self.protect = protect or self._protect_default
        self.unprotect = unprotect or self._unprotect_default
        self.lock = RLock()
        self._conn: sqlite3.Connection | None = None
        try:
            self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            tighten_private_path(self.path.parent, is_dir=True, ignore_missing=True)
            with self.lock, self._connect() as connection:
                connection.execute('BEGIN IMMEDIATE')
                try:
                    connection.execute('CREATE TABLE IF NOT EXISTS account_sessions '
                        '(login_id TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT "", phone_masked TEXT NOT NULL DEFAULT "", '
                        'payload BLOB NOT NULL, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)')
                    columns = {row[1] for row in connection.execute('PRAGMA table_info(account_sessions)')}
                    for column in ('name', 'phone_masked'):
                        if column not in columns:
                            connection.execute(f'ALTER TABLE account_sessions ADD COLUMN {column} TEXT NOT NULL DEFAULT ""')
                    connection.execute('CREATE TABLE IF NOT EXISTS activity_accounts '
                        '(account_id TEXT PRIMARY KEY, name TEXT NOT NULL, pool_login_id TEXT NOT NULL, phone_masked TEXT NOT NULL)')
                    connection.execute('CREATE TABLE IF NOT EXISTS lingxi_tasks '
                        '(task_id TEXT PRIMARY KEY, payload BLOB NOT NULL)')
                    connection.execute('CREATE TABLE IF NOT EXISTS lingxi_settings '
                        '(id INTEGER PRIMARY KEY CHECK(id=1), concurrency INTEGER NOT NULL CHECK(concurrency BETWEEN 1 AND 1024))')
                    connection.execute('CREATE TABLE IF NOT EXISTS checkin_data '
                        '(id INTEGER PRIMARY KEY CHECK(id=1), payload BLOB NOT NULL)')
                    connection.execute('CREATE TABLE IF NOT EXISTS monthly_coupon_data '
                        '(id INTEGER PRIMARY KEY CHECK(id=1), payload BLOB NOT NULL)')
                    connection.execute('CREATE TABLE IF NOT EXISTS star_day_data '
                        '(id INTEGER PRIMARY KEY CHECK(id=1), payload BLOB NOT NULL)')
                    connection.execute('CREATE TABLE IF NOT EXISTS activity_state '
                        '(platform_id TEXT PRIMARY KEY, payload BLOB NOT NULL)')
                    connection.execute('CREATE TABLE IF NOT EXISTS credential_sessions '
                        '(scope TEXT NOT NULL, login_id TEXT NOT NULL, payload BLOB NOT NULL, PRIMARY KEY(scope,login_id))')
                    connection.execute('CREATE TABLE IF NOT EXISTS platform_registry '
                        '(id INTEGER PRIMARY KEY CHECK(id=1), payload BLOB NOT NULL)')
                    connection.execute('CREATE TABLE IF NOT EXISTS coupon_use_data '
                        '(id INTEGER PRIMARY KEY CHECK(id=1), payload BLOB NOT NULL)')
                    connection.execute('CREATE TABLE IF NOT EXISTS access_security '
                        '(id INTEGER PRIMARY KEY CHECK(id=1), payload TEXT NOT NULL)')
                    connection.execute('CREATE TABLE IF NOT EXISTS update_check '
                        '(id INTEGER PRIMARY KEY CHECK(id=1), payload TEXT NOT NULL)')
                    connection.execute('CREATE TABLE IF NOT EXISTS network_settings '
                        '(id INTEGER PRIMARY KEY CHECK(id=1), payload TEXT NOT NULL)')
                    access_row = connection.execute('SELECT payload FROM access_security WHERE id=1').fetchone()
                    has_encrypted_access = bool(
                        access_row and (
                            isinstance(access_row[0], bytes)
                            or (isinstance(access_row[0], str) and access_row[0].startswith(_ENCRYPTED_TEXT_PREFIX))
                        )
                    )
                    has_data = has_encrypted_access or any(
                        connection.execute(f'SELECT 1 FROM {table} LIMIT 1').fetchone()
                        for table in _ENCRYPTED_TABLES
                    )
                    connection.execute('COMMIT')
                except BaseException:
                    try:
                        if connection.in_transaction:
                            connection.execute('ROLLBACK')
                    except sqlite3.Error:
                        self._reset_connection()
                    raise
                self._allow_key_create = not has_data
                if (sys.platform.startswith('linux') and os.environ.get('LINGXI_ANDROID') != '1'
                        and (protect is None or unprotect is None)):
                    cipher = FileCredentialCipher(self.path.parent/'credentials.key', create=not has_data)
                    self.protect = protect or cipher.encrypt
                    self.unprotect = unprotect or cipher.decrypt
                    self._allow_key_create = False
            self._tighten_database_files()
        except LoginStorageError:
            self.close()
            raise
        except _STORAGE_ERRORS as error:
            self.close()
            raise LoginStorageError('无法打开本机账号数据库，请检查目录权限或数据库是否损坏。') from error

    def _open_connection(self) -> sqlite3.Connection:
        connection = sqlite3.connect(
            self.path,
            timeout=5,
            isolation_level=None,
            check_same_thread=False,
        )
        try:
            connection.execute('PRAGMA busy_timeout=5000')
            connection.execute('PRAGMA journal_mode=WAL')
            connection.execute('PRAGMA synchronous=NORMAL')
        except BaseException:
            connection.close()
            raise
        return connection

    def _reset_connection(self) -> None:
        conn = getattr(self, '_conn', None)
        self._conn = None
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass

    def _get_connection(self) -> sqlite3.Connection:
        if self._conn is not None:
            try:
                _ = self._conn.in_transaction
                return self._conn
            except sqlite3.Error:
                self._reset_connection()
        self._conn = self._open_connection()
        self._tighten_database_files()
        return self._conn

    def close(self) -> None:
        lock = getattr(self, 'lock', None)
        if lock is None:
            self._reset_connection()
            return
        with lock:
            self._reset_connection()

    def __del__(self) -> None:
        try:
            self.close()
        except Exception:
            pass

    def _protect_default(self, data: bytes) -> bytes:
        if not self._allow_key_create:
            return _crypt_credentials(data, decrypt=False, create=False)
        with self.lock:
            allow_create = self._allow_key_create
            encrypted = _crypt_credentials(data, decrypt=False, create=allow_create)
            self._allow_key_create = False
            return encrypted

    def _unprotect_default(self, data: bytes) -> bytes:
        return _crypt_credentials(data, decrypt=True, create=False)

    def _tighten_database_files(self) -> None:
        for suffix in ('', '-wal', '-shm'):
            tighten_private_path(
                self.path.with_name(self.path.name + suffix),
                is_dir=False,
                ignore_missing=True,
            )

    @contextmanager
    def _connect(self):
        with self.lock:
            connection = self._get_connection()
            try:
                yield connection
            except sqlite3.Error:
                if self._conn is connection:
                    self._reset_connection()
                raise
            except BaseException:
                try:
                    if self._conn is connection and connection.in_transaction:
                        connection.execute('ROLLBACK')
                except sqlite3.Error:
                    self._reset_connection()
                raise

    @contextmanager
    def _read_tx(self, message: str):
        try:
            with self.lock, self._connect() as connection:
                yield connection
        except LoginStorageError:
            raise
        except _STORAGE_ERRORS as error:
            raise LoginStorageError(message) from error

    @contextmanager
    def _write_tx(self, message: str):
        try:
            with self.lock, self._connect() as connection:
                connection.execute('BEGIN IMMEDIATE')
                try:
                    yield connection
                    connection.execute('COMMIT')
                except BaseException:
                    try:
                        if connection.in_transaction:
                            connection.execute('ROLLBACK')
                    except sqlite3.Error:
                        self._reset_connection()
                    raise
                self._tighten_database_files()
        except LoginStorageError:
            raise
        except _STORAGE_ERRORS as error:
            raise LoginStorageError(message) from error

    def _encrypt_json(self, data) -> bytes:
        encrypted = self.protect(json.dumps(data, ensure_ascii=False).encode('utf-8'))
        if not isinstance(encrypted, (bytes, bytearray)):
            raise TypeError('encrypted payload must be bytes')
        return bytes(encrypted)

    def _decrypt_json(self, payload):
        decrypted = self.unprotect(payload)
        if not isinstance(decrypted, (bytes, bytearray)):
            raise TypeError('decrypted payload must be bytes')
        return json.loads(bytes(decrypted).decode('utf-8'))

    def load_activity_data(self, platform_id):
        with self._read_tx('活动数据读取失败，已保留原数据库。') as connection:
            row = connection.execute('SELECT payload FROM activity_state WHERE platform_id=?', (platform_id,)).fetchone()
            return self._decrypt_json(row[0]) if row else None

    def load_access_security(self):
        with self._read_tx('访问安全配置读取失败，已保留原数据库。') as connection:
            row = connection.execute('SELECT payload FROM access_security WHERE id=1').fetchone()
            if not row:
                return None
            raw = row[0]
            if isinstance(raw, bytes):
                return self._decrypt_json(raw)
            if isinstance(raw, str) and raw.startswith(_ENCRYPTED_TEXT_PREFIX):
                return self._decrypt_json(base64.b64decode(raw[len(_ENCRYPTED_TEXT_PREFIX):]))
            return json.loads(raw)

    def save_access_security(self, data):
        with self._write_tx('访问安全配置保存失败，请检查数据库权限。') as connection:
            encoded = _ENCRYPTED_TEXT_PREFIX + base64.b64encode(self._encrypt_json(data)).decode('ascii')
            connection.execute('INSERT INTO access_security(id,payload) VALUES(1,?) '
                'ON CONFLICT(id) DO UPDATE SET payload=excluded.payload', (encoded,))

    def load_update_check(self):
        with self._read_tx('版本检查记录读取失败，已保留原数据库。') as connection:
            row = connection.execute('SELECT payload FROM update_check WHERE id=1').fetchone()
            return json.loads(row[0]) if row else None

    def load_network_settings(self):
        with self._read_tx('网络监听配置读取失败，已保留原数据库。') as connection:
            row = connection.execute('SELECT payload FROM network_settings WHERE id=1').fetchone()
            return json.loads(row[0]) if row else None

    def save_network_settings(self, data):
        with self._write_tx('网络监听配置保存失败，请稍后重试。') as connection:
            payload = json.dumps(data)
            connection.execute('INSERT INTO network_settings(id,payload) VALUES(1,?) '
                'ON CONFLICT(id) DO UPDATE SET payload=excluded.payload', (payload,))

    def save_update_check(self, data):
        with self._write_tx('版本检查记录保存失败，请稍后重试。') as connection:
            payload = json.dumps(data, ensure_ascii=False)
            connection.execute('INSERT INTO update_check(id,payload) VALUES(1,?) '
                'ON CONFLICT(id) DO UPDATE SET payload=excluded.payload', (payload,))

    def credential_scopes(self, login_id):
        """List realm names only, so compatible legacy sessions can be reused."""
        with self._read_tx('活动凭据索引读取失败，已保留原数据库。') as connection:
            return [row[0] for row in connection.execute(
                'SELECT scope FROM credential_sessions WHERE login_id=?', (login_id,))]

    def load_credentials(self, scope, login_id):
        with self._read_tx('活动凭据读取失败，已保留原数据库。') as connection:
            row = connection.execute('SELECT payload FROM credential_sessions WHERE scope=? AND login_id=?', (scope, login_id)).fetchone()
            return self._decrypt_json(row[0]) if row else None

    def save_credentials(self, scope, login_id, data):
        with self._write_tx('活动凭据保存失败，本次未提交。') as connection:
            payload = self._encrypt_json(data)
            connection.execute('INSERT INTO credential_sessions(scope,login_id,payload) VALUES(?,?,?) '
                'ON CONFLICT(scope,login_id) DO UPDATE SET payload=excluded.payload', (scope, login_id, payload))

    def delete_credentials(self, login_id=None, scope=None, *, scope_prefix=None):
        with self._write_tx('活动凭据清理失败。') as connection:
            connection.execute('DELETE FROM credential_sessions WHERE (? IS NULL OR login_id=?) '
                               'AND (? IS NULL OR scope=?) AND (? IS NULL OR substr(scope,1,length(?))=?)',
                               (login_id, login_id, scope, scope, scope_prefix, scope_prefix, scope_prefix))

    def save_activity_data(self, platform_id, data):
        with self._write_tx('活动数据保存失败，本次未提交。') as connection:
            payload = self._encrypt_json(data)
            connection.execute('INSERT INTO activity_state(platform_id,payload) VALUES(?,?) '
                'ON CONFLICT(platform_id) DO UPDATE SET payload=excluded.payload', (platform_id, payload))

    def delete_activity_data(self, platform_id):
        with self._write_tx('活动数据清理失败，账号数据未受影响。') as connection:
            connection.execute('DELETE FROM activity_state WHERE platform_id=?', (platform_id,))

    def activity_data_keys(self, prefix: str | None = None) -> list[str]:
        with self._read_tx('活动数据索引读取失败，已保留原数据库。') as connection:
            if prefix is None:
                rows = connection.execute('SELECT platform_id FROM activity_state ORDER BY platform_id').fetchall()
            else:
                if not isinstance(prefix, str):
                    raise TypeError('prefix must be str or None')
                rows = connection.execute(
                    'SELECT platform_id FROM activity_state WHERE substr(platform_id,1,length(?))=? ORDER BY platform_id',
                    (prefix, prefix),
                ).fetchall()
            return [row[0] for row in rows]

    def delete_activity_data_prefix(self, prefix: str) -> None:
        with self._write_tx('活动数据清理失败，账号数据未受影响。') as connection:
            if not isinstance(prefix, str) or not prefix:
                raise ValueError('prefix must be a non-empty str')
            connection.execute(
                'DELETE FROM activity_state WHERE substr(platform_id,1,length(?))=?',
                (prefix, prefix),
            )

    def load_platform_registry(self):
        with self._read_tx('平台管理记录读取失败，已保留原数据库。') as connection:
            row = connection.execute('SELECT payload FROM platform_registry WHERE id=1').fetchone()
            return self._decrypt_json(row[0]) if row else None

    def save_platform_registry(self, data):
        with self._write_tx('平台管理记录保存失败，请稍后重试。') as connection:
            payload = self._encrypt_json(data)
            connection.execute('INSERT INTO platform_registry(id,payload) VALUES(1,?) '
                'ON CONFLICT(id) DO UPDATE SET payload=excluded.payload', (payload,))

    def load_checkin_data(self):
        with self._read_tx('签到数据读取失败，已保留原数据库。') as connection:
            row = connection.execute('SELECT payload FROM checkin_data WHERE id=1').fetchone()
            return self._decrypt_json(row[0]) if row else None

    def load_coupon_use_data(self):
        with self._read_tx('卡券使用记录读取失败，已保留原数据库。') as connection:
            row = connection.execute('SELECT payload FROM coupon_use_data WHERE id=1').fetchone()
            return self._decrypt_json(row[0]) if row else None

    def save_coupon_use_data(self, data):
        with self._write_tx('卡券使用记录保存失败，本次未提交。') as connection:
            payload = self._encrypt_json(data)
            connection.execute('INSERT INTO coupon_use_data(id,payload) VALUES(1,?) '
                'ON CONFLICT(id) DO UPDATE SET payload=excluded.payload', (payload,))

    def load_monthly_coupon_data(self):
        with self._read_tx('每月话费券数据读取失败，已保留原数据库。') as connection:
            row = connection.execute('SELECT payload FROM monthly_coupon_data WHERE id=1').fetchone()
            return self._decrypt_json(row[0]) if row else None

    def save_monthly_coupon_data(self, data):
        with self._write_tx('每月话费券数据保存失败，本次未提交。') as connection:
            payload = self._encrypt_json(data)
            connection.execute('INSERT INTO monthly_coupon_data(id,payload) VALUES(1,?) '
                'ON CONFLICT(id) DO UPDATE SET payload=excluded.payload', (payload,))

    def load_star_day_data(self):
        with self._read_tx('星动日数据读取失败，已保留原数据库。') as connection:
            row = connection.execute('SELECT payload FROM star_day_data WHERE id=1').fetchone()
            return self._decrypt_json(row[0]) if row else None

    def save_star_day_data(self, data):
        with self._write_tx('星动日数据保存失败，本次未提交。') as connection:
            payload = self._encrypt_json(data)
            connection.execute('INSERT INTO star_day_data(id,payload) VALUES(1,?) '
                'ON CONFLICT(id) DO UPDATE SET payload=excluded.payload', (payload,))

    def save_checkin_data(self, data):
        with self._write_tx('签到数据保存失败，本次未提交。') as connection:
            payload = self._encrypt_json(data)
            connection.execute('INSERT INTO checkin_data(id,payload) VALUES(1,?) '
                'ON CONFLICT(id) DO UPDATE SET payload=excluded.payload', (payload,))

    def load(self):
        with self._read_tx('数据库中的加密登录态读取失败，已保留原数据；请检查数据库及对应的加密密钥或系统用户。') as connection:
            rows = connection.execute('SELECT login_id, payload FROM account_sessions').fetchall()
            result = []
            for login_id, payload in rows:
                if len(payload) > 128 * 1024:
                    raise ValueError
                value = self._decrypt_json(payload)
                if not isinstance(value, dict) or value.get('id') != login_id:
                    raise ValueError
                result.append(value)
            return result

    def save(self, accounts):
        with self._write_tx('账号数据库保存失败，请检查本机目录权限；当前内存会话仍可使用。') as connection:
            encrypted = [(item['id'], item.get('name', ''), item['phone'][:3] + '****' + item['phone'][-4:],
                          self._encrypt_json(item)) for item in accounts]
            connection.execute('DELETE FROM account_sessions')
            connection.executemany('INSERT INTO account_sessions(login_id,name,phone_masked,payload) VALUES(?,?,?,?)', encrypted)

    def load_accounts(self):
        with self._read_tx('活动账号数据库读取失败，已保留原数据。') as connection:
            return [{'id': row[0], 'name': row[1], 'pool_login_id': row[2], 'phone_masked': row[3]} for row in
                    connection.execute('SELECT account_id,name,pool_login_id,phone_masked FROM activity_accounts ORDER BY rowid')]

    def save_accounts(self, accounts):
        with self._write_tx('活动账号数据库保存失败，当前内存会话仍可使用。') as connection:
            rows = [(a['id'], a['name'], a.get('pool_login_id', ''), a.get('phone_masked', '')) for a in accounts]
            connection.execute('DELETE FROM activity_accounts')
            connection.executemany('INSERT INTO activity_accounts(account_id,name,pool_login_id,phone_masked) VALUES(?,?,?,?)', rows)

    def load_lingxi_tasks(self):
        with self._read_tx('灵犀任务读取失败，已保留原数据库。') as connection:
            rows = connection.execute('SELECT task_id,payload FROM lingxi_tasks ORDER BY rowid').fetchall()
            result = []
            for task_id, payload in rows:
                if len(payload) > 8 * 1024 * 1024:
                    raise ValueError
                value = self._decrypt_json(payload)
                if not isinstance(value, dict) or value.get('id') != task_id:
                    raise ValueError
                result.append(value)
            return result

    def save_lingxi_tasks(self, tasks):
        with self._write_tx('灵犀任务保存失败，本次操作未完成。') as connection:
            rows = [(task['id'], self._encrypt_json(task)) for task in tasks]
            connection.executemany('INSERT INTO lingxi_tasks(task_id,payload) VALUES(?,?) '
                'ON CONFLICT(task_id) DO UPDATE SET payload=excluded.payload', rows)

    def delete_lingxi_task(self, task_id):
        self.delete_lingxi_tasks([task_id])

    def delete_lingxi_tasks(self, task_ids):
        with self._write_tx('灵犀任务删除失败。') as connection:
            connection.executemany('DELETE FROM lingxi_tasks WHERE task_id=?', [(task_id,) for task_id in task_ids])

    def load_lingxi_concurrency(self):
        with self._read_tx('灵犀并发设置读取失败。') as connection:
            row = connection.execute('SELECT concurrency FROM lingxi_settings WHERE id=1').fetchone()
            return row[0] if row else None

    def save_lingxi_concurrency(self, value):
        with self._write_tx('灵犀并发设置保存失败。') as connection:
            connection.execute('INSERT INTO lingxi_settings(id,concurrency) VALUES(1,?) '
                'ON CONFLICT(id) DO UPDATE SET concurrency=excluded.concurrency', (value,))
