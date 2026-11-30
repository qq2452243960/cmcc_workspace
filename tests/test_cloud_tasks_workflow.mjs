import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function makeElement(id = '', tagName = 'DIV') {
  const attrs = new Map();
  const listeners = new Map();
  const classes = new Set();
  const el = {
    id,
    tagName,
    type: '',
    name: '',
    value: '',
    checked: false,
    disabled: false,
    hidden: false,
    textContent: '',
    children: [],
    dataset: {},
    style: {},
    open: false,
    classList: {
      toggle(cls, force) {
        if (force === undefined) {
          if (classes.has(cls)) classes.delete(cls);
          else classes.add(cls);
        } else if (force) classes.add(cls);
        else classes.delete(cls);
      },
      contains(cls) { return classes.has(cls); },
    },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.get(k) ?? null; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(event) {
      for (const fn of listeners.get(event.type) || []) fn(event);
    },
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = [...nodes]; },
    showModal() { this.open = true; },
    close() { this.open = false; },
    getBoundingClientRect() { return { top: 100, left: 100, width: 400, height: 300 }; },
  };
  return el;
}

test('cloud-tasks.js: non-JSON 502 error handling, Safari dialog fallback, switch role fallback, survey conditional Q2, accounts-changed catchup', async () => {
  const elements = new Map();
  const getOrMake = id => {
    if (!elements.has(id)) elements.set(id, makeElement(id));
    return elements.get(id);
  };

  for (const id of [
    'cloud-feedback', 'cloud-warning', 'cloud-subtitle', 'cloud-account-count', 'cloud-accounts',
    'cloud-account-select', 'cloud-current-account', 'cloud-content', 'cloud-badge', 'cloud-hero-title',
    'cloud-device-hint', 'cloud-metric-beans', 'cloud-metric-sign', 'cloud-metric-pending', 'cloud-metric-device',
    'cloud-refresh', 'cloud-device-btn', 'cloud-cleanup-btn', 'cloud-sign-btn', 'cloud-tasks-btn',
    'cloud-run-one', 'cloud-522-btn', 'cloud-all', 'cloud-run-status', 'cloud-task-count', 'cloud-task-list',
    'cloud-records', 'cloud-sync', 'cloud-settings', 'cloud-settings-open', 'cloud-settings-form',
    'cloud-enabled', 'cloud-run-time', 'cloud-enable-522', 'cloud-enable-620', 'cloud-settings-error',
    'cloud-survey', 'cloud-survey-open', 'cloud-survey-form', 'cloud-survey-loading', 'cloud-survey-body',
    'cloud-survey-error', 'cloud-survey-submit', 'survey-q1-label', 'survey-q2-label', 'survey-q3-label',
    'survey-q4-label', 'survey-score-row', 'survey-q2-group', 'survey-improvements', 'survey-other-wrap',
    'survey-other', 'survey-suggestion',
  ]) {
    getOrMake(id);
  }

  const switchNodes = [getOrMake('cloud-enabled'), getOrMake('cloud-enable-522'), getOrMake('cloud-enable-620')];
  const followupNo = makeElement('', 'INPUT');
  followupNo.type = 'radio';
  followupNo.name = 'survey-followup';
  followupNo.value = 'false';

  const fetchCalls = [];
  let statusCalls = 0;

  const doc = {
    hidden: false,
    getElementById: id => getOrMake(id),
    createElement: tag => makeElement('', tag.toUpperCase()),
    createTextNode: text => ({ nodeType: 3, textContent: String(text) }),
    querySelectorAll(selector) {
      if (selector === 'input[type="checkbox"][switch]') return switchNodes;
      if (selector === '[data-cloud-close]') return [];
      if (selector === 'input[name="survey-followup"]') return [followupNo];
      if (selector === 'input[name="survey-imp"]') {
        return getOrMake('survey-improvements').children.map(l => l.children[0]);
      }
      if (selector === 'input[name="survey-imp"]:checked') {
        return getOrMake('survey-improvements').children.map(l => l.children[0]).filter(i => i.checked);
      }
      return [];
    },
    querySelector(selector) {
      if (selector === 'input[name="survey-score"]:checked') {
        return getOrMake('survey-score-row').children.map(l => l.children[0]).find(i => i.checked) || null;
      }
      if (selector === 'input[name="survey-followup"]:checked') {
        return followupNo.checked ? followupNo : null;
      }
      return null;
    },
  };

  const windowListeners = new Map();
  const win = {
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(fn);
    },
  };

  const ctx = {
    window: win,
    document: doc,
    Intl,
    JSON,
    Date,
    Number,
    String,
    Boolean,
    Array,
    Set,
    Map,
    Error,
    HTMLInputElement: { prototype: {} },
    HTMLDialogElement: { prototype: {} },
    setInterval: () => 1,
    fetch: async (url, init = {}) => {
      fetchCalls.push({ url, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
      if (url === '/api/cloud-tasks/status') {
        statusCalls += 1;
        if (statusCalls === 2) {
          return { ok: false, status: 502, text: async () => '<html>Bad Gateway</html>' };
        }
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            accounts: [{
              id: 'acc-1',
              name: '一号',
              phone_masked: '138****8000',
              status: 'active',
              device_ready: true,
              device_summary: { prefix: 'BTest123…', created_at: '2026-11-30T08:00:00+08:00' },
              running: false,
              refreshing: false,
              pending: false,
              pending_keys: [],
              records: [],
              observation: {
                total: 250,
                sign_count: 6,
                month_days: 6,
                today_signed: false,
                pending_rewards: [],
                queried_at: '2026-11-30T08:15:00+08:00',
                tasks: [
                  { id: 118, name: '调查问卷', state: 'WAIT', done: false, category: 'needs_survey', reason: '需填写' },
                ],
              },
            }],
            settings: { enabled: true, run_time: '08:15:00', enable_task_522: false, enable_task_620: false },
            campaign: { title: '移动云盘任务' },
            warning: '',
          }),
        };
      }
      if (url === '/api/cloud-tasks/survey' && (!init.method || init.method === 'GET')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            qnrId: '2021102215352902101051001',
            title: '移动云盘满意度调查',
            questions: [
              { index: 1, name: '评分', required: true, tags: [] },
              { index: 2, name: '改进项', required: true, tags: ['上传速度', '其他'] },
              { index: 3, name: '建议', required: false, tags: [] },
              { index: 4, name: '回访', required: true, tags: ['是', '否'] },
            ],
          }),
        };
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({ message: '已安排执行。', queued: 1 }) };
    },
  };

  const script = fs.readFileSync(new URL('../activities/cloud_tasks/static/cloud-tasks.js', import.meta.url), 'utf8');
  vm.runInNewContext(script, ctx);
  await new Promise(r => setImmediate(r));
  await new Promise(r => setImmediate(r));

  // Switch fallback applied role="switch"
  for (const sw of switchNodes) {
    assert.equal(sw.getAttribute('role'), 'switch');
  }

  // Non-JSON 502 HTML handled gracefully (no SyntaxError)
  assert.match(getOrMake('cloud-feedback').textContent, /HTTP 502/);

  // Safari dialog light-dismiss fallback closes dialog on outside backdrop click
  const dlg = getOrMake('cloud-settings');
  dlg.showModal();
  assert.equal(dlg.open, true);
  dlg.dispatchEvent({ type: 'click', target: dlg, clientX: 10, clientY: 10 });
  assert.equal(dlg.open, false);

  // Survey modal loads live schema, shows Q2 for score <= 6, submits explicit owner answers
  getOrMake('cloud-survey-open').dispatchEvent({ type: 'click' });
  await new Promise(r => setImmediate(r));
  await new Promise(r => setImmediate(r));
  assert.equal(getOrMake('cloud-survey').open, true);
  assert.equal(getOrMake('cloud-survey-body').hidden, false);

  // Select score 5 -> Q2 becomes visible
  const score5 = getOrMake('survey-score-row').children[4].children[0];
  score5.checked = true;
  score5.dispatchEvent({ type: 'change' });
  assert.equal(getOrMake('survey-q2-group').hidden, false);

  // Select '其他' -> other input becomes visible
  const impOther = getOrMake('survey-improvements').children[1].children[0];
  impOther.checked = true;
  impOther.dispatchEvent({ type: 'change' });
  assert.equal(getOrMake('survey-other-wrap').hidden, false);
  getOrMake('survey-other').value = '期待更快上传';
  followupNo.checked = true;

  getOrMake('cloud-survey-form').dispatchEvent({ type: 'submit', preventDefault() {} });
  await new Promise(r => setImmediate(r));
  const surveyPost = fetchCalls.find(c => c.url === '/api/cloud-tasks/survey' && c.method === 'POST');
  assert.ok(surveyPost);
  assert.equal(surveyPost.body.answers.score, 5);
  assert.deepEqual(surveyPost.body.answers.improvements, ['其他']);
  assert.equal(surveyPost.body.answers.other, '期待更快上传');
  assert.equal(surveyPost.body.answers.follow_up, false);

  // accounts-changed triggers catchup refresh
  const beforeRunCalls = fetchCalls.filter(c => c.url === '/api/cloud-tasks/run' && c.body?.kind === 'refresh').length;
  for (const fn of windowListeners.get('accounts-changed') || []) {
    await fn();
  }
  await new Promise(r => setImmediate(r));
  const afterRunCalls = fetchCalls.filter(c => c.url === '/api/cloud-tasks/run' && c.body?.kind === 'refresh').length;
  assert.ok(afterRunCalls > beforeRunCalls);
});
