import { ApiError, checkWorkspaceResponseHeaders } from '../core/http';
import type { AccountPublic } from './types';

export interface RechargePrizeItem {
  prizeName?: string;
  name?: string;
  shortName?: string;
  subTitle?: string;
  getTime?: string;
  sendStatus?: string | number;
}

export interface RechargeAccountSnapshot {
  id: string;
  login_id: string;
  name: string;
  phone?: string;
  authenticated?: boolean;
  session_status?: string;
  error?: string;
  activity?: {
    state_label?: string;
    prize?: string;
    server_time?: string;
  };
}

export interface RechargeJobHistoryItem {
  time?: string;
  message: string;
}

export interface RechargeJobSnapshot {
  enabled: boolean;
  state: string;
  skip_week?: string;
  failure_code?: string;
  next_run_at?: string;
  run_at?: string;
  updated_at?: string;
  max_attempts: number;
  submissions?: number;
  attempts?: number;
  message?: string;
  result?: { prizes?: RechargePrizeItem[] };
  history?: RechargeJobHistoryItem[];
}

export interface RechargeCheckinProgress {
  date?: string;
  month?: string;
  status?: string;
  today_signed?: boolean;
  streak?: number;
  task?: string;
  task_id?: string;
  broken?: boolean;
  received?: boolean;
  action?: string;
  rd_status?: number;
  prize?: RechargePrizeItem;
  message?: string;
  queried_at?: string;
}

export interface RechargeCheckinRecord {
  state?: string;
  attempt_date?: string;
  attempted_at?: string;
  attempts?: number;
  blocked?: boolean;
  pending?: boolean;
  message?: string;
  progress?: RechargeCheckinProgress;
}

export interface RechargeCheckinState {
  settings: {
    enabled: boolean;
    time: string;
  };
  active?: string[];
  records: Record<string, RechargeCheckinRecord>;
}

export interface RechargeWorkspaceData {
  accounts: RechargeAccountSnapshot[];
  logins: AccountPublic[];
  jobs: Record<string, RechargeJobSnapshot>;
  checkin?: RechargeCheckinState | null;
  warning?: string;
  timezone?: string;
  automatic?: boolean;
  prepare_time?: string;
  run_time?: string;
  server_time?: string;
}

export interface RechargeInviteResponse {
  invite_url: string;
  invite_command?: string;
  invite_command_error?: string;
}

let cachedCsrfToken: string | null = null;
let pendingCsrfRefresh: Promise<string> | null = null;

export function clearCsrfCache(): void {
  cachedCsrfToken = null;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]');
  if (meta) meta.setAttribute('content', '');
}

function readCsrfFromDom(): string {
  if (cachedCsrfToken) return cachedCsrfToken;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]');
  const token = meta?.content ?? '';
  if (token) cachedCsrfToken = token;
  return token;
}

function getRechargeBase(): string {
  return document.documentElement.dataset.apiBase || '/recharge';
}

export function ensureRechargeCsrf(): Promise<string> {
  const existing = readCsrfFromDom();
  if (existing) return Promise.resolve(existing);
  return refreshCsrfToken(getRechargeBase());
}

async function refreshCsrfToken(base: string): Promise<string> {
  if (pendingCsrfRefresh) return pendingCsrfRefresh;
  pendingCsrfRefresh = (async () => {
    const res = await fetch(`${base}/`, { credentials: 'same-origin', cache: 'no-store' });
    checkWorkspaceResponseHeaders(res);
    if (!res.ok) return '';
    const html = await res.text();
    const match = html.match(/<meta\s+name="csrf-token"\s+content="([^"]+)"/i);
    if (match?.[1]) {
      cachedCsrfToken = match[1];
      const meta = document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]');
      if (meta) meta.content = match[1];
      return match[1];
    }
    return '';
  })().finally(() => {
    pendingCsrfRefresh = null;
  });
  return pendingCsrfRefresh;
}

async function parseRechargeJson(response: Response): Promise<Record<string, unknown>> {
  const contentType = response.headers.get('Content-Type') ?? '';
  if (!contentType.includes('application/json')) {
    throw new ApiError(
      `本机服务返回异常（HTTP ${response.status}），请稍后重试。`,
      response.status,
      'NON_JSON_RESPONSE',
    );
  }
  try {
    return (await response.json()) as Record<string, unknown>;
  } catch {
    throw new ApiError(
      `本机服务响应无法解析（HTTP ${response.status}），请稍后重试。`,
      response.status,
      'NON_JSON_RESPONSE',
    );
  }
}

async function rechargeApiRequest<T>(
  path: string,
  body?: unknown,
  options: { retryCsrfOnIdempotent?: boolean } = {},
): Promise<T> {
  const base = getRechargeBase();
  const attempt = async (csrfToken: string): Promise<Response> =>
    fetch(`${base}${path}`, {
      cache: 'no-store',
      credentials: 'same-origin',
      ...(body === undefined
        ? {}
        : {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-CSRF-Token': csrfToken,
            },
            body: JSON.stringify(body),
          }),
    });

  let csrfToken = readCsrfFromDom();
  if (body !== undefined && !csrfToken) {
    csrfToken = await refreshCsrfToken(base);
  }
  let response = await attempt(csrfToken);

  checkWorkspaceResponseHeaders(response);

  let payload = await parseRechargeJson(response);

  // F-09 / R-H04: handle 403 CSRF_REJECTED cleanly; always clear stale token cache,
  // retry idempotent reads/refreshes once, and warm up a fresh token in background for writes.
  if (response.status === 403 && payload.code === 'CSRF_REJECTED') {
    clearCsrfCache();
    if (options.retryCsrfOnIdempotent === true) {
      const fresh = await refreshCsrfToken(base);
      if (fresh) {
        response = await attempt(fresh);
        checkWorkspaceResponseHeaders(response);
        payload = await parseRechargeJson(response);
        if (response.status === 403 && payload.code === 'CSRF_REJECTED') {
          clearCsrfCache();
        }
      }
    } else {
      void refreshCsrfToken(base).catch(() => {});
    }
  }

  if (!response.ok) {
    throw new ApiError(
      typeof payload.error === 'string' && payload.error ? payload.error : '操作未完成。',
      response.status,
      typeof payload.code === 'string' ? payload.code : '',
      0,
      payload,
    );
  }
  return payload as T;
}

export function fetchRechargeAccounts(): Promise<RechargeWorkspaceData> {
  return rechargeApiRequest<RechargeWorkspaceData>('/api/accounts');
}

export function attachRechargeLogin(payload: {
  login_id: string;
  account_id?: string;
}): Promise<{ account_id: string; message?: string }> {
  return rechargeApiRequest('/api/login/attach', payload, { retryCsrfOnIdempotent: true });
}

export function refreshRechargeAccount(accountId: string): Promise<Record<string, unknown>> {
  return rechargeApiRequest('/api/refresh', { account_id: accountId }, { retryCsrfOnIdempotent: true });
}

export function fetchRechargePrizes(accountId: string): Promise<{ prizes: RechargePrizeItem[] }> {
  return rechargeApiRequest(`/api/prizes?account_id=${encodeURIComponent(accountId)}`);
}

export function runRechargeNow(accountIds: string[]): Promise<{
  started: string[];
  skipped: Array<{ account_id: string; message: string }>;
}> {
  return rechargeApiRequest('/api/schedules/run-now', { account_ids: accountIds });
}

export function cancelRechargeSchedules(accountIds: string[]): Promise<{ message: string }> {
  return rechargeApiRequest('/api/schedules/cancel', { account_ids: accountIds });
}

export function runRechargeCheckin(
  loginId: string,
  submit: boolean,
): Promise<{ today_signed?: boolean; received?: boolean; message?: string }> {
  return rechargeApiRequest(
    '/api/checkin/run',
    { login_id: loginId, submit },
    { retryCsrfOnIdempotent: !submit },
  );
}

export function fetchRechargeInvite(loginId: string): Promise<RechargeInviteResponse> {
  return rechargeApiRequest('/api/checkin/invite', { login_id: loginId }, { retryCsrfOnIdempotent: true });
}

export function saveRechargeCheckinSettings(payload: {
  enabled: boolean;
  time: string;
}): Promise<RechargeCheckinState> {
  return rechargeApiRequest('/api/checkin/settings', payload);
}
