import base64
import hashlib
import os
from pathlib import Path
import re
import tempfile
import unittest
from unittest.mock import Mock, patch

from flask import Flask

from app import create_app
import features.coupons.captcha as captcha_module
from features.coupons.captcha import (
    APP_ID,
    COUPON_UPSTREAM_ORIGIN,
    LOGIN_UPSTREAM_ORIGIN,
    MAX_RESPONSE_BYTES,
    OFFICIAL_ORIGIN,
    PROXY_CSP,
    RISK_SCRIPT_SHA256_ENV,
    register_coupon_captcha,
)
from workspace.accounts.login import LOGIN_CAPTCHA_APP_ID
from workspace.http_transport import requests


class Upstream:
    def __init__(self):
        self.status_code = 200
        self.content = b'official public script bytes'
        self.headers = {'Content-Type': 'application/javascript', 'Set-Cookie': 'external=private'}


class Session:
    def __init__(self):
        self.calls = []
        self.response = Upstream()
        self.error = None

    def __enter__(self):
        return self

    def __exit__(self, *_):
        pass

    def request(self, method, url, **kwargs):
        self.calls.append((method, url, kwargs))
        if self.error:
            raise self.error
        return self.response


class CouponCaptchaTests(unittest.TestCase):
    def setUp(self):
        self.session = Session()
        app = Flask(__name__)
        self.wallet = Mock()
        self.wallet.wallet_sdk.return_value = self.session.response
        app.extensions['coupon_uses'] = self.wallet
        register_coupon_captcha(app, session_factory=lambda: self.session)
        self.client = app.test_client()

    def test_public_sdk_resource_rewrites_origin_and_referer_to_official_domain_and_keeps_bytes(self):
        response = self.client.get(
            '/coupon-verification/mgt/decision-captcha/zw-captcha/libs/greenseer.js?t=123',
            base_url='http://192.168.31.176:5500',
            headers={
                'Origin': 'http://192.168.31.176:5500',
                'Referer': 'http://192.168.31.176:5500/static/coupon-captcha.html?foo=1',
                'User-Agent': 'Browser-Test',
            },
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data, self.session.response.content)
        self.assertEqual(response.headers['Content-Type'], 'application/javascript; charset=utf-8')
        self.assertEqual(response.headers['Content-Security-Policy'], PROXY_CSP)
        self.assertEqual(response.headers['X-Content-Type-Options'], 'nosniff')
        method, url, options = self.session.calls[0]
        self.assertEqual(method, 'GET')
        self.assertEqual(url, OFFICIAL_ORIGIN+'/mgt/decision-captcha/zw-captcha/libs/greenseer.js?t=123')
        self.assertEqual(options['headers']['Origin'], COUPON_UPSTREAM_ORIGIN)
        self.assertEqual(options['headers']['Referer'], COUPON_UPSTREAM_ORIGIN + '/')
        self.assertNotIn('192.168.31.176', str(options['headers']))
        self.assertEqual(options['headers']['User-Agent'], 'Browser-Test')
        self.assertFalse(options['allow_redirects'])
        self.assertNotIn('Set-Cookie', response.headers)

    def test_verify_form_is_forwarded_verbatim_without_local_credentials_or_local_origin(self):
        body = b'sid=example%2Bsession&token=human%20input&x=1&x=2'
        self.client.set_cookie('session', 'local-login')
        response = self.client.post(
            '/coupon-verification/mgt/decision-captcha/api/v1?debug=0',
            base_url='http://localhost:5500',
            data=body,
            content_type='application/x-www-form-urlencoded',
            headers={
                'Origin': 'http://localhost:5500',
                'Referer': 'http://localhost:5500/static/coupon-captcha.html',
                'Authorization': 'local-secret',
            },
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers['Content-Type'], 'text/plain; charset=utf-8')
        self.assertEqual(response.headers['Content-Security-Policy'], PROXY_CSP)
        self.assertEqual(response.headers['X-Content-Type-Options'], 'nosniff')
        _, _, options = self.session.calls[0]
        self.assertEqual(options['data'], body)
        self.assertEqual(options['headers']['Origin'], COUPON_UPSTREAM_ORIGIN)
        self.assertEqual(options['headers']['Referer'], COUPON_UPSTREAM_ORIGIN + '/')
        self.assertNotIn('localhost', str(options['headers']))
        self.assertNotIn('Cookie', options['headers'])
        self.assertNotIn('Authorization', options['headers'])

    def test_unknown_paths_svg_html_and_traversal_never_contact_upstream(self):
        for path in ['https://other.example/file.js', 'mgt/decision-captcha/../admin.js',
                     'mgt/decision-captcha/%2e%2e/admin.js', 'mgt/decision-captcha/%252e%252e/admin.js',
                     'mgt/decision-captcha/zw-captcha/a\\b.js', 'mgt/decision-captcha/zw-captcha/a.html',
                     'mgt/decision-captcha/zw-captcha/icon.svg',
                     'mgt/decision-captcha/api/logo/not-the-app', 'mgt/decision-captcha/admin',
                     'mgt/decision-engine/udid/other']:
            with self.subTest(path=path):
                resp = self.client.get('/coupon-verification/'+path)
                self.assertEqual(resp.status_code, 404)
                self.assertEqual(resp.headers['Content-Security-Policy'], PROXY_CSP)
                self.assertEqual(resp.headers['X-Content-Type-Options'], 'nosniff')
        self.assertEqual(self.session.calls, [])

    def test_wallet_sdk_rewrites_origin_to_touch_10086_and_preserves_official_device_headers(self):
        self.session.response.headers = {'Content-Type': 'application/json', 'Set-Cookie': 'external=private'}
        self.client.set_cookie('_zw_kvani5r', 'real-browser-lid', domain='192.168.1.50')
        self.client.set_cookie('session', 'private-local-login', domain='192.168.1.50')
        response = self.client.get(
            '/coupon-verification/wallet/udid/c1?operation_id=wallet-op&sdk_arg=preserved',
            base_url='http://192.168.1.50:5500',
            headers={
                'Origin': 'http://192.168.1.50:5500',
                'Referer': 'http://192.168.1.50:5500/static/coupon-risk.html',
                'appId': APP_ID,
                'param': 'real-sdk-output',
                'User-Agent': 'Actual-Browser',
                'Cookie': 'session=private',
                'Authorization': 'private',
            },
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers['Content-Type'], 'application/json; charset=utf-8')
        self.assertEqual(response.headers['Content-Security-Policy'], PROXY_CSP)
        self.assertEqual(response.headers['X-Content-Type-Options'], 'nosniff')
        operation_id, method, query, headers, body, lid = self.wallet.wallet_sdk.call_args.args
        self.assertEqual((operation_id, method, query, lid), ('wallet-op', 'GET', 'sdk_arg=preserved', 'real-browser-lid'))
        self.assertEqual(headers['Origin'], COUPON_UPSTREAM_ORIGIN)
        self.assertEqual(headers['Referer'], COUPON_UPSTREAM_ORIGIN + '/')
        self.assertNotIn('192.168.1.50', str(headers))
        self.assertEqual(headers['appId'], APP_ID)
        self.assertEqual(headers['param'], 'real-sdk-output')
        self.assertNotIn('Cookie', headers)
        self.assertNotIn('Authorization', headers)
        self.assertEqual(self.session.calls, [])
        self.assertNotIn('Set-Cookie', response.headers)
        js_resp = self.client.get('/coupon-verification/wallet/index-private-web_a54cc0c.js')
        self.assertEqual(js_resp.status_code, 200)
        self.assertEqual(js_resp.headers['Content-Type'], 'application/javascript; charset=utf-8')
        self.assertEqual(self.session.calls[-1][1], 'https://touch.10086.cn/i/mobile/component/index-private-web_a54cc0c.js')
        self.assertEqual(self.session.calls[-1][2]['headers']['Origin'], COUPON_UPSTREAM_ORIGIN)
        self.assertEqual(self.session.calls[-1][2]['headers']['Referer'], COUPON_UPSTREAM_ORIGIN + '/')
        self.assertEqual(self.client.post('/coupon-verification/wallet/index-private-web_a54cc0c.js').status_code, 405)

    def test_apply_verify_and_static_methods_are_separate(self):
        self.session.response.headers = {'Content-Type': 'application/json'}
        for name in ('a', 'a2', 'a3'):
            self.assertEqual(self.client.get('/coupon-verification/mgt/decision-captcha/api/'+name).status_code, 200)
            self.assertEqual(self.client.post('/coupon-verification/mgt/decision-captcha/api/'+name).status_code, 405)
        self.session.response.headers = {'Content-Type': 'image/png'}
        self.assertEqual(self.client.get('/coupon-verification/mgt/decision-captcha/api/p1').status_code, 200)
        self.assertEqual(self.client.post('/coupon-verification/mgt/decision-captcha/api/p1').status_code, 405)
        self.assertEqual(self.client.get('/coupon-verification/mgt/decision-captcha/api/logo/'+APP_ID).status_code, 200)
        self.session.response.headers = {'Content-Type': 'application/json'}
        for name in ('v1', 'v2', 'v3'):
            self.assertEqual(self.client.get('/coupon-verification/mgt/decision-captcha/api/'+name).status_code, 405)
            self.assertEqual(self.client.post('/coupon-verification/mgt/decision-captcha/api/'+name).status_code, 200)
        self.assertEqual(self.client.post('/coupon-verification/mgt/decision-captcha/zw-captcha/index.js').status_code, 405)

    def test_login_slider_uses_official_m1_endpoint_and_login_10086_origin_referer(self):
        self.assertEqual(self.client.get('/coupon-verification/mgt/decision-engine/udid/m1').status_code, 404)
        response = self.client.get(
            '/login-verification/mgt/decision-engine/udid/m1',
            base_url='http://127.0.0.1:5500',
            headers={
                'Origin': 'http://127.0.0.1:5500',
                'Referer': 'http://127.0.0.1:5500/static/login-captcha.html?challenge_id=abc',
                'appId': LOGIN_CAPTCHA_APP_ID,
                'param': 'official-sdk-output',
            },
        )
        self.assertEqual(response.status_code, 200)
        method, url, options = self.session.calls[-1]
        self.assertEqual((method, url), ('GET', OFFICIAL_ORIGIN+'/mgt/decision-engine/udid/m1'))
        self.assertEqual(options['headers']['Origin'], LOGIN_UPSTREAM_ORIGIN)
        self.assertEqual(options['headers']['Referer'], LOGIN_UPSTREAM_ORIGIN + '/')
        self.assertNotIn('127.0.0.1', str(options['headers']))
        self.assertEqual(options['headers']['appId'], LOGIN_CAPTCHA_APP_ID)
        self.assertEqual(options['headers']['param'], 'official-sdk-output')

    def test_upstream_rejection_is_preserved_and_redirect_is_never_followed(self):
        self.session.response.status_code = 403
        self.session.response.content = b'{"error":"origin rejected"}'
        response = self.client.get('/coupon-verification/mgt/decision-captcha/zw-captcha/index.js')
        self.assertEqual((response.status_code, response.data), (403, self.session.response.content))
        self.session.response.status_code = 302
        self.session.response.headers['Location'] = 'https://other.example/'
        response = self.client.get('/coupon-verification/mgt/decision-captcha/zw-captcha/index.js')
        self.assertEqual(response.status_code, 502)
        self.assertNotIn('Location', response.headers)

    def test_login_resources_share_only_public_captcha_transport_and_have_separate_app_id(self):
        for name in ('wallet/index-private-web_a54cc0c.js', 'wallet/udid/c1',
                     'mgt/decision-captcha/api/logo/'+APP_ID):
            self.assertEqual(self.client.get('/login-verification/'+name).status_code, 404)
        self.assertEqual(self.session.calls, [])
        self.session.response.headers = {'Content-Type': 'image/png'}
        path = '/login-verification/mgt/decision-captcha/api/logo/'+LOGIN_CAPTCHA_APP_ID
        self.assertEqual(self.client.get(path).status_code, 200)
        self.assertEqual(self.client.get('/coupon-verification/mgt/decision-captcha/api/logo/'+LOGIN_CAPTCHA_APP_ID).status_code, 404)
        self.assertEqual(self.client.post('/login-verification/mgt/decision-captcha/api/a').status_code, 405)
        self.session.response.headers = {'Content-Type': 'application/json'}
        self.assertEqual(self.client.post('/login-verification/mgt/decision-captcha/api/v1', data=b'human-input').status_code, 200)

    def test_network_error_does_not_echo_challenge_parameters(self):
        self.session.error = requests.RequestsError('private challenge parameter')
        response = self.client.get('/coupon-verification/mgt/decision-captcha/api/a')
        self.assertEqual(response.status_code, 502)
        self.assertNotIn('private', response.get_data(as_text=True))

    def test_html_and_svg_upstream_content_types_are_rejected_or_rewritten_with_sandbox_csp(self):
        # Image routes reject text/html and image/svg+xml with 502 while allowing raster images
        for bad_mime in ('text/html; charset=utf-8', 'image/svg+xml'):
            for route in (
                '/coupon-verification/mgt/decision-captcha/api/p1',
                '/coupon-verification/mgt/decision-captcha/api/logo/' + APP_ID,
                '/login-verification/mgt/decision-captcha/api/logo/' + LOGIN_CAPTCHA_APP_ID,
            ):
                with self.subTest(route=route, bad_mime=bad_mime):
                    self.session.response.status_code = 200
                    self.session.response.content = b'<svg onload="alert(1)"></svg>'
                    self.session.response.headers = {'Content-Type': bad_mime}
                    resp = self.client.get(route)
                    self.assertEqual(resp.status_code, 502)
                    self.assertEqual(resp.headers['Content-Security-Policy'], PROXY_CSP)
                    self.assertEqual(resp.headers['X-Content-Type-Options'], 'nosniff')
                    self.assertNotIn('html', resp.headers['Content-Type'])
                    self.assertNotIn('svg', resp.headers['Content-Type'])

        # Raster image MIME types pass through cleanly
        for good_mime in ('image/png', 'image/jpeg', 'image/gif', 'image/webp'):
            self.session.response.status_code = 200
            self.session.response.content = b'raster-bytes'
            self.session.response.headers = {'Content-Type': good_mime}
            resp = self.client.get('/coupon-verification/mgt/decision-captcha/api/p1')
            self.assertEqual(resp.status_code, 200)
            self.assertEqual(resp.headers['Content-Type'], good_mime)
            self.assertEqual(resp.headers['Content-Security-Policy'], PROXY_CSP)

        # API routes rewrite text/html and image/svg+xml to text/plain; charset=utf-8
        for bad_mime in ('text/html; charset=utf-8', 'image/svg+xml'):
            self.session.response.status_code = 200
            self.session.response.content = b'<script>alert(1)</script>'
            self.session.response.headers = {'Content-Type': bad_mime}
            resp = self.client.get('/coupon-verification/mgt/decision-captcha/api/a')
            self.assertEqual(resp.status_code, 200)
            self.assertEqual(resp.headers['Content-Type'], 'text/plain; charset=utf-8')
            self.assertEqual(resp.headers['Content-Security-Policy'], PROXY_CSP)
            self.assertEqual(resp.headers['X-Content-Type-Options'], 'nosniff')

        # Risk JS and static assets always force exact route MIME (never text/html or image/svg+xml)
        self.session.response.status_code = 200
        self.session.response.content = b'<html><body>not js</body></html>'
        self.session.response.headers = {'Content-Type': 'text/html'}
        risk_resp = self.client.get('/coupon-verification/wallet/index-private-web_a54cc0c.js')
        self.assertEqual(risk_resp.status_code, 200)
        self.assertEqual(risk_resp.headers['Content-Type'], 'application/javascript; charset=utf-8')
        self.assertEqual(risk_resp.headers['Content-Security-Policy'], PROXY_CSP)
        self.assertEqual(risk_resp.headers['X-Content-Type-Options'], 'nosniff')

        css_resp = self.client.get('/coupon-verification/mgt/decision-captcha/zw-captcha/style.css')
        self.assertEqual(css_resp.status_code, 200)
        self.assertEqual(css_resp.headers['Content-Type'], 'text/css; charset=utf-8')

    def test_oversized_upstream_body_returns_502(self):
        self.session.response.status_code = 200
        self.session.response.headers = {'Content-Type': 'application/javascript'}
        self.session.response.content = b'x' * (MAX_RESPONSE_BYTES + 1)
        resp = self.client.get('/coupon-verification/wallet/index-private-web_a54cc0c.js')
        self.assertEqual(resp.status_code, 502)
        self.assertEqual(resp.headers['Content-Security-Policy'], PROXY_CSP)
        self.assertEqual(resp.headers['X-Content-Type-Options'], 'nosniff')

        # Oversized Content-Length header is rejected even with small mock body
        self.session.response.content = b'small'
        self.session.response.headers = {
            'Content-Type': 'application/javascript',
            'Content-Length': str(MAX_RESPONSE_BYTES + 1),
        }
        resp_hdr = self.client.get('/coupon-verification/wallet/index-private-web_a54cc0c.js')
        self.assertEqual(resp_hdr.status_code, 502)

        # Exact limit is allowed
        self.session.response.content = b'x' * MAX_RESPONSE_BYTES
        self.session.response.headers = {'Content-Type': 'application/javascript'}
        resp_ok = self.client.get('/coupon-verification/wallet/index-private-web_a54cc0c.js')
        self.assertEqual(resp_ok.status_code, 200)

    def test_risk_script_sha256_verification_hook_blocks_mismatch_and_allows_match(self):
        script_bytes = b'window._zw = { ConstID: function() {} };'
        expected = hashlib.sha256(script_bytes).hexdigest()
        self.session.response.status_code = 200
        self.session.response.content = script_bytes
        self.session.response.headers = {'Content-Type': 'application/javascript'}

        with patch.dict(os.environ, {RISK_SCRIPT_SHA256_ENV: expected}):
            ok_resp = self.client.get('/coupon-verification/wallet/index-private-web_a54cc0c.js')
            self.assertEqual(ok_resp.status_code, 200)
            self.assertEqual(ok_resp.data, script_bytes)
            self.assertEqual(ok_resp.headers['Content-Type'], 'application/javascript; charset=utf-8')

            self.session.response.content = script_bytes + b'/* tampered */'
            bad_resp = self.client.get('/coupon-verification/wallet/index-private-web_a54cc0c.js')
            self.assertEqual(bad_resp.status_code, 502)
            self.assertEqual(bad_resp.headers['Content-Security-Policy'], PROXY_CSP)
            self.assertEqual(bad_resp.headers['X-Content-Type-Options'], 'nosniff')

        # Module constant fallback also enforces verification when env var is unset
        with patch.dict(os.environ, {RISK_SCRIPT_SHA256_ENV: ''}), \
             patch.object(captcha_module, 'RISK_SCRIPT_SHA256', expected):
            self.session.response.content = script_bytes + b'/* tampered */'
            self.assertEqual(
                self.client.get('/coupon-verification/wallet/index-private-web_a54cc0c.js').status_code,
                502,
            )
            self.session.response.content = script_bytes
            self.assertEqual(
                self.client.get('/coupon-verification/wallet/index-private-web_a54cc0c.js').status_code,
                200,
            )


class FullAppCaptchaCspTests(unittest.TestCase):
    def setUp(self):
        self.tempdir = tempfile.TemporaryDirectory()
        self.addCleanup(self.tempdir.cleanup)
        self.app = create_app(
            enable_recharge=False,
            database_path=os.path.join(self.tempdir.name, 'accounts.sqlite3'),
        )
        self.addCleanup(lambda: self.app.extensions['database'].close())
        self.client = self.app.test_client()
        csrf = self.client.get('/api/csrf').json['csrf_token']
        resp = self.client.post(
            '/api/access/password',
            json={'password': 'captcha-csp-password-123', 'confirmation': 'captcha-csp-password-123'},
            headers={'X-CSRF-Token': csrf},
        )
        self.assertEqual(resp.status_code, 200)

    def test_proxy_routes_and_coupon_risk_html_emit_strict_csp_and_matching_script_hash(self):
        # Proxy routes get sandbox CSP + nosniff from app.py after_request even on 404
        for path in (
            '/coupon-verification/mgt/decision-captcha/zw-captcha/evil.svg',
            '/login-verification/mgt/decision-captcha/zw-captcha/evil.html',
        ):
            resp = self.client.get(path)
            self.assertEqual(resp.status_code, 404, path)
            self.assertEqual(resp.headers['Content-Security-Policy'], PROXY_CSP, path)
            self.assertEqual(resp.headers['X-Content-Type-Options'], 'nosniff', path)

        # /static/coupon-risk.html gets strict CSP with exact SHA-256 hash of its inline script and zero unsafe-inline
        with self.client.get('/static/coupon-risk.html') as risk_page:
            self.assertEqual(risk_page.status_code, 200)
            csp = risk_page.headers['Content-Security-Policy']
            self.assertIn("default-src 'none'", csp)
            self.assertIn("connect-src 'self'", csp)
            self.assertIn("frame-ancestors 'self'", csp)
            self.assertNotIn("'unsafe-inline'", csp)
            self.assertEqual(risk_page.headers['X-Content-Type-Options'], 'nosniff')
            html = risk_page.get_data(as_text=True)

        match = re.search(r'<script>(.*)</script>', html, re.S)
        self.assertIsNotNone(match)
        script_body = match.group(1).replace('\r\n', '\n')
        digest = base64.b64encode(hashlib.sha256(script_body.encode('utf-8')).digest()).decode('ascii')
        self.assertIn(f"script-src 'self' 'sha256-{digest}'", csp)
        self.assertTrue((Path(__file__).resolve().parent.parent / 'static' / 'coupon-risk.html').is_file())


if __name__ == '__main__':
    unittest.main()
