import { apiRequest } from '../core/http';
import type { AccountPublic } from './types';

export interface BillsAccountsResponse {
  accounts: AccountPublic[];
  months: string[];
  default_month: string;
}

export interface UsageDisplayValue {
  value: string;
  unit?: string;
}

export interface UsageItem {
  key?: string;
  name: string;
  scope?: string;
  unit?: string;
  total?: string | number | null;
  used?: string | number | null;
  remaining?: string | number | null;
  unlimited?: boolean;
  used_only?: boolean;
  remaining_percent?: string | number | null;
  used_percent?: string | number | null;
  start_at?: string | null;
  end_at?: string | null;
  description?: string;
  display?: {
    total?: UsageDisplayValue;
    used?: UsageDisplayValue;
    remaining?: UsageDisplayValue;
  };
  children?: UsageItem[];
}

export interface UsageGroup {
  key?: string;
  name: string;
  items: UsageItem[];
}

export interface UsageUnavailableQuery {
  name: string;
  code?: string;
  message?: string;
}

export interface UsageResponse {
  overview: UsageItem[];
  groups: UsageGroup[];
  notes: string[];
  unavailable_queries?: UsageUnavailableQuery[];
  message?: string;
  queried_at?: string;
  account?: AccountPublic;
}

export interface BillLineItem {
  name: string;
  original?: string | null;
  discount?: string | null;
  amount?: string | null;
  date?: string;
  compact_details?: boolean;
  children?: BillLineItem[];
}

export interface BillSection {
  name: string;
  items: BillLineItem[];
}

export interface BillResponse {
  month: string;
  period: string;
  total?: string | null;
  payable?: string | null;
  original?: string | null;
  discount?: string | null;
  rebate?: string | null;
  balance?: string | null;
  items: BillLineItem[];
  summary: Array<{ name: string; amount?: string | null }>;
  sections: BillSection[];
  notes: string[];
  message?: string;
  queried_at?: string;
  account?: AccountPublic;
}

export interface ServiceField {
  name: string;
  value?: string | number | null;
}

export interface ServiceCancelInfo {
  available: boolean;
  reason?: string;
  action_id?: string;
}

export interface ServiceItem {
  name: string;
  fee?: string | null;
  status?: string | null;
  fields?: ServiceField[];
  cancel?: ServiceCancelInfo;
  children?: ServiceItem[];
}

export interface ServicesGroup {
  name: string;
  items: ServiceItem[];
}

export interface ServicesResponse {
  groups: ServicesGroup[];
  notes: string[];
  message?: string;
  queried_at?: string;
  account?: AccountPublic;
}

export interface CancelEffectiveOption {
  value: string;
  label: string;
}

export interface ServiceCancelPrepareResponse {
  cancel_id: string;
  name: string;
  phone_masked: string;
  effective_options: CancelEffectiveOption[];
  warnings: string[];
  bound_services: string[];
  related_services: string[];
  description?: string;
  sms_required: boolean;
  account?: AccountPublic;
}

export interface ServiceCancelSmsResponse {
  message?: string;
  retry_after?: number;
}

export interface ServiceCancelConfirmResponse {
  status: 'success' | 'unknown' | string;
  message: string;
  account?: AccountPublic;
}

export function fetchBillsAccounts(): Promise<BillsAccountsResponse> {
  return apiRequest<BillsAccountsResponse>('/api/bills/accounts');
}

export function fetchUsageQuery(loginId: string, signal?: AbortSignal): Promise<UsageResponse> {
  const qs = new URLSearchParams({ login_id: loginId });
  return apiRequest<UsageResponse>(`/api/usage/query?${qs}`, { signal });
}

export function fetchBillQuery(
  loginId: string,
  month: string,
  signal?: AbortSignal,
): Promise<BillResponse> {
  const qs = new URLSearchParams({ login_id: loginId, month });
  return apiRequest<BillResponse>(`/api/bills/query?${qs}`, { signal });
}

export function fetchServicesQuery(
  loginId: string,
  signal?: AbortSignal,
): Promise<ServicesResponse> {
  const qs = new URLSearchParams({ login_id: loginId });
  return apiRequest<ServicesResponse>(`/api/services/query?${qs}`, { signal });
}

export function prepareServiceCancel(
  loginId: string,
  actionId: string,
): Promise<ServiceCancelPrepareResponse> {
  return apiRequest<ServiceCancelPrepareResponse>('/api/services/cancel/prepare', {
    body: { login_id: loginId, action_id: actionId },
  });
}

export function sendServiceCancelSms(
  loginId: string,
  cancelId: string,
  effectiveType: string,
): Promise<ServiceCancelSmsResponse> {
  return apiRequest<ServiceCancelSmsResponse>('/api/services/cancel/sms', {
    body: { login_id: loginId, cancel_id: cancelId, effective_type: effectiveType },
  });
}

export function confirmServiceCancel(
  loginId: string,
  cancelId: string,
  effectiveType: string,
  smsCode: string,
): Promise<ServiceCancelConfirmResponse> {
  return apiRequest<ServiceCancelConfirmResponse>('/api/services/cancel/confirm', {
    body: {
      login_id: loginId,
      cancel_id: cancelId,
      effective_type: effectiveType,
      sms_code: smsCode,
      confirmed: true,
    },
  });
}
