import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CouponCaptchaFrame } from '../components/CouponCaptchaFrame';
import { LoginCaptchaFrame } from '../components/LoginCaptchaFrame';
import { WorkspaceProviders } from '../core/providers';
import { CouponUseModal } from '../pages/coupons/CouponUseModal';

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function setupMeta(): void {
  document.head.innerHTML = '';
  const csrfMeta = document.createElement('meta');
  csrfMeta.name = 'workspace-csrf-token';
  csrfMeta.content = 'm16-test-csrf-token';
  document.head.append(csrfMeta);
  const nonceMeta = document.createElement('meta');
  nonceMeta.name = 'workspace-csp-nonce';
  nonceMeta.content = 'm16-test-nonce';
  document.head.append(nonceMeta);
}

describe('P2 Wave 2C (R-M16): sandboxed risk iframe & captcha iframe hardening', () => {
  beforeEach(() => {
    setupMeta();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.head.innerHTML = '';
    for (const frame of document.querySelectorAll('iframe[src="/static/coupon-risk.html"]')) {
      frame.remove();
    }
  });

  it('CouponUseModal isolates risk SDK in hidden sandboxed iframe, rejects spoofed postMessage, and never injects top-level script', async () => {
    const confirmPayloads: Array<Record<string, unknown>> = [];
    const onSuccessToast = vi.fn();
    const onClose = vi.fn();

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/coupons/use/prepare') {
        return jsonResponse({
          operation_id: 'op-exchange-1',
          kind: 'exchange',
          coupon_name: '10 元话费兑换券',
          account_masked: '138****0001',
          requires_sms: false,
          choices: [],
          message: '确认后提交兑换申请。',
        });
      }
      if (url === '/api/coupons/use/confirm') {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        confirmPayloads.push(body);
        if (body.prepare_risk) {
          return jsonResponse({
            state: 'risk_required',
            sdk_server: '/coupon-verification/wallet/udid/c1?operation_id=op-exchange-1',
          });
        }
        return jsonResponse({
          state: 'accepted',
          message: '兑换申请已受理',
        });
      }
      return jsonResponse({});
    });

    const { unmount } = render(
      <WorkspaceProviders nonce="m16-test-nonce" motion={false}>
        <CouponUseModal
          mode={{
            kind: 'use',
            item: {
              id: 'b'.repeat(24),
              name: '10 元话费兑换券',
              category: 'fee',
              amount: '10',
              unit: '元',
              expires_at: '',
              source: '',
              description: '',
              status: 'available',
              use_kind: 'exchange',
            },
          }}
          loginId="login-m16"
          onClose={onClose}
          onApplyAccount={() => undefined}
          onOrderClosed={() => undefined}
          onOrderStatusUpdated={() => undefined}
          onSuccessToast={onSuccessToast}
        />
      </WorkspaceProviders>,
    );

    const confirmBtn = await screen.findByRole('button', { name: '确认兑换' });
    // Prepare must NEVER inject external script into document.head
    expect(document.head.querySelectorAll('script')).toHaveLength(0);

    fireEvent.click(confirmBtn);

    // Wait for hidden sandboxed risk iframe to be mounted
    let riskIframe: HTMLIFrameElement | null = null;
    await waitFor(() => {
      riskIframe = document.querySelector('iframe[src="/static/coupon-risk.html"]');
      expect(riskIframe).not.toBeNull();
    });

    const iframe = riskIframe!;
    expect(document.head.querySelectorAll('script')).toHaveLength(0);
    expect(iframe.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin');
    expect(iframe.getAttribute('aria-hidden')).toBe('true');
    expect(iframe.style.display).toBe('none');
    expect(confirmPayloads).toHaveLength(1);
    expect(confirmPayloads[0]?.prepare_risk).toBe(true);

    // Spy on parent -> iframe postMessage when iframe announces readiness
    const frameWindow = iframe.contentWindow!;
    const childPostMessage = vi.spyOn(frameWindow, 'postMessage');

    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          source: frameWindow,
          data: { type: 'coupon-risk-ready' },
        }),
      );
    });

    expect(childPostMessage).toHaveBeenCalledTimes(1);
    const [startMsg, targetOrigin] = childPostMessage.mock.calls[0]!;
    expect(targetOrigin).toBe(window.location.origin);
    expect(targetOrigin).not.toBe('*');
    const { requestId, sdkServer } = startMsg as {
      type: string;
      requestId: string;
      sdkServer: string;
    };
    expect((startMsg as { type: string }).type).toBe('coupon-risk-start');
    expect(typeof requestId).toBe('string');
    expect(requestId.length).toBeGreaterThan(0);
    expect(sdkServer).toBe('/coupon-verification/wallet/udid/c1?operation_id=op-exchange-1');

    // Spoofed messages (cross-origin, opaque "null" origin, wrong source, wrong requestId) MUST be ignored
    const spoofedEvents = [
      new MessageEvent('message', {
        origin: 'https://evil.example',
        source: frameWindow,
        data: { type: 'coupon-risk-result', requestId, token: 'evil-tok', lid: 'evil-lid' },
      }),
      new MessageEvent('message', {
        origin: 'null',
        source: frameWindow,
        data: { type: 'coupon-risk-result', requestId, token: 'null-tok', lid: 'null-lid' },
      }),
      new MessageEvent('message', {
        origin: window.location.origin,
        source: window,
        data: { type: 'coupon-risk-result', requestId, token: 'wrong-src-tok', lid: 'wrong-src-lid' },
      }),
      new MessageEvent('message', {
        origin: window.location.origin,
        source: frameWindow,
        data: { type: 'coupon-risk-result', requestId: 'wrong-id', token: 'wrong-id-tok', lid: 'wrong-id-lid' },
      }),
    ];

    await act(async () => {
      for (const evt of spoofedEvents) {
        window.dispatchEvent(evt);
      }
      await Promise.resolve();
    });

    expect(confirmPayloads).toHaveLength(1);
    expect(document.querySelector('iframe[src="/static/coupon-risk.html"]')).toBe(iframe);

    // Valid same-origin + matching source + matching requestId message completes flow and removes iframe
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          source: frameWindow,
          data: {
            type: 'coupon-risk-result',
            requestId,
            token: 'verified-risk-token',
            lid: 'verified-risk-lid',
          },
        }),
      );
    });

    await waitFor(() => expect(confirmPayloads).toHaveLength(2));
    expect(confirmPayloads[1]).toMatchObject({
      operation_id: 'op-exchange-1',
      risk_token: 'verified-risk-token',
      risk_lid: 'verified-risk-lid',
    });
    expect(document.querySelector('iframe[src="/static/coupon-risk.html"]')).toBeNull();
    expect(document.head.querySelectorAll('script')).toHaveLength(0);
    expect(onSuccessToast).toHaveBeenCalledWith('兑换成功', '兑换申请已受理');
    expect(onClose).toHaveBeenCalledWith(true);

    unmount();
  });

  it('CouponUseModal removes hidden risk iframe cleanly when unmounted mid-flight', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/coupons/use/prepare') {
        return jsonResponse({
          operation_id: 'op-unmount-1',
          kind: 'flow',
          coupon_name: '1GB 流量券',
          account_masked: '138****0002',
          requires_sms: false,
          choices: [],
        });
      }
      if (url === '/api/coupons/use/confirm') {
        return jsonResponse({
          state: 'risk_required',
          sdk_server: '/coupon-verification/wallet/udid/c1?operation_id=op-unmount-1',
        });
      }
      return jsonResponse({});
    });

    const { unmount } = render(
      <WorkspaceProviders nonce="m16-test-nonce" motion={false}>
        <CouponUseModal
          mode={{
            kind: 'use',
            item: {
              id: 'c'.repeat(24),
              name: '1GB 流量券',
              category: 'flow',
              amount: '1',
              unit: 'GB',
              expires_at: '',
              source: '',
              description: '',
              status: 'available',
              use_kind: 'flow',
            },
          }}
          loginId="login-m16"
          onClose={() => undefined}
          onApplyAccount={() => undefined}
          onOrderClosed={() => undefined}
          onOrderStatusUpdated={() => undefined}
          onSuccessToast={() => undefined}
        />
      </WorkspaceProviders>,
    );

    const confirmBtn = await screen.findByRole('button', { name: '确认兑换' });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(document.querySelector('iframe[src="/static/coupon-risk.html"]')).not.toBeNull();
    });

    unmount();
    expect(document.querySelector('iframe[src="/static/coupon-risk.html"]')).toBeNull();
  });

  it('CouponCaptchaFrame and LoginCaptchaFrame enforce sandbox="allow-scripts allow-same-origin" and reject spoofed messages', () => {
    const onCouponSuccess = vi.fn();
    const onLoginSuccess = vi.fn();
    const onLoginCancel = vi.fn();

    const { unmount } = render(
      <WorkspaceProviders nonce="m16-test-nonce" motion={false}>
        <CouponCaptchaFrame
          challenge={{ app_id: 'app-1', risk_id: 'risk-1' }}
          onSuccess={onCouponSuccess}
        />
        <LoginCaptchaFrame
          challengeId="chal-1"
          onSuccess={onLoginSuccess}
          onCancel={onLoginCancel}
        />
      </WorkspaceProviders>,
    );

    const couponFrame = screen.getByTitle('中国移动官方验证') as HTMLIFrameElement;
    const loginFrame = screen.getByTitle('中国移动官方登录滑块') as HTMLIFrameElement;

    expect(couponFrame.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin');
    expect(loginFrame.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin');

    // Spoofed origins/sources must be ignored
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: 'null',
          source: couponFrame.contentWindow,
          data: { type: 'coupon-captcha-success', token: 'spoof-null' },
        }),
      );
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: 'https://evil.example',
          source: couponFrame.contentWindow,
          data: { type: 'coupon-captcha-success', token: 'spoof-origin' },
        }),
      );
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          source: loginFrame.contentWindow,
          data: { type: 'coupon-captcha-success', token: 'spoof-source' },
        }),
      );
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: 'null',
          source: loginFrame.contentWindow,
          data: { type: 'app-login-captcha-success', challenge_id: 'chal-1', token: 'spoof-null' },
        }),
      );
    });

    expect(onCouponSuccess).not.toHaveBeenCalled();
    expect(onLoginSuccess).not.toHaveBeenCalled();

    // Valid same-origin + exact source messages succeed once
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          source: couponFrame.contentWindow,
          data: { type: 'coupon-captcha-success', token: 'valid-coupon-token' },
        }),
      );
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          source: loginFrame.contentWindow,
          data: { type: 'app-login-captcha-success', challenge_id: 'chal-1', token: 'valid-login-token' },
        }),
      );
    });

    expect(onCouponSuccess).toHaveBeenCalledTimes(1);
    expect(onCouponSuccess).toHaveBeenCalledWith('valid-coupon-token');
    expect(onLoginSuccess).toHaveBeenCalledTimes(1);
    expect(onLoginSuccess).toHaveBeenCalledWith('valid-login-token', 'chal-1');

    unmount();
  });
});
