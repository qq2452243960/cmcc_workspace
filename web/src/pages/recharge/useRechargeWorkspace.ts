import { useEffect, useMemo, useRef, useState } from 'react';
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
import type { RechargeWorkspaceData } from '../../api/recharge';
import type { AccountPublic } from '../../api/types';
import { WORKSPACE_EVENTS, subscribeWindowEvents } from '../../core/events';
import { copyToClipboard } from '../../core/http';
import { useRefreshQueue } from '../../shell/hooks/useRefreshQueue';
import { useVisibilityPoll } from '../../shell/hooks/useVisibilityPoll';
import {
  canSubmitCheckin,
  checkinDay,
  formatCheckinSummary,
  formatWeeklyClaimSummary,
  getInitialRechargeTab,
  getWeeklyClaimAccountIds,
  updateIdSet,
} from './rechargeModel';
import type {
  InviteModalState,
  PrizesDrawerState,
  RechargeFeedback,
  RechargeTabKey,
} from './rechargeModel';

export function useRechargeWorkspace() {
  const [data, setData] = useState<RechargeWorkspaceData | null>(null);
  const [selectedLogin, setSelectedLogin] = useState('');
  const [activeTab, setActiveTab] = useState<RechargeTabKey>(getInitialRechargeTab);
  const [loading, setLoading] = useState(true);
  const [mutation, setMutation] = useState(false);
  const [busyLogins, setBusyLogins] = useState<Set<string>>(() => new Set());
  const [signBusy, setSignBusy] = useState<Set<string>>(() => new Set());
  const [feedback, setFeedback] = useState<RechargeFeedback | null>(null);
  const [prizesDrawer, setPrizesDrawer] = useState<PrizesDrawerState | null>(null);
  const [detailJobId, setDetailJobId] = useState<string | null>(null);
  const [stopIds, setStopIds] = useState<string[] | null>(null);
  const [stopError, setStopError] = useState('');
  const [checkinSettingsOpen, setCheckinSettingsOpen] = useState(false);
  const [checkinConfigError, setCheckinConfigError] = useState('');
  const [inviteModal, setInviteModal] = useState<InviteModalState | null>(null);
  const [taskSelectionResetKey, setTaskSelectionResetKey] = useState(0);

  // R-M06: All async race-condition guards stay centralized in this hook.
  const deepLinkHandledRef = useRef(false);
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

  const updatePrizesIfCurrent = (
    seq: number,
    targetLoginId: string,
    patch: Partial<PrizesDrawerState>,
  ) => {
    if (!mountedRef.current || seq !== prizesSeqRef.current) return;
    setPrizesDrawer((prev) =>
      prev && prev.login.id === targetLoginId ? { ...prev, ...patch } : prev,
    );
  };

  const updateInviteIfCurrent = (
    seq: number,
    targetLoginId: string,
    patch: Partial<InviteModalState>,
  ) => {
    if (!mountedRef.current || seq !== inviteSeqRef.current) return;
    setInviteModal((prev) =>
      prev && prev.account.id === targetLoginId ? { ...prev, ...patch } : prev,
    );
  };

  const runMutation = async (
    work: () => Promise<void>,
    onError: (msg: string) => void,
    fallbackError: string,
  ) => {
    if (mutationRef.current) return;
    mutationRef.current = true;
    setMutation(true);
    try {
      await work();
    } catch (error) {
      if (mountedRef.current) onError(error instanceof Error ? error.message : fallbackError);
    } finally {
      mutationRef.current = false;
      if (mountedRef.current) setMutation(false);
    }
  };

  const refresh = useRefreshQueue(async () => {
    try {
      const next = await fetchRechargeAccounts();
      if (!mountedRef.current) return;
      setData(next);
      setSelectedLogin((prev) => (prev && !next.logins.some((l) => l.id === prev) ? '' : prev));
      if (!deepLinkHandledRef.current) {
        deepLinkHandledRef.current = true;
        const params = new URLSearchParams(window.location.search);
        const deepId = params.get('detail') || params.get('edit');
        if (deepId && next.jobs[deepId]) setDetailJobId(deepId);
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
    const next = nextKey as RechargeTabKey;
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
  const todayStr = checkinDay(data?.server_time);

  const scopedLogins = useMemo(
    () => logins.filter((l) => !selectedLogin || l.id === selectedLogin),
    [logins, selectedLogin],
  );

  const weeklyClaimAccountIds = useMemo(
    () =>
      getWeeklyClaimAccountIds({
        scopedLogins,
        accounts,
        jobs,
        busyLogins,
        signBusy,
        activeCheckinIds: data?.checkin?.active ?? [],
      }),
    [scopedLogins, accounts, jobs, busyLogins, signBusy, data],
  );

  const handleQueryAccount = async (
    login: AccountPublic,
    withStatus: boolean,
    openDrawer: boolean,
  ) => {
    if (busyLogins.has(login.id)) return;
    const seq = openDrawer ? ++prizesSeqRef.current : 0;
    const targetLoginId = login.id;
    setBusyLogins((prev) => updateIdSet(prev, [login.id], true));
    if (openDrawer) setPrizesDrawer({ login, loading: true, items: [], error: '' });
    try {
      const acc = accounts.find((a) => a.login_id === login.id);
      let accId = acc?.id;
      if (!acc?.authenticated) {
        const attached = await attachRechargeLogin({
          login_id: login.id,
          ...(accId ? { account_id: accId } : {}),
        });
        accId = attached.account_id;
      }
      if (withStatus && accId) await refreshRechargeAccount(accId);
      if (accId) {
        const res = await fetchRechargePrizes(accId);
        if (openDrawer) {
          updatePrizesIfCurrent(seq, targetLoginId, {
            login, loading: false, items: res.prizes, error: '',
          });
        }
      } else if (openDrawer) {
        updatePrizesIfCurrent(seq, targetLoginId, { loading: false });
      }
      if (!mountedRef.current) return;
      if (!openDrawer || seq === prizesSeqRef.current) setFeedback(null);
      await refresh();
    } catch (error) {
      if (!mountedRef.current) return;
      const msg = error instanceof Error ? error.message : '查询失败。';
      if (openDrawer) {
        updatePrizesIfCurrent(seq, targetLoginId, { login, loading: false, items: [], error: msg });
      }
      if (!openDrawer || seq === prizesSeqRef.current) setFeedback({ type: 'error', text: msg });
    } finally {
      if (mountedRef.current) setBusyLogins((prev) => updateIdSet(prev, [login.id], false));
    }
  };

  const handleRunWeeklyClaims = () => {
    if (weeklyClaimAccountIds.length === 0) return Promise.resolve();
    return runMutation(
      async () => {
        const res = await runRechargeNow(weeklyClaimAccountIds);
        if (!mountedRef.current) return;
        const text = formatWeeklyClaimSummary(res.started.length, res.skipped, accounts);
        await refresh();
        if (mountedRef.current) setFeedback({ type: 'success', text });
      },
      (text) => setFeedback({ type: 'error', text }),
      '手动抢券启动失败。',
    );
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
    const validIds = valid.map((l) => l.id);
    setSignBusy((prev) => updateIdSet(prev, validIds, true));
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
      if (mountedRef.current) setSignBusy((prev) => updateIdSet(prev, validIds, false));
    }
    if (!mountedRef.current) return;
    if (failures.length > 0) {
      setFeedback({ type: 'error', text: failures.join('；') });
    } else if (submit) {
      setFeedback({ type: 'success', text: formatCheckinSummary(results) });
    }
  };

  const openInviteForLogin = async (login: AccountPublic) => {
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
      updateInviteIfCurrent(seq, targetLoginId, {
        loading: false,
        url: res.invite_url,
        command: res.invite_command || '',
        commandError: res.invite_command
          ? ''
          : res.invite_command_error || '官方暂未返回邀请口令。',
        message: '请分享给本月未登录中国移动 APP 的好友。对方助力后，点「查询进度」确认。',
      });
    } catch (error) {
      updateInviteIfCurrent(seq, targetLoginId, {
        loading: false,
        message: error instanceof Error ? error.message : '获取邀请链接失败。',
      });
    }
  };

  const copyInviteText = (kind: 'url' | 'command') => {
    if (!inviteModal) return;
    const text = kind === 'url' ? inviteModal.url : inviteModal.command;
    if (!text) return;
    const seq = inviteSeqRef.current;
    const targetLoginId = inviteModal.account.id;
    const successText = kind === 'url' ? '邀请链接已复制。' : '邀请口令已复制。';
    const failText = kind === 'url' ? '请手动复制链接。' : '请手动复制口令。';
    void copyToClipboard(text).then((ok) => {
      updateInviteIfCurrent(seq, targetLoginId, { copyStatus: ok ? successText : failText });
    });
  };

  const handleConfirmStop = () => {
    if (!stopIds) return Promise.resolve();
    const ids = stopIds;
    return runMutation(
      async () => {
        setStopError('');
        await cancelRechargeSchedules(ids);
        if (!mountedRef.current) return;
        setStopIds(null);
        setTaskSelectionResetKey((prev) => prev + 1);
        setFeedback({ type: 'success', text: '已停止本周的后续请求，下周三会自动恢复。' });
        await refresh();
      },
      setStopError,
      '停止失败。',
    );
  };

  const handleSaveCheckinSettings = (payload: { enabled: boolean; time: string }) =>
    runMutation(
      async () => {
        setCheckinConfigError('');
        await saveRechargeCheckinSettings(payload);
        if (!mountedRef.current) return;
        setCheckinSettingsOpen(false);
        await refresh();
      },
      setCheckinConfigError,
      '保存失败。',
    );

  return {
    data, logins, accounts, jobs, scopedLogins, todayStr,
    selectedLogin, setSelectedLogin, activeTab, handleTabChange,
    loading, mutation, busyLogins, signBusy, feedback, weeklyClaimAccountIds,
    prizesDrawer, detailJobId, stopIds, stopError,
    checkinSettingsOpen, checkinConfigError, inviteModal, taskSelectionResetKey,
    refresh,
    queryAccountStatus: (login: AccountPublic) => handleQueryAccount(login, true, false),
    openPrizesForLogin: (login: AccountPublic) => handleQueryAccount(login, false, true),
    closePrizesDrawer: () => { prizesSeqRef.current += 1; setPrizesDrawer(null); },
    openDetailJob: (accountId: string) => setDetailJobId(accountId),
    closeDetailJob: () => setDetailJobId(null),
    openStopModal: (ids: string[]) => { setStopError(''); setStopIds(ids); },
    closeStopModal: () => { if (!mutationRef.current) setStopIds(null); },
    handleConfirmStop, handleRunWeeklyClaims, handleRunCheckins,
    openInviteForLogin,
    closeInviteModal: () => { inviteSeqRef.current += 1; setInviteModal(null); },
    copyInviteText,
    openCheckinSettings: () => { setCheckinConfigError(''); setCheckinSettingsOpen(true); },
    closeCheckinSettings: () => { if (!mutationRef.current) setCheckinSettingsOpen(false); },
    handleSaveCheckinSettings,
  };
}
