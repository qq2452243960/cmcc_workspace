import type { AccountPublic } from '../api/types';
import {
  WORKSPACE_EVENTS,
  buildAccountManagerUrl,
  ensureAccountsBroadcast,
} from '../shell/events';
import type { OpenAccountManagerDetail } from '../shell/events';

let mounted = false;

export function mountAccountBridge(): void {
  if (mounted || window.__LINGXI_ACCOUNT_BRIDGE_MOUNTED__) return;
  mounted = true;
  ensureAccountsBroadcast();
  window.__LINGXI_ACCOUNT_BRIDGE_MOUNTED__ = true;

  document.addEventListener('click', (event) => {
    const target = event.target as HTMLElement | null;
    const trigger = target?.closest<HTMLElement>('[data-account-window]');
    if (!trigger) return;
    event.preventDefault();
    void openAccountManager({ reloginId: trigger.dataset.accountRelogin });
  });

  window.addEventListener(WORKSPACE_EVENTS.openAccountManager, (event) => {
    const detail = (event as CustomEvent<OpenAccountManagerDetail>).detail ?? {};
    void openAccountManager(detail);
  });
}

export async function openAccountManager(detail: OpenAccountManagerDetail = {}): Promise<void> {
  window.location.assign(buildAccountManagerUrl(detail));
}

export async function requestSharedRelogin(id: string): Promise<AccountPublic | null> {
  window.location.assign(buildAccountManagerUrl({ reloginId: id }));
  return null;
}

window.__LINGXI_ACCOUNT_BRIDGE__ = {
  openAccountManager,
  requestSharedRelogin,
};
window.requestSharedRelogin = requestSharedRelogin;
mountAccountBridge();
