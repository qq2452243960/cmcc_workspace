import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceProviders } from '../core/providers';
import { AccessPage } from '../entries/access';
import { CouponsPage } from '../pages/coupons/CouponsPage';
import { MobileRightsPage } from '../pages/mobile-rights/MobileRightsPage';
import { RechargePage } from '../pages/recharge/RechargePage';
import { StarDayPage } from '../pages/star-day/StarDayPage';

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

describe('P4 & P5: Star Day, Coupons, Mobile Rights, Recharge, and Access', () => {
  beforeEach(() => {
    document.head.innerHTML = '';
    const pageMeta = document.createElement('meta');
    pageMeta.name = 'workspace-page';
    pageMeta.content = JSON.stringify({ routeKey: 'star-day', workspace: 'star-day', feature: 'star-day' });
    document.head.append(pageMeta);
    const nonceMeta = document.createElement('meta');
    nonceMeta.name = 'workspace-csp-nonce';
    nonceMeta.content = 'p4-test-nonce';
    document.head.append(nonceMeta);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('F-02 & F-03: StarDayPage calls /open only on mount/explicit refresh, /status on focus, and never auto-sends SMS', async () => {
    let openCalls = 0;
    let statusCalls = 0;
    let smsCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      const shell = commonShellMocks(url);
      if (shell) return shell;
      if (url === '/api/star-day/open') {
        openCalls += 1;
        return jsonResponse({ ok: true });
      }
      if (url === '/api/star-day/status') {
        statusCalls += 1;
        return jsonResponse({
          accounts: [
            {
              id: 'acc-1',
              name: '星动测试',
              phone_masked: '138****0001',
              logged_in: true,
              status: 'active',
              state: 'auth_failed',
              today_state: 'unknown',
              month_claimed: false,
              history: [],
            },
          ],
          products: [],
          jobs: [],
          settings: { signin_enabled: true, signin_time: '00:01', session_prepare_time: '09:30' },
          server_time: '2026-11-26T09:00:00+08:00',
        });
      }
      if (url === '/api/star-day/login/sms') {
        smsCalls += 1;
        return jsonResponse({ message: '验证码已发', retry_after: 60 });
      }
      return jsonResponse({});
    });

    render(
      <WorkspaceProviders nonce="p4-test-nonce" motion={false}>
        <StarDayPage />
      </WorkspaceProviders>,
    );

    expect(await screen.findByText('138****0001')).toBeInTheDocument();
    expect(openCalls).toBe(1);
    expect(statusCalls).toBe(1);

    // Focus event must read /status ONLY, never /open
    fireEvent(window, new Event('focus'));
    await waitFor(() => expect(statusCalls).toBe(2));
    expect(openCalls).toBe(1);

    // Opening SMS recovery modal must NOT auto-send SMS
    fireEvent.click(screen.getByText('更多').closest('button')!);
    fireEvent.click(await screen.findByText('短信登录恢复'));
    expect(await screen.findByText('星动日活动短信登录恢复')).toBeInTheDocument();
    expect(smsCalls).toBe(0);

    // Explicit click sends SMS once
    fireEvent.click(screen.getByText('获取验证码').closest('button')!);
    expect(await screen.findByText('验证码已发')).toBeInTheDocument();
    expect(smsCalls).toBe(1);
  });

  it('F-07: recharge retries the original payment link without logging in or creating another order', async () => {
    const confirmedPayloads: Array<Record<string, unknown>> = [];
    const linkRequests: Array<Record<string, unknown>> = [];
    const loginRequests: string[] = [];
    const openLogin = vi.fn();
    vi.stubGlobal('requestSharedRelogin', openLogin);
    const paymentUrl = 'https://mclient.alipay.com/cashier?order=ord-123';
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith('/api/logins')) loginRequests.push(url);
      const shell = commonShellMocks(url);
      if (shell) return shell;
      if (url === '/api/coupons/accounts') {
        return jsonResponse({
          accounts: [
            {
              id: 'acc-1',
              name: '卡券号',
              phone_masked: '138****0001',
              logged_in: true,
              status: 'active',
              credential_revision: 1,
            },
          ],
          reminders: { accounts: {} },
        });
      }
      if (url.startsWith('/api/coupons/pending')) {
        return jsonResponse({ pending_orders: [] });
      }
      if (url.startsWith('/api/coupons?')) {
        return jsonResponse({
          items: [
            {
              id: 'cpn-1',
              name: '满50减5话费券',
              category: 'fee',
              amount: '5',
              unit: '元',
              status: 'available',
              use_kind: 'recharge',
              worth_recharging: true,
              recharge_discount: '9.0折',
            },
          ],
          pending_orders: [],
          page: 1,
          total: 1,
          has_more: false,
        });
      }
      if (url === '/api/coupons/use/prepare') {
        return jsonResponse({
          operation_id: 'op-r1',
          kind: 'recharge',
          coupon_name: '满50减5话费券',
          account_masked: '138****0001',
          requires_sms: false,
          choices: [
            { value: '50', label: '充 50 元 · 实付 45 元' },
            { value: '100', label: '充 100 元 · 实付 95 元' },
          ],
          message: '请选择充值档位。',
        });
      }
      if (url === '/api/coupons/use/confirm') {
        confirmedPayloads.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
        return jsonResponse({ state: 'payment_required', order_id: 'ord-123' });
      }
      if (url === '/api/coupons/use/payment') {
        linkRequests.push(JSON.parse(String(init?.body)));
        if (linkRequests.length === 1) {
          return jsonResponse({ code: 'ALIPAY_RELOGIN_REQUIRED', error: '官方支付网关提示重新登录（CV3）' }, 409);
        }
        return jsonResponse({
          amount: '45.00',
          credit_amount: '50.00',
          payment_url: paymentUrl,
          qr_image: 'data:image/png;base64,AAAA',
        });
      }
      return jsonResponse({});
    });

    render(
      <WorkspaceProviders nonce="p4-test-nonce" motion={false}>
        <CouponsPage />
      </WorkspaceProviders>,
    );

    expect(await screen.findByText('满50减5话费券')).toBeInTheDocument();
    fireEvent.click(screen.getByText('充值使用').closest('button')!);
    expect(await screen.findByText('充值档位方案')).toBeInTheDocument();
    fireEvent.click(screen.getByText('生成支付订单').closest('button')!);
    expect(await screen.findByText('官方支付网关提示重新登录（CV3）')).toBeInTheDocument();
    expect(linkRequests).toHaveLength(1);
    expect(openLogin).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '用当前账号重取链接' }));
    expect(await screen.findByText('打开支付宝付款')).toBeInTheDocument();
    expect(linkRequests).toEqual([false, true].map((refresh) => ({
      login_id: 'acc-1', order_id: 'ord-123', refresh, captcha_token: '',
    })));
    expect(confirmedPayloads).toMatchObject([{ operation_id: 'op-r1', charge_amount: '50' }]);
    expect(loginRequests).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: '复制支付链接' }));
    const field = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: '手动复制支付链接' });
    expect(field).toHaveValue(paymentUrl);
    expect(field.readOnly).toBe(true);
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, paymentUrl.length]);
  });

  it('F-08: MobileRightsPage displays a single eligibility alert for non-Guizhou accounts without triple queries', async () => {
    const called: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      called.push(url);
      const shell = commonShellMocks(url);
      if (shell) return shell;
      if (url === '/api/mobile-rights/accounts') {
        return jsonResponse({
          accounts: [
            {
              id: 'acc-bj',
              name: '非贵州号',
              phone_masked: '139****0009',
              logged_in: true,
              status: 'active',
              eligible: false,
            },
          ],
        });
      }
      return jsonResponse({});
    });

    render(
      <WorkspaceProviders nonce="p4-test-nonce" motion={false}>
        <MobileRightsPage />
      </WorkspaceProviders>,
    );

    expect(await screen.findByText('该账号非贵州移动或不符合本模块资格')).toBeInTheDocument();
    expect(called.some((u) => u.includes('/api/mobile-rights/query'))).toBe(false);
    expect(called.some((u) => u.includes('/api/mobile-rights/youth-query'))).toBe(false);
    expect(called.some((u) => u.includes('/api/mobile-rights/points-query'))).toBe(false);
  });

  it('F-09: RechargePage injects X-CSRF-Token and does not auto-spam upstream checkin on tab switch', async () => {
    document.documentElement.dataset.apiBase = '/recharge';
    const csrfMeta = document.createElement('meta');
    csrfMeta.name = 'csrf-token';
    csrfMeta.content = 'csrf-xyz';
    document.head.append(csrfMeta);

    const checkinRuns: Array<{ headers: HeadersInit | undefined; body: unknown }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const shell = commonShellMocks(url);
      if (shell) return shell;
      if (url === '/recharge/api/accounts') {
        return jsonResponse({
          accounts: [{ id: 'r-1', login_id: 'acc-1', name: '主号', authenticated: true }],
          logins: [
            {
              id: 'acc-1',
              name: '主号',
              phone_masked: '138****0001',
              logged_in: true,
              status: 'active',
            },
          ],
          jobs: {},
          checkin: {
            settings: { enabled: true, time: '00:01' },
            records: {
              'acc-1': {
                progress: {
                  date: '2026-11-26',
                  month: '2026-11',
                  streak: 3,
                  status: '待签到',
                  task: '每日签到',
                },
              },
            },
          },
          server_time: '2026-11-26T09:00:00+08:00',
        });
      }
      if (url === '/recharge/api/checkin/run') {
        checkinRuns.push({ headers: init?.headers, body: JSON.parse(String(init?.body ?? '{}')) });
        return jsonResponse({ today_signed: true, message: '签到成功' });
      }
      return jsonResponse({});
    });

    render(
      <WorkspaceProviders nonce="p4-test-nonce" motion={false}>
        <RechargePage />
      </WorkspaceProviders>,
    );

    expect(await screen.findByText('138****0001')).toBeInTheDocument();
    fireEvent.click(screen.getByText('连续打卡'));
    expect(await screen.findByText('3 / 7 天')).toBeInTheDocument();
    // F-09: clicking tab does NOT fire upstream /api/checkin/run automatically
    expect(checkinRuns).toHaveLength(0);

    fireEvent.click(screen.getByText('查询进度').closest('button')!);
    await waitFor(() => expect(checkinRuns).toHaveLength(1));
    expect((checkinRuns[0]?.headers as Record<string, string>)['X-CSRF-Token']).toBe('csrf-xyz');
  });

  it('P5: AccessPage renders setup/login cleanly and enforces shared rate-limit cooldown', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/access/status') {
        return jsonResponse({
          configured: true,
          local: true,
          authenticated: false,
          retry_after: 0,
        });
      }
      if (url === '/api/access/login') {
        return jsonResponse(
          { error: '访问密码错误，请等待 5 秒后再试。', code: 'ACCESS_PASSWORD_INCORRECT', retry_after: 5 },
          401,
        );
      }
      return jsonResponse({});
    });

    render(
      <WorkspaceProviders nonce="p4-test-nonce" motion={false}>
        <AccessPage />
      </WorkspaceProviders>,
    );

    expect(await screen.findByText('后台登录')).toBeInTheDocument();
    const pwdInput = document.querySelector('input[type="password"]') as HTMLInputElement;
    fireEvent.change(pwdInput, { target: { value: 'wrong-pass' } });
    fireEvent.click(screen.getByText(/^登\s*录$/).closest('button')!);

    expect(await screen.findByText(/访问密码错误/)).toBeInTheDocument();
    expect(await screen.findByText(/秒后可重试/)).toBeInTheDocument();
  });
});
