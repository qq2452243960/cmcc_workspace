import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from activity_packages import PlatformError, verify_package_signature
from build_tools.activity_resources import stage_activities

ROOT = Path(__file__).resolve().parents[1]


class ActivityPackagingTests(unittest.TestCase):
    def test_only_registered_modules_and_shared_runtime_are_packaged(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            activities = root/'activities'
            activities.mkdir()
            (activities/'__init__.py').write_text('', 'utf-8')
            profiles=('net_age_profile.json','net_age_member_profile.json','net_age_surprise_profile.json')
            for name in profiles:(activities/name).write_text('{}','utf-8')
            for name in ('registered','checkin_common','unfinished'):
                module = activities/name
                module.mkdir()
                (module/'client.py').write_text('# public module', 'utf-8')
            (activities/'registered/manifest.json').write_text('{}', 'utf-8')
            tests = activities/'registered/tests'
            tests.mkdir()
            (tests/'test_client.py').write_text('# test only', 'utf-8')
            stage_activities(root, root/'staged')
            self.assertTrue((root/'staged/registered/client.py').is_file())
            self.assertTrue((root/'staged/checkin_common/client.py').is_file())
            self.assertFalse((root/'staged/unfinished').exists())
            self.assertFalse((root/'staged/registered/tests').exists())
            for name in profiles:self.assertEqual((root/'staged'/name).read_text('utf-8'),'{}')

    def test_cli_sign_key_produces_verifiable_ed25519_sig_file(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            pkg_dir = root / 'signed_demo'
            pkg_dir.mkdir()
            (pkg_dir / 'manifest.json').write_text(json.dumps({
                'format_version': 1,
                'id': 'signed-demo',
                'version': '1.0.0',
                'title': '签名演示活动',
                'module': 'activities.signed_demo.plugin',
                'home': '/signed-demo',
                'temporary': True,
            }), 'utf-8')
            (pkg_dir / '__init__.py').write_text('', 'utf-8')
            (pkg_dir / 'plugin.py').write_text('def register(app, credentials, accounts, storage): return None\n', 'utf-8')

            private_key = Ed25519PrivateKey.generate()
            priv_pem = root / 'sign_priv.pem'
            priv_pem.write_bytes(private_key.private_bytes(
                serialization.Encoding.PEM,
                serialization.PrivateFormat.PKCS8,
                serialization.NoEncryption(),
            ))
            pub_pem = private_key.public_key().public_bytes(
                serialization.Encoding.PEM,
                serialization.PublicFormat.SubjectPublicKeyInfo,
            ).decode('utf-8')

            out_zip = root / 'signed-demo-1.0.0.zip'
            sig_file = root / 'signed-demo-1.0.0.zip.sig'
            completed = subprocess.run(
                [sys.executable, str(ROOT / 'activity_packages.py'), str(pkg_dir), str(out_zip), '--sign-key', str(priv_pem)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(completed.returncode, 0, completed.stderr)
            self.assertTrue(out_zip.is_file())
            self.assertTrue(sig_file.is_file())

            zip_bytes = out_zip.read_bytes()
            sig_text = sig_file.read_text('utf-8')
            self.assertIs(verify_package_signature(zip_bytes, sig_text, public_key_pem=pub_pem), True)

            with self.assertRaises(PlatformError) as tampered:
                verify_package_signature(zip_bytes + b'tamper', sig_text, public_key_pem=pub_pem)
            self.assertEqual(tampered.exception.status, 403)

            # Invalid --sign-key fails cleanly without leaving a partial unsigned archive.
            bad_out = root / 'bad.zip'
            bad_sig = root / 'bad.zip.sig'
            bad_key = root / 'bad.pem'
            bad_key.write_text('not-a-private-key', 'utf-8')
            failed = subprocess.run(
                [sys.executable, str(ROOT / 'activity_packages.py'), str(pkg_dir), str(bad_out), '--sign-key', str(bad_key)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertNotEqual(failed.returncode, 0)
            self.assertFalse(bad_out.exists())
            self.assertFalse(bad_sig.exists())


if __name__ == '__main__':
    unittest.main()
