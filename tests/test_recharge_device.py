from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
import json
from pathlib import Path
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from recharge.accounts import AccountManager
from recharge.cmcc import (
    ActivityClient,
    ActivityError,
    DEVICE_STATE_SCOPE,
    DEVICE_TOKEN_SCOPE,
    device_account_key,
)
from recharge.device import APP_ID, SERVER, DeviceError, DeviceSession, decode_param, encode_param


def response(status=1, data='official-fixture-token', http_status=200):
    return Mock(status_code=http_status, json=Mock(return_value={'status': status, 'data': data}))


class DeviceProtocolTests(unittest.TestCase):
    def session(self, replies, *, state=None, **kwargs):
        http = Mock()
        http.get.side_effect = replies
        return DeviceSession('account-A', http=http, state=state, clock=lambda: 1800000000, **kwargs)

    def test_sdk_base64_alphabet_and_cesu8_fixture(self):
        # Independent fixed byte fixture: JSON.stringify({a:'中😀'}) encoded by
        # SDK utf8Encode uses ED A0 BD ED B8 80 for the two emoji code units.
        encoded = 'j6JmBCF2HP2QtUDLtM2SB_g='
        self.assertEqual(encode_param({'a': '中😀'}), encoded)
        self.assertEqual(decode_param(encoded), {'a': '中😀'})

    def test_lightweight_request_matches_activity_domain_and_payload(self):
        device = self.session([response()])
        self.assertEqual(device.ensure(), 'official-fixture-token')
        args, kwargs = device.http.get.call_args
        self.assertEqual(args, (SERVER,))
        self.assertEqual(kwargs['headers']['appId'], APP_ID)
        self.assertEqual(kwargs['timeout'], 1.5)
        self.assertFalse(kwargs['allow_redirects'])
        payload = decode_param(kwargs['headers']['param'])
        self.assertEqual(list(payload), ['lid', 'lidType', 'cache', 'appKey'])
        self.assertEqual(payload['lidType'], '0')
        self.assertTrue(payload['cache'])
        self.assertEqual(payload['appKey'], APP_ID)
        self.assertRegex(payload['lid'], r'^1800000000000[0-9a-zA-Z]{32}$')

    def test_unknown_expiry_reuses_official_token_after_restart(self):
        first = self.session([response()])
        first.ensure()
        state = first.export_state()
        self.assertIsNone(state['expires_at'])
        restored = self.session([], state=json.loads(json.dumps(state)))
        restored.clock = lambda: 9999999999
        self.assertEqual(restored.ensure(), 'official-fixture-token')
        restored.http.get.assert_not_called()

    def test_account_and_authentication_domain_cannot_share_state(self):
        state = self.session([response()])
        state.ensure()
        snapshot = state.export_state()
        for field, value in [('account_key', 'account-B'), ('app_id', 'wallet-app-id'),
                             ('server', 'https://touch.10086.cn/i/mobile/tfk/mgt/decision-engine/udid/c1')]:
            with self.subTest(field=field), self.assertRaises(ValueError):
                self.session([], state={**snapshot, field: value})

    def test_explicit_invalidation_preserves_device_identity(self):
        device = self.session([response(data='first'), response(data='second')])
        device.ensure()
        lid = device.export_state()['lid']
        device.invalidate()
        self.assertEqual(device.ensure(), 'second')
        payload = decode_param(device.http.get.call_args.kwargs['headers']['param'])
        self.assertEqual(payload['lid'], lid)
        self.assertEqual(payload['lidType'], 1)

    def test_concurrent_initialization_is_merged(self):
        entered, finish = threading.Event(), threading.Event()
        device = self.session([])

        def request(*args, **kwargs):
            entered.set()
            self.assertTrue(finish.wait(3))
            return response()

        device.http.get.side_effect = request
        with ThreadPoolExecutor(max_workers=8) as pool:
            first = pool.submit(device.ensure)
            self.assertTrue(entered.wait(3))
            remaining = [pool.submit(device.ensure) for _ in range(7)]
            finish.set()
            self.assertEqual([item.result() for item in [first, *remaining]], ['official-fixture-token'] * 8)
        self.assertEqual(device.http.get.call_count, 1)

    def test_fingerprint_requirement_is_explicit_and_never_invented(self):
        device = self.session([response(status=0, data=None)])
        with self.assertRaises(DeviceError) as error:
            device.ensure()
        self.assertEqual(error.exception.code, 'DEVICE_FINGERPRINT_REQUIRED')
        self.assertEqual(device.http.get.call_count, 1)
        self.assertEqual(device.export_state()['const_id'], '')
        self.assertTrue(device.export_state()['lid'])

    def test_rejected_authentication_stops_without_detection(self):
        provider = Mock()
        device = self.session([response(status=-3, data=None)], fingerprint_provider=provider)
        with self.assertRaises(DeviceError) as error:
            device.ensure()
        self.assertEqual(error.exception.code, 'DEVICE_AUTH_REJECTED')
        provider.assert_not_called()
        self.assertEqual(device.http.get.call_count, 1)

    def test_server_lid_update_and_detect_response_are_bounded(self):
        device = self.session([response(status=-4, data='server-lid'), response(status=2, data='detected-token')],
                              fingerprint_provider=lambda: {'ua': 'Python fixture', 'collectTime': 1})
        self.assertEqual(device.ensure(), 'detected-token')
        payload = decode_param(device.http.get.call_args.kwargs['headers']['param'])
        self.assertEqual(payload['lid'], 'server-lid')
        self.assertEqual(payload['ua'], 'Python fixture')
        self.assertEqual(device.http.get.call_count, 2)

    def test_detect_does_not_accept_cache_only_response(self):
        device = self.session([response(status=0), response(status=1)], fingerprint_provider=lambda: {})
        with self.assertRaises(DeviceError) as error:
            device.ensure()
        self.assertEqual(error.exception.code, 'DEVICE_AUTH_REJECTED')
        self.assertEqual(device.http.get.call_count, 2)

    def test_rate_limit_stops_without_retry(self):
        provider = Mock()
        device = self.session([response(http_status=429)], fingerprint_provider=provider)
        with self.assertRaises(DeviceError) as error:
            device.ensure()
        self.assertEqual(error.exception.code, 'DEVICE_ACCESS_LIMIT')
        provider.assert_not_called()
        self.assertEqual(device.http.get.call_count, 1)

    def test_no_javascript_transport_fallback(self):
        device = self.session([response(status=-5)])
        with self.assertRaises(DeviceError) as error:
            device.ensure()
        self.assertEqual(error.exception.code, 'DEVICE_INTERACTION_REQUIRED')
        self.assertEqual(device.http.get.call_count, 1)


class ActivityClientDeviceTests(unittest.TestCase):
    def _memory_storage(self):
        class Storage:
            def __init__(self):
                self.data = {}
                self.lock = threading.RLock()

            def load_activity_data(self, scope):
                return deepcopy(self.data.get(scope))

            def save_activity_data(self, scope, value):
                self.data[scope] = deepcopy(value)

        return Storage()

    def test_phoneless_accounts_generate_distinct_device_keys_and_preserve_phone_hash(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            manager = AccountManager(storage=root / 'accounts.json')
            acct1 = manager.get('default')
            acct2 = manager.add('账号 2')
            self.addCleanup(acct1.client.close)
            self.addCleanup(acct2.client.close)

            # Without phone or pool_login_id, account_id differentiates keys.
            self.assertEqual(acct1.client.account_id, 'default')
            self.assertEqual(acct2.client.account_id, acct2.id)
            self.assertNotEqual(acct1.client._device_account_key(), acct2.client._device_account_key())
            self.assertEqual(acct1.client._device_account_key(), device_account_key('default'))
            self.assertEqual(acct2.client._device_account_key(), device_account_key(acct2.id))

            # pool_login_id takes priority over account_id when phone is absent.
            acct1.pool_login_id = 'shared-login-1'
            acct2.pool_login_id = 'shared-login-2'
            self.assertEqual(acct1.client._device_account_key(), device_account_key('shared-login-1'))
            self.assertEqual(acct2.client._device_account_key(), device_account_key('shared-login-2'))
            self.assertNotEqual(acct1.client._device_account_key(), acct2.client._device_account_key())

            # Pure profile_dir fallback when both pool_login_id and account_id are empty.
            bare1 = ActivityClient(profile_dir=root / 'p1')
            bare2 = ActivityClient(profile_dir=root / 'p2')
            self.addCleanup(bare1.close)
            self.addCleanup(bare2.close)
            self.assertNotEqual(bare1._device_account_key(), bare2._device_account_key())
            self.assertEqual(bare1._device_account_key(), device_account_key(str((root / 'p1').resolve())))

            # Existing phone hash remains 100% backward-compatible.
            acct1.client.app_material = {'phone': '13800138000'}
            self.assertEqual(acct1.client._device_account_key(), device_account_key('13800138000'))

    def test_device_token_scope_reads_legacy_string_and_persists_dict_format(self):
        storage = self._memory_storage()
        legacy_token = 'a' * 40
        fresh_token = 'b' * 40
        client = ActivityClient(credential_cache=SimpleNamespace(storage=storage))
        self.addCleanup(client.close)
        client.mode = 'app'
        client.app_material = {'phone': '13800138000'}
        account_key = client._device_account_key()

        # Legacy bare 40-char string is loaded seamlessly.
        storage.save_activity_data(DEVICE_TOKEN_SCOPE, {account_key: legacy_token, 'other': 'c' * 40})
        storage.save_activity_data(DEVICE_STATE_SCOPE, {account_key: {'cache': 'keep-lid'}})
        self.assertEqual(client._saved_const_id(), legacy_token)

        # Force refresh persists dict format {'token': ..., 'updated_at': ...}.
        with patch('recharge.cmcc.run_dfp', return_value={'result': {'gr-risk-p3': fresh_token}, 'state': {'persisted': False}}):
            client.ensure_browser(force=True)
        self.assertEqual(client.const_id, fresh_token)
        saved_entry = storage.data[DEVICE_TOKEN_SCOPE][account_key]
        self.assertIsInstance(saved_entry, dict)
        self.assertEqual(saved_entry['token'], fresh_token)
        self.assertIsInstance(saved_entry['updated_at'], float)

        # New dict format is read back cleanly.
        self.assertEqual(client._saved_const_id(), fresh_token)

        # Invalidating removes only this account's token while preserving DEVICE_STATE_SCOPE & other accounts.
        client._invalidate_const_id()
        self.assertEqual(client.const_id, '')
        self.assertNotIn(account_key, storage.data[DEVICE_TOKEN_SCOPE])
        self.assertEqual(storage.data[DEVICE_TOKEN_SCOPE]['other'], 'c' * 40)
        self.assertEqual(storage.data[DEVICE_STATE_SCOPE][account_key], {'cache': 'keep-lid'})

    def test_claim_refreshes_const_id_once_on_device_rejection_without_replaying_draw(self):
        storage = self._memory_storage()
        client = ActivityClient(credential_cache=SimpleNamespace(storage=storage))
        self.addCleanup(client.close)
        client.mode = 'app'
        client.app_material = {'phone': '13800138000'}
        client.const_id = '1' * 40
        storage.save_activity_data(DEVICE_TOKEN_SCOPE, {client._device_account_key(): {'token': '1' * 40, 'updated_at': 100.0}})
        draw_calls = []

        def fake_call(endpoint, body=None):
            if endpoint == '_pub/rec_login':
                return {'code': '0', 'data': {'phone': '13800138000', 'provinceCode': '100'}}
            if endpoint == 'queryDrawPrizeInfo':
                return {'code': '0', 'data': {'currentTime': '2026-10-28 08:01:00', 'rdStatus': 1}}
            if endpoint == 'drawPrize':
                draw_calls.append(body)
                return {'code': '160019', 'msg': '设备安全校验未通过'}
            raise AssertionError(endpoint)

        client.call = Mock(side_effect=fake_call)
        refreshed_tokens = ['2' * 40, '3' * 40]
        refresh_calls = []

        def fake_ensure_browser(*, force=False):
            refresh_calls.append(force)
            client.const_id = refreshed_tokens.pop(0)

        client.ensure_browser = Mock(side_effect=fake_ensure_browser)

        # First rejection: invalidates + refreshes const_id ONCE, does NOT replay drawPrize.
        with self.assertRaises(ActivityError) as err1:
            client.claim(automatic=True)
        self.assertEqual(err1.exception.code, '160019')
        self.assertEqual(draw_calls, [{'constId': '1' * 40}])
        self.assertEqual(refresh_calls, [True])
        self.assertEqual(client.const_id, '2' * 40)
        self.assertTrue(client._const_id_refreshed)
        self.assertNotIn(client._device_account_key(), storage.data[DEVICE_TOKEN_SCOPE])

        # Second rejection: bounded — does NOT refresh const_id again, still 1 drawPrize per round.
        with self.assertRaises(ActivityError) as err2:
            client.claim(automatic=True)
        self.assertEqual(err2.exception.code, '160019')
        self.assertEqual(draw_calls, [{'constId': '1' * 40}, {'constId': '2' * 40}])
        self.assertEqual(refresh_calls, [True])

    def test_claim_timeout_or_uncertain_never_refreshes_const_id(self):
        client = ActivityClient()
        self.addCleanup(client.close)
        client.mode = 'app'
        client.app_material = {'phone': '13800138000'}
        client.const_id = '1' * 40
        client.ensure_browser = Mock()

        def timeout_call(endpoint, body=None):
            if endpoint == '_pub/rec_login':
                return {'code': '0', 'data': {'phone': '13800138000', 'provinceCode': '100'}}
            if endpoint == 'queryDrawPrizeInfo':
                return {'code': '0', 'data': {'currentTime': '2026-10-28 08:01:00', 'rdStatus': 1}}
            if endpoint == 'drawPrize':
                raise ActivityError('连接官方接口失败，请检查网络；请求不会自动重试', 'UPSTREAM_NETWORK', 502)
            raise AssertionError(endpoint)

        client.call = Mock(side_effect=timeout_call)
        with self.assertRaises(ActivityError) as err:
            client.claim(automatic=True)
        self.assertEqual(err.exception.code, 'UPSTREAM_NETWORK')
        self.assertTrue(client.uncertain)
        client.ensure_browser.assert_not_called()
        self.assertEqual(client.const_id, '1' * 40)
        self.assertFalse(ActivityClient._is_device_rejection(ActivityError('设备校验超时', '160019', 400, uncertain=True)))


if __name__ == '__main__':
    unittest.main()
