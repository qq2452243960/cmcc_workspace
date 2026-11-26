import {
  GiftOutlined,
  PlusOutlined,
  ReloadOutlined,
  SearchOutlined,
  StopOutlined,
} from '@ant-design/icons';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Col,
  Empty,
  Flex,
  Input,
  Row,
  Select,
  Space,
  Statistic,
  Table,
  Tag,
  Typography,
} from 'antd';
import type { TableColumnsType } from 'antd';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  claimMobileRight,
  claimPointsReward,
  claimYouthCoupon,
  fetchMobileRightsAccounts,
  queryMobileRights,
  queryPointsStatus,
  queryYouthCoupons,
  sendYouthSms,
  trackMobileRight,
  trackMobileRightsBatch,
} from '../../api/mobileRights';
import type {
  MobileRightsAccount,
  MobileRightsItem,
  PointsStatusResponse,
  YouthCouponItem,
} from '../../api/mobileRights';
import { AccountRail } from '../../components/AccountRail';
import { ApiError } from '../../core/http';
import { WORKSPACE_EVENTS, subscribeWindowEvents } from '../../core/events';
import { useRefreshQueue } from '../../shell/hooks/useRefreshQueue';
import { WorkspaceShell } from '../../shell/WorkspaceShell';

const { Text, Title } = Typography;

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

export function MobileRightsPage() {
  const [accounts, setAccounts] = useState<MobileRightsAccount[]>([]);
  const [loginId, setLoginId] = useState('');
  const [accountError, setAccountError] = useState('');

  const [busy, setBusy] = useState<{ rights: string; youth: string; points: string }>({
    rights: '',
    youth: '',
    points: '',
  });
  const [items, setItems] = useState<MobileRightsItem[]>([]);
  const [rightsComplete, setRightsComplete] = useState(false);
  const [rightsMsg, setRightsMsg] = useState<{ type: 'info' | 'success' | 'error'; text: string } | null>(
    null,
  );
  const [search, setSearch] = useState('');
  const [pendingOnly, setPendingOnly] = useState(false);
  const [trackedOnly, setTrackedOnly] = useState(false);
  const [trackName, setTrackName] = useState('');

  const [coupons, setCoupons] = useState<YouthCouponItem[]>([]);
  const [selectedYouthCoupon, setSelectedYouthCoupon] = useState('');
  const [pendingYouthCoupon, setPendingYouthCoupon] = useState('');
  const [youthCode, setYouthCode] = useState('');
  const [smsRemaining, setSmsRemaining] = useState(0);
  const [youthMsg, setYouthMsg] = useState<{ type: 'info' | 'success' | 'error'; text: string } | null>(
    null,
  );

  const [points, setPoints] = useState<PointsStatusResponse | null>(null);
  const [claimedAmount, setClaimedAmount] = useState('');
  const [pointsMsg, setPointsMsg] = useState<{ type: 'info' | 'success' | 'error'; text: string } | null>(
    null,
  );

  const versionRef = useRef(0);
  const loginIdRef = useRef(loginId);
  loginIdRef.current = loginId;
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const readsRef = useRef(new Map<string, Promise<unknown>>());
  const stopBatchRef = useRef(false);
  const smsTimerRef = useRef<number | null>(null);
  const pendingYouthRef = useRef(pendingYouthCoupon);
  pendingYouthRef.current = pendingYouthCoupon;

  const pendingRefreshRef = useRef(false);

  const updateBusy = useCallback((updater: (prev: { rights: string; youth: string; points: string }) => { rights: string; youth: string; points: string }) => {
    setBusy((prev) => {
      const next = updater(prev);
      busyRef.current = next;
      return next;
    });
  }, []);

  const isWriting = useCallback(
    () =>
      Object.values(busyRef.current).some((val) => ['claim', 'sms', 'track'].includes(val)),
    [],
  );

  const clearSmsTimer = useCallback(() => {
    if (smsTimerRef.current !== null) {
      window.clearInterval(smsTimerRef.current);
      smsTimerRef.current = null;
    }
  }, []);

  useEffect(() => () => clearSmsTimer(), [clearSmsTimer]);

  const startSmsCountdown = (seconds: number) => {
    clearSmsTimer();
    setSmsRemaining(seconds);
    smsTimerRef.current = window.setInterval(() => {
      setSmsRemaining((prev) => {
        const next = Math.max(0, prev - 1);
        if (next === 0) clearSmsTimer();
        return next;
      });
    }, 1000);
  };

  const queryKind = useCallback(
    async (kind: 'rights' | 'youth' | 'points', targetId: string, preserveSms = false) => {
      const epoch = versionRef.current;
      if (!targetId || busyRef.current[kind]) return;
      if (kind === 'youth' && preserveSms && pendingYouthRef.current) return;
      if (kind === 'youth') {
        setPendingYouthCoupon('');
        setCoupons([]);
        setSelectedYouthCoupon('');
        setYouthCode('');
      }
      busyRef.current = { ...busyRef.current, [kind]: 'query' };
      updateBusy((prev) => ({ ...prev, [kind]: 'query' }));
      const setMsg = kind === 'rights' ? setRightsMsg : kind === 'youth' ? setYouthMsg : setPointsMsg;
      setMsg({ type: 'info', text: '正在查询…' });

      try {
        const key = `${targetId}|${kind}`;
        let pending = readsRef.current.get(key);
        if (!pending) {
          pending = (
            kind === 'rights'
              ? queryMobileRights(targetId)
              : kind === 'youth'
                ? queryYouthCoupons(targetId)
                : queryPointsStatus(targetId)
          ).finally(() => readsRef.current.delete(key));
          readsRef.current.set(key, pending);
        }
        const result = await pending;
        if (epoch !== versionRef.current) return;
        if (kind === 'rights') {
          const data = result as Awaited<ReturnType<typeof queryMobileRights>>;
          setItems(data.items);
          setRightsComplete(Boolean(data.complete));
          setRightsMsg(
            data.warnings?.length ? { type: 'info', text: data.warnings.join('；') } : null,
          );
        } else if (kind === 'youth') {
          const data = result as Awaited<ReturnType<typeof queryYouthCoupons>>;
          setCoupons(data.coupons);
          setSelectedYouthCoupon(data.coupons[0]?.id ?? '');
          setPendingYouthCoupon('');
          setYouthCode('');
          setYouthMsg(
            data.coupons.length ? null : { type: 'info', text: '本账号暂无可用的新青年兑换券。' },
          );
        } else {
          setPoints(result as PointsStatusResponse);
          setPointsMsg(null);
        }
      } catch (error) {
        if (epoch === versionRef.current) {
          const msg = error instanceof Error ? error.message : '查询失败。';
          setMsg({
            type: 'error',
            text:
              kind === 'points' && claimedAmount
                ? `已领取 ${claimedAmount}，当前余额暂未核实。${msg}`
                : msg,
          });
        }
      } finally {
        if (epoch === versionRef.current) {
          busyRef.current = { ...busyRef.current, [kind]: '' };
          updateBusy((prev) => ({ ...prev, [kind]: '' }));
        }
      }
    },
    [claimedAmount, updateBusy],
  );

  const selectAccount = useCallback(
    async (id: string, list?: MobileRightsAccount[]) => {
      if (isWriting()) return;
      const changed = id !== loginIdRef.current;
      loginIdRef.current = id;
      setLoginId(id);
      versionRef.current += 1;
      busyRef.current = { rights: '', youth: '', points: '' };
      setBusy({ rights: '', youth: '', points: '' });
      if (changed) {
        setItems([]);
        setRightsComplete(false);
        setCoupons([]);
        setSelectedYouthCoupon('');
        setPendingYouthCoupon('');
        setYouthCode('');
        setPoints(null);
        setClaimedAmount('');
        clearSmsTimer();
        setSmsRemaining(0);
        setRightsMsg(null);
        setYouthMsg(null);
        setPointsMsg(null);
      }
      const targetAcc = (list ?? accounts).find((a) => a.id === id);
      // F-08: When account is confirmed ineligible, show one clear notice instead of 3 duplicate queries
      if (!targetAcc || targetAcc.eligible === false) return;
      await Promise.allSettled([
        queryKind('rights', id, true),
        queryKind('youth', id, true),
        queryKind('points', id, true),
      ]);
    },
    [accounts, clearSmsTimer, isWriting, queryKind],
  );

  const refreshAccounts = useRefreshQueue(async () => {
    if (isWriting()) {
      pendingRefreshRef.current = true;
      return;
    }
    pendingRefreshRef.current = false;
    try {
      const data = await fetchMobileRightsAccounts();
      setAccounts(data.accounts);
      setAccountError('');
      const prev = loginIdRef.current;
      const chosen = data.accounts.some((a) => a.id === prev)
        ? prev
        : data.accounts.find((a) => a.status === 'active' && a.eligible !== false)?.id
          ?? data.accounts.find((a) => a.status === 'active')?.id
          ?? data.accounts[0]?.id
          ?? '';
      if (chosen) {
        await selectAccount(chosen, data.accounts);
      } else {
        loginIdRef.current = '';
        setLoginId('');
      }
    } catch (error) {
      setAccountError(error instanceof Error ? error.message : '账号列表读取失败。');
    }
  });

  useEffect(() => {
    void refreshAccounts();
    return subscribeWindowEvents([WORKSPACE_EVENTS.accountsChanged], () => {
      void refreshAccounts();
    });
  }, [refreshAccounts]);

  useEffect(() => {
    if (pendingRefreshRef.current && !Object.values(busy).some((val) => ['claim', 'sms', 'track'].includes(val))) {
      pendingRefreshRef.current = false;
      void refreshAccounts();
    }
  }, [busy, refreshAccounts]);

  const handleClaimRights = async (ids: string[]) => {
    if (busy.rights || !loginId || ids.length === 0) return;
    const epoch = versionRef.current;
    const id = loginId;
    setBusy((prev) => ({ ...prev, rights: 'claim' }));
    stopBatchRef.current = false;
    let success = 0;
    let finalMsg = '';
    let finalType: 'success' | 'error' = 'success';
    try {
      for (const [idx, actionId] of ids.entries()) {
        if (stopBatchRef.current || epoch !== versionRef.current) break;
        setRightsMsg({ type: 'info', text: `正在领取 ${idx + 1} / ${ids.length}…` });
        const result = await claimMobileRight(id, actionId);
        if (epoch !== versionRef.current) return;
        if (result.status === 'success') {
          success += 1;
        } else {
          finalMsg = result.message;
          finalType = 'error';
          stopBatchRef.current = true;
          break;
        }
      }
      if (!finalMsg) {
        finalMsg = `已领取 ${success} 项权益。${stopBatchRef.current ? '已停止后续领取。' : ''}`;
      }
    } catch (error) {
      if (epoch === versionRef.current) {
        finalMsg = error instanceof Error ? error.message : '领取失败。';
        finalType = 'error';
      }
    } finally {
      if (epoch === versionRef.current) {
        setBusy((prev) => ({ ...prev, rights: '' }));
        await queryKind('rights', id);
        setRightsMsg({ type: finalType, text: finalMsg });
      }
    }
  };

  const handleTrack = async (names: string[], enabled: boolean, batch = false) => {
    if (!loginId || busy.rights) return;
    const id = loginId;
    const epoch = versionRef.current;
    setBusy((prev) => ({ ...prev, rights: 'track' }));
    try {
      const res = batch
        ? await trackMobileRightsBatch(id, names)
        : await trackMobileRight(id, names[0]!, enabled);
      if (epoch !== versionRef.current) return;
      const trackedSet = new Set(res.tracked);
      setItems((prev) => {
        const updated = prev
          .filter((item) => item.order_no || trackedSet.has(item.name))
          .map((item) => ({ ...item, tracked: trackedSet.has(item.name) }));
        const existing = new Set(updated.map((item) => item.name));
        for (const name of trackedSet) {
          if (!existing.has(name)) {
            updated.push({
              id: null,
              name,
              order_no: '',
              order_time: null,
              status: rightsComplete ? '本月未发放' : '待核对',
              status_code: '',
              can_claim: false,
              tracked: true,
              can_remove: rightsComplete,
              note: '',
            });
          }
        }
        return updated;
      });
      if (batch) {
        const added = (res as { added?: number }).added ?? 0;
        setRightsMsg({
          type: 'success',
          text: added ? `已添加 ${added} 项关注记录。` : '这些权益已有关注记录。',
        });
      } else {
        setTrackName('');
      }
    } catch (error) {
      if (epoch === versionRef.current) {
        setRightsMsg({
          type: 'error',
          text: error instanceof Error ? error.message : '关注更新失败。',
        });
      }
    } finally {
      if (epoch === versionRef.current) {
        setBusy((prev) => ({ ...prev, rights: '' }));
      }
    }
  };

  const handleYouthAction = async (kind: 'sms' | 'claim') => {
    if (busy.youth || !loginId || !selectedYouthCoupon) return;
    const epoch = versionRef.current;
    const id = loginId;
    const couponId = selectedYouthCoupon;
    setBusy((prev) => ({ ...prev, youth: kind }));
    setYouthMsg({
      type: 'info',
      text: kind === 'sms' ? '正在发送活动验证码…' : '正在领取新青年瑞幸…',
    });
    try {
      if (kind === 'sms') {
        const res = await sendYouthSms(id, couponId);
        if (epoch !== versionRef.current) return;
        setPendingYouthCoupon(couponId);
        startSmsCountdown(res.retry_after || 70);
        setYouthMsg({ type: 'success', text: res.message });
      } else {
        const res = await claimYouthCoupon(id, couponId, youthCode.trim());
        if (epoch !== versionRef.current) return;
        setPendingYouthCoupon('');
        setYouthCode('');
        setCoupons((prev) => {
          const rest = prev.filter((c) => c.id !== couponId);
          setSelectedYouthCoupon(rest[0]?.id ?? '');
          return rest;
        });
        setYouthMsg({ type: 'success', text: res.message });
      }
    } catch (error) {
      if (epoch === versionRef.current) {
        setYouthMsg({
          type: 'error',
          text: error instanceof Error ? error.message : '操作失败。',
        });
        if (error instanceof ApiError && error.retryAfter > 0) {
          startSmsCountdown(error.retryAfter);
        }
      }
    } finally {
      if (epoch === versionRef.current) {
        setBusy((prev) => ({ ...prev, youth: '' }));
      }
    }
  };

  const handleClaimPoints = async () => {
    if (busy.points || !loginId || !points?.claim_id) return;
    const epoch = versionRef.current;
    const id = loginId;
    const claimId = points.claim_id;
    setBusy((prev) => ({ ...prev, points: 'claim' }));
    setPoints((prev) => (prev ? { ...prev, can_claim: false } : prev));
    try {
      const res = await claimPointsReward(id, claimId);
      if (epoch !== versionRef.current) return;
      setClaimedAmount(res.claimed_amount);
      setPoints({ pending_amount: null, total_balance: null, can_claim: false, claim_id: null });
      setPointsMsg({ type: 'success', text: res.message });
      setBusy((prev) => ({ ...prev, points: '' }));
      await queryKind('points', id);
    } catch (error) {
      if (epoch === versionRef.current) {
        setPointsMsg({
          type: 'error',
          text: error instanceof Error ? error.message : '领取失败。',
        });
      }
    } finally {
      if (epoch === versionRef.current) {
        setBusy((prev) => ({ ...prev, points: '' }));
      }
    }
  };

  const selectedAccount = accounts.find((a) => a.id === loginId);
  const isIneligible = selectedAccount?.eligible === false;

  const filteredItems = useMemo(() => {
    const needle = search.trim().toLocaleLowerCase();
    return items.filter(
      (item) =>
        (!pendingOnly || item.can_claim)
        && (!trackedOnly || item.tracked)
        && `${item.name} ${item.status} ${item.note || ''}`.toLocaleLowerCase().includes(needle),
    );
  }, [items, search, pendingOnly, trackedOnly]);

  const claimableIds = items.filter((i) => i.can_claim && i.id).map((i) => i.id!);
  const untrackedNames = [
    ...new Set(items.filter((i) => i.order_no && !i.tracked).map((i) => i.name.trim())),
  ];

  const columns: TableColumnsType<MobileRightsItem> = [
    { title: '权益名称', dataIndex: 'name', key: 'name', render: (v: string) => <Text strong>{v}</Text> },
    {
      title: '订购时间',
      dataIndex: 'order_time',
      key: 'time',
      width: 155,
      render: (v?: string | null) => (
        <Text type="secondary" className="tabular-nums" style={{ fontSize: 12 }}>
          {formatBeijingTime(v)}
        </Text>
      ),
    },
    {
      title: '订单号',
      dataIndex: 'order_no',
      key: 'order_no',
      width: 150,
      render: (v?: string) => <Text className="tabular-nums" style={{ fontSize: 12 }}>{v || '—'}</Text>,
    },
    {
      title: '状态',
      key: 'status',
      width: 110,
      render: (_, item) => {
        const color = item.can_claim
          ? 'processing'
          : ['0', '1'].includes(item.status_code ?? '')
            ? 'success'
            : item.status.includes('核实')
              ? 'warning'
              : 'default';
        return <Tag color={color} variant="filled">{item.status}</Tag>;
      },
    },
    {
      title: '说明',
      dataIndex: 'note',
      key: 'note',
      ellipsis: true,
      render: (v?: string) => <Text type="secondary" style={{ fontSize: 12 }}>{v || '—'}</Text>,
    },
    {
      title: '操作',
      key: 'actions',
      width: 165,
      render: (_, item) => (
        <Space size={6}>
          {item.can_claim && item.id && (
            <Button
              size="small"
              type="primary"
              disabled={Boolean(busy.rights)}
              onClick={() => void handleClaimRights([item.id!])}
            >
              领取
            </Button>
          )}
          {(!item.tracked || item.can_remove) && (
            <Button
              size="small"
              disabled={Boolean(busy.rights)}
              onClick={() => void handleTrack([item.name], !item.tracked)}
            >
              {item.tracked ? '移除记录' : '添加记录'}
            </Button>
          )}
        </Space>
      ),
    },
  ];

  const railItems = useMemo(
    () =>
      accounts.map((a) => ({
        id: a.id,
        name: a.name || a.phone_masked,
        phoneMasked: a.phone_masked,
        status: a.status,
        subtitle: a.eligible === false ? '非贵州移动' : undefined,
      })),
    [accounts],
  );

  return (
    <WorkspaceShell title="权益领取" parentTitle="我的权益">
      <Flex vertical gap={16}>
        <Flex align="center" justify="space-between" wrap gap={12}>
          <div>
            <Title level={4} style={{ margin: 0 }}>
              贵州移动权益领取
            </Title>
            <Text type="secondary">
              {selectedAccount
                ? `${selectedAccount.name || selectedAccount.phone_masked} · ${selectedAccount.phone_masked}`
                : '选择账号后查询本月权益、新青年瑞幸与 AI 豆'}
            </Text>
          </div>
          <Button
            icon={<ReloadOutlined />}
            disabled={!loginId || Object.values(busy).some(Boolean)}
            onClick={() => void refreshAccounts()}
          >
            刷新全部
          </Button>
        </Flex>

        {accountError && <Alert type="error" showIcon title={accountError} />}

        <div className="ws-account-layout">
          <AccountRail
            items={railItems}
            selectedId={loginId}
            onSelect={(id) => void selectAccount(id)}
            emptyText="请先通过账号管理登录"
          />

          <Flex vertical gap={16} style={{ minWidth: 0 }}>
            {isIneligible ? (
              <Alert
                type="warning"
                showIcon
                title="该账号非贵州移动或不符合本模块资格"
                description="已自动跳过本月权益、新青年瑞幸和 AI 豆查询，避免触发重复失败请求。"
              />
            ) : (
              <>
                <Row gutter={[12, 12]}>
                  <Col xs={24} lg={12}>
                    <Card
                      size="small"
                      title="AI 豆领取"
                      extra={
                        <Space size={6}>
                          <Button
                            size="small"
                            loading={busy.points === 'query'}
                            disabled={!loginId || Boolean(busy.points)}
                            onClick={() => void queryKind('points', loginId)}
                          >
                            查询
                          </Button>
                          <Button
                            size="small"
                            type="primary"
                            loading={busy.points === 'claim'}
                            disabled={!loginId || Boolean(busy.points) || !points?.can_claim}
                            onClick={() => void handleClaimPoints()}
                          >
                            一键领取
                          </Button>
                        </Space>
                      }
                    >
                      <Flex vertical gap={10}>
                        <Row gutter={12}>
                          <Col span={8}>
                            <Statistic
                              title="待领 AI 豆"
                              value={points?.pending_amount ?? '—'}
                              className="tabular-nums"
                            />
                          </Col>
                          <Col span={8}>
                            <Statistic
                              title="当前余额"
                              value={points?.total_balance ?? '—'}
                              className="tabular-nums"
                            />
                          </Col>
                          <Col span={8}>
                            <Statistic
                              title="本次已领"
                              value={claimedAmount || '—'}
                              className="tabular-nums"
                            />
                          </Col>
                        </Row>
                        {pointsMsg && <Alert type={pointsMsg.type} showIcon title={pointsMsg.text} />}
                      </Flex>
                    </Card>
                  </Col>

                  <Col xs={24} lg={12}>
                    <Card
                      size="small"
                      title="新青年瑞幸兑换"
                      extra={
                        <Button
                          size="small"
                          loading={busy.youth === 'query'}
                          disabled={!loginId || Boolean(busy.youth)}
                          onClick={() => void queryKind('youth', loginId)}
                        >
                          查询
                        </Button>
                      }
                    >
                      <Flex vertical gap={10}>
                        <Select
                          size="small"
                          disabled={Boolean(busy.youth) || coupons.length === 0}
                          value={selectedYouthCoupon || undefined}
                          placeholder="本账号暂无可用兑换券"
                          options={coupons.map((c) => ({ value: c.id, label: c.name }))}
                          onChange={(value) => {
                            setSelectedYouthCoupon(value);
                            setPendingYouthCoupon('');
                            setYouthCode('');
                          }}
                        />
                        <Space.Compact size="small" style={{ width: '100%' }}>
                          <Input
                            maxLength={6}
                            inputMode="numeric"
                            placeholder="6 位短信验证码"
                            disabled={Boolean(busy.youth) || coupons.length === 0}
                            value={youthCode}
                            onChange={(event) =>
                              setYouthCode(event.target.value.replace(/\D/g, '').slice(0, 6))
                            }
                          />
                          <Button
                            disabled={
                              !loginId
                              || Boolean(busy.youth)
                              || !selectedYouthCoupon
                              || smsRemaining > 0
                            }
                            onClick={() => void handleYouthAction('sms')}
                          >
                            {smsRemaining > 0
                              ? `${smsRemaining} 秒后重发`
                              : busy.youth === 'sms'
                                ? '发送中…'
                                : '获取验证码'}
                          </Button>
                          <Button
                            type="primary"
                            disabled={
                              !loginId
                              || Boolean(busy.youth)
                              || !selectedYouthCoupon
                              || pendingYouthCoupon !== selectedYouthCoupon
                              || !/^\d{6}$/.test(youthCode.trim())
                            }
                            onClick={() => void handleYouthAction('claim')}
                          >
                            领取
                          </Button>
                        </Space.Compact>
                        {youthMsg && <Alert type={youthMsg.type} showIcon title={youthMsg.text} />}
                      </Flex>
                    </Card>
                  </Col>
                </Row>

                <Card
                  size="small"
                  title={
                    <Space size={8}>
                      <GiftOutlined />
                      <span>本月权益列表</span>
                      <Tag variant="filled" className="tabular-nums">
                        {filteredItems.length} / {items.length}
                      </Tag>
                    </Space>
                  }
                  extra={
                    <Space size={6} wrap>
                      <Button
                        size="small"
                        loading={busy.rights === 'query'}
                        disabled={!loginId || Boolean(busy.rights)}
                        onClick={() => void queryKind('rights', loginId)}
                      >
                        查询权益
                      </Button>
                      {busy.rights === 'claim' && (
                        <Button
                          size="small"
                          danger
                          icon={<StopOutlined />}
                          onClick={() => {
                            stopBatchRef.current = true;
                          }}
                        >
                          停止后续
                        </Button>
                      )}
                      <Button
                        size="small"
                        type="primary"
                        loading={busy.rights === 'claim'}
                        disabled={!loginId || Boolean(busy.rights) || claimableIds.length === 0}
                        onClick={() => void handleClaimRights(claimableIds)}
                      >
                        领取全部待领 ({claimableIds.length})
                      </Button>
                    </Space>
                  }
                >
                  <Flex vertical gap={12}>
                    <Flex align="center" justify="space-between" wrap gap={8}>
                      <Space wrap>
                        <Input
                          size="small"
                          allowClear
                          prefix={<SearchOutlined />}
                          placeholder="搜索权益名称"
                          style={{ width: 180 }}
                          value={search}
                          onChange={(event) => setSearch(event.target.value)}
                        />
                        <Checkbox
                          checked={pendingOnly}
                          onChange={(event) => setPendingOnly(event.target.checked)}
                        >
                          仅看可领取
                        </Checkbox>
                        <Checkbox
                          checked={trackedOnly}
                          onChange={(event) => setTrackedOnly(event.target.checked)}
                        >
                          仅看已关注
                        </Checkbox>
                      </Space>
                      <Space wrap>
                        <Space.Compact size="small">
                          <Input
                            placeholder="手动添加关注权益名"
                            style={{ width: 165 }}
                            value={trackName}
                            onChange={(event) => setTrackName(event.target.value)}
                          />
                          <Button
                            icon={<PlusOutlined />}
                            disabled={!loginId || Boolean(busy.rights) || !trackName.trim()}
                            onClick={() => void handleTrack([trackName.trim()], true)}
                          >
                            关注
                          </Button>
                        </Space.Compact>
                        <Button
                          size="small"
                          disabled={!loginId || Boolean(busy.rights) || untrackedNames.length === 0}
                          onClick={() => void handleTrack(untrackedNames, true, true)}
                        >
                          关注全部订单
                        </Button>
                      </Space>
                    </Flex>

                    {rightsMsg && <Alert type={rightsMsg.type} showIcon title={rightsMsg.text} />}

                    <Table
                      rowKey="_rowKey"
                      size="small"
                      tableLayout="fixed"
                      loading={busy.rights === 'query'}
                      columns={columns}
                      dataSource={filteredItems.map((row, idx) => ({
                        ...row,
                        _rowKey: `${row.id ?? row.name}-${row.order_no ?? idx}`,
                      }))}
                      pagination={false}
                      scroll={{ x: 760 }}
                      locale={{
                        emptyText: (
                          <Empty
                            image={Empty.PRESENTED_IMAGE_SIMPLE}
                            description={
                              items.length > 0 ? '没有匹配的权益。' : '本账号暂无本月权益记录。'
                            }
                          />
                        ),
                      }}
                    />
                  </Flex>
                </Card>
              </>
            )}
          </Flex>
        </div>
      </Flex>
    </WorkspaceShell>
  );
}
