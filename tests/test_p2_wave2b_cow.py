"""Regression tests for R-L06: Copy-on-Write across all 7 persistence locations."""
from __future__ import annotations

from copy import deepcopy
from datetime import datetime, timedelta, timezone
from pathlib import Path
import tempfile
from threading import RLock
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
from urllib.error import URLError

from activities.wechat_checkin.plugin import Controller as WechatController, _phone_id
from features.coupons.notices import CouponNotices, SCOPE as NOTICES_SCOPE
from features.mobile_rights import MobileRightsManager
from features.net_age.service import (
    AVAILABILITY_SCOPE,
    DEVICE_COOKIES_SCOPE,
    NetAge,
    SURPRISE_DRAWS_SCOPE,
)
from recharge.checkin import ContinuousCheckin
from recharge.cmcc import SHANGHAI
from workspace.access_security import AccessSecurity
from workspace.accounts.credentials import CredentialCache
from workspace.accounts.storage import DatabaseLoginStorage, LoginStorageError
from workspace.update_checker import UpdateChecker


class CopyOnWriteTests(unittest.TestCase):
    def _new_storage(self) -> DatabaseLoginStorage:
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        storage = DatabaseLoginStorage(Path(temp.name) / 'accounts.sqlite3')
        self.addCleanup(storage.close)
        return storage

    def test_1_wechat_checkin_phones_copy_on_write(self):
        storage = self._new_storage()
        controller = WechatController(lambda _id: None, lambda: [], storage)
        self.addCleanup(controller.stop)

        added = controller.add_account(phone='13800001111')
        existing_id = added['id']
        snapshot_before = deepcopy(controller.phones)

        with patch.object(storage, 'save_activity_data', side_effect=LoginStorageError('disk full')):
            # Adding a new phone fails without dirtying self.phones.
            with self.assertRaises(LoginStorageError):
                controller.add_account(phone='13800002222', label='新号')
            self.assertEqual(controller.phones, snapshot_before)
            self.assertNotIn(_phone_id('13800002222'), controller.phones)

            # Updating an existing phone's label fails without dirtying self.phones.
            with self.assertRaises(LoginStorageError):
                controller.add_account(phone='13800001111', label='脏备注')
            self.assertEqual(controller.phones, snapshot_before)

            # Removing an existing phone fails without dirtying self.phones.
            with self.assertRaises(LoginStorageError):
                controller.remove_account(existing_id)
            self.assertEqual(controller.phones, snapshot_before)

    def test_2_recharge_checkin_data_copy_on_write(self):
        storage = self._new_storage()
        now = datetime(2026, 11, 6, 12, tzinfo=SHANGHAI)
        logins = [{'id': 'a', 'status': 'active', 'credential_revision': 1}]
        account = SimpleNamespace(id='act-a', pool_login_id='a', client=SimpleNamespace(operation_lock=RLock()))
        daily = ContinuousCheckin(lambda: logins, lambda _login: account, storage=storage, now=lambda: now)
        self.addCleanup(daily.shutdown)

        daily._update('a', state='ready', message='ok')
        snapshot_before = deepcopy(daily.data)

        with patch.object(storage, 'save_activity_data', side_effect=LoginStorageError('disk full')):
            with self.assertRaises(LoginStorageError):
                daily.configure({'enabled': False, 'time': '09:30'})
            self.assertEqual(daily.data, snapshot_before)

            with self.assertRaises(LoginStorageError):
                daily._update('a', state='failed', message='dirty')
            self.assertEqual(daily.data, snapshot_before)

            with self.assertRaises(LoginStorageError):
                daily.forget('a')
            self.assertEqual(daily.data, snapshot_before)

            logins.clear()
            with self.assertRaises(LoginStorageError):
                daily.snapshots()
            self.assertEqual(daily.data, snapshot_before)

            daily.next_scan = None
            with self.assertRaises(LoginStorageError):
                daily.tick()
            self.assertEqual(daily.data, snapshot_before)

    def test_3_coupon_notices_data_copy_on_write(self):
        storage = self._new_storage()
        clock = [datetime(2031, 4, 15, 8, tzinfo=timezone(timedelta(hours=8))).timestamp()]
        cache = CredentialCache(storage, now=lambda: clock[0])
        snapshot = {'id': 'u1', 'phone': '13800000000', 'profile': {'provinceCode': '851'}}
        cache.entries[(NOTICES_SCOPE, 'u1')] = {
            'phone': snapshot['phone'], 'cookies': [], 'headers': {}, 'data': {},
            'expires_at': None, 'created_at': clock[0], 'generation': 'g1',
        }
        notices = CouponNotices(lambda: [snapshot], cache, storage, now=lambda: clock[0])

        # Case A: Brand-new province — failed save must leave self.data completely empty.
        before_empty = deepcopy(notices.data)
        outcome = {'notices': [{'id': '1', 'title': 't', 'content': 'c', 'start_at': None, 'end_at': None, 'published_at': None}],
                   'checked_at': clock[0], 'error': '', 'next_check_at': clock[0] + 300}
        with patch.object(notices, '_fetch_province', return_value=outcome):
            with patch.object(storage, 'save_activity_data', side_effect=LoginStorageError('disk full')):
                with self.assertRaises(LoginStorageError):
                    notices.get()
            self.assertEqual(notices.data, before_empty)

            # Persist valid baseline once.
            notices.get()

        # Case B: Updating existing province — failed save must keep exact prior province data.
        before_existing = deepcopy(notices.data)
        clock[0] += 400
        next_outcome = {'notices': [], 'checked_at': clock[0], 'error': '', 'next_check_at': clock[0] + 300}
        with patch.object(notices, '_fetch_province', return_value=next_outcome):
            with patch.object(storage, 'save_activity_data', side_effect=LoginStorageError('disk full')):
                with self.assertRaises(LoginStorageError):
                    notices.get()
            self.assertEqual(notices.data, before_existing)

    def test_4_mobile_rights_data_copy_on_write(self):
        storage = self._new_storage()
        snap = {'id': 'u1', 'phone': '13800000000', 'cookie': 'JSESSIONID=x', 'profile': {}}
        manager = MobileRightsManager(
            lambda: [{'id': 'u1', 'status': 'active'}],
            lambda login_id: snap if login_id == 'u1' else None,
            storage=storage,
        )
        manager.track_many('u1', ['已关注权益'])
        manager._before_claim('u1', 'ord-existing')
        snapshot_before = deepcopy(manager.data)

        with patch.object(storage, 'save_activity_data', side_effect=LoginStorageError('disk full')):
            with self.assertRaises(LoginStorageError):
                manager._before_claim('u1', 'ord-new')
            self.assertEqual(manager.data, snapshot_before)

            with self.assertRaises(LoginStorageError):
                manager._finish_claim('u1', 'ord-existing', {'status': 'success'})
            self.assertEqual(manager.data, snapshot_before)

            with self.assertRaises(LoginStorageError):
                manager._finish_claim('u1', 'ord-existing', None)
            self.assertEqual(manager.data, snapshot_before)

            with self.assertRaises(LoginStorageError):
                manager.track_many('u1', ['新权益'])
            self.assertEqual(manager.data, snapshot_before)

            with patch.object(manager, 'perform', return_value={'items': [], 'complete': True}):
                with self.assertRaises(LoginStorageError):
                    manager.track('u1', '已关注权益', False)
            self.assertEqual(manager.data, snapshot_before)

            with self.assertRaises(LoginStorageError):
                manager.forget('u1')
            self.assertEqual(manager.data, snapshot_before)

    def test_5_net_age_service_state_copy_on_write(self):
        storage = self._new_storage()
        now = datetime(2026, 11, 27, 10, tzinfo=SHANGHAI)
        service = NetAge(lambda _id: None, lambda: [], None, storage, None, now=lambda: now)

        service.save_device_cookies('u1', [{'name': 'k', 'value': 'v1'}])
        service.mark('u1', 'flow', {'choice': 'monthly', 'period': '2026-11'})
        service._save_availability('u1', {'month': '2026-11', 'groups': ['member'], 'checked_at': now.isoformat()})
        service._save_surprise_draw('u1', {'remaining': 1, 'outcomes': []})

        cookies_before = deepcopy(service.device_cookies)
        subs_before = deepcopy(service.submissions)
        avail_before = deepcopy(service.availability)
        draws_before = deepcopy(service.surprise_draws)

        with patch.object(storage, 'save_activity_data', side_effect=LoginStorageError('disk full')):
            with self.assertRaises(LoginStorageError):
                service.save_device_cookies('u1', [{'name': 'k', 'value': 'v2'}])
            self.assertEqual(service.device_cookies, cookies_before)

            with self.assertRaises(LoginStorageError):
                service.mark('u1', 'member', {'choice': 'iqiyi', 'period': '2026-11'})
            self.assertEqual(service.submissions, subs_before)

            with self.assertRaises(LoginStorageError):
                service._save_availability('u1', {'month': '2026-11', 'groups': [], 'checked_at': now.isoformat()})
            self.assertEqual(service.availability, avail_before)

            with self.assertRaises(LoginStorageError):
                service._save_surprise_draw('u1', {'remaining': 0, 'outcomes': [{'id': 'x'}]})
            self.assertEqual(service.surprise_draws, draws_before)

            with self.assertRaises(LoginStorageError):
                service.forget('u1')
            self.assertEqual(service.submissions, subs_before)
            self.assertEqual(service.availability, avail_before)
            self.assertEqual(service.device_cookies, cookies_before)
            self.assertEqual(service.surprise_draws, draws_before)

        # Verify persisted DB contents match in-memory state after failures.
        self.assertEqual(storage.load_activity_data(DEVICE_COOKIES_SCOPE), cookies_before)
        self.assertEqual(storage.load_activity_data('net-age-submissions'), subs_before)
        self.assertEqual(storage.load_activity_data(AVAILABILITY_SCOPE), avail_before)
        self.assertEqual(storage.load_activity_data(SURPRISE_DRAWS_SCOPE), draws_before)

    def test_6_access_security_data_copy_on_write(self):
        storage = self._new_storage()
        clock = [1000.0]
        security = AccessSecurity(storage, now=lambda: clock[0])
        old_token = security.set_password('initial-pass-123', '')
        # Trigger 1 failure first so login() also has failures > 0 to clear.
        with self.assertRaises(Exception):
            security.login('wrong-password')
        clock[0] += 10  # cooldown elapsed
        snapshot_before = deepcopy(security.data)

        with patch.object(storage, 'save_access_security', side_effect=LoginStorageError('disk full')):
            # Wrong password fails to persist cooldown -> in-memory failures/next_attempt_at unchanged.
            with self.assertRaises(LoginStorageError):
                security.login('another-wrong-password')
            self.assertEqual(security.data, snapshot_before)

            # Successful login fails to persist reset -> in-memory failures/next_attempt_at unchanged.
            with self.assertRaises(LoginStorageError):
                security.login('initial-pass-123')
            self.assertEqual(security.data, snapshot_before)

            # Password rotation fails to persist -> password_hash/revision unchanged, old cookie stays valid!
            with self.assertRaises(LoginStorageError):
                security.set_password('new-pass-456789', 'initial-pass-123')
            self.assertEqual(security.data, snapshot_before)
            self.assertTrue(security.authenticated(old_token))

    def test_7_update_checker_data_copy_on_write(self):
        storage = self._new_storage()
        clock = [1000.0]
        release_payload = {
            'tag_name': 'v2.0.0', 'name': '版本 2.0.0', 'body': '更新说明',
            'published_at': '2026-11-27T00:00:00Z', 'draft': False, 'prerelease': False,
            'assets': [],
        }
        fetcher = Mock(return_value=(release_payload, 'etag-new'))
        checker = UpdateChecker(storage, current_version='1.0.0', fetcher=fetcher, now=lambda: clock[0])
        snapshot_before = deepcopy(checker.data)

        # Case A: request_check() save failure leaves self.data unchanged and self.checking False.
        with patch.object(storage, 'save_update_check', side_effect=LoginStorageError('disk full')):
            with self.assertRaises(LoginStorageError):
                checker.request_check(force=True)
        self.assertEqual(checker.data, snapshot_before)
        self.assertFalse(checker.checking)
        fetcher.assert_not_called()

        # Case B: _check() success path save failure leaves self.data 100% unchanged.
        checker.checking = True
        with patch.object(storage, 'save_update_check', side_effect=LoginStorageError('disk full')):
            checker._check()
        self.assertEqual(checker.data, snapshot_before)
        self.assertFalse(checker.checking)

        # Case C: _check() network-error path save failure leaves self.data 100% unchanged.
        fetcher.side_effect = URLError('offline')
        checker.checking = True
        with patch.object(storage, 'save_update_check', side_effect=LoginStorageError('disk full')):
            checker._check()
        self.assertEqual(checker.data, snapshot_before)
        self.assertFalse(checker.checking)


if __name__ == '__main__':
    unittest.main()
