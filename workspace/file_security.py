"""Cross-platform private file/directory permissions and atomic writes (stdlib only)."""
from __future__ import annotations

import ctypes
from ctypes import wintypes
import errno
import json
import os
from pathlib import Path
import secrets

TOKEN_QUERY = 0x0008
TOKEN_USER_INFO_CLASS = 1
SDDL_REVISION_1 = 1
SE_FILE_OBJECT = 1
DACL_SECURITY_INFORMATION = 0x00000004
PROTECTED_DACL_SECURITY_INFORMATION = 0x80000000

ERROR_INVALID_FUNCTION = 1
ERROR_FILE_NOT_FOUND = 2
ERROR_PATH_NOT_FOUND = 3
ERROR_NOT_SUPPORTED = 50

_UNSUPPORTED_ACL_ERRORS = frozenset({ERROR_INVALID_FUNCTION, ERROR_NOT_SUPPORTED})
_MISSING_PATH_ERRORS = frozenset({ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND})


class _SidAndAttributes(ctypes.Structure):
    _fields_ = [
        ('Sid', ctypes.c_void_p),
        ('Attributes', wintypes.DWORD),
    ]


class _TokenUser(ctypes.Structure):
    _fields_ = [('User', _SidAndAttributes)]


def _get_last_error() -> int:
    getter = getattr(ctypes, 'get_last_error', None)
    return int(getter()) if getter is not None else 0


def _win_error(code: int, message: str = '') -> OSError:
    factory = getattr(ctypes, 'WinError', None)
    if factory is not None:
        return factory(code)
    if code in _MISSING_PATH_ERRORS:
        error: OSError = FileNotFoundError(errno.ENOENT, message or f'Windows error {code}')
    else:
        error = OSError(errno.EIO, message or f'Windows error {code}')
    error.winerror = code
    return error


def _load_windows_dlls():
    advapi32 = ctypes.WinDLL('advapi32', use_last_error=True)
    kernel32 = ctypes.WinDLL('kernel32', use_last_error=True)

    kernel32.GetCurrentProcess.argtypes = []
    kernel32.GetCurrentProcess.restype = wintypes.HANDLE
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel32.CloseHandle.restype = wintypes.BOOL
    kernel32.LocalFree.argtypes = [wintypes.HLOCAL]
    kernel32.LocalFree.restype = wintypes.HLOCAL

    advapi32.OpenProcessToken.argtypes = [
        wintypes.HANDLE,
        wintypes.DWORD,
        ctypes.POINTER(wintypes.HANDLE),
    ]
    advapi32.OpenProcessToken.restype = wintypes.BOOL
    advapi32.GetTokenInformation.argtypes = [
        wintypes.HANDLE,
        wintypes.DWORD,
        ctypes.c_void_p,
        wintypes.DWORD,
        ctypes.POINTER(wintypes.DWORD),
    ]
    advapi32.GetTokenInformation.restype = wintypes.BOOL
    advapi32.ConvertSidToStringSidW.argtypes = [
        ctypes.c_void_p,
        ctypes.POINTER(ctypes.c_void_p),
    ]
    advapi32.ConvertSidToStringSidW.restype = wintypes.BOOL
    advapi32.ConvertStringSecurityDescriptorToSecurityDescriptorW.argtypes = [
        wintypes.LPCWSTR,
        wintypes.DWORD,
        ctypes.POINTER(ctypes.c_void_p),
        ctypes.POINTER(wintypes.ULONG),
    ]
    advapi32.ConvertStringSecurityDescriptorToSecurityDescriptorW.restype = wintypes.BOOL
    advapi32.GetSecurityDescriptorDacl.argtypes = [
        ctypes.c_void_p,
        ctypes.POINTER(wintypes.BOOL),
        ctypes.POINTER(ctypes.c_void_p),
        ctypes.POINTER(wintypes.BOOL),
    ]
    advapi32.GetSecurityDescriptorDacl.restype = wintypes.BOOL
    advapi32.SetNamedSecurityInfoW.argtypes = [
        wintypes.LPCWSTR,
        wintypes.DWORD,
        wintypes.DWORD,
        ctypes.c_void_p,
        ctypes.c_void_p,
        ctypes.c_void_p,
        ctypes.c_void_p,
    ]
    advapi32.SetNamedSecurityInfoW.restype = wintypes.DWORD
    return advapi32, kernel32


def _current_user_sid(advapi32, kernel32) -> str:
    token = wintypes.HANDLE()
    process = kernel32.GetCurrentProcess()
    if not advapi32.OpenProcessToken(process, TOKEN_QUERY, ctypes.byref(token)):
        raise _win_error(_get_last_error(), 'OpenProcessToken failed')
    sid_ptr = ctypes.c_void_p()
    try:
        needed = wintypes.DWORD(0)
        advapi32.GetTokenInformation(token, TOKEN_USER_INFO_CLASS, None, 0, ctypes.byref(needed))
        if not needed.value:
            raise _win_error(_get_last_error(), 'GetTokenInformation size query failed')
        buffer = ctypes.create_string_buffer(needed.value)
        if not advapi32.GetTokenInformation(
            token, TOKEN_USER_INFO_CLASS, buffer, needed.value, ctypes.byref(needed)
        ):
            raise _win_error(_get_last_error(), 'GetTokenInformation failed')
        token_user = ctypes.cast(buffer, ctypes.POINTER(_TokenUser)).contents
        if not advapi32.ConvertSidToStringSidW(token_user.User.Sid, ctypes.byref(sid_ptr)):
            raise _win_error(_get_last_error(), 'ConvertSidToStringSidW failed')
        if not sid_ptr.value:
            raise OSError('ConvertSidToStringSidW returned null pointer')
        return ctypes.wstring_at(sid_ptr.value)
    finally:
        if sid_ptr.value:
            kernel32.LocalFree(sid_ptr)
        if token.value:
            kernel32.CloseHandle(token)


def _private_sddl(sid: str, *, is_dir: bool) -> str:
    if is_dir:
        return f'D:P(A;OICI;FA;;;{sid})(A;OICI;FA;;;SY)'
    return f'D:P(A;;FA;;;{sid})(A;;FA;;;SY)'


def _tighten_windows_acl(path: Path, *, is_dir: bool, ignore_missing: bool) -> None:
    advapi32, kernel32 = _load_windows_dlls()
    sid = _current_user_sid(advapi32, kernel32)
    sddl = _private_sddl(sid, is_dir=is_dir)
    sd_ptr = ctypes.c_void_p()
    try:
        if not advapi32.ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl, SDDL_REVISION_1, ctypes.byref(sd_ptr), None
        ):
            raise _win_error(
                _get_last_error(),
                'ConvertStringSecurityDescriptorToSecurityDescriptorW failed',
            )
        dacl_present = wintypes.BOOL()
        dacl_ptr = ctypes.c_void_p()
        dacl_defaulted = wintypes.BOOL()
        if not advapi32.GetSecurityDescriptorDacl(
            sd_ptr,
            ctypes.byref(dacl_present),
            ctypes.byref(dacl_ptr),
            ctypes.byref(dacl_defaulted),
        ):
            raise _win_error(_get_last_error(), 'GetSecurityDescriptorDacl failed')
        if not dacl_present.value or not dacl_ptr.value:
            raise OSError('Security descriptor does not contain a DACL')
        status = advapi32.SetNamedSecurityInfoW(
            str(path),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
            None,
            None,
            dacl_ptr,
            None,
        )
        if status == 0 or status in _UNSUPPORTED_ACL_ERRORS:
            return
        if status in _MISSING_PATH_ERRORS:
            if ignore_missing:
                return
            raise _win_error(status, f'Path not found: {path}')
        raise _win_error(status, f'SetNamedSecurityInfoW failed ({status})')
    finally:
        if sd_ptr.value:
            kernel32.LocalFree(sd_ptr)


def tighten_private_path(
    path: Path | str,
    *,
    is_dir: bool = False,
    ignore_missing: bool = True,
) -> None:
    """Restrict a file (0600 / current-user DACL) or directory (0700 / current-user DACL)."""
    target = Path(path)
    if os.name != 'nt':
        try:
            os.chmod(target, 0o700 if is_dir else 0o600)
        except FileNotFoundError:
            if ignore_missing:
                return
            raise
        return
    _tighten_windows_acl(target, is_dir=is_dir, ignore_missing=ignore_missing)


def atomic_write_bytes(path: Path | str, data: bytes, *, private: bool = True) -> None:
    """Atomically write bytes via a same-directory temp file with fsync and cleanup."""
    target = Path(path)
    target.parent.mkdir(mode=0o700 if private else 0o755, parents=True, exist_ok=True)
    if private:
        tighten_private_path(target.parent, is_dir=True, ignore_missing=False)
    temporary = target.with_name(f'.{target.name}.{os.getpid()}.{secrets.token_hex(6)}.tmp')
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, 'O_BINARY', 0)
    mode = 0o600 if private else 0o644
    fd = os.open(temporary, flags, mode)
    fd_owned = True
    try:
        handle = os.fdopen(fd, 'wb')
        fd_owned = False
        with handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        if private:
            tighten_private_path(temporary, is_dir=False, ignore_missing=False)
        os.replace(temporary, target)
    except BaseException:
        if fd_owned:
            try:
                os.close(fd)
            except OSError:
                pass
        temporary.unlink(missing_ok=True)
        raise


def atomic_write_json(
    path: Path | str,
    value,
    *,
    indent: int | None = 2,
    trailing_newline: bool = False,
    private: bool = True,
) -> None:
    """Serialize UTF-8 JSON and write atomically via atomic_write_bytes."""
    text = json.dumps(value, ensure_ascii=False, indent=indent)
    if trailing_newline:
        text += '\n'
    atomic_write_bytes(path, text.encode('utf-8'), private=private)
