import {
  ArrowRightOutlined,
  CalendarOutlined,
  CheckSquareOutlined,
  ClockCircleOutlined,
  CrownOutlined,
  ExclamationCircleOutlined,
  EyeOutlined,
  FileSearchOutlined,
  GiftOutlined,
  MessageOutlined,
  PlusOutlined,
  ReloadOutlined,
  StarOutlined,
  TeamOutlined,
  WalletOutlined,
} from '@ant-design/icons';
import {
  Alert,
  Badge,
  Button,
  Card,
  Col,
  Empty,
  Flex,
  Row,
  Space,
  Statistic,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { fetchLingxiTaskDetail, fetchLingxiTasks } from '../../api/lingxi';
import type { LingxiTask } from '../../api/lingxi';
import { fetchLogins, fetchRechargeSummary } from '../../api/shell';
import type {
  AccountPublic,
  FeatureItem,
  NavigationIssuesResponse,
  RechargeAccountsSummary,
} from '../../api/types';
import { ExecutionDrawer } from '../../components/ExecutionDrawer';
import { AccountStatusTag, TaskStateTag } from '../../components/StatusBadge';
import { WORKSPACE_EVENTS, buildAccountManagerUrl, subscribeWindowEvents } from '../../shell/events';
import { useRefreshQueue } from '../../shell/hooks/useRefreshQueue';
import { useVisibilityPoll } from '../../shell/hooks/useVisibilityPoll';
import { WorkspaceShell } from '../../shell/WorkspaceShell';
import { ACTIVE_STATES, formatBeijingTime } from '../lingxi-tasks/taskModel';

const { Title, Text, Link } = Typography;

const RECHARGE_ACTIVE_STATES = new Set([
  'preparing',
  'running',
  'queued',
  'receiving',
  'stopping',
  'armed',
  'cancelling',
  'settling',
]);

interface FeatureCardMeta {
  description: string;
  icon: ReactNode;
  issueKey?: string;
}

const FEATURE_META: Record<string, FeatureCardMeta> = {
  lingxi: {
    description: '即时多账号交流，或预约定时发送定制内容并独立记录每次回复。',
    icon: <MessageOutlined />,
    issueKey: '/lingxi/tasks',
  },
  'star-day': {
    description: '全球通每日自动签到，选择本月权益并预约 10:00 抢购。',
    icon: <StarOutlined />,
    issueKey: '/star-day',
  },
  'net-age': {
    description: '集中查看网龄惊喜礼、每月权益、AI 权益与生日礼。',
    icon: <CalendarOutlined />,
    issueKey: '/net-age',
  },
  recharge: {
    description: '每周三 07:55 自动准备全部有效账号，08:00 自动领取与连续打卡。',
    icon: <ClockCircleOutlined />,
    issueKey: '/recharge/',
  },
  checkin: {
    description: '每日自动签到、AI 豆任务兑换、组团签到与 12 点秒杀管理。',
    icon: <CheckSquareOutlined />,
    issueKey: '/checkin',
  },
  'monthly-coupon': {
    description: '每月直接领券，自动跟进浏览与三天打卡领取额外话费券。',
    icon: <GiftOutlined />,
    issueKey: '/monthly-coupon',
  },
  coupons: {
    description: '查看各账号可用话费/流量卡券、折扣折算、到期提醒与待支付订单。',
    icon: <WalletOutlined />,
    issueKey: '/coupons',
  },
  'mobile-rights': {
    description: '查询并领取本月权益订单、新青年瑞幸与待领 AI 豆。',
    icon: <CrownOutlined />,
    issueKey: '/mobile-rights',
  },
  'member-benefits': {
    description: '按账号核对已订会员与全网随心系权益余额并引导领取。',
    icon: <CrownOutlined />,
    issueKey: '/member-benefits',
  },
  bills: {
    description: '按月查看账单费用构成、套餐余量进度与已订业务明细。',
    icon: <FileSearchOutlined />,
    issueKey: '/information',
  },
};

export function HomePage() {
  const [accounts, setAccounts] = useState<AccountPublic[]>([]);
  const [accountsWarning, setAccountsWarning] = useState('');
  const [tasks, setTasks] = useState<LingxiTask[] | null>(null);
  const [recharge, setRecharge] = useState<RechargeAccountsSummary | null>(null);
  const [rechargeUnavailable, setRechargeUnavailable] = useState(false);
  const [features, setFeatures] = useState<FeatureItem[]>([]);
  const [issues, setIssues] = useState<NavigationIssuesResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const [previewTask, setPreviewTask] = useState<LingxiTask | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState('');

  const beijingDate = useMemo(
    () =>
      new Intl.DateTimeFormat('zh-CN', {
        timeZone: 'Asia/Shanghai',
        month: 'long',
        day: 'numeric',
        weekday: 'long',
      }).format(new Date()),
    [],
  );

  const refreshDashboard = useRefreshQueue(async () => {
    const [loginsRes, tasksRes, rechargeRes] = await Promise.allSettled([
      fetchLogins(),
      fetchLingxiTasks(),
      fetchRechargeSummary(),
    ]);

    if (loginsRes.status === 'fulfilled') {
      setAccounts(loginsRes.value.accounts);
      setAccountsWarning(loginsRes.value.warning || '');
    }
    if (tasksRes.status === 'fulfilled') {
      setTasks(tasksRes.value.tasks);
    } else {
      setTasks(null);
    }
    if (rechargeRes.status === 'fulfilled') {
      setRecharge(rechargeRes.value);
      setRechargeUnavailable(false);
    } else {
      setRecharge(null);
      setRechargeUnavailable(true);
    }
    setLoading(false);
  });

  useEffect(() => {
    void refreshDashboard();
    return subscribeWindowEvents([WORKSPACE_EVENTS.accountsChanged, 'focus'], () => {
      void refreshDashboard();
    });
  }, [refreshDashboard]);

  useVisibilityPoll(() => {
    void refreshDashboard();
  }, 15000);

  const openTaskPreview = useCallback(async (id: string) => {
    setPreviewOpen(true);
    setPreviewLoading(true);
    setPreviewError('');
    setPreviewTask(null);
    try {
      const { task } = await fetchLingxiTaskDetail(id);
      setPreviewTask(task);
    } catch (error) {
      setPreviewError(error instanceof Error ? error.message : '无法读取任务详情。');
    } finally {
      setPreviewLoading(false);
    }
  }, []);

  const activeAccountCount = accounts.filter((item) => item.status === 'active').length;
  const loginRequiredAccounts = accounts.filter((item) => item.status === 'login_required');

  const lingxiWaitingCount = useMemo(
    () => (tasks ? tasks.filter((job) => job.enabled && !ACTIVE_STATES.has(job.state)).length : null),
    [tasks],
  );
  const lingxiActiveCount = useMemo(
    () => (tasks ? tasks.filter((job) => ACTIVE_STATES.has(job.state)).length : 0),
    [tasks],
  );

  const rechargeWaitingCount = useMemo(() => {
    if (!recharge) return null;
    return Object.values(recharge.jobs).filter(
      (job) => job.enabled && !RECHARGE_ACTIVE_STATES.has(job.state),
    ).length;
  }, [recharge]);

  const totalIssues = useMemo(() => {
    if (!issues) return 0;
    const issueEntries = Object.entries(issues.counts).filter(
      ([key]) => key !== '/member-benefits' && key !== '/net-age',
    );
    return issueEntries.reduce((sum, [, count]) => sum + count, 0);
  }, [issues]);

  const sortedAccounts = useMemo(() => {
    const priority = (status: string) =>
      status === 'login_required' ? 0 : status === 'retry' || status === 'restoring' ? 1 : 2;
    return [...accounts].sort((a, b) => priority(a.status) - priority(b.status));
  }, [accounts]);

  const recentTasks = useMemo(() => {
    if (!tasks) return [];
    return [...tasks]
      .sort(
        (a, b) =>
          Number(b.enabled) - Number(a.enabled)
          || (b.updated_at || '').localeCompare(a.updated_at || ''),
      )
      .slice(0, 8);
  }, [tasks]);

  const visibleFeatures = useMemo(
    () =>
      features.filter(
        (item) =>
          item.navigation !== 'checkin'
          && (!item.can_delete || item.active),
      ),
    [features],
  );

  const taskColumns: ColumnsType<LingxiTask> = [
    {
      title: '执行账号 / 内容',
      key: 'account_content',
      width: 156,
      render: (_, job) => (
        <Flex vertical gap={2} style={{ minWidth: 0 }}>
          <Text strong className="ws-clamp-1">
            {job.account_name}
          </Text>
          <Tooltip title={job.content}>
            <Text type="secondary" className="ws-clamp-1" style={{ fontSize: 12 }}>
              {job.content}
            </Text>
          </Tooltip>
        </Flex>
      ),
    },
    {
      title: '北京时间',
      key: 'time',
      width: 148,
      render: (_, job) => (
        <Text className="tabular-nums ws-nowrap" style={{ fontSize: 12 }}>
          {formatBeijingTime(job.enabled ? job.next_run_at : job.run_at)}
        </Text>
      ),
    },
    {
      title: '状态',
      dataIndex: 'state',
      key: 'state',
      width: 84,
      render: (state: string) => <TaskStateTag state={state} />,
    },
    {
      title: '最后有效回复',
      key: 'reply',
      render: (_, job) => {
        const text = job.last_reply?.text || job.message || '暂无回复';
        return (
          <Flex align="center" justify="space-between" gap={6} style={{ minWidth: 0 }}>
            <Tooltip title={text}>
              <Text
                type="secondary"
                className="ws-clamp-2"
                style={{ fontSize: 12, flex: 1, minWidth: 0, wordBreak: 'break-word' }}
              >
                {text}
              </Text>
            </Tooltip>
            <Button
              size="small"
              type="text"
              aria-label={`查看 ${job.account_name} 回复`}
              icon={<EyeOutlined />}
              onClick={() => void openTaskPreview(job.id)}
              style={{ flexShrink: 0 }}
            />
          </Flex>
        );
      },
    },
  ];

  return (
    <WorkspaceShell
      title="工作台"
      onFeaturesChange={setFeatures}
      onIssuesChange={setIssues}
    >
      <Flex vertical gap={16}>
        {/* Header */}
        <Flex align="center" justify="space-between" wrap gap={12}>
          <div>
            <Title level={3} style={{ margin: 0 }}>
              工作台
            </Title>
            <Text type="secondary">
              账号、对话与定时任务一处掌握 · <span className="tabular-nums">{beijingDate}</span>
            </Text>
          </div>
          <Space wrap>
            <Button icon={<ReloadOutlined />} onClick={() => void refreshDashboard()}>
              刷新
            </Button>
            <Button type="primary" icon={<PlusOutlined />} href="/lingxi/tasks?new=1">
              新建定时发送
            </Button>
          </Space>
        </Flex>

        {/* Priority Attention Alerts */}
        {accountsWarning && <Alert type="warning" showIcon title={accountsWarning} />}
        {loginRequiredAccounts.length > 0 && (
          <Alert
            type="error"
            showIcon
            title={`有 ${loginRequiredAccounts.length} 个共享账号需要重新验证`}
            description="登录态失效将影响关联业务的定时执行，可在账号管理页面完成短信恢复，其余有效账号不受影响。"
            action={
              <Button
                size="small"
                danger
                href={buildAccountManagerUrl(
                  loginRequiredAccounts.length === 1
                    ? { reloginId: loginRequiredAccounts[0]!.id }
                    : {},
                )}
              >
                立即处理
              </Button>
            }
          />
        )}

        {/* KPI Cards */}
        <Row gutter={[12, 12]}>
          <Col xs={12} md={6}>
            <Card size="small" style={{ height: '100%' }}>
              <Statistic
                title="共享账号（有效 / 总数）"
                value={`${activeAccountCount} / ${accounts.length}`}
                prefix={<TeamOutlined />}
                styles={{ content: { fontVariantNumeric: 'tabular-nums' } }}
              />
              <Text type="secondary" style={{ fontSize: 12 }}>
                {loginRequiredAccounts.length > 0
                  ? `${loginRequiredAccounts.length} 个账号待验证`
                  : '所有功能共用登录态'}
              </Text>
            </Card>
          </Col>
          <Col xs={12} md={6}>
            <Card size="small" style={{ height: '100%' }}>
              <Statistic
                title="灵犀待执行"
                value={lingxiWaitingCount ?? '—'}
                prefix={<ClockCircleOutlined />}
                styles={{ content: { fontVariantNumeric: 'tabular-nums' } }}
              />
              <Text type="secondary" style={{ fontSize: 12 }}>
                {lingxiActiveCount > 0 ? `正在执行 ${lingxiActiveCount} 项` : '按北京时间精准触发'}
              </Text>
            </Card>
          </Col>
          <Col xs={12} md={6}>
            <Card size="small" style={{ height: '100%' }}>
              <Statistic
                title="周三充值日待执行"
                value={rechargeWaitingCount ?? '—'}
                prefix={<CalendarOutlined />}
                styles={{ content: { fontVariantNumeric: 'tabular-nums' } }}
              />
              <Text type="secondary" style={{ fontSize: 12 }}>
                {rechargeUnavailable
                  ? '功能已关闭或未连接'
                  : `每周三 ${recharge?.prepare_time ?? '07:55'} 准备 / ${recharge?.run_time ?? '08:00'} 领取`}
              </Text>
            </Card>
          </Col>
          <Col xs={12} md={6}>
            <Card size="small" style={{ height: '100%' }}>
              <Statistic
                title="待处理异常"
                value={totalIssues}
                prefix={<ExclamationCircleOutlined />}
                styles={{
                  content: {
                    fontVariantNumeric: 'tabular-nums',
                    color: totalIssues > 0 ? 'var(--ant-color-error, #df6168)' : undefined,
                  },
                }}
              />
              <Text type="secondary" style={{ fontSize: 12 }}>
                {issues?.coupon_reminders?.total
                  ? `另有 ${issues.coupon_reminders.total} 张优惠话费券待用`
                  : '本地只读状态实时汇总'}
              </Text>
            </Card>
          </Col>
        </Row>

        {/* Dynamic Feature Entry Grid */}
        {visibleFeatures.length > 0 && (
          <div className="ws-home-grid" aria-label="功能入口">
            {visibleFeatures.map((feature) => {
              const meta = FEATURE_META[feature.id] ?? {
                description: feature.temporary ? '限时活动包，点击查看进度与自动设置。' : '点击进入对应业务功能。',
                icon: <GiftOutlined />,
                issueKey: feature.home,
              };
              const issueKey = meta.issueKey ?? feature.home;
              const issueCount = issues?.counts?.[issueKey] ?? 0;
              const couponCount =
                feature.id === 'coupons' ? issues?.coupon_reminders?.total ?? 0 : 0;
              const isBenefitBadge =
                feature.id === 'member-benefits' || feature.id === 'net-age';

              return (
                <a
                  key={feature.id}
                  href={feature.home}
                  style={{ textDecoration: 'none', display: 'block', minWidth: 0 }}
                >
                  <Card
                    size="small"
                    hoverable
                    style={{
                      height: '100%',
                      opacity: feature.enabled ? 1 : 0.65,
                    }}
                  >
                    <Flex vertical gap={6} style={{ height: '100%' }}>
                      <Flex align="center" justify="space-between" gap={8} style={{ minWidth: 0 }}>
                        <Flex align="center" gap={8} style={{ minWidth: 0, flex: 1 }}>
                          <span style={{ color: 'var(--ws-blue)', fontSize: 16, flexShrink: 0 }}>
                            {meta.icon}
                          </span>
                          <Text strong className="ws-clamp-1">
                            {feature.title}
                          </Text>
                        </Flex>
                        <Flex align="center" gap={4} style={{ flexShrink: 0 }}>
                          {!feature.enabled && (
                            <Tag variant="filled" style={{ marginInlineEnd: 0 }}>
                              已关闭
                            </Tag>
                          )}
                          {feature.temporary && feature.enabled && (
                            <Tag color="orange" variant="filled" style={{ marginInlineEnd: 0 }}>
                              限时
                            </Tag>
                          )}
                          {couponCount > 0 && (
                            <Badge count={couponCount} color="#1764ff" size="small" className="tabular-nums" />
                          )}
                          {issueCount > 0 && (
                            <Badge
                              count={issueCount}
                              color={isBenefitBadge ? '#0eae79' : '#df6168'}
                              size="small"
                              className="tabular-nums"
                            />
                          )}
                          <ArrowRightOutlined style={{ fontSize: 12, opacity: 0.45 }} />
                        </Flex>
                      </Flex>
                      <Text type="secondary" className="ws-clamp-2" style={{ fontSize: 12 }}>
                        {meta.description}
                      </Text>
                    </Flex>
                  </Card>
                </a>
              );
            })}
          </div>
        )}

        {/* Bottom Panels: Recent Lingxi Tasks & Shared Account Pool */}
        <div className="ws-home-panels">
          <Card
            size="small"
            title={
              <Flex align="center" gap={8}>
                <span>最近定时发送</span>
                {tasks && (
                  <Text type="secondary" className="tabular-nums" style={{ fontSize: 12 }}>
                    {tasks.length} 项任务
                  </Text>
                )}
              </Flex>
            }
            extra={<Link href="/lingxi/tasks">查看全部 →</Link>}
            styles={{ body: { padding: 0 } }}
          >
            {tasks === null && !loading ? (
              <div style={{ padding: 20 }}>
                <Alert
                  type="warning"
                  showIcon
                  title="暂时无法读取灵犀任务列表"
                  description="可能是灵犀功能已关闭或本地服务正在重连。"
                />
              </div>
            ) : (
              <Table<LingxiTask>
                size="small"
                rowKey="id"
                tableLayout="fixed"
                loading={loading}
                columns={taskColumns}
                dataSource={recentTasks}
                pagination={false}
                scroll={{ x: 580 }}
                locale={{
                  emptyText: (
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description="还没有定时任务，先创建第一项预约。"
                    />
                  ),
                }}
              />
            )}
            <Flex
              align="center"
              justify="space-between"
              wrap
              gap={8}
              style={{
                padding: '10px 16px',
                borderTop: '1px solid var(--ws-line)',
                fontSize: 12,
              }}
            >
              <Text type="secondary">已启用任务优先显示</Text>
              <Link href="/recharge/?tab=tasks">查看充值日任务 →</Link>
            </Flex>
          </Card>

          <Card
            size="small"
            title={
              <Flex align="center" gap={8}>
                <span>共享账号池</span>
                <Tag variant="filled" className="tabular-nums" style={{ marginInlineEnd: 0 }}>
                  {accounts.length}
                </Tag>
              </Flex>
            }
            extra={
              <Button
                size="small"
                type="link"
                href={buildAccountManagerUrl()}
                style={{ paddingInline: 0 }}
              >
                管理 →
              </Button>
            }
          >
            {sortedAccounts.length === 0 ? (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description="暂无共享账号，点击右上角「管理」添加"
              />
            ) : (
              <Flex vertical gap={8} style={{ maxHeight: 420, overflowY: 'auto' }}>
                {sortedAccounts.map((account) => {
                  const needsRelogin = account.status === 'login_required';
                  return (
                    <Flex
                      key={account.id}
                      align="center"
                      justify="space-between"
                      gap={8}
                      style={{
                        padding: '8px 10px',
                        borderRadius: 6,
                        background: 'var(--theme-raised)',
                      }}
                    >
                      <Flex vertical gap={2} style={{ minWidth: 0, flex: 1 }}>
                        <Flex align="center" gap={6} wrap>
                          <Text strong className="ws-clamp-1">
                            {account.name || account.phone_masked}
                          </Text>
                          {account.name && (
                            <Text type="secondary" className="tabular-nums" style={{ fontSize: 12 }}>
                              {account.phone_masked}
                            </Text>
                          )}
                        </Flex>
                        {account.message && (
                          <Tooltip title={account.message}>
                            <Text type="secondary" className="ws-clamp-1" style={{ fontSize: 11 }}>
                              {account.message}
                            </Text>
                          </Tooltip>
                        )}
                      </Flex>
                      <Space size={6} style={{ flexShrink: 0 }}>
                        <AccountStatusTag status={account.status} />
                        {needsRelogin && (
                          <Button
                            size="small"
                            danger
                            href={buildAccountManagerUrl({ reloginId: account.id })}
                          >
                            重登
                          </Button>
                        )}
                      </Space>
                    </Flex>
                  );
                })}
              </Flex>
            )}
          </Card>
        </div>

        <Text type="secondary" style={{ fontSize: 12, textAlign: 'center' }}>
          账号凭据加密保存在本机统一数据目录 · 请保持本地服务运行
        </Text>
      </Flex>

      <ExecutionDrawer
        open={previewOpen}
        loading={previewLoading}
        task={previewTask}
        error={previewError}
        onClose={() => setPreviewOpen(false)}
      />
    </WorkspaceShell>
  );
}
