import { apiRequest } from '../core/http';
import type { AccountPublic } from './types';

export interface MobileRightsAccount extends AccountPublic {
  eligible?: boolean;
}

export interface MobileRightsItem {
  id: string | null;
  name: string;
  order_time?: string | null;
  order_no?: string;
  status: string;
  status_code?: string;
  can_claim?: boolean;
  tracked?: boolean;
  can_remove?: boolean;
  note?: string;
}

export interface MobileRightsQueryResponse {
  items: MobileRightsItem[];
  complete?: boolean;
  warnings?: string[];
}

export interface YouthCouponItem {
  id: string;
  name: string;
}

export interface PointsStatusResponse {
  pending_amount?: string | number | null;
  total_balance?: string | number | null;
  can_claim?: boolean;
  claim_id?: string | null;
}

export function fetchMobileRightsAccounts(): Promise<{ accounts: MobileRightsAccount[] }> {
  return apiRequest<{ accounts: MobileRightsAccount[] }>('/api/mobile-rights/accounts');
}

export function queryMobileRights(loginId: string): Promise<MobileRightsQueryResponse> {
  return apiRequest<MobileRightsQueryResponse>('/api/mobile-rights/query', {
    body: { login_id: loginId },
  });
}

export function claimMobileRight(
  loginId: string,
  id: string,
): Promise<{ status: string; message: string }> {
  return apiRequest<{ status: string; message: string }>('/api/mobile-rights/claim', {
    body: { login_id: loginId, id },
  });
}

export function trackMobileRight(
  loginId: string,
  name: string,
  enabled: boolean,
): Promise<{ tracked: string[] }> {
  return apiRequest<{ tracked: string[] }>('/api/mobile-rights/track', {
    body: { login_id: loginId, name, enabled },
  });
}

export function trackMobileRightsBatch(
  loginId: string,
  names: string[],
): Promise<{ tracked: string[]; added?: number }> {
  return apiRequest<{ tracked: string[]; added?: number }>('/api/mobile-rights/track-batch', {
    body: { login_id: loginId, names },
  });
}

export function queryYouthCoupons(loginId: string): Promise<{ coupons: YouthCouponItem[] }> {
  return apiRequest<{ coupons: YouthCouponItem[] }>('/api/mobile-rights/youth-query', {
    body: { login_id: loginId },
  });
}

export function sendYouthSms(
  loginId: string,
  id: string,
): Promise<{ message: string; retry_after?: number }> {
  return apiRequest<{ message: string; retry_after?: number }>('/api/mobile-rights/youth-sms', {
    body: { login_id: loginId, id },
  });
}

export function claimYouthCoupon(
  loginId: string,
  id: string,
  code: string,
): Promise<{ message: string }> {
  return apiRequest<{ message: string }>('/api/mobile-rights/youth-claim', {
    body: { login_id: loginId, id, code },
  });
}

export function queryPointsStatus(loginId: string): Promise<PointsStatusResponse> {
  return apiRequest<PointsStatusResponse>('/api/mobile-rights/points-query', {
    body: { login_id: loginId },
  });
}

export function claimPointsReward(
  loginId: string,
  id: string,
): Promise<{ claimed_amount: string; message: string }> {
  return apiRequest<{ claimed_amount: string; message: string }>(
    '/api/mobile-rights/points-claim',
    { body: { login_id: loginId, id } },
  );
}
