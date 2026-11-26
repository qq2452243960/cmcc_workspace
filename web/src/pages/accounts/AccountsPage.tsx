import { useMemo } from 'react';
import { AccountManagerCore } from '../../components/AccountManagerCore';
import { WorkspaceShell } from '../../shell/WorkspaceShell';

function parseSafeReturnUrl(raw: string | null): string | undefined {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//')) return undefined;
  try {
    const parsed = new URL(raw, window.location.origin);
    if (parsed.origin !== window.location.origin || parsed.pathname === '/accounts') {
      return undefined;
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return undefined;
  }
}

export function AccountsPage() {
  const initialParams = useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    const reloginId = params.get('relogin')?.trim() || '';
    const focusId = params.get('focus')?.trim() || '';
    const message = params.get('message')?.trim() || undefined;
    const returnUrl = parseSafeReturnUrl(params.get('return'));
    return {
      reloginRequest: reloginId ? { id: reloginId, seq: 1 } : null,
      focusRequest: !reloginId && focusId ? { id: focusId, message, seq: 1 } : null,
      returnUrl,
    };
  }, []);

  return (
    <WorkspaceShell title="账号管理">
      <AccountManagerCore
        reloginRequest={initialParams.reloginRequest}
        focusRequest={initialParams.focusRequest}
        returnUrl={initialParams.returnUrl}
      />
    </WorkspaceShell>
  );
}
