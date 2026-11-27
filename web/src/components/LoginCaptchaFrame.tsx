import { Alert, Button, Flex } from 'antd';
import { useEffect, useRef } from 'react';

export interface LoginCaptchaFrameProps {
  challengeId: string;
  disabled?: boolean;
  onSuccess: (token: string, challengeId: string) => void;
  onCancel: () => void;
}

export function LoginCaptchaFrame({
  challengeId,
  disabled = false,
  onSuccess,
  onCancel,
}: LoginCaptchaFrameProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const consumedRef = useRef(false);
  const onSuccessRef = useRef(onSuccess);
  onSuccessRef.current = onSuccess;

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
      if (!payload || payload.type !== 'app-login-captcha-success') return;
      if (payload.challenge_id !== challengeId) return;
      if (
        typeof payload.token !== 'string'
        || payload.token.length === 0
        || payload.token.length > 4096
      ) {
        return;
      }
      consumedRef.current = true;
      onSuccessRef.current(payload.token, challengeId);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [challengeId]);

  const src = `/static/login-captcha.html?${new URLSearchParams({ challenge_id: challengeId })}`;

  return (
    <Flex vertical gap={8}>
      <Alert
        type="warning"
        showIcon
        title="需要官方滑块验证"
        description="请在下方完成官方滑块，通过后自动继续登录，无需重发短信。"
      />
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
          title="中国移动官方登录滑块"
          src={src}
          sandbox="allow-scripts allow-same-origin"
          style={{ display: 'block', width: '100%', height: 260, border: 0 }}
        />
      </div>
      <div>
        <Button size="small" disabled={disabled} onClick={onCancel}>
          取消验证
        </Button>
      </div>
    </Flex>
  );
}
