import { CopyOutlined, ExportOutlined } from '@ant-design/icons';
import {
  Alert,
  Button,
  Collapse,
  Descriptions,
  Flex,
  Input,
  Modal,
  Select,
  Space,
  Spin,
  Typography,
} from 'antd';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  confirmCouponUse,
  fetchCouponPayment,
  postCouponOrderAction,
  prepareCouponUse,
  sendCouponUseSms,
} from '../../api/coupons';
import type {
  CouponItem,
  CouponPrepareResponse,
  PendingCouponOrder,
} from '../../api/coupons';
import type { AccountPublic } from '../../api/types';
import { CouponCaptchaFrame } from '../../components/CouponCaptchaFrame';
import { ApiError, copyToClipboard } from '../../core/http';
import { buildAccountManagerUrl } from '../../core/events';

const { Paragraph, Text } = Typography;

const LOGIN_REQUIRED_CODES = new Set([
  'ALIPAY_RELOGIN_REQUIRED',
  'APP_LOGIN_REQUIRED',
  'APP_SESSION_EXPIRED',
  'COUPON_LOGIN_REQUIRED',
  '500003',
  '531022',
]);
const REDEMPTION_KINDS = new Set(['exchange', 'rights', 'flow']);
const USE_NAMES: Record<string, string> = {
  exchange: '兑换话费',
  recharge: '充值使用',
  rights: '兑换流量',
  flow: '兑换流量',
};
const ALIPAY_URL_RE = /^https:\/\/(?:[a-z0-9-]+\.)*alipay\.com(?::443)?(?:[/?#]|$)/i;

const RISK_FRAME_SRC = '/static/coupon-risk.html';
const RISK_SERVER_RE = /^\/coupon-verification\/wallet\/udid\/c1(?:\?[^#\s]*)?$/;

function isSameOriginMessage(event: MessageEvent): boolean {
  try {
    const originApi = (
      globalThis as {
        Origin?: {
          from?: (value: unknown) => { isSameOrigin: (other: unknown) => boolean };
        };
      }
    ).Origin;
    if (originApi && typeof originApi.from === 'function') {
      let senderOrigin;
      try {
        senderOrigin = originApi.from(event);
      } catch {
        senderOrigin = originApi.from(event.origin);
      }
      return senderOrigin.isSameOrigin(originApi.from(window));
    }
  } catch {
    return false;
  }
  return event.origin !== 'null' && event.origin === window.location.origin;
}

function createRiskRequestId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `risk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function prepareExchangeRisk(
  sdkServer: string,
  signal?: AbortSignal,
): Promise<{ token: string; lid: string }> {
  if (!RISK_SERVER_RE.test(sdkServer)) {
    return Promise.reject(
      new ApiError(
        '官方用券步骤未完成，请重新打开用券窗口。',
        0,
        'RISK_INITIALIZATION_FAILED',
      ),
    );
  }
  if (signal?.aborted) {
    return Promise.reject(
      new ApiError(
        '官方用券校验已取消。',
        0,
        'RISK_INITIALIZATION_FAILED',
      ),
    );
  }
  return new Promise<{ token: string; lid: string }>((resolve, reject) => {
    const requestId = createRiskRequestId();
    const iframe = document.createElement('iframe');
    iframe.src = RISK_FRAME_SRC;
    iframe.title = '官方用券安全校验';
    iframe.setAttribute('sandbox', 'allow-scripts allow-same-origin');
    iframe.setAttribute('aria-hidden', 'true');
    iframe.style.display = 'none';

    let settled = false;
    let started = false;

    const cleanup = () => {
      window.clearTimeout(timer);
      window.removeEventListener('message', onMessage);
      signal?.removeEventListener('abort', onAbort);
      iframe.onload = null;
      iframe.onerror = null;
      iframe.remove();
    };

    const fail = (message: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new ApiError(message, 0, 'RISK_INITIALIZATION_FAILED'));
    };

    const succeed = (token: string, lid: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ token, lid });
    };

    const start = () => {
      if (settled || started) return;
      const target = iframe.contentWindow;
      if (!target) return;
      started = true;
      if (window.location.origin && window.location.origin !== 'null') {
        target.postMessage(
          { type: 'coupon-risk-start', requestId, sdkServer },
          window.location.origin,
        );
      }
    };

    const onAbort = () => {
      fail('官方用券校验已取消。');
    };

    const onMessage = (event: MessageEvent) => {
      if (settled) return;
      const frameWindow = iframe.contentWindow;
      if (!frameWindow || event.source !== frameWindow) return;
      if (!isSameOriginMessage(event)) return;
      const payload = event.data as Record<string, unknown> | null;
      if (!payload || typeof payload !== 'object') return;
      if (payload.type === 'coupon-risk-ready') {
        start();
        return;
      }
      if (payload.type !== 'coupon-risk-result') return;
      if (payload.requestId !== requestId) return;
      if (typeof payload.error === 'string' && payload.error) {
        fail(payload.error);
        return;
      }
      const token = payload.token;
      const lid = payload.lid;
      if (
        typeof token !== 'string'
        || !token
        || token.length > 8192
        || /[\r\n;]/.test(token)
        || typeof lid !== 'string'
        || !lid
        || lid.length > 8192
        || /[\r\n;]/.test(lid)
      ) {
        fail('官方用券校验未完成，请重试；已通过的短信校验会保留。');
        return;
      }
      succeed(token, lid);
    };

    const timer = window.setTimeout(() => {
      fail('官方用券校验超时，请重试；已通过的短信校验会保留。');
    }, 40000);

    iframe.onload = () => {
      start();
    };
    iframe.onerror = () => {
      fail('官方用券组件加载失败，请重新打开用券窗口。');
    };

    window.addEventListener('message', onMessage);
    signal?.addEventListener('abort', onAbort, { once: true });
    document.body.append(iframe);
  });
}

export type CouponModalMode =
  | { kind: 'use'; item: CouponItem }
  | { kind: 'payment'; order: PendingCouponOrder; item?: CouponItem }
  | { kind: 'locked'; item: CouponItem };

export interface CouponUseModalProps {
  mode: CouponModalMode | null;
  loginId: string;
  account?: AccountPublic;
  onClose: (refreshNeeded: boolean) => void;
  onSuccessToast: (prefix: string, message: string) => void;
  onApplyAccount: (account: AccountPublic | undefined, accountId: string) => void;
  onOrderClosed: (orderId: string) => void;
  onOrderStatusUpdated: (orderId: string, statusMessage: string) => void;
}

export function CouponUseModal({
  mode,
  loginId,
  account,
  onClose,
  onSuccessToast,
  onApplyAccount,
  onOrderClosed,
  onOrderStatusUpdated,
}: CouponUseModalProps) {
  const [view, setView] = useState<'prepare' | 'payment' | 'locked'>('prepare');
  const [title, setTitle] = useState('使用卡券');
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  const [operation, setOperation] = useState<CouponPrepareResponse | null>(null);
  const [recheck, setRecheck] = useState<{ expired?: boolean; canRetry?: boolean } | null>(null);
  const [smsCode, setSmsCode] = useState('');
  const [smsSent, setSmsSent] = useState(false);
  const [chargeAmount, setChargeAmount] = useState('');

  const [captchaChallenge, setCaptchaChallenge] = useState<Record<string, string> | null>(null);
  const [captchaRequired, setCaptchaRequired] = useState(false);

  const [paymentOrderId, setPaymentOrderId] = useState('');
  const [orderPayable, setOrderPayable] = useState(true);
  const [paymentData, setPaymentData] = useState<{
    amount?: string;
    creditAmount?: string | null;
    paymentUrl?: string;
    qrImage?: string;
  } | null>(null);
  const [copyStatus, setCopyStatus] = useState('');

  const [lockedOrderId, setLockedOrderId] = useState('');
  const [lockedMeta, setLockedMeta] = useState<Array<[string, string]>>([]);
  const [confirmCancelOpen, setConfirmCancelOpen] = useState(false);

  const [reloginResume, setReloginResume] = useState<
    null | 'prepare' | 'payment' | 'status' | 'locked' | 'cancel'
  >(null);
  const reloginResumeRef = useRef(reloginResume);
  reloginResumeRef.current = reloginResume;
  const [reloginBusy, setReloginBusy] = useState(false);

  const [infoMessage, setInfoMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  const generationRef = useRef(0);
  const riskAbortRef = useRef<AbortController | null>(null);
  const paymentOrderRef = useRef(paymentOrderId);
  paymentOrderRef.current = paymentOrderId;
  const itemRef = useRef<CouponItem | undefined>(mode?.item);
  itemRef.current = mode?.item;
  const loginIdRef = useRef(loginId);
  loginIdRef.current = loginId;
  const callbacksRef = useRef({
    onClose,
    onSuccessToast,
    onApplyAccount,
    onOrderClosed,
    onOrderStatusUpdated,
  });
  callbacksRef.current = {
    onClose,
    onSuccessToast,
    onApplyAccount,
    onOrderClosed,
    onOrderStatusUpdated,
  };

  const triggerRelogin = useCallback(
    async (
      resume: 'prepare' | 'payment' | 'status' | 'locked' | 'cancel',
      gen: number,
      autoOpen: boolean,
    ) => {
      reloginResumeRef.current = resume;
      setReloginResume(resume);
      setCaptchaRequired(false);
      setCaptchaChallenge(null);
      setErrorMessage('');
      setPaymentData(null);
      if (resume === 'prepare') {
        setOperation(null);
        setSmsCode('');
        setSmsSent(false);
      }
      setInfoMessage(
        paymentOrderRef.current
          ? resume === 'payment'
            ? '订单已保留。恢复登录后自动获取这笔订单的支付宝链接。'
            : '订单已保留。恢复登录后继续当前操作。'
          : '恢复登录后重新读取此券，核对后再确认用券。',
      );
      if (autoOpen) {
        if (window.requestSharedRelogin) {
          setReloginBusy(true);
          try {
            const restored = await window.requestSharedRelogin(loginIdRef.current);
            if (!restored || gen !== generationRef.current) return;
            callbacksRef.current.onApplyAccount(restored, loginIdRef.current);
            reloginResumeRef.current = null;
            setReloginResume(null);
            if (resume === 'payment') {
              await loadPaymentInternal(paymentOrderRef.current, gen, true);
            } else if (resume === 'status') {
              await loadOrderStatusInternal(paymentOrderRef.current, gen);
            } else if (resume === 'locked' && itemRef.current) {
              await loadLockedInternal(itemRef.current, gen);
            } else if (resume === 'cancel') {
              setConfirmCancelOpen(true);
              setInfoMessage('登录已恢复，请再次确认是否取消此订单。');
            } else if (itemRef.current) {
              setSubmitted(false);
              await runPrepare(itemRef.current, gen, false);
            }
          } catch (err) {
            if (gen === generationRef.current) {
              setErrorMessage(err instanceof Error ? err.message : '恢复登录失败。');
            }
          } finally {
            if (gen === generationRef.current) setReloginBusy(false);
          }
        }
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const loadOrderStatusInternal = useCallback(
    async (orderId: string, gen: number) => {
      if (!orderId) return;
      setBusy(true);
      setErrorMessage('');
      setInfoMessage('正在核对官方订单状态…');
      try {
        const res = await postCouponOrderAction({
          login_id: loginIdRef.current,
          order_id: orderId,
          action: 'status',
        });
        if (gen !== generationRef.current) return;
        callbacksRef.current.onApplyAccount(res.account, loginIdRef.current);
        const payable = res.payable === true;
        setOrderPayable(payable);
        if (!payable) {
          setCaptchaRequired(false);
          setCaptchaChallenge(null);
          setPaymentData(null);
        }
        if (res.state === 'closed') {
          callbacksRef.current.onOrderClosed(orderId);
          setPaymentOrderId('');
        } else {
          callbacksRef.current.onOrderStatusUpdated(orderId, payable ? '' : res.message || '');
        }
        setInfoMessage(res.message || '');
      } catch (error) {
        if (gen !== generationRef.current) return;
        if (error instanceof ApiError) {
          callbacksRef.current.onApplyAccount(
            error.data.account as AccountPublic | undefined,
            loginIdRef.current,
          );
          if (LOGIN_REQUIRED_CODES.has(error.code)) {
            void triggerRelogin('status', gen, !reloginResumeRef.current);
            return;
          }
        }
        setInfoMessage('待支付订单已保留。');
        setErrorMessage(error instanceof Error ? error.message : '订单状态查询失败。');
      } finally {
        if (gen === generationRef.current) setBusy(false);
      }
    },
    [triggerRelogin],
  );

  const loadPaymentInternal = useCallback(
    async (orderId: string, gen: number, refreshLink = false, captchaToken = '') => {
      if (!orderId) return;
      setBusy(true);
      setErrorMessage('');
      setCopyStatus('');
      if (!refreshLink) setPaymentData(null);
      setInfoMessage('正在核对订单并获取官方支付链接…');
      try {
        const res = await fetchCouponPayment({
          login_id: loginIdRef.current,
          order_id: orderId,
          refresh: refreshLink,
          captcha_token: captchaToken,
        });
        if (gen !== generationRef.current) return;
        callbacksRef.current.onApplyAccount(res.account, loginIdRef.current);
        if (res.state === 'verification_required') {
          setCaptchaRequired(true);
          setCaptchaChallenge(res.challenge ?? null);
          setInfoMessage(res.message || '请完成官方验证以获取支付宝付款链接。');
          return;
        }
        setCaptchaRequired(false);
        setCaptchaChallenge(null);
        if (res.state === 'closed' || res.state === 'order_status') {
          const payable = res.payable === true;
          setOrderPayable(payable);
          if (!payable) setPaymentData(null);
          if (res.state === 'closed') {
            callbacksRef.current.onOrderClosed(orderId);
            setPaymentOrderId('');
          } else {
            callbacksRef.current.onOrderStatusUpdated(orderId, payable ? '' : res.message || '');
          }
          setInfoMessage(res.message || '');
          return;
        }
        const safeUrl =
          res.payment_url && ALIPAY_URL_RE.test(res.payment_url) ? res.payment_url : '';
        setPaymentData({
          amount: res.amount,
          creditAmount: res.credit_amount,
          paymentUrl: safeUrl,
          qrImage: res.qr_image,
        });
        setInfoMessage('');
      } catch (error) {
        if (gen !== generationRef.current) return;
        setCaptchaRequired(false);
        setCaptchaChallenge(null);
        if (error instanceof ApiError) {
          callbacksRef.current.onApplyAccount(
            error.data.account as AccountPublic | undefined,
            loginIdRef.current,
          );
          if (LOGIN_REQUIRED_CODES.has(error.code)) {
            void triggerRelogin('payment', gen, !reloginResumeRef.current);
            return;
          }
        }
        setErrorMessage(error instanceof Error ? error.message : '支付链接获取失败。');
        setInfoMessage('订单已保留，获取链接不会重新下单。');
      } finally {
        if (gen === generationRef.current) setBusy(false);
      }
    },
    [triggerRelogin],
  );

  const loadLockedInternal = useCallback(
    async (item: CouponItem, gen: number) => {
      setBusy(true);
      setConfirmCancelOpen(false);
      setErrorMessage('');
      setInfoMessage('正在向官方订单服务核对关联充值订单…');
      try {
        const res = await postCouponOrderAction({
          login_id: loginIdRef.current,
          coupon_id: item.id,
          action: 'locked',
        });
        if (gen !== generationRef.current) return;
        callbacksRef.current.onApplyAccount(res.account, loginIdRef.current);
        if (res.state === 'payment_required' && res.order) {
          setView('payment');
          setTitle('支付宝付款');
          setPaymentOrderId(res.order.order_id);
          paymentOrderRef.current = res.order.order_id;
          setOrderPayable(true);
          setSubmitted(true);
          await loadPaymentInternal(res.order.order_id, gen, false);
          return;
        }
        setLockedOrderId(res.cancellable ? res.order_id || '' : '');
        const rows: Array<[string, string]> = [];
        if (res.order_id) rows.push(['关联订单', res.order_id]);
        if (res.amount) {
          rows.push([
            '订单金额',
            res.credit_amount && res.credit_amount !== res.amount
              ? `面额 ${res.amount} 元（到账 ${res.credit_amount} 元）`
              : `${res.amount} 元`,
          ]);
        }
        if (res.created_at_text) rows.push(['下单时间', res.created_at_text]);
        if (res.status_description) rows.push(['官方状态', res.status_description]);
        setLockedMeta(rows);
        setInfoMessage(res.message || '');
      } catch (error) {
        if (gen !== generationRef.current) return;
        if (error instanceof ApiError) {
          callbacksRef.current.onApplyAccount(
            error.data.account as AccountPublic | undefined,
            loginIdRef.current,
          );
          if (LOGIN_REQUIRED_CODES.has(error.code)) {
            void triggerRelogin('locked', gen, !reloginResumeRef.current);
            return;
          }
        }
        setErrorMessage(error instanceof Error ? error.message : '读取官方订单失败。');
        setInfoMessage('本次未能读取官方订单，请稍后点击“重新核对原订单”再试。');
      } finally {
        if (gen === generationRef.current) setBusy(false);
      }
    },
    [loadPaymentInternal, triggerRelogin],
  );

  const runPrepare = useCallback(
    async (item: CouponItem, gen: number, retry = false) => {
      setBusy(true);
      setRecheck(null);
      setErrorMessage('');
      setInfoMessage('正在核对官方用券条件…');
      try {
        const prepared = await prepareCouponUse({
          login_id: loginIdRef.current,
          coupon_id: item.id,
          ...(retry ? { retry: true } : {}),
        });
        if (gen !== generationRef.current) return;
        callbacksRef.current.onApplyAccount(prepared.account, loginIdRef.current);
        if (prepared.state === 'accepted') {
          callbacksRef.current.onSuccessToast('兑换成功', prepared.message || '已兑换完成。');
          callbacksRef.current.onClose(true);
          return;
        }
        if (prepared.state === 'unconfirmed') {
          setOperation(null);
          setRecheck({ canRetry: Boolean(prepared.can_retry) });
          setInfoMessage(prepared.message || '上次提交结果待核实。');
          return;
        }
        if (prepared.state === 'payment_required' && prepared.order) {
          setView('payment');
          setTitle('支付宝付款');
          setPaymentOrderId(prepared.order.order_id);
          paymentOrderRef.current = prepared.order.order_id;
          setOrderPayable(!prepared.order.status_message);
          setSubmitted(true);
          if (!prepared.order.status_message) {
            await loadPaymentInternal(prepared.order.order_id, gen, false);
          } else {
            await loadOrderStatusInternal(prepared.order.order_id, gen);
          }
          return;
        }
        setOperation(prepared);
        setTitle(USE_NAMES[prepared.kind ?? ''] || USE_NAMES[item.use_kind ?? ''] || '使用卡券');
        setChargeAmount(prepared.choices?.[0]?.value ?? '');
        setInfoMessage(prepared.message || '核对后点击确认才会提交用券。');
        if (prepared.state === 'verification_required' && prepared.verification === 'captcha') {
          setCaptchaRequired(true);
          setCaptchaChallenge(prepared.challenge ?? null);
        }
      } catch (error) {
        if (gen !== generationRef.current) return;
        if (error instanceof ApiError) {
          callbacksRef.current.onApplyAccount(
            error.data.account as AccountPublic | undefined,
            loginIdRef.current,
          );
          if (LOGIN_REQUIRED_CODES.has(error.code)) {
            void triggerRelogin('prepare', gen, !reloginResumeRef.current);
            return;
          }
        }
        setOperation(null);
        setInfoMessage('');
        setErrorMessage(error instanceof Error ? error.message : '用券准备失败。');
      } finally {
        if (gen === generationRef.current) setBusy(false);
      }
    },
    [loadOrderStatusInternal, loadPaymentInternal, triggerRelogin],
  );

  const loadersRef = useRef({
    runPrepare,
    loadPaymentInternal,
    loadOrderStatusInternal,
    loadLockedInternal,
  });
  loadersRef.current = {
    runPrepare,
    loadPaymentInternal,
    loadOrderStatusInternal,
    loadLockedInternal,
  };

  useEffect(() => {
    const gen = ++generationRef.current;
    riskAbortRef.current?.abort();
    riskAbortRef.current = null;
    setOperation(null);
    setRecheck(null);
    setSmsCode('');
    setSmsSent(false);
    setChargeAmount('');
    setCaptchaRequired(false);
    setCaptchaChallenge(null);
    setPaymentOrderId('');
    paymentOrderRef.current = '';
    setPaymentData(null);
    setOrderPayable(true);
    setLockedOrderId('');
    setLockedMeta([]);
    setConfirmCancelOpen(false);
    reloginResumeRef.current = null;
    setReloginResume(null);
    setReloginBusy(false);
    setConfirming(false);
    setSubmitted(false);
    setInfoMessage('');
    setErrorMessage('');
    setCopyStatus('');

    if (!mode) return;
    if (mode.kind === 'use') {
      setView('prepare');
      setTitle(USE_NAMES[mode.item.use_kind ?? ''] || '使用卡券');
      void loadersRef.current.runPrepare(mode.item, gen, false);
    } else if (mode.kind === 'payment') {
      setView('payment');
      setTitle('支付宝付款');
      setPaymentOrderId(mode.order.order_id);
      paymentOrderRef.current = mode.order.order_id;
      const payable = !mode.order.status_message;
      setOrderPayable(payable);
      setSubmitted(true);
      if (payable) void loadersRef.current.loadPaymentInternal(mode.order.order_id, gen, false);
      else void loadersRef.current.loadOrderStatusInternal(mode.order.order_id, gen);
    } else if (mode.kind === 'locked') {
      setView('locked');
      setTitle('核对原订单');
      setSubmitted(true);
      void loadersRef.current.loadLockedInternal(mode.item, gen);
    }
    return () => {
      generationRef.current += 1;
      riskAbortRef.current?.abort();
      riskAbortRef.current = null;
    };
  }, [mode]);

  const handleSendSms = async () => {
    if (!operation?.operation_id || busy || submitted) return;
    const gen = generationRef.current;
    setBusy(true);
    setErrorMessage('');
    try {
      const res = await sendCouponUseSms(operation.operation_id);
      if (gen !== generationRef.current) return;
      callbacksRef.current.onApplyAccount(res.account, loginIdRef.current);
      setSmsCode('');
      setSmsSent(true);
      setInfoMessage(res.message);
    } catch (error) {
      if (gen !== generationRef.current) return;
      if (error instanceof ApiError) {
        callbacksRef.current.onApplyAccount(
          error.data.account as AccountPublic | undefined,
          loginIdRef.current,
        );
        if (LOGIN_REQUIRED_CODES.has(error.code)) {
          void triggerRelogin('prepare', gen, !reloginResumeRef.current);
          return;
        }
      }
      setErrorMessage(error instanceof Error ? error.message : '验证码发送失败。');
    } finally {
      if (gen === generationRef.current) setBusy(false);
    }
  };

  const handleConfirmSubmit = async (captchaToken = '') => {
    if (!operation?.operation_id || busy || submitted || reloginResume) return;
    if (operation.requires_sms && !/^\d{6}$/.test(smsCode.trim())) {
      setErrorMessage('请输入 6 位数字短信验证码。');
      return;
    }
    const gen = generationRef.current;
    setBusy(true);
    setConfirming(true);
    setSubmitted(true);
    setErrorMessage('');

    try {
      const payload: Parameters<typeof confirmCouponUse>[0] = {
        operation_id: operation.operation_id,
        sms_code: smsCode.trim(),
        charge_amount: chargeAmount,
        captcha_token: captchaToken,
      };
      if (REDEMPTION_KINDS.has(operation.kind ?? '')) {
        setInfoMessage('正在获取官方用券校验凭据…');
        const verified = await confirmCouponUse({ ...payload, prepare_risk: true });
        if (gen !== generationRef.current) return;
        callbacksRef.current.onApplyAccount(verified.account, loginIdRef.current);
        if (verified.state !== 'risk_required' || !verified.sdk_server) {
          throw new Error('官方用券步骤未完成，请重新打开用券窗口。');
        }
        riskAbortRef.current?.abort();
        const riskController = new AbortController();
        riskAbortRef.current = riskController;
        const risk = await prepareExchangeRisk(verified.sdk_server, riskController.signal);
        if (riskAbortRef.current === riskController) {
          riskAbortRef.current = null;
        }
        if (gen !== generationRef.current) return;
        payload.risk_token = risk.token;
        payload.risk_lid = risk.lid;
      }

      const result = await confirmCouponUse(payload);
      if (gen !== generationRef.current) return;
      callbacksRef.current.onApplyAccount(result.account, loginIdRef.current);
      if (result.state === 'accepted') {
        callbacksRef.current.onSuccessToast('兑换成功', result.message || '已完成卡券兑换。');
        callbacksRef.current.onClose(true);
        return;
      }
      if (result.state === 'verification_required' && result.verification === 'captcha') {
        setSubmitted(false);
        setCaptchaRequired(true);
        setCaptchaChallenge(result.challenge ?? null);
        setInfoMessage(result.message || '请完成官方验证。');
        return;
      }
      setCaptchaRequired(false);
      setCaptchaChallenge(null);
      if (result.state === 'payment_required' && result.order_id) {
        setConfirming(false);
        setView('payment');
        setTitle('支付宝付款');
        setPaymentOrderId(result.order_id);
        paymentOrderRef.current = result.order_id;
        setOrderPayable(true);
        await loadPaymentInternal(result.order_id, gen, false);
        return;
      }
      setInfoMessage(`${result.state === 'unknown' ? '结果待核实 · ' : ''}${result.message || ''}`);
    } catch (error) {
      if (gen !== generationRef.current) return;
      const apiErr = error instanceof ApiError ? error : null;
      if (apiErr) {
        callbacksRef.current.onApplyAccount(
          apiErr.data.account as AccountPublic | undefined,
          loginIdRef.current,
        );
        if (LOGIN_REQUIRED_CODES.has(apiErr.code)) {
          setConfirming(false);
          setSubmitted(false);
          void triggerRelogin('prepare', gen, !reloginResumeRef.current);
          return;
        }
        if (apiErr.code === 'OPERATION_MISSING' || apiErr.code === 'OPERATION_EXPIRED') {
          setOperation(null);
          setSubmitted(false);
          setConfirming(false);
          setCaptchaRequired(false);
          setCaptchaChallenge(null);
          setSmsCode('');
          setSmsSent(false);
          setRecheck({ expired: true });
          setInfoMessage('原用券会话已结束，请重新准备并核对当前方案后再确认。');
          setErrorMessage(apiErr.message);
          return;
        }
        if (apiErr.code === 'CAPTCHA_REQUIRED') {
          setSubmitted(false);
          setCaptchaRequired(true);
          setCaptchaChallenge(null);
          setInfoMessage('正在等待中国移动官方验证，通过后会自动继续。');
          return;
        }
        if (
          ['SMS_REQUIRED', '510002', '510003', 'INVALID_AMOUNT', 'RISK_INITIALIZATION_FAILED'].includes(
            apiErr.code,
          )
        ) {
          setSubmitted(false);
        }
      }
      setErrorMessage(
        apiErr && (apiErr.status || apiErr.code === 'RISK_INITIALIZATION_FAILED')
          ? apiErr.message
          : '提交结果待核实，请先在中国移动 APP 中查看，本页不会自动重试。',
      );
    } finally {
      if (gen === generationRef.current) {
        setBusy(false);
        setConfirming(false);
      }
    }
  };

  const handleCancelOrder = async () => {
    const orderId = paymentOrderId && orderPayable ? paymentOrderId : lockedOrderId;
    if (busy || !orderId) return;
    const gen = generationRef.current;
    setBusy(true);
    setErrorMessage('');
    setInfoMessage('正在向官方提交取消订单并核对结果…');
    try {
      const res = await postCouponOrderAction({
        login_id: loginIdRef.current,
        order_id: orderId,
        action: 'cancel',
      });
      if (gen !== generationRef.current) return;
      callbacksRef.current.onApplyAccount(res.account, loginIdRef.current);
      setConfirmCancelOpen(false);
      setLockedOrderId('');
      callbacksRef.current.onOrderClosed(orderId);
      if (res.cancelled) {
        callbacksRef.current.onSuccessToast('已取消订单', res.message || '订单已取消。');
        callbacksRef.current.onClose(true);
        return;
      }
      setOrderPayable(res.payable === true);
      setInfoMessage(res.message || '');
    } catch (error) {
      if (gen !== generationRef.current) return;
      setConfirmCancelOpen(false);
      if (error instanceof ApiError) {
        callbacksRef.current.onApplyAccount(
          error.data.account as AccountPublic | undefined,
          loginIdRef.current,
        );
        if (LOGIN_REQUIRED_CODES.has(error.code)) {
          void triggerRelogin('cancel', gen, !reloginResumeRef.current);
          return;
        }
      }
      setErrorMessage(error instanceof Error ? error.message : '取消订单失败。');
      setInfoMessage('订单尚未确认取消，请先核对官方订单状态。');
    } finally {
      if (gen === generationRef.current) setBusy(false);
    }
  };

  const handleCaptchaSuccess = (token: string) => {
    setCaptchaRequired(false);
    setCaptchaChallenge(null);
    setInfoMessage('验证已完成，正在自动继续…');
    if (view === 'payment' && paymentOrderId) {
      void loadPaymentInternal(paymentOrderId, generationRef.current, true, token);
    } else {
      void handleConfirmSubmit(token);
    }
  };

  const activeCancelOrderId = paymentOrderId && orderPayable ? paymentOrderId : lockedOrderId;
  const terminal = submitted && !confirming;

  return (
    <Modal
      open={mode !== null}
      title={title}
      width={560}
      mask={{ closable: !confirming }}
      closable={!confirming}
      onCancel={() => {
        if (!confirming) onClose(submitted);
      }}
      footer={
        <Flex align="center" justify="space-between" wrap gap={8}>
          <Space wrap>
            {!reloginResume && (view === 'payment' || view === 'locked') && (
              <Button
                size="small"
                disabled={busy}
                onClick={() =>
                  view === 'locked' && mode?.item
                    ? void loadLockedInternal(mode.item, generationRef.current)
                    : void loadOrderStatusInternal(paymentOrderId, generationRef.current)
                }
              >
                {view === 'locked' ? '重新核对原订单' : '核对官方订单状态'}
              </Button>
            )}
            {!reloginResume && activeCancelOrderId && !confirmCancelOpen && (
              <Button
                size="small"
                danger
                disabled={busy}
                onClick={() => setConfirmCancelOpen(true)}
              >
                取消订单
              </Button>
            )}
          </Space>

          <Space>
            <Button disabled={confirming} onClick={() => onClose(submitted)}>
              {terminal ? '关闭' : '取消'}
            </Button>
            {!reloginResume && recheck && mode?.item && (
              <Button
                disabled={busy}
                onClick={() => void runPrepare(mode.item!, generationRef.current, false)}
              >
                {recheck.expired ? '重新准备' : '核实上次结果'}
              </Button>
            )}
            {!reloginResume && recheck?.canRetry && mode?.item && (
              <Button
                type="primary"
                disabled={busy}
                onClick={() => void runPrepare(mode.item!, generationRef.current, true)}
              >
                重新提交
              </Button>
            )}
            {!reloginResume && view === 'prepare' && !terminal && operation && (
              <Button
                type="primary"
                loading={confirming}
                disabled={
                  busy
                  || captchaRequired
                  || (operation.kind === 'recharge' && !(operation.choices?.length))
                }
                onClick={() => void handleConfirmSubmit()}
              >
                {operation.kind === 'recharge' ? '生成支付订单' : '确认兑换'}
              </Button>
            )}
          </Space>
        </Flex>
      }
    >
      {mode && (
        <Flex vertical gap={12}>
          <Descriptions size="small" column={1} bordered>
            <Descriptions.Item label="使用账号">
              {operation?.account_masked || account?.phone_masked || '—'}
            </Descriptions.Item>
            {mode.item && (
              <Descriptions.Item label="卡券名称">
                {operation?.coupon_name || mode.item.name}
              </Descriptions.Item>
            )}
            {paymentOrderId && (
              <Descriptions.Item label="订单号">
                <Text copyable className="tabular-nums">
                  {paymentOrderId}
                </Text>
              </Descriptions.Item>
            )}
            {lockedMeta.map(([k, v]) => (
              <Descriptions.Item key={k} label={k}>
                {v}
              </Descriptions.Item>
            ))}
          </Descriptions>

          {busy && !operation && view === 'prepare' && (
            <Flex justify="center" style={{ padding: 20 }}>
              <Spin />
            </Flex>
          )}

          {reloginResume && (
            <Alert
              type="warning"
              showIcon
              title="需要恢复共享账号登录"
              description="请在新标签页完成账号重新登录，完成后返回点击「已恢复，继续」。"
              action={
                <Space size={6} wrap>
                  <Button
                    size="small"
                    type="primary"
                    href={buildAccountManagerUrl({ reloginId: loginId })}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    前往账号管理
                  </Button>
                  <Button
                    size="small"
                    loading={reloginBusy}
                    onClick={() => {
                      const gen = generationRef.current;
                      const step = reloginResume;
                      reloginResumeRef.current = null;
                      setReloginResume(null);
                      if (step === 'payment') {
                        void loadPaymentInternal(paymentOrderRef.current, gen, true);
                      } else if (step === 'status') {
                        void loadOrderStatusInternal(paymentOrderRef.current, gen);
                      } else if (step === 'locked' && itemRef.current) {
                        void loadLockedInternal(itemRef.current, gen);
                      } else if (step === 'cancel') {
                        setConfirmCancelOpen(true);
                        setInfoMessage('请再次确认是否取消此订单。');
                      } else if (itemRef.current) {
                        setSubmitted(false);
                        void runPrepare(itemRef.current, gen, false);
                      }
                    }}
                  >
                    已恢复，继续
                  </Button>
                </Space>
              }
            />
          )}

          {view === 'prepare' && operation && !reloginResume && (
            <>
              {operation.kind === 'recharge' && (
                <div>
                  <Text strong style={{ display: 'block', marginBottom: 4 }}>
                    充值档位方案
                  </Text>
                  <Select
                    style={{ width: '100%' }}
                    disabled={busy || submitted}
                    value={chargeAmount || undefined}
                    placeholder="暂无可用充值方案"
                    options={(operation.choices ?? []).map((c) => ({
                      value: c.value,
                      label: c.label,
                    }))}
                    onChange={setChargeAmount}
                  />
                </div>
              )}

              {operation.requires_sms && (
                <div>
                  <Text strong style={{ display: 'block', marginBottom: 4 }}>
                    短信验证码
                  </Text>
                  <Space.Compact style={{ width: '100%' }}>
                    <Input
                      inputMode="numeric"
                      maxLength={6}
                      placeholder="6 位数字验证码"
                      disabled={busy || submitted}
                      value={smsCode}
                      onChange={(event) =>
                        setSmsCode(event.target.value.replace(/\D/g, '').slice(0, 6))
                      }
                    />
                    <Button disabled={busy || submitted} onClick={() => void handleSendSms()}>
                      {smsSent ? '重新获取验证码' : '获取验证码'}
                    </Button>
                  </Space.Compact>
                </div>
              )}
            </>
          )}

          {captchaRequired && (
            <CouponCaptchaFrame
              challenge={captchaChallenge}
              title={view === 'payment' ? '支付宝支付前的官方验证' : '中国移动官方验证'}
              description={
                view === 'payment'
                  ? '官方验证通过后会自动获取付款链接，无需再次点击。'
                  : '官方验证通过后会自动继续，无需再次点击。'
              }
              onSuccess={handleCaptchaSuccess}
            />
          )}

          {view === 'payment' && paymentData && !reloginResume && (
            <Flex vertical gap={10} align="center">
              <Space size={16}>
                {paymentData.amount && (
                  <Text>
                    实付：<Text strong className="tabular-nums">¥{paymentData.amount}</Text>
                  </Text>
                )}
                {paymentData.creditAmount != null && (
                  <Text>
                    到账：<Text strong className="tabular-nums">¥{paymentData.creditAmount}</Text>
                  </Text>
                )}
              </Space>

              {paymentData.qrImage && (
                <div style={{ padding: 12, background: '#ffffff', borderRadius: 8 }}>
                  <img
                    src={paymentData.qrImage}
                    alt="支付宝付款二维码"
                    style={{ width: 196, height: 196, display: 'block' }}
                  />
                </div>
              )}
              <Text type="secondary" style={{ fontSize: 12 }}>
                请使用手机支付宝扫码付款，或在下方打开官方支付宝页面完成支付。
              </Text>

              <Space wrap>
                {paymentData.paymentUrl && (
                  <>
                    <Button
                      type="primary"
                      icon={<ExportOutlined />}
                      href={paymentData.paymentUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      打开支付宝付款
                    </Button>
                    <Button
                      icon={<CopyOutlined />}
                      onClick={() =>
                        void copyToClipboard(paymentData.paymentUrl!).then((ok) =>
                          setCopyStatus(ok ? '已复制支付链接' : '请手动复制下方链接'),
                        )
                      }
                    >
                      复制链接
                    </Button>
                  </>
                )}
                {orderPayable && (
                  <Button
                    disabled={busy}
                    onClick={() =>
                      void loadPaymentInternal(paymentOrderId, generationRef.current, true)
                    }
                  >
                    刷新支付链接
                  </Button>
                )}
              </Space>
              {copyStatus && <Text type="success">{copyStatus}</Text>}
            </Flex>
          )}

          {confirmCancelOpen && (
            <Alert
              type="error"
              showIcon
              title="确认取消这笔未支付订单？"
              description="取消后将向官方申请释放原卡券占用。"
              action={
                <Space>
                  <Button size="small" disabled={busy} onClick={() => setConfirmCancelOpen(false)}>
                    保留
                  </Button>
                  <Button
                    size="small"
                    danger
                    type="primary"
                    loading={busy}
                    onClick={() => void handleCancelOrder()}
                  >
                    确认取消
                  </Button>
                </Space>
              }
            />
          )}

          {infoMessage && <Alert type="info" showIcon title={infoMessage} />}
          {errorMessage && <Alert type="error" showIcon title={errorMessage} />}

          {(operation?.description || mode.item?.description) && (
            <Collapse
              size="small"
              items={[
                {
                  key: 'desc',
                  label: '卡券使用说明',
                  children: (
                    <Paragraph style={{ marginBottom: 0, fontSize: 12 }}>
                      {operation?.description || mode.item?.description}
                    </Paragraph>
                  ),
                },
              ]}
            />
          )}
        </Flex>
      )}
    </Modal>
  );
}
