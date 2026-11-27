"""Fixed-origin transport for official, human-operated China Mobile captchas.

The browser supplies all challenge data. This module neither solves challenges
nor changes their origin, response, or verification tokens.
"""
import hashlib
import hmac
import os
from pathlib import PurePosixPath
import queue
import re
from urllib.parse import urlencode

from flask import Response, jsonify, request

from workspace.http_transport import requests
from workspace.accounts.login import LOGIN_CAPTCHA_APP_ID


OFFICIAL_ORIGIN = 'https://yxfk.market.chinamobile.com:8081'
COUPON_UPSTREAM_ORIGIN = 'https://touch.10086.cn'
LOGIN_UPSTREAM_ORIGIN = 'https://login.10086.cn'
CAPTCHA_ROOT = 'mgt/decision-captcha'
APP_ID = 'e1f92650d20263d38dbe327e7237f516'
STATIC_MIME_TYPES = {
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf',
    '.ico': 'image/x-icon',
}
RASTER_IMAGE_MIMES = frozenset({'image/png', 'image/jpeg', 'image/gif', 'image/webp'})
MAX_RESPONSE_BYTES = 4 * 1024 * 1024
PROXY_CSP = "default-src 'none'; sandbox; frame-ancestors 'none'"
RISK_SCRIPT_RESOURCE = 'wallet/index-private-web_a54cc0c.js'
RISK_SCRIPT_SHA256 = ''
RISK_SCRIPT_SHA256_ENV = 'LINGXI_COUPON_RISK_JS_SHA256'
APPLY_PATHS = {CAPTCHA_ROOT+'/api/'+name for name in ('a', 'a2', 'a3', 'p1')}
VERIFY_PATHS = {CAPTCHA_ROOT+'/api/'+name for name in ('v1', 'v2', 'v3')}
DEVICE_PATH = 'mgt/decision-engine/udid/c1'
LOGIN_DEVICE_PATH = 'mgt/decision-engine/udid/m1'
WALLET_RESOURCES = {
    RISK_SCRIPT_RESOURCE: 'https://touch.10086.cn/i/mobile/component/index-private-web_a54cc0c.js',
    'wallet/udid/c1': 'https://touch.10086.cn/i/mobile/tfk/mgt/decision-engine/udid/c1',
}


def _header_value(headers, name):
    if not headers:
        return ''
    value = headers.get(name)
    if value is not None:
        return str(value)
    target = name.lower()
    for key, item in headers.items():
        if str(key).lower() == target:
            return str(item)
    return ''


def _media_type(headers):
    return _header_value(headers, 'Content-Type').split(';', 1)[0].strip().lower()


def _sniff_raster_mime(content):
    if content.startswith(b'\x89PNG\r\n\x1a\n'):
        return 'image/png'
    if content.startswith(b'\xff\xd8\xff'):
        return 'image/jpeg'
    if content.startswith((b'GIF87a', b'GIF89a')):
        return 'image/gif'
    if len(content) >= 12 and content[:4] == b'RIFF' and content[8:12] == b'WEBP':
        return 'image/webp'
    return ''


def _close_stream(upstream):
    close = getattr(upstream, 'close', None)
    if callable(close) and (
        isinstance(getattr(upstream, 'queue', None), queue.Queue)
        or type(upstream).__module__.startswith('httpx')
    ):
        close()


def _read_bounded_body(upstream, limit=MAX_RESPONSE_BYTES):
    raw_length = _header_value(getattr(upstream, 'headers', None), 'Content-Length').strip()
    if raw_length:
        try:
            if int(raw_length) > limit:
                return None
        except ValueError:
            pass
    if isinstance(getattr(upstream, 'queue', None), queue.Queue):
        chunks = bytearray()
        for chunk in upstream.iter_content():
            if not chunk:
                continue
            chunks.extend(chunk)
            if len(chunks) > limit:
                return None
        return bytes(chunks)
    if type(upstream).__module__.startswith('httpx') and getattr(upstream, '_content', None) is None:
        chunks = bytearray()
        for chunk in upstream.iter_bytes():
            if not chunk:
                continue
            chunks.extend(chunk)
            if len(chunks) > limit:
                return None
        return bytes(chunks)
    content = upstream.content
    if len(content) > limit:
        return None
    return content


def _proxy_error(message, status):
    response = jsonify(error=message)
    response.status_code = status
    response.headers['Cache-Control'] = 'no-store'
    response.headers['X-Content-Type-Options'] = 'nosniff'
    response.headers['Content-Security-Policy'] = PROXY_CSP
    return response


def register_coupon_captcha(app, *, session_factory=None):
    factory = session_factory or requests.Session
    app_ids = app.extensions.setdefault('coupon_captcha_app_ids', {APP_ID})

    @app.route('/coupon-verification/<path:resource>', defaults={'login': False}, methods=['GET', 'POST'])
    @app.route('/login-verification/<path:resource>', defaults={'login': True}, methods=['GET', 'POST'])
    def coupon_verification_proxy(resource, login):
        # Validate the only untrusted routing input at this boundary.
        if (not re.fullmatch(r'[A-Za-z0-9_./-]+', resource)
                or any(part in ('', '.', '..') for part in resource.split('/'))):
            return _proxy_error('验证资源地址无效。', 404)
        suffix = PurePosixPath(resource).suffix.lower()
        is_static = (resource.startswith(CAPTCHA_ROOT+'/zw-captcha/')
                     and suffix in STATIC_MIME_TYPES)
        allowed_ids = {LOGIN_CAPTCHA_APP_ID} if login else app_ids
        is_device = resource == DEVICE_PATH or (login and resource == LOGIN_DEVICE_PATH)
        is_logo = (resource.startswith(CAPTCHA_ROOT+'/api/logo/')
                   and resource.rsplit('/', 1)[-1] in allowed_ids)
        is_image = resource == CAPTCHA_ROOT+'/api/p1' or is_logo
        if login and resource in WALLET_RESOURCES:
            return _proxy_error('不支持的登录验证资源。', 404)
        if resource == RISK_SCRIPT_RESOURCE:
            methods = {'GET'}
        elif resource == 'wallet/udid/c1':
            methods = {'GET', 'POST'}
        elif is_static or is_logo or resource in APPLY_PATHS:
            methods = {'GET'}
        elif resource in VERIFY_PATHS:
            methods = {'POST'}
        elif is_device:
            methods = {'GET', 'POST'}
        else:
            return _proxy_error('不支持的验证资源。', 404)
        if request.method not in methods:
            return _proxy_error('验证资源不支持此请求方式。', 405)

        # Never leak local/LAN Origin/Referer or local Cookie/Authorization upstream.
        upstream_origin = LOGIN_UPSTREAM_ORIGIN if login else COUPON_UPSTREAM_ORIGIN
        headers = {
            'Origin': upstream_origin,
            'Referer': upstream_origin + '/',
            'User-Agent': request.headers.get('User-Agent', ''),
        }
        for key in ('Content-Type', 'Accept'):
            if key in request.headers:
                headers[key] = request.headers[key]
        if is_device or resource == 'wallet/udid/c1':
            for key in ('appId', 'param'):
                if key in request.headers:
                    headers[key] = request.headers[key]
        query = (urlencode([(key, value) for key, value in request.args.items(multi=True) if key != 'operation_id'])
                 if resource == 'wallet/udid/c1' else request.query_string.decode('ascii'))
        url = WALLET_RESOURCES.get(resource, OFFICIAL_ORIGIN+'/'+resource)+('?' + query if query else '')
        try:
            body = request.get_data(cache=False) if request.method == 'POST' else None
            if resource == 'wallet/udid/c1':
                upstream = app.extensions['coupon_uses'].wallet_sdk(request.args.get('operation_id', ''),
                    request.method, query, headers, body, request.cookies.get('_zw_kvani5r', ''))
                try:
                    if 300 <= upstream.status_code < 400:
                        return _proxy_error('官方验证服务返回了不支持的跳转。', 502)
                    content = _read_bounded_body(upstream)
                finally:
                    _close_stream(upstream)
            else:
                with factory() as client:
                    upstream = client.request(request.method, url, headers=headers, data=body,
                        allow_redirects=False, timeout=(5, 15), stream=True)
                    try:
                        if 300 <= upstream.status_code < 400:
                            return _proxy_error('官方验证服务返回了不支持的跳转。', 502)
                        content = _read_bounded_body(upstream)
                    finally:
                        _close_stream(upstream)
            if content is None:
                return _proxy_error('官方验证服务响应超出允许大小。', 502)

            if resource == RISK_SCRIPT_RESOURCE and 200 <= upstream.status_code < 300:
                expected_sha256 = (os.environ.get(RISK_SCRIPT_SHA256_ENV) or RISK_SCRIPT_SHA256).strip().lower()
                if expected_sha256:
                    actual_sha256 = hashlib.sha256(content).hexdigest()
                    if not hmac.compare_digest(actual_sha256, expected_sha256):
                        return _proxy_error('官方风控脚本完整性校验失败。', 502)

            upstream_mime = _media_type(getattr(upstream, 'headers', None))
            if resource == RISK_SCRIPT_RESOURCE:
                content_type = 'application/javascript; charset=utf-8'
            elif is_static:
                content_type = STATIC_MIME_TYPES[suffix]
            elif is_image:
                normalized_mime = 'image/jpeg' if upstream_mime == 'image/jpg' else upstream_mime
                if normalized_mime in RASTER_IMAGE_MIMES:
                    content_type = normalized_mime
                elif normalized_mime in ('', 'application/octet-stream'):
                    sniffed = _sniff_raster_mime(content)
                    if sniffed:
                        content_type = sniffed
                    elif 200 <= upstream.status_code < 300:
                        return _proxy_error('官方验证图片响应类型不受支持。', 502)
                    else:
                        content_type = 'text/plain; charset=utf-8'
                elif 200 <= upstream.status_code < 300:
                    return _proxy_error('官方验证图片响应类型不受支持。', 502)
                else:
                    content_type = 'text/plain; charset=utf-8'
            else:
                if upstream_mime == 'application/json' or upstream_mime.endswith('+json'):
                    content_type = 'application/json; charset=utf-8'
                else:
                    content_type = 'text/plain; charset=utf-8'

            return Response(
                content,
                status=upstream.status_code,
                headers={
                    'Content-Type': content_type,
                    'Cache-Control': 'no-store',
                    'X-Content-Type-Options': 'nosniff',
                    'Content-Security-Policy': PROXY_CSP,
                },
            )
        except requests.RequestsError:
            return _proxy_error('连接官方验证服务失败，请稍后重试。', 502)
