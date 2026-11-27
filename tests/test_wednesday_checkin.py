from copy import deepcopy
from datetime import datetime,timedelta
from pathlib import Path
import tempfile
from threading import Event, RLock
from types import SimpleNamespace
import unittest
from unittest.mock import Mock,patch
from urllib.parse import parse_qs, urlsplit

from app import create_app as create_workspace_app
from activities.checkin_common.scheduler import WebCheckinScheduler
from activities.daily_gold.scheduler import DailyGoldScheduler, DEFAULT_SETTINGS as DAILY_GOLD_SETTINGS
from activities.seven_day.plugin import Storage as SevenDayStorage
from activities.seven_day.scheduler import SevenDayScheduler, DEFAULT_SETTINGS as SEVEN_DAY_SETTINGS
from features.checkin.beans import CheckinBeans
from features.checkin.scheduler import CheckinScheduler
from features.star_day.scheduler import StarDayScheduler
from recharge.accounts import AccountManager
from recharge.app import create_app as create_recharge_app
from recharge.checkin import ContinuousCheckin, INVITE_COMMAND_PATH, invitation_command, sign_state
from recharge.cmcc import ActivityError,ActivityClient,SHANGHAI
from recharge.scheduler import ClaimScheduler
from workspace.accounts.pool import UnifiedLogins, accounts_load_error
from workspace.accounts.storage import DatabaseLoginStorage
import workspace.clients.android_runtime as android_runtime

NOW=datetime(2026,11,6,12,tzinfo=SHANGHAI)
TASKS=[{'order':n,'taskId':{1:'llym',3:'yqyh',5:'czhf'}.get(n,f'ljdk{n}'),'title':f'第{n}天任务'} for n in (7,6,1,5,4,2,3)]
def progress(n=0,today=False,rd=4,**extra):
    return {'code':'0','data':{'taskList':deepcopy(TASKS),'signTimes':n,'isTodaySign':str(int(today)),
             'rdStatus':rd,'isBroken':'0','isEndMonth':'0','prizeInfo':{'name':'充值折扣券','shortName':'8折'},**extra}}

class Store:
    def __init__(self):self.data=None
    def load_activity_data(self,key):return deepcopy(self.data)
    def save_activity_data(self,key,value):self.data=deepcopy(value)

class WednesdayCheckinTests(unittest.TestCase):
    def setUp(self):
        self.now=NOW;self.logins=[{'id':'a','status':'active','credential_revision':1}]
        self.client=SimpleNamespace(mode='app',operation_lock=RLock(),read=Mock(return_value=progress()),
            call=Mock(return_value={'code':'0'}),http=Mock(),credential_cache=None,check_result=ActivityClient.check_result)
        self.client.http.get.return_value=SimpleNamespace(status_code=200)
        self.account=SimpleNamespace(id='activity-a',pool_login_id='a',client=self.client)
        self.storage=Store();self.shutdown=Mock();self.shutdown.wait.return_value=False
        self.daily=ContinuousCheckin(lambda:self.logins,lambda login:self.account,storage=self.storage,now=lambda:self.now,shutdown=self.shutdown)
        self.daily.pool.shutdown();self.daily.pool=Mock()

    def test_shuffled_tasks_use_order_and_special_days_never_submit_fake_completion(self):
        for n,task_id in ((2,'yqyh'),(4,'czhf')):
            self.client.read.return_value=progress(n)
            result=self.daily.run('a',submit=True)
            self.assertEqual(result['action'],'manual');self.assertEqual(result['task_id'],task_id)
        self.client.call.assert_not_called();self.client.http.get.assert_not_called()

    def test_invite_uses_the_current_accounts_device_and_official_poster_target(self):
        self.client.read.return_value = progress(2)
        self.client.const_id = 'test-device'
        self.client.ensure_browser = Mock()
        self.client.call.return_value = {'code':'0','data':'issued+code/='}
        with patch('recharge.checkin.invitation_command', return_value='官方示例口令') as generate:
            invitation = self.daily.run('a', invite=True)
        self.client.read.assert_called_once_with('querySignActInfo')
        self.client.call.assert_called_once_with('getInviteCode', {'constId':'test-device'})
        self.client.ensure_browser.assert_not_called()
        link = urlsplit(invitation['invite_url'])
        self.assertEqual(link.hostname, 'h.app.coc.10086.cn')
        target = urlsplit(parse_qs(link.query)['targetUrl'][0])
        self.assertEqual(target.hostname, 'wx.10086.cn')
        self.assertEqual(target.path, '/hlwyxhdhub/act-wedrecharge/1024101716')
        self.assertEqual(parse_qs(target.query), {'shareCodes':['issued+code/=']})
        generate.assert_called_once_with(self.client, target.geturl())
        self.assertEqual(invitation['invite_command'], '官方示例口令')
        self.assertNotIn('issued+code', str(self.storage.data))
        self.assertEqual(self.storage.data['records']['a']['progress']['status'], '待邀请')

    def test_invite_command_uses_the_same_app_account_and_exact_share_target(self):
        image = 'https://qwhdcdn.cmcc-cs.cn/example.png'
        snapshot = {'phone':'13800000000','cookie':'fixture','app_context':{}}
        self.client.app_material = {'phone':snapshot['phone']}
        self.client._app_credential_snapshot = Mock(return_value=snapshot)
        self.client.read.return_value = {'code':'0','data':{'homeImg':{'klImg':image}}}
        target = 'https://wx.10086.cn/hlwyxhdhub/act-wedrecharge/1024101716?shareCodes=fixture'
        with patch('recharge.checkin.AppLoginSession.from_credentials') as session:
            session.return_value.call.return_value = (200, {'retCode':'000000','rspBody':{'commandInfo':'官方示例口令'}}, {})
            self.assertEqual(invitation_command(self.client, target), '官方示例口令')
        session.assert_called_once_with(snapshot)
        path, payload = session.return_value.call.call_args.args
        self.assertEqual(path, INVITE_COMMAND_PATH)
        self.assertEqual(payload['urlAddress'], target)
        self.assertEqual(payload['imageUrl'], image)
        self.assertEqual(payload['cellNum'], payload['shareNum'])
        self.assertEqual(payload['cellNum'], snapshot['phone'])

    def test_invite_stops_when_official_progress_has_already_moved_on(self):
        self.client.read.return_value = progress(3, today=True)
        with self.assertRaises(ActivityError) as error:
            self.daily.run('a', invite=True)
        self.assertEqual(error.exception.code, 'SIGN_INVITE_NOT_AVAILABLE')
        self.client.call.assert_not_called()
        self.assertTrue(self.storage.data['records']['a']['progress']['today_signed'])

    def test_invite_refreshes_const_id_and_retries_once_on_device_rejection(self):
        self.client.read.return_value = progress(2)
        self.client.const_id = 'stale-device-id'
        self.client._const_id_refreshed = False
        invalidated = []

        def invalidate():
            invalidated.append(self.client.const_id)
            self.client.const_id = ''

        def refresh_browser(*, force=False):
            self.assertTrue(force)
            self.client.const_id = 'fresh-device-id'

        self.client._invalidate_const_id = Mock(side_effect=invalidate)
        self.client.ensure_browser = Mock(side_effect=refresh_browser)
        self.client.call.side_effect = [
            {'code': '160019', 'msg': '设备校验失败'},
            {'code': '0', 'data': 'refreshed-share-code'},
        ]
        with patch('recharge.checkin.invitation_command', return_value='新口令'):
            invitation = self.daily.run('a', invite=True)
        self.assertEqual(invalidated, ['stale-device-id'])
        self.client.ensure_browser.assert_called_once_with(force=True)
        self.assertEqual(
            [c.args for c in self.client.call.call_args_list],
            [('getInviteCode', {'constId': 'stale-device-id'}), ('getInviteCode', {'constId': 'fresh-device-id'})],
        )
        self.assertIn('refreshed-share-code', invitation['invite_url'])
        self.assertEqual(invitation['invite_command'], '新口令')
        self.assertFalse(self.client._const_id_refreshed)

        # Persistent rejection is bounded to one refresh & one retry.
        self.client.call.reset_mock()
        self.client.ensure_browser.reset_mock()
        self.client.call.side_effect = [
            {'code': '160019', 'msg': '设备校验失败'},
            {'code': '160019', 'msg': '设备校验失败'},
        ]
        with self.assertRaises(ActivityError) as err:
            self.daily.run('a', invite=True)
        self.assertEqual(err.exception.code, '160019')
        self.assertEqual(self.client.call.call_count, 2)
        self.client.ensure_browser.assert_called_once_with(force=True)

        # Network timeout never refreshes or retries getInviteCode.
        self.client._const_id_refreshed = False
        self.client.call.reset_mock()
        self.client.ensure_browser.reset_mock()
        self.client.call.side_effect = ActivityError('网络超时', 'UPSTREAM_NETWORK', 502)
        with self.assertRaises(ActivityError) as err2:
            self.daily.run('a', invite=True)
        self.assertEqual(err2.exception.code, 'UPSTREAM_NETWORK')
        self.client.call.assert_called_once()
        self.client.ensure_browser.assert_not_called()

    def test_first_day_browses_and_waits_then_submits_only_its_task(self):
        self.client.read.side_effect=[progress(),progress(1,True)]
        result=self.daily.run('a',submit=True)
        self.assertTrue(result['today_signed']);self.client.http.get.assert_called_once()
        self.shutdown.wait.assert_called_once_with(5)
        self.client.call.assert_called_once_with('signFinishTask',{'taskId':'llym'})

    def test_normal_day_and_seventh_day_claim_are_distinct_confirmed_requests(self):
        self.client.read.side_effect=[progress(6),progress(7,True,2),progress(7,True,3)]
        self.assertTrue(self.daily.run('a',submit=True)['received'])
        self.assertEqual([call.args for call in self.client.call.call_args_list],[('signFinishTask',{'taskId':'ljdk7'}),('receiveSign',{})])
        self.assertIsNone(self.storage.data['records']['a']['pending'])

    def test_already_done_month_end_and_unknown_tasks_do_not_write(self):
        for value in (progress(2,True),progress(7,True,3),progress(0,isEndMonth='1'),progress(0,taskList=[{'order':1,'taskId':'new-paid-task'}])):
            self.client.read.return_value=value;self.daily.run('a',submit=True)
        self.client.call.assert_not_called()

    def test_uncertain_sign_is_only_queried_after_restart_then_resolved_by_official_state(self):
        self.client.read.return_value=progress(1)
        self.client.call.side_effect=ActivityError('网络中断','UPSTREAM_NETWORK',502)
        self.daily.run('a',submit=True)
        rebuilt=ContinuousCheckin(lambda:self.logins,lambda login:self.account,storage=self.storage,now=lambda:self.now)
        self.addCleanup(rebuilt.pool.shutdown)
        rebuilt.run('a',submit=True);self.client.call.assert_called_once()
        self.client.read.return_value=progress(2,True)
        self.assertTrue(rebuilt.run('a')['today_signed']);self.assertIsNone(self.storage.data['records']['a']['pending'])

    def test_read_only_query_does_not_defer_unfinished_auto_task_until_tomorrow(self):
        self.daily.run('a');self.client.call.assert_not_called()
        self.daily.tick();self.daily.pool.submit.assert_called_once()

    def test_completed_or_manual_progress_is_not_polled_again_but_next_day_resumes(self):
        for value in (progress(2,True),progress(2),progress(7,True,3)):
            self.client.read.return_value=value;self.daily.run('a');self.daily.next_scan=None;self.daily.tick()
        self.daily.pool.submit.assert_not_called()
        self.now+=timedelta(days=1);self.daily.tick();self.daily.pool.submit.assert_not_called()
        self.now=self.now.replace(month=12,day=1);self.daily.tick();self.daily.pool.submit.assert_called_once()

    def test_broken_streak_uses_day_one_not_the_previous_cycle_day(self):
        state=sign_state(progress(5,isBroken='1')['data'],NOW)
        self.assertEqual(state['day'],1);self.assertEqual(state['task_id'],'llym')

    def test_transient_failures_stop_at_five_with_five_minute_spacing(self):
        self.client.read.side_effect=ActivityError('服务暂不可用','UPSTREAM_HTTP',502)
        for _ in range(5):
            self.daily.run('a',submit=True)
            self.daily.next_scan=None;self.daily.tick();self.daily.pool.submit.assert_not_called()
            self.now+=timedelta(minutes=5)
        self.daily.next_scan=None;self.daily.tick();self.daily.pool.submit.assert_not_called()
        self.now+=timedelta(days=1);self.daily.tick();self.daily.pool.submit.assert_called_once()

    def test_failed_query_has_its_own_time_and_a_successful_read_clears_the_failure(self):
        self.client.read.side_effect = ActivityError('官方活动登录响应格式无效', 'APP_SSO_FORMAT', 502)
        with self.assertRaises(ActivityError):
            self.daily.run('a')
        failed = self.daily.snapshots()['records']['a']
        self.assertEqual(failed['attempted_at'], self.now.isoformat())
        self.assertEqual(failed['attempts'], 1)
        self.assertNotIn('progress', failed)

        self.now += timedelta(minutes=1)
        self.client.read.side_effect = None
        self.client.read.return_value = progress(1, True)
        self.daily.run('a')
        recovered = self.daily.snapshots()['records']['a']
        self.assertEqual((recovered['state'], recovered['error_code'], recovered['attempts']), ('ready', None, 0))
        self.assertTrue(recovered['progress']['today_signed'])
        self.client.call.assert_not_called()

    def test_ineligible_and_rate_limit_are_daily_blocks_not_changed_by_cookie_revision(self):
        for error in (ActivityError('不符合活动资格','NOT_ELIGIBLE'),ActivityError('请求频繁','-800')):
            self.client.read.side_effect=error;self.daily.run('a',submit=True)
            self.now+=timedelta(hours=1);self.logins[0]['credential_revision']+=1
            self.daily.next_scan=None;self.daily.tick()
        self.daily.pool.submit.assert_not_called()

    def test_newly_restored_login_rechecks_today_and_removed_accounts_are_deleted(self):
        self.client.read.side_effect=ActivityError('需要登录','APP_LOGIN_REQUIRED',401)
        self.daily.run('a',submit=True);self.logins[0]['credential_revision']=2
        self.daily.tick();self.daily.pool.submit.assert_called_once()
        self.logins=[];self.daily.snapshots();self.assertEqual(self.storage.data['records'],{})

    def test_settings_weekly_priority_and_feature_disable_do_not_submit(self):
        self.daily.configure({'enabled':True,'time':'13:00'});self.daily.tick();self.daily.pool.submit.assert_not_called()
        self.daily.configure({'enabled':True,'time':'08:00'});self.daily.weekly_busy=lambda _:True;self.daily.tick();self.daily.pool.submit.assert_not_called()
        self.daily.weekly_busy=lambda _:False;self.daily.next_scan=None
        with patch('recharge.checkin.feature_running',return_value=False):self.daily.tick()
        self.daily.pool.submit.assert_not_called()
        with self.assertRaises(ActivityError):self.daily.configure({'enabled':True,'time':'26:00'})

    def test_write_endpoints_cannot_use_read_recovery(self):
        for endpoint in ('signFinishTask','receiveSign','getInviteCode'):
            with self.assertRaises(ActivityError):ActivityClient.read(self.client,endpoint)


class ShutdownAndLoadErrorRegressionTests(unittest.TestCase):
    def test_continuous_checkin_shutdown_method_is_not_shadowed_by_event(self):
        stop_event = Event()
        client = SimpleNamespace(
            mode='app', operation_lock=RLock(), read=Mock(return_value=progress()),
            call=Mock(return_value={'code': '0'}), http=Mock(), credential_cache=None,
            check_result=ActivityClient.check_result,
        )
        client.http.get.return_value = SimpleNamespace(status_code=200)
        account = SimpleNamespace(id='activity-a', pool_login_id='a', client=client)
        daily = ContinuousCheckin(
            lambda: [{'id': 'a', 'status': 'active', 'credential_revision': 1}],
            lambda login: account,
            now=lambda: NOW,
            shutdown=stop_event,
        )
        self.assertTrue(callable(daily.shutdown))
        stop_event.set()
        stopped = daily.run('a', submit=True)
        self.assertEqual(stopped['code'], 'SIGN_STOPPED')
        daily.shutdown()
        self.assertTrue(daily.pool._shutdown)

    def test_claim_scheduler_stop_shuts_down_continuous_checkin_cleanly(self):
        manager = AccountManager(storage=None)
        scheduler = ClaimScheduler(manager, now=lambda: NOW)
        recharge_app = create_recharge_app(
            manager=manager,
            scheduler=scheduler,
            app_accounts_provider=lambda: [],
        )
        self.assertIs(recharge_app.extensions['continuous_checkin'], scheduler.daily)
        scheduler.stop()
        self.assertTrue(scheduler.shutdown_event.is_set())
        self.assertTrue(scheduler.daily.pool._shutdown)

    def test_star_day_scheduler_shutdown_closes_cached_and_pending_sessions(self):
        scheduler = StarDayScheduler(lambda _: {}, lambda: [], now=lambda: NOW)
        broken_cached = Mock()
        broken_cached.close.side_effect = RuntimeError('close failed')
        healthy_cached = Mock()
        broken_pending = Mock()
        broken_pending.close.side_effect = RuntimeError('sms close failed')
        healthy_pending = Mock()
        scheduler.sessions.clients['a'] = ({'phone': '13800000001'}, broken_cached)
        scheduler.sessions.clients['b'] = ({'phone': '13800000002'}, healthy_cached)
        scheduler.sms.pending['a'] = {'client': broken_pending, 'phone': '13800000001', 'sent_at': 0, 'sent': True}
        scheduler.sms.pending['b'] = {'client': healthy_pending, 'phone': '13800000002', 'sent_at': 0, 'sent': True}
        with self.assertLogs('features.star_day', level='ERROR'):
            scheduler.shutdown()
        broken_cached.close.assert_called_once()
        healthy_cached.close.assert_called_once()
        broken_pending.close.assert_called_once()
        healthy_pending.close.assert_called_once()
        self.assertEqual(scheduler.sessions.clients, {})
        self.assertEqual(scheduler.sms.pending, {})
        self.assertTrue(scheduler.executor._shutdown)

    def test_checkin_scheduler_shutdown_closes_checkin_beans(self):
        scheduler = CheckinScheduler(lambda _: {}, lambda: [], now=lambda: NOW)
        beans = CheckinBeans(scheduler, storage=None)
        scheduler.beans = beans
        scheduler.shutdown()
        self.assertTrue(scheduler.executor._shutdown)
        self.assertTrue(beans.executor._shutdown)

    def test_create_app_full_shutdown_and_android_runtime_isolated_teardown(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            app = create_workspace_app(
                enable_recharge=True,
                database_path=root / 'accounts.sqlite3',
                recharge_data_dir=root / 'recharge',
            )
            unified = app.extensions['unified_logins']
            unified.load_error = '模拟主库损坏'
            recharge_scheduler = app.extensions['recharge_app'].extensions['scheduler']
            self.assertEqual(accounts_load_error(recharge_scheduler.shared_accounts), '模拟主库损坏')
            self.assertEqual(accounts_load_error(recharge_scheduler.daily.accounts), '模拟主库损坏')
            for platform_id in ('daily-gold', 'seven-day'):
                entry = app.extensions['platform_manager'].platforms.get(platform_id)
                if entry and entry.get('controller') is not None:
                    self.assertEqual(accounts_load_error(entry['controller'].scheduler.accounts), '模拟主库损坏')
            unified.load_error = ''

            app.extensions['update_checker'].shutdown()
            app.extensions['session_maintenance'].stop()
            app.extensions['lingxi_scheduler'].shutdown()
            app.extensions['checkin_scheduler'].shutdown()
            app.extensions['monthly_coupon_scheduler'].shutdown()
            app.extensions['star_day_scheduler'].shutdown()
            app.extensions['net_age_surprise_scheduler'].shutdown()
            app.extensions['platform_manager'].shutdown()
            recharge_scheduler.stop()
            self.assertTrue(app.extensions['checkin_beans'].executor._shutdown)
            self.assertTrue(recharge_scheduler.daily.pool._shutdown)

        failing_scheduler = Mock()
        failing_scheduler.shutdown.side_effect = RuntimeError('boom')
        ok_scheduler = Mock()
        session_maintenance = Mock()
        recharge_stop = Mock()
        fake_server = Mock()
        fake_app = SimpleNamespace(extensions={
            'session_maintenance': session_maintenance,
            'lingxi_scheduler': failing_scheduler,
            'checkin_scheduler': ok_scheduler,
            'monthly_coupon_scheduler': ok_scheduler,
            'star_day_scheduler': ok_scheduler,
            'net_age_surprise_scheduler': ok_scheduler,
            'platform_manager': ok_scheduler,
            'update_checker': ok_scheduler,
            'recharge_app': SimpleNamespace(extensions={'scheduler': recharge_stop}),
        })
        with patch.object(android_runtime, '_app', fake_app), patch.object(android_runtime, '_server', fake_server):
            with self.assertLogs('workspace.clients.android_runtime', level='ERROR'):
                android_runtime.stop()
        session_maintenance.stop.assert_called_once()
        failing_scheduler.shutdown.assert_called_once()
        self.assertEqual(ok_scheduler.shutdown.call_count, 6)
        recharge_stop.stop.assert_called_once()
        fake_server.close.assert_called_once()

    def test_accounts_load_error_helper_and_all_schedulers_preserve_data(self):
        self.assertEqual(accounts_load_error(None), '')
        self.assertEqual(accounts_load_error(lambda: []), '')
        self.assertEqual(accounts_load_error(SimpleNamespace(load_error='broken')), 'broken')

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            db = DatabaseLoginStorage(root / 'accounts.sqlite3')
            unified = UnifiedLogins()
            unified.load_error = '加密账号内容无效，已保留原文件。'
            self.assertEqual(accounts_load_error(unified.public), unified.load_error)

            class View:
                @property
                def load_error(self):
                    return unified.load_error

                def __call__(self):
                    return unified.public()

            accounts_view = View()
            self.assertEqual(accounts_load_error(accounts_view), unified.load_error)
            login_id = 'a' * 32

            # 1. StarDayScheduler (__init__ + tick)
            star_data = {
                'settings': {'signin_enabled': True, 'signin_time': '00:01', 'session_prepare_time': '09:30'},
                'accounts': {login_id: {'observation': {'date': '20261106', 'today_state': 'signed'}, 'history': [], 'last_run_at': None, 'message': 'ok', 'attempt_revision': 1}},
                'actions': {f'{login_id}:benefit:202611': {'submitted': True, 'confirmed': True, 'time': NOW.isoformat()}},
                'jobs': {'job1': {
                    'id': 'job1', 'product_id': 'p1', 'phase': 1, 'product_name': '权益',
                    'at': datetime(2026, 11, 7, 10, 0, tzinfo=SHANGHAI).isoformat(),
                    'enabled': True, 'state': 'waiting', 'immediate': False, 'daily': True,
                    'round_date': None, 'login_ids': [login_id],
                    'burst_count': 1, 'burst_interval': 0, 'burst_workers': 1, 'offsets_ms': [0],
                    'results': {login_id: {'state': 'ready', 'message': 'ok'}},
                }},
            }
            db.save_star_day_data(star_data)
            star = StarDayScheduler(lambda _: {}, accounts_view, storage=db, now=lambda: NOW)
            self.addCleanup(star.shutdown)
            star.tick()
            star.tick()
            self.assertIn(login_id, star.data['accounts'])
            self.assertIn(f'{login_id}:benefit:202611', star.data['actions'])
            self.assertIn('job1', star.data['jobs'])
            self.assertEqual(star.data['jobs']['job1']['login_ids'], [login_id])
            self.assertIn('job1', db.load_star_day_data()['jobs'])

            # 2. DailyGoldScheduler (__init__ + tick)
            daily_gold_data = {
                'settings': dict(DAILY_GOLD_SETTINGS),
                'campaign': {'start_at': '2026-11-01T00:00:00+08:00', 'end_at': '2026-12-31T23:59:59+08:00', 'title': '天天转金喜'},
                'observations': {login_id: {'date': '2026-11-06', 'signed': True}},
                'attempts': {login_id: {'2026-11-06': {'state': 'signed', 'count': 1}}},
                'records': {login_id: [{'at': NOW.isoformat(), 'state': 'signed', 'message': 'ok'}]},
                'config_check_after': None,
            }
            db.save_activity_data('daily-gold', daily_gold_data)
            gold_cfg = Mock()
            gold = DailyGoldScheduler(lambda _: {}, accounts_view, storage=db, config_loader=gold_cfg, now=lambda: NOW)
            self.addCleanup(gold.shutdown)
            gold.tick()
            gold_cfg.assert_not_called()
            self.assertIn(login_id, gold.data['observations'])
            self.assertIn(login_id, gold.data['attempts'])
            self.assertIn(login_id, gold.data['records'])
            self.assertIn(login_id, db.load_activity_data('daily-gold')['records'])

            # 3. SevenDayScheduler (tick)
            seven_storage = SevenDayStorage(db)
            seven_data = {
                'settings': dict(SEVEN_DAY_SETTINGS),
                'campaign': {'start_at': '2026-11-01T00:00:00+08:00', 'end_at': '2026-12-31T23:59:59+08:00', 'title': '七日打卡'},
                'observations': {login_id: {'date': '2026-11-06', 'checked_today': True, 'chances': 0}},
                'records': {login_id: {'2026-11-06': {'signin': {'confirmed': True, 'message': 'ok'}}}},
                'attempts': {login_id: {'2026-11-06': {'state': 'success', 'failed_attempts': 0}}},
            }
            seven_storage.save_seven_day_data(seven_data)
            seven_cfg = Mock()
            seven = SevenDayScheduler(lambda _: {}, accounts_view, storage=seven_storage, config_loader=seven_cfg, now=lambda: NOW)
            self.addCleanup(seven.shutdown)
            seven.tick()
            seven_cfg.assert_not_called()
            self.assertIn(login_id, seven.data['observations'])
            self.assertIn(login_id, seven.data['records'])
            self.assertIn(login_id, seven.data['attempts'])

            # 4. ClaimScheduler (_sync_automatic + tick)
            manager = AccountManager(storage=root / 'accounts.json', database=db)
            acct = manager.get()
            acct.pool_login_id = login_id
            manager.save()
            claim_sched = ClaimScheduler(manager, storage=root / 'schedules.json', now=lambda: NOW)
            claim_sched.jobs[acct.id] = {
                'account_id': acct.id, 'managed': True, 'enabled': True, 'state': 'waiting',
                'run_at': NOW.isoformat(), 'next_run_at': NOW.isoformat(),
                'weekly': True, 'immediate': False, 'interval_min': 0.2, 'interval_max': 1.0, 'max_attempts': 20,
                'attempts': 0, 'submissions': 0, 'history': [], 'result': None, 'message': 'waiting',
            }
            claim_sched._save()
            claim_sched.configure_automatic(accounts_view, lambda item: acct)
            claim_sched.sync_automatic()
            claim_sched.tick()
            self.assertIn(acct.id, claim_sched.jobs)
            self.assertEqual(claim_sched.jobs[acct.id]['state'], 'waiting')

            # 5. ContinuousCheckin (snapshots + tick)
            db.save_activity_data('wed-checkin', {'settings': {'enabled': True, 'time': '00:01'}, 'records': {login_id: {'state': 'ready'}}})
            wed = ContinuousCheckin(accounts_view, lambda item: acct, storage=db, now=lambda: NOW)
            self.addCleanup(wed.shutdown)
            snap = wed.snapshots()
            wed.tick()
            self.assertIn(login_id, snap['records'])
            self.assertIn(login_id, db.load_activity_data('wed-checkin')['records'])

            # 6. CheckinScheduler (__init__ + tick with bound method unified.public)
            checkin_data = {
                'tasks': {'t1': {'id': 't1', 'login_id': login_id, 'kind': 'signin', 'enabled': True, 'state': 'waiting', 'clock': '08:00', 'product_id': '', 'next_run_at': NOW.isoformat(), 'last_run_at': None, 'message': 'ok', 'history': []}},
                'observations': {login_id: {'date': '20261106', 'today_state': 'signed'}},
                'daily': {f'{login_id}:signin:20261106': {'time': NOW.isoformat(), 'state': 'signed', 'submitted': True, 'message': 'ok'}},
                'settings': {'burst_workers': 4},
            }
            db.save_checkin_data(checkin_data)
            checkin = CheckinScheduler(lambda _: {}, unified.public, storage=db, now=lambda: NOW)
            self.addCleanup(checkin.shutdown)
            checkin.tick()
            self.assertIn('t1', checkin.data['tasks'])
            self.assertIn(login_id, checkin.data['observations'])
            self.assertIn(f'{login_id}:signin:20261106', checkin.data['daily'])

            # 7. WebCheckinScheduler (__init__ + tick with bound method unified.public)
            web_data = {
                'settings': {'enabled': True, 'time': '08:00'},
                'observations': {login_id: {'today_signed': True, 'sign_date': '2026-11-06'}},
                'records': {login_id: [{'kind': 'signin', 'state': 'signed', 'message': 'ok', 'at': NOW.isoformat()}]},
                'attempts': {login_id: {'2026-11-06': {'state': 'signed', 'submitted': True}}},
            }
            db.save_activity_data('web-checkin', web_data)
            web = WebCheckinScheduler(lambda _: {}, unified.public, storage=db, now=lambda: NOW)
            self.addCleanup(web.shutdown)
            web.tick()
            self.assertIn(login_id, web.data['observations'])
            self.assertIn(login_id, web.data['records'])
            self.assertIn(login_id, web.data['attempts'])

if __name__=='__main__':unittest.main()
