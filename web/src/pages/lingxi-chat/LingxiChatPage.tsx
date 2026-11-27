import {
  ApiOutlined,
  PlusOutlined,
  ReloadOutlined,
  SendOutlined,
  StopOutlined,
} from '@ant-design/icons';
import {
  Alert,
  Button,
  Card,
  Collapse,
  Empty,
  Flex,
  Input,
  Space,
  Tag,
  Typography,
} from 'antd';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fetchLogins } from '../../api/accounts';
import {
  fetchChatStatus,
  selectChatLogin,
  startNewConversation,
  streamChatMessage,
} from '../../api/lingxiChat';
import type { ChatAccountState } from '../../api/lingxiChat';
import type { AccountPublic } from '../../api/types';
import { AccountRail } from '../../components/AccountRail';
import { WORKSPACE_EVENTS, openAccountManager, subscribeWindowEvents } from '../../core/events';
import { safeStorageGet, safeStorageSet } from '../../core/storage';
import { useRefreshQueue } from '../../shell/hooks/useRefreshQueue';
import { useVisibilityPoll } from '../../shell/hooks/useVisibilityPoll';
import { WorkspaceShell } from '../../shell/WorkspaceShell';
import { BatchApiSendDrawer } from './BatchApiSendDrawer';

const { Paragraph, Text, Title } = Typography;

interface ChatCardItem {
  kind: string;
  content: unknown;
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  cards: ChatCardItem[];
  streaming?: boolean;
}

function extractBubblePrompts(content: unknown): string[] {
  if (!content) return [];
  if (Array.isArray(content)) {
    return content
      .map((item) => {
        if (typeof item === 'string') return item.trim();
        if (item && typeof item === 'object') {
          const rec = item as Record<string, unknown>;
          const candidate = rec.text ?? rec.title ?? rec.query ?? rec.content ?? rec.label;
          return typeof candidate === 'string' ? candidate.trim() : '';
        }
        return '';
      })
      .filter(Boolean);
  }
  if (typeof content === 'object') {
    const rec = content as Record<string, unknown>;
    for (const key of ['items', 'list', 'suggestions', 'bubbles', 'questions']) {
      if (Array.isArray(rec[key])) return extractBubblePrompts(rec[key]);
    }
  }
  return [];
}

export function LingxiChatPage() {
  const [accounts, setAccounts] = useState<AccountPublic[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [chosenId, setChosenId] = useState('');
  const [accountState, setAccountState] = useState<ChatAccountState>({
    has_credentials: false,
    verified: false,
  });
  const [switching, setSwitching] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [accountFeedback, setAccountFeedback] = useState('');
  const [chatFeedback, setChatFeedback] = useState('');
  const [draft, setDraft] = useState('');
  const [histories, setHistories] = useState<Record<string, ChatMessage[]>>({});
  const [batchDrawerOpen, setBatchDrawerOpen] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const scrollBoxRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef(true);
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  const chosenIdRef = useRef(chosenId);
  chosenIdRef.current = chosenId;
  const accountsRef = useRef(accounts);
  accountsRef.current = accounts;
  const streamingRef = useRef(false);
  const switchingRef = useRef(false);

  const setStreamingSync = useCallback((next: boolean) => {
    streamingRef.current = next;
    if (mountedRef.current) setStreaming(next);
  }, []);

  const setSwitchingSync = useCallback((next: boolean) => {
    switchingRef.current = next;
    if (mountedRef.current) setSwitching(next);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const scrollToBottomIfNear = useCallback((force = false) => {
    const box = scrollBoxRef.current;
    if (!box) return;
    const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
    if (force || nearBottom) {
      box.scrollTop = box.scrollHeight;
    }
  }, []);

  const refreshStatus = useCallback(async (loginId: string) => {
    if (!loginId || !mountedRef.current) return;
    try {
      const state = await fetchChatStatus(loginId);
      if (mountedRef.current && selectedIdRef.current === loginId) {
        setAccountState(state);
      }
    } catch {
      // Keep last status on transient error
    }
  }, []);

  const connectAccount = useCallback(async (loginId: string) => {
    if (!mountedRef.current) return;
    const record = accountsRef.current.find((item) => item.id === loginId);
    if (!record || record.status === 'login_required' || streamingRef.current || switchingRef.current) {
      return;
    }
    chosenIdRef.current = loginId;
    setChosenId(loginId);
    setSwitchingSync(true);
    setAccountFeedback('正在连接所选账号…');
    try {
      const state = await selectChatLogin(loginId);
      if (!mountedRef.current) return;
      selectedIdRef.current = loginId;
      setSelectedId(loginId);
      safeStorageSet('session', 'lingxi-login', loginId);
      setAccountState(state);
      setAccountFeedback('');
    } catch (error) {
      if (!mountedRef.current) return;
      setAccountFeedback(error instanceof Error ? error.message : '连接账号失败。');
      const fallback = selectedIdRef.current || loginId;
      chosenIdRef.current = fallback;
      setChosenId(fallback);
    } finally {
      setSwitchingSync(false);
    }
  }, [setSwitchingSync]);

  const loadAccounts = useRefreshQueue<boolean>(async (autoConnect = true) => {
    try {
      const data = await fetchLogins();
      if (!mountedRef.current) return;
      accountsRef.current = data.accounts;
      setAccounts(data.accounts);
      const previous =
        selectedIdRef.current
        || chosenIdRef.current
        || safeStorageGet('session', 'lingxi-login')
        || '';
      const validIds = new Set(data.accounts.map((row) => row.id));
      const chosen =
        data.accounts.find((row) => row.id === previous)
        ?? data.accounts.find((row) => row.status === 'active')
        ?? data.accounts.find((row) => row.status !== 'login_required')
        ?? data.accounts[0];
      const nextChosen = chosen?.id ?? '';
      chosenIdRef.current = nextChosen;
      setChosenId(nextChosen);
      if (selectedIdRef.current && !validIds.has(selectedIdRef.current)) {
        selectedIdRef.current = '';
        setSelectedId('');
        setAccountState({ has_credentials: false, verified: false });
        setAccountFeedback('该账号已退出，请重新选择。');
      }
      if (mountedRef.current && autoConnect && !selectedIdRef.current && chosen && chosen.status !== 'login_required') {
        await connectAccount(chosen.id);
      }
    } catch (error) {
      if (mountedRef.current) {
        setAccountFeedback(error instanceof Error ? error.message : '账号列表读取失败。');
      }
    }
  });

  const pendingAccountsReloadRef = useRef(false);

  useEffect(() => {
    void loadAccounts(true);
    const unsub = subscribeWindowEvents([WORKSPACE_EVENTS.accountsChanged], () => {
      if (streamingRef.current || switchingRef.current) {
        pendingAccountsReloadRef.current = true;
        return;
      }
      void loadAccounts(true);
    });
    const onFocus = () => {
      if (!streamingRef.current && !switchingRef.current) {
        void loadAccounts(true).then(() => {
          if (mountedRef.current && selectedIdRef.current) void refreshStatus(selectedIdRef.current);
        });
      }
    };
    window.addEventListener('focus', onFocus);
    return () => {
      unsub();
      window.removeEventListener('focus', onFocus);
      abortRef.current?.abort();
    };
  }, [loadAccounts, refreshStatus]);

  useEffect(() => {
    if (!streaming && !switching && pendingAccountsReloadRef.current) {
      pendingAccountsReloadRef.current = false;
      void loadAccounts(true);
    }
  }, [streaming, switching, loadAccounts]);

  useVisibilityPoll(() => {
    if (!streamingRef.current && !switchingRef.current) {
      void loadAccounts(false);
    }
  }, 15000);

  const selectedAccount = useMemo(
    () => accounts.find((item) => item.id === (selectedId || chosenId)),
    [accounts, selectedId, chosenId],
  );
  const unavailable = Boolean(selectedAccount && selectedAccount.status !== 'active');
  const hasCredentials = Boolean(selectedId && !unavailable && accountState.has_credentials);
  const connected = hasCredentials && accountState.verified;

  const messages = histories[selectedId] ?? [];

  const handleSelectAccount = (id: string) => {
    if (streamingRef.current || switchingRef.current) return;
    const record = accounts.find((item) => item.id === id);
    if (!record) return;
    if (record.status === 'login_required') {
      chosenIdRef.current = id;
      setChosenId(id);
      setAccountFeedback('该账号需要重新登录，请先在账号管理完成验证。');
      return;
    }
    void connectAccount(id);
  };

  const handleNewChat = async () => {
    if (!selectedId || streamingRef.current || switchingRef.current) return;
    try {
      await startNewConversation(selectedId);
      if (!mountedRef.current) return;
      setHistories((prev) => ({ ...prev, [selectedId]: [] }));
      setChatFeedback('已开始新对话。');
    } catch (error) {
      if (mountedRef.current) {
        setChatFeedback(error instanceof Error ? error.message : '新建对话失败。');
      }
    }
  };

  const sendMessageText = useCallback(
    async (rawText: string) => {
      const text = rawText.trim();
      const loginId = selectedIdRef.current;
      if (!text || !loginId || streamingRef.current || switchingRef.current || !hasCredentials) {
        return;
      }
      const userMsgId = `u-${Date.now()}`;
      const replyMsgId = `a-${Date.now() + 1}`;
      setDraft('');
      setChatFeedback('');
      setStreamingSync(true);
      setHistories((prev) => ({
        ...prev,
        [loginId]: [
          ...(prev[loginId] ?? []),
          { id: userMsgId, role: 'user', text, cards: [] },
          { id: replyMsgId, role: 'assistant', text: '正在连接灵犀…', cards: [], streaming: true },
        ],
      }));
      window.setTimeout(() => scrollToBottomIfNear(true), 0);

      const controller = new AbortController();
      abortRef.current = controller;
      let received = false;

      const updateReply = (updater: (msg: ChatMessage) => ChatMessage) => {
        if (!mountedRef.current) return;
        setHistories((prev) => ({
          ...prev,
          [loginId]: (prev[loginId] ?? []).map((msg) =>
            msg.id === replyMsgId ? updater(msg) : msg,
          ),
        }));
        window.setTimeout(() => scrollToBottomIfNear(false), 0);
      };

      try {
        const ended = await streamChatMessage(
          { message: text, login_id: loginId },
          controller.signal,
          (event) => {
            if (!mountedRef.current) return;
            if (event.type === 'clear') {
              received = false;
              updateReply((msg) => ({ ...msg, text: '', cards: [] }));
            } else if (event.type === 'warning') {
              setChatFeedback(event.message);
            } else if (event.type === 'progress') {
              if (!received) {
                updateReply((msg) => ({ ...msg, text: event.text }));
              }
            } else if (event.type === 'delta') {
              const first = !received;
              received = true;
              updateReply((msg) => ({
                ...msg,
                text: first ? event.text : msg.text + event.text,
              }));
            } else if (event.type === 'card') {
              const first = !received;
              received = true;
              updateReply((msg) => ({
                ...msg,
                text: first ? '' : msg.text,
                cards: [...msg.cards, { kind: event.kind ?? 'Card', content: event.content }],
              }));
            }
          },
        );
        if (!mountedRef.current) return;
        if (!ended) {
          throw new Error('连接已中断，回复可能不完整。');
        }
        updateReply((msg) => ({ ...msg, streaming: false }));
      } catch (error) {
        if (!mountedRef.current) return;
        const isAbort = error instanceof DOMException && error.name === 'AbortError';
        const hint = isAbort
          ? '已停止接收。'
          : error instanceof Error
            ? error.message
            : '连接已中断。';
        updateReply((msg) => ({
          ...msg,
          text: received ? msg.text : hint,
          streaming: false,
        }));
        setChatFeedback(hint);
      } finally {
        abortRef.current = null;
        setStreamingSync(false);
        if (mountedRef.current) {
          void loadAccounts(false).then(() => {
            if (mountedRef.current) void refreshStatus(loginId);
          });
        }
      }
    },
    [hasCredentials, loadAccounts, refreshStatus, scrollToBottomIfNear, setStreamingSync],
  );

  const railItems = useMemo(
    () =>
      [...accounts]
        .sort((a, b) => Number(a.status !== 'active') - Number(b.status !== 'active'))
        .map((account) => ({
          id: account.id,
          name: account.name || account.phone_masked,
          phoneMasked: account.phone_masked,
          status: account.status,
        })),
    [accounts],
  );

  return (
    <WorkspaceShell title="即时对话" parentTitle="灵犀对话">
      <Flex vertical gap={16}>
        <Flex align="center" justify="space-between" wrap gap={12}>
          <div>
            <Title level={4} style={{ margin: 0 }}>
              与灵犀对话
            </Title>
            <Text type="secondary">
              多账号独立会话，回复以流式方式逐步呈现，支持随时停止。
            </Text>
          </div>
          <Space wrap>
            <Button
              icon={<ApiOutlined />}
              disabled={accounts.length === 0 || streaming || switching}
              onClick={() => setBatchDrawerOpen(true)}
            >
              API 批量群发
            </Button>
            <Button
              icon={<ReloadOutlined />}
              disabled={streaming || switching}
              onClick={() => void loadAccounts(false)}
            >
              刷新账号
            </Button>
            <Button
              icon={<PlusOutlined />}
              disabled={!hasCredentials || streaming || switching}
              onClick={() => void handleNewChat()}
            >
              新对话
            </Button>
          </Space>
        </Flex>

        {accountFeedback && (
          <Alert
            type="warning"
            showIcon
            title={accountFeedback}
            action={
              selectedAccount?.status === 'login_required' ? (
                <Button
                  size="small"
                  type="primary"
                  onClick={() => openAccountManager({ reloginId: selectedAccount.id })}
                >
                  重新登录
                </Button>
              ) : !hasCredentials && selectedAccount ? (
                <Button
                  size="small"
                  loading={switching}
                  onClick={() => void connectAccount(selectedAccount.id)}
                >
                  重新连接
                </Button>
              ) : undefined
            }
          />
        )}

        <div className="ws-account-layout">
          <AccountRail
            title="灵犀账号"
            items={railItems}
            selectedId={selectedId || chosenId}
            onSelect={handleSelectAccount}
            emptyText="请先通过账号管理登录"
          />

          <Card
            size="small"
            title={
              <Space size={8} wrap>
                <span>对话窗口</span>
                {connected ? (
                  <Tag color="success" variant="filled">
                    已连接 · {accountState.phone_masked || selectedAccount?.phone_masked}
                  </Tag>
                ) : selectedAccount ? (
                  <Tag color="warning" variant="filled">
                    {switching ? '正在连接…' : '未连接'}
                  </Tag>
                ) : (
                  <Tag variant="filled">尚未选择账号</Tag>
                )}
              </Space>
            }
            extra={<Tag variant="filled">文字 / 流式接收</Tag>}
          >
            <Flex vertical gap={12}>
              <div
                ref={scrollBoxRef}
                aria-live="polite"
                style={{
                  minHeight: 360,
                  maxHeight: '56dvh',
                  overflowY: 'auto',
                  padding: '8px 4px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 12,
                }}
              >
                {messages.length === 0 ? (
                  <Flex align="center" justify="center" style={{ flex: 1, minHeight: 280 }}>
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description="有什么想问灵犀？在下方输入文字即可开始对话。"
                    />
                  </Flex>
                ) : (
                  messages.map((msg) => {
                    const isUser = msg.role === 'user';
                    return (
                      <Flex
                        key={msg.id}
                        justify={isUser ? 'flex-end' : 'flex-start'}
                      >
                        <div
                          style={{
                            maxWidth: '82%',
                            padding: '10px 14px',
                            borderRadius: 10,
                            background: isUser ? 'var(--ws-blue-soft)' : 'var(--theme-raised)',
                            border: '1px solid var(--ws-line)',
                          }}
                        >
                          <Flex align="center" justify="space-between" gap={8} style={{ marginBottom: 4 }}>
                            <Text strong style={{ fontSize: 12 }}>
                              {isUser ? '我' : '灵犀'}
                            </Text>
                            {msg.streaming && <Tag color="processing" variant="filled">接收中…</Tag>}
                          </Flex>
                          {msg.text && (
                            <Paragraph
                              copyable={!isUser && !msg.streaming}
                              style={{ whiteSpace: 'pre-wrap', marginBottom: msg.cards.length ? 8 : 0 }}
                            >
                              {msg.text}
                            </Paragraph>
                          )}
                          {msg.cards.map((card, idx) => {
                            const prompts =
                              card.kind === 'Bubble' ? extractBubblePrompts(card.content) : [];
                            if (prompts.length > 0) {
                              return (
                                <Flex key={idx} gap={6} wrap style={{ marginTop: 6 }}>
                                  {prompts.map((prompt, pIdx) => (
                                    <Button
                                      key={pIdx}
                                      size="small"
                                      disabled={streaming || !hasCredentials}
                                      onClick={() => void sendMessageText(prompt)}
                                    >
                                      {prompt}
                                    </Button>
                                  ))}
                                </Flex>
                              );
                            }
                            return (
                              <Collapse
                                key={idx}
                                size="small"
                                style={{ marginTop: 6 }}
                                items={[
                                  {
                                    key: 'card',
                                    label: card.kind === 'Bubble' ? '查看建议内容' : '查看卡片内容',
                                    children: (
                                      <pre style={{ margin: 0, fontSize: 12, overflowX: 'auto' }}>
                                        {JSON.stringify(card.content, null, 2)}
                                      </pre>
                                    ),
                                  },
                                ]}
                              />
                            );
                          })}
                        </div>
                      </Flex>
                    );
                  })
                )}
              </div>

              {chatFeedback && <Alert type="info" showIcon title={chatFeedback} />}

              <Flex vertical gap={8}>
                <Input.TextArea
                  rows={3}
                  maxLength={8000}
                  placeholder="输入你想发送的文字…（Enter 发送 · Shift + Enter 换行）"
                  disabled={!hasCredentials || streaming || switching}
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (
                      event.key === 'Enter'
                      && !event.shiftKey
                      && !event.nativeEvent.isComposing
                    ) {
                      event.preventDefault();
                      void sendMessageText(draft);
                    }
                  }}
                />
                <Flex align="center" justify="space-between" wrap gap={8}>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    Enter 发送 · Shift + Enter 换行
                  </Text>
                  <Space>
                    {streaming && (
                      <Button
                        danger
                        icon={<StopOutlined />}
                        onClick={() => abortRef.current?.abort()}
                      >
                        停止接收
                      </Button>
                    )}
                    <Button
                      type="primary"
                      icon={<SendOutlined />}
                      disabled={!hasCredentials || streaming || switching || !draft.trim()}
                      onClick={() => void sendMessageText(draft)}
                    >
                      发送
                    </Button>
                  </Space>
                </Flex>
              </Flex>
            </Flex>
          </Card>
        </div>
      </Flex>

      <BatchApiSendDrawer
        open={batchDrawerOpen}
        accounts={accounts}
        activeLoginId={selectedId || chosenId}
        onClose={() => setBatchDrawerOpen(false)}
        onSyncReplyToChat={(loginId, userText, replyText, cards) => {
          const parsedCards: ChatCardItem[] = cards.map((raw) => {
            try {
              return { kind: 'Card', content: JSON.parse(raw) };
            } catch {
              return { kind: 'Card', content: raw };
            }
          });
          setHistories((prev) => ({
            ...prev,
            [loginId]: [
              ...(prev[loginId] ?? []),
              { id: `bu-${Date.now()}`, role: 'user', text: userText, cards: [] },
              { id: `ba-${Date.now() + 1}`, role: 'assistant', text: replyText, cards: parsedCards },
            ],
          }));
          window.setTimeout(() => scrollToBottomIfNear(true), 0);
        }}
      />
    </WorkspaceShell>
  );
}
