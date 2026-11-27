import { ExportOutlined, GiftOutlined, ReloadOutlined } from '@ant-design/icons';
import {
  Alert,
  Button,
  Card,
  Col,
  Collapse,
  Drawer,
  Empty,
  Flex,
  Input,
  Row,
  Select,
  Space,
  Spin,
  Steps,
  Tag,
  Typography,
} from 'antd';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fetchLogins } from '../../api/accounts';
import {
  checkMemberOfferEligibility,
  fetchMemberBenefitsStatus,
  postMemberBenefitFlow,
} from '../../api/memberBenefits';
import type {
  MemberBenefit,
  MemberBenefitsStatusResponse,
  MemberCard,
  MemberClaimFlow,
  MemberOffer,
  MemberPrepareResponse,
  MemberProduct,
  PendingVerificationInfo,
} from '../../api/memberBenefits';
import type { AccountPublic } from '../../api/types';
import { AccountRail } from '../../components/AccountRail';
import { ApiError } from '../../core/http';
import { WORKSPACE_EVENTS, openAccountManager, subscribeWindowEvents } from '../../core/events';
import { WorkspaceShell } from '../../shell/WorkspaceShell';

const { Paragraph, Text, Title } = Typography;

function formatPrice(cents?: number | null): string {
  if (cents === null || cents === undefined) return '';
  return `¥${(cents / 100).toFixed(2)}`;
}

interface WizardTarget {
  flow: MemberClaimFlow;
  title: string;
  loginId: string;
  memberId?: string;
  benefitKey?: string;
  productKey?: string;
  offers: MemberOffer[];
  selectedOfferId: string;
  pendingVerification?: PendingVerificationInfo;
}

export function MemberBenefitsPage() {
  const [accounts, setAccounts] = useState<AccountPublic[]>([]);
  const [availableCounts, setAvailableCounts] = useState<Record<string, number>>({});
  const [currentId, setCurrentId] = useState('');
  const [data, setData] = useState<MemberBenefitsStatusResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState('');
  const [errorCode, setErrorCode] = useState('');

  // Eligibility quick check state per benefit key
  const [eligibilitySelection, setEligibilitySelection] = useState<Record<string, string>>({});
  const [eligibilityResult, setEligibilityResult] = useState<
    Record<string, { checking?: boolean; eligible?: boolean; message?: string; url?: string }>
  >({});

  // F-10: Dedicated Claim Wizard Drawer
  const [wizard, setWizard] = useState<WizardTarget | null>(null);
  const [wizardStep, setWizardStep] = useState(0);
  const [wizardBusy, setWizardBusy] = useState(false);
  const [prepared, setPrepared] = useState<MemberPrepareResponse | null>(null);
  const [operationId, setOperationId] = useState('');
  const [smsCode, setSmsCode] = useState('');
  const [verificationSms, setVerificationSms] = useState(false);
  const [verificationSmsSent, setVerificationSmsSent] = useState(false);
  const [externalVerify, setExternalVerify] = useState<{
    url: string;
    resumable: boolean;
  } | null>(null);
  const [wizardStatus, setWizardStatus] = useState<{
    type: 'info' | 'success' | 'error';
    text: string;
  } | null>(null);

  const requestIdRef = useRef(0);
  const currentIdRef = useRef(currentId);
  currentIdRef.current = currentId;
  const eligibilityAttemptRef = useRef<Record<string, number>>({});

  const safeHttpsUrl = (url?: string): string | undefined =>
    typeof url === 'string' && /^https:\/\//i.test(url.trim()) ? url.trim() : undefined;

  const selectAccount = useCallback(async (id: string) => {
    const version = ++requestIdRef.current;
    currentIdRef.current = id;
    eligibilityAttemptRef.current = {};
    setCurrentId(id);
    setData(null);
    setEligibilitySelection({});
    setEligibilityResult({});
    setLoading(true);
    setErrorCode('');
    setMessage('正在查询该账号的会员权益…');
    try {
      const result = await fetchMemberBenefitsStatus(id);
      if (version !== requestIdRef.current) return;
      window.dispatchEvent(new Event(WORKSPACE_EVENTS.memberBenefitsChanged));
      setData(result);
      const count = result.members.length + (result.products.length > 0 ? 1 : 0);
      setMessage(
        `${count > 0 ? `已查到 ${count} 项会员。` : '本次未查到该账号的会员资料。'}${
          result.product_note ? ` 全网随心系查询失败：${result.product_note}` : ''
        }`,
      );
    } catch (error) {
      if (version !== requestIdRef.current) return;
      setMessage(error instanceof Error ? error.message : '查询未完成，请稍后刷新。');
      setErrorCode(error instanceof ApiError ? error.code : 'ERROR');
    } finally {
      if (version === requestIdRef.current) setLoading(false);
    }
  }, []);

  const loadAccounts = useCallback(async () => {
    try {
      const res = await fetchLogins();
      setAccounts(res.accounts);
      const chosen =
        res.accounts.find((a) => a.id === currentIdRef.current)
        ?? res.accounts.find((a) => a.status === 'active')
        ?? res.accounts[0];
      if (chosen) {
        await selectAccount(chosen.id);
      } else {
        requestIdRef.current += 1;
        currentIdRef.current = '';
        eligibilityAttemptRef.current = {};
        setCurrentId('');
        setData(null);
        setEligibilitySelection({});
        setEligibilityResult({});
        setMessage('请先在账号管理登录中国移动账号。');
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '账号列表读取失败。');
    }
  }, [selectAccount]);

  useEffect(() => {
    void loadAccounts();
    const unsub = subscribeWindowEvents([WORKSPACE_EVENTS.accountsChanged], () => {
      void loadAccounts();
    });
    const onCounts = (event: Event) => {
      const detail = (event as CustomEvent<Record<string, number>>).detail;
      if (detail && typeof detail === 'object') setAvailableCounts(detail);
    };
    window.addEventListener('member-benefit-counts-updated', onCounts);
    return () => {
      requestIdRef.current += 1;
      unsub();
      window.removeEventListener('member-benefit-counts-updated', onCounts);
    };
  }, [loadAccounts]);

  const openWizard = (target: WizardTarget) => {
    setWizard(target);
    setPrepared(null);
    setSmsCode('');
    setExternalVerify(null);
    if (target.pendingVerification) {
      setOperationId(target.pendingVerification.operation_id);
      setVerificationSms(Boolean(target.pendingVerification.sms));
      setVerificationSmsSent(Boolean(target.pendingVerification.sms_sent));
      if (target.pendingVerification.sms) {
        setWizardStep(1);
        setWizardStatus({
          type: 'info',
          text: `正在领取：${target.pendingVerification.name}。请完成 6 位短信验证。`,
        });
      } else if (target.pendingVerification.url) {
        setWizardStep(1);
        setExternalVerify({ url: target.pendingVerification.url, resumable: true });
        setWizardStatus({
          type: 'info',
          text: `正在领取：${target.pendingVerification.name}。请在官方页面完成验证后再继续提交。`,
        });
      }
    } else if (target.flow === 'starbucks') {
      setOperationId('');
      setVerificationSms(false);
      setVerificationSmsSent(false);
      setWizardStep(1);
      setWizardStatus({ type: 'info', text: '请获取短信验证码并填写后确认领取。' });
    } else {
      setOperationId('');
      setVerificationSms(false);
      setVerificationSmsSent(false);
      setWizardStep(0);
      setWizardStatus(null);
    }
  };

  const handleWizardPrepare = async () => {
    if (!wizard || !wizard.selectedOfferId || wizardBusy) return;
    setWizardBusy(true);
    setWizardStatus({
      type: 'info',
      text: wizard.flow === 'discount' ? '正在核对官方资格和商品价格…' : '正在核对官方领取资格…',
    });
    try {
      const payload: Record<string, unknown> =
        wizard.flow === 'suixin'
          ? {
              login_id: wizard.loginId,
              product_key: wizard.productKey,
              offer_id: wizard.selectedOfferId,
            }
          : {
              login_id: wizard.loginId,
              sku_id: wizard.selectedOfferId,
              member_id: wizard.memberId,
              ...(wizard.flow === 'discount' ? { benefit_key: wizard.benefitKey } : {}),
            };
      const result = await postMemberBenefitFlow<MemberPrepareResponse>(
        wizard.flow,
        'prepare',
        payload,
      );
      setPrepared(result);
      setOperationId(result.operation_id || '');
      setWizardStep(1);
      setWizardStatus({ type: 'info', text: '请核对说明与协议后获取短信验证码。' });
    } catch (error) {
      setWizardStatus({
        type: 'error',
        text: error instanceof Error ? error.message : '准备失败。',
      });
    } finally {
      setWizardBusy(false);
    }
  };

  const handleWizardSms = async () => {
    if (!wizard || wizardBusy) return;
    setWizardBusy(true);
    setWizardStatus({ type: 'info', text: '正在发送验证码…' });
    try {
      const action = verificationSms ? 'verification-sms' : 'sms';
      const payload: Record<string, unknown> = verificationSms
        ? { login_id: wizard.loginId, operation_id: operationId }
        : wizard.flow === 'suixin'
          ? { login_id: wizard.loginId, operation_id: prepared?.operation_id || operationId, agreed: true }
          : wizard.flow === 'starbucks'
            ? { login_id: wizard.loginId }
            : {
                login_id: wizard.loginId,
                sku_id: wizard.selectedOfferId,
                preparation_id: prepared?.preparation_id,
                agreed: true,
              };
      const result = await postMemberBenefitFlow(wizard.flow, action, payload);
      if (verificationSms) {
        setVerificationSmsSent(true);
        setSmsCode('');
      } else if (result.operation_id) {
        if (operationId !== result.operation_id) setSmsCode('');
        setOperationId(result.operation_id);
      }
      setWizardStatus({ type: 'success', text: result.message || '验证码已发送。' });
    } catch (error) {
      const apiErr = error instanceof ApiError ? error : null;
      if (apiErr?.code === 'MEMBER_CLAIM_PENDING') {
        window.dispatchEvent(new Event(WORKSPACE_EVENTS.memberBenefitsChanged));
      }
      setWizardStatus({
        type: 'error',
        text: error instanceof Error ? error.message : '验证码发送失败。',
      });
    } finally {
      setWizardBusy(false);
    }
  };

  const handleWizardSubmit = async (resume = false) => {
    if (!wizard || wizardBusy) return;
    setWizardBusy(true);
    setExternalVerify(null);
    setWizardStatus({
      type: 'info',
      text: wizard.flow === 'discount' ? '正在提交订购…' : '正在提交领取…',
    });
    try {
      const action = resume ? 'resume' : verificationSms ? 'verification-claim' : 'claim';
      const payload = resume
        ? { login_id: wizard.loginId, operation_id: operationId }
        : { login_id: wizard.loginId, operation_id: operationId, sms_code: smsCode.trim() };
      const result = await postMemberBenefitFlow(wizard.flow, action, payload);
      window.dispatchEvent(new Event(WORKSPACE_EVENTS.memberBenefitsChanged));
      setWizardStep(2);
      setWizardStatus({
        type: result.claimed || result.state === 'submitted' ? 'success' : 'info',
        text: result.message || '提交完成。',
      });
      setSmsCode('');
      void selectAccount(wizard.loginId);
    } catch (error) {
      const apiErr = error instanceof ApiError ? error : null;
      const errData = apiErr?.data ?? {};
      const detail = error instanceof Error ? error.message : '提交未完成。';
      if (apiErr?.code === 'MEMBER_CLAIM_PENDING') {
        window.dispatchEvent(new Event(WORKSPACE_EVENTS.memberBenefitsChanged));
        setWizardStep(2);
        setWizardStatus({ type: 'info', text: detail });
      } else if (errData.verification_sms) {
        setVerificationSms(true);
        setVerificationSmsSent(false);
        setSmsCode('');
        setWizardStatus({ type: 'info', text: detail });
      } else if (errData.verification_url || errData.resume_available) {
        setExternalVerify({
          url: String(errData.verification_url || ''),
          resumable: Boolean(errData.resume_available),
        });
        setWizardStatus({
          type: 'error',
          text: `${detail} 请在官方页面完成验证后点击“已完成验证，继续提交”。`,
        });
      } else {
        setWizardStatus({ type: 'error', text: detail });
      }
      setSmsCode('');
    } finally {
      setWizardBusy(false);
    }
  };

  const handleCheckEligibility = async (
    member: MemberCard,
    benefit: MemberBenefit,
    skuId: string,
  ) => {
    const targetId = currentIdRef.current;
    if (!targetId) return;
    const epoch = requestIdRef.current;
    const key = `${member.id}:${benefit.key}`;
    const attempt = (eligibilityAttemptRef.current[key] ?? 0) + 1;
    eligibilityAttemptRef.current[key] = attempt;
    setEligibilityResult((prev) => ({
      ...prev,
      [key]: { checking: true, message: '正在核对官方资格…' },
    }));
    try {
      const res = await checkMemberOfferEligibility({
        loginId: targetId,
        memberId: member.id,
        benefitKey: benefit.key,
        skuId,
      });
      if (
        epoch !== requestIdRef.current
        || currentIdRef.current !== targetId
        || eligibilityAttemptRef.current[key] !== attempt
      ) {
        return;
      }
      setEligibilityResult((prev) => ({
        ...prev,
        [key]: {
          checking: false,
          eligible: res.eligibility.eligible,
          message: res.eligibility.message,
          url: res.url || benefit.selection?.url || benefit.url,
        },
      }));
    } catch (error) {
      if (
        epoch !== requestIdRef.current
        || currentIdRef.current !== targetId
        || eligibilityAttemptRef.current[key] !== attempt
      ) {
        return;
      }
      setEligibilityResult((prev) => ({
        ...prev,
        [key]: {
          checking: false,
          eligible: false,
          message: error instanceof Error ? error.message : '资格核对失败。',
        },
      }));
    }
  };

  const railItems = useMemo(
    () =>
      accounts.map((a) => ({
        id: a.id,
        name: a.name || a.phone_masked,
        phoneMasked: a.phone_masked,
        status: a.status,
        badgeCount: availableCounts[a.id] || 0,
        badgeTone: 'success' as const,
      })),
    [accounts, availableCounts],
  );

  const needsRelogin = ['MEMBER_SESSION_EXPIRED', 'MEMBER_LOGIN_REQUIRED'].includes(errorCode);
  const expectedCodeLen = wizard?.flow === 'suixin' && !verificationSms ? 4 : 6;
  const previewPrice = prepared?.purchase_preview
    ? formatPrice(prepared.purchase_preview.price_cents)
    : '';
  const previewAgreementName =
    prepared?.purchase_preview?.agreement_name || prepared?.agreement_name || '领取说明与协议';
  const previewAgreementBody =
    prepared?.purchase_preview?.agreement || prepared?.agreement || '';

  return (
    <WorkspaceShell title="会员领取" parentTitle="我的权益">
      <Flex vertical gap={16}>
        <Flex align="center" justify="space-between" wrap gap={12}>
          <div>
            <Title level={4} style={{ margin: 0 }}>
              会员权益领取
            </Title>
            <Text type="secondary">
              查询并领取全网随心系、星巴克礼包、校园福袋与五折购会员权益。
            </Text>
          </div>
          <Button
            icon={<ReloadOutlined />}
            loading={loading}
            disabled={!currentId}
            onClick={() => currentId && void selectAccount(currentId)}
          >
            刷新会员权益
          </Button>
        </Flex>

        {message && (
          <Alert
            type={errorCode ? 'error' : 'info'}
            showIcon
            title={message}
            action={
              needsRelogin && currentId ? (
                <Button
                  size="small"
                  type="primary"
                  onClick={() => openAccountManager({ loginId: currentId })}
                >
                  恢复登录
                </Button>
              ) : undefined
            }
          />
        )}

        <div className="ws-account-layout">
          <AccountRail
            items={railItems}
            selectedId={currentId}
            onSelect={(id) => void selectAccount(id)}
            emptyText="请先通过账号管理登录"
          />

          <Flex vertical gap={14} style={{ minWidth: 0 }}>
            {loading && !data ? (
              <Card size="small">
                <Flex justify="center" style={{ padding: 36 }}>
                  <Spin />
                </Flex>
              </Card>
            ) : !data || (data.products.length === 0 && data.members.length === 0) ? (
              <Card size="small">
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description="暂无会员权益记录，请选择有效账号或点击刷新。"
                />
              </Card>
            ) : (
              <>
                {data.products.length > 0 && (
                  <Card size="small" title="全网随心系权益">
                    <Row gutter={[12, 12]}>
                      {data.products.map((product: MemberProduct) => {
                        const options = product.options ?? [];
                        const claimable = options.filter((o) => o.can_claim);
                        const claimed = options.filter((o) => o.claimed);
                        const isClaimed = product.claim_status === 'claimed';
                        return (
                          <Col key={product.key} xs={24} md={12}>
                            <Card
                              size="small"
                              title={product.name}
                              extra={
                                <Tag
                                  color={
                                    isClaimed
                                      ? 'success'
                                      : product.can_claim || product.verification
                                        ? 'processing'
                                        : 'default'
                                  }
                                  variant="filled"
                                >
                                  {product.claim_label
                                    || (isClaimed
                                      ? '已领取'
                                      : product.can_claim
                                        ? '可领取'
                                        : '状态待核实')}
                                </Tag>
                              }
                            >
                              <Flex vertical gap={8}>
                                {product.detail && product.detail !== product.name && (
                                  <Text type="secondary" style={{ fontSize: 12 }}>
                                    {product.detail}
                                  </Text>
                                )}
                                {isClaimed ? (
                                  <Flex gap={6} wrap>
                                    {(claimed.length ? claimed : [{ id: '0', name: '已领取权益' }]).map(
                                      (item, idx) => (
                                        <Tag key={idx} color="success" variant="filled">
                                          {item.name}
                                        </Tag>
                                      ),
                                    )}
                                  </Flex>
                                ) : product.can_claim || product.verification ? (
                                  <Button
                                    size="small"
                                    type="primary"
                                    icon={<GiftOutlined />}
                                    onClick={() =>
                                      openWizard({
                                        flow: 'suixin',
                                        title: product.name,
                                        loginId: currentId,
                                        productKey: product.key,
                                        offers: claimable,
                                        selectedOfferId: claimable[0]?.id ?? '',
                                        pendingVerification: product.verification,
                                      })
                                    }
                                  >
                                    {product.verification ? '继续验证领取' : '选择并领取'}
                                  </Button>
                                ) : options.length > 0 ? (
                                  <Flex gap={6} wrap>
                                    {options.map((opt, idx) => (
                                      <Tag
                                        key={idx}
                                        color={
                                          opt.claimed
                                            ? 'success'
                                            : opt.available
                                              ? 'processing'
                                              : 'default'
                                        }
                                        variant="filled"
                                      >
                                        {opt.name}
                                      </Tag>
                                    ))}
                                  </Flex>
                                ) : null}
                                {product.message && (
                                  <Text type="secondary" style={{ fontSize: 12 }}>
                                    {product.message}
                                  </Text>
                                )}
                              </Flex>
                            </Card>
                          </Col>
                        );
                      })}
                    </Row>
                  </Card>
                )}

                <Row gutter={[12, 12]}>
                  {data.members.map((member) => {
                    const benefits = [...member.benefits].sort(
                      (a, b) => Number(a.kind === '五折购') - Number(b.kind === '五折购'),
                    );
                    return (
                      <Col key={member.id} xs={24} lg={12}>
                        <Card
                          size="small"
                          title={member.name}
                          extra={
                            safeHttpsUrl(member.url) ? (
                              <Button
                                size="small"
                                type="link"
                                icon={<ExportOutlined />}
                                href={safeHttpsUrl(member.url)}
                                target="_blank"
                                rel="noopener noreferrer"
                              >
                                官方详情
                              </Button>
                            ) : undefined
                          }
                        >
                          <Flex vertical gap={10}>
                            {benefits.length === 0 ? (
                              <Text type="secondary">暂无可展示权益项，可点击上方查看官方详情。</Text>
                            ) : (
                              benefits.map((benefit) => {
                                const isDiscount = benefit.kind === '五折购';
                                const isCampus = benefit.claim_flow === 'campus';
                                const isGift = benefit.kind === '礼包';
                                const checkKey = `${member.id}:${benefit.key}`;
                                const elig = eligibilityResult[checkKey];
                                const offers = benefit.selection?.offers?.length
                                  ? benefit.selection.offers
                                  : benefit.offers ?? [];
                                const checkableOffers = benefit.selection?.can_check
                                  ? offers.filter((o) => o.id)
                                  : [];
                                const selectedSku =
                                  eligibilitySelection[checkKey]
                                  ?? (checkableOffers.length === 1 ? checkableOffers[0]?.id ?? '' : '');

                                return (
                                  <div
                                    key={benefit.key}
                                    style={{
                                      padding: 10,
                                      borderRadius: 6,
                                      border: '1px solid var(--ws-line)',
                                      background: 'var(--theme-raised)',
                                    }}
                                  >
                                    <Flex align="center" justify="space-between" gap={8} wrap>
                                      <Text strong>{benefit.name}</Text>
                                      {benefit.claimed ? (
                                        <Tag color="success" variant="filled">
                                          已领取
                                        </Tag>
                                      ) : (
                                        <Tag variant="filled">
                                          {isGift
                                            ? benefit.status_label || '状态待查'
                                            : benefit.claim_pending
                                              ? isDiscount
                                                ? '订购状态待核对'
                                                : '领取状态待核对'
                                              : benefit.remaining === null || benefit.remaining === undefined
                                                ? '剩余次数待核对'
                                                : `本月剩余 ${benefit.remaining} 次`}
                                        </Tag>
                                      )}
                                    </Flex>

                                    {benefit.claimed && benefit.claimed_products && (
                                      <Flex gap={6} wrap style={{ marginTop: 6 }}>
                                        {benefit.claimed_products.map((p, idx) => (
                                          <Tag key={idx} color="success" variant="filled">
                                            {p}
                                          </Tag>
                                        ))}
                                      </Flex>
                                    )}

                                    {!benefit.claimed && (
                                      <Flex vertical gap={8} style={{ marginTop: 8 }}>
                                        {benefit.local_order_notice && (
                                          <Text type="warning" style={{ fontSize: 12 }}>
                                            {benefit.local_order_notice}
                                          </Text>
                                        )}
                                        {isGift && benefit.can_claim && (
                                          <div>
                                            <Button
                                              size="small"
                                              type="primary"
                                              onClick={() =>
                                                openWizard({
                                                  flow: 'starbucks',
                                                  title: `${member.name} · ${benefit.name}`,
                                                  loginId: currentId,
                                                  memberId: member.id,
                                                  benefitKey: benefit.key,
                                                  offers: [],
                                                  selectedOfferId: '',
                                                })
                                              }
                                            >
                                              短信验证领取
                                            </Button>
                                          </div>
                                        )}
                                        {!benefit.claim_pending
                                          && !benefit.local_order_notice
                                          && Boolean(benefit.remaining)
                                          && (isDiscount || isCampus) && (
                                            <div>
                                              <Button
                                                size="small"
                                                type="primary"
                                                disabled={offers.length === 0}
                                                onClick={() =>
                                                  openWizard({
                                                    flow: isDiscount ? 'discount' : 'campus',
                                                    title: `${member.name} · ${benefit.name}`,
                                                    loginId: currentId,
                                                    memberId: member.id,
                                                    benefitKey: benefit.key,
                                                    offers,
                                                    selectedOfferId:
                                                      offers.find((o) =>
                                                        isDiscount ? Boolean(o.id) : Boolean(o.can_claim),
                                                      )?.id ?? '',
                                                  })
                                                }
                                              >
                                                {isDiscount ? '选择五折购商品' : '选择福袋商品'}
                                              </Button>
                                            </div>
                                          )}

                                        {!isGift && !isDiscount && !isCampus && checkableOffers.length > 0 && (
                                          <Space wrap>
                                            <Select
                                              size="small"
                                              style={{ width: 210 }}
                                              placeholder={`选择商品（${offers.length} 项）`}
                                              value={selectedSku || undefined}
                                              options={checkableOffers.map((o) => ({
                                                value: o.id,
                                                label: [o.name, formatPrice(o.price_cents)]
                                                  .filter(Boolean)
                                                  .join(' · '),
                                              }))}
                                              onChange={(val) => {
                                                eligibilityAttemptRef.current[checkKey] =
                                                  (eligibilityAttemptRef.current[checkKey] ?? 0) + 1;
                                                setEligibilitySelection((prev) => ({
                                                  ...prev,
                                                  [checkKey]: val,
                                                }));
                                                setEligibilityResult((prev) => {
                                                  if (!(checkKey in prev)) return prev;
                                                  const next = { ...prev };
                                                  delete next[checkKey];
                                                  return next;
                                                });
                                              }}
                                            />
                                            <Button
                                              size="small"
                                              loading={elig?.checking}
                                              disabled={!selectedSku}
                                              onClick={() =>
                                                void handleCheckEligibility(member, benefit, selectedSku)
                                              }
                                            >
                                              核对领取资格
                                            </Button>
                                            {elig && safeHttpsUrl(elig.url) && (
                                              <Button
                                                size="small"
                                                type="link"
                                                href={safeHttpsUrl(elig.url)}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                              >
                                                {elig.eligible ? '到官方确认' : '官方详情'}
                                              </Button>
                                            )}
                                          </Space>
                                        )}

                                        {elig?.message && (
                                          <Text
                                            type={elig.eligible ? 'success' : 'danger'}
                                            style={{ fontSize: 12 }}
                                          >
                                            {elig.message}
                                          </Text>
                                        )}
                                        {(benefit.status_message || benefit.claim_hint || benefit.selection_error) && (
                                          <Text type="secondary" style={{ fontSize: 12 }}>
                                            {benefit.status_message || benefit.claim_hint || benefit.selection_error}
                                          </Text>
                                        )}
                                      </Flex>
                                    )}
                                  </div>
                                );
                              })
                            )}
                          </Flex>
                        </Card>
                      </Col>
                    );
                  })}
                </Row>
              </>
            )}
          </Flex>
        </div>
      </Flex>

      <Drawer
        open={wizard !== null}
        title={wizard?.title || '会员权益领取'}
        size={520}
        onClose={() => {
          if (!wizardBusy) setWizard(null);
        }}
        destroyOnHidden
      >
        {wizard && (
          <Flex vertical gap={16}>
            <Steps
              size="small"
              current={wizardStep}
              items={[
                { title: '选择与核对' },
                { title: '验证并提交' },
                { title: '核对结果' },
              ]}
            />

            {wizardStep === 0 && (
              <Flex vertical gap={12}>
                <div>
                  <Text strong style={{ display: 'block', marginBottom: 6 }}>
                    选择要领取的商品
                  </Text>
                  <Select
                    style={{ width: '100%' }}
                    disabled={wizardBusy}
                    value={wizard.selectedOfferId || undefined}
                    placeholder="请选择商品"
                    options={wizard.offers.map((o) => ({
                      value: o.id,
                      label:
                        wizard.flow === 'discount'
                          ? [o.name, formatPrice(o.price_cents)].filter(Boolean).join(' · ')
                          : `${o.name}${o.can_claim === false ? ' · 暂不可领取' : ''}`,
                      disabled: wizard.flow === 'discount' ? !o.id : o.can_claim === false,
                    }))}
                    onChange={(value) =>
                      setWizard((prev) => (prev ? { ...prev, selectedOfferId: value } : null))
                    }
                  />
                </div>
                <Button
                  type="primary"
                  loading={wizardBusy}
                  disabled={!wizard.selectedOfferId}
                  onClick={() => void handleWizardPrepare()}
                >
                  下一步：核对资格与协议
                </Button>
              </Flex>
            )}

            {wizardStep === 1 && (
              <Flex vertical gap={12}>
                {previewPrice && (
                  <Alert
                    type="info"
                    showIcon
                    title={`官方商品价 ${previewPrice}，实际应付以官方结算为准。`}
                  />
                )}
                {prepared?.binding && <Alert type="info" showIcon title={prepared.binding} />}
                {previewAgreementBody && (
                  <Collapse
                    size="small"
                    items={[
                      {
                        key: 'agreement',
                        label: previewAgreementName,
                        children: (
                          <Paragraph style={{ marginBottom: 0, fontSize: 12 }}>
                            {previewAgreementBody}
                          </Paragraph>
                        ),
                      },
                    ]}
                  />
                )}

                {externalVerify ? (
                  <Space wrap>
                    {safeHttpsUrl(externalVerify.url) && (
                      <Button
                        icon={<ExportOutlined />}
                        href={safeHttpsUrl(externalVerify.url)}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {externalVerify.url.includes('#/voiceCaptcha?')
                          ? '打开官方语音验证'
                          : '打开官方验证'}
                      </Button>
                    )}
                    {externalVerify.resumable && (
                      <Button
                        type="primary"
                        loading={wizardBusy}
                        onClick={() => void handleWizardSubmit(true)}
                      >
                        已完成验证，继续提交
                      </Button>
                    )}
                  </Space>
                ) : (
                  <>
                    <div>
                      <Text style={{ display: 'block', marginBottom: 4 }}>
                        {verificationSms
                          ? '随心系二次验证（6 位短信验证码）'
                          : `短信验证码（${expectedCodeLen} 位）`}
                      </Text>
                      <Space.Compact style={{ width: '100%' }}>
                        <Input
                          inputMode="numeric"
                          maxLength={expectedCodeLen}
                          placeholder={`${expectedCodeLen} 位验证码`}
                          disabled={
                            wizardBusy
                            || (verificationSms ? !verificationSmsSent : !operationId)
                          }
                          value={smsCode}
                          onChange={(event) =>
                            setSmsCode(
                              event.target.value.replace(/\D/g, '').slice(0, expectedCodeLen),
                            )
                          }
                        />
                        <Button loading={wizardBusy} onClick={() => void handleWizardSms()}>
                          {verificationSms
                            ? '获取 6 位验证短信'
                            : previewPrice
                              ? `确认 ${previewPrice} 获取验证码`
                              : operationId
                                ? '重新获取验证码'
                                : '同意并获取验证码'}
                        </Button>
                      </Space.Compact>
                    </div>
                    <Button
                      type="primary"
                      loading={wizardBusy}
                      disabled={
                        wizardBusy
                        || (verificationSms ? !verificationSmsSent : !operationId)
                        || smsCode.trim().length !== expectedCodeLen
                      }
                      onClick={() => void handleWizardSubmit(false)}
                    >
                      {verificationSms
                        ? '验证并领取'
                        : wizard.flow === 'discount'
                          ? '确认订购'
                          : '确认领取'}
                    </Button>
                  </>
                )}
              </Flex>
            )}

            {wizardStep === 2 && (
              <Button type="primary" onClick={() => setWizard(null)}>
                完成并关闭
              </Button>
            )}

            {wizardStatus && (
              <Alert type={wizardStatus.type} showIcon title={wizardStatus.text} />
            )}
          </Flex>
        )}
      </Drawer>
    </WorkspaceShell>
  );
}
