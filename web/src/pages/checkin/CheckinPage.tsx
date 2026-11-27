import {
  ArrowRightOutlined,
  HistoryOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  SettingOutlined,
  StopOutlined,
} from '@ant-design/icons';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Col,
  Collapse,
  Descriptions,
  Drawer,
  Empty,
  Flex,
  Input,
  InputNumber,
  Modal,
  Row,
  Select,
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
  fetchCheckinStatus,
  runManualCheckin,
  saveCheckinAutomation,
  stopCheckinTasks,
} from '../../api/checkin';
import type {
  CheckinAttempt,
  CheckinHistoryRecord,
  CheckinStatusResponse,
  CheckinTaskRow,
} from '../../api/checkin';
import type { FeatureItem } from '../../api/types';
import { AccountRail } from '../../components/AccountRail';
import { getPageContext } from '../../core/meta';
import { WORKSPACE_EVENTS, openAccountManager, subscribeWindowEvents } from '../../core/events';
import { safeStorageGet, safeStorageSet } from '../../core/storage';
import { useRefreshQueue } from '../../shell/hooks/useRefreshQueue';
import { useVisibilityPoll } from '../../shell/hooks/useVisibilityPoll';
import { WorkspaceShell } from '../../shell/WorkspaceShell';
import { BeansTab } from './BeansTab';
import { PartnersTab } from './PartnersTab';
import { TeamsTab } from './TeamsTab';

const { Text, Title } = Typography;

const KIND_NAMES: Record<string, string> = { signin: '每日签到', flash: '签到秒杀' };
const FLASH_NAMES: Record<string, string> = { weekly: '每周秒杀', monthly: '月末秒杀' };
const ACTIVE_STATES = new Set(['preparing', 'running', 'receiving', 'stopping']);
const SIGNED_STATES = new Set(['signed', 'already_signed', 'success', 'completed']);
const STATE_NAMES: Record<string, string> = {
  waiting: '待执行',
  preparing: '准备中',
  running: '执行中',
  receiving: '接收结果',
  stopping: '正在停止',
  success: '已完成',
  completed: '已完成',
  signed: '今日已签到',
  already_signed: '今日已签到',
  unsigned: '今日未签到',
  not_signed: '今日未签到',
  pending: '今日未签到',
  unknown: '未查询',
  not_configured: '未配置',
  skipped: '本次未参与',
  available: '当前可参与',
  already_claimed: '本月已领取',
  unavailable: '暂不可参与',
  failed: '执行失败',
  error: '执行失败',
  cancelled: '已停止',
  stopped: '已停止',
  login_required: '需要重新登录',
  retry: '等待重试',
  interrupted: '已中断',
};

function cleanCheckinMessage(message?: string): string {
  const limit = '当前参与用户太多啦，请稍后重试';
  return (message || '')
    .replace(
      /(?:官方(?:未允许领取|暂时未允许此操作|限制了本次请求)|当前参与用户太多啦，请稍后重试)[（(](?:TRAFFIC_LIMITED|GWT_LIMITED)[）)]/g,
      limit,
    )
    .replace(/\b(?:TRAFFIC_LIMITED|GWT_LIMITED)\b/g, limit);
}

function formatBeijingTime(value?: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function renderStateTag(state?: string, customLabel?: string) {
  const key = state || 'unknown';
  const label = customLabel ?? STATE_NAMES[key] ?? key;
  const color = ACTIVE_STATES.has(key)
    ? 'processing'
    : ['success', 'completed', 'signed', 'already_signed', 'already_claimed'].includes(key)
      ? 'success'
      : ['failed', 'error', 'login_required', 'interrupted'].includes(key)
        ? 'error'
        : ['waiting', 'retry', 'available'].includes(key)
          ? 'warning'
          : 'default';
  return (
    <Tag color={color} variant="filled" style={{ marginInlineEnd: 0 }}>
      {label}
    </Tag>
  );
}

function isStoppable(task: CheckinTaskRow): boolean {
  return task.enabled || ACTIVE_STATES.has(task.state);
}

export function CheckinPage() {
  const pageContext = getPageContext();
  const partnerLoginsEnabled =
    pageContext.partnerLoginsEnabled !== undefined ? Boolean(pageContext.partnerLoginsEnabled) : true;

  const [model, setModel] = useState<CheckinStatusResponse | null>(null);
  const [features, setFeatures] = useState<FeatureItem[]>([]);
  const [selectedId, setSelectedId] = useState(
    () => safeStorageGet('session', 'checkin:selected-account') || '',
  );
  const [activeTab, setActiveTab] = useState('overview');
  const [partnerServiceFocus, setPartnerServiceFocus] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Decoupled modals: Auto settings vs Manual signin
  const [autoModalOpen, setAutoModalOpen] = useState(false);
  const [signinEnabled, setSigninEnabled] = useState(true);
  const [signinTime, setSigninTime] = useState('08:00');
  const [flashEnabled, setFlashEnabled] = useState(false);
  const [flashTime, setFlashTime] = useState('12:00:00');
  const [productId, setProductId] = useState('');
  const [burstCount, setBurstCount] = useState(40);
  const [burstIntervalMs, setBurstIntervalMs] = useState(50);
  const [autoError, setAutoError] = useState('');

  const [manualModalOpen, setManualModalOpen] = useState(false);
  const [manualBatch, setManualBatch] = useState(false);
  const [manualSelectedIds, setManualSelectedIds] = useState<string[]>([]);
  const [manualError, setManualError] = useState('');

  // History drawer
  const [historyTarget, setHistoryTarget] = useState<
    { mode: 'account'; id: string } | { mode: 'task'; id: string } | null
  >(null);

  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  const modelRef = useRef(model);
  modelRef.current = model;

  const refresh = useRefreshQueue<string>(async (officialLoginId = '') => {
    try {
      const data = await fetchCheckinStatus(officialLoginId);
      modelRef.current = data;
      setModel(data);
      const prev = selectedIdRef.current;
      const next = data.accounts.some((a) => a.id === prev)
        ? prev
        : (data.accounts.find((a) => a.status === 'active') ?? data.accounts[0])?.id ?? '';
      if (next !== prev) {
        setSelectedId(next);
        selectedIdRef.current = next;
        safeStorageSet('session', 'checkin:selected-account', next);
      }
    } catch (error) {
      setFeedback({
        type: 'error',
        text: `读取失败：${error instanceof Error ? error.message : '本地服务暂未连接'}`,
      });
    } finally {
      setLoading(false);
    }
  });

  useEffect(() => {
    void refresh(selectedIdRef.current);
    return subscribeWindowEvents([WORKSPACE_EVENTS.accountsChanged, 'focus'], () => {
      void refresh(selectedIdRef.current);
    });
  }, [refresh]);

  useVisibilityPoll(() => {
    if (!working) void refresh('');
  }, 5000);

  const handleSelectAccount = (id: string) => {
    if (working) return;
    setSelectedId(id);
    selectedIdRef.current = id;
    safeStorageSet('session', 'checkin:selected-account', id);
    void refresh(id);
  };

  const accounts = model?.accounts ?? [];
  const currentAccount = useMemo(
    () => accounts.find((a) => a.id === selectedId),
    [accounts, selectedId],
  );
  const accountTasks = useMemo(
    () => (model?.tasks ?? []).filter((t) => t.login_id === selectedId),
    [model, selectedId],
  );
  const signinTask = accountTasks.find((t) => t.kind === 'signin');
  const flashTask = accountTasks.find((t) => t.kind === 'flash');

  const checkinChannels = useMemo(
    () => features.filter((f) => f.navigation === 'checkin' && f.active),
    [features],
  );

  const openAutoModal = async () => {
    if (working) return;
    await refresh('');
    const cfg = modelRef.current?.automation;
    if (cfg) {
      setSigninEnabled(cfg.signin_enabled);
      setSigninTime(cfg.signin_time || '08:00');
      setFlashEnabled(cfg.flash_enabled);
      setFlashTime(cfg.flash_time || '12:00:00');
      setProductId(cfg.product_id || '');
      setBurstCount(cfg.burst_count || 40);
      setBurstIntervalMs(Math.round((cfg.burst_interval ?? 0.05) * 1000));
    }
    setAutoError('');
    setAutoModalOpen(true);
  };

  const handleSaveAuto = async () => {
    if (working) return;
    if (!signinEnabled && !flashEnabled) {
      setAutoError('请至少启用一项自动任务。');
      return;
    }
    setWorking(true);
    setAutoError('');
    try {
      const res = await saveCheckinAutomation({
        signin_enabled: signinEnabled,
        signin_time: signinTime,
        flash_enabled: flashEnabled,
        flash_time: flashTime,
        product_id: productId,
        burst_count: burstCount,
        burst_interval: burstIntervalMs / 1000,
      });
      setAutoModalOpen(false);
      setFeedback({ type: 'success', text: res.message || '自动任务已保存。' });
      await refresh('');
    } catch (error) {
      setAutoError(error instanceof Error ? error.message : '自动任务保存失败。');
    } finally {
      setWorking(false);
    }
  };

  const openManualModal = (batch: boolean) => {
    if (working) return;
    const activeAccounts = accounts.filter((a) => a.status === 'active');
    if (!batch) {
      if (!currentAccount || currentAccount.status !== 'active') {
        setFeedback({ type: 'error', text: '请先恢复当前账号的登录。' });
        return;
      }
      setManualSelectedIds([currentAccount.id]);
    } else {
      setManualSelectedIds(activeAccounts.map((a) => a.id));
    }
    setManualBatch(batch);
    setManualError('');
    setManualModalOpen(true);
  };

  const handleManualSubmit = async () => {
    if (working) return;
    if (manualSelectedIds.length === 0) {
      setManualError('请选择至少一个可用账号。');
      return;
    }
    setWorking(true);
    setManualError('');
    try {
      const res = await runManualCheckin(manualSelectedIds);
      setManualModalOpen(false);
      setFeedback({
        type: 'success',
        text: res.message || '签到请求已完成，请查看各账号执行记录。',
      });
      await refresh(selectedIdRef.current);
    } catch (error) {
      setManualError(error instanceof Error ? error.message : '签到失败。');
    } finally {
      setWorking(false);
    }
  };

  const handleStopTasks = async (ids: string[]) => {
    if (working || ids.length === 0) return;
    setWorking(true);
    try {
      const res = await stopCheckinTasks(ids);
      setFeedback({
        type: 'success',
        text: res.message || '停止请求已提交，正在执行的结果会保留。',
      });
      await refresh('');
    } catch (error) {
      setFeedback({
        type: 'error',
        text: error instanceof Error ? error.message : '停止任务失败。',
      });
    } finally {
      setWorking(false);
    }
  };

  const railItems = useMemo(
    () =>
      accounts.map((account) => ({
        id: account.id,
        name: account.name || account.phone_masked,
        phoneMasked: account.phone_masked,
        status: account.status,
      })),
    [accounts],
  );

  const signinCoverage = new Set(
    (model?.tasks ?? []).filter((t) => t.kind === 'signin' && t.enabled).map((t) => t.login_id),
  ).size;
  const flashCoverage = new Set(
    (model?.tasks ?? []).filter((t) => t.kind === 'flash' && t.enabled).map((t) => t.login_id),
  ).size;

  const calibration = model?.calibration;
  const calibrationText =
    calibration?.state === 'ready'
      ? `已统一校时 · 服务器相对本机 ${calibration.offset_ms >= 0 ? '+' : ''}${calibration.offset_ms.toFixed(1)} ms · ${calibration.samples} 个样本`
      : calibration?.state === 'running'
        ? '正在统一校时，所有账号共用同一结果…'
        : calibration?.state === 'fallback'
          ? `统一校时未完成，本轮使用本机时间：${calibration.message || ''}`
          : '执行前自动统一校时一次，所有账号共用同一结果。';

  const historyRecords: CheckinHistoryRecord[] = useMemo(() => {
    if (!historyTarget || !model) return [];
    if (historyTarget.mode === 'account') {
      return model.tasks
        .filter((t) => t.login_id === historyTarget.id)
        .flatMap((t) => (t.history ?? []).map((rec) => ({ ...rec, kind: t.kind })))
        .sort((a, b) => (b.time || '').localeCompare(a.time || ''));
    }
    const task = model.tasks.find((t) => t.id === historyTarget.id);
    return task ? [...(task.history ?? [])].reverse() : [];
  }, [historyTarget, model]);

  const attemptColumns: TableColumnsType<CheckinAttempt> = [
    {
      title: '请求',
      key: 'idx',
      width: 90,
      render: (_, row) => (row.followup ? '延后补试' : `第 ${row.index ?? '?'} 次`),
    },
    {
      title: '实际发起（北京时间）',
      dataIndex: 'sent_at',
      key: 'sent_at',
      width: 190,
      render: (value?: string) => (
        <Text className="tabular-nums" style={{ fontSize: 12 }}>
          {value ? `${formatBeijingTime(value)}.${value.match(/\.(\d{3})/)?.[1] || '000'}` : '未发送'}
        </Text>
      ),
    },
    {
      title: '结果',
      dataIndex: 'message',
      key: 'message',
      render: (msg?: string) => cleanCheckinMessage(msg),
    },
  ];

  const handleOpenPartnerLogin = useCallback((service: string) => {
    setPartnerServiceFocus(service);
    setActiveTab('partners');
  }, []);

  const productOptions = useMemo(() => {
    const opts = (model?.products ?? []).map((product) => ({
      value: product.id,
      label: `${product.name} · ${product.label || `消耗：${product.cost ?? '待官方确认'}`}${product.available === false ? '（当前未开放）' : ''}`,
      disabled: product.selectable !== true,
    }));
    const savedId = model?.automation?.product_id;
    if (savedId && !opts.some((o) => o.value === savedId)) {
      opts.push({ value: savedId, label: '官方秒杀券 · 自动识别场次', disabled: false });
    }
    return opts;
  }, [model]);

  const renderTaskBlock = (task: CheckinTaskRow | undefined, kind: 'signin' | 'flash') => {
    if (!task) {
      return (
        <Text type="secondary" style={{ fontSize: 12 }}>
          未配置自动任务
        </Text>
      );
    }
    const active = ACTIVE_STATES.has(task.state);
    const paused = !active && Boolean(task.paused_until);
    const canStop = isStoppable(task);
    return (
      <Flex
        vertical
        gap={6}
        style={{
          marginTop: 10,
          paddingTop: 10,
          borderTop: '1px solid var(--ws-line)',
        }}
      >
        <Flex align="center" justify="space-between" gap={8}>
          <Space size={6}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              自动安排
            </Text>
            {active
              ? renderStateTag(task.state)
              : paused
                ? renderStateTag('stopped', task.flash_kind === 'weekly' ? '本周暂停' : '本月暂停')
                : renderStateTag(
                    task.enabled ? 'waiting' : 'stopped',
                    task.enabled ? '已开启' : '已关闭',
                  )}
          </Space>
          <Space size={4}>
            <Button
              size="small"
              icon={<HistoryOutlined />}
              onClick={() => setHistoryTarget({ mode: 'task', id: task.id })}
            >
              记录
            </Button>
            {canStop && (
              <Button
                size="small"
                danger
                icon={<StopOutlined />}
                disabled={working}
                onClick={() => void handleStopTasks([task.id])}
              >
                停止
              </Button>
            )}
          </Space>
        </Flex>
        <Descriptions size="small" column={1}>
          {task.next_run_at && (
            <Descriptions.Item label={paused ? '恢复检查' : '下次检查'}>
              <span className="tabular-nums">{formatBeijingTime(task.next_run_at)}</span>
            </Descriptions.Item>
          )}
          {task.last_run_at && (
            <Descriptions.Item label={kind === 'flash' ? '上次检查' : '上次执行'}>
              <span className="tabular-nums">{formatBeijingTime(task.last_run_at)}</span>
            </Descriptions.Item>
          )}
        </Descriptions>
        {kind === 'flash' && (
          <Text type="secondary" style={{ fontSize: 12 }}>
            最多 {task.burst_count ?? 40} 次 · 间隔 {Math.round((task.burst_interval ?? 0.05) * 1000)} 毫秒
          </Text>
        )}
        {task.message && (
          <Text type="secondary" style={{ fontSize: 12 }}>
            {cleanCheckinMessage(task.message)}
          </Text>
        )}
      </Flex>
    );
  };

  return (
    <WorkspaceShell title="签到有礼" onFeaturesChange={setFeatures}>
      <Flex vertical gap={16}>
        <Flex align="center" justify="space-between" wrap gap={12}>
          <div>
            <Title level={4} style={{ margin: 0 }}>
              签到有礼
            </Title>
            <Text type="secondary">
              自动任务覆盖范围 · 签到 {signinCoverage} 个账号 · 秒杀 {flashCoverage} 个账号
            </Text>
          </div>
          <Space wrap>
            <Button
              icon={<ReloadOutlined />}
              loading={loading}
              onClick={() => void refresh(selectedIdRef.current)}
            >
              刷新
            </Button>
            <Button
              icon={<PlayCircleOutlined />}
              disabled={
                working
                || !currentAccount
                || currentAccount.status !== 'active'
                || SIGNED_STATES.has(currentAccount.today_state ?? '')
              }
              onClick={() => openManualModal(false)}
            >
              立即签到
            </Button>
            <Button
              disabled={working || !accounts.some((a) => a.status === 'active')}
              onClick={() => openManualModal(true)}
            >
              批量签到
            </Button>
            <Button
              type="primary"
              icon={<SettingOutlined />}
              disabled={working || !model}
              onClick={() => void openAutoModal()}
            >
              配置自动任务
            </Button>
          </Space>
        </Flex>

        {model?.warning && <Alert type="warning" showIcon title={model.warning} />}
        {feedback && <Alert type={feedback.type} showIcon title={feedback.text} />}

        <div className="ws-account-layout">
          <AccountRail
            items={railItems}
            selectedId={selectedId}
            onSelect={handleSelectAccount}
            emptyText="请先通过账号管理登录"
          />

          <Flex vertical gap={12} style={{ minWidth: 0 }}>
            <Card size="small">
              <Tabs
                activeKey={activeTab}
                onChange={setActiveTab}
                items={[
                  {
                    key: 'overview',
                    label: '签到与秒杀',
                    children: (
                      <Flex vertical gap={12}>
                        <Flex align="center" justify="space-between" wrap gap={8}>
                          <Space>
                            <Text strong>
                              {currentAccount
                                ? `${currentAccount.name || currentAccount.phone_masked} · ${currentAccount.phone_masked}`
                                : '尚未选择账号'}
                            </Text>
                            {currentAccount?.status === 'login_required' && (
                              <Button
                                size="small"
                                type="primary"
                                onClick={() =>
                                  openAccountManager({ reloginId: currentAccount.id })
                                }
                              >
                                重新登录
                              </Button>
                            )}
                          </Space>
                          <Button
                            size="small"
                            icon={<HistoryOutlined />}
                            disabled={!currentAccount}
                            onClick={() =>
                              currentAccount
                              && setHistoryTarget({ mode: 'account', id: currentAccount.id })
                            }
                          >
                            全部执行记录
                          </Button>
                        </Flex>

                        {!currentAccount ? (
                          <Empty
                            image={Empty.PRESENTED_IMAGE_SIMPLE}
                            description="请先从账号管理登录并选择账号。"
                          />
                        ) : (
                          <Row gutter={[12, 12]}>
                            <Col xs={24} md={12}>
                              <Card
                                size="small"
                                title="每日签到"
                                extra={renderStateTag(
                                  SIGNED_STATES.has(currentAccount.today_state ?? '')
                                    ? 'signed'
                                    : currentAccount.today_state,
                                )}
                              >
                                <Descriptions size="small" column={1}>
                                  <Descriptions.Item label="当月累计">
                                    <Text strong className="tabular-nums">
                                      {currentAccount.month_count ?? '—'}
                                      {currentAccount.month_count != null ? ' 次' : ''}
                                    </Text>
                                  </Descriptions.Item>
                                  <Descriptions.Item label="最近签到">
                                    <span className="tabular-nums">
                                      {formatBeijingTime(currentAccount.last_signin_at)}
                                    </span>
                                  </Descriptions.Item>
                                </Descriptions>
                                {currentAccount.signin_message && (
                                  <Text
                                    type="secondary"
                                    style={{ fontSize: 12, display: 'block', marginTop: 4 }}
                                  >
                                    {cleanCheckinMessage(currentAccount.signin_message)}
                                  </Text>
                                )}
                                {renderTaskBlock(signinTask, 'signin')}
                              </Card>
                            </Col>

                            <Col xs={24} md={12}>
                              <Card
                                size="small"
                                title={
                                  FLASH_NAMES[currentAccount.flash_kind ?? ''] || '签到秒杀'
                                }
                                extra={renderStateTag(
                                  currentAccount.flash_state,
                                  currentAccount.flash_state === 'already_claimed'
                                    && currentAccount.flash_kind === 'weekly'
                                    ? '本周已领取'
                                    : undefined,
                                )}
                              >
                                <Descriptions size="small" column={1}>
                                  {currentAccount.flash_next_at && (
                                    <Descriptions.Item label="下场活动">
                                      <span className="tabular-nums">
                                        {formatBeijingTime(currentAccount.flash_next_at)}
                                      </span>
                                    </Descriptions.Item>
                                  )}
                                  <Descriptions.Item label="校时状态">
                                    <Text type="secondary" style={{ fontSize: 12 }}>
                                      {calibrationText}
                                    </Text>
                                  </Descriptions.Item>
                                </Descriptions>
                                {currentAccount.flash_message && (
                                  <Text
                                    type="secondary"
                                    style={{ fontSize: 12, display: 'block', marginTop: 4 }}
                                  >
                                    {cleanCheckinMessage(currentAccount.flash_message)}
                                  </Text>
                                )}
                                {renderTaskBlock(flashTask, 'flash')}
                              </Card>
                            </Col>
                          </Row>
                        )}

                        <Text type="secondary" style={{ fontSize: 12 }}>
                          {currentAccount?.refreshing
                            ? '正在核对当前账号的官方进度…'
                            : model?.server_time
                              ? `北京时间 · 最近同步 ${formatBeijingTime(model.server_time)}`
                              : '等待同步…'}
                        </Text>
                      </Flex>
                    ),
                  },
                  {
                    key: 'beans',
                    label: 'AI 豆任务与兑换',
                    children: (
                      <BeansTab
                        active={activeTab === 'beans'}
                        account={currentAccount}
                        accounts={accounts}
                        partnerLoginsEnabled={partnerLoginsEnabled}
                        onOpenPartnerLogin={handleOpenPartnerLogin}
                      />
                    ),
                  },
                  {
                    key: 'teams',
                    label: '组团签到',
                    children: (
                      <TeamsTab
                        teamAwards={model?.team_awards}
                        onAfterAwardCheck={() => refresh('')}
                      />
                    ),
                  },
                  ...(partnerLoginsEnabled
                    ? [
                        {
                          key: 'partners',
                          label: '合作方登录',
                          children: (
                            <PartnersTab
                              active={activeTab === 'partners'}
                              account={currentAccount}
                              initialService={partnerServiceFocus}
                            />
                          ),
                        },
                      ]
                    : []),
                ]}
              />
            </Card>

            {checkinChannels.map((channel) => (
              <Card key={channel.id} size="small">
                <Flex align="center" justify="space-between" gap={12}>
                  <Space size={8}>
                    <Text strong>{channel.title}</Text>
                    {channel.id === 'wechat-checkin' && (
                      <Tag color="green" variant="filled">
                        独立登录与签到记录
                      </Tag>
                    )}
                  </Space>
                  <Button type="link" href={channel.home} icon={<ArrowRightOutlined />} iconPlacement="end">
                    打开渠道
                  </Button>
                </Flex>
              </Card>
            ))}
          </Flex>
        </div>
      </Flex>

      <Modal
        open={autoModalOpen}
        title="配置自动任务"
        okText="保存自动任务"
        cancelText="取消"
        confirmLoading={working}
        onOk={() => void handleSaveAuto()}
        onCancel={() => {
          if (!working) setAutoModalOpen(false);
        }}
      >
        <Flex vertical gap={14}>
          <Text type="secondary">
            默认应用于所有有效账号，新增或恢复登录后自动纳入，无需选择账号。
          </Text>

          <Card size="small">
            <Flex vertical gap={10}>
              <Flex align="center" justify="space-between">
                <Text strong>每日自动签到</Text>
                <Switch checked={signinEnabled} onChange={setSigninEnabled} />
              </Flex>
              {signinEnabled && (
                <div>
                  <Text style={{ display: 'block', marginBottom: 4 }}>每日开始时间（北京时间）</Text>
                  <Input
                    type="time"
                    value={signinTime}
                    onChange={(event) => setSigninTime(event.target.value)}
                  />
                </div>
              )}
            </Flex>
          </Card>

          <Card size="small">
            <Flex vertical gap={10}>
              <Flex align="center" justify="space-between">
                <Text strong>签到秒杀</Text>
                <Switch
                  checked={flashEnabled}
                  disabled={productOptions.length === 0}
                  onChange={setFlashEnabled}
                />
              </Flex>
              {flashEnabled && (
                <>
                  <div>
                    <Text style={{ display: 'block', marginBottom: 4 }}>目标商品</Text>
                    <Select
                      style={{ width: '100%' }}
                      value={productId || undefined}
                      placeholder="请选择商品"
                      options={productOptions}
                      onChange={setProductId}
                    />
                  </div>
                  <div>
                    <Text style={{ display: 'block', marginBottom: 4 }}>发起时间（北京时间）</Text>
                    <Input
                      type="time"
                      step={1}
                      value={flashTime}
                      onChange={(event) => setFlashTime(event.target.value)}
                    />
                  </div>
                  <Flex gap={12} wrap>
                    <div>
                      <Text style={{ display: 'block', marginBottom: 4 }}>尝试次数</Text>
                      <InputNumber
                        min={1}
                        max={100}
                        precision={0}
                        value={burstCount}
                        onChange={(v) => typeof v === 'number' && setBurstCount(v)}
                      />
                    </div>
                    <div>
                      <Text style={{ display: 'block', marginBottom: 4 }}>发起间隔（毫秒）</Text>
                      <InputNumber
                        min={10}
                        max={5000}
                        value={burstIntervalMs}
                        onChange={(v) => typeof v === 'number' && setBurstIntervalMs(v)}
                      />
                    </div>
                  </Flex>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {calibrationText}
                  </Text>
                </>
              )}
            </Flex>
          </Card>

          {autoError && <Alert type="error" showIcon title={autoError} />}
        </Flex>
      </Modal>

      <Modal
        open={manualModalOpen}
        title={manualBatch ? '批量立即签到' : '立即签到'}
        okText="开始签到"
        cancelText="取消"
        confirmLoading={working}
        onOk={() => void handleManualSubmit()}
        onCancel={() => {
          if (!working) setManualModalOpen(false);
        }}
      >
        <Flex vertical gap={12}>
          {manualBatch ? (
            <>
              <Flex align="center" justify="space-between">
                <Text type="secondary">选择本次需要签到的账号（每个账号今天最多一次）</Text>
                <Button
                  size="small"
                  onClick={() => {
                    const activeIds = accounts
                      .filter((a) => a.status === 'active')
                      .map((a) => a.id);
                    setManualSelectedIds((prev) =>
                      prev.length === activeIds.length ? [] : activeIds,
                    );
                  }}
                >
                  全选 / 清空
                </Button>
              </Flex>
              <Checkbox.Group
                value={manualSelectedIds}
                onChange={(vals) => setManualSelectedIds(vals.map(String))}
              >
                <Flex vertical gap={6}>
                  {accounts.map((acc) => (
                    <Checkbox key={acc.id} value={acc.id} disabled={acc.status !== 'active'}>
                      {acc.name || acc.phone_masked} · {acc.phone_masked}
                      {acc.status !== 'active' ? '（不可用）' : ''}
                    </Checkbox>
                  ))}
                </Flex>
              </Checkbox.Group>
            </>
          ) : (
            <Text>
              确认为{' '}
              <Text strong>
                {currentAccount
                  ? `${currentAccount.name || currentAccount.phone_masked}（${currentAccount.phone_masked}）`
                  : ''}
              </Text>{' '}
              立即执行今日签到？
            </Text>
          )}
          {manualError && <Alert type="error" showIcon title={manualError} />}
        </Flex>
      </Modal>

      <Drawer
        open={historyTarget !== null}
        title="签到与秒杀执行记录"
        size={600}
        onClose={() => setHistoryTarget(null)}
        destroyOnHidden
      >
        {historyRecords.length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无执行记录。" />
        ) : (
          <Flex vertical gap={12}>
            {historyRecords.map((rec, idx) => (
              <Card
                key={`${rec.time ?? ''}-${idx}`}
                size="small"
                title={
                  <Space size={8}>
                    <Text className="tabular-nums" style={{ fontSize: 12 }}>
                      {rec.kind || rec.flash_kind
                        ? `${FLASH_NAMES[rec.flash_kind ?? ''] || KIND_NAMES[rec.kind ?? ''] || rec.kind} · `
                        : ''}
                      {formatBeijingTime(rec.time)}
                    </Text>
                    {renderStateTag(rec.state)}
                  </Space>
                }
              >
                <Flex vertical gap={8}>
                  <Text>{cleanCheckinMessage(rec.message) || '—'}</Text>
                  {rec.attempts && rec.attempts.length > 0 && (
                    <Collapse
                      size="small"
                      items={[
                        {
                          key: 'attempts',
                          label: `查看 ${rec.attempt_count ?? rec.attempts.length} 次请求明细`,
                          children: (
                            <Table
                              rowKey="_rowKey"
                              size="small"
                              pagination={false}
                              columns={attemptColumns}
                              dataSource={rec.attempts.map((row, i) => ({
                                ...row,
                                _rowKey: `${row.index ?? i}-${row.sent_at ?? ''}`,
                              }))}
                            />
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
