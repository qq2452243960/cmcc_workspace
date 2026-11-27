"""Central per-user data directory and verified, non-destructive legacy migration."""
from contextlib import closing, contextmanager
from datetime import datetime
import errno
import hashlib
import os
from pathlib import Path
import secrets
import shutil
import sqlite3
from tempfile import TemporaryDirectory
import uuid

from workspace.file_security import atomic_write_bytes, atomic_write_json, tighten_private_path

_COPY_CHUNK_SIZE = 64 * 1024


class DataDirectoryError(RuntimeError):
    pass


def database_digest(connection):
    digest = hashlib.sha256()
    for line in connection.iterdump():
        digest.update(line.encode('utf-8'))
        digest.update(b'\n')
    return digest.hexdigest()


def _file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open('rb') as handle:
        while chunk := handle.read(_COPY_CHUNK_SIZE):
            digest.update(chunk)
    return digest.hexdigest()


def _copy_file_private(src: Path, dst: Path) -> str:
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, 'O_BINARY', 0)
    fd = os.open(dst, flags, 0o600)
    fd_owned = True
    digest = hashlib.sha256()
    try:
        dst_handle = os.fdopen(fd, 'wb')
        fd_owned = False
        with src.open('rb') as src_handle, dst_handle:
            while chunk := src_handle.read(_COPY_CHUNK_SIZE):
                digest.update(chunk)
                dst_handle.write(chunk)
            dst_handle.flush()
            os.fsync(dst_handle.fileno())
        tighten_private_path(dst, is_dir=False, ignore_missing=False)
        return digest.hexdigest()
    except BaseException:
        if fd_owned:
            try:
                os.close(fd)
            except OSError:
                pass
        dst.unlink(missing_ok=True)
        raise


def _copy_file_verified(src: Path, dst: Path) -> str:
    dst.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    tighten_private_path(dst.parent, is_dir=True, ignore_missing=False)
    temporary = dst.with_name(f'.{dst.name}.{os.getpid()}.{secrets.token_hex(6)}.tmp')
    try:
        expected = _copy_file_private(src, temporary)
        if _file_sha256(temporary) != expected:
            raise DataDirectoryError(f'跨分区复制文件校验不一致：{src.name}')
        os.replace(temporary, dst)
        return expected
    except BaseException:
        temporary.unlink(missing_ok=True)
        raise


@contextmanager
def _open_readonly_sqlite(db_path: Path):
    db_path = Path(db_path).resolve()
    uri = db_path.as_uri() + '?mode=ro'
    conn = None
    try:
        conn = sqlite3.connect(uri, uri=True)
        conn.execute('SELECT 1 FROM sqlite_master LIMIT 1').fetchone()
    except sqlite3.OperationalError:
        if conn is not None:
            conn.close()
            conn = None
        wal_path = db_path.with_name(db_path.name + '-wal')
        if not wal_path.exists():
            conn = sqlite3.connect(uri + '&immutable=1', uri=True)
            try:
                conn.execute('SELECT 1 FROM sqlite_master LIMIT 1').fetchone()
                yield conn
            finally:
                conn.close()
            return
        with TemporaryDirectory() as tmp_dir:
            tmp_root = Path(tmp_dir)
            tighten_private_path(tmp_root, is_dir=True, ignore_missing=False)
            for suffix in ('', '-wal', '-shm'):
                src = db_path.with_name(db_path.name + suffix)
                if src.is_file():
                    _copy_file_private(src, tmp_root / (db_path.name + suffix))
            copied = tmp_root / db_path.name
            conn = sqlite3.connect(copied.as_uri() + '?mode=ro', uri=True)
            try:
                conn.execute('SELECT 1 FROM sqlite_master LIMIT 1').fetchone()
                yield conn
            finally:
                conn.close()
        return
    try:
        yield conn
    finally:
        conn.close()


def _move_path(src: Path, dst: Path) -> None:
    src, dst = Path(src), Path(dst)
    try:
        src.rename(dst)
        return
    except OSError as exc:
        if exc.errno != errno.EXDEV and getattr(exc, 'winerror', None) != 17:
            raise
    if src.is_dir() and not src.is_symlink():
        dst.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        tighten_private_path(dst.parent, is_dir=True, ignore_missing=False)
        staging = dst.with_name(f'.{dst.name}.{os.getpid()}.{secrets.token_hex(6)}.migrating')
        staging.mkdir(mode=0o700, exist_ok=False)
        tighten_private_path(staging, is_dir=True, ignore_missing=False)
        try:
            for dirpath, dirnames, filenames in os.walk(src):
                rel_dir = Path(dirpath).relative_to(src)
                for dirname in dirnames:
                    sub = staging / rel_dir / dirname
                    sub.mkdir(mode=0o700, parents=True, exist_ok=True)
                    tighten_private_path(sub, is_dir=True, ignore_missing=False)
                for filename in filenames:
                    src_file = Path(dirpath) / filename
                    dst_file = staging / rel_dir / filename
                    if src_file.is_symlink():
                        os.symlink(os.readlink(src_file), dst_file)
                    else:
                        _copy_file_verified(src_file, dst_file)
            staging.rename(dst)
        except BaseException:
            shutil.rmtree(staging, ignore_errors=True)
            raise
        shutil.rmtree(src)
        return
    if src.is_symlink():
        dst.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        os.symlink(os.readlink(src), dst)
        src.unlink()
        return
    _copy_file_verified(src, dst)
    src.unlink()


def migrate_data(source, destination, *, recharge_source=None, private_files=()):
    source = Path(source).resolve()
    destination = Path(destination).resolve()
    if source == destination or source.is_relative_to(destination):
        raise DataDirectoryError('新数据目录不能覆盖旧目录或使用其上级目录。')
    original = source / 'accounts.sqlite3'
    target = destination / 'accounts.sqlite3'
    if not original.is_file():
        raise DataDirectoryError('旧数据目录没有账号数据库。')
    if target.exists():
        raise DataDirectoryError('目标已有账号数据库，未覆盖或合并。')
    key_source = source / 'credentials.key'
    key_target = destination / 'credentials.key'
    if key_source.exists() and key_target.exists():
        raise DataDirectoryError('目标已有本机加密密钥，未覆盖。')
    if (source / 'desktop-instance.json').exists():
        raise DataDirectoryError('旧客户端仍有运行记录，请先正常退出。')
    folders = []
    if recharge_source is not None and Path(recharge_source).is_dir():
        folders.append((Path(recharge_source).resolve(), destination / 'recharge'))
    for name in ('activity-plugins', 'window-profile', 'member-benefits', 'mobile-rights'):
        if (source / name).is_dir():
            folders.append((source / name, destination / name))
    for old, new in folders:
        if old == source or new.resolve().is_relative_to(old):
            raise DataDirectoryError('运行数据目录不能移动到自身内部。')
        if not new.resolve().is_relative_to(destination):
            raise DataDirectoryError('运行数据目标超出指定目录。')
        if new.exists():
            raise DataDirectoryError('目标运行目录已存在，未覆盖：' + new.name)
    private = []
    for file in private_files:
        file = Path(file).resolve()
        if not file.is_relative_to(source):
            raise DataDirectoryError('凭据备份不在指定的旧数据目录中。')
        private.append((file, destination / 'private-backups' / file.relative_to(source)))
    if any(new.exists() for _, new in private):
        raise DataDirectoryError('目标已有同名凭据备份，未覆盖。')
    destination.mkdir(mode=0o700, parents=True, exist_ok=True)
    tighten_private_path(destination, is_dir=True, ignore_missing=False)
    temporary = destination / ('accounts.' + uuid.uuid4().hex + '.migrating')
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, 'O_BINARY', 0), 0o600)
    os.close(fd)
    staged_key = None
    key_placed = False
    db_committed = False
    try:
        tighten_private_path(temporary, is_dir=False, ignore_missing=False)
        with _open_readonly_sqlite(original) as old, closing(sqlite3.connect(temporary)) as new:
            old.backup(new)
            if new.execute('PRAGMA integrity_check').fetchone()[0] != 'ok' or database_digest(old) != database_digest(new):
                raise DataDirectoryError('数据库核对未通过，原库保留，未切换数据目录。')
            tables = {
                name: new.execute('SELECT COUNT(*) FROM "' + name.replace('"', '""') + '"').fetchone()[0]
                for (name,) in new.execute("SELECT name FROM sqlite_master WHERE type='table'")
            }
        if key_source.is_file():
            key_bytes = key_source.read_bytes()
            key_digest = hashlib.sha256(key_bytes).hexdigest()
            staged_key = destination / ('credentials.' + uuid.uuid4().hex + '.migrating')
            atomic_write_bytes(staged_key, key_bytes, private=True)
            if hashlib.sha256(staged_key.read_bytes()).hexdigest() != key_digest:
                raise DataDirectoryError('本机加密密钥核对未通过，原库保留，未切换数据目录。')
        # Move all runtime folders and private backups BEFORE committing credentials.key
        # and accounts.sqlite3 so any pre-commit failure is cleanly retried on next startup.
        for old, new in folders:
            _move_path(old, new)
        moved = []
        for old, new in private:
            new.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            tighten_private_path(new.parent, is_dir=True, ignore_missing=False)
            before = _file_sha256(old)
            _move_path(old, new)
            tighten_private_path(new, is_dir=False, ignore_missing=False)
            if _file_sha256(new) != before:
                raise DataDirectoryError('凭据备份移动后的校验不一致。')
            moved.append({'file': str(new.relative_to(destination)), 'sha256': before})
        if staged_key is not None:
            staged_key.rename(key_target)
            staged_key = None
            key_placed = True
            tighten_private_path(key_target, is_dir=False, ignore_missing=False)
        temporary.rename(target)
        db_committed = True
        tighten_private_path(target, is_dir=False, ignore_missing=False)
    except BaseException:
        if not db_committed:
            for suffix in ('', '-wal', '-shm'):
                temporary.with_name(temporary.name + suffix).unlink(missing_ok=True)
            if staged_key is not None:
                staged_key.unlink(missing_ok=True)
            if key_placed:
                key_target.unlink(missing_ok=True)
        raise
    backup = destination / 'migration-backups' / f"{datetime.now().strftime('%Y%m%d-%H%M%S')}-{secrets.token_hex(4)}"
    backup.mkdir(mode=0o700, parents=True, exist_ok=False)
    tighten_private_path(backup.parent, is_dir=True, ignore_missing=True)
    tighten_private_path(backup, is_dir=True, ignore_missing=False)
    # Every move stays inside the explicit source/destination trees checked
    # above. Originals are archived, not deleted; no account data is discarded.
    for name in ('accounts.sqlite3', 'accounts.sqlite3-wal', 'accounts.sqlite3-shm', 'credentials.key',
                 'desktop.lock', 'desktop.log', 'desktop.log.1', 'desktop.log.2'):
        file = source / name
        if file.exists():
            archived = backup / name
            _move_path(file, archived)
            tighten_private_path(archived, is_dir=False, ignore_missing=True)
    report = {
        'source': str(source),
        'destination': str(destination),
        'tables': tables,
        'recharge_migrated': (
            any(new.name == 'recharge' for _, new in folders)
            or (recharge_source is not None and (destination / 'recharge').is_dir())
        ),
        'private_files': moved,
        'original_database_backup': str(backup / 'accounts.sqlite3'),
    }
    atomic_write_json(backup / 'migration.json', report, indent=2, private=True)
    return report


def prepare_default_data(root, destination, legacy_client):
    """Only the default runtime migrates; explicit test/instance dirs stay isolated."""
    root = Path(root).resolve()
    destination = Path(destination).resolve()
    legacy_client = Path(legacy_client).resolve()
    if (destination / 'accounts.sqlite3').exists():
        return
    candidates = []
    for folder in (root / '.local', legacy_client):
        database = folder / 'accounts.sqlite3'
        if not database.exists():
            continue
        with _open_readonly_sqlite(database) as db:
            tables = {name for (name,) in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            account_tables = {'account_sessions', 'activity_accounts', 'credential_sessions', 'activity_state',
                              'lingxi_tasks', 'checkin_data', 'monthly_coupon_data', 'star_day_data', 'coupon_use_data'}
            populated = any(db.execute('SELECT 1 FROM "' + name + '" LIMIT 1').fetchone() for name in account_tables & tables)
        candidates.append((folder, populated))
    populated = [folder for folder, has_data in candidates if has_data]
    if len(populated) > 1:
        raise DataDirectoryError('发现两个非空旧账号库，请先明确需要迁移的来源，不自动混合账号。')
    source = populated[0] if populated else candidates[0][0] if candidates else None
    if source is not None:
        migrate_data(source, destination, recharge_source=root / 'recharge/.local' if source == root / '.local' else source / 'recharge')
    else:
        destination.mkdir(mode=0o700, parents=True, exist_ok=True)
        tighten_private_path(destination, is_dir=True, ignore_missing=False)
