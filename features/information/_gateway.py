"""Shared native APP gateway helper for information queries (bills, usage, services)."""
import json
import re

from workspace.accounts.login import AppLoginError

AUTH_CODES = {'400007', '400009', '410000', '420000'}


def mask_phone_text(value):
    return re.sub(r'(?<!\d)(1[3-9]\d)\d{4}(\d{4})(?!\d)', r'\1****\2', str(value if value is not None else ''))


def call_native_gateway(
    flow,
    path,
    payload,
    *,
    error_cls,
    service_label,
    prefix,
    text_fn=mask_phone_text,
    allow_empty_body=False,
):
    try:
        _, value, _ = flow.call(path, payload)
    except AppLoginError as error:
        raise error_cls(f'连接官方{service_label}服务失败，请稍后手动刷新。', f'{prefix}_NETWORK') from error
    code = str(value.get('retCode', 'unknown'))
    if code != '000000':
        if code in AUTH_CODES:
            raise error_cls('APP 会话需要恢复，请重新登录对应共享账号。', f'{prefix}_LOGIN_REQUIRED', 401)
        if code in ('-800', '8053') or '频繁' in str(value.get('retDesc', '')):
            raise error_cls('官方提示请求频繁，请稍后再试；尝试更换服务ip再试。', 'RATE_LIMITED', 429)
        safe_code = code if re.fullmatch(r'[A-Za-z0-9_-]{1,32}', code) else 'unknown'
        desc = text_fn(value.get('retDesc') or '请稍后再试。')[:200]
        raise error_cls(f'官方{service_label}查询未完成（{safe_code}）：{desc}', safe_code)
    body = value.get('rspBody')
    if body is None and allow_empty_body:
        body = {}
    elif allow_empty_body and body == '':
        body = {}
    if isinstance(body, str):
        try:
            body = json.loads(body)
        except ValueError as error:
            raise error_cls(f'官方{service_label}响应无法解析。', f'{prefix}_FORMAT') from error
    if not isinstance(body, dict):
        raise error_cls(f'官方{service_label}响应格式异常。', f'{prefix}_FORMAT')
    return body
