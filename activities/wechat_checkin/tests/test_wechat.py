from copy import deepcopy
from datetime import datetime
from pathlib import Path
import sqlite3
import tempfile
import time
from unittest import TestCase, main
from unittest.mock import Mock, patch

from flask import Flask
from workspace.accounts.credentials import CredentialCache
from workspace.accounts.storage import DatabaseLoginStorage
from activities.checkin_common.client import WebCheckinError, _identity, SCOPE as WEB_SCOPE
from activities.checkin_common.scheduler import WebCheckinScheduler
from activities.wechat_checkin.plugin import SCOPE, WechatLoginManager, _phone_id, client_for, register
from recharge.cmcc import SHANGHAI

SNAPSHOT = {'id':'a','phone':'13800000001','cookie':'APP-ONLY'}
ACCOUNT = {'id':'a','phone_masked':'138****0001','name':'测试','status':'active'}
OBSERVATION = {'today_signed':True,'sign_date':'2026-11-01','cycle_complete':False,
    'marked_times':1,'total_times':3,'channel':'wechat','prizes':[{'name':'0.5元话费券','status':'UNUSED'}]}


class WechatTests(TestCase):
    def test_exact_channel_required_even_for_same_number(self):
        for channel in ('app','dlwmh','wxmini'):
            with self.subTest(channel=channel), self.assertRaises(WebCheckinError):
                _identity({'mobile':SNAPSHOT['phone'],'channel':channel},SNAPSHOT,'wechat')
        self.assertEqual(_identity({'mobile':SNAPSHOT['phone'],'channel':'wechat'},SNAPSHOT,'wechat')['channel'],'wechat')
        with self.assertRaises(WebCheckinError):
            _identity({'mobile':SNAPSHOT['phone'],'channel':'wechat'},SNAPSHOT)

    def test_missing_wechat_session_does_not_use_app_or_web_session(self):
        cache = CredentialCache()
        for scope in ('qwhdmark:1021122301',WEB_SCOPE):
            cache.connect(scope,SNAPSHOT,Mock(cookies=Mock(jar=[])),lambda:{'channel':'other'})
        api = client_for(lambda:SNAPSHOT,cache)
        with patch.object(api,'_post') as post, self.assertRaises(WebCheckinError) as error:
            api.status()
        self.assertEqual(error.exception.code,'ACTIVITY_LOGIN_REQUIRED')
        post.assert_not_called()
        self.assertEqual(len(cache.entries),3)  # A missing lookup, not an authentication request.

    def test_known_signin_import_seeds_only_wechat_state_without_duplicate_query(self):
        class Storage:
            def __init__(self): self.values = {}
            def load_activity_data(self,key): return self.values.get(key)
            def save_activity_data(self,key,value): self.values[key] = deepcopy(value)
        storage, executor = Storage(), Mock()
        scheduler = WebCheckinScheduler(lambda _id:SNAPSHOT,lambda:[ACCOUNT],storage=storage,
            platform_id='wechat-checkin',executor=executor,now=lambda:datetime(2026,11,1,17,tzinfo=SHANGHAI))
        scheduler.logged_in('a',observation=OBSERVATION)
        scheduler.tick()
        executor.submit.assert_not_called()
        self.assertEqual(set(storage.values),{'wechat-checkin'})
        self.assertTrue(scheduler.status()['accounts'][0]['today_signed'])

    def test_old_persisted_auth_guidance_uses_current_sms_login_without_queries(self):
        scheduler = WebCheckinScheduler(lambda _id:SNAPSHOT,lambda:[ACCOUNT],executor=Mock(),
            platform_id='wechat-checkin',now=lambda:datetime(2026,11,1,18,tzinfo=SHANGHAI))
        scheduler.data['attempts'] = {'a':{'2026-11-01':{'state':'login_required',
            'code':'ACTIVITY_LOGIN_REQUIRED','message':'微信活动会话未授权或已失效，请在微信打开活动后同步授权。'}}}
        value = scheduler.status()['accounts'][0]
        self.assertIn('短信登录',value['message'])
        self.assertNotIn('同步授权',value['message'])
        self.assertTrue(value['activity_login_required'])
        scheduler.executor.submit.assert_not_called()


class WechatPluginTests(TestCase):
    def setUp(self):
        self.app = Flask('wechat-tests')
        self.app.config['TESTING'] = True
        self.controller = register(self.app,lambda _id:SNAPSHOT,lambda:[ACCOUNT],None)
        self.addCleanup(self.controller.stop)
        self.client = self.app.test_client()
        self.controller.login = Mock()
        self.controller.login.sms.return_value = {'message':'已发送','retry_after':60}
        self.controller.login.login.return_value = {'message':'已登录'}

    def test_polling_never_sends_sms_or_performs_login(self):
        self.assertEqual(self.client.get('/api/checkin-wechat/status').status_code,200)
        self.controller.login.sms.assert_not_called()
        self.controller.login.login.assert_not_called()
        self.assertEqual(self.client.post('/api/checkin-wechat/authorize',json={'id':'a'}).status_code,404)

    def test_explicit_sms_login_notifies_daily_work_only_after_login(self):
        expected_id = _phone_id(SNAPSHOT['phone'])
        with patch.object(self.controller.scheduler,'logged_in') as notify:
            response = self.client.post('/api/checkin-wechat/sms',json={'id':'a'})
            self.assertEqual(response.status_code,200)
            notify.assert_not_called()
            response = self.client.post('/api/checkin-wechat/login',json={'id':'a','code':'123456'})
            self.assertEqual(response.status_code,200)
            notify.assert_called_once_with(expected_id)
        self.controller.login.sms.assert_called_once_with(expected_id)
        self.controller.login.login.assert_called_once_with(expected_id,'123456')
        self.assertFalse(self.controller.auth_busy)

    def test_mismatch_does_not_notify_login_or_leave_busy(self):
        self.controller.login.login.side_effect = WebCheckinError('渠道不一致','CHANNEL_MISMATCH',409)
        with patch.object(self.controller.scheduler,'logged_in') as notify:
            response = self.client.post('/api/checkin-wechat/login',json={'id':'a','code':'123456'})
        self.assertEqual(response.status_code,409)
        notify.assert_not_called()
        self.assertFalse(self.controller.auth_busy)

    def test_wechat_page_uses_sms_and_owns_its_resources(self):
        response = self.client.get('/checkin/wechat')
        self.assertEqual(response.status_code,200)
        html = response.get_data(as_text=True)
        self.assertIn('data-checkin-channel="wechat"',html)
        self.assertIn('微信渠道短信登录',html)
        self.assertNotIn('同步微信授权',html)
        self.assertIn('/activities/wechat-checkin/static/web-checkin.js',html)
        with self.client.get('/activities/wechat-checkin/static/web-checkin.js') as resource:
            self.assertEqual(resource.status_code,200)

    def test_deleted_channel_blocks_authorization_and_clears_only_its_scope(self):
        self.controller.cache = Mock()
        self.controller.deleted = True
        self.controller.stop()
        self.controller.cache.forget.assert_called_once_with(scope=SCOPE)
        self.assertEqual(self.client.post('/api/checkin-wechat/sms',json={'id':'a'}).status_code,410)

    def test_compat_shared_id_maps_to_wx_id_with_real_logged_in_and_survives_shared_logout(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        storage = DatabaseLoginStorage(Path(temp.name) / 'accounts.sqlite3')
        self.addCleanup(storage.close)
        shared_pool = {'shared-1': {'id': 'shared-1', 'phone': '13800001234', 'name': '共享主号', 'status': 'active'}}

        def shared_credentials(login_id, *, allow_cached=False):
            entry = shared_pool.get(login_id)
            if entry is None:
                return None
            if not allow_cached and entry['status'] != 'active':
                return None
            return {'id': entry['id'], 'phone': entry['phone']}

        def shared_accounts():
            return [{'id': e['id'], 'name': e['name'], 'phone_masked': '138****1234', 'status': e['status']}
                    for e in shared_pool.values()]

        app = Flask('wechat-compat-test')
        app.config['TESTING'] = True
        controller = register(app, shared_credentials, shared_accounts, storage)
        self.addCleanup(controller.stop)
        controller.scheduler.executor = Mock()

        def fake_login(wx_id, code):
            cred = controller._credentials(wx_id)
            self.assertIsNotNone(cred)
            self.assertEqual(cred['id'], wx_id)
            controller.cache.connect(
                SCOPE,
                cred,
                Mock(headers={}, cookies=Mock(jar=[])),
                lambda: {'channel': 'wechat'},
            )
            return {'message': '微信登录成功'}

        controller.login = Mock()
        controller.login.sms.return_value = {'message': '已发送', 'retry_after': 60}
        controller.login.login.side_effect = fake_login
        client = app.test_client()

        wx_id = _phone_id('13800001234')
        self.assertEqual(client.post('/api/checkin-wechat/sms', json={'id': 'shared-1'}).status_code, 200)
        # Real controller.scheduler.logged_in(wx_id) runs here — must succeed with zero 404.
        self.assertEqual(client.post('/api/checkin-wechat/login', json={'id': 'shared-1', 'code': '654321'}).status_code, 200)
        self.assertIn(wx_id, controller.phones)
        self.assertIsNone(controller._credentials('shared-1'))
        self.assertIsNone(storage.load_credentials(SCOPE, 'shared-1'))
        self.assertIsNotNone(storage.load_credentials(SCOPE, wx_id))

        # Shared logout clears shared cache & removes shared account: WeChat session must stay intact.
        shared_pool.pop('shared-1')
        controller.forget('shared-1')
        controller.cache.forget('shared-1')
        self.assertIsNotNone(controller.cache.load(SCOPE, {'id': wx_id, 'phone': '13800001234'}))
        self.assertIsNotNone(storage.load_credentials(SCOPE, wx_id))
        status = client.get('/api/checkin-wechat/status').json
        self.assertEqual(len(status['accounts']), 1)
        self.assertEqual(status['accounts'][0]['id'], wx_id)
        self.assertFalse(status['accounts'][0]['activity_login_required'])

    def test_login_required_shared_account_deduplicates_and_adds_via_shared_id(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        storage = DatabaseLoginStorage(Path(temp.name) / 'accounts.sqlite3')
        self.addCleanup(storage.close)
        shared_pool = {
            'expired-1': {'id': 'expired-1', 'phone': '13900008888', 'name': '需重登主号', 'status': 'login_required'},
            'expired-2': {'id': 'expired-2', 'phone': '13900009999', 'name': '另一需重登主号', 'status': 'login_required'},
        }

        def shared_credentials(login_id, *, allow_cached=False):
            entry = shared_pool.get(login_id)
            if entry is None or (not allow_cached and entry['status'] != 'active'):
                return None
            return {'id': entry['id'], 'phone': entry['phone'], 'primary_status': entry['status']}

        def shared_accounts():
            return [{'id': e['id'], 'name': e['name'], 'phone_masked': e['phone'][:3] + '****' + e['phone'][-4:], 'status': e['status']}
                    for e in shared_pool.values()]

        app = Flask('wechat-login-required-ref')
        app.config['TESTING'] = True
        controller = register(app, shared_credentials, shared_accounts, storage)
        self.addCleanup(controller.stop)
        client = app.test_client()

        # Before adding: both login_required shared accounts appear as references.
        refs_before = [r['id'] for r in controller.shared_references()]
        self.assertEqual(refs_before, ['expired-1', 'expired-2'])

        # Adding via shared_id works even when shared account status == 'login_required'.
        resp = client.post('/api/checkin-wechat/accounts', json={'shared_id': 'expired-1'})
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json['id'], _phone_id('13900008888'))
        self.assertEqual(resp.json['label'], '需重登主号')

        # expired-1 is now deduplicated from shared_references(); expired-2 remains.
        self.assertEqual([r['id'] for r in controller.shared_references()], ['expired-2'])

        # Adding expired-2 manually by phone also deduplicates it from shared_references().
        resp2 = client.post('/api/checkin-wechat/accounts', json={'phone': '13900009999'})
        self.assertEqual(resp2.status_code, 200)
        self.assertEqual(controller.shared_references(), [])


if __name__ == '__main__':
    main()
