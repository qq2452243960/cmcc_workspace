import type {
  LingxiApiPurpose,
  LingxiApiSource,
  LingxiContentMode,
  LingxiTask,
  LingxiTaskAdjustPayload,
  LingxiTaskSavePayload,
  LingxiTimeMode,
} from '../../api/lingxi';
import { formatBeijingTime as formatBeijingTimeCore } from '../../core/format';

export const ACTIVE_STATES = new Set([
  'preparing',
  'running',
  'queued',
  'receiving',
  'stopping',
]);

export const STATE_LABELS: Record<string, string> = {
  waiting: '待执行',
  preparing: '校验账号',
  running: '执行中',
  queued: '排队中',
  receiving: '接收回复',
  stopping: '正在停止',
  completed: '已完成',
  partial: '部分完成',
  failed: '执行失败',
  cancelled: '已停止',
  missed: '已错过',
  interrupted: '已中断',
};

export type TaskGroup = 'all' | 'waiting' | 'active' | 'ended';

export function taskGroup(task: Pick<LingxiTask, 'state' | 'enabled'>): Exclude<TaskGroup, 'all'> {
  if (ACTIVE_STATES.has(task.state)) return 'active';
  return task.enabled ? 'waiting' : 'ended';
}

export function canBatchAdjust(task: Pick<LingxiTask, 'state' | 'enabled'>): boolean {
  return task.enabled && task.state === 'waiting';
}

export function canDeleteTask(task: Pick<LingxiTask, 'state'>): boolean {
  return !ACTIVE_STATES.has(task.state);
}

export function canStopTask(task: Pick<LingxiTask, 'state' | 'enabled'>): boolean {
  return task.enabled || ACTIVE_STATES.has(task.state);
}

export function isApiContentTask(task: Pick<LingxiTask, 'content_mode'>): boolean {
  return task.content_mode === 'api';
}

export function isApiTimeTask(task: Pick<LingxiTask, 'time_mode'>): boolean {
  return task.time_mode === 'api';
}

export function formatTaskContentSummary(
  task: Pick<
    LingxiTask,
    'content_mode' | 'content' | 'title' | 'content_source_summary' | 'content_resolution_summary' | 'content_resolution'
  >,
): string {
  if (task.content_mode !== 'api') {
    return task.content || task.title || '—';
  }
  const resolved = task.content_resolution?.text || task.content_resolution_summary?.text_preview || '';
  if (resolved) return resolved;
  if (task.title) return `API · ${task.title}`;
  if (task.content_source_summary?.url_display) return `API · ${task.content_source_summary.url_display}`;
  return '从 API 动态获取';
}

export interface TaskFilterCriteria {
  accountId?: string;
  group?: TaskGroup;
  state?: string;
  query?: string;
}

export function filterTasks(tasks: LingxiTask[], criteria: TaskFilterCriteria = {}): LingxiTask[] {
  const { accountId = '', group = 'all', state = '', query = '' } = criteria;
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return tasks.filter((task) => {
    if (accountId && task.login_id !== accountId) return false;
    if (group !== 'all' && taskGroup(task) !== group) return false;
    if (state && task.state !== state) return false;
    if (words.length === 0) return true;
    const haystack = [
      task.account_name,
      task.phone_masked,
      task.title ?? '',
      task.content,
      task.content_source_summary?.url_display ?? '',
      task.content_resolution_summary?.text_preview ?? '',
      task.schedule_source_summary?.url_display ?? '',
      task.last_reply?.text ?? '',
      task.message,
    ]
      .join(' ')
      .toLocaleLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}

export function beijingDateTimeParts(value: Date | string | number = Date.now()): {
  dateMinute: string;
  second: number;
} {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) {
    return { dateMinute: '', second: 0 };
  }
  const iso = new Date(date.getTime() + 8 * 3600000).toISOString();
  return {
    dateMinute: iso.slice(0, 16),
    second: Number(iso.slice(17, 19)),
  };
}

export function defaultNextBeijing10AM(now = Date.now()): Date {
  const todayBeijing = new Date(now + 8 * 3600000).toISOString().slice(0, 10);
  const candidate = new Date(`${todayBeijing}T10:00:00+08:00`);
  if (candidate.getTime() <= now) {
    candidate.setUTCDate(candidate.getUTCDate() + 1);
  }
  return candidate;
}

export function formatBeijingTime(value?: string | null, millis = false): string {
  return formatBeijingTimeCore(value, millis ? 'dateTimeMillis' : 'dateTimeSeconds', {
    invalidFallback: '—',
  });
}

export function composeBeijingIso(dateMinute: string, second: number): string {
  if (!Number.isInteger(second) || second < 0 || second > 59) {
    throw new Error('发送秒数须为 0～59 的整数。');
  }
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::\d{2})?$/.exec(dateMinute.trim());
  if (!match?.[1]) {
    throw new Error('请选择有效的发送日期与时间。');
  }
  return `${match[1]}:${String(second).padStart(2, '0')}+08:00`;
}

export interface ApiSourceFormState {
  url: string;
  method: 'GET' | 'POST';
  requestBodyText: string;
  responseType: 'standard' | 'json' | 'text';
  extractPath: string;
  itemId: string;
  timeoutSeconds: number;
  fetchBeforeSeconds: number;
  fallbackContent: string;
}

export function createDefaultApiSourceForm(source?: LingxiApiSource | null): ApiSourceFormState {
  return {
    url: source?.url ?? '',
    method: source?.method ?? 'GET',
    requestBodyText:
      source?.request_body === undefined || source?.request_body === null
        ? ''
        : typeof source.request_body === 'string'
          ? source.request_body
          : JSON.stringify(source.request_body, null, 2),
    responseType: source?.response_type ?? 'standard',
    extractPath: source?.extract_path ?? '',
    itemId: source?.item_id ?? '',
    timeoutSeconds: source?.timeout_seconds ?? 5,
    fetchBeforeSeconds: source?.fetch_before_seconds ?? 5,
    fallbackContent: source?.fallback_content ?? '',
  };
}

export function buildApiSourcePayload(
  form: ApiSourceFormState,
  purpose: LingxiApiPurpose,
): LingxiApiSource {
  const url = form.url.trim();
  if (!url) {
    throw new Error('请填写公网 HTTPS API 地址。');
  }
  if (!url.toLowerCase().startsWith('https://')) {
    throw new Error('外部 API 仅支持公网 https:// 地址。');
  }
  let requestBody: unknown = null;
  if (form.method === 'POST' && form.requestBodyText.trim()) {
    try {
      requestBody = JSON.parse(form.requestBodyText.trim());
    } catch {
      throw new Error('POST 请求体须为有效的 JSON。');
    }
  }
  if (!Number.isFinite(form.timeoutSeconds) || form.timeoutSeconds < 1 || form.timeoutSeconds > 15) {
    throw new Error('API 请求超时须为 1～15 秒。');
  }
  const payload: LingxiApiSource = {
    url,
    method: form.method,
    request_body: requestBody,
    response_type: form.responseType,
    extract_path: form.responseType === 'json' ? form.extractPath.trim() : '',
    item_id: form.itemId.trim(),
    timeout_seconds: form.timeoutSeconds,
  };
  if (purpose === 'content') {
    if (
      !Number.isInteger(form.fetchBeforeSeconds)
      || form.fetchBeforeSeconds < 1
      || form.fetchBeforeSeconds > 25
    ) {
      throw new Error('提前获取时间须为 1～25 秒的整数。');
    }
    const fallback = form.fallbackContent.trim();
    if (fallback.length > 8000) {
      throw new Error('兜底内容不能超过 8000 个字符。');
    }
    payload.fetch_before_seconds = form.fetchBeforeSeconds;
    payload.fallback_content = fallback;
  }
  return payload;
}

export interface SaveTaskInput {
  id?: string;
  loginIds: string[];
  contentMode?: LingxiContentMode;
  content: string;
  contentSource?: ApiSourceFormState;
  timeMode?: LingxiTimeMode;
  dateMinute: string;
  second: number;
  scheduleSameAsContent?: boolean;
  scheduleSource?: ApiSourceFormState;
  title?: string;
  description?: string;
  repeatCount: number;
  interval: number;
  weekly: boolean;
}

export function buildSaveTaskPayload(
  input: SaveTaskInput,
  now = Date.now(),
): LingxiTaskSavePayload {
  if (input.loginIds.length === 0) {
    throw new Error('请至少选择一个有效账号。');
  }
  const contentMode: LingxiContentMode = input.contentMode ?? 'manual';
  const timeMode: LingxiTimeMode = input.timeMode ?? 'manual';

  let content: string | undefined;
  let contentSource: LingxiApiSource | undefined;
  if (contentMode === 'manual') {
    const trimmed = input.content.trim();
    if (!trimmed || trimmed.length > 8000) {
      throw new Error('请填写 1～8000 个字符的内容。');
    }
    content = trimmed;
  } else {
    if (!input.contentSource) {
      throw new Error('请配置内容 API 来源。');
    }
    contentSource = buildApiSourcePayload(input.contentSource, 'content');
  }

  let runAt: string | undefined;
  let scheduleSource: LingxiApiSource | undefined;
  if (timeMode === 'manual') {
    runAt = composeBeijingIso(input.dateMinute, input.second);
    if (Date.parse(runAt) <= now) {
      throw new Error('请选择晚于当前时间的发送时间。');
    }
  } else if (input.scheduleSameAsContent && contentMode === 'api' && contentSource) {
    scheduleSource = {
      ...contentSource,
      same_as_content: true,
    };
  } else {
    if (!input.scheduleSource) {
      throw new Error('请配置时间 API 来源。');
    }
    scheduleSource = {
      ...buildApiSourcePayload(input.scheduleSource, 'schedule'),
      same_as_content: false,
    };
  }

  if (!Number.isInteger(input.repeatCount) || input.repeatCount < 1 || input.repeatCount > 20) {
    throw new Error('发送次数须为 1～20 的整数。');
  }
  if (
    !Number.isFinite(input.interval)
    || input.interval < 0.2
    || input.interval > 3600
    || (input.repeatCount - 1) * input.interval > 3600
  ) {
    throw new Error('间隔须为 0.2～3600 秒，一轮总时长不超过 1 小时。');
  }

  const base: LingxiTaskSavePayload = {
    ...(input.id ? { id: input.id } : {}),
    login_ids: input.loginIds,
    ...(contentMode === 'api'
      ? { content_mode: 'api', content_source: contentSource }
      : { content }),
    ...(timeMode === 'api'
      ? { time_mode: 'api', schedule_source: scheduleSource }
      : { run_at: runAt }),
    ...(input.title?.trim() ? { title: input.title.trim() } : {}),
    ...(input.description?.trim() ? { description: input.description.trim() } : {}),
    repeat_count: input.repeatCount,
    interval: input.interval,
    weekly: input.weekly,
  };
  return base;
}

export interface BatchAdjustInput {
  ids: string[];
  contentMode?: LingxiContentMode;
  content?: string;
  contentSource?: ApiSourceFormState;
  timeMode?: LingxiTimeMode;
  dateMinute?: string;
  second?: number;
  scheduleSource?: ApiSourceFormState;
  repeatCount?: number;
  interval?: number;
  weekly?: boolean;
}

export function buildBatchAdjustPayload(
  input: BatchAdjustInput,
  now = Date.now(),
): LingxiTaskAdjustPayload {
  if (input.ids.length === 0) {
    throw new Error('请勾选要调整的任务。');
  }
  const changes: LingxiTaskAdjustPayload['changes'] = {};
  if (input.contentMode === 'api' && input.contentSource) {
    changes.content_mode = 'api';
    changes.content_source = buildApiSourcePayload(input.contentSource, 'content');
  } else if (input.content !== undefined) {
    const trimmed = input.content.trim();
    if (!trimmed || trimmed.length > 8000) {
      throw new Error('内容须为 1～8000 个字符。');
    }
    changes.content = trimmed;
  }
  if (input.timeMode === 'api' && input.scheduleSource) {
    changes.time_mode = 'api';
    changes.schedule_source = buildApiSourcePayload(input.scheduleSource, 'schedule');
  } else if (input.dateMinute !== undefined) {
    const runAt = composeBeijingIso(input.dateMinute, input.second ?? 0);
    if (Date.parse(runAt) <= now) {
      throw new Error('请选择晚于当前时间的发送时间。');
    }
    changes.run_at = runAt;
  }
  if (input.repeatCount !== undefined) {
    if (!Number.isInteger(input.repeatCount) || input.repeatCount < 1 || input.repeatCount > 20) {
      throw new Error('发送次数须为 1～20 的整数。');
    }
    changes.repeat_count = input.repeatCount;
  }
  if (input.interval !== undefined) {
    if (!Number.isFinite(input.interval) || input.interval < 0.2 || input.interval > 3600) {
      throw new Error('发送间隔须为 0.2～3600 秒。');
    }
    changes.interval = input.interval;
  }
  if (input.weekly !== undefined) {
    changes.weekly = input.weekly;
  }
  if (Object.keys(changes).length === 0) {
    throw new Error('请至少勾选一个要修改的字段。');
  }
  return { ids: input.ids, changes };
}
