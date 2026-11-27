import {
  ClockCircleOutlined,
  DeleteOutlined,
  DownOutlined,
  GiftOutlined,
  HistoryOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  ReloadOutlined,
  SearchOutlined,
  SettingOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Collapse,
  Drawer,
  Dropdown,
  Empty,
  Flex,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
  Typography,
} from 'antd';
import type { MenuProps, TableColumnsType } from 'antd';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  calibrateStarDay,
  createStarDayJob,
  fetchStarDayGiftOptions,
  fetchStarDayProducts,
  fetchStarDayStatus,
  openStarDayPage,
  recheckStarDayAccounts,
  saveStarDaySettings,
  sendStarDayLoginSms,
  stopStarDayJob,
  submitStarDayClaim,
  submitStarDayGift,
  submitStarDayLoginSms,
  triggerStarDaySignin,
} from '../../api/starDay';
import type {
  StarDayAccount,
  StarDayGiftOptions,
  StarDayHistoryEntry,
  StarDayJob,
  StarDayProduct,
  StarDayStatusResponse,
} from '../../api/starDay';
import { WORKSPACE_EVENTS, openAccountManager, subscribeWindowEvents } from '../../core/events';
import { useRefreshQueue } from '../../shell/hooks/useRefreshQueue';
import { useVisibilityPoll } from '../../shell/hooks/useVisibilityPoll';
import { WorkspaceShell } from '../../shell/WorkspaceShell';

const { Text, Title } = Typography;

const LABELS: Record<string, string> = {
  signed: '今日已签到',
  pending: '待签到',
  unknown: '待查询',
  ineligible: '不符合资格',
  ready: '已更新',
  running: '执行中',
  preparing: '准备中',
  waiting: '待执行',
  monthly_completed: '本月已完成',
  auth_failed: '活动认证待恢复',
  rate_limited: '请求受限',
  completed: '已完成',
  finished: '已结束',
  success: '领取成功',
  already_claimed: '本月已领取',
  failed: '未完成',
  skipped: '已跳过',
  stopped: '已停止',
  missed: '已错过',
  interrupted: '已中断',
  login_required: '需重新登录',
};

function renderStarTag(state?: string, custom?: string) {
  const key = state || 'unknown';
  const color = ['signed', 'monthly_completed', 'completed', 'success', 'already_claimed'].includes(key)
    ? 'success'
    : ['pending', 'waiting', 'running', 'preparing'].includes(key)
      ? 'processing'
      : ['failed'].includes(key)
        ? 'error'
        : ['auth_failed', 'rate_limited', 'login_required', 'ineligible', 'unknown'].includes(key)
          ? 'warning'
          : 'default';
  return (
    <Tag color={color} variant="filled" style={{ marginInlineEnd: 0 }}>
      {custom ?? LABELS[key] ?? key}
    </Tag>
  );
}

function formatBeijingTime(value?: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
}

function OffsetsEditor({
  values,
  onChange,
  disabled,
}: {
  values: number[];
  onChange: (next: number[]) => void;
  disabled?: boolean;
}) {
  return (
    <Flex vertical gap={8}>
      <Flex align="center" justify="space-between">
        <Text strong>多轮发起偏移（毫秒，相对 10:00:00）</Text>
        <Button
          size="small"
          icon={<PlusOutlined />}
          disabled={disabled || values.length >= 20}
          onClick={() => {
            const last = values[values.length - 1] ?? 0;
            onChange([...values, Math.min(2000, last + 50)]);
          }}
        >
          增加一轮
        </Button>
      </Flex>
      <Flex gap={8} wrap>
        {values.map((val, idx) => (
          <Space.Compact key={idx} size="small">
            <InputNumber
              min={-2000}
              max={2000}
              precision={0}
              style={{ width: 94 }}
              disabled={disabled}
              aria-label={`第 ${idx + 1} 轮偏移（毫秒）`}
              value={val}
              onChange={(next) => {
                if (typeof next !== 'number') return;
                const copy = [...values];
                copy[idx] = next;
                onChange(copy);
              }}
            />
            <Button
              danger
              icon={<DeleteOutlined />}
              aria-label={`删除第 ${idx + 1} 轮`}
              disabled={disabled || values.length <= 1}
              onClick={() => onChange(values.filter((_, i) => i !== idx))}
            />
          </Space.Compact>
        ))}
      </Flex>
      <Text type="secondary" style={{ fontSize: 12 }}>
        相对基准时间：{values.map((v) => `${v} 毫秒`).join('、')}。负数提前，正数延后；所有轮次共用一次校准。
      </Text>
    </Flex>
  );
}

export function StarDayPage() {
  const [model, setModel] = useState<StarDayStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [activeTab, setActiveTab] = useState('accounts');
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Records drawer
  const [recordsDrawer, setRecordsDrawer] = useState<{
    title: string;
    items: StarDayHistoryEntry[];
  } | null>(null);

  // Settings modal
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [signinEnabled, setSigninEnabled] = useState(true);
  const [signinTime, setSigninTime] = useState('00:01');
  const [prepareTime, setPrepareTime] = useState('09:30');
  const [settingsError, setSettingsError] = useState('');

  // Claim / Reservation modal
  const [claimModal, setClaimModal] = useState<{
    claimNow: boolean;
    product: StarDayProduct | null;
    products: StarDayProduct[];
    selectedProductKey: string;
    selectedAccountIds: string[];
    offsets: number[];
    catalogLoading: boolean;
    error: string;
  } | null>(null);
  const catalogAbortRef = useRef<AbortController | null>(null);

  // Gift modal
  const [giftModal, setGiftModal] = useState<{
    products: StarDayProduct[];
    donors: StarDayAccount[];
    productKey: string;
    sourceId: string;
    mode: 'now' | 'daily';
    recipientKind: 'family' | 'phone';
    familyId: string;
    phone: string;
    offsets: number[];
    options: StarDayGiftOptions | null;
    optionsLoading: boolean;
    error: string;
  } | null>(null);

  // SMS recovery modal (F-03: NEVER auto-send SMS on open)
  const [smsModal, setSmsModal] = useState<{
    account: StarDayAccount;
    code: string;
    message: string;
    error: string;
    readyAt: number;
  } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const workingRef = useRef(false);
  const setWorkingSync = useCallback((next: boolean) => {
    workingRef.current = next;
    setWorking(next);
  }, []);

  const smsModalOpen = Boolean(smsModal);
  useEffect(() => {
    if (!smsModalOpen) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [smsModalOpen]);

  useEffect(
    () => () => {
      catalogAbortRef.current?.abort();
      catalogAbortRef.current = null;
    },
    [],
  );

  // F-02: /open is called ONLY when openPage=true (initial mount / explicit user refresh)
  const refresh = useRefreshQueue<boolean>(async (openPage = false) => {
    try {
      if (openPage) await openStarDayPage();
      const data = await fetchStarDayStatus();
      setModel(data);
    } catch (error) {
      setFeedback({
        type: 'error',
        text: error instanceof Error ? error.message : '星动日状态读取失败。',
      });
    } finally {
      setLoading(false);
    }
  });

  useEffect(() => {
    void refresh(true);
    return subscribeWindowEvents([WORKSPACE_EVENTS.accountsChanged, 'focus'], () => {
      void refresh(false);
    });
  }, [refresh]);

  useVisibilityPoll(() => {
    if (!workingRef.current) void refresh(false);
  }, 5000);

  const mutate = useCallback(
    async (action: () => Promise<void>, refreshAfter = true) => {
      if (workingRef.current) return;
      setWorkingSync(true);
      try {
        await action();
        if (refreshAfter) await refresh(false);
      } catch (error) {
        setFeedback({
          type: 'error',
          text: error instanceof Error ? error.message : '操作失败。',
        });
      } finally {
        setWorkingSync(false);
      }
    },
    [refresh, setWorkingSync],
  );

  const openReservationModal = (product: StarDayProduct) => {
    const eligibleIds = (model?.accounts ?? [])
      .filter((a) => a.status === 'active' && a.state !== 'login_required')
      .map((a) => a.id);
    setClaimModal({
      claimNow: false,
      product,
      products: model?.products ?? [],
      selectedProductKey: `${product.phase}:${product.id}`,
      selectedAccountIds: eligibleIds,
      offsets: [-50, 0, 50, 100, 150],
      catalogLoading: false,
      error: '',
    });
  };

  const openImmediateClaimModal = async (
    product: StarDayProduct | null = null,
    loginId: string | null = null,
  ) => {
    const eligibleIds = (model?.accounts ?? [])
      .filter(
        (a) =>
          a.status === 'active'
          && a.state !== 'login_required'
          && a.month_claimed !== true
          && (!loginId || a.id === loginId),
      )
      .map((a) => a.id);
    const initialList = loginId ? [] : model?.products ?? [];
    setClaimModal({
      claimNow: true,
      product,
      products: initialList,
      selectedProductKey: product
        ? `${product.phase}:${product.id}`
        : initialList[0]
          ? `${initialList[0].phase}:${initialList[0].id}`
          : '',
      selectedAccountIds: eligibleIds,
      offsets: [-50, 0, 50, 100, 150],
      catalogLoading: initialList.length === 0,
      error: '',
    });
    if (initialList.length === 0) {
      catalogAbortRef.current?.abort();
      const controller = new AbortController();
      catalogAbortRef.current = controller;
      try {
        const res = await fetchStarDayProducts(loginId ?? undefined, controller.signal);
        if (controller.signal.aborted) return;
        const list = res.products;
        setClaimModal((prev) =>
          prev
            ? {
                ...prev,
                products: list,
                selectedProductKey: product
                  ? `${product.phase}:${product.id}`
                  : list[0]
                    ? `${list[0].phase}:${list[0].id}`
                    : '',
                catalogLoading: false,
                error: list.length === 0 ? '官方当前暂无可选权益。' : '',
              }
            : null,
        );
      } catch (error) {
        if (controller.signal.aborted) return;
        setClaimModal((prev) =>
          prev
            ? {
                ...prev,
                catalogLoading: false,
                error: error instanceof Error ? error.message : '读取官方权益失败。',
              }
            : null,
        );
      } finally {
        if (catalogAbortRef.current === controller) {
          catalogAbortRef.current = null;
        }
      }
    }
  };

  const handleSubmitClaimModal = async () => {
    if (!claimModal || workingRef.current) return;
    const targetProduct = claimModal.claimNow
      ? claimModal.products.find((p) => `${p.phase}:${p.id}` === claimModal.selectedProductKey)
      : claimModal.product;
    if (!targetProduct) {
      setClaimModal((prev) => (prev ? { ...prev, error: '请选择要领取的权益。' } : null));
      return;
    }
    if (claimModal.selectedAccountIds.length === 0) {
      setClaimModal((prev) => (prev ? { ...prev, error: '请至少选择一个账号。' } : null));
      return;
    }
    setWorkingSync(true);
    try {
      const res = claimModal.claimNow
        ? await submitStarDayClaim({
            product_id: targetProduct.id,
            phase: targetProduct.phase,
            login_ids: claimModal.selectedAccountIds,
          })
        : await createStarDayJob({
            product_id: targetProduct.id,
            phase: targetProduct.phase,
            login_ids: claimModal.selectedAccountIds,
            offsets_ms: claimModal.offsets,
          });
      setClaimModal(null);
      setFeedback({ type: 'success', text: res.message });
      await refresh(false);
    } catch (error) {
      setClaimModal((prev) =>
        prev
          ? { ...prev, error: error instanceof Error ? error.message : '提交失败。' }
          : null,
      );
    } finally {
      setWorkingSync(false);
    }
  };

  const loadGiftOptionsForSource = async (sourceId: string) => {
    setGiftModal((prev) =>
      prev
        ? {
            ...prev,
            sourceId,
            recipientKind: 'family',
            familyId: '',
            options: null,
            optionsLoading: true,
            error: '',
          }
        : null,
    );
    try {
      const options = await fetchStarDayGiftOptions(sourceId);
      setGiftModal((prev) =>
        prev && prev.sourceId === sourceId ? { ...prev, options, optionsLoading: false } : prev,
      );
    } catch (error) {
      setGiftModal((prev) =>
        prev && prev.sourceId === sourceId
          ? {
              ...prev,
              optionsLoading: false,
              error: error instanceof Error ? error.message : '读取亲友列表失败。',
            }
          : prev,
      );
    }
  };

  const openGiftModal = async (
    product: StarDayProduct | null = null,
    loginId: string | null = null,
  ) => {
    if (working) return;
    let productsList = model?.products ?? [];
    if (productsList.length === 0) {
      try {
        productsList = (await fetchStarDayProducts()).products;
      } catch (error) {
        setFeedback({
          type: 'error',
          text: error instanceof Error ? error.message : '读取权益列表失败。',
        });
        return;
      }
    }
    const transferable = productsList.filter((p) => p.transferable);
    const donors = (model?.accounts ?? []).filter(
      (a) =>
        a.status === 'active'
        && a.state !== 'login_required'
        && a.state !== 'auth_failed'
        && a.month_claimed !== true
        && a.eligible !== false,
    );
    if (transferable.length === 0 || donors.length === 0) {
      setFeedback({
        type: 'error',
        text:
          transferable.length === 0
            ? '官方当前没有可赠送权益。'
            : '暂无可赠送账号，已领取账号不能再次使用本月机会。',
      });
      return;
    }
    const chosenDonor = donors.find((a) => a.id === loginId) ?? donors[0]!;
    const chosenProduct = product ?? transferable[0]!;
    setGiftModal({
      products: transferable,
      donors,
      productKey: `${chosenProduct.phase}:${chosenProduct.id}`,
      sourceId: chosenDonor.id,
      mode: 'now',
      recipientKind: 'family',
      familyId: '',
      phone: '',
      offsets: [-50, 0, 50, 100, 150],
      options: null,
      optionsLoading: true,
      error: '',
    });
    await loadGiftOptionsForSource(chosenDonor.id);
  };

  const handleSubmitGift = async () => {
    if (!giftModal || !giftModal.options || workingRef.current) return;
    const chosen = giftModal.products.find((p) => `${p.phase}:${p.id}` === giftModal.productKey);
    if (!chosen) return;
    setWorkingSync(true);
    try {
      const recipient =
        giftModal.recipientKind === 'phone'
          ? { kind: 'phone' as const, phone: giftModal.phone.trim() }
          : { kind: 'family' as const, id: giftModal.familyId };
      const res = await submitStarDayGift({
        product_id: chosen.id,
        phase: chosen.phase,
        login_ids: [giftModal.sourceId],
        recipient,
        mode: giftModal.mode,
        ...(giftModal.mode === 'daily' ? { offsets_ms: giftModal.offsets } : {}),
      });
      setGiftModal(null);
      setFeedback({ type: 'success', text: res.message });
      await refresh(false);
    } catch (error) {
      setGiftModal((prev) =>
        prev ? { ...prev, error: error instanceof Error ? error.message : '赠送失败。' } : null,
      );
    } finally {
      setWorkingSync(false);
    }
  };

  // F-03: Opens SMS recovery modal WITHOUT auto-sending SMS
  const openSmsModal = (account: StarDayAccount) => {
    setNow(Date.now());
    setSmsModal({
      account,
      code: '',
      message: '点击“获取验证码”主动发送星动日活动短信验证码，登录态最多复用 2 小时。',
      error: '',
      readyAt: 0,
    });
  };

  const handleSendStarSms = async () => {
    if (!smsModal || workingRef.current) return;
    setWorkingSync(true);
    try {
      const res = await sendStarDayLoginSms(smsModal.account.id);
      const ts = Date.now();
      setNow(ts);
      setSmsModal((prev) =>
        prev
          ? { ...prev, readyAt: ts + res.retry_after * 1000, message: res.message, error: '' }
          : null,
      );
    } catch (error) {
      setSmsModal((prev) =>
        prev ? { ...prev, error: error instanceof Error ? error.message : '发送失败。' } : null,
      );
    } finally {
      setWorkingSync(false);
    }
  };

  const handleSubmitStarSms = async () => {
    if (!smsModal || workingRef.current) return;
    setWorkingSync(true);
    try {
      const res = await submitStarDayLoginSms(smsModal.account.id, smsModal.code.trim());
      setSmsModal(null);
      setFeedback({ type: 'success', text: res.message });
      await refresh(false);
    } catch (error) {
      setSmsModal((prev) =>
        prev ? { ...prev, error: error instanceof Error ? error.message : '验证失败。' } : null,
      );
    } finally {
      setWorkingSync(false);
    }
  };

  const handleSaveSettings = async () => {
    if (workingRef.current) return;
    setWorkingSync(true);
    setSettingsError('');
    try {
      const res = await saveStarDaySettings({
        signin_enabled: signinEnabled,
        signin_time: signinTime,
        session_prepare_time: prepareTime,
      });
      setSettingsOpen(false);
      setFeedback({ type: 'success', text: res.message });
      await refresh(false);
    } catch (error) {
      setSettingsError(error instanceof Error ? error.message : '保存失败。');
    } finally {
      setWorkingSync(false);
    }
  };

  const filteredAccounts = useMemo(() => {
    const list = model?.accounts ?? [];
    const term = search.trim().toLowerCase();
    return list.filter((a) => {
      if (term && !`${a.name} ${a.phone_masked}`.toLowerCase().includes(term)) return false;
      if (filter === 'unclaimed') return a.month_claimed === false;
      if (filter === 'signed') return a.today_state === 'signed';
      if (filter === 'pending') return a.status === 'active' && a.today_state !== 'signed';
      if (filter === 'attention') {
        return (
          a.status !== 'active'
          || ['login_required', 'failed', 'auth_failed', 'rate_limited'].includes(a.state ?? '')
          || a.today_state === 'ineligible'
        );
      }
      return true;
    });
  }, [model, search, filter]);

  const accountColumns: TableColumnsType<StarDayAccount> = [
    {
      title: '账号',
      key: 'account',
      width: 165,
      render: (_, a) => (
        <Flex vertical gap={2}>
          <Text strong>{a.name || a.phone_masked}</Text>
          <Text type="secondary" className="tabular-nums" style={{ fontSize: 12 }}>
            {a.phone_masked}
          </Text>
        </Flex>
      ),
    },
    {
      title: '今日状态',
      key: 'today',
      width: 125,
      render: (_, a) => {
        const st =
          a.today_state === 'signed'
            ? 'signed'
            : a.status !== 'active' || a.state === 'login_required'
              ? 'login_required'
              : a.state === 'auth_failed'
                ? 'auth_failed'
                : a.state === 'rate_limited'
                  ? 'rate_limited'
                  : a.today_state;
        return renderStarTag(st);
      },
    },
    {
      title: '周期连签',
      key: 'days',
      width: 100,
      render: (_, a) => (
        <Text className="tabular-nums">
          {a.consecutive_days == null ? '—' : `${a.consecutive_days} 天`}
        </Text>
      ),
    },
    {
      title: '本月权益',
      key: 'benefit',
      width: 175,
      render: (_, a) => (
        <Flex vertical gap={2}>
          <div>
            {renderStarTag(
              a.month_claimed === true
                ? 'already_claimed'
                : a.month_claimed === false
                  ? 'pending'
                  : 'unknown',
              a.month_claimed === false ? '本月未领取' : undefined,
            )}
          </div>
          {a.month_claimed === true && (
            <Text type="secondary" style={{ fontSize: 11 }}>
              {a.benefit_name || (a.benefit_id ? `权益 ${a.benefit_id}` : '权益名称待查询')}
              {a.benefit_recipient ? ` · 赠予 ${a.benefit_recipient}` : ''}
            </Text>
          )}
        </Flex>
      ),
    },
    {
      title: '下次执行 / 限制',
      key: 'next',
      width: 175,
      render: (_, a) => {
        if (a.status !== 'active' || a.state === 'login_required') {
          return <Text type="secondary" style={{ fontSize: 12 }}>重新登录后检查</Text>;
        }
        if (a.retry_at) {
          return (
            <Flex vertical gap={2}>
              <Text className="tabular-nums" style={{ fontSize: 12 }}>
                {formatBeijingTime(a.retry_at)}
              </Text>
              <Text type="warning" style={{ fontSize: 11 }}>
                {a.retry_reason === 'rate_limited'
                  ? '限流后暂停自动重试'
                  : a.retry_reason === 'ineligible'
                    ? '资格每日检查一次'
                    : '认证每日检查一次'}
              </Text>
            </Flex>
          );
        }
        return (
          <Text type="secondary" className="tabular-nums" style={{ fontSize: 12 }}>
            {model?.settings.signin_enabled ? formatBeijingTime(a.next_run_at) : '未开启'}
          </Text>
        );
      },
    },
    {
      title: '结果',
      dataIndex: 'message',
      key: 'message',
      ellipsis: true,
      render: (msg?: string) => (
        <Text type="secondary" style={{ fontSize: 12 }}>
          {msg || '—'}
        </Text>
      ),
    },
    {
      title: '操作',
      key: 'actions',
      width: 155,
      render: (_, a) => {
        const signDisabled =
          working
          || a.state === 'running'
          || a.state === 'auth_failed'
          || a.status !== 'active'
          || a.state === 'login_required'
          || a.today_state === 'signed'
          || a.today_state === 'ineligible';
        const claimDisabled =
          working
          || a.state === 'running'
          || a.state === 'auth_failed'
          || a.status !== 'active'
          || a.state === 'login_required'
          || a.today_state === 'ineligible';

        const menuItems: MenuProps['items'] = [];
        if (a.status === 'active') {
          menuItems.push({
            key: 'sms',
            label: '短信登录恢复',
            disabled: working || a.state !== 'auth_failed',
            onClick: () => openSmsModal(a),
          });
        }
        if (a.status === 'active' && a.state !== 'auth_failed' && a.retry_at) {
          menuItems.push({
            key: 'recheck',
            label: '重新检查',
            disabled: working,
            onClick: () =>
              void mutate(async () => {
                const res = await recheckStarDayAccounts([a.id]);
                setFeedback({ type: 'success', text: res.message });
              }),
          });
        }
        if (a.month_claimed !== true) {
          menuItems.push(
            {
              key: 'claim',
              label: '立即领取权益',
              disabled: claimDisabled,
              onClick: () => void openImmediateClaimModal(null, a.id),
            },
            {
              key: 'gift',
              label: '赠送权益',
              disabled: claimDisabled,
              onClick: () => void openGiftModal(null, a.id),
            },
          );
        }
        menuItems.push({
          key: 'records',
          label: '执行记录',
          onClick: () =>
            setRecordsDrawer({
              title: `${a.name || a.phone_masked} · 执行记录`,
              items: [...(a.history ?? [])].reverse(),
            }),
        });
        if (a.status !== 'active' || a.state === 'login_required') {
          menuItems.push({
            key: 'relogin',
            label: '共享账号重新登录',
            onClick: () => openAccountManager({ reloginId: a.id }),
          });
        }

        return (
          <Space size={4}>
            <Button
              size="small"
              type="primary"
              disabled={signDisabled}
              onClick={() =>
                void mutate(async () => {
                  const res = await triggerStarDaySignin([a.id]);
                  setFeedback({ type: 'success', text: res.message });
                })
              }
            >
              签到
            </Button>
            <Dropdown menu={{ items: menuItems }} trigger={['click']}>
              <Button size="small" icon={<DownOutlined />} iconPlacement="end">
                更多
              </Button>
            </Dropdown>
          </Space>
        );
      },
    },
  ];

  const productColumns: TableColumnsType<StarDayProduct> = [
    { title: '权益名称', dataIndex: 'name', key: 'name', render: (v: string) => <Text strong>{v}</Text> },
    { title: '组别', dataIndex: 'phase', key: 'phase', width: 90, render: (v) => `第 ${v} 组` },
    {
      title: '库存',
      dataIndex: 'stock',
      key: 'stock',
      width: 115,
      render: (stock?: number | null) =>
        stock == null ? '以官方为准' : stock >= 100 ? '已领完' : `已领 ${stock}%`,
    },
    {
      title: '等级要求',
      dataIndex: 'level_description',
      key: 'level',
      render: (v?: string) => v || '按账号全球通等级校验',
    },
    {
      title: '操作',
      key: 'actions',
      width: 220,
      render: (_, p) => (
        <Space size={6} wrap>
          <Button
            size="small"
            type="primary"
            disabled={working}
            onClick={() => void openImmediateClaimModal(p)}
          >
            立即领取
          </Button>
          <Button
            size="small"
            icon={<ThunderboltOutlined />}
            disabled={working}
            onClick={() => openReservationModal(p)}
          >
            预约抢购
          </Button>
          {p.transferable ? (
            <Button
              size="small"
              icon={<GiftOutlined />}
              disabled={working}
              onClick={() => void openGiftModal(p)}
            >
              赠送
            </Button>
          ) : (
            <Text type="secondary" style={{ fontSize: 12 }}>
              不可赠送
            </Text>
          )}
        </Space>
      ),
    },
  ];

  const jobColumns: TableColumnsType<StarDayJob> = [
    {
      title: '目标权益',
      key: 'name',
      render: (_, j) => (
        <Text strong>
          {j.product_name} · {j.login_ids?.length ?? 0} 个账号
          {j.is_gift ? ` · 赠予 ${j.recipient_label || ''}` : ''}
        </Text>
      ),
    },
    {
      title: '计划时间',
      key: 'time',
      width: 210,
      render: (_, j) => (
        <Text className="tabular-nums ws-nowrap" style={{ fontSize: 12 }}>
          {j.immediate ? '立即 · ' : '下次 · '}
          {formatBeijingTime(j.at)}
          {j.immediate ? '' : ' · 每日 10:00'}
        </Text>
      ),
    },
    {
      title: '模式与偏移',
      key: 'mode',
      render: (_, j) => (
        <Text type="secondary" style={{ fontSize: 12 }}>
          {j.immediate
            ? j.is_gift
              ? '赠送权益 · 单账号一次'
              : '手动领取 · 每账号一次'
            : `${j.burst_count ?? j.offsets_ms?.length ?? 0} 轮 · ${(j.offsets_ms ?? []).join('、')} ms`}
        </Text>
      ),
    },
    { title: '状态', dataIndex: 'state', key: 'state', width: 100, render: (s: string) => renderStarTag(s) },
    {
      title: '操作',
      key: 'actions',
      width: 150,
      render: (_, j) => (
        <Space size={6}>
          <Button
            size="small"
            icon={<HistoryOutlined />}
            onClick={() =>
              setRecordsDrawer({
                title: `${j.product_name} · 抢购记录`,
                items: Object.values(j.results ?? {}),
              })
            }
          >
            记录
          </Button>
          <Button
            size="small"
            danger
            disabled={working}
            onClick={() =>
              void mutate(async () => {
                await stopStarDayJob(j.id);
                setFeedback({ type: 'success', text: '任务已停止并从列表移除。' });
              })
            }
          >
            {j.enabled ? '停止' : '删除'}
          </Button>
        </Space>
      ),
    },
  ];

  const clock = model?.calibration;
  const clockSummary =
    clock?.state === 'ready'
      ? `已校时 · 服务器偏差 ${clock.offset_ms > 0 ? '+' : ''}${clock.offset_ms.toFixed(1)} ms (±${clock.uncertainty_ms} ms)`
      : clock?.state === 'running'
        ? '正在统一校准，所有账号共用同一结果…'
        : clock?.state === 'failed'
          ? `校准未完成：${clock.message || ''}`
          : '预约执行前自动统一校准，所有账号共用';

  const smsWait = smsModal ? Math.max(0, Math.ceil((smsModal.readyAt - now) / 1000)) : 0;

  return (
    <WorkspaceShell title="星动日">
      <Flex vertical gap={16}>
        <Flex align="center" justify="space-between" wrap gap={12}>
          <div>
            <Title level={4} style={{ margin: 0 }}>
              星动日
            </Title>
            <Text type="secondary">
              {model?.settings.signin_enabled
                ? `每日 ${model.settings.signin_time} 起自动签到 · 凭据准备 ${model.settings.session_prepare_time || '09:30'}`
                : '自动签到已关闭'}{' '}
              · {clockSummary}
            </Text>
          </div>
          <Space wrap>
            <Button
              icon={<ReloadOutlined />}
              loading={loading}
              onClick={() => void refresh(true)}
            >
              刷新
            </Button>
            <Button
              icon={<ClockCircleOutlined />}
              disabled={working || clock?.state === 'running'}
              onClick={() =>
                void mutate(async () => {
                  const res = await calibrateStarDay();
                  setFeedback({
                    type: res.state === 'failed' ? 'error' : 'success',
                    text:
                      res.state === 'ready'
                        ? '统一时间校准完成，所有账号共用。'
                        : res.message || '正在统一校准。',
                  });
                })
              }
            >
              统一校时
            </Button>
            <Button
              icon={<SettingOutlined />}
              disabled={working || !model}
              onClick={() => {
                if (!model) return;
                setSigninEnabled(model.settings.signin_enabled);
                setSigninTime(model.settings.signin_time || '00:01');
                setPrepareTime(model.settings.session_prepare_time || '09:30');
                setSettingsError('');
                setSettingsOpen(true);
              }}
            >
              自动设置
            </Button>
            <Button
              type="primary"
              icon={<PlayCircleOutlined />}
              disabled={working || !(model?.accounts ?? []).some((a) => a.status === 'active')}
              onClick={() =>
                void mutate(async () => {
                  const res = await triggerStarDaySignin();
                  setFeedback({ type: 'success', text: res.message });
                })
              }
            >
              一键签到
            </Button>
          </Space>
        </Flex>

        {model?.warning && <Alert type="warning" showIcon title={model.warning} />}
        {feedback && <Alert type={feedback.type} showIcon title={feedback.text} />}

        <Card size="small">
          <Tabs
            activeKey={activeTab}
            onChange={setActiveTab}
            items={[
              {
                key: 'accounts',
                label: `账号签到与状态 (${model?.accounts.length ?? 0})`,
                children: (
                  <Flex vertical gap={12}>
                    <Flex align="center" justify="space-between" wrap gap={8}>
                      <Space wrap>
                        <Input
                          size="small"
                          allowClear
                          prefix={<SearchOutlined />}
                          placeholder="搜索账号备注或手机号"
                          style={{ width: 200 }}
                          value={search}
                          onChange={(event) => setSearch(event.target.value)}
                        />
                        <Select
                          size="small"
                          style={{ width: 150 }}
                          value={filter}
                          onChange={setFilter}
                          options={[
                            { value: 'all', label: '全部账号' },
                            { value: 'pending', label: '今日待签到' },
                            { value: 'signed', label: '今日已签到' },
                            { value: 'unclaimed', label: '本月未领权益' },
                            { value: 'attention', label: '需关注' },
                          ]}
                        />
                      </Space>
                      <Text type="secondary" style={{ fontSize: 12 }} className="tabular-nums">
                        显示 {filteredAccounts.length} / {model?.accounts.length ?? 0} · 今日已签{' '}
                        {(model?.accounts ?? []).filter((a) => a.today_state === 'signed').length} 个
                      </Text>
                    </Flex>

                    <Table
                      rowKey="id"
                      size="small"
                      tableLayout="fixed"
                      loading={loading}
                      columns={accountColumns}
                      dataSource={filteredAccounts}
                      pagination={false}
                      scroll={{ x: 960 }}
                      locale={{
                        emptyText: (
                          <Empty
                            image={Empty.PRESENTED_IMAGE_SIMPLE}
                            description="暂无符合条件的账号"
                          />
                        ),
                      }}
                    />
                  </Flex>
                ),
              },
              {
                key: 'benefits',
                label: `每月权益与抢购 (${model?.jobs.length ?? 0})`,
                children: (
                  <Flex vertical gap={16}>
                    <Card
                      size="small"
                      title="当期权益列表"
                      extra={
                        <Button
                          size="small"
                          icon={<ReloadOutlined />}
                          disabled={working}
                          onClick={() =>
                            void mutate(async () => {
                              const res = await fetchStarDayProducts();
                              setModel((prev) =>
                                prev ? { ...prev, products: res.products } : prev,
                              );
                              setFeedback({ type: 'success', text: '官方权益列表已更新。' });
                            }, false)
                          }
                        >
                          刷新权益
                        </Button>
                      }
                    >
                      <Table
                        rowKey={(row) => `${row.phase}:${row.id}`}
                        size="small"
                        tableLayout="fixed"
                        columns={productColumns}
                        dataSource={model?.products ?? []}
                        pagination={false}
                        scroll={{ x: 720 }}
                        locale={{
                          emptyText: (
                            <Empty
                              image={Empty.PRESENTED_IMAGE_SIMPLE}
                              description="点击“刷新权益”读取官方当期权益列表"
                            />
                          ),
                        }}
                      />
                    </Card>

                    <Card size="small" title="抢购预约与领取任务">
                      <Table
                        rowKey="id"
                        size="small"
                        tableLayout="fixed"
                        columns={jobColumns}
                        dataSource={[...(model?.jobs ?? [])].reverse()}
                        pagination={false}
                        scroll={{ x: 760 }}
                        locale={{
                          emptyText: (
                            <Empty
                              image={Empty.PRESENTED_IMAGE_SIMPLE}
                              description="暂无领取任务，可从上方选择权益立即领取或预约抢购。"
                            />
                          ),
                        }}
                      />
                    </Card>
                  </Flex>
                ),
              },
            ]}
          />
        </Card>
      </Flex>

      <Modal
        open={settingsOpen}
        title="星动日自动设置"
        okText="保存设置"
        cancelText="取消"
        confirmLoading={working}
        onOk={() => void handleSaveSettings()}
        onCancel={() => {
          if (!working) setSettingsOpen(false);
        }}
      >
        <Flex vertical gap={12}>
          <Flex align="center" justify="space-between">
            <Text strong>开启每日自动签到</Text>
            <Switch checked={signinEnabled} onChange={setSigninEnabled} />
          </Flex>
          <div>
            <Text style={{ display: 'block', marginBottom: 4 }}>自动签到开始时间（北京时间）</Text>
            <Input
              type="time"
              value={signinTime}
              onChange={(event) => setSigninTime(event.target.value)}
            />
          </div>
          <div>
            <Text style={{ display: 'block', marginBottom: 4 }}>
              每日凭据准备时间（08:00 — 10:00，默认 09:30）
            </Text>
            <Input
              type="time"
              min="08:00"
              max="10:00"
              value={prepareTime}
              onChange={(event) => setPrepareTime(event.target.value)}
            />
          </div>
          {settingsError && <Alert type="error" showIcon title={settingsError} />}
        </Flex>
      </Modal>

      <Modal
        open={claimModal !== null}
        title={claimModal?.claimNow ? '立即领取权益' : '配置每月权益抢购预约'}
        okText={claimModal?.claimNow ? '确认立即领取' : '启用自动领取'}
        cancelText="取消"
        confirmLoading={working}
        okButtonProps={{
          disabled:
            working
            || !claimModal
            || claimModal.selectedAccountIds.length === 0
            || (claimModal.claimNow && !claimModal.selectedProductKey),
        }}
        onOk={() => void handleSubmitClaimModal()}
        onCancel={() => {
          catalogAbortRef.current?.abort();
          if (!working) setClaimModal(null);
        }}
      >
        {claimModal && (
          <Flex vertical gap={12}>
            <Text type="secondary">
              {claimModal.claimNow
                ? '先核对官方本月领取记录；已领取的账号不重复提交，未领取的账号各尝试一次。'
                : '每天北京时间 10:00 对未成功账号开抢，直到当月成功；下个月自动继续。'}
            </Text>

            {claimModal.claimNow ? (
              <div>
                <Text style={{ display: 'block', marginBottom: 4 }}>选择权益</Text>
                <Select
                  style={{ width: '100%' }}
                  loading={claimModal.catalogLoading}
                  value={claimModal.selectedProductKey || undefined}
                  placeholder={claimModal.catalogLoading ? '正在读取官方权益…' : '请选择权益'}
                  options={claimModal.products.map((p) => ({
                    value: `${p.phase}:${p.id}`,
                    label: `${p.name} · 第 ${p.phase} 组 · ${
                      p.stock == null ? '库存以官方为准' : p.stock >= 100 ? '已领完' : `已领 ${p.stock}%`
                    }`,
                  }))}
                  onChange={(value) =>
                    setClaimModal((prev) => (prev ? { ...prev, selectedProductKey: value } : null))
                  }
                />
              </div>
            ) : (
              <Text strong>目标权益：{claimModal.product?.name}</Text>
            )}

            <div>
              <Text strong style={{ display: 'block', marginBottom: 6 }}>
                参与账号（已选 {claimModal.selectedAccountIds.length} 个）
              </Text>
              <Checkbox.Group
                value={claimModal.selectedAccountIds}
                onChange={(vals) =>
                  setClaimModal((prev) =>
                    prev ? { ...prev, selectedAccountIds: vals.map(String) } : null,
                  )
                }
              >
                <Flex vertical gap={4}>
                  {(model?.accounts ?? []).map((a) => {
                    const disabled =
                      a.status !== 'active'
                      || a.state === 'login_required'
                      || (claimModal.claimNow && a.month_claimed === true);
                    return (
                      <Checkbox key={a.id} value={a.id} disabled={disabled}>
                        {a.name || a.phone_masked} · {a.phone_masked}
                        {disabled
                          ? a.month_claimed
                            ? '（本月已领取）'
                            : '（需要重新登录）'
                          : ''}
                      </Checkbox>
                    );
                  })}
                </Flex>
              </Checkbox.Group>
            </div>

            {!claimModal.claimNow && (
              <OffsetsEditor
                values={claimModal.offsets}
                disabled={working}
                onChange={(offsets) =>
                  setClaimModal((prev) => (prev ? { ...prev, offsets } : null))
                }
              />
            )}

            {claimModal.error && <Alert type="error" showIcon title={claimModal.error} />}
          </Flex>
        )}
      </Modal>

      <Modal
        open={giftModal !== null}
        title="赠送星动日权益"
        okText={giftModal?.mode === 'daily' ? '确认并启用抢购赠送' : '确认赠送'}
        cancelText="取消"
        confirmLoading={working}
        okButtonProps={{
          disabled:
            working
            || !giftModal
            || !giftModal.options
            || giftModal.optionsLoading
            || (giftModal.recipientKind === 'family'
              ? !giftModal.familyId
              : !/^1[3-9]\d{9}$/.test(giftModal.phone.trim())),
        }}
        onOk={() => void handleSubmitGift()}
        onCancel={() => {
          if (!working) setGiftModal(null);
        }}
      >
        {giftModal && (
          <Flex vertical gap={12}>
            <div>
              <Text style={{ display: 'block', marginBottom: 4 }}>来源账号</Text>
              <Select
                style={{ width: '100%' }}
                disabled={working || giftModal.optionsLoading}
                value={giftModal.sourceId}
                options={giftModal.donors.map((a) => ({
                  value: a.id,
                  label: `${a.name || a.phone_masked} · ${a.phone_masked}`,
                }))}
                onChange={(id) => void loadGiftOptionsForSource(id)}
              />
            </div>

            <div>
              <Text style={{ display: 'block', marginBottom: 4 }}>赠送权益</Text>
              <Select
                style={{ width: '100%' }}
                value={giftModal.productKey}
                options={giftModal.products.map((p) => ({
                  value: `${p.phase}:${p.id}`,
                  label: `${p.name} · 第 ${p.phase} 组`,
                }))}
                onChange={(value) =>
                  setGiftModal((prev) => (prev ? { ...prev, productKey: value } : null))
                }
              />
            </div>

            <div>
              <Text style={{ display: 'block', marginBottom: 4 }}>赠送方式</Text>
              <Select
                style={{ width: '100%' }}
                value={giftModal.mode}
                options={[
                  { value: 'now', label: '立即赠送' },
                  { value: 'daily', label: '每日 10:00 抢购赠送' },
                ]}
                onChange={(value) =>
                  setGiftModal((prev) => (prev ? { ...prev, mode: value } : null))
                }
              />
            </div>

            <div>
              <Text style={{ display: 'block', marginBottom: 4 }}>接收人类型</Text>
              <Select
                style={{ width: '100%' }}
                value={giftModal.recipientKind}
                options={[
                  { value: 'family', label: '亲友号码' },
                  ...(giftModal.options?.can_send_other
                    ? [{ value: 'phone', label: '其他中国移动号码（卓越卡）' }]
                    : []),
                ]}
                onChange={(value) =>
                  setGiftModal((prev) =>
                    prev ? { ...prev, recipientKind: value as 'family' | 'phone' } : null,
                  )
                }
              />
            </div>

            {giftModal.recipientKind === 'family' ? (
              <div>
                <Text style={{ display: 'block', marginBottom: 4 }}>接收亲友</Text>
                <Select
                  style={{ width: '100%' }}
                  loading={giftModal.optionsLoading}
                  placeholder="请选择接收亲友"
                  value={giftModal.familyId || undefined}
                  options={(giftModal.options?.family ?? []).map((m) => ({
                    value: m.id,
                    label: `${m.name} · ${m.phone_masked}`,
                  }))}
                  onChange={(value) =>
                    setGiftModal((prev) => (prev ? { ...prev, familyId: value } : null))
                  }
                />
              </div>
            ) : (
              <div>
                <Text style={{ display: 'block', marginBottom: 4 }}>中国移动手机号</Text>
                <Input
                  maxLength={11}
                  placeholder="输入 11 位中国移动手机号"
                  value={giftModal.phone}
                  onChange={(event) =>
                    setGiftModal((prev) =>
                      prev
                        ? { ...prev, phone: event.target.value.replace(/\D/g, '').slice(0, 11) }
                        : null,
                    )
                  }
                />
              </div>
            )}

            {giftModal.mode === 'daily' && (
              <OffsetsEditor
                values={giftModal.offsets}
                disabled={working}
                onChange={(offsets) =>
                  setGiftModal((prev) => (prev ? { ...prev, offsets } : null))
                }
              />
            )}

            {giftModal.error && <Alert type="error" showIcon title={giftModal.error} />}
          </Flex>
        )}
      </Modal>

      <Modal
        open={smsModal !== null}
        title="星动日活动短信登录恢复"
        okText="提交登录"
        cancelText="取消"
        confirmLoading={working}
        okButtonProps={{
          disabled: working || !smsModal || !/^\d{6}$/.test(smsModal.code.trim()),
        }}
        onOk={() => void handleSubmitStarSms()}
        onCancel={() => {
          if (!working) setSmsModal(null);
        }}
      >
        {smsModal && (
          <Flex vertical gap={12}>
            <Text strong>
              {smsModal.account.name || smsModal.account.phone_masked} ·{' '}
              {smsModal.account.phone_masked}
            </Text>
            <Space.Compact style={{ width: '100%' }}>
              <Input
                inputMode="numeric"
                maxLength={6}
                placeholder="输入 6 位短信验证码"
                disabled={working}
                value={smsModal.code}
                onChange={(event) =>
                  setSmsModal((prev) =>
                    prev
                      ? { ...prev, code: event.target.value.replace(/\D/g, '').slice(0, 6) }
                      : null,
                  )
                }
              />
              <Button
                disabled={working || smsWait > 0}
                onClick={() => void handleSendStarSms()}
              >
                {smsWait > 0 ? `${smsWait} 秒后重新获取` : '获取验证码'}
              </Button>
            </Space.Compact>
            {smsModal.message && <Alert type="info" showIcon title={smsModal.message} />}
            {smsModal.error && <Alert type="error" showIcon title={smsModal.error} />}
          </Flex>
        )}
      </Modal>

      <Drawer
        open={recordsDrawer !== null}
        title={recordsDrawer?.title || '执行记录'}
        size={560}
        onClose={() => setRecordsDrawer(null)}
        destroyOnHidden
      >
        {!recordsDrawer || recordsDrawer.items.length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无执行记录。" />
        ) : (
          <Flex vertical gap={10}>
            {recordsDrawer.items.map((item, idx) => (
              <Card key={idx} size="small" title={formatBeijingTime(item.time)}>
                <Flex vertical gap={6}>
                  <Text>
                    {item.account_name ? `${item.account_name} · ` : ''}
                    {item.message || '暂无结果'}
                  </Text>
                  {item.attempts && item.attempts.length > 0 && (
                    <Collapse
                      size="small"
                      items={[
                        {
                          key: 'attempts',
                          label: `查看 ${item.attempts.length} 次请求记录`,
                          children: (
                            <ol style={{ margin: 0, paddingInlineStart: 18, fontSize: 12 }}>
                              {item.attempts.map((a, aIdx) => (
                                <li key={aIdx}>
                                  第 {a.index} 轮（{a.planned_offset_ms ?? 0} 毫秒） ·{' '}
                                  {formatBeijingTime(a.sent_at)} · {a.message}
                                </li>
                              ))}
                            </ol>
                          ),
                        },
                      ]}
                    />
                  )}
                </Flex>
              </Card>
            ))}
          </Flex>
        )}
      </Drawer>
    </WorkspaceShell>
  );
}
