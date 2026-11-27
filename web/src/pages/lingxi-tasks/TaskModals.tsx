import {
  Alert,
  App,
  Button,
  Checkbox,
  Flex,
  Input,
  InputNumber,
  Modal,
  Radio,
  Select,
  Space,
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
} from '../../api/lingxi';
import type { LingxiSettings, LingxiTask } from '../../api/lingxi';
import { fetchLogins } from '../../api/shell';
import type { AccountPublic } from '../../api/types';
import { TaskStateTag } from '../../components/StatusBadge';
import { useSubmitGuard } from '../../shell/hooks/useSubmitGuard';
import {
  beijingDateTimeParts,
  buildBatchAdjustPayload,
  buildSaveTaskPayload,
  defaultNextBeijing10AM,
} from './taskModel';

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
  const [content, setContent] = useState('');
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
        const loginsData = await fetchLogins();
        const detail = editingId ? (await fetchLingxiTaskDetail(editingId)).task : null;
        if (cancelled) return;
        setAccounts(loginsData.accounts);
        setContent(detail?.content ?? '');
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
          content,
          dateMinute,
          second,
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
      width={620}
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
          <Text strong style={{ display: 'block', marginBottom: 6 }}>
            定制内容
          </Text>
          <Input.TextArea
            aria-label="定制内容"
            rows={4}
            maxLength={8000}
            showCount
            value={content}
            onChange={(event) => setContent(event.target.value)}
            placeholder="输入要发送给灵犀的完整文字…"
          />
        </div>

        <div>
          <Flex align="center" justify="space-between" wrap gap={8} style={{ marginBottom: 6 }}>
            <Text strong>
              发送时间{' '}
              <Text type="secondary" style={{ fontWeight: 400, fontSize: 12 }}>
                北京时间（精确到秒）
              </Text>
            </Text>
            <Space size={4}>
              <Button size="small" onClick={() => applyQuickTime(new Date(Date.now() + 120000))}>
                2 分钟后
              </Button>
              <Button size="small" onClick={() => applyQuickTime(defaultNextBeijing10AM())}>
                下次 10:00
              </Button>
            </Space>
          </Flex>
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
              <Button disabled style={{ pointerEvents: 'none' }}>
                秒
              </Button>
            </Space.Compact>
          </Flex>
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
              <Button disabled style={{ pointerEvents: 'none' }}>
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
              <Button disabled style={{ pointerEvents: 'none' }}>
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

  const [content, setContent] = useState('');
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
    setContent('');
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
          ...(enableContent ? { content } : {}),
          ...(enableRunAt ? { dateMinute, second } : {}),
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
      width={560}
      focusable={{ trap: true, focusTriggerAfterClose: true }}
    >
      <Flex vertical gap={12} style={{ marginTop: 8 }}>
        <Text type="secondary">仅修改勾选的字段，其余设置、账号和执行记录保留。</Text>

        <div>
          <Checkbox
            checked={enableContent}
            onChange={(event) => setEnableContent(event.target.checked)}
            style={{ marginBottom: 6 }}
          >
            修改定制内容
          </Checkbox>
          <Input.TextArea
            rows={3}
            maxLength={8000}
            disabled={!enableContent}
            value={content}
            onChange={(event) => setContent(event.target.value)}
            placeholder="填写要统一发送的新内容…"
          />
        </div>

        <div>
          <Checkbox
            checked={enableRunAt}
            onChange={(event) => setEnableRunAt(event.target.checked)}
            style={{ marginBottom: 6 }}
          >
            修改发送时间（北京时间）
          </Checkbox>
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
              <Button disabled style={{ pointerEvents: 'none' }}>
                秒
              </Button>
            </Space.Compact>
          </Flex>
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
                <Text strong style={{ fontSize: 13 }}>
                  {task.account_name}
                </Text>
                <Paragraph
                  type="secondary"
                  ellipsis={{ rows: 1 }}
                  style={{ marginBottom: 0, fontSize: 12 }}
                >
                  {task.content}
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
  const [loading, setLoading] = useState(false);
  const [concurrency, setConcurrency] = useState(256);
  const [runtime, setRuntime] = useState<LingxiSettings | null>(null);
  const [errorText, setErrorText] = useState('');

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setErrorText('');
    setLoading(true);
    void fetchLingxiSettings()
      .then((data) => {
        if (cancelled) return;
        setRuntime(data.settings);
        setConcurrency(data.settings.concurrency);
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

  const handleSave = async () => {
    await run(async () => {
      setErrorText('');
      if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 1024) {
        setErrorText('并发上限须为 1～1024 的整数。');
        return;
      }
      try {
        const result = await saveLingxiSettings(concurrency);
        message.success(result.message);
        await onSaved(result.settings, result.message);
      } catch (error) {
        setErrorText(error instanceof Error ? error.message : '保存设置失败。');
      }
    });
  };

  return (
    <Modal
      title="发送设置"
      open={open}
      onCancel={submitting ? undefined : onClose}
      onOk={() => void handleSave()}
      okText="保存设置"
      cancelText="取消"
      confirmLoading={submitting}
      okButtonProps={{ disabled: loading }}
      cancelButtonProps={{ disabled: submitting }}
      closable={!submitting}
      keyboard={!submitting}
      mask={{ closable: !submitting }}
      destroyOnHidden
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
        </div>
        <Text type="secondary" style={{ fontSize: 12 }}>
          超过上限的请求按入队顺序等待，实际发送时间可能晚于预约时间。降低上限不会中断正在接收的回复，设置保存在本机。
        </Text>
        {errorText && <Alert type="error" showIcon title={errorText} />}
      </Flex>
    </Modal>
  );
}
