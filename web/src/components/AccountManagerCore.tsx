import {
  ArrowLeftOutlined,
  CheckOutlined,
  DeleteOutlined,
  KeyOutlined,
  ReloadOutlined,
  SyncOutlined,
} from '@ant-design/icons';
import {
  Alert,
  Button,
  Card,
  Col,
  Empty,
  Flex,
  Grid,
  Input,
  Popconfirm,
  Row,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd';
import type { TableColumnsType } from 'antd';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  checkLogin,
  extractAccountError,
  fetchLogins,
  logoutLogin,
  renameLogin,
  sendLoginSms,
  sendReloginSms,
  submitLogin,
  submitRelogin,
} from '../api/accounts';
import type { LoginChallenge, SmsSendResponse } from '../api/accounts';
import type { AccountPublic } from '../api/types';
import {
  WORKSPACE_EVENTS,
  ensureAccountsBroadcast,
  publishAccountsChanged,
  subscribeWindowEvents,
} from '../shell/events';
import { useRefreshQueue } from '../shell/hooks/useRefreshQueue';
import { useVisibilityPoll } from '../shell/hooks/useVisibilityPoll';
import { LoginCaptchaFrame } from './LoginCaptchaFrame';
import { AccountStatusTag } from './StatusBadge';

const { Paragraph, Text, Title } = Typography;

const PHONE_RE = /^1[3-9]\d{9}$/;
const CODE_RE = /^\d{6}$/;

interface SmsAttempt {
  requestId: string;
  readyAt: number;
  expiresAt: number;
  sliderRequired: boolean;
  challenge: LoginChallenge | null;
  captchaConsumed: boolean;
  paused: boolean;
  sliderMessage: string;
  loginComplete: boolean;
}

export interface AccountManagerCoreProps {
  embedded?: boolean;
  visible?: boolean;
  reloginRequest?: { id: string; seq: number } | null;
  focusRequest?: { id: string; message?: string; seq: number } | null;
  returnUrl?: string;
  onLoginSuccess?: (account: AccountPublic) => void;
  onReloginCancel?: (id: string) => void;
}

function formatCreatedAt(value?: string | number): string {
  if (value === undefined || value === null || value === '') return '—';
  const ms = typeof value === 'number' ? value * 1000 : Date.parse(value);
  if (!Number.isFinite(ms)) return String(value);
  return new Date(ms).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
}

export function AccountManagerCore({
  embedded = false,
  visible = true,
  reloginRequest = null,
  focusRequest = null,
  returnUrl,
  onLoginSuccess,
  onReloginCancel,
}: AccountManagerCoreProps) {
  const screens = Grid.useBreakpoint();
  const isCompact = screens.md === false;
  const [accounts, setAccounts] = useState<AccountPublic[]>([]);
  const [storageWarning, setStorageWarning] = useState('');
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [focusedId, setFocusedId] = useState('');
  const [nameDrafts, setNameDrafts] = useState<Record<string, string>>({});
  const [reloginTarget, setReloginTarget] = useState<AccountPublic | null>(null);
  const [phone, setPhone] = useState('');
  const [remark, setRemark] = useState('');
  const [code, setCode] = useState('');
  const [feedback, setFeedback] = useState<{
    type: 'info' | 'success' | 'error';
    text: string;
  } | null>(null);
  const [attempts, setAttempts] = useState<Record<string, SmsAttempt>>({});
  const [now, setNow] = useState(() => Date.now());

  const editingRemarkRef = useRef(false);
  const workingRef = useRef(false);
  workingRef.current = working;
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const onLoginRef = useRef(onLoginSuccess);
  onLoginRef.current = onLoginSuccess;
  const onReloginCancelRef = useRef(onReloginCancel);
  onReloginCancelRef.current = onReloginCancel;

  const smsKey = reloginTarget ? `id:${reloginTarget.id}` : phone.trim();
  const currentAttempt = attempts[smsKey];

  useEffect(() => {
    ensureAccountsBroadcast();
  }, []);

  useEffect(() => {
    if (!visible) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [visible]);

  const refreshPool = useRefreshQueue(async () => {
    try {
      const data = await fetchLogins();
      setAccounts(data.accounts);
      setStorageWarning(data.warning || '');
      setNameDrafts((prev) => {
        const next: Record<string, string> = {};
        for (const item of data.accounts) {
          next[item.id] = prev[item.id] ?? item.name ?? '';
        }
        return next;
      });
      setReloginTarget((prev) => {
        if (!prev) return null;
        return data.accounts.find((item) => item.id === prev.id) ?? null;
      });
    } catch (error) {
      const detail = extractAccountError(error);
      setFeedback({ type: 'error', text: detail.message });
    } finally {
      setLoading(false);
    }
  });

  const reloadWhenIdle = useCallback(() => {
    if (!visibleRef.current || workingRef.current || editingRemarkRef.current) return;
    void refreshPool();
  }, [refreshPool]);

  useEffect(() => {
    if (visible) {
      void refreshPool();
    }
  }, [visible, refreshPool]);

  useEffect(() => {
    return subscribeWindowEvents([WORKSPACE_EVENTS.accountsChanged, 'focus'], reloadWhenIdle);
  }, [reloadWhenIdle]);

  useVisibilityPoll(reloadWhenIdle, 10000);

  useEffect(() => {
    if (!reloginRequest || !visible) return;
    let active = true;
    void (async () => {
      try {
        const data = await fetchLogins();
        if (!active) return;
        setAccounts(data.accounts);
        setStorageWarning(data.warning || '');
        setLoading(false);
        const found = data.accounts.find((item) => item.id === reloginRequest.id);
        if (!found) {
          setFeedback({ type: 'error', text: '该账号已退出，请刷新账号列表。' });
          return;
        }
        setReloginTarget(found);
        setFocusedId(found.id);
        setCode('');
        setFeedback({
          type: 'info',
          text: `已选定重新登录账号 ${found.name || found.phone_masked}（${found.phone_masked}），请点击“获取验证码”继续。`,
        });
      } catch (error) {
        if (!active) return;
        setFeedback({ type: 'error', text: extractAccountError(error).message });
      }
    })();
    return () => {
      active = false;
    };
  }, [reloginRequest, visible]);

  useEffect(() => {
    if (!focusRequest || !visible) return;
    let active = true;
    void (async () => {
      try {
        const data = await fetchLogins();
        if (!active) return;
        setAccounts(data.accounts);
        setStorageWarning(data.warning || '');
        setLoading(false);
        const found = data.accounts.find((item) => item.id === focusRequest.id);
        if (!found) {
          setFeedback({ type: 'error', text: '该账号已退出，请刷新账号列表。' });
          return;
        }
        setFocusedId(found.id);
        if (focusRequest.message) {
          setFeedback({ type: 'info', text: focusRequest.message });
        }
      } catch (error) {
        if (!active) return;
        setFeedback({ type: 'error', text: extractAccountError(error).message });
      }
    })();
    return () => {
      active = false;
    };
  }, [focusRequest, visible]);

  const acceptSmsResult = useCallback((key: string, result: SmsSendResponse) => {
    const ts = Date.now();
    setNow(ts);
    setAttempts((prev) => ({
      ...prev,
      [key]: {
        requestId: result.sms_request_id ?? '',
        readyAt: ts + (result.retry_after ?? 60) * 1000,
        expiresAt: ts + (result.expires_in ?? 600) * 1000,
        sliderRequired: result.slider_required === true,
        challenge: result.challenge ?? null,
        captchaConsumed: false,
        paused: false,
        sliderMessage: '',
        loginComplete: result.app_login_complete === true,
      },
    }));
    setCode('');
  }, []);

  const runAction = useCallback(async (action: () => Promise<void>) => {
    if (workingRef.current) return;
    setWorking(true);
    try {
      await action();
    } catch (error) {
      setFeedback({ type: 'error', text: extractAccountError(error).message });
    } finally {
      setWorking(false);
    }
  }, []);

  const handleSendSms = useCallback(async () => {
    if (!reloginTarget && !PHONE_RE.test(phone.trim())) {
      setFeedback({ type: 'error', text: '请输入正确的 11 位中国移动手机号。' });
      return;
    }
    const key = reloginTarget ? `id:${reloginTarget.id}` : phone.trim();
    const prev = attempts[key];
    const resend = Boolean(prev && prev.expiresAt > Date.now());

    await runAction(async () => {
      setFeedback({ type: 'info', text: '正在获取当前账号的登录验证码…' });
      let result: SmsSendResponse;
      try {
        result = reloginTarget
          ? await sendReloginSms({
              id: reloginTarget.id,
              force: true,
              resend,
              sms_request_id: prev?.requestId,
            })
          : await sendLoginSms({
              phone: key,
              resend,
              sms_request_id: prev?.requestId,
            });
      } catch (error) {
        const detail = extractAccountError(error);
        if (detail.code === 'SMS_COOLDOWN' && detail.retryAfter > 0) {
          const readyAt = Date.now() + detail.retryAfter * 1000;
          setNow(Date.now());
          setAttempts((map) => ({
            ...map,
            [key]: {
              requestId: prev?.requestId ?? '',
              readyAt,
              expiresAt: prev?.expiresAt ?? Date.now() + 600_000,
              sliderRequired: prev?.sliderRequired ?? false,
              challenge: prev?.challenge ?? null,
              captchaConsumed: prev?.captchaConsumed ?? false,
              paused: prev?.paused ?? false,
              sliderMessage: prev?.sliderMessage ?? '',
              loginComplete: prev?.loginComplete ?? false,
            },
          }));
        } else if (resend) {
          setAttempts((map) => {
            const copy = { ...map };
            delete copy[key];
            return copy;
          });
          setCode('');
        }
        throw error;
      }

      if (result.reused) {
        const wasRelogin = Boolean(reloginTarget);
        setAttempts((map) => {
          const copy = { ...map };
          delete copy[key];
          return copy;
        });
        setCode('');
        if (wasRelogin) setReloginTarget(null);
        setFeedback({
          type: 'success',
          text: wasRelogin
            ? '该账号登录已恢复，无需再次短信验证。'
            : '该手机号已在账号池中，已复用现有登录，无需再次验证码。',
        });
        publishAccountsChanged();
        if (result.account) onLoginRef.current?.(result.account);
        await refreshPool();
        return;
      }

      acceptSmsResult(key, result);
      if (result.slider_required) {
        setFeedback(null);
        return;
      }
      setFeedback({
        type: 'success',
        text: result.sms_reused
          ? '已有有效验证码，请填写最近收到的短信。'
          : `验证码已发送至 ${result.phone_masked ?? ''}`,
      });
    });
  }, [reloginTarget, phone, attempts, runAction, acceptSmsResult, refreshPool]);

  const submitWithOptionalCaptcha = useCallback(
    async (captcha?: { risk_token: string; challenge_id: string }) => {
      const key = reloginTarget ? `id:${reloginTarget.id}` : phone.trim();
      const attempt = attempts[key];
      const relogging = Boolean(reloginTarget);
      if (!attempt || attempt.expiresAt <= Date.now()) {
        setFeedback({ type: 'error', text: '请先获取当前账号的验证码。' });
        return;
      }
      if (!captcha && attempt.sliderRequired && attempt.challenge && attempt.paused) {
        setAttempts((map) => ({
          ...map,
          [key]: { ...attempt, paused: false },
        }));
        return;
      }
      if (!captcha && !attempt.loginComplete && !CODE_RE.test(code.trim())) {
        setFeedback({ type: 'error', text: '请输入 6 位数字短信验证码。' });
        return;
      }

      await runAction(async () => {
        setFeedback({
          type: 'info',
          text: captcha
            ? '滑块已通过，正在核对登录结果…'
            : relogging
              ? '正在重新登录并更新共享凭据…'
              : '正在登录并加入共享账号池…',
        });
        const submitCode = captcha || attempt.loginComplete ? '' : code.trim();
        let result;
        try {
          result = relogging && reloginTarget
            ? await submitRelogin({
                id: reloginTarget.id,
                force: true,
                code: submitCode,
                sms_request_id: attempt.requestId,
                ...(captcha ?? {}),
              })
            : await submitLogin({
                phone: key,
                name: remark.trim(),
                code: submitCode,
                sms_request_id: attempt.requestId,
                ...(captcha ?? {}),
              });
        } catch (error) {
          const detail = extractAccountError(error);
          if (detail.code === '214100') {
            setAttempts((map) => ({
              ...map,
              [key]: {
                ...attempt,
                sliderRequired: true,
                challenge: detail.challenge,
                captchaConsumed: false,
                paused: false,
                sliderMessage: detail.challenge ? '' : detail.message,
              },
            }));
            setCode('');
            setFeedback(null);
            return;
          }
          if (detail.code === 'SMS_FLOW_CHANGED' || detail.code === 'SMS_EXPIRED') {
            if (detail.sms) {
              acceptSmsResult(key, detail.sms);
            } else {
              setAttempts((map) => {
                const copy = { ...map };
                delete copy[key];
                return copy;
              });
            }
          }
          if (detail.appLoginComplete) {
            setAttempts((map) => ({
              ...map,
              [key]: {
                ...attempt,
                sliderRequired: false,
                challenge: null,
                loginComplete: true,
              },
            }));
          } else if (captcha && detail.code === '213010') {
            setAttempts((map) => ({
              ...map,
              [key]: {
                ...attempt,
                sliderRequired: false,
                challenge: null,
                captchaConsumed: false,
              },
            }));
          } else if (captcha) {
            setAttempts((map) => ({
              ...map,
              [key]: {
                ...attempt,
                sliderRequired: true,
                challenge: null,
                sliderMessage: detail.message,
              },
            }));
          }
          if (['213010', 'SMS_FLOW_CHANGED', 'SMS_EXPIRED'].includes(detail.code)) {
            setCode('');
          }
          throw error;
        }

        setAttempts((map) => {
          const copy = { ...map };
          delete copy[key];
          return copy;
        });
        setCode('');
        if (relogging) {
          setReloginTarget(null);
        } else {
          setPhone('');
          setRemark('');
        }
        setFeedback({
          type: 'success',
          text:
            relogging && result.message
              ? result.message
              : '账号已加入共享账号池，各业务功能可直接选择使用。',
        });
        publishAccountsChanged();
        if (result.account) onLoginRef.current?.(result.account);
        await refreshPool();
      });
    },
    [reloginTarget, phone, remark, code, attempts, runAction, acceptSmsResult, refreshPool],
  );

  const handleCaptchaSuccess = useCallback(
    (token: string, challengeId: string) => {
      const key = reloginTarget ? `id:${reloginTarget.id}` : phone.trim();
      setAttempts((map) => {
        const prev = map[key];
        if (!prev) return map;
        return { ...map, [key]: { ...prev, captchaConsumed: true } };
      });
      void submitWithOptionalCaptcha({ risk_token: token, challenge_id: challengeId });
    },
    [reloginTarget, phone, submitWithOptionalCaptcha],
  );

  const handleCaptchaCancel = useCallback(() => {
    const key = reloginTarget ? `id:${reloginTarget.id}` : phone.trim();
    setAttempts((map) => {
      const prev = map[key];
      if (!prev) return map;
      return { ...map, [key]: { ...prev, paused: true } };
    });
  }, [reloginTarget, phone]);

  const handleCancelRelogin = useCallback(() => {
    const prevId = reloginTarget?.id ?? '';
    setReloginTarget(null);
    setCode('');
    setFeedback(null);
    if (prevId) onReloginCancelRef.current?.(prevId);
  }, [reloginTarget]);

  const handleRename = useCallback(
    (record: AccountPublic) => {
      const nextName = (nameDrafts[record.id] ?? '').trim();
      void runAction(async () => {
        const res = await renameLogin(record.id, nextName);
        setFeedback({ type: 'success', text: res.message || '账号备注已保存。' });
        publishAccountsChanged();
        await refreshPool();
      });
    },
    [nameDrafts, runAction, refreshPool],
  );

  const handleCheck = useCallback(
    (record: AccountPublic) => {
      void runAction(async () => {
        const res = await checkLogin(record.id);
        setFeedback({ type: 'success', text: res.message || '登录态有效，关联活动会话已恢复。' });
        publishAccountsChanged();
        await refreshPool();
      });
    },
    [runAction, refreshPool],
  );

  const handleLogout = useCallback(
    (record: AccountPublic) => {
      void runAction(async () => {
        const res = await logoutLogin(record.id);
        setFeedback({
          type: 'success',
          text: res.message || '该账号已退出，关联会话已清除。',
        });
        if (reloginTarget?.id === record.id) setReloginTarget(null);
        publishAccountsChanged();
        await refreshPool();
      });
    },
    [reloginTarget, runAction, refreshPool],
  );

  const waitSeconds = currentAttempt ? Math.max(0, Math.ceil((currentAttempt.readyAt - now) / 1000)) : 0;
  const attemptExpired = !(currentAttempt && currentAttempt.expiresAt > now);
  const sliderBlocked = Boolean(currentAttempt?.sliderRequired && !attemptExpired);
  const showCaptchaFrame = Boolean(
    visible
      && sliderBlocked
      && currentAttempt?.challenge
      && !currentAttempt.paused
      && !currentAttempt.captchaConsumed,
  );
  const canContinueCaptcha = Boolean(
    sliderBlocked && currentAttempt?.challenge && !currentAttempt.captchaConsumed && currentAttempt.paused,
  );

  const submitLabel = currentAttempt?.loginComplete
    ? '继续完成登录'
    : sliderBlocked && currentAttempt?.challenge
      ? '继续滑块验证'
      : reloginTarget
        ? '确认重新登录'
        : '登录并加入账号池';

  const columns: TableColumnsType<AccountPublic> = useMemo(
    () => [
      {
        title: '账号 / 加入时间',
        key: 'phone',
        width: 134,
        render: (_, record) => (
          <Flex vertical gap={2}>
            <Text strong className="tabular-nums ws-nowrap">
              {record.phone_masked}
            </Text>
            <Text type="secondary" style={{ fontSize: 11 }} className="tabular-nums ws-nowrap">
              {formatCreatedAt(record.created_at)}
            </Text>
          </Flex>
        ),
      },
      {
        title: '备注',
        key: 'name',
        width: 152,
        render: (_, record) => (
          <Space.Compact size="small" style={{ width: '100%' }}>
            <Input
              maxLength={40}
              placeholder="添加账号备注"
              aria-label={`${record.phone_masked}的账号备注`}
              disabled={working}
              value={nameDrafts[record.id] ?? record.name ?? ''}
              onFocus={() => {
                editingRemarkRef.current = true;
              }}
              onBlur={() => {
                editingRemarkRef.current = false;
              }}
              onChange={(event) => {
                const value = event.target.value;
                setNameDrafts((prev) => ({ ...prev, [record.id]: value }));
              }}
              onPressEnter={() => handleRename(record)}
            />
            <Button
              icon={<CheckOutlined />}
              disabled={working}
              aria-label={`保存${record.phone_masked}备注`}
              onClick={() => handleRename(record)}
            />
          </Space.Compact>
        ),
      },
      {
        title: '状态',
        dataIndex: 'status',
        key: 'status',
        width: 92,
        render: (status: string) => <AccountStatusTag status={status} />,
      },
      {
        title: '会话信息',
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
        width: 198,
        render: (_, record) => (
          <Space size={4} wrap>
            <Button
              size="small"
              icon={<KeyOutlined />}
              disabled={working}
              onClick={() => {
                setReloginTarget(record);
                setFocusedId(record.id);
                setCode('');
                setFeedback({
                  type: 'info',
                  text: `已切换到重新登录 ${record.name || record.phone_masked}，点击“获取验证码”继续。`,
                });
              }}
            >
              重新登录
            </Button>
            <Button
              size="small"
              icon={<SyncOutlined />}
              disabled={working}
              onClick={() => handleCheck(record)}
            >
              校验
            </Button>
            <Popconfirm
              title="确认退出该账号？"
              description="退出将同时清除各功能中的对应会话。"
              okText="确认退出"
              cancelText="取消"
              okButtonProps={{ danger: true }}
              onConfirm={() => handleLogout(record)}
            >
              <Button size="small" danger icon={<DeleteOutlined />} disabled={working}>
                退出
              </Button>
            </Popconfirm>
          </Space>
        ),
      },
    ],
    [working, nameDrafts, handleRename, handleCheck, handleLogout],
  );

  return (
    <Flex vertical gap={16}>
      {!embedded && (
        <Flex align="center" justify="space-between" wrap gap={12}>
          <div>
            <Title level={4} style={{ margin: 0 }}>
              共享账号管理
            </Title>
            <Text type="secondary">
              在这里完成登录、修改备注和退出，所有功能直接复用此共享账号池。
            </Text>
          </div>
          <Space wrap>
            {returnUrl && (
              <Button icon={<ArrowLeftOutlined />} href={returnUrl}>
                返回原页面
              </Button>
            )}
            <Button
              icon={<ReloadOutlined />}
              loading={loading}
              onClick={() => void refreshPool()}
            >
              刷新列表
            </Button>
          </Space>
        </Flex>
      )}

      {storageWarning && <Alert type="warning" showIcon title={storageWarning} />}

      <Row gutter={[16, 16]} align="top">
        <Col xs={24} xl={16}>
          <Card
            size="small"
            styles={{ body: { padding: 0 } }}
            title={
              <Flex align="center" gap={8}>
                <span>共享账号池</span>
                <Tag color="blue" variant="filled" className="tabular-nums" style={{ marginInlineEnd: 0 }}>
                  {accounts.length}
                </Tag>
              </Flex>
            }
            extra={
              embedded ? (
                <Button
                  size="small"
                  icon={<ReloadOutlined />}
                  loading={loading}
                  onClick={() => void refreshPool()}
                >
                  刷新
                </Button>
              ) : undefined
            }
          >
            {isCompact ? (
              accounts.length === 0 ? (
                <div style={{ padding: 20 }}>
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description="账号池还是空的，请在下方添加第一个账号"
                  />
                </div>
              ) : (
                <div>
                  {accounts.map((record) => (
                    <div
                      key={record.id}
                      className="ws-coupon-mobile-item"
                      style={
                        record.id === focusedId
                          ? { background: 'var(--ws-blue-soft)' }
                          : undefined
                      }
                    >
                      <Flex vertical gap={8}>
                        <Flex align="center" justify="space-between" gap={8}>
                          <Flex vertical gap={2} style={{ minWidth: 0 }}>
                            <Text strong className="tabular-nums">
                              {record.phone_masked}
                            </Text>
                            <Text type="secondary" style={{ fontSize: 11 }} className="tabular-nums">
                              {formatCreatedAt(record.created_at)}
                            </Text>
                          </Flex>
                          <AccountStatusTag status={record.status} />
                        </Flex>

                        <Space.Compact size="small" style={{ width: '100%' }}>
                          <Input
                            maxLength={40}
                            placeholder="添加账号备注"
                            aria-label={`${record.phone_masked}的账号备注`}
                            disabled={working}
                            value={nameDrafts[record.id] ?? record.name ?? ''}
                            onFocus={() => {
                              editingRemarkRef.current = true;
                            }}
                            onBlur={() => {
                              editingRemarkRef.current = false;
                            }}
                            onChange={(event) => {
                              const value = event.target.value;
                              setNameDrafts((prev) => ({ ...prev, [record.id]: value }));
                            }}
                            onPressEnter={() => handleRename(record)}
                          />
                          <Button
                            icon={<CheckOutlined />}
                            disabled={working}
                            aria-label={`保存${record.phone_masked}备注`}
                            onClick={() => handleRename(record)}
                          />
                        </Space.Compact>

                        {record.message && (
                          <Text type="secondary" style={{ fontSize: 12 }}>
                            {record.message}
                          </Text>
                        )}

                        <Space size={6} wrap>
                          <Button
                            size="small"
                            icon={<KeyOutlined />}
                            disabled={working}
                            onClick={() => {
                              setReloginTarget(record);
                              setFocusedId(record.id);
                              setCode('');
                              setFeedback({
                                type: 'info',
                                text: `已切换到重新登录 ${record.name || record.phone_masked}，点击“获取验证码”继续。`,
                              });
                            }}
                          >
                            重新登录
                          </Button>
                          <Button
                            size="small"
                            icon={<SyncOutlined />}
                            disabled={working}
                            onClick={() => handleCheck(record)}
                          >
                            校验
                          </Button>
                          <Popconfirm
                            title="确认退出该账号？"
                            description="退出将同时清除各功能中的对应会话。"
                            okText="确认退出"
                            cancelText="取消"
                            okButtonProps={{ danger: true }}
                            onConfirm={() => handleLogout(record)}
                          >
                            <Button size="small" danger icon={<DeleteOutlined />} disabled={working}>
                              退出
                            </Button>
                          </Popconfirm>
                        </Space>
                      </Flex>
                    </div>
                  ))}
                </div>
              )
            ) : (
              <Table
                rowKey="id"
                size="small"
                tableLayout="fixed"
                loading={loading}
                dataSource={accounts}
                columns={columns}
                pagination={false}
                scroll={{ x: 700 }}
                locale={{
                  emptyText: (
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description="账号池还是空的，请在右侧添加第一个账号"
                    />
                  ),
                }}
                onRow={(record) => ({
                  style:
                    record.id === focusedId
                      ? { background: 'var(--ws-blue-soft)' }
                      : undefined,
                })}
              />
            )}
          </Card>
        </Col>

        <Col xs={24} xl={8}>
          <Card
            size="small"
            title={
              reloginTarget
                ? `重新登录 · ${reloginTarget.name || reloginTarget.phone_masked}`
                : '添加登录账号'
            }
            extra={
              reloginTarget ? (
                <Button size="small" disabled={working} onClick={handleCancelRelogin}>
                  取消重新登录
                </Button>
              ) : undefined
            }
          >
            <Flex vertical gap={12}>
              <Text type="secondary" style={{ fontSize: 13 }}>
                {reloginTarget
                  ? `验证码将发送至 ${reloginTarget.phone_masked}，只需获取并填写验证码。`
                  : '已有有效登录会直接复用，不再重复发送验证码。'}
              </Text>

              {!reloginTarget && (
                <>
                  <div>
                    <Text style={{ display: 'block', marginBottom: 4 }}>账号备注（可选）</Text>
                    <Input
                      maxLength={40}
                      placeholder="例如：常用号码"
                      disabled={working}
                      value={remark}
                      onChange={(event) => setRemark(event.target.value)}
                    />
                  </div>
                  <div>
                    <Text style={{ display: 'block', marginBottom: 4 }}>手机号</Text>
                    <Input
                      type="tel"
                      inputMode="numeric"
                      autoComplete="tel-national"
                      maxLength={11}
                      placeholder="输入 11 位中国移动手机号"
                      disabled={working}
                      value={phone}
                      onChange={(event) => {
                        setPhone(event.target.value.replace(/\D/g, '').slice(0, 11));
                        setCode('');
                      }}
                    />
                  </div>
                </>
              )}

              <div>
                <Text style={{ display: 'block', marginBottom: 4 }}>短信验证码</Text>
                <Space.Compact style={{ width: '100%' }}>
                  <Input
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    placeholder="6 位验证码"
                    disabled={
                      working
                      || Boolean(currentAttempt?.sliderRequired && !attemptExpired)
                      || Boolean(currentAttempt?.loginComplete)
                    }
                    value={code}
                    onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                    onPressEnter={() => void submitWithOptionalCaptcha()}
                  />
                  <Button
                    disabled={working || waitSeconds > 0}
                    onClick={() => void handleSendSms()}
                  >
                    {waitSeconds > 0
                      ? `${waitSeconds} 秒后重发`
                      : reloginTarget || sliderBlocked
                        ? '重新发送验证码'
                        : '获取验证码'}
                  </Button>
                </Space.Compact>
              </div>

              {sliderBlocked && !showCaptchaFrame && (
                <Alert
                  type="warning"
                  showIcon
                  title={
                    currentAttempt?.sliderMessage
                    || (currentAttempt?.paused
                      ? '已取消验证。点击“继续滑块验证”可继续本次登录。'
                      : '本次验证已停止，请稍后主动重新获取验证码。')
                  }
                />
              )}

              {showCaptchaFrame && currentAttempt?.challenge && (
                <LoginCaptchaFrame
                  challengeId={currentAttempt.challenge.id}
                  disabled={working}
                  onSuccess={handleCaptchaSuccess}
                  onCancel={handleCaptchaCancel}
                />
              )}

              <Button
                type="primary"
                block
                loading={working}
                disabled={working || attemptExpired || (sliderBlocked && !canContinueCaptcha)}
                onClick={() => void submitWithOptionalCaptcha()}
              >
                {submitLabel}
              </Button>

              {feedback && (
                <Alert
                  type={feedback.type}
                  showIcon
                  title={feedback.text}
                />
              )}

              <Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 0 }}>
                同一手机号只登录一次；凭据加密保存在本机，验证码不保存，重启后自动恢复会话。
              </Paragraph>
            </Flex>
          </Card>
        </Col>
      </Row>
    </Flex>
  );
}
