import type { CouponItem, PendingCouponOrder } from '../../api/coupons';

export const CATEGORIES: Record<string, string> = {
  fee: '话费券',
  flow: '流量券',
  other: '其他卡券',
};

export const COUPON_STATES: Record<string, string> = {
  available: '可使用',
  used: '已使用',
  expired: '已过期',
  unavailable: '不可使用',
  invalid: '已失效',
  '官方状态 9': '已锁定／占用',
};

export const USE_NAMES: Record<string, string> = {
  exchange: '兑换话费',
  recharge: '充值使用',
  rights: '兑换流量',
  flow: '兑换流量',
};

export const LOGIN_REQUIRED_CODES = new Set([
  'ALIPAY_RELOGIN_REQUIRED',
  'APP_LOGIN_REQUIRED',
  'APP_SESSION_EXPIRED',
  'COUPON_LOGIN_REQUIRED',
  '500003',
  '531022',
]);

export const REDEMPTION_KINDS = new Set(['exchange', 'rights', 'flow']);

export const ALIPAY_URL_RE = /^https:\/\/(?:[a-z0-9-]+\.)*alipay\.com(?::443)?(?:[/?#]|$)/i;

export type CouponModalMode =
  | { kind: 'use'; item: CouponItem }
  | { kind: 'payment'; order: PendingCouponOrder; item?: CouponItem }
  | { kind: 'locked'; item: CouponItem };
