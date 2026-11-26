import { useCallback, useEffect, useState } from 'react';

export type ThemePreference = 'dark' | 'system' | 'light';
export type ResolvedTheme = 'dark' | 'light';

const STORAGE_KEY = 'workspace-theme';

function isPreference(value: string | null): value is ThemePreference {
  return value === 'dark' || value === 'system' || value === 'light';
}

export function readSystemTheme(): ResolvedTheme {
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function readStoredPreference(): ThemePreference {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    return isPreference(stored) ? stored : 'light';
  } catch {
    return 'light';
  }
}

export function resolveTheme(preference: ThemePreference): ResolvedTheme {
  if (preference === 'dark') return 'dark';
  if (preference === 'system') return readSystemTheme();
  return 'light';
}

function syncColorSchemeMeta(preference: ThemePreference): void {
  const content = preference === 'system' ? 'light dark' : preference;
  const existing = document.head.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  if (existing) {
    if (existing.content !== content) {
      existing.content = content;
    }
    return;
  }
  const meta = document.createElement('meta');
  meta.name = 'color-scheme';
  meta.content = content;
  document.head.append(meta);
}

export function applyDocumentTheme(preference: ThemePreference): ResolvedTheme {
  const resolved = resolveTheme(preference);
  document.documentElement.dataset.theme = resolved;
  syncColorSchemeMeta(preference);
  return resolved;
}

export function useWorkspaceTheme(): {
  preference: ThemePreference;
  resolvedTheme: ResolvedTheme;
  systemTheme: ResolvedTheme;
  setPreference: (next: ThemePreference) => void;
} {
  const [preference, setPreferenceState] = useState<ThemePreference>(() => readStoredPreference());
  const [systemTheme, setSystemTheme] = useState<ResolvedTheme>(() => readSystemTheme());
  const [resolvedTheme, setResolvedTheme] = useState<ResolvedTheme>(() =>
    applyDocumentTheme(readStoredPreference()),
  );

  const setPreference = useCallback((next: ThemePreference) => {
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Still apply theme in memory if storage is blocked.
    }
    setPreferenceState(next);
    setResolvedTheme(applyDocumentTheme(next));
  }, []);

  useEffect(() => {
    const media = window.matchMedia?.('(prefers-color-scheme: dark)');
    const onSystemChange = () => {
      setSystemTheme(readSystemTheme());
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

  return { preference, resolvedTheme, systemTheme, setPreference };
}
