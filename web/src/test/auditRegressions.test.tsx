import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearCsrfCache,
  runRechargeCheckin,
  runRechargeNow,
  saveRechargeCheckinSettings,
} from '../api/recharge';
import { WORKSPACE_EVENTS } from '../core/events';
import { ApiError } from '../core/http';
import { WorkspaceProviders } from '../core/providers';
import { resolveDestination } from '../entries/access';
import { AccountsPage, parseSafeReturnUrl } from '../pages/accounts/AccountsPage';
import { CouponsPage } from '../pages/coupons/CouponsPage';
import { CouponUseModal } from '../pages/coupons/CouponUseModal';
import { ChunkErrorBoundary } from '../shell/WorkspaceApp';
import { useRefreshQueue } from '../shell/hooks/useRefreshQueue';

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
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
  return null;
}

function setupCouponsPageMeta(): void {
  document.head.innerHTML = '';
  const pageMeta = document.createElement('meta');
  pageMeta.name = 'workspace-page';
  pageMeta.content = JSON.stringify({ routeKey: 'coupons', workspace: 'coupons', feature: 'coupons' });
  document.head.append(pageMeta);
  const nonceMeta = document.createElement('meta');
  nonceMeta.name = 'workspace-csp-nonce';
  nonceMeta.content = 'audit-test-nonce';
  document.head.append(nonceMeta);
}

describe('Audit regression coverage (S-04, B-03, B-04, B-15)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    clearCsrfCache();
    window.history.replaceState({}, '', '/');
    document.head.innerHTML = '';
    delete document.documentElement.dataset.apiBase;
  });

  it('S-04: resolveDestination blocks protocol-relative and external redirects', () => {
    expect(resolveDestination('//evil.com/phish')).toBe('/');
    expect(resolveDestination('/\\evil.com/phish')).toBe('/');
    expect(resolveDestination('http://127.0.0.1:5500//evil.com/phish')).toBe('/');
    expect(resolveDestination('https://evil.com/phish')).toBe('/');
    expect(resolveDestination('javascript:alert(1)')).toBe('/');
    expect(resolveDestination('/access?next=/coupons')).toBe('/');
    expect(resolveDestination('/coupons?state=available#top')).toBe('/coupons?state=available#top');
  });

  it('B-03: CouponUseModal does not infinite-loop on APP_LOGIN_REQUIRED', async () => {
    let prepareCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/coupons/use/prepare') {
        prepareCalls += 1;
        return jsonResponse(
          { error: 'APP 登录已失效，请重新登录。', code: 'APP_LOGIN_REQUIRED' },
          401,
        );
      }
      return jsonResponse({});
    });
    window.requestSharedRelogin = undefined;

    render(
      <WorkspaceProviders nonce="audit-test-nonce" motion={false}>
        <CouponUseModal
          mode={{
            kind: 'use',
            item: {
              id: 'a'.repeat(24),
              name: '10 元话费券',
              category: 'fee',
              amount: '10',
              unit: '元',
              expires_at: '',
              source: '',
              description: '',
              status: 'available',
              use_kind: 'recharge',
            },
          }}
          loginId="login-a"
          onClose={() => undefined}
          onApplyAccount={() => undefined}
          onOrderClosed={() => undefined}
          onOrderStatusUpdated={() => undefined}
          onSuccessToast={() => undefined}
        />
      </WorkspaceProviders>,
    );

    await waitFor(() => expect(prepareCalls).toBe(1));
    expect(await screen.findByText('需要恢复共享账号登录')).toBeInTheDocument();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    expect(prepareCalls).toBe(1);
  });

  it('B-04: ChunkErrorBoundary renders fallback UI on non-chunk render error without looping', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    function BrokenChild(): never {
      throw new TypeError('unexpected null payload');
    }

    render(
      <ChunkErrorBoundary locationKey="/coupons">
        <BrokenChild />
      </ChunkErrorBoundary>,
    );

    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByText('当前页面加载失败')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
    errorSpy.mockRestore();
  });

  it('B-15: useRefreshQueue keeps explicit queued argument when low-priority poll arrives', async () => {
    const seen: string[] = [];
    let releaseFirst!: () => void;
    const firstDone = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const { result } = renderHook(() =>
      useRefreshQueue<string>(async (arg) => {
        seen.push(arg);
        if (seen.length === 1) {
          await firstDone;
        }
      }),
    );

    const p1 = result.current('acc-a');
    void result.current('acc-b');
    void result.current(''); // background poll should not overwrite queued explicit 'acc-b'
    releaseFirst();
    await p1;
    await waitFor(() => expect(seen).toEqual(['acc-a', 'acc-b']));
  });

  it('R-C03: CouponsPage + CouponUseModal calls /api/coupons/use/prepare strictly once on 401 with account', async () => {
    setupCouponsPageMeta();
    window.requestSharedRelogin = undefined;
    let prepareCalls = 0;
    const baseAccount = {
      id: 'acc-1',
      name: '卡券号',
      phone_masked: '138****0001',
      logged_in: true,
      status: 'active',
      checked_at: 100,
      message: '',
      credential_revision: 1,
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      const shell = commonShellMocks(url);
      if (shell) return shell;
      if (url === '/api/coupons/accounts') {
        return jsonResponse({ accounts: [baseAccount], reminders: { accounts: {} } });
      }
      if (url.startsWith('/api/coupons/pending')) {
        return jsonResponse({ pending_orders: [], account: baseAccount });
      }
      if (url.startsWith('/api/coupons?')) {
        return jsonResponse({
          items: [
            {
              id: 'cpn-loop-1',
              name: '满50减5话费券',
              category: 'fee',
              amount: '5',
              unit: '元',
              status: 'available',
              use_kind: 'recharge',
            },
          ],
          pending_orders: [],
          page: 1,
          total: 1,
          has_more: false,
          account: baseAccount,
        });
      }
      if (url === '/api/coupons/use/prepare') {
        prepareCalls += 1;
        return jsonResponse(
          {
            error: 'APP 登录已失效，请重新登录。',
            code: 'APP_LOGIN_REQUIRED',
            account: {
              ...baseAccount,
              logged_in: false,
              status: 'login_required',
              checked_at: 200,
              message: 'APP 登录已失效，请重新登录。',
            },
          },
          401,
        );
      }
      return jsonResponse({});
    });

    render(
      <WorkspaceProviders nonce="audit-test-nonce" motion={false}>
        <CouponsPage />
      </WorkspaceProviders>,
    );

    expect(await screen.findByText('满50减5话费券')).toBeInTheDocument();
    fireEvent.click(screen.getByText('充值使用').closest('button')!);

    expect(await screen.findByText('需要恢复共享账号登录')).toBeInTheDocument();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
    });

    expect(prepareCalls).toBe(1);
    expect(screen.getByText('需要恢复共享账号登录')).toBeInTheDocument();
  });

  it('R-C03: CouponsPage + CouponUseModal calls payment, locked, and status strictly once on 401 with account', async () => {
    setupCouponsPageMeta();
    window.requestSharedRelogin = undefined;
    let paymentCalls = 0;
    let lockedCalls = 0;
    let statusCalls = 0;
    const baseAccount = {
      id: 'acc-1',
      name: '卡券号',
      phone_masked: '138****0001',
      logged_in: true,
      status: 'active',
      checked_at: 100,
      message: '',
      credential_revision: 1,
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const shell = commonShellMocks(url);
      if (shell) return shell;
      if (url === '/api/coupons/accounts') {
        return jsonResponse({ accounts: [baseAccount], reminders: { accounts: {} } });
      }
      if (url.startsWith('/api/coupons/pending')) {
        return jsonResponse({
          pending_orders: [
            {
              order_id: 'ord-pay-1',
              coupon_id: 'cpn-pay-1',
              coupon_name: '待支付话费券',
              amount: '45',
            },
            {
              order_id: 'ord-status-1',
              coupon_id: 'cpn-status-1',
              coupon_name: '待核对订单券',
              amount: '20',
              status_message: '待官方确认',
            },
          ],
          account: baseAccount,
        });
      }
      if (url.startsWith('/api/coupons?')) {
        return jsonResponse({
          items: [
            {
              id: 'cpn-locked-1',
              name: '已锁定话费券',
              category: 'fee',
              amount: '10',
              unit: '元',
              status: '官方状态 9',
              use_kind: 'recharge',
            },
          ],
          pending_orders: [
            {
              order_id: 'ord-pay-1',
              coupon_id: 'cpn-pay-1',
              coupon_name: '待支付话费券',
              amount: '45',
            },
            {
              order_id: 'ord-status-1',
              coupon_id: 'cpn-status-1',
              coupon_name: '待核对订单券',
              amount: '20',
              status_message: '待官方确认',
            },
          ],
          page: 1,
          total: 1,
          has_more: false,
          account: baseAccount,
        });
      }
      if (url === '/api/coupons/use/payment') {
        paymentCalls += 1;
        return jsonResponse(
          { error: 'APP 登录已失效', code: 'APP_LOGIN_REQUIRED', account: baseAccount },
          401,
        );
      }
      if (url === '/api/coupons/use/order') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { action?: string };
        if (body.action === 'locked') lockedCalls += 1;
        if (body.action === 'status') statusCalls += 1;
        return jsonResponse(
          { error: 'APP 登录已失效', code: 'APP_LOGIN_REQUIRED', account: baseAccount },
          401,
        );
      }
      return jsonResponse({});
    });

    render(
      <WorkspaceProviders nonce="audit-test-nonce" motion={false}>
        <CouponsPage />
      </WorkspaceProviders>,
    );

    expect(await screen.findByText('已锁定话费券')).toBeInTheDocument();

    // 1. payment mode
    fireEvent.click(screen.getByText('继续支付').closest('button')!);
    expect(await screen.findByText('需要恢复共享账号登录')).toBeInTheDocument();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    expect(paymentCalls).toBe(1);
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));

    // 2. status mode (non-payable pending order; wait for post-close reload to finish)
    expect(await screen.findByText('已锁定话费券')).toBeInTheDocument();
    fireEvent.click(screen.getByText('核对订单').closest('button')!);
    expect(await screen.findByText('需要恢复共享账号登录')).toBeInTheDocument();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    expect(statusCalls).toBe(1);
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));

    // 3. locked mode (wait for post-close reload to finish)
    expect(await screen.findByText('已锁定话费券')).toBeInTheDocument();
    fireEvent.click(screen.getByText('核对原订单').closest('button')!);
    expect(await screen.findByText('需要恢复共享账号登录')).toBeInTheDocument();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    expect(lockedCalls).toBe(1);
  });

  it('R-C03: parent CouponsPage refresh and reminder updates do not re-trigger prepare or wipe SMS input', async () => {
    setupCouponsPageMeta();
    let prepareCalls = 0;
    let accountsCalls = 0;
    let releaseOtherReminder!: () => void;
    const otherReminderGate = new Promise<void>((resolve) => {
      releaseOtherReminder = resolve;
    });

    const acc1 = {
      id: 'acc-1',
      name: '主号',
      phone_masked: '138****0001',
      logged_in: true,
      status: 'active',
      checked_at: 100,
      message: '',
      credential_revision: 1,
    };
    const acc2 = {
      id: 'acc-2',
      name: '副号',
      phone_masked: '139****0002',
      logged_in: true,
      status: 'active',
      checked_at: 100,
      message: '',
      credential_revision: 1,
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      const shell = commonShellMocks(url);
      if (shell) return shell;
      if (url === '/api/coupons/accounts') {
        accountsCalls += 1;
        return jsonResponse({
          accounts: [
            { ...acc1, checked_at: 100 + accountsCalls * 10 },
            acc2,
          ],
          reminders: { accounts: { 'acc-1': { count: accountsCalls } } },
        });
      }
      if (url.startsWith('/api/coupons/pending')) {
        return jsonResponse({ pending_orders: [] });
      }
      if (url.startsWith('/api/coupons?')) {
        if (url.includes('login_id=acc-2')) {
          await otherReminderGate;
          return jsonResponse({
            items: [],
            pending_orders: [],
            page: 1,
            total: 0,
            has_more: false,
            reminder: { count: 3 },
            account: { ...acc2, checked_at: 300 },
          });
        }
        return jsonResponse({
          items: [
            {
              id: 'cpn-sms-1',
              name: '需短信验证话费券',
              category: 'fee',
              amount: '10',
              unit: '元',
              status: 'available',
              use_kind: 'recharge',
            },
          ],
          pending_orders: [],
          page: 1,
          total: 1,
          has_more: false,
        });
      }
      if (url === '/api/coupons/use/prepare') {
        prepareCalls += 1;
        return jsonResponse({
          operation_id: 'op-sms-1',
          kind: 'recharge',
          coupon_name: '需短信验证话费券',
          account_masked: '138****0001',
          requires_sms: true,
          choices: [{ value: '50', label: '充 50 元 · 实付 40 元' }],
          message: '核对后请输入短信验证码。',
        });
      }
      return jsonResponse({});
    });

    render(
      <WorkspaceProviders nonce="audit-test-nonce" motion={false}>
        <CouponsPage />
      </WorkspaceProviders>,
    );

    expect(await screen.findByText('需短信验证话费券')).toBeInTheDocument();
    fireEvent.click(screen.getByText('充值使用').closest('button')!);

    const smsInput = (await screen.findByPlaceholderText('6 位数字验证码')) as HTMLInputElement;
    expect(prepareCalls).toBe(1);

    fireEvent.change(smsInput, { target: { value: '123456' } });
    expect(smsInput.value).toBe('123456');

    // Trigger both background reminder completion and a full parent accountsChanged refresh
    await act(async () => {
      releaseOtherReminder();
      window.dispatchEvent(new CustomEvent(WORKSPACE_EVENTS.accountsChanged));
      await new Promise((resolve) => setTimeout(resolve, 60));
    });

    await waitFor(() => expect(accountsCalls).toBeGreaterThanOrEqual(2));
    expect(prepareCalls).toBe(1);
    expect(
      (screen.getByPlaceholderText('6 位数字验证码') as HTMLInputElement).value,
    ).toBe('123456');
  });

  it('R-H03: parseSafeReturnUrl, resolveDestination, and AccountsPage block dot-segment, backslash, and control-char open redirects', async () => {
    const sharedBypassVectors = [
      '/a/..//example.com',
      '/\\127.0.0.1:5500//evil.com/phish',
      '/a/..///evil.com',
      '/\\example.com',
      '//evil.com',
      '/\t/evil.com',
      '/foo\r\nbar',
      '/coupons\\evil',
      'https://evil.com/phish',
      'javascript:alert(1)',
      '',
    ];
    for (const vector of sharedBypassVectors) {
      expect(parseSafeReturnUrl(vector), `parseSafeReturnUrl(${JSON.stringify(vector)})`).toBeUndefined();
      expect(resolveDestination(vector), `resolveDestination(${JSON.stringify(vector)})`).toBe('/');
    }

    expect(parseSafeReturnUrl(null)).toBeUndefined();
    expect(parseSafeReturnUrl('/accounts')).toBeUndefined();
    expect(parseSafeReturnUrl('/accounts/')).toBeUndefined();
    expect(parseSafeReturnUrl('/accounts?focus=1')).toBeUndefined();
    expect(parseSafeReturnUrl('/coupons?state=available#top')).toBe('/coupons?state=available#top');

    expect(resolveDestination('/access')).toBe('/');
    expect(resolveDestination('/access/')).toBe('/');
    expect(resolveDestination('/access?next=/coupons')).toBe('/');
    expect(resolveDestination('/accounts')).toBe('/accounts');
    expect(resolveDestination('/coupons?state=available#top')).toBe('/coupons?state=available#top');

    // Mount AccountsPage with malicious ?return=/a/..//example.com and verify "返回原页面" is NOT rendered
    const pageMeta = document.createElement('meta');
    pageMeta.name = 'workspace-page';
    pageMeta.content = JSON.stringify({ routeKey: 'accounts', workspace: 'accounts' });
    document.head.append(pageMeta);
    const nonceMeta = document.createElement('meta');
    nonceMeta.name = 'workspace-csp-nonce';
    nonceMeta.content = 'audit-test-nonce';
    document.head.append(nonceMeta);
    window.history.replaceState({}, '', '/accounts?return=/a/..//example.com');

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      const shell = commonShellMocks(url);
      if (shell) return shell;
      if (url === '/api/logins') {
        return jsonResponse({
          accounts: [
            {
              id: 'acc-1',
              name: '主号',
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

    const { unmount } = render(
      <WorkspaceProviders nonce="audit-test-nonce" motion={false}>
        <AccountsPage />
      </WorkspaceProviders>,
    );

    expect(await screen.findByText('138****0001')).toBeInTheDocument();
    expect(screen.getByText('刷新列表')).toBeInTheDocument();
    expect(screen.queryByText('返回原页面')).not.toBeInTheDocument();
    unmount();
  });

  it('R-H04: non-idempotent recharge writes clear stale CSRF cache on 403 without auto-replay and recover on next manual call', async () => {
    const cases: Array<{
      name: string;
      path: string;
      invoke: () => Promise<unknown>;
      successPayload: Record<string, unknown>;
    }> = [
      {
        name: 'runRechargeNow',
        path: '/recharge/api/schedules/run-now',
        invoke: () => runRechargeNow(['r-1']),
        successPayload: { started: ['r-1'], skipped: [] },
      },
      {
        name: 'saveRechargeCheckinSettings',
        path: '/recharge/api/checkin/settings',
        invoke: () => saveRechargeCheckinSettings({ enabled: true, time: '00:05' }),
        successPayload: { settings: { enabled: true, time: '00:05' }, records: {} },
      },
      {
        name: 'runRechargeCheckin(submit=true)',
        path: '/recharge/api/checkin/run',
        invoke: () => runRechargeCheckin('acc-1', true),
        successPayload: { today_signed: true, message: '签到成功' },
      },
    ];

    for (const [idx, item] of cases.entries()) {
      vi.restoreAllMocks();
      clearCsrfCache();
      document.documentElement.dataset.apiBase = '/recharge';
      document.head.innerHTML = '';
      const staleToken = `stale-csrf-${idx}`;
      const freshToken = `fresh-csrf-${idx}`;
      const csrfMeta = document.createElement('meta');
      csrfMeta.name = 'csrf-token';
      csrfMeta.content = staleToken;
      document.head.append(csrfMeta);

      const postCalls: Array<{ url: string; token: string }> = [];
      let csrfRefreshCalls = 0;
      let releaseRefresh!: () => void;
      const refreshGate = new Promise<void>((resolve) => {
        releaseRefresh = resolve;
      });

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url === '/recharge/') {
          csrfRefreshCalls += 1;
          await refreshGate;
          return new Response(
            `<!doctype html><html><head><meta name="csrf-token" content="${freshToken}"></head></html>`,
            { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
          );
        }
        if (url === item.path) {
          const headers = (init?.headers ?? {}) as Record<string, string>;
          const token = headers['X-CSRF-Token'] ?? '';
          postCalls.push({ url, token });
          if (token !== freshToken) {
            return jsonResponse(
              { error: '页面安全校验已过期，请刷新后重试。', code: 'CSRF_REJECTED' },
              403,
            );
          }
          return jsonResponse(item.successPayload, 200);
        }
        return jsonResponse({});
      });

      let caught: unknown;
      try {
        await item.invoke();
      } catch (err) {
        caught = err;
      }

      expect(caught, item.name).toBeInstanceOf(ApiError);
      expect((caught as ApiError).status, item.name).toBe(403);
      expect((caught as ApiError).code, item.name).toBe('CSRF_REJECTED');
      expect(postCalls, `${item.name} must send POST strictly once on 403`).toHaveLength(1);
      expect(postCalls[0]?.token, item.name).toBe(staleToken);
      expect(csrfMeta.getAttribute('content'), `${item.name} must clear stale DOM csrf meta immediately`).toBe('');
      expect(csrfRefreshCalls, `${item.name} must start background CSRF refresh`).toBe(1);

      releaseRefresh();
      await waitFor(() => expect(csrfMeta.content, item.name).toBe(freshToken));
      expect(postCalls, `${item.name} must not replay POST after background refresh`).toHaveLength(1);

      const result = await item.invoke();
      expect(result, item.name).toEqual(item.successPayload);
      expect(postCalls, item.name).toHaveLength(2);
      expect(postCalls[1]?.token, item.name).toBe(freshToken);
      expect(csrfRefreshCalls, item.name).toBe(1);
    }
  });
});
