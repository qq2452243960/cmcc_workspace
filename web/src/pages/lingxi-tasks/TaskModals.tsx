import { SyncOutlined } from '@ant-design/icons';
import {
  Alert,
  App,
  Button,
  Checkbox,
  Divider,
  Flex,
  Input,
  InputNumber,
  Modal,
  Radio,
  Segmented,
  Select,
  Space,
  Switch,
  Tag,
  Typography,
} from 'antd';
import { useEffect, useRef, useState } from 'react';
import {
  adjustLingxiTasks,
  deleteLingxiTasksBatch,
  fetchLingxiSettings,
  fetchLingxiTaskDetail,
  saveLingxiSettings,
  saveLingxiTask,
  syncLingxiSettingsNow,
} from '../../api/lingxi';
import type {
  LingxiApiSyncSettings,
  LingxiContentMode,
  LingxiSettings,
  LingxiTask,
  LingxiTimeMode,
} from '../../api/lingxi';
import { fetchLogins } from '../../api/shell';
import type { AccountPublic } from '../../api/types';
import { ApiSourceForm } from '../../components/ApiSourceForm';
import { TaskStateTag } from '../../components/StatusBadge';
import { formatBeijingTime } from '../../core/format';
import { useSubmitGuard } from '../../shell/hooks/useSubmitGuard';
import {
  beijingDateTimeParts,
  buildApiSourcePayload,
  buildBatchAdjustPayload,
  buildSaveTaskPayload,
  createDefaultApiSourceForm,
  defaultNextBeijing10AM,
  formatTaskContentSummary,
} from './taskModel';
import type { ApiSourceFormState } from './taskModel';

const { Text, Paragraph } = Typography;

/* -------------------- 1. Create / Edit Task Modal -------------------- */

export interface TaskEditorModalProps {
  open: boolean;
  editingId: string;
  onClose: () => void;
  onSaved: (messageText: string) => Promise<void>;
}

export function TaskEditorModal({ open, editingId, onClose, onSaved }: TaskEditorModalProps) {
  const { submitting, run } = useSubmitGuard();
  const [loadingInit, setLoadingInit] = useState(false);
  const [accounts, setAccounts] = useState<AccountPublic[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [contentMode, setContentMode] = useState<LingxiContentMode>('manual');
  const [content, setContent] = useState('');
  const [contentSource, setContentSource] = useState<ApiSourceFormState>(() => createDefaultApiSourceForm());
  const [timeMode, setTimeMode] = useState<LingxiTimeMode>('manual');
  const [scheduleSameAsContent, setScheduleSameAsContent] = useState(true);
  const [scheduleSource, setScheduleSource] = useState<ApiSourceFormState>(() => createDefaultApiSourceForm());
  const [taskTitle, setTaskTitle] = useState('');
  const [taskDescription, setTaskDescription] = useState('');
  const [dateMinute, setDateMinute] = useState('');
  const [second, setSecond] = useState(0);
  const [repeatCount, setRepeatCount] = useState(3);
  const [interval, setIntervalValue] = useState(1);
  const [weekly, setWeekly] = useState(false);
  const [errorText, setErrorText] = useState('');

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setErrorText('');
    setLoadingInit(true);
    void (async () => {
      try {
        const [loginsData, settingsData, detailResp] = await Promise.all([
          fetchLogins(),
          fetchLingxiSettings().catch(() => null),
          editingId ? fetchLingxiTaskDetail(editingId) : Promise.resolve(null),
        ]);
        if (cancelled) return;
        const detail = detailResp?.task ?? null;
        const defaultSharedSource = settingsData?.api_sync?.source ?? null;

        setAccounts(loginsData.accounts);
        setContentMode(detail?.content_mode ?? 'manual');
        setContent(detail?.content ?? '');
        setContentSource(createDefaultApiSourceForm(detail?.content_source ?? defaultSharedSource));
        setTimeMode(detail?.time_mode ?? 'manual');
        setScheduleSameAsContent(
          detail?.schedule_source
            ? Boolean(detail.schedule_source.same_as_content)
            : (detail?.content_mode ?? 'manual') === 'api',
        );
        setScheduleSource(createDefaultApiSourceForm(detail?.schedule_source ?? defaultSharedSource));
        setTaskTitle(detail?.title ?? '');
        setTaskDescription(detail?.description ?? '');
        setRepeatCount(detail?.repeat_count ?? 3);
        setIntervalValue(detail?.interval ?? 1);
        setWeekly(Boolean(detail?.weekly));

        const now = Date.now();
        let initialTime: Date | string;
        if (detail) {
          initialTime =
            detail.next_run_at && Date.parse(detail.next_run_at) > now
              ? detail.next_run_at
              : new Date(now + 120000);
        } else {
          initialTime = defaultNextBeijing10AM(now);
        }
        const parts = beijingDateTimeParts(initialTime);
        setDateMinute(parts.dateMinute);
        setSecond(parts.second);

        const eligibleIds = new Set(
          loginsData.accounts
            .filter((item) => item.status !== 'login_required')
            .map((item) => item.id),
        );
        if (detail) {
          setSelectedIds(eligibleIds.has(detail.login_id) ? [detail.login_id] : []);
        } else if (loginsData.active_id && eligibleIds.has(loginsData.active_id)) {
          setSelectedIds([loginsData.active_id]);
        } else {
          setSelectedIds([]);
        }
      } catch (error) {
        if (!cancelled) {
          setErrorText(error instanceof Error ? error.message : '无法读取账号或任务详情。');
        }
      } finally {
        if (!cancelled) setLoadingInit(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, editingId]);

  const activeAccounts = accounts.filter((item) => item.status !== 'login_required');
  const allActiveSelected =
    activeAccounts.length > 0 && activeAccounts.every((item) => selectedIds.includes(item.id));

  const toggleAllAccounts = () => {
    setSelectedIds(allActiveSelected ? [] : activeAccounts.map((item) => item.id));
  };

  const applyQuickTime = (target: Date) => {
    const parts = beijingDateTimeParts(target);
    setDateMinute(parts.dateMinute);
    setSecond(parts.second);
  };

  const handleSubmit = async () => {
    await run(async () => {
      setErrorText('');
      try {
        const payload = buildSaveTaskPayload({
          id: editingId || undefined,
          loginIds: selectedIds,
          contentMode,
          content,
          contentSource,
          timeMode,
          dateMinute,
          second,
          scheduleSameAsContent: contentMode === 'api' && scheduleSameAsContent,
          scheduleSource,
          title: taskTitle,
          description: taskDescription,
          repeatCount,
          interval,
          weekly,
        });
        await saveLingxiTask(payload);
        await onSaved(`已保存 ${payload.login_ids.length} 项预约。`);
      } catch (error) {
        setErrorText(error instanceof Error ? error.message : '保存失败，请检查输入。');
      }
    });
  };

  const spanSeconds =
    repeatCount > 1 && Number.isFinite(interval)
      ? Math.round((repeatCount - 1) * interval * 100) / 100
      : 0;

  return (
    <Modal
      title={editingId ? '调整定时发送' : '新建定时发送'}
      open={open}
      onCancel={submitting ? undefined : onClose}
      onOk={() => void handleSubmit()}
      okText="保存预约"
      cancelText="取消"
      confirmLoading={submitting}
      okButtonProps={{ disabled: loadingInit }}
      cancelButtonProps={{ disabled: submitting }}
      closable={!submitting}
      keyboard={!submitting}
      mask={{ closable: !submitting }}
      destroyOnHidden
      width={660}
      focusable={{ trap: true, focusTriggerAfterClose: true }}
    >
      <Flex vertical gap={14} style={{ marginTop: 8 }}>
        <div>
          <Flex align="center" justify="space-between" style={{ marginBottom: 6 }}>
            <Text strong>
              使用账号{' '}
              <Text type="secondary" style={{ fontWeight: 400, fontSize: 12 }}>
                {editingId ? '当前任务使用一个账号' : `已选 ${selectedIds.length}/${activeAccounts.length}`}
              </Text>
            </Text>
            {!editingId && (
              <Button
                htmlType="button"
                size="small"
                type="link"
                disabled={activeAccounts.length === 0}
                onClick={toggleAllAccounts}
              >
                {allActiveSelected ? '取消全选' : '全选有效账号'}
              </Button>
            )}
          </Flex>

          {accounts.length === 0 ? (
            <Alert
              type="warning"
              showIcon
              title="账号池为空"
              description="请先在顶部「共享账号」中添加并登录账号。"
            />
          ) : editingId ? (
            <Radio.Group
              value={selectedIds[0] ?? ''}
              onChange={(event) => setSelectedIds([event.target.value as string])}
              style={{ width: '100%' }}
            >
              <Flex wrap gap={8}>
                {accounts.map((account) => {
                  const disabled = account.status === 'login_required';
                  return (
                    <Radio key={account.id} value={account.id} disabled={disabled}>
                      <span>{account.name || account.phone_masked}</span>
                      {account.name && (
                        <Text type="secondary" className="tabular-nums" style={{ marginLeft: 4, fontSize: 12 }}>
                          {account.phone_masked}
                        </Text>
                      )}
                      {disabled && (
                        <Tag color="error" variant="filled" style={{ marginLeft: 6 }}>
                          需验证
                        </Tag>
                      )}
                    </Radio>
                  );
                })}
              </Flex>
            </Radio.Group>
          ) : (
            <Checkbox.Group
              value={selectedIds}
              onChange={(values) => setSelectedIds(values as string[])}
              style={{ width: '100%' }}
            >
              <Flex wrap gap={8}>
                {accounts.map((account) => {
                  const disabled = account.status === 'login_required';
                  return (
                    <Checkbox key={account.id} value={account.id} disabled={disabled}>
                      <span>{account.name || account.phone_masked}</span>
                      {account.name && (
                        <Text type="secondary" className="tabular-nums" style={{ marginLeft: 4, fontSize: 12 }}>
                          {account.phone_masked}
                        </Text>
                      )}
                      {disabled && (
                        <Tag color="error" variant="filled" style={{ marginLeft: 6 }}>
                          需验证
                        </Tag>
                      )}
                    </Checkbox>
                  );
                })}
              </Flex>
            </Checkbox.Group>
          )}
        </div>

        <div>
          <Flex align="center" justify="space-between" wrap gap={8} style={{ marginBottom: 6 }}>
            <Text strong>发送内容</Text>
            <Segmented<LingxiContentMode>
              size="small"
              aria-label="发送内容来源"
              value={contentMode}
              onChange={(mode) => {
                setContentMode(mode);
                setErrorText('');
                if (mode === 'api' && timeMode === 'api') {
                  setScheduleSameAsContent(true);
                }
              }}
              options={[
                { value: 'manual', label: '手动输入' },
                { value: 'api', label: '从 API 获取' },
              ]}
            />
          </Flex>

          {contentMode === 'manual' ? (
            <Input.TextArea
              aria-label="定制内容"
              rows={4}
              maxLength={8000}
              showCount
              value={content}
              onChange={(event) => {
                setContent(event.target.value);
                setErrorText('');
              }}
              placeholder="输入要发送给灵犀的完整文字…"
            />
          ) : (
            <Flex
              vertical
              gap={10}
              style={{
                padding: 10,
                borderRadius: 8,
                background: 'var(--theme-raised)',
                border: '1px solid var(--ws-line)',
              }}
            >
              <ApiSourceForm
                value={contentSource}
                onChange={setContentSource}
                purpose="content"
                urlAriaLabel="内容 API 地址"
                onTestResult={(res) => {
                  if (res.title) setTaskTitle(res.title);
                  if (res.description) setTaskDescription(res.description);
                }}
              />
              <Flex align="center" gap={8} wrap>
                <Text style={{ fontSize: 12 }}>预约前提前获取（1～25 秒）</Text>
                <InputNumber
                  aria-label="提前获取秒数"
                  size="small"
                  min={1}
                  max={25}
                  precision={0}
                  value={contentSource.fetchBeforeSeconds}
                  onChange={(val) =>
                    setContentSource((prev) => ({
                      ...prev,
                      fetchBeforeSeconds: typeof val === 'number' ? val : 5,
                    }))
                  }
                  className="tabular-nums"
                  style={{ width: 76 }}
                />
                <Text type="secondary" style={{ fontSize: 12 }}>
                  秒（不影响精确到秒发送与 0.2s 连发间隔）
                </Text>
              </Flex>
              <div>
                <Text style={{ display: 'block', marginBottom: 4, fontSize: 12 }}>
                  兜底内容（可选：留空则拉取失败/为空时中止本轮发送，填写则降级发送）
                </Text>
                <Input.TextArea
                  aria-label="兜底内容"
                  rows={2}
                  maxLength={8000}
                  value={contentSource.fallbackContent}
                  onChange={(event) =>
                    setContentSource((prev) => ({ ...prev, fallbackContent: event.target.value }))
                  }
                  placeholder="可选，不填即严格模式…"
                />
              </div>
            </Flex>
          )}
        </div>

        <div>
          <Flex align="center" justify="space-between" wrap gap={8} style={{ marginBottom: 6 }}>
            <Text strong>
              发送时间{' '}
              <Text type="secondary" style={{ fontWeight: 400, fontSize: 12 }}>
                北京时间（精确到秒）
              </Text>
            </Text>
            <Space size={6} wrap>
              <Segmented<LingxiTimeMode>
                size="small"
                aria-label="发送时间来源"
                value={timeMode}
                onChange={(mode) => {
                  setTimeMode(mode);
                  setErrorText('');
                  if (mode === 'api' && contentMode === 'api') {
                    setScheduleSameAsContent(true);
                  }
                }}
                options={[
                  { value: 'manual', label: '手动指定' },
                  { value: 'api', label: '从 API 获取' },
                ]}
              />
              {timeMode === 'manual' && (
                <>
                  <Button
                    htmlType="button"
                    size="small"
                    onClick={() => applyQuickTime(new Date(Date.now() + 120000))}
                  >
                    2 分钟后
                  </Button>
                  <Button
                    htmlType="button"
                    size="small"
                    onClick={() => applyQuickTime(defaultNextBeijing10AM())}
                  >
                    下次 10:00
                  </Button>
                </>
              )}
            </Space>
          </Flex>

          {timeMode === 'manual' ? (
            <Flex align="center" gap={8} wrap>
              <Input
                aria-label="发送日期与时分"
                type="datetime-local"
                value={dateMinute}
                onChange={(event) => setDateMinute(event.target.value.slice(0, 16))}
                className="tabular-nums"
                style={{ flex: 1, minWidth: 210 }}
              />
              <Space.Compact>
                <InputNumber
                  aria-label="发送秒数"
                  min={0}
                  max={59}
                  precision={0}
                  value={second}
                  onChange={(val) => setSecond(typeof val === 'number' ? val : 0)}
                  className="tabular-nums"
                  style={{ width: 92 }}
                />
                <Button htmlType="button" disabled style={{ pointerEvents: 'none' }}>
                  秒
                </Button>
              </Space.Compact>
            </Flex>
          ) : (
            <Flex
              vertical
              gap={8}
              style={{
                padding: 10,
                borderRadius: 8,
                background: 'var(--theme-raised)',
                border: '1px solid var(--ws-line)',
              }}
            >
              {contentMode === 'api' && (
                <Checkbox
                  checked={scheduleSameAsContent}
                  onChange={(event) => setScheduleSameAsContent(event.target.checked)}
                >
                  与发送内容共用同一 API（自动读取 run_at，精确到秒）
                </Checkbox>
              )}
              {contentMode === 'api' && scheduleSameAsContent ? (
                <Text type="secondary" style={{ fontSize: 12 }}>
                  保存预约时将从上方内容 API 读取并校验未来精确到秒的发送时间（北京时间），保存后可在任务列表随时点击「同步时间」更新。
                </Text>
              ) : (
                <ApiSourceForm
                  value={scheduleSource}
                  onChange={setScheduleSource}
                  purpose="schedule"
                  urlAriaLabel="时间 API 地址"
                  onTestResult={(res) => {
                    if (res.title && !taskTitle) setTaskTitle(res.title);
                    if (res.description && !taskDescription) setTaskDescription(res.description);
                  }}
                />
              )}
            </Flex>
          )}
        </div>

        <Flex gap={12} wrap>
          <div style={{ flex: 1, minWidth: 160 }}>
            <Text strong style={{ display: 'block', marginBottom: 6 }}>
              连续发送次数（1～20）
            </Text>
            <Space.Compact style={{ width: '100%' }}>
              <InputNumber
                aria-label="连续发送次数"
                min={1}
                max={20}
                precision={0}
                value={repeatCount}
                onChange={(val) => setRepeatCount(typeof val === 'number' ? val : 1)}
                className="tabular-nums"
                style={{ width: '100%' }}
              />
              <Button htmlType="button" disabled style={{ pointerEvents: 'none' }}>
                次
              </Button>
            </Space.Compact>
          </div>
          <div style={{ flex: 1, minWidth: 160 }}>
            <Text strong style={{ display: 'block', marginBottom: 6 }}>
              发送间隔（0.2～3600 秒）
            </Text>
            <Space.Compact style={{ width: '100%' }}>
              <InputNumber
                aria-label="发送间隔"
                min={0.2}
                max={3600}
                step={0.5}
                value={interval}
                onChange={(val) => setIntervalValue(typeof val === 'number' ? val : 1)}
                className="tabular-nums"
                style={{ width: '100%' }}
              />
              <Button htmlType="button" disabled style={{ pointerEvents: 'none' }}>
                秒
              </Button>
            </Space.Compact>
          </div>
        </Flex>

        <Checkbox checked={weekly} onChange={(event) => setWeekly(event.target.checked)}>
          每周同一天重复
        </Checkbox>

        <Alert
          type="info"
          title={`从预约时刻开始发 ${repeatCount} 次，每次间隔 ${interval} 秒${spanSeconds > 0 ? `，最后一次在开始后 ${spanSeconds} 秒发起` : ''}。`}
        />

        {errorText && <Alert type="error" showIcon title={errorText} />}
      </Flex>
    </Modal>
  );
}

/* -------------------- 2. Batch Adjust Modal -------------------- */

export interface BatchAdjustModalProps {
  open: boolean;
  tasks: LingxiTask[];
  onClose: () => void;
  onAdjusted: (ids: string[], messageText: string) => Promise<void>;
}

export function BatchAdjustModal({ open, tasks, onClose, onAdjusted }: BatchAdjustModalProps) {
  const { submitting, run } = useSubmitGuard();
  const [enableContent, setEnableContent] = useState(false);
  const [enableRunAt, setEnableRunAt] = useState(false);
  const [enableRepeat, setEnableRepeat] = useState(false);
  const [enableInterval, setEnableInterval] = useState(false);
  const [enableWeekly, setEnableWeekly] = useState(false);

  const [contentMode, setContentMode] = useState<LingxiContentMode>('manual');
  const [content, setContent] = useState('');
  const [contentSource, setContentSource] = useState<ApiSourceFormState>(() => createDefaultApiSourceForm());
  const [timeMode, setTimeMode] = useState<LingxiTimeMode>('manual');
  const [scheduleSource, setScheduleSource] = useState<ApiSourceFormState>(() => createDefaultApiSourceForm());
  const [dateMinute, setDateMinute] = useState('');
  const [second, setSecond] = useState(0);
  const [repeatCount, setRepeatCount] = useState(3);
  const [interval, setIntervalValue] = useState(1);
  const [weekly, setWeekly] = useState(false);
  const [errorText, setErrorText] = useState('');

  const tasksRef = useRef(tasks);
  tasksRef.current = tasks;

  useEffect(() => {
    const currentTasks = tasksRef.current;
    if (!open || currentTasks.length === 0) return;
    const first = currentTasks[0]!;
    setEnableContent(false);
    setEnableRunAt(false);
    setEnableRepeat(false);
    setEnableInterval(false);
    setEnableWeekly(false);
    setContentMode(first.content_mode ?? 'manual');
    setContent('');
    setContentSource(createDefaultApiSourceForm());
    setTimeMode(first.time_mode ?? 'manual');
    setScheduleSource(createDefaultApiSourceForm());
    setRepeatCount(first.repeat_count);
    setIntervalValue(first.interval);
    setWeekly(first.weekly);
    const parts = beijingDateTimeParts(first.next_run_at || first.run_at);
    setDateMinute(parts.dateMinute);
    setSecond(parts.second);
    setErrorText('');
  }, [open]);

  const hasSelection =
    enableContent || enableRunAt || enableRepeat || enableInterval || enableWeekly;

  const handleSubmit = async () => {
    await run(async () => {
      setErrorText('');
      try {
        const payload = buildBatchAdjustPayload({
          ids: tasks.map((item) => item.id),
          ...(enableContent
            ? contentMode === 'api'
              ? { contentMode: 'api', contentSource }
              : { contentMode: 'manual', content }
            : {}),
          ...(enableRunAt
            ? timeMode === 'api'
              ? { timeMode: 'api', scheduleSource }
              : { timeMode: 'manual', dateMinute, second }
            : {}),
          ...(enableRepeat ? { repeatCount } : {}),
          ...(enableInterval ? { interval } : {}),
          ...(enableWeekly ? { weekly } : {}),
        });
        const result = await adjustLingxiTasks(payload);
        await onAdjusted(result.ids, result.message);
      } catch (error) {
        setErrorText(error instanceof Error ? error.message : '批量调整失败。');
      }
    });
  };

  return (
    <Modal
      title={`批量调整 ${tasks.length} 项任务`}
      open={open}
      onCancel={submitting ? undefined : onClose}
      onOk={() => void handleSubmit()}
      okText="保存调整"
      cancelText="取消"
      confirmLoading={submitting}
      okButtonProps={{ disabled: !hasSelection }}
      cancelButtonProps={{ disabled: submitting }}
      closable={!submitting}
      keyboard={!submitting}
      mask={{ closable: !submitting }}
      destroyOnHidden
      width={600}
      focusable={{ trap: true, focusTriggerAfterClose: true }}
    >
      <Flex vertical gap={12} style={{ marginTop: 8 }}>
        <Text type="secondary">仅修改勾选的字段，其余设置、账号和执行记录保留。</Text>

        <div>
          <Flex align="center" justify="space-between" wrap gap={8} style={{ marginBottom: 6 }}>
            <Checkbox
              checked={enableContent}
              onChange={(event) => setEnableContent(event.target.checked)}
            >
              修改定制内容
            </Checkbox>
            {enableContent && (
              <Segmented<LingxiContentMode>
                size="small"
                value={contentMode}
                onChange={setContentMode}
                options={[
                  { value: 'manual', label: '手动输入' },
                  { value: 'api', label: '从 API 获取' },
                ]}
              />
            )}
          </Flex>
          {contentMode === 'manual' ? (
            <Input.TextArea
              rows={3}
              maxLength={8000}
              disabled={!enableContent}
              value={content}
              onChange={(event) => setContent(event.target.value)}
              placeholder="填写要统一发送的新内容…"
            />
          ) : (
            <ApiSourceForm
              value={contentSource}
              onChange={setContentSource}
              purpose="content"
              disabled={!enableContent}
              urlAriaLabel="批量调整内容 API 地址"
            />
          )}
        </div>

        <div>
          <Flex align="center" justify="space-between" wrap gap={8} style={{ marginBottom: 6 }}>
            <Checkbox
              checked={enableRunAt}
              onChange={(event) => setEnableRunAt(event.target.checked)}
            >
              修改发送时间（北京时间）
            </Checkbox>
            {enableRunAt && (
              <Segmented<LingxiTimeMode>
                size="small"
                value={timeMode}
                onChange={setTimeMode}
                options={[
                  { value: 'manual', label: '手动指定' },
                  { value: 'api', label: '从 API 获取' },
                ]}
              />
            )}
          </Flex>
          {timeMode === 'manual' ? (
            <Flex gap={8} wrap>
              <Input
                type="datetime-local"
                disabled={!enableRunAt}
                value={dateMinute}
                onChange={(event) => setDateMinute(event.target.value.slice(0, 16))}
                className="tabular-nums"
                style={{ flex: 1, minWidth: 200 }}
              />
              <Space.Compact>
                <InputNumber
                  aria-label="修改发送秒数"
                  disabled={!enableRunAt}
                  min={0}
                  max={59}
                  precision={0}
                  value={second}
                  onChange={(val) => setSecond(typeof val === 'number' ? val : 0)}
                  className="tabular-nums"
                  style={{ width: 90 }}
                />
                <Button htmlType="button" disabled style={{ pointerEvents: 'none' }}>
                  秒
                </Button>
              </Space.Compact>
            </Flex>
          ) : (
            <ApiSourceForm
              value={scheduleSource}
              onChange={setScheduleSource}
              purpose="schedule"
              disabled={!enableRunAt}
              urlAriaLabel="批量调整时间 API 地址"
            />
          )}
        </div>

        <Flex gap={12} wrap>
          <div style={{ flex: 1, minWidth: 160 }}>
            <Checkbox
              checked={enableRepeat}
              onChange={(event) => setEnableRepeat(event.target.checked)}
              style={{ marginBottom: 6 }}
            >
              修改发送次数
            </Checkbox>
            <InputNumber
              disabled={!enableRepeat}
              min={1}
              max={20}
              precision={0}
              value={repeatCount}
              onChange={(val) => setRepeatCount(typeof val === 'number' ? val : 1)}
              className="tabular-nums"
              style={{ width: '100%' }}
            />
          </div>
          <div style={{ flex: 1, minWidth: 160 }}>
            <Checkbox
              checked={enableInterval}
              onChange={(event) => setEnableInterval(event.target.checked)}
              style={{ marginBottom: 6 }}
            >
              修改发送间隔（秒）
            </Checkbox>
            <InputNumber
              disabled={!enableInterval}
              min={0.2}
              max={3600}
              step={0.5}
              value={interval}
              onChange={(val) => setIntervalValue(typeof val === 'number' ? val : 1)}
              className="tabular-nums"
              style={{ width: '100%' }}
            />
          </div>
        </Flex>

        <div>
          <Checkbox
            checked={enableWeekly}
            onChange={(event) => setEnableWeekly(event.target.checked)}
            style={{ marginBottom: 6 }}
          >
            修改重复方式
          </Checkbox>
          <Select
            disabled={!enableWeekly}
            style={{ width: '100%' }}
            value={weekly ? 'true' : 'false'}
            onChange={(value) => setWeekly(value === 'true')}
            options={[
              { value: 'false', label: '仅执行一次' },
              { value: 'true', label: '每周同一天重复' },
            ]}
          />
        </div>

        {errorText && <Alert type="error" showIcon title={errorText} />}
      </Flex>
    </Modal>
  );
}

/* -------------------- 3. Delete Confirm Modal -------------------- */

export interface DeleteConfirmModalProps {
  open: boolean;
  tasks: LingxiTask[];
  onClose: () => void;
  onDeleted: (ids: string[], messageText: string) => Promise<void>;
}

export function DeleteConfirmModal({ open, tasks, onClose, onDeleted }: DeleteConfirmModalProps) {
  const { submitting, run } = useSubmitGuard();
  const [errorText, setErrorText] = useState('');

  useEffect(() => {
    if (open) setErrorText('');
  }, [open]);

  const scheduledCount = tasks.filter((item) => item.enabled).length;

  const handleConfirm = async () => {
    await run(async () => {
      setErrorText('');
      try {
        const result = await deleteLingxiTasksBatch(tasks.map((item) => item.id));
        await onDeleted(result.ids, result.message);
      } catch (error) {
        setErrorText(error instanceof Error ? error.message : '删除失败，请重试。');
      }
    });
  };

  return (
    <Modal
      title={`删除 ${tasks.length} 项任务？`}
      open={open}
      onCancel={submitting ? undefined : onClose}
      onOk={() => void handleConfirm()}
      okText={submitting ? '正在删除…' : `确认删除 ${tasks.length} 项`}
      okButtonProps={{ danger: true }}
      cancelText="取消"
      confirmLoading={submitting}
      cancelButtonProps={{ disabled: submitting }}
      closable={!submitting}
      keyboard={!submitting}
      mask={{ closable: !submitting }}
      destroyOnHidden
      focusable={{ trap: true, focusTriggerAfterClose: true }}
    >
      <Flex vertical gap={10}>
        <Text type="secondary">
          任务及全部执行记录将被永久删除，无法恢复。账号和其他任务会保留。
        </Text>
        {scheduledCount > 0 && (
          <Alert
            type="warning"
            showIcon
            title={`其中 ${scheduledCount} 项仍有待执行预约，删除后将不再发送。`}
          />
        )}
        <Flex
          vertical
          gap={6}
          style={{
            maxHeight: 220,
            overflowY: 'auto',
            padding: 8,
            borderRadius: 6,
            background: 'var(--theme-raised)',
          }}
        >
          {tasks.map((task) => (
            <Flex key={task.id} align="center" justify="space-between" gap={8}>
              <Flex vertical style={{ minWidth: 0, flex: 1 }}>
                <Space size={6}>
                  <Text strong style={{ fontSize: 13 }}>
                    {task.account_name}
                  </Text>
                  {task.content_mode === 'api' && (
                    <Tag color="blue" variant="filled" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                      API
                    </Tag>
                  )}
                </Space>
                <Paragraph
                  type="secondary"
                  ellipsis={{ rows: 1 }}
                  style={{ marginBottom: 0, fontSize: 12 }}
                >
                  {formatTaskContentSummary(task)}
                </Paragraph>
              </Flex>
              <TaskStateTag state={task.state} />
            </Flex>
          ))}
        </Flex>
        {errorText && <Alert type="error" showIcon title={errorText} />}
      </Flex>
    </Modal>
  );
}

/* -------------------- 4. Send Settings Modal -------------------- */

export interface SendSettingsModalProps {
  open: boolean;
  onClose: () => void;
  onSaved: (settings: LingxiSettings, messageText: string) => Promise<void>;
}

export function SendSettingsModal({ open, onClose, onSaved }: SendSettingsModalProps) {
  const { message } = App.useApp();
  const { submitting, run } = useSubmitGuard();
  const { submitting: syncingNow, run: runSyncNow } = useSubmitGuard();
  const [loading, setLoading] = useState(false);
  const [concurrency, setConcurrency] = useState(256);
  const [runtime, setRuntime] = useState<LingxiSettings | null>(null);
  const [apiSyncInfo, setApiSyncInfo] = useState<LingxiApiSyncSettings | null>(null);
  const [accounts, setAccounts] = useState<AccountPublic[]>([]);

  // Daily API sync form state
  const [syncEnabled, setSyncEnabled] = useState(false);
  const [syncSource, setSyncSource] = useState<ApiSourceFormState>(() => createDefaultApiSourceForm());
  const [fetchTime, setFetchTime] = useState('09:30');
  const [defaultRunTime, setDefaultRunTime] = useState('10:00:00');
  const [defaultRepeat, setDefaultRepeat] = useState(3);
  const [defaultInterval, setDefaultInterval] = useState(1);
  const [accountScope, setAccountScope] = useState<'all' | 'selected'>('all');
  const [selectedLoginIds, setSelectedLoginIds] = useState<string[]>([]);
  const [autoFetchBeforeSend, setAutoFetchBeforeSend] = useState(false);
  const [errorText, setErrorText] = useState('');

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setErrorText('');
    setLoading(true);
    void Promise.all([fetchLingxiSettings(), fetchLogins().catch(() => null)])
      .then(([data, logins]) => {
        if (cancelled) return;
        setRuntime(data.settings);
        setConcurrency(data.settings.concurrency);
        if (logins) setAccounts(logins.accounts);
        if (data.api_sync) {
          setApiSyncInfo(data.api_sync);
          setSyncEnabled(Boolean(data.api_sync.enabled));
          setSyncSource(createDefaultApiSourceForm(data.api_sync.source));
          setFetchTime(data.api_sync.fetch_time || '09:30');
          setDefaultRunTime(data.api_sync.default_run_time || '10:00:00');
          setDefaultRepeat(data.api_sync.default_repeat_count || 3);
          setDefaultInterval(data.api_sync.default_interval || 1);
          setAccountScope(data.api_sync.account_scope || 'all');
          setSelectedLoginIds(data.api_sync.login_ids || []);
          setAutoFetchBeforeSend(Boolean(data.api_sync.auto_fetch_content_before_send));
        }
      })
      .catch((error) => {
        if (!cancelled) {
          setErrorText(error instanceof Error ? error.message : '无法读取发送设置。');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const buildPayload = () => {
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 1024) {
      throw new Error('并发上限须为 1～1024 的整数。');
    }
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(fetchTime.trim())) {
      throw new Error('每日获取时间须为 HH:MM 格式（如 09:30）。');
    }
    if (!/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(defaultRunTime.trim())) {
      throw new Error('默认活动时间须精确到秒，为 HH:MM:SS 格式（如 10:00:00）。');
    }
    const sourcePayload = syncSource.url.trim()
      ? buildApiSourcePayload(syncSource, 'feed')
      : null;
    if (syncEnabled && !sourcePayload) {
      throw new Error('开启每日定时获取前，请填写公网 HTTPS API 地址。');
    }
    if (syncEnabled && accountScope === 'selected' && selectedLoginIds.length === 0) {
      throw new Error('选择指定账号模式时，请至少勾选一个有效共享账号。');
    }
    return {
      concurrency,
      api_sync: {
        enabled: syncEnabled,
        source: sourcePayload,
        fetch_time: fetchTime.trim(),
        default_run_time: defaultRunTime.trim(),
        default_repeat_count: defaultRepeat,
        default_interval: defaultInterval,
        account_scope: accountScope,
        login_ids: selectedLoginIds,
        auto_fetch_content_before_send: autoFetchBeforeSend,
      },
    };
  };

  const handleSave = async () => {
    await run(async () => {
      setErrorText('');
      try {
        const payload = buildPayload();
        const result = await saveLingxiSettings(payload);
        if (result.api_sync) setApiSyncInfo(result.api_sync);
        message.success(result.message);
        await onSaved(result.settings, result.message);
      } catch (error) {
        setErrorText(error instanceof Error ? error.message : '保存设置失败。');
      }
    });
  };

  const handleSyncNow = async () => {
    await runSyncNow(async () => {
      setErrorText('');
      try {
        const payload = buildPayload();
        await saveLingxiSettings(payload);
        const res = await syncLingxiSettingsNow();
        setApiSyncInfo(res.api_sync);
        message.success(res.message);
        await onSaved(runtime ?? { concurrency, running: 0, queued: 0 }, res.message);
      } catch (error) {
        setErrorText(error instanceof Error ? error.message : '立即获取失败。');
      }
    });
  };

  return (
    <Modal
      title="发送设置"
      open={open}
      onCancel={submitting || syncingNow ? undefined : onClose}
      onOk={() => void handleSave()}
      okText="保存设置"
      cancelText="取消"
      confirmLoading={submitting}
      okButtonProps={{ disabled: loading || syncingNow }}
      cancelButtonProps={{ disabled: submitting || syncingNow }}
      closable={!submitting && !syncingNow}
      keyboard={!submitting && !syncingNow}
      mask={{ closable: !submitting && !syncingNow }}
      destroyOnHidden
      width={660}
      focusable={{ trap: true, focusTriggerAfterClose: true }}
    >
      <Flex vertical gap={12} style={{ marginTop: 8 }}>
        <Text type="secondary">所有灵犀定时任务共用，保存后立即生效。</Text>
        {runtime && (
          <Alert
            type="info"
            title={`当前运行负载：并发上限 ${runtime.concurrency} · 进行中 ${runtime.running} · 排队 ${runtime.queued}`}
          />
        )}
        <div>
          <Text strong style={{ display: 'block', marginBottom: 6 }}>
            并发上限（1～1024，默认 256）
          </Text>
          <InputNumber
            aria-label="并发上限"
            min={1}
            max={1024}
            precision={0}
            value={concurrency}
            onChange={(val) => setConcurrency(typeof val === 'number' ? val : 256)}
            className="tabular-nums"
            style={{ width: '100%' }}
          />
          <Text type="secondary" style={{ display: 'block', marginTop: 4, fontSize: 12 }}>
            超过上限的请求按入队顺序等待；降低上限不会中断正在接收的回复，设置保存在本机。
          </Text>
        </div>

        <Divider style={{ margin: '4px 0' }} />

        <Flex align="center" justify="space-between" wrap gap={8}>
          <div>
            <Text strong>每日定时从 API 获取定时任务信息</Text>
            <Text type="secondary" style={{ display: 'block', fontSize: 12 }}>
              针对不定时默认 10:00 活动，默认提前半小时（09:30）拉取一次口令与精确时间并自动生成任务，也可自定义获取时间。
            </Text>
          </div>
          <Switch
            aria-label="启用每日定时从 API 获取任务信息"
            checked={syncEnabled}
            onChange={(checked) => {
              setSyncEnabled(checked);
              setErrorText('');
            }}
          />
        </Flex>

        <Flex
          vertical
          gap={10}
          style={{
            padding: 10,
            borderRadius: 8,
            background: 'var(--theme-raised)',
            border: '1px solid var(--ws-line)',
          }}
        >
          <ApiSourceForm
            value={syncSource}
            onChange={setSyncSource}
            purpose="feed"
            testButtonText="测试接口"
            showItemPicker={false}
            urlAriaLabel="定时同步 API 地址"
          />

          <Flex gap={12} wrap>
            <div style={{ flex: 1, minWidth: 160 }}>
              <Text strong style={{ display: 'block', marginBottom: 4, fontSize: 12 }}>
                每日获取时间（北京时间 HH:MM）
              </Text>
              <Input
                aria-label="每日获取时间"
                type="time"
                value={fetchTime}
                onChange={(event) => setFetchTime(event.target.value.slice(0, 5))}
                className="tabular-nums"
              />
              <Text type="secondary" style={{ fontSize: 11 }}>
                默认 09:30（对应 10:00 活动提前半小时），每天自动拉取 1 次
              </Text>
            </div>
            <div style={{ flex: 1, minWidth: 160 }}>
              <Text strong style={{ display: 'block', marginBottom: 4, fontSize: 12 }}>
                默认活动时刻（精确到秒 HH:MM:SS）
              </Text>
              <Input
                aria-label="默认活动时间"
                value={defaultRunTime}
                onChange={(event) => setDefaultRunTime(event.target.value)}
                placeholder="10:00:00"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                className="tabular-nums"
              />
              <Text type="secondary" style={{ fontSize: 11 }}>
                API 返回了 run_at 时优先以 API 为准
              </Text>
            </div>
          </Flex>

          <Flex gap={12} wrap>
            <div style={{ flex: 1, minWidth: 140 }}>
              <Text style={{ display: 'block', marginBottom: 4, fontSize: 12 }}>
                默认连发次数（1～20）
              </Text>
              <InputNumber
                aria-label="默认连发次数"
                min={1}
                max={20}
                precision={0}
                value={defaultRepeat}
                onChange={(val) => setDefaultRepeat(typeof val === 'number' ? val : 3)}
                className="tabular-nums"
                style={{ width: '100%' }}
              />
            </div>
            <div style={{ flex: 1, minWidth: 140 }}>
              <Text style={{ display: 'block', marginBottom: 4, fontSize: 12 }}>
                默认发送间隔（秒）
              </Text>
              <InputNumber
                aria-label="默认发送间隔"
                min={0.2}
                max={3600}
                step={0.5}
                value={defaultInterval}
                onChange={(val) => setDefaultInterval(typeof val === 'number' ? val : 1)}
                className="tabular-nums"
                style={{ width: '100%' }}
              />
            </div>
          </Flex>

          <div>
            <Text style={{ display: 'block', marginBottom: 4, fontSize: 12 }}>
              同步生成的任务覆盖账号
            </Text>
            <Radio.Group
              value={accountScope}
              onChange={(event) => setAccountScope(event.target.value as 'all' | 'selected')}
            >
              <Radio value="all">全部有效共享账号（新增/恢复自动纳入）</Radio>
              <Radio value="selected">仅指定账号</Radio>
            </Radio.Group>
            {accountScope === 'selected' && accounts.length > 0 && (
              <Checkbox.Group
                value={selectedLoginIds}
                onChange={(values) => setSelectedLoginIds(values as string[])}
                style={{ width: '100%', marginTop: 6 }}
              >
                <Flex wrap gap={8}>
                  {accounts.map((acc) => (
                    <Checkbox
                      key={acc.id}
                      value={acc.id}
                      disabled={acc.status === 'login_required'}
                    >
                      {acc.name || acc.phone_masked}
                    </Checkbox>
                  ))}
                </Flex>
              </Checkbox.Group>
            )}
          </div>

          <Checkbox
            checked={autoFetchBeforeSend}
            onChange={(event) => setAutoFetchBeforeSend(event.target.checked)}
          >
            开抢前 5 秒再复核一次 API 最新口令（拉取失败自动用今日已获取口令兜底）
          </Checkbox>

          <Flex align="center" justify="space-between" wrap gap={8}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {apiSyncInfo?.last_fetched_at
                ? `最近同步 ${formatBeijingTime(apiSyncInfo.last_fetched_at, 'dateTimeSeconds')} · ${apiSyncInfo.last_message || apiSyncInfo.last_status}`
                : '尚未执行过 API 任务同步'}
            </Text>
            <Button
              htmlType="button"
              size="small"
              icon={<SyncOutlined />}
              loading={syncingNow}
              disabled={!syncSource.url.trim() || submitting}
              onClick={() => void handleSyncNow()}
            >
              保存并立即获取
            </Button>
          </Flex>
        </Flex>

        {errorText && <Alert type="error" showIcon title={errorText} />}
      </Flex>
    </Modal>
  );
}
