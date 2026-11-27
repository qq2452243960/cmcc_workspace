"""Unit tests for Lingxi external HTTPS API content & schedule source."""
from __future__ import annotations

from datetime import datetime
import json
import socket
import threading
import time
import unittest
from unittest.mock import patch

from features.lingxi.content_source import (
    ContentFetchCoordinator,
    MAX_RESPONSE_BYTES,
    SHANGHAI,
    TaskError,
    extract_json_value,
    parse_api_time,
    parse_extract_path,
    parse_feed_response,
    sanitize_description_text,
    sanitize_url_for_display,
    validate_api_source,
)
from workspace.http_transport import RequestException


def _addrinfo(ip: str):
    family = socket.AF_INET6 if ':' in ip else socket.AF_INET
    sockaddr = (ip, 443, 0, 0) if family == socket.AF_INET6 else (ip, 443)
    return (family, socket.SOCK_STREAM, 6, '', sockaddr)


class _FakeResponse:
    def __init__(self, status_code: int, chunks: list[bytes], headers: dict | None = None):
        self.status_code = status_code
        self._chunks = chunks
        self.headers = headers or {}
        self.closed = False

    def iter_content(self, chunk_size=8192):
        for chunk in self._chunks:
            yield chunk

    def close(self):
        self.closed = True


class _FakeSession:
    def __init__(self, responses, calls: list):
        self._responses = responses
        self._calls = calls

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def request(self, method, url, **kwargs):
        self._calls.append((method, url, kwargs))
        item = self._responses.pop(0)
        if callable(item):
            item = item(method, url, kwargs)
        if isinstance(item, Exception):
            raise item
        return item


class ValidationAndParserTests(unittest.TestCase):
    def test_validate_api_source_accepts_https_and_rejects_unsafe_inputs(self):
        valid = validate_api_source({
            'url': 'https://api.example.com:8443/v1/lingxi?token=secret',
            'method': 'post',
            'request_body': '{"scene": "tue"}',
            'response_type': 'json',
            'extract_path': 'data.items[0].content',
            'timeout_seconds': 8,
            'fetch_before_seconds': 10,
            'fallback_content': ' #兜底口令 ',
        })
        self.assertEqual(valid['method'], 'POST')
        self.assertEqual(valid['request_body'], {'scene': 'tue'})
        self.assertEqual(valid['fallback_content'], '#兜底口令')
        self.assertEqual(sanitize_url_for_display(valid['url']), 'https://api.example.com:8443/v1/lingxi?token=***')

        invalid_cases = [
            {'url': 'http://api.example.com/feed'},
            {'url': 'file:///etc/passwd'},
            {'url': 'https://user:pass@api.example.com/feed'},
            {'url': 'https://127.0.0.1/feed'},
            {'url': 'https://192.168.1.10/feed'},
            {'url': 'https://[::1]/feed'},
            {'url': 'https://api.example.com:22/feed'},
            {'url': 'https://api.example.com/feed\r\nX: 1'},
            {'url': 'https://api.example.com/' + 'a' * 2048},
            {'url': 'https://api.example.com/feed', 'method': 'DELETE'},
            {'url': 'https://api.example.com/feed', 'method': 'GET', 'request_body': {'a': 1}},
            {'url': 'https://api.example.com/feed', 'method': 'POST', 'request_body': '{bad json'},
            {'url': 'https://api.example.com/feed', 'method': 'POST', 'request_body': {'x': 'a' * 9000}},
            {'url': 'https://api.example.com/feed', 'response_type': 'xml'},
            {'url': 'https://api.example.com/feed', 'response_type': 'json', 'extract_path': 'data..bad'},
            {'url': 'https://api.example.com/feed', 'response_type': 'json', 'extract_path': 'items[abc]'},
            {'url': 'https://api.example.com/feed', 'timeout_seconds': 0},
            {'url': 'https://api.example.com/feed', 'timeout_seconds': 16},
            {'url': 'https://api.example.com/feed', 'timeout_seconds': True},
            {'url': 'https://api.example.com/feed', 'fetch_before_seconds': 0},
            {'url': 'https://api.example.com/feed', 'fetch_before_seconds': 26},
            {'url': 'https://api.example.com/feed', 'fallback_content': 'x' * 8001},
        ]
        for case in invalid_cases:
            with self.subTest(case=case), self.assertRaises(TaskError):
                validate_api_source(case, purpose='content')

    def test_parse_api_time_requires_second_precision(self):
        self.assertEqual(parse_api_time('2026-11-17T10:00:05+08:00').isoformat(), '2026-11-17T10:00:05+08:00')
        self.assertEqual(parse_api_time('2026-11-17 10:00:05').isoformat(), '2026-11-17T10:00:05+08:00')
        self.assertEqual(parse_api_time('2026-11-17T02:00:05Z').isoformat(), '2026-11-17T10:00:05+08:00')
        ts_sec = int(datetime(2026, 11, 17, 10, 0, 5, tzinfo=SHANGHAI).timestamp())
        self.assertEqual(parse_api_time(ts_sec).isoformat(), '2026-11-17T10:00:05+08:00')
        self.assertEqual(parse_api_time(ts_sec * 1000).isoformat(), '2026-11-17T10:00:05+08:00')

        for bad in ('2026-11-17', '2026-11-17 10:00', '2026-11-17T10:00', '', True, 12345, 'not-a-time'):
            with self.subTest(bad=bad), self.assertRaises(TaskError):
                parse_api_time(bad)

    def test_json_extract_path_and_value_normalization(self):
        payload = {
            'data': {
                'my.key': 'nested',
                'items': [{'text': '#甘蔗节节高'}, {'code': 888888}, {'bad': True}],
            },
        }
        self.assertEqual(extract_json_value(payload, parse_extract_path('data["my.key"]')), 'nested')
        self.assertEqual(extract_json_value(payload, parse_extract_path('data.items[0].text')), '#甘蔗节节高')
        self.assertEqual(extract_json_value(payload, parse_extract_path('data.items[-2].code')), 888888)

        src = validate_api_source({'url': 'https://api.example.com/a', 'response_type': 'json', 'extract_path': 'data.items[-2].code'})
        self.assertEqual(parse_feed_response(json.dumps(payload).encode(), src, purpose='content')['text'], '888888')

        bad_src = validate_api_source({'url': 'https://api.example.com/a', 'response_type': 'json', 'extract_path': 'data.items[2].bad'})
        with self.assertRaises(TaskError):
            parse_feed_response(json.dumps(payload).encode(), bad_src, purpose='content')

    def test_standard_feed_v1_with_real_notice_and_html_sanitization(self):
        raw_desc = (
            "💌灵犀带你省，好运节节高！\n"
            "🎁福利焕新！总量🆙70万份\n"
            "✅今日活动口令：#甘蔗节节高\n"
            "⏰口令有效期：\n"
            "11月17日（10：00~23：59）\n"
            "<a href='javascript:alert(1)'>点我打开👉🏻中国移动APP</a >\n"
            "<script>evil()</script>"
            "参与活动，领至高9元大额话费券"
        )
        sanitized = sanitize_description_text(raw_desc)
        self.assertIn('💌灵犀带你省，好运节节高！', sanitized)
        self.assertIn('点我打开👉🏻中国移动APP', sanitized)
        self.assertNotIn('<a', sanitized)
        self.assertNotIn('javascript:', sanitized)
        self.assertNotIn('evil()', sanitized)

        envelope = {
            'version': 1,
            'code': 0,
            'message': 'ok',
            'updated_at': '2026-11-17T09:30:00+08:00',
            'data': {
                'title': '灵犀带你省',
                'content': '#甘蔗节节高',
                'run_at': '2026-11-17T10:00:00+08:00',
                'description': raw_desc,
                'repeat_count': 3,
                'interval': 1,
                'items': [
                    {
                        'id': '20261117-1000',
                        'title': '10点场',
                        'content': '#甘蔗节节高',
                        'run_at': '2026-11-17T10:00:00+08:00',
                        'description': raw_desc,
                    },
                ],
            },
        }
        src = validate_api_source({'url': 'https://api.example.com/feed', 'response_type': 'standard'})
        feed = parse_feed_response(json.dumps(envelope).encode(), src, purpose='feed')
        self.assertEqual(len(feed['items']), 1)
        self.assertEqual(feed['items'][0]['content'], '#甘蔗节节高')
        self.assertEqual(feed['items'][0]['run_at'], '2026-11-17T10:00:00+08:00')
        self.assertNotIn('<a', feed['items'][0]['description'])

        content = parse_feed_response(json.dumps(envelope).encode(), src, purpose='content')
        self.assertEqual(content['text'], '#甘蔗节节高')
        schedule = parse_feed_response(json.dumps(envelope).encode(), src, purpose='schedule')
        self.assertEqual(schedule['run_at'], '2026-11-17T10:00:00+08:00')

        # Empty activity response is valid for feed
        empty_env = {'version': 1, 'code': 0, 'message': '今日暂无活动', 'data': {'items': []}}
        empty_feed = parse_feed_response(json.dumps(empty_env).encode(), src, purpose='feed')
        self.assertEqual(empty_feed['items'], [])
        self.assertEqual(empty_feed['message'], '今日暂无活动')

        # Business error code rejected
        err_env = {'version': 1, 'code': 5001, 'message': '活动已下线', 'data': {'content': 'bad'}}
        with self.assertRaisesRegex(TaskError, '5001'):
            parse_feed_response(json.dumps(err_env).encode(), src, purpose='content')


class FetchCoordinatorSecurityAndSingleflightTests(unittest.TestCase):
    def test_ssrf_blocks_private_loopback_metadata_and_mapped_ipv6(self):
        src = validate_api_source({'url': 'https://api.example.com/feed'})
        for bad_ips in (
            ['127.0.0.1'],
            ['10.0.0.1'],
            ['172.16.0.1'],
            ['192.168.1.5'],
            ['169.254.169.254'],
            ['100.64.0.1'],
            ['::1'],
            ['::ffff:127.0.0.1'],
            ['fe80::1%eth0'],
            ['224.0.0.1'],
            ['223.5.5.5', '10.0.0.2'],
        ):
            calls = []
            coord = ContentFetchCoordinator(session_factory=lambda: _FakeSession([], calls))
            with self.subTest(bad_ips=bad_ips), patch(
                'features.lingxi.content_source.socket.getaddrinfo',
                return_value=[_addrinfo(ip) for ip in bad_ips],
            ):
                with self.assertRaises(TaskError):
                    coord.resolve_content(src, use_cache=False)
            self.assertEqual(calls, [])

    def test_rejects_redirects_oversize_body_and_never_retries_or_sends_cookies(self):
        src = validate_api_source({'url': 'https://api.example.com/feed'})
        calls = []

        # 1. 302 redirect rejected immediately
        resp_302 = _FakeResponse(302, [b''], {'Location': 'https://evil.example/x'})
        coord = ContentFetchCoordinator(session_factory=lambda: _FakeSession([resp_302], calls))
        with patch('features.lingxi.content_source.socket.getaddrinfo', return_value=[_addrinfo('223.5.5.5')]):
            with self.assertRaisesRegex(TaskError, '302'):
                coord.resolve_content(src, use_cache=False)
        self.assertEqual(len(calls), 1)
        self.assertIs(calls[0][2]['allow_redirects'], False)
        self.assertNotIn('Cookie', calls[0][2]['headers'])
        self.assertNotIn('authtoken', calls[0][2]['headers'])
        self.assertTrue(resp_302.closed)

        # 2. Oversize response (> 128 KB) rejected
        calls.clear()
        big_resp = _FakeResponse(200, [b'a' * (MAX_RESPONSE_BYTES + 1)])
        coord = ContentFetchCoordinator(session_factory=lambda: _FakeSession([big_resp], calls))
        with patch('features.lingxi.content_source.socket.getaddrinfo', return_value=[_addrinfo('223.5.5.5')]):
            with self.assertRaisesRegex(TaskError, '128 KB'):
                coord.resolve_content(src, use_cache=False)
        self.assertTrue(big_resp.closed)

        # 3. Network failure never auto-retries
        calls.clear()
        coord = ContentFetchCoordinator(session_factory=lambda: _FakeSession([RequestException('timeout')], calls))
        with patch('features.lingxi.content_source.socket.getaddrinfo', return_value=[_addrinfo('223.5.5.5')]):
            with self.assertRaises(TaskError):
                coord.resolve_content(src, use_cache=False)
        self.assertEqual(len(calls), 1)

    def test_singleflight_and_ttl_cache_coalesce_ten_concurrent_accounts(self):
        src = validate_api_source({'url': 'https://api.example.com/feed', 'response_type': 'standard'})
        calls = []
        gate = threading.Event()
        payload = json.dumps({'code': 0, 'data': {'content': '#甘蔗节节高', 'run_at': '2026-11-17T10:00:00+08:00'}}).encode()

        def slow_resp(_m, _u, _kw):
            gate.wait(2)
            return _FakeResponse(200, [payload])

        coord = ContentFetchCoordinator(session_factory=lambda: _FakeSession([slow_resp, _FakeResponse(200, [payload])], calls))
        results = []
        errors = []

        def worker():
            try:
                results.append(coord.resolve_content(src, use_cache=True))
            except Exception as exc:
                errors.append(exc)

        with patch('features.lingxi.content_source.socket.getaddrinfo', return_value=[_addrinfo('223.5.5.5')]):
            threads = [threading.Thread(target=worker) for _ in range(10)]
            for t in threads:
                t.start()
            time.sleep(0.05)
            gate.set()
            for t in threads:
                t.join(timeout=3)

            self.assertEqual(errors, [])
            self.assertEqual(len(results), 10)
            self.assertEqual(len(calls), 1)
            self.assertTrue(all(r['text'] == '#甘蔗节节高' for r in results))
            self.assertEqual(sum(1 for r in results if not r['cache_hit']), 1)

            # Same URL schedule resolution reuses the 3s request cache (still 1 HTTP call!)
            sched = coord.resolve_schedule(src, use_cache=True)
            self.assertEqual(sched['run_at'], '2026-11-17T10:00:00+08:00')
            self.assertTrue(sched['cache_hit'])
            self.assertEqual(len(calls), 1)

            # use_cache=False bypasses cache for live test preview
            fresh = coord.resolve_content(src, use_cache=False)
            self.assertFalse(fresh['cache_hit'])
            self.assertEqual(len(calls), 2)


if __name__ == '__main__':
    unittest.main()
