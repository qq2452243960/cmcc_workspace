import { apiRequest } from '../core/http';

export type LingxiTaskState =
  | 'waiting'
  | 'preparing'
  | 'running'
  | 'queued'
  | 'receiving'
  | 'stopping'
  | 'completed'
  | 'partial'
  | 'failed'
  | 'cancelled'
  | 'missed'
  | 'interrupted';

export interface LingxiAttempt {
  index: number;
  status: string;
  planned_at?: string;
  sent_at?: string;
  queued_at?: string;
  queue_wait_seconds?: number;
  finished_at?: string;
  text?: string;
  cards?: string[];
  error?: string;
  truncated?: boolean;
}

export interface LingxiHistoryRun {
  run_at: string;
  attempts: LingxiAttempt[];
}

export interface LingxiLastReply {
  text: string;
  index: number;
  finished_at: string;
}

export interface LingxiTask {
  id: string;
  login_id: string;
  account_name: string;
  phone_masked: string;
  account_status: string;
  enabled: boolean;
  state: LingxiTaskState | string;
  content: string;
  run_at: string;
  next_run_at: string;
  active_run_at?: string;
  repeat_count: number;
  interval: number;
  weekly: boolean;
  sent_count: number;
  success_count: number;
  queued_count: number;
  last_reply: LingxiLastReply | null;
  message: string;
  attempts: LingxiAttempt[];
  history: LingxiHistoryRun[];
  created_at: string;
  updated_at: string;
}

export interface LingxiSettings {
  concurrency: number;
  running: number;
  queued: number;
}

export interface LingxiTasksResponse {
  tasks: LingxiTask[];
  warning: string;
  server_time: string;
  settings: LingxiSettings;
}

export interface LingxiTaskSavePayload {
  id?: string;
  login_ids: string[];
  content: string;
  run_at: string;
  repeat_count: number;
  interval: number;
  weekly: boolean;
}

export interface LingxiTaskAdjustPayload {
  ids: string[];
  changes: {
    content?: string;
    run_at?: string;
    repeat_count?: number;
    interval?: number;
    weekly?: boolean;
  };
}

export function fetchLingxiTasks(signal?: AbortSignal): Promise<LingxiTasksResponse> {
  return apiRequest<LingxiTasksResponse>('/api/lingxi/tasks', { signal });
}

export function fetchLingxiTaskDetail(
  id: string,
  signal?: AbortSignal,
): Promise<{ task: LingxiTask }> {
  return apiRequest<{ task: LingxiTask }>(`/api/lingxi/tasks/${encodeURIComponent(id)}`, {
    signal,
  });
}

export function saveLingxiTask(
  payload: LingxiTaskSavePayload,
): Promise<{ ids: string[]; message: string }> {
  return apiRequest<{ ids: string[]; message: string }>('/api/lingxi/tasks/save', {
    method: 'POST',
    body: payload,
  });
}

export function adjustLingxiTasks(
  payload: LingxiTaskAdjustPayload,
): Promise<{ ids: string[]; message: string }> {
  return apiRequest<{ ids: string[]; message: string }>('/api/lingxi/tasks/adjust', {
    method: 'POST',
    body: payload,
  });
}

export function stopLingxiTask(id: string): Promise<{ message: string }> {
  return apiRequest<{ message: string }>('/api/lingxi/tasks/stop', {
    method: 'POST',
    body: { id },
  });
}

export function stopLingxiTasksBatch(ids: string[]): Promise<{ ids: string[]; message: string }> {
  return apiRequest<{ ids: string[]; message: string }>('/api/lingxi/tasks/stop-batch', {
    method: 'POST',
    body: { ids },
  });
}

export function deleteLingxiTasksBatch(ids: string[]): Promise<{ ids: string[]; message: string }> {
  return apiRequest<{ ids: string[]; message: string }>('/api/lingxi/tasks/delete-batch', {
    method: 'POST',
    body: { ids },
  });
}

export function fetchLingxiSettings(signal?: AbortSignal): Promise<{ settings: LingxiSettings }> {
  return apiRequest<{ settings: LingxiSettings }>('/api/lingxi/settings', { signal });
}

export function saveLingxiSettings(
  concurrency: number,
): Promise<{ settings: LingxiSettings; message: string }> {
  return apiRequest<{ settings: LingxiSettings; message: string }>('/api/lingxi/settings', {
    method: 'POST',
    body: { concurrency },
  });
}
