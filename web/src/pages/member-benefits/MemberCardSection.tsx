import {
  CrownOutlined,
  ExportOutlined,
  GiftOutlined,
  SearchOutlined,
  ShoppingOutlined,
} from '@ant-design/icons';
import { Button, Flex, Input, Segmented, Select, Space, Tag, Typography } from 'antd';
import { useMemo, useState } from 'react';
import type {
  MemberBenefit,
  MemberCard,
  MemberClaimFlow,
  MemberOffer,
} from '../../api/memberBenefits';

const { Text } = Typography;

const OFFER_CHUNK_SIZE = 12;

export function formatOfferPrice(cents?: number | null, freeLabel = '免费'): string {
  if (cents === null || cents === undefined) return '';
  if (cents === 0) return freeLabel;
  return `¥${(cents / 100).toFixed(2)}`;
}

export function formatPriceRange(offers: MemberOffer[]): string {
  const prices = offers
    .map((o) => o.price_cents)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  if (prices.length === 0) return '';
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  if (max === 0) return '0 元免费领';
  if (min === max) return `¥${(min / 100).toFixed(2)}`;
  return `¥${(min / 100).toFixed(2)} – ¥${(max / 100).toFixed(2)}`;
}

function getBenefitOffers(benefit: MemberBenefit): MemberOffer[] {
  return benefit.selection?.offers?.length ? benefit.selection.offers : benefit.offers ?? [];
}

function isInteractiveCatalogBenefit(benefit: MemberBenefit): boolean {
  const isDiscount = benefit.kind === '五折购';
  const isCampus = benefit.claim_flow === 'campus';
  return Boolean(
    (isDiscount || isCampus)
      && !benefit.claimed
      && !benefit.claim_pending
      && !benefit.local_order_notice
      && Boolean(benefit.remaining)
      && getBenefitOffers(benefit).length > 0,
  );
}

export interface MemberCardSectionProps {
  member: MemberCard;
  currentId: string;
  eligibilitySelection: Record<string, string>;
  eligibilityResult: Record<
    string,
    { checking?: boolean; eligible?: boolean; message?: string; url?: string }
  >;
  safeHttpsUrl: (url?: string) => string | undefined;
  onSelectEligibilitySku: (checkKey: string, skuId: string) => void;
  onCheckEligibility: (member: MemberCard, benefit: MemberBenefit, skuId: string) => void;
  onOpenWizard: (target: {
    flow: MemberClaimFlow;
    title: string;
    loginId: string;
    memberId?: string;
    benefitKey?: string;
    offers: MemberOffer[];
    selectedOfferId: string;
  }) => void;
}

export function MemberCardSection({
  member,
  currentId,
  eligibilitySelection,
  eligibilityResult,
  safeHttpsUrl,
  onSelectEligibilitySku,
  onCheckEligibility,
  onOpenWizard,
}: MemberCardSectionProps) {
  const benefits = useMemo(
    () =>
      [...member.benefits].sort(
        (a, b) => Number(a.kind === '五折购') - Number(b.kind === '五折购'),
      ),
    [member.benefits],
  );

  const catalogBenefits = useMemo(
    () => benefits.filter(isInteractiveCatalogBenefit),
    [benefits],
  );

  const [activeCatalogKey, setActiveCatalogKey] = useState('');
  const [offerQuery, setOfferQuery] = useState('');
  const [priceSort, setPriceSort] = useState<'default' | 'price_asc'>('default');

  const resolvedCatalogBenefit = useMemo(() => {
    if (catalogBenefits.length === 0) return null;
    return (
      catalogBenefits.find((b) => b.key === activeCatalogKey) ?? catalogBenefits[0] ?? null
    );
  }, [catalogBenefits, activeCatalogKey]);

  const activeCatalogIsDiscount = resolvedCatalogBenefit?.kind === '五折购';
  const activeCatalogOffers = useMemo(
    () => (resolvedCatalogBenefit ? getBenefitOffers(resolvedCatalogBenefit) : []),
    [resolvedCatalogBenefit],
  );

  const hasVariedPrices = useMemo(() => {
    const prices = new Set(
      activeCatalogOffers
        .map((o) => o.price_cents)
        .filter((v): v is number => typeof v === 'number' && v > 0),
    );
    return prices.size > 1;
  }, [activeCatalogOffers]);

  const filteredCatalogOffers = useMemo(() => {
    const needle = offerQuery.trim().toLocaleLowerCase();
    const list = needle
      ? activeCatalogOffers.filter((o) => o.name.toLocaleLowerCase().includes(needle))
      : activeCatalogOffers;
    if (priceSort === 'price_asc' && hasVariedPrices) {
      return [...list].sort(
        (a, b) => (a.price_cents ?? Number.MAX_SAFE_INTEGER) - (b.price_cents ?? Number.MAX_SAFE_INTEGER),
      );
    }
    return list;
  }, [activeCatalogOffers, offerQuery, priceSort, hasVariedPrices]);

  const offerChunks = useMemo(() => {
    const chunks: MemberOffer[][] = [];
    for (let i = 0; i < filteredCatalogOffers.length; i += OFFER_CHUNK_SIZE) {
      chunks.push(filteredCatalogOffers.slice(i, i + OFFER_CHUNK_SIZE));
    }
    return chunks;
  }, [filteredCatalogOffers]);

  const claimableCount = benefits.filter(
    (b) =>
      !b.claimed
      && (Boolean(b.can_claim)
        || (Boolean(b.remaining) && !b.claim_pending && !b.local_order_notice)),
  ).length;
  const claimedCount = benefits.filter((b) => b.claimed).length;
  const memberHref = safeHttpsUrl(member.url);

  const launchBenefitWizard = (benefit: MemberBenefit, preferredOfferId?: string) => {
    const isDiscount = benefit.kind === '五折购';
    const offers = getBenefitOffers(benefit);
    const defaultId =
      preferredOfferId
      ?? offers.find((o) => (isDiscount ? Boolean(o.id) : o.can_claim !== false))?.id
      ?? '';
    onOpenWizard({
      flow: isDiscount ? 'discount' : 'campus',
      title: `${member.name} · ${benefit.name}`,
      loginId: currentId,
      memberId: member.id,
      benefitKey: benefit.key,
      offers,
      selectedOfferId: defaultId,
    });
  };

  return (
    <section
      className={`ws-member-card${catalogBenefits.length > 0 ? ' ws-member-card-wide' : ''}`}
      aria-label={member.name}
    >
      <header className="ws-member-card-head">
        <div className="ws-member-card-title-row">
          <span className="ws-member-crown" aria-hidden="true">
            <CrownOutlined />
          </span>
          <div className="ws-member-title-group">
            <h3 className="ws-member-card-title">{member.name}</h3>
            <div className="ws-member-card-pills">
              <Tag variant="filled" className="tabular-nums" style={{ marginInlineEnd: 0 }}>
                {benefits.length} 项权益
              </Tag>
              {claimableCount > 0 && (
                <Tag color="blue" variant="filled" className="tabular-nums" style={{ marginInlineEnd: 0 }}>
                  {claimableCount} 项可领取
                </Tag>
              )}
              {claimedCount > 0 && claimableCount === 0 && (
                <Tag color="success" variant="filled" style={{ marginInlineEnd: 0 }}>
                  本月已领完
                </Tag>
              )}
            </div>
          </div>
        </div>

        {memberHref && (
          <Button
            size="small"
            type="link"
            icon={<ExportOutlined />}
            href={memberHref}
            target="_blank"
            rel="noopener noreferrer"
          >
            官方详情
          </Button>
        )}
      </header>

      <div className="ws-member-card-body">
        {benefits.length === 0 ? (
          <Text type="secondary">暂无可展示权益项，可点击上方查看官方详情。</Text>
        ) : (
          <div className="ws-member-benefits-grid">
            {benefits.map((benefit) => {
              const isDiscount = benefit.kind === '五折购';
              const isCampus = benefit.claim_flow === 'campus';
              const isGift = benefit.kind === '礼包';
              const checkKey = `${member.id}:${benefit.key}`;
              const elig = eligibilityResult[checkKey];
              const offers = getBenefitOffers(benefit);
              const checkableOffers = benefit.selection?.can_check
                ? offers.filter((o) => o.id)
                : [];
              const selectedSku =
                eligibilitySelection[checkKey]
                ?? (checkableOffers.length === 1 ? checkableOffers[0]?.id ?? '' : '');
              const priceRange = offers.length > 0 ? formatPriceRange(offers) : '';
              const canOpenCatalog = isInteractiveCatalogBenefit(benefit);
              const isActiveCatalog = resolvedCatalogBenefit?.key === benefit.key;
              const tone = benefit.claimed
                ? 'claimed'
                : isDiscount
                  ? 'discount'
                  : isCampus || isGift
                    ? 'free'
                    : 'default';

              return (
                <article
                  key={benefit.key}
                  className="ws-member-benefit-box"
                  data-tone={tone}
                  data-active-catalog={canOpenCatalog && isActiveCatalog ? 'true' : undefined}
                >
                  <div className="ws-member-benefit-head">
                    <div className="ws-member-benefit-title-wrap">
                      <span className="ws-member-benefit-icon" data-tone={tone} aria-hidden="true">
                        {isDiscount ? <ShoppingOutlined /> : <GiftOutlined />}
                      </span>
                      <div style={{ minWidth: 0 }}>
                        <div className="ws-member-benefit-title-line">
                          <Text strong>{benefit.name}</Text>
                          {benefit.kind && benefit.kind !== benefit.name && (
                            <Tag
                              color={isDiscount ? 'warning' : isCampus ? 'success' : 'default'}
                              variant="filled"
                              style={{ marginInlineEnd: 0 }}
                            >
                              {benefit.kind}
                            </Tag>
                          )}
                        </div>
                        {offers.length > 0 && !benefit.claimed && (
                          <Text type="secondary" style={{ fontSize: 12 }} className="tabular-nums">
                            {offers.length} 款可选{priceRange ? ` · ${priceRange}` : ''}
                          </Text>
                        )}
                      </div>
                    </div>

                    {benefit.claimed ? (
                      <Tag color="success" variant="filled" style={{ marginInlineEnd: 0 }}>
                        已领取
                      </Tag>
                    ) : (
                      <Tag
                        color={benefit.remaining ? 'processing' : 'default'}
                        variant="filled"
                        className="tabular-nums"
                        style={{ marginInlineEnd: 0 }}
                      >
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
                  </div>

                  {benefit.claimed && benefit.claimed_products && (
                    <Flex gap={6} wrap>
                      {benefit.claimed_products.map((p, idx) => (
                        <Tag key={idx} color="success" variant="filled" style={{ marginInlineEnd: 0 }}>
                          {p}
                        </Tag>
                      ))}
                    </Flex>
                  )}

                  {!benefit.claimed && (
                    <Flex vertical gap={8}>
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
                              onOpenWizard({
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
                          <Flex align="center" justify="space-between" wrap gap={8}>
                            <Space size={8} wrap>
                              <Button
                                size="small"
                                type="primary"
                                disabled={offers.length === 0}
                                onClick={() => launchBenefitWizard(benefit)}
                              >
                                {isDiscount ? '选择五折购商品' : '选择福袋商品'}
                              </Button>
                              {canOpenCatalog && catalogBenefits.length > 1 && !isActiveCatalog && (
                                <Button
                                  size="small"
                                  onClick={() => {
                                    setActiveCatalogKey(benefit.key);
                                    setOfferQuery('');
                                    setPriceSort('default');
                                  }}
                                >
                                  在下方浏览列表
                                </Button>
                              )}
                            </Space>
                          </Flex>
                        )}

                      {!isGift && !isDiscount && !isCampus && checkableOffers.length > 0 && (
                        <Space wrap>
                          <Select
                            size="small"
                            style={{ width: 220 }}
                            placeholder={`选择商品（${offers.length} 项）`}
                            value={selectedSku || undefined}
                            options={checkableOffers.map((o) => ({
                              value: o.id,
                              label: [o.name, formatOfferPrice(o.price_cents, '¥0.00')]
                                .filter(Boolean)
                                .join(' · '),
                            }))}
                            onChange={(val) => onSelectEligibilitySku(checkKey, val)}
                          />
                          <Button
                            size="small"
                            loading={elig?.checking}
                            disabled={!selectedSku}
                            onClick={() => onCheckEligibility(member, benefit, selectedSku)}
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
                </article>
              );
            })}
          </div>
        )}

        {resolvedCatalogBenefit && (
          <div className="ws-member-catalog">
            <div className="ws-member-catalog-bar">
              <div className="ws-member-catalog-tabs" role="group" aria-label="切换可选商品列表">
                {catalogBenefits.map((benefit) => {
                  const active = benefit.key === resolvedCatalogBenefit.key;
                  const count = getBenefitOffers(benefit).length;
                  const isDiscount = benefit.kind === '五折购';
                  return (
                    <button
                      key={benefit.key}
                      type="button"
                      className="ws-coupon-filter-pill"
                      data-active={active ? 'true' : undefined}
                      aria-pressed={active}
                      onClick={() => {
                        setActiveCatalogKey(benefit.key);
                        setOfferQuery('');
                        setPriceSort('default');
                      }}
                    >
                      <span>
                        {benefit.name}
                        {isDiscount ? ' · 半价' : ' · 免费'}
                      </span>
                      <span className="ws-coupon-filter-count tabular-nums">{count}</span>
                    </button>
                  );
                })}
              </div>

              <div className="ws-member-catalog-tools">
                {hasVariedPrices && (
                  <Segmented
                    size="small"
                    aria-label="商品排序"
                    value={priceSort}
                    onChange={(v) => setPriceSort(v as 'default' | 'price_asc')}
                    options={[
                      { value: 'default', label: '默认' },
                      { value: 'price_asc', label: '低价优先' },
                    ]}
                  />
                )}
                <Input
                  size="small"
                  allowClear
                  aria-label="搜索可选权益商品"
                  prefix={<SearchOutlined />}
                  placeholder="搜索商品（如 QQ音乐、喜茶、美团）"
                  className="ws-member-offer-search"
                  value={offerQuery}
                  onChange={(event) => setOfferQuery(event.target.value)}
                />
                <Text type="secondary" style={{ fontSize: 12 }} className="tabular-nums ws-nowrap">
                  {offerQuery.trim()
                    ? `匹配 ${filteredCatalogOffers.length} / ${activeCatalogOffers.length} 款`
                    : `共 ${activeCatalogOffers.length} 款`}
                </Text>
              </div>
            </div>

            {filteredCatalogOffers.length === 0 ? (
              <div className="ws-member-catalog-empty">
                <Text type="secondary" style={{ fontSize: 12.5 }}>
                  没有匹配「{offerQuery.trim()}」的商品
                </Text>
                <Button size="small" onClick={() => setOfferQuery('')}>
                  清空搜索
                </Button>
              </div>
            ) : (
              <div className="ws-member-offer-stack">
                {offerChunks.map((chunk, chunkIdx) => (
                  <div
                    key={chunk[0]?.id ?? chunkIdx}
                    className={
                      chunkIdx > 0
                        ? 'ws-member-offer-grid ws-member-offer-chunk-deferred'
                        : 'ws-member-offer-grid'
                    }
                  >
                    {chunk.map((offer) => {
                      const disabled = activeCatalogIsDiscount
                        ? !offer.id
                        : offer.can_claim === false;
                      const priceText = formatOfferPrice(offer.price_cents);
                      const isFree = offer.price_cents === 0;
                      return (
                        <button
                          key={offer.id || offer.name}
                          type="button"
                          className="ws-member-offer-tile"
                          disabled={disabled}
                          onClick={() => launchBenefitWizard(resolvedCatalogBenefit, offer.id)}
                        >
                          <span className="ws-member-offer-name ws-clamp-2" title={offer.name}>
                            {offer.name}
                          </span>
                          <span className="ws-member-offer-foot">
                            {priceText && (
                              <span
                                className="ws-member-offer-price tabular-nums"
                                data-free={isFree ? 'true' : undefined}
                              >
                                {priceText}
                              </span>
                            )}
                            <span className="ws-member-offer-cta">
                              {disabled ? '暂不可领' : activeCatalogIsDiscount ? '选此项订购' : '选此项领取'}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
