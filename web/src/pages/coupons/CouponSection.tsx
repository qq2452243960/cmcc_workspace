import {
  ClockCircleOutlined,
  GiftOutlined,
  ThunderboltOutlined,
  WalletOutlined,
} from '@ant-design/icons';
import { Button, Card, Space, Tag, Tooltip } from 'antd';
import type { ReactNode } from 'react';
import type { CouponItem, PendingCouponOrder } from '../../api/coupons';
import { formatBeijingTime } from '../../core/format';
import { CATEGORIES, COUPON_STATES, USE_NAMES } from './couponConstants';

const BEIJING_DAY_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const COMPACT_CHUNK_SIZE = 12;

export type ExpiryTone = 'expired' | 'urgent' | 'warning' | 'normal' | 'none';
export type CouponCardTone = 'exchange' | 'worth' | 'locked' | 'expired' | 'flow' | 'default';

export interface CouponExpiryInfo {
  formatted: string;
  relativeLabel: string;
  tone: ExpiryTone;
  isExpired: boolean;
  isExpiringSoon: boolean;
}

export interface CouponViewModel {
  item: CouponItem;
  name: string;
  description: string;
  source: string;
  amount: string;
  unit: string;
  expiry: CouponExpiryInfo;
  usable: boolean;
  worth: boolean;
  isExchangeHighlight: boolean;
  worthLabel: string;
  pending?: PendingCouponOrder;
  lockedFee: boolean;
  useLabel: string;
  isActionable: boolean;
  statusLabel: string;
  statusColor: string;
  showStatusTag: boolean;
  tone: CouponCardTone;
  stubSubtitle: string;
}

export function cleanCouponText(value?: string | null): string {
  if (!value) return '';
  return value.replace(/\s+/g, ' ').trim();
}

export function cleanCouponMultiline(value?: string | null): string {
  if (!value) return '';
  return value
    .replace(/\r\n?/g, '\n')
    .replace(/[\t\f\v]+/g, ' ')
    .trim();
}

export function amountText(item: CouponItem): string {
  const raw = item.amount === undefined || item.amount === null ? '' : String(item.amount).trim();
  if (!raw) return '—';
  const unit = cleanCouponText(item.unit);
  return `${raw}${unit}`;
}

function beijingDayIndex(ms: number): number {
  const [y, m, d] = BEIJING_DAY_FORMATTER.format(new Date(ms)).split('-').map(Number);
  return Math.floor(Date.UTC(y!, (m! || 1) - 1, d! || 1) / 86_400_000);
}

export function formatCouponExpiry(expiresAt: string | undefined, nowMs: number): CouponExpiryInfo {
  if (!expiresAt) {
    return {
      formatted: '—',
      relativeLabel: '',
      tone: 'none',
      isExpired: false,
      isExpiringSoon: false,
    };
  }
  const expiresMs = Date.parse(expiresAt);
  const formatted = formatBeijingTime(expiresAt, 'dateTimeMinutes');
  if (!Number.isFinite(expiresMs)) {
    return {
      formatted,
      relativeLabel: '',
      tone: 'none',
      isExpired: false,
      isExpiringSoon: false,
    };
  }
  const remainingMs = expiresMs - nowMs;
  if (remainingMs <= 0) {
    return {
      formatted,
      relativeLabel: '已过期',
      tone: 'expired',
      isExpired: true,
      isExpiringSoon: false,
    };
  }
  const dayDiff = beijingDayIndex(expiresMs) - beijingDayIndex(nowMs);
  if (dayDiff <= 0) {
    return {
      formatted,
      relativeLabel: remainingMs < 3_600_000 ? '即将过期' : '今天到期',
      tone: 'urgent',
      isExpired: false,
      isExpiringSoon: true,
    };
  }
  if (dayDiff === 1) {
    return {
      formatted,
      relativeLabel: '明天到期',
      tone: 'urgent',
      isExpired: false,
      isExpiringSoon: true,
    };
  }
  if (dayDiff <= 3) {
    return {
      formatted,
      relativeLabel: `剩 ${dayDiff} 天`,
      tone: 'warning',
      isExpired: false,
      isExpiringSoon: true,
    };
  }
  if (dayDiff <= 30) {
    return {
      formatted,
      relativeLabel: `剩 ${dayDiff} 天`,
      tone: 'normal',
      isExpired: false,
      isExpiringSoon: false,
    };
  }
  return {
    formatted,
    relativeLabel: '',
    tone: 'none',
    isExpired: false,
    isExpiringSoon: false,
  };
}

export function buildCouponView(
  item: CouponItem,
  couponState: 'available' | 'history',
  pendingOrders: PendingCouponOrder[],
  nowMs: number,
): CouponViewModel {
  const name = cleanCouponText(item.name) || '未命名卡券';
  const description = cleanCouponText(item.description);
  const source = cleanCouponText(item.source);
  const amount = item.amount === undefined || item.amount === null ? '' : String(item.amount).trim();
  const unit = cleanCouponText(item.unit);
  const expiry = formatCouponExpiry(item.expires_at, nowMs);
  const usable = item.status === 'available' && !expiry.isExpired;
  const worth = usable && Boolean(item.worth_recharging);
  const isExchangeHighlight =
    couponState === 'available'
    && usable
    && item.category === 'fee'
    && item.use_kind === 'exchange';
  const worthLabel =
    couponState === 'available' && worth
      ? cleanCouponText(item.recharge_discount) || '值得充'
      : '';
  const pending = pendingOrders.find((o) => o.coupon_id === item.id);
  const lockedFee =
    !pending
    && couponState === 'available'
    && item.category === 'fee'
    && item.status === '官方状态 9';
  const useLabel = pending
    ? pending.status_message
      ? '核对订单'
      : '继续支付'
    : lockedFee
      ? '核对原订单'
      : item.use_kind
        ? USE_NAMES[item.use_kind] ?? ''
        : '';
  const isActionable = Boolean(useLabel);

  const expiredInAvailable =
    couponState === 'available' && item.status === 'available' && expiry.isExpired;
  const statusLabel = expiredInAvailable
    ? '已过期'
    : COUPON_STATES[item.status ?? '']
      || item.status
      || (couponState === 'available' ? '可使用' : '历史记录');
  const statusColor = expiredInAvailable
    ? 'error'
    : item.status === 'available' || (!item.status && couponState === 'available')
      ? 'success'
      : item.status === '官方状态 9'
        ? 'warning'
        : 'default';
  const showStatusTag =
    couponState === 'history'
    || expiredInAvailable
    || (Boolean(item.status) && item.status !== 'available');

  let tone: CouponCardTone = 'default';
  if (couponState === 'history' || expiredInAvailable) tone = 'expired';
  else if (pending || lockedFee) tone = 'locked';
  else if (isExchangeHighlight) tone = 'exchange';
  else if (worth) tone = 'worth';
  else if (item.category === 'flow' || item.use_kind === 'flow' || item.use_kind === 'rights') {
    tone = 'flow';
  }

  let stubSubtitle = CATEGORIES[item.category] || '卡券';
  if (pending) stubSubtitle = '待处理订单';
  else if (lockedFee) stubSubtitle = '券已锁定';
  else if (item.use_kind === 'exchange') stubSubtitle = '直接兑换';
  else if (item.use_kind === 'recharge') stubSubtitle = worth ? '高优惠充值' : '充值可用';
  else if (item.use_kind === 'rights' || item.use_kind === 'flow') stubSubtitle = '流量兑换';

  return {
    item,
    name,
    description,
    source,
    amount,
    unit,
    expiry,
    usable,
    worth,
    isExchangeHighlight,
    worthLabel,
    pending,
    lockedFee,
    useLabel,
    isActionable,
    statusLabel,
    statusColor,
    showStatusTag,
    tone,
    stubSubtitle,
  };
}

function stubFallbackIcon(item: CouponItem): ReactNode {
  if (item.category === 'flow' || item.use_kind === 'flow' || item.use_kind === 'rights') {
    return <ThunderboltOutlined aria-hidden="true" />;
  }
  if (item.category === 'fee') return <WalletOutlined aria-hidden="true" />;
  return <GiftOutlined aria-hidden="true" />;
}

interface CouponCardHandlers {
  onAction: (view: CouponViewModel) => void;
  onDetail: (item: CouponItem) => void;
}

function CouponVoucherCard({ view, onAction, onDetail }: { view: CouponViewModel } & CouponCardHandlers) {
  const { item, expiry } = view;
  const showUrgentBadge =
    !expiry.isExpired
    && Boolean(expiry.relativeLabel)
    && (expiry.tone === 'urgent' || expiry.tone === 'warning');

  return (
    <article
      className="ws-coupon-ticket"
      data-tone={view.tone}
      data-expired={expiry.isExpired ? 'true' : undefined}
    >
      <div className="ws-coupon-stub">
        {view.amount ? (
          <div className="ws-coupon-stub-amount tabular-nums">
            <span className="ws-coupon-stub-num">{view.amount}</span>
            {view.unit && <span className="ws-coupon-stub-unit">{view.unit}</span>}
          </div>
        ) : (
          <div className="ws-coupon-stub-icon">{stubFallbackIcon(item)}</div>
        )}
        <span className="ws-coupon-stub-caption">{view.stubSubtitle}</span>
      </div>

      <div className="ws-coupon-ticket-body">
        <header className="ws-coupon-ticket-head">
          <h4 className="ws-coupon-title" title={view.name}>
            {view.name}
          </h4>
          <div className="ws-coupon-tags">
            {view.isExchangeHighlight && (
              <Tooltip title="无需充值，可直接兑换话费">
                <Tag color="success" variant="filled" style={{ marginInlineEnd: 0 }}>
                  值得兑
                </Tag>
              </Tooltip>
            )}
            {view.worthLabel && (
              <Tooltip title="按最优充值方案测算，优惠力度较高">
                <Tag color="blue" variant="filled" style={{ marginInlineEnd: 0 }}>
                  {view.worthLabel}
                </Tag>
              </Tooltip>
            )}
            {view.showStatusTag && (
              <Tag color={view.statusColor} variant="filled" style={{ marginInlineEnd: 0 }}>
                {view.statusLabel}
              </Tag>
            )}
            {showUrgentBadge && (
              <Tag
                color={expiry.tone === 'urgent' ? 'error' : 'warning'}
                variant="filled"
                style={{ marginInlineEnd: 0 }}
              >
                {expiry.relativeLabel}
              </Tag>
            )}
          </div>
        </header>

        {view.description && (
          <p className="ws-coupon-desc ws-clamp-2" title={view.description}>
            {view.description}
          </p>
        )}

        <footer className="ws-coupon-ticket-foot">
          <div className="ws-coupon-meta">
            <span className="ws-coupon-expiry tabular-nums">
              <ClockCircleOutlined aria-hidden="true" />
              <span>至 {expiry.formatted}</span>
            </span>
            {expiry.tone === 'normal' && expiry.relativeLabel && (
              <span className="ws-coupon-days tabular-nums">{expiry.relativeLabel}</span>
            )}
            {view.source && <span className="ws-coupon-source-chip">{view.source}</span>}
          </div>

          <div className="ws-coupon-actions">
            {view.useLabel ? (
              <>
                <Button
                  size="small"
                  type="text"
                  aria-label={`查看 ${view.name} 详情`}
                  onClick={() => onDetail(item)}
                >
                  详情
                </Button>
                <Button size="small" type="primary" onClick={() => onAction(view)}>
                  {view.useLabel}
                </Button>
              </>
            ) : (
              <Button size="small" onClick={() => onDetail(item)}>
                详情
              </Button>
            )}
          </div>
        </footer>
      </div>
    </article>
  );
}

function CouponCompactCard({ view, onAction, onDetail }: { view: CouponViewModel } & CouponCardHandlers) {
  const { item, expiry } = view;
  const showUrgentBadge =
    !view.showStatusTag
    && !expiry.isExpired
    && Boolean(expiry.relativeLabel)
    && (expiry.tone === 'urgent' || expiry.tone === 'warning');

  return (
    <article
      className="ws-coupon-compact"
      data-expired={expiry.isExpired ? 'true' : undefined}
    >
      <header className="ws-coupon-compact-head">
        <h4 className="ws-coupon-compact-title ws-clamp-2" title={view.name}>
          {view.name}
        </h4>
        <div className="ws-coupon-compact-badges">
          {view.amount && (
            <span className="ws-coupon-mini-amount tabular-nums">
              {view.amount}
              {view.unit}
            </span>
          )}
          {view.showStatusTag && (
            <Tag color={view.statusColor} variant="filled" style={{ marginInlineEnd: 0 }}>
              {view.statusLabel}
            </Tag>
          )}
          {showUrgentBadge && (
            <Tag
              color={expiry.tone === 'urgent' ? 'error' : 'warning'}
              variant="filled"
              style={{ marginInlineEnd: 0 }}
            >
              {expiry.relativeLabel}
            </Tag>
          )}
        </div>
      </header>

      <p
        className={`ws-coupon-compact-desc ws-clamp-2${view.description ? '' : ' ws-coupon-compact-desc-empty'}`}
        title={view.description || undefined}
      >
        {view.description || '暂未提供使用说明'}
      </p>

      <footer className="ws-coupon-compact-foot">
        <div className="ws-coupon-compact-meta">
          <span className="ws-coupon-expiry tabular-nums">至 {expiry.formatted}</span>
          {expiry.tone === 'normal' && expiry.relativeLabel && (
            <span className="ws-coupon-days tabular-nums">{expiry.relativeLabel}</span>
          )}
          {view.source && <span className="ws-coupon-source-chip">{view.source}</span>}
        </div>

        <Button
          size="small"
          type={view.useLabel ? 'primary' : 'default'}
          onClick={() => (view.useLabel ? onAction(view) : onDetail(item))}
        >
          {view.useLabel || '详情'}
        </Button>
      </footer>
    </article>
  );
}

export interface CouponSectionProps extends CouponCardHandlers {
  categoryKey: 'fee' | 'flow' | 'other';
  views: CouponViewModel[];
  collapsible?: boolean;
}

export function CouponSection({
  categoryKey,
  views,
  collapsible = false,
  onAction,
  onDetail,
}: CouponSectionProps) {
  const title = CATEGORIES[categoryKey] || '其他卡券';
  const expiredCount = views.filter((v) => v.expiry.isExpired).length;

  if (categoryKey === 'other') {
    const chunks: CouponViewModel[][] = [];
    for (let i = 0; i < views.length; i += COMPACT_CHUNK_SIZE) {
      chunks.push(views.slice(i, i + COMPACT_CHUNK_SIZE));
    }

    const content = (
      <div className="ws-coupon-compact-stack">
        {chunks.map((chunk, chunkIndex) => (
          <div
            key={chunk[0]?.item.id ?? chunkIndex}
            className={
              chunkIndex > 0
                ? 'ws-coupon-compact-grid ws-coupon-chunk-deferred'
                : 'ws-coupon-compact-grid'
            }
          >
            {chunk.map((view) => (
              <CouponCompactCard
                key={view.item.id}
                view={view}
                onAction={onAction}
                onDetail={onDetail}
              />
            ))}
          </div>
        ))}
      </div>
    );

    if (collapsible) {
      return (
        <section aria-label={title}>
          <details className="ws-coupon-disclosure" open>
            <summary className="ws-coupon-disclosure-summary">
              <span className="ws-coupon-disclosure-title">{title}</span>
              <Tag variant="filled" className="tabular-nums" style={{ marginInlineEnd: 0 }}>
                {views.length} 张
              </Tag>
              <span className="ws-coupon-disclosure-note">
                {expiredCount > 0 ? `含 ${expiredCount} 张已过期 · ` : ''}
                点击卡片「详情」查看完整说明
              </span>
            </summary>
            <div className="ws-coupon-disclosure-body">{content}</div>
          </details>
        </section>
      );
    }

    return (
      <Card
        size="small"
        title={
          <Space size={8} wrap>
            <span>{title}</span>
            <Tag variant="filled" className="tabular-nums" style={{ marginInlineEnd: 0 }}>
              {views.length} 张
            </Tag>
            {expiredCount > 0 && (
              <Tag color="error" variant="filled" className="tabular-nums" style={{ marginInlineEnd: 0 }}>
                {expiredCount} 张已过期
              </Tag>
            )}
          </Space>
        }
      >
        {content}
      </Card>
    );
  }

  const highlightCount = views.filter((v) => v.isExchangeHighlight || v.worth).length;
  return (
    <Card
      size="small"
      title={
        <Space size={8} wrap>
          <span>{title}</span>
          <Tag variant="filled" className="tabular-nums" style={{ marginInlineEnd: 0 }}>
            {views.length} 张
          </Tag>
          {highlightCount > 0 && (
            <Tag color="blue" variant="filled" className="tabular-nums" style={{ marginInlineEnd: 0 }}>
              {highlightCount} 张高优惠
            </Tag>
          )}
          {expiredCount > 0 && (
            <Tag color="error" variant="filled" className="tabular-nums" style={{ marginInlineEnd: 0 }}>
              {expiredCount} 张已过期
            </Tag>
          )}
        </Space>
      }
    >
      <div className="ws-coupon-ticket-grid">
        {views.map((view) => (
          <CouponVoucherCard
            key={view.item.id}
            view={view}
            onAction={onAction}
            onDetail={onDetail}
          />
        ))}
      </div>
    </Card>
  );
}
