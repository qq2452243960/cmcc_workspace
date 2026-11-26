import { getPageContext } from './meta';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfter: number;
  readonly data: Record<string, unknown>;

  constructor(
    message: string,
    status: number,
    code = '',
    retryAfter = 0,
    data: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
    this.data = data;
  }
}

export interface RequestOptions {
  method?: 'GET' | 'POST';
  body?: unknown;
  signal?: AbortSignal;
  headers?: Record<string, string>;
}

let featureReloading = false;

export function checkWorkspaceResponseHeaders(response: Response): void {
  if (response.headers.get('X-Workspace-Access')) {
    const next = encodeURIComponent(window.location.pathname + window.location.search);
    window.location.replace(`/access?next=${next}`);
    throw new ApiError('需要验证工作台访问密码。', response.status, 'WORKSPACE_ACCESS_REQUIRED');
  }

  const disabledFeature = response.headers.get('X-Workspace-Feature-Disabled');
  const currentFeature = getPageContext().feature;
  if (disabledFeature && currentFeature && disabledFeature === currentFeature && !featureReloading) {
    featureReloading = true;
    window.location.reload();
    throw new ApiError('当前功能已关闭，正在刷新页面。', response.status, 'FEATURE_DISABLED');
  }
}

export async function apiRequest<T>(url: string, options: RequestOptions = {}): Promise<T> {
  const method = options.method ?? (options.body !== undefined ? 'POST' : 'GET');
  const headers: Record<string, string> = { ...options.headers };
  let body: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }

  const response = await fetch(url, {
    method,
    credentials: 'same-origin',
    headers,
    body,
    signal: options.signal,
  });

  checkWorkspaceResponseHeaders(response);

  const contentType = response.headers.get('Content-Type') ?? '';
  if (!contentType.includes('application/json')) {
    throw new ApiError(
      `本机服务返回异常（HTTP ${response.status}），请稍后重试。`,
      response.status,
      'NON_JSON_RESPONSE',
    );
  }

  const payload = (await response.json()) as Record<string, unknown>;
  if (!response.ok) {
    const message =
      typeof payload.error === 'string' && payload.error ? payload.error : '操作失败，请重试。';
    const code = typeof payload.code === 'string' ? payload.code : '';
    const retryAfter = typeof payload.retry_after === 'number' ? payload.retry_after : 0;
    throw new ApiError(message, response.status, code, retryAfter, payload);
  }

  return payload as T;
}

export async function copyToClipboard(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to legacy textarea selection on non-HTTPS LAN origins.
    }
  }
  const field = document.createElement('textarea');
  field.value = text;
  field.readOnly = true;
  field.className = 'sr-copy-buffer';
  document.body.append(field);
  field.select();
  const copied = document.execCommand('copy');
  field.remove();
  return copied;
}

export function resetHttpStateForTest(): void {
  featureReloading = false;
}
