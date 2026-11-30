import base64
from concurrent.futures import ThreadPoolExecutor
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, call, patch

from features.member_benefits import risk_runtime
from features.member_benefits.risk_runtime import (
    DFP_ALLOWED_SERVERS,
    DFP_DEFAULT_SERVER,
    DFP_SDK_SHA256,
    WHEEL_GLUE_SHA256,
    WHEEL_WASM_SHA256,
    run_dfp,
    run_wheel,
)
import recharge.cmcc as recharge_cmcc


class RiskRuntimeTests(unittest.TestCase):
    def test_cold_process_can_run_both_runtime_types_concurrently(self):
        code = '''
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
from features.member_benefits.risk_runtime import run_dfp, run_wheel
with TemporaryDirectory() as directory:
    def run(index):
        if index % 2:
            result = run_wheel('t' * 36, mock_gettoken=True, wheel_min_lifetime_ms=0)
            return bool(result['roto_simple']['value'])
        return run_dfp(mock_server=True, state_path=Path(directory) / (str(index) + '.json'))['ok']
    with ThreadPoolExecutor(max_workers=4) as executor:
        assert all(executor.map(run, range(8)))
print('concurrent-runtime-ok')
'''
        result = subprocess.run([sys.executable, '-B', '-X', 'utf8', '-c', code],
            cwd=Path(__file__).resolve().parents[1], capture_output=True, text=True,
            encoding='utf8', timeout=40)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('concurrent-runtime-ok', result.stdout)

    def test_android_import_does_not_load_the_desktop_v8_package(self):
        code = ('import sys; import features.member_benefits.risk_runtime as runtime; '
                'assert runtime.ANDROID; assert "py_mini_racer" not in sys.modules')
        subprocess.run([sys.executable, '-c', code], cwd=Path(__file__).resolve().parents[1],
                       env={**os.environ, 'LINGXI_ANDROID': '1'}, check=True)

    def test_android_http_callbacks_round_trip_json(self):
        payload = {'url': DFP_DEFAULT_SERVER, 'method': 'POST', 'headers': {}, 'body': '{}'}
        response = {'status': 200, 'headers': {'content-type': 'application/json'}, 'body': '{"结果":"通过"}'}
        http_bridge = Mock(return_value=response)
        pure_wheel_bridge = Mock(return_value={
            'status': 200,
            'headers': {'content-type': 'application/json'},
            'body': '{"code":"0","data":"00000000000000000000000000000000","success":true}',
            'transport': 'android-native',
        })

        def native_run(result, args):
            callback = args[-2]
            self.assertEqual(json.loads(callback(json.dumps(payload))), response)
            return json.dumps(result)

        wheel_result = {'calls': []}
        device_result = {'token': 't' * 40}
        native = SimpleNamespace(
            runWheel=Mock(side_effect=lambda *args: native_run(wheel_result, args)),
            runDfp=Mock(side_effect=lambda *args: native_run(device_result, args)),
        )
        java = SimpleNamespace(jclass=lambda name: native)
        with patch.dict(sys.modules, {'java': java}), patch.object(risk_runtime, 'ANDROID', True):
            with tempfile.TemporaryDirectory() as temporary:
                state = Path(temporary) / 'dfp-state.json'
                result = run_dfp(server=payload['url'], state_path=state, http_bridge=http_bridge)
            self.assertEqual(result['result']['gr-risk-p3'], device_result['token'])
            self.assertEqual(native.runDfp.call_count, 1)

            default_wheel = run_wheel('t' * 36, wheel_min_lifetime_ms=0, http_bridge=pure_wheel_bridge)
            self.assertEqual(default_wheel['module_url_kind'], 'python-pure')
            self.assertEqual(default_wheel['calls'][0]['transport'], 'android-native')
            native.runWheel.assert_not_called()
            self.assertEqual(pure_wheel_bridge.call_count, 1)

            self.assertEqual(run_wheel('t' * 36, trace_env=True, http_bridge=http_bridge), wheel_result)
            self.assertEqual(native.runWheel.call_count, 1)

            self.assertEqual(run_wheel('t' * 36, edge_context={}, http_bridge=http_bridge), wheel_result)
            self.assertEqual(native.runWheel.call_count, 2)

        self.assertEqual(http_bridge.call_args_list, [call(payload), call(payload), call(payload)])

    def test_v8_semaphore_defaults_by_platform_and_replaces_recharge_local_semaphore(self):
        self.assertFalse(hasattr(recharge_cmcc, '_DFP_SEMAPHORE'))
        self.assertEqual(risk_runtime._V8_SEMAPHORE._value, 2)
        code = (
            'import features.member_benefits.risk_runtime as runtime; '
            'assert runtime.ANDROID; '
            'assert runtime._V8_SEMAPHORE._value == 1'
        )
        subprocess.run([sys.executable, '-c', code], cwd=Path(__file__).resolve().parents[1],
                       env={**os.environ, 'LINGXI_ANDROID': '1'}, check=True)

    def test_v8_semaphore_caps_concurrency_across_member_benefits_and_recharge(self):
        for android, limit in ((False, 2), (True, 1)):
            with self.subTest(android=android, limit=limit), tempfile.TemporaryDirectory() as temporary:
                temp_path = Path(temporary)
                counter_lock = threading.Lock()
                active = 0
                peak = 0
                invocations = 0

                def enter_v8():
                    nonlocal active, peak, invocations
                    with counter_lock:
                        active += 1
                        invocations += 1
                        if active > peak:
                            peak = active

                def leave_v8():
                    nonlocal active
                    with counter_lock:
                        active -= 1

                async def fake_desktop_dfp(*_args, **_kwargs):
                    enter_v8()
                    try:
                        await risk_runtime.asyncio.sleep(0.04)
                        return {'token': 'd' * 40, 'cache': 'c' * 45, 'records': []}
                    finally:
                        leave_v8()

                async def fake_desktop_wheel(*_args, **_kwargs):
                    enter_v8()
                    try:
                        await risk_runtime.asyncio.sleep(0.04)
                        return {'calls': [], 'module_url_kind': 'embedded-v8'}
                    finally:
                        leave_v8()

                def fake_android_dfp(*_args, **_kwargs):
                    enter_v8()
                    try:
                        time.sleep(0.04)
                        return {'token': 'a' * 40, 'cache': 'c' * 45, 'records': []}
                    finally:
                        leave_v8()

                def fake_android_wheel(*_args, **_kwargs):
                    enter_v8()
                    try:
                        time.sleep(0.04)
                        return {'calls': [], 'module_url_kind': 'embedded-v8'}
                    finally:
                        leave_v8()

                def run_member_dfp(index):
                    result = run_dfp(state_path=temp_path / f'member-{index}.json')
                    return result['result']['gr-risk-p3']

                def run_member_v8_wheel():
                    result = run_wheel('t' * 36, trace_env=True, wheel_min_lifetime_ms=0)
                    return result['module_url_kind']

                def run_recharge_dfp(index):
                    client = recharge_cmcc.ActivityClient()
                    try:
                        client.mode = 'app'
                        client.app_material = {'phone': f'1380013800{index}'}
                        client.ensure_browser(force=True)
                        return client.const_id
                    finally:
                        client.close()

                sem = threading.Semaphore(limit)
                patches = [
                    patch.object(risk_runtime, 'ANDROID', android),
                    patch.object(risk_runtime, '_V8_SEMAPHORE', sem),
                    patch.object(recharge_cmcc, 'RECHARGE_DATA_DIR', temp_path / 'recharge'),
                ]
                if android:
                    patches.extend([
                        patch.object(risk_runtime, '_android_dfp', side_effect=fake_android_dfp),
                        patch.object(risk_runtime, '_android_wheel', side_effect=fake_android_wheel),
                    ])
                else:
                    patches.extend([
                        patch.object(risk_runtime, '_run_dfp_async', side_effect=fake_desktop_dfp),
                        patch.object(risk_runtime, '_run_wheel_async', side_effect=fake_desktop_wheel),
                    ])

                with patches[0], patches[1], patches[2], patches[3], patches[4]:
                    with ThreadPoolExecutor(max_workers=6) as pool:
                        futures = [
                            pool.submit(run_member_dfp, 0),
                            pool.submit(run_member_v8_wheel),
                            pool.submit(run_recharge_dfp, 0),
                            pool.submit(run_member_dfp, 1),
                            pool.submit(run_member_v8_wheel),
                            pool.submit(run_recharge_dfp, 1),
                        ]
                        outputs = [future.result(timeout=10) for future in futures]

                expected_token = ('a' if android else 'd') * 40
                self.assertEqual(outputs, [expected_token, 'embedded-v8', expected_token,
                                           expected_token, 'embedded-v8', expected_token])
                self.assertEqual(invocations, 6)
                self.assertEqual(active, 0)
                self.assertLessEqual(peak, limit)
                self.assertEqual(peak, limit)
                self.assertEqual(sem._value, limit)

    def test_pure_python_wheel_does_not_acquire_v8_semaphore_and_errors_release_permits(self):
        class ForbidSemaphore:
            def __enter__(self):
                raise AssertionError('pure Python wheel must not acquire _V8_SEMAPHORE')

            def __exit__(self, *_args):
                return False

        for android in (False, True):
            with self.subTest(android=android), \
                    patch.object(risk_runtime, 'ANDROID', android), \
                    patch.object(risk_runtime, '_V8_SEMAPHORE', ForbidSemaphore()):
                result = run_wheel('t' * 36, mock_gettoken=True, wheel_min_lifetime_ms=0)
                self.assertEqual(result['module_url_kind'], 'python-pure')

        sem = threading.Semaphore(1)
        with tempfile.TemporaryDirectory() as temporary, \
                patch.object(risk_runtime, 'ANDROID', False), \
                patch.object(risk_runtime, '_V8_SEMAPHORE', sem), \
                patch.object(risk_runtime, '_run_dfp_async', side_effect=RuntimeError('boom')):
            with self.assertRaisesRegex(RuntimeError, 'boom'):
                run_dfp(state_path=Path(temporary) / 'dfp.json')
        self.assertEqual(sem._value, 1)

    def test_dfp_mock_runs_pinned_sdk_and_persists_state(self):
        with tempfile.TemporaryDirectory() as temporary:
            state = Path(temporary) / "dfp-state.json"
            first = run_dfp(mock_server=True, state_path=state)
            second = run_dfp(mock_server=True, state_path=state, emit_token=False)

        self.assertTrue(first["ok"])
        self.assertEqual(first["sdk"]["sha256"], DFP_SDK_SHA256)
        self.assertEqual(first["result"]["gr-risk-p3"], "6af70000" + "m" * 32)
        self.assertEqual([item["business_status"] for item in first["requests"]], [-6, 2])
        self.assertTrue(first["state"]["persisted"])
        self.assertTrue(second["state"]["cache_reused"])
        self.assertNotIn("gr-risk-p3", second["result"])

    def test_wheel_mock_runs_pinned_wasm_without_node(self):
        result = run_wheel(
            "t" * 36,
            mock_gettoken=True,
            wheel_min_lifetime_ms=0,
        )
        values = result["roto_simple"]["value"]
        decoded = [len(base64.b64decode(value, validate=True)) for value in values]
        self.assertEqual(len(values[0]), 344)
        self.assertEqual(decoded[0], 256)
        self.assertGreaterEqual(decoded[1], 518)
        self.assertLessEqual(decoded[1], 532)
        self.assertGreaterEqual(result["calls"][0]["bodyLen"], 8000)
        self.assertLessEqual(result["calls"][0]["bodyLen"], 12000)
        self.assertEqual(result["calls"][0]["responseCode"], "0")
        self.assertEqual(result["module_url_kind"], "python-pure")
        self.assertEqual(result["assets"]["glue_sha256"], WHEEL_GLUE_SHA256)
        self.assertEqual(result["assets"]["wasm_sha256"], WHEEL_WASM_SHA256)

    def test_wheel_user_agent_and_page_are_configurable(self):
        ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Edg/157.0"
        page = "https://dev.coc.10086.cn/example?pageKey=3"
        result = run_wheel(
            "t" * 36,
            ua,
            page,
            mock_gettoken=True,
            wheel_min_lifetime_ms=0,
        )
        self.assertEqual(result["config"]["user_agent"], ua)
        self.assertEqual(result["config"]["page_url"], page)

    def test_wheel_uses_python_http_callback(self):
        seen = []

        def bridge(payload):
            seen.append(payload)
            return {
                "status": 200,
                "headers": {"content-type": "application/json"},
                "body": '{"code":"0","data":"00000000000000000000000000000000","success":true}',
                "transport": "python-test",
            }

        result = run_wheel(
            "t" * 36,
            wheel_min_lifetime_ms=0,
            http_bridge=bridge,
        )
        self.assertEqual(len(seen), 1)
        self.assertEqual(seen[0]["method"], "POST")
        headers = seen[0]["headers"]
        self.assertEqual(headers["sec-fetch-mode"], "cors")
        self.assertEqual(headers["sec-fetch-site"], "same-origin")
        self.assertEqual(headers["sec-ch-ua-platform"], '"Windows"')
        self.assertIn("gdp_user_id=", headers["cookie"])
        self.assertEqual(result["calls"][0]["transport"], "python-test")

    def test_run_dfp_rejects_non_allowlisted_server(self):
        self.assertEqual(DFP_ALLOWED_SERVERS, frozenset({DFP_DEFAULT_SERVER}))
        for bad_server in (
            "http://127.0.0.1:5500/mgt/decision-engine/udid/c1",
            "https://evil.example/mgt/decision-engine/udid/c1",
            DFP_DEFAULT_SERVER + "?extra=1",
            "",
        ):
            with self.subTest(server=bad_server), \
                    patch.object(risk_runtime, "_run_dfp_async", side_effect=AssertionError("must not run")), \
                    patch.object(risk_runtime, "_android_dfp", side_effect=AssertionError("must not run")):
                with self.assertRaisesRegex(ValueError, "不支持的风控服务地址"):
                    run_dfp(server=bad_server, mock_server=True)


if __name__ == "__main__":
    unittest.main()
