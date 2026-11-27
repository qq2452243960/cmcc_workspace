import {
  GiftOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import {
  Alert,
  Button,
  Card,
  Col,
  Collapse,
  Empty,
  Flex,
  Input,
  Modal,
  Progress,
  Row,
  Segmented,
  Space,
  Statistic,
  Tag,
  Typography,
} from 'antd';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  fetchCheckinBeans,
  fetchCheckinBeansTasks,
  runCheckinBeansTasks,
  submitCheckinBeansOp,
} from '../../api/checkin';
import type {
  CheckinAccountRow,
  CheckinBeanPrize,
  CheckinBeanTask,
  CheckinBeansState,
  CheckinBeansTasksProgress,
} from '../../api/checkin';

const { Text } = Typography;

const STATE_LABELS: Record<string, { label: string; color: string }> = {
  unfinished: { label: '待完成', color: 'default' },
  claimable: { label: '待领取', color: 'warning' },
  claimed: { label: '已领取', color: 'success' },
  before_open: { label: '08:00 开放', color: 'default' },
  sold_out: { label: '今日已兑完', color: 'default' },
  insufficient: { label: 'AI 豆不足', color: 'default' },
  available: { label: '可兑换', color: 'processing' },
  processing: { label: '兑换处理中', color: 'warning' },
  redeemed: { label: '已兑换', color: 'success' },
  unknown: { label: '待官方确认', color: 'default' },
};

function matchesTaskFilter(task: CheckinBeanTask, key: string): boolean {
  if (key === 'automatic') return Boolean(task.automatic || task.state === 'claimable');
  if (key === 'unsupported') return !task.automatic && task.state === 'unfinished';
  return key === 'all' || task.state === key;
}

export interface BeansTabProps {
  active: boolean;
  account?: CheckinAccountRow;
  accounts: CheckinAccountRow[];
  partnerLoginsEnabled: boolean;
  onOpenPartnerLogin?: (service: string) => void;
}

export function BeansTab({
  active,
  account,
  accounts,
  partnerLoginsEnabled,
  onOpenPartnerLogin,
}: BeansTabProps) {
  const [state, setState] = useState<CheckinBeansState | null>(null);
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const [enqueueing, setEnqueueing] = useState(false);
  const [statusMessage, setStatusMessage] = useState('选择账号后查询 AI 豆任务与兑换。');
  const [runStatus, setRunStatus] = useState('等待今日自动检查');
  const [currentRunning, setCurrentRunning] = useState(false);
  const [subView, setSubView] = useState<'tasks' | 'prizes'>('tasks');
  const [filter, setFilter] = useState('automatic');
  const [query, setQuery] = useState('');
  const [confirmPrize, setConfirmPrize] = useState<CheckinBeanPrize | null>(null);

  const accountId = account?.id ?? '';
  const accountIdRef = useRef(accountId);
  accountIdRef.current = accountId;
  const activeRef = useRef(active);
  activeRef.current = active;
  const mountedRef = useRef(true);
  const tabGenRef = useRef(0);
  const requestSeqRef = useRef(0);
  const pollGenRef = useRef(0);
  const progressDateRef = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      tabGenRef.current += 1;
      requestSeqRef.current += 1;
      pollGenRef.current += 1;
    };
  }, []);

  const loadBeans = useCallback(
    async (operation?: { kind: 'claim' | 'redeem'; item_id: string; cost?: string | number }) => {
      if (!mountedRef.current || !activeRef.current) return;
      const targetId = accountIdRef.current;
      const seq = ++requestSeqRef.current;
      if (!targetId) {
        setState(null);
        setStatusMessage('暂无有效账号，请先通过账号管理登录。');
        return;
      }
      setBusy(true);
      setConfirmPrize(null);
      setStatusMessage(
        operation ? '正在提交并核对官方结果…' : '正在查询官方 AI 豆状态…',
      );
      try {
        const payload = operation
          ? {
              kind: operation.kind,
              item_id: operation.item_id,
              ...(operation.cost !== undefined ? { cost: String(operation.cost) } : {}),
            }
          : undefined;
        const result = payload
          ? await submitCheckinBeansOp(targetId, payload)
          : await fetchCheckinBeans(targetId);
        if (
          !mountedRef.current
          || !activeRef.current
          || requestSeqRef.current !== seq
          || accountIdRef.current !== targetId
        ) {
          return;
        }
        setState(result);
        setStale(false);
        setStatusMessage(
          result.message
            || result.task_warning
            || (result.pending ? '上次操作结果待核实，请刷新查询。' : '已同步官方 AI 豆状态。'),
        );
      } catch (error) {
        if (
          !mountedRef.current
          || !activeRef.current
          || requestSeqRef.current !== seq
          || accountIdRef.current !== targetId
        ) {
          return;
        }
        setStale(true);
        setStatusMessage(error instanceof Error ? error.message : 'AI 豆状态读取失败。');
      } finally {
        if (
          mountedRef.current
          && requestSeqRef.current === seq
          && accountIdRef.current === targetId
        ) {
          setBusy(false);
        }
      }
    },
    [],
  );

  const pollExecution = useCallback(async () => {
    if (!mountedRef.current || !activeRef.current) return;
    const targetId = accountIdRef.current;
    if (!targetId) return;
    const gen = ++pollGenRef.current;
    try {
      const progress: CheckinBeansTasksProgress = await fetchCheckinBeansTasks();
      if (
        !mountedRef.current
        || !activeRef.current
        || pollGenRef.current !== gen
        || accountIdRef.current !== targetId
      ) {
        return;
      }
      const rec = progress.records[targetId];
      const running = progress.running.includes(targetId);
      setCurrentRunning(running);
      setRunStatus(
        running
          ? rec?.message || '正在执行并核对官方结果…'
          : rec
            ? `${rec.message || ''}${rec.balance != null ? ` · 上次核对 ${rec.balance} AI 豆` : ''}`
            : '等待今日自动检查',
      );
      const nextDate = rec?.checked_at ?? null;
      const changed = progressDateRef.current !== undefined && progressDateRef.current !== nextDate;
      progressDateRef.current = nextDate;
      if (!running && changed && mountedRef.current && activeRef.current) {
        void loadBeans();
      }
    } catch (error) {
      if (
        mountedRef.current
        && activeRef.current
        && pollGenRef.current === gen
        && accountIdRef.current === targetId
      ) {
        setRunStatus(error instanceof Error ? error.message : '任务状态读取失败。');
      }
    }
  }, [loadBeans]);

  useEffect(() => {
    tabGenRef.current += 1;
    requestSeqRef.current += 1;
    pollGenRef.current += 1;
    setState(null);
    setBusy(false);
    setEnqueueing(false);
    setStale(false);
    setConfirmPrize(null);
    setCurrentRunning(false);
    progressDateRef.current = undefined;
    if (active && accountId) {
      void loadBeans();
      void pollExecution();
    }
    return () => {
      tabGenRef.current += 1;
      requestSeqRef.current += 1;
      pollGenRef.current += 1;
    };
  }, [active, accountId, loadBeans, pollExecution]);

  useEffect(() => {
    if (!active || !accountId) return;
    const timer = window.setInterval(() => {
      if (!document.hidden && mountedRef.current && activeRef.current) void pollExecution();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [active, accountId, pollExecution]);

  const handleRunTasks = async (all: boolean) => {
    if (busy || enqueueing || !activeRef.current) return;
    const targetId = accountIdRef.current;
    const tabGen = tabGenRef.current;
    setEnqueueing(true);
    try {
      const res = await runCheckinBeansTasks(all ? undefined : targetId);
      if (
        !mountedRef.current
        || !activeRef.current
        || tabGenRef.current !== tabGen
        || accountIdRef.current !== targetId
      ) {
        return;
      }
      setRunStatus(
        res.queued
          ? `已安排 ${res.queued} 个账号执行，正在核对进度…`
          : '任务正在执行或账号暂不可用。',
      );
      await pollExecution();
    } catch (error) {
      if (
        mountedRef.current
        && activeRef.current
        && tabGenRef.current === tabGen
        && accountIdRef.current === targetId
      ) {
        setRunStatus(error instanceof Error ? error.message : '安排领豆任务失败。');
      }
    } finally {
      if (mountedRef.current && tabGenRef.current === tabGen) {
        setEnqueueing(false);
      }
    }
  };

  const blocked =
    busy || enqueueing || stale || !state || Boolean(state.pending) || account?.status !== 'active';

  const groupedTasks = useMemo(() => {
    if (!state) return [];
    const needle = query.trim().toLocaleLowerCase();
    const rank = (t: CheckinBeanTask) =>
      t.state === 'claimable' ? 0 : t.state === 'claimed' ? 2 : 1;
    const filtered = state.tasks
      .filter(
        (task) => matchesTaskFilter(task, filter) && task.name.toLocaleLowerCase().includes(needle),
      )
      .sort((a, b) => rank(a) - rank(b));
    const map = new Map<string, CheckinBeanTask[]>();
    for (const task of filtered) {
      const groupName = task.group || '签到任务';
      const arr = map.get(groupName) ?? [];
      arr.push(task);
      map.set(groupName, arr);
    }
    return [...map.entries()];
  }, [state, filter, query]);

  const totalTasks = state?.tasks.length ?? 0;
  const claimedCount = state?.tasks.filter((t) => t.state === 'claimed').length ?? 0;
  const claimableCount = state?.tasks.filter((t) => t.state === 'claimable').length ?? 0;
  const pct = totalTasks > 0 ? Math.round((claimedCount / totalTasks) * 100) : 0;

  return (
    <Flex vertical gap={14}>
      <Row gutter={[12, 12]}>
        <Col xs={8}>
          <Card size="small">
            <Statistic title="可用 AI 豆" value={state?.balance ?? '—'} className="tabular-nums" />
          </Card>
        </Col>
        <Col xs={8}>
          <Card size="small">
            <Statistic title="本月累计" value={state?.earned ?? '—'} className="tabular-nums" />
          </Card>
        </Col>
        <Col xs={8}>
          <Card size="small">
            <Statistic title="已兑换消耗" value={state?.spent ?? '—'} className="tabular-nums" />
          </Card>
        </Col>
      </Row>

      <Flex align="center" justify="space-between" wrap gap={8}>
        <Space wrap>
          <Segmented
            value={subView}
            onChange={(value) => setSubView(value as 'tasks' | 'prizes')}
            options={[
              { value: 'tasks', label: `领豆任务 (${state?.tasks.length ?? '—'})` },
              { value: 'prizes', label: `话费券兑换 (${state?.prizes.length ?? '—'})` },
            ]}
          />
          <Button
            size="small"
            icon={<ReloadOutlined />}
            loading={busy}
            disabled={!accountId || enqueueing}
            onClick={() => void loadBeans()}
          >
            刷新
          </Button>
        </Space>
        <Space wrap>
          <Button
            size="small"
            type="primary"
            icon={<PlayCircleOutlined />}
            disabled={blocked || currentRunning || !accountId}
            onClick={() => void handleRunTasks(false)}
          >
            {currentRunning ? '任务执行中…' : '执行当前账号'}
          </Button>
          <Button
            size="small"
            disabled={busy || enqueueing || !accounts.some((a) => a.status === 'active')}
            onClick={() => void handleRunTasks(true)}
          >
            执行全部账号
          </Button>
        </Space>
      </Flex>

      <Alert
        type={stale ? 'error' : state?.pending ? 'warning' : 'info'}
        showIcon
        title={statusMessage}
        description={runStatus}
      />

      {subView === 'tasks' ? (
        <Flex vertical gap={12}>
          <Card size="small">
            <Flex vertical gap={8}>
              <Flex align="center" justify="space-between">
                <Text strong>
                  任务进度（已领取 {claimedCount} / {totalTasks} · 待领取 {claimableCount}）
                </Text>
                <Text type="secondary" className="tabular-nums">
                  {pct}%
                </Text>
              </Flex>
              <Progress percent={pct} showInfo={false} size="small" />
              <Flex align="center" justify="space-between" wrap gap={8}>
                <Segmented
                  size="small"
                  value={filter}
                  onChange={(val) => setFilter(String(val))}
                  options={[
                    { value: 'automatic', label: '可做任务' },
                    { value: 'claimable', label: '待领取' },
                    { value: 'claimed', label: '已领取' },
                    { value: 'unsupported', label: '暂未接通' },
                    { value: 'all', label: '全部' },
                  ]}
                />
                <Input
                  size="small"
                  allowClear
                  prefix={<SearchOutlined />}
                  placeholder="搜索任务名称"
                  style={{ width: 190 }}
                  disabled={!state}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </Flex>
            </Flex>
          </Card>

          {groupedTasks.length === 0 ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={state ? '当前筛选条件下暂无任务。' : '等待查询官方任务记录。'}
            />
          ) : (
            groupedTasks.map(([groupName, items]) => (
              <Card
                key={groupName}
                size="small"
                title={
                  <Space size={8}>
                    <span>{groupName}</span>
                    <Tag variant="filled" className="tabular-nums">
                      {items.length} 项
                    </Tag>
                  </Space>
                }
              >
                <Row gutter={[10, 10]}>
                  {items.map((task) => {
                    const meta = STATE_LABELS[task.state] ?? STATE_LABELS.unknown!;
                    return (
                      <Col key={task.id} xs={24} md={12}>
                        <div
                          style={{
                            padding: 10,
                            borderRadius: 6,
                            border: '1px solid var(--ws-line)',
                            background: 'var(--theme-raised)',
                          }}
                        >
                          <Flex align="center" justify="space-between" gap={8}>
                            <Text strong style={{ fontSize: 13 }}>
                              {task.name}
                            </Text>
                            <Tag color="gold" variant="filled" className="tabular-nums">
                              +{task.reward} 豆
                            </Tag>
                          </Flex>
                          <Flex
                            align="center"
                            justify="space-between"
                            wrap
                            gap={8}
                            style={{ marginTop: 8 }}
                          >
                            <Space size={6}>
                              <Tag color={meta.color} variant="filled">
                                {meta.label}
                              </Tag>
                              <Text type="secondary" style={{ fontSize: 12 }}>
                                {task.automatic ? '自动任务' : '未接入自动执行'}
                                {task.progress != null && task.target
                                  ? ` · ${task.progress}/${task.target}`
                                  : ''}
                              </Text>
                            </Space>
                            <Space size={6}>
                              {task.state === 'claimable' && (
                                <Button
                                  size="small"
                                  type="primary"
                                  disabled={blocked || state?.tasks_available === false}
                                  onClick={() =>
                                    void loadBeans({ kind: 'claim', item_id: task.id })
                                  }
                                >
                                  领取奖励
                                </Button>
                              )}
                              {task.partner_service
                                && task.state === 'unfinished'
                                && partnerLoginsEnabled
                                && onOpenPartnerLogin && (
                                  <Button
                                    size="small"
                                    onClick={() => onOpenPartnerLogin(task.partner_service!)}
                                  >
                                    {task.partner_login_required ? '更新合作方登录' : '合作方登录'}
                                  </Button>
                                )}
                            </Space>
                          </Flex>
                          {(task.requirement || task.reason) && (
                            <Collapse
                              ghost
                              size="small"
                              style={{ marginTop: 4 }}
                              items={[
                                {
                                  key: 'detail',
                                  label:
                                    !task.automatic && task.state === 'unfinished'
                                      ? '未接通原因'
                                      : '任务说明',
                                  children: (
                                    <Flex vertical gap={4} style={{ fontSize: 12 }}>
                                      {task.requirement && (
                                        <Text type="secondary">{task.requirement}</Text>
                                      )}
                                      {task.reason && <Text type="secondary">{task.reason}</Text>}
                                    </Flex>
                                  ),
                                },
                              ]}
                            />
                          )}
                        </div>
                      </Col>
                    );
                  })}
                </Row>
              </Card>
            ))
          )}
        </Flex>
      ) : (
        <Flex vertical gap={12}>
          <Text type="secondary" style={{ fontSize: 12 }}>
            AI 豆月底清零；官方每天 08:00 补充库存，兑换后可前往「我的卡券」查看与使用。
          </Text>
          {(state?.prizes?.length ?? 0) === 0 ? (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无可兑换的话费券。" />
          ) : (
            <Row gutter={[12, 12]}>
              {state!.prizes.map((prize) => {
                const meta = STATE_LABELS[prize.state] ?? STATE_LABELS.unknown!;
                return (
                  <Col key={prize.id} xs={24} sm={12} lg={8}>
                    <Card
                      size="small"
                      title={
                        <Space size={6}>
                          <GiftOutlined />
                          <span>{prize.name}</span>
                        </Space>
                      }
                      extra={
                        <Tag color={meta.color} variant="filled">
                          {meta.label}
                        </Tag>
                      }
                    >
                      <Flex align="center" justify="space-between">
                        <Text strong className="tabular-nums">
                          {prize.cost} AI 豆
                        </Text>
                        {prize.state === 'available' ? (
                          <Button
                            size="small"
                            type="primary"
                            disabled={blocked}
                            onClick={() => setConfirmPrize(prize)}
                          >
                            立即兑换
                          </Button>
                        ) : prize.state === 'redeemed' ? (
                          <Button size="small" href="/coupons">
                            查看卡券
                          </Button>
                        ) : null}
                      </Flex>
                    </Card>
                  </Col>
                );
              })}
            </Row>
          )}
        </Flex>
      )}

      <Modal
        open={confirmPrize !== null}
        title="确认本次兑换"
        okText="确认兑换"
        cancelText="取消"
        confirmLoading={busy}
        okButtonProps={{ disabled: blocked }}
        onOk={() => {
          if (!confirmPrize) return;
          void loadBeans({
            kind: 'redeem',
            item_id: confirmPrize.id,
            cost: confirmPrize.cost,
          });
        }}
        onCancel={() => {
          if (!busy) setConfirmPrize(null);
        }}
      >
        {confirmPrize && (
          <Text>
            {account ? `${account.name || account.phone_masked}（${account.phone_masked}）` : ''} 将消耗{' '}
            <Text strong>{confirmPrize.cost} AI 豆</Text> 兑换「
            <Text strong>{confirmPrize.name}</Text>」。兑换结果以官方确认为准。
          </Text>
        )}
      </Modal>
    </Flex>
  );
}
