import { apiRequest } from '../core/http';
import type { AccountPublic } from './types';

export interface MonthlyCouponTaskItem {
  name: string;
  done?: boolean | number;
  total?: number;
}

export interface MonthlyCouponAccount extends AccountPublic {
  eligible?: boolean;
  direct_state?: string;
  direct_prize?: string | { name?: string; prizeName?: string } | null;
  direct_receipt?: { status?: string; used_at?: string };
  direct_message?: string;
  bonus_state?: string;
  bonus_prize?: string | { name?: string; prizeName?: string } | null;
  bonus_receipt?: { status?: string; used_at?: string };
  bonus_message?: string;
  task_progress?: number | null;
  tasks?: MonthlyCouponTaskItem[];
  punch_days?: number | null;
  punched_today?: boolean | null;
  auto_enabled?: boolean;
  next_run_at?: string | null;
  daily_completed?: boolean;
  retry_count?: number;
  max_retries?: number;
  retry_exhausted?: boolean;
  last_run_at?: string | null;
}

export interface MonthlyCouponPageConfig {
  entry_url: string;
  default_entry_url: string;
}

export interface MonthlyCouponStatusResponse {
  accounts: MonthlyCouponAccount[];
  automation: {
    enabled: boolean;
    time: string;
    retry_interval_minutes?: number;
    max_retries?: number;
  };
  page?: MonthlyCouponPageConfig;
  warning?: string;
  server_time?: string;
}

export function fetchMonthlyCouponStatus(): Promise<MonthlyCouponStatusResponse> {
  return apiRequest<MonthlyCouponStatusResponse>('/api/monthly-coupon/status');
}

export function runMonthlyCoupon(loginIds: string[]): Promise<{ message?: string }> {
  return apiRequest<{ message?: string }>('/api/monthly-coupon/run', {
    body: { login_ids: loginIds },
  });
}

export function saveMonthlyCouponSettings(payload: {
  login_ids?: string[];
  enabled: boolean;
  time: string;
  retry_interval_minutes: number;
  max_retries: number;
}): Promise<{ message?: string }> {
  return apiRequest<{ message?: string }>('/api/monthly-coupon/settings', { body: payload });
}

export function saveMonthlyCouponPage(
  entryUrl: string,
): Promise<{ page: MonthlyCouponPageConfig; message?: string }> {
  return apiRequest<{ page: MonthlyCouponPageConfig; message?: string }>(
    '/api/monthly-coupon/page',
    { body: { entry_url: entryUrl } },
  );
}
