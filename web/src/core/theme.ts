import { theme as antdTheme } from 'antd';
import type { ThemeConfig } from 'antd';
import { useCallback, useEffect, useState } from 'react';

export type ThemePreference = 'dark' | 'system' | 'light';
export type ResolvedTheme = 'dark' | 'light';

const STORAGE_KEY = 'workspace-theme';
const FONT_FAMILY = 'Inter, "Segoe UI", "Microsoft YaHei", system-ui, sans-serif';

function isPreference(value: string | null): value is ThemePreference {
  return value === 'dark' || value === 'system' || value === 'light';
}

export function readStoredPreference(): ThemePreference {
  const stored = window.localStorage.getItem(STORAGE_KEY);
  return isPreference(stored) ? stored : 'light';
}

export function resolveTheme(preference: ThemePreference): ResolvedTheme {
  if (preference === 'dark') return 'dark';
  if (preference === 'system') {
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return 'light';
}

export function applyDocumentTheme(preference: ThemePreference): ResolvedTheme {
  const resolved = resolveTheme(preference);
  document.documentElement.dataset.theme = resolved;
  return resolved;
}

export function useWorkspaceTheme(): {
  preference: ThemePreference;
  resolvedTheme: ResolvedTheme;
  setPreference: (next: ThemePreference) => void;
} {
  const [preference, setPreferenceState] = useState<ThemePreference>(() => readStoredPreference());
  const [resolvedTheme, setResolvedTheme] = useState<ResolvedTheme>(() =>
    applyDocumentTheme(readStoredPreference()),
  );

  const setPreference = useCallback((next: ThemePreference) => {
    window.localStorage.setItem(STORAGE_KEY, next);
    setPreferenceState(next);
    setResolvedTheme(applyDocumentTheme(next));
  }, []);

  useEffect(() => {
    const media = window.matchMedia?.('(prefers-color-scheme: dark)');
    const onSystemChange = () => {
      if (preference === 'system') {
        setResolvedTheme(applyDocumentTheme('system'));
      }
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEY) return;
      const next = isPreference(event.newValue) ? event.newValue : 'light';
      setPreferenceState(next);
      setResolvedTheme(applyDocumentTheme(next));
    };
    const observer =
      typeof MutationObserver === 'function'
        ? new MutationObserver(() => {
            const attr = document.documentElement.dataset.theme;
            if (attr === 'dark' || attr === 'light') {
              setResolvedTheme((prev) => (prev === attr ? prev : attr));
            }
          })
        : null;
    observer?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    media?.addEventListener?.('change', onSystemChange);
    window.addEventListener('storage', onStorage);
    return () => {
      observer?.disconnect();
      media?.removeEventListener?.('change', onSystemChange);
      window.removeEventListener('storage', onStorage);
    };
  }, [preference]);

  return { preference, resolvedTheme, setPreference };
}

export function buildAntdTheme(resolved: ResolvedTheme): ThemeConfig {
  const isDark = resolved === 'dark';
  return {
    algorithm: isDark ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
    token: {
      fontFamily: FONT_FAMILY,
      borderRadius: 6,
      borderRadiusLG: 10,
      colorPrimary: isDark ? '#5b9bff' : '#1764ff',
      colorSuccess: isDark ? '#52c49a' : '#0eae79',
      colorWarning: isDark ? '#f0b865' : '#ed922b',
      colorError: isDark ? '#f07c86' : '#df6168',
      colorBgLayout: isDark ? '#101722' : '#f3f6fb',
      colorBgContainer: isDark ? '#1a2535' : '#ffffff',
      colorBgElevated: isDark ? '#212e40' : '#ffffff',
      colorBorderSecondary: isDark ? '#36465d' : '#e5ebf3',
      colorText: isDark ? '#e9eff8' : '#172b4d',
      colorTextSecondary: isDark ? '#c4d1e2' : '#455671',
      colorTextTertiary: isDark ? '#a0b1c9' : '#8291a9',
    },
    components: {
      Layout: {
        siderBg: isDark ? '#0f1928' : '#152338',
        headerBg: isDark ? '#1a2535' : '#ffffff',
        headerHeight: 60,
        bodyBg: isDark ? '#101722' : '#f3f6fb',
      },
      Menu: {
        darkItemBg: isDark ? '#0f1928' : '#152338',
        darkSubMenuItemBg: isDark ? '#0b1420' : '#101c2d',
        darkItemSelectedBg: '#25364d',
        darkItemHoverBg: '#1d2d43',
        darkItemColor: '#c4d0df',
        darkItemSelectedColor: '#edf3fb',
        collapsedWidth: 64,
        itemHeight: 34,
        itemMarginBlock: 2,
        itemPaddingInline: 12,
        itemBorderRadius: 6,
        subMenuItemBorderRadius: 6,
      },
      Table: {
        headerBg: isDark ? '#212e40' : '#f6f8fc',
        headerColor: isDark ? '#c4d1e2' : '#536681',
        cellPaddingBlockSM: 8,
      },
    },
  };
}
