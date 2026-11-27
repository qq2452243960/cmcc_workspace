"""Native credential protection and a private, persistent Linux data key."""
from __future__ import annotations

import ctypes
from ctypes import wintypes
import os
from pathlib import Path
import secrets

from cryptography.fernet import Fernet, InvalidToken

from workspace.file_security import tighten_private_path


class LoginStorageError(Exception):
    pass


class FileCredentialCipher:
    """Publish one 0600 key atomically; never replace a lost or invalid key."""
    def __init__(self, path, *, create):
        self.path = Path(path)
        try:
            if create:
                self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
                tighten_private_path(self.path.parent, is_dir=True, ignore_missing=False)
                if not self.path.exists():
                    temporary = self.path.with_name(f'.credentials-{os.getpid()}-{secrets.token_hex(6)}.tmp')
                    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, 'O_BINARY', 0)
                    fd = os.open(temporary, flags, 0o600)
                    fd_owned = True
                    try:
                        handle = os.fdopen(fd, 'wb')
                        fd_owned = False
                        with handle:
                            handle.write(Fernet.generate_key())
                            handle.flush()
                            os.fsync(handle.fileno())
                        tighten_private_path(temporary, is_dir=False, ignore_missing=False)
                        try:
                            os.link(temporary, self.path)
                        except FileExistsError:
                            pass  # Another process already published the directory's key.
                    finally:
                        if fd_owned:
                            try:
                                os.close(fd)
                            except OSError:
                                pass
                        temporary.unlink(missing_ok=True)
            else:
                tighten_private_path(self.path.parent, is_dir=True, ignore_missing=True)
            tighten_private_path(self.path, is_dir=False, ignore_missing=False)
            self.cipher = Fernet(self.path.read_bytes())
        except (OSError, ValueError) as error:
            raise LoginStorageError('无法读取本机加密密钥 credentials.key；请恢复原密钥并检查目录权限，原数据库已保留。') from error

    def encrypt(self, data):
        return self.cipher.encrypt(data)

    def decrypt(self, data):
        try:
            return self.cipher.decrypt(data)
        except InvalidToken as error:
            raise LoginStorageError('本机加密数据无法解密；请使用对应的 credentials.key，原数据已保留。Windows 登录态需在原用户下读取。') from error


def _android_vault(data: bytes, *, decrypt: bool = False, create: bool = True) -> bytes:
    try:
        from java import jclass
        vault = jclass('cn.pppyl.lingxiworkspace.CredentialVault')
        return bytes(vault.decrypt(data) if decrypt else vault.encrypt(data, bool(create)))
    except LoginStorageError:
        raise
    except Exception as error:
        message = (
            '无法读取 Android 加密凭据，请确认密钥未丢失或重新验证账号，原数据已保留。'
            if decrypt
            else 'Android 凭据加密失败，原数据已保留；若数据库已有历史记录且密钥丢失，将不会静默新建密钥。'
        )
        detail = str(error).strip()
        if detail:
            message = f'{message}（{detail}）'
        raise LoginStorageError(message) from error


def _dpapi(data: bytes, *, decrypt=False, create=True) -> bytes:
    if os.environ.get('LINGXI_ANDROID') == '1':
        return _android_vault(data, decrypt=decrypt, create=create)
    if os.name != 'nt':
        raise LoginStorageError('当前系统不支持原生登录态加密。')

    class Blob(ctypes.Structure):
        _fields_ = [('size', wintypes.DWORD), ('data', ctypes.POINTER(ctypes.c_ubyte))]

    def blob(value):
        buffer = ctypes.create_string_buffer(value)
        return Blob(len(value), ctypes.cast(buffer, ctypes.POINTER(ctypes.c_ubyte))), buffer

    source, source_buffer = blob(data)
    entropy, entropy_buffer = blob(b'lingxi-web/shared-app-login/v1')
    output = Blob()
    crypt = ctypes.WinDLL('crypt32', use_last_error=True)
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    kernel.LocalFree.argtypes = [wintypes.HLOCAL]
    kernel.LocalFree.restype = wintypes.HLOCAL
    if decrypt:
        function = crypt.CryptUnprotectData
        function.argtypes = [ctypes.POINTER(Blob), ctypes.c_void_p, ctypes.POINTER(Blob),
                             ctypes.c_void_p, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(Blob)]
        args = [ctypes.byref(source), None, ctypes.byref(entropy), None, None, 1, ctypes.byref(output)]
    else:
        function = crypt.CryptProtectData
        function.argtypes = [ctypes.POINTER(Blob), wintypes.LPCWSTR, ctypes.POINTER(Blob),
                             ctypes.c_void_p, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(Blob)]
        args = [ctypes.byref(source), 'Lingxi shared APP sessions', ctypes.byref(entropy), None, None, 1, ctypes.byref(output)]
    function.restype = wintypes.BOOL
    if not function(*args):
        raise LoginStorageError('无法读取本机加密登录态，请使用原 Windows 用户登录或重新验证账号。' if decrypt
                                else '本机登录态加密失败，账号暂时仅保留在内存中。')
    try:
        return ctypes.string_at(output.data, output.size)
    finally:
        kernel.LocalFree(ctypes.cast(output.data, wintypes.HLOCAL))
