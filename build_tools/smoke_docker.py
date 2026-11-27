"""Check a built image with synthetic data, no network and a disposable volume."""
import argparse
import subprocess
import time
from uuid import uuid4


PROBE = r'''
import base64
import json
import os
import re
import shutil
from http.cookiejar import CookieJar
from pathlib import Path
import urllib.error
import urllib.request

assert os.getuid() == 10001
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}),
    urllib.request.HTTPCookieProcessor(CookieJar()))
base = 'http://127.0.0.1:5500'
status = json.load(opener.open(base + '/api/access/status', timeout=3))
assert status['local'] is True
manifest = json.loads(Path('/app/static/ui/.vite/manifest.json').read_text('utf-8'))
sample_ui_asset = '/static/ui/' + manifest['src/entries/home.tsx']['file']
shell_key = next(k for k in manifest if 'workspace-shell' in k and k.endswith('.js'))
shell_ui_asset = '/static/ui/' + manifest[shell_key]['file']
for path in ('/', '/lingxi/tasks', '/accounts', '/information', '/platforms', '/star-day', '/coupons', '/mobile-rights', '/recharge/', '/static/app.js', sample_ui_asset, shell_ui_asset):
    with opener.open(base + path, timeout=3) as response:
        assert response.status == 200, path
        assert response.url.startswith(base + '/access?'), path
        assert response.headers.get('Cache-Control') == 'no-store', path
# Verify isolated /access React MPA renders anonymously and its closure assets load without exposing workspace-shell
with opener.open(base + '/access', timeout=3) as access_resp:
    assert access_resp.status == 200
    assert access_resp.headers.get('Cache-Control') == 'no-store'
    access_html = access_resp.read().decode('utf-8')
    assert 'id="workspace-root"' in access_html and '/static/ui/assets/access-' in access_html
    assert 'workspace-shell' not in access_html
    assert 'name="workspace-features"' not in access_html
    assert 'name="workspace-csrf-token"' in access_html
    for access_asset in sorted(set(re.findall(r'/static/ui/assets/[^"\']+\.(?:js|css)', access_html))):
        with opener.open(base + access_asset, timeout=3) as asset_resp:
            assert asset_resp.status == 200, access_asset
            assert asset_resp.headers.get('Cache-Control') == 'private, max-age=31536000, immutable', access_asset
request = urllib.request.Request(base + '/api/access/status', headers={'Host': 'workspace.example'})
assert json.load(opener.open(request, timeout=3))['local'] is False
request = urllib.request.Request(base + '/api/logins', headers={'Host': 'workspace.example'})
try:
    opener.open(request, timeout=3)
except urllib.error.HTTPError as error:
    assert error.code == (401 if status['configured'] else 428), error.code
else:
    raise AssertionError('Anonymous access must require password login or setup')
csrf = json.load(opener.open(base + '/api/csrf', timeout=3))['csrf_token']
assert isinstance(csrf, str) and csrf
password = 'synthetic-docker-smoke-password'
endpoint = '/api/access/login' if status['configured'] else '/api/access/password'
payload = {'password': password, 'confirmation': password}
no_csrf_req = urllib.request.Request(base + endpoint, data=json.dumps(payload).encode(),
    headers={'Content-Type': 'application/json', 'Origin': base})
try:
    opener.open(no_csrf_req, timeout=3)
except urllib.error.HTTPError as error:
    assert error.code == 403, error.code
    assert json.loads(error.read().decode('utf-8')).get('code') == 'CSRF_REJECTED'
else:
    raise AssertionError('POST without X-CSRF-Token must be rejected')
request = urllib.request.Request(base + endpoint, data=json.dumps(payload).encode(),
    headers={'Content-Type': 'application/json', 'Origin': base, 'X-CSRF-Token': csrf})
assert opener.open(request, timeout=3).status == 200
react_routes = (
    '/', '/accounts', '/information', '/platforms', '/lingxi', '/lingxi/tasks',
    '/checkin', '/monthly-coupon', '/net-age', '/star-day', '/coupons',
    '/mobile-rights', '/member-benefits', '/recharge/',
)
for path in (*react_routes, '/daily-gold', '/static/account-window.js', '/api/logins', '/recharge/api/accounts'):
    with opener.open(base + path, timeout=3) as response:
        assert response.status == 200 and response.url == base + path, path
        if path in react_routes:
            html = response.read().decode('utf-8')
            assert response.headers.get('Cache-Control') == 'no-store', path
            nonce_match = re.search(r'<meta name="workspace-csp-nonce" content="([^"]+)"', html)
            assert nonce_match, path
            assert f"style-src 'self' 'nonce-{nonce_match.group(1)}'" in response.headers.get('Content-Security-Policy', ''), path
            assets = sorted(set(re.findall(r'/static/ui/assets/[^"\']+\.(?:js|css)', html)))
            assert assets, path
            for asset_path in assets:
                with opener.open(base + asset_path, timeout=3) as asset_resp:
                    assert asset_resp.status == 200, asset_path
                    assert asset_resp.headers.get('Cache-Control') == 'private, max-age=31536000, immutable', asset_path
                    ctype = asset_resp.headers.get('Content-Type', '')
                    assert ('javascript' in ctype if asset_path.endswith('.js') else 'text/css' in ctype), (asset_path, ctype)
        elif path == '/daily-gold':
            html = response.read().decode('utf-8')
            nonce_match = re.search(r'<meta name="workspace-csp-nonce" content="([^"]+)"', html)
            assert nonce_match, path
            assert f"style-src 'self' 'nonce-{nonce_match.group(1)}'" in response.headers.get('Content-Security-Policy', ''), path
try:
    opener.open(base + '/static/ui/.vite/manifest.json', timeout=3)
except urllib.error.HTTPError as error:
    assert error.code == 404, error.code
else:
    raise AssertionError('Internal Vite manifest must not be exposed publicly')
for path in ('/app/.local', '/app/analysis', '/app/.git', '/app/.env', '/app/tests',
             '/app/recharge/.local', '/app/recharge/member_benefits_runtime/.cache'):
    assert not Path(path).exists(), path
assert Path('/app/workspace/accounts/app_login_public_key.json').is_file()
assert Path('/app/features/mobile_rights/gateway.json').is_file()
assert shutil.which('node') is None
from activities.net_age_surprise_protocol import encrypt_frame
from features.member_benefits.risk_runtime import DEFAULT_PAGE_URL, DEFAULT_UA, _run_wheel_python
from py_mini_racer import MiniRacer
wheel_pair = encrypt_frame({'activityId': '109230918290', 'deviceToken': ''}, {'platform': 'Linux x86_64'}, 1700000000000)
assert isinstance(wheel_pair, list) and len(wheel_pair) == 2
assert len(base64.b64decode(wheel_pair[0])) == 256 and len(base64.b64decode(wheel_pair[1])) > 28
wheel_result = _run_wheel_python(
    'synthetic-token', DEFAULT_UA, DEFAULT_PAGE_URL,
    nav_platform='Linux x86_64', gr_risk_p3='', dfp_cache='',
    phone='', refresh_token='', login_timestamp_ms=1700000000000,
    document_cookie='', mock_gettoken=True, emit_values=True,
    wheel_min_lifetime_ms=0, http_bridge=None,
)
assert wheel_result['module_url_kind'] == 'python-pure'
assert wheel_result['assets']['source'] == 'pure-python'
assert wheel_result['g_dt']['len'] == 32
assert wheel_result['roto_simple']['count'] == 2
assert len(wheel_result['roto_simple']['value']) == 2 and all(wheel_result['roto_simple']['value'])
v8_ctx = MiniRacer()
try:
    assert v8_ctx.eval('1 + 1') == 2
finally:
    v8_ctx.close()
from runtime_paths import DATA_DIR, RECHARGE_DATA_DIR
assert DATA_DIR == Path('/data')
assert RECHARGE_DATA_DIR == Path('/data/recharge')
'''

SAVE = '''
from hashlib import sha256
from pathlib import Path
from workspace.accounts.storage import DatabaseLoginStorage
storage = DatabaseLoginStorage('/data/accounts.sqlite3')
storage.save_credentials('docker-smoke', 'synthetic-account', {'token': 'synthetic-token'})
storage.save_activity_data('docker-smoke', {'task': 'synthetic-task'})
key = Path('/data/credentials.key')
assert key.stat().st_mode & 0o777 == 0o600
Path('/data/key-digest').write_text(sha256(key.read_bytes()).hexdigest())
Path('/data/recharge').mkdir(mode=0o700, parents=True, exist_ok=True)
Path('/data/recharge/smoke-marker').write_text('synthetic-recharge-task')
'''

RESTORE = '''
from hashlib import sha256
from pathlib import Path
from workspace.accounts.storage import DatabaseLoginStorage
storage = DatabaseLoginStorage('/data/accounts.sqlite3')
assert storage.load_credentials('docker-smoke', 'synthetic-account') == {'token': 'synthetic-token'}
assert storage.load_activity_data('docker-smoke') == {'task': 'synthetic-task'}
assert Path('/data/key-digest').read_text() == sha256(Path('/data/credentials.key').read_bytes()).hexdigest()
assert Path('/data/recharge/smoke-marker').read_text() == 'synthetic-recharge-task'
'''


def docker(*args, check=True):
    return subprocess.run(['docker', *args], check=check, capture_output=True, text=True)


def wait_healthy(container):
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline:
        result = docker('inspect', '--format', '{{.State.Status}} {{.State.Health.Status}}', container)
        if result.stdout.strip() == 'running healthy':
            return
        if not result.stdout.startswith('running '):
            raise RuntimeError('Container exited before becoming healthy')
        time.sleep(1)
    raise RuntimeError('Container did not become healthy within 60 seconds')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('image')
    image = parser.parse_args().image
    name = 'lingxi-smoke-' + uuid4().hex[:12]
    volume = name + '-data'
    docker('volume', 'create', volume)
    try:
        # Recreate the container to check the same upgrade path as Compose.
        for cycle in range(2):
            docker('run', '-d', '--init', '--name', name, '--pull', 'never', '--network', 'none',
                   '--read-only', '--tmpfs', '/tmp:rw,nosuid,nodev,size=64m',
                   '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true',
                   '--mount', f'type=volume,source={volume},target=/data',
                   '--health-interval', '1s', '--health-start-period', '1s', image)
            wait_healthy(name)
            docker('exec', name, 'python', '-c', PROBE)
            docker('exec', name, 'python', '-c', SAVE if cycle == 0 else RESTORE)
            docker('stop', '--time', '30', name)
            docker('rm', name)
        print('Docker smoke passed: non-root startup, pages, access protection, pure Python Wheel/V8 runtime, persistent key, credentials and tasks.')
    except (subprocess.CalledProcessError, RuntimeError) as error:
        logs = docker('logs', '--tail', '80', name, check=False)
        print(logs.stdout + logs.stderr)
        if isinstance(error, subprocess.CalledProcessError):
            print(error.stdout)
            print(error.stderr)
        raise
    finally:
        docker('rm', '-f', name, check=False)
        docker('volume', 'rm', volume, check=False)


if __name__ == '__main__':
    main()
