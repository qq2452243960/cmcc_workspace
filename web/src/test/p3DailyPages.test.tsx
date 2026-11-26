import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceProviders } from '../core/providers';
import { MonthlyCouponPage } from '../pages/monthly-coupon/MonthlyCouponPage';
import { NetAgePage } from '../pages/net-age/NetAgePage';
import { PlatformsPage } from '../pages/platforms/PlatformsPage';

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function commonShellMocks(url: string): Response | null {
  if (url === '/api/features') {
    return jsonResponse({
      features: [
        {
          id: 'monthly-coupon',
          title: '每月话费券',
          home: '/monthly-coupon',
          enabled: true,
          active: true,
          state: 'running',
          can_delete: false,
        },
      ],
      default_order: ['monthly-coupon'],
    });
  }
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

describe('P3: Platforms, Monthly Coupon, and Net Age', () => {
  beforeEach(() => {
    document.head.innerHTML = '';
    const pageMeta = document.createElement('meta');
    pageMeta.name = 'workspace-page';
    pageMeta.content = JSON.stringify({
      routeKey: 'monthly-coupon',
      workspace: 'monthly-coupon',
      feature: 'monthly-coupon',
      managePackages: true,
    });
    document.head.append(pageMeta);
    const nonceMeta = document.createElement('meta');
    nonceMeta.name = 'workspace-csp-nonce';
    nonceMeta.content = 'p3-test-nonce';
    document.head.append(nonceMeta);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('F-06: MonthlyCouponPage per-row auto toggle preserves model.automation.time', async () => {
    const savedSettings: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const shell = commonShellMocks(url);
      if (shell) return shell;
      if (url === '/api/monthly-coupon/status') {
        return jsonResponse({
          accounts: [
            {
              id: 'acc-1',
              name: '主号',
              phone_masked: '138****0001',
              logged_in: true,
              status: 'active',
              eligible: true,
              direct_state: 'available',
              bonus_state: 'pending',
              auto_enabled: true,
              task_progress: 33,
              punch_days: 1,
            },
          ],
          automation: {
            enabled: true,
            time: '09:45',
            retry_interval_minutes: 10,
            max_retries: 3,
          },
          page: { entry_url: 'https://example.com', default_entry_url: 'https://example.com' },
          server_time: '2026-11-26T09:00:00+08:00',
        });
      }
      if (url === '/api/monthly-coupon/settings') {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        savedSettings.push(body);
        return jsonResponse({ message: '已停用自动执行。' });
      }
      return jsonResponse({});
    });

    render(
      <WorkspaceProviders nonce="p3-test-nonce" motion={false}>
        <MonthlyCouponPage />
      </WorkspaceProviders>,
    );

    expect(await screen.findByText('138****0001')).toBeInTheDocument();
    fireEvent.click(screen.getByText('停用自动').closest('button')!);
    await waitFor(() => expect(savedSettings).toHaveLength(1));
    expect(savedSettings[0]).toMatchObject({
      login_ids: ['acc-1'],
      enabled: false,
      time: '09:45',
      retry_interval_minutes: 10,
      max_retries: 3,
    });
  });

  it('F-04: NetAgePage opens confirmation modal on single offer without auto-sending SMS', async () => {
    const calls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      calls.push(url);
      const shell = commonShellMocks(url);
      if (shell) return shell;
      if (url === '/api/net-age/accounts') {
        return jsonResponse({
          accounts: [
            {
              id: 'acc-1',
              name: '网龄测试',
              phone_masked: '138****0001',
              logged_in: true,
              status: 'active',
            },
          ],
          available_counts: { 'acc-1': 1 },
        });
      }
      if (url === '/api/net-age/surprise/auto') {
        return jsonResponse({ enabled: true, active: true, accounts: [] });
      }
      if (url === '/api/seven-day/status') {
        return jsonResponse({ error: 'disabled' }, 404);
      }
      if (url.startsWith('/api/net-age/status')) {
        return jsonResponse({
          age: '10年',
          level: 'V5',
          available_count: 1,
          rows: {
            flow: {
              status: '可领取',
              available: true,
              offers: [{ id: 'offer-1', name: '10GB 月月领流量包', received: false }],
            },
          },
        });
      }
      if (url === '/api/net-age/claim') {
        return jsonResponse({
          operation: 'op-1',
          offer: '10GB 月月领流量包',
          needs_slider: false,
          notice: '需短信验证',
        });
      }
      if (url === '/api/net-age/verification/sms') {
        return jsonResponse({ message: '验证码已发', retry_after: 60 });
      }
      return jsonResponse({});
    });

    render(
      <WorkspaceProviders nonce="p3-test-nonce" motion={false}>
        <NetAgePage />
      </WorkspaceProviders>,
    );

    const claimBtn = await screen.findByText(/^领\s*取$/);
    fireEvent.click(claimBtn.closest('button')!);

    // Modal opens first WITHOUT calling /api/net-age/claim or /verification/sms automatically
    expect((await screen.findAllByText(/10GB 月月领流量包/)).length).toBeGreaterThanOrEqual(1);
    expect(calls.some((u) => u.includes('/api/net-age/claim'))).toBe(false);
    expect(calls.some((u) => u.includes('/api/net-age/verification/sms'))).toBe(false);

    // User clicks 确认领取 -> prepares verification, STILL does not auto-send SMS
    fireEvent.click(screen.getByText('确认领取').closest('button')!);
    expect(await screen.findByPlaceholderText('输入 6 位短信验证码')).toBeInTheDocument();
    expect(calls.some((u) => u.includes('/api/net-age/verification/sms'))).toBe(false);

    // User explicitly clicks 获取验证码 -> sends SMS once
    fireEvent.click(screen.getByText('获取验证码').closest('button')!);
    expect(await screen.findByText(/验证码已发/)).toBeInTheDocument();
    expect(calls.filter((u) => u.includes('/api/net-age/verification/sms'))).toHaveLength(1);
  });

  it('PlatformsPage renders features table and imports/exports controls when managePackages is true', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      const shell = commonShellMocks(url);
      if (shell) return shell;
      if (url === '/api/platforms') {
        return jsonResponse({ platforms: [], warning: '', server_time: '' });
      }
      if (url === '/api/network/status') {
        return jsonResponse({
          port: 5500,
          managed: true,
          port_editable: true,
          restart_required: false,
          applying: false,
          dynamic: false,
          warning: '',
          local: ['http://127.0.0.1:5500'],
          ipv4: [],
          ipv6: [],
          listening: { ipv4: [], ipv6: [] },
          settings: { ipv4: false, ipv6: false, custom: false, addresses: [] },
          addresses: [],
        });
      }
      if (url === '/api/access/status') {
        return jsonResponse({ configured: true, local: true, authenticated: true, retry_after: 0 });
      }
      return jsonResponse({});
    });

    render(
      <WorkspaceProviders nonce="p3-test-nonce" motion={false}>
        <PlatformsPage />
      </WorkspaceProviders>,
    );

    expect(await screen.findByText('导入活动包')).toBeInTheDocument();
    expect(await screen.findByText('每月话费券')).toBeInTheDocument();
  });
});
