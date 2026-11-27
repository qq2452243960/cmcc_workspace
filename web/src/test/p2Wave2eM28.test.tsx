import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LingxiTask } from '../api/lingxi';
import { setRuntimePageContext } from '../core/meta';
import { WorkspaceProviders } from '../core/providers';
import { FeatureDisabledPage } from '../entries/feature-disabled';
import {
  LINGXI_ACTIVE_POLL_MS,
  LINGXI_IDLE_POLL_MS,
  LingxiTasksPage,
  computeLingxiPollIntervalMs,
} from '../pages/lingxi-tasks/LingxiTasksPage';
import { WorkspaceShell } from '../shell/WorkspaceShell';

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function flushMicrotasks(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

function installPageMeta(page: Record<string, unknown>, features: unknown[] = []) {
  document.head.innerHTML = '';
  const pageMeta = document.createElement('meta');
  pageMeta.name = 'workspace-page';
  pageMeta.content = JSON.stringify(page);
  document.head.append(pageMeta);

  const nonceMeta = document.createElement('meta');
  nonceMeta.name = 'workspace-csp-nonce';
  nonceMeta.content = 'wave2e-m28-nonce';
  document.head.append(nonceMeta);

  const featuresMeta = document.createElement('meta');
  featuresMeta.name = 'workspace-features';
  featuresMeta.content = JSON.stringify(features);
  document.head.append(featuresMeta);

  const networkMeta = document.createElement('meta');
  networkMeta.name = 'workspace-network';
  networkMeta.content = JSON.stringify({
    active: { ipv4: true, ipv6: false },
    listening: { ipv4: ['http://127.0.0.1:5500/'], ipv6: [] },
  });
  document.head.append(networkMeta);
}

function makeTask(overrides: Partial<LingxiTask> = {}): LingxiTask {
  return {
    id: 'task-1',
    login_id: 'acc-1',
    account_name: '测试主号',
    phone_masked: '138****0001',
    account_status: 'active',
    enabled: true,
    state: 'waiting',
    content: '查询本月话费余额',
    run_at: '2026-11-27T12:00:00+08:00',
    next_run_at: '2026-11-27T12:00:00+08:00',
    repeat_count: 1,
    interval: 1,
    weekly: false,
    sent_count: 0,
    success_count: 0,
    queued_count: 0,
    last_reply: null,
    message: '等待执行',
    attempts: [],
    history: [],
    created_at: '2026-11-27T09:00:00+08:00',
    updated_at: '2026-11-27T09:00:00+08:00',
    ...overrides,
  };
}

interface ManifestChunk {
  file: string;
  name?: string;
  imports?: string[];
  css?: string[];
}

function collectManifestClosure(
  manifest: Record<string, ManifestChunk>,
  entry: string,
): { keys: string[]; files: string[] } {
  const seen = new Set<string>();
  const keys: string[] = [];
  const files: string[] = [];
  const walk = (key: string) => {
    if (seen.has(key)) return;
    seen.add(key);
    const chunk = manifest[key];
    if (!chunk) return;
    for (const imp of chunk.imports ?? []) {
      walk(imp);
    }
    keys.push(key);
    if (chunk.file) files.push(chunk.file);
  };
  walk(entry);
  return { keys, files };
}

describe('P2 Wave 2E R-M28 regressions', () => {
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    document.head.innerHTML = '';
    setRuntimePageContext(null);
    window.localStorage.clear();
    window.sessionStorage.clear();
    delete document.documentElement.dataset.theme;
    delete document.documentElement.dataset.sidebar;
    window.history.replaceState({}, '', '/');
    consoleErrorSpy = vi.spyOn(console, 'error');
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    const actWarnings = consoleErrorSpy.mock.calls
      .map((args: unknown[]) => args.map(String).join(' '))
      .filter((msg: string) => msg.includes('not wrapped in act'));
    expect(actWarnings).toEqual([]);
    vi.restoreAllMocks();
    document.head.innerHTML = '';
    setRuntimePageContext(null);
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it('R-M28: FeatureDisabledPage renders lightweight semantic card with zero antd DOM and theme switching', () => {
    installPageMeta({
      routeKey: 'feature-disabled',
      workspace: 'feature-disabled',
      feature: '',
      featureTitle: '我的卡券',
      featureId: 'coupons',
    });

    const { container } = render(<FeatureDisabledPage />);

    expect(screen.getByRole('main')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: '我的卡券已关闭' })).toBeInTheDocument();
    expect(screen.getByText(/后台任务与业务请求已暂停/)).toBeInTheDocument();

    const platformsLink = screen.getByRole('link', { name: '前往平台管理开启' });
    expect(platformsLink).toHaveAttribute('href', '/platforms#feature-settings');

    const homeLink = screen.getByRole('link', { name: '返回工作台' });
    expect(homeLink).toHaveAttribute('href', '/');

    // Zero Ant Design classes or shell wrappers
    expect(container.querySelector('[class*="ant-"]')).toBeNull();

    // Theme switching via useWorkspaceTheme works without WorkspaceProviders
    expect(document.documentElement.dataset.theme).toBe('light');
    fireEvent.click(screen.getByRole('button', { name: '深色' }));
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(window.localStorage.getItem('workspace-theme')).toBe('dark');

    fireEvent.click(screen.getByRole('button', { name: '浅色' }));
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(window.localStorage.getItem('workspace-theme')).toBe('light');
  });

  it('R-M28: feature-disabled has zero antd/shell imports in source and built manifest; p0-sandbox is omitted by default', () => {
    const entrySource = readFileSync(
      resolve(__dirname, '../entries/feature-disabled.tsx'),
      'utf8',
    );
    expect(entrySource).not.toMatch(/from\s+['"]antd['"]/);
    expect(entrySource).not.toMatch(/from\s+['"]@ant-design/);
    expect(entrySource).not.toMatch(/WorkspaceProviders|WorkspaceShell/);
    expect(entrySource).toMatch(/from\s+['"]\.\.\/core\/themeBase['"]/);

    const manifestPath = resolve(__dirname, '../../../static/ui/.vite/manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, ManifestChunk>;

    // Default production build never emits p0-sandbox
    expect(manifest['src/entries/p0-sandbox.tsx']).toBeUndefined();
    expect(Object.keys(manifest).some((k) => k.includes('p0-sandbox'))).toBe(false);

    // feature-disabled closure has zero vendor-antd / workspace-shell / workspace-providers
    const disabledClosure = collectManifestClosure(manifest, 'src/entries/feature-disabled.tsx');
    expect(disabledClosure.files.length).toBeGreaterThan(0);
    for (const forbidden of [
      'vendor-antd',
      'vendor-rc',
      'vendor-cssinjs',
      'vendor-icons',
      'vendor-table',
      'workspace-providers',
      'workspace-shell',
    ]) {
      expect(
        disabledClosure.files.some((f) => f.includes(forbidden)),
        `feature-disabled must not reference ${forbidden}: ${disabledClosure.files.join(', ')}`,
      ).toBe(false);
    }

    // /access still has zero vendor-antd / workspace-shell references
    const accessClosure = collectManifestClosure(manifest, 'src/entries/access.tsx');
    expect(accessClosure.files.some((f) => f.includes('vendor-antd'))).toBe(false);
    expect(accessClosure.files.some((f) => f.includes('workspace-shell'))).toBe(false);

    // vendor-antd is split cleanly into non-circular chunks
    const manifestFiles = Object.values(manifest).map((c) => c.file);
    expect(manifestFiles.some((f) => f.includes('vendor-antd-'))).toBe(true);
    expect(manifestFiles.some((f) => f.includes('vendor-cssinjs-'))).toBe(true);
    expect(manifestFiles.some((f) => f.includes('vendor-icons-'))).toBe(true);
    expect(manifestFiles.some((f) => f.includes('vendor-table-'))).toBe(true);
    expect(manifestFiles.some((f) => f.includes('vendor-rc-'))).toBe(true);

    // Verify static import graph has zero cycles
    const visitState = new Map<string, number>();
    const cycles: string[][] = [];
    const dfs = (key: string, stack: string[]) => {
      visitState.set(key, 1);
      for (const imp of manifest[key]?.imports ?? []) {
        if (visitState.get(imp) === 1) {
          cycles.push([...stack, key, imp]);
        } else if (!visitState.get(imp)) {
          dfs(imp, [...stack, key]);
        }
      }
      visitState.set(key, 2);
    };
    for (const key of Object.keys(manifest)) {
      if (!visitState.get(key)) dfs(key, []);
    }
    expect(cycles).toEqual([]);
  });

  it('R-M28: computeLingxiPollIntervalMs returns 2000ms when active or due within 60s and 10000ms when idle', () => {
    const now = Date.parse('2026-11-27T10:00:00+08:00');
    const idleSettings = { running: 0, queued: 0 };

    expect(computeLingxiPollIntervalMs([], idleSettings, now)).toBe(LINGXI_IDLE_POLL_MS);
    expect(
      computeLingxiPollIntervalMs(
        [makeTask({ enabled: false, state: 'completed', next_run_at: '2026-11-27T09:59:00+08:00' })],
        idleSettings,
        now,
      ),
    ).toBe(LINGXI_IDLE_POLL_MS);
    expect(
      computeLingxiPollIntervalMs(
        [makeTask({ enabled: true, state: 'waiting', next_run_at: '2026-11-27T10:01:01+08:00' })],
        idleSettings,
        now,
      ),
    ).toBe(LINGXI_IDLE_POLL_MS);

    // Exactly 60s away or closer -> 2000ms
    expect(
      computeLingxiPollIntervalMs(
        [makeTask({ enabled: true, state: 'waiting', next_run_at: '2026-11-27T10:01:00+08:00' })],
        idleSettings,
        now,
      ),
    ).toBe(LINGXI_ACTIVE_POLL_MS);
    expect(
      computeLingxiPollIntervalMs(
        [makeTask({ enabled: true, state: 'waiting', next_run_at: '2026-11-27T10:00:25+08:00' })],
        idleSettings,
        now,
      ),
    ).toBe(LINGXI_ACTIVE_POLL_MS);

    // Active task state or settings.running/queued -> 2000ms
    expect(
      computeLingxiPollIntervalMs([makeTask({ state: 'running' })], idleSettings, now),
    ).toBe(LINGXI_ACTIVE_POLL_MS);
    expect(computeLingxiPollIntervalMs([], { running: 1, queued: 0 }, now)).toBe(
      LINGXI_ACTIVE_POLL_MS,
    );
    expect(computeLingxiPollIntervalMs([], { running: 0, queued: 2 }, now)).toBe(
      LINGXI_ACTIVE_POLL_MS,
    );
  });

  it('R-M28: LingxiTasksPage backs off to 10000ms when idle and switches immediately to 2000ms when active, due <=60s, or after saving a near-term task', async () => {
    vi.useFakeTimers();
    const baseTime = Date.parse('2026-11-27T10:00:00+08:00');
    vi.setSystemTime(baseTime);

    installPageMeta({ routeKey: 'lingxi-tasks', workspace: 'lingxi-tasks', feature: 'lingxi' }, [
      {
        id: 'lingxi',
        title: '灵犀对话',
        home: '/lingxi',
        enabled: true,
        state: 'running',
        temporary: false,
        active: true,
        can_delete: false,
        navigation: 'main',
      },
    ]);

    let taskPollCount = 0;
    let currentTasks: LingxiTask[] = [
      makeTask({
        id: 'task-far',
        enabled: true,
        state: 'waiting',
        run_at: '2026-11-27T12:00:00+08:00',
        next_run_at: '2026-11-27T12:00:00+08:00',
      }),
    ];
    let currentSettings = { concurrency: 256, running: 0, queued: 0 };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/lingxi/tasks') {
        taskPollCount += 1;
        return jsonResponse({
          tasks: currentTasks,
          warning: '',
          server_time: new Date(Date.now()).toISOString(),
          settings: currentSettings,
        });
      }
      if (url === '/api/logins') {
        return jsonResponse({
          accounts: [
            {
              id: 'acc-1',
              name: '测试主号',
              phone_masked: '138****0001',
              logged_in: true,
              status: 'active',
              message: '已登录',
            },
          ],
          active_id: 'acc-1',
          storage: 'sqlite',
          warning: '',
        });
      }
      if (url === '/api/lingxi/tasks/save') {
        // Simulate saving a newly created task due in 30 seconds
        const soonIso = new Date(Date.now() + 30_000).toISOString();
        currentTasks = [
          ...currentTasks,
          makeTask({
            id: 'task-created-soon',
            enabled: true,
            state: 'waiting',
            run_at: soonIso,
            next_run_at: soonIso,
          }),
        ];
        return jsonResponse({ ids: ['task-created-soon'], message: '已保存灵犀定时发送任务' });
      }
      if (url === '/api/features') {
        return jsonResponse({ features: [] });
      }
      if (url === '/api/navigation/issues') {
        return jsonResponse({
          counts: {},
          coupon_reminders: { accounts: {}, total: 0 },
          member_benefit_counts: {},
          net_age_counts: {},
          checked_at: new Date(Date.now()).toISOString(),
        });
      }
      if (url === '/api/updates') {
        return jsonResponse({
          current_version: '2.1.0',
          platform: 'source',
          available: false,
          checking: false,
          checked_at: 0,
          next_check_at: 0,
          error: '',
          retry_after: 0,
          release: null,
          recommended: null,
          releases_url: '',
        });
      }
      return jsonResponse({});
    });

    await act(async () => {
      render(
        <WorkspaceProviders nonce="m28-tasks" motion={false}>
          <LingxiTasksPage />
        </WorkspaceProviders>,
      );
      await flushMicrotasks(8);
    });

    expect(taskPollCount).toBe(1);

    // 1. Idle (task is 2h away): no poll after 8000ms, polls at 10000ms
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8000);
      await flushMicrotasks(6);
    });
    expect(taskPollCount).toBe(1);

    // On the 10s poll, transition task into active 'running' state
    currentTasks = [makeTask({ id: 'task-far', enabled: true, state: 'running' })];
    currentSettings = { concurrency: 256, running: 1, queued: 0 };

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
      await flushMicrotasks(6);
    });
    expect(taskPollCount).toBe(2);

    // 2. Active task -> polls every 2000ms
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
      await flushMicrotasks(6);
    });
    expect(taskPollCount).toBe(3);

    // Transition back to idle (completed)
    currentTasks = [makeTask({ id: 'task-far', enabled: false, state: 'completed' })];
    currentSettings = { concurrency: 256, running: 0, queued: 0 };

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
      await flushMicrotasks(6);
    });
    expect(taskPollCount).toBe(4);

    // 3. Idle again: 6000ms passes with 0 polls
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
      await flushMicrotasks(6);
    });
    expect(taskPollCount).toBe(4);

    // 4. User creates/saves a task due in 30s while idle -> refreshes & immediately switches to 2000ms
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /新建任务/ }));
      await flushMicrotasks(8);
    });
    const contentInput = screen.getByLabelText('定制内容');
    await act(async () => {
      fireEvent.change(contentInput, { target: { value: '即将触发的任务' } });
      await flushMicrotasks(4);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '保存预约' }));
      await flushMicrotasks(10);
    });
    expect(taskPollCount).toBe(5);

    // Verify immediate switch to 2000ms polling (without waiting 10s)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
      await flushMicrotasks(6);
    });
    expect(taskPollCount).toBe(6);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
      await flushMicrotasks(6);
    });
    expect(taskPollCount).toBe(7);
  });

  it('R-M28: WorkspaceShell polls features at 30000ms and issues at 20000ms while preserving R-L02 events and focus dedup', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-27T10:00:00+08:00'));

    installPageMeta({ routeKey: 'home', workspace: 'home', feature: '' }, [
      {
        id: 'coupons',
        title: '我的卡券',
        home: '/coupons',
        enabled: true,
        state: 'running',
        temporary: false,
        active: true,
        can_delete: false,
        navigation: 'main',
      },
    ]);

    let featuresCalls = 0;
    let issuesCalls = 0;
    const netAgeEvents: unknown[] = [];
    const onNetAge = (event: Event) => {
      netAgeEvents.push((event as CustomEvent).detail);
    };
    window.addEventListener('net-age-counts-updated', onNetAge);

    try {
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url === '/api/features') {
          featuresCalls += 1;
          return jsonResponse({
            features: [
              {
                id: 'coupons',
                title: '我的卡券',
                home: '/coupons',
                enabled: true,
                state: 'running',
                temporary: false,
                active: true,
                can_delete: false,
                navigation: 'main',
              },
            ],
          });
        }
        if (url === '/api/navigation/issues') {
          issuesCalls += 1;
          return jsonResponse({
            counts: { accounts: 0 },
            coupon_reminders: { accounts: {}, total: 0 },
            member_benefit_counts: {},
            net_age_counts: { 'acc-1': issuesCalls },
            checked_at: new Date(Date.now()).toISOString(),
          });
        }
        if (url === '/api/updates') {
          return jsonResponse({
            current_version: '2.1.0',
            platform: 'source',
            available: false,
            checking: false,
            checked_at: 0,
            next_check_at: 0,
            error: '',
            retry_after: 0,
            release: null,
            recommended: null,
            releases_url: '',
          });
        }
        return jsonResponse({});
      });

      await act(async () => {
        render(
          <WorkspaceProviders nonce="m28-shell" motion={false}>
            <WorkspaceShell title="测试页">
              <div>shell body</div>
            </WorkspaceShell>
          </WorkspaceProviders>,
        );
        await flushMicrotasks(8);
      });

      // Initial mount: features hydrated from meta (0 calls), issues fetched once
      expect(featuresCalls).toBe(0);
      expect(issuesCalls).toBe(1);
      expect(netAgeEvents).toEqual([{ 'acc-1': 1 }]);

      // At 15000ms: neither poll has fired (old 10s/15s intervals are relaxed)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15000);
        await flushMicrotasks(6);
      });
      expect(featuresCalls).toBe(0);
      expect(issuesCalls).toBe(1);

      // At 20000ms: issues poll fires once, features still 0
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
        await flushMicrotasks(6);
      });
      expect(featuresCalls).toBe(0);
      expect(issuesCalls).toBe(2);
      expect(netAgeEvents).toEqual([{ 'acc-1': 1 }, { 'acc-1': 2 }]);

      // At 30000ms: features poll fires once, issues still 2
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10000);
        await flushMicrotasks(6);
      });
      expect(featuresCalls).toBe(1);
      expect(issuesCalls).toBe(2);

      // At 40000ms: issues poll fires again (3), features still 1
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10000);
        await flushMicrotasks(6);
      });
      expect(featuresCalls).toBe(1);
      expect(issuesCalls).toBe(3);

      // At 60000ms: features fires again (2), issues fires again (4)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20000);
        await flushMicrotasks(6);
      });
      expect(featuresCalls).toBe(2);
      expect(issuesCalls).toBe(4);

      // R-L02 focus dedup within 500ms after visibilitychange remains intact
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
        await flushMicrotasks(6);
      });
      expect(issuesCalls).toBe(5);

      await act(async () => {
        vi.advanceTimersByTime(200);
        window.dispatchEvent(new Event('focus'));
        await flushMicrotasks(6);
      });
      expect(issuesCalls).toBe(5);
    } finally {
      window.removeEventListener('net-age-counts-updated', onNetAge);
    }
  });
});
