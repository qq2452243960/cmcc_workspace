import { Alert, Button, Flex, Input, Space, Typography } from 'antd';
import { useCallback, useEffect, useState } from 'react';
import { fetchAccessStatus, saveAccessPassword } from '../../api/platforms';
import type { AccessStatusResponse } from '../../api/platforms';
import { postAccessLogout } from '../../api/shell';
import { ApiError } from '../../core/http';

const { Text } = Typography;

export interface AccessFeedback {
  type: 'success' | 'error';
  text: string;
}

export function usePlatformAccess() {
  const [accessStatus, setAccessStatus] = useState<AccessStatusResponse | null>(null);
  const [accessDeadline, setAccessDeadline] = useState(0);
  const [accessFeedback, setAccessFeedback] = useState<AccessFeedback | null>(null);

  const refreshAccess = useCallback(async () => {
    try {
      const data = await fetchAccessStatus();
      setAccessStatus(data);
      if (data.retry_after > 0) {
        setAccessDeadline(Date.now() + data.retry_after * 1000);
      }
    } catch (error) {
      setAccessFeedback({
        type: 'error',
        text: error instanceof Error ? error.message : '无法读取访问设置。',
      });
    }
  }, []);

  return {
    accessStatus,
    setAccessStatus,
    accessDeadline,
    setAccessDeadline,
    accessFeedback,
    setAccessFeedback,
    refreshAccess,
  };
}

export type PlatformAccessState = ReturnType<typeof usePlatformAccess>;

export interface PlatformAccessTabProps {
  access: PlatformAccessState;
}

export function PlatformAccessTab({ access }: PlatformAccessTabProps) {
  const {
    accessStatus,
    setAccessStatus,
    accessDeadline,
    setAccessDeadline,
    accessFeedback,
    setAccessFeedback,
  } = access;

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [accessBusy, setAccessBusy] = useState(false);
  const [accessNow, setAccessNow] = useState(() => Date.now());

  useEffect(() => {
    const now = Date.now();
    if (accessDeadline <= now) return;
    setAccessNow(now);
    const timer = window.setInterval(() => {
      const ts = Date.now();
      setAccessNow(ts);
      if (ts >= accessDeadline) window.clearInterval(timer);
    }, 250);
    return () => window.clearInterval(timer);
  }, [accessDeadline]);

  const accessCooldown = Math.max(
    0,
    Math.ceil((accessDeadline - Math.max(accessNow, Date.now())) / 1000),
  );

  const handleSavePassword = async () => {
    if (accessBusy || Date.now() < accessDeadline) return;
    if (newPassword.length < 8) {
      setAccessFeedback({ type: 'error', text: '新访问密码至少 8 位。' });
      return;
    }
    if (newPassword !== confirmPassword) {
      setAccessFeedback({ type: 'error', text: '两次输入的密码不一致。' });
      return;
    }
    setAccessBusy(true);
    setAccessFeedback(null);
    try {
      const res = await saveAccessPassword({
        password: newPassword,
        confirmation: confirmPassword,
        current_password: currentPassword,
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setAccessStatus((prev) =>
        prev ? { ...prev, configured: true, authenticated: true, retry_after: 0 } : prev,
      );
      setAccessFeedback({ type: 'success', text: res.message || '访问密码已更新。' });
    } catch (error) {
      if (error instanceof ApiError && error.retryAfter > 0) {
        const now = Date.now();
        setAccessDeadline(now + error.retryAfter * 1000);
        setAccessNow(now);
      }
      setAccessFeedback({
        type: 'error',
        text: error instanceof Error ? error.message : '密码保存失败。',
      });
    } finally {
      setAccessBusy(false);
    }
  };

  const handleAccessLogout = async () => {
    setAccessBusy(true);
    try {
      await postAccessLogout();
      window.location.replace('/access');
    } catch (error) {
      setAccessFeedback({
        type: 'error',
        text: error instanceof Error ? error.message : '退出失败，请稍后重试。',
      });
      setAccessBusy(false);
    }
  };

  return (
    <Flex vertical gap={14} style={{ maxWidth: 460 }}>
      <Text type="secondary" className="ws-prose-pretty">
        本机和远程访问均需密码登录，登录状态最长保留 7 天。修改后其他设备需重新登录。
      </Text>

      {accessStatus?.configured && (
        <div>
          <label
            htmlFor="access-current-password"
            style={{ display: 'block', marginBottom: 4 }}
          >
            <Text strong style={{ fontSize: 13 }}>
              当前访问密码
            </Text>
          </label>
          <Input.Password
            id="access-current-password"
            maxLength={128}
            autoComplete="current-password"
            value={currentPassword}
            onChange={(event) => setCurrentPassword(event.target.value)}
          />
        </div>
      )}

      <div>
        <label htmlFor="access-new-password" style={{ display: 'block', marginBottom: 4 }}>
          <Text strong style={{ fontSize: 13 }}>
            {accessStatus?.configured ? '新访问密码（至少 8 位）' : '访问密码（至少 8 位）'}
          </Text>
        </label>
        <Input.Password
          id="access-new-password"
          maxLength={128}
          autoComplete="new-password"
          value={newPassword}
          onChange={(event) => setNewPassword(event.target.value)}
        />
      </div>

      <div>
        <label htmlFor="access-confirm-password" style={{ display: 'block', marginBottom: 4 }}>
          <Text strong style={{ fontSize: 13 }}>
            确认新密码
          </Text>
        </label>
        <Input.Password
          id="access-confirm-password"
          maxLength={128}
          autoComplete="new-password"
          value={confirmPassword}
          onChange={(event) => setConfirmPassword(event.target.value)}
          onPressEnter={() => void handleSavePassword()}
        />
      </div>

      {accessFeedback && (
        <Alert type={accessFeedback.type} showIcon title={accessFeedback.text} />
      )}

      <Space>
        <Button
          type="primary"
          loading={accessBusy}
          disabled={accessBusy || accessCooldown > 0}
          onClick={() => void handleSavePassword()}
        >
          {accessCooldown > 0 ? `${accessCooldown} 秒后可重试` : '保存访问密码'}
        </Button>
        {accessStatus?.authenticated && (
          <Button disabled={accessBusy} onClick={() => void handleAccessLogout()}>
            退出后台登录
          </Button>
        )}
      </Space>
    </Flex>
  );
}
