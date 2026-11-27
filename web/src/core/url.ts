const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

function normalizePathname(pathname: string): string {
  return pathname.length > 1 ? pathname.replace(/\/+$/, '') || '/' : pathname;
}

export function parseSafeInternalPath(
  raw: string | null | undefined,
  disallowPaths: readonly string[] = [],
): string | null {
  if (typeof raw !== 'string' || !raw || CONTROL_CHAR_RE.test(raw)) return null;
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) return null;

  try {
    const origin = window.location.origin;
    const parsed = new URL(raw, origin);
    if (
      parsed.origin === 'null'
      || parsed.origin !== origin
      || !parsed.pathname.startsWith('/')
      || parsed.pathname.startsWith('//')
    ) {
      return null;
    }
    const normalized = normalizePathname(parsed.pathname);
    if (disallowPaths.some((disallowed) => normalizePathname(disallowed) === normalized)) {
      return null;
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return null;
  }
}
