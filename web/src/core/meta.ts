export interface PageContext {
  routeKey: string;
  workspace: string;
  feature: string;
  spaRoutes?: string[];
  partnerLoginsEnabled?: boolean;
  managePackages?: boolean;
  [key: string]: unknown;
}

export interface FeatureItem {
  id: string;
  title: string;
  home: string;
  enabled: boolean;
  state: 'running' | 'expired' | 'deleted' | 'pending' | 'load-failed' | string;
  temporary: boolean;
  active: boolean;
  can_delete: boolean;
  navigation: 'main' | 'checkin' | string;
  end_at?: string | null;
  end_reason?: string | null;
  server_time?: string | null;
}

export interface NetworkSidebarSnapshot {
  active?: { ipv4?: boolean; ipv6?: boolean } | null;
  settings?: { ipv4?: boolean; ipv6?: boolean };
  listening: {
    ipv4: string[];
    ipv6: string[];
  };
}

let runtimePageContext: PageContext | null = null;

function readMetaJson<T>(name: string): T | null {
  const el = document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`);
  if (!el?.content) return null;
  return JSON.parse(el.content) as T;
}

export function getCspNonce(): string {
  return document.querySelector<HTMLMetaElement>('meta[name="workspace-csp-nonce"]')?.content ?? '';
}

export function getInitialPageContext(): PageContext {
  return (
    readMetaJson<PageContext>('workspace-page') ?? {
      routeKey: '',
      workspace: document.body.dataset.workspace ?? '',
      feature: '',
    }
  );
}

export function getPageContext(): PageContext {
  return runtimePageContext ?? getInitialPageContext();
}

export function setRuntimePageContext(next: PageContext | null): void {
  runtimePageContext = next;
}

export function getInitialFeatures(): FeatureItem[] | null {
  return readMetaJson<FeatureItem[]>('workspace-features');
}

export function getInitialNetwork(): NetworkSidebarSnapshot | null {
  return readMetaJson<NetworkSidebarSnapshot>('workspace-network');
}
