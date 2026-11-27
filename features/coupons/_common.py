"""Shared constants, errors, and stateless helpers for China Mobile coupons."""
from decimal import Decimal, InvalidOperation, ROUND_CEILING, ROUND_DOWN, ROUND_FLOOR, ROUND_HALF_UP
import json
import re

# The official recharge confirmation states payment must finish within 30 minutes.
# This is the order's payment window, independent of coupon validity or login TTL.
PAYMENT_WINDOW_SECONDS = 30 * 60
TERMINAL_RECORD_STATES = frozenset({'accepted', 'closed', 'failed'})
RECORD_RETENTION_SECONDS = 180 * 86400
MAX_PREVIOUS_ATTEMPTS = 10
WALLET_LOGIN_ERRORS = {'500003', 'COUPON_LOGIN_REQUIRED'}
# Recharge 531022 has a separate re-login rule; it does not expire wallet/device credentials.
USE_RELOGIN_ERRORS = WALLET_LOGIN_ERRORS | {'APP_LOGIN_REQUIRED', 'APP_SESSION_EXPIRED', '531022'}
CAPTCHA_PENDING = {
    'state': 'verification_required',
    'verification': 'captcha',
    'message': '正在等待中国移动官方验证，通过后会继续生成待支付订单。',
}


class CouponError(Exception):
    def __init__(self, message, code='COUPON_ERROR', status=502):
        super().__init__(message)
        self.code, self.status = code, status


class CouponUseError(CouponError):
    pass


class _UnknownSubmission(CouponUseError):
    pass


def _json(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'))


def _money(value):
    try:
        number = Decimal(str(value))
    except InvalidOperation as error:
        raise CouponUseError('官方未提供有效的卡券金额。', 'AMOUNT_MISSING', 409) from error
    if not number.is_finite() or number <= 0:
        raise CouponUseError('官方未提供有效的卡券金额。', 'AMOUNT_MISSING', 409)
    return number


def _decimal_text(number):
    return format(number, 'f').rstrip('0').rstrip('.') if '.' in format(number, 'f') else str(number)


def _choices(rule, amount_rule=None):
    sale_type = str(rule.get('saleType'))
    if sale_type not in ('7', '8', '10', '15'):
        raise CouponUseError('此券优惠规则尚未接入，请在 APP 使用此券。', 'RULE_UNSUPPORTED', 409)
    discount_cap = None
    raw_cap = rule.get('capDiscount')
    if sale_type == '8' and raw_cap is not None:
        try:
            cap_in_cents = Decimal('0' if raw_cap == '' else str(raw_cap))
        except InvalidOperation as error:
            raise CouponUseError('官方折扣上限格式无效，本次没有生成订单。', 'RULE_MISSING', 409) from error
        if not cap_in_cents.is_finite() or cap_in_cents < 0:
            raise CouponUseError('官方折扣上限格式无效，本次没有生成订单。', 'RULE_MISSING', 409)
        discount_cap = cap_in_cents / 100
    bands = []
    for text in str(rule.get('saleCode') or '').split(','):
        match = re.fullmatch(r'(\d+(?:\.\d+)?)~(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)', text.strip())
        if not match:
            raise CouponUseError('官方充值规则无法解析，本次没有生成订单。', 'RULE_MISSING', 409)
        band = tuple(Decimal(part) for part in match.groups())
        if band[0] > band[1] or (sale_type == '8' and band[2] > 1):
            raise CouponUseError('官方充值规则区间无效，本次没有生成订单。', 'RULE_MISSING', 409)
        bands.append(band)
    limits = amount_rule or {}
    minimum = _money(limits.get('minAmount') or 10).quantize(Decimal('.01'), rounding=ROUND_DOWN)
    maximum = _money(limits.get('maxAmount') or 1000).quantize(Decimal('.01'), rounding=ROUND_DOWN)
    if minimum > maximum:
        raise CouponUseError('官方充值金额范围无效。', 'RULE_MISSING', 409)
    candidates = {Decimal(value) for value in (20, 30, 50, 100, 200, 500, 1000)}
    candidates.update(max(low, minimum).quantize(Decimal('.01'), rounding=ROUND_CEILING)
                      for low, high, _ in bands if max(low, minimum) <= min(high, maximum))
    if sale_type == '8':
        candidates.update(min(high, maximum).quantize(Decimal('.01'), rounding=ROUND_FLOOR)
                          for low, high, _ in bands if max(low, minimum) <= min(high, maximum))
    rounding = {'1': ROUND_CEILING, '2': ROUND_FLOOR}.get(str(rule.get('discountFormat') or ''), ROUND_HALF_UP)
    choices = []
    for original in sorted(candidates):
        if not minimum <= original <= maximum:
            continue
        eligible = [discount for low, high, discount in bands if low <= original <= high]
        if eligible:
            discount = eligible[-1]
            if sale_type == '7':
                payment = original
            elif sale_type == '8':
                payment = original * discount
                if discount_cap is not None:
                    payment = max(payment, original - discount_cap)
                # The recharge page rounds the cent value to five decimal places first.
                payment = payment.quantize(Decimal('.0000001'), rounding=ROUND_HALF_UP)
            else:
                payment = original - discount
            payment = payment.quantize(Decimal('.01'), rounding=rounding)
            credit = (original + discount if sale_type == '7' else original).quantize(Decimal('.01'), rounding=rounding)
            if payment <= 0:
                continue
            paid_number = int(payment) if payment == payment.to_integral_value() else float(payment)
            special = sale_type == '15' or str(rule.get('pcardType') or rule.get('pCardType')) == 'hf0011'
            choices.append({
                'value': _decimal_text(original),
                'amount': paid_number,
                'payment': format(payment, '.2f'),
                'credit': format(credit, '.2f'),
                'submit_amount': format(original, '.2f') if special else paid_number,
                'special_reduction': format(original - payment, '.2f') if special else None,
                'label': f'充值 {_decimal_text(original)} 元 · 实付 {_decimal_text(payment)} 元，到账 {_decimal_text(credit)} 元',
            })
    if not choices:
        raise CouponUseError('此券当前没有可用的充值档位，请前往 APP 查看。', 'NO_CHOICE', 409)
    if sale_type == '8':
        return [choices[-1]]

    def value_rank(choice):
        payment = Decimal(choice['payment'])
        return -(Decimal(choice['credit']) - payment) / payment, payment

    best = min(choices, key=value_rank)
    return [best]


def _record_timestamp(record):
    stamps = [
        record[field] for field in ('updated_at', 'closed_at', 'verified_at', 'submitted_at', 'created_at')
        if isinstance(record.get(field), (int, float)) and not isinstance(record.get(field), bool)
    ]
    return max(stamps) if stamps else None


def _is_expired_terminal(record, cutoff):
    if not isinstance(record, dict) or record.get('state') not in TERMINAL_RECORD_STATES:
        return False
    stamp = _record_timestamp(record)
    return stamp is not None and stamp < cutoff
