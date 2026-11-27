import { Alert, Button, Flex, Input, Modal, Space, Typography } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { sendStarDayLoginSms, submitStarDayLoginSms } from '../../api/starDay';
import type { StarDayAccount } from '../../api/starDay';

const { Text } = Typography;

const SMS_DEFAULT_HINT = '点击“获取验证码”主动发送星动日活动短信验证码，登录态最多复用 2 小时。';

export interface StarDaySmsModalProps {
  account: StarDayAccount | null;
  working: boolean;
  runLocked: (action: () => Promise<void>) => Promise<void>;
  onClose: () => void;
  onSuccess: (message: string) => void;
  onRefresh: () => Promise<void>;
}

// F-03: Opens SMS recovery modal WITHOUT auto-sending SMS; R-L02: 1s interval depends strictly on [open]
export function StarDaySmsModal({
  account,
  working,
  runLocked,
  onClose,
  onSuccess,
  onRefresh,
}: StarDaySmsModalProps) {
  const [code, setCode] = useState('');
  const [message, setMessage] = useState(SMS_DEFAULT_HINT);
  const [error, setError] = useState('');
  const [readyAt, setReadyAt] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const mountedRef = useRef(true);

  const open = account !== null;
  const accountId = account?.id ?? null;

  useEffect(
    () => () => {
      mountedRef.current = false;
    },
    [],
  );

  useEffect(() => {
    if (!accountId) return;
    setCode('');
    setMessage(SMS_DEFAULT_HINT);
    setError('');
    setReadyAt(0);
    setNow(Date.now());
  }, [accountId]);

  useEffect(() => {
    if (!open) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [open]);

  const handleSendSms = async () => {
    if (!account) return;
    const targetId = account.id;
    await runLocked(async () => {
      try {
        const res = await sendStarDayLoginSms(targetId);
        if (!mountedRef.current) return;
        const ts = Date.now();
        setNow(ts);
        setReadyAt(ts + res.retry_after * 1000);
        setMessage(res.message);
        setError('');
      } catch (err) {
        if (mountedRef.current) {
          setError(err instanceof Error ? err.message : '发送失败。');
        }
      }
    });
  };

  const handleSubmitSms = async () => {
    if (!account) return;
    const targetId = account.id;
    const trimmed = code.trim();
    await runLocked(async () => {
      try {
        const res = await submitStarDayLoginSms(targetId, trimmed);
        onClose();
        onSuccess(res.message);
        await onRefresh();
      } catch (err) {
        if (mountedRef.current) {
          setError(err instanceof Error ? err.message : '验证失败。');
        }
      }
    });
  };

  const smsWait = open ? Math.max(0, Math.ceil((readyAt - now) / 1000)) : 0;

  return (
    <Modal
      open={open}
      title="星动日活动短信登录恢复"
      okText="提交登录"
      cancelText="取消"
      confirmLoading={working}
      okButtonProps={{
        disabled: working || !account || !/^\d{6}$/.test(code.trim()),
      }}
      onOk={() => void handleSubmitSms()}
      onCancel={() => {
        if (!working) onClose();
      }}
    >
      {account && (
        <Flex vertical gap={12}>
          <Text strong>
            {account.name || account.phone_masked} · {account.phone_masked}
          </Text>
          <Space.Compact style={{ width: '100%' }}>
            <Input
              inputMode="numeric"
              maxLength={6}
              placeholder="输入 6 位短信验证码"
              disabled={working}
              value={code}
              onChange={(event) =>
                setCode(event.target.value.replace(/\D/g, '').slice(0, 6))
              }
            />
            <Button disabled={working || smsWait > 0} onClick={() => void handleSendSms()}>
              {smsWait > 0 ? `${smsWait} 秒后重新获取` : '获取验证码'}
            </Button>
          </Space.Compact>
          {message && <Alert type="info" showIcon title={message} />}
          {error && <Alert type="error" showIcon title={error} />}
        </Flex>
      )}
    </Modal>
  );
}
