import { render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceProviders } from '../core/providers';
import { resolveDestination } from '../entries/access';
import { CouponUseModal } from '../pages/coupons/CouponUseModal';
import { ChunkErrorBoundary } from '../shell/WorkspaceApp';
import { useRefreshQueue } from '../shell/hooks/useRefreshQueue';

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Audit regression coverage (S-04, B-03, B-04, B-15)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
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
    await new Promise((resolve) => setTimeout(resolve, 60));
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
});
