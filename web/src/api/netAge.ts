import { ApiError, apiRequest } from '../core/http';
import type { AccountPublic } from './types';

export interface NetAgeAccountsResponse {
  accounts: AccountPublic[];
  available_counts?: Record<string, number>;
}

export interface NetAgeOffer {
  id: string;
  name: string;
  received?: boolean;
}

export interface NetAgeRowState {
  status?: string;
  description?: string;
  offers?: NetAgeOffer[];
  available?: boolean;
  retry_available?: boolean;
  recheck?: boolean;
  last_received?: { name: string; date: string } | null;
}

export interface NetAgeStatusResponse {
  age?: string;
  level?: string;
  birthday?: string;
  available_count?: number;
  rows: Record<string, NetAgeRowState>;
}

export interface NetAgeSurpriseDraw {
  confirmed?: boolean;
  won?: boolean;
  name?: string;
  needs_address?: boolean;
}

export interface NetAgeSurpriseAccount {
  id: string;
  running?: boolean;
  uncertain?: boolean;
  state?: string;
  remaining?: number | null;
  message?: string;
  draws?: NetAgeSurpriseDraw[];
  prizes?: Array<{ name: string; date: string }>;
}

export interface NetAgeSurpriseStatusResponse {
  enabled: boolean;
  active: boolean;
  warning?: string;
  accounts: NetAgeSurpriseAccount[];
}

export interface NetAgeSurpriseRunResponse {
  queued: boolean;
  message: string;
}

export interface SevenDayAccountStatus {
  id: string;
  status: string;
  running?: boolean;
  message?: string;
  observation?: {
    chances?: number | null;
    draw_prize?: string;
  };
}

export interface SevenDayStatusResponse {
  campaign: {
    active: boolean;
    ended?: boolean;
  };
  accounts: SevenDayAccountStatus[];
}

export interface NetAgeClaimResponse {
  operation?: string;
  offer?: string;
  needs_slider?: boolean;
  notice?: string;
  code?: string;
  message?: string;
  retry_after?: number;
}

export function fetchNetAgeAccounts(): Promise<NetAgeAccountsResponse> {
  return apiRequest<NetAgeAccountsResponse>('/api/net-age/accounts');
}

export function fetchNetAgeAvailability(id: string): Promise<{ count: number | null }> {
  return apiRequest<{ count: number | null }>(
    `/api/net-age/availability?id=${encodeURIComponent(id)}`,
  );
}

export function fetchNetAgeStatus(id: string): Promise<NetAgeStatusResponse> {
  return apiRequest<NetAgeStatusResponse>(`/api/net-age/status?id=${encodeURIComponent(id)}`);
}

export function fetchNetAgeSurpriseAuto(): Promise<NetAgeSurpriseStatusResponse> {
  return apiRequest<NetAgeSurpriseStatusResponse>('/api/net-age/surprise/auto');
}

export function runNetAgeSurpriseAuto(id: string): Promise<NetAgeSurpriseRunResponse> {
  return apiRequest<NetAgeSurpriseRunResponse>('/api/net-age/surprise/auto', { body: { id } });
}

export async function fetchSevenDayStatus(): Promise<SevenDayStatusResponse | null> {
  try {
    return await apiRequest<SevenDayStatusResponse>('/api/seven-day/status');
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

export function runSevenDay(id: string, kind: 'refresh' | 'draw'): Promise<{ message?: string }> {
  return apiRequest<{ message?: string }>('/api/seven-day/run', { body: { id, kind } });
}

export function claimNetAge(payload: {
  id: string;
  group: string;
  choice: string;
  retry?: boolean;
}): Promise<NetAgeClaimResponse> {
  return apiRequest<NetAgeClaimResponse>('/api/net-age/claim', { body: payload });
}

export function verifyNetAge(
  action: 'auto-slider' | 'sms' | 'submit' | 'cancel',
  payload: { id: string; operation: string; code?: string },
): Promise<NetAgeClaimResponse> {
  return apiRequest<NetAgeClaimResponse>(`/api/net-age/verification/${action}`, {
    body: payload,
  });
}
