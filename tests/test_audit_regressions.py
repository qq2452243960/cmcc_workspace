"""Targeted regression tests covering fixes from fix/PROJECT_AUDIT_REPORT.md."""
from contextlib import contextmanager
from datetime import datetime
import io
from pathlib import Path
import tempfile
from threading import RLock
from types import SimpleNamespace
import unittest
from unittest.mock import Mock
import zipfile

from activity_packages import PlatformError, _extract
from features.checkin.scheduler import CheckinScheduler
from features.coupons.cashier_h5 import CouponCashierError, CouponCashierH5
from features.monthly_coupon.client import MonthlyCouponClient
from recharge.cmcc import SHANGHAI
from workspace_test_support import create_app


class AuditRegressionTests(unittest.TestCase):
    def test_s02_package_upload_requires_same_origin_header(self):
        app = create_app(enable_recharge=False)
        app.testing = True
        client = app.test_client()
        response = client.post(
            '/api/platforms/packages',
            data=b'PK\x05\x06' + b'\x00' * 18,
            content_type='application/zip',
        )
        self.assertEqual(response.status_code, 403)
        self.assertIn('请求来源', response.json['error'])

    def test_s05_rejects_lzma_zip(self):
        with tempfile.TemporaryDirectory() as tmp:
            buf = io.BytesIO()
            with zipfile.ZipFile(buf, 'w', compression=zipfile.ZIP_LZMA) as archive:
                archive.writestr('demo/manifest.json', '{}')
            with self.assertRaises(PlatformError):
                _extract(buf.getvalue(), Path(tmp))

    def test_b02_cashier_http_200_return_code_401_raises_session_expired(self):
        class FakeResponse:
            status_code = 200
            def json(self):
                return {'returnCode': '401', 'returnMsg': 'token expired'}
        http = Mock()
        http.cookies = {'JSESSIONID': 'sess'}
        http.post.return_value = FakeResponse()
        flow = SimpleNamespace(
            client=http,
            xk='xk',
            bearer='Bearer test',
            snapshot={'cookie': 'JSESSIONID=x'},
            current=lambda: None,
        )
        with self.assertRaises(CouponCashierError) as raised:
            CouponCashierH5._request(flow, '/dummy', {})
        self.assertEqual(raised.exception.code, 'CASHIER_SESSION_EXPIRED')
        self.assertEqual(raised.exception.status, 401)

    def test_b08_monthly_coupon_code_902_records_cleared_action(self):
        @contextmanager
        def fake_session(_provider, _entry):
            yield SimpleNamespace(headers={}, cookies={}), {'phone': '13900001111'}
        client = MonthlyCouponClient(
            lambda: {'phone': '13900001111', 'cookie': 'JSESSIONID=x'},
            session_provider=fake_session,
        )
        inspect_state = {
            'date': '2026-11-27', 'month': '2026-11',
            'direct_state': 'available', 'bonus_state': 'claimed',
            'punch_days': 3, 'punched_today': True,
            'tasks': [{'id': 'bill', 'done': True}, {'id': 'signin', 'done': True}, {'id': 'age', 'done': True}],
            'direct_message': '', 'bonus_message': '',
            'direct_prize': '', 'bonus_prize': '',
            'direct_receipt': None, 'bonus_receipt': None,
            'task_url': '', 'task_state': 'completed',
        }
        stocks = {'direct': 5, 'bonus': 0}
        client._inspect = Mock(return_value=(dict(inspect_state), dict(stocks)))
        client._get = Mock(return_value=({'code': 902, 'msg': '奖品已领完'}, {}))
        client.execute(before_submit=lambda _a, _p: True)
        self.assertIn(('direct', '2026-11'), client.cleared_actions)

    def test_b09_checkin_unsigned_refresh_clears_uncertain_marker(self):
        now = datetime(2026, 11, 27, 10, 0, tzinfo=SHANGHAI)
        today = '20261127'
        fake_client = Mock()
        fake_client.inspect.return_value = {
            'date': today, 'today_state': 'unsigned', 'month_days': 5,
            'message': '今日尚未签到', 'tasks': [], 'flash_products': [],
        }
        scheduler = CheckinScheduler(
            lambda _id: {'phone': '13900001111', 'cookie': 'JSESSIONID=x', 'status': 'active'},
            lambda: [{'id': 'acc-1', 'name': '测试', 'phone_masked': '139****1111', 'status': 'active'}],
            client_factory=lambda _prov: fake_client,
            now=lambda: now,
        )
        scheduler.data['daily'][f'acc-1:signin:{today}'] = {
            'date': today, 'state': 'uncertain', 'submitted': True, 'uncertain': True,
        }
        lock = scheduler.account_locks.setdefault('acc-1', RLock())
        scheduler._refresh('acc-1', lock, explicit=True)
        record = scheduler.data['daily'][f'acc-1:signin:{today}']
        self.assertFalse(record['uncertain'])
        self.assertFalse(record['submitted'])

    def test_c01_wechat_checkin_is_independent_of_shared_account_pool(self):
        app = create_app(enable_recharge=False)
        app.testing = True
        client = app.test_client()
        store = app.extensions['unified_logins']
        shared = store.remember('13900002222', 'JSESSIONID=shared-cookie', {}, 'tok', '共享号')
        add_resp = client.post('/api/checkin-wechat/accounts', json={'phone': '13800009999', 'label': '独立微信号'})
        self.assertEqual(add_resp.status_code, 200)
        wx_id = add_resp.json['id']
        self.assertTrue(wx_id.startswith('wx-'))
        # Shared logout must NOT touch WeChat standalone accounts
        logout_resp = client.post('/api/logins/logout', json={'id': shared.id})
        self.assertEqual(logout_resp.status_code, 200)
        status = client.get('/api/checkin-wechat/status').json
        self.assertTrue(any(acc['id'] == wx_id for acc in status['accounts']))


if __name__ == '__main__':
    unittest.main()
