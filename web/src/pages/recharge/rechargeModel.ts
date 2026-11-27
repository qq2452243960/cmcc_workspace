import type {
  RechargeAccountSnapshot,
  RechargeCheckinRecord,
  RechargeJobSnapshot,
  RechargePrizeItem,
} from '../../api/recharge';
import type { AccountPublic } from '../../api/types';

export type RechargeTabKey = 'activity' | 'checkin' | 'tasks';

export interface RechargeFeedback {
  type: 'info' | 'success' | 'error';
  text: string;
}

export interface PrizesDrawerState {
  login: AccountPublic;
  loading: boolean;
  items: RechargePrizeItem[];
  error: string;
}

export interface InviteModalState {
  account: AccountPublic;
  loading: boolean;
  url: string;
  command: string;
  commandError: string;
  message: string;
  copyStatus: string;
}

export interface TaskTableRow {
  id: string;
  account: RechargeAccountSnapshot;
  login: AccountPublic;
  job: RechargeJobSnapshot;
  skipped: boolean;
  stoppable: boolean;
  group: 'running' | 'waiting' | 'ended' | 'attention';
  statusLabel: string;
}

export const ACTIVE_JOB_STATES = new Set([
  'preparing',
  'waiting_start',
  'running',
  'submitting',
  'stopping',
]);

export const JOB_LABELS: Record<string, string> = {
  scheduled: '已预约',
  preparing: '准备中',
  waiting_start: '等待开抢',
  running: '执行中',
  submitting: '提交中',
  stopping: '停止中',
  success: '已领取',
  failed: '未成功',
  cancelled: '已停止',
  missed: '已错过',
  idle: '未启动',
};

export const PRIZE_LABELS: Record<string, string> = {
  UNUSED: '可使用',
  USED: '已使用',
  EXPIRED: '已过期',
  TOSEND: '可赠送',
  SENDED: '已赠送',
  TOLOOK: '待查看',
  LOCKED: '待解锁',
  '3': '发放中',
  '1': '可使用',
};

export const DEFAULT_CHECKIN_SETTINGS = { enabled: true, time: '00:01' } as const;

export function prizeTitle(prize: RechargePrizeItem): string {
  const title = prize.prizeName || prize.name || '充值券';
  return prize.shortName && !title.includes(prize.shortName)
    ? `${prize.shortName} ${title}`
    : title;
}

export function currentWednesdayDate(serverTime?: string): string {
  const date = new Date(Date.parse(serverTime || new Date().toISOString()) + 8 * 3600 * 1000);
  date.setUTCDate(date.getUTCDate() + ((3 - date.getUTCDay() + 7) % 7));
  return date.toISOString().slice(0, 10);
}

export function checkinDay(serverTime?: string): string {
  return new Date(serverTime || Date.now()).toLocaleDateString('sv-SE', {
    timeZone: 'Asia/Shanghai',
  });
}

export function isWednesdayOpen(serverTime?: string): boolean {
  const shanghaiClock = new Date(
    Date.parse(serverTime || new Date().toISOString()) + 8 * 3600 * 1000,
  );
  return shanghaiClock.getUTCDay() === 3 && shanghaiClock.getUTCHours() >= 8;
}

export function canSubmitCheckin(record: RechargeCheckinRecord | undefined, day: string): boolean {
  const progress = record?.progress;
  if (record?.pending) return false;
  if (progress?.month === day.slice(0, 7) && (progress.received || progress.action === 'closed')) {
    return false;
  }
  return progress?.date !== day || !['done', 'manual', 'closed'].includes(progress.action ?? '');
}

export function getInitialRechargeTab(): RechargeTabKey {
  const param = new URLSearchParams(window.location.search).get('tab');
  if (param === 'tasks' || param === 'checkin') return param;
  return 'activity';
}

export function getWeeklyClaimAccountIds(params: {
  scopedLogins: AccountPublic[];
  accounts: RechargeAccountSnapshot[];
  jobs: Record<string, RechargeJobSnapshot>;
  busyLogins: Set<string>;
  signBusy: Set<string>;
  activeCheckinIds: string[];
}): string[] {
  const { scopedLogins, accounts, jobs, busyLogins, signBusy, activeCheckinIds } = params;
  return scopedLogins.flatMap((login) => {
    const acc = accounts.find((a) => a.login_id === login.id);
    const job = acc ? jobs[acc.id] : undefined;
    if (
      login.status === 'active'
      && acc
      && !busyLogins.has(login.id)
      && !signBusy.has(login.id)
      && !activeCheckinIds.includes(login.id)
      && !ACTIVE_JOB_STATES.has(job?.state ?? '')
    ) {
      return [acc.id];
    }
    return [];
  });
}

export function buildTaskRows(params: {
  accounts: RechargeAccountSnapshot[];
  logins: AccountPublic[];
  jobs: Record<string, RechargeJobSnapshot>;
  selectedLogin: string;
  wedWeek: string;
}): TaskTableRow[] {
  const { accounts, logins, jobs, selectedLogin, wedWeek } = params;
  const loginById = new Map(logins.map((l) => [l.id, l]));
  const rows: TaskTableRow[] = [];
  for (const acc of accounts) {
    const login = loginById.get(acc.login_id);
    const job = jobs[acc.id];
    if (!login || !job) continue;
    if (selectedLogin && login.id !== selectedLogin) continue;
    const isSkipped = job.skip_week === wedWeek;
    const isActive = ACTIVE_JOB_STATES.has(job.state);
    const isStoppable = (job.enabled || isActive) && !isSkipped;
    let group: TaskTableRow['group'] = 'waiting';
    if (login.status !== 'active' || job.state === 'failed' || job.state === 'missed') {
      group = 'attention';
    } else if (isActive) {
      group = 'running';
    } else if (isSkipped || job.state === 'success' || job.state === 'cancelled') {
      group = 'ended';
    }
    const rawLabel = isSkipped ? '本周已停止' : JOB_LABELS[job.state] || job.state;
    const statusLabel =
      rawLabel === '已预约' && !acc.activity?.server_time ? '等待 07:55 准备' : rawLabel;
    rows.push({
      id: acc.id,
      account: acc,
      login,
      job,
      skipped: isSkipped,
      stoppable: isStoppable,
      group,
      statusLabel,
    });
  }
  return rows;
}

export function filterTaskRows(rows: TaskTableRow[], filter: string, search: string): TaskTableRow[] {
  const needle = search.trim().toLocaleLowerCase();
  return rows.filter(
    (r) =>
      (filter === 'all' || r.group === filter)
      && (!needle
        || `${r.login.name} ${r.login.phone_masked} ${r.job.message || ''}`
          .toLocaleLowerCase()
          .includes(needle)),
  );
}

export function updateIdSet(prev: Set<string>, ids: string[], add: boolean): Set<string> {
  const next = new Set(prev);
  for (const id of ids) {
    if (add) next.add(id);
    else next.delete(id);
  }
  return next;
}

export function formatWeeklyClaimSummary(
  startedCount: number,
  skipped: Array<{ account_id: string; message: string }>,
  accounts: RechargeAccountSnapshot[],
): string {
  const msgs = [
    startedCount ? `已启动 ${startedCount} 个账号的抢券任务` : '本场暂无可启动的抢券任务',
    ...skipped.map((item) => {
      const acc = accounts.find((a) => a.id === item.account_id);
      return `${acc?.name || '账号'} ${item.message}`;
    }),
  ];
  return msgs.join('；');
}

export function formatCheckinSummary(
  results: Array<{ today_signed?: boolean; received?: boolean; message?: string }>,
): string {
  const confirmed = results.filter((r) => r.today_signed || r.received).length;
  return results.length === 1 && results[0]?.message
    ? results[0].message
    : `已核对 ${results.length} 个账号，${confirmed} 个已签到或领取本月奖励。`;
}

