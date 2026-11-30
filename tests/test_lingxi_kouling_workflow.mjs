import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

class MockClassList {
  constructor(initial = '') {
    this.set = new Set(initial.split(/\s+/).filter(Boolean));
  }
  add(...names) { names.forEach((n) => this.set.add(n)); }
  remove(...names) { names.forEach((n) => this.set.delete(n)); }
  toggle(name, force) {
    if (force === undefined) {
      if (this.set.has(name)) { this.set.delete(name); return false; }
      this.set.add(name); return true;
    }
    if (force) this.set.add(name); else this.set.delete(name);
    return !!force;
  }
  contains(name) { return this.set.has(name); }
}

class MockElement {
  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase();
    this.textContent = '';
    this.value = '';
    this.checked = false;
    this.hidden = false;
    this.disabled = false;
    this.open = false;
    this.children = [];
    this.attributes = new Map();
    this.dataset = {};
    this.classList = new MockClassList();
    this.listeners = new Map();
    this._className = '';
  }
  get className() { return this._className; }
  set className(v) { this._className = String(v); this.classList = new MockClassList(this._className); }
  setAttribute(k, v) { this.attributes.set(k, String(v)); }
  getAttribute(k) { return this.attributes.get(k) ?? null; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = [...nodes]; }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  dispatch(type, event = {}) {
    for (const fn of this.listeners.get(type) || []) fn(event);
  }
  showModal() { this.open = true; }
  close() { this.open = false; }
  getBoundingClientRect() { return { top: 100, left: 100, width: 300, height: 200 }; }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 25));

test('lingxi-kouling.js: handles non-JSON 502 HTML, pending claim lockout, Safari dialog fallback, switch fallback, and accounts-changed catchup', async () => {
  const source = fs.readFileSync(
    new URL('../activities/lingxi_kouling/static/lingxi-kouling.js', import.meta.url),
    'utf8',
  );

  // 1) Non-JSON 502 error does not leak SyntaxError
  {
    const elements = new Map();
    const get = (id) => {
      if (!elements.has(id)) elements.set(id, new MockElement());
      return elements.get(id);
    };
    vm.runInNewContext(source, {
      document: {
        getElementById: get,
        createElement: (tag) => new MockElement(tag),
        querySelectorAll: () => [],
        hidden: false,
      },
      window: { addEventListener() {} },
      navigator: {},
      HTMLDialogElement: { prototype: {} },
      HTMLInputElement: { prototype: {} },
      fetch: async () => ({
        ok: false,
        status: 502,
        text: async () => '<html>502 Bad Gateway</html>',
      }),
      Intl,
      Date,
      setInterval() {},
    });
    await flush();
    assert.equal(get('kouling-feedback').hidden, false);
    assert.match(get('kouling-feedback').textContent, /HTTP 502/);
    assert.doesNotMatch(get('kouling-feedback').textContent, /SyntaxError|Unexpected token/i);
  }

  // 2) Pending intent disables claim button; Safari closedby fallback closes dialog on outside click;
  //    switch fallback sets role="switch"; accounts-changed queues refresh cleanly.
  {
    const elements = new Map();
    const get = (id) => {
      if (!elements.has(id)) elements.set(id, new MockElement());
      return elements.get(id);
    };
    const windowListeners = new Map();
    const calls = [];
    let pendingState = true;

    const fetch = async (url, opts) => {
      calls.push({ url, body: opts?.body ? JSON.parse(opts.body) : null });
      if (url.endsWith('/status')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            server_time: '2026-11-30T10:00:00+08:00',
            warning: '',
            settings: {
              enabled: true,
              fetch_time: '09:00:00',
              submit_time: '09:59:50',
              repeat_count: 8,
              interval: 2,
            },
            campaign: { title: '灵犀口令红包', component_id: 'cmp-1', rules: '活动规则' },
            accounts: [
              {
                id: 'acc-1',
                name: '测试号',
                phone_masked: '138****0001',
                status: 'active',
                running: false,
                refreshing: false,
                pending: pendingState,
                pending_detail: pendingState ? { word: '灵犀口令' } : null,
                saved_word: pendingState ? null : { date: '2026-11-30', word: '灵犀口令', token_ready: true },
                records: [{ at: '2026-11-30T10:00:00+08:00', state: 'uncertain', message: '待核实' }],
                observation: {
                  queried_at: '2026-11-30T10:00:00+08:00',
                  code: 'SUCCESS',
                  state_label: '当前口令已发布',
                  word: '灵犀口令',
                  next_hint: '',
                  win_records: [],
                  history_records: [{ prizeName: '1元券', winTime: '2026-11-29T10:00:00+08:00' }],
                },
              },
            ],
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ queued: 1, message: '已安排查询。' }),
      };
    };

    vm.runInNewContext(source, {
      document: {
        getElementById: get,
        createElement: (tag) => new MockElement(tag),
        querySelectorAll: () => [],
        hidden: false,
      },
      window: {
        addEventListener(type, fn) {
          windowListeners.set(type, fn);
        },
      },
      navigator: {},
      HTMLDialogElement: { prototype: {} }, // Simulate Safari without closedBy
      HTMLInputElement: { prototype: {} },  // Simulate browser without native switch
      fetch,
      Intl,
      Date,
      setInterval() {},
    });

    await flush();
    assert.equal(get('kouling-enabled').getAttribute('role'), 'switch');
    assert.equal(get('kouling-claim').disabled, true);
    assert.equal(get('kouling-burst').disabled, true);
    assert.match(get('kouling-claim').textContent, /待核实/);
    assert.equal(get('kouling-word').textContent, '灵犀口令');

    // Open settings dialog and verify second-precision values + Safari outside-click fallback
    const dialog = get('kouling-settings');
    get('kouling-settings-open').dispatch('click');
    assert.equal(dialog.open, true);
    assert.equal(get('kouling-fetch-time').value, '09:00:00');
    assert.equal(get('kouling-submit-time').value, '09:59:50');
    assert.equal(get('kouling-repeat-count').value, '8');
    assert.equal(get('kouling-interval').value, '2');
    // Inside click stays open
    dialog.dispatch('click', { target: dialog, clientX: 150, clientY: 150 });
    assert.equal(dialog.open, true);
    // Outside backdrop click closes
    dialog.dispatch('click', { target: dialog, clientX: 20, clientY: 20 });
    assert.equal(dialog.open, false);

    // Clear pending and trigger accounts-changed -> refreshes active account and enables claim & burst
    pendingState = false;
    const beforeCalls = calls.length;
    await windowListeners.get('accounts-changed')();
    await flush();
    const afterCalls = calls.slice(beforeCalls);
    assert.ok(afterCalls.some((c) => c.url.endsWith('/run') && c.body?.kind === 'refresh'));
    assert.equal(get('kouling-claim').disabled, false);
    assert.equal(get('kouling-burst').disabled, false);
  }
});
