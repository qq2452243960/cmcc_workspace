import { ReloadOutlined, SearchOutlined } from '@ant-design/icons';
import {
  Alert,
  App,
  Button,
  Card,
  Collapse,
  Descriptions,
  Empty,
  Flex,
  Grid,
  Input,
  Modal,
  Segmented,
  Select,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd';
import type { TableColumnsType } from 'antd';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  fetchCouponNotices,
  fetchCouponPending,
  fetchCouponsAccounts,
  fetchCouponsList,
} from '../../api/coupons';
import type {
  CouponItem,
  CouponNoticesResponse,
  PendingCouponOrder,
} from '../../api/coupons';
import type { AccountPublic, CouponReminderAccount } from '../../api/types';
import { AccountRail } from '../../components/AccountRail';
import { ApiError } from '../../core/http';
import { WORKSPACE_EVENTS, openAccountManager, subscribeWindowEvents } from '../../core/events';
import { useRefreshQueue } from '../../shell/hooks/useRefreshQueue';
import { WorkspaceShell } from '../../shell/WorkspaceShell';
import { CouponUseModal } from './CouponUseModal';
import type { CouponModalMode } from './CouponUseModal';

const { Paragraph, Text, Title } = Typography;

const CATEGORIES: Record<string, string> = { fee: '话费券', flow: '流量券', other: '其他卡券' };
const COUPON_STATES: Record<string, string> = {
  available: '可使用',
  used: '已使用',
  expired: '已过期',
  unavailable: '不可使用',
  invalid: '已失效',
  '官方状态 9': '已锁定／占用',
};
const USE_NAMES: Record<string, string> = {
  exchange: '兑换话费',
  recharge: '充值使用',
  rights: '兑换流量',
  flow: '兑换流量',
};
const LOGIN_REQUIRED_CODES = new Set([
  'ALIPAY_RELOGIN_REQUIRED',
  'APP_LOGIN_REQUIRED',
  'APP_SESSION_EXPIRED',
  'COUPON_LOGIN_REQUIRED',
  '500003',
  '531022',
]);

function formatDate(value?: string | number | null): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}

function amountText(item: CouponItem): string {
  return item.amount ? `${item.amount}${item.unit || ''}` : '—';
}

export function CouponsPage() {
  const { message } = App.useApp();
  const screens = Grid.useBreakpoint();
  const isCompact = screens.md === false;
  const [accounts, setAccounts] = useState<AccountPublic[]>([]);
  const [reminderCounts, setReminderCounts] = useState<Record<string, CouponReminderAccount>>({});
  const [loginId, setLoginId] = useState('');
  const [couponState, setCouponState] = useState<'available' | 'history'>('available');
  const [sort, setSort] = useState('default');
  const [availableSort, setAvailableSort] = useState('default');
  const [category, setCategory] = useState('all');
  const [search, setSearch] = useState('');

  const [items, setItems] = useState<CouponItem[]>([]);
  const [pendingOrders, setPendingOrders] = useState<PendingCouponOrder[]>([]);
  const [page, setPage] = useState(0);
  const [total, setTotal] = useState<number | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [queryFailed, setQueryFailed] = useState(false);
  const [reloginNeeded, setReloginNeeded] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [syncText, setSyncText] = useState('选择账号后查询卡券。');
  const [notices, setNotices] = useState<CouponNoticesResponse | null>(null);

  const [detailItem, setDetailItem] = useState<CouponItem | null>(null);
  const [modalMode, setModalMode] = useState<CouponModalMode | null>(null);

  const loginIdRef = useRef(loginId);
  loginIdRef.current = loginId;
  const accountsRef = useRef(accounts);
  accountsRef.current = accounts;
  const stateRef = useRef(couponState);
  stateRef.current = couponState;
  const sortRef = useRef(sort);
  sortRef.current = sort;
  const mountedRef = useRef(true);
  const requestVersionRef = useRef(0);
  const reminderGenRef = useRef(0);
  const reminderQueriesRef = useRef(
    new Map<string, { revision?: number; loading: boolean }>(),
  );
  const pendingTimerRef = useRef<number | null>(null);
  const modalOpenRef = useRef(false);
  modalOpenRef.current = modalMode !== null;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestVersionRef.current += 1;
      reminderGenRef.current += 1;
      if (pendingTimerRef.current !== null) {
        window.clearTimeout(pendingTimerRef.current);
        pendingTimerRef.current = null;
      }
    };
  }, []);

  const applyAccount = useCallback((acc: AccountPublic | undefined, accountId: string): boolean => {
    if (!acc || acc.id !== accountId) return true;
    const current = accountsRef.current.find((item) => item.id === accountId);
    if (
      current
      && ((acc.credential_revision ?? 0) < (current.credential_revision ?? 0)
        || (acc.credential_revision === current.credential_revision
          && Number(acc.checked_at ?? 0) < Number(current.checked_at ?? 0)))
    ) {
      return false;
    }
    setAccounts((prev) => {
      const idx = prev.findIndex((item) => item.id === accountId);
      if (idx === -1) return prev;
      const item = prev[idx]!;
      if (
        (acc.credential_revision ?? 0) < (item.credential_revision ?? 0)
        || (acc.credential_revision === item.credential_revision
          && Number(acc.checked_at ?? 0) < Number(item.checked_at ?? 0))
      ) {
        return prev;
      }
      if (
        item.credential_revision === acc.credential_revision
        && item.status === acc.status
        && item.checked_at === acc.checked_at
        && item.message === acc.message
        && item.name === acc.name
        && item.phone_masked === acc.phone_masked
        && item.logged_in === acc.logged_in
      ) {
        return prev;
      }
      const next = prev.slice();
      next[idx] = acc;
      return next;
    });
    return true;
  }, []);

  const updateReminder = useCallback(
    (accountId: string, reminder?: CouponReminderAccount) => {
      if (!reminder) return;
      setReminderCounts((prev) => ({ ...prev, [accountId]: reminder }));
      window.dispatchEvent(new CustomEvent(WORKSPACE_EVENTS.couponRemindersChanged));
    },
    [],
  );

  const schedulePendingExpiry = useCallback((orders: PendingCouponOrder[], accountId: string, ver: number) => {
    if (pendingTimerRef.current !== null) {
      window.clearTimeout(pendingTimerRef.current);
      pendingTimerRef.current = null;
    }
    if (!mountedRef.current || ver !== requestVersionRef.current) return;
    const now = Date.now();
    const stamped = orders.map((order) => ({
      ...order,
      _deadline:
        order._deadline !== undefined
          ? order._deadline
          : typeof order.expires_in === 'number'
            ? now + order.expires_in * 1000
            : null,
    }));
    setPendingOrders(stamped);
    const deadlines = stamped
      .map((o) => o._deadline)
      .filter((d): d is number => typeof d === 'number');
    if (deadlines.length === 0) return;
    const delay = Math.max(0, Math.ceil(Math.min(...deadlines) - now));
    pendingTimerRef.current = window.setTimeout(async () => {
      pendingTimerRef.current = null;
      if (!mountedRef.current || accountId !== loginIdRef.current || ver !== requestVersionRef.current) return;
      const alive = stamped.filter((o) => o._deadline == null || o._deadline > Date.now());
      schedulePendingExpiry(alive, accountId, ver);
      try {
        const res = await fetchCouponPending(accountId);
        if (mountedRef.current && accountId === loginIdRef.current && ver === requestVersionRef.current) {
          schedulePendingExpiry(res.pending_orders, accountId, ver);
        }
      } catch {
        // Local expiry already applied
      }
    }, delay);
  }, []);

  const loadNotices = useCallback(async (ver: number) => {
    try {
      const res = await fetchCouponNotices();
      if (!mountedRef.current || ver !== requestVersionRef.current) return;
      setNotices(res);
    } catch {
      // Ignore secondary notice errors
    }
  }, []);

  const loadCards = useCallback(
    async (
      targetId: string,
      opts: { more?: boolean; nextState?: 'available' | 'history'; nextSort?: string; nextPage?: number } = {},
    ) => {
      if (!mountedRef.current) return;
      const more = opts.more ?? false;
      const activeState = opts.nextState ?? stateRef.current;
      const activeSort = opts.nextSort ?? sortRef.current;
      const nextPage = opts.nextPage ?? (more ? page + 1 : 1);
      const selected = accountsRef.current.find((a) => a.id === targetId);
      const ver = ++requestVersionRef.current;
      if (!more) {
        setItems([]);
        schedulePendingExpiry([], targetId, ver);
        setPage(0);
        setTotal(null);
        setHasMore(false);
        setQueryFailed(false);
        setReloginNeeded(false);
        setFeedback('');
        setNotices(null);
      }
      if (!selected) {
        setLoading(false);
        setSyncText('请选择账号后查询卡券。');
        return;
      }
      setLoading(true);
      setSyncText(more ? '正在加载更多卡券…' : '正在查询卡券，请稍候…');
      try {
        if (!more) {
          const pend = await fetchCouponPending(targetId);
          if (!mountedRef.current || ver !== requestVersionRef.current) return;
          applyAccount(pend.account, targetId);
          schedulePendingExpiry(pend.pending_orders, targetId, ver);
        }
        const result = await fetchCouponsList({
          loginId: targetId,
          state: activeState,
          page: nextPage,
          sort: activeSort,
        });
        if (!mountedRef.current || ver !== requestVersionRef.current) return;
        applyAccount(result.account, targetId);
        if (activeState === 'available') {
          reminderQueriesRef.current.set(selected.id, {
            revision: selected.credential_revision,
            loading: false,
          });
        }
        updateReminder(selected.id, result.reminder);
        setItems((prev) => (more ? [...prev, ...result.items] : result.items));
        schedulePendingExpiry(result.pending_orders ?? [], targetId, ver);
        setPage(result.page);
        setTotal(result.total);
        setHasMore(result.has_more);
        setQueryFailed(false);
        setReloginNeeded(false);
        setNotices(null);
        setSyncText(`北京时间 · 最近查询 ${formatDate(Date.now())}`);
      } catch (error) {
        if (!mountedRef.current || ver !== requestVersionRef.current) return;
        if (error instanceof ApiError) {
          const applied = applyAccount(
            error.data.account as AccountPublic | undefined,
            targetId,
          );
          if (applied && LOGIN_REQUIRED_CODES.has(error.code) && !modalOpenRef.current) {
            setReloginNeeded(true);
          }
        }
        setQueryFailed(true);
        setFeedback(error instanceof Error ? error.message : '查询失败。');
        if (!more) setSyncText('查询未完成，点击“刷新卡券”重试。');
        void loadNotices(ver);
      } finally {
        if (mountedRef.current && ver === requestVersionRef.current) setLoading(false);
      }
    },
    [applyAccount, loadNotices, page, schedulePendingExpiry, updateReminder],
  );

  const probeOtherReminders = useCallback(
    async (list: AccountPublic[], activeId: string, force: boolean) => {
      if (!mountedRef.current) return;
      const gen = ++reminderGenRef.current;
      const known = new Set(list.map((a) => a.id));
      for (const id of reminderQueriesRef.current.keys()) {
        if (!known.has(id)) reminderQueriesRef.current.delete(id);
      }
      const queue = list.filter((a) => {
        if (a.status !== 'active') return false;
        if (stateRef.current === 'available' && a.id === activeId) return false;
        const rec = reminderQueriesRef.current.get(a.id);
        return force || !rec || rec.loading || rec.revision !== a.credential_revision;
      });
      await Promise.all(
        Array.from({ length: Math.min(3, queue.length) }, async () => {
          while (mountedRef.current && gen === reminderGenRef.current && queue.length > 0) {
            const acc = queue.shift();
            if (!acc) continue;
            const rec = { revision: acc.credential_revision, loading: true };
            reminderQueriesRef.current.set(acc.id, rec);
            try {
              const res = await fetchCouponsList({
                loginId: acc.id,
                state: 'available',
                page: 1,
                sort: 'default',
              });
              if (
                !mountedRef.current
                || gen !== reminderGenRef.current
                || reminderQueriesRef.current.get(acc.id) !== rec
              ) {
                continue;
              }
              if (applyAccount(res.account, acc.id)) {
                updateReminder(acc.id, res.reminder);
              }
            } catch {
              // Keep last confirmed reminder
            } finally {
              rec.loading = false;
            }
          }
        }),
      );
    },
    [applyAccount, updateReminder],
  );

  const refresh = useRefreshQueue<boolean>(async (forceReminders = false) => {
    try {
      const res = await fetchCouponsAccounts();
      if (!mountedRef.current) return;
      accountsRef.current = res.accounts;
      setAccounts(res.accounts);
      setReminderCounts(res.reminders?.accounts ?? {});
      const prev = loginIdRef.current;
      const next = res.accounts.some((a) => a.id === prev)
        ? prev
        : res.accounts.find((a) => a.status === 'active')?.id ?? res.accounts[0]?.id ?? '';
      if (next !== prev) setModalMode(null);
      loginIdRef.current = next;
      setLoginId(next);
      void probeOtherReminders(res.accounts, next, forceReminders);
      await loadCards(next);
    } catch (error) {
      if (mountedRef.current) {
        setFeedback(error instanceof Error ? error.message : '账号读取失败，请刷新重试。');
      }
    }
  });

  useEffect(() => {
    void refresh(false);
    return subscribeWindowEvents([WORKSPACE_EVENTS.accountsChanged], () => {
      void refresh(false);
    });
  }, [refresh]);

  const handleSelectAccount = (id: string) => {
    if (id !== loginIdRef.current) setModalMode(null);
    loginIdRef.current = id;
    setLoginId(id);
    void loadCards(id);
  };

  const handleStateChange = (next: 'available' | 'history') => {
    if (next === couponState) return;
    setCouponState(next);
    stateRef.current = next;
    const nextSort = next === 'history' ? 'default' : availableSort;
    setSort(nextSort);
    sortRef.current = nextSort;
    void loadCards(loginIdRef.current, { nextState: next, nextSort, nextPage: 1 });
  };

  const handleSortChange = (nextSort: string) => {
    setAvailableSort(nextSort);
    setSort(nextSort);
    sortRef.current = nextSort;
    void loadCards(loginIdRef.current, { nextSort, nextPage: 1 });
  };

  const handleModalClose = useCallback(
    (refreshNeeded: boolean) => {
      setModalMode(null);
      if (refreshNeeded) void loadCards(loginIdRef.current);
    },
    [loadCards],
  );

  const handleModalSuccessToast = useCallback(
    (prefix: string, msg: string) => {
      message.success(`${prefix} · ${msg}`);
    },
    [message],
  );

  const handleOrderClosed = useCallback((orderId: string) => {
    setPendingOrders((prev) =>
      prev.some((o) => o.order_id === orderId)
        ? prev.filter((o) => o.order_id !== orderId)
        : prev,
    );
  }, []);

  const handleOrderStatusUpdated = useCallback((orderId: string, statusMessage: string) => {
    setPendingOrders((prev) => {
      let changed = false;
      const next = prev.map((o) => {
        if (o.order_id !== orderId || o.status_message === statusMessage) return o;
        changed = true;
        return { ...o, status_message: statusMessage };
      });
      return changed ? next : prev;
    });
  }, []);

  const selectedAccount = accounts.find((a) => a.id === loginId);

  const shownItems = useMemo(() => {
    const needle = search.trim().toLocaleLowerCase();
    return items.filter(
      (item) =>
        (category === 'all' || item.category === category)
        && (!needle || item.name.toLocaleLowerCase().includes(needle)),
    );
  }, [items, category, search]);

  const grouped = useMemo(() => {
    const buckets: Record<string, CouponItem[]> = { fee: [], flow: [], other: [] };
    for (const item of shownItems) {
      const key = item.category in buckets ? item.category : 'other';
      buckets[key]!.push(item);
    }
    return buckets;
  }, [shownItems]);

  const describeCoupon = (item: CouponItem) => {
    const remainingMs = item.expires_at ? Date.parse(item.expires_at) - Date.now() : NaN;
    const usable = item.status === 'available' && !(remainingMs <= 0);
    const worth = usable && item.worth_recharging;
    const expiring =
      couponState === 'available'
      && (item.use_kind !== 'recharge' || worth)
      && remainingMs > 0
      && remainingMs <= 3 * 24 * 60 * 60 * 1000;
    const statusLabel =
      COUPON_STATES[item.status ?? '']
      || item.status
      || (couponState === 'available' ? '可使用' : '历史记录');
    const statusColor =
      item.status === 'available' || (!item.status && couponState === 'available')
        ? 'success'
        : item.status === '官方状态 9'
          ? 'warning'
          : 'default';
    const pending = pendingOrders.find((o) => o.coupon_id === item.id);
    const lockedFee =
      !pending
      && couponState === 'available'
      && item.category === 'fee'
      && item.status === '官方状态 9';
    const useLabel = pending
      ? pending.status_message
        ? '核对订单'
        : '继续支付'
      : lockedFee
        ? '核对原订单'
        : item.use_kind
          ? USE_NAMES[item.use_kind]
          : '';
    const onAction = () => {
      if (pending) setModalMode({ kind: 'payment', order: pending, item });
      else if (lockedFee) setModalMode({ kind: 'locked', item });
      else if (useLabel) setModalMode({ kind: 'use', item });
      else setDetailItem(item);
    };
    return { usable, worth, expiring, statusLabel, statusColor, useLabel, onAction };
  };

  const columns: TableColumnsType<CouponItem> = [
    {
      title: '卡券名称 / 来源',
      key: 'name',
      render: (_, item) => {
        const { usable, worth, expiring } = describeCoupon(item);
        return (
          <Flex vertical gap={2} style={{ minWidth: 0 }}>
            <Space size={6} wrap>
              <Text strong>{item.name}</Text>
              {couponState === 'available' && usable && item.category === 'fee' && item.use_kind === 'exchange' && (
                <Tag color="success" variant="filled">值得兑</Tag>
              )}
              {couponState === 'available' && worth && item.recharge_discount && (
                <Tag color="blue" variant="filled">{item.recharge_discount}</Tag>
              )}
              {expiring && <Tag color="warning" variant="filled">快过期</Tag>}
            </Space>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {item.source || '来源未提供'}
            </Text>
          </Flex>
        );
      },
    },
    {
      title: '面额',
      key: 'amount',
      width: 90,
      render: (_, item) => (
        <Text strong className="tabular-nums ws-nowrap">
          {amountText(item)}
        </Text>
      ),
    },
    {
      title: '有效期至',
      dataIndex: 'expires_at',
      key: 'expires_at',
      width: 148,
      render: (v?: string) => (
        <Text type="secondary" className="tabular-nums ws-nowrap" style={{ fontSize: 12 }}>
          {formatDate(v)}
        </Text>
      ),
    },
    {
      title: '状态',
      key: 'status',
      width: 100,
      render: (_, item) => {
        const { statusLabel, statusColor } = describeCoupon(item);
        return (
          <Tag color={statusColor} variant="filled" style={{ marginInlineEnd: 0 }}>
            {statusLabel}
          </Tag>
        );
      },
    },
    {
      title: '操作',
      key: 'action',
      width: 112,
      align: 'right',
      render: (_, item) => {
        const { useLabel, onAction } = describeCoupon(item);
        return (
          <Button
            size="small"
            type={useLabel ? 'primary' : 'default'}
            onClick={onAction}
          >
            {useLabel || '详情'}
          </Button>
        );
      },
    },
  ];

  const railItems = useMemo(
    () =>
      accounts.map((a) => ({
        id: a.id,
        name: a.name || a.phone_masked,
        phoneMasked: a.phone_masked,
        status: a.status,
        badgeCount: reminderCounts[a.id]?.count || 0,
        badgeTone: 'default' as const,
      })),
    [accounts, reminderCounts],
  );

  return (
    <WorkspaceShell title="我的卡券">
      <Flex vertical gap={16}>
        <Flex align="center" justify="space-between" wrap gap={12}>
          <div>
            <Title level={4} style={{ margin: 0 }}>
              我的卡券
            </Title>
            <Text type="secondary">
              {selectedAccount
                ? `${selectedAccount.name || selectedAccount.phone_masked} · ${selectedAccount.phone_masked}`
                : '选择账号查询话费券、流量券及待支付订单'}
            </Text>
          </div>
          <Button
            icon={<ReloadOutlined />}
            loading={loading}
            onClick={() => void refresh(true)}
          >
            刷新卡券
          </Button>
        </Flex>

        {feedback && (
          <Alert
            type="error"
            showIcon
            title={feedback}
            action={
              reloginNeeded && loginId ? (
                <Button
                  size="small"
                  type="primary"
                  onClick={() => openAccountManager({ reloginId: loginId })}
                >
                  恢复登录
                </Button>
              ) : undefined
            }
          />
        )}

        {queryFailed && notices && (notices.notices.length > 0 || notices.message) && (
          <Collapse
            size="small"
            items={[
              {
                key: 'notices',
                label: `官方公告${notices.checked_at ? ` · 同步于 ${formatDate(notices.checked_at * 1000)}` : ''}`,
                children: (
                  <Flex vertical gap={8}>
                    {notices.message && <Text type="secondary">{notices.message}</Text>}
                    {notices.notices.map((n, idx) => (
                      <div key={idx}>
                        <Text strong>{n.title}</Text>
                        <Paragraph type="secondary" style={{ marginBottom: 4, fontSize: 12 }}>
                          {n.content}
                        </Paragraph>
                      </div>
                    ))}
                  </Flex>
                ),
              },
            ]}
          />
        )}

        <div className="ws-account-layout">
          <AccountRail
            items={railItems}
            selectedId={loginId}
            onSelect={handleSelectAccount}
            emptyText="请先通过账号管理登录"
          />

          <Flex vertical gap={12} style={{ minWidth: 0 }}>
            {pendingOrders.length > 0 && (
              <Card size="small" title={`待支付 / 核对订单 (${pendingOrders.length})`}>
                <Flex vertical gap={8}>
                  {pendingOrders.map((order) => (
                    <Flex
                      key={order.order_id}
                      align="center"
                      justify="space-between"
                      wrap
                      gap={8}
                      style={{
                        padding: '8px 10px',
                        borderRadius: 6,
                        background: 'var(--theme-raised)',
                      }}
                    >
                      <Flex vertical gap={2}>
                        <Text strong>{order.coupon_name || '充值订单'}</Text>
                        <Text type="secondary" style={{ fontSize: 12 }} className="tabular-nums">
                          订单 {order.order_id}
                          {order.amount ? ` · 实付 ¥${order.amount}` : ''}
                          {order.status_message ? ` · ${order.status_message}` : ''}
                        </Text>
                      </Flex>
                      <Button
                        size="small"
                        type="primary"
                        onClick={() =>
                          setModalMode({
                            kind: 'payment',
                            order,
                            item: items.find((i) => i.id === order.coupon_id),
                          })
                        }
                      >
                        {order.status_message ? '核对订单' : '继续支付'}
                      </Button>
                    </Flex>
                  ))}
                </Flex>
              </Card>
            )}

            <Card size="small">
              {isCompact ? (
                <Flex vertical gap={8}>
                  <Flex align="center" justify="space-between" gap={8}>
                    <Segmented
                      size="small"
                      value={couponState}
                      onChange={(v) => handleStateChange(v as 'available' | 'history')}
                      options={[
                        { value: 'available', label: '可使用' },
                        { value: 'history', label: '卡券历史' },
                      ]}
                    />
                    <Text type="secondary" style={{ fontSize: 12 }} className="tabular-nums">
                      {items.length > 0
                        ? `已加载 ${items.length}${total !== null ? ` / ${total}` : ''} 张`
                        : syncText}
                    </Text>
                  </Flex>
                  <Flex gap={8}>
                    <Select
                      size="small"
                      style={{ flex: 1, minWidth: 0 }}
                      value={category}
                      onChange={setCategory}
                      options={[
                        { value: 'all', label: '全部分类' },
                        { value: 'fee', label: '话费券' },
                        { value: 'flow', label: '流量券' },
                        { value: 'other', label: '其他卡券' },
                      ]}
                    />
                    <Select
                      size="small"
                      style={{ flex: 1, minWidth: 0 }}
                      disabled={couponState === 'history'}
                      value={sort}
                      onChange={handleSortChange}
                      options={[
                        { value: 'default', label: '默认排序' },
                        { value: 'expiring', label: '即将过期优先' },
                        { value: 'amount', label: '面额从大到小' },
                      ]}
                    />
                  </Flex>
                  <Input
                    size="small"
                    allowClear
                    prefix={<SearchOutlined />}
                    placeholder="搜索卡券名称"
                    style={{ width: '100%' }}
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                  />
                </Flex>
              ) : (
                <Flex align="center" justify="space-between" wrap gap={8}>
                  <Space wrap>
                    <Segmented
                      size="small"
                      value={couponState}
                      onChange={(v) => handleStateChange(v as 'available' | 'history')}
                      options={[
                        { value: 'available', label: '可使用' },
                        { value: 'history', label: '卡券历史' },
                      ]}
                    />
                    <Select
                      size="small"
                      style={{ width: 120 }}
                      value={category}
                      onChange={setCategory}
                      options={[
                        { value: 'all', label: '全部分类' },
                        { value: 'fee', label: '话费券' },
                        { value: 'flow', label: '流量券' },
                        { value: 'other', label: '其他卡券' },
                      ]}
                    />
                    <Select
                      size="small"
                      style={{ width: 145 }}
                      disabled={couponState === 'history'}
                      value={sort}
                      onChange={handleSortChange}
                      options={[
                        { value: 'default', label: '默认排序' },
                        { value: 'expiring', label: '即将过期优先' },
                        { value: 'amount', label: '面额从大到小' },
                      ]}
                    />
                    <Input
                      size="small"
                      allowClear
                      prefix={<SearchOutlined />}
                      placeholder="搜索卡券名称"
                      style={{ width: 180 }}
                      value={search}
                      onChange={(event) => setSearch(event.target.value)}
                    />
                  </Space>
                  <Text type="secondary" style={{ fontSize: 12 }} className="tabular-nums">
                    {items.length > 0
                      ? `已加载 ${items.length}${total !== null ? ` / ${total}` : ''} 张`
                      : syncText}
                  </Text>
                </Flex>
              )}
            </Card>

            {shownItems.length === 0 ? (
              <Card size="small">
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={
                    loading
                      ? '正在查询该账号卡券…'
                      : !selectedAccount
                        ? '请先通过账号管理登录账号。'
                        : selectedAccount.status !== 'active'
                          ? '此账号暂不可用，请恢复登录。'
                          : queryFailed
                            ? '本次查询未完成，请点击“刷新卡券”重试。'
                            : '暂无匹配的卡券。'
                  }
                />
              </Card>
            ) : (
              <Flex vertical gap={12}>
                {(['fee', 'flow', 'other'] as const).map((key) => {
                  const list = grouped[key] ?? [];
                  if (category !== 'all' && category !== key) return null;
                  if (key === 'other' && list.length === 0) return null;
                  if (category === 'all' && list.length === 0) return null;
                  return (
                    <Card
                      key={key}
                      size="small"
                      styles={{ body: { padding: 0 } }}
                      title={
                        <Space size={8}>
                          <span>{CATEGORIES[key]}</span>
                          <Tag variant="filled" className="tabular-nums" style={{ marginInlineEnd: 0 }}>
                            {list.length} 张
                          </Tag>
                        </Space>
                      }
                    >
                      {isCompact ? (
                        <div>
                          {list.map((item) => {
                            const {
                              usable,
                              worth,
                              expiring,
                              statusLabel,
                              statusColor,
                              useLabel,
                              onAction,
                            } = describeCoupon(item);
                            return (
                              <div key={item.id} className="ws-coupon-mobile-item">
                                <Flex vertical gap={6}>
                                  <Flex align="flex-start" justify="space-between" gap={10}>
                                    <Flex vertical gap={2} style={{ minWidth: 0, flex: 1 }}>
                                      <Space size={4} wrap>
                                        <Text strong style={{ wordBreak: 'break-word' }}>
                                          {item.name}
                                        </Text>
                                        {couponState === 'available'
                                          && usable
                                          && item.category === 'fee'
                                          && item.use_kind === 'exchange' && (
                                            <Tag color="success" variant="filled" style={{ marginInlineEnd: 0 }}>
                                              值得兑
                                            </Tag>
                                          )}
                                        {couponState === 'available' && worth && item.recharge_discount && (
                                          <Tag color="blue" variant="filled" style={{ marginInlineEnd: 0 }}>
                                            {item.recharge_discount}
                                          </Tag>
                                        )}
                                        {expiring && (
                                          <Tag color="warning" variant="filled" style={{ marginInlineEnd: 0 }}>
                                            快过期
                                          </Tag>
                                        )}
                                      </Space>
                                      <Text type="secondary" style={{ fontSize: 12 }}>
                                        {item.source || '来源未提供'}
                                      </Text>
                                    </Flex>
                                    <Text
                                      strong
                                      className="tabular-nums ws-nowrap"
                                      style={{ fontSize: 15, flexShrink: 0 }}
                                    >
                                      {amountText(item)}
                                    </Text>
                                  </Flex>
                                  <Flex align="center" justify="space-between" gap={8} wrap>
                                    <Space size={6} wrap>
                                      <Text type="secondary" className="tabular-nums" style={{ fontSize: 12 }}>
                                        至 {formatDate(item.expires_at)}
                                      </Text>
                                      <Tag color={statusColor} variant="filled" style={{ marginInlineEnd: 0 }}>
                                        {statusLabel}
                                      </Tag>
                                    </Space>
                                    <Button
                                      size="small"
                                      type={useLabel ? 'primary' : 'default'}
                                      onClick={onAction}
                                    >
                                      {useLabel || '详情'}
                                    </Button>
                                  </Flex>
                                </Flex>
                              </div>
                            );
                          })}
                        </div>
                      ) : (
                        <Table
                          rowKey="id"
                          size="small"
                          tableLayout="fixed"
                          columns={columns}
                          dataSource={list}
                          pagination={false}
                          scroll={{ x: 660 }}
                        />
                      )}
                    </Card>
                  );
                })}
              </Flex>
            )}

            {hasMore && (
              <Flex justify="center">
                <Button
                  loading={loading}
                  onClick={() => void loadCards(loginIdRef.current, { more: true })}
                >
                  加载更多
                </Button>
              </Flex>
            )}

            <Text type="secondary" style={{ fontSize: 12 }} className="tabular-nums">
              {syncText}
            </Text>
          </Flex>
        </div>
      </Flex>

      <Modal
        open={detailItem !== null}
        title={detailItem?.name || '卡券详情'}
        footer={<Button onClick={() => setDetailItem(null)}>关闭</Button>}
        onCancel={() => setDetailItem(null)}
        destroyOnHidden
      >
        {detailItem && (
          <Flex vertical gap={12}>
            <Descriptions size="small" column={1} bordered>
              <Descriptions.Item label="分类">
                {CATEGORIES[detailItem.category] || '其他卡券'}
              </Descriptions.Item>
              <Descriptions.Item label="面额">{amountText(detailItem)}</Descriptions.Item>
              <Descriptions.Item label="状态">
                {COUPON_STATES[detailItem.status ?? ''] || detailItem.status || '—'}
              </Descriptions.Item>
              <Descriptions.Item label="所属账号">
                {selectedAccount?.phone_masked || '—'}
              </Descriptions.Item>
              <Descriptions.Item label="来源">{detailItem.source || '—'}</Descriptions.Item>
              <Descriptions.Item label="有效期至">
                {formatDate(detailItem.expires_at)}
              </Descriptions.Item>
            </Descriptions>
            <Paragraph type="secondary" style={{ marginBottom: 0 }}>
              {detailItem.description || '官方暂未提供详细使用说明，请在中国移动 APP 中查看。'}
            </Paragraph>
          </Flex>
        )}
      </Modal>

      <CouponUseModal
        mode={modalMode}
        loginId={loginId}
        account={selectedAccount}
        onClose={handleModalClose}
        onSuccessToast={handleModalSuccessToast}
        onApplyAccount={applyAccount}
        onOrderClosed={handleOrderClosed}
        onOrderStatusUpdated={handleOrderStatusUpdated}
      />
    </WorkspaceShell>
  );
}
