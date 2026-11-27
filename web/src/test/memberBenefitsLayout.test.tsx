import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceProviders } from '../core/providers';
import { MemberBenefitsPage } from '../pages/member-benefits/MemberBenefitsPage';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function commonShellMocks(url: string): Response | null {
  if (url === '/api/csrf') return jsonResponse({ token: 'csrf-mb-layout' });
  if (url === '/api/features') {
    return jsonResponse({
      features: [{ id: 'member-benefits', title: '会员领取', path: '/member-benefits', enabled: true }],
    });
  }
  if (url === '/api/navigation/issues') return jsonResponse({ counts: {} });
  if (url === '/api/network') return jsonResponse({ endpoints: [], access_mode: 'local' });
  if (url === '/api/updates') return jsonResponse({ status: 'up_to_date', current_version: '2.1.0' });
  return null;
}

function installMeta(): void {
  const existing = document.querySelector('meta[name="workspace-page-context"]');
  if (existing) existing.remove();
  const meta = document.createElement('meta');
  meta.name = 'workspace-page-context';
  meta.content = JSON.stringify({
    routeKey: 'member-benefits',
    workspace: 'member-benefits',
    feature: 'member-benefits',
    spaRoutes: ['member-benefits'],
  });
  document.head.appendChild(meta);
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('MemberBenefitsPage layout optimization', () => {
  it('renders full-width member card, browsable inline catalog with tab switch/search/price sort, and radio choice drawer pre-selection', async () => {
    installMeta();

    const freeOffers = Array.from({ length: 15 }, (_, idx) => ({
      id: `free-${idx + 1}`,
      name:
        idx === 0
          ? 'QQ音乐豪华绿钻月卡'
          : idx === 1
            ? '喜茶15元满减券'
            : `免费权益商品${idx + 1}`,
      price_cents: 0,
      can_claim: true,
    }));

    const discountOffers = [
      { id: 'disc-1', name: '咪咕视频钻石会员月卡', price_cents: 1500 },
      { id: 'disc-2', name: '移动云盘图文AI权益包', price_cents: 300 },
      { id: 'disc-3', name: '霸王茶姬15元满减券', price_cents: 750 },
    ];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      const shell = commonShellMocks(url);
      if (shell) return shell;
      if (url === '/api/logins') {
        return jsonResponse({
          accounts: [
            {
              id: 'acc-1',
              name: '18218974735',
              phone_masked: '182****4735',
              logged_in: true,
              status: 'active',
              credential_revision: 1,
            },
          ],
        });
      }
      if (url.startsWith('/api/member-benefits/status')) {
        return jsonResponse({
          members: [
            {
              id: '1055',
              name: '铂金会员（校园版）',
              url: 'https://dev.coc.10086.cn/coc3/canvas/rightsmarket-h5-canvas/online/wdqy?memberId=1055',
              benefits: [
                {
                  key: 'bag-key',
                  name: '权益福袋',
                  kind: '福袋',
                  claim_flow: 'campus',
                  claimed: false,
                  remaining: 1,
                  can_inspect: true,
                  offers: [],
                  selection: { can_check: false, offers: freeOffers },
                },
                {
                  key: 'disc-key',
                  name: '五折购1款',
                  kind: '五折购',
                  claimed: false,
                  remaining: 1,
                  can_inspect: true,
                  offers: [],
                  selection: { can_check: true, offers: discountOffers },
                },
              ],
            },
          ],
          products: [],
          product_note: '',
        });
      }
      return jsonResponse({});
    });

    const { container } = render(
      <WorkspaceProviders nonce="mb-layout-nonce" motion={false}>
        <MemberBenefitsPage />
      </WorkspaceProviders>,
    );

    // Full-width member card renders without a noisy blue info alert banner
    expect(await screen.findByText('铂金会员（校园版）')).toBeInTheDocument();
    expect(container.querySelector('.ws-member-card-wide')).not.toBeNull();
    expect(container.querySelector('.ant-alert-info')).toBeNull();

    // Both benefits show offer counts and price range summaries
    expect(screen.getByText('15 款可选 · 0 元免费领')).toBeInTheDocument();
    expect(screen.getByText('3 款可选 · ¥3.00 – ¥15.00')).toBeInTheDocument();

    // Inline catalog defaults to 权益福袋, chunks > 12 items for deferred rendering, and supports search
    expect(screen.getByText('QQ音乐豪华绿钻月卡')).toBeInTheDocument();
    const offerGrids = container.querySelectorAll('.ws-member-offer-grid');
    expect(offerGrids).toHaveLength(2);
    expect(offerGrids[0]).not.toHaveClass('ws-member-offer-chunk-deferred');
    expect(offerGrids[1]).toHaveClass('ws-member-offer-chunk-deferred');

    const searchInput = screen.getByLabelText('搜索可选权益商品');
    fireEvent.change(searchInput, { target: { value: '喜茶' } });
    expect(screen.getByText('喜茶15元满减券')).toBeInTheDocument();
    expect(screen.queryByText('QQ音乐豪华绿钻月卡')).not.toBeInTheDocument();

    // Switch inline catalog tab to 五折购1款 and verify price sort
    fireEvent.click(screen.getByRole('button', { name: /五折购1款 · 半价/ }));
    expect(screen.getByText('移动云盘图文AI权益包')).toBeInTheDocument();
    fireEvent.click(screen.getByText('低价优先'));
    const tiles = [...container.querySelectorAll<HTMLButtonElement>('.ws-member-offer-tile')];
    expect(tiles[0]?.textContent).toContain('移动云盘图文AI权益包');
    expect(tiles[0]?.textContent).toContain('¥3.00');

    // Clicking an offer tile directly opens the Claim Wizard Drawer with that exact offer pre-selected
    fireEvent.click(screen.getByText('霸王茶姬15元满减券').closest('button')!);
    await waitFor(() => {
      expect(screen.getByText('已选：霸王茶姬15元满减券')).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: '下一步：核对资格与协议' })).not.toBeDisabled();
  });

  it('shows retry empty state instead of misleading no-records message on 502 error and recovers on retry', async () => {
    installMeta();
    let statusCalls = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      const shell = commonShellMocks(url);
      if (shell) return shell;
      if (url === '/api/logins') {
        return jsonResponse({
          accounts: [
            {
              id: 'acc-1',
              name: '18218974735',
              phone_masked: '182****4735',
              logged_in: true,
              status: 'active',
              credential_revision: 1,
            },
          ],
        });
      }
      if (url.startsWith('/api/member-benefits/status')) {
        statusCalls += 1;
        if (statusCalls === 1) {
          return jsonResponse(
            { error: '官方没有返回会员清单，请稍后刷新。', code: 'MEMBER_FORMAT' },
            502,
          );
        }
        return jsonResponse({
          members: [
            {
              id: '1055',
              name: '铂金会员（校园版）',
              benefits: [],
            },
          ],
          products: [],
          product_note: '',
        });
      }
      return jsonResponse({});
    });

    render(
      <WorkspaceProviders nonce="mb-error-nonce" motion={false}>
        <MemberBenefitsPage />
      </WorkspaceProviders>,
    );

    expect(await screen.findByText('官方没有返回会员清单，请稍后刷新。')).toBeInTheDocument();
    expect(screen.getByText('本次会员权益查询未完成，请稍后点击重试。')).toBeInTheDocument();
    expect(screen.queryByText('暂无会员权益记录，请选择有效账号或点击刷新。')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /重新查询/ }));
    expect(await screen.findByText('铂金会员（校园版）')).toBeInTheDocument();
    expect(statusCalls).toBe(2);
  });
});
