"""Regression tests for Android outer WSGI token middleware and MainActivity guards."""
import json
import os
from pathlib import Path
import re
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from app import create_app
from workspace.access_security import AccessGate
from workspace.clients import android_runtime
from workspace.clients.android_runtime import AndroidMobileTokenGate, install_mobile_token_gate

MAIN_ACTIVITY = (
    Path(__file__).resolve().parents[1]
    / 'android/app/src/main/java/cn/pppyl/lingxiworkspace/MainActivity.java'
)


def _extract_brace_block(source, marker):
    start = source.index(marker)
    open_brace = source.index('{', start)
    depth = 0
    for idx in range(open_brace, len(source)):
        ch = source[idx]
        if ch == '{':
            depth += 1
        elif ch == '}':
            depth -= 1
            if depth == 0:
                return source[open_brace:idx + 1]
    raise AssertionError(f'Unclosed block for {marker!r}')


class AndroidMobileTokenGateTests(unittest.TestCase):
    def setUp(self):
        self.app = create_app(enable_recharge=True)
        self.token = 'android-session-secret-token-0123456789'
        self.base = 'http://127.0.0.1:5500'
        self.loopback = {'REMOTE_ADDR': '127.0.0.1'}
        self.access_gate_calls = 0

        real_access_gate = self.app.wsgi_app
        self.assertIsInstance(real_access_gate, AccessGate)

        def spy_access_gate(environ, start_response):
            self.access_gate_calls += 1
            return real_access_gate(environ, start_response)

        self.app.wsgi_app = spy_access_gate
        install_mobile_token_gate(self.app, self.token)
        self.client = self.app.test_client()

    def _assert_forbidden_json(self, response):
        self.assertEqual(response.status_code, 403)
        self.assertTrue(response.content_type.startswith('application/json'))
        self.assertEqual(response.json, {'error': '请从本地工具台应用打开页面。'})
        self.assertEqual(response.headers.get('X-Content-Type-Options'), 'nosniff')
        self.assertEqual(response.headers.get('Cache-Control'), 'no-store')
        self.assertEqual(response.headers.get('X-Frame-Options'), 'DENY')
        self.assertEqual(
            response.headers.get('Content-Security-Policy'),
            "default-src 'none'; frame-ancestors 'none'",
        )

    def test_missing_or_invalid_cookie_rejected_before_access_gate_and_recharge(self):
        raw_client = self.app.test_client(use_cookies=False)
        paths = (
            '/',
            '/access',
            '/api/access/status',
            '/static/access.js',
            '/recharge/',
            '/recharge/api/accounts',
        )
        for path in paths:
            with self.subTest(case='missing', path=path):
                response = raw_client.get(path, base_url=self.base, environ_overrides=self.loopback)
                self._assert_forbidden_json(response)

        for label, cookie_header in (
            ('wrong', 'lingxi_mobile=wrong-token'),
            ('empty', 'lingxi_mobile='),
            ('non_ascii', 'lingxi_mobile=中文令牌'),
            ('invalid_utf8_bytes', 'lingxi_mobile=\xff\xfe'),
            ('duplicate_smuggle', f'lingxi_mobile=wrong; lingxi_mobile={self.token}'),
            ('duplicate_valid_first', f'lingxi_mobile={self.token}; lingxi_mobile=wrong'),
        ):
            for path in ('/', '/access', '/api/access/status', '/recharge/api/accounts'):
                with self.subTest(case=label, path=path):
                    response = raw_client.get(
                        path,
                        base_url=self.base,
                        environ_overrides={**self.loopback, 'HTTP_COOKIE': cookie_header},
                    )
                    self._assert_forbidden_json(response)

        self.assertEqual(self.access_gate_calls, 0)

    def test_valid_cookie_passes_through_to_access_gate_and_mounted_recharge_app(self):
        self.client.set_cookie('lingxi_mobile', self.token, domain='127.0.0.1', path='/')

        status = self.client.get('/api/access/status', base_url=self.base, environ_overrides=self.loopback)
        self.assertEqual(status.status_code, 200)
        self.assertFalse(status.json['configured'])

        access_page = self.client.get('/access', base_url=self.base, environ_overrides=self.loopback)
        self.assertEqual(access_page.status_code, 200)
        csrf_match = re.search(r'<meta name="workspace-csrf-token" content="([^"]+)"', access_page.get_data(as_text=True))
        self.assertIsNotNone(csrf_match)
        csrf_token = csrf_match.group(1)

        root = self.client.get('/', base_url=self.base, environ_overrides=self.loopback)
        self.assertEqual(root.status_code, 303)
        self.assertIn('/access?next=', root.location)

        recharge_before_login = self.client.get(
            '/recharge/api/accounts', base_url=self.base, environ_overrides=self.loopback
        )
        self.assertEqual(recharge_before_login.status_code, 428)
        self.assertEqual(recharge_before_login.json['code'], 'ACCESS_SETUP_REQUIRED')
        self.assertEqual(self.access_gate_calls, 4)

        setup = self.client.post(
            '/api/access/password',
            json={'password': 'android-pass-123', 'confirmation': 'android-pass-123'},
            base_url=self.base,
            environ_overrides=self.loopback,
            headers={'Origin': self.base, 'X-CSRF-Token': csrf_token},
        )
        self.assertEqual(setup.status_code, 200)

        recharge_after_login = self.client.get(
            '/recharge/api/accounts', base_url=self.base, environ_overrides=self.loopback
        )
        self.assertEqual(recharge_after_login.status_code, 200)

        # Even with a valid workspace_access cookie, removing lingxi_mobile blocks before AccessGate.
        calls_before = self.access_gate_calls
        self.client.delete_cookie('lingxi_mobile', domain='127.0.0.1', path='/')
        dropped = self.client.get(
            '/recharge/api/accounts',
            base_url=self.base,
            environ_overrides=self.loopback,
        )
        self._assert_forbidden_json(dropped)
        self.assertEqual(self.access_gate_calls, calls_before)

    def test_android_runtime_start_installs_outer_gate_without_before_request_hooks(self):
        fresh_app = create_app(enable_recharge=True)
        before_root = list(fresh_app.before_request_funcs.get(None, ()))
        before_recharge = list(fresh_app.extensions['recharge_app'].before_request_funcs.get(None, ()))

        fake_server = SimpleNamespace(effective_port=18432, run=Mock(), close=Mock())
        started_keys = []

        for key in (
            'session_maintenance', 'lingxi_scheduler', 'checkin_scheduler',
            'monthly_coupon_scheduler', 'star_day_scheduler', 'net_age_surprise_scheduler',
            'platform_manager', 'update_checker',
        ):
            fresh_app.extensions[key] = SimpleNamespace(start=lambda k=key: started_keys.append(k), stop=Mock(), shutdown=Mock())
        fresh_app.extensions['recharge_app'].extensions['scheduler'] = SimpleNamespace(
            start=lambda: started_keys.append('recharge_scheduler'), stop=Mock()
        )
        fresh_app.extensions['network_settings'] = SimpleNamespace(attach=Mock())

        fake_app_module = SimpleNamespace(app=fresh_app)
        fake_waitress = SimpleNamespace(create_server=Mock(return_value=fake_server))
        prev_server, prev_app = android_runtime._server, android_runtime._app

        try:
            with tempfile.TemporaryDirectory() as tmpdir, \
                 patch.dict(os.environ, {}, clear=False), \
                 patch.dict(sys.modules, {'app': fake_app_module, 'waitress': fake_waitress}), \
                 patch('workspace.clients.android_runtime.threading.Thread') as thread_cls:
                thread_cls.return_value.start = Mock()
                payload = json.loads(android_runtime.start(tmpdir))
        finally:
            android_runtime._server, android_runtime._app = prev_server, prev_app

        self.assertEqual(payload['url'], 'http://127.0.0.1:18432/')
        self.assertTrue(payload['token'])
        self.assertIsInstance(fresh_app.wsgi_app, AndroidMobileTokenGate)
        self.assertIsInstance(fresh_app.wsgi_app.application, AccessGate)
        self.assertEqual(list(fresh_app.before_request_funcs.get(None, ())), before_root)
        self.assertEqual(list(fresh_app.extensions['recharge_app'].before_request_funcs.get(None, ())), before_recharge)

        client = fresh_app.test_client()
        denied = client.get('/api/access/status', base_url=self.base, environ_overrides=self.loopback)
        self._assert_forbidden_json(denied)
        client.set_cookie('lingxi_mobile', payload['token'], domain='127.0.0.1', path='/')
        allowed = client.get('/api/access/status', base_url=self.base, environ_overrides=self.loopback)
        self.assertEqual(allowed.status_code, 200)


class MainActivitySourceGuardTests(unittest.TestCase):
    def test_download_listener_and_activity_launch_guards(self):
        source = MAIN_ACTIVITY.read_text(encoding='utf-8')

        download_block = _extract_brace_block(source, 'web.setDownloadListener(')
        self.assertIn('local.getPort() > 0', download_block)
        self.assertIn('source.getPath() != null', download_block)
        self.assertIn('catch (ActivityNotFoundException', download_block)
        self.assertIn('packageExport = null;', download_block)
        self.assertIn('Toast.makeText(', download_block)

        chooser_block = _extract_brace_block(source, 'onShowFileChooser(')
        self.assertIn('catch (ActivityNotFoundException', chooser_block)
        self.assertIn('packageFile.onReceiveValue(null);', chooser_block)
        self.assertIn('packageFile = null;', chooser_block)
        self.assertIn('Toast.makeText(', chooser_block)

        options_block = _extract_brace_block(source, 'onOptionsItemSelected(')
        self.assertIn('ACTION_APPLICATION_DETAILS_SETTINGS', options_block)
        self.assertIn('catch (ActivityNotFoundException', options_block)
        self.assertIn('Toast.makeText(', options_block)

        # Every startActivity / startActivityForResult call must be inside a try/catch for ActivityNotFoundException.
        total_launches = len(re.findall(r'\bstartActivity(?:ForResult)?\s*\(', source))
        caught_launches = len(re.findall(
            r'try\s*\{[^{}]*\bstartActivity(?:ForResult)?\s*\([^{}]*\}\s*catch\s*\(\s*ActivityNotFoundException\b',
            source,
            re.S,
        ))
        self.assertGreaterEqual(total_launches, 4)
        self.assertEqual(total_launches, caught_launches)


if __name__ == '__main__':
    unittest.main()
