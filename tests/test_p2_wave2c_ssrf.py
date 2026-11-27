"""Regression tests for P2 Wave 2C R-M19 (SSRF, redirect hardening, DFP server allowlist, Android V8 cap)."""
from contextlib import asynccontextmanager
from datetime import datetime
import json
import os
from pathlib import Path
import re
import socket
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from activities.daily_gold.client import (
    ACT_ID,
    DailyGoldClient,
    DailyGoldError,
    PLATFORM,
    campaign_config,
)
from features.checkin.client import CheckinError
from features.checkin import video as checkin_video
from features.member_benefits import risk_runtime
from recharge import cmcc as recharge_cmcc
from recharge.cmcc import ActivityClient, ActivityError, ENTRY, SHANGHAI


def _addrinfo(ip):
    family = socket.AF_INET6 if ':' in ip else socket.AF_INET
    sockaddr = (ip, 443, 0, 0) if family == socket.AF_INET6 else (ip, 443)
    return (family, socket.SOCK_STREAM, 6, '', sockaddr)


class FakeProbeSession:
    def __init__(self, responses):
        self.responses = list(responses)
        self.calls = []
        self.closed_responses = 0

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def get(self, url, **kwargs):
        self.calls.append((url, kwargs))
        item = self.responses.pop(0)
        if isinstance(item, Exception):
            raise item
        status, headers = item
        session = self

        class _Resp:
            status_code = status

            def __init__(self):
                self.headers = headers

            def close(self):
                session.closed_responses += 1

        return _Resp()


class VideoMediaUrlSsrfTests(unittest.TestCase):
    def test_valid_live_media_url_rejects_ports_control_chars_ips_userinfo_and_foreign_hosts(self):
        invalid_urls = [
            None,
            '',
            'http://activity.cmcc-cs.cn/live.m3u8',
            'https://example.migu.cn:8443/live.m3u8',
            'https://activity.cmcc-cs.cn:8443/live.m3u8',
            'https://cdn.miguvideo.com:80/live.m3u8',
            'https://activity.cmcc-cs.cn:notaport/live.m3u8',
            'https://activity.cmcc-cs.cn/live.m3u8\r\nX-Injected: 1',
            'https://activity.cmcc-cs.cn/live\n.m3u8',
            'https://activity.cmcc-cs.cn/live\t.m3u8',
            'https://activity.cmcc-cs.cn/live .m3u8',
            'https://activity.cmcc-cs.cn/live\x00.m3u8',
            'https://activity.cmcc-cs.cn/live\x7f.m3u8',
            'https://127.0.0.1/live.m3u8',
            'https://[::1]/live.m3u8',
            'https://223.5.5.5/live.m3u8',
            'https://user:pass@activity.cmcc-cs.cn/live.m3u8',
            'https://@activity.cmcc-cs.cn/live.m3u8',
            'https://activity.cmcc-cs.cn.evil.example/live.m3u8',
            'https://activity.cmcc-cs.cn/' + 'a' * 4096,
        ]
        for url in invalid_urls:
            with self.subTest(url=url):
                self.assertFalse(checkin_video._valid_live_media_url(url))

        for valid_url in (
            'https://activity.cmcc-cs.cn/live.m3u8',
            'https://activity.cmcc-cs.cn:443/live.m3u8',
            'https://cdn.miguvideo.com/stream/room.flv?token=abc',
            'https://live.migucloud.com/1.mp4',
            'https://media.10086.cn/clip.mp4',
        ):
            with self.subTest(url=valid_url):
                self.assertTrue(checkin_video._valid_live_media_url(valid_url))

    def test_resolve_safe_media_url_rejects_private_loopback_and_multicast_dns(self):
        url = 'https://activity.cmcc-cs.cn/live.m3u8'
        for addrs in (
            ['127.0.0.1'],
            ['10.0.0.1'],
            ['172.16.0.1'],
            ['192.168.1.10'],
            ['169.254.169.254'],
            ['::1'],
            ['::ffff:127.0.0.1'],
            ['fe80::1%eth0'],
            ['224.0.0.1'],
            ['223.5.5.5', '10.0.0.1'],
        ):
            with self.subTest(addrs=addrs):
                probe = FakeProbeSession([])
                with patch('features.checkin.video.socket.getaddrinfo', return_value=[_addrinfo(ip) for ip in addrs]), \
                        patch('features.checkin.video.requests.Session', return_value=probe):
                    with self.assertRaises(CheckinError) as caught:
                        checkin_video._resolve_safe_media_url(url)
                self.assertEqual(caught.exception.code, 'VIDEO_CONTENT_UNAVAILABLE')
                self.assertEqual(probe.calls, [])

    def test_resolve_safe_media_url_rejects_redirect_downgrade_private_target_and_too_many_hops(self):
        start_url = 'https://activity.cmcc-cs.cn/start.m3u8'

        # 1. 302 downgrade to http://127.0.0.1:5500/x
        probe = FakeProbeSession([(302, {'Location': 'http://127.0.0.1:5500/x'})])
        with patch('features.checkin.video.socket.getaddrinfo', return_value=[_addrinfo('223.5.5.5')]), \
                patch('features.checkin.video.requests.Session', return_value=probe):
            with self.assertRaises(CheckinError) as caught:
                checkin_video._resolve_safe_media_url(start_url)
        self.assertEqual(caught.exception.code, 'VIDEO_CONTENT_UNAVAILABLE')
        self.assertEqual(len(probe.calls), 1)
        self.assertIs(probe.calls[0][1]['allow_redirects'], False)
        self.assertEqual(probe.calls[0][1]['headers'], {'Range': 'bytes=0-0'})

        # 2. 302 to allowlisted domain resolving to private IP
        probe = FakeProbeSession([(302, {'Location': 'https://cdn.miguvideo.com/hop.m3u8'})])
        dns_map = {
            'activity.cmcc-cs.cn': [_addrinfo('223.5.5.5')],
            'cdn.miguvideo.com': [_addrinfo('10.0.0.5')],
        }
        with patch('features.checkin.video.socket.getaddrinfo', side_effect=lambda h, *_a, **_k: dns_map[h]), \
                patch('features.checkin.video.requests.Session', return_value=probe):
            with self.assertRaises(CheckinError) as caught:
                checkin_video._resolve_safe_media_url(start_url)
        self.assertEqual(caught.exception.code, 'VIDEO_CONTENT_UNAVAILABLE')
        self.assertEqual(len(probe.calls), 1)

        # 3. 302 with control character in Location header
        probe = FakeProbeSession([(302, {'Location': 'https://cdn.miguvideo.com/hop.m3u8\r\nX: 1'})])
        with patch('features.checkin.video.socket.getaddrinfo', return_value=[_addrinfo('223.5.5.5')]), \
                patch('features.checkin.video.requests.Session', return_value=probe):
            with self.assertRaises(CheckinError) as caught:
                checkin_video._resolve_safe_media_url(start_url)
        self.assertEqual(caught.exception.code, 'VIDEO_CONTENT_UNAVAILABLE')

        # 4. >3 redirects (4th redirect hop rejected)
        probe = FakeProbeSession([
            (302, {'Location': 'https://cdn.miguvideo.com/hop1.m3u8'}),
            (307, {'Location': '/hop2.m3u8'}),
            (301, {'Location': 'https://media.10086.cn/hop3.m3u8'}),
            (302, {'Location': 'https://media.10086.cn/hop4.m3u8'}),
        ])
        with patch('features.checkin.video.socket.getaddrinfo', return_value=[_addrinfo('223.5.5.5')]), \
                patch('features.checkin.video.requests.Session', return_value=probe):
            with self.assertRaises(CheckinError) as caught:
                checkin_video._resolve_safe_media_url(start_url)
        self.assertEqual(caught.exception.code, 'VIDEO_CONTENT_UNAVAILABLE')
        self.assertEqual(len(probe.calls), 4)
        self.assertEqual(probe.closed_responses, 4)

    def test_resolve_safe_media_url_and_play_media_pass_final_verified_url_to_player(self):
        start_url = 'https://activity.cmcc-cs.cn/start.mp4'
        final_url = 'https://cdn.miguvideo.com/final.mp4'
        probe = FakeProbeSession([
            (302, {'Location': final_url}),
            (206, {'Content-Range': 'bytes 0-0/1000'}),
        ])
        fake_proc = SimpleNamespace(stdout='frame=150\nout_time_us=5000000\n', returncode=0)
        monotonic_ticks = iter([0.0, 5.5])

        with patch.dict(os.environ, {'LINGXI_ANDROID': '0'}), \
                patch('features.checkin.video.socket.getaddrinfo', return_value=[_addrinfo('223.5.5.5')]), \
                patch('features.checkin.video.requests.Session', return_value=probe), \
                patch('features.checkin.video.time.monotonic', side_effect=lambda: next(monotonic_ticks)), \
                patch.dict(sys.modules, {'imageio_ffmpeg': SimpleNamespace(get_ffmpeg_exe=lambda: 'ffmpeg-bin')}), \
                patch('features.checkin.video.subprocess.run', return_value=fake_proc) as run_mock:
            result = checkin_video.play_media(start_url, 5)

        self.assertEqual(result, {'played_seconds': 5.0, 'frames': 150})
        self.assertEqual([url for url, _ in probe.calls], [start_url, final_url])
        self.assertTrue(all(kwargs['allow_redirects'] is False for _, kwargs in probe.calls))
        self.assertEqual(probe.closed_responses, 2)
        ffmpeg_cmd = run_mock.call_args.args[0]
        self.assertIn(final_url, ffmpeg_cmd)
        self.assertNotIn(start_url, ffmpeg_cmd)

    def test_play_media_android_uses_final_verified_url_and_blocks_ssrf_before_mediaplayer(self):
        start_url = 'https://activity.cmcc-cs.cn/live.m3u8'
        final_url = 'https://activity.cmcc-cs.cn/edge/live.m3u8'
        probe = FakeProbeSession([
            (302, {'Location': '/edge/live.m3u8'}),
            (200, {}),
        ])
        player_instance = Mock()
        player_instance.prepareAsync = None
        delattr(player_instance, 'prepareAsync')
        player_instance.getCurrentPosition.side_effect = [0, 2000]
        fake_java = SimpleNamespace(
            jclass=lambda _name: (lambda: player_instance),
            dynamic_proxy=lambda cls: cls,
        )
        clock = {'t': 0.0}

        def tick():
            val = clock['t']
            clock['t'] += 1.0
            return val

        with patch.dict(os.environ, {'LINGXI_ANDROID': '1'}), \
                patch.dict(sys.modules, {'java': fake_java}), \
                patch('features.checkin.video.socket.getaddrinfo', return_value=[_addrinfo('223.5.5.5')]), \
                patch('features.checkin.video.requests.Session', return_value=probe), \
                patch('features.checkin.video.time.monotonic', side_effect=tick), \
                patch('features.checkin.video.time.sleep'):
            result = checkin_video.play_media(start_url, 2)

        self.assertEqual(result['player'], 'MediaPlayer')
        player_instance.setDataSource.assert_called_once_with(final_url)

        # Blocked redirect never constructs MediaPlayer
        bad_probe = FakeProbeSession([(302, {'Location': 'http://127.0.0.1:5500/secret'})])
        ctor = Mock(side_effect=AssertionError('MediaPlayer must not be created for rejected URL'))
        with patch.dict(os.environ, {'LINGXI_ANDROID': '1'}), \
                patch.dict(sys.modules, {'java': SimpleNamespace(jclass=lambda _n: ctor, dynamic_proxy=lambda c: c)}), \
                patch('features.checkin.video.socket.getaddrinfo', return_value=[_addrinfo('223.5.5.5')]), \
                patch('features.checkin.video.requests.Session', return_value=bad_probe):
            with self.assertRaises(CheckinError):
                checkin_video.play_media(start_url, 2)
        ctor.assert_not_called()


class RiskRuntimeServerAllowlistTests(unittest.TestCase):
    def test_run_dfp_rejects_arbitrary_server_url(self):
        with self.assertRaisesRegex(ValueError, '不支持的风控服务地址'):
            risk_runtime.run_dfp(server='http://127.0.0.1:5500/evil')

    def test_desktop_dfp_bridge_allowlist_ignores_tampered_config_server(self):
        # Verify the bridge only allows DFP_ALLOWED_SERVERS even if _run_dfp_async is called directly.
        captured_bridge = {}

        class FakeContext:
            def set_hard_memory_limit(self, _limit):
                pass

            @asynccontextmanager
            async def wrap_py_function(self, fn):
                captured_bridge['fn'] = fn
                yield fn

            def eval(self, expr):
                if expr.startswith('(fn) =>'):
                    return lambda _fn: None
                if expr.startswith('__dfp_runtime_run'):
                    async def _invoke():
                        raw = await captured_bridge['fn'](json.dumps({
                            'url': 'http://127.0.0.1:5500/evil',
                            'method': 'POST',
                            'headers': {},
                            'body': '{}',
                        }))
                        return json.dumps({'bridge_reply': json.loads(raw)})

                    return _invoke()
                return None

            def close(self):
                pass

        tampered_config = {
            'user_agent': risk_runtime.DEFAULT_UA,
            'page_url': risk_runtime.DEFAULT_PAGE_URL,
            'platform': 'Linux x86_64',
            'timeout_ms': 2000,
            'app_id': risk_runtime.DFP_DEFAULT_APP_ID,
            'server': 'http://127.0.0.1:5500/evil',
        }
        with patch.object(risk_runtime, '_desktop_context', return_value=FakeContext()), \
                patch('curl_cffi.requests.request', side_effect=AssertionError('must not send outbound request')):
            result = risk_runtime.asyncio.run(
                risk_runtime._run_dfp_async(tampered_config, '', False, False, None)
            )
        self.assertIn('拒绝', result['bridge_reply']['error'])


class OutboundNoRedirectsTests(unittest.TestCase):
    def test_daily_gold_passes_allow_redirects_false_and_rejects_3xx(self):
        calls = []

        class RecordingSession:
            def __init__(self, responses):
                self._responses = list(responses)

            def request(self, method, url, **kwargs):
                calls.append((method, url, kwargs))
                return self._responses.pop(0)

            def get(self, url, **kwargs):
                return self.request('get', url, **kwargs)

            def close(self):
                pass

        # 1. DailyGoldClient._call (GET & POST)
        ok_resp = SimpleNamespace(status_code=200, raise_for_status=lambda: None, json=lambda: {'code': 200, 'data': 1})
        rows_resp = SimpleNamespace(status_code=200, raise_for_status=lambda: None, json=lambda: {'code': 200, 'data': []})
        client = DailyGoldClient(lambda: {}, now=lambda: datetime(2026, 11, 27, 10, 0, tzinfo=SHANGHAI))
        client.session = RecordingSession([ok_resp, rows_resp])
        client.observe()
        self.assertEqual(len(calls), 2)
        self.assertTrue(all(kwargs.get('allow_redirects') is False for _, _, kwargs in calls))

        # 302 response on _call is rejected
        redirect_resp = SimpleNamespace(
            status_code=302,
            headers={'Location': 'http://127.0.0.1:5500/x'},
            raise_for_status=lambda: None,
            json=lambda: {'code': 200, 'data': 1},
        )
        client.session = RecordingSession([redirect_resp])
        with self.assertRaises(DailyGoldError):
            client.observe()

        # 2. campaign_config also passes allow_redirects=False and rejects 302
        calls.clear()
        page = {'list': [{'id': 't', 'boardData': {'compList': [
            {'id': 'd', 'cpName': 'BigWheelPointNew', 'options': {'event': {'sceneList': [{'condList': [{'condType': 7}]}]}}},
            {'cpName': 'Agree', 'options': {'data': {'agrId': '[1]'}}},
            {'cpName': 'RichText', 'options': {'config': {'text': '活动有效期：2026年8月-2027年3月31日23:59:59'}}},
        ]}}]}
        cfg_resp = SimpleNamespace(
            status_code=200,
            raise_for_status=lambda: None,
            json=lambda: {'code': 200, 'data': {'pageDetail': json.dumps(page)}},
        )
        campaign_config(session=RecordingSession([cfg_resp]))
        self.assertEqual(calls[0][1], PLATFORM + '/ac/nlInit')
        self.assertEqual(calls[0][2].get('params'), {'actId': ACT_ID})
        self.assertIs(calls[0][2].get('allow_redirects'), False)

        with self.assertRaises(DailyGoldError):
            campaign_config(session=RecordingSession([redirect_resp]))

    def test_recharge_import_session_disables_redirects_and_allows_only_one_validated_entry_hop(self):
        def make_candidate(responses):
            session = Mock()
            session.cookies = Mock()
            session.get = Mock(side_effect=list(responses))
            session.close = Mock()
            return session

        # 1. Cross-domain 302 -> rejected cleanly, no second GET
        bad_session = make_candidate([
            SimpleNamespace(status_code=302, headers={'Location': 'https://evil.example/steal'}),
        ])
        client = ActivityClient()
        self.addCleanup(client.close)
        with patch.object(recharge_cmcc.requests, 'Session', return_value=bad_session):
            with self.assertRaises(ActivityError) as caught:
                client.import_session('sid=abc', url=ENTRY)
        self.assertEqual(caught.exception.code, 'INVALID_URL')
        bad_session.get.assert_called_once_with(ENTRY, timeout=20, allow_redirects=False)
        bad_session.close.assert_called_once()

        # 2. HTTP downgrade 302 -> rejected
        downgrade_session = make_candidate([
            SimpleNamespace(status_code=302, headers={'Location': 'http://wx.10086.cn/hlwyxhdhub/act-wedrecharge/index.html'}),
        ])
        with patch.object(recharge_cmcc.requests, 'Session', return_value=downgrade_session):
            with self.assertRaises(ActivityError) as caught:
                client.import_session('sid=abc', url=ENTRY)
        self.assertEqual(caught.exception.code, 'INVALID_URL')
        downgrade_session.get.assert_called_once()
        downgrade_session.close.assert_called_once()

        # 3. 2-hop redirect (even on valid entry URLs) -> rejected
        two_hop_session = make_candidate([
            SimpleNamespace(status_code=302, headers={'Location': '/hlwyxhdhub/act-wedrecharge/index.html'}),
            SimpleNamespace(status_code=302, headers={'Location': ENTRY}),
        ])
        with patch.object(recharge_cmcc.requests, 'Session', return_value=two_hop_session):
            with self.assertRaises(ActivityError) as caught:
                client.import_session('sid=abc', url=ENTRY)
        self.assertEqual(caught.exception.code, 'INVALID_URL')
        self.assertEqual(two_hop_session.get.call_count, 2)
        two_hop_session.close.assert_called_once()

        # 4. Single validated same-origin index.html redirect -> allowed with allow_redirects=False on both hops
        good_session = make_candidate([
            SimpleNamespace(status_code=302, headers={'Location': '/hlwyxhdhub/act-wedrecharge/index.html'}),
            SimpleNamespace(status_code=200, headers={}),
        ])
        with patch.object(recharge_cmcc.requests, 'Session', return_value=good_session), \
                patch.object(client, 'require_login', return_value={'phone': '13800138000'}):
            client.import_session('sid=abc', url=ENTRY)
        self.assertEqual(good_session.get.call_count, 2)
        self.assertEqual(good_session.get.call_args_list[0].args, (ENTRY,))
        self.assertEqual(good_session.get.call_args_list[0].kwargs, {'timeout': 20, 'allow_redirects': False})
        self.assertEqual(
            good_session.get.call_args_list[1].args,
            ('https://wx.10086.cn/hlwyxhdhub/act-wedrecharge/index.html',),
        )
        self.assertEqual(good_session.get.call_args_list[1].kwargs, {'timeout': 20, 'allow_redirects': False})


class AndroidMemberBenefitsV8StaticTests(unittest.TestCase):
    def test_java_configures_max_heap_size_and_near_heap_limit_termination(self):
        java_path = (
            Path(__file__).resolve().parents[1]
            / 'android' / 'app' / 'src' / 'main' / 'java'
            / 'cn' / 'pppyl' / 'lingxiworkspace' / 'MemberBenefitsV8.java'
        )
        source = java_path.read_text(encoding='utf-8')
        self.assertIn('import com.caoccao.javet.interop.options.V8RuntimeOptions;', source)
        self.assertIn('V8RuntimeOptions.V8_FLAGS.setMaxHeapSize', source)
        self.assertIn('synchronized void ensureV8FlagsConfigured()', source)
        self.assertIn('setNearHeapLimitCallback', source)
        self.assertIn('runtime.terminateExecution()', source)
        # Ensure V8 flags are configured before createV8Runtime() inside createRuntime().
        match = re.search(r'createRuntime\([^{]+\{(.*?)\n    \}', source, re.S)
        self.assertIsNotNone(match)
        body = match.group(1)
        self.assertLess(body.index('ensureV8FlagsConfigured()'), body.index('createV8Runtime()'))


if __name__ == '__main__':
    unittest.main()
