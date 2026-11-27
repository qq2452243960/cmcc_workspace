"""Regression tests for R-M17 (U7): main-app CSRF, exact-scheme Origin, and S-03 boundaries."""
from __future__ import annotations

from io import BytesIO
import json
import os
import re
import tempfile
import threading
import unittest
from unittest.mock import Mock, patch
from zipfile import ZipFile

from app import create_app
import desktop
from recharge.app import create_app as create_recharge_app
from recharge.cmcc import ActivityClient
from workspace.clients.desktop_browser import DefaultBrowserWindow
from workspace.platform_manager import PACKAGE_UPLOAD_PATH

PASSWORD = 'csrf-regression-password-123'


def _minimal_plugin_zip() -> bytes:
    buf = BytesIO()
    with ZipFile(buf, 'w') as zf:
        zf.writestr(
            'csrf_demo/manifest.json',
            json.dumps({
                'format_version': 1,
                'id': 'csrf-demo',
                'version': '1.0.0',
                'title': 'CSRF 测试活动',
                'module': 'activities.csrf_demo.plugin',
                'home': '/csrf-demo',
                'temporary': True,
            }),
        )
        zf.writestr('csrf_demo/__init__.py', '')
        zf.writestr('csrf_demo/plugin.py', 'def register(*args, **kwargs): return None\n')
    return buf.getvalue()


class MainAppCsrfAndOriginTests(unittest.TestCase):
    def setUp(self):
        self.tempdir = tempfile.TemporaryDirectory()
        self.addCleanup(self.tempdir.cleanup)
        self.app = create_app(enable_recharge=True, database_path=os.path.join(self.tempdir.name, 'accounts.sqlite3'))
        self.addCleanup(lambda: self.app.extensions['database'].close())
        self.client = self.app.test_client()
        self.security = self.app.extensions['access_security']
        self.base = 'http://127.0.0.1:5500'
        self.local = {'REMOTE_ADDR': '127.0.0.1'}
        self.remote_base = 'http://192.168.31.176:5500'
        self.remote = {'REMOTE_ADDR': '192.168.31.90'}

    def fetch_csrf(self, client=None, *, base_url=None, environ_overrides=None) -> str:
        c = client or self.client
        resp = c.get(
            '/api/csrf',
            base_url=base_url or self.base,
            environ_overrides=environ_overrides or self.local,
        )
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.headers.get('Cache-Control'), 'no-store')
        token = resp.json['csrf_token']
        self.assertIsInstance(token, str)
        self.assertGreaterEqual(len(token), 32)
        return token

    def login_local(self, client=None) -> str:
        c = client or self.client
        if not self.security.data['password_hash']:
            self.security.set_password(PASSWORD, '')
        token = self.fetch_csrf(c, base_url=self.base, environ_overrides=self.local)
        resp = c.post(
            '/api/access/login',
            json={'password': PASSWORD},
            base_url=self.base,
            environ_overrides=self.local,
            headers={'Origin': self.base, 'X-CSRF-Token': token},
        )
        self.assertEqual(resp.status_code, 200)
        return token

    def test_csrf_endpoint_is_public_stable_per_session_and_respects_fail_closed_503(self):
        # Accessible anonymously before password setup (both local and remote)
        local_token_1 = self.fetch_csrf(base_url=self.base, environ_overrides=self.local)
        local_token_2 = self.fetch_csrf(base_url=self.base, environ_overrides=self.local)
        self.assertEqual(local_token_1, local_token_2)

        remote_client = self.app.test_client()
        remote_token = self.fetch_csrf(remote_client, base_url=self.remote_base, environ_overrides=self.remote)
        self.assertNotEqual(local_token_1, remote_token)

        # Still respects R-H13 fail-closed 503 when access storage is broken
        self.security.load_error = 'simulated key error'
        try:
            err = self.client.get('/api/csrf', base_url=self.base, environ_overrides=self.local)
            self.assertEqual(err.status_code, 503)
            self.assertEqual(err.json['code'], 'ACCESS_STORAGE_ERROR')
        finally:
            self.security.load_error = ''

    def test_access_status_exact_keys_unchanged_and_remote_initial_setup_works(self):
        # S-03 boundary: GET /api/access/status returns exact key set unchanged
        status = self.client.get('/api/access/status', base_url=self.remote_base, environ_overrides=self.remote)
        self.assertEqual(status.status_code, 200)
        self.assertEqual(set(status.json), {'configured', 'local', 'authenticated', 'retry_after'})
        self.assertFalse(status.json['configured'])
        self.assertFalse(status.json['local'])

        # Missing CSRF token on remote initial setup -> 403 CSRF_REJECTED
        no_csrf = self.client.post(
            '/api/access/password',
            json={'password': PASSWORD, 'confirmation': PASSWORD},
            base_url=self.remote_base,
            environ_overrides=self.remote,
            headers={'Origin': self.remote_base},
        )
        self.assertEqual(no_csrf.status_code, 403)
        self.assertEqual(no_csrf.json['code'], 'CSRF_REJECTED')

        # S-03 boundary #3: remote initial password setup succeeds with GET /api/csrf + X-CSRF-Token
        token = self.fetch_csrf(base_url=self.remote_base, environ_overrides=self.remote)
        setup = self.client.post(
            '/api/access/password',
            json={'password': PASSWORD, 'confirmation': PASSWORD},
            base_url=self.remote_base,
            environ_overrides=self.remote,
            headers={'Origin': self.remote_base, 'X-CSRF-Token': token},
        )
        self.assertEqual(setup.status_code, 200)
        after = self.client.get('/api/access/status', base_url=self.remote_base, environ_overrides=self.remote)
        self.assertEqual(set(after.json), {'configured', 'local', 'authenticated', 'retry_after'})
        self.assertTrue(after.json['configured'])
        self.assertTrue(after.json['authenticated'])

    def test_main_app_posts_reject_missing_or_wrong_csrf_and_accept_valid_token(self):
        token = self.login_local()
        shared = self.app.extensions['unified_logins']
        saved = shared.remember('19900000088', 'synthetic-cookie', {}, 'synthetic-token')

        cases = (
            ('/api/features/coupons', {'enabled': False}, 200),
            ('/api/features/coupons', {'enabled': True}, 200),
            ('/api/logins/logout', {'id': saved.id}, 200),
            ('/api/access/password', {
                'current_password': PASSWORD,
                'password': PASSWORD,
                'confirmation': PASSWORD,
            }, 200),
            ('/api/access/logout', {}, 200),
            ('/api/access/login', {'password': PASSWORD}, 200),
        )
        for path, payload, ok_status in cases:
            for bad_headers in (
                {'Origin': self.base},
                {'Origin': self.base, 'X-CSRF-Token': ''},
                {'Origin': self.base, 'X-CSRF-Token': 'wrong-csrf-token'},
            ):
                with self.subTest(path=path, headers=bad_headers):
                    resp = self.client.post(
                        path,
                        json=payload,
                        base_url=self.base,
                        environ_overrides=self.local,
                        headers=bad_headers,
                    )
                    self.assertEqual(resp.status_code, 403)
                    self.assertEqual(resp.json['code'], 'CSRF_REJECTED')

            with self.subTest(path=path, valid=True):
                resp = self.client.post(
                    path,
                    json=payload,
                    base_url=self.base,
                    environ_overrides=self.local,
                    headers={'Origin': self.base, 'X-CSRF-Token': token},
                )
                self.assertEqual(resp.status_code, ok_status, resp.get_data(as_text=True))

        # Non-POST unsafe methods (PUT/DELETE/PATCH) also enforce CSRF
        for method in ('PUT', 'DELETE', 'PATCH'):
            resp = self.client.open(
                '/api/features/coupons',
                method=method,
                base_url=self.base,
                environ_overrides=self.local,
                headers={'Origin': self.base},
            )
            self.assertEqual(resp.status_code, 403, method)
            self.assertEqual(resp.json['code'], 'CSRF_REJECTED', method)

    def test_package_upload_enforces_both_csrf_and_exact_origin_before_early_return(self):
        token = self.login_local()
        archive = _minimal_plugin_zip()

        # Missing CSRF with valid Origin -> 403 CSRF_REJECTED
        no_csrf = self.client.post(
            PACKAGE_UPLOAD_PATH,
            data=archive,
            content_type='application/zip',
            base_url=self.base,
            environ_overrides=self.local,
            headers={'Origin': self.base},
        )
        self.assertEqual(no_csrf.status_code, 403)
        self.assertEqual(no_csrf.json['code'], 'CSRF_REJECTED')

        # Wrong CSRF with valid Origin -> 403 CSRF_REJECTED
        bad_csrf = self.client.post(
            PACKAGE_UPLOAD_PATH,
            data=archive,
            content_type='application/zip',
            base_url=self.base,
            environ_overrides=self.local,
            headers={'Origin': self.base, 'X-CSRF-Token': 'forged'},
        )
        self.assertEqual(bad_csrf.status_code, 403)
        self.assertEqual(bad_csrf.json['code'], 'CSRF_REJECTED')

        # Valid CSRF with missing Origin -> 403 (Origin required for package upload)
        no_origin = self.client.post(
            PACKAGE_UPLOAD_PATH,
            data=archive,
            content_type='application/zip',
            base_url=self.base,
            environ_overrides=self.local,
            headers={'X-CSRF-Token': token},
        )
        self.assertEqual(no_origin.status_code, 403)
        self.assertNotEqual((no_origin.get_json(silent=True) or {}).get('code'), 'CSRF_REJECTED')

        # Valid CSRF with cross-scheme Origin -> 403
        cross_scheme = self.client.post(
            PACKAGE_UPLOAD_PATH,
            data=archive,
            content_type='application/zip',
            base_url=self.base,
            environ_overrides=self.local,
            headers={'Origin': 'https://127.0.0.1:5500', 'X-CSRF-Token': token},
        )
        self.assertEqual(cross_scheme.status_code, 403)

        # Valid CSRF + valid exact Origin passes before_request (reaches platform_manager)
        with patch.dict(os.environ, {'LINGXI_ALLOW_UNSIGNED_PACKAGES': '1'}):
            ok = self.client.post(
                PACKAGE_UPLOAD_PATH,
                data=archive,
                content_type='application/zip',
                base_url=self.base,
                environ_overrides=self.local,
                headers={'Origin': self.base, 'X-CSRF-Token': token},
            )
        self.assertEqual(ok.status_code, 201, ok.get_data(as_text=True))

    def test_cross_scheme_origin_rejected_in_main_app_and_recharge_while_valid_domains_work(self):
        # 1. Main app: http vs https on same host:port -> 403
        http_base = 'http://127.0.0.1:5500'
        https_base = 'https://127.0.0.1:5500'
        http_token = self.login_local()

        resp_https_on_http = self.client.post(
            '/api/features/coupons',
            json={'enabled': True},
            base_url=http_base,
            environ_overrides=self.local,
            headers={'Origin': https_base, 'X-CSRF-Token': http_token},
        )
        self.assertEqual(resp_https_on_http.status_code, 403)

        # HTTPS request with http Origin -> 403; with https Origin -> 200
        https_client = self.app.test_client()
        https_token = self.fetch_csrf(https_client, base_url=https_base, environ_overrides=self.local)
        resp_http_on_https = https_client.post(
            '/api/access/login',
            json={'password': PASSWORD},
            base_url=https_base,
            environ_overrides=self.local,
            headers={'Origin': http_base, 'X-CSRF-Token': https_token},
        )
        self.assertEqual(resp_http_on_https.status_code, 403)

        resp_https_ok = https_client.post(
            '/api/access/login',
            json={'password': PASSWORD},
            base_url=https_base,
            environ_overrides=self.local,
            headers={'Origin': https_base, 'X-CSRF-Token': https_token},
        )
        self.assertEqual(resp_https_ok.status_code, 200)

        # Origin with path suffix or null rejected; single trailing slash handled cleanly
        for bad_origin in ('null', http_base + '/evil', 'https://workspace.example.com'):
            bad = self.client.post(
                '/api/features/coupons',
                json={'enabled': True},
                base_url=http_base,
                environ_overrides=self.local,
                headers={'Origin': bad_origin, 'X-CSRF-Token': http_token},
            )
            self.assertEqual(bad.status_code, 403, bad_origin)

        # S-03 boundary #7: valid domain / DDNS / reverse proxy with matching scheme+host works
        for domain_base in ('https://workspace.example.com', 'http://my-workspace.ddns.net:5500'):
            domain_client = self.app.test_client()
            domain_token = self.fetch_csrf(domain_client, base_url=domain_base, environ_overrides=self.remote)
            wrong_scheme = domain_base.replace('https://', 'http://', 1) if domain_base.startswith('https://') else domain_base.replace('http://', 'https://', 1)
            rejected = domain_client.post(
                '/api/access/login',
                json={'password': PASSWORD},
                base_url=domain_base,
                environ_overrides=self.remote,
                headers={'Origin': wrong_scheme, 'X-CSRF-Token': domain_token},
            )
            self.assertEqual(rejected.status_code, 403, domain_base)
            accepted = domain_client.post(
                '/api/access/login',
                json={'password': PASSWORD},
                base_url=domain_base,
                environ_overrides=self.remote,
                headers={'Origin': domain_base, 'X-CSRF-Token': domain_token},
            )
            self.assertEqual(accepted.status_code, 200, domain_base)

        # 2. /recharge sub-app (standalone & mounted): cross-scheme Origin -> 403 ORIGIN_REJECTED
        activity = ActivityClient()
        self.addCleanup(activity.http.close)
        recharge_client = create_recharge_app(activity).test_client()
        self.assertEqual(recharge_client.get('/', base_url=http_base).status_code, 200)
        with recharge_client.session_transaction(base_url=http_base) as sess:
            rc_csrf = sess['csrf']

        # http request with https Origin -> 403 ORIGIN_REJECTED
        rc_https_on_http = recharge_client.post(
            '/api/import',
            json={},
            base_url=http_base,
            headers={'Origin': https_base, 'X-CSRF-Token': rc_csrf},
        )
        self.assertEqual(rc_https_on_http.status_code, 403)
        self.assertEqual(rc_https_on_http.json['code'], 'ORIGIN_REJECTED')

        # https request with http Origin -> 403 ORIGIN_REJECTED
        self.assertEqual(recharge_client.get('/', base_url=https_base).status_code, 200)
        with recharge_client.session_transaction(base_url=https_base) as sess:
            rc_https_csrf = sess['csrf']
        rc_http_on_https = recharge_client.post(
            '/api/import',
            json={},
            base_url=https_base,
            headers={'Origin': http_base, 'X-CSRF-Token': rc_https_csrf},
        )
        self.assertEqual(rc_http_on_https.status_code, 403)
        self.assertEqual(rc_http_on_https.json['code'], 'ORIGIN_REJECTED')

        # Matching scheme+host on /recharge passes Origin & CSRF (reaches endpoint validation)
        rc_ok = recharge_client.post(
            '/api/import',
            json={},
            base_url=https_base,
            headers={'Origin': https_base, 'X-CSRF-Token': rc_https_csrf},
        )
        self.assertNotEqual(rc_ok.status_code, 403)

        # Mounted /recharge under main app also rejects cross-scheme Origin
        mounted_cross = self.client.get(
            '/recharge/api/accounts',
            base_url=http_base,
            environ_overrides=self.local,
            headers={'Origin': https_base},
        )
        self.assertEqual(mounted_cross.status_code, 403)

    def test_exact_four_exempt_routes_bypass_csrf_while_window_closed_enforces_it(self):
        window = DefaultBrowserWindow('http://127.0.0.1:5500/?desktop=1', opener=Mock(return_value=True), focus=Mock())
        quit_event = threading.Event()
        bearer = 'desktop-bearer-exempt-test'
        opened = []
        desktop.register_desktop_routes(
            self.app,
            window,
            quit_event=quit_event,
            token=bearer,
            port_getter=lambda: 5500,
            version='test',
            open_window=lambda: opened.append(True),
        )
        auth = {'Authorization': f'Bearer {bearer}'}

        # Exemptions 1 & 2: POST /_desktop/open and POST /_desktop/quit work WITHOUT X-CSRF-Token
        for cmd in ('open', 'quit'):
            resp = self.client.post(
                f'/_desktop/{cmd}',
                json={},
                base_url=self.base,
                environ_overrides=self.local,
                headers=auth,
            )
            self.assertEqual(resp.status_code, 200, cmd)
        self.assertEqual(len(opened), 1)
        self.assertTrue(quit_event.is_set())

        # Non-exempt browser endpoint POST /_desktop/window-closed MUST enforce X-CSRF-Token
        csrf_token = self.login_local()
        client_id = 'b' * 32
        no_csrf = self.client.post(
            '/_desktop/window-closed',
            json={'id': client_id},
            base_url=self.base,
            environ_overrides=self.local,
            headers={'Origin': self.base},
        )
        self.assertEqual(no_csrf.status_code, 403)
        self.assertEqual(no_csrf.json['code'], 'CSRF_REJECTED')

        with_csrf = self.client.post(
            '/_desktop/window-closed',
            json={'id': client_id},
            base_url=self.base,
            environ_overrides=self.local,
            headers={'Origin': self.base, 'X-CSRF-Token': csrf_token},
        )
        self.assertEqual(with_csrf.status_code, 200)

        # Exemptions 3 & 4: /coupon-verification/* and /login-verification/* are NOT rejected with CSRF_REJECTED
        for prefix in ('/coupon-verification/unknown-sdk-probe', '/login-verification/unknown-sdk-probe'):
            resp = self.client.post(
                prefix,
                data='param=1',
                content_type='application/x-www-form-urlencoded',
                base_url=self.base,
                environ_overrides=self.local,
                headers={'Origin': self.base},
            )
            payload = resp.get_json(silent=True) or {}
            self.assertNotEqual(payload.get('code'), 'CSRF_REJECTED', prefix)

    def test_templates_emit_isolated_workspace_csrf_meta_without_colliding_with_recharge(self):
        # Anonymous /access (React & legacy rollback) emits workspace-csrf-token
        access_react = self.client.get('/access', base_url=self.base, environ_overrides=self.local)
        self.assertEqual(access_react.status_code, 200)
        html_access = access_react.get_data(as_text=True)
        match_access = re.search(r'<meta name="workspace-csrf-token" content="([^"]+)"', html_access)
        self.assertIsNotNone(match_access)
        self.assertNotIn('name="csrf-token"', html_access)

        with patch.dict(os.environ, {'LINGXI_UI_LEGACY_ROUTES': 'access'}):
            access_legacy = self.client.get('/access', base_url=self.base, environ_overrides=self.local)
            self.assertEqual(access_legacy.status_code, 200)
            html_access_legacy = access_legacy.get_data(as_text=True)
            match_legacy = re.search(r'<meta name="workspace-csrf-token" content="([^"]+)"', html_access_legacy)
            self.assertIsNotNone(match_legacy)
            self.assertEqual(match_legacy.group(1), match_access.group(1))

        # Authenticate using the token extracted directly from the /access HTML meta tag
        self.security.set_password(PASSWORD, '')
        login = self.client.post(
            '/api/access/login',
            json={'password': PASSWORD},
            base_url=self.base,
            environ_overrides=self.local,
            headers={'Origin': self.base, 'X-CSRF-Token': match_access.group(1)},
        )
        self.assertEqual(login.status_code, 200)

        # Authenticated React page, legacy page, and built-in activity page emit workspace-csrf-token
        for path, env_patch in (
            ('/', {}),
            ('/daily-gold', {}),
            ('/platforms', {'LINGXI_UI_LEGACY_ROUTES': 'platforms'}),
        ):
            with patch.dict(os.environ, env_patch):
                resp = self.client.get(path, base_url=self.base, environ_overrides=self.local)
                self.assertEqual(resp.status_code, 200, path)
                html = resp.get_data(as_text=True)
                meta = re.search(r'<meta name="workspace-csrf-token" content="([^"]+)"', html)
                self.assertIsNotNone(meta, path)
                self.assertEqual(meta.group(1), match_access.group(1), path)
                self.assertNotIn('name="csrf-token"', html, path)

        # /recharge/ emits ONLY its isolated <meta name="csrf-token"> (never workspace-csrf-token)
        rc_page = self.client.get('/recharge/', base_url=self.base, environ_overrides=self.local)
        self.assertEqual(rc_page.status_code, 200)
        rc_html = rc_page.get_data(as_text=True)
        self.assertRegex(rc_html, r'<meta name="csrf-token" content="[^"]+"')
        self.assertNotIn('name="workspace-csrf-token"', rc_html)


if __name__ == '__main__':
    unittest.main()
