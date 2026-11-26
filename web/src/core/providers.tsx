import { App as AntdApp, ConfigProvider } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import { createContext, useContext, useMemo } from 'react';
import type { ReactNode } from 'react';
import { getCspNonce } from './meta';
import { buildAntdTheme, useWorkspaceTheme } from './theme';
import type { ResolvedTheme, ThemePreference } from './theme';
import './styles/tokens.css';

export interface WorkspaceThemeContextValue {
  preference: ThemePreference;
  resolvedTheme: ResolvedTheme;
  systemTheme: ResolvedTheme;
  setPreference: (next: ThemePreference) => void;
}

const WorkspaceThemeContext = createContext<WorkspaceThemeContextValue | null>(null);

export function useThemeContext(): WorkspaceThemeContextValue {
  const ctx = useContext(WorkspaceThemeContext);
  if (!ctx) {
    throw new Error('useThemeContext must be used inside WorkspaceProviders');
  }
  return ctx;
}

export interface WorkspaceProvidersProps {
  children: ReactNode;
  nonce?: string;
  motion?: boolean;
}

export function WorkspaceProviders({ children, nonce, motion = true }: WorkspaceProvidersProps) {
  const themeState = useWorkspaceTheme();
  const effectiveNonce = nonce ?? getCspNonce();
  const antdThemeConfig = useMemo(() => {
    const base = buildAntdTheme(themeState.resolvedTheme);
    return motion ? base : { ...base, token: { ...base.token, motion: false } };
  }, [themeState.resolvedTheme, motion]);
  const cspConfig = useMemo(
    () => (effectiveNonce ? { nonce: effectiveNonce } : undefined),
    [effectiveNonce],
  );

  return (
    <WorkspaceThemeContext.Provider value={themeState}>
      <ConfigProvider locale={zhCN} csp={cspConfig} theme={antdThemeConfig}>
        <AntdApp>{children}</AntdApp>
      </ConfigProvider>
    </WorkspaceThemeContext.Provider>
  );
}
