import {
  ArrowLeftOutlined,
  CheckCircleFilled,
  CheckCircleOutlined,
  CheckOutlined,
  ClockCircleOutlined,
  CloseOutlined,
  DeleteOutlined,
  EditOutlined,
  ExclamationCircleOutlined,
  InfoCircleOutlined,
  KeyOutlined,
  LoginOutlined,
  MobileOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SafetyOutlined,
  SearchOutlined,
  SyncOutlined,
  TagOutlined,
  TeamOutlined,
  UserAddOutlined,
} from '@ant-design/icons';
import {
  Alert,
  Button,
  Card,
  Empty,
  Flex,
  Grid,
  Input,
  Popconfirm,
  Segmented,
  Space,
  Spin,
  Tag,
  Tooltip,
  Typography,
  theme as antdTheme,
} from 'antd';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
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
} from '../core/events';
import { useRefreshQueue } from '../shell/hooks/useRefreshQueue';
import { useVisibilityPoll } from '../shell/hooks/useVisibilityPoll';
import { LoginCaptchaFrame } from './LoginCaptchaFrame';
import { AccountStatusTag } from './StatusBadge';

const { Text, Title } = Typography;

const PHONE_RE = /^1[3-9]\d{9}$/;
const CODE_RE = /^\d{6}$/;

type PoolFilter = 'all' | 'active' | 'attention';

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

function formatCreatedAt(value?: string | number | null): string {
  if (value === undefined || value === null || value === '' || value === 0) return '—';
  const ms = typeof value === 'number' ? value * 1000 : Date.parse(value);
  if (!Number.isFinite(ms) || ms <= 0) return String(value);
  return new Date(ms).toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function isAttentionStatus(status: string): boolean {
  return status === 'login_required' || status === 'retry' || status === 'missing';
}

function getPhoneTail(phoneMasked: string): string {
  const match = phoneMasked.match(/(\d{2})$/);
  return match ? match[1]! : '';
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
  const { token } = antdTheme.useToken();
  const screens = Grid.useBreakpoint();
  const isCompact = screens.md === false;
  const [accounts, setAccounts] = useState<AccountPublic[]>([]);
  const [storageMode, setStorageMode] = useState<string>('sqlite');
  const [storageWarning, setStorageWarning] = useState('');
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [checkingId, setCheckingId] = useState('');
  const [focusedId, setFocusedId] = useState('');
  const [editingId, setEditingId] = useState('');
  const [nameDrafts, setNameDrafts] = useState<Record<string, string>>({});
  const [poolFilter, setPoolFilter] = useState<PoolFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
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
  const editingIdRef = useRef('');
  editingIdRef.current = editingId;
  const workingRef = useRef(false);
  workingRef.current = working;
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const onLoginRef = useRef(onLoginSuccess);
  onLoginRef.current = onLoginSuccess;
  const onReloginCancelRef = useRef(onReloginCancel);
  onReloginCancelRef.current = onReloginCancel;
  const loginCardRef = useRef<HTMLDivElement | null>(null);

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
      setStorageMode(data.storage || 'sqlite');
      setStorageWarning(data.warning || '');
      setNameDrafts((prev) => {
        const next: Record<string, string> = {};
        for (const item of data.accounts) {
          next[item.id] = editingIdRef.current === item.id ? (prev[item.id] ?? item.name ?? '') : (item.name ?? '');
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

  const pendingReloadRef = useRef(false);

  const reloadWhenIdle = useCallback(() => {
    if (!visibleRef.current) return;
    if (workingRef.current || editingRemarkRef.current) {
      pendingReloadRef.current = true;
      return;
    }
    pendingReloadRef.current = false;
    void refreshPool();
  }, [refreshPool]);

  const flushPendingReload = useCallback(() => {
    if (pendingReloadRef.current && visibleRef.current && !workingRef.current && !editingRemarkRef.current) {
      pendingReloadRef.current = false;
      void refreshPool();
    }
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
        setStorageMode(data.storage || 'sqlite');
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
        setStorageMode(data.storage || 'sqlite');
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
    workingRef.current = true;
    setWorking(true);
    try {
      await action();
    } catch (error) {
      setFeedback({ type: 'error', text: extractAccountError(error).message });
    } finally {
      workingRef.current = false;
      setWorking(false);
      flushPendingReload();
    }
  }, [flushPendingReload]);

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
          } else if (detail.appLoginComplete) {
            setAttempts((map) => ({
              ...map,
              [key]: {
                ...(map[key] ?? attempt),
                sliderRequired: false,
                challenge: null,
                loginComplete: true,
              },
            }));
          } else if (captcha && detail.code === '213010') {
            setAttempts((map) => ({
              ...map,
              [key]: {
                ...(map[key] ?? attempt),
                sliderRequired: false,
                challenge: null,
                captchaConsumed: false,
              },
            }));
          } else if (captcha) {
            setAttempts((map) => ({
              ...map,
              [key]: {
                ...(map[key] ?? attempt),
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
    (tokenValue: string, challengeId: string) => {
      const key = reloginTarget ? `id:${reloginTarget.id}` : phone.trim();
      setAttempts((map) => {
        const prev = map[key];
        if (!prev) return map;
        return { ...map, [key]: { ...prev, captchaConsumed: true } };
      });
      void submitWithOptionalCaptcha({ risk_token: tokenValue, challenge_id: challengeId });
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

  const startEditRemark = useCallback((record: AccountPublic) => {
    editingRemarkRef.current = true;
    setEditingId(record.id);
    setNameDrafts((prev) => ({ ...prev, [record.id]: record.name ?? '' }));
  }, []);

  const cancelEditRemark = useCallback((record: AccountPublic) => {
    editingRemarkRef.current = false;
    setEditingId('');
    setNameDrafts((prev) => ({ ...prev, [record.id]: record.name ?? '' }));
    flushPendingReload();
  }, [flushPendingReload]);

  const handleRename = useCallback(
    (record: AccountPublic) => {
      const nextName = (nameDrafts[record.id] ?? '').trim();
      void runAction(async () => {
        const res = await renameLogin(record.id, nextName);
        editingRemarkRef.current = false;
        setEditingId('');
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
        setCheckingId(record.id);
        try {
          const res = await checkLogin(record.id);
          setFeedback({ type: 'success', text: res.message || '登录态有效，关联活动会话已恢复。' });
          publishAccountsChanged();
          await refreshPool();
        } finally {
          setCheckingId('');
        }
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
        if (editingIdRef.current === record.id) {
          editingRemarkRef.current = false;
          setEditingId('');
        }
        publishAccountsChanged();
        await refreshPool();
      });
    },
    [reloginTarget, runAction, refreshPool],
  );

  const selectRelogin = useCallback((record: AccountPublic) => {
    setReloginTarget(record);
    setFocusedId(record.id);
    setCode('');
    setFeedback({
      type: 'info',
      text: `已切换到重新登录 ${record.name || record.phone_masked}，点击“获取验证码”继续。`,
    });
    if (window.innerWidth <= 1080) {
      loginCardRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
    }
  }, []);

  const activeCount = useMemo(
    () => accounts.filter((item) => item.status === 'active').length,
    [accounts],
  );
  const attentionCount = useMemo(
    () => accounts.filter((item) => isAttentionStatus(item.status)).length,
    [accounts],
  );

  const filteredAccounts = useMemo(() => {
    const needle = searchQuery.trim().toLocaleLowerCase();
    return accounts.filter((item) => {
      if (poolFilter === 'active' && item.status !== 'active') return false;
      if (poolFilter === 'attention' && !isAttentionStatus(item.status)) return false;
      if (!needle) return true;
      return `${item.name} ${item.phone_masked} ${item.message ?? ''}`
        .toLocaleLowerCase()
        .includes(needle);
    });
  }, [accounts, poolFilter, searchQuery]);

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
  const phoneReady = PHONE_RE.test(phone.trim());
  const canSendHighlight = !working && waitSeconds === 0 && (Boolean(reloginTarget) || phoneReady);

  const submitLabel = currentAttempt?.loginComplete
    ? '继续完成登录'
    : sliderBlocked && currentAttempt?.challenge
      ? '继续滑块验证'
      : reloginTarget
        ? '确认重新登录'
        : '登录并加入账号池';

  const getAccountTone = (status: string) => {
    if (status === 'active') {
      return {
        accent: token.colorSuccess,
        avatarBg: token.colorSuccessBg,
        avatarBorder: token.colorSuccessBorder,
        avatarColor: token.colorSuccessText,
        isError: false,
      };
    }
    if (status === 'login_required' || status === 'missing') {
      return {
        accent: token.colorError,
        avatarBg: token.colorErrorBg,
        avatarBorder: token.colorErrorBorder,
        avatarColor: token.colorErrorText,
        isError: true,
      };
    }
    if (status === 'retry') {
      return {
        accent: token.colorWarning,
        avatarBg: token.colorWarningBg,
        avatarBorder: token.colorWarningBorder,
        avatarColor: token.colorWarningText,
        isError: false,
      };
    }
    if (status === 'restoring') {
      return {
        accent: token.colorPrimary,
        avatarBg: token.colorPrimaryBg,
        avatarBorder: token.colorPrimaryBorder,
        avatarColor: token.colorPrimaryText,
        isError: false,
      };
    }
    return {
      accent: token.colorTextQuaternary,
      avatarBg: token.colorFillTertiary,
      avatarBorder: token.colorBorderSecondary,
      avatarColor: token.colorTextSecondary,
      isError: false,
    };
  };

  const toggleFilter = (target: PoolFilter) => {
    setPoolFilter((prev) => (prev === target ? 'all' : target));
  };

  return (
    <Flex vertical gap={16}>
      {!embedded && (
        <>
          <Flex align="center" justify="space-between" wrap gap={12}>
            <Flex align="center" gap={12} style={{ minWidth: 0 }}>
              <span
                aria-hidden="true"
                className="ws-acct-icon-badge"
                style={{
                  background: token.colorPrimaryBg,
                  color: token.colorPrimary,
                  border: `1px solid ${token.colorPrimaryBorder}`,
                }}
              >
                <TeamOutlined />
              </span>
              <div style={{ minWidth: 0 }}>
                <Title level={3} style={{ margin: 0, lineHeight: '28px' }}>
                  共享账号管理
                </Title>
                <Text type="secondary" style={{ fontSize: 13 }}>
                  统一管理登录态、备注与会话校验，工作台各业务模块与定时任务直接复用。
                </Text>
              </div>
            </Flex>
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

          <div className="ws-acct-stats" role="group" aria-label="账号状态概览">
            <button
              type="button"
              className="ws-acct-stat-card"
              data-active={poolFilter === 'all'}
              aria-pressed={poolFilter === 'all'}
              onClick={() => setPoolFilter('all')}
            >
              <span
                aria-hidden="true"
                className="ws-acct-icon-badge"
                style={{
                  background: token.colorPrimaryBg,
                  color: token.colorPrimary,
                }}
              >
                <TeamOutlined />
              </span>
              <Flex vertical gap={2} style={{ minWidth: 0 }}>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  共享账号总数
                </Text>
                <Flex align="baseline" gap={4}>
                  <Text strong className="tabular-nums" style={{ fontSize: 22, lineHeight: '26px' }}>
                    {accounts.length}
                  </Text>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    个
                  </Text>
                </Flex>
                <Text type="secondary" className="ws-clamp-1 ws-acct-stat-caption" style={{ fontSize: 11.5 }}>
                  {storageMode === 'memory' ? '仅本次内存会话' : '本机加密保存 · 全功能复用'}
                </Text>
              </Flex>
            </button>

            <button
              type="button"
              className="ws-acct-stat-card"
              data-active={poolFilter === 'active'}
              aria-pressed={poolFilter === 'active'}
              onClick={() => toggleFilter('active')}
            >
              <span
                aria-hidden="true"
                className="ws-acct-icon-badge"
                style={{
                  background: token.colorSuccessBg,
                  color: token.colorSuccess,
                }}
              >
                <CheckCircleOutlined />
              </span>
              <Flex vertical gap={2} style={{ minWidth: 0 }}>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  正常可用
                </Text>
                <Flex align="baseline" gap={4}>
                  <Text
                    strong
                    className="tabular-nums"
                    style={{
                      fontSize: 22,
                      lineHeight: '26px',
                      color: activeCount > 0 ? token.colorSuccessText : undefined,
                    }}
                  >
                    {activeCount}
                  </Text>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    个
                  </Text>
                </Flex>
                <Text type="secondary" className="ws-clamp-1 ws-acct-stat-caption" style={{ fontSize: 11.5 }}>
                  {accounts.length > 0 && activeCount === accounts.length
                    ? '全部账号在线，任务正常调度'
                    : '自动参与每日任务与会话复用'}
                </Text>
              </Flex>
            </button>

            <button
              type="button"
              className="ws-acct-stat-card"
              data-active={poolFilter === 'attention'}
              aria-pressed={poolFilter === 'attention'}
              onClick={() => toggleFilter('attention')}
            >
              <span
                aria-hidden="true"
                className="ws-acct-icon-badge"
                style={{
                  background: attentionCount > 0 ? token.colorErrorBg : token.colorFillTertiary,
                  color: attentionCount > 0 ? token.colorError : token.colorTextTertiary,
                }}
              >
                <ExclamationCircleOutlined />
              </span>
              <Flex vertical gap={2} style={{ minWidth: 0 }}>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  需重新验证
                </Text>
                <Flex align="baseline" gap={4}>
                  <Text
                    strong
                    className="tabular-nums"
                    style={{
                      fontSize: 22,
                      lineHeight: '26px',
                      color: attentionCount > 0 ? token.colorErrorText : undefined,
                    }}
                  >
                    {attentionCount}
                  </Text>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    个
                  </Text>
                </Flex>
                <Text type="secondary" className="ws-clamp-1 ws-acct-stat-caption" style={{ fontSize: 11.5 }}>
                  {attentionCount > 0 ? '点击账号右侧「重新登录」恢复' : '所有账号会话状态健康'}
                </Text>
              </Flex>
            </button>
          </div>
        </>
      )}

      {storageWarning && <Alert type="warning" showIcon title={storageWarning} />}

      <div className="ws-acct-main-grid" data-embedded={embedded}>
        <Card
          size="small"
          styles={{
            header: { padding: '10px 16px' },
            body: { padding: 0 },
          }}
          title={
            <Flex align="center" gap={8} wrap>
              <Text strong style={{ fontSize: 14 }}>
                共享账号池
              </Text>
              <Tag color="blue" variant="filled" className="tabular-nums" style={{ marginInlineEnd: 0 }}>
                {accounts.length}
              </Tag>
              {embedded && attentionCount > 0 && (
                <Tag color="error" variant="filled" className="tabular-nums" style={{ marginInlineEnd: 0 }}>
                  {attentionCount} 个待验证
                </Tag>
              )}
            </Flex>
          }
          extra={
            <Flex align="center" gap={8} wrap>
              {accounts.length > 4 && (
                <Input
                  size="small"
                  allowClear
                  prefix={<SearchOutlined style={{ color: token.colorTextTertiary }} />}
                  placeholder="搜索备注或尾号"
                  value={searchQuery}
                  onChange={(event) => setSearchQuery(event.target.value)}
                  style={{ width: 164 }}
                />
              )}
              {accounts.length > 0 && (attentionCount > 0 || poolFilter !== 'all') && (
                <Segmented<PoolFilter>
                  size="small"
                  value={poolFilter}
                  onChange={setPoolFilter}
                  options={[
                    { label: `全部 ${accounts.length}`, value: 'all' },
                    { label: `正常 ${activeCount}`, value: 'active' },
                    { label: `待验证 ${attentionCount}`, value: 'attention' },
                  ]}
                />
              )}
              {embedded && (
                <Button
                  size="small"
                  icon={<ReloadOutlined />}
                  loading={loading}
                  onClick={() => void refreshPool()}
                >
                  刷新
                </Button>
              )}
            </Flex>
          }
        >
          {loading && accounts.length === 0 ? (
            <Flex justify="center" style={{ padding: '44px 20px' }}>
              <Spin description="正在读取共享账号…" />
            </Flex>
          ) : accounts.length === 0 ? (
            <div style={{ padding: '40px 20px' }}>
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={
                  <Flex vertical gap={4} align="center">
                    <Text>账号池还是空的</Text>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {isCompact
                        ? '请在下方添加第一个中国移动账号'
                        : '请在右侧添加第一个中国移动账号，登录后所有功能自动复用'}
                    </Text>
                  </Flex>
                }
              />
            </div>
          ) : filteredAccounts.length === 0 ? (
            <div style={{ padding: '32px 20px' }}>
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description="当前筛选条件下没有匹配的账号"
              >
                <Button
                  size="small"
                  onClick={() => {
                    setPoolFilter('all');
                    setSearchQuery('');
                  }}
                >
                  显示全部账号
                </Button>
              </Empty>
            </div>
          ) : (
            <div className="ws-acct-list">
              {filteredAccounts.map((record) => {
                const tone = getAccountTone(record.status);
                const isSelectedForRelogin = reloginTarget?.id === record.id;
                const isFocused = focusedId === record.id;
                const isEditing = editingId === record.id;
                const tail = getPhoneTail(record.phone_masked);
                const hasCheckedAt = Boolean(record.checked_at && Number(record.checked_at) > 0);
                const showPrimaryRelogin = tone.isError && !isSelectedForRelogin;

                const actionButtons = (
                  <Space size={6} wrap={isCompact}>
                    <Button
                      size="small"
                      color={isSelectedForRelogin || showPrimaryRelogin ? 'primary' : 'default'}
                      variant={
                        isSelectedForRelogin
                          ? 'solid'
                          : showPrimaryRelogin
                            ? 'filled'
                            : 'outlined'
                      }
                      icon={<KeyOutlined />}
                      disabled={working}
                      onClick={() => selectRelogin(record)}
                    >
                      重新登录
                    </Button>
                    <Button
                      size="small"
                      icon={<SyncOutlined spin={checkingId === record.id} />}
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
                      <Button size="small" type="text" danger icon={<DeleteOutlined />} disabled={working}>
                        退出
                      </Button>
                    </Popconfirm>
                  </Space>
                );

                return (
                  <div
                    key={record.id}
                    className="ws-acct-item"
                    data-selected={isSelectedForRelogin}
                    data-focused={isFocused}
                    style={
                      {
                        '--acct-accent': isSelectedForRelogin ? token.colorPrimary : tone.accent,
                      } as CSSProperties
                    }
                  >
                    <Flex align="center" justify="space-between" gap={14}>
                      <Flex align="flex-start" gap={12} style={{ minWidth: 0, flex: 1 }}>
                        <div className="ws-acct-avatar-wrap">
                          <span
                            aria-hidden="true"
                            className="ws-acct-avatar tabular-nums"
                            style={{
                              background: tone.avatarBg,
                              color: tone.avatarColor,
                              border: `1px solid ${tone.avatarBorder}`,
                            }}
                          >
                            {tail || <MobileOutlined />}
                          </span>
                          <span
                            aria-hidden="true"
                            className="ws-acct-status-dot"
                            style={{ background: tone.accent }}
                          />
                        </div>

                        <Flex vertical gap={4} style={{ minWidth: 0, flex: 1 }}>
                          {isEditing ? (
                            <Flex align="center" gap={6} wrap>
                              <Input
                                size="small"
                                autoFocus
                                maxLength={40}
                                placeholder="输入账号备注，回车保存"
                                aria-label={`${record.phone_masked}的账号备注`}
                                disabled={working}
                                value={nameDrafts[record.id] ?? record.name ?? ''}
                                style={{ maxWidth: 220 }}
                                onChange={(event) => {
                                  const value = event.target.value;
                                  setNameDrafts((prev) => ({ ...prev, [record.id]: value }));
                                }}
                                onPressEnter={() => handleRename(record)}
                                onKeyDown={(event) => {
                                  if (event.key === 'Escape') {
                                    cancelEditRemark(record);
                                  }
                                }}
                              />
                              <Button
                                size="small"
                                type="primary"
                                icon={<CheckOutlined />}
                                disabled={working}
                                aria-label={`保存${record.phone_masked}备注`}
                                onClick={() => handleRename(record)}
                              />
                              <Button
                                size="small"
                                icon={<CloseOutlined />}
                                disabled={working}
                                aria-label="取消编辑备注"
                                onClick={() => cancelEditRemark(record)}
                              />
                            </Flex>
                          ) : (
                            <Flex align="center" gap={8} wrap>
                              {record.name ? (
                                <>
                                  <Text strong className="tabular-nums" style={{ fontSize: 15, lineHeight: '22px' }}>
                                    {record.name}
                                  </Text>
                                  <span className="ws-acct-phone-chip tabular-nums">
                                    {record.phone_masked}
                                  </span>
                                </>
                              ) : (
                                <Text strong className="tabular-nums" style={{ fontSize: 15, lineHeight: '22px' }}>
                                  {record.phone_masked}
                                </Text>
                              )}
                              <Tooltip title={record.name ? '修改备注' : '添加备注'}>
                                <Button
                                  size="small"
                                  type="text"
                                  className="ws-acct-edit-trigger"
                                  icon={<EditOutlined />}
                                  disabled={working}
                                  aria-label={`编辑${record.phone_masked}备注`}
                                  onClick={() => startEditRemark(record)}
                                  style={{ color: token.colorTextTertiary }}
                                >
                                  {record.name ? undefined : '备注'}
                                </Button>
                              </Tooltip>
                              <AccountStatusTag status={record.status} />
                            </Flex>
                          )}

                          {record.message && (
                            <Tooltip title={record.message}>
                              <Flex align="center" gap={6} style={{ minWidth: 0 }}>
                                {tone.isError ? (
                                  <ExclamationCircleOutlined
                                    style={{ color: token.colorError, fontSize: 12, flexShrink: 0 }}
                                  />
                                ) : record.status === 'active' ? (
                                  <InfoCircleOutlined
                                    style={{ color: token.colorTextTertiary, fontSize: 12, flexShrink: 0 }}
                                  />
                                ) : (
                                  <InfoCircleOutlined
                                    style={{ color: token.colorWarning, fontSize: 12, flexShrink: 0 }}
                                  />
                                )}
                                <Text
                                  className="ws-clamp-1"
                                  style={{
                                    fontSize: 12.5,
                                    color: tone.isError
                                      ? token.colorErrorText
                                      : token.colorTextSecondary,
                                  }}
                                >
                                  {record.message}
                                </Text>
                              </Flex>
                            </Tooltip>
                          )}

                          <Flex align="center" gap={12} wrap style={{ fontSize: 11.5, color: token.colorTextTertiary }}>
                            <span className="tabular-nums ws-nowrap">
                              <ClockCircleOutlined style={{ marginInlineEnd: 4 }} />
                              加入于 {formatCreatedAt(record.created_at)}
                            </span>
                            {hasCheckedAt && (
                              <span className="tabular-nums ws-nowrap">
                                最近校验 {formatCreatedAt(record.checked_at)}
                              </span>
                            )}
                          </Flex>
                        </Flex>
                      </Flex>

                      {!isCompact && (
                        <div style={{ flexShrink: 0 }}>{actionButtons}</div>
                      )}
                    </Flex>

                    {isCompact && <div className="ws-acct-item-footer">{actionButtons}</div>}
                  </div>
                );
              })}
            </div>
          )}
        </Card>

        <div ref={loginCardRef} className={embedded ? undefined : 'ws-acct-login-sticky'}>
          <Card
            size="small"
            style={
              reloginTarget
                ? { borderColor: token.colorPrimaryBorder }
                : undefined
            }
            styles={{
              header: { padding: '12px 16px' },
              body: { padding: 16 },
            }}
            title={
              <Flex align="center" gap={10}>
                <span
                  aria-hidden="true"
                  style={{
                    width: 30,
                    height: 30,
                    borderRadius: 8,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: 15,
                    background: reloginTarget ? token.colorWarningBg : token.colorPrimaryBg,
                    color: reloginTarget ? token.colorWarning : token.colorPrimary,
                    flexShrink: 0,
                  }}
                >
                  {reloginTarget ? <KeyOutlined /> : <UserAddOutlined />}
                </span>
                <Flex vertical style={{ minWidth: 0 }}>
                  <Text strong style={{ fontSize: 14, lineHeight: '20px' }}>
                    {reloginTarget ? '重新登录账号' : '添加登录账号'}
                  </Text>
                  <Text type="secondary" style={{ fontSize: 11.5, fontWeight: 400, lineHeight: '16px' }}>
                    {reloginTarget ? '短信验证后自动更新全部关联会话' : '已有有效登录将自动复用'}
                  </Text>
                </Flex>
              </Flex>
            }
            extra={
              reloginTarget ? (
                <Button size="small" disabled={working} onClick={handleCancelRelogin}>
                  取消重新登录
                </Button>
              ) : undefined
            }
          >
            <Flex vertical gap={14}>
              {reloginTarget && (
                <div className="ws-acct-relogin-banner">
                  <Flex align="center" gap={10} style={{ minWidth: 0 }}>
                    <span
                      aria-hidden="true"
                      className="ws-acct-avatar tabular-nums"
                      style={{
                        width: 34,
                        height: 34,
                        fontSize: 12,
                        background: token.colorPrimaryBg,
                        color: token.colorPrimary,
                        border: `1px solid ${token.colorPrimaryBorder}`,
                      }}
                    >
                      {getPhoneTail(reloginTarget.phone_masked) || <MobileOutlined />}
                    </span>
                    <Flex vertical style={{ minWidth: 0 }}>
                      <Text strong className="ws-clamp-1 tabular-nums" style={{ fontSize: 13 }}>
                        {reloginTarget.name || reloginTarget.phone_masked}
                      </Text>
                      <Text type="secondary" className="tabular-nums" style={{ fontSize: 11.5 }}>
                        验证码将发送至 {reloginTarget.phone_masked}
                      </Text>
                    </Flex>
                  </Flex>
                  <AccountStatusTag status={reloginTarget.status} />
                </div>
              )}

              {!reloginTarget && (
                <>
                  <div>
                    <Flex align="center" justify="space-between" style={{ marginBottom: 6 }}>
                      <Text strong style={{ fontSize: 13 }}>
                        账号备注
                      </Text>
                      <Text type="secondary" style={{ fontSize: 11.5 }}>
                        可选
                      </Text>
                    </Flex>
                    <Input
                      size="large"
                      allowClear
                      prefix={<TagOutlined style={{ color: token.colorTextTertiary }} />}
                      maxLength={40}
                      placeholder="例如：常用号码"
                      disabled={working}
                      value={remark}
                      onChange={(event) => setRemark(event.target.value)}
                    />
                  </div>
                  <div>
                    <Text strong style={{ display: 'block', fontSize: 13, marginBottom: 6 }}>
                      手机号
                    </Text>
                    <Input
                      size="large"
                      allowClear
                      className="tabular-nums"
                      prefix={<MobileOutlined style={{ color: token.colorTextTertiary }} />}
                      suffix={
                        phoneReady ? (
                          <CheckCircleFilled style={{ color: token.colorSuccess }} />
                        ) : undefined
                      }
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
                <Text strong style={{ display: 'block', fontSize: 13, marginBottom: 6 }}>
                  短信验证码
                </Text>
                <Flex gap={8}>
                  <Input
                    size="large"
                    className="tabular-nums"
                    prefix={<SafetyOutlined style={{ color: token.colorTextTertiary }} />}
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
                    style={{ flex: 1, minWidth: 0 }}
                    onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                    onPressEnter={() => void submitWithOptionalCaptcha()}
                  />
                  <Button
                    size="large"
                    color={canSendHighlight ? 'primary' : 'default'}
                    variant={canSendHighlight ? 'filled' : 'outlined'}
                    disabled={working || waitSeconds > 0}
                    style={{ flexShrink: 0, paddingInline: 14 }}
                    onClick={() => void handleSendSms()}
                  >
                    {waitSeconds > 0
                      ? `${waitSeconds} 秒后重发`
                      : reloginTarget || sliderBlocked
                        ? '重新发送验证码'
                        : '获取验证码'}
                  </Button>
                </Flex>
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
                size="large"
                block
                icon={<LoginOutlined />}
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
                  closable={{ onClose: () => setFeedback(null) }}
                  title={feedback.text}
                />
              )}

              <div className="ws-acct-security-note">
                <SafetyCertificateOutlined
                  style={{ color: token.colorSuccess, fontSize: 15, marginTop: 2, flexShrink: 0 }}
                />
                <Text type="secondary" style={{ fontSize: 12, lineHeight: '18px' }}>
                  同一手机号只登录一次；凭据加密保存在本机，验证码不保存，重启后自动恢复会话。
                </Text>
              </div>
            </Flex>
          </Card>
        </div>
      </div>
    </Flex>
  );
}
