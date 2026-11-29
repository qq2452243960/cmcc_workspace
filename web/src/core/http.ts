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
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
  headers?: Record<string, string>;
}

const WORKSPACE_CSRF_META_SELECTOR = 'meta[name="workspace-csrf-token"]';
const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

let featureReloading = false;
let cachedWorkspaceCsrfToken: string | null = null;
let pendingWorkspaceCsrfRefresh: Promise<string> | null = null;

function hasHeader(headers: Record<string, string>, name: string): boolean {
  const target = name.toLowerCase();
  return Object.keys(headers).some((key) => key.toLowerCase() === target);
}

function readWorkspaceCsrfFromDom(): string {
  if (cachedWorkspaceCsrfToken) return cachedWorkspaceCsrfToken;
  const meta = document.querySelector<HTMLMetaElement>(WORKSPACE_CSRF_META_SELECTOR);
  const token = meta?.content?.trim() ?? '';
  if (token) cachedWorkspaceCsrfToken = token;
  return token;
}

function writeWorkspaceCsrfToDom(token: string): void {
  const meta = document.querySelector<HTMLMetaElement>(WORKSPACE_CSRF_META_SELECTOR);
  if (meta) {
    meta.setAttribute('content', token);
  }
}

export function clearWorkspaceCsrfCache(): void {
  cachedWorkspaceCsrfToken = null;
  writeWorkspaceCsrfToDom('');
}

export function refreshWorkspaceCsrfToken(): Promise<string> {
  if (pendingWorkspaceCsrfRefresh) return pendingWorkspaceCsrfRefresh;
  pendingWorkspaceCsrfRefresh = (async () => {
    const response = await fetch('/api/csrf', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
    });
    checkWorkspaceResponseHeaders(response);
    if (!response.ok) return '';
    const contentType = response.headers.get('Content-Type') ?? '';
    if (!contentType.includes('application/json')) return '';
    try {
      const payload = (await response.json()) as { csrf_token?: unknown };
      const token = typeof payload.csrf_token === 'string' ? payload.csrf_token.trim() : '';
      if (token) {
        cachedWorkspaceCsrfToken = token;
        writeWorkspaceCsrfToDom(token);
        return token;
      }
    } catch {
      return '';
    }
    return '';
  })().finally(() => {
    pendingWorkspaceCsrfRefresh = null;
  });
  return pendingWorkspaceCsrfRefresh;
}

export async function getWorkspaceCsrfToken(): Promise<string> {
  const existing = readWorkspaceCsrfFromDom();
  if (existing) return existing;
  return refreshWorkspaceCsrfToken();
}

export function handleWorkspaceCsrfRejected(): void {
  clearWorkspaceCsrfCache();
  void refreshWorkspaceCsrfToken().catch(() => {});
}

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
  const method = (options.method ?? (options.body !== undefined ? 'POST' : 'GET')).toUpperCase();
  const headers: Record<string, string> = { ...options.headers };
  let body: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  if (!SAFE_HTTP_METHODS.has(method) && !hasHeader(headers, 'X-CSRF-Token')) {
    const csrfToken = await getWorkspaceCsrfToken();
    if (csrfToken) {
      headers['X-CSRF-Token'] = csrfToken;
    }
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
    if (response.status === 403 && code === 'CSRF_REJECTED') {
      handleWorkspaceCsrfRejected();
    }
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
  if (typeof document.execCommand !== 'function') return false;
  const previousFocus = document.activeElement;
  const field = document.createElement('textarea');
  field.value = text;
  field.readOnly = true;
  field.className = 'sr-copy-buffer';
  const container = previousFocus?.closest('dialog[open], [role="dialog"]') ?? document.body;
  container.append(field);
  try {
    field.focus({ preventScroll: true });
    field.select();
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    field.remove();
    if (previousFocus instanceof HTMLElement && previousFocus.isConnected) {
      previousFocus.focus({ preventScroll: true });
    }
  }
}

export function resetHttpStateForTest(): void {
  featureReloading = false;
  cachedWorkspaceCsrfToken = null;
  pendingWorkspaceCsrfRefresh = null;
}
