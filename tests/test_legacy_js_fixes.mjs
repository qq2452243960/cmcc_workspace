import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

class MockElement {
  constructor(tag = 'div') {
    this.tag = tag;
    this.children = [];
    this.handlers = {};
    this.attributes = {};
    this.dataset = {};
    this.value = '';
    this.textContent = '';
    this.className = '';
    this.hidden = false;
    this.disabled = false;
    this.checked = false;
    this.selectedIndex = 0;
    this.open = false;
    this.parent = null;
    this.classList = {
      classes: new Set(),
      toggle(name, force) {
        if (force === undefined) {
          if (this.classes.has(name)) this.classes.delete(name);
          else this.classes.add(name);
        } else if (force) {
          this.classes.add(name);
        } else {
          this.classes.delete(name);
        }
      },
    };
  }

  addEventListener(event, fn) {
    this.handlers[event] = fn;
  }

  append(...items) {
    for (const item of items) {
      if (item && typeof item === 'object') item.parent = this;
      this.children.push(item);
    }
  }

  replaceChildren(...items) {
    this.children = [];
    this.append(...items);
  }

  setAttribute(key, value) {
    this.attributes[key] = String(value);
  }

  getAttribute(key) {
    return Object.prototype.hasOwnProperty.call(this.attributes, key) ? this.attributes[key] : null;
  }

  removeAttribute(key) {
    delete this.attributes[key];
    if (key === 'href') delete this.href;
    if (key === 'src') delete this.src;
  }

  reset() {}
  focus() {}
  showModal() {
    this.open = true;
  }
  close() {
    this.open = false;
  }
  remove() {
    if (this.parent) {
      this.parent.children = this.parent.children.filter((child) => child !== this);
    }
  }
  click(eventArg = { type: 'click' }) {
    if (!this.disabled) return this.handlers.click?.(eventArg);
    return undefined;
  }
  querySelector(selector) {
    const tag = selector.split('[')[0];
    const type = /type="([^"]+)"/.exec(selector)?.[1];
    return descendants(this).find((node) => node.tag === tag && (!type || node.type === type));
  }
}

const descendants = (node) => [
  node,
  ...(node.children || []).flatMap((child) => (child && typeof child === 'object' ? descendants(child) : [])),
];
const walkText = (node, text) => descendants(node).find((item) => item.textContent === text);
const flush = async () => {
  for (let i = 0; i < 8; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
};

/* ==================== R-M11: sunday-drama.js ==================== */

test('R-M11 sunday-drama.js: handles non-JSON 502 HTML without SyntaxError and guards invalid server_time', async () => {
  const elements = new Map();
  const get = (id) => {
    if (!elements.has(id)) elements.set(id, new MockElement());
    return elements.get(id);
  };
  let mode = 'html502';
  const fetch = async () => {
    if (mode === 'html502') {
      return {
        ok: false,
        status: 502,
        text: async () => '<html><body>502 Bad Gateway</body></html>',
        json: async () => {
          throw new SyntaxError('Unexpected token < in JSON');
        },
      };
    }
    return {
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          server_time: 'not-a-valid-date',
          campaign: { active: true, ended: false, start_at: '2026-11-01', end_at: '2026-11-30' },
          settings: { enabled: true, video_enabled: true, task_time: '09:00', draw_time: '10:00' },
          accounts: [
            {
              id: 'acc-1',
              name: '测试号',
              phone_masked: '138****0001',
              status: 'active',
              running: false,
              pending: false,
              records: [{ at: 'bad-timestamp', state: 'ok', message: '完成' }],
              observation: {
                queried_at: 'invalid-date',
                remaining: { remain: 1 },
                video: { doneDayCount: 0, canDayCount: 1, doneWeekCount: 0, canWeekCount: 7 },
                tasks: [],
                invite: { count: 0, available: false, prizes: [], session: '' },
                prizes: [],
              },
            },
          ],
        }),
    };
  };

  vm.runInNewContext(
    fs.readFileSync(new URL('../activities/sunday_drama/static/sunday-drama.js', import.meta.url), 'utf8'),
    {
      document: {
        getElementById: get,
        createElement: (tag) => new MockElement(tag),
        querySelectorAll: () => [],
        hidden: false,
      },
      window: { addEventListener() {} },
      navigator: {},
      fetch,
      Intl,
      Date,
      setInterval() {},
    },
  );

  await flush();
  assert.equal(get('drama-feedback').hidden, false);
  assert.match(get('drama-feedback').textContent, /HTTP 502|异常/);
  assert.doesNotMatch(get('drama-feedback').textContent, /Unexpected token|JSON/i);

  // Switch to valid JSON with malformed server_time and dates — render() / sunday() must NOT throw RangeError
  mode = 'badDate';
  get('drama-feedback').textContent = '';
  get('drama-feedback').hidden = true;
  // Trigger reload via accounts-changed or refresh path: re-run load by loading another VM instance in badDate mode
  const elements2 = new Map();
  const get2 = (id) => {
    if (!elements2.has(id)) elements2.set(id, new MockElement());
    return elements2.get(id);
  };
  get2('drama-feedback').hidden = true;
  vm.runInNewContext(
    fs.readFileSync(new URL('../activities/sunday_drama/static/sunday-drama.js', import.meta.url), 'utf8'),
    {
      document: {
        getElementById: get2,
        createElement: (tag) => new MockElement(tag),
        querySelectorAll: () => [],
        hidden: false,
      },
      window: { addEventListener() {} },
      navigator: {},
      fetch,
      Intl,
      Date,
      setInterval() {},
    },
  );
  await flush();
  assert.equal(get2('drama-feedback').textContent, '');
  assert.equal(get2('drama-feedback').hidden, true);
  assert.equal(get2('drama-account-count').textContent, 1);
  assert.ok(get2('drama-draw-window').textContent.length > 0);
});

/* ==================== R-M11: daily-gold.js ==================== */

test('R-M11 daily-gold.js: invalid server_time in prizeList does not throw RangeError', async () => {
  const elements = new Map();
  const get = (id) => {
    if (!elements.has(id)) elements.set(id, new MockElement());
    return elements.get(id);
  };
  get('gold-filter').value = 'all';

  const model = {
    campaign: { active: true, ended: false, end_at: '2031-04-30T23:59:59+08:00' },
    server_time: 'invalid-server-time',
    settings: { enabled: true, start_time: '00:00:01', repeat_count: 5, interval_seconds: 1 },
    accounts: [
      {
        id: 'acc-1',
        name: '测试号',
        phone_masked: '138****0001',
        status: 'active',
        observation: {
          date: '2031-04-15',
          signed: true,
          prizes: [{ name: '2元话费券', status: '已发放', received_at: '2031-04-15 08:00:00' }],
        },
        records: [],
      },
    ],
    warning: '',
  };

  const fetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => 'application/json' },
    json: async () => structuredClone(model),
  });

  vm.runInNewContext(
    fs.readFileSync(new URL('../activities/daily_gold/static/daily-gold.js', import.meta.url), 'utf8'),
    {
      document: {
        getElementById: get,
        createElement: (tag) => new MockElement(tag),
        hidden: false,
      },
      window: { addEventListener() {}, dispatchEvent() {} },
      CustomEvent: class {
        constructor(type) {
          this.type = type;
        }
      },
      fetch,
      Intl,
      Date,
      setInterval() {},
      setTimeout() {
        return 1;
      },
      clearTimeout() {},
    },
  );

  await flush();
  // Must render the account & prize without throwing RangeError into feedback
  assert.equal(get('gold-feedback').textContent, '');
  assert.ok(walkText(get('gold-accounts'), '2元话费券'));
});

/* ==================== R-M11: member-benefits.js ==================== */

test('R-M11 member-benefits.js: blocks javascript: URLs in officialLink and checked offer links', async () => {
  const nodes = new Map();
  const get = (id) => {
    if (!nodes.has(id)) nodes.set(id, new MockElement());
    return nodes.get(id);
  };
  get('member-products-title').textContent = '全网随心系';
  get('member-stbk-template').content = {
    firstElementChild: {
      cloneNode() {
        return new MockElement('form');
      },
    },
  };

  let offerCheckUrl = 'javascript:alert(1)';
  const fetch = async (url) => {
    const endpoint = url.split('?')[0];
    if (endpoint === '/api/logins') {
      return { ok: true, json: async () => ({ accounts: [{ id: 'acc-1', status: 'active' }] }) };
    }
    if (endpoint === '/api/member-benefits/status') {
      return {
        ok: true,
        json: async () => ({
          products: [],
          members: [
            {
              id: 'm-1',
              name: '危险外链会员',
              url: 'javascript:alert(1)',
              benefits: [],
            },
            {
              id: 'm-2',
              name: '资格核对会员',
              url: 'https://dev.coc.10086.cn/safe',
              benefits: [
                {
                  key: 'b-1',
                  kind: '常规',
                  name: '测试权益',
                  remaining: 1,
                  url: 'https://dev.coc.10086.cn/safe-default',
                  offers: [{ id: 'sku-1', name: '商品A' }],
                  selection: {
                    can_check: true,
                    url: 'https://dev.coc.10086.cn/safe-default',
                    offers: [{ id: 'sku-1', name: '商品A' }],
                  },
                },
              ],
            },
          ],
        }),
      };
    }
    if (endpoint === '/api/member-benefits/offers') {
      return {
        ok: true,
        json: async () => ({
          url: offerCheckUrl,
          eligibility: { eligible: true, message: '符合资格' },
        }),
      };
    }
    throw new Error('Unexpected fetch: ' + url);
  };

  vm.runInNewContext(
    fs.readFileSync(new URL('../static/member-benefits.js', import.meta.url), 'utf8'),
    {
      document: {
        getElementById: get,
        createElement: (tag) => new MockElement(tag),
      },
      window: { addEventListener() {}, dispatchEvent() {} },
      Event,
      URLSearchParams,
      fetch,
    },
  );

  await flush();

  const cards = get('member-vips').children;
  // First member has javascript:alert(1) URL -> link must have no href and be hidden
  const badCardLinks = descendants(cards[0]).filter((n) => n.tag === 'a');
  assert.equal(badCardLinks.length, 1);
  assert.equal(badCardLinks[0].href, undefined);
  assert.equal(badCardLinks[0].hidden, true);

  // Second member: click 核对领取资格 when checked.url is javascript:alert(1) -> href removed & hidden
  const checkBtn = walkText(cards[1], '核对领取资格');
  assert.ok(checkBtn);
  await checkBtn.onclick();
  const secondCardLinks = descendants(cards[1]).filter((n) => n.tag === 'a');
  assert.equal(secondCardLinks.length, 1);
  assert.equal(secondCardLinks[0].href, undefined);
  assert.equal(secondCardLinks[0].hidden, true);

  // When checked.url is valid https://, href is set and link becomes visible
  offerCheckUrl = 'https://dev.coc.10086.cn/verified';
  await checkBtn.onclick();
  assert.equal(secondCardLinks[0].href, 'https://dev.coc.10086.cn/verified');
  assert.equal(secondCardLinks[0].hidden, false);
});

/* ==================== R-M11: star-day.js ==================== */

test('R-M11 star-day.js: #star-refresh click calls /api/star-day/open while focus only calls /status', async () => {
  const elements = new Map();
  const calls = [];
  const winEvents = {};
  const get = (id) => {
    if (!elements.has(id)) elements.set(id, new MockElement());
    return elements.get(id);
  };
  get('star-filter').value = 'all';

  const model = {
    accounts: [],
    products: [],
    jobs: [],
    settings: { signin_enabled: true, signin_time: '00:01' },
    server_time: '2026-11-26T09:00:00+08:00',
    warning: '',
  };

  const fetch = async (url) => {
    calls.push(url);
    if (url === '/api/star-day/open') return { ok: true, json: async () => ({ ok: true }) };
    if (url === '/api/star-day/status') return { ok: true, json: async () => structuredClone(model) };
    throw new Error('Unexpected fetch: ' + url);
  };

  vm.runInNewContext(
    fs.readFileSync(new URL('../static/star-day.js', import.meta.url), 'utf8'),
    {
      document: {
        getElementById: get,
        createElement: (tag) => new MockElement(tag),
        querySelectorAll: () => [],
        querySelector: () => null,
        hidden: false,
      },
      window: {
        addEventListener(name, fn) {
          winEvents[name] = fn;
        },
        matchMedia: () => ({ matches: false }),
      },
      fetch,
      Date,
      AbortController,
      setInterval() {},
    },
  );

  await flush();
  assert.deepEqual(calls, ['/api/star-day/open', '/api/star-day/status']);
  calls.length = 0;

  // Simulate manual click passing a MouseEvent-like object
  get('star-refresh').click({ type: 'click', isTrusted: true });
  await flush();
  assert.deepEqual(calls, ['/api/star-day/open', '/api/star-day/status']);
  calls.length = 0;

  // Simulate window focus event (must only read /status, NEVER /open)
  winEvents.focus({ type: 'focus' });
  await flush();
  assert.deepEqual(calls, ['/api/star-day/status']);
  calls.length = 0;

  // Simulate accounts-changed event (must only read /status, NEVER /open)
  winEvents['accounts-changed']({ type: 'accounts-changed' });
  await flush();
  assert.deepEqual(calls, ['/api/star-day/status']);
});

/* ==================== R-L02: seven-day.js ==================== */

test('R-L02 seven-day.js: initial SMS button shows 获取验证码 and switches to 重新获取验证码 only after request', async () => {
  const elements = new Map();
  const timers = [];
  const get = (id) => {
    if (!elements.has(id)) elements.set(id, new MockElement());
    return elements.get(id);
  };
  get('seven-filter').value = 'all';

  let now = 1_700_000_000_000;
  class MockDate extends Date {
    static now() {
      return now;
    }
  }

  const model = {
    campaign: {
      active: true,
      ended: false,
      start_at: '2026-10-31T09:00:00+08:00',
      end_at: '2026-11-30T23:59:59+08:00',
      server_time: '2026-11-01T08:00:00+08:00',
    },
    settings: {
      signin_enabled: true,
      signin_time: '00:01',
      draw_enabled: true,
      burst_count: 5,
      burst_interval: 0.2,
      retry_interval_minutes: 5,
      max_attempts: 5,
    },
    accounts: [
      {
        id: 'acc-1',
        name: '满七天号',
        phone_masked: '138****0001',
        status: 'active',
        observation: {
          eligible: true,
          checked_today: true,
          completed: true,
          claimed: false,
          days: 7,
          total_amount: 10,
          chances: 0,
        },
      },
    ],
    warning: '',
  };

  const fetch = async (url) => {
    if (url === '/api/seven-day/status') return { ok: true, text: async () => JSON.stringify(model) };
    if (url === '/api/seven-day/sms') return { ok: true, text: async () => JSON.stringify({ message: '已发送' }) };
    throw new Error('Unexpected fetch: ' + url);
  };

  vm.runInNewContext(
    fs.readFileSync(new URL('../activities/seven_day/static/seven-day.js', import.meta.url), 'utf8'),
    {
      document: {
        getElementById: get,
        createElement: (tag) => new MockElement(tag),
        createTextNode: (text) => Object.assign(new MockElement('#text'), { textContent: text }),
        querySelectorAll: () => [],
        hidden: false,
      },
      window: { addEventListener() {}, dispatchEvent() {} },
      CustomEvent: class {
        constructor(type) {
          this.type = type;
        }
      },
      fetch,
      Date: MockDate,
      setInterval(fn, ms) {
        timers.push({ fn, ms });
      },
      setTimeout() {
        return 1;
      },
      clearTimeout() {},
      requestAnimationFrame: (fn) => fn(),
    },
  );

  await flush();
  const claimBtn = walkText(get('seven-accounts'), '领红包');
  assert.ok(claimBtn);
  claimBtn.click();

  // Before requesting SMS: button must say 获取验证码 (NOT 重新获取验证码)
  assert.equal(get('seven-send-code').textContent, '获取验证码');
  assert.equal(get('seven-send-code').disabled, false);

  // Request SMS
  get('seven-send-code').click();
  await flush();
  assert.match(get('seven-send-code').textContent, /60 秒后重新获取/);
  assert.equal(get('seven-send-code').disabled, true);

  // After countdown expires: button must say 重新获取验证码
  now += 61_000;
  timers.find((t) => t.ms === 1000).fn();
  assert.equal(get('seven-send-code').textContent, '重新获取验证码');
  assert.equal(get('seven-send-code').disabled, false);
});

/* ==================== R-L02: web-checkin.js ==================== */

test('R-L02 web-checkin.js: standalone mode avoids 共享池 copy and prevents double-clicks/double-submits', async () => {
  const elements = new Map();
  const calls = [];
  const gates = {};
  const get = (id) => {
    if (!elements.has(id)) elements.set(id, new MockElement());
    return elements.get(id);
  };
  get('web-checkin-filter').value = 'all';

  const model = {
    independent: true,
    settings: { enabled: true, time: '08:00' },
    server_time: '2026-11-26T09:00:00+08:00',
    warning: '',
    accounts: [
      {
        id: 'wx-1',
        label: '微信独立号',
        phone_masked: '138****0001',
        status: 'active',
        activity_state: 'ready',
        today_signed: false,
        marked_times: 1,
        total_times: 3,
        records: [],
      },
    ],
  };

  let initialRefreshDone = false;
  const fetch = async (url, options) => {
    const body = options?.body ? JSON.parse(options.body) : undefined;
    calls.push({ url, body });
    if (url === '/api/checkin-wechat/status') {
      return { ok: true, text: async () => JSON.stringify(model) };
    }
    if (url === '/api/checkin-wechat/run') {
      if (initialRefreshDone && gates.run) {
        await new Promise((resolve) => {
          gates.run.resolve = resolve;
        });
      }
      return { ok: true, text: async () => JSON.stringify({ message: '已执行' }) };
    }
    if (url === '/api/checkin-wechat/accounts') {
      if (gates.add) {
        await new Promise((resolve) => {
          gates.add.resolve = resolve;
        });
      }
      return { ok: true, text: async () => JSON.stringify({ message: '已添加' }) };
    }
    if (url === '/api/checkin-wechat/accounts/remove') {
      if (gates.remove) {
        await new Promise((resolve) => {
          gates.remove.resolve = resolve;
        });
      }
      model.accounts = [];
      return { ok: true, text: async () => JSON.stringify({ message: '已移除' }) };
    }
    if (url === '/api/checkin-wechat/settings') {
      if (gates.settings) {
        await new Promise((resolve) => {
          gates.settings.resolve = resolve;
        });
      }
      return { ok: true, text: async () => JSON.stringify({ message: '已保存' }) };
    }
    throw new Error('Unexpected fetch: ' + url);
  };

  vm.runInNewContext(
    fs.readFileSync(new URL('../activities/wechat_checkin/static/web-checkin.js', import.meta.url), 'utf8'),
    {
      document: {
        body: { dataset: { checkinChannel: 'wechat' } },
        getElementById: get,
        createElement: (tag) => new MockElement(tag),
        querySelectorAll: () => [],
        hidden: false,
      },
      window: { addEventListener() {} },
      fetch,
      Date,
      setInterval() {},
    },
  );

  await flush();
  initialRefreshDone = true;
  calls.length = 0;

  // 1. Double-clicking 签到 while in-flight must only POST once
  gates.run = {};
  const signinBtn = walkText(get('web-checkin-accounts'), '签到');
  assert.ok(signinBtn);
  const firstClick = signinBtn.handlers.click();
  const secondClick = signinBtn.handlers.click();
  assert.equal(calls.filter((c) => c.url === '/api/checkin-wechat/run').length, 1);
  gates.run.resolve();
  await Promise.all([firstClick, secondClick]);
  await flush();
  assert.equal(calls.filter((c) => c.url === '/api/checkin-wechat/run').length, 1);

  // 2. Double-submitting add-form must only POST once
  gates.add = {};
  get('web-checkin-add-phone').value = '13800138000';
  const add1 = get('web-checkin-add-form').handlers.submit({ preventDefault() {} });
  const add2 = get('web-checkin-add-form').handlers.submit({ preventDefault() {} });
  assert.equal(calls.filter((c) => c.url === '/api/checkin-wechat/accounts').length, 1);
  gates.add.resolve();
  await Promise.all([add1, add2]);
  await flush();

  // 3. Double-submitting settings-form must only POST once
  gates.settings = {};
  get('web-checkin-enabled').checked = true;
  get('web-checkin-time').value = '08:30';
  const set1 = get('web-checkin-settings-form').handlers.submit({ preventDefault() {} });
  const set2 = get('web-checkin-settings-form').handlers.submit({ preventDefault() {} });
  assert.equal(calls.filter((c) => c.url === '/api/checkin-wechat/settings').length, 1);
  gates.settings.resolve();
  await Promise.all([set1, set2]);
  await flush();

  // 4. Open history dialog, then double-click 移除 -> only 1 remove POST & history copy must NOT reference 共享池
  walkText(get('web-checkin-accounts'), '记录').click();
  assert.equal(get('web-checkin-history').open, true);
  gates.remove = {};
  const removeBtn = walkText(get('web-checkin-accounts'), '移除');
  const rem1 = removeBtn.handlers.click();
  const rem2 = removeBtn.handlers.click();
  assert.equal(calls.filter((c) => c.url === '/api/checkin-wechat/accounts/remove').length, 1);
  gates.remove.resolve();
  await Promise.all([rem1, rem2]);
  await flush();
  assert.doesNotMatch(get('web-checkin-history-account').textContent, /共享池/);
});
