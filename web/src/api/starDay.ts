import { apiRequest } from '../core/http';
import type { AccountPublic } from './types';

export interface StarDayAttempt {
  index: number;
  planned_offset_ms?: number;
  sent_at?: string;
  message?: string;
}

export interface StarDayHistoryEntry {
  time?: string;
  account_name?: string;
  message?: string;
  state?: string;
  attempts?: StarDayAttempt[];
}

export interface StarDayAccount extends AccountPublic {
  state?: string;
  today_state?: string;
  consecutive_days?: number | null;
  month_claimed?: boolean | null;
  benefit_name?: string;
  benefit_id?: string;
  benefit_recipient?: string;
  retry_at?: string | null;
  retry_reason?: 'rate_limited' | 'ineligible' | 'auth_failed' | string;
  next_run_at?: string | null;
  eligible?: boolean;
  history: StarDayHistoryEntry[];
}

export interface StarDayProduct {
  id: string;
  name: string;
  phase: number | string;
  stock?: number | null;
  level_description?: string;
  transferable?: boolean;
}

export interface StarDayJob {
  id: string;
  product_name: string;
  login_ids: string[];
  immediate?: boolean;
  is_gift?: boolean;
  recipient_label?: string;
  at?: string;
  burst_count?: number;
  offsets_ms?: number[];
  state: string;
  enabled?: boolean;
  results: Record<string, StarDayHistoryEntry>;
}

export interface StarDayStatusResponse {
  accounts: StarDayAccount[];
  products: StarDayProduct[];
  jobs: StarDayJob[];
  settings: {
    signin_enabled: boolean;
    signin_time: string;
    session_prepare_time?: string;
  };
  calibration?: {
    state: 'ready' | 'running' | 'failed' | string;
    offset_ms: number;
    uncertainty_ms: number;
    at?: string;
    message?: string;
  };
  warning?: string;
  server_time?: string;
}

export interface StarDayGiftOptions {
  family: Array<{ id: string; name: string; phone_masked: string }>;
  can_send_other?: boolean;
}

export function openStarDayPage(): Promise<Record<string, unknown>> {
  return apiRequest<Record<string, unknown>>('/api/star-day/open', { body: {} });
}

export function fetchStarDayStatus(): Promise<StarDayStatusResponse> {
  return apiRequest<StarDayStatusResponse>('/api/star-day/status');
}

export function fetchStarDayProducts(
  loginId?: string,
  signal?: AbortSignal,
): Promise<{ products: StarDayProduct[] }> {
  const qs = loginId ? `?login_id=${encodeURIComponent(loginId)}` : '';
  return apiRequest<{ products: StarDayProduct[] }>(`/api/star-day/products${qs}`, { signal });
}

export function triggerStarDaySignin(loginIds?: string[]): Promise<{ message: string }> {
  return apiRequest<{ message: string }>('/api/star-day/signin', {
    body: loginIds ? { login_ids: loginIds } : {},
  });
}

export function recheckStarDayAccounts(loginIds: string[]): Promise<{ message: string }> {
  return apiRequest<{ message: string }>('/api/star-day/recheck', {
    body: { login_ids: loginIds },
  });
}

export function calibrateStarDay(): Promise<{ state: string; message?: string }> {
  return apiRequest<{ state: string; message?: string }>('/api/star-day/calibrate', { body: {} });
}

export function saveStarDaySettings(payload: {
  signin_enabled: boolean;
  signin_time: string;
  session_prepare_time: string;
}): Promise<{ message: string }> {
  return apiRequest<{ message: string }>('/api/star-day/settings', { body: payload });
}

export function submitStarDayClaim(payload: {
  product_id: string;
  phase: number | string;
  login_ids: string[];
}): Promise<{ message: string }> {
  return apiRequest<{ message: string }>('/api/star-day/claim', { body: payload });
}

export function createStarDayJob(payload: {
  product_id: string;
  phase: number | string;
  login_ids: string[];
  offsets_ms: number[];
}): Promise<{ message: string }> {
  return apiRequest<{ message: string }>('/api/star-day/jobs', { body: payload });
}

export function stopStarDayJob(id: string): Promise<{ message?: string }> {
  return apiRequest<{ message?: string }>('/api/star-day/jobs/stop', { body: { id } });
}

export function fetchStarDayGiftOptions(loginId: string): Promise<StarDayGiftOptions> {
  return apiRequest<StarDayGiftOptions>(
    `/api/star-day/gift/options?login_id=${encodeURIComponent(loginId)}`,
  );
}

export function submitStarDayGift(payload: {
  product_id: string;
  phase: number | string;
  login_ids: string[];
  recipient: { kind: 'family'; id: string } | { kind: 'phone'; phone: string };
  mode: 'now' | 'daily';
  offsets_ms?: number[];
}): Promise<{ message: string }> {
  return apiRequest<{ message: string }>('/api/star-day/gift', { body: payload });
}

export function sendStarDayLoginSms(
  loginId: string,
): Promise<{ message: string; retry_after: number }> {
  return apiRequest<{ message: string; retry_after: number }>('/api/star-day/login/sms', {
    body: { login_id: loginId },
  });
}

export function submitStarDayLoginSms(
  loginId: string,
  code: string,
): Promise<{ message: string }> {
  return apiRequest<{ message: string }>('/api/star-day/login/submit', {
    body: { login_id: loginId, code },
  });
}
