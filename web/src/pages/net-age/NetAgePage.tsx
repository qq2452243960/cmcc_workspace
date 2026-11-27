import { ReloadOutlined } from '@ant-design/icons';
import {
  Alert,
  Button,
  Card,
  Col,
  Flex,
  Input,
  Modal,
  Radio,
  Row,
  Space,
  Tag,
  Typography,
} from 'antd';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  claimNetAge,
  fetchNetAgeAccounts,
  fetchNetAgeAvailability,
  fetchNetAgeStatus,
  fetchNetAgeSurpriseAuto,
  fetchSevenDayStatus,
  runNetAgeSurpriseAuto,
  runSevenDay,
  verifyNetAge,
} from '../../api/netAge';
import type {
  NetAgeOffer,
  NetAgeStatusResponse,
  NetAgeSurpriseStatusResponse,
  SevenDayStatusResponse,
} from '../../api/netAge';
import type { AccountPublic } from '../../api/types';
import { AccountRail } from '../../components/AccountRail';
import { ApiError } from '../../core/http';
import { WORKSPACE_EVENTS, openAccountManager, subscribeWindowEvents } from '../../core/events';
import { WorkspaceShell } from '../../shell/WorkspaceShell';

const { Text, Title } = Typography;

const GROUPS: Array<{ key: string; title: string }> = [
  { key: 'seven', title: '七日打卡分百万' },
  { key: 'flow', title: '月月领权益' },
  { key: 'member', title: '热门会员任选 1' },
  { key: 'ai', title: 'AI 权益 4 选 2' },
  { key: 'birthday', title: '网龄生日礼' },
  { key: 'surprise', title: '网龄惊喜礼' },
];

interface ClaimDialogState {
  accountId: string;
  accountLabel: string;
  group: string;
  title: string;
  offers: NetAgeOffer[];
  choice: string;
  retry: boolean;
  operation: {
    id: string;
    offer: string;
    needsSlider: boolean;
    notice: string;
    smsSent: boolean;
  } | null;
  smsCode: string;
  retryAfter: number;
  note: string;
}

export function NetAgePage() {
  const [accounts, setAccounts] = useState<AccountPublic[]>([]);
  const [availableCounts, setAvailableCounts] = useState<Record<string, number>>({});
  const [currentId, setCurrentId] = useState('');
  const [model, setModel] = useState<NetAgeStatusResponse | null>(null);
  const [sevenDay, setSevenDay] = useState<SevenDayStatusResponse | null | undefined>(undefined);
  const [surprise, setSurprise] = useState<NetAgeSurpriseStatusResponse | undefined>(undefined);
  const [surpriseError, setSurpriseError] = useState('');
  const [surpriseBusyId, setSurpriseBusyId] = useState('');
  const [needsRelogin, setNeedsRelogin] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [loadingAccounts, setLoadingAccounts] = useState(true);

  const [dialog, setDialog] = useState<ClaimDialogState | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const accountVersionRef = useRef(0);
  const queryVersionRef = useRef(0);
  const currentIdRef = useRef(currentId);
  currentIdRef.current = currentId;
  const surpriseTimerRef = useRef<number | null>(null);
  const sevenTimerRef = useRef<number | null>(null);
  const smsTimerRef = useRef<number | null>(null);

  const clearPolls = useCallback(() => {
    if (surpriseTimerRef.current !== null) {
      window.clearTimeout(surpriseTimerRef.current);
      surpriseTimerRef.current = null;
    }
    if (sevenTimerRef.current !== null) {
      window.clearTimeout(sevenTimerRef.current);
      sevenTimerRef.current = null;
    }
  }, []);

  const clearSmsTimer = useCallback(() => {
    if (smsTimerRef.current !== null) {
      window.clearInterval(smsTimerRef.current);
      smsTimerRef.current = null;
    }
  }, []);

  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      accountVersionRef.current += 1;
      queryVersionRef.current += 1;
      clearPolls();
      clearSmsTimer();
    };
  }, [clearPolls, clearSmsTimer]);

  const pollSurprise = useCallback(async (id: string, version: number) => {
    if (!mountedRef.current || version !== queryVersionRef.current || currentIdRef.current !== id) return;
    if (surpriseTimerRef.current !== null) {
      window.clearTimeout(surpriseTimerRef.current);
      surpriseTimerRef.current = null;
    }
    try {
      const data = await fetchNetAgeSurpriseAuto();
      if (!mountedRef.current || version !== queryVersionRef.current || currentIdRef.current !== id) return;
      setSurprise(data);
      setSurpriseError('');
      if (data.accounts.find((a) => a.id === id)?.running) {
        surpriseTimerRef.current = window.setTimeout(() => void pollSurprise(id, version), 1500);
      }
    } catch (error) {
      if (mountedRef.current && version === queryVersionRef.current) {
        setSurpriseError(error instanceof Error ? error.message : '惊喜礼状态读取失败。');
      }
    }
  }, []);

  const pollSeven = useCallback(async (id: string, announce: boolean, version: number) => {
    if (!mountedRef.current || version !== queryVersionRef.current || currentIdRef.current !== id) return;
    if (sevenTimerRef.current !== null) {
      window.clearTimeout(sevenTimerRef.current);
      sevenTimerRef.current = null;
    }
    try {
      const data = await fetchSevenDayStatus();
      if (!mountedRef.current || version !== queryVersionRef.current || currentIdRef.current !== id) return;
      setSevenDay(data);
      if (data?.accounts.find((a) => a.id === id)?.running) {
        sevenTimerRef.current = window.setTimeout(
          () => void pollSeven(id, announce, version),
          1200,
        );
      }
    } catch (error) {
      if (mountedRef.current && announce && version === queryVersionRef.current) {
        setFeedback(error instanceof Error ? error.message : '七日打卡状态读取失败。');
      }
    }
  }, []);

  const handleSevenRun = useCallback(
    async (kind: 'refresh' | 'draw', id: string, announce = true) => {
      const version = queryVersionRef.current;
      try {
        const res = await runSevenDay(id, kind);
        if (!mountedRef.current || version !== queryVersionRef.current || currentIdRef.current !== id) return;
        if (announce && res.message) setFeedback(res.message);
        await pollSeven(id, announce, version);
      } catch (error) {
        if (mountedRef.current && announce && version === queryVersionRef.current) {
          setFeedback(error instanceof Error ? error.message : '操作失败。');
        }
      }
    },
    [pollSeven],
  );

  const loadStatus = useCallback(
    async (targetId: string) => {
      const version = ++queryVersionRef.current;
      clearPolls();
      setModel(null);
      setSevenDay(undefined);
      setSurprise(undefined);
      setSurpriseError('');
      setNeedsRelogin(false);
      if (!targetId) {
        setFeedback('');
        return;
      }
      setFeedback('正在查询官方权益…');
      void pollSurprise(targetId, version);
      void fetchSevenDayStatus()
        .then((campaign) => {
          if (!mountedRef.current || version !== queryVersionRef.current) return;
          setSevenDay(campaign);
          if (campaign?.campaign.active) {
            const acc = campaign.accounts.find((item) => item.id === targetId);
            if (acc?.running) void pollSeven(targetId, false, version);
            else if (acc?.status === 'active') void handleSevenRun('refresh', targetId, false);
          }
        })
        .catch(() => {});

      try {
        const age = await fetchNetAgeStatus(targetId);
        if (!mountedRef.current || version !== queryVersionRef.current) return;
        setModel(age);
        setAvailableCounts((prev) => ({ ...prev, [targetId]: age.available_count || 0 }));
        window.dispatchEvent(new Event(WORKSPACE_EVENTS.netAgeCountsChanged));
        setFeedback('');
      } catch (error) {
        if (!mountedRef.current || version !== queryVersionRef.current) return;
        if (
          error instanceof ApiError
          && ['APP_LOGIN_REQUIRED', 'ACTIVITY_LOGIN_REQUIRED'].includes(error.code)
        ) {
          setNeedsRelogin(true);
        }
        setFeedback(error instanceof Error ? error.message : '网龄权益查询失败。');
      }
    },
    [clearPolls, pollSurprise, pollSeven, handleSevenRun],
  );

  const probeOtherCounts = useCallback(
    async (list: AccountPublic[], activeId: string, version: number) => {
      const queue = list.filter((a) => a.status === 'active' && a.id !== activeId);
      let changed = false;
      await Promise.all(
        Array.from({ length: Math.min(3, queue.length) }, async () => {
          while (queue.length > 0 && mountedRef.current && version === accountVersionRef.current) {
            const next = queue.shift();
            if (!next || next.id === currentIdRef.current) continue;
            try {
              const { count } = await fetchNetAgeAvailability(next.id);
              if (
                mountedRef.current
                && version === accountVersionRef.current
                && next.id !== currentIdRef.current
                && count !== null
              ) {
                setAvailableCounts((prev) => {
                  if (prev[next.id] === count) return prev;
                  changed = true;
                  return { ...prev, [next.id]: count };
                });
              }
            } catch {
              // Ignore transient badge probe errors
            }
          }
        }),
      );
      if (changed && mountedRef.current && version === accountVersionRef.current) {
        window.dispatchEvent(new Event(WORKSPACE_EVENTS.netAgeCountsChanged));
      }
    },
    [],
  );

  const loadAccounts = useCallback(async () => {
    const version = ++accountVersionRef.current;
    setLoadingAccounts(true);
    try {
      const data = await fetchNetAgeAccounts();
      if (!mountedRef.current || version !== accountVersionRef.current) return;
      const prev = currentIdRef.current;
      const chosen =
        data.accounts.find((a) => a.id === prev)
        ?? data.accounts.find((a) => a.status === 'active')
        ?? data.accounts[0];
      const nextId = chosen?.id ?? '';
      setAccounts(data.accounts);
      setAvailableCounts(data.available_counts ?? {});
      setCurrentId(nextId);
      currentIdRef.current = nextId;
      void probeOtherCounts(data.accounts, nextId, version);
      await loadStatus(nextId);
    } catch (error) {
      if (mountedRef.current && version === accountVersionRef.current) {
        setFeedback(error instanceof Error ? error.message : '账号读取失败，请刷新重试。');
      }
    } finally {
      if (mountedRef.current && version === accountVersionRef.current) setLoadingAccounts(false);
    }
  }, [loadStatus, probeOtherCounts]);

  useEffect(() => {
    void loadAccounts();
    const unsubAccounts = subscribeWindowEvents([WORKSPACE_EVENTS.accountsChanged], () => {
      void loadAccounts();
    });
    const onCountsUpdated = (event: Event) => {
      const detail = (event as CustomEvent<Record<string, number>>).detail;
      if (detail && typeof detail === 'object') {
        setAvailableCounts(detail);
      }
    };
    window.addEventListener('net-age-counts-updated', onCountsUpdated);
    return () => {
      unsubAccounts();
      window.removeEventListener('net-age-counts-updated', onCountsUpdated);
    };
  }, [loadAccounts]);

  const currentAccount = useMemo(
    () => accounts.find((a) => a.id === currentId),
    [accounts, currentId],
  );

  const handleSelectAccount = (id: string) => {
    setCurrentId(id);
    currentIdRef.current = id;
    void loadStatus(id);
  };

  const handleCheckSurprise = async () => {
    if (!currentAccount || submitting || surpriseBusyId === currentAccount.id) return;
    const id = currentAccount.id;
    const version = queryVersionRef.current;
    setSurpriseBusyId(id);
    setSurpriseError('');
    try {
      await runNetAgeSurpriseAuto(id);
      if (!mountedRef.current || version !== queryVersionRef.current) return;
      await pollSurprise(id, version);
    } catch (error) {
      if (mountedRef.current && version === queryVersionRef.current) {
        setSurpriseError(error instanceof Error ? error.message : '惊喜礼检查失败。');
      }
    } finally {
      if (mountedRef.current) setSurpriseBusyId('');
    }
  };

  const startSmsCooldown = (seconds: number) => {
    clearSmsTimer();
    setDialog((prev) => (prev ? { ...prev, retryAfter: seconds } : prev));
    smsTimerRef.current = window.setInterval(() => {
      setDialog((prev) => {
        if (!prev) return null;
        const next = Math.max(0, prev.retryAfter - 1);
        if (next === 0) clearSmsTimer();
        return { ...prev, retryAfter: next };
      });
    }, 1000);
  };

  // F-04 fix: NEVER auto-submit or auto-send SMS when opening claim confirmation
  const openClaimDialog = (group: string, offers: NetAgeOffer[], retry = false) => {
    if (!currentAccount || submitting) return;
    clearSmsTimer();
    const groupMeta = GROUPS.find((g) => g.key === group);
    let note = '';
    if (group === 'member' && retry) {
      note = '本月暂未查到官方领取订单。请确认本月尚未领取，再继续领取。';
    } else if (retry && group === 'birthday') {
      note = '请确认今年尚未领取生日礼，再继续领取。';
    } else if (retry) {
      note = '重新领取前会核对本月的官方流量券订单。';
    }
    const label =
      currentAccount.name && currentAccount.name !== currentAccount.phone_masked
        ? `${currentAccount.name} · ${currentAccount.phone_masked}`
        : currentAccount.phone_masked;
    setDialog({
      accountId: currentAccount.id,
      accountLabel: label,
      group,
      title:
        group === 'seven'
          ? '确认参加今日抽奖'
          : offers.length === 1 && offers[0]
            ? offers[0].name
            : groupMeta?.title || '确认领取',
      offers,
      choice: offers[0]?.id ?? '',
      retry,
      operation: null,
      smsCode: '',
      retryAfter: 0,
      note,
    });
  };

  const closeDialog = () => {
    if (submitting) return;
    clearSmsTimer();
    if (dialog?.operation) {
      void verifyNetAge('cancel', {
        id: dialog.accountId,
        operation: dialog.operation.id,
      }).catch((error) => {
        if (mountedRef.current) setFeedback(error instanceof Error ? error.message : '');
      });
    }
    setDialog(null);
  };

  // F-04 fix: SMS is ONLY sent on explicit user click
  const handleSendVerificationSms = async () => {
    if (!dialog?.operation || submitting) return;
    const { accountId, operation } = dialog;
    setSubmitting(true);
    try {
      if (operation.needsSlider) {
        setDialog((prev) =>
          prev ? { ...prev, note: [operation.notice, '正在自动完成图形验证…'].filter(Boolean).join(' ') } : null,
        );
        await verifyNetAge('auto-slider', { id: accountId, operation: operation.id });
        if (!mountedRef.current) return;
      }
      setDialog((prev) =>
        prev ? { ...prev, note: [operation.notice, '正在发送验证码…'].filter(Boolean).join(' ') } : null,
      );
      const data = await verifyNetAge('sms', { id: accountId, operation: operation.id });
      if (!mountedRef.current) return;
      setDialog((prev) =>
        prev && prev.operation
          ? {
              ...prev,
              smsCode: '',
              operation: { ...prev.operation, smsSent: true },
              note: [prev.operation.notice, data.message || '验证码已发送，请填写后确认。']
                .filter(Boolean)
                .join(' '),
            }
          : prev,
      );
      startSmsCooldown(data.retry_after || 60);
    } catch (error) {
      if (!mountedRef.current) return;
      const msg = error instanceof Error ? error.message : '验证码发送失败。';
      setDialog((prev) =>
        prev ? { ...prev, note: [prev.operation?.notice, msg].filter(Boolean).join(' ') } : null,
      );
      if (error instanceof ApiError && error.retryAfter > 0) {
        startSmsCooldown(error.retryAfter);
      }
    } finally {
      if (mountedRef.current) setSubmitting(false);
    }
  };

  const handleSubmitDialog = async () => {
    if (!dialog || submitting) return;
    const { accountId, group, choice, retry, operation, smsCode } = dialog;
    setSubmitting(true);
    try {
      if (group === 'seven') {
        setDialog(null);
        await handleSevenRun('draw', accountId, true);
        return;
      }

      if (operation) {
        setDialog((prev) =>
          prev
            ? {
                ...prev,
                note: [
                  operation.notice,
                  operation.needsSlider ? '正在自动验证并提交领取…' : '正在提交领取…',
                ]
                  .filter(Boolean)
                  .join(' '),
              }
            : null,
        );
      }

      const data = operation
        ? await verifyNetAge('submit', { id: accountId, operation: operation.id, code: smsCode.trim() })
        : await claimNetAge({
            id: accountId,
            group,
            choice,
            ...(retry ? { retry: true } : {}),
          });
      if (!mountedRef.current) return;

      if (data.operation) {
        setDialog((prev) =>
          prev
            ? {
                ...prev,
                title: data.offer || prev.title,
                operation: {
                  id: data.operation!,
                  offer: data.offer || prev.title,
                  needsSlider: Boolean(data.needs_slider),
                  notice: data.notice || '',
                  smsSent: false,
                },
                smsCode: '',
                note: data.notice || '请点击“获取验证码”完成短信验证后再确认领取。',
              }
            : null,
        );
        return;
      }

      if (group === 'flow' && data.code === '10') {
        setDialog((prev) =>
          prev ? { ...prev, retry: true, operation: null, note: data.message || '' } : null,
        );
        if (accountId === currentIdRef.current) {
          setModel((prev) =>
            prev
              ? {
                  ...prev,
                  rows: {
                    ...prev.rows,
                    flow: {
                      ...prev.rows.flow,
                      status: data.message,
                      description: '',
                      available: false,
                      retry_available: true,
                      recheck: true,
                    },
                  },
                }
              : prev,
          );
        }
        return;
      }

      clearSmsTimer();
      setDialog(null);
      if (accountId === currentIdRef.current) {
        if (group === 'birthday' && data.code === '10') {
          setModel((prev) =>
            prev
              ? {
                  ...prev,
                  rows: {
                    ...prev.rows,
                    birthday: {
                      ...prev.rows.birthday,
                      status: '上次领取失败',
                      description: data.message || '官方返回领取失败（10）',
                      available: false,
                      retry_available: true,
                      recheck: true,
                    },
                  },
                }
              : prev,
          );
        } else {
          await loadStatus(accountId);
          if (!mountedRef.current) return;
        }
        if (data.message) setFeedback(data.message);
      }
    } catch (error) {
      if (!mountedRef.current) return;
      const apiErr = error instanceof ApiError ? error : null;
      const opActive = apiErr?.data.operation_active;
      const traceId = typeof apiErr?.data.trace_id === 'string' ? apiErr.data.trace_id : '';
      const resetOp =
        operation && (opActive === false || (group === 'birthday' && apiErr?.code === 'GDT_REJECTED'));
      const errText = [
        error instanceof Error ? error.message : '领取未完成。',
        traceId ? `追踪号 ${traceId}` : '',
      ]
        .filter(Boolean)
        .join(' · ');
      setDialog((prev) =>
        prev
          ? {
              ...prev,
              operation: resetOp ? null : prev.operation,
              note: errText,
            }
          : null,
      );
    } finally {
      if (group === 'member' || group === 'birthday') {
        window.dispatchEvent(new Event(WORKSPACE_EVENTS.netAgeCountsChanged));
      }
      if (mountedRef.current) setSubmitting(false);
    }
  };

  const railItems = useMemo(
    () =>
      accounts.map((account) => ({
        id: account.id,
        name: account.name || account.phone_masked,
        phoneMasked: account.phone_masked,
        status: account.status,
        badgeCount: availableCounts[account.id] || 0,
        badgeTone: 'success' as const,
      })),
    [accounts, availableCounts],
  );

  const profileLine = model
    ? [model.age, model.level, model.birthday ? `网龄生日 ${model.birthday}` : '']
        .filter(Boolean)
        .join(' · ')
    : '';

  const showRelogin = Boolean(
    currentAccount && (currentAccount.status === 'login_required' || needsRelogin),
  );
  const unavailable = !currentAccount
    ? '待选账号'
    : needsRelogin
      ? '需重新登录'
      : currentAccount.status !== 'active' && !model
        ? '暂不可用'
        : '';

  return (
    <WorkspaceShell title="网龄">
      <Flex vertical gap={16}>
        <Flex align="center" justify="space-between" wrap gap={12}>
          <div>
            <Title level={4} style={{ margin: 0 }}>
              网龄权益
            </Title>
            <Text type="secondary">
              {currentAccount
                ? `${currentAccount.name || currentAccount.phone_masked} · ${currentAccount.phone_masked}${profileLine ? ` · ${profileLine}` : ''}`
                : '选择共享账号查询网龄权益'}
            </Text>
          </div>
          <Button
            icon={<ReloadOutlined />}
            loading={loadingAccounts}
            onClick={() => void loadAccounts()}
          >
            刷新权益
          </Button>
        </Flex>

        {(feedback || showRelogin) && (
          <Alert
            type={showRelogin ? 'warning' : 'info'}
            showIcon
            title={feedback || '该账号需要重新登录。'}
            action={
              showRelogin && currentAccount ? (
                <Button
                  size="small"
                  type="primary"
                  onClick={() => openAccountManager({ reloginId: currentAccount.id })}
                >
                  重新登录
                </Button>
              ) : undefined
            }
          />
        )}

        <div className="ws-account-layout">
          <AccountRail
            items={railItems}
            selectedId={currentId}
            onSelect={handleSelectAccount}
            emptyText="请先通过账号管理登录"
          />

          <div style={{ minWidth: 0 }}>
            <Row gutter={[12, 12]}>
            {GROUPS.map(({ key, title }) => {
              let statusText = '待查询';
              let detailText = '';
              let actions: React.ReactNode = null;

              if (key === 'surprise' && currentAccount) {
                const acc = surprise?.accounts.find((a) => a.id === currentAccount.id);
                const checking = surpriseBusyId === currentAccount.id || Boolean(acc?.running);
                const draws = (acc?.draws ?? []).filter((d) => d.confirmed);
                const wins = draws.filter((d) => d.won);
                const prizes = (acc?.prizes ?? [])
                  .slice(0, 3)
                  .map((p) => `${p.name}（${p.date}）`)
                  .join('、');
                statusText =
                  surprise?.enabled === false
                    ? '自动任务已停用'
                    : surprise?.active === false
                      ? '活动已结束'
                      : checking
                        ? '正在核对并抽取'
                        : acc?.uncertain
                          ? '结果待核对'
                          : acc?.state === 'failed'
                            ? '自动抽奖暂停'
                            : Number.isInteger(acc?.remaining)
                              ? `剩余 ${acc!.remaining} 次`
                              : '待自动检查';
                detailText = [
                  '后台每日检查全部有效账号，有次数就抽',
                  surpriseError || surprise?.warning || acc?.message,
                  draws.length
                    ? `今日已核对 ${draws.length} 次抽奖${
                        wins.length ? `，抽中 ${wins.map((w) => w.name).join('、')}` : '，未中奖'
                      }`
                    : '',
                  wins.some((w) => w.needs_address) ? '实物奖品请在 48 小时内填写收货信息' : '',
                  prizes ? `历史奖品：${prizes}` : '',
                ]
                  .filter(Boolean)
                  .join(' · ');
                actions = (
                  <Button
                    size="small"
                    disabled={
                      checking || submitting || !surprise || !surprise.enabled || !surprise.active
                    }
                    onClick={() => void handleCheckSurprise()}
                  >
                    {checking ? '正在处理…' : '立即检查'}
                  </Button>
                );
              } else if (unavailable) {
                statusText = unavailable;
              } else if (key === 'seven' && currentAccount) {
                const acc = sevenDay?.accounts.find((a) => a.id === currentAccount.id);
                const obs = acc?.observation;
                statusText =
                  sevenDay === undefined
                    ? '待查询'
                    : !sevenDay
                      ? '活动未启用'
                      : !sevenDay.campaign.active
                        ? sevenDay.campaign.ended
                          ? '活动已结束'
                          : '活动未开放'
                        : acc?.running
                          ? '正在核对'
                          : obs?.chances === null || obs?.chances === undefined
                            ? '次数待查询'
                            : obs.chances > 0
                              ? `今日可抽 ${obs.chances} 次`
                              : '今日无剩余次数';
                detailText = obs?.draw_prize || acc?.message || '每个符合资格的账号每日一次';
                actions = (
                  <Space size={6} wrap>
                    {sevenDay && (
                      <Button size="small" type="link" href="/seven-day" style={{ paddingInline: 0 }}>
                        打卡详情
                      </Button>
                    )}
                    {sevenDay?.campaign.active && acc?.status === 'active' && (
                      <>
                        <Button
                          size="small"
                          disabled={Boolean(acc.running) || submitting}
                          onClick={() => void handleSevenRun('refresh', currentAccount.id, true)}
                        >
                          查询次数
                        </Button>
                        <Button
                          size="small"
                          type="primary"
                          disabled={!obs?.chances || Boolean(acc.running) || submitting}
                          onClick={() => openClaimDialog('seven', [])}
                        >
                          抽奖
                        </Button>
                      </>
                    )}
                  </Space>
                );
              } else {
                const row = model?.rows?.[key];
                const offers = row?.offers ?? [];
                const received = offers.filter((o) => o.received).map((o) => o.name);
                const choices = offers.filter((o) => !o.received);
                statusText = row?.status || '待查询';
                detailText = [
                  row?.description,
                  received.length ? `已领 ${received.join('、')}` : '',
                  row?.last_received
                    ? `最近领取 ${row.last_received.name}（${row.last_received.date}）`
                    : '',
                ]
                  .filter(Boolean)
                  .join(' · ');
                actions = (
                  <Space size={6} wrap>
                    {row?.recheck && (
                      <Button
                        size="small"
                        disabled={submitting}
                        onClick={() => currentAccount && void loadStatus(currentAccount.id)}
                      >
                        核对结果
                      </Button>
                    )}
                    {row?.retry_available && choices.length > 0 && (
                      <Button
                        size="small"
                        disabled={submitting}
                        onClick={() => openClaimDialog(key, choices, true)}
                      >
                        {choices.length === 1 || key === 'flow'
                          ? '重新领取'
                          : key === 'member'
                            ? '选择领取'
                            : '重新准备'}
                      </Button>
                    )}
                    {row?.available && choices.length > 0 && (
                      <Button
                        size="small"
                        type="primary"
                        disabled={submitting}
                        onClick={() => openClaimDialog(key, choices, false)}
                      >
                        {choices.length === 1 ? '领取' : '选择领取'}
                      </Button>
                    )}
                  </Space>
                );
              }

              return (
                <Col key={key} xs={24} md={12}>
                  <Card
                    size="small"
                    style={{ height: '100%' }}
                    title={title}
                    extra={<Tag variant="filled">{statusText}</Tag>}
                  >
                    <Flex vertical gap={10}>
                      <Text type="secondary" style={{ fontSize: 12, minHeight: 20 }}>
                        {detailText || '暂无额外说明'}
                      </Text>
                      <div>{actions}</div>
                    </Flex>
                  </Card>
                </Col>
              );
            })}
            </Row>
          </div>
        </div>
      </Flex>

      <Modal
        open={dialog !== null}
        title={dialog?.title || '确认领取'}
        onCancel={closeDialog}
        mask={{ closable: !submitting }}
        closable={!submitting}
        footer={
          dialog ? (
            <Space>
              <Button disabled={submitting} onClick={closeDialog}>
                取消
              </Button>
              <Button
                type="primary"
                loading={submitting}
                disabled={
                  submitting
                  || Boolean(
                    dialog.operation
                      && (!dialog.operation.smsSent || !/^\d{6}$/.test(dialog.smsCode.trim())),
                  )
                }
                onClick={() => void handleSubmitDialog()}
              >
                {dialog.group === 'seven'
                  ? '确认抽奖'
                  : dialog.operation
                    ? '确认领取'
                    : dialog.retry
                      ? '确认重新领取'
                      : '确认领取'}
              </Button>
            </Space>
          ) : null
        }
      >
        {dialog && (
          <Flex vertical gap={12}>
            <Text type="secondary">账号：{dialog.accountLabel}</Text>

            {!dialog.operation && dialog.offers.length > 1 && (
              <Radio.Group
                value={dialog.choice}
                disabled={submitting}
                onChange={(event) =>
                  setDialog((prev) =>
                    prev ? { ...prev, choice: event.target.value as string } : null,
                  )
                }
              >
                <Flex vertical gap={8}>
                  {dialog.offers.map((offer) => (
                    <Radio key={offer.id} value={offer.id}>
                      {offer.name}
                    </Radio>
                  ))}
                </Flex>
              </Radio.Group>
            )}

            {!dialog.operation && dialog.offers.length === 1 && (
              <Text>
                确认领取权益：<Text strong>{dialog.offers[0]?.name}</Text>
              </Text>
            )}

            {dialog.operation && (
              <Flex vertical gap={8}>
                {dialog.operation.needsSlider && (
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    获取验证码时将自动完成图形验证，无需手动拖动滑块。
                  </Text>
                )}
                <Space.Compact style={{ width: '100%' }}>
                  <Input
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    placeholder="输入 6 位短信验证码"
                    disabled={submitting}
                    value={dialog.smsCode}
                    onChange={(event) =>
                      setDialog((prev) =>
                        prev
                          ? {
                              ...prev,
                              smsCode: event.target.value.replace(/\D/g, '').slice(0, 6),
                            }
                          : null,
                      )
                    }
                  />
                  <Button
                    disabled={submitting || dialog.retryAfter > 0}
                    onClick={() => void handleSendVerificationSms()}
                  >
                    {dialog.retryAfter > 0
                      ? `${dialog.retryAfter} 秒后重发`
                      : dialog.operation.smsSent
                        ? '重新获取验证码'
                        : '获取验证码'}
                  </Button>
                </Space.Compact>
              </Flex>
            )}

            {dialog.note && <Alert type="info" showIcon title={dialog.note} />}
          </Flex>
        )}
      </Modal>
    </WorkspaceShell>
  );
}
