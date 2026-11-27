import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { runNetAgeSurpriseAuto } from '../api/netAge';
import type { NetAgeSurpriseRunResponse } from '../api/netAge';
import { clearCsrfCache } from '../api/recharge';
import type { AccountPublic } from '../api/types';
import { AccountManagerCore } from '../components/AccountManagerCore';
import { WORKSPACE_EVENTS } from '../core/events';
import { setRuntimePageContext } from '../core/meta';
import { WorkspaceProviders } from '../core/providers';
import { MemberBenefitsPage } from '../pages/member-benefits/MemberBenefitsPage';
import { RechargePage } from '../pages/recharge/RechargePage';
import { WorkspaceApp } from '../shell/WorkspaceApp';
import { WorkspaceShell } from '../shell/WorkspaceShell';

const mockState = vi.hoisted(() => ({
  platformImportCalls: 0,
}));

vi.mock('../pages/platforms/PlatformsPage', () => ({
  get PlatformsPage() {
    mockState.platformImportCalls += 1;
    if (mockState.platformImportCalls === 1) {
      throw new Error('Failed to fetch dynamically imported module: PlatformsPage');
    }
    return function RecoveredPlatformsPage() {
      return <div>PLATFORMS_RECOVERED_CONTENT</div>;
    };
  },
}));

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function commonShellMocks(url: string): Response | null {
  if (url === '/api/features') return jsonResponse({ features: [], default_order: [] });
  if (url === '/api/navigation/issues') {
    return jsonResponse({
      counts: {},
      coupon_reminders: { accounts: {}, total: 0 },
      member_benefit_counts: {},
      net_age_counts: {},
      checked_at: '',
    });
  }
  if (url === '/api/updates') {
    return jsonResponse({
      current_version: '1.0.0',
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
  if (url === '/api/network' || url.startsWith('/api/network/status')) {
    return jsonResponse({
      managed: true,
      port: 5500,
      port_editable: true,
      applying: false,
      local: ['http://127.0.0.1:5500/'],
      settings: { ipv4: true, ipv6: false },
      active: { ipv4: true, ipv6: false },
      listening: { ipv4: ['http://127.0.0.1:5500/'], ipv6: [] },
    });
  }
  return null;
}

function installPageMeta(page: Record<string, unknown>, extra?: { csrf?: string; apiBase?: string }) {
  document.head.innerHTML = '';
  const pageMeta = document.createElement('meta');
  pageMeta.name = 'workspace-page';
  pageMeta.content = JSON.stringify(page);
  document.head.append(pageMeta);

  const nonceMeta = document.createElement('meta');
  nonceMeta.name = 'workspace-csp-nonce';
  nonceMeta.content = 'wave2da-nonce';
  document.head.append(nonceMeta);

  const netMeta = document.createElement('meta');
  netMeta.name = 'workspace-network';
  netMeta.content = JSON.stringify({
    active: { ipv4: true, ipv6: false },
    listening: { ipv4: ['http://127.0.0.1:5500/'], ipv6: [] },
  });
  document.head.append(netMeta);

  if (extra?.csrf) {
    const csrfMeta = document.createElement('meta');
    csrfMeta.name = 'csrf-token';
    csrfMeta.content = extra.csrf;
    document.head.append(csrfMeta);
  }
  if (extra?.apiBase) {
    document.documentElement.dataset.apiBase = extra.apiBase;
  }
}

async function flushMicrotasks(rounds = 10): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

function buttonsByExactText(label: string): HTMLButtonElement[] {
  const normalized = label.replace(/\s+/g, '');
  return [...document.querySelectorAll<HTMLButtonElement>('button')].filter(
    (btn) => btn.textContent?.replace(/\s+/g, '') === normalized,
  );
}

function makeRechargeWorkspaceData() {
  return {
    accounts: [
      { id: 'r-a', login_id: 'acc-a', name: '账号A', authenticated: true },
      { id: 'r-b', login_id: 'acc-b', name: '账号B', authenticated: true },
    ],
    logins: [
      {
        id: 'acc-a',
        name: '账号A',
        phone_masked: '138****0001',
        logged_in: true,
        status: 'active',
        created_at: 1700000000,
      },
      {
        id: 'acc-b',
        name: '账号B',
        phone_masked: '139****0002',
        logged_in: true,
        status: 'active',
        created_at: 1700000100,
      },
    ],
    jobs: {},
    checkin: {
      settings: { enabled: true, time: '00:01' },
      active: [],
      records: {
        'acc-a': {
          progress: {
            date: '2026-11-26',
            month: '2026-11',
            streak: 2,
            status: '需邀请好友',
            task: '好友助力',
            action: 'manual',
            task_id: 'yqyh',
          },
        },
        'acc-b': {
          progress: {
            date: '2026-11-26',
            month: '2026-11',
            streak: 4,
            status: '需邀请好友',
            task: '好友助力',
            action: 'manual',
            task_id: 'yqyh',
          },
        },
      },
    },
    server_time: '2026-11-26T09:00:00+08:00',
  };
}

function makeMemberStatus(accountLabel: string) {
  return {
    products: [],
    members: [
      {
        id: 'm-1',
        name: `${accountLabel}权益包`,
        benefits: [
          {
            key: 'b-1',
            name: '自选视频会员',
            kind: '权益',
            claimed: false,
            remaining: 1,
            selection: {
              can_check: true,
              offers: [
                { id: 'sku-1', name: '腾讯月卡' },
                { id: 'sku-2', name: '爱奇艺月卡' },
              ],
            },
          },
        ],
      },
    ],
  };
}

describe('P2 Wave 2D Part 1 regressions', () => {
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
    document.head.innerHTML = '';
    delete document.documentElement.dataset.apiBase;
    window.sessionStorage.clear();
    window.localStorage.clear();
    window.history.replaceState(null, '', '/');
    setRuntimePageContext(null);
    clearCsrfCache();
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
    clearCsrfCache();
    document.head.innerHTML = '';
    delete document.documentElement.dataset.apiBase;
    window.sessionStorage.clear();
    window.localStorage.clear();
    window.history.replaceState(null, '', '/');
    setRuntimePageContext(null);
  });

  it('R-M06a: RechargePage prizes drawer close prevents late resurrection and A->B switch ignores stale A response', async () => {
    installPageMeta(
      { routeKey: 'recharge', workspace: 'recharge', feature: 'recharge' },
      { csrf: 'csrf-rm06', apiBase: '/recharge' },
    );

    const prizeAResponse1 = deferred<Response>();
    const prizeAResponse2 = deferred<Response>();
    const prizeBResponse = deferred<Response>();
    let prizeACalls = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      const shell = commonShellMocks(url);
      if (shell) return shell;
      if (url === '/recharge/api/accounts') {
        return jsonResponse(makeRechargeWorkspaceData());
      }
      if (url === '/recharge/api/prizes?account_id=r-a') {
        prizeACalls += 1;
        return prizeACalls === 1 ? prizeAResponse1.promise : prizeAResponse2.promise;
      }
      if (url === '/recharge/api/prizes?account_id=r-b') {
        return prizeBResponse.promise;
      }
      return jsonResponse({});
    });

    await act(async () => {
      render(
        <WorkspaceProviders nonce="wave2da-nonce" motion={false}>
          <RechargePage />
        </WorkspaceProviders>,
      );
      await flushMicrotasks();
    });

    expect(screen.getByText('138****0001')).toBeInTheDocument();
    expect(screen.getByText('139****0002')).toBeInTheDocument();

    const prizeButtons = buttonsByExactText('奖品');
    expect(prizeButtons).toHaveLength(2);

    // 1. Open prizes drawer for A, then close before response arrives
    await act(async () => {
      fireEvent.click(prizeButtons[0]!);
      await flushMicrotasks();
    });
    expect(screen.getByText('账号A · 官方奖品记录')).toBeInTheDocument();

    const closeBtn = document.querySelector<HTMLButtonElement>('.ant-drawer-close')!;
    expect(closeBtn).not.toBeNull();
    await act(async () => {
      fireEvent.click(closeBtn);
      await vi.advanceTimersByTimeAsync(50);
      await flushMicrotasks();
    });
    expect(screen.queryByText('账号A · 官方奖品记录')).not.toBeInTheDocument();

    // Late A response must NOT resurrect the closed drawer
    await act(async () => {
      prizeAResponse1.resolve(jsonResponse({ prizes: [{ prizeName: 'A迟到奖品-不应复活' }] }));
      await flushMicrotasks();
    });
    expect(screen.queryByText('账号A · 官方奖品记录')).not.toBeInTheDocument();
    expect(screen.queryByText('A迟到奖品-不应复活')).not.toBeInTheDocument();

    // 2. Open A, switch to B while A is still pending; B resolves first, A resolves late
    const freshPrizeButtons = buttonsByExactText('奖品');
    await act(async () => {
      fireEvent.click(freshPrizeButtons[0]!);
      await flushMicrotasks();
    });
    expect(screen.getByText('账号A · 官方奖品记录')).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(freshPrizeButtons[1]!);
      await flushMicrotasks();
    });
    expect(screen.getByText('账号B · 官方奖品记录')).toBeInTheDocument();

    await act(async () => {
      prizeBResponse.resolve(jsonResponse({ prizes: [{ prizeName: 'B专属充值券' }] }));
      await flushMicrotasks();
    });
    expect(screen.getByText('B专属充值券')).toBeInTheDocument();

    await act(async () => {
      prizeAResponse2.resolve(jsonResponse({ prizes: [{ prizeName: 'A陈旧奖品-不应覆写B' }] }));
      await flushMicrotasks();
    });
    expect(screen.getByText('账号B · 官方奖品记录')).toBeInTheDocument();
    expect(screen.getByText('B专属充值券')).toBeInTheDocument();
    expect(screen.queryByText('A陈旧奖品-不应覆写B')).not.toBeInTheDocument();
  });

  it('R-M06b: RechargePage invite modal guards cross-account races and checkin settings double-click sends strictly 1 POST', async () => {
    installPageMeta(
      { routeKey: 'recharge', workspace: 'recharge', feature: 'recharge' },
      { csrf: 'csrf-rm06-b', apiBase: '/recharge' },
    );

    const inviteA = deferred<Response>();
    const inviteB = deferred<Response>();
    const saveSettingsGate = deferred<Response>();
    let settingsPostCalls = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const shell = commonShellMocks(url);
      if (shell) return shell;
      if (url === '/recharge/api/accounts') {
        return jsonResponse(makeRechargeWorkspaceData());
      }
      if (url === '/recharge/api/checkin/invite') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { login_id?: string };
        return body.login_id === 'acc-a' ? inviteA.promise : inviteB.promise;
      }
      if (url === '/recharge/api/checkin/settings') {
        settingsPostCalls += 1;
        return saveSettingsGate.promise;
      }
      return jsonResponse({});
    });

    await act(async () => {
      render(
        <WorkspaceProviders nonce="wave2da-nonce" motion={false}>
          <RechargePage />
        </WorkspaceProviders>,
      );
      await flushMicrotasks();
    });

    expect(screen.getByText('138****0001')).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByText('连续打卡'));
      await flushMicrotasks();
    });

    const inviteButtons = buttonsByExactText('邀请链接');
    expect(inviteButtons).toHaveLength(2);

    // Open invite modal for A, then switch to B before A resolves
    await act(async () => {
      fireEvent.click(inviteButtons[0]!);
      await flushMicrotasks();
    });
    expect(screen.getByText('好友助力邀请 · 138****0001')).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(inviteButtons[1]!);
      await flushMicrotasks();
    });
    expect(screen.getByText('好友助力邀请 · 139****0002')).toBeInTheDocument();

    await act(async () => {
      inviteB.resolve(
        jsonResponse({
          invite_url: 'https://invite.example/b',
          invite_command: 'CMD-B',
        }),
      );
      await flushMicrotasks();
    });
    expect(screen.getByDisplayValue('https://invite.example/b')).toBeInTheDocument();

    // Late A invite response must NOT overwrite B's invite link or command
    await act(async () => {
      inviteA.resolve(
        jsonResponse({
          invite_url: 'https://invite.example/a-stale',
          invite_command: 'CMD-A-STALE',
        }),
      );
      await flushMicrotasks();
    });
    expect(screen.getByText('好友助力邀请 · 139****0002')).toBeInTheDocument();
    expect(screen.getByDisplayValue('https://invite.example/b')).toBeInTheDocument();
    expect(screen.queryByDisplayValue('https://invite.example/a-stale')).not.toBeInTheDocument();

    // Close invite modal
    const closeInviteBtn = buttonsByExactText('关闭')[0]!;
    await act(async () => {
      fireEvent.click(closeInviteBtn);
      await vi.advanceTimersByTimeAsync(50);
      await flushMicrotasks();
    });

    // Open checkin settings modal and double-click 保存设置 synchronously
    await act(async () => {
      fireEvent.click(buttonsByExactText('打卡设置')[0]!);
      await flushMicrotasks();
    });
    expect(screen.getByText('连续打卡自动设置')).toBeInTheDocument();

    const saveBtn = buttonsByExactText('保存设置')[0]!;
    await act(async () => {
      fireEvent.click(saveBtn);
      fireEvent.click(saveBtn);
      await flushMicrotasks();
    });
    expect(settingsPostCalls).toBe(1);

    await act(async () => {
      saveSettingsGate.resolve(
        jsonResponse({ settings: { enabled: true, time: '00:01' }, records: {} }),
      );
      await vi.advanceTimersByTimeAsync(50);
      await flushMicrotasks();
    });
    expect(settingsPostCalls).toBe(1);
    const settingsModalWrap = screen
      .getByText('连续打卡自动设置')
      .closest<HTMLElement>('.ant-modal-wrap');
    expect(settingsModalWrap).not.toBeNull();
    expect(settingsModalWrap!.style.display).toBe('none');
  });

  it('R-M07: MemberBenefitsPage clears eligibilitySelection on A->B switch and ignores stale A or stale SKU checks', async () => {
    // Desktop width so AccountRail renders clickable buttons instead of a Select
    vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
      matches: query.includes('min-width'),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }));

    installPageMeta({
      routeKey: 'member-benefits',
      workspace: 'member-benefits',
      feature: 'member-benefits',
    });

    const checkAccASku1 = deferred<Response>();
    const checkAccBSku1 = deferred<Response>();
    const checkAccBSku2 = deferred<Response>();

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      const shell = commonShellMocks(url);
      if (shell) return shell;
      if (url === '/api/logins') {
        return jsonResponse({
          accounts: [
            {
              id: 'acc-a',
              name: '账号A',
              phone_masked: '138****0001',
              logged_in: true,
              status: 'active',
              created_at: 1700000000,
            },
            {
              id: 'acc-b',
              name: '账号B',
              phone_masked: '139****0002',
              logged_in: true,
              status: 'active',
              created_at: 1700000100,
            },
          ],
          active_id: 'acc-a',
          storage: 'sqlite',
          warning: '',
        });
      }
      if (url.startsWith('/api/member-benefits/status')) {
        return jsonResponse(makeMemberStatus(url.includes('login_id=acc-b') ? '账号B' : '账号A'));
      }
      if (url.startsWith('/api/member-benefits/offers?')) {
        if (url.includes('login_id=acc-a')) return checkAccASku1.promise;
        if (url.includes('sku_id=sku-1')) return checkAccBSku1.promise;
        return checkAccBSku2.promise;
      }
      return jsonResponse({});
    });

    await act(async () => {
      render(
        <WorkspaceProviders nonce="wave2da-nonce" motion={false}>
          <MemberBenefitsPage />
        </WorkspaceProviders>,
      );
      await flushMicrotasks();
    });

    expect(screen.getByText('账号A权益包')).toBeInTheDocument();

    const selectOption = async (label: string) => {
      const combobox = document.querySelector<HTMLElement>('.ant-select input[role="combobox"]')!;
      expect(combobox).not.toBeNull();
      await act(async () => {
        fireEvent.mouseDown(combobox);
        await flushMicrotasks();
      });
      const options = [...document.querySelectorAll<HTMLElement>('.ant-select-item-option')];
      const target = options.find((el) => el.textContent?.includes(label));
      expect(target, `select option ${label}`).toBeDefined();
      await act(async () => {
        fireEvent.click(target!);
        await flushMicrotasks();
      });
    };

    const checkBtn = () => buttonsByExactText('核对领取资格')[0]!;

    // 1. On Account A, choose sku-1 and start eligibility check
    await selectOption('腾讯月卡');
    expect(checkBtn()).not.toBeDisabled();
    await act(async () => {
      fireEvent.click(checkBtn());
      await flushMicrotasks();
    });
    expect(screen.getByText('正在核对官方资格…')).toBeInTheDocument();

    // Switch to Account B while A's eligibility check is still in flight
    await act(async () => {
      fireEvent.click(screen.getByText('账号B').closest('button')!);
      await flushMicrotasks();
    });
    expect(screen.getByText('账号B权益包')).toBeInTheDocument();

    // Account B MUST NOT inherit A's SKU selection (button must be disabled until user selects)
    expect(checkBtn()).toBeDisabled();

    // Late Account A eligibility result MUST be ignored on Account B
    await act(async () => {
      checkAccASku1.resolve(
        jsonResponse({
          eligibility: { eligible: true, message: 'A账号资格-不应串号' },
        }),
      );
      await flushMicrotasks();
    });
    expect(screen.queryByText('A账号资格-不应串号')).not.toBeInTheDocument();

    // 2. On Account B, start check for sku-1, switch SKU to sku-2 mid-check, run check for sku-2
    await selectOption('腾讯月卡');
    await act(async () => {
      fireEvent.click(checkBtn());
      await flushMicrotasks();
    });
    expect(screen.getByText('正在核对官方资格…')).toBeInTheDocument();

    // Switch SKU to sku-2 while sku-1 check is in flight
    await selectOption('爱奇艺月卡');
    expect(screen.queryByText('正在核对官方资格…')).not.toBeInTheDocument();

    // Check sku-2 and resolve it first
    await act(async () => {
      fireEvent.click(checkBtn());
      await flushMicrotasks();
    });
    await act(async () => {
      checkAccBSku2.resolve(
        jsonResponse({
          eligibility: { eligible: true, message: '爱奇艺月卡可领取' },
        }),
      );
      await flushMicrotasks();
    });
    expect(screen.getByText('爱奇艺月卡可领取')).toBeInTheDocument();

    // Resolve stale sku-1 check late: must NOT overwrite sku-2 result
    await act(async () => {
      checkAccBSku1.resolve(
        jsonResponse({
          eligibility: { eligible: false, message: '腾讯月卡不可领取-旧结果' },
        }),
      );
      await flushMicrotasks();
    });
    expect(screen.getByText('爱奇艺月卡可领取')).toBeInTheDocument();
    expect(screen.queryByText('腾讯月卡不可领取-旧结果')).not.toBeInTheDocument();
  });

  it('R-M08: WorkspaceApp retries failed dynamic route import when clicking 重试 and renders recovered page', async () => {
    mockState.platformImportCalls = 0;
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
      matches: query.includes('min-width'),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }));
    // Pre-seed chunk reload cooldown so ChunkErrorBoundary shows visible retry UI
    window.sessionStorage.setItem('ws:chunk-reload:/platforms', String(Date.now()));
    // Silence expected React error-boundary log while preserving act() warning detection
    consoleErrorSpy.mockImplementation((..._args: unknown[]) => undefined);

    installPageMeta({
      routeKey: 'home',
      workspace: 'home',
      feature: '',
      spaRoutes: ['home', 'platforms'],
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      const shell = commonShellMocks(url);
      if (shell) return shell;
      if (url === '/api/logins') return jsonResponse({ accounts: [] });
      return jsonResponse({});
    });

    function StubHome() {
      return (
        <WorkspaceShell title="工作台">
          <div>RM08_HOME_CONTENT</div>
        </WorkspaceShell>
      );
    }

    await act(async () => {
      render(
        <WorkspaceProviders nonce="wave2da-nonce" motion={false}>
          <WorkspaceApp initialRouteKey="home" initialComponent={StubHome} />
        </WorkspaceProviders>,
      );
      await flushMicrotasks();
    });

    expect(screen.getByText('RM08_HOME_CONTENT')).toBeInTheDocument();

    const platformsLink = document.querySelector<HTMLAnchorElement>('.ant-menu a[href="/platforms"]');
    expect(platformsLink).not.toBeNull();

    // 1st dynamic import rejects -> ChunkErrorBoundary renders retry UI
    await act(async () => {
      fireEvent.click(platformsLink!);
      await vi.advanceTimersByTimeAsync(50);
      await flushMicrotasks(15);
    });

    expect(screen.getByText('当前页面加载失败')).toBeInTheDocument();
    expect(mockState.platformImportCalls).toBe(1);

    // Click "重试" -> evicts lazy cache, bumps retryNonce, runs loader a 2nd time, recovers page
    const retryBtn = buttonsByExactText('重试')[0]!;
    await act(async () => {
      fireEvent.click(retryBtn);
      await vi.advanceTimersByTimeAsync(50);
      await flushMicrotasks(15);
    });

    expect(screen.getByText('PLATFORMS_RECOVERED_CONTENT')).toBeInTheDocument();
    expect(mockState.platformImportCalls).toBe(2);
    expect(screen.queryByText('当前页面加载失败')).not.toBeInTheDocument();
  });

  it('R-M09: AccountManagerCore flushes deferred accounts-changed reload immediately on cancelEditRemark', async () => {
    installPageMeta({ routeKey: 'accounts', workspace: 'accounts' });

    let loginsCalls = 0;
    let remoteName = '初始备注';

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/logins') {
        loginsCalls += 1;
        return jsonResponse({
          accounts: [
            {
              id: 'acc-1',
              name: remoteName,
              phone_masked: '138****0001',
              logged_in: true,
              status: 'active',
              message: '已维护',
              created_at: 1700000000,
            },
          ],
          active_id: 'acc-1',
          storage: 'sqlite',
          warning: '',
        });
      }
      return jsonResponse({});
    });

    await act(async () => {
      render(
        <WorkspaceProviders nonce="wave2da-nonce" motion={false}>
          <AccountManagerCore />
        </WorkspaceProviders>,
      );
      await flushMicrotasks();
    });

    expect(screen.getByText('初始备注')).toBeInTheDocument();
    expect(loginsCalls).toBe(1);

    // Enter inline remark edit mode
    await act(async () => {
      fireEvent.click(document.querySelector<HTMLButtonElement>('button[aria-label="编辑138****0001备注"]')!);
      await flushMicrotasks();
    });
    expect(screen.getByLabelText('138****0001的账号备注')).toBeInTheDocument();

    // Dispatch accounts-changed while editing: must defer, NOT fetch immediately
    remoteName = '后台更新后的备注';
    await act(async () => {
      window.dispatchEvent(new Event(WORKSPACE_EVENTS.accountsChanged));
      await flushMicrotasks();
    });
    expect(loginsCalls).toBe(1);

    // Click cancel edit remark: must flush deferred reload immediately
    await act(async () => {
      fireEvent.click(document.querySelector<HTMLButtonElement>('button[aria-label="取消编辑备注"]')!);
      await flushMicrotasks();
    });
    expect(loginsCalls).toBe(2);
    expect(screen.getByText('后台更新后的备注')).toBeInTheDocument();
  });

  it('R-M13: NetAgeSurpriseRunResponse and numeric AccountPublic.created_at match backend contracts', async () => {
    expectTypeOf(runNetAgeSurpriseAuto).returns.toEqualTypeOf<Promise<NetAgeSurpriseRunResponse>>();
    expectTypeOf<NetAgeSurpriseRunResponse>().toEqualTypeOf<{ queued: boolean; message: string }>();
    expectTypeOf<AccountPublic['created_at']>().toEqualTypeOf<number | undefined>();

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/net-age/surprise/auto') {
        expect(init?.method).toBe('POST');
        expect(JSON.parse(String(init?.body ?? '{}'))).toEqual({ id: 'acc-1' });
        return jsonResponse({
          queued: true,
          message: '已安排核对并使用官方可用次数。',
        });
      }
      return jsonResponse({});
    });

    const runResult: NetAgeSurpriseRunResponse = await runNetAgeSurpriseAuto('acc-1');
    expect(runResult).toEqual({
      queued: true,
      message: '已安排核对并使用官方可用次数。',
    });

    const account: AccountPublic = {
      id: 'acc-1',
      name: '主号',
      phone_masked: '138****0001',
      logged_in: true,
      status: 'active',
      created_at: 1732600000.5,
    };
    expect(typeof account.created_at).toBe('number');
  });
});
