"""Pure Python Wheel 0.0.8 envelopes for the net-age surprise lottery.

Pinned WASM SHA-256: 4f6f69cf9a46a8a2c3fb23ed4c31b08a9da5b2afc1bc2149ee7364c77f0570a8.
Offline SDK vectors establish the RSA/AES frame and verification algorithm.
The public environment profile describes the pinned SDK's compatibility shape;
it contains no account state or captured authentication values.
"""
from __future__ import annotations

import base64
from concurrent.futures import Future
from copy import deepcopy
from dataclasses import dataclass, field
import hashlib
import json
import os
from pathlib import Path
import secrets
import threading
import time
from urllib.parse import urlsplit
import weakref

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import padding
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from workspace.accounts.storage import LoginStorageError
from .coc_wheel import _json, verification


GETTOKEN_URL = 'https://dev.coc.10086.cn/coc3/gr/risk-ability/wasm/gettoken'
GDT_ACTIVITY = '109230918290'
PUBLIC_KEY = b'''-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEApBesMcH39Cnm+k0LWwxj
lCU10LE/fvExJVJblDAVkH4zmzGi2WXkvNz7AO7ihBomdlncDXYT37k/1EMetK0k
ULkb+LhGcX5oyFZrBJdJSWVTnX5j7CtJ+B5zDXcL9Hsy5CWYpNhNm6up813H6TTm
SRJ9KMMwf78W+dAPtYFzh54B0qVZ6iPWO/xuYYM6GGpnzKGqVhSwytBw7ICaOyxP
C91BtBmbrbhXgefsyfuQaTN07POmDbgXl2iXei3aY7WFI+QzCDN0gLwKCRxW2huC
tihTi+rO6jJ+/R/NlpJjeyEk1EjiN/RyxtZwyafDHcvYdDrsuvIoxsEHdxfTr2qA
owIDAQAB
-----END PUBLIC KEY-----
'''
_public_key = serialization.load_pem_public_key(PUBLIC_KEY)
_profile = json.loads(Path(__file__).with_name('net_age_surprise_profile.json').read_text(encoding='utf-8'))


class SurpriseProtocolError(Exception):
    def __init__(self, message, code='SURPRISE_PROTOCOL', status=502):
        super().__init__(message)
        self.code, self.status = code, status


def encrypt_frame(payload, environment, timestamp, *, key=None, nonce=None):
    """Return the official [RSA-wrapped AES key, nonce/ciphertext/tag] pair."""
    frame = {'data': payload, 'environment': environment, 'timestamp': timestamp,
             'verification': verification(environment, timestamp)}
    key = secrets.token_bytes(32) if key is None else key
    nonce = secrets.token_bytes(12) if nonce is None else nonce
    content = nonce + AESGCM(key).encrypt(nonce, _json(frame), None)
    return [base64.b64encode(_public_key.encrypt(key, padding.PKCS1v15())).decode(),
            base64.b64encode(content).decode()]


@dataclass
class _DeviceState:
    token: str = ''
    history: list = field(default_factory=list)
    pending: Future | None = None
    lock: threading.RLock = field(default_factory=threading.RLock)
    load_error: str = ''
    account_key: str = ''
    identity: str = ''


_states = {}
_storage_states = weakref.WeakKeyDictionary()
_states_lock = threading.RLock()
MAX_HISTORY = 20


def _bucket_for(storage):
    if storage is None:
        return _states
    try:
        return _storage_states.setdefault(storage, {})
    except TypeError:
        return _states


class SurpriseWheel:
    """Keep one device context per account, page and user agent.

    ``clock`` returns Unix seconds. ``storage`` is the application's encrypted
    load_activity_data/save_activity_data service. ``transport(body, headers)``
    sends one gettoken request through the authenticated Python HTTP session.
    A device token has no SDK-provided expiry; it remains reusable until an
    explicit ``invalidate`` after an official rejection. Business submission
    and any decision to recover its authentication remain with the caller.
    """
    SCOPE_PREFIX = 'net-age-surprise-wheel-'

    @classmethod
    def scope_for(cls, identity: str, user_agent: str, page_url: str) -> str:
        binding = hashlib.sha256(_json([identity, user_agent, page_url])).hexdigest()
        return cls.SCOPE_PREFIX + binding

    def __init__(self, token, user_agent, page_url, *, clock=None, storage=None, cookies=(), account_key=None):
        parsed = urlsplit(page_url)
        if (not isinstance(token, str) or not token.strip() or not isinstance(user_agent, str)
                or not user_agent.strip() or parsed.scheme != 'https' or parsed.netloc != 'dev.coc.10086.cn'):
            raise SurpriseProtocolError('网龄惊喜盲盒的账号或页面上下文无效。', 'SURPRISE_CONTEXT', 400)
        self.token, self.user_agent, self.page_url = token, user_agent, page_url
        self.clock, self.storage = clock or time.time, storage
        self.started = int(self.clock() * 1000)
        self.location = parsed
        if hasattr(cookies, 'items'):
            self.cookies = dict(cookies.items())
        else:
            self.cookies = {item['name']: item['value'] for item in cookies
                            if not item.get('httpOnly') and not item.get('httponly') and not item.get('http_only')}
        agent = user_agent.lower()
        self.platform = ('Linux armv8l' if 'android' in agent else 'iPhone' if 'iphone' in agent
                         else 'iPad' if 'ipad' in agent else 'MacIntel' if 'macintosh' in agent
                         else 'Win32' if 'windows' in agent else 'Linux x86_64')
        self.mobile = any(marker in agent for marker in ('android', 'iphone', 'ipad'))
        self._account_key = account_key.strip() if isinstance(account_key, str) and account_key.strip() else ''
        identity = self._account_key or token
        self._identity = identity
        self.scope = self.scope_for(identity, user_agent, page_url)
        with _states_lock:
            bucket = _bucket_for(storage)
            state = bucket.get(self.scope)
            if state is not None:
                if self._account_key and not state.account_key:
                    state.account_key = self._account_key
                if not state.identity:
                    state.identity = identity
                self._state = state
                self.load_error = state.load_error
                return
        load_error = ''
        saved = {}
        if storage is not None:
            try:
                loaded = storage.load_activity_data(self.scope)
                if loaded is not None and not isinstance(loaded, dict):
                    raise ValueError('网龄惊喜盲盒设备状态格式无效，已保留原数据库。')
                saved = loaded or {}
            except (LoginStorageError, ValueError) as error:
                load_error = str(error)
        device_token = saved.get('device_token', '')
        if not isinstance(device_token, str):
            device_token = ''
        raw_history = saved.get('history', [])
        history = list(raw_history)[-MAX_HISTORY:] if isinstance(raw_history, list) else []
        saved_account = saved.get('account_key', '')
        bound_account = self._account_key or (saved_account if isinstance(saved_account, str) else '')
        loaded_state = _DeviceState(device_token, history, load_error=load_error,
                                    account_key=bound_account, identity=identity)
        with _states_lock:
            bucket = _bucket_for(storage)
            state = bucket.setdefault(self.scope, loaded_state)
            if state is loaded_state:
                if len(bucket) > 256:
                    for old_key in list(bucket.keys())[:-256]:
                        bucket.pop(old_key, None)
            else:
                if self._account_key and not state.account_key:
                    state.account_key = self._account_key
                if not state.identity:
                    state.identity = identity
            self._state = state
            self.load_error = state.load_error

    def _environment(self, stamp):
        environment = deepcopy(_profile)
        if self.mobile:
            environment.update(canvas_fingerprint='', webgl={}, plugins=[], plugins_count=0,
                               mime_types=[], max_touch_points=1, device_pixel_ratio=2,
                               memory_js_heap_size_limit=0, memory_total_js_heap_size=0,
                               memory_used_js_heap_size=0, screen_width=390, screen_height=844,
                               window_width=390, window_height=844, screen_orientation_type='portrait-primary')
        with self._state.lock:
            history = list(self._state.history)
        environment.update(
            collection_time=stamp, cookie=dict(self.cookies), device_token=history,
            hardware_concurrency=os.cpu_count() or 1, hostname=self.location.hostname,
            init_stack=[], init_time=self.started, last_call_stack=[],
            local_storage={'benefit_phone': self.token}, page_url=self.page_url,
            platform=self.platform, platform_touch=self.platform + ':' + str(environment['max_touch_points']),
            port=self.location.port and str(self.location.port) or '', protocol=self.location.scheme + ':',
            time_elapsed=stamp - self.started,
            timezone_offset=int((time.altzone if time.localtime(stamp / 1000).tm_isdst > 0 else time.timezone) / 60),
            tls_fingerprint={'has_subtle_crypto': False, 'is_secure_context': True,
                             'protocol': self.location.scheme + ':',
                             'user_agent_contains_ssl': 'ssl' in self.user_agent.lower()},
            user_agent=self.user_agent,
        )
        return environment

    def _device_token(self, transport):
        with self._state.lock:
            if self._state.token:
                return self._state.token
            owner = self._state.pending is None
            if owner:
                self._state.pending = Future()
            pending = self._state.pending
        if not owner:
            return pending.result()
        try:
            stamp = int(self.clock() * 1000)
            pair = encrypt_frame({'activityId': GDT_ACTIVITY, 'deviceToken': ''}, self._environment(stamp), stamp)
            response = transport({'benefit_phone': self.token, 'encryptedText': pair[1],
                                  'timestamp': int(self.clock() * 1000)},
                                 {'Content-Type': 'application/json', 'coc-aurora': pair[0]})
            if (not isinstance(response, dict) or str(response.get('code')) != '0'
                    or response.get('success') is False):
                detail = str(response.get('message') or '官方未返回原因')[:160] if isinstance(response, dict) else '响应格式异常'
                raise SurpriseProtocolError('官方设备认证未完成：' + detail + '。', 'GDT_REJECTED')
            token = response.get('data')
            if not isinstance(token, str) or not token.strip():
                raise SurpriseProtocolError('官方未返回有效设备凭据，本次没有提交抽奖。', 'GDT_TOKEN_MISSING')
            with self._state.lock:
                next_history = [*self._state.history, token][-MAX_HISTORY:]
                if self.storage and not self._state.load_error:
                    payload = {'device_token': token, 'history': list(next_history)}
                    if self._account_key:
                        payload['account_key'] = self._account_key
                    self.storage.save_activity_data(self.scope, payload)
                self._state.token = token
                self._state.history = next_history
                self._state.pending = None
                pending.set_result(token)
            return token
        except Exception as error:
            # Complete the one shared acquisition failure for every waiter.
            # Nothing is retried here, and no business request is sent here.
            with self._state.lock:
                self._state.pending = None
                pending.set_exception(error)
            raise

    def sign(self, payload=None, *, transport):
        payload = {} if payload is None else payload
        if not isinstance(payload, dict):
            raise SurpriseProtocolError('网龄惊喜盲盒请求格式无效。', 'SURPRISE_INPUT', 400)
        token = self._device_token(transport)
        stamp = int(self.clock() * 1000)
        environment = {'deviceToken': token, 'platform': self.platform,
                       'time_elapsed': stamp - self.started, 'url': self.page_url,
                       'user_agent': self.user_agent}
        return {'wasm_params': encrypt_frame(payload, environment, stamp), 'device_token': token}

    def invalidate(self):
        """Clear only this account/context after an explicit official rejection."""
        with self._state.lock:
            self._state.token = ''
            self._state.history.clear()
            if self.storage and not self._state.load_error:
                payload = {'device_token': '', 'history': []}
                if self._account_key:
                    payload['account_key'] = self._account_key
                self.storage.save_activity_data(self.scope, payload)

    @classmethod
    def forget(cls, storage, account_key='', *, login_id='', user_agent='', page_url='', extra_identities=()):
        identities = []
        for candidate in (account_key, login_id, *extra_identities):
            if isinstance(candidate, str) and candidate.strip():
                value = candidate.strip()
                if value not in identities:
                    identities.append(value)
        if not identities:
            return
        identity_set = set(identities)
        target_scopes = set()
        if isinstance(user_agent, str) and user_agent.strip() and isinstance(page_url, str) and page_url.strip():
            for identity in identities:
                target_scopes.add(cls.scope_for(identity, user_agent, page_url))

        def _clear_buckets(scopes):
            with _states_lock:
                buckets = [_states]
                if storage is not None:
                    try:
                        storage_bucket = _storage_states.get(storage)
                    except TypeError:
                        storage_bucket = None
                    if storage_bucket is not None and storage_bucket is not _states:
                        buckets.append(storage_bucket)
                for bucket in buckets:
                    for scope, state in list(bucket.items()):
                        if scope in scopes or state.account_key in identity_set or state.identity in identity_set:
                            scopes.add(scope)
                            bucket.pop(scope, None)
                            with state.lock:
                                state.token = ''
                                state.history.clear()

        _clear_buckets(target_scopes)
        if storage is not None:
            if hasattr(storage, 'activity_data_keys'):
                for scope in storage.activity_data_keys(cls.SCOPE_PREFIX):
                    if scope in target_scopes:
                        continue
                    try:
                        saved = storage.load_activity_data(scope)
                    except (LoginStorageError, ValueError):
                        continue
                    if isinstance(saved, dict) and saved.get('account_key') in identity_set:
                        target_scopes.add(scope)
            if target_scopes:
                _clear_buckets(target_scopes)
            for scope in target_scopes:
                if hasattr(storage, 'delete_activity_data'):
                    storage.delete_activity_data(scope)
                else:
                    storage.save_activity_data(scope, {})
