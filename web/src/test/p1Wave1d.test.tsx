import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceProviders } from '../core/providers';
import { PlatformsPage } from '../pages/platforms/PlatformsPage';
import { NetworkEndpoints } from '../shell/NetworkEndpoints';

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeNetworkPayload(ipv4: string[] = ['http://192.168.1.10:5500/']) {
  return {
    managed: true,
    port: 5500,
    port_editable: true,
    applying: false,
    local: ['http://127.0.0.1:5500/'],
    listening: { ipv4, ipv6: [] },
    active: { ipv4: ipv4.length > 0, ipv6: false },
    settings: { ipv4: true, ipv6: false, custom: false, addresses: [] },
    addresses: ipv4.map((url) => ({
      address: url.replace(/^http:\/\//, '').replace(/:5500\/$/, ''),
      family: 'ipv4' as const,
      url,
      interface_name: 'eth0',
      available: true,
      listening: true,
    })),
  };
}

function installPageMeta(page: Record<string, unknown>, network?: Record<string, unknown>) {
  document.head.innerHTML = '';
  const pageMeta = document.createElement('meta');
  pageMeta.name = 'workspace-page';
  pageMeta.content = JSON.stringify(page);
  document.head.append(pageMeta);

  const nonceMeta = document.createElement('meta');
  nonceMeta.name = 'workspace-csp-nonce';
  nonceMeta.content = 'wave1d-nonce';
  document.head.append(nonceMeta);

  if (network) {
    const netMeta = document.createElement('meta');
    netMeta.name = 'workspace-network';
    netMeta.content = JSON.stringify(network);
    document.head.append(netMeta);
  }
}

async function flushMicrotasks(rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

describe('P1 Wave 1D regressions (R-H20 frontend network polling)', () => {
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
    document.head.innerHTML = '';
    window.location.hash = '';
    window.sessionStorage.clear();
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
    window.location.hash = '';
    window.sessionStorage.clear();
  });

  it('R-H20: NetworkEndpoints polls at 15s (not 5s) and manual refresh hits ?refresh=1', async () => {
    installPageMeta(
      { routeKey: 'home', workspace: 'home', feature: '' },
      { active: { ipv4: true, ipv6: false }, listening: { ipv4: ['http://192.168.1.10:5500/'], ipv6: [] } },
    );

    const networkUrls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith('/api/network/status')) {
        networkUrls.push(url);
        return jsonResponse(
          makeNetworkPayload(
            url.includes('refresh=1')
              ? ['http://192.168.1.99:5500/']
              : ['http://192.168.1.10:5500/'],
          ),
        );
      }
      return jsonResponse({});
    });

    await act(async () => {
      render(
        <WorkspaceProviders nonce="wave1d-nonce" motion={false}>
          <NetworkEndpoints />
        </WorkspaceProviders>,
      );
      await flushMicrotasks();
    });

    // Initial network meta prevents redundant mount fetch
    expect(networkUrls).toEqual([]);

    // 5s and 10s must NOT poll
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(networkUrls).toEqual([]);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(networkUrls).toEqual([]);

    // 15s triggers one cached poll
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(networkUrls).toEqual(['/api/network/status']);

    // Clicking manual refresh hits /api/network/status?refresh=1
    const refreshBtn = screen.getByRole('button', { name: '刷新访问地址' });
    await act(async () => {
      fireEvent.click(refreshBtn);
      await flushMicrotasks();
    });
    expect(networkUrls).toEqual(['/api/network/status', '/api/network/status?refresh=1']);
    expect(screen.getByText('192.168.1.99:5500')).toBeInTheDocument();
  });

  it('R-H20: PlatformsPage skips network polling off the network tab, polls on the network tab, and 刷新地址 sends ?refresh=1', async () => {
    installPageMeta(
      { routeKey: 'platforms', workspace: 'platforms', feature: '', managePackages: false },
      { active: { ipv4: true, ipv6: false }, listening: { ipv4: ['http://192.168.1.10:5500/'], ipv6: [] } },
    );

    const networkUrls: string[] = [];
    let platformPolls = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/platforms') {
        platformPolls += 1;
        return jsonResponse({
          platforms: [],
          warning: '',
          server_time: '2026-11-26T09:00:00+08:00',
        });
      }
      if (url === '/api/features') {
        return jsonResponse({ features: [], default_order: [] });
      }
      if (url.startsWith('/api/network/status')) {
        networkUrls.push(url);
        return jsonResponse(
          makeNetworkPayload(
            url.includes('refresh=1')
              ? ['http://192.168.1.88:5500/']
              : ['http://192.168.1.10:5500/'],
          ),
        );
      }
      if (url === '/api/access/status') {
        return jsonResponse({
          configured: false,
          local: true,
          authenticated: false,
          retry_after: 0,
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
      if (url === '/api/navigation/issues') {
        return jsonResponse({
          counts: {},
          coupon_reminders: { accounts: {}, total: 0 },
          member_benefit_counts: {},
          net_age_counts: {},
          checked_at: '2026-11-26T09:00:00+08:00',
        });
      }
      return jsonResponse({});
    });

    await act(async () => {
      render(
        <WorkspaceProviders nonce="wave1d-nonce" motion={false}>
          <PlatformsPage />
        </WorkspaceProviders>,
      );
      await flushMicrotasks(8);
    });

    // Mount reads /api/network/status once for the KPI card (activeTab === 'features')
    expect(networkUrls).toEqual(['/api/network/status']);
    const initialPlatformPolls = platformPolls;

    // Advance 10s (two 5s ticks) while activeTab !== 'network' -> platforms polls twice, network polls 0 times
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000);
      await flushMicrotasks(6);
    });
    expect(platformPolls).toBeGreaterThanOrEqual(initialPlatformPolls + 2);
    expect(networkUrls).toEqual(['/api/network/status']);

    // Window focus off network tab also must NOT trigger /api/network/status from PlatformsPage
    // (Note: NetworkEndpoints in WorkspaceShell listens to focus, so test switching to network tab next)
    const networkTab = screen.getByRole('tab', { name: /网络监听/ });
    await act(async () => {
      fireEvent.click(networkTab);
      await flushMicrotasks(6);
    });
    const afterSwitchCount = networkUrls.length;
    expect(afterSwitchCount).toBeGreaterThanOrEqual(2);

    // Advance 5s while on 'network' tab -> PlatformsPage polls /api/network/status
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
      await flushMicrotasks(6);
    });
    expect(networkUrls.length).toBeGreaterThanOrEqual(afterSwitchCount + 1);

    // Clicking "刷新地址" sends /api/network/status?refresh=1
    const refreshAddressBtn = screen.getByText('刷新地址').closest('button')!;
    await act(async () => {
      fireEvent.click(refreshAddressBtn);
      await flushMicrotasks(6);
    });
    expect(networkUrls[networkUrls.length - 1]).toBe('/api/network/status?refresh=1');
    expect(screen.getByText('http://192.168.1.88:5500/')).toBeInTheDocument();
  });
});
