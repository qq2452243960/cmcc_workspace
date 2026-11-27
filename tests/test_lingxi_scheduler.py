from datetime import datetime,timedelta
from contextlib import closing
import json
import sqlite3
from pathlib import Path
import tempfile
import threading
import time
import unittest
from unittest.mock import Mock,patch

from cryptography.fernet import Fernet

from workspace_test_support import create_app
from features.lingxi.client import LingxiError
from features.lingxi.scheduler import LingxiScheduler,TaskError,SHANGHAI,validate_plan
from workspace.accounts.storage import DatabaseLoginStorage,LoginStorageError


class SchedulerTests(unittest.TestCase):
    def setUp(self):
        self.prepare=Mock()
        self.info=lambda key:{'name':'模拟账号','phone_masked':'199****0001','status':'active'} if key=='a'*32 else None
        self.scheduler=LingxiScheduler(self.prepare,self.sender,self.info)
        self.addCleanup(self.scheduler.shutdown)

    def sender(self,login_id,content,on_sent):
        on_sent();yield {'type':'delta','text':'模拟回复'};yield {'type':'done'}

    def plan(self,**changes):
        return {'login_ids':['a'*32],'content':'unit-test message',
                'run_at':(datetime.now(SHANGHAI)+timedelta(seconds=.15)).isoformat(),
                'repeat_count':1,'interval':.2,**changes}

    def finish(self,scheduler=None,timeout=5):
        scheduler=scheduler or self.scheduler
        deadline=time.monotonic()+timeout
        while scheduler.workers and time.monotonic()<deadline:time.sleep(.01)
        self.assertFalse(scheduler.workers,'task should finish')

    def test_validation_defaults_and_beijing_timezone(self):
        now=datetime(2026,10,29,tzinfo=SHANGHAI)
        value=validate_plan({'content':' hello ','run_at':'2026-11-04T08:00:00'},now)
        self.assertEqual(value['repeat_count'],3);self.assertEqual(value['interval'],1)
        self.assertEqual(value['run_at'],'2026-11-04T08:00:00+08:00')
        for change in [{'repeat_count':True},{'repeat_count':0},{'repeat_count':21},
                       {'interval':float('nan')},{'interval':False},{'interval':.1},
                       {'weekly':'yes'},{'run_at':'2026-01-01'},{'content':' '}]:
            with self.subTest(change=change),self.assertRaises(TaskError):
                validate_plan({'content':'hello','run_at':'2026-11-04T08:00:00',**change},now)

    def test_three_sends_one_second_apart_do_not_wait_for_replies(self):
        times=[];all_started=threading.Event()
        def send(login_id,content,on_sent):
            on_sent();times.append(time.monotonic())
            if len(times)==3:all_started.set()
            yield {'type':'delta','text':'partial'}
            if not all_started.wait(3):raise TaskError('overlapping requests were blocked')
            yield {'type':'done'}
        self.scheduler.send=send
        task_id=self.scheduler.save(self.plan(repeat_count=3,interval=1))[0]
        start=time.monotonic();self.scheduler.tick();self.scheduler.tick();self.finish()
        self.assertEqual(len(times),3)
        self.assertGreaterEqual(times[0]-start,.10)
        for left,right in zip(times,times[1:]):self.assertAlmostEqual(right-left,1,delta=.25)
        job=self.scheduler.snapshots(task_id)[0]
        self.assertEqual(job['state'],'completed');self.assertEqual(job['sent_count'],3)
        self.assertEqual(job['success_count'],3);self.prepare.assert_called_once()

    def test_stop_cancels_unsent_requests_but_keeps_inflight_reply(self):
        sent=threading.Event();release=threading.Event();calls=[]
        def send(login_id,content,on_sent):
            on_sent();calls.append(content);sent.set();release.wait(2)
            yield {'type':'delta','text':'finished reply'};yield {'type':'done'}
        self.scheduler.send=send
        task_id=self.scheduler.save(self.plan(repeat_count=3))[0];self.scheduler.tick()
        self.assertTrue(sent.wait(1));self.scheduler.stop(task_id);release.set();self.finish()
        job=self.scheduler.snapshots(task_id)[0]
        self.assertEqual(len(calls),1);self.assertEqual(job['state'],'cancelled')
        self.assertEqual(job['attempts'][0]['text'],'finished reply')
        self.assertTrue(all(a['status']=='cancelled' for a in job['attempts'][1:]))

    def test_missed_job_is_not_replayed(self):
        task_id=self.scheduler.save(self.plan())[0]
        self.scheduler.now=lambda:datetime.now(SHANGHAI)+timedelta(minutes=1)
        self.scheduler.send=Mock();self.scheduler.tick()
        self.assertEqual(self.scheduler.jobs[task_id]['state'],'missed');self.scheduler.send.assert_not_called()

    def test_weekly_task_moves_to_next_week_after_run(self):
        task_id=self.scheduler.save(self.plan(weekly=True))[0]
        first=self.scheduler.jobs[task_id]['next_run_at'];self.scheduler.tick();self.finish()
        job=self.scheduler.jobs[task_id]
        self.assertTrue(job['enabled']);self.assertEqual(job['state'],'waiting')
        self.assertEqual(datetime.fromisoformat(job['next_run_at'])-datetime.fromisoformat(first),timedelta(days=7))

    def test_preparation_failure_does_not_send_or_automatically_retry(self):
        self.prepare.side_effect=TaskError('账号需验证')
        self.scheduler.send=Mock();task_id=self.scheduler.save(self.plan())[0]
        self.scheduler.tick();self.finish();self.scheduler.tick()
        self.scheduler.send.assert_not_called();self.assertFalse(self.scheduler.jobs[task_id]['enabled'])

    def test_partial_reply_and_failure_are_saved_without_replay(self):
        def send(login_id,content,on_sent):
            on_sent();yield {'type':'delta','text':'kept'};raise TaskError('network interrupted')
        self.scheduler.send=send;task_id=self.scheduler.save(self.plan())[0]
        self.scheduler.tick();self.finish();job=self.scheduler.snapshots(task_id)[0]
        self.assertEqual(job['attempts'][0]['text'],'kept');self.assertEqual(job['state'],'failed')
        self.assertEqual(job['sent_count'],1)

    def test_clear_and_cards_are_preserved(self):
        def send(login_id,content,on_sent):
            on_sent();yield {'type':'delta','text':'old'};yield {'type':'clear'}
            yield {'type':'delta','text':'new'};yield {'type':'card','content':{'title':'result'}};yield {'type':'done'}
        self.scheduler.send=send;task_id=self.scheduler.save(self.plan())[0]
        self.scheduler.tick();self.finish();attempt=self.scheduler.snapshots(task_id)[0]['attempts'][0]
        self.assertEqual(attempt['text'],'new');self.assertEqual(json.loads(attempt['cards'][0]),{'title':'result'})
        self.assertNotIn('text',self.scheduler.snapshots()[0]['attempts'][0])

    def test_edit_and_delete_do_not_create_extra_jobs(self):
        task_id=self.scheduler.save(self.plan())[0]
        self.scheduler.save(self.plan(id=task_id,content='updated'))
        self.assertEqual(len(self.scheduler.jobs),1);self.assertEqual(self.scheduler.jobs[task_id]['content'],'updated')
        self.scheduler.delete(task_id);self.assertFalse(self.scheduler.jobs)

    def test_batch_delete_preserves_unselected_tasks_and_deduplicates_ids(self):
        one,two,keep=[self.scheduler.save(self.plan(content=content))[0] for content in ['one','two','keep']]
        self.scheduler.jobs[one].update(state='completed',enabled=False)
        self.scheduler.jobs[two].update(state='partial',enabled=False)
        deleted=self.scheduler.delete_batch({'ids':[one,two,one]})
        self.assertEqual(deleted,[one,two]);self.assertEqual(list(self.scheduler.jobs),[keep])

    def test_batch_delete_validates_all_jobs_before_removing_any(self):
        one=self.scheduler.save(self.plan())[0];two=self.scheduler.save(self.plan())[0]
        for state in ['preparing','running','queued','receiving','stopping']:
            self.scheduler.jobs[two]['state']=state
            with self.assertRaises(TaskError) as error:self.scheduler.delete_batch({'ids':[one,two]})
            self.assertEqual(error.exception.status,409);self.assertEqual(len(self.scheduler.jobs),2)
        self.scheduler.jobs[two]['state']='waiting';self.scheduler.workers[two]=Mock()
        with self.assertRaises(TaskError):self.scheduler.delete_batch({'ids':[one,two]})
        self.scheduler.workers.clear()
        with self.assertRaises(TaskError) as error:self.scheduler.delete_batch({'ids':[one,'missing']})
        self.assertEqual(error.exception.status,404);self.assertEqual(len(self.scheduler.jobs),2)

    def test_batch_stop_leaves_completed_records_unchanged_and_checks_all_ids(self):
        one=self.scheduler.save(self.plan())[0];done=self.scheduler.save(self.plan())[0]
        self.scheduler.jobs[done].update(state='completed',enabled=False,message='reply kept')
        with self.assertRaises(TaskError):self.scheduler.stop_batch({'ids':[one,'missing']})
        self.assertTrue(self.scheduler.jobs[one]['enabled'])
        self.assertEqual(self.scheduler.stop_batch({'ids':[one,done,one]}),[one])
        self.assertEqual(self.scheduler.jobs[one]['state'],'cancelled')
        self.assertEqual(self.scheduler.jobs[done]['state'],'completed')
        self.assertEqual(self.scheduler.jobs[done]['message'],'reply kept')

    def test_batch_stop_keeps_inflight_replies_and_blocks_delete_until_finished(self):
        started=[];ready=threading.Event();release=threading.Event()
        self.addCleanup(release.set)
        def send(login_id,content,on_sent):
            on_sent();started.append(content)
            if len(started)==2:ready.set()
            release.wait(3);yield {'type':'delta','text':'kept reply'};yield {'type':'done'}
        self.scheduler.send=send
        ids=[self.scheduler.save(self.plan(content=text,repeat_count=3,interval=1))[0] for text in ['one','two']]
        self.scheduler.tick();self.assertTrue(ready.wait(2))
        self.assertEqual(self.scheduler.stop_batch({'ids':ids}),ids)
        self.assertTrue(all(self.scheduler.jobs[key]['state']=='stopping' for key in ids))
        with self.assertRaises(TaskError):self.scheduler.delete_batch({'ids':ids})
        release.set();self.finish()
        self.assertEqual(len(started),2)
        self.assertTrue(all(self.scheduler.jobs[key]['attempts'][0]['text']=='kept reply' for key in ids))
        self.scheduler.delete_batch({'ids':ids});self.assertFalse(self.scheduler.jobs)

    def test_batch_stop_and_delete_reject_invalid_ids_at_entry(self):
        for method in [self.scheduler.stop_batch,self.scheduler.delete_batch]:
            for payload in [None,[],{}, {'ids':[]},{'ids':'one'},{'ids':['']},{'ids':[1]}]:
                with self.subTest(method=method.__name__,payload=payload),self.assertRaises(TaskError):method(payload)

    def test_duplicate_accounts_are_deduplicated_and_invalid_accounts_rejected(self):
        ids=self.scheduler.save(self.plan(login_ids=['a'*32,'a'*32]));self.assertEqual(len(ids),1)
        with self.assertRaises(TaskError):self.scheduler.save(self.plan(login_ids=['missing']))

    def test_twelve_accounts_can_be_saved_together_without_starting_workers(self):
        ids=[format(i,'032x') for i in range(1,13)]
        self.scheduler.account_info=lambda key:{'name':'test','status':'active'} if key in ids else None
        self.scheduler.send=Mock()
        tasks=self.scheduler.save(self.plan(login_ids=ids,repeat_count=3,interval=2))
        self.assertEqual(len(tasks),12)
        self.assertEqual({self.scheduler.jobs[key]['login_id'] for key in tasks},set(ids))
        self.assertTrue(all(self.scheduler.jobs[key]['repeat_count']==3 and self.scheduler.jobs[key]['interval']==2 for key in tasks))
        self.assertFalse(self.scheduler.workers);self.scheduler.send.assert_not_called()

    def test_batch_adjust_changes_only_selected_fields_and_preserves_records(self):
        one=self.scheduler.save(self.plan(content='first',repeat_count=3,interval=2))[0]
        two=self.scheduler.save(self.plan(content='second',repeat_count=4,interval=3))[0]
        third=self.scheduler.save(self.plan(content='untouched'))[0]
        self.scheduler.jobs[one]['attempts']=[{'index':1,'status':'success','text':'previous reply','sent_at':'old'}]
        old={key:dict(job) for key,job in self.scheduler.jobs.items()}
        result=self.scheduler.adjust_batch({'ids':[one,two,one],'changes':{'interval':1}})
        self.assertEqual(result,[one,two]);self.assertEqual(len(self.scheduler.jobs),3)
        for key in [one,two]:
            job=self.scheduler.jobs[key];self.assertEqual(job['interval'],1)
            for field in ['id','login_id','content','repeat_count','run_at','next_run_at','created_at','attempts']:
                self.assertEqual(job[field],old[key][field])
        self.assertEqual(self.scheduler.jobs[third],old[third]);self.assertFalse(self.scheduler.workers)

    def test_batch_rejects_active_task_without_changing_other_tasks(self):
        one=self.scheduler.save(self.plan())[0];two=self.scheduler.save(self.plan())[0]
        self.scheduler.workers[two]=Mock()
        with self.assertRaises(TaskError) as error:
            self.scheduler.adjust_batch({'ids':[one,two],'changes':{'repeat_count':5}})
        self.assertEqual(error.exception.status,409)
        self.assertEqual(self.scheduler.jobs[one]['repeat_count'],1)
        self.scheduler.workers.clear()

    def test_batch_validates_merged_plans_before_any_change(self):
        one=self.scheduler.save(self.plan(interval=1))[0]
        two=self.scheduler.save(self.plan(interval=3600))[0]
        with self.assertRaises(TaskError):
            self.scheduler.adjust_batch({'ids':[one,two],'changes':{'repeat_count':3}})
        self.assertEqual(self.scheduler.jobs[one]['repeat_count'],1)
        for changes in [{},{'login_id':'another'}]:
            with self.assertRaises(TaskError):self.scheduler.adjust_batch({'ids':[one],'changes':changes})

    def test_batch_uses_weekly_next_time_without_overwriting_original_time(self):
        task_id=self.scheduler.save(self.plan(weekly=True))[0]
        original=(datetime.now(SHANGHAI)-timedelta(days=7)).isoformat()
        self.scheduler.jobs[task_id]['run_at']=original
        next_at=self.scheduler.jobs[task_id]['next_run_at']
        self.scheduler.adjust_batch({'ids':[task_id],'changes':{'repeat_count':2}})
        self.assertEqual(self.scheduler.jobs[task_id]['run_at'],original)
        self.assertEqual(self.scheduler.jobs[task_id]['next_run_at'],next_at)


class StorageTests(unittest.TestCase):
    def setUp(self):
        directory=tempfile.TemporaryDirectory();self.addCleanup(directory.cleanup)
        self.path=Path(directory.name)/'accounts.sqlite3';codec=Fernet(Fernet.generate_key())
        self.storage=DatabaseLoginStorage(self.path,protect=codec.encrypt,unprotect=codec.decrypt)
        self.info=lambda key:{'name':'test','status':'active'}

    def scheduler(self):return LingxiScheduler(Mock(),Mock(),self.info,storage=self.storage)

    def plan(self):return {'login_ids':['a'*32],'content':'private-custom-content-marker',
        'run_at':(datetime.now(SHANGHAI)+timedelta(days=1)).isoformat()}

    def test_encrypted_tasks_restore_and_do_not_modify_account_table(self):
        scheduler=self.scheduler();task_id=scheduler.save(self.plan())[0]
        recovered=self.scheduler();self.assertEqual(recovered.jobs[task_id]['content'],'private-custom-content-marker')
        self.assertEqual(recovered.jobs[task_id]['repeat_count'],3)
        for path in self.path.parent.glob('accounts.sqlite3*'):
            self.assertNotIn(b'private-custom-content-marker',path.read_bytes())
        self.assertFalse(self.storage.load())

    def test_restart_never_replays_a_request_that_may_have_been_sent(self):
        scheduler=self.scheduler();task_id=scheduler.save(self.plan())[0];job=scheduler.jobs[task_id]
        job['state']='receiving';job['attempts']=[{'index':1,'status':'receiving','sent_at':'previous',
            'planned_at':job['run_at'],'text':'partial','cards':[],'error':''}]
        self.storage.save_lingxi_tasks([job])
        recovered=self.scheduler();recovered.tick()
        self.assertEqual(recovered.jobs[task_id]['state'],'interrupted')
        self.assertFalse(recovered.jobs[task_id]['enabled']);recovered.send.assert_not_called()

    def test_storage_failure_does_not_leave_a_scheduled_job(self):
        scheduler=self.scheduler();self.storage.protect=Mock(side_effect=LoginStorageError('disk failure'))
        with self.assertRaises(TaskError):scheduler.save(self.plan())
        self.assertFalse(scheduler.jobs)

    def test_batch_storage_failure_preserves_database_and_memory(self):
        scheduler=self.scheduler();one=scheduler.save(self.plan())[0];two=scheduler.save(self.plan())[0]
        self.storage.protect=Mock(side_effect=LoginStorageError('disk failure'))
        with self.assertRaises(TaskError):scheduler.adjust_batch({'ids':[one,two],'changes':{'interval':2}})
        self.assertTrue(all(job['interval']==1 for job in scheduler.jobs.values()))
        self.assertTrue(all(job['interval']==1 for job in self.storage.load_lingxi_tasks()))

    def test_batch_delete_rolls_back_database_and_keeps_memory_if_second_delete_fails(self):
        scheduler=self.scheduler();one=scheduler.save(self.plan())[0];two=scheduler.save(self.plan())[0]
        with closing(sqlite3.connect(self.path)) as db,db:
            db.execute(f"CREATE TRIGGER fail_delete BEFORE DELETE ON lingxi_tasks WHEN OLD.task_id='{two}' BEGIN SELECT RAISE(ABORT,'unit failure'); END")
        with self.assertRaises(TaskError) as error:scheduler.delete_batch({'ids':[one,two]})
        self.assertEqual(error.exception.status,503)
        self.assertEqual(set(scheduler.jobs),{one,two})
        self.assertEqual({job['id'] for job in self.storage.load_lingxi_tasks()},{one,two})

    def test_batch_delete_is_persisted_without_removing_other_tasks(self):
        scheduler=self.scheduler();one=scheduler.save(self.plan())[0];two=scheduler.save(self.plan())[0]
        scheduler.stop_batch({'ids':[one,two]});scheduler.delete_batch({'ids':[one]})
        recovered=self.scheduler();self.assertEqual(list(recovered.jobs),[two])
        self.assertEqual(recovered.jobs[two]['state'],'cancelled');self.assertFalse(self.storage.load())


class ScheduledWebTests(unittest.TestCase):
    def setUp(self):
        self.app=create_app();self.app.testing=True;self.http=self.app.test_client()
        self.pool=self.app.extensions['unified_logins'];self.scheduler=self.app.extensions['lingxi_scheduler']
        self.saved=self.pool.remember('19900000001','JSESSIONID=unit',{},'old-token','模拟账号')

    def payload(self):return {'login_ids':[self.saved.id],'content':'custom message',
        'run_at':(datetime.now(SHANGHAI)+timedelta(seconds=.15)).isoformat(),'repeat_count':1,'interval':1}

    def test_settings_api_updates_runtime_and_validates_input(self):
        self.assertEqual(self.http.get('/api/lingxi/settings').json['settings']['concurrency'],256)
        response=self.http.post('/api/lingxi/settings',json={'concurrency':512})
        self.assertEqual(response.status_code,200)
        self.assertEqual(self.http.get('/api/lingxi/tasks').json['settings']['concurrency'],512)
        self.assertEqual(self.http.post('/api/lingxi/settings',json={'concurrency':False}).status_code,400)

    def test_create_list_edit_stop_delete_and_local_access(self):
        response=self.http.post('/api/lingxi/tasks/save',json=self.payload());self.assertEqual(response.status_code,200)
        task_id=response.json['ids'][0]
        listed=self.http.get('/api/lingxi/tasks').json;self.assertEqual(len(listed['tasks']),1)
        self.assertNotIn(b'old-token',self.http.get('/api/lingxi/tasks').data)
        page=self.http.get('/lingxi/tasks')
        self.assertEqual(page.status_code,200)
        html=page.get_data(as_text=True)
        self.assertIn('id="workspace-root"',html)
        self.assertIn('/static/ui/assets/lingxi-tasks-',html)
        self.assertIn('name="workspace-csp-nonce"',html)
        self.assertEqual(self.http.post('/api/lingxi/tasks/save',json=self.payload(),headers={'Origin':'https://evil.example'}).status_code,403)
        self.assertEqual(self.http.post('/api/lingxi/tasks/save',json={**self.payload(),'id':task_id,'content':'changed'}).status_code,200)
        self.assertEqual(self.http.get('/api/lingxi/tasks/'+task_id).json['task']['content'],'changed')
        self.assertEqual(self.http.post('/api/lingxi/tasks/stop',json={'id':task_id}).status_code,200)
        self.assertEqual(self.http.post('/api/lingxi/tasks/delete',json={'id':task_id}).status_code,200)
        self.assertFalse(self.scheduler.jobs)

    def test_logout_stops_future_sends(self):
        task_id=self.http.post('/api/lingxi/tasks/save',json=self.payload()).json['ids'][0]
        self.assertEqual(self.http.post('/api/logins/logout',json={'id':self.saved.id}).status_code,200)
        self.assertFalse(self.scheduler.jobs[task_id]['enabled'])

    def test_batch_api_updates_existing_ids_without_new_jobs(self):
        ids=[self.http.post('/api/lingxi/tasks/save',json=self.payload()).json['ids'][0] for _ in range(2)]
        response=self.http.post('/api/lingxi/tasks/adjust',json={'ids':ids,'changes':{'repeat_count':5,'interval':2}})
        self.assertEqual(response.status_code,200);self.assertEqual(response.json['ids'],ids)
        self.assertEqual(len(self.scheduler.jobs),2)
        self.assertTrue(all(job['repeat_count']==5 and job['interval']==2 for job in self.scheduler.jobs.values()))
        self.assertFalse(self.scheduler.workers)

    def test_batch_stop_and_delete_api_preserve_unselected_records_and_login(self):
        ids=[self.http.post('/api/lingxi/tasks/save',json=self.payload()).json['ids'][0] for _ in range(3)]
        response=self.http.post('/api/lingxi/tasks/stop-batch',json={'ids':ids[:2]})
        self.assertEqual(response.status_code,200);self.assertEqual(response.json['ids'],ids[:2])
        self.assertTrue(self.scheduler.jobs[ids[2]]['enabled'])
        response=self.http.post('/api/lingxi/tasks/delete-batch',json={'ids':ids[:2]})
        self.assertEqual(response.status_code,200);self.assertEqual(response.json['ids'],ids[:2])
        self.assertEqual(list(self.scheduler.jobs),ids[2:]);self.assertIsNotNone(self.pool.get_id(self.saved.id))
        for route in ['stop-batch','delete-batch']:
            self.assertEqual(self.http.post('/api/lingxi/tasks/'+route,json={'ids':[]}).status_code,400)
            self.assertEqual(self.http.post('/api/lingxi/tasks/'+route,json={'ids':ids[2:]},headers={'Origin':'https://evil.example'}).status_code,403)

    @patch('app.verify_token')
    def test_scheduled_send_rechecks_latest_token_immediately_before_post(self,verify):
        seen=[]
        def fake_chat(account,message,*,before_send):
            self.pool.rotate_credentials(self.saved.phone,expected_revision=self.saved.credential_revision,
                cookie='JSESSIONID=new',token='new-token')
            before_send();seen.append((account.auth_code,account.session_id,message))
            yield {'type':'delta','text':'reply'};yield {'type':'done'}
        self.http.post('/api/lingxi/tasks/save',json=self.payload())
        with patch('app.chat',side_effect=fake_chat):
            self.scheduler.tick()
            deadline=time.monotonic()+2
            while self.scheduler.workers and time.monotonic()<deadline:time.sleep(.01)
        self.assertFalse(self.scheduler.workers)
        self.assertEqual(seen[0][0],'new-token');self.assertEqual(seen[0][2],'custom message')

    @patch('app.verify_token')
    @patch('app.exchange_cookie',return_value='recovered-token')
    def test_later_planned_sends_recover_after_first_authentication_failure(self,exchange,verify):
        used=[]
        def fake_chat(account,message,*,before_send):
            before_send();used.append(account.auth_code)
            if len(used)==1:
                raise LingxiError('expired',authentication=True)
            yield {'type':'delta','text':'reply'}
            yield {'type':'done'}
        payload={**self.payload(),'repeat_count':3,'interval':.2}
        task_id=self.http.post('/api/lingxi/tasks/save',json=payload).json['ids'][0]
        with patch('app.chat',side_effect=fake_chat):
            self.scheduler.tick()
            deadline=time.monotonic()+3
            while self.scheduler.workers and time.monotonic()<deadline:time.sleep(.01)
        self.assertFalse(self.scheduler.workers)
        task=self.scheduler.snapshots(task_id)[0]
        self.assertEqual(used,['old-token','recovered-token','recovered-token'])
        self.assertEqual([attempt['status'] for attempt in task['attempts']],['failed','success','success'])
        self.assertFalse(any('尚未就绪' in attempt['error'] for attempt in task['attempts']))
        exchange.assert_called_once_with('JSESSIONID=unit')
        self.assertEqual(self.saved.token,'recovered-token')


class ApiContentAndScheduleSyncTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.path = Path(self.directory.name) / 'accounts.sqlite3'
        codec = Fernet(Fernet.generate_key())
        self.storage = DatabaseLoginStorage(self.path, protect=codec.encrypt, unprotect=codec.decrypt)
        self.accounts = {
            'a' * 32: {'id': 'a' * 32, 'name': '主号', 'phone_masked': '138****0001', 'status': 'active'},
            'b' * 32: {'id': 'b' * 32, 'name': '副号', 'phone_masked': '138****0002', 'status': 'active'},
        }
        self.prepare = Mock()
        self.sent_calls = []

    def _sender(self, login_id, content, on_sent):
        on_sent()
        self.sent_calls.append((login_id, content))
        yield {'type': 'delta', 'text': f'收到:{content}'}
        yield {'type': 'done'}

    def _make_scheduler(self, *, fetcher=None, now=None):
        sched = LingxiScheduler(
            self.prepare,
            self._sender,
            lambda key: self.accounts.get(key),
            storage=self.storage,
            now=now,
            accounts_provider=lambda: list(self.accounts.values()),
            content_fetcher=fetcher,
        )
        self.addCleanup(sched.shutdown)
        return sched

    def _finish(self, scheduler, timeout=4.0):
        deadline = time.monotonic() + timeout
        while scheduler.workers and time.monotonic() < deadline:
            time.sleep(0.01)
        self.assertFalse(scheduler.workers)

    def test_api_content_mode_strict_abort_vs_fallback_and_weekly_history(self):
        # 1. Strict failure aborts without calling Lingxi
        failing_fetcher = Mock()
        failing_fetcher.resolve_content.side_effect = TaskError('API 返回 HTTP 502', 502)
        sched = self._make_scheduler(fetcher=failing_fetcher)
        task_id = sched.save({
            'login_ids': ['a' * 32],
            'content_mode': 'api',
            'content_source': {
                'url': 'https://api.example.com/word?key=secret-token-xyz',
                'response_type': 'standard',
                'fetch_before_seconds': 2,
            },
            'run_at': (datetime.now(SHANGHAI) + timedelta(seconds=0.15)).isoformat(),
            'repeat_count': 2,
            'interval': 0.2,
        })[0]
        # Encrypted at rest: secret query value never appears in sqlite bytes
        for dbfile in self.path.parent.glob('accounts.sqlite3*'):
            self.assertNotIn(b'secret-token-xyz', dbfile.read_bytes())
        # List snapshot masks URL query
        self.assertEqual(
            sched.snapshots()[0]['content_source_summary']['url_display'],
            'https://api.example.com/word?key=***',
        )
        sched.tick()
        self._finish(sched)
        self.assertEqual(self.sent_calls, [])
        detail = sched.snapshots(task_id)[0]
        self.assertEqual(detail['state'], 'failed')
        self.assertEqual(detail['content_resolution']['source'], 'failed')

        # 2. Fallback mode degrades cleanly and sends fallback text
        task2 = sched.save({
            'login_ids': ['a' * 32],
            'content_mode': 'api',
            'content_source': {
                'url': 'https://api.example.com/word',
                'response_type': 'standard',
                'fetch_before_seconds': 2,
                'fallback_content': '#兜底口令',
            },
            'run_at': (datetime.now(SHANGHAI) + timedelta(seconds=0.15)).isoformat(),
            'repeat_count': 2,
            'interval': 0.2,
        })[0]
        sched.tick()
        self._finish(sched)
        self.assertEqual([c for _, c in self.sent_calls], ['#兜底口令', '#兜底口令'])
        detail2 = sched.snapshots(task2)[0]
        self.assertEqual(detail2['state'], 'completed')
        self.assertTrue(detail2['content_resolution']['fallback_used'])
        self.assertEqual(detail2['content_resolution']['text'], '#兜底口令')

        # 3. Weekly recurring task stores distinct content_resolution per round in history
        self.sent_calls.clear()
        round_texts = iter(['#第一周口令', '#第二周口令'])
        ok_fetcher = Mock()
        ok_fetcher.resolve_content.side_effect = lambda *_a, **_kw: {
            'text': next(round_texts),
            'title': '周活动',
            'description': '活动说明',
            'item_id': '',
            'updated_at': '',
            'http_status': 200,
            'elapsed_ms': 42,
            'fetched_at': datetime.now(SHANGHAI).isoformat(),
            'cache_hit': False,
        }
        sched.content_fetcher = ok_fetcher
        weekly_id = sched.save({
            'login_ids': ['a' * 32],
            'content_mode': 'api',
            'content_source': {'url': 'https://api.example.com/weekly', 'response_type': 'standard', 'fetch_before_seconds': 2},
            'run_at': (datetime.now(SHANGHAI) + timedelta(seconds=0.15)).isoformat(),
            'repeat_count': 1,
            'interval': 0.2,
            'weekly': True,
        })[0]
        sched.tick()
        self._finish(sched)
        # Simulate next week due right now
        sched.jobs[weekly_id]['next_run_at'] = (datetime.now(SHANGHAI) + timedelta(seconds=0.15)).isoformat()
        sched.tick()
        self._finish(sched)
        wdetail = sched.snapshots(weekly_id)[0]
        self.assertEqual(wdetail['content_resolution']['text'], '#第二周口令')
        self.assertEqual(wdetail['history'][0]['content_resolution']['text'], '#第一周口令')

    def test_daily_api_sync_at_0930_idempotency_and_login_restored_cache_reuse(self):
        clock = {'now': datetime(2026, 11, 17, 9, 29, 0, tzinfo=SHANGHAI)}
        fetcher = Mock()
        fetcher.resolve_feed.return_value = {
            'items': [{
                'id': '20261117-1000',
                'title': '10点场 · 灵犀带你省',
                'content': '#甘蔗节节高',
                'run_at': '2026-11-17T10:00:00+08:00',
                'description': '💌灵犀带你省，今日口令 #甘蔗节节高',
                'repeat_count': 3,
                'interval': 1.0,
                'weekly': False,
            }],
            'description': '💌灵犀带你省，今日口令 #甘蔗节节高',
            'updated_at': '2026-11-17T09:30:00+08:00',
            'message': 'ok',
            'http_status': 200,
            'elapsed_ms': 80,
            'fetched_at': '2026-11-17T09:30:00+08:00',
            'cache_hit': False,
        }
        sched = self._make_scheduler(fetcher=fetcher, now=lambda: clock['now'])
        sched.update_settings({
            'api_sync': {
                'enabled': True,
                'fetch_time': '09:30',
                'default_run_time': '10:00:00',
                'account_scope': 'all',
                'source': {'url': 'https://api.example.com/daily?k=topsecret', 'response_type': 'standard'},
            },
        })
        # Before 09:30: does not fetch
        sched.tick()
        fetcher.resolve_feed.assert_not_called()

        # At 09:30: triggers once and creates tasks for both active accounts
        clock['now'] = datetime(2026, 11, 17, 9, 30, 0, tzinfo=SHANGHAI)
        sched.tick()
        deadline = time.monotonic() + 3
        while sched.api_sync_status()['syncing'] and time.monotonic() < deadline:
            time.sleep(0.01)
        self.assertEqual(fetcher.resolve_feed.call_count, 1)
        self.assertEqual(len(sched.jobs), 2)
        self.assertTrue(all(j['content'] == '#甘蔗节节高' and j['run_at'] == '2026-11-17T10:00:00+08:00' for j in sched.jobs.values()))
        self.assertIn('💌灵犀带你省', sched.api_sync_status()['last_description'])

        # Second tick on same day does NOT refetch automatically
        sched.tick()
        self.assertEqual(fetcher.resolve_feed.call_count, 1)

        # Manual sync updates in-place idempotently (still 2 jobs, not 4)
        fetcher.resolve_feed.return_value['items'][0]['content'] = '#更新口令'
        res = sched.sync_from_api_now()
        self.assertEqual(res['created'], 0)
        self.assertEqual(res['updated'], 2)
        self.assertEqual(len(sched.jobs), 2)
        self.assertTrue(all(j['content'] == '#更新口令' for j in sched.jobs.values()))

        # Newly restored 3rd account reuses local daily cache without hitting external API
        self.accounts['c' * 32] = {'id': 'c' * 32, 'name': '新号', 'phone_masked': '138****0003', 'status': 'active'}
        before_calls = fetcher.resolve_feed.call_count
        sched.on_login_restored('c' * 32)
        self.assertEqual(fetcher.resolve_feed.call_count, before_calls)
        self.assertEqual(len(sched.jobs), 3)

        # Persisted encrypted in sqlite
        restored = self._make_scheduler(fetcher=fetcher, now=lambda: clock['now'])
        self.assertEqual(restored.api_sync_status()['fetch_time'], '09:30')
        self.assertTrue(restored.api_sync_status()['enabled'])
        self.assertEqual(len(restored.jobs), 3)
        for dbfile in self.path.parent.glob('accounts.sqlite3*'):
            self.assertNotIn(b'topsecret', dbfile.read_bytes())

    def test_time_mode_api_creation_and_sync_schedule_preserves_on_error(self):
        now_dt = datetime(2026, 11, 17, 9, 0, 0, tzinfo=SHANGHAI)
        fetcher = Mock()
        fetcher.resolve_schedule.return_value = {
            'run_at': '2026-11-17T10:00:00+08:00',
            'title': '10点场',
            'description': '活动公告',
            'item_id': '',
            'updated_at': '',
            'http_status': 200,
            'elapsed_ms': 30,
            'fetched_at': now_dt.isoformat(),
            'cache_hit': False,
        }
        sched = self._make_scheduler(fetcher=fetcher, now=lambda: now_dt)
        task_id = sched.save({
            'login_ids': ['a' * 32],
            'content_mode': 'manual',
            'content': '#甘蔗节节高',
            'time_mode': 'api',
            'schedule_source': {'url': 'https://api.example.com/schedule', 'response_type': 'standard'},
        })[0]
        self.assertEqual(sched.jobs[task_id]['next_run_at'], '2026-11-17T10:00:00+08:00')

        # Upstream changes time to 10:30:00 -> sync updates cleanly
        fetcher.resolve_schedule.return_value['run_at'] = '2026-11-17T10:30:00+08:00'
        synced = sched.sync_schedule({'ids': [task_id]})
        self.assertEqual(synced['updated'], 1)
        self.assertEqual(sched.jobs[task_id]['next_run_at'], '2026-11-17T10:30:00+08:00')

        # Upstream fails -> preserves existing 10:30:00
        fetcher.resolve_schedule.side_effect = TaskError('API 超时', 502)
        failed = sched.sync_schedule({'ids': [task_id]})
        self.assertEqual(failed['failed'], 1)
        self.assertEqual(sched.jobs[task_id]['next_run_at'], '2026-11-17T10:30:00+08:00')

    def test_http_content_source_test_and_settings_sync_routes(self):
        app = create_app()
        app.testing = True
        http = app.test_client()
        pool = app.extensions['unified_logins']
        acc = pool.remember('19900000011', 'JSESSIONID=u11', {}, 'tok-11', '路由测试号')
        sched = app.extensions['lingxi_scheduler']

        # Bad protocol rejected by /api/lingxi/content-source/test
        bad = http.post('/api/lingxi/content-source/test', json={'purpose': 'content', 'source': {'url': 'http://api.example.com/x'}})
        self.assertEqual(bad.status_code, 400)

        # Bad origin rejected (403)
        bad_origin = http.post(
            '/api/lingxi/content-source/test',
            json={'purpose': 'content', 'source': {'url': 'https://api.example.com/x'}},
            headers={'Origin': 'https://evil.example'},
        )
        self.assertEqual(bad_origin.status_code, 403)

        # Mock coordinator resolve_content & resolve_feed for live HTTP route check
        future_run = (datetime.now(SHANGHAI) + timedelta(hours=2)).replace(microsecond=0).isoformat()
        with patch.object(sched.content_fetcher, 'resolve_content', return_value={
            'text': '#甘蔗节节高', 'title': '10点场', 'description': '活动说明', 'item_id': 'i1',
            'updated_at': '', 'http_status': 200, 'elapsed_ms': 45, 'fetched_at': datetime.now(SHANGHAI).isoformat(), 'cache_hit': False,
        }), patch.object(sched.content_fetcher, 'resolve_feed', return_value={
            'items': [{'id': 'i1', 'title': '10点场', 'content': '#甘蔗节节高', 'run_at': future_run, 'description': '活动说明'}],
            'description': '活动说明', 'updated_at': '', 'message': 'ok',
            'http_status': 200, 'elapsed_ms': 50, 'fetched_at': datetime.now(SHANGHAI).isoformat(), 'cache_hit': False,
        }):
            ok_test = http.post('/api/lingxi/content-source/test', json={
                'purpose': 'content',
                'source': {'url': 'https://api.example.com/feed?token=secret', 'response_type': 'standard'},
            })
            self.assertEqual(ok_test.status_code, 200)
            self.assertEqual(ok_test.json['text'], '#甘蔗节节高')
            self.assertEqual(ok_test.json['url_display'], 'https://api.example.com/feed?token=***')

            save_cfg = http.post('/api/lingxi/settings', json={
                'concurrency': 256,
                'api_sync': {
                    'enabled': True,
                    'fetch_time': '09:30',
                    'default_run_time': '10:00:00',
                    'account_scope': 'all',
                    'source': {'url': 'https://api.example.com/feed', 'response_type': 'standard'},
                },
            })
            self.assertEqual(save_cfg.status_code, 200)
            sync_now = http.post('/api/lingxi/settings/sync-now', json={})
            self.assertEqual(sync_now.status_code, 200)
            self.assertEqual(sync_now.json['summary']['created'], 1)
            listed = http.get('/api/lingxi/tasks').json
            self.assertEqual(len(listed['tasks']), 1)
            self.assertEqual(listed['tasks'][0]['login_id'], acc.id)
            self.assertEqual(listed['api_sync']['last_description'], '活动说明')


if __name__=='__main__':unittest.main()
