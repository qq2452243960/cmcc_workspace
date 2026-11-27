import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LingxiTask } from '../api/lingxi';
import type { MobileRightsItem } from '../api/mobileRights';
import type { PlatformItem } from '../api/platforms';
import { clearWorkspaceCsrfCache } from '../core/http';
import { WorkspaceProviders } from '../core/providers';
import { BatchAdjustModal } from '../pages/lingxi-tasks/TaskModals';
import { MobileRightsPage } from '../pages/mobile-rights/MobileRightsPage';
import { PlatformsPage } from '../pages/platforms/PlatformsPage';

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function installPageMeta(page: Record<string, unknown>, features?: unknown[]) {
  document.head.innerHTML = '';
  const pageMeta = document.createElement('meta');
  pageMeta.name = 'workspace-page';
  pageMeta.content = JSON.stringify(page);
  document.head.append(pageMeta);

  const nonceMeta = document.createElement('meta');
  nonceMeta.name = 'workspace-csp-nonce';
  nonceMeta.content = 'wave1a-nonce';
  document.head.append(nonceMeta);

  const csrfMeta = document.createElement('meta');
  csrfMeta.name = 'workspace-csrf-token';
  csrfMeta.content = 'wave1a-csrf-token';
  document.head.append(csrfMeta);

  if (features) {
    const featuresMeta = document.createElement('meta');
    featuresMeta.name = 'workspace-features';
    featuresMeta.content = JSON.stringify(features);
    document.head.append(featuresMeta);
  }
}

function commonShellResponse(url: string): Response | null {
  if (url === '/api/navigation/issues') {
    return jsonResponse({
      counts: {},
      coupon_reminders: { accounts: {}, total: 0 },
      member_benefit_counts: {},
      net_age_counts: {},
      checked_at: '2026-11-26T09:00:00+08:00',
    });
  }
  if (url === '/api/updates') {
    return jsonResponse({
      current_version: '1.9.0',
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
  return null;
}

describe('P1 Wave 1A regressions (R-H01, R-H02, R-H05)', () => {
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    document.head.innerHTML = '';
    window.location.hash = '';
    consoleErrorSpy = vi.spyOn(console, 'error');
  });

  afterEach(() => {
    cleanup();
    const actWarnings = consoleErrorSpy.mock.calls
      .map((args: unknown[]) => args.map(String).join(' '))
      .filter((msg: string) => msg.includes('not wrapped in act'));
    expect(actWarnings).toEqual([]);
    vi.restoreAllMocks();
    clearWorkspaceCsrfCache();
    document.head.innerHTML = '';
    window.location.hash = '';
  });

  /* ==================== R-H01: MobileRightsPage ==================== */

  it('R-H01: handleClaimRights immediately re-queries /api/mobile-rights/query and refreshes UI without advancing timers', async () => {
    installPageMeta(
      { routeKey: 'mobile-rights', workspace: 'mobile-rights', feature: 'mobile-rights' },
      [],
    );

    let rightsQueryCalls = 0;
    let claimCalls = 0;
    let itemsState: MobileRightsItem[] = [
      {
        id: 'right-1',
        name: '咪咕视频月卡',
        order_no: 'ORD-001',
        order_time: '2026-11-26T08:00:00+08:00',
        status: '待领取',
        status_code: '2',
        can_claim: true,
        tracked: false,
        can_remove: false,
        note: '可领取',
      },
    ];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      const shell = commonShellResponse(url);
      if (shell) return shell;
      if (url === '/api/features') return jsonResponse({ features: [], default_order: [] });
      if (url === '/api/mobile-rights/accounts') {
        return jsonResponse({
          accounts: [
            {
              id: 'acc-gz',
              name: '贵州测试号',
              phone_masked: '138****0001',
              logged_in: true,
              status: 'active',
              eligible: true,
            },
          ],
        });
      }
      if (url === '/api/mobile-rights/query') {
        rightsQueryCalls += 1;
        return jsonResponse({ items: itemsState, complete: true, warnings: [] });
      }
      if (url === '/api/mobile-rights/youth-query') {
        return jsonResponse({ coupons: [] });
      }
      if (url === '/api/mobile-rights/points-query') {
        return jsonResponse({ pending_amount: 0, total_balance: 100, can_claim: false, claim_id: null });
      }
      if (url === '/api/mobile-rights/claim') {
        claimCalls += 1;
        itemsState = [
          {
            ...itemsState[0]!,
            status: '已领取',
            status_code: '1',
            can_claim: false,
            note: '已到账',
          },
        ];
        return jsonResponse({ status: 'success', message: '领取成功' });
      }
      return jsonResponse({});
    });

    render(
      <WorkspaceProviders nonce="wave1a-nonce" motion={false}>
        <MobileRightsPage />
      </WorkspaceProviders>,
    );

    expect(await screen.findByText('咪咕视频月卡')).toBeInTheDocument();
    expect(await screen.findByText('待领取')).toBeInTheDocument();
    await waitFor(() => expect(rightsQueryCalls).toBe(1));

    const claimAllBtn = screen.getByText(/领取全部待领 \(1\)/).closest('button')!;
    fireEvent.click(claimAllBtn);

    await waitFor(() => expect(claimCalls).toBe(1));
    await waitFor(() => expect(rightsQueryCalls).toBe(2));
    expect(await screen.findByText('已领取')).toBeInTheDocument();
    expect(await screen.findByText('已领取 1 项权益。')).toBeInTheDocument();
  });

  it('R-H01: handleClaimPoints immediately re-queries /api/mobile-rights/points-query and updates balance without leaving —', async () => {
    installPageMeta(
      { routeKey: 'mobile-rights', workspace: 'mobile-rights', feature: 'mobile-rights' },
      [],
    );

    let pointsQueryCalls = 0;
    let pointsClaimCalls = 0;
    let pointsState = {
      pending_amount: 50,
      total_balance: 100,
      can_claim: true,
      claim_id: 'pt-claim-1' as string | null,
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      const shell = commonShellResponse(url);
      if (shell) return shell;
      if (url === '/api/features') return jsonResponse({ features: [], default_order: [] });
      if (url === '/api/mobile-rights/accounts') {
        return jsonResponse({
          accounts: [
            {
              id: 'acc-gz',
              name: '贵州测试号',
              phone_masked: '138****0001',
              logged_in: true,
              status: 'active',
              eligible: true,
            },
          ],
        });
      }
      if (url === '/api/mobile-rights/query') {
        return jsonResponse({ items: [], complete: true, warnings: [] });
      }
      if (url === '/api/mobile-rights/youth-query') {
        return jsonResponse({ coupons: [] });
      }
      if (url === '/api/mobile-rights/points-query') {
        pointsQueryCalls += 1;
        return jsonResponse(pointsState);
      }
      if (url === '/api/mobile-rights/points-claim') {
        pointsClaimCalls += 1;
        pointsState = {
          pending_amount: 0,
          total_balance: 150,
          can_claim: false,
          claim_id: null,
        };
        return jsonResponse({ claimed_amount: '50', message: '已领取 50 AI 豆' });
      }
      return jsonResponse({});
    });

    render(
      <WorkspaceProviders nonce="wave1a-nonce" motion={false}>
        <MobileRightsPage />
      </WorkspaceProviders>,
    );

    const claimPointsBtn = (await screen.findByText('一键领取')).closest('button')!;
    await waitFor(() => expect(claimPointsBtn).not.toBeDisabled());
    expect(pointsQueryCalls).toBe(1);

    fireEvent.click(claimPointsBtn);

    await waitFor(() => expect(pointsClaimCalls).toBe(1));
    await waitFor(() => expect(pointsQueryCalls).toBe(2));
    expect(await screen.findByText('150')).toBeInTheDocument();
  });

  it('R-H01: handleClaimPoints follow-up query failure reads latest claimedAmount from ref', async () => {
    installPageMeta(
      { routeKey: 'mobile-rights', workspace: 'mobile-rights', feature: 'mobile-rights' },
      [],
    );

    let pointsQueryCalls = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      const shell = commonShellResponse(url);
      if (shell) return shell;
      if (url === '/api/features') return jsonResponse({ features: [], default_order: [] });
      if (url === '/api/mobile-rights/accounts') {
        return jsonResponse({
          accounts: [
            {
              id: 'acc-gz',
              name: '贵州测试号',
              phone_masked: '138****0001',
              logged_in: true,
              status: 'active',
              eligible: true,
            },
          ],
        });
      }
      if (url === '/api/mobile-rights/query') {
        return jsonResponse({ items: [], complete: true, warnings: [] });
      }
      if (url === '/api/mobile-rights/youth-query') {
        return jsonResponse({ coupons: [] });
      }
      if (url === '/api/mobile-rights/points-query') {
        pointsQueryCalls += 1;
        if (pointsQueryCalls === 1) {
          return jsonResponse({
            pending_amount: 50,
            total_balance: 100,
            can_claim: true,
            claim_id: 'pt-claim-1',
          });
        }
        return jsonResponse({ error: '余额服务繁忙' }, 500);
      }
      if (url === '/api/mobile-rights/points-claim') {
        return jsonResponse({ claimed_amount: '50', message: '已领取 50 AI 豆' });
      }
      return jsonResponse({});
    });

    render(
      <WorkspaceProviders nonce="wave1a-nonce" motion={false}>
        <MobileRightsPage />
      </WorkspaceProviders>,
    );

    const claimPointsBtn = (await screen.findByText('一键领取')).closest('button')!;
    await waitFor(() => expect(claimPointsBtn).not.toBeDisabled());

    fireEvent.click(claimPointsBtn);

    await waitFor(() => expect(pointsQueryCalls).toBe(2));
    expect(await screen.findByText('已领取 50，当前余额暂未核实。余额服务繁忙')).toBeInTheDocument();
  });

  it('R-H01: synchronous double-click on handleYouthAction("sms") and handleTrack sends strictly 1 POST each', async () => {
    installPageMeta(
      { routeKey: 'mobile-rights', workspace: 'mobile-rights', feature: 'mobile-rights' },
      [],
    );

    let smsCalls = 0;
    let trackCalls = 0;
    const smsDeferred = createDeferred<Response>();
    const trackDeferred = createDeferred<Response>();

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      const shell = commonShellResponse(url);
      if (shell) return shell;
      if (url === '/api/features') return jsonResponse({ features: [], default_order: [] });
      if (url === '/api/mobile-rights/accounts') {
        return jsonResponse({
          accounts: [
            {
              id: 'acc-gz',
              name: '贵州测试号',
              phone_masked: '138****0001',
              logged_in: true,
              status: 'active',
              eligible: true,
            },
          ],
        });
      }
      if (url === '/api/mobile-rights/query') {
        return jsonResponse({
          items: [
            {
              id: null,
              name: '云盘会员',
              order_no: 'ORD-002',
              status: '已领取',
              status_code: '1',
              can_claim: false,
              tracked: false,
              can_remove: false,
            },
          ],
          complete: true,
          warnings: [],
        });
      }
      if (url === '/api/mobile-rights/youth-query') {
        return jsonResponse({ coupons: [{ id: 'yc-1', name: '瑞幸咖啡券' }] });
      }
      if (url === '/api/mobile-rights/points-query') {
        return jsonResponse({ pending_amount: 0, total_balance: 100, can_claim: false, claim_id: null });
      }
      if (url === '/api/mobile-rights/youth-sms') {
        smsCalls += 1;
        return smsDeferred.promise;
      }
      if (url === '/api/mobile-rights/track') {
        trackCalls += 1;
        return trackDeferred.promise;
      }
      return jsonResponse({});
    });

    render(
      <WorkspaceProviders nonce="wave1a-nonce" motion={false}>
        <MobileRightsPage />
      </WorkspaceProviders>,
    );

    const smsBtn = (await screen.findByText('获取验证码')).closest('button')!;
    const trackBtn = (await screen.findByText('添加记录')).closest('button')!;
    await waitFor(() => {
      expect(smsBtn).not.toBeDisabled();
      expect(trackBtn).not.toBeDisabled();
    });

    // Synchronous pre-render double-click inside a single act() batch
    act(() => {
      smsBtn.click();
      smsBtn.click();
    });
    await waitFor(() => expect(smsCalls).toBe(1));

    await act(async () => {
      smsDeferred.resolve(jsonResponse({ message: '验证码已发送', retry_after: 60 }));
      await Promise.resolve();
    });
    expect(smsCalls).toBe(1);
    expect(await screen.findByText('验证码已发送')).toBeInTheDocument();

    // Synchronous pre-render double-click on handleTrack inside a single act() batch
    act(() => {
      trackBtn.click();
      trackBtn.click();
    });
    await waitFor(() => expect(trackCalls).toBe(1));

    await act(async () => {
      trackDeferred.resolve(jsonResponse({ tracked: ['云盘会员'] }));
      await Promise.resolve();
    });
    expect(trackCalls).toBe(1);
    await waitFor(() => expect(screen.queryByText('添加记录')).not.toBeInTheDocument());
  });

  /* ==================== R-H02: PlatformsPage ==================== */

  function setupPlatformsMock() {
    let featuresState: PlatformItem[] = [
      {
        id: 'feat-a',
        title: '功能甲',
        home: '/feat-a',
        navigation: 'main',
        temporary: false,
        can_delete: false,
        state: 'running',
        active: true,
        enabled: true,
        version: '1.0.0',
      },
      {
        id: 'feat-b',
        title: '功能乙',
        home: '/feat-b',
        navigation: 'main',
        temporary: true,
        can_delete: true,
        state: 'running',
        active: true,
        enabled: true,
        version: '1.0.0',
      },
    ];
    const defaultOrder = ['feat-a', 'feat-b'];

    installPageMeta(
      { routeKey: 'platforms', workspace: 'platforms', feature: '', managePackages: true },
      featuresState,
    );

    const counts = {
      platforms: 0,
      features: 0,
      order: 0,
      toggle: 0,
      upload: 0,
      remove: 0,
    };
    const uploadHeaders: Array<Record<string, string>> = [];

    const deferreds: {
      order?: ReturnType<typeof createDeferred<Response>>;
      toggle?: ReturnType<typeof createDeferred<Response>>;
      upload?: ReturnType<typeof createDeferred<Response>>;
      remove?: ReturnType<typeof createDeferred<Response>>;
    } = {};

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const shell = commonShellResponse(url);
      if (shell) return shell;

      if (url === '/api/platforms') {
        counts.platforms += 1;
        return jsonResponse({
          platforms: featuresState,
          warning: '',
          server_time: '2026-11-26T09:00:00+08:00',
        });
      }
      if (url === '/api/features') {
        counts.features += 1;
        return jsonResponse({ features: featuresState, default_order: defaultOrder });
      }
      if (url === '/api/network/status') {
        return jsonResponse({
          managed: true,
          port: 5500,
          port_editable: true,
          applying: false,
          local: ['http://127.0.0.1:5500/'],
          listening: { ipv4: [], ipv6: [] },
          active: { ipv4: false, ipv6: false },
          settings: { ipv4: false, ipv6: false, custom: false, addresses: [] },
          addresses: [],
        });
      }
      if (url === '/api/access/status') {
        return jsonResponse({
          configured: false,
          local: true,
          authenticated: false,
          retry_after: 0,
        });
      }
      if (url === '/api/features/order') {
        counts.order += 1;
        const body = JSON.parse(String(init?.body ?? '{}')) as { feature_ids: string[] };
        const byId = new Map(featuresState.map((item) => [item.id, item]));
        featuresState = body.feature_ids
          .map((id) => byId.get(id))
          .filter((item): item is PlatformItem => Boolean(item));
        if (deferreds.order) return deferreds.order.promise;
        return jsonResponse({ message: '功能顺序已保存。' });
      }
      if (url === '/api/features/feat-a') {
        counts.toggle += 1;
        const body = JSON.parse(String(init?.body ?? '{}')) as { enabled: boolean };
        featuresState = featuresState.map((item) =>
          item.id === 'feat-a' ? { ...item, enabled: body.enabled, active: body.enabled } : item,
        );
        if (deferreds.toggle) return deferreds.toggle.promise;
        return jsonResponse({ message: '开关已更新。' });
      }
      if (url === '/api/platforms/packages') {
        counts.upload += 1;
        uploadHeaders.push({ ...((init?.headers ?? {}) as Record<string, string>) });
        featuresState = [
          ...featuresState,
          {
            id: 'pkg-new',
            title: '新导入活动包',
            home: '/pkg-new',
            navigation: 'main',
            temporary: true,
            can_delete: true,
            state: 'pending',
            active: false,
            enabled: true,
            pending_version: '2.0.0',
          },
        ];
        if (deferreds.upload) return deferreds.upload.promise;
        return jsonResponse({ message: '活动包已导入，重启后生效。' });
      }
      if (url === '/api/platforms/feat-b/delete') {
        counts.remove += 1;
        featuresState = featuresState.map((item) =>
          item.id === 'feat-b' ? { ...item, state: 'deleted', active: false } : item,
        );
        if (deferreds.remove) return deferreds.remove.promise;
        return jsonResponse({ platforms: featuresState, message: '活动已永久移除。' });
      }
      return jsonResponse({});
    });

    return { counts, deferreds, uploadHeaders };
  }

  async function renderAndWaitPlatforms() {
    render(
      <WorkspaceProviders nonce="wave1a-nonce" motion={false}>
        <PlatformsPage />
      </WorkspaceProviders>,
    );
    expect(await screen.findByText('功能甲')).toBeInTheDocument();
    expect(await screen.findByText('功能乙')).toBeInTheDocument();
    expect(await screen.findByText(':5500 · 仅本机')).toBeInTheDocument();
    expect(await screen.findByText(/v1\.9\.0 · 未设密码/)).toBeInTheDocument();
  }

  it('R-H02: handleSaveOrder refreshes platforms/features immediately in finally and blocks double-click', async () => {
    const { counts, deferreds } = setupPlatformsMock();
    deferreds.order = createDeferred<Response>();

    await renderAndWaitPlatforms();
    const basePlatforms = counts.platforms;
    const baseFeatures = counts.features;

    const moveDownBtn = screen.getByLabelText('下移功能甲') as HTMLButtonElement;
    act(() => {
      moveDownBtn.click();
      moveDownBtn.click();
    });
    await waitFor(() => expect(counts.order).toBe(1));

    await act(async () => {
      deferreds.order!.resolve(jsonResponse({ message: '功能顺序已保存。' }));
      await Promise.resolve();
    });
    expect(counts.order).toBe(1);

    await waitFor(() => expect(counts.platforms).toBe(basePlatforms + 1));
    await waitFor(() => expect(counts.features).toBeGreaterThanOrEqual(baseFeatures + 1));
    const resetOrderBtn = screen.getByText('恢复默认顺序').closest('button')!;
    await waitFor(() => expect(resetOrderBtn).not.toBeDisabled());
  });

  it('R-H02: handleToggleFeature refreshes platforms/features immediately in finally and blocks double-click', async () => {
    const { counts, deferreds } = setupPlatformsMock();
    deferreds.toggle = createDeferred<Response>();

    await renderAndWaitPlatforms();
    const basePlatforms = counts.platforms;
    const baseFeatures = counts.features;

    const toggleSwitch = screen.getByLabelText('启用功能甲') as HTMLButtonElement;
    act(() => {
      toggleSwitch.click();
      toggleSwitch.click();
    });
    await waitFor(() => expect(counts.toggle).toBe(1));

    await act(async () => {
      deferreds.toggle!.resolve(jsonResponse({ message: '开关已更新。' }));
      await Promise.resolve();
    });
    expect(counts.toggle).toBe(1);

    await waitFor(() => expect(counts.platforms).toBe(basePlatforms + 1));
    await waitFor(() => expect(counts.features).toBeGreaterThanOrEqual(baseFeatures + 1));
    expect(await screen.findByText('已关闭')).toBeInTheDocument();
    expect(screen.getByText('1 / 2')).toBeInTheDocument();
  });

  it('R-H02: handleImportPackage refreshes platforms/features immediately in finally and blocks double-submit', async () => {
    const { counts, deferreds } = setupPlatformsMock();
    deferreds.upload = createDeferred<Response>();
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    await renderAndWaitPlatforms();
    const basePlatforms = counts.platforms;
    const baseFeatures = counts.features;

    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    expect(fileInput).not.toBeNull();
    const pkgFile = new File(['zip-bytes'], 'activity.zip', { type: 'application/zip' });

    act(() => {
      fireEvent.change(fileInput, { target: { files: [pkgFile] } });
      fireEvent.change(fileInput, { target: { files: [pkgFile] } });
    });
    await waitFor(() => expect(counts.upload).toBe(1));

    await act(async () => {
      deferreds.upload!.resolve(jsonResponse({ message: '活动包已导入，重启后生效。' }));
      await Promise.resolve();
    });
    expect(counts.upload).toBe(1);

    await waitFor(() => expect(counts.platforms).toBe(basePlatforms + 1));
    await waitFor(() => expect(counts.features).toBe(baseFeatures + 1));
    expect(await screen.findByText('新导入活动包')).toBeInTheDocument();
  });

  it('R-M18: PlatformsPage passes trimmed X-Package-Signature and warns about in-process high-trust boundary', async () => {
    const { uploadHeaders } = setupPlatformsMock();
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);

    await renderAndWaitPlatforms();

    expect(screen.getByText(/高信任边界，非沙箱隔离/)).toBeInTheDocument();
    const sigInput = document.getElementById('platforms-package-signature') as HTMLInputElement;
    expect(sigInput).not.toBeNull();
    fireEvent.change(sigInput, { target: { value: '  QUJDREVGR0hJSktMTU5PUA==  ' } });

    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    const pkgFile = new File(['signed-zip'], 'official.zip', { type: 'application/zip' });
    fireEvent.change(fileInput, { target: { files: [pkgFile] } });

    await waitFor(() => expect(uploadHeaders).toHaveLength(1));
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(confirmSpy.mock.calls[0]?.[0]).toContain('高信任边界');
    expect(confirmSpy.mock.calls[0]?.[0]).toContain('X-Package-Signature');
    expect(uploadHeaders[0]).toMatchObject({
      'Content-Type': 'application/zip',
      'X-Package-Signature': 'QUJDREVGR0hJSktMTU5PUA==',
      'X-CSRF-Token': 'wave1a-csrf-token',
    });
    await waitFor(() => expect(sigInput.value).toBe(''));
  });

  it('R-H02: handleConfirmDelete refreshes platforms/features immediately in finally and blocks double-click', async () => {
    const { counts, deferreds } = setupPlatformsMock();
    deferreds.remove = createDeferred<Response>();

    await renderAndWaitPlatforms();
    const basePlatforms = counts.platforms;
    const baseFeatures = counts.features;

    const deleteBtn = screen.getByText(/^移\s*除$/).closest('button')!;
    fireEvent.click(deleteBtn);

    expect(await screen.findByText('永久移除活动')).toBeInTheDocument();
    const modal = document.querySelector<HTMLElement>('.ant-modal')!;
    expect(modal).not.toBeNull();
    const confirmInput = modal.querySelector<HTMLInputElement>('input')!;
    fireEvent.change(confirmInput, { target: { value: 'feat-b' } });

    const confirmBtn = within(modal).getByText('永久移除').closest('button')!;
    act(() => {
      confirmBtn.click();
      confirmBtn.click();
    });
    await waitFor(() => expect(counts.remove).toBe(1));

    await act(async () => {
      deferreds.remove!.resolve(jsonResponse({ platforms: [], message: '活动已永久移除。' }));
      await Promise.resolve();
    });
    expect(counts.remove).toBe(1);

    await waitFor(() => expect(counts.platforms).toBe(basePlatforms + 1));
    await waitFor(() => expect(counts.features).toBeGreaterThanOrEqual(baseFeatures + 1));
    const table = document.querySelector<HTMLElement>('.ant-table')!;
    await waitFor(() => expect(within(table).queryByText('功能乙')).not.toBeInTheDocument());
    expect(screen.getByText('1 / 1')).toBeInTheDocument();
    expect(screen.getByText('活动已永久移除。')).toBeInTheDocument();
  });

  /* ==================== R-H05: BatchAdjustModal ==================== */

  it('R-H05: BatchAdjustModal preserves checkboxes and text across cloned tasks re-renders and resets on reopen', async () => {
    const makeTasks = (repeatCount = 3, updatedAt = '2026-11-26T10:00:00+08:00'): LingxiTask[] => [
      {
        id: 'task-1',
        login_id: 'acc-1',
        account_name: '测试主号',
        phone_masked: '138****0001',
        account_status: 'active',
        enabled: true,
        state: 'waiting',
        content: '原定制内容',
        run_at: '2026-12-01T10:00:05+08:00',
        next_run_at: '2026-12-01T10:00:05+08:00',
        repeat_count: repeatCount,
        interval: 1,
        weekly: false,
        sent_count: 0,
        success_count: 0,
        queued_count: 0,
        last_reply: null,
        message: '等待执行',
        attempts: [],
        history: [],
        created_at: '2026-11-26T09:00:00+08:00',
        updated_at: updatedAt,
      },
    ];

    const onClose = vi.fn();
    const onAdjusted = vi.fn().mockResolvedValue(undefined);

    const { rerender } = render(
      <WorkspaceProviders nonce="wave1a-nonce" motion={false}>
        <BatchAdjustModal
          open={true}
          tasks={makeTasks(3, '2026-11-26T10:00:00+08:00')}
          onClose={onClose}
          onAdjusted={onAdjusted}
        />
      </WorkspaceProviders>,
    );

    const contentCheckbox = screen.getByLabelText('修改定制内容') as HTMLInputElement;
    fireEvent.click(contentCheckbox);
    expect(contentCheckbox.checked).toBe(true);

    const textarea = screen.getByPlaceholderText('填写要统一发送的新内容…') as HTMLTextAreaElement;
    expect(textarea).not.toBeDisabled();
    fireEvent.change(textarea, { target: { value: '批量更新后的自定义文案' } });
    expect(textarea.value).toBe('批量更新后的自定义文案');

    // Simulate 3 background 2-second polling ticks cloning the tasks array
    for (let tick = 1; tick <= 3; tick += 1) {
      rerender(
        <WorkspaceProviders nonce="wave1a-nonce" motion={false}>
          <BatchAdjustModal
            open={true}
            tasks={makeTasks(3, `2026-11-26T10:00:0${tick * 2}+08:00`)}
            onClose={onClose}
            onAdjusted={onAdjusted}
          />
        </WorkspaceProviders>,
      );
    }

    expect((screen.getByLabelText('修改定制内容') as HTMLInputElement).checked).toBe(true);
    expect(
      (screen.getByPlaceholderText('填写要统一发送的新内容…') as HTMLTextAreaElement).value,
    ).toBe('批量更新后的自定义文案');

    // Close modal and reopen with updated initial tasks -> form must reset cleanly
    rerender(
      <WorkspaceProviders nonce="wave1a-nonce" motion={false}>
        <BatchAdjustModal
          open={false}
          tasks={makeTasks(5, '2026-11-26T10:01:00+08:00')}
          onClose={onClose}
          onAdjusted={onAdjusted}
        />
      </WorkspaceProviders>,
    );

    rerender(
      <WorkspaceProviders nonce="wave1a-nonce" motion={false}>
        <BatchAdjustModal
          open={true}
          tasks={makeTasks(5, '2026-11-26T10:01:02+08:00')}
          onClose={onClose}
          onAdjusted={onAdjusted}
        />
      </WorkspaceProviders>,
    );

    const resetCheckbox = (await screen.findByLabelText('修改定制内容')) as HTMLInputElement;
    expect(resetCheckbox.checked).toBe(false);
    const resetTextarea = screen.getByPlaceholderText(
      '填写要统一发送的新内容…',
    ) as HTMLTextAreaElement;
    expect(resetTextarea).toBeDisabled();
    expect(resetTextarea.value).toBe('');
    const modal = document.querySelector<HTMLElement>('.ant-modal')!;
    const spinInputs = modal.querySelectorAll<HTMLInputElement>('input.ant-input-number-input');
    // Spin inputs in modal: [0]=second, [1]=repeatCount, [2]=interval
    expect(spinInputs[1]?.value).toBe('5');
  });
});
