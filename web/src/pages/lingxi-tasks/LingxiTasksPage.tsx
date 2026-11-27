import {
  ApiOutlined,
  DeleteOutlined,
  EditOutlined,
  EyeOutlined,
  PlusOutlined,
  ReloadOutlined,
  SearchOutlined,
  SettingOutlined,
  StopOutlined,
  SyncOutlined,
} from '@ant-design/icons';
import {
  Alert,
  App,
  Button,
  Card,
  Collapse,
  Empty,
  Flex,
  Input,
  Segmented,
  Select,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  fetchLingxiTaskDetail,
  fetchLingxiTasks,
  stopLingxiTask,
  stopLingxiTasksBatch,
  syncLingxiSettingsNow,
  syncLingxiTaskSchedules,
} from '../../api/lingxi';
import type { LingxiApiSyncSettings, LingxiSettings, LingxiTask } from '../../api/lingxi';
import { AccountRail } from '../../components/AccountRail';
import type { AccountRailItem } from '../../components/AccountRail';
import { ExecutionDrawer } from '../../components/ExecutionDrawer';
import { TaskStateTag } from '../../components/StatusBadge';
import { WORKSPACE_EVENTS, buildAccountManagerUrl, subscribeWindowEvents } from '../../core/events';
import { useRefreshQueue } from '../../shell/hooks/useRefreshQueue';
import { useSubmitGuard } from '../../shell/hooks/useSubmitGuard';
import { useVisibilityPoll } from '../../shell/hooks/useVisibilityPoll';
import { WorkspaceShell } from '../../shell/WorkspaceShell';
import {
  ACTIVE_STATES,
  STATE_LABELS,
  canBatchAdjust,
  canDeleteTask,
  canStopTask,
  filterTasks,
  formatBeijingTime,
  formatTaskContentSummary,
  isApiTimeTask,
  taskGroup,
} from './taskModel';
import type { TaskGroup } from './taskModel';
import {
  BatchAdjustModal,
  DeleteConfirmModal,
  SendSettingsModal,
  TaskEditorModal,
} from './TaskModals';

const { Paragraph, Title, Text, Link } = Typography;

export const LINGXI_ACTIVE_POLL_MS = 2000;
export const LINGXI_IDLE_POLL_MS = 10000;
export const LINGXI_UPCOMING_WINDOW_MS = 60_000;

export function computeLingxiPollIntervalMs(
  tasks: LingxiTask[],
  settings: Pick<LingxiSettings, 'running' | 'queued'>,
  now = Date.now(),
): number {
  if (settings.running > 0 || settings.queued > 0) {
    return LINGXI_ACTIVE_POLL_MS;
  }
  for (const task of tasks) {
    if (ACTIVE_STATES.has(task.state)) {
      return LINGXI_ACTIVE_POLL_MS;
    }
    if (!task.enabled) continue;
    const dueAt = Date.parse(task.next_run_at || task.run_at);
    if (Number.isFinite(dueAt) && dueAt - now <= LINGXI_UPCOMING_WINDOW_MS) {
      return LINGXI_ACTIVE_POLL_MS;
    }
  }
  return LINGXI_IDLE_POLL_MS;
}

export function LingxiTasksPage() {
  const { message } = App.useApp();
  const [tasks, setTasks] = useState<LingxiTask[]>([]);
  const [settings, setSettings] = useState<LingxiSettings>({
    concurrency: 256,
    running: 0,
    queued: 0,
  });
  const [apiSync, setApiSync] = useState<LingxiApiSyncSettings | null>(null);
  const [warning, setWarning] = useState('');
  const [loadError, setLoadError] = useState('');
  const [lastSyncText, setLastSyncText] = useState('北京时间 · 自动刷新');
  const [initialLoading, setInitialLoading] = useState(true);

  const [selectedAccountId, setSelectedAccountId] = useState('');
  const [groupFilter, setGroupFilter] = useState<TaskGroup>('all');
  const [stateFilter, setStateFilter] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedRowKeys, setSelectedRowKeys] = useState<string[]>([]);

  // 5 Modals / Drawers state
  const [editorState, setEditorState] = useState<{ open: boolean; id: string }>({
    open: false,
    id: '',
  });
  const [batchOpen, setBatchOpen] = useState(false);
  const [deleteIds, setDeleteIds] = useState<string[] | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [detailId, setDetailId] = useState('');
  const [detailTask, setDetailTask] = useState<LingxiTask | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const detailSignatureRef = useRef('');
  const detailIdRef = useRef('');
  detailIdRef.current = detailId;

  const { submitting: batchStopping, run: runBatchStop } = useSubmitGuard();
  const { submitting: syncingSchedule, run: runScheduleSync } = useSubmitGuard();
  const { submitting: syncingDailyApi, run: runDailyApiSync } = useSubmitGuard();

  const refreshDetail = useCallback(async (id: string) => {
    if (!id) return;
    try {
      const { task } = await fetchLingxiTaskDetail(id);
      if (detailIdRef.current !== id) return;
      const sig = JSON.stringify(task);
      if (sig !== detailSignatureRef.current) {
        detailSignatureRef.current = sig;
        setDetailTask(task);
      }
      setDetailError('');
    } catch (error) {
      if (detailIdRef.current === id) {
        setDetailError(error instanceof Error ? error.message : '无法读取任务详情。');
      }
    } finally {
      if (detailIdRef.current === id) {
        setDetailLoading(false);
      }
    }
  }, []);

  const refreshTasks = useRefreshQueue(async () => {
    try {
      const data = await fetchLingxiTasks();
      setTasks(data.tasks);
      setSettings(data.settings);
      setApiSync(data.api_sync ?? null);
      setWarning(data.warning || '');
      setLoadError('');
      setLastSyncText(
        `北京时间 · 最近同步 ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`,
      );
      if (detailIdRef.current) {
        await refreshDetail(detailIdRef.current);
      }
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : '本地服务未连接。');
      setLastSyncText('本地服务未连接');
    } finally {
      setInitialLoading(false);
    }
  });

  useEffect(() => {
    void refreshTasks();
    if (new URLSearchParams(window.location.search).get('new') === '1') {
      setEditorState({ open: true, id: '' });
    }
    return subscribeWindowEvents([WORKSPACE_EVENTS.accountsChanged, 'focus'], () => {
      void refreshTasks();
    });
  }, [refreshTasks]);

  const pollIntervalMs = computeLingxiPollIntervalMs(tasks, settings);

  useVisibilityPoll(() => {
    void refreshTasks();
  }, pollIntervalMs);

  const accountRailItems = useMemo<AccountRailItem[]>(() => {
    const map = new Map<
      string,
      { name: string; phoneMasked: string; status: string; count: number; hasIssue: boolean }
    >();
    for (const task of tasks) {
      const existing = map.get(task.login_id);
      const isIssue =
        ['missing', 'login_required'].includes(task.account_status)
        || ['failed', 'partial', 'interrupted', 'missed'].includes(task.state);
      if (existing) {
        existing.count += 1;
        existing.hasIssue = existing.hasIssue || isIssue;
      } else {
        map.set(task.login_id, {
          name: task.account_name,
          phoneMasked: task.phone_masked,
          status: task.account_status,
          count: 1,
          hasIssue: isIssue,
        });
      }
    }
    return [...map.entries()].map(([id, info]) => ({
      id,
      name: info.name,
      phoneMasked: info.phoneMasked,
      status: info.status,
      badgeCount: info.count,
      badgeTone: info.hasIssue ? 'error' : 'default',
    }));
  }, [tasks]);

  const groupCounts = useMemo(() => {
    const counts = { all: tasks.length, waiting: 0, active: 0, ended: 0 };
    for (const task of tasks) {
      counts[taskGroup(task)] += 1;
    }
    return counts;
  }, [tasks]);

  const visibleTasks = useMemo(
    () =>
      filterTasks(tasks, {
        accountId: selectedAccountId,
        group: groupFilter,
        state: stateFilter,
        query: searchQuery,
      }),
    [tasks, selectedAccountId, groupFilter, stateFilter, searchQuery],
  );

  useEffect(() => {
    const visibleSet = new Set(visibleTasks.map((item) => item.id));
    setSelectedRowKeys((prev) => {
      const next = prev.filter((id) => visibleSet.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [visibleTasks]);

  const selectedTasks = useMemo(
    () => tasks.filter((item) => selectedRowKeys.includes(item.id)),
    [tasks, selectedRowKeys],
  );

  const canAdjustSelection =
    selectedTasks.length > 0 && selectedTasks.every((item) => canBatchAdjust(item));
  const canStopSelection = selectedTasks.some((item) => canStopTask(item));
  const canDeleteSelection =
    selectedTasks.length > 0 && selectedTasks.every((item) => canDeleteTask(item));
  const syncableTimeIds = useMemo(
    () =>
      selectedTasks
        .filter((item) => canBatchAdjust(item) && isApiTimeTask(item))
        .map((item) => item.id),
    [selectedTasks],
  );

  const openDetailDrawer = (id: string) => {
    detailSignatureRef.current = '';
    setDetailId(id);
    setDetailTask(null);
    setDetailError('');
    setDetailLoading(true);
    void refreshDetail(id);
  };

  const closeDetailDrawer = () => {
    setDetailId('');
    setDetailTask(null);
    setDetailError('');
    detailSignatureRef.current = '';
  };

  const handleStopSingle = async (task: LingxiTask) => {
    try {
      await stopLingxiTask(task.id);
      message.success('已停止后续发送，正在接收的回复会保留。');
      await refreshTasks();
    } catch (error) {
      message.error(error instanceof Error ? error.message : '停止任务失败。');
    }
  };

  const handleBatchStop = async () => {
    await runBatchStop(async () => {
      const stoppableIds = selectedTasks.filter(canStopTask).map((item) => item.id);
      if (stoppableIds.length === 0) return;
      try {
        const result = await stopLingxiTasksBatch(stoppableIds);
        message.success(result.message);
        await refreshTasks();
      } catch (error) {
        message.error(error instanceof Error ? error.message : '批量停止失败。');
      }
    });
  };

  const handleSyncSchedules = async (ids?: string[]) => {
    await runScheduleSync(async () => {
      try {
        const res = await syncLingxiTaskSchedules(ids);
        message.success(res.message);
        await refreshTasks();
      } catch (error) {
        message.error(error instanceof Error ? error.message : '同步 API 时间失败。');
      }
    });
  };

  const handleDailyApiSyncNow = async () => {
    await runDailyApiSync(async () => {
      try {
        const res = await syncLingxiSettingsNow();
        message.success(res.message);
        await refreshTasks();
      } catch (error) {
        message.error(error instanceof Error ? error.message : '从 API 获取任务失败。');
      }
    });
  };

  const hasFilters = Boolean(
    selectedAccountId || groupFilter !== 'all' || stateFilter || searchQuery.trim(),
  );

  const resetFilters = () => {
    setSelectedAccountId('');
    setGroupFilter('all');
    setStateFilter('');
    setSearchQuery('');
    setSelectedRowKeys([]);
  };

  const columns: ColumnsType<LingxiTask> = [
    {
      title: '使用账号',
      key: 'account',
      width: 126,
      render: (_, task) => {
        const needsLogin = ['missing', 'login_required'].includes(task.account_status);
        return (
          <Flex vertical gap={2} style={{ minWidth: 0 }}>
            <Text strong className="ws-clamp-1">
              {task.account_name}
            </Text>
            {task.phone_masked && task.phone_masked !== task.account_name && (
              <Text type="secondary" className="tabular-nums ws-nowrap" style={{ fontSize: 12 }}>
                {task.phone_masked}
              </Text>
            )}
            {needsLogin && (
              <div>
                <Button
                  size="small"
                  type="link"
                  danger
                  href={buildAccountManagerUrl({ reloginId: task.login_id })}
                  style={{ padding: 0, height: 'auto', fontSize: 12 }}
                >
                  账号需验证 · 去登录
                </Button>
              </div>
            )}
          </Flex>
        );
      },
    },
    {
      title: '状态',
      dataIndex: 'state',
      key: 'state',
      width: 78,
      render: (state: string) => <TaskStateTag state={state} />,
    },
    {
      title: '发送内容',
      key: 'content',
      width: 156,
      render: (_, task) => {
        const summary = formatTaskContentSummary(task);
        const isApi = task.content_mode === 'api';
        const res = task.content_resolution_summary;
        const tooltipLines = [
          task.title ? `标题：${task.title}` : '',
          isApi && task.content_source_summary
            ? `API：${task.content_source_summary.method} ${task.content_source_summary.url_display}`
            : '',
          `内容：${summary}`,
          res?.fallback_used ? `已降级兜底：${res.error}` : '',
        ]
          .filter(Boolean)
          .join('\n');
        return (
          <Tooltip title={tooltipLines}>
            <Flex vertical gap={2} style={{ minWidth: 0 }}>
              {isApi && (
                <Space size={4} wrap>
                  <Tag color="blue" variant="filled" icon={<ApiOutlined />} style={{ marginInlineEnd: 0, fontSize: 11 }}>
                    API
                  </Tag>
                  {res?.fallback_used && (
                    <Tag color="warning" variant="filled" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                      已降级
                    </Tag>
                  )}
                  {!res?.fallback_used && task.content_source_summary?.has_fallback && (
                    <Tag variant="filled" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                      有兜底
                    </Tag>
                  )}
                </Space>
              )}
              <div className="ws-clamp-2" style={{ wordBreak: 'break-word' }}>
                {summary}
              </div>
            </Flex>
          </Tooltip>
        );
      },
    },
    {
      title: '预约时间 · 北京时间',
      key: 'plan',
      width: 164,
      render: (_, task) => (
        <Flex vertical gap={2}>
          <Text className="tabular-nums ws-nowrap" style={{ fontSize: 12 }}>
            {formatBeijingTime(task.enabled ? task.next_run_at : task.active_run_at || task.run_at)}
          </Text>
          <Flex gap={4} wrap>
            <Tag
              color={task.weekly ? 'blue' : 'default'}
              variant="filled"
              style={{ marginInlineEnd: 0, fontSize: 11 }}
            >
              {task.weekly ? '每周重复' : '仅一次'}
            </Tag>
            {task.time_mode === 'api' && (
              <Tag color="cyan" variant="filled" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                API 时间
              </Tag>
            )}
            <Text type="secondary" className="tabular-nums ws-nowrap" style={{ fontSize: 12 }}>
              {task.repeat_count} 次 / {task.interval}s
            </Text>
          </Flex>
        </Flex>
      ),
    },
    {
      title: '执行进度',
      key: 'progress',
      width: 106,
      render: (_, task) => (
        <Flex vertical gap={2} className="tabular-nums">
          <Text strong className="ws-nowrap">
            {task.sent_count}/{task.repeat_count} 已发起
          </Text>
          <Text type="secondary" className="ws-nowrap" style={{ fontSize: 12 }}>
            完整回复 {task.success_count} 次
          </Text>
          {task.queued_count > 0 && (
            <Text type="warning" className="ws-nowrap" style={{ fontSize: 12 }}>
              排队 {task.queued_count} 次
            </Text>
          )}
        </Flex>
      ),
    },
    {
      title: '最后有效回复',
      key: 'reply',
      render: (_, task) => {
        const needsLogin = ['missing', 'login_required'].includes(task.account_status);
        const replyText = task.last_reply
          ? task.last_reply.text
          : needsLogin
            ? '账号需验证，请打开账号管理。'
            : task.message || '暂无回复';
        return (
          <Flex vertical gap={2} style={{ minWidth: 0 }}>
            <Tooltip
              title={
                task.last_reply
                  ? `第 ${task.last_reply.index} 次有效回复 · ${formatBeijingTime(task.last_reply.finished_at)}\n${task.last_reply.text}`
                  : replyText
              }
            >
              <div
                className="ws-clamp-2"
                style={{
                  cursor: 'pointer',
                  color: needsLogin ? 'var(--ant-color-error, #df6168)' : undefined,
                  wordBreak: 'break-word',
                }}
                onClick={() => openDetailDrawer(task.id)}
              >
                {replyText}
              </div>
            </Tooltip>
            {task.last_reply && (
              <Text type="secondary" className="tabular-nums ws-clamp-1" style={{ fontSize: 11 }}>
                第 {task.last_reply.index} 次 · {formatBeijingTime(task.last_reply.finished_at)}
              </Text>
            )}
          </Flex>
        );
      },
    },
    {
      title: '操作',
      key: 'actions',
      width: 96,
      fixed: 'end',
      render: (_, task) => {
        const isActive = ACTIVE_STATES.has(task.state);
        const stoppable = canStopTask(task);
        return (
          <Space size={4} wrap>
            <Button
              size="small"
              icon={<EyeOutlined />}
              onClick={() => openDetailDrawer(task.id)}
            >
              回复
            </Button>
            <Button
              size="small"
              type="text"
              icon={<EditOutlined />}
              disabled={isActive}
              onClick={() => setEditorState({ open: true, id: task.id })}
            >
              {task.enabled ? '调整' : '重约'}
            </Button>
            {stoppable ? (
              <Button
                size="small"
                type="text"
                danger
                icon={<StopOutlined />}
                onClick={() => void handleStopSingle(task)}
              >
                停止
              </Button>
            ) : (
              <Button
                size="small"
                type="text"
                danger
                icon={<DeleteOutlined />}
                onClick={() => setDeleteIds([task.id])}
              >
                删除
              </Button>
            )}
          </Space>
        );
      },
    },
  ];

  const deleteTargets = useMemo(
    () => (deleteIds ? tasks.filter((item) => deleteIds.includes(item.id)) : []),
    [deleteIds, tasks],
  );

  return (
    <WorkspaceShell title="定时发送" parentTitle="灵犀对话">
      <Flex vertical gap={16}>
        <section className="ws-page-hero">
          <Flex vertical gap={4} style={{ minWidth: 0 }}>
            <Title
              level={1}
              className="ws-heading-balance"
              style={{ margin: 0, fontSize: '1.375rem', lineHeight: 1.3 }}
            >
              灵犀定时发送
            </Title>
            <Text type="secondary" className="ws-prose-pretty" style={{ fontSize: '0.875rem' }}>
              按北京时间精确到秒预约发送，支持从公网 HTTPS API 定时同步口令与活动时间，多轮回复独立存档。
            </Text>
          </Flex>
          <Space wrap>
            <Tag variant="filled" className="tabular-nums" style={{ marginInlineEnd: 0 }}>
              并发 {settings.concurrency} · 进行中 {settings.running} · 排队 {settings.queued}
            </Tag>
            {apiSync?.source_summary && (
              <Button
                icon={<SyncOutlined />}
                loading={syncingDailyApi}
                onClick={() => void handleDailyApiSyncNow()}
              >
                立即从 API 获取
              </Button>
            )}
            <Button icon={<ReloadOutlined />} onClick={() => void refreshTasks()}>
              刷新
            </Button>
            <Button icon={<SettingOutlined />} onClick={() => setSettingsOpen(true)}>
              发送设置
            </Button>
            <Button
              type="primary"
              icon={<PlusOutlined />}
              onClick={() => setEditorState({ open: true, id: '' })}
            >
              新建任务
            </Button>
          </Space>
        </section>

        {warning && <Alert type="warning" showIcon title={warning} />}
        {loadError && <Alert type="error" showIcon title={loadError} />}

        {apiSync && (apiSync.enabled || apiSync.last_description || apiSync.last_message) && (
          <Card size="small">
            <Flex vertical gap={8}>
              <Flex align="center" justify="space-between" wrap gap={8}>
                <Space size={8} wrap>
                  <Tag color={apiSync.enabled ? 'processing' : 'default'} variant="filled" icon={<ApiOutlined />} style={{ marginInlineEnd: 0 }}>
                    {apiSync.enabled ? `每日 ${apiSync.fetch_time} 自动从 API 获取` : '定时 API 获取未开启'}
                  </Tag>
                  {apiSync.last_message && (
                    <Text type={apiSync.last_status === 'failed' ? 'danger' : 'secondary'} style={{ fontSize: 13 }}>
                      {apiSync.last_message}
                    </Text>
                  )}
                </Space>
                {apiSync.last_fetched_at && (
                  <Text type="secondary" className="tabular-nums" style={{ fontSize: 12 }}>
                    最近同步：{formatBeijingTime(apiSync.last_fetched_at)}
                  </Text>
                )}
              </Flex>
              {apiSync.last_description && (
                <Collapse
                  size="small"
                  items={[
                    {
                      key: 'desc',
                      label: '今日活动说明',
                      children: (
                        <Paragraph
                          copyable={{ text: apiSync.last_description }}
                          style={{ marginBottom: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 13 }}
                        >
                          {apiSync.last_description}
                        </Paragraph>
                      ),
                    },
                  ]}
                />
              )}
            </Flex>
          </Card>
        )}

        <div className="ws-account-layout">
          <AccountRail
            title="按账号定位"
            items={accountRailItems}
            selectedId={selectedAccountId}
            onSelect={setSelectedAccountId}
            allowAll
            allLabel="全部任务"
            allCount={tasks.length}
            emptyText="暂无任务账号"
          />

          <Flex vertical gap={12} style={{ minWidth: 0 }}>
            <Card size="small">
              <Flex vertical gap={12}>
                <Flex align="center" justify="space-between" wrap gap={10}>
                  <div className="ws-segmented-scroll">
                    <Segmented<TaskGroup>
                      aria-label="任务分组筛选"
                      value={groupFilter}
                      onChange={(value) => {
                        setGroupFilter(value);
                        setStateFilter('');
                      }}
                      options={[
                        { value: 'all', label: `全部 (${groupCounts.all})` },
                        { value: 'waiting', label: `待执行 (${groupCounts.waiting})` },
                        { value: 'active', label: `执行中 (${groupCounts.active})` },
                        { value: 'ended', label: `已结束 (${groupCounts.ended})` },
                      ]}
                    />
                  </div>

                  <Space wrap style={{ maxWidth: '100%' }}>
                    <Input
                      allowClear
                      prefix={<SearchOutlined />}
                      placeholder="搜索账号、尾号、内容、API 或回复"
                      aria-label="搜索任务"
                      value={searchQuery}
                      onChange={(event) => setSearchQuery(event.target.value)}
                      style={{ width: 'min(240px, 100%)' }}
                    />
                    <Select
                      aria-label="具体任务状态"
                      style={{ width: 132 }}
                      value={stateFilter}
                      onChange={setStateFilter}
                      options={[
                        { value: '', label: '所有状态' },
                        ...Object.entries(STATE_LABELS).map(([value, label]) => ({
                          value,
                          label,
                        })),
                      ]}
                    />
                    {hasFilters && (
                      <Button size="small" onClick={resetFilters}>
                        清除筛选
                      </Button>
                    )}
                  </Space>
                </Flex>

                <Flex
                  align="center"
                  justify="space-between"
                  wrap
                  gap={8}
                  style={{
                    padding: '8px 12px',
                    borderRadius: 6,
                    background: 'var(--theme-raised)',
                  }}
                >
                  <Space size={8}>
                    <Text className="tabular-nums" style={{ fontSize: 13 }}>
                      显示 {visibleTasks.length} / {tasks.length} 项 · 已选 {selectedRowKeys.length}{' '}
                      项
                    </Text>
                    {selectedRowKeys.length > 0 && (
                      <Button
                        size="small"
                        type="link"
                        onClick={() => setSelectedRowKeys([])}
                        style={{ paddingInline: 4 }}
                      >
                        取消选择
                      </Button>
                    )}
                  </Space>
                  <Space wrap size={8}>
                    {syncableTimeIds.length > 0 && (
                      <Button
                        size="small"
                        icon={<SyncOutlined />}
                        loading={syncingSchedule}
                        onClick={() => void handleSyncSchedules(syncableTimeIds)}
                      >
                        同步 API 时间
                      </Button>
                    )}
                    <Tooltip
                      title={
                        canAdjustSelection
                          ? '统一修改所选待执行任务'
                          : '仅支持批量调整状态为“待执行”的任务'
                      }
                    >
                      <Button
                        size="small"
                        disabled={!canAdjustSelection}
                        onClick={() => setBatchOpen(true)}
                      >
                        批量调整
                      </Button>
                    </Tooltip>
                    <Button
                      size="small"
                      disabled={!canStopSelection || batchStopping}
                      loading={batchStopping}
                      onClick={() => void handleBatchStop()}
                    >
                      停止所选
                    </Button>
                    <Tooltip
                      title={
                        canDeleteSelection
                          ? '删除所选任务及执行记录'
                          : '请先停止执行中的任务，等待接收结束后删除'
                      }
                    >
                      <Button
                        size="small"
                        danger
                        disabled={!canDeleteSelection}
                        onClick={() => setDeleteIds([...selectedRowKeys])}
                      >
                        删除所选
                      </Button>
                    </Tooltip>
                  </Space>
                </Flex>
              </Flex>
            </Card>

            <Card size="small" styles={{ body: { padding: 0 } }}>
              <Table<LingxiTask>
                size="small"
                rowKey="id"
                tableLayout="fixed"
                loading={initialLoading}
                columns={columns}
                dataSource={visibleTasks}
                scroll={{ x: 960 }}
                pagination={
                  visibleTasks.length > 20
                    ? { pageSize: 20, showSizeChanger: true, showTotal: (t) => `共 ${t} 项` }
                    : false
                }
                rowSelection={{
                  selectedRowKeys,
                  onChange: (keys) => setSelectedRowKeys(keys as string[]),
                }}
                locale={{
                  emptyText: (
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description={
                        tasks.length > 0
                          ? '当前筛选条件下没有任务。'
                          : '还没有定时任务，点击「新建任务」或在「发送设置」配置定时 API 获取。'
                      }
                    />
                  ),
                }}
              />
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
                <Text type="secondary" className="tabular-nums">
                  {lastSyncText}
                </Text>
                <Space size={12}>
                  <Text type="secondary">间隔按请求发起时间计算，每次回复独立保留</Text>
                  <Link href="/recharge/?tab=tasks">充值日任务 →</Link>
                </Space>
              </Flex>
            </Card>
          </Flex>
        </div>
      </Flex>

      <TaskEditorModal
        open={editorState.open}
        editingId={editorState.id}
        onClose={() => setEditorState({ open: false, id: '' })}
        onSaved={async (msg) => {
          setEditorState({ open: false, id: '' });
          message.success(msg);
          await refreshTasks();
        }}
      />

      <BatchAdjustModal
        open={batchOpen}
        tasks={selectedTasks}
        onClose={() => setBatchOpen(false)}
        onAdjusted={async (ids, msg) => {
          setSelectedRowKeys((prev) => prev.filter((id) => !ids.includes(id)));
          setBatchOpen(false);
          message.success(msg);
          await refreshTasks();
        }}
      />

      <DeleteConfirmModal
        open={deleteIds !== null && deleteTargets.length > 0}
        tasks={deleteTargets}
        onClose={() => setDeleteIds(null)}
        onDeleted={async (ids, msg) => {
          setSelectedRowKeys((prev) => prev.filter((id) => !ids.includes(id)));
          setTasks((prev) => prev.filter((item) => !ids.includes(item.id)));
          setDeleteIds(null);
          message.success(msg);
          await refreshTasks();
        }}
      />

      <ExecutionDrawer
        open={Boolean(detailId)}
        loading={detailLoading}
        task={detailTask}
        error={detailError}
        onClose={closeDetailDrawer}
      />

      <SendSettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        onSaved={async (nextSettings) => {
          setSettings(nextSettings);
          setSettingsOpen(false);
          await refreshTasks();
        }}
      />
    </WorkspaceShell>
  );
}
