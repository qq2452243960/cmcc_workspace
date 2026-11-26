import type { LingxiTask, LingxiTaskAdjustPayload, LingxiTaskSavePayload } from '../../api/lingxi';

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
    const haystack = `${task.account_name} ${task.phone_masked} ${task.content} ${task.last_reply?.text ?? ''} ${task.message}`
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
  if (!value) return '—';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '—';
  return date.toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    ...(millis ? { fractionalSecondDigits: 3 as const } : {}),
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

export interface SaveTaskInput {
  id?: string;
  loginIds: string[];
  content: string;
  dateMinute: string;
  second: number;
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
  const content = input.content.trim();
  if (!content || content.length > 8000) {
    throw new Error('请填写 1～8000 个字符的内容。');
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
  const runAt = composeBeijingIso(input.dateMinute, input.second);
  if (Date.parse(runAt) <= now) {
    throw new Error('请选择晚于当前时间的发送时间。');
  }
  return {
    ...(input.id ? { id: input.id } : {}),
    login_ids: input.loginIds,
    content,
    run_at: runAt,
    repeat_count: input.repeatCount,
    interval: input.interval,
    weekly: input.weekly,
  };
}

export interface BatchAdjustInput {
  ids: string[];
  content?: string;
  dateMinute?: string;
  second?: number;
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
  if (input.content !== undefined) {
    const trimmed = input.content.trim();
    if (!trimmed || trimmed.length > 8000) {
      throw new Error('内容须为 1～8000 个字符。');
    }
    changes.content = trimmed;
  }
  if (input.dateMinute !== undefined) {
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
