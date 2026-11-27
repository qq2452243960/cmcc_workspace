import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { getPageContext } from '../core/meta';
import { useWorkspaceTheme } from '../core/themeBase';
import type { ThemePreference } from '../core/themeBase';
import '../core/styles/tokens.css';

const THEME_OPTIONS: ReadonlyArray<{ value: ThemePreference; label: string }> = [
  { value: 'light', label: '浅色' },
  { value: 'system', label: '自动' },
  { value: 'dark', label: '深色' },
];

export function FeatureDisabledPage() {
  const { preference, systemTheme, setPreference } = useWorkspaceTheme();
  const ctx = getPageContext();
  const title =
    typeof ctx.featureTitle === 'string' && ctx.featureTitle ? ctx.featureTitle : '该功能';
  const systemLabel = systemTheme === 'dark' ? '深色' : '浅色';

  return (
    <main className="ws-access-stage">
      <section className="ws-disabled-card">
        <div className="ws-disabled-accent-bar" aria-hidden="true" />
        <div className="ws-disabled-body">
          <div className="ws-disabled-header">
            <span className="ws-disabled-icon" aria-hidden="true">
              <svg
                aria-hidden="true"
                focusable="false"
                width="24"
                height="24"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <circle cx="12" cy="12" r="9" />
                <line x1="12" y1="8" x2="12" y2="12.5" />
                <circle cx="12" cy="16" r="0.75" fill="currentColor" stroke="none" />
              </svg>
            </span>

            <div className="ws-access-theme-group" role="group" aria-label="切换主题">
              {THEME_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className="ws-access-theme-btn"
                  aria-pressed={preference === opt.value}
                  title={
                    opt.value === 'system' ? `跟随系统（当前${systemLabel}）` : `${opt.label}主题`
                  }
                  onClick={() => setPreference(opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <h1 className="ws-disabled-title ws-heading-balance">{title}已关闭</h1>
            <p className="ws-disabled-desc ws-prose-pretty">
              后台任务与业务请求已暂停，原配置和历史记录保留。可随时前往平台管理重新开启。
            </p>
          </div>

          <div className="ws-disabled-actions">
            <a
              className="ws-disabled-btn ws-disabled-btn-primary"
              href="/platforms#feature-settings"
            >
              前往平台管理开启
            </a>
            <a className="ws-disabled-btn ws-disabled-btn-secondary" href="/">
              返回工作台
            </a>
          </div>
        </div>
      </section>
    </main>
  );
}

const root = document.getElementById('workspace-root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <FeatureDisabledPage />
    </StrictMode>,
  );
}
