import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { streamChatMessage } from '../api/lingxiChat';
import { uploadActivityPackage } from '../api/platforms';
import { clearCsrfCache, runRechargeNow } from '../api/recharge';
import {
  ApiError,
  apiRequest,
  clearWorkspaceCsrfCache,
  resetHttpStateForTest,
} from '../core/http';

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function appendMeta(name: string, content: string): HTMLMetaElement {
  const meta = document.createElement('meta');
  meta.name = name;
  meta.content = content;
  document.head.append(meta);
  return meta;
}

function getHeader(init: RequestInit | undefined, key: string): string {
  const headers = init?.headers;
  if (!headers) return '';
  if (headers instanceof Headers) return headers.get(key) ?? '';
  if (Array.isArray(headers)) {
    const found = headers.find(([k]) => k.toLowerCase() === key.toLowerCase());
    return found?.[1] ?? '';
  }
  const record = headers as Record<string, string>;
  const matchKey = Object.keys(record).find((k) => k.toLowerCase() === key.toLowerCase());
  return matchKey ? (record[matchKey] ?? '') : '';
}

function streamResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(body, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

describe('P2 Wave 2C (R-M17 / U7): Workspace CSRF isolation & zero auto-replay', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    resetHttpStateForTest();
    clearWorkspaceCsrfCache();
    clearCsrfCache();
    document.head.innerHTML = '';
    delete document.documentElement.dataset.apiBase;
  });

  it('isolates workspace-csrf-token from /recharge csrf-token during SPA navigation in both directions', async () => {
    const wsMeta = appendMeta('workspace-csrf-token', 'ws-token-1');
    const rcMeta = appendMeta('csrf-token', 'rc-token-1');
    document.documentElement.dataset.apiBase = '/recharge';

    const seen: Array<{ url: string; csrf: string }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      seen.push({ url, csrf: getHeader(init, 'X-CSRF-Token') });
      if (url === '/api/features/coupons') return jsonResponse({ message: 'ok' });
      if (url === '/recharge/api/schedules/run-now') {
        return jsonResponse({ started: ['r-1'], skipped: [] });
      }
      if (url === '/api/csrf') return jsonResponse({ csrf_token: 'ws-token-2' });
      return jsonResponse({});
    });

    await apiRequest('/api/features/coupons', { body: { enabled: true } });
    await runRechargeNow(['r-1']);

    expect(seen).toEqual([
      { url: '/api/features/coupons', csrf: 'ws-token-1' },
      { url: '/recharge/api/schedules/run-now', csrf: 'rc-token-1' },
    ]);

    // Clearing workspace CSRF never touches /recharge's <meta name="csrf-token">
    clearWorkspaceCsrfCache();
    expect(wsMeta.getAttribute('content')).toBe('');
    expect(rcMeta.getAttribute('content')).toBe('rc-token-1');

    // Landing on /recharge/ first (only <meta name="csrf-token"> present) fetches /api/csrf single-flight
    wsMeta.remove();
    resetHttpStateForTest();
    let csrfFetches = 0;
    let releaseCsrf!: () => void;
    const csrfGate = new Promise<void>((resolve) => {
      releaseCsrf = resolve;
    });
    const postTokens: string[] = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/csrf') {
        csrfFetches += 1;
        await csrfGate;
        return jsonResponse({ csrf_token: 'ws-fetched-single-flight' });
      }
      postTokens.push(getHeader(init, 'X-CSRF-Token'));
      return jsonResponse({ message: 'ok' });
    });

    const p1 = apiRequest('/api/features/order', { body: { feature_ids: ['a'] } });
    const p2 = apiRequest('/api/access/logout', { method: 'POST', body: {} });
    await waitFor(() => expect(csrfFetches).toBe(1));
    releaseCsrf();
    await Promise.all([p1, p2]);

    expect(csrfFetches).toBe(1);
    expect(postTokens).toEqual(['ws-fetched-single-flight', 'ws-fetched-single-flight']);
    expect(rcMeta.getAttribute('content')).toBe('rc-token-1');
  });

  it('apiRequest sends X-CSRF-Token, clears cache on 403 CSRF_REJECTED without auto-replay, and succeeds on 2nd manual call', async () => {
    const wsMeta = appendMeta('workspace-csrf-token', 'stale-ws-api');
    const rcMeta = appendMeta('csrf-token', 'untouched-rc-token');

    const postCalls: Array<{ url: string; token: string }> = [];
    let csrfFetches = 0;
    let releaseRefresh!: () => void;
    const refreshGate = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/csrf') {
        csrfFetches += 1;
        await refreshGate;
        return jsonResponse({ csrf_token: 'fresh-ws-api' });
      }
      if (url === '/api/logins/logout') {
        const token = getHeader(init, 'X-CSRF-Token');
        postCalls.push({ url, token });
        if (token !== 'fresh-ws-api') {
          return jsonResponse({ error: '页面安全校验已过期，请重试。', code: 'CSRF_REJECTED' }, 403);
        }
        return jsonResponse({ message: '已退出' }, 200);
      }
      return jsonResponse({});
    });

    let caught: unknown;
    try {
      await apiRequest('/api/logins/logout', { body: { id: 'acc-1' } });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).status).toBe(403);
    expect((caught as ApiError).code).toBe('CSRF_REJECTED');
    expect(postCalls).toEqual([{ url: '/api/logins/logout', token: 'stale-ws-api' }]);
    expect(wsMeta.getAttribute('content')).toBe('');
    expect(rcMeta.getAttribute('content')).toBe('untouched-rc-token');
    expect(csrfFetches).toBe(1);

    // Finish background warmup — must NOT auto-replay POST
    releaseRefresh();
    await waitFor(() => expect(wsMeta.getAttribute('content')).toBe('fresh-ws-api'));
    expect(postCalls).toHaveLength(1);

    // Manual 2nd click uses warmed token with zero extra /api/csrf fetches
    const second = await apiRequest<{ message: string }>('/api/logins/logout', {
      body: { id: 'acc-1' },
    });
    expect(second).toEqual({ message: '已退出' });
    expect(postCalls).toEqual([
      { url: '/api/logins/logout', token: 'stale-ws-api' },
      { url: '/api/logins/logout', token: 'fresh-ws-api' },
    ]);
    expect(csrfFetches).toBe(1);
  });

  it('uploadActivityPackage attaches X-CSRF-Token, handles 403 CSRF_REJECTED with zero auto-replay, and succeeds on 2nd click', async () => {
    const wsMeta = appendMeta('workspace-csrf-token', 'stale-upload-csrf');
    const file = new File([new Uint8Array([80, 75, 5, 6])], 'plugin.zip', {
      type: 'application/zip',
    });

    const uploadCalls: Array<{ token: string; contentType: string }> = [];
    let csrfFetches = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/csrf') {
        csrfFetches += 1;
        return jsonResponse({ csrf_token: 'fresh-upload-csrf' });
      }
      if (url === '/api/platforms/packages') {
        const token = getHeader(init, 'X-CSRF-Token');
        uploadCalls.push({ token, contentType: getHeader(init, 'Content-Type') });
        if (token !== 'fresh-upload-csrf') {
          return jsonResponse({ error: '页面安全校验已过期，请重试。', code: 'CSRF_REJECTED' }, 403);
        }
        return jsonResponse({ message: '导入成功' }, 201);
      }
      return jsonResponse({});
    });

    await expect(uploadActivityPackage(file)).rejects.toMatchObject({
      name: 'ApiError',
      status: 403,
      code: 'CSRF_REJECTED',
    });

    expect(uploadCalls).toEqual([{ token: 'stale-upload-csrf', contentType: 'application/zip' }]);
    await waitFor(() => expect(wsMeta.getAttribute('content')).toBe('fresh-upload-csrf'));
    expect(uploadCalls).toHaveLength(1);
    expect(csrfFetches).toBe(1);

    const res = await uploadActivityPackage(file);
    expect(res).toEqual({ message: '导入成功' });
    expect(uploadCalls).toEqual([
      { token: 'stale-upload-csrf', contentType: 'application/zip' },
      { token: 'fresh-upload-csrf', contentType: 'application/zip' },
    ]);
    expect(csrfFetches).toBe(1);
  });

  it('streamChatMessage attaches X-CSRF-Token, handles 403 CSRF_REJECTED without auto-replay, and streams on 2nd manual send', async () => {
    const wsMeta = appendMeta('workspace-csrf-token', 'stale-chat-csrf');
    const chatTokens: string[] = [];
    let csrfFetches = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/csrf') {
        csrfFetches += 1;
        return jsonResponse({ csrf_token: 'fresh-chat-csrf' });
      }
      if (url === '/api/chat') {
        const token = getHeader(init, 'X-CSRF-Token');
        chatTokens.push(token);
        if (token !== 'fresh-chat-csrf') {
          return jsonResponse({ error: '页面安全校验已过期，请重试。', code: 'CSRF_REJECTED' }, 403);
        }
        return streamResponse([
          'data: {"type":"delta","text":"你好"}\n\n',
          'data: {"type":"done"}\n\n',
        ]);
      }
      return jsonResponse({});
    });

    const controller1 = new AbortController();
    const events: unknown[] = [];
    await expect(
      streamChatMessage({ message: '查话费', login_id: 'acc-1' }, controller1.signal, (ev) =>
        events.push(ev),
      ),
    ).rejects.toMatchObject({
      name: 'ApiError',
      status: 403,
      code: 'CSRF_REJECTED',
    });

    expect(chatTokens).toEqual(['stale-chat-csrf']);
    await waitFor(() => expect(wsMeta.getAttribute('content')).toBe('fresh-chat-csrf'));
    expect(chatTokens).toHaveLength(1);
    expect(csrfFetches).toBe(1);

    const controller2 = new AbortController();
    const ended = await streamChatMessage(
      { message: '查话费', login_id: 'acc-1' },
      controller2.signal,
      (ev) => events.push(ev),
    );
    expect(ended).toBe(true);
    expect(chatTokens).toEqual(['stale-chat-csrf', 'fresh-chat-csrf']);
    expect(events).toEqual([{ type: 'delta', text: '你好' }, { type: 'done' }]);
    expect(csrfFetches).toBe(1);
  });

  it('skips /api/csrf on GET requests and attaches X-CSRF-Token on PUT/PATCH/DELETE methods', async () => {
    const calls: Array<{ url: string; method: string; csrf: string }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = (init?.method ?? 'GET').toUpperCase();
      calls.push({ url, method, csrf: getHeader(init, 'X-CSRF-Token') });
      if (url === '/api/csrf') return jsonResponse({ csrf_token: 'method-csrf-token' });
      return jsonResponse({ ok: true });
    });

    await apiRequest('/api/platforms');
    expect(calls).toEqual([{ url: '/api/platforms', method: 'GET', csrf: '' }]);

    await apiRequest('/api/features/demo', { method: 'PUT', body: { enabled: true } });
    await apiRequest('/api/features/demo', { method: 'PATCH', body: { enabled: false } });
    await apiRequest('/api/features/demo', { method: 'DELETE' });

    expect(calls).toEqual([
      { url: '/api/platforms', method: 'GET', csrf: '' },
      { url: '/api/csrf', method: 'GET', csrf: '' },
      { url: '/api/features/demo', method: 'PUT', csrf: 'method-csrf-token' },
      { url: '/api/features/demo', method: 'PATCH', csrf: 'method-csrf-token' },
      { url: '/api/features/demo', method: 'DELETE', csrf: 'method-csrf-token' },
    ]);
  });

  it('static/workspace.js fetch wrapper injects workspace CSRF, skips /recharge & cross-origin, and clears on 403 without replay', async () => {
    const workspaceJsPath = path.resolve(process.cwd(), '../static/workspace.js');
    const source = fs.readFileSync(workspaceJsPath, 'utf8');
    const boundary = source.slice(
      source.indexOf('  const currentFeature='),
      source.indexOf('  const localHost='),
    );
    const wsMeta = appendMeta('workspace-csrf-token', 'legacy-ws-token');
    const rcMeta = appendMeta('csrf-token', 'legacy-rc-token');

    const sent: Array<{ url: string; csrf: string }> = [];
    let csrfFetches = 0;

    const underlyingFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = typeof input === 'string' ? input : input.toString();
      sent.push({ url, csrf: getHeader(init, 'X-CSRF-Token') });
      if (url === '/api/csrf') {
        csrfFetches += 1;
        return jsonResponse({ csrf_token: 'legacy-ws-refreshed' });
      }
      if (url === '/api/daily-gold/run') {
        const tok = getHeader(init, 'X-CSRF-Token');
        if (tok !== 'legacy-ws-refreshed') {
          return jsonResponse({ error: 'expired', code: 'CSRF_REJECTED' }, 403);
        }
        return jsonResponse({ ok: true });
      }
      return jsonResponse({ ok: true });
    };

    const sandboxWindow: { fetch: typeof underlyingFetch; __lingxiWorkspaceFetchWrapped__?: boolean } = {
      fetch: underlyingFetch,
    };
    vm.runInNewContext(boundary, {
      page: 'daily-gold',
      document,
      window: sandboxWindow,
      location: {
        origin: 'http://127.0.0.1:5500',
        href: 'http://127.0.0.1:5500/daily-gold',
        pathname: '/daily-gold',
        search: '',
        reload() {},
        replace() {},
      },
      URL,
      Headers,
      Request,
    });

    // 1. /recharge/ POST must NOT receive workspace-csrf-token
    await sandboxWindow.fetch('/recharge/api/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    // 2. Cross-origin POST must NOT receive workspace-csrf-token
    await sandboxWindow.fetch('https://evil.example/steal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    // 3. Same-origin activity POST gets workspace-csrf-token, receives 403 CSRF_REJECTED, clears & warms without replay
    const rejected = await sandboxWindow.fetch('/api/daily-gold/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(rejected.status).toBe(403);
    expect(await rejected.json()).toEqual({ error: 'expired', code: 'CSRF_REJECTED' });
    await waitFor(() => expect(wsMeta.getAttribute('content')).toBe('legacy-ws-refreshed'));
    expect(rcMeta.getAttribute('content')).toBe('legacy-rc-token');
    expect(csrfFetches).toBe(1);

    // 4. Manual 2nd POST succeeds with refreshed workspace token
    const retried = await sandboxWindow.fetch('/api/daily-gold/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(retried.status).toBe(200);

    expect(sent).toEqual([
      { url: '/recharge/api/refresh', csrf: '' },
      { url: 'https://evil.example/steal', csrf: '' },
      { url: '/api/daily-gold/run', csrf: 'legacy-ws-token' },
      { url: '/api/csrf', csrf: '' },
      { url: '/api/daily-gold/run', csrf: 'legacy-ws-refreshed' },
    ]);
  });
});
