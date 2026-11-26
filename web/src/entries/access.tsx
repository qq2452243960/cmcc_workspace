import {
  DesktopOutlined,
  LockOutlined,
  MoonOutlined,
  SafetyCertificateOutlined,
  SunOutlined,
} from '@ant-design/icons';
import { Alert, Button, Card, Flex, Input, Segmented, Spin, Typography, theme as antdTheme } from 'antd';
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
  const { token } = antdTheme.useToken();
  const { preference, systemTheme, setPreference } = useThemeContext();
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
  const systemLabel = systemTheme === 'dark' ? '深色' : '浅色';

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
    <main className="ws-access-stage">
      <Card className="ws-access-card" styles={{ body: { padding: 0 } }}>
        <div className="ws-access-accent-bar" aria-hidden="true" />
        <div style={{ padding: '24px 24px 22px' }}>
          <Flex vertical gap={18}>
            <Flex align="center" justify="space-between" gap={8}>
              <Flex align="center" gap={12} style={{ minWidth: 0 }}>
                <span
                  aria-hidden="true"
                  className="ws-brand-mark"
                  style={{ width: 38, height: 38, fontSize: 18 }}
                >
                  灵
                </span>
                <div style={{ minWidth: 0 }}>
                  <Title
                    level={1}
                    className="ws-heading-balance"
                    style={{ margin: 0, fontSize: '1.25rem', lineHeight: 1.3 }}
                  >
                    {!status ? '本地工具台' : configured ? '后台登录' : '设置访问密码'}
                  </Title>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    本地工具台安全访问边界
                  </Text>
                </div>
              </Flex>
              <Segmented
                size="small"
                aria-label="切换主题"
                value={preference}
                onChange={(val) => setPreference(val as ThemePreference)}
                options={[
                  {
                    value: 'light',
                    icon: <SunOutlined />,
                    label: <span className="ws-visually-hidden">浅色主题</span>,
                    title: '浅色主题',
                  },
                  {
                    value: 'system',
                    icon: <DesktopOutlined />,
                    label: <span className="ws-visually-hidden">{`跟随系统（当前${systemLabel}）`}</span>,
                    title: `跟随系统（当前${systemLabel}）`,
                  },
                  {
                    value: 'dark',
                    icon: <MoonOutlined />,
                    label: <span className="ws-visually-hidden">深色主题</span>,
                    title: '深色主题',
                  },
                ]}
              />
            </Flex>

            {!status && !error ? (
              <Flex justify="center" style={{ padding: 32 }}>
                <Spin />
              </Flex>
            ) : status ? (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void handleSubmit();
                }}
              >
                <Flex vertical gap={14}>
                  <Paragraph
                    id="access-login-hint"
                    type="secondary"
                    className="ws-prose-pretty"
                    style={{ marginBottom: 0, fontSize: 13 }}
                  >
                    {configured
                      ? '请输入访问密码，继续使用本地工具台。'
                      : '首次访问尚未设置密码。请先设置 8～128 位访问密码，再进入工作台。'}
                  </Paragraph>

                  <div>
                    <label
                      htmlFor="access-login-password"
                      style={{ display: 'block', marginBottom: 6 }}
                    >
                      <Text strong style={{ fontSize: 13 }}>
                        {configured ? '访问密码' : '访问密码（至少 8 位）'}
                      </Text>
                    </label>
                    <Input.Password
                      id="access-login-password"
                      size="large"
                      prefix={<LockOutlined style={{ color: token.colorTextTertiary }} />}
                      maxLength={128}
                      autoComplete={configured ? 'current-password' : 'new-password'}
                      aria-describedby="access-login-hint"
                      required
                      autoFocus
                      disabled={busy}
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                    />
                  </div>

                  {!configured && (
                    <div>
                      <label
                        htmlFor="access-login-confirmation"
                        style={{ display: 'block', marginBottom: 6 }}
                      >
                        <Text strong style={{ fontSize: 13 }}>
                          确认访问密码
                        </Text>
                      </label>
                      <Input.Password
                        id="access-login-confirmation"
                        size="large"
                        prefix={<LockOutlined style={{ color: token.colorTextTertiary }} />}
                        maxLength={128}
                        autoComplete="new-password"
                        required
                        disabled={busy}
                        value={confirmation}
                        onChange={(event) => setConfirmation(event.target.value)}
                      />
                    </div>
                  )}

                  {error && <Alert type="error" showIcon title={error} />}

                  <Button
                    type="primary"
                    htmlType="submit"
                    size="large"
                    block
                    loading={busy}
                    disabled={busy || remaining > 0}
                  >
                    {remaining > 0
                      ? `${remaining} 秒后可重试`
                      : configured
                        ? '登录'
                        : '设置密码并进入'}
                  </Button>

                  <div className="ws-acct-security-note">
                    <SafetyCertificateOutlined
                      aria-hidden="true"
                      style={{ color: token.colorSuccess, fontSize: 15, marginTop: 2, flexShrink: 0 }}
                    />
                    <Text type="secondary" style={{ fontSize: 12, lineHeight: 1.5 }}>
                      登录状态最长保留 7 天；本机和远程访问均需密码验证。
                    </Text>
                  </div>
                </Flex>
              </form>
            ) : (
              <Alert type="error" showIcon title={error} />
            )}
          </Flex>
        </div>
      </Card>
    </main>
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
