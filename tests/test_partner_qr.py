import base64
from fnmatch import fnmatchcase
import json
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import Mock,patch
import xml.etree.ElementTree as ET

from features.checkin.partner_qr import PartnerQr,json_reply
from features.checkin.client import CheckinError

ROOT=Path(__file__).resolve().parents[1]


def _dockerignore_excluded(rules,rel_path):
    """Evaluate Docker .dockerignore last-match-wins rules for a POSIX relative path."""
    path=rel_path.strip('/')
    parts=path.split('/')
    prefixes=['/'.join(parts[:i]) for i in range(1,len(parts)+1)]

    def _matches(pattern,candidate):
        if pattern=='**':
            return True
        if pattern.endswith('/**'):
            base=pattern[:-3]
            return candidate==base or candidate.startswith(base+'/')
        if pattern.startswith('**/'):
            suffix=pattern[3:]
            return fnmatchcase(candidate,suffix) or any(fnmatchcase('/'.join(candidate.split('/')[i:]),suffix) for i in range(len(candidate.split('/'))))
        return fnmatchcase(candidate,pattern)

    excluded=False
    for raw in rules:
        negated=raw.startswith('!')
        pat=(raw[1:] if negated else raw).strip('/')
        if not pat:
            continue
        if negated:
            if _matches(pat,path):
                excluded=False
        else:
            if any(_matches(pat,prefix) for prefix in prefixes):
                excluded=True
    return excluded


def reply(value):return SimpleNamespace(text=json.dumps(value))


class PartnerQrTests(unittest.TestCase):
    def test_jsonp_is_parsed_without_executing_javascript(self):
        response=SimpleNamespace(text='callback('+json.dumps({'errno':0,'sign':'synthetic'})+');')
        self.assertEqual(json_reply(response)['errno'],0)
        with self.assertRaises(CheckinError):json_reply(SimpleNamespace(text='<html>verification required</html>'))

    def test_taobao_pending_scan_then_confirmation_follows_only_official_grants(self):
        flow=PartnerQr('taobao');self.addCleanup(flow.close)
        flow.form={'_csrf':'synthetic'};flow.apis={'checkQRCodeApi':'/test/query'};flow.ticket={'t':'time','ck':'challenge'}
        flow._request=Mock(side_effect=[reply({'hasError':False,'content':{'data':{'qrCodeStatus':'NEW'}}}),
            reply({'hasError':False,'content':{'data':{'qrCodeStatus':'SCANED'}}}),
            reply({'hasError':False,'content':{'data':{'qrCodeStatus':'CONFIRMED','asyncUrls':['https://login.taobao.com/test/grant']}}})])
        flow._visit_taobao=Mock()
        self.assertEqual(flow.poll(),'waiting');self.assertEqual(flow.poll(),'scanned');self.assertEqual(flow.poll(),'confirmed')
        flow._visit_taobao.assert_called_once_with('https://login.taobao.com/test/grant')
        count=flow._request.call_count;self.assertEqual(flow.poll(),'confirmed');self.assertEqual(count,flow._request.call_count)

    def test_untrusted_grant_url_is_rejected_before_sending(self):
        flow=PartnerQr('taobao');self.addCleanup(flow.close);flow.client.get=Mock()
        with self.assertRaises(CheckinError):flow._visit_taobao('https://taobao.com.evil.example/?ticket=synthetic')
        flow.client.get.assert_not_called()

    def test_taobao_login_entry_follows_the_current_official_redirect(self):
        flow=PartnerQr('taobao');self.addCleanup(flow.close)
        target='https://login.taobao.com/havanaone/login/login.htm'
        page='window.viewData='+json.dumps({'loginFormData':{'_csrf':'test-only'}})+';window.viewConfig='+json.dumps({'api':{'getQRCodeApi':'/test/generate','checkQRCodeApi':'/test/query'}})+';'
        flow.client.get=Mock(side_effect=[SimpleNamespace(status_code=302,headers={'location':target}),
            SimpleNamespace(status_code=200,headers={},url=target,text=page)])
        flow._request=Mock(return_value=reply({'content':{'data':{'t':'time','ck':'challenge','codeContent':'https://login.taobao.com/test-only'}}}))
        self.assertTrue(flow.start().startswith('data:image/svg+xml;base64,'))
        self.assertEqual(flow.client.get.call_args.args[0],target)

    def test_taobao_qr_generates_valid_svg_without_pil(self):
        pil_blocked={name:None for name in list(sys.modules) if name=='PIL' or name.startswith('PIL.')}
        pil_blocked.update({'PIL':None,'PIL.Image':None})
        with patch.dict(sys.modules,pil_blocked):
            with self.assertRaises(ImportError):
                import PIL  # noqa: F401
            flow=PartnerQr('taobao');self.addCleanup(flow.close)
            target='https://login.taobao.com/havanaone/login/login.htm'
            page='window.viewData='+json.dumps({'loginFormData':{'_csrf':'test-only'}})+';window.viewConfig='+json.dumps({'api':{'getQRCodeApi':'/test/generate','checkQRCodeApi':'/test/query'}})+';'
            flow.client.get=Mock(return_value=SimpleNamespace(status_code=200,headers={},url=target,text=page))
            flow._request=Mock(return_value=reply({'content':{'data':{'t':'time','ck':'challenge','codeContent':'https://login.taobao.com/test-only'}}}))
            data_uri=flow.start()
        prefix='data:image/svg+xml;base64,'
        self.assertTrue(data_uri.startswith(prefix),data_uri[:60])
        svg_bytes=base64.b64decode(data_uri[len(prefix):],validate=True)
        root=ET.fromstring(svg_bytes)
        ns='{http://www.w3.org/2000/svg}'
        self.assertEqual(root.tag,ns+'svg')
        self.assertTrue(root.attrib.get('viewBox'))
        rect=root.find(ns+'rect')
        self.assertIsNotNone(rect)
        self.assertEqual(rect.attrib.get('fill'),'white')
        path=root.find(ns+'path')
        self.assertIsNotNone(path)
        self.assertTrue(path.attrib.get('d'))
        self.assertEqual(path.attrib.get('fill'),'#000000')

    def test_packaging_slimming_preserves_static_and_moves_pillow_to_desktop(self):
        req_lines=[line.strip() for line in (ROOT/'requirements.txt').read_text('utf-8').splitlines() if line.strip() and not line.strip().startswith('#')]
        desktop_lines=[line.strip() for line in (ROOT/'requirements-desktop.txt').read_text('utf-8').splitlines() if line.strip() and not line.strip().startswith('#')]
        self.assertFalse(any(line.lower().startswith('pillow') for line in req_lines),req_lines)
        self.assertTrue(any(line.lower().startswith('qrcode') for line in req_lines),req_lines)
        self.assertIn('-r requirements.txt',desktop_lines)
        self.assertTrue(any(line.lower().startswith('pillow') for line in desktop_lines),desktop_lines)

        dockerfile=(ROOT/'Dockerfile').read_text('utf-8')
        self.assertNotIn('COPY *.py ./',dockerfile)
        self.assertNotIn('desktop.py',dockerfile)
        self.assertIn('COPY app.py activity_packages.py runtime_paths.py ./',dockerfile)
        self.assertIn('COPY static ./static',dockerfile)
        self.assertIn('COPY --from=web-build /static/ui ./static/ui',dockerfile)
        self.assertIn('COPY web/package.json web/package-lock.json ./',dockerfile)

        ignore_rules=[line.strip() for line in (ROOT/'.dockerignore').read_text('utf-8').splitlines() if line.strip() and not line.strip().startswith('#')]
        self.assertNotIn('!/package.json',ignore_rules)
        self.assertNotIn('!/package-lock.json',ignore_rules)
        self.assertIn('/package.json',ignore_rules)
        self.assertIn('/package-lock.json',ignore_rules)
        self.assertIn('/recharge/member_benefits_runtime/assets/wheel-0.0.8/',ignore_rules)
        self.assertIn('!/static/',ignore_rules)
        self.assertIn('!/static/**',ignore_rules)
        self.assertIn('!/web/',ignore_rules)
        self.assertIn('!/web/**',ignore_rules)

        for included in (
            'app.py',
            'activity_packages.py',
            'runtime_paths.py',
            'requirements.txt',
            'web/package.json',
            'web/package-lock.json',
            'static/workspace.js',
            'static/checkin.css',
            'recharge/member_benefits_runtime/wheel_runtime.js',
            'recharge/member_benefits_runtime/dfp_runtime.js',
            'recharge/member_benefits_runtime/assets/const-id/const-id-1.1511.0.js',
        ):
            self.assertFalse(_dockerignore_excluded(ignore_rules,included),f'Expected included: {included}')
        for excluded in (
            'desktop.py',
            'package.json',
            'package-lock.json',
            'static/ui/assets/home.js',
            'recharge/member_benefits_runtime/assets/wheel-0.0.8/wheel-0.0.8.js',
            'recharge/member_benefits_runtime/assets/wheel-0.0.8/wheel_bg-0.0.8.wasm',
        ):
            self.assertTrue(_dockerignore_excluded(ignore_rules,excluded),f'Expected excluded: {excluded}')

        # Repository copies remain intact for diagnostics and desktop/Android packaging.
        self.assertTrue((ROOT/'recharge/member_benefits_runtime/wheel_runtime.js').is_file())
        self.assertTrue((ROOT/'recharge/member_benefits_runtime/assets/wheel-0.0.8/wheel-0.0.8.js').is_file())
        self.assertTrue((ROOT/'recharge/member_benefits_runtime/assets/wheel-0.0.8/wheel_bg-0.0.8.wasm').is_file())

    def test_baidu_confirmation_exchanges_the_official_ticket_before_success(self):
        flow=PartnerQr('baidu');self.addCleanup(flow.close);flow.ticket={'sign':'channel'}
        flow._request=Mock(side_effect=[reply({'errno':0,'channel_v':json.dumps({'status':1})}),
            reply({'errno':0,'channel_v':json.dumps({'status':0,'v':'official-ticket','u':'https%3A%2F%2Fmap.baidu.com%2F'})}),
            reply({'errInfo':{'no':'0'}})])
        self.assertEqual(flow.poll(),'scanned');self.assertEqual(flow.poll(),'confirmed')
        final=flow._request.call_args
        self.assertIn('/qrbdusslogin',final.args[1]);self.assertEqual(final.kwargs['params']['u'],'https://map.baidu.com/')

    def test_baidu_cancelled_confirmation_never_exchanges_a_ticket(self):
        flow=PartnerQr('baidu');self.addCleanup(flow.close);flow.ticket={'sign':'channel'}
        flow._request=Mock(return_value=reply({'errno':0,'channel_v':json.dumps({'status':'2'})}))
        self.assertEqual(flow.poll(),'expired');flow._request.assert_called_once()

    def test_changed_official_qr_shape_returns_an_actionable_error(self):
        flow=PartnerQr('taobao');self.addCleanup(flow.close)
        flow.form={};flow.apis={'checkQRCodeApi':'/test/query'};flow.ticket={'t':'time','ck':'challenge'}
        flow._request=Mock(return_value=reply({'content':{'data':{'qrCodeStatus':'UNRECOGNIZED'}}}))
        with self.assertRaises(CheckinError) as error:flow.poll()
        self.assertEqual(error.exception.code,'PARTNER_QR_FORMAT')


if __name__=='__main__':unittest.main()
