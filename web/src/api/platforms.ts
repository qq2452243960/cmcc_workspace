import {
  ApiError,
  apiRequest,
  checkWorkspaceResponseHeaders,
  getWorkspaceCsrfToken,
  handleWorkspaceCsrfRejected,
} from '../core/http';
import type { NetworkStatus } from './types';

export interface PlatformItem {
  id: string;
  title: string;
  home: string;
  navigation?: string;
  temporary?: boolean;
  can_delete?: boolean;
  state: 'running' | 'expired' | 'deleted' | 'pending' | 'load-failed' | string;
  active: boolean;
  enabled?: boolean;
  version?: string;
  pending_version?: string;
  failed_version?: string;
  end_at?: string | null;
  end_reason?: string | null;
  deleted_at?: string | null;
  removal_pending?: boolean;
  server_time?: string;
}

export interface PlatformsResponse {
  platforms: PlatformItem[];
  warning: string;
  server_time: string;
}

export interface NetworkAddressItem {
  address: string;
  family: 'ipv4' | 'ipv6';
  url: string;
  interface_name?: string;
  available: boolean;
  listening: boolean;
}

export interface NetworkStatusFull extends NetworkStatus {
  settings: {
    ipv4: boolean;
    ipv6: boolean;
    custom: boolean;
    addresses: string[];
    port?: number;
  };
  addresses: NetworkAddressItem[];
  unavailable?: string[];
  message?: string;
  port_changed?: boolean;
}

export interface AccessStatusResponse {
  configured: boolean;
  local: boolean;
  authenticated: boolean;
  retry_after: number;
}

export function fetchPlatforms(): Promise<PlatformsResponse> {
  return apiRequest<PlatformsResponse>('/api/platforms');
}

export function toggleFeatureEnabled(
  id: string,
  enabled: boolean,
): Promise<{ message: string }> {
  return apiRequest<{ message: string }>(`/api/features/${encodeURIComponent(id)}`, {
    body: { enabled },
  });
}

export function saveFeatureOrder(featureIds: string[]): Promise<{ message: string }> {
  return apiRequest<{ message: string }>('/api/features/order', {
    body: { feature_ids: featureIds },
  });
}

export function deletePlatform(
  id: string,
  confirmation: string,
): Promise<{ platforms: PlatformItem[]; message: string }> {
  return apiRequest<{ platforms: PlatformItem[]; message: string }>(
    `/api/platforms/${encodeURIComponent(id)}/delete`,
    { body: { confirmation } },
  );
}

export async function uploadActivityPackage(
  file: File,
  signature?: string,
): Promise<{ message: string }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/zip' };
  const trimmedSignature = typeof signature === 'string' ? signature.trim() : '';
  if (trimmedSignature) {
    headers['X-Package-Signature'] = trimmedSignature;
  }
  const csrfToken = await getWorkspaceCsrfToken();
  if (csrfToken) {
    headers['X-CSRF-Token'] = csrfToken;
  }
  const response = await fetch('/api/platforms/packages', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: file,
  });
  checkWorkspaceResponseHeaders(response);
  const contentType = response.headers.get('Content-Type') ?? '';
  if (!contentType.includes('application/json')) {
    throw new ApiError(`活动包导入失败（HTTP ${response.status}）。`, response.status);
  }
  let data: { message?: string; error?: string; code?: string };
  try {
    data = (await response.json()) as { message?: string; error?: string; code?: string };
  } catch {
    throw new ApiError(`活动包导入响应异常（HTTP ${response.status}）。`, response.status);
  }
  if (!response.ok) {
    const code = typeof data.code === 'string' ? data.code : '';
    if (response.status === 403 && code === 'CSRF_REJECTED') {
      handleWorkspaceCsrfRejected();
    }
    throw new ApiError(data.error || '活动包导入失败。', response.status, code);
  }
  return { message: data.message || '活动包已导入，重启工具台后生效。' };
}

export function fetchNetworkStatusFull(refresh = false): Promise<NetworkStatusFull> {
  return apiRequest<NetworkStatusFull>(
    refresh ? '/api/network/status?refresh=1' : '/api/network/status',
  );
}

export function saveNetworkSettings(payload: {
  ipv4: boolean;
  ipv6: boolean;
  custom: boolean;
  addresses: string[];
  port?: number;
}): Promise<NetworkStatusFull> {
  return apiRequest<NetworkStatusFull>('/api/network/settings', { body: payload });
}

export function fetchAccessStatus(): Promise<AccessStatusResponse> {
  return apiRequest<AccessStatusResponse>('/api/access/status');
}

export function saveAccessPassword(payload: {
  password: string;
  confirmation: string;
  current_password?: string;
}): Promise<{ message: string }> {
  return apiRequest<{ message: string }>('/api/access/password', { body: payload });
}
