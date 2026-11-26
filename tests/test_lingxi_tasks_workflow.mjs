import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import * as model from '../static/lingxi-task-model.js';

class Element {
  constructor(tag = 'div') {
    this.tag = tag;
    this.children = [];
    this.handlers = {};
    this.dataset = {};
    this.value = '';
    this.textContent = '';
    this.checked = false;
    this.disabled = false;
    this.hidden = false;
    this.open = false;
    this.step = '1';
    this.className = '';
    this.classList = {toggle() {}};
  }
  addEventListener(event, handler) { this.handlers[event] = (this.handlers[event] || []).concat(handler); }
  setAttribute() {}
  append(...items) { this.children.push(...items); }
  replaceChildren(...items) { this.children = items; }
  showModal() { this.open = true; }
  close() { this.open = false; this.trigger('close'); }
  reset() {}
  querySelectorAll(selector) {
    const out = [];
    const visit = item => {
      for (const child of item.children) {
        if (selector === 'input:not(:disabled)' && child.tag === 'input' && !child.disabled) out.push(child);
        else if (selector === 'input:checked' && child.tag === 'input' && child.checked) out.push(child);
        else if (selector === 'button' && child.tag === 'button') out.push(child);
        visit(child);
      }
    };
    visit(this);
    return out;
  }
  async trigger(event = 'click', extra = {}) {
    const payload = {preventDefault() {}, target:this, currentTarget:this, ...extra};
    for (const handler of this.handlers[event] || []) await handler(payload);
  }
}

const flush = () => new Promise(resolve => setImmediate(resolve));

async function createFixture({mobile = true, userAgent = ''} = {}) {
  const elements = new Map(), calls = [], mediaListeners = [];
  let mediaMatches = mobile;
  const get = id => {
    if (!elements.has(id)) {
      const el = new Element();
      if (id.endsWith('-second-wrap')) el.hidden = true;
      if (id.endsWith('-second')) { el.value = '0'; el.disabled = true; }
      elements.set(id, el);
    }
    return elements.get(id);
  };
  const batchChecks = ['content', 'run_at', 'repeat_count', 'interval', 'weekly'].map(field => {
    const el = new Element('input');
    el.dataset.batchField = field;
    return el;
  });
  const filterButtons = ['all', 'waiting', 'active', 'ended'].map(name => {
    const el = new Element('button');
    el.dataset.filter = name;
    return el;
  });
  const tasks = [{
    id:'task-1', login_id:'acc-1', account_name:'模拟账号', phone_masked:'199****0001', account_status:'active',
    enabled:true, state:'waiting', content:'原始内容', run_at:'2027-05-01T09:30:42+08:00',
    next_run_at:'2027-05-01T09:30:42+08:00', repeat_count:3, interval:1, weekly:false,
    sent_count:0, success_count:0, queued_count:0, message:'等待预约时间', attempts:[],
  }];
  const fetch = async (path, options) => {
    const body = options?.body ? JSON.parse(options.body) : undefined;
    calls.push({path, body});
    const ok = data => ({ok:true, status:200, json:async () => structuredClone(data)});
    if (path === '/api/lingxi/tasks') return ok({tasks, settings:{concurrency:256, running:0, queued:0}});
    if (path === '/api/logins') return ok({active_id:'acc-1', accounts:[{id:'acc-1', name:'模拟账号', phone_masked:'199****0001', status:'active'}]});
    if (path === '/api/lingxi/tasks/task-1') return ok({task:tasks[0]});
    if (path === '/api/lingxi/tasks/save') return ok({ids:['task-new'], message:'已保存'});
    if (path === '/api/lingxi/tasks/adjust') return ok({ids:body.ids, message:'已批量调整'});
    throw new Error(`Unexpected request: ${path}`);
  };
  const source = fs.readFileSync(new URL('../static/lingxi-tasks.js', import.meta.url), 'utf8')
    .replace(/^import\s+\{([^}]+)\}\s+from\s+'\.\/lingxi-task-model\.js';/m, 'const {$1} = __model;');
  const media = {
    get matches() { return mediaMatches; },
    addEventListener(event, fn) { if (event === 'change') mediaListeners.push(fn); },
  };
  const document = {
    hidden:false,
    getElementById:get,
    createElement:tag => new Element(tag),
    querySelector:selector => selector === '[data-batch-field="run_at"]'
      ? batchChecks.find(item => item.dataset.batchField === 'run_at')
      : selector === '[data-filter="all"]' ? filterButtons[0] : null,
    querySelectorAll:selector => {
      if (selector === '[data-batch-field]') return batchChecks;
      if (selector === '[data-filter]') return filterButtons;
      if (selector === '[data-close]') return [];
      return [];
    },
  };
  const context = {
    __model:model, document, fetch, Date, URLSearchParams,
    navigator:{userAgent},
    location:{search:''},
    window:{matchMedia:() => media, addEventListener() {}},
    setInterval() {},
  };
  context.globalThis = context;
  vm.runInNewContext(source, context);
  await flush();
  return {
    get, calls, batchChecks, tasks,
    setMobile(next) {
      mediaMatches = next;
      for (const fn of mediaListeners) fn();
    },
  };
}

test('html template includes second inputs for task editor and batch editor', () => {
  const html = fs.readFileSync(new URL('../templates/lingxi_tasks.html', import.meta.url), 'utf8');
  assert.match(html, /id="run-at-second"[^>]*type="number"[^>]*min="0"[^>]*max="59"[^>]*step="1"[^>]*inputmode="numeric"/);
  assert.match(html, /id="batch-run-at-second"[^>]*type="number"[^>]*min="0"[^>]*max="59"[^>]*step="1"[^>]*inputmode="numeric"/);
});

test('mobile mode exposes second field, preserves seconds across picker updates, and submits exact Beijing timestamp', async () => {
  const {get, calls} = await createFixture({mobile:true});
  assert.equal(get('run-at-second-wrap').hidden, false);
  assert.equal(get('run-at-second').disabled, false);

  await get('create-task').trigger('click');
  assert.equal(get('run-at').step, '60');
  assert.equal(get('run-at').value.length, 16);
  assert.equal(get('run-at-second').value, '0');

  get('run-at-second').value = '59';
  get('run-at').value = '2027-05-02T09:59:00';
  await get('run-at').trigger('input');
  assert.equal(get('run-at').value, '2027-05-02T09:59');
  assert.equal(get('run-at-second').value, '59');

  get('task-content').value = '准点抢答';
  await get('task-form').trigger('submit');
  const saved = calls.find(item => item.path === '/api/lingxi/tasks/save');
  assert.equal(saved.body.run_at, '2027-05-02T09:59:59+08:00');
});

test('editing an existing task and batch adjusting on mobile both load and save seconds accurately', async () => {
  const {get, calls, batchChecks} = await createFixture({mobile:false, userAgent:'Mozilla/5.0 (Linux; Android 15; Pixel) Mobile'});
  const rowButtons = get('tasks').children[0].children[8].children[0].children;
  await rowButtons[1].trigger('click');
  assert.equal(get('run-at').value, '2027-05-01T09:30');
  assert.equal(get('run-at-second').value, '42');
  get('run-at').value = '2027-05-01T09:31';
  await get('task-form').trigger('submit');
  assert.equal(calls.at(-2).body.run_at, '2027-05-01T09:31:42+08:00');

  const checkbox = get('tasks').children[0].children[0].children[0];
  checkbox.checked = true;
  await checkbox.trigger('change');
  await get('batch-adjust').trigger('click');
  assert.equal(get('batch-run-at').value, '2027-05-01T09:30');
  assert.equal(get('batch-run-at-second').value, '42');
  assert.equal(get('batch-run-at-second').disabled, true);

  const runCheck = batchChecks.find(item => item.dataset.batchField === 'run_at');
  runCheck.checked = true;
  await runCheck.trigger('change');
  assert.equal(get('batch-run-at-second').disabled, false);
  get('batch-run-at-second').value = '8';
  await get('batch-form').trigger('submit');
  const adjusted = calls.find(item => item.path === '/api/lingxi/tasks/adjust');
  assert.deepEqual(adjusted.body, {ids:['task-1'], changes:{run_at:'2027-05-01T09:30:08+08:00'}});
});

test('desktop mode keeps single step=1 datetime-local input and syncs cleanly across viewport changes', async () => {
  const {get, calls, setMobile} = await createFixture({mobile:false});
  assert.equal(get('run-at-second-wrap').hidden, true);
  assert.equal(get('run-at-second').disabled, true);

  await get('create-task').trigger('click');
  assert.equal(get('run-at').step, '1');
  get('run-at').value = '2027-05-03T10:15:27';

  setMobile(true);
  assert.equal(get('run-at-second-wrap').hidden, false);
  assert.equal(get('run-at').step, '60');
  assert.equal(get('run-at').value, '2027-05-03T10:15');
  assert.equal(get('run-at-second').value, '27');

  get('run-at-second').value = '5';
  setMobile(false);
  assert.equal(get('run-at-second-wrap').hidden, true);
  assert.equal(get('run-at').step, '1');
  assert.equal(get('run-at').value, '2027-05-03T10:15:05');

  get('task-content').value = 'PC模式提交';
  await get('task-form').trigger('submit');
  assert.equal(calls.find(item => item.path === '/api/lingxi/tasks/save').body.run_at, '2027-05-03T10:15:05+08:00');
});
