import { describe, expect, it } from 'vitest';
import type { LingxiTask } from '../api/lingxi';
import {
  beijingDateTimeParts,
  buildBatchAdjustPayload,
  buildSaveTaskPayload,
  canBatchAdjust,
  canDeleteTask,
  canStopTask,
  composeBeijingIso,
  defaultNextBeijing10AM,
  filterTasks,
  taskGroup,
} from '../pages/lingxi-tasks/taskModel';

const SAMPLE_TASK: LingxiTask = {
  id: 't1',
  login_id: 'acc-1',
  account_name: '主力号',
  phone_masked: '138****0001',
  account_status: 'active',
  enabled: true,
  state: 'waiting',
  content: '查询流量余额',
  run_at: '2026-12-01T10:00:05+08:00',
  next_run_at: '2026-12-01T10:00:05+08:00',
  repeat_count: 3,
  interval: 1,
  weekly: false,
  sent_count: 0,
  success_count: 0,
  queued_count: 0,
  last_reply: null,
  message: '等待执行',
  attempts: [],
  history: [],
  created_at: '2026-11-26T10:00:00+08:00',
  updated_at: '2026-11-26T10:00:00+08:00',
};

describe('lingxi taskModel', () => {
  it('partitions states and action permissions accurately', () => {
    expect(taskGroup(SAMPLE_TASK)).toBe('waiting');
    expect(canBatchAdjust(SAMPLE_TASK)).toBe(true);
    expect(canDeleteTask(SAMPLE_TASK)).toBe(true);
    expect(canStopTask(SAMPLE_TASK)).toBe(true);

    const running = { ...SAMPLE_TASK, state: 'receiving' };
    expect(taskGroup(running)).toBe('active');
    expect(canBatchAdjust(running)).toBe(false);
    expect(canDeleteTask(running)).toBe(false);
    expect(canStopTask(running)).toBe(true);

    const done = { ...SAMPLE_TASK, state: 'completed', enabled: false };
    expect(taskGroup(done)).toBe('ended');
    expect(canBatchAdjust(done)).toBe(false);
    expect(canDeleteTask(done)).toBe(true);
    expect(canStopTask(done)).toBe(false);
  });

  it('converts timestamps to Beijing parts regardless of local timezone', () => {
    expect(beijingDateTimeParts('2026-11-26T02:05:09Z')).toEqual({
      dateMinute: '2026-11-26T10:05',
      second: 9,
    });
    expect(composeBeijingIso('2026-11-26T10:05', 7)).toBe('2026-11-26T10:05:07+08:00');
    const next10 = defaultNextBeijing10AM(Date.parse('2026-11-26T10:01:00+08:00'));
    expect(next10.toISOString()).toBe('2026-11-27T02:00:00.000Z');
  });

  it('validates save and batch payloads strictly', () => {
    const now = Date.parse('2026-11-26T09:00:00+08:00');
    const payload = buildSaveTaskPayload(
      {
        loginIds: ['acc-1', 'acc-2'],
        content: '  查余额  ',
        dateMinute: '2026-11-26T10:00',
        second: 15,
        repeatCount: 3,
        interval: 1.5,
        weekly: true,
      },
      now,
    );
    expect(payload).toEqual({
      login_ids: ['acc-1', 'acc-2'],
      content: '查余额',
      run_at: '2026-11-26T10:00:15+08:00',
      repeat_count: 3,
      interval: 1.5,
      weekly: true,
    });

    expect(() =>
      buildSaveTaskPayload(
        {
          loginIds: [],
          content: 'hi',
          dateMinute: '2026-11-26T10:00',
          second: 0,
          repeatCount: 1,
          interval: 1,
          weekly: false,
        },
        now,
      ),
    ).toThrow(/账号/);

    expect(() =>
      buildSaveTaskPayload(
        {
          loginIds: ['acc-1'],
          content: 'hi',
          dateMinute: '2026-11-26T08:00',
          second: 0,
          repeatCount: 1,
          interval: 1,
          weekly: false,
        },
        now,
      ),
    ).toThrow(/晚于当前时间/);

    expect(() =>
      buildSaveTaskPayload(
        {
          loginIds: ['acc-1'],
          content: 'hi',
          dateMinute: '2026-11-26T10:00',
          second: 0,
          repeatCount: 20,
          interval: 200,
          weekly: false,
        },
        now,
      ),
    ).toThrow(/1 小时/);

    const batch = buildBatchAdjustPayload(
      { ids: ['t1'], dateMinute: '2026-11-26T10:30', second: 45, weekly: true },
      now,
    );
    expect(batch).toEqual({
      ids: ['t1'],
      changes: { run_at: '2026-11-26T10:30:45+08:00', weekly: true },
    });

    expect(() => buildBatchAdjustPayload({ ids: ['t1'] }, now)).toThrow(/字段/);
  });

  it('filters by account, group, state, and multi-word query across content and reply', () => {
    const tasks: LingxiTask[] = [
      SAMPLE_TASK,
      {
        ...SAMPLE_TASK,
        id: 't2',
        login_id: 'acc-2',
        account_name: '副卡',
        phone_masked: '139****9999',
        state: 'completed',
        enabled: false,
        last_reply: { text: '当前剩余 50GB 流量', index: 1, finished_at: '2026-11-26T10:01:00+08:00' },
      },
    ];
    expect(filterTasks(tasks, { accountId: 'acc-2' }).map((t) => t.id)).toEqual(['t2']);
    expect(filterTasks(tasks, { query: '副卡 50GB' }).map((t) => t.id)).toEqual(['t2']);
    expect(filterTasks(tasks, { group: 'waiting' }).map((t) => t.id)).toEqual(['t1']);
  });
});
