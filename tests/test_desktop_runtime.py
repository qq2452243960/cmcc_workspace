from datetime import timedelta
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock
from workspace.clients.desktop_browser import DefaultBrowserWindow,wait_for_page
import threading
import time
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer


class DesktopRuntimeTests(unittest.TestCase):
    def test_repeated_launch_reuses_browser_before_and_after_page_connects(self):
        opener=Mock(return_value=True);focus=Mock()
        window=DefaultBrowserWindow('http://127.0.0.1:5500/?desktop=1',opener=opener,focus=focus)
        self.assertTrue(window.open());self.assertFalse(window.open())
        window.attach('a'*32)
        self.assertFalse(window.open());self.assertFalse(window.open())
        opener.assert_called_once();self.assertEqual(focus.call_count,3)
        self.assertEqual(window.opens,1)
        window.detach('a'*32);self.assertTrue(window.open());self.assertEqual(opener.call_count,2)

    def test_concurrent_open_commands_only_launch_once(self):
        opener=Mock(return_value=True)
        window=DefaultBrowserWindow('http://127.0.0.1:5500/',opener=opener,focus=Mock())
        workers=[threading.Thread(target=window.open) for _ in range(8)]
        for worker in workers:worker.start()
        for worker in workers:worker.join()
        opener.assert_called_once()

    def test_startup_waits_for_first_successful_page_response(self):
        ready=threading.Event();seen=[]
        class Page(BaseHTTPRequestHandler):
            def do_GET(self):
                seen.append(ready.is_set())
                self.send_response(200 if ready.is_set() else 503);self.end_headers();self.wfile.write(b'page')
            def log_message(self,*args):pass
        server=ThreadingHTTPServer(('127.0.0.1',0),Page)
        thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
        timer=threading.Timer(.2,ready.set);timer.start()
        try:
            wait_for_page('http://127.0.0.1:'+str(server.server_port),timeout=2)
            self.assertIn(False,seen);self.assertTrue(seen[-1])
        finally:server.shutdown();server.server_close();timer.join()

    def test_desktop_data_override_does_not_use_developer_accounts(self):
        with tempfile.TemporaryDirectory() as folder:
            code='''
import json
from pathlib import Path
from app import app
from runtime_paths import DATA_DIR,RECHARGE_DATA_DIR
assert not app.extensions['unified_logins'].public()
assert not app.extensions['lingxi_scheduler'].jobs
activity=app.extensions['recharge_app']
assert not activity.extensions['scheduler'].jobs
assert activity.extensions['scheduler'].storage==RECHARGE_DATA_DIR/'schedules.json'
assert activity.extensions['accounts'].get().client.bridge.profile_dir.is_relative_to(DATA_DIR)
print(json.dumps({'database':str(DATA_DIR/'accounts.sqlite3'),'activity':str(RECHARGE_DATA_DIR)}))
'''
            result=subprocess.run([sys.executable,'-X','utf8','-c',code],capture_output=True,text=True,
                env={**os.environ,'LINGXI_DATA_DIR':folder},check=True)
            data=json.loads(result.stdout)
            self.assertEqual(Path(data['database']),Path(folder)/'accounts.sqlite3')
            self.assertEqual(Path(data['activity']),Path(folder)/'recharge')

    def test_frozen_defaults_use_local_appdata(self):
        with tempfile.TemporaryDirectory() as folder:
            env={key:value for key,value in os.environ.items() if key!='LINGXI_DATA_DIR'}
            env['LOCALAPPDATA']=folder
            result=subprocess.run([sys.executable,'-X','utf8','-c',
                'import sys;sys.frozen=True;sys.platform="win32";from runtime_paths import DATA_DIR;print(DATA_DIR)'],
                capture_output=True,text=True,env=env,check=True)
            self.assertEqual(Path(result.stdout.strip()),Path(folder)/'LingxiWorkspace/data')

    def test_source_uses_the_same_external_data_directory_as_packaged_client(self):
        with tempfile.TemporaryDirectory() as folder:
            env={key:value for key,value in os.environ.items() if key!='LINGXI_DATA_DIR'}
            env['LOCALAPPDATA']=folder
            result=subprocess.run([sys.executable,'-X','utf8','-c',
                'from runtime_paths import DATA_DIR,RECHARGE_DATA_DIR;print(DATA_DIR);print(RECHARGE_DATA_DIR)'],
                capture_output=True,text=True,env=env,check=True)
            paths=result.stdout.strip().splitlines()
            self.assertEqual(Path(paths[0]),Path(folder)/'LingxiWorkspace/data')
            self.assertEqual(Path(paths[1]),Path(folder)/'LingxiWorkspace/data/recharge')

    def test_project_internal_data_override_is_rejected_before_creating_accounts(self):
        env={**os.environ,'LINGXI_DATA_DIR':str(Path(__file__).resolve().parents[1]/'.local/forbidden-account-storage')}
        result=subprocess.run([sys.executable,'-X','utf8','-c','import runtime_paths'],capture_output=True,text=True,env=env)
        self.assertNotEqual(result.returncode,0)
        self.assertIn('账号数据目录必须位于项目目录外',result.stderr)

    def _make_desktop_test_app(self):
        import desktop
        from app import create_app

        app = create_app(enable_recharge=False)
        self.addCleanup(app.extensions['platform_manager'].shutdown)
        window = DefaultBrowserWindow('http://127.0.0.1:5500/?desktop=1', opener=Mock(return_value=True), focus=Mock())
        quit_event = threading.Event()
        token = 'desktop-runtime-test-token'
        desktop.register_desktop_routes(
            app,
            window,
            quit_event=quit_event,
            token=token,
            port_getter=lambda: 5500,
            version='test',
            open_window=window.open,
        )
        client = app.test_client()
        base = 'http://127.0.0.1:5500'
        local = {'REMOTE_ADDR': '127.0.0.1'}
        csrf = client.get('/api/csrf', base_url=base, environ_overrides=local).json['csrf_token']
        setup = client.post(
            '/api/access/password',
            json={'password': 'workspace-test-123', 'confirmation': 'workspace-test-123'},
            base_url=base,
            environ_overrides=local,
            headers={'Origin': base, 'X-CSRF-Token': csrf},
        )
        self.assertEqual(setup.status_code, 200)
        client._test_csrf = csrf
        return desktop, app, client, window, quit_event, token, base, local

    def test_window_events_caps_concurrent_streams_at_eight_and_recovers_on_close(self):
        desktop, _app, client, window, quit_event, _token, base, local = self._make_desktop_test_app()
        self.assertEqual(desktop.MAX_WINDOW_EVENTS, 8)
        streams = []
        try:
            for index in range(desktop.MAX_WINDOW_EVENTS):
                cid = f'{index:032x}'
                resp = client.get(
                    f'/_desktop/window-events?id={cid}',
                    base_url=base,
                    environ_overrides=local,
                    buffered=False,
                )
                self.assertEqual(resp.status_code, 200, index)
                self.assertEqual(resp.mimetype, 'text/event-stream')
                first_chunk = next(resp.iter_encoded())
                self.assertIn(b'"focus": 0', first_chunk)
                streams.append((cid, resp))

            # The 9th concurrent stream must be rejected immediately with 429 JSON.
            ninth = client.get(
                f'/_desktop/window-events?id={99:032x}',
                base_url=base,
                environ_overrides=local,
                buffered=False,
            )
            try:
                self.assertEqual(ninth.status_code, 429)
                self.assertEqual(ninth.mimetype, 'application/json')
                payload = json.loads(ninth.get_data(as_text=True))
                self.assertEqual(payload['code'], 'TOO_MANY_STREAMS')
            finally:
                ninth.close()

            # Closing one stream frees a slot so a new stream succeeds.
            closed_cid, closed_resp = streams.pop(0)
            closed_resp.close()
            self.assertNotIn(closed_cid, window.clients)

            replacement = client.get(
                f'/_desktop/window-events?id={100:032x}',
                base_url=base,
                environ_overrides=local,
                buffered=False,
            )
            self.assertEqual(replacement.status_code, 200)
            self.assertIn(b'"focus": 0', next(replacement.iter_encoded()))
            streams.append((f'{100:032x}', replacement))

            # Closing an un-iterated stream must also release its slot without leaking.
            _, popped_resp = streams.pop(0)
            popped_resp.close()
            uniterated = client.get(
                f'/_desktop/window-events?id={101:032x}',
                base_url=base,
                environ_overrides=local,
                buffered=False,
            )
            self.assertEqual(uniterated.status_code, 200)
            uniterated.close()
            after_uniterated = client.get(
                f'/_desktop/window-events?id={102:032x}',
                base_url=base,
                environ_overrides=local,
                buffered=False,
            )
            self.assertEqual(after_uniterated.status_code, 200)
            streams.append((f'{102:032x}', after_uniterated))
        finally:
            desktop.signal_quit(quit_event, window)
            for _cid, resp in streams:
                resp.close()

    def test_window_closed_validates_hex_client_id(self):
        _desktop, _app, client, window, _quit_event, _token, base, local = self._make_desktop_test_app()
        valid_id = '0123456789abcdef' * 2
        window.attach(valid_id)
        invalid_payloads = (
            {},
            {'id': ''},
            {'id': 'a' * 31},
            {'id': 'a' * 33},
            {'id': 'A' * 32},
            {'id': 'g' * 32},
            {'id': 'a' * 32 + '\n'},
            {'id': None},
            {'id': 123456},
            {'id': [valid_id]},
        )
        for body in invalid_payloads:
            with self.subTest(body=body):
                resp = client.post(
                    '/_desktop/window-closed',
                    json=body,
                    base_url=base,
                    environ_overrides=local,
                    headers={'Origin': base, 'X-CSRF-Token': client._test_csrf},
                )
                self.assertEqual(resp.status_code, 400)
                self.assertIn('error', resp.json)
        self.assertIn(valid_id, window.clients)

        ok = client.post(
            '/_desktop/window-closed',
            json={'id': valid_id},
            base_url=base,
            environ_overrides=local,
            headers={'Origin': base, 'X-CSRF-Token': client._test_csrf},
        )
        self.assertEqual(ok.status_code, 200)
        self.assertEqual(ok.json, {'ok': True})
        self.assertNotIn(valid_id, window.clients)

    def test_quit_event_and_notify_all_wakes_blocked_window_events_immediately(self):
        desktop, _app, client, window, quit_event, token, base, local = self._make_desktop_test_app()
        cid = 'b' * 32
        resp = client.get(
            f'/_desktop/window-events?id={cid}',
            base_url=base,
            environ_overrides=local,
            buffered=False,
        )
        self.assertEqual(resp.status_code, 200)
        iterator = resp.iter_encoded()
        self.assertIn(b'"focus": 0', next(iterator))
        self.assertIn(cid, window.clients)

        entered = threading.Event()
        finished = threading.Event()
        trailing_chunks = []

        def drain():
            entered.set()
            try:
                for chunk in iterator:
                    trailing_chunks.append(chunk)
            finally:
                finished.set()

        worker = threading.Thread(target=drain, daemon=True)
        worker.start()
        self.assertTrue(entered.wait(timeout=1.0))
        time.sleep(0.05)
        self.assertFalse(finished.is_set())

        started = time.monotonic()
        quit_resp = client.post(
            '/_desktop/quit',
            json={},
            base_url=base,
            environ_overrides=local,
            headers={'Authorization': 'Bearer ' + token},
        )
        self.assertEqual(quit_resp.status_code, 200)
        self.assertTrue(finished.wait(timeout=2.0))
        elapsed = time.monotonic() - started
        resp.close()
        worker.join(timeout=1.0)

        self.assertTrue(quit_event.is_set())
        self.assertLess(elapsed, 0.5)
        self.assertEqual(trailing_chunks, [])
        self.assertNotIn(cid, window.clients)
