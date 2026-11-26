import { LockOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Flex, Input, Segmented, Spin, Typography } from 'antd';
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ApiError, apiRequest } from '../core/http';
import { WorkspaceProviders, useThemeContext } from '../core/providers';
import type { ThemePreference } from '../core/theme';

const { Paragraph, Text, Title } = Typography;

interface AccessStatus {
  configured: boolean;
  local: boolean;
  authenticated: boolean;
  retry_after: number;
}

function resolveDestination(): string {
  const raw = new URLSearchParams(window.location.search).get('next') || '/';
  try {
    const target = new URL(raw, window.location.origin);
    if (target.origin === window.location.origin && target.pathname !== '/access') {
      return `${target.pathname}${target.search}${target.hash}`;
    }
  } catch {
    // Invalid URL falls back to workspace home
  }
  return '/';
}

export function AccessPage() {
  const { preference, setPreference } = useThemeContext();
  const [status, setStatus] = useState<AccessStatus | null>(null);
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [deadline, setDeadline] = useState(0);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let active = true;
    void apiRequest<AccessStatus>('/api/access/status')
      .then((data) => {
        if (!active) return;
        if (data.authenticated) {
          window.location.replace(resolveDestination());
          return;
        }
        setStatus(data);
        if (data.retry_after > 0) {
          setDeadline(Date.now() + data.retry_after * 1000);
          setNow(Date.now());
        }
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : '无法读取访问设置，请刷新页面。');
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (deadline <= Date.now()) return;
    const timer = window.setInterval(() => {
      const ts = Date.now();
      setNow(ts);
      if (ts >= deadline) window.clearInterval(timer);
    }, 250);
    return () => window.clearInterval(timer);
  }, [deadline]);

  const remaining = Math.max(0, Math.ceil((deadline - now) / 1000));
  const configured = Boolean(status?.configured);

  const handleSubmit = async () => {
    if (!status || busy || remaining > 0) return;
    if (!configured) {
      if (password.length < 8 || password.length > 128) {
        setError('访问密码需要 8～128 位。');
        return;
      }
      if (password !== confirmation) {
        setError('两次输入的密码不一致。');
        return;
      }
    } else if (!password) {
      setError('请输入访问密码。');
      return;
    }

    setBusy(true);
    setError('');
    try {
      await apiRequest(configured ? '/api/access/login' : '/api/access/password', {
        body: configured
          ? { password }
          : { password, confirmation, current_password: '' },
      });
      window.location.replace(resolveDestination());
    } catch (err) {
      if (err instanceof ApiError && err.retryAfter > 0) {
        setDeadline(Date.now() + err.retryAfter * 1000);
        setNow(Date.now());
      }
      setError(err instanceof Error ? err.message : '暂时无法完成，请稍后重试。');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Flex
      vertical
      align="center"
      justify="center"
      style={{ minHeight: '100dvh', padding: 20 }}
    >
      <Card style={{ width: '100%', maxWidth: 420 }}>
        <Flex vertical gap={16}>
          <Flex align="center" justify="space-between" gap={8}>
            <Flex align="center" gap={10}>
              <span
                aria-hidden="true"
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: 8,
                  background: 'linear-gradient(135deg, #398cff 0%, #84beff 100%)',
                  display: 'inline-grid',
                  placeItems: 'center',
                  color: '#0f1928',
                  fontWeight: 800,
                  fontSize: 16,
                }}
              >
                灵
              </span>
              <div>
                <Title level={4} style={{ margin: 0 }}>
                  {!status ? '本地工具台' : configured ? '后台登录' : '设置访问密码'}
                </Title>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  本地工具台访问边界
                </Text>
              </div>
            </Flex>
            <Segmented
              size="small"
              aria-label="切换主题"
              value={preference}
              onChange={(val) => setPreference(val as ThemePreference)}
              options={[
                { value: 'light', label: '浅' },
                { value: 'system', label: '自' },
                { value: 'dark', label: '深' },
              ]}
            />
          </Flex>

          {!status && !error ? (
            <Flex justify="center" style={{ padding: 28 }}>
              <Spin />
            </Flex>
          ) : status ? (
            <Flex vertical gap={12}>
              <Paragraph type="secondary" style={{ marginBottom: 0 }}>
                {configured
                  ? '请输入访问密码，继续使用本地工具台。'
                  : '首次访问尚未设置密码。请先设置 8～128 位访问密码，再进入工作台。'}
              </Paragraph>

              <div>
                <Text style={{ display: 'block', marginBottom: 4 }}>
                  {configured ? '访问密码' : '访问密码（至少 8 位）'}
                </Text>
                <Input.Password
                  prefix={<LockOutlined />}
                  maxLength={128}
                  autoComplete={configured ? 'current-password' : 'new-password'}
                  autoFocus
                  disabled={busy}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  onPressEnter={() => void handleSubmit()}
                />
              </div>

              {!configured && (
                <div>
                  <Text style={{ display: 'block', marginBottom: 4 }}>确认访问密码</Text>
                  <Input.Password
                    prefix={<LockOutlined />}
                    maxLength={128}
                    autoComplete="new-password"
                    disabled={busy}
                    value={confirmation}
                    onChange={(event) => setConfirmation(event.target.value)}
                    onPressEnter={() => void handleSubmit()}
                  />
                </div>
              )}

              {error && <Alert type="error" showIcon title={error} />}

              <Button
                type="primary"
                block
                loading={busy}
                disabled={busy || remaining > 0}
                onClick={() => void handleSubmit()}
              >
                {remaining > 0
                  ? `${remaining} 秒后可重试`
                  : configured
                    ? '登录'
                    : '设置密码并进入'}
              </Button>

              <Text type="secondary" style={{ fontSize: 12 }}>
                登录状态最长保留 7 天；本机和远程访问均需密码验证。
              </Text>
            </Flex>
          ) : (
            <Alert type="error" showIcon title={error} />
          )}
        </Flex>
      </Card>
    </Flex>
  );
}

const root = document.getElementById('workspace-root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <WorkspaceProviders>
        <AccessPage />
      </WorkspaceProviders>
    </StrictMode>,
  );
}
