import { apiRequest } from '../core/http';
import type { AccountPublic } from './types';

export interface CheckinAccountRow extends AccountPublic {
  today_state?: string;
  month_count?: number | null;
  last_signin_at?: string | null;
  signin_message?: string;
  flash_kind?: 'weekly' | 'monthly' | string;
  flash_state?: string;
  flash_message?: string;
  flash_next_at?: string | null;
  refreshing?: boolean;
}

export interface CheckinAttempt {
  index?: number;
  followup?: boolean;
  sent_at?: string;
  message?: string;
}

export interface CheckinHistoryRecord {
  time?: string;
  state: string;
  message?: string;
  kind?: string;
  flash_kind?: string;
  attempt_count?: number;
  attempts?: CheckinAttempt[];
}

export interface CheckinTaskRow {
  id: string;
  login_id: string;
  account_name?: string;
  kind: 'signin' | 'flash' | string;
  flash_kind?: string;
  enabled: boolean;
  state: string;
  paused_until?: string | null;
  next_run_at?: string | null;
  last_run_at?: string | null;
  burst_count?: number;
  burst_interval?: number;
  message?: string;
  history?: CheckinHistoryRecord[];
}

export interface CheckinProduct {
  id: string;
  name: string;
  label?: string;
  cost?: string | number;
  available?: boolean;
  selectable?: boolean;
}

export interface CheckinStatusResponse {
  accounts: CheckinAccountRow[];
  tasks: CheckinTaskRow[];
  products: CheckinProduct[];
  automation: {
    signin_enabled: boolean;
    signin_time: string;
    flash_enabled: boolean;
    flash_time?: string;
    product_id: string;
    burst_count: number;
    burst_interval: number;
  };
  calibration?: {
    state: 'ready' | 'running' | 'fallback' | string;
    offset_ms: number;
    samples: number;
    message?: string;
  };
  team_awards?: {
    checking: number;
    claimed: number;
    unconfirmed: number;
  };
  warning?: string;
  server_time?: string;
}

export interface CheckinTeamPreviewGroup {
  existing?: boolean;
  goal: number;
  accounts: Array<{
    id?: string;
    name: string;
    members?: number;
    signed?: number;
    month_count?: number | null;
  }>;
}

export interface CheckinTeamPreviewAccount {
  id?: string;
  name: string;
  message: string;
  status?: number;
  members?: number;
  signed?: number;
  goal?: number;
  award?: string;
}

export interface CheckinTeamPreviewResponse {
  plan_id: string | null;
  groups: CheckinTeamPreviewGroup[];
  accounts: CheckinTeamPreviewAccount[];
}

export interface CheckinTeamJoinResponse {
  groups: Array<{
    existing?: boolean;
    leader: { name: string };
    planned_count: number;
    message?: string;
    status?: { members?: number; signed?: number; goal?: number; message?: string };
    members: Array<{ account: { name: string }; joined: boolean; message: string }>;
  }>;
}

export interface CheckinBeanTask {
  id: string;
  name: string;
  group?: string;
  reward: string | number;
  state: 'unfinished' | 'claimable' | 'claimed' | string;
  automatic?: boolean;
  progress?: number | null;
  target?: number | null;
  partner_service?: string;
  partner_login_required?: boolean;
  reason?: string;
  requirement?: string;
}

export interface CheckinBeanPrize {
  id: string;
  name: string;
  cost: string | number;
  state: 'available' | 'before_open' | 'sold_out' | 'insufficient' | 'processing' | 'redeemed' | string;
}

export interface CheckinBeansState {
  balance?: string | number | null;
  earned?: string | number | null;
  spent?: string | number | null;
  tasks: CheckinBeanTask[];
  prizes: CheckinBeanPrize[];
  tasks_available?: boolean;
  pending?: boolean;
  message?: string;
  task_warning?: string;
  server_time?: string;
}

export interface CheckinBeansTasksProgress {
  running: string[];
  records: Record<string, { message?: string; balance?: string | number | null; checked_at?: string | null }>;
}

export interface PartnerServiceStatus {
  service: string;
  title: string;
  state: 'saved' | 'needs_update' | 'verification_required' | string;
  message: string;
  checked_at?: number | null;
  expires_at?: number | null;
  uid_hint?: string;
  qr_available?: boolean;
}

export interface PartnerLoginsResponse {
  services: PartnerServiceStatus[];
  data_directory?: string;
}

export interface PartnerQrStartResponse {
  flow_id: string;
  service: string;
  image: string;
  message: string;
}

export interface PartnerQrPollResponse {
  state: 'waiting' | 'scanned' | 'complete' | 'expired' | 'closed' | string;
  login_id: string;
  message?: string;
  status?: PartnerLoginsResponse;
}

export function fetchCheckinStatus(loginId = ''): Promise<CheckinStatusResponse> {
  const qs = loginId ? `?login_id=${encodeURIComponent(loginId)}` : '';
  return apiRequest<CheckinStatusResponse>(`/api/checkin/status${qs}`);
}

export function runManualCheckin(loginIds: string[]): Promise<{ message?: string }> {
  return apiRequest<{ message?: string }>('/api/checkin/run', {
    body: { login_ids: loginIds, kind: 'signin' },
  });
}

export function saveCheckinAutomation(payload: {
  signin_enabled: boolean;
  signin_time: string;
  flash_enabled: boolean;
  flash_time: string;
  product_id: string;
  burst_count: number;
  burst_interval: number;
}): Promise<{ message?: string }> {
  return apiRequest<{ message?: string }>('/api/checkin/tasks/save', { body: payload });
}

export function stopCheckinTasks(ids: string[]): Promise<{ message?: string }> {
  return apiRequest<{ message?: string }>('/api/checkin/tasks/stop', { body: { ids } });
}

export function previewCheckinTeams(): Promise<CheckinTeamPreviewResponse> {
  return apiRequest<CheckinTeamPreviewResponse>('/api/checkin/teams/preview', { body: {} });
}

export function joinCheckinTeams(planId: string): Promise<CheckinTeamJoinResponse> {
  return apiRequest<CheckinTeamJoinResponse>('/api/checkin/teams/join', {
    body: { plan_id: planId },
  });
}

export function checkCheckinTeamAwards(): Promise<{ queued: number }> {
  return apiRequest<{ queued: number }>('/api/checkin/teams/awards', { body: {} });
}

export function fetchCheckinBeans(loginId: string): Promise<CheckinBeansState> {
  return apiRequest<CheckinBeansState>(
    `/api/checkin/beans?login_id=${encodeURIComponent(loginId)}`,
  );
}

export function submitCheckinBeansOp(
  loginId: string,
  operation: { kind: 'claim' | 'redeem'; item_id: string; cost?: string },
): Promise<CheckinBeansState> {
  return apiRequest<CheckinBeansState>('/api/checkin/beans', {
    body: { login_id: loginId, ...operation },
  });
}

export function fetchCheckinBeansTasks(): Promise<CheckinBeansTasksProgress> {
  return apiRequest<CheckinBeansTasksProgress>('/api/checkin/beans/tasks');
}

export function runCheckinBeansTasks(loginId?: string): Promise<{ queued: number }> {
  return apiRequest<{ queued: number }>('/api/checkin/beans/tasks', {
    body: loginId ? { login_id: loginId } : {},
  });
}

export function fetchPartnerLogins(loginId: string): Promise<PartnerLoginsResponse> {
  return apiRequest<PartnerLoginsResponse>(
    `/api/checkin/partners?login_id=${encodeURIComponent(loginId)}`,
  );
}

export function checkPartnerLogin(loginId: string, service: string): Promise<PartnerLoginsResponse> {
  return apiRequest<PartnerLoginsResponse>('/api/checkin/partners/check', {
    body: { login_id: loginId, service },
  });
}

export function importPartnerLogin(
  loginId: string,
  service: string,
  text: string,
): Promise<PartnerLoginsResponse> {
  return apiRequest<PartnerLoginsResponse>('/api/checkin/partners/import', {
    body: { login_id: loginId, service, text },
  });
}

export function startPartnerQr(loginId: string, service: string): Promise<PartnerQrStartResponse> {
  return apiRequest<PartnerQrStartResponse>('/api/checkin/partners/qr-start', {
    body: { login_id: loginId, service },
  });
}

export function pollPartnerQr(flowId: string): Promise<PartnerQrPollResponse> {
  return apiRequest<PartnerQrPollResponse>('/api/checkin/partners/qr-poll', {
    body: { flow_id: flowId },
  });
}

export function cancelPartnerQr(flowId: string): Promise<{ ok?: boolean }> {
  return apiRequest<{ ok?: boolean }>('/api/checkin/partners/qr-cancel', {
    body: { flow_id: flowId },
  });
}
