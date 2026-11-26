import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ApiError, apiRequest } from '../core/http';
import { useWorkspaceTheme } from '../core/themeBase';
import type { ThemePreference } from '../core/themeBase';
import '../core/styles/tokens.css';

interface AccessStatus {
  configured: boolean;
  local: boolean;
  authenticated: boolean;
  retry_after: number;
}

export function resolveDestination(rawInput?: string): string {
  const raw = rawInput ?? (new URLSearchParams(window.location.search).get('next') || '/');
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\')) {
    return '/';
  }
  try {
    const target = new URL(raw, window.location.origin);
    if (
      target.origin === window.location.origin
      && target.pathname !== '/access'
      && !target.pathname.startsWith('//')
    ) {
      return `${target.pathname}${target.search}${target.hash}`;
    }
  } catch {
    // Invalid URL falls back to workspace home
  }
  return '/';
}

const THEME_OPTIONS: ReadonlyArray<{ value: ThemePreference; label: string }> = [
  { value: 'light', label: '浅色' },
  { value: 'system', label: '自动' },
  { value: 'dark', label: '深色' },
];

export function AccessPage() {
  const { preference, systemTheme, setPreference } = useWorkspaceTheme();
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
      <section className="ws-access-card ws-access-native-card">
        <div className="ws-access-accent-bar" aria-hidden="true" />
        <div className="ws-access-native-body">
          <div className="ws-access-native-header">
            <div className="ws-access-native-brand">
              <span
                aria-hidden="true"
                className="ws-brand-mark"
                style={{ width: 38, height: 38, fontSize: 18 }}
              >
                灵
              </span>
              <div style={{ minWidth: 0 }}>
                <h1 className="ws-access-native-title ws-heading-balance">
                  {!status ? '本地工具台' : configured ? '后台登录' : '设置访问密码'}
                </h1>
                <div className="ws-access-native-subtitle">本地工具台安全访问边界</div>
              </div>
            </div>
            <div className="ws-access-theme-group" role="group" aria-label="切换主题">
              {THEME_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className="ws-access-theme-btn"
                  aria-pressed={preference === opt.value}
                  title={opt.value === 'system' ? `跟随系统（当前${systemLabel}）` : `${opt.label}主题`}
                  onClick={() => setPreference(opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {!status && !error ? (
            <div className="ws-access-native-loading" role="status">
              正在检查访问设置…
            </div>
          ) : status ? (
            <form
              className="ws-access-native-form"
              onSubmit={(event) => {
                event.preventDefault();
                void handleSubmit();
              }}
            >
              <p id="access-login-hint" className="ws-access-native-hint ws-prose-pretty">
                {configured
                  ? '请输入访问密码，继续使用本地工具台。'
                  : '首次访问尚未设置密码。请先设置 8～128 位访问密码，再进入工作台。'}
              </p>

              <div className="ws-access-native-field">
                <label htmlFor="access-login-password" className="ws-access-native-label">
                  {configured ? '访问密码' : '访问密码（至少 8 位）'}
                </label>
                <input
                  id="access-login-password"
                  type="password"
                  className="ws-access-native-input"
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
                <div className="ws-access-native-field">
                  <label htmlFor="access-login-confirmation" className="ws-access-native-label">
                    确认访问密码
                  </label>
                  <input
                    id="access-login-confirmation"
                    type="password"
                    className="ws-access-native-input"
                    maxLength={128}
                    autoComplete="new-password"
                    required
                    disabled={busy}
                    value={confirmation}
                    onChange={(event) => setConfirmation(event.target.value)}
                  />
                </div>
              )}

              {error && (
                <div className="ws-access-native-error" role="alert">
                  {error}
                </div>
              )}

              <button
                type="submit"
                className="ws-access-native-submit"
                disabled={busy || remaining > 0}
              >
                {remaining > 0
                  ? `${remaining} 秒后可重试`
                  : busy
                    ? '正在处理…'
                    : configured
                      ? '登录'
                      : '设置密码并进入'}
              </button>

              <div className="ws-acct-security-note">
                <span className="ws-access-native-subtitle" style={{ lineHeight: 1.5 }}>
                  登录状态最长保留 7 天；本机和远程访问均需密码验证。
                </span>
              </div>
            </form>
          ) : (
            <div className="ws-access-native-error" role="alert">
              {error}
            </div>
          )}
        </div>
      </section>
    </main>
  );
}

const root = document.getElementById('workspace-root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <AccessPage />
    </StrictMode>,
  );
}
