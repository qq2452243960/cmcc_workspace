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

export type LingxiContentMode = 'manual' | 'api';
export type LingxiTimeMode = 'manual' | 'api';
export type LingxiApiMethod = 'GET' | 'POST';
export type LingxiApiResponseType = 'standard' | 'json' | 'text';
export type LingxiApiPurpose = 'content' | 'schedule' | 'feed';

export interface LingxiApiSource {
  url: string;
  method: LingxiApiMethod;
  request_body?: unknown;
  response_type: LingxiApiResponseType;
  extract_path?: string;
  item_id?: string;
  item_index?: number | null;
  timeout_seconds?: number;
  fetch_before_seconds?: number;
  fallback_content?: string;
  same_as_content?: boolean;
}

export interface LingxiApiSourceSummary {
  url_display: string;
  method: LingxiApiMethod;
  response_type: LingxiApiResponseType;
  extract_path?: string;
  item_id?: string;
  item_index?: number | null;
  timeout_seconds?: number;
  fetch_before_seconds?: number;
  has_fallback?: boolean;
  same_as_content?: boolean;
}

export interface LingxiContentResolution {
  source: 'api' | 'fallback' | 'failed' | 'manual' | string;
  text: string;
  fetched_at: string;
  elapsed_ms: number;
  http_status: number;
  cache_hit: boolean;
  fallback_used: boolean;
  error: string;
}

export interface LingxiContentResolutionSummary {
  source: 'api' | 'fallback' | 'failed' | 'manual' | string;
  text_preview: string;
  fetched_at: string;
  elapsed_ms: number;
  http_status: number;
  cache_hit: boolean;
  fallback_used: boolean;
  error: string;
}

export interface LingxiScheduleResolution {
  synced_at: string;
  previous_run_at: string;
  resolved_run_at: string;
  updated_at: string;
  error: string;
}

export interface LingxiFeedItem {
  id: string;
  title: string;
  content: string;
  run_at: string;
  description: string;
  repeat_count?: number;
  interval?: number;
  weekly?: boolean;
}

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
  state?: string;
  content_resolution?: LingxiContentResolution | null;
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
  content_mode?: LingxiContentMode;
  content: string;
  content_source?: LingxiApiSource | null;
  content_source_summary?: LingxiApiSourceSummary | null;
  content_resolution?: LingxiContentResolution | null;
  content_resolution_summary?: LingxiContentResolutionSummary | null;
  time_mode?: LingxiTimeMode;
  schedule_source?: LingxiApiSource | null;
  schedule_source_summary?: LingxiApiSourceSummary | null;
  schedule_resolution?: LingxiScheduleResolution | null;
  title?: string;
  description?: string;
  has_description?: boolean;
  api_sync_key?: string;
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

export interface LingxiApiSyncSettings {
  enabled: boolean;
  source?: LingxiApiSource | null;
  source_summary: LingxiApiSourceSummary | null;
  fetch_time: string;
  default_run_time: string;
  default_repeat_count: number;
  default_interval: number;
  account_scope: 'all' | 'selected';
  login_ids: string[];
  auto_fetch_content_before_send: boolean;
  last_fetch_date: string;
  last_fetched_at: string;
  last_status: 'idle' | 'synced' | 'empty' | 'failed' | string;
  last_message: string;
  last_description: string;
  syncing: boolean;
}

export interface LingxiTasksResponse {
  tasks: LingxiTask[];
  warning: string;
  server_time: string;
  settings: LingxiSettings;
  api_sync?: LingxiApiSyncSettings;
}

export interface LingxiTaskSavePayload {
  id?: string;
  login_ids: string[];
  content_mode?: LingxiContentMode;
  content?: string;
  content_source?: LingxiApiSource | null;
  time_mode?: LingxiTimeMode;
  run_at?: string;
  schedule_source?: LingxiApiSource | null;
  title?: string;
  description?: string;
  repeat_count: number;
  interval: number;
  weekly: boolean;
}

export interface LingxiTaskAdjustPayload {
  ids: string[];
  changes: {
    content_mode?: LingxiContentMode;
    content?: string;
    content_source?: LingxiApiSource | null;
    time_mode?: LingxiTimeMode;
    run_at?: string;
    schedule_source?: LingxiApiSource | null;
    repeat_count?: number;
    interval?: number;
    weekly?: boolean;
  };
}

export interface LingxiApiTestResponse {
  ok: boolean;
  purpose: LingxiApiPurpose;
  url_display: string;
  http_status: number;
  elapsed_ms: number;
  text?: string;
  length?: number;
  run_at?: string;
  title?: string;
  description?: string;
  item_id?: string;
  updated_at?: string;
  message?: string;
  items?: LingxiFeedItem[];
}

export interface LingxiSettingsUpdatePayload {
  concurrency?: number;
  api_sync?: {
    enabled: boolean;
    source: LingxiApiSource | null;
    fetch_time: string;
    default_run_time: string;
    default_repeat_count: number;
    default_interval: number;
    account_scope: 'all' | 'selected';
    login_ids: string[];
    auto_fetch_content_before_send: boolean;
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

export function syncLingxiTaskSchedules(
  ids?: string[],
): Promise<{
  updated: number;
  unchanged: number;
  failed: number;
  results: Array<{ id: string; status: string; next_run_at: string; error: string }>;
  message: string;
}> {
  return apiRequest('/api/lingxi/tasks/sync-schedule', {
    method: 'POST',
    body: ids && ids.length > 0 ? { ids } : {},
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

export function fetchLingxiSettings(
  signal?: AbortSignal,
): Promise<{ settings: LingxiSettings; api_sync?: LingxiApiSyncSettings }> {
  return apiRequest<{ settings: LingxiSettings; api_sync?: LingxiApiSyncSettings }>(
    '/api/lingxi/settings',
    { signal },
  );
}

export function saveLingxiSettings(
  payload: number | LingxiSettingsUpdatePayload,
): Promise<{ settings: LingxiSettings; api_sync?: LingxiApiSyncSettings; message: string }> {
  const body = typeof payload === 'number' ? { concurrency: payload } : payload;
  return apiRequest('/api/lingxi/settings', {
    method: 'POST',
    body,
  });
}

export function syncLingxiSettingsNow(): Promise<{
  api_sync: LingxiApiSyncSettings;
  summary: { status: string; message: string; created: number; updated: number };
  message: string;
}> {
  return apiRequest('/api/lingxi/settings/sync-now', {
    method: 'POST',
    body: {},
  });
}

export function testLingxiApiSource(
  purpose: LingxiApiPurpose,
  source: LingxiApiSource,
): Promise<LingxiApiTestResponse> {
  return apiRequest<LingxiApiTestResponse>('/api/lingxi/content-source/test', {
    method: 'POST',
    body: { purpose, source },
  });
}
