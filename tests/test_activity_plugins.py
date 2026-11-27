from io import BytesIO
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile, ZipInfo

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

import activity_packages
from activity_packages import PlatformError, sign_package_bytes, verify_package_signature
from workspace_test_support import PASSWORD, create_app


PACKAGE_PATH = '/api/platforms/packages'
ACTIVITY = 'fixture-campaign'
HOME = '/' + ACTIVITY
ROOT = 'fixture_campaign/'
SOURCE = '''
from threading import RLock
from flask import Blueprint, jsonify, render_template
from .details import TITLE

class Controller:
    def __init__(self):
        self.deleted = False
        self.scheduler = self
        self.lock = RLock()

    def start(self): pass
    def stop(self, wait=True): pass
    def busy_login(self, login_id): return False
    def forget(self, login_id): pass
    def metadata(self): return {'active': True, 'ended': False}

def register(app, credentials, accounts, storage):
    bp = Blueprint('fixture_campaign', __name__, template_folder='templates', static_folder='static',
                   static_url_path='/activities/fixture-campaign/static')
    @bp.get('/fixture-campaign')
    def page(): return render_template('fixture_campaign.html', title=TITLE)
    @bp.get('/api/fixture-campaign/status')
    def status(): return jsonify(storage.load_activity_data('fixture-campaign'))
    app.register_blueprint(bp)
    return Controller()
'''


def make_archive(files):
    output = BytesIO()
    with ZipFile(output, 'w') as archive:
        for name, body in files.items():
            entry = ZipInfo(name)
            entry.filename = name  # Preserve a malformed member name when testing Windows separators.
            archive.writestr(entry, body)
    return output.getvalue()


def sample_archive(version='1.0.0', *, source=SOURCE, extra=None):
    files = {
        ROOT+'manifest.json': json.dumps({'format_version': 1, 'id': ACTIVITY, 'version': version,
            'title': '测试活动包', 'module': 'activities.fixture_campaign.plugin', 'home': HOME, 'temporary': False}),
        ROOT+'__init__.py': '', ROOT+'plugin.py': source,
        ROOT+'details.py': f'TITLE = {version!r}\n',
        ROOT+'templates/fixture_campaign.html': '<h1>{{ title }}</h1>',
        ROOT+'static/fixture.js': '// fixture asset',
    }
    return make_archive({**files, **(extra or {})})


class InstalledActivityTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.database_path = Path(folder.name)/'accounts.sqlite3'
        self.private_key = Ed25519PrivateKey.generate()
        self.private_key_pem = self.private_key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        ).decode('utf-8')
        self.public_key_pem = self.private_key.public_key().public_bytes(
            serialization.Encoding.PEM,
            serialization.PublicFormat.SubjectPublicKeyInfo,
        ).decode('utf-8')
        env_patch = patch.dict(
            os.environ,
            {'LINGXI_PACKAGE_PUBLIC_KEY': self.public_key_pem, 'LINGXI_ALLOW_UNSIGNED_PACKAGES': ''},
        )
        env_patch.start()
        self.addCleanup(env_patch.stop)
        self.launch()

    def launch(self):
        self.app = create_app(database_path=self.database_path)
        self.client = self.app.test_client()
        self.manager = self.app.extensions['platform_manager']
        self.addCleanup(self.manager.shutdown)

    def upload(self, data, *, sign=True, signature=None, **kwargs):
        headers = dict(kwargs.pop('headers', None) or {})
        headers.setdefault('Origin', kwargs.get('base_url', 'http://localhost').rstrip('/'))
        if signature is not None:
            headers['X-Package-Signature'] = signature
        elif sign:
            headers['X-Package-Signature'] = sign_package_bytes(data, self.private_key_pem)
        return self.client.post(PACKAGE_PATH, data=data, content_type='application/zip', headers=headers, **kwargs)

    def row(self, activity=ACTIVITY):
        return next(row for row in self.client.get('/api/platforms').json['platforms'] if row['id'] == activity)

    def test_install_update_export_and_fallback_preserve_existing_state(self):
        self.assertEqual(self.upload(sample_archive()).status_code, 201)
        self.assertEqual(self.row()['pending_version'], '1.0.0')
        self.assertEqual(self.client.get(HOME).status_code, 404)
        with self.client.get('/api/platforms/fixture-campaign/package') as response:
            self.assertEqual(response.status_code, 200)
            self.assertIn('fixture-campaign-1.0.0.zip', response.headers['Content-Disposition'])

        self.launch()
        self.assertEqual(self.row()['version'], '1.0.0')
        self.assertEqual(self.client.get(HOME).data, b'<h1>1.0.0</h1>')
        with self.client.get('/activities/fixture-campaign/static/fixture.js') as asset:
            self.assertEqual(asset.data, b'// fixture asset')
        stored = {'enable': True, 'jobs': {'account-1': ['record']}}
        self.manager.storage.save_activity_data('activity-plugin:'+ACTIVITY, stored)
        self.assertEqual(self.client.post('/api/features/'+ACTIVITY, json={'enabled': False}).status_code, 200)
        self.assertEqual(self.upload(sample_archive('1.0.1')).status_code, 201)
        self.assertEqual(self.row()['version'], '1.0.0')
        self.assertEqual(self.row()['pending_version'], '1.0.1')
        self.launch()
        self.assertFalse(self.row()['enabled'])
        self.assertEqual(self.client.get('/api/fixture-campaign/status').status_code, 423)
        self.client.post('/api/features/'+ACTIVITY, json={'enabled': True})
        self.assertEqual(self.client.get('/api/fixture-campaign/status').json, stored)
        self.assertEqual(self.client.get(HOME).data, b'<h1>1.0.1</h1>')
        self.assertEqual(self.upload(sample_archive('1.0.2', source=SOURCE.replace('return Controller()',
            "raise ValueError('fixture registration failure')"))).status_code, 201)
        with self.assertLogs(self.app.logger.name, level='WARNING'):
            self.launch()
        self.assertEqual(self.row()['failed_version'], '1.0.2')
        self.assertEqual(self.client.get(HOME).data, b'<h1>1.0.1</h1>')
        self.assertEqual(self.client.get('/api/fixture-campaign/status').json, stored)

    def test_explicitly_removed_package_can_be_reinstalled(self):
        self.assertEqual(self.upload(sample_archive()).status_code, 201)
        self.launch()
        storage = self.manager.storage
        storage.save_activity_data(ACTIVITY, {'host': True})
        storage.save_credentials('activity-plugin:'+ACTIVITY+':demo', 'account-1', {'test': True})
        self.assertEqual(self.client.post(f'/api/platforms/{ACTIVITY}/delete', json={'confirmation': ACTIVITY}).status_code, 200)
        self.assertEqual(self.row()['state'], 'deleted')
        self.assertEqual(self.client.get(HOME).status_code, 410)
        self.assertEqual(storage.load_activity_data(ACTIVITY), {'host': True})
        self.assertIsNone(storage.load_credentials('activity-plugin:'+ACTIVITY+':demo', 'account-1'))
        self.assertFalse((self.database_path.parent/'activity-plugins'/ACTIVITY).exists())
        self.assertEqual(self.upload(sample_archive()).status_code, 201)
        self.assertEqual(self.row()['state'], 'pending')
        self.launch()
        self.assertEqual(self.client.get(HOME).status_code, 200)

    def test_exports_of_all_bundled_activities_can_be_installed_as_updates(self):
        known = ('daily-gold', 'seven-day', 'wechat-checkin')
        for key in known:
            with self.subTest(activity=key), self.client.get(f'/api/platforms/{key}/package') as download:
                self.assertEqual(download.status_code, 200)
                self.assertEqual(self.upload(download.data).status_code, 409)
                with ZipFile(BytesIO(download.data)) as archive:
                    files = {name: archive.read(name) for name in archive.namelist()}
                self.assertFalse(any('/tests/' in name or '__pycache__' in name for name in files))
                manifest_path = next(name for name in files if name.endswith('/manifest.json'))
                manifest = json.loads(files[manifest_path])
                files[manifest_path] = json.dumps({**manifest, 'version': '1.0.1'})
                response = self.upload(make_archive(files))
                self.assertEqual(response.status_code, 201, response.json)
        self.launch()
        for key in known:
            with self.subTest(activity=key):
                row = self.row(key)
                self.assertEqual(row['version'], '1.0.1', row)
                self.assertEqual(self.client.get(row['home']).status_code, 200)
        with self.client.get('/activities/wechat-checkin/static/web-checkin.js') as asset:
            self.assertEqual(asset.status_code, 200)
        self.assertIn(b'/checkin/wechat', self.client.get('/checkin').data)

    def test_host_conflicts_nonlocal_requests_and_invalid_archives_are_rejected(self):
        for path in (ROOT+'../elsewhere.py', ROOT+'config\\local.py', ROOT+'Plugin.py',
                     ROOT+'data/credentials.json', ROOT+'CON.py', 'alternate/__init__.py'):
            with self.subTest(path=path):
                response = self.upload(sample_archive(extra={path: ''}))
                self.assertEqual(response.status_code, 400, response.json)
        response = self.upload(sample_archive(source='def broken('))
        self.assertEqual(response.status_code, 400)
        self.assertEqual(self.upload(sample_archive(extra={ROOT+'manifest.json': json.dumps({
            'format_version': 1, 'id': 'platforms', 'version': '1.0.0', 'title': '冲突入口',
            'module': 'activities.fixture_campaign.plugin', 'home': '/platforms', 'temporary': True,
        })})).status_code, 409)
        self.assertEqual(self.upload(sample_archive(), headers={'Origin': 'http://unrelated.example'}).status_code, 403)
        self.app.extensions['access_security'].set_password('test-package-password', PASSWORD)
        remote = dict(base_url='http://192.168.1.8:5500', environ_overrides={'REMOTE_ADDR': '192.168.1.43'})
        self.assertEqual(self.client.post('/api/access/login', json={'password': 'test-package-password'}, **remote).status_code, 200)
        self.assertEqual(self.upload(sample_archive(), **remote).status_code, 403)
        self.assertEqual(self.client.get('/api/platforms/daily-gold/package', **remote).status_code, 403)
        self.assertNotIn(ACTIVITY, self.manager.releases)

    def test_docker_bridge_spoofed_host_cannot_manage_packages_while_loopback_still_works(self):
        local_client = self.app.test_client()
        local_headers = {'Host': '127.0.0.1:5500', 'Origin': 'http://127.0.0.1:5500'}
        local = dict(base_url='http://127.0.0.1:5500', environ_overrides={'REMOTE_ADDR': '127.0.0.1'})
        self.assertEqual(
            local_client.post('/api/access/login', json={'password': PASSWORD}, headers=local_headers, **local).status_code,
            200,
        )
        local_status = local_client.get('/api/access/status', headers=local_headers, **local).json
        self.assertTrue(local_status['local'])
        self.assertTrue(local_status['authenticated'])
        archive_100 = sample_archive('1.0.0')
        self.assertEqual(
            local_client.post(
                PACKAGE_PATH,
                data=archive_100,
                content_type='application/zip',
                headers={**local_headers, 'X-Package-Signature': sign_package_bytes(archive_100, self.private_key_pem)},
                **local,
            ).status_code,
            201,
        )
        with local_client.get(f'/api/platforms/{ACTIVITY}/package', headers=local_headers, **local) as download:
            self.assertEqual(download.status_code, 200)

        docker_client = self.app.test_client()
        spoofed_headers = {'Host': '127.0.0.1:5500', 'Origin': 'http://127.0.0.1:5500'}
        docker_remote = dict(base_url='http://127.0.0.1:5500', environ_overrides={'REMOTE_ADDR': '172.17.0.1'})
        with patch.dict(os.environ, {'LINGXI_DOCKER': '1'}):
            self.assertEqual(
                docker_client.post(
                    '/api/access/login', json={'password': PASSWORD}, headers=spoofed_headers, **docker_remote
                ).status_code,
                200,
            )
            docker_status = docker_client.get('/api/access/status', headers=spoofed_headers, **docker_remote).json
            self.assertFalse(docker_status['local'])
            self.assertTrue(docker_status['authenticated'])

            archive_101 = sample_archive('1.0.1')
            signed_spoofed = {
                **spoofed_headers,
                'X-Package-Signature': sign_package_bytes(archive_101, self.private_key_pem),
            }
            for peer in ('172.17.0.1', '::ffff:172.17.0.1'):
                remote = dict(base_url='http://127.0.0.1:5500', environ_overrides={'REMOTE_ADDR': peer})
                with self.subTest(remote_addr=peer):
                    self.assertEqual(
                        docker_client.post(
                            PACKAGE_PATH,
                            data=archive_101,
                            content_type='application/zip',
                            headers=signed_spoofed,
                            **remote,
                        ).status_code,
                        403,
                    )
                    self.assertEqual(
                        docker_client.get(f'/api/platforms/{ACTIVITY}/package', headers=spoofed_headers, **remote).status_code,
                        403,
                    )
                    self.assertEqual(
                        docker_client.get('/api/platforms/daily-gold/package', headers=spoofed_headers, **remote).status_code,
                        403,
                    )
                    self.assertEqual(
                        docker_client.post(
                            f'/api/platforms/{ACTIVITY}/delete',
                            json={'confirmation': ACTIVITY},
                            headers=spoofed_headers,
                            **remote,
                        ).status_code,
                        403,
                    )
                    self.assertEqual(
                        docker_client.post(
                            '/api/platforms/daily-gold/delete',
                            json={'confirmation': 'daily-gold'},
                            headers=spoofed_headers,
                            **remote,
                        ).status_code,
                        403,
                    )

        self.assertEqual(self.row(ACTIVITY)['pending_version'], '1.0.0')
        self.assertEqual(self.row('daily-gold')['state'], 'running')
        self.assertEqual(
            local_client.post(
                f'/api/platforms/{ACTIVITY}/delete',
                json={'confirmation': ACTIVITY},
                headers=local_headers,
                **local,
            ).status_code,
            200,
        )
        self.assertEqual(self.row(ACTIVITY)['state'], 'deleted')

    def _bumped_bundled_archive(self, activity_id, version='9.9.9'):
        with self.client.get(f'/api/platforms/{activity_id}/package') as download:
            self.assertEqual(download.status_code, 200, activity_id)
            with ZipFile(BytesIO(download.data)) as archive:
                files = {name: archive.read(name) for name in archive.namelist()}
        manifest_path = next(name for name in files if name.endswith('/manifest.json'))
        manifest = json.loads(files[manifest_path])
        files[manifest_path] = json.dumps({**manifest, 'version': version})
        return make_archive(files)

    def test_r_m18_default_fail_closed_without_public_key_rejects_upload(self):
        archive = sample_archive('1.0.0')
        missing_key_path = self.database_path.parent / 'no-official-key.pem'
        with (
            patch.object(activity_packages, 'OFFICIAL_PUBLIC_KEY_PATH', missing_key_path),
            patch.dict(os.environ, {'LINGXI_PACKAGE_PUBLIC_KEY': '', 'LINGXI_ALLOW_UNSIGNED_PACKAGES': ''}),
        ):
            with self.assertRaises(PlatformError) as exc_info:
                verify_package_signature(archive)
            self.assertEqual(exc_info.exception.status, 403)
            self.assertIn('LINGXI_ALLOW_UNSIGNED_PACKAGES=1', str(exc_info.exception))

            response = self.upload(archive, sign=False)
            self.assertEqual(response.status_code, 403)
            self.assertIn('LINGXI_ALLOW_UNSIGNED_PACKAGES=1', response.json['error'])
            self.assertNotIn(ACTIVITY, self.manager.releases)

    def test_r_m18_public_key_enforces_ed25519_signature_strictly(self):
        archive = sample_archive('1.0.0')
        other_archive = sample_archive('1.0.1')
        other_key = Ed25519PrivateKey.generate()
        wrong_key_sig = sign_package_bytes(archive, other_key)
        mismatched_sig = sign_package_bytes(other_archive, self.private_key_pem)

        # Missing, blank, malformed, wrong-key, and tampered-payload signatures all fail with 403.
        self.assertEqual(self.upload(archive, sign=False).status_code, 403)
        for bad_sig in ('', '   ', 'not-valid-base64!!!', 'AAAA', wrong_key_sig, mismatched_sig):
            with self.subTest(bad_sig=bad_sig[:16]):
                response = self.upload(archive, signature=bad_sig)
                self.assertEqual(response.status_code, 403)

        # Even if LINGXI_ALLOW_UNSIGNED_PACKAGES=1 is set alongside a public key, verification stays strict.
        with patch.dict(os.environ, {'LINGXI_ALLOW_UNSIGNED_PACKAGES': '1'}):
            self.assertEqual(self.upload(archive, sign=False).status_code, 403)
            self.assertEqual(self.upload(archive, signature=wrong_key_sig).status_code, 403)

        # Valid base64 signature succeeds (201) and verify_package_signature returns True.
        valid_b64 = sign_package_bytes(archive, self.private_key_pem)
        self.assertIs(verify_package_signature(archive, valid_b64), True)
        self.assertEqual(self.upload(archive, signature=valid_b64).status_code, 201)

        # Valid 128-char hex signature also succeeds (201).
        valid_hex = self.private_key.sign(other_archive).hex()
        self.assertIs(verify_package_signature(other_archive, valid_hex), True)
        self.assertEqual(self.upload(other_archive, signature=valid_hex).status_code, 201)

        # Public key loaded from PEM file path via LINGXI_PACKAGE_PUBLIC_KEY.
        pub_file = self.database_path.parent / 'public.pem'
        pub_file.write_text(self.public_key_pem, encoding='utf-8')
        archive_102 = sample_archive('1.0.2')
        with patch.dict(os.environ, {'LINGXI_PACKAGE_PUBLIC_KEY': str(pub_file)}):
            self.assertEqual(self.upload(archive_102, sign=False).status_code, 403)
            self.assertEqual(self.upload(archive_102).status_code, 201)

        # Bundled official public key path works when LINGXI_PACKAGE_PUBLIC_KEY is unset.
        archive_103 = sample_archive('1.0.3')
        with (
            patch.object(activity_packages, 'OFFICIAL_PUBLIC_KEY_PATH', pub_file),
            patch.dict(os.environ, {'LINGXI_PACKAGE_PUBLIC_KEY': '', 'LINGXI_ALLOW_UNSIGNED_PACKAGES': ''}),
        ):
            self.assertEqual(self.upload(archive_103, sign=False).status_code, 403)
            self.assertEqual(self.upload(archive_103).status_code, 201)

    def test_r_m18_allow_unsigned_allows_third_party_but_forbids_all_bundled_ids(self):
        missing_key_path = self.database_path.parent / 'no-official-key.pem'
        custom_archive = sample_archive('1.0.0')
        bundled_archives = {
            activity_id: self._bumped_bundled_archive(activity_id, '9.9.9')
            for activity_id in ('daily-gold', 'seven-day', 'wechat-checkin', 'sunday-drama')
        }

        with (
            patch.object(activity_packages, 'OFFICIAL_PUBLIC_KEY_PATH', missing_key_path),
            patch.dict(os.environ, {'LINGXI_PACKAGE_PUBLIC_KEY': '', 'LINGXI_ALLOW_UNSIGNED_PACKAGES': '1'}),
        ):
            # Unsigned custom third-party package: verify returns False and upload succeeds (201).
            self.assertIs(verify_package_signature(custom_archive), False)
            ok = self.upload(custom_archive, sign=False)
            self.assertEqual(ok.status_code, 201, ok.json)
            self.assertIn(ACTIVITY, self.manager.releases)

            # Unsigned packages targeting ANY bundled activity ID are STILL rejected with 403.
            for activity_id, payload in bundled_archives.items():
                with self.subTest(bundled_activity=activity_id):
                    rejected = self.upload(payload, sign=False)
                    self.assertEqual(rejected.status_code, 403, rejected.json)
                    self.assertIn('禁止未签名活动包覆盖内置活动', rejected.json['error'])
                    self.assertNotIn(activity_id, self.manager.releases)

        # With valid Ed25519 signature configured, official bundled updates (including sunday-drama) still succeed.
        signed_sunday = self.upload(bundled_archives['sunday-drama'])
        self.assertEqual(signed_sunday.status_code, 201, signed_sunday.json)
