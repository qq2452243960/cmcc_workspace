import {
  CheckOutlined,
  ExportOutlined,
  GiftOutlined,
  ReloadOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import {
  Alert,
  Button,
  Card,
  Collapse,
  Drawer,
  Empty,
  Flex,
  Input,
  Skeleton,
  Space,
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
import { MemberCardSection, formatOfferPrice } from './MemberCardSection';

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
  const [wizardQuery, setWizardQuery] = useState('');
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
    const sameAccount = id === currentIdRef.current;
    const version = ++requestIdRef.current;
    currentIdRef.current = id;
    eligibilityAttemptRef.current = {};
    setCurrentId(id);
    if (!sameAccount) setData(null);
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
      setData(null);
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
      setErrorCode('ERROR');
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
    setWizardQuery('');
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

  const handleSelectEligibilitySku = (checkKey: string, val: string) => {
    eligibilityAttemptRef.current[checkKey] = (eligibilityAttemptRef.current[checkKey] ?? 0) + 1;
    setEligibilitySelection((prev) => ({ ...prev, [checkKey]: val }));
    setEligibilityResult((prev) => {
      if (!(checkKey in prev)) return prev;
      const next = { ...prev };
      delete next[checkKey];
      return next;
    });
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

  const selectedAccount = accounts.find((a) => a.id === currentId);
  const needsRelogin = ['MEMBER_SESSION_EXPIRED', 'MEMBER_LOGIN_REQUIRED'].includes(errorCode);
  const showBannerAlert = Boolean(errorCode || data?.product_note);
  const expectedCodeLen = wizard?.flow === 'suixin' && !verificationSms ? 4 : 6;
  const previewPrice = prepared?.purchase_preview
    ? formatPrice(prepared.purchase_preview.price_cents)
    : '';
  const previewAgreementName =
    prepared?.purchase_preview?.agreement_name || prepared?.agreement_name || '领取说明与协议';
  const previewAgreementBody =
    prepared?.purchase_preview?.agreement || prepared?.agreement || '';

  const filteredWizardOffers = useMemo(() => {
    if (!wizard) return [];
    const needle = wizardQuery.trim().toLocaleLowerCase();
    if (!needle) return wizard.offers;
    return wizard.offers.filter((o) => o.name.toLocaleLowerCase().includes(needle));
  }, [wizard, wizardQuery]);

  const selectedWizardOffer = useMemo(
    () => wizard?.offers.find((o) => o.id === wizard.selectedOfferId),
    [wizard],
  );

  return (
    <WorkspaceShell title="会员领取" parentTitle="我的权益">
      <Flex vertical gap={16}>
        <Flex align="center" justify="space-between" wrap gap={12}>
          <div>
            <Title level={4} style={{ margin: 0 }}>
              会员权益领取
            </Title>
            <Text type="secondary">
              {selectedAccount
                ? `${selectedAccount.name || selectedAccount.phone_masked} · ${selectedAccount.phone_masked}${message && !errorCode ? ` · ${message}` : ''}`
                : '查询并领取全网随心系、星巴克礼包、校园福袋与五折购会员权益。'}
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

        {showBannerAlert && (
          <Alert
            type={errorCode ? 'error' : 'warning'}
            showIcon
            title={errorCode ? message : `全网随心系查询失败：${data?.product_note}`}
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
              <Card size="small" aria-label="正在查询该账号的会员权益">
                <Flex vertical gap={14}>
                  <Skeleton active title={{ width: '32%' }} paragraph={{ rows: 2 }} />
                  <Skeleton active title={{ width: '44%' }} paragraph={{ rows: 2 }} />
                </Flex>
              </Card>
            ) : !data && errorCode ? (
              <Card size="small">
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={
                    needsRelogin
                      ? '该账号会员会话已失效，请点击上方「恢复登录」。'
                      : '本次会员权益查询未完成，请稍后点击重试。'
                  }
                >
                  {!needsRelogin && currentId && (
                    <Button
                      size="small"
                      icon={<ReloadOutlined />}
                      onClick={() => void selectAccount(currentId)}
                    >
                      重新查询
                    </Button>
                  )}
                </Empty>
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
                    <div className="ws-member-products-grid">
                      {data.products.map((product: MemberProduct) => {
                        const options = product.options ?? [];
                        const claimable = options.filter((o) => o.can_claim);
                        const claimed = options.filter((o) => o.claimed);
                        const isClaimed = product.claim_status === 'claimed';
                        return (
                          <Card
                            key={product.key}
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
                                style={{ marginInlineEnd: 0 }}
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
                                <div>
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
                                </div>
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
                        );
                      })}
                    </div>
                  </Card>
                )}

                {data.members.length > 0 && (
                  <div className="ws-member-grid">
                    {data.members.map((member) => (
                      <MemberCardSection
                        key={member.id}
                        member={member}
                        currentId={currentId}
                        eligibilitySelection={eligibilitySelection}
                        eligibilityResult={eligibilityResult}
                        safeHttpsUrl={safeHttpsUrl}
                        onSelectEligibilitySku={handleSelectEligibilitySku}
                        onCheckEligibility={(m, b, sku) => void handleCheckEligibility(m, b, sku)}
                        onOpenWizard={openWizard}
                      />
                    ))}
                  </div>
                )}
              </>
            )}
          </Flex>
        </div>
      </Flex>

      <Drawer
        open={wizard !== null}
        title={wizard?.title || '会员权益领取'}
        size={560}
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
                <Flex align="center" justify="space-between" wrap gap={8}>
                  <Text strong>
                    选择要领取的商品（{wizard.offers.length} 款）
                  </Text>
                  {selectedWizardOffer && (
                    <Tag color="blue" variant="filled" style={{ marginInlineEnd: 0 }}>
                      已选：{selectedWizardOffer.name}
                    </Tag>
                  )}
                </Flex>

                {wizard.offers.length > 6 && (
                  <Input
                    size="small"
                    allowClear
                    aria-label="在弹窗中搜索商品"
                    prefix={<SearchOutlined />}
                    placeholder="搜索商品名称…"
                    disabled={wizardBusy}
                    value={wizardQuery}
                    onChange={(event) => setWizardQuery(event.target.value)}
                  />
                )}

                {filteredWizardOffers.length === 0 ? (
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有匹配的商品。" />
                ) : (
                  <div className="ws-member-choice-grid ws-scroll-area" role="radiogroup" aria-label="可选商品">
                    {filteredWizardOffers.map((offer) => {
                      const disabled =
                        wizardBusy || (wizard.flow === 'discount' ? !offer.id : offer.can_claim === false);
                      const checked = wizard.selectedOfferId === offer.id;
                      const priceText =
                        wizard.flow === 'discount'
                          ? formatOfferPrice(offer.price_cents)
                          : offer.price_cents === 0
                            ? '免费'
                            : formatOfferPrice(offer.price_cents);
                      return (
                        <label
                          key={offer.id || offer.name}
                          className="ws-member-choice"
                          data-disabled={disabled ? 'true' : undefined}
                        >
                          <input
                            type="radio"
                            name="member-wizard-offer"
                            className="ws-visually-hidden"
                            value={offer.id}
                            checked={checked}
                            disabled={disabled}
                            onChange={() =>
                              setWizard((prev) => (prev ? { ...prev, selectedOfferId: offer.id } : null))
                            }
                          />
                          <span className="ws-member-choice-top">
                            <span className="ws-member-choice-name">{offer.name}</span>
                            {checked && (
                              <span className="ws-member-choice-check" aria-hidden="true">
                                <CheckOutlined />
                              </span>
                            )}
                          </span>
                          {(priceText || offer.can_claim === false) && (
                            <span className="ws-member-choice-meta tabular-nums">
                              {offer.can_claim === false ? (
                                <Text type="secondary" style={{ fontSize: 11.5 }}>
                                  暂不可领取
                                </Text>
                              ) : (
                                <span
                                  className="ws-member-offer-price"
                                  data-free={offer.price_cents === 0 ? 'true' : undefined}
                                >
                                  {priceText}
                                </span>
                              )}
                            </span>
                          )}
                        </label>
                      );
                    })}
                  </div>
                )}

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
                {selectedWizardOffer && (
                  <div className="ws-coupon-detail-box">
                    <Flex align="center" justify="space-between" gap={8} wrap>
                      <Text strong>{selectedWizardOffer.name}</Text>
                      {formatOfferPrice(selectedWizardOffer.price_cents) && (
                        <Tag
                          color={selectedWizardOffer.price_cents === 0 ? 'success' : 'blue'}
                          variant="filled"
                          className="tabular-nums"
                          style={{ marginInlineEnd: 0 }}
                        >
                          {formatOfferPrice(selectedWizardOffer.price_cents)}
                        </Tag>
                      )}
                    </Flex>
                  </div>
                )}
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
