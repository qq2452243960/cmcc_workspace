import { ApiError } from '../../core/http';

export const RISK_FRAME_SRC = '/static/coupon-risk.html';
export const RISK_SERVER_RE = /^\/coupon-verification\/wallet\/udid\/c1(?:\?[^#\s]*)?$/;

export function isSameOriginMessage(event: MessageEvent): boolean {
  try {
    const originApi = (
      globalThis as {
        Origin?: {
          from?: (value: unknown) => { isSameOrigin: (other: unknown) => boolean };
        };
      }
    ).Origin;
    if (originApi && typeof originApi.from === 'function') {
      let senderOrigin;
      try {
        senderOrigin = originApi.from(event);
      } catch {
        senderOrigin = originApi.from(event.origin);
      }
      return senderOrigin.isSameOrigin(originApi.from(window));
    }
  } catch {
    return false;
  }
  return event.origin !== 'null' && event.origin === window.location.origin;
}

export function createRiskRequestId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `risk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export function prepareExchangeRisk(
  sdkServer: string,
  signal?: AbortSignal,
): Promise<{ token: string; lid: string }> {
  if (!RISK_SERVER_RE.test(sdkServer)) {
    return Promise.reject(
      new ApiError(
        '官方用券步骤未完成，请重新打开用券窗口。',
        0,
        'RISK_INITIALIZATION_FAILED',
      ),
    );
  }
  if (signal?.aborted) {
    return Promise.reject(
      new ApiError(
        '官方用券校验已取消。',
        0,
        'RISK_INITIALIZATION_FAILED',
      ),
    );
  }
  return new Promise<{ token: string; lid: string }>((resolve, reject) => {
    const requestId = createRiskRequestId();
    const iframe = document.createElement('iframe');
    iframe.src = RISK_FRAME_SRC;
    iframe.title = '官方用券安全校验';
    iframe.setAttribute('sandbox', 'allow-scripts allow-same-origin');
    iframe.setAttribute('aria-hidden', 'true');
    iframe.style.display = 'none';

    let settled = false;
    let started = false;

    const cleanup = () => {
      window.clearTimeout(timer);
      window.removeEventListener('message', onMessage);
      signal?.removeEventListener('abort', onAbort);
      iframe.onload = null;
      iframe.onerror = null;
      iframe.remove();
    };

    const fail = (message: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new ApiError(message, 0, 'RISK_INITIALIZATION_FAILED'));
    };

    const succeed = (token: string, lid: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ token, lid });
    };

    const start = () => {
      if (settled || started) return;
      const target = iframe.contentWindow;
      if (!target) return;
      started = true;
      if (window.location.origin && window.location.origin !== 'null') {
        target.postMessage(
          { type: 'coupon-risk-start', requestId, sdkServer },
          window.location.origin,
        );
      }
    };

    const onAbort = () => {
      fail('官方用券校验已取消。');
    };

    const onMessage = (event: MessageEvent) => {
      if (settled) return;
      const frameWindow = iframe.contentWindow;
      if (!frameWindow || event.source !== frameWindow) return;
      if (!isSameOriginMessage(event)) return;
      const payload = event.data as Record<string, unknown> | null;
      if (!payload || typeof payload !== 'object') return;
      if (payload.type === 'coupon-risk-ready') {
        start();
        return;
      }
      if (payload.type !== 'coupon-risk-result') return;
      if (payload.requestId !== requestId) return;
      if (typeof payload.error === 'string' && payload.error) {
        fail(payload.error);
        return;
      }
      const token = payload.token;
      const lid = payload.lid;
      if (
        typeof token !== 'string'
        || !token
        || token.length > 8192
        || /[\r\n;]/.test(token)
        || typeof lid !== 'string'
        || !lid
        || lid.length > 8192
        || /[\r\n;]/.test(lid)
      ) {
        fail('官方用券校验未完成，请重试；已通过的短信校验会保留。');
        return;
      }
      succeed(token, lid);
    };

    const timer = window.setTimeout(() => {
      fail('官方用券校验超时，请重试；已通过的短信校验会保留。');
    }, 40000);

    iframe.onload = () => {
      start();
    };
    iframe.onerror = () => {
      fail('官方用券组件加载失败，请重新打开用券窗口。');
    };

    window.addEventListener('message', onMessage);
    signal?.addEventListener('abort', onAbort, { once: true });
    document.body.append(iframe);
  });
}
