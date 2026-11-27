import { Alert, Flex } from 'antd';
import { useEffect, useRef } from 'react';

export interface CouponCaptchaFrameProps {
  challenge?: Record<string, string> | null;
  title?: string;
  description?: string;
  onSuccess: (token: string) => void;
}

export function CouponCaptchaFrame({
  challenge,
  title = '中国移动官方验证',
  description = '官方验证通过后会自动继续，无需再次点击。',
  onSuccess,
}: CouponCaptchaFrameProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const consumedRef = useRef(false);
  const onSuccessRef = useRef(onSuccess);
  onSuccessRef.current = onSuccess;

  const query = challenge ? new URLSearchParams(challenge).toString() : '';
  const src = `/static/coupon-captcha.html${query ? `?${query}` : ''}`;

  useEffect(() => {
    consumedRef.current = false;
    const onMessage = (event: MessageEvent) => {
      const frameWindow = iframeRef.current?.contentWindow;
      if (!frameWindow || consumedRef.current) return;
      if (
        event.source !== frameWindow
        || event.origin === 'null'
        || event.origin !== window.location.origin
      ) {
        return;
      }
      const payload = event.data as Record<string, unknown> | null;
      if (!payload || payload.type !== 'coupon-captcha-success') return;
      if (
        typeof payload.token !== 'string'
        || payload.token.length === 0
        || payload.token.length > 4096
      ) {
        return;
      }
      consumedRef.current = true;
      onSuccessRef.current(payload.token);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [src]);

  return (
    <Flex vertical gap={8}>
      <Alert type="warning" showIcon title={description} />
      <div
        style={{
          border: '1px solid var(--ws-line)',
          borderRadius: 8,
          overflow: 'hidden',
          background: '#ffffff',
          colorScheme: 'light',
        }}
      >
        <iframe
          ref={iframeRef}
          title={title}
          src={src}
          sandbox="allow-scripts allow-same-origin"
          style={{ display: 'block', width: '100%', height: 260, border: 0 }}
        />
      </div>
    </Flex>
  );
}
