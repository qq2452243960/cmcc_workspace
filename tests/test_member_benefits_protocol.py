from base64 import b64encode
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import threading
import unittest
from unittest.mock import Mock, patch
import warnings

from curl_cffi.utils import CurlCffiWarning
import features.member_benefits.protocol as protocol_module
from workspace.accounts.storage import DatabaseLoginStorage
from workspace.http_transport import RequestException

from features.member_benefits.protocol import (
    DFP_STATE_SCOPE, EDGE_UA, GLUE_SHA256, PAGE_URL, WASM_SHA256, WHEEL_MIN_LIFETIME_MS,
    CampusProtocolError, CampusRiskProtocol,
)


def dfp_result():
    return {
        'schema_version': 1, 'ok': True,
        'requests': [{'param_length': 1600}],
        'result': {'gr-risk-p3': 'p' * 40},
    }


def wheel_result(second_size=529):
    values = [b64encode(b'A' * 256).decode(), b64encode(b'B' * second_size).decode()]
    return {
        'schema_version': 1,
        'config': {'user_agent': EDGE_UA, 'page_url': PAGE_URL, 'wheel_min_lifetime_ms': WHEEL_MIN_LIFETIME_MS},
        'assets': {'glue_sha256': GLUE_SHA256, 'wasm_sha256': WASM_SHA256},
        'context': {'local_storage_keys': 15, 'session_storage_keys': 7},
        'module_url_kind': 'embedded-v8',
        'roto_simple': {'value': values},
        'calls': [{'bodyLen': 9000, 'status': 200, 'responseCode': '0',
                   'responseSuccess': True, 'responseDataLength': 32,
                   'transport': 'curl_cffi:fixture'}],
    }


class ProtocolTransport:
    def __init__(self):
        self.session = Mock()
        self.session.post.side_effect = lambda *args, **kwargs: protocol_module.requests.post(*args, **kwargs)

    def request(self, _payload):
        return {'status': 200, 'headers': {}, 'body': '{}', 'transport': 'curl_cffi:fixture'}

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return None


class MemberBenefitsProtocolTests(unittest.TestCase):
    def protocol(self, directory):
        return CampusRiskProtocol(
            state_dir=Path(directory), transport_factory=ProtocolTransport,
            dfp_runtime=Mock(return_value=dfp_result()),
            wheel_runtime=Mock(return_value=wheel_result()),
        )

    def test_order_uses_accepted_minimal_template_once(self):
        with TemporaryDirectory() as directory:
            protocol = self.protocol(directory)
            response = Mock(status_code=200, content=b'{"resultCode":-1006}',
                            json=Mock(return_value={'resultCode': -1006}))
            with patch('features.member_benefits.protocol.requests.post', return_value=response) as send:
                result = protocol.prepare((), 't' * 36, 'ignored', '', order={
                    'skuId': 84095, 'activityId': 12502, 'smsCode': 'cipher',
                    'channelCode': 'P00000011939', 'selfChannelCode': 'P00000011939',
                    'dealType': 0, 'receipt': True, 'faultyReceipt': True, 'referer': 'zeromzone',
                })
            self.assertEqual(result['order']['body']['resultCode'], -1006)
            self.assertEqual(send.call_count, 1)
            kwargs = send.call_args.kwargs
            self.assertEqual(kwargs['headers']['phone'], 't' * 36)
            self.assertEqual(kwargs['headers']['Referer'], PAGE_URL)
            self.assertEqual(kwargs['headers']['User-Agent'], EDGE_UA)
            self.assertEqual(kwargs['headers']['sec-ch-ua-platform'], '"Windows"')
            self.assertEqual(kwargs['headers']['Sec-Fetch-Mode'], 'cors')
            self.assertNotIn('gr-risk-p3', kwargs['headers'])
            self.assertNotIn('Cookie', kwargs['headers'])
            self.assertNotIn('memberId', kwargs['json'])
            self.assertIsNone(kwargs['json']['operDfp'])
            self.assertFalse(kwargs['allow_redirects'])

    def test_empty_http_200_is_preserved_as_success_contract(self):
        with TemporaryDirectory() as directory:
            protocol = self.protocol(directory)
            response = Mock(status_code=200, content=b'')
            with patch('features.member_benefits.protocol.requests.post', return_value=response):
                result = protocol.prepare((), 't' * 36, '', '', order={'smsCode': 'cipher'})
            self.assertIsNone(result['order']['body'])

    def test_order_timeout_is_uncertain_and_never_retried(self):
        with TemporaryDirectory() as directory:
            protocol = self.protocol(directory)
            with patch('features.member_benefits.protocol.requests.post',
                       side_effect=RequestException('fixture')) as send:
                with self.assertRaises(CampusProtocolError) as raised:
                    protocol.prepare((), 't' * 36, '', '', order={'smsCode': 'cipher'})
            self.assertTrue(raised.exception.uncertain)
            self.assertEqual(send.call_count, 1)

    def test_wheel_accepts_both_observed_lengths_and_rejects_a_shorter_lifetime(self):
        with TemporaryDirectory() as directory:
            protocol = self.protocol(directory)
            for second_size in (529, 530):
                protocol.wheel_runtime = Mock(return_value=wheel_result(second_size))
                result = protocol.prepare((), 't' * 36, '', '')
                self.assertEqual(result['wasm_params'][1], b64encode(b'B' * second_size).decode())
            early = wheel_result()
            early['config']['wheel_min_lifetime_ms'] = WHEEL_MIN_LIFETIME_MS - 1
            protocol.wheel_runtime = Mock(return_value=early)
            with self.assertRaises(CampusProtocolError):
                protocol.prepare((), 't' * 36, '', '')

    def test_order_records_attempt_before_send_and_skips_json_for_http_errors(self):
        with TemporaryDirectory() as directory:
            protocol = self.protocol(directory)
            record = Mock()
            response = Mock(status_code=429, content=b'<html>Too many requests</html>')

            def send_order(*args, **kwargs):
                record.assert_called_once_with()
                return response

            with patch('features.member_benefits.protocol.requests.post', side_effect=send_order) as send:
                result = protocol.prepare((), 't' * 36, '', '', order={'smsCode': 'cipher'}, before_submit=record)
            self.assertEqual(result['order'], {'status': 429, 'body': None})
            send.assert_called_once()
            response.json.assert_not_called()

            protocol = self.protocol(directory)
            record.side_effect = OSError('fixture storage unavailable')
            with patch('features.member_benefits.protocol.requests.post') as send:
                with self.assertRaises(OSError):
                    protocol.prepare((), 't' * 36, '', '', order={'smsCode': 'cipher'}, before_submit=record)
            send.assert_not_called()

    def test_json_null_order_body_is_uncertain(self):
        with TemporaryDirectory() as directory:
            protocol = self.protocol(directory)
            response = Mock(status_code=200, content=b'null', json=Mock(return_value=None))
            with patch('features.member_benefits.protocol.requests.post', return_value=response) as send:
                with self.assertRaises(CampusProtocolError) as error:
                    protocol.prepare((), 't' * 36, '', '', order={'smsCode': 'cipher'})
            self.assertTrue(error.exception.uncertain)
            send.assert_called_once()

    def test_dfp_state_is_saved_through_encrypted_storage_without_plaintext_residue(self):
        class Storage:
            data = {}

            def load_activity_data(self, scope):
                return self.data.get(scope)

            def save_activity_data(self, scope, value):
                self.data[scope] = value

        with TemporaryDirectory() as directory:
            storage = Storage()
            def dfp_runtime(*, state_path, **_kwargs):
                state_path.write_text('{"cache":"fixture"}', encoding='utf-8')
                return dfp_result()

            protocol = CampusRiskProtocol(storage, Path(directory), transport_factory=ProtocolTransport,
                                          dfp_runtime=dfp_runtime,
                                          wheel_runtime=Mock(return_value=wheel_result()))
            protocol.prepare((), 't' * 36, '', '')
            saved = storage.data[DFP_STATE_SCOPE]
            self.assertEqual(list(saved.values()), [{'cache': 'fixture'}])
            self.assertEqual(list(Path(directory).iterdir()), [])

    def test_concurrent_prepare_preserves_both_accounts_dfp_state_in_database_storage(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            storage = DatabaseLoginStorage(
                root / 'accounts.sqlite3',
                protect=lambda data: b'enc:' + data,
                unprotect=lambda data: data.removeprefix(b'enc:'),
            )
            existing_key = sha256(b'account-existing').hexdigest()[:24]
            storage.save_activity_data(DFP_STATE_SCOPE, {existing_key: {'cache': 'existing-cache'}})

            local = threading.local()
            dfp_barrier = threading.Barrier(2, timeout=5)
            wheel_barrier = threading.Barrier(2, timeout=5)
            lock_free_during_dfp = []
            lock_free_during_wheel = []

            def probe_storage_lock_free(record):
                acquired = []

                def probe():
                    got = storage.lock.acquire(blocking=False)
                    if got:
                        storage.lock.release()
                    acquired.append(got)

                thread = threading.Thread(target=probe)
                thread.start()
                thread.join(timeout=5)
                record.append(acquired == [True])

            def dfp_runtime(*, state_path, **_kwargs):
                if dfp_barrier.wait() == 0:
                    probe_storage_lock_free(lock_free_during_dfp)
                dfp_barrier.wait()
                state_path.write_text(
                    json.dumps({'cache': f'cache-{local.account_id}'}),
                    encoding='utf-8',
                )
                return dfp_result()

            def wheel_runtime(*_args, **_kwargs):
                if wheel_barrier.wait() == 0:
                    probe_storage_lock_free(lock_free_during_wheel)
                wheel_barrier.wait()
                return wheel_result()

            protocol = CampusRiskProtocol(
                storage, root / 'member-benefits',
                transport_factory=ProtocolTransport,
                dfp_runtime=dfp_runtime,
                wheel_runtime=wheel_runtime,
            )

            def run_for(account_id, token):
                local.account_id = account_id
                return protocol.prepare((), token, '', '', account_id=account_id)

            with ThreadPoolExecutor(max_workers=2) as pool:
                future_a = pool.submit(run_for, 'account-a', 'a' * 36)
                future_b = pool.submit(run_for, 'account-b', 'b' * 36)
                result_a = future_a.result(timeout=10)
                result_b = future_b.result(timeout=10)

            self.assertEqual(result_a['risk_token'], 'p' * 40)
            self.assertEqual(result_b['risk_token'], 'p' * 40)
            self.assertEqual(lock_free_during_dfp, [True])
            self.assertEqual(lock_free_during_wheel, [True])

            saved = storage.load_activity_data(DFP_STATE_SCOPE)
            key_a = sha256(b'account-a').hexdigest()[:24]
            key_b = sha256(b'account-b').hexdigest()[:24]
            self.assertEqual(saved, {
                existing_key: {'cache': 'existing-cache'},
                key_a: {'cache': 'cache-account-a'},
                key_b: {'cache': 'cache-account-b'},
            })

    def test_member_runtime_uses_its_official_page_as_referer_and_wheel_location(self):
        for path in ('halfprize?memberId=1447', 'zero?memberId=1'):
            with self.subTest(path=path), TemporaryDirectory() as directory:
                page = 'https://dev.coc.10086.cn/coc3/canvas/rightsmarket-h5-canvas/online/' + path
                wheel = wheel_result()
                wheel['config']['page_url'] = page
                wheel['roto_simple']['value'][1] = b64encode(b'C' * 490).decode()
                wheel_runtime = Mock(return_value=wheel)
                protocol = CampusRiskProtocol(state_dir=Path(directory), transport_factory=ProtocolTransport,
                                              dfp_runtime=Mock(return_value=dfp_result()),
                                              wheel_runtime=wheel_runtime)
                response = Mock(status_code=200, content=b'{"resultCode":-1006}',
                                json=Mock(return_value={'resultCode': -1006}))
                with patch('features.member_benefits.protocol.requests.post', return_value=response) as send:
                    protocol.prepare((), 't' * 36, '', page, order={'smsCode': 'cipher'})
                self.assertEqual(send.call_args.kwargs['headers']['Referer'], page)
                self.assertEqual(wheel_runtime.call_args.args[2], page)

    def test_risk_transport_request_preserves_chrome150_impersonate_with_zero_curl_cffi_warnings(self):
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                self.rfile.read(int(self.headers.get('Content-Length', '0')))
                self.send_response(200)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', '2')
                self.end_headers()
                self.wfile.write(b'{}')

            def log_message(self, *_args):
                pass

        server = HTTPServer(('127.0.0.1', 0), Handler)
        worker = threading.Thread(target=server.handle_request, daemon=True)
        worker.start()
        local_url = f'http://127.0.0.1:{server.server_address[1]}/gettoken'
        try:
            with patch.object(protocol_module, 'GETTOKEN_URL', local_url), \
                    warnings.catch_warnings(record=True) as caught:
                warnings.simplefilter('always')
                with protocol_module._RiskTransport() as transport:
                    self.assertEqual(transport.session.impersonate, 'chrome150')
                    self.assertEqual(transport.session.ja3, protocol_module.EDGE157_JA3)
                    self.assertEqual(transport.session.akamai, protocol_module.EDGE157_AKAMAI)
                    result = transport.request({'method': 'POST', 'url': local_url, 'body': '{}'})
            self.assertEqual(result['status'], 200)
            self.assertEqual(result['body'], '{}')
            curl_warnings = [item for item in caught if issubclass(item.category, CurlCffiWarning)]
            self.assertEqual(curl_warnings, [])

            # Non-matching CurlCffiWarning must NOT be suppressed.
            with patch.object(protocol_module, 'GETTOKEN_URL', local_url), \
                    warnings.catch_warnings(record=True) as unrelated:
                warnings.simplefilter('always')
                with protocol_module._RiskTransport() as transport:
                    def warn_other(*_args, **_kwargs):
                        warnings.warn('Wrote bytes != received bytes.', CurlCffiWarning)
                        return Mock(status_code=200, headers={}, text='{}')

                    with patch.object(transport.session, 'request', side_effect=warn_other):
                        transport.request({'method': 'POST', 'url': local_url, 'body': '{}'})
            self.assertEqual(
                [str(item.message) for item in unrelated if issubclass(item.category, CurlCffiWarning)],
                ['Wrote bytes != received bytes.'],
            )
        finally:
            server.server_close()
            worker.join(timeout=2)

    def test_risk_transport_allows_dfp_url_with_optional_trailing_query_delimiter(self):
        dfp_base = 'https://yxfk.market.chinamobile.com:8081/mgt/decision-engine/udid/c1'
        with protocol_module._RiskTransport() as transport:
            fake_response = Mock(status_code=200, headers={'content-type': 'application/json', 'etag': 't' * 40},
                                 text='{"status":2}')
            with patch.object(transport.session, 'request', return_value=fake_response) as send:
                for target in (dfp_base, dfp_base + '?'):
                    res = transport.request({'method': 'GET', 'url': target, 'headers': {'param': 'abc'}})
                    self.assertEqual(res['status'], 200)
                self.assertEqual(send.call_count, 2)
                for rejected in (dfp_base + '?extra=1', 'https://evil.example/mgt/decision-engine/udid/c1'):
                    with self.assertRaisesRegex(ValueError, '设备请求桥拒绝了非预期接口'):
                        transport.request({'method': 'GET', 'url': rejected})

    def test_prepare_passes_integrity_check_with_pure_python_wheel_runtime(self):
        class MockGettokenTransport(ProtocolTransport):
            def request(self, payload):
                return {
                    'status': 200,
                    'headers': {'content-type': 'application/json'},
                    'body': '{"code":"0","data":"00000000000000000000000000000000","success":true}',
                    'transport': 'curl_cffi:fixture',
                }

        entries = (
            PAGE_URL,
            'https://dev.coc.10086.cn/coc3/canvas/rightsmarket-h5-canvas/online/zero?memberId=1',
            'https://dev.coc.10086.cn/coc3/canvas/rightsmarket-h5-canvas/online/halfprizemzone'
            '?channelCode=P00000011939&pageKey=3&pageRecorded=true',
            'https://dev.coc.10086.cn/coc3/canvas/rightsmarket-h5-canvas/online/halfprize?memberId=1447',
        )
        with TemporaryDirectory() as directory:
            protocol = CampusRiskProtocol(
                state_dir=Path(directory),
                transport_factory=MockGettokenTransport,
                dfp_runtime=Mock(return_value=dfp_result()),
            )
            for entry in entries:
                with self.subTest(entry=entry):
                    with patch('features.member_benefits.protocol.WHEEL_MIN_LIFETIME_MS', 0):
                        result = protocol.prepare((), 't' * 36, '', entry)
                    self.assertEqual(result['risk_token'], 'p' * 40)
                    self.assertEqual(len(result['wasm_params']), 2)


if __name__ == '__main__':
    unittest.main()
