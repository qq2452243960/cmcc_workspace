"""Stage only public app resources, then build a signed standalone arm64 APK."""
from pathlib import Path
import os
import sys
import shutil
import subprocess
import secrets
import hashlib

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from runtime_paths import USER_DATA_ROOT, VERSION
from build_tools.activity_resources import stage_activities


def _ensure_frontend_bundle():
    manifest = ROOT / 'static/ui/.vite/manifest.json'
    npm = shutil.which('npm.cmd' if os.name == 'nt' else 'npm')
    if npm and (ROOT / 'web/package.json').is_file():
        subprocess.run([npm, '--prefix', str(ROOT / 'web'), 'run', 'build'], cwd=ROOT, check=True)
    if not manifest.is_file():
        raise RuntimeError('缺少前端构建产物 static/ui/.vite/manifest.json，请先运行 npm --prefix web run build。')


def main():
    _ensure_frontend_bundle()
    staging = ROOT / '.build/android-python'
    if staging.exists():
        if staging.resolve().parent != (ROOT/'.build').resolve():
            raise RuntimeError('Android staging path escaped the build directory')
        shutil.rmtree(staging)
    staging.mkdir(parents=True, exist_ok=True)
    for name in ('app.py', 'activity_packages.py', 'runtime_paths.py'):
        shutil.copy2(ROOT/name, staging/name)
    packages = ('features', 'features/information', 'features/mobile_rights', 'features/member_benefits',
                'features/lingxi', 'features/star_day', 'features/checkin', 'features/monthly_coupon',
                'features/net_age', 'features/coupons', 'workspace', 'workspace/accounts', 'workspace/clients')
    for package in packages:
        (staging/package).mkdir(parents=True, exist_ok=True)
        for source in (ROOT/package).glob('*.py'):
            if source.name not in ('campus_status.py', 'desktop_browser.py'):
                shutil.copy2(source, staging/package/source.name)
    for asset in ('workspace/accounts/app_login_public_key.json', 'features/mobile_rights/gateway.json'):
        shutil.copy2(ROOT/asset, staging/asset)
    for directory in ('static', 'templates', 'recharge/static', 'recharge/templates'):
        shutil.copytree(ROOT / directory, staging / directory, dirs_exist_ok=True)
    runtime = staging / 'recharge/member_benefits_runtime'
    runtime.mkdir(parents=True, exist_ok=True)
    for name in ('dfp_runtime.js', 'wheel_runtime.js'):
        shutil.copy2(ROOT / 'recharge/member_benefits_runtime' / name, runtime / name)
    shutil.copytree(ROOT / 'recharge/member_benefits_runtime/assets', runtime / 'assets')
    stage_activities(ROOT, staging/'activities')
    for name in ('__init__', 'app', 'accounts', 'cmcc', 'scheduler', 'checkin', 'device'):
        shutil.copy2(ROOT / 'recharge' / (name + '.py'), staging / 'recharge' / (name + '.py'))
    for path in staging.rglob('*'):
        if path.is_file() and (path.suffix in ('.sqlite3', '.db', '.log', '.keystore') or path.name.startswith('.')):
            raise RuntimeError('Private runtime data found in Android staging')
    if '--stage-only' in sys.argv:
        print(str(staging))
        return 0
    icon = ROOT / 'android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png'
    icon.parent.mkdir(parents=True, exist_ok=True)
    from PIL import Image
    Image.open(ROOT / 'desktop_assets/app.png').resize((192, 192)).save(icon)
    sdk = Path(os.environ.get('ANDROID_HOME', str(ROOT / '.build/android-sdk')))
    java = Path(os.environ.get('JAVA_HOME', str(ROOT / 'tools/android-static/jdk-21.0.13.0.2+1')))
    gradle_bin = 'gradle.bat' if os.name == 'nt' else 'gradle'
    keytool_bin = 'keytool.exe' if os.name == 'nt' else 'keytool'
    gradle = Path(os.environ.get('LINGXI_GRADLE', str(ROOT / f'.build/android-tools/gradle/gradle-8.10.2/bin/{gradle_bin}')))
    signing_dir = Path(os.environ.get('LINGXI_ANDROID_SIGNING_DIR') or (USER_DATA_ROOT / 'signing')).resolve()
    if signing_dir.is_relative_to(ROOT):
        raise RuntimeError('Android 签名密钥目录必须位于项目源码目录之外。')
    signing_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    if os.name != 'nt':
        os.chmod(signing_dir, 0o700)
    store = signing_dir / 'android-release.keystore'
    password_file = signing_dir / 'android-release-password.txt'
    if not password_file.exists():
        fd = os.open(password_file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        try:
            os.write(fd, secrets.token_urlsafe(32).encode('utf-8'))
            os.fsync(fd)
        finally:
            os.close(fd)
    if os.name != 'nt':
        os.chmod(password_file, 0o600)
    password = password_file.read_text('utf-8').strip()
    env = dict(os.environ, JAVA_HOME=str(java), ANDROID_HOME=str(sdk), LINGXI_KEYSTORE=str(store),
               LINGXI_KEYSTORE_PASSWORD=password, LINGXI_BUILD_PYTHON=sys.executable,
               GRADLE_USER_HOME=str(ROOT / '.build/gradle-home'))
    if not store.exists():
        subprocess.run([str(java / f'bin/{keytool_bin}'), '-genkeypair', '-keystore', str(store),
                        '-storepass:env', 'LINGXI_KEYSTORE_PASSWORD', '-keypass:env', 'LINGXI_KEYSTORE_PASSWORD',
                        '-alias', 'lingxi', '-keyalg', 'RSA', '-keysize', '3072', '-validity', '10000',
                        '-dname', 'CN=LingxiWorkspace, O=pppyl'], env=env, check=True)
        if os.name != 'nt':
            os.chmod(store, 0o600)
    with (ROOT / 'analysis/android-build.log').open('w', encoding='utf-8') as log:
        result = subprocess.run([str(gradle), '--no-daemon', '--console=plain', 'assembleRelease'],
                                cwd=ROOT / 'android', env=env, stdout=log, stderr=subprocess.STDOUT)
    if result.returncode:
        print('Build failed; see analysis/android-build.log'); return result.returncode
    target = ROOT / 'release' / f'LingxiWorkspace-{VERSION}-Android-arm64.apk'
    target.parent.mkdir(exist_ok=True)
    shutil.copy2(ROOT / 'android/app/build/outputs/apk/release/app-release.apk', target)
    print(str(target))
    print('SHA256', hashlib.file_digest(target.open('rb'), 'sha256').hexdigest())
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
