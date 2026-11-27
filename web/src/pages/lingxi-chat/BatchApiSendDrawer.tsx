import {
  CheckCircleOutlined,
  SendOutlined,
  StopOutlined,
} from '@ant-design/icons';
import {
  Alert,
  App,
  Button,
  Card,
  Checkbox,
  Collapse,
  Divider,
  Drawer,
  Empty,
  Flex,
  Input,
  Radio,
  Space,
  Tag,
  Typography,
} from 'antd';
import { useEffect, useMemo, useRef, useState } from 'react';
import { fetchLingxiSettings } from '../../api/lingxi';
import type { LingxiFeedItem } from '../../api/lingxi';
import {
  fetchLingxiChatBatch,
  startLingxiChatBatch,
  stopLingxiChatBatch,
} from '../../api/lingxiChat';
import type { LingxiInstantBatch } from '../../api/lingxiChat';
import type { AccountPublic } from '../../api/types';
import { ApiSourceForm } from '../../components/ApiSourceForm';
import { TaskStateTag } from '../../components/StatusBadge';
import { formatBeijingTime } from '../../core/format';
import { useSubmitGuard } from '../../shell/hooks/useSubmitGuard';
import { createDefaultApiSourceForm } from '../lingxi-tasks/taskModel';
import type { ApiSourceFormState } from '../lingxi-tasks/taskModel';

const { Paragraph, Text } = Typography;

export interface BatchApiSendDrawerProps {
  open: boolean;
  accounts: AccountPublic[];
  activeLoginId: string;
  onClose: () => void;
  onSyncReplyToChat?: (loginId: string, userText: string, replyText: string, cards: string[]) => void;
}

export function BatchApiSendDrawer({
  open,
  accounts,
  activeLoginId,
  onClose,
  onSyncReplyToChat,
}: BatchApiSendDrawerProps) {
  const { message } = App.useApp();
  const { submitting, run } = useSubmitGuard();
  const [sourceForm, setSourceForm] = useState<ApiSourceFormState>(() => createDefaultApiSourceForm());
  const [candidates, setCandidates] = useState<LingxiFeedItem[]>([]);
  const [selectedCandidateKey, setSelectedCandidateKey] = useState('');
  const [sendText, setSendText] = useState('');
  const [selectedTitle, setSelectedTitle] = useState('');
  const [selectedDesc, setSelectedDesc] = useState('');
  const [selectedAccountIds, setSelectedAccountIds] = useState<string[]>([]);
  const [errorText, setErrorText] = useState('');
  const [batch, setBatch] = useState<LingxiInstantBatch | null>(null);
  const [stopping, setStopping] = useState(false);
  const pollRef = useRef<number | null>(null);

  const activeAccounts = useMemo(
    () => accounts.filter((item) => item.status !== 'login_required'),
    [accounts],
  );

  useEffect(() => {
    if (!open) {
      if (pollRef.current !== null) {
        window.clearInterval(pollRef.current);
        pollRef.current = null;
      }
      return;
    }
    let cancelled = false;
    setErrorText('');
    setSelectedAccountIds(
      activeLoginId && activeAccounts.some((a) => a.id === activeLoginId)
        ? [activeLoginId]
        : activeAccounts.map((a) => a.id),
    );
    void fetchLingxiSettings()
      .then((res) => {
        if (cancelled) return;
        if (res.api_sync?.source && !sourceForm.url.trim()) {
          setSourceForm(createDefaultApiSourceForm(res.api_sync.source));
        }
      })
      .catch(() => {
        // Ignore prefill error
      });
    return () => {
      cancelled = true;
    };
  }, [open, activeLoginId, activeAccounts]);

  const batchActive = batch !== null && (batch.state === 'running' || batch.state === 'stopping');

  useEffect(() => {
    if (!open || !batch || !batchActive) {
      if (pollRef.current !== null) {
        window.clearInterval(pollRef.current);
        pollRef.current = null;
      }
      return;
    }
    const batchId = batch.id;
    pollRef.current = window.setInterval(() => {
      void fetchLingxiChatBatch(batchId)
        .then((res) => setBatch(res.batch))
        .catch(() => {});
    }, 1000);
    return () => {
      if (pollRef.current !== null) {
        window.clearInterval(pollRef.current);
        pollRef.current = null;
      }
    };
  }, [open, batch?.id, batchActive]);

  const selectCandidate = (item: LingxiFeedItem, key: string) => {
    setSelectedCandidateKey(key);
    setSendText(item.content);
    setSelectedTitle(item.title);
    setSelectedDesc(item.description);
    setErrorText('');
  };

  const allSelected =
    activeAccounts.length > 0 && activeAccounts.every((acc) => selectedAccountIds.includes(acc.id));

  const handleStartBatch = async () => {
    await run(async () => {
      setErrorText('');
      const trimmed = sendText.trim();
      if (!trimmed || trimmed.length > 8000) {
        setErrorText('请先选择或填写 1～8000 个字符的发送内容。');
        return;
      }
      if (selectedAccountIds.length === 0) {
        setErrorText('请至少选择一个有效共享账号。');
        return;
      }
      try {
        const res = await startLingxiChatBatch({
          login_ids: selectedAccountIds,
          content: trimmed,
          title: selectedTitle || undefined,
          description: selectedDesc || undefined,
        });
        setBatch(res.batch);
        message.success(res.message);
      } catch (error) {
        setErrorText(error instanceof Error ? error.message : '启动批量发送失败。');
      }
    });
  };

  const handleStopBatch = async () => {
    if (!batch || stopping) return;
    setStopping(true);
    try {
      const res = await stopLingxiChatBatch(batch.id);
      setBatch(res.batch);
      message.info(res.message);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '停止批量发送失败。');
    } finally {
      setStopping(false);
    }
  };

  const currentAccountReply = batch?.items.find(
    (item) => item.login_id === activeLoginId && item.status === 'success',
  );

  return (
    <Drawer
      title="从 API 获取并批量发送"
      open={open}
      onClose={onClose}
      size={660}
      destroyOnHidden
      focusable={{ trap: true, focusTriggerAfterClose: true }}
    >
      <Flex vertical gap={16}>
        <Card size="small" title="1. 从公网 HTTPS API 获取候选信息">
          <ApiSourceForm
            value={sourceForm}
            onChange={setSourceForm}
            purpose="feed"
            disabled={batchActive}
            testButtonText="获取候选"
            showItemPicker={false}
            urlAriaLabel="即时批量 API 地址"
            onTestResult={(res) => {
              const list = (res.items ?? []).filter((item) => Boolean(item.content));
              setCandidates(list);
              if (list.length > 0) {
                const first = list[0]!;
                selectCandidate(first, first.id || 'idx-0');
              } else {
                setSelectedCandidateKey('');
                setSendText('');
                setSelectedTitle('');
                setSelectedDesc(res.description || '');
              }
            }}
          />
        </Card>

        <Card
          size="small"
          title={
            <Flex align="center" justify="space-between" gap={8}>
              <span>2. 选择 1 条候选信息并确认发送正文</span>
              {candidates.length > 0 && (
                <Tag color="processing" variant="filled" style={{ marginInlineEnd: 0 }}>
                  共 {candidates.length} 条候选
                </Tag>
              )}
            </Flex>
          }
        >
          <Flex vertical gap={10}>
            {candidates.length === 0 ? (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description="点击上方「获取候选」拉取活动口令，也可直接在下方填写正文。"
              />
            ) : (
              <Radio.Group
                value={selectedCandidateKey}
                disabled={batchActive}
                onChange={(event) => {
                  const key = event.target.value as string;
                  const idx = candidates.findIndex((item, i) => (item.id || `idx-${i}`) === key);
                  if (idx >= 0) selectCandidate(candidates[idx]!, key);
                }}
                style={{ width: '100%' }}
              >
                <Flex vertical gap={8}>
                  {candidates.map((item, idx) => {
                    const key = item.id || `idx-${idx}`;
                    return (
                      <div
                        key={key}
                        style={{
                          padding: '8px 10px',
                          borderRadius: 6,
                          border: '1px solid var(--ws-line)',
                          background: selectedCandidateKey === key ? 'var(--ws-blue-soft)' : 'var(--theme-raised)',
                        }}
                      >
                        <Radio value={key} style={{ width: '100%' }}>
                          <Flex vertical gap={4} style={{ width: '100%' }}>
                            <Flex align="center" gap={6} wrap>
                              <Text strong>{item.title || `候选 #${idx + 1}`}</Text>
                              {item.run_at && (
                                <Tag variant="filled" className="tabular-nums" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                                  {formatBeijingTime(item.run_at, 'dateTimeSeconds')}
                                </Tag>
                              )}
                            </Flex>
                            <Text code style={{ wordBreak: 'break-word' }}>
                              {item.content}
                            </Text>
                            {item.description && (
                              <Paragraph
                                type="secondary"
                                ellipsis={{ rows: 3, expandable: true, symbol: '展开说明' }}
                                style={{ marginBottom: 0, whiteSpace: 'pre-wrap', fontSize: 12 }}
                              >
                                {item.description}
                              </Paragraph>
                            )}
                          </Flex>
                        </Radio>
                      </div>
                    );
                  })}
                </Flex>
              </Radio.Group>
            )}

            <div>
              <Text strong style={{ display: 'block', marginBottom: 4, fontSize: 13 }}>
                最终发送给所选账号的正文（所有选中账号将收到同一条内容）
              </Text>
              <Input.TextArea
                aria-label="批量发送正文"
                rows={3}
                maxLength={8000}
                showCount
                disabled={batchActive}
                value={sendText}
                onChange={(event) => {
                  setSendText(event.target.value);
                  setErrorText('');
                }}
                placeholder="选中候选信息后会自动填入，可核对或微调…"
              />
            </div>
          </Flex>
        </Card>

        <Card
          size="small"
          title={
            <Flex align="center" justify="space-between" gap={8}>
              <span>
                3. 选择目标共享账号（已选 {selectedAccountIds.length}/{activeAccounts.length}）
              </span>
              <Button
                htmlType="button"
                size="small"
                type="link"
                disabled={batchActive || activeAccounts.length === 0}
                onClick={() =>
                  setSelectedAccountIds(allSelected ? [] : activeAccounts.map((acc) => acc.id))
                }
              >
                {allSelected ? '取消全选' : '全选有效账号'}
              </Button>
            </Flex>
          }
        >
          {accounts.length === 0 ? (
            <Alert type="warning" showIcon title="请先通过账号管理登录共享账号。" />
          ) : (
            <Checkbox.Group
              value={selectedAccountIds}
              disabled={batchActive}
              onChange={(values) => setSelectedAccountIds(values as string[])}
              style={{ width: '100%' }}
            >
              <Flex wrap gap={8}>
                {accounts.map((acc) => {
                  const disabled = acc.status === 'login_required';
                  return (
                    <Checkbox key={acc.id} value={acc.id} disabled={disabled}>
                      <span>{acc.name || acc.phone_masked}</span>
                      {acc.name && (
                        <Text type="secondary" className="tabular-nums" style={{ marginLeft: 4, fontSize: 12 }}>
                          {acc.phone_masked}
                        </Text>
                      )}
                      {disabled && (
                        <Tag color="error" variant="filled" style={{ marginLeft: 4 }}>
                          需验证
                        </Tag>
                      )}
                    </Checkbox>
                  );
                })}
              </Flex>
            </Checkbox.Group>
          )}
        </Card>

        {errorText && <Alert type="error" showIcon title={errorText} />}

        <Flex align="center" justify="space-between" wrap gap={8}>
          <Text type="secondary" className="tabular-nums">
            {sendText.trim()
              ? `将向 ${selectedAccountIds.length} 个账号发送同一条内容（${sendText.trim().length} 字）`
              : '请选择候选信息与发送账号'}
          </Text>
          <Space>
            {batchActive && (
              <Button
                htmlType="button"
                danger
                icon={<StopOutlined />}
                loading={stopping}
                onClick={() => void handleStopBatch()}
              >
                停止后续发送
              </Button>
            )}
            <Button
              htmlType="button"
              type="primary"
              icon={<SendOutlined />}
              loading={submitting}
              disabled={batchActive || !sendText.trim() || selectedAccountIds.length === 0}
              onClick={() => void handleStartBatch()}
            >
              确认批量发送
            </Button>
          </Space>
        </Flex>

        {batch && (
          <>
            <Divider style={{ margin: '4px 0' }} />
            <Flex vertical gap={10} role="status" aria-live="polite">
              <Flex align="center" justify="space-between" wrap gap={8}>
                <Space size={6} wrap>
                  <Text strong>本批执行结果</Text>
                  <TaskStateTag state={batch.state} />
                  <Tag variant="filled" className="tabular-nums" style={{ marginInlineEnd: 0 }}>
                    成功 {batch.success_count}/{batch.total}
                    {batch.failed_count > 0 ? ` · 失败 ${batch.failed_count}` : ''}
                    {batch.cancelled_count > 0 ? ` · 已停 ${batch.cancelled_count}` : ''}
                  </Tag>
                </Space>
                {currentAccountReply && onSyncReplyToChat && (
                  <Button
                    htmlType="button"
                    size="small"
                    icon={<CheckCircleOutlined />}
                    onClick={() => {
                      onSyncReplyToChat(
                        currentAccountReply.login_id,
                        batch.content,
                        currentAccountReply.text,
                        currentAccountReply.cards,
                      );
                      message.success('已同步当前账号回复至对话窗口');
                    }}
                  >
                    同步当前账号回复到对话窗
                  </Button>
                )}
              </Flex>

              {batch.items.map((item) => (
                <Card
                  key={item.login_id}
                  size="small"
                  title={
                    <Flex align="center" justify="space-between" gap={8}>
                      <Space size={6}>
                        <Text strong>{item.account_name}</Text>
                        {item.phone_masked && item.phone_masked !== item.account_name && (
                          <Text type="secondary" className="tabular-nums" style={{ fontSize: 12 }}>
                            {item.phone_masked}
                          </Text>
                        )}
                      </Space>
                      <TaskStateTag state={item.status} />
                    </Flex>
                  }
                >
                  <Flex vertical gap={6}>
                    {item.text ? (
                      <Paragraph
                        copyable={{ text: item.text }}
                        style={{
                          marginBottom: 0,
                          whiteSpace: 'pre-wrap',
                          wordBreak: 'break-word',
                          padding: 8,
                          borderRadius: 6,
                          background: 'var(--theme-raised)',
                        }}
                      >
                        {item.text}
                      </Paragraph>
                    ) : !item.error && !item.cards.length ? (
                      <Text type="secondary">
                        {item.status === 'waiting'
                          ? '等待发送…'
                          : item.status === 'preparing'
                            ? '正在校验共享账号…'
                            : item.status === 'receiving'
                              ? '正在接收回复…'
                              : '暂无回复内容'}
                      </Text>
                    ) : null}
                    {item.cards.length > 0 && (
                      <Collapse
                        size="small"
                        items={item.cards.map((card, cIdx) => ({
                          key: String(cIdx),
                          label: `结构化卡片 #${cIdx + 1}`,
                          children: (
                            <pre style={{ margin: 0, fontSize: 12, whiteSpace: 'pre-wrap', overflowX: 'auto' }}>
                              {card}
                            </pre>
                          ),
                        }))}
                      />
                    )}
                    {item.error && <Alert type="error" showIcon title={item.error} />}
                  </Flex>
                </Card>
              ))}
            </Flex>
          </>
        )}
      </Flex>
    </Drawer>
  );
}
