"""Exercise the real WSGI boundary, shared cooldown and persistent credentials."""
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import tempfile
import unittest

from app import create_app
from workspace.access_security import AccessError, AccessSecurity, RETRY_SECONDS, SESSION_SECONDS
from workspace.accounts.storage import DatabaseLoginStorage

PASSWORD = 'workspace-test-123'


class AccessBoundaryTests(unittest.TestCase):
    def setUp(self):
        self.app = create_app(enable_recharge=True)
        self.client = self.app.test_client()
        self.security = self.app.extensions['access_security']
        self.base = 'http://192.168.31.176:5500'
        self.remote = {'REMOTE_ADDR': '192.168.31.90'}

    def csrf(self, *, client=None, base_url=None, environ_overrides=None):
        target = client or self.client
        req_kwargs = {}
        if base_url is not None:
            req_kwargs['base_url'] = base_url
        if environ_overrides is not None:
            req_kwargs['environ_overrides'] = environ_overrides
        resp = target.get('/api/csrf', **req_kwargs)
        self.assertEqual(resp.status_code, 200)
        return resp.json['csrf_token']

    def post(self, path, data, *, client=None, headers=None, **kwargs):
        target = client or self.client
        token = self.csrf(client=target, base_url=self.base, environ_overrides=self.remote)
        merged = {'Origin': self.base, 'X-CSRF-Token': token, **(headers or {})}
        return target.post(path, json=data, base_url=self.base,
            environ_overrides=self.remote, headers=merged, **kwargs)

    def get(self, path, *, client=None, **kwargs):
        return (client or self.client).get(path, base_url=self.base, environ_overrides=self.remote, **kwargs)

    def setup_password(self):
        response = self.post('/api/access/password', {'password': PASSWORD, 'confirmation': PASSWORD})
        self.assertEqual(response.status_code, 200)
        return response

    def test_first_remote_access_can_only_set_a_password_before_entering(self):
        response = self.get('/coupons?login_id=example')
        self.assertEqual(response.status_code, 303)
        self.assertIn('/access?next=', response.location)
        for path in ('/api/logins', '/api/platforms', '/recharge/api/accounts', '/recharge/', '/net-age', '/api/net-age/accounts',
                     '/static/app.js', '/recharge/static/workspace.js'):
            with self.subTest(path=path):
                response = self.get(path)
                self.assertIn(response.status_code, (303, 428))
                self.assertNotIn(b'phone_masked', response.data)
        self.assertEqual(self.get('/access').status_code, 200)
        with self.get('/static/access.js') as asset:
            self.assertEqual(asset.status_code, 200)
        self.assertFalse(self.get('/api/access/status').json['configured'])
        response = self.setup_password()
        cookie = response.headers['Set-Cookie']
        self.assertIn('HttpOnly', cookie)
        self.assertIn('SameSite=Strict', cookie)
        self.assertIn('Path=/', cookie)
        for path in ('/', '/coupons', '/api/logins', '/recharge/', '/recharge/api/accounts', '/net-age', '/api/net-age/accounts'):
            self.assertEqual(self.get(path).status_code, 200, path)

    def test_remote_login_is_required_for_root_and_mounted_apis(self):
        self.security.set_password(PASSWORD, '')
        for path in ('/api/logins', '/recharge/api/accounts', '/coupon-verification/config'):
            response = self.post(path, {})
            self.assertEqual(response.status_code, 401)
            self.assertEqual(response.json['code'], 'ACCESS_LOGIN_REQUIRED')
        self.assertEqual(self.post('/api/access/login', {'password': PASSWORD}).status_code, 200)
        self.assertEqual(self.get('/recharge/api/accounts').status_code, 200)

    def test_loopback_also_requires_password_and_does_not_trust_forwarded_headers(self):
        self.security.set_password(PASSWORD, '')
        for peer in ('127.0.0.1', '::1', '::ffff:127.0.0.1'):
            self.assertEqual(self.client.get('/api/logins', base_url='http://localhost:5500',
                environ_overrides={'REMOTE_ADDR': peer}).status_code, 401)
        for path in ('/', '/platforms', '/recharge/', '/recharge/api/accounts'):
            response = self.client.get(path)
            self.assertIn(response.status_code, (303, 401), path)
        response = self.client.get('/api/logins', base_url='http://localhost:5500',
            environ_overrides=self.remote,
            headers={'X-Forwarded-For': '127.0.0.1', 'Forwarded': 'for=127.0.0.1'})
        self.assertEqual(response.status_code, 401)
        for peer, base in (('2001:db8::2', 'http://[2001:db8::1]:5500'),
                           ('::ffff:192.168.31.90', self.base), ('8.8.8.8', 'http://1.2.3.4:5500')):
            self.assertEqual(self.client.get('/api/logins', base_url=base,
                environ_overrides={'REMOTE_ADDR': peer}).status_code, 401)

    def test_local_first_visit_requires_setup_and_logout_locks_both_apps(self):
        self.assertEqual(self.client.get('/').status_code, 303)
        self.assertEqual(self.client.get('/api/logins').status_code, 428)
        self.assertEqual(self.client.get('/recharge/api/accounts').status_code, 428)
        csrf = self.csrf()
        response = self.client.post('/api/access/password', json={
            'password': PASSWORD, 'confirmation': PASSWORD}, headers={'X-CSRF-Token': csrf})
        self.assertEqual(response.status_code, 200)
        for path in ('/', '/api/logins', '/recharge/', '/recharge/api/accounts'):
            self.assertEqual(self.client.get(path).status_code, 200, path)
        logout = self.client.post('/api/access/logout', json={}, headers={'X-CSRF-Token': csrf})
        self.assertEqual(logout.status_code, 200)
        self.assertFalse(self.client.get('/api/access/status').json['authenticated'])
        self.assertEqual(self.client.get('/api/logins').status_code, 401)
        self.assertEqual(self.client.get('/recharge/api/accounts').status_code, 401)
        self.assertEqual(self.client.get('/').status_code, 303)
        response = self.client.post('/api/access/login', json={'password': PASSWORD}, headers={'X-CSRF-Token': csrf})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.client.get('/api/logins').status_code, 200)

    def test_backend_logout_preserves_shared_accounts_activity_sessions_and_jobs(self):
        from http.cookiejar import CookieJar
        from types import SimpleNamespace
        from unittest.mock import patch
        csrf = self.csrf()
        self.client.post('/api/access/password', json={
            'password': PASSWORD, 'confirmation': PASSWORD}, headers={'X-CSRF-Token': csrf})
        shared = self.app.extensions['unified_logins']
        saved = shared.remember('19900000001', 'synthetic-app-cookie', {}, 'synthetic-app-token')
        cache = self.app.extensions['credential_cache']
        snapshot = {'id':saved.id, 'phone':saved.phone}
        activity = SimpleNamespace(headers={}, cookies=SimpleNamespace(jar=CookieJar()))
        cache.connect('synthetic-activity', snapshot, activity, lambda: {'token':'synthetic-activity-token'})
        scheduler = self.app.extensions['lingxi_scheduler']
        scheduler.jobs['synthetic-job'] = {'id':'synthetic-job', 'enabled':True}
        before = shared.credentials(saved.id)
        with patch.object(scheduler, 'shutdown') as stop:
            response = self.client.post('/api/access/logout', json={}, headers={'X-CSRF-Token': csrf})
            self.assertEqual(response.status_code, 200)
            stop.assert_not_called()
        self.assertEqual(shared.credentials(saved.id), before)
        self.assertEqual(cache.connect('synthetic-activity', snapshot, activity,
            lambda: self.fail('Existing activity session must be reused')), {'token':'synthetic-activity-token'})
        self.assertTrue(scheduler.jobs['synthetic-job']['enabled'])
        self.assertEqual(self.client.get('/api/logins').status_code, 401)

    def test_login_assets_are_public_but_business_assets_remain_protected(self):
        for path in ('/access', '/static/access.js', '/static/access.css',
                     '/static/mobile.js', '/static/mobile.css', '/static/theme.js', '/static/theme.css'):
            with self.client.get(path) as response:
                self.assertEqual(response.status_code, 200, path)
                self.assertEqual(response.headers['Cache-Control'], 'no-store')
        for path in ('/static/workspace.js', '/static/app.js', '/recharge/static/workspace.js'):
            self.assertEqual(self.client.get(path).status_code, 303, path)

    def test_native_control_stays_loopback_only_before_browser_login(self):
        import threading
        from unittest.mock import Mock
        import desktop
        from workspace.clients.desktop_browser import DefaultBrowserWindow

        window = DefaultBrowserWindow('http://127.0.0.1:5500/?desktop=1', opener=Mock(return_value=True), focus=Mock())
        quit_event = threading.Event()
        token = 'desktop-test-bearer-token'
        opened = []
        desktop.register_desktop_routes(
            self.app,
            window,
            quit_event=quit_event,
            token=token,
            port_getter=lambda: 5500,
            version='test',
            open_window=lambda: opened.append(True),
        )
        client_id = 'a' * 32
        auth_headers = {'Authorization': 'Bearer ' + token}

        # Local unauthenticated POST /_desktop/open and /_desktop/quit bypass session auth
        # so desktop.py's Bearer check handles them (both before and after password setup).
        for peer in ('127.0.0.1', '::1'):
            for command in ('open', 'quit'):
                denied = self.client.post(f'/_desktop/{command}', json={}, base_url='http://localhost:5500',
                    environ_overrides={'REMOTE_ADDR': peer})
                self.assertEqual(denied.status_code, 403, f'{peer}:{command}:no-bearer')
                allowed = self.client.post(f'/_desktop/{command}', json={}, base_url='http://localhost:5500',
                    environ_overrides={'REMOTE_ADDR': peer}, headers=auth_headers)
                self.assertEqual(allowed.status_code, 200, f'{peer}:{command}:bearer')
        self.assertEqual(len(opened), 2)
        self.assertTrue(quit_event.is_set())
        quit_event.clear()

        # Local unauthenticated /_desktop/info, /window-events, /window-closed, and non-POST /open|/quit
        # must NEVER bypass AccessGate (428 before setup, 401 after setup).
        for expected_status, setup_first in ((428, False), (401, True)):
            if setup_first:
                self.security.set_password(PASSWORD, '')
            for peer in ('127.0.0.1', '::1'):
                for path in ('/_desktop/info', f'/_desktop/window-events?id={client_id}', '/_desktop/open', '/_desktop/quit'):
                    response = self.client.get(path, base_url='http://localhost:5500',
                        environ_overrides={'REMOTE_ADDR': peer})
                    self.assertEqual(response.status_code, expected_status, f'{expected_status}:{peer}:{path}')
                closed = self.client.post('/_desktop/window-closed', json={'id': client_id},
                    base_url='http://localhost:5500', environ_overrides={'REMOTE_ADDR': peer})
                self.assertEqual(closed.status_code, expected_status, f'{expected_status}:{peer}:window-closed')
                # POST /_desktop/open still passes through AccessGate to Bearer check after password setup.
                post_open = self.client.post('/_desktop/open', json={}, base_url='http://localhost:5500',
                    environ_overrides={'REMOTE_ADDR': peer}, headers=auth_headers)
                self.assertEqual(post_open.status_code, 200, f'{expected_status}:{peer}:post-open')

        # After local login, browser-facing /_desktop/* endpoints work on loopback.
        local_csrf = self.csrf(base_url='http://localhost:5500', environ_overrides={'REMOTE_ADDR': '127.0.0.1'})
        self.assertEqual(
            self.client.post('/api/access/login', json={'password': PASSWORD}, base_url='http://localhost:5500',
                environ_overrides={'REMOTE_ADDR': '127.0.0.1'}, headers={'X-CSRF-Token': local_csrf}).status_code,
            200,
        )
        self.assertEqual(
            self.client.get('/_desktop/info', base_url='http://localhost:5500',
                environ_overrides={'REMOTE_ADDR': '127.0.0.1'}).status_code,
            200,
        )
        with self.client.get(f'/_desktop/window-events?id={client_id}', base_url='http://localhost:5500',
                environ_overrides={'REMOTE_ADDR': '127.0.0.1'}, buffered=False) as stream_resp:
            self.assertEqual(stream_resp.status_code, 200)
        self.assertEqual(
            self.client.post('/_desktop/window-closed', json={'id': client_id}, base_url='http://localhost:5500',
                environ_overrides={'REMOTE_ADDR': '127.0.0.1'}, headers={'X-CSRF-Token': local_csrf}).status_code,
            200,
        )

        # Remote access to ALL /_desktop/* routes ALWAYS returns 403 (both unauthenticated and authenticated).
        remote_client = self.app.test_client()
        for authenticated in (False, True):
            if authenticated:
                remote_csrf = self.csrf(client=remote_client, base_url=self.base, environ_overrides={'REMOTE_ADDR': '192.168.1.20'})
                self.assertEqual(
                    remote_client.post('/api/access/login', json={'password': PASSWORD}, base_url=self.base,
                        environ_overrides={'REMOTE_ADDR': '192.168.1.20'},
                        headers={'Origin': self.base, 'X-CSRF-Token': remote_csrf}).status_code,
                    200,
                )
            for base, peer in ((self.base, '192.168.1.20'),
                               ('http://workspace.example.com:5500', '127.0.0.1')):
                for path in ('/_desktop/info', f'/_desktop/window-events?id={client_id}'):
                    response = remote_client.get(path, base_url=base, environ_overrides={'REMOTE_ADDR': peer})
                    self.assertEqual(response.status_code, 403, f'remote:{authenticated}:{base}:{peer}:{path}')
                for path, body in (('/_desktop/open', {}), ('/_desktop/quit', {}), ('/_desktop/window-closed', {'id': client_id})):
                    response = remote_client.post(path, json=body, base_url=base,
                        environ_overrides={'REMOTE_ADDR': peer}, headers={**auth_headers, 'Origin': base})
                    self.assertEqual(response.status_code, 403, f'remote:{authenticated}:{base}:{peer}:{path}')

        # Fail-closed 503 still blocks browser-facing /_desktop/* while keeping local POST /_desktop/quit working
        # and remote /_desktop/* strictly 403.
        self.security.load_error = 'simulated storage failure'
        try:
            for path in ('/_desktop/info', f'/_desktop/window-events?id={client_id}'):
                resp = self.client.get(path, base_url='http://localhost:5500', environ_overrides={'REMOTE_ADDR': '127.0.0.1'})
                self.assertEqual(resp.status_code, 503, path)
                self.assertEqual(resp.json['code'], 'ACCESS_STORAGE_ERROR')
            closed_err = self.client.post('/_desktop/window-closed', json={'id': client_id},
                base_url='http://localhost:5500', environ_overrides={'REMOTE_ADDR': '127.0.0.1'})
            self.assertEqual(closed_err.status_code, 503)
            self.assertEqual(closed_err.json['code'], 'ACCESS_STORAGE_ERROR')
            quit_ok = self.client.post('/_desktop/quit', json={}, base_url='http://localhost:5500',
                environ_overrides={'REMOTE_ADDR': '127.0.0.1'}, headers=auth_headers)
            self.assertEqual(quit_ok.status_code, 200)
            remote_quit = remote_client.post('/_desktop/quit', json={}, base_url=self.base,
                environ_overrides={'REMOTE_ADDR': '192.168.1.20'}, headers={**auth_headers, 'Origin': self.base})
            self.assertEqual(remote_quit.status_code, 403)
        finally:
            self.security.load_error = ''

    def test_https_login_sets_secure_cookie_and_anonymous_cannot_replace_password(self):
        self.security.set_password(PASSWORD, '')
        response = self.client.post('/api/access/password', json={
            'password': 'replacement-password', 'confirmation': 'replacement-password'})
        self.assertEqual(response.status_code, 401)
        https_csrf = self.csrf(base_url='https://workspace.example.com')
        response = self.client.post('/api/access/login', json={'password': PASSWORD},
            base_url='https://workspace.example.com', headers={'X-CSRF-Token': https_csrf})
        self.assertEqual(response.status_code, 200)
        self.assertIn('Secure;', response.headers['Set-Cookie'])

    def test_password_change_invalidates_other_cookies_and_requires_current_password(self):
        self.setup_password()
        other = self.app.test_client()
        self.assertEqual(self.post('/api/access/login', {'password': PASSWORD}, client=other).status_code, 200)
        updated = {'current_password': PASSWORD, 'password': 'new-workspace-456', 'confirmation': 'new-workspace-456'}
        self.assertEqual(self.post('/api/access/password', updated).status_code, 200)
        self.assertEqual(self.get('/api/logins').status_code, 200)
        self.assertEqual(self.get('/api/logins', client=other).status_code, 401)
        incorrect = {**updated, 'current_password': PASSWORD}
        response = self.post('/api/access/password', incorrect)
        self.assertEqual(response.status_code, 401)
        self.assertEqual(response.json['retry_after'], 5)

    def test_origin_json_strength_and_desktop_control_boundaries(self):
        data = {'password': PASSWORD, 'confirmation': PASSWORD}
        csrf = self.csrf(base_url=self.base, environ_overrides=self.remote)
        for headers in ({'Origin': 'http://evil.test', 'X-CSRF-Token': csrf},
                        {'Origin': 'http://192.168.31.176:5600', 'X-CSRF-Token': csrf}):
            self.assertEqual(self.client.post('/api/access/password', json=data, base_url=self.base,
                environ_overrides=self.remote, headers=headers).status_code, 403)
        self.assertEqual(self.client.post('/api/access/password', data=json.dumps(data),
            base_url=self.base, environ_overrides=self.remote, content_type='text/plain',
            headers={'Origin': self.base, 'X-CSRF-Token': csrf}).status_code, 415)
        for invalid in ({'password': 'short', 'confirmation': 'short'},
                        {'password': PASSWORD, 'confirmation': 'other'}, {'password': None}):
            self.assertEqual(self.post('/api/access/password', invalid).status_code, 400)
        self.setup_password()
        self.assertEqual(self.get('/_desktop/window-events?id='+'a'*32).status_code, 403)
        self.assertEqual(self.post('/api/access/logout', {}).status_code, 200)
        self.assertEqual(self.get('/api/logins').status_code, 401)

    def test_security_status_never_discloses_hash_or_signing_material(self):
        self.setup_password()
        response = self.get('/api/access/status')
        self.assertEqual(set(response.json), {'configured', 'local', 'authenticated', 'retry_after'})
        for secret in (PASSWORD, self.security.data['password_hash'], self.security.data['secret']):
            self.assertNotIn(secret, response.get_data(as_text=True))

    def test_domain_access_works_and_cannot_bypass_password_through_loopback_dns(self):
        self.security.set_password(PASSWORD, '')
        for peer in ('2001:db8::2', '192.168.31.90', '127.0.0.1', '::1'):
            for domain in ('workspace.example.com', 'my-workspace.ddns.net', '1.2.3.4', '[2001:db8::1]'):
                base = 'http://'+domain+':5500'
                response = self.client.get('/api/logins', base_url=base, environ_overrides={'REMOTE_ADDR':peer})
                self.assertEqual(response.status_code, 401)
                status = self.client.get('/api/access/status', base_url=base, environ_overrides={'REMOTE_ADDR':peer})
                self.assertFalse(status.json['local'])
        base = 'http://workspace.example.com:5500'
        domain_csrf = self.csrf(base_url=base, environ_overrides=self.remote)
        self.assertEqual(self.client.post('/api/access/login', json={'password':PASSWORD}, base_url=base,
            environ_overrides=self.remote, headers={'Origin':base, 'X-CSRF-Token': domain_csrf}).status_code, 200)
        self.assertEqual(self.client.get('/api/logins', base_url=base, environ_overrides=self.remote).status_code, 200)
        self.assertEqual(self.client.get('/recharge/api/accounts', base_url=base, environ_overrides=self.remote).status_code, 200)

    def test_cooldown_is_shared_between_ipv4_ipv6_and_new_browser_cookies(self):
        self.security.set_password(PASSWORD, '')
        response = self.post('/api/access/login', {'password': 'incorrect'})
        self.assertEqual(response.json['retry_after'], 5)
        other = self.app.test_client()
        ipv6_csrf = self.csrf(client=other, base_url='http://[2001:db8::1]:5500', environ_overrides={'REMOTE_ADDR': '2001:db8::2'})
        response = other.post('/api/access/login', json={'password': PASSWORD},
            base_url='http://[2001:db8::1]:5500', environ_overrides={'REMOTE_ADDR': '2001:db8::2'},
            headers={'X-CSRF-Token': ipv6_csrf})
        self.assertEqual(response.status_code, 429)
        self.assertIn('Retry-After', response.headers)
        self.assertEqual(self.security.data['failures'], 1)


class AccessPersistenceTests(unittest.TestCase):
    def test_existing_password_and_browser_login_survive_app_restart(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder)/'accounts.sqlite3'
            # Simulate the password and cookie saved by the previous version.
            legacy = AccessSecurity(DatabaseLoginStorage(path))
            token = legacy.set_password(PASSWORD, '')
            original_hash = legacy.data['password_hash']
            app = create_app(enable_recharge=True, database_path=path,
                recharge_data_dir=Path(folder)/'recharge')
            client = app.test_client()
            self.assertEqual(client.get('/api/logins').status_code, 401)
            self.assertEqual(app.extensions['access_security'].data['password_hash'], original_hash)
            client.set_cookie('workspace_access', token)
            for route in ('/api/logins', '/recharge/api/accounts'):
                self.assertEqual(client.get(route).status_code, 200, route)
            fresh_browser = app.test_client()
            csrf = fresh_browser.get('/api/csrf').json['csrf_token']
            self.assertEqual(fresh_browser.post('/api/access/login', json={'password': PASSWORD},
                headers={'X-CSRF-Token': csrf}).status_code, 200)

    def test_tampered_and_expired_access_cookies_cannot_authorize(self):
        from unittest.mock import patch
        security = AccessSecurity()
        with patch('itsdangerous.timed.TimestampSigner.get_timestamp', return_value=1000):
            token = security.set_password(PASSWORD, '')
            self.assertTrue(security.authenticated(token))
            self.assertFalse(security.authenticated('tampered.'+token))
        with patch('itsdangerous.timed.TimestampSigner.get_timestamp', return_value=1000+SESSION_SECONDS+1):
            self.assertFalse(security.authenticated(token))

    def test_all_backoff_steps_survive_restarts_without_extension_on_blocked_requests(self):
        with tempfile.TemporaryDirectory() as folder:
            storage = DatabaseLoginStorage(Path(folder)/'accounts.sqlite3')
            now = [1000.0]
            security = AccessSecurity(storage, now=lambda: now[0])
            token = security.set_password(PASSWORD, '')
            for delay in (*RETRY_SECONDS, 300, 300):
                with self.assertRaises(AccessError) as rejected:
                    security.login('incorrect')
                self.assertEqual(rejected.exception.retry_after, delay)
                deadline = security.data['next_attempt_at']
                security = AccessSecurity(storage, now=lambda: now[0])
                self.assertTrue(security.authenticated(token))
                with self.assertRaises(AccessError) as blocked:
                    security.login(PASSWORD)
                self.assertEqual(blocked.exception.status, 429)
                self.assertEqual(security.data['next_attempt_at'], deadline)
                now[0] += delay
            security.login(PASSWORD)
            self.assertEqual(security.data['failures'], 0)
            with self.assertRaises(AccessError) as rejected:
                security.login('incorrect')
            self.assertEqual(rejected.exception.retry_after, 5)
            serialized = storage.path.read_bytes()
            self.assertNotIn(PASSWORD.encode(), serialized)

    def test_parallel_wrong_passwords_only_verify_once_per_window(self):
        security = AccessSecurity(now=lambda: 1000)
        security.set_password(PASSWORD, '')
        def fail(_):
            try:
                security.login('incorrect')
            except AccessError as error:
                return error.status
        with ThreadPoolExecutor(max_workers=12) as pool:
            results = list(pool.map(fail, range(12)))
        self.assertEqual(results.count(401), 1)
        self.assertEqual(results.count(429), 11)
        self.assertEqual(security.data['failures'], 1)


if __name__ == '__main__':
    unittest.main()
