import {
  CopyOutlined,
  GiftOutlined,
  HistoryOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  SearchOutlined,
  SettingOutlined,
  StopOutlined,
} from '@ant-design/icons';
import {
  Alert,
  Button,
  Card,
  Drawer,
  Empty,
  Flex,
  Input,
  Modal,
  Progress,
  Segmented,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
  Typography,
} from 'antd';
import type { TableColumnsType } from 'antd';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  attachRechargeLogin,
  cancelRechargeSchedules,
  ensureRechargeCsrf,
  fetchRechargeAccounts,
  fetchRechargeInvite,
  fetchRechargePrizes,
  refreshRechargeAccount,
  runRechargeCheckin,
  runRechargeNow,
  saveRechargeCheckinSettings,
} from '../../api/recharge';
import type {
  RechargeAccountSnapshot,
  RechargeCheckinRecord,
  RechargeJobSnapshot,
  RechargePrizeItem,
  RechargeWorkspaceData,
} from '../../api/recharge';
import type { AccountPublic } from '../../api/types';
import { AccountRail } from '../../components/AccountRail';
import { copyToClipboard } from '../../core/http';
import { WORKSPACE_EVENTS, openAccountManager, subscribeWindowEvents } from '../../core/events';
import { useRefreshQueue } from '../../shell/hooks/useRefreshQueue';
import { useVisibilityPoll } from '../../shell/hooks/useVisibilityPoll';
import { WorkspaceShell } from '../../shell/WorkspaceShell';

const { Text, Title } = Typography;

const ACTIVE_JOB_STATES = new Set(['preparing', 'waiting_start', 'running', 'submitting', 'stopping']);
const JOB_LABELS: Record<string, string> = {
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
const PRIZE_LABELS: Record<string, string> = {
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

function formatBeijingTime(value?: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(date);
}

function prizeTitle(prize: RechargePrizeItem): string {
  const title = prize.prizeName || prize.name || '充值券';
  return prize.shortName && !title.includes(prize.shortName)
    ? `${prize.shortName} ${title}`
    : title;
}

function currentWednesdayDate(serverTime?: string): string {
  const date = new Date(Date.parse(serverTime || new Date().toISOString()) + 8 * 3600 * 1000);
  date.setUTCDate(date.getUTCDate() + ((3 - date.getUTCDay() + 7) % 7));
  return date.toISOString().slice(0, 10);
}

function checkinDay(serverTime?: string): string {
  return new Date(serverTime || Date.now()).toLocaleDateString('sv-SE', {
    timeZone: 'Asia/Shanghai',
  });
}

function canSubmitCheckin(record: RechargeCheckinRecord | undefined, day: string): boolean {
  const progress = record?.progress;
  if (record?.pending) return false;
  if (progress?.month === day.slice(0, 7) && (progress.received || progress.action === 'closed')) {
    return false;
  }
  return progress?.date !== day || !['done', 'manual', 'closed'].includes(progress.action ?? '');
}

function initialTab(): 'activity' | 'checkin' | 'tasks' {
  const param = new URLSearchParams(window.location.search).get('tab');
  if (param === 'tasks' || param === 'checkin') return param;
  return 'activity';
}

export function RechargePage() {
  const [data, setData] = useState<RechargeWorkspaceData | null>(null);
  const [selectedLogin, setSelectedLogin] = useState('');
  const [activeTab, setActiveTab] = useState<'activity' | 'checkin' | 'tasks'>(initialTab);
  const [taskFilter, setTaskFilter] = useState('all');
  const [taskSearch, setTaskSearch] = useState('');
  const [selectedTaskIds, setSelectedTaskIds] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [mutation, setMutation] = useState(false);
  const [busyLogins, setBusyLogins] = useState<Set<string>>(() => new Set());
  const [signBusy, setSignBusy] = useState<Set<string>>(() => new Set());
  const [feedback, setFeedback] = useState<{ type: 'info' | 'success' | 'error'; text: string } | null>(
    null,
  );

  // Drawers & Modals
  const [prizesDrawer, setPrizesDrawer] = useState<{
    login: AccountPublic;
    loading: boolean;
    items: RechargePrizeItem[];
    error: string;
  } | null>(null);
  const [detailJobId, setDetailJobId] = useState<string | null>(null);
  const [stopIds, setStopIds] = useState<string[] | null>(null);
  const [stopError, setStopError] = useState('');

  // Checkin settings & invite modal
  const [checkinSettingsOpen, setCheckinSettingsOpen] = useState(false);
  const [checkinEnabled, setCheckinEnabled] = useState(true);
  const [checkinTime, setCheckinTime] = useState('00:01');
  const [checkinConfigError, setCheckinConfigError] = useState('');

  const [inviteModal, setInviteModal] = useState<{
    account: AccountPublic;
    loading: boolean;
    url: string;
    command: string;
    commandError: string;
    message: string;
    copyStatus: string;
  } | null>(null);

  const deepLinkHandledRef = useRef(false);
  const dataRef = useRef(data);
  dataRef.current = data;
  const prizesSeqRef = useRef(0);
  const inviteSeqRef = useRef(0);
  const mutationRef = useRef(false);
  const mountedRef = useRef(true);
  const prevSelectedLoginRef = useRef(selectedLogin);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      prizesSeqRef.current += 1;
      inviteSeqRef.current += 1;
    };
  }, []);

  useEffect(() => {
    if (prevSelectedLoginRef.current === selectedLogin) return;
    prevSelectedLoginRef.current = selectedLogin;
    prizesSeqRef.current += 1;
    inviteSeqRef.current += 1;
    setPrizesDrawer(null);
    setInviteModal(null);
  }, [selectedLogin]);

  const closePrizesDrawer = () => {
    prizesSeqRef.current += 1;
    setPrizesDrawer(null);
  };

  const closeInviteModal = () => {
    inviteSeqRef.current += 1;
    setInviteModal(null);
  };

  const refresh = useRefreshQueue(async () => {
    try {
      const next = await fetchRechargeAccounts();
      if (!mountedRef.current) return;
      setData(next);
      dataRef.current = next;
      setSelectedLogin((prev) =>
        prev && !next.logins.some((l) => l.id === prev) ? '' : prev,
      );
      if (!deepLinkHandledRef.current) {
        deepLinkHandledRef.current = true;
        const params = new URLSearchParams(window.location.search);
        const deepId = params.get('detail') || params.get('edit');
        if (deepId && next.jobs[deepId]) {
          setDetailJobId(deepId);
        }
      }
    } catch (error) {
      if (!mountedRef.current) return;
      setFeedback({
        type: 'error',
        text: error instanceof Error ? error.message : '周三充值日状态读取失败。',
      });
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  });

  useEffect(() => {
    void ensureRechargeCsrf();
    void refresh();
    return subscribeWindowEvents([WORKSPACE_EVENTS.accountsChanged, 'focus'], () => {
      void refresh();
    });
  }, [refresh]);

  useVisibilityPoll(() => {
    if (!mutationRef.current) void refresh();
  }, 4000);

  const handleTabChange = (nextKey: string) => {
    const next = nextKey as 'activity' | 'checkin' | 'tasks';
    setActiveTab(next);
    const url = new URL(window.location.href);
    if (next === 'activity') url.searchParams.delete('tab');
    else url.searchParams.set('tab', next);
    window.history.replaceState(null, '', url);
    // F-09: Switching to 连续打卡 displays cached local progress first without auto-spamming upstream
  };

  const logins = data?.logins ?? [];
  const accounts = data?.accounts ?? [];
  const jobs = data?.jobs ?? {};
  const wedWeek = currentWednesdayDate(data?.server_time);
  const todayStr = checkinDay(data?.server_time);

  const linkedAccount = useCallback(
    (loginId: string): RechargeAccountSnapshot | undefined =>
      accounts.find((a) => a.login_id === loginId),
    [accounts],
  );

  const scopedLogins = useMemo(
    () => logins.filter((l) => !selectedLogin || l.id === selectedLogin),
    [logins, selectedLogin],
  );

  const weeklyClaimAccountIds = useMemo(
    () =>
      scopedLogins.flatMap((login) => {
        const acc = linkedAccount(login.id);
        const job = acc ? jobs[acc.id] : undefined;
        if (
          login.status === 'active'
          && acc
          && !busyLogins.has(login.id)
          && !signBusy.has(login.id)
          && !(data?.checkin?.active ?? []).includes(login.id)
          && !ACTIVE_JOB_STATES.has(job?.state ?? '')
        ) {
          return [acc.id];
        }
        return [];
      }),
    [scopedLogins, linkedAccount, jobs, busyLogins, signBusy, data],
  );

  const shanghaiClock = new Date(Date.parse(data?.server_time || new Date().toISOString()) + 8 * 3600 * 1000);
  const wednesdayOpen = shanghaiClock.getUTCDay() === 3 && shanghaiClock.getUTCHours() >= 8;

  const handleQueryAccount = async (login: AccountPublic, withStatus: boolean, openDrawer: boolean) => {
    if (busyLogins.has(login.id)) return;
    const seq = openDrawer ? ++prizesSeqRef.current : 0;
    const targetLoginId = login.id;
    setBusyLogins((prev) => new Set(prev).add(login.id));
    if (openDrawer) {
      setPrizesDrawer({ login, loading: true, items: [], error: '' });
    }
    try {
      let acc = linkedAccount(login.id);
      let accId = acc?.id;
      if (!acc?.authenticated) {
        const attached = await attachRechargeLogin({
          login_id: login.id,
          ...(accId ? { account_id: accId } : {}),
        });
        accId = attached.account_id;
      }
      if (withStatus && accId) {
        await refreshRechargeAccount(accId);
      }
      if (accId) {
        const res = await fetchRechargePrizes(accId);
        if (openDrawer && mountedRef.current && seq === prizesSeqRef.current) {
          setPrizesDrawer((prev) =>
            prev && prev.login.id === targetLoginId
              ? { login, loading: false, items: res.prizes, error: '' }
              : prev,
          );
        }
      } else if (openDrawer && mountedRef.current && seq === prizesSeqRef.current) {
        setPrizesDrawer((prev) =>
          prev && prev.login.id === targetLoginId ? { ...prev, loading: false } : prev,
        );
      }
      if (!mountedRef.current) return;
      if (!openDrawer || seq === prizesSeqRef.current) {
        setFeedback(null);
      }
      await refresh();
    } catch (error) {
      if (!mountedRef.current) return;
      const msg = error instanceof Error ? error.message : '查询失败。';
      if (openDrawer && seq === prizesSeqRef.current) {
        setPrizesDrawer((prev) =>
          prev && prev.login.id === targetLoginId
            ? { login, loading: false, items: [], error: msg }
            : prev,
        );
      }
      if (!openDrawer || seq === prizesSeqRef.current) {
        setFeedback({ type: 'error', text: msg });
      }
    } finally {
      if (mountedRef.current) {
        setBusyLogins((prev) => {
          const next = new Set(prev);
          next.delete(login.id);
          return next;
        });
      }
    }
  };

  const handleRunWeeklyClaims = async () => {
    if (mutationRef.current || weeklyClaimAccountIds.length === 0) return;
    mutationRef.current = true;
    setMutation(true);
    try {
      const res = await runRechargeNow(weeklyClaimAccountIds);
      if (!mountedRef.current) return;
      const msgs = [
        res.started.length
          ? `已启动 ${res.started.length} 个账号的抢券任务`
          : '本场暂无可启动的抢券任务',
      ];
      for (const skipped of res.skipped) {
        const acc = accounts.find((a) => a.id === skipped.account_id);
        msgs.push(`${acc?.name || '账号'} ${skipped.message}`);
      }
      await refresh();
      if (!mountedRef.current) return;
      setFeedback({ type: 'success', text: msgs.join('；') });
    } catch (error) {
      if (!mountedRef.current) return;
      setFeedback({
        type: 'error',
        text: error instanceof Error ? error.message : '手动抢券启动失败。',
      });
    } finally {
      mutationRef.current = false;
      if (mountedRef.current) setMutation(false);
    }
  };

  const handleRunCheckins = async (targets: AccountPublic[], submit: boolean) => {
    const activeIds = new Set([...signBusy, ...(data?.checkin?.active ?? [])]);
    const valid = targets.filter(
      (login) =>
        login.status === 'active'
        && !activeIds.has(login.id)
        && (!submit || canSubmitCheckin(data?.checkin?.records?.[login.id], todayStr)),
    );
    if (valid.length === 0) return;
    setSignBusy((prev) => {
      const next = new Set(prev);
      for (const l of valid) next.add(l.id);
      return next;
    });
    const queue = [...valid];
    const results: Array<{ today_signed?: boolean; received?: boolean; message?: string }> = [];
    const failures: string[] = [];
    try {
      await Promise.all(
        Array.from({ length: Math.min(3, queue.length) }, async () => {
          while (queue.length > 0) {
            const login = queue.shift();
            if (!login) continue;
            try {
              results.push(await runRechargeCheckin(login.id, submit));
            } catch (error) {
              failures.push(
                `${login.name || login.phone_masked} ${error instanceof Error ? error.message : '失败'}`,
              );
            }
          }
        }),
      );
    } finally {
      await refresh();
      setSignBusy((prev) => {
        const next = new Set(prev);
        for (const l of valid) next.delete(l.id);
        return next;
      });
    }
    if (failures.length > 0) {
      setFeedback({ type: 'error', text: failures.join('；') });
      return;
    }
    if (submit) {
      const confirmed = results.filter((r) => r.today_signed || r.received).length;
      setFeedback({
        type: 'success',
        text:
          results.length === 1 && results[0]?.message
            ? results[0].message
            : `已核对 ${results.length} 个账号，${confirmed} 个已签到或领取本月奖励。`,
      });
    }
  };

  const handleOpenInvite = async (login: AccountPublic) => {
    const seq = ++inviteSeqRef.current;
    const targetLoginId = login.id;
    setInviteModal({
      account: login,
      loading: true,
      url: '',
      command: '',
      commandError: '',
      message: '正在获取官方邀请链接和口令…',
      copyStatus: '',
    });
    try {
      const res = await fetchRechargeInvite(login.id);
      if (!mountedRef.current || seq !== inviteSeqRef.current) return;
      setInviteModal((prev) =>
        prev && prev.account.id === targetLoginId
          ? {
              ...prev,
              loading: false,
              url: res.invite_url,
              command: res.invite_command || '',
              commandError: res.invite_command ? '' : res.invite_command_error || '官方暂未返回邀请口令。',
              message: '请分享给本月未登录中国移动 APP 的好友。对方助力后，点「查询进度」确认。',
            }
          : prev,
      );
    } catch (error) {
      if (!mountedRef.current || seq !== inviteSeqRef.current) return;
      setInviteModal((prev) =>
        prev && prev.account.id === targetLoginId
          ? {
              ...prev,
              loading: false,
              message: error instanceof Error ? error.message : '获取邀请链接失败。',
            }
          : prev,
      );
    }
  };

  const handleConfirmStop = async () => {
    if (!stopIds || mutationRef.current) return;
    mutationRef.current = true;
    setMutation(true);
    setStopError('');
    try {
      await cancelRechargeSchedules(stopIds);
      if (!mountedRef.current) return;
      setStopIds(null);
      setSelectedTaskIds([]);
      setFeedback({ type: 'success', text: '已停止本周的后续请求，下周三会自动恢复。' });
      await refresh();
    } catch (error) {
      if (!mountedRef.current) return;
      setStopError(error instanceof Error ? error.message : '停止失败。');
    } finally {
      mutationRef.current = false;
      if (mountedRef.current) setMutation(false);
    }
  };

  const handleSaveCheckinSettings = async () => {
    if (mutationRef.current) return;
    mutationRef.current = true;
    setMutation(true);
    setCheckinConfigError('');
    try {
      await saveRechargeCheckinSettings({ enabled: checkinEnabled, time: checkinTime });
      if (!mountedRef.current) return;
      setCheckinSettingsOpen(false);
      await refresh();
    } catch (error) {
      if (!mountedRef.current) return;
      setCheckinConfigError(error instanceof Error ? error.message : '保存失败。');
    } finally {
      mutationRef.current = false;
      if (mountedRef.current) setMutation(false);
    }
  };

  interface TaskTableRow {
    id: string;
    account: RechargeAccountSnapshot;
    login: AccountPublic;
    job: RechargeJobSnapshot;
    skipped: boolean;
    stoppable: boolean;
    group: 'running' | 'waiting' | 'ended' | 'attention';
    statusLabel: string;
  }

  const taskRows: TaskTableRow[] = useMemo(() => {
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
      const rawLabel = isSkipped
        ? '本周已停止'
        : JOB_LABELS[job.state] || job.state;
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
    const needle = taskSearch.trim().toLocaleLowerCase();
    return rows.filter(
      (r) =>
        (taskFilter === 'all' || r.group === taskFilter)
        && (!needle
          || `${r.login.name} ${r.login.phone_masked} ${r.job.message || ''}`
            .toLocaleLowerCase()
            .includes(needle)),
    );
  }, [accounts, logins, jobs, selectedLogin, wedWeek, taskFilter, taskSearch]);

  const activityColumns: TableColumnsType<AccountPublic> = [
    {
      title: '账号',
      key: 'account',
      width: 170,
      render: (_, login) => (
        <Flex vertical gap={2}>
          <Text strong>{login.name || login.phone_masked}</Text>
          <Text type="secondary" className="tabular-nums" style={{ fontSize: 12 }}>
            {login.phone_masked}
          </Text>
        </Flex>
      ),
    },
    {
      title: '活动状态',
      key: 'status',
      width: 165,
      render: (_, login) => {
        const acc = linkedAccount(login.id);
        const job = acc ? jobs[acc.id] : undefined;
        const act = acc?.activity;
        const active = ACTIVE_JOB_STATES.has(job?.state ?? '');
        let tag: React.ReactNode;
        if (login.status !== 'active') tag = <Tag color="warning" variant="filled">需要重新登录</Tag>;
        else if (active && job) tag = <Tag color="processing" variant="filled">{JOB_LABELS[job.state] || job.state}</Tag>;
        else if (job?.state === 'failed' && job.failure_code === 'DEVICE_AUTH_FAILED') {
          tag = <Tag color="warning" variant="filled">设备认证未完成</Tag>;
        } else if (act?.state_label) {
          tag = <Tag color={act.prize ? 'success' : 'processing'} variant="filled">{act.state_label}</Tag>;
        } else {
          tag = <Tag color="processing" variant="filled">待周三准备</Tag>;
        }
        return (
          <Flex vertical gap={2}>
            <div>{tag}</div>
            {act?.server_time && (
              <Text type="secondary" style={{ fontSize: 11 }} className="tabular-nums">
                最近查询 {formatBeijingTime(act.server_time)}
              </Text>
            )}
          </Flex>
        );
      },
    },
    {
      title: '周三自动安排',
      key: 'plan',
      width: 175,
      render: (_, login) => {
        const acc = linkedAccount(login.id);
        const job = acc ? jobs[acc.id] : undefined;
        const isSkipped = job?.skip_week === wedWeek;
        return (
          <Flex vertical gap={2}>
            <div>
              {login.status === 'active' ? (
                <Tag color={isSkipped ? 'default' : 'success'} variant="filled">
                  {isSkipped ? '本周已停止' : '自动参与'}
                </Tag>
              ) : (
                <Tag color="warning" variant="filled">登录恢复后自动纳入</Tag>
              )}
            </div>
            <Text type="secondary" style={{ fontSize: 11 }} className="tabular-nums">
              {job?.next_run_at ? formatBeijingTime(job.next_run_at) : '周三 07:55 准备 → 08:00 领取'}
            </Text>
          </Flex>
        );
      },
    },
    {
      title: '最近结果',
      key: 'result',
      render: (_, login) => {
        const acc = linkedAccount(login.id);
        const job = acc ? jobs[acc.id] : undefined;
        const prizes = job?.result?.prizes ?? [];
        if (prizes.length > 0) {
          return (
            <Space wrap size={4}>
              {prizes.map((p, idx) => (
                <Tag key={idx} color="success" variant="filled">
                  {prizeTitle(p)}
                </Tag>
              ))}
            </Space>
          );
        }
        const msg =
          job?.message
          || acc?.error
          || (login.status === 'active' ? '等待程序执行。' : '请在账号管理恢复登录。');
        return (
          <Text type="secondary" style={{ fontSize: 12 }}>
            {msg === 'success' ? '领取成功' : msg}
          </Text>
        );
      },
    },
    {
      title: '操作',
      key: 'actions',
      width: 230,
      render: (_, login) => {
        const acc = linkedAccount(login.id);
        const job = acc ? jobs[acc.id] : undefined;
        const active = ACTIVE_JOB_STATES.has(job?.state ?? '');
        const isBusy = busyLogins.has(login.id);
        return (
          <Space size={4} wrap>
            {login.status === 'active' ? (
              <>
                <Button
                  size="small"
                  loading={isBusy}
                  disabled={active}
                  onClick={() => void handleQueryAccount(login, true, false)}
                >
                  查询资格
                </Button>
                <Button
                  size="small"
                  icon={<GiftOutlined />}
                  disabled={isBusy || active}
                  onClick={() => void handleQueryAccount(login, false, true)}
                >
                  奖品
                </Button>
              </>
            ) : (
              <Button
                size="small"
                type="primary"
                onClick={() => openAccountManager({ reloginId: login.id })}
              >
                重新登录
              </Button>
            )}
            {acc && job && (
              <Button
                size="small"
                icon={<HistoryOutlined />}
                onClick={() => setDetailJobId(acc.id)}
              >
                记录
              </Button>
            )}
          </Space>
        );
      },
    },
  ];

  const checkinColumns: TableColumnsType<AccountPublic> = [
    {
      title: '账号',
      key: 'account',
      width: 165,
      render: (_, login) => (
        <Flex vertical gap={2}>
          <Text strong>{login.name || login.phone_masked}</Text>
          <Text type="secondary" className="tabular-nums" style={{ fontSize: 12 }}>
            {login.phone_masked}
          </Text>
        </Flex>
      ),
    },
    {
      title: '连续进度',
      key: 'streak',
      width: 195,
      render: (_, login) => {
        const rec = data?.checkin?.records?.[login.id];
        const p = rec?.progress;
        const current = p?.date === todayStr;
        const sameMonth = p?.month === todayStr.slice(0, 7);
        const working = signBusy.has(login.id) || (data?.checkin?.active ?? []).includes(login.id);
        const streak = sameMonth ? p?.streak ?? 0 : 0;
        const failedToday = rec?.state === 'failed' && rec.attempt_date === todayStr;
        return (
          <Flex vertical gap={4}>
            <Space size={6}>
              <Tag
                color={
                  failedToday
                    ? 'warning'
                    : p?.today_signed && current
                      ? 'success'
                      : 'processing'
                }
                variant="filled"
              >
                {working ? '处理中' : current ? p?.status : '今日待查询'}
              </Tag>
              <Text className="tabular-nums" style={{ fontSize: 12 }}>
                {streak} / 7 天
              </Text>
            </Space>
            <Flex
              gap={3}
              role="img"
              aria-label={`连续打卡 ${streak} / 7 天`}
              style={{ width: '100%' }}
            >
              {[1, 2, 3, 4, 5, 6, 7].map((day) => (
                <span
                  key={day}
                  style={{
                    flex: 1,
                    height: 6,
                    borderRadius: 3,
                    background: day <= streak ? 'var(--ws-blue)' : 'var(--ws-line)',
                  }}
                />
              ))}
            </Flex>
          </Flex>
        );
      },
    },
    {
      title: '当日任务 / 奖励',
      key: 'task',
      render: (_, login) => {
        const rec = data?.checkin?.records?.[login.id];
        const p = rec?.progress;
        const sameMonth = p?.month === todayStr.slice(0, 7);
        const prizeTag =
          sameMonth && p?.received
            ? <Tag color="success" variant="filled">本月已领取</Tag>
            : sameMonth && p?.action === 'claim'
              ? <Tag color="warning" variant="filled">待领取8折券</Tag>
              : sameMonth && p?.rd_status === 5
                ? <Tag variant="filled">本月已抢光</Tag>
                : <Tag variant="filled">待满7天</Tag>;
        return (
          <Flex vertical gap={4}>
            <Space size={6} wrap>
              <Text style={{ fontSize: 12 }}>{sameMonth ? p?.task || '—' : '待查询'}</Text>
              {prizeTag}
            </Space>
            {p?.broken && sameMonth && (
              <Text type="warning" style={{ fontSize: 11 }}>
                已断签，重新从第 1 天累计
              </Text>
            )}
            <Text type="secondary" style={{ fontSize: 12 }}>
              {rec?.state === 'failed' && rec.attempt_date === todayStr
                ? rec.message
                : p?.message || rec?.message || '今日尚未查询'}
            </Text>
          </Flex>
        );
      },
    },
    {
      title: '操作',
      key: 'actions',
      width: 215,
      render: (_, login) => {
        const rec = data?.checkin?.records?.[login.id];
        const p = rec?.progress;
        const current = p?.date === todayStr;
        const working = signBusy.has(login.id) || (data?.checkin?.active ?? []).includes(login.id);
        const submittable = canSubmitCheckin(rec, todayStr);
        return (
          <Space size={4} wrap>
            <Button
              size="small"
              loading={working}
              disabled={login.status !== 'active'}
              onClick={() => void handleRunCheckins([login], false)}
            >
              查询进度
            </Button>
            {submittable && (
              <Button
                size="small"
                type="primary"
                disabled={working || login.status !== 'active'}
                onClick={() => void handleRunCheckins([login], true)}
              >
                {current && p?.action === 'claim' ? '领取8折券' : '立即签到'}
              </Button>
            )}
            {current && p?.action === 'manual' && p.task_id === 'yqyh' && (
              <Button
                size="small"
                disabled={working || login.status !== 'active'}
                onClick={() => void handleOpenInvite(login)}
              >
                邀请链接
              </Button>
            )}
          </Space>
        );
      },
    },
  ];

  const taskColumns: TableColumnsType<TaskTableRow> = [
    {
      title: '账号',
      key: 'account',
      width: 160,
      render: (_, row) => (
        <Flex vertical gap={2}>
          <Text strong>{row.login.name || row.login.phone_masked}</Text>
          <Text type="secondary" className="tabular-nums" style={{ fontSize: 12 }}>
            {row.login.phone_masked}
          </Text>
        </Flex>
      ),
    },
    {
      title: '状态',
      key: 'status',
      width: 130,
      render: (_, row) => (
        <Tag
          color={
            row.group === 'attention'
              ? 'warning'
              : row.group === 'running'
                ? 'processing'
                : row.skipped
                  ? 'default'
                  : 'success'
          }
          variant="filled"
        >
          {row.statusLabel}
        </Tag>
      ),
    },
    {
      title: '下次执行',
      key: 'plan',
      width: 170,
      render: (_, row) => (
        <Flex vertical gap={2}>
          <Text className="tabular-nums" style={{ fontSize: 12 }}>
            {formatBeijingTime(row.job.next_run_at || row.job.run_at)}
          </Text>
          <Text type="secondary" style={{ fontSize: 11 }}>
            {row.skipped ? '下周自动恢复' : '每周三自动执行'}
          </Text>
        </Flex>
      ),
    },
    {
      title: '提交进度',
      key: 'progress',
      width: 165,
      render: (_, row) => {
        const subs = row.job.submissions ?? 0;
        const max = Math.max(1, row.job.max_attempts || 1);
        return (
          <Flex vertical gap={2}>
            <Text className="tabular-nums" style={{ fontSize: 12 }}>
              {subs} / {row.job.max_attempts} 次 · 检查 {row.job.attempts ?? 0} 轮
            </Text>
            <Progress percent={Math.min(100, Math.round((subs / max) * 100))} size="small" showInfo={false} />
          </Flex>
        );
      },
    },
    {
      title: '结果',
      key: 'result',
      render: (_, row) => (
        <Flex vertical gap={2}>
          <Text style={{ fontSize: 12 }}>{row.job.message || '等待周三自动执行'}</Text>
          <Text type="secondary" style={{ fontSize: 11 }} className="tabular-nums">
            更新 {formatBeijingTime(row.job.updated_at)}
          </Text>
        </Flex>
      ),
    },
    {
      title: '操作',
      key: 'actions',
      width: 165,
      render: (_, row) => (
        <Space size={4} wrap>
          <Button
            size="small"
            icon={<HistoryOutlined />}
            onClick={() => setDetailJobId(row.id)}
          >
            记录
          </Button>
          {row.stoppable && (
            <Button
              size="small"
              danger
              disabled={mutation}
              onClick={() => {
                setStopError('');
                setStopIds([row.id]);
              }}
            >
              停止本周
            </Button>
          )}
        </Space>
      ),
    },
  ];

  const railItems = useMemo(
    () =>
      logins.map((l) => ({
        id: l.id,
        name: l.name || l.phone_masked,
        phoneMasked: l.phone_masked,
        status: l.status,
      })),
    [logins],
  );

  const detailJob = detailJobId ? jobs[detailJobId] : null;
  const detailAccount = detailJobId ? accounts.find((a) => a.id === detailJobId) : null;
  const checkinSettings = data?.checkin?.settings ?? { enabled: true, time: '00:01' };

  return (
    <WorkspaceShell title="周三充值日">
      <Flex vertical gap={16}>
        <Flex align="center" justify="space-between" wrap gap={12}>
          <div>
            <Title level={4} style={{ margin: 0 }}>
              周三充值日
            </Title>
            <Text type="secondary">
              每周三北京时间 07:55 自动准备 APP 凭据和活动会话、08:00 开始领取；所有有效共享账号自动纳入。
            </Text>
          </div>
          <Space wrap>
            <Button
              icon={<ReloadOutlined />}
              loading={loading}
              onClick={() =>
                activeTab === 'checkin'
                  ? void handleRunCheckins(scopedLogins, false)
                  : void refresh()
              }
            >
              刷新
            </Button>
            {activeTab === 'activity' && (
              <Button
                type="primary"
                icon={<PlayCircleOutlined />}
                disabled={mutation || !wednesdayOpen || weeklyClaimAccountIds.length === 0}
                onClick={() => void handleRunWeeklyClaims()}
              >
                立即抢券
              </Button>
            )}
          </Space>
        </Flex>

        {data?.warning && <Alert type="warning" showIcon title={data.warning} />}
        {feedback && <Alert type={feedback.type} showIcon title={feedback.text} />}

        <div className="ws-account-layout">
          <AccountRail
            items={railItems}
            selectedId={selectedLogin}
            onSelect={setSelectedLogin}
            allowAll
            allLabel="全部账号"
            allCount={logins.filter((l) => l.status === 'active').length}
            emptyText="请先通过账号管理登录"
          />

          <Card size="small" style={{ minWidth: 0 }}>
            <Tabs
              activeKey={activeTab}
              onChange={handleTabChange}
              items={[
                {
                  key: 'activity',
                  label: '周三领券',
                  children: (
                    <Flex vertical gap={12}>
                      <Text type="secondary" style={{ fontSize: 12 }} className="tabular-nums">
                        {data?.server_time
                          ? `北京时间 · 最近同步 ${formatBeijingTime(data.server_time)}`
                          : '正在读取…'}
                      </Text>
                      <Table
                        rowKey="id"
                        size="small"
                        tableLayout="fixed"
                        loading={loading}
                        columns={activityColumns}
                        dataSource={scopedLogins}
                        pagination={false}
                        scroll={{ x: 860 }}
                        locale={{
                          emptyText: (
                            <Empty
                              image={Empty.PRESENTED_IMAGE_SIMPLE}
                              description="共享账号池为空，登录后会自动加入每周三领取。"
                            />
                          ),
                        }}
                      />
                    </Flex>
                  ),
                },
                {
                  key: 'checkin',
                  label: '连续打卡',
                  children: (
                    <Flex vertical gap={12}>
                      <Flex align="center" justify="space-between" wrap gap={8}>
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          {checkinSettings.enabled
                            ? `每日 ${checkinSettings.time} 起自动打卡 · 全部有效账号`
                            : '自动打卡已关闭'}
                        </Text>
                        <Space wrap>
                          <Button
                            size="small"
                            icon={<SettingOutlined />}
                            onClick={() => {
                              setCheckinEnabled(checkinSettings.enabled);
                              setCheckinTime(checkinSettings.time || '00:01');
                              setCheckinConfigError('');
                              setCheckinSettingsOpen(true);
                            }}
                          >
                            打卡设置
                          </Button>
                          <Button
                            size="small"
                            onClick={() => void handleRunCheckins(scopedLogins, false)}
                          >
                            查询范围进度
                          </Button>
                          <Button
                            size="small"
                            type="primary"
                            disabled={
                              signBusy.size > 0
                              || !scopedLogins.some(
                                (l) =>
                                  l.status === 'active'
                                  && canSubmitCheckin(data?.checkin?.records?.[l.id], todayStr),
                              )
                            }
                            onClick={() => void handleRunCheckins(scopedLogins, true)}
                          >
                            一键签到 / 领券
                          </Button>
                        </Space>
                      </Flex>

                      <Table
                        rowKey="id"
                        size="small"
                        tableLayout="fixed"
                        loading={loading}
                        columns={checkinColumns}
                        dataSource={scopedLogins}
                        pagination={false}
                        scroll={{ x: 780 }}
                        locale={{
                          emptyText: (
                            <Empty
                              image={Empty.PRESENTED_IMAGE_SIMPLE}
                              description="登录共享账号后自动加入每日连续打卡。"
                            />
                          ),
                        }}
                      />
                    </Flex>
                  ),
                },
                {
                  key: 'tasks',
                  label: `任务记录 (${taskRows.length})`,
                  children: (
                    <Flex vertical gap={12}>
                      <Flex align="center" justify="space-between" wrap gap={8}>
                        <Space wrap>
                          <Segmented
                            size="small"
                            value={taskFilter}
                            onChange={(v) => {
                              setTaskFilter(String(v));
                              setSelectedTaskIds([]);
                            }}
                            options={[
                              { value: 'all', label: '全部' },
                              { value: 'running', label: '进行中' },
                              { value: 'waiting', label: '待执行' },
                              { value: 'ended', label: '已结束' },
                              { value: 'attention', label: '需关注' },
                            ]}
                          />
                          <Input
                            size="small"
                            allowClear
                            prefix={<SearchOutlined />}
                            placeholder="搜索账号或结果"
                            style={{ width: 180 }}
                            value={taskSearch}
                            onChange={(event) => {
                              setTaskSearch(event.target.value);
                              setSelectedTaskIds([]);
                            }}
                          />
                        </Space>
                        <Button
                          size="small"
                          danger
                          icon={<StopOutlined />}
                          disabled={mutation || selectedTaskIds.length === 0}
                          onClick={() => {
                            setStopError('');
                            setStopIds(selectedTaskIds);
                          }}
                        >
                          停止本周所选 ({selectedTaskIds.length})
                        </Button>
                      </Flex>

                      <Table
                        rowKey="id"
                        size="small"
                        tableLayout="fixed"
                        loading={loading}
                        columns={taskColumns}
                        dataSource={taskRows}
                        pagination={false}
                        scroll={{ x: 900 }}
                        rowSelection={{
                          selectedRowKeys: selectedTaskIds,
                          onChange: (keys) => setSelectedTaskIds(keys.map(String)),
                          getCheckboxProps: (row) => ({ disabled: !row.stoppable || mutation }),
                        }}
                        locale={{
                          emptyText: (
                            <Empty
                              image={Empty.PRESENTED_IMAGE_SIMPLE}
                              description="暂无周三领取任务记录。"
                            />
                          ),
                        }}
                      />
                    </Flex>
                  ),
                },
              ]}
            />
          </Card>
        </div>
      </Flex>

      <Drawer
        open={prizesDrawer !== null}
        title={
          prizesDrawer
            ? `${prizesDrawer.login.name || prizesDrawer.login.phone_masked} · 官方奖品记录`
            : '官方奖品记录'
        }
        size={520}
        onClose={closePrizesDrawer}
        destroyOnHidden
      >
        {prizesDrawer?.error && (
          <Alert type="error" showIcon title={prizesDrawer.error} style={{ marginBottom: 12 }} />
        )}
        <Table
          rowKey="_rowKey"
          size="small"
          loading={prizesDrawer?.loading}
          pagination={false}
          dataSource={(prizesDrawer?.items ?? []).map((item, idx) => ({
            ...item,
            _rowKey: `${item.prizeName ?? item.name ?? ''}-${item.getTime ?? ''}-${idx}`,
          }))}
          columns={[
            {
              title: '奖品',
              key: 'name',
              render: (_, p) => (
                <Flex vertical gap={2}>
                  <Text strong>{prizeTitle(p)}</Text>
                  {p.subTitle && <Text type="secondary" style={{ fontSize: 11 }}>{p.subTitle}</Text>}
                </Flex>
              ),
            },
            { title: '时间', dataIndex: 'getTime', key: 'time', width: 150, render: (v) => v || '—' },
            {
              title: '状态',
              dataIndex: 'sendStatus',
              key: 'status',
              width: 90,
              render: (st) => (
                <Tag color={st === 'EXPIRED' ? 'default' : 'success'} variant="filled">
                  {PRIZE_LABELS[String(st ?? '')] || '已记录'}
                </Tag>
              ),
            },
          ]}
          locale={{
            emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无奖品记录。" />,
          }}
        />
      </Drawer>

      <Drawer
        open={detailJobId !== null}
        title={`${detailAccount?.name || '账号'} · 领取记录`}
        size={520}
        onClose={() => setDetailJobId(null)}
        destroyOnHidden
      >
        {detailJob ? (
          <Flex vertical gap={12}>
            <Alert
              type="info"
              showIcon
              title={`每周三 07:55 准备、08:00 领取 · 提交 ${detailJob.submissions ?? 0} / ${detailJob.max_attempts} 次 · 检查 ${detailJob.attempts ?? 0} 轮`}
            />
            {(detailJob.history ?? []).length === 0 ? (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={detailJob.message || '尚未开始执行。'}
              />
            ) : (
              [...(detailJob.history ?? [])].reverse().map((item, idx) => (
                <Card key={idx} size="small" title={formatBeijingTime(item.time)}>
                  <Text>{item.message}</Text>
                </Card>
              ))
            )}
          </Flex>
        ) : (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无任务记录。" />
        )}
      </Drawer>

      <Modal
        open={stopIds !== null}
        title="停止本周领取任务"
        okText="确认停止本周"
        cancelText="取消"
        okButtonProps={{ danger: true, loading: mutation }}
        onOk={() => void handleConfirmStop()}
        onCancel={() => {
          if (!mutationRef.current) setStopIds(null);
        }}
      >
        <Flex vertical gap={10}>
          <Text>
            确定停止所选 {stopIds?.length ?? 0} 个账号本周的自动领取任务？下周三会自动恢复参与。
          </Text>
          {stopError && <Alert type="error" showIcon title={stopError} />}
        </Flex>
      </Modal>

      <Modal
        open={checkinSettingsOpen}
        title="连续打卡自动设置"
        okText="保存设置"
        cancelText="取消"
        confirmLoading={mutation}
        onOk={() => void handleSaveCheckinSettings()}
        onCancel={() => {
          if (!mutationRef.current) setCheckinSettingsOpen(false);
        }}
      >
        <Flex vertical gap={12}>
          <Flex align="center" justify="space-between">
            <Text strong>开启每日自动连续打卡</Text>
            <Switch checked={checkinEnabled} onChange={setCheckinEnabled} />
          </Flex>
          <div>
            <Text style={{ display: 'block', marginBottom: 4 }}>每日开始时间（北京时间）</Text>
            <Input
              type="time"
              value={checkinTime}
              onChange={(event) => setCheckinTime(event.target.value)}
            />
          </div>
          {checkinConfigError && <Alert type="error" showIcon title={checkinConfigError} />}
        </Flex>
      </Modal>

      <Modal
        open={inviteModal !== null}
        title={`好友助力邀请 · ${inviteModal?.account.phone_masked ?? ''}`}
        footer={<Button onClick={closeInviteModal}>关闭</Button>}
        onCancel={closeInviteModal}
      >
        {inviteModal && (
          <Flex vertical gap={12}>
            <Alert type="info" showIcon title={inviteModal.message} />
            {!inviteModal.loading && inviteModal.url && (
              <>
                <div>
                  <Text strong style={{ display: 'block', marginBottom: 4 }}>
                    邀请链接
                  </Text>
                  <Space.Compact style={{ width: '100%' }}>
                    <Input readOnly value={inviteModal.url} />
                    <Button
                      icon={<CopyOutlined />}
                      onClick={() => {
                        const seq = inviteSeqRef.current;
                        const targetLoginId = inviteModal.account.id;
                        void copyToClipboard(inviteModal.url).then((ok) => {
                          if (!mountedRef.current || seq !== inviteSeqRef.current) return;
                          setInviteModal((prev) =>
                            prev && prev.account.id === targetLoginId
                              ? { ...prev, copyStatus: ok ? '邀请链接已复制。' : '请手动复制链接。' }
                              : prev,
                          );
                        });
                      }}
                    >
                      复制
                    </Button>
                  </Space.Compact>
                </div>
                <div>
                  <Text strong style={{ display: 'block', marginBottom: 4 }}>
                    邀请口令
                  </Text>
                  {inviteModal.command ? (
                    <Space.Compact style={{ width: '100%' }}>
                      <Input readOnly value={inviteModal.command} />
                      <Button
                        icon={<CopyOutlined />}
                        onClick={() => {
                          const seq = inviteSeqRef.current;
                          const targetLoginId = inviteModal.account.id;
                          void copyToClipboard(inviteModal.command).then((ok) => {
                            if (!mountedRef.current || seq !== inviteSeqRef.current) return;
                            setInviteModal((prev) =>
                              prev && prev.account.id === targetLoginId
                                ? { ...prev, copyStatus: ok ? '邀请口令已复制。' : '请手动复制口令。' }
                                : prev,
                            );
                          });
                        }}
                      >
                        复制
                      </Button>
                    </Space.Compact>
                  ) : (
                    <Text type="secondary">{inviteModal.commandError}</Text>
                  )}
                </div>
                {inviteModal.copyStatus && <Text type="success">{inviteModal.copyStatus}</Text>}
              </>
            )}
          </Flex>
        )}
      </Modal>
    </WorkspaceShell>
  );
}
