"""Safe external HTTPS API content & schedule source with SSRF guard, Lingxi Feed API v1 parser, and singleflight cache."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from html.parser import HTMLParser
from ipaddress import ip_address
import json
import math
import re
import socket
import threading
import time
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from workspace.http_transport import RequestException, requests

SHANGHAI = timezone(timedelta(hours=8))
MAX_URL_LENGTH = 2048
MAX_BODY_BYTES = 8192
MAX_RESPONSE_BYTES = 128 * 1024
MAX_PATH_LENGTH = 256
MAX_PATH_DEPTH = 16
MAX_CONTENT_LENGTH = 8000
MAX_DESCRIPTION_LENGTH = 4000
MAX_TITLE_LENGTH = 80
MAX_ITEM_ID_LENGTH = 64
MAX_FEED_ITEMS = 50
DEFAULT_TIMEOUT_SECONDS = 5.0
DEFAULT_FETCH_BEFORE_SECONDS = 5
CACHE_TTL_SECONDS = 3.0
MAX_CACHE_ENTRIES = 64
REDIRECT_STATUSES = frozenset({301, 302, 303, 307, 308})
_TIME_SECONDS_RE = re.compile(r'^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})?$')
_PATH_IDENT_RE = re.compile(r'[A-Za-z0-9_\-$]+')
_CLEAN_HEADERS = {
    'Accept': 'application/json, text/plain, */*',
    'User-Agent': 'LingxiWorkspace/FeedClient',
}


class TaskError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def _is_public_ip(raw_ip: str) -> bool:
    try:
        ip = ip_address(str(raw_ip).split('%', 1)[0])
    except ValueError:
        return False
    target = getattr(ip, 'ipv4_mapped', None) or ip
    return bool(target.is_global and not target.is_multicast)


def validate_https_url(value) -> str:
    if not isinstance(value, str):
        raise TaskError('请填写有效的公网 HTTPS API 地址。')
    url = value.strip()
    if not 1 <= len(url) <= MAX_URL_LENGTH:
        raise TaskError('API 地址长度须为 1～2048 个字符。')
    if any(ord(ch) <= 0x20 or ord(ch) == 0x7f or ch.isspace() for ch in url):
        raise TaskError('API 地址不能包含空白或控制字符。')
    try:
        parts = urlsplit(url)
        port = parts.port
    except ValueError as error:
        raise TaskError('API 地址格式或端口无效。') from error
    host = (parts.hostname or '').lower()
    if parts.scheme.lower() != 'https':
        raise TaskError('外部 API 仅支持公网 https:// 地址。')
    if parts.username is not None or parts.password is not None:
        raise TaskError('API 地址不能包含内嵌账号密码。')
    if not host or host.strip('.') == '':
        raise TaskError('请填写有效的 API 主机名。')
    if port is not None and port != 443 and not (1024 <= port <= 65535):
        raise TaskError('API 端口仅支持默认 443 或 1024～65535。')
    try:
        ip_address(host)
    except ValueError:
        pass
    else:
        if not _is_public_ip(host):
            raise TaskError('API 地址不能指向本机或内网 IP。')
    return url


def sanitize_url_for_display(url: str) -> str:
    if not isinstance(url, str) or not url:
        return ''
    try:
        parts = urlsplit(url)
    except ValueError:
        return ''
    if parts.query:
        pairs = parse_qsl(parts.query, keep_blank_values=True)
        masked = urlencode([(k, '***') for k, _ in pairs], safe='*')
    else:
        masked = ''
    return urlunsplit((parts.scheme, parts.netloc, parts.path, masked, ''))


class _PlainTextHTMLStripper(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self._skip_depth = 0
        self._chunks: list[str] = []

    def handle_starttag(self, tag, _attrs):
        low = tag.lower()
        if low in ('script', 'style'):
            self._skip_depth += 1
        elif low == 'br' and self._skip_depth == 0:
            self._chunks.append('\n')

    def handle_endtag(self, tag):
        low = tag.lower()
        if low in ('script', 'style') and self._skip_depth > 0:
            self._skip_depth -= 1
        elif low in ('p', 'div', 'li', 'tr') and self._skip_depth == 0:
            self._chunks.append('\n')

    def handle_data(self, data):
        if self._skip_depth == 0:
            self._chunks.append(data)


def sanitize_description_text(value) -> str:
    if not isinstance(value, str) or not value.strip():
        return ''
    parser = _PlainTextHTMLStripper()
    parser.feed(value)
    parser.close()
    text = ''.join(parser._chunks).replace('\r\n', '\n').replace('\r', '\n')
    lines = [line.rstrip() for line in text.split('\n')]
    cleaned = re.sub(r'\n{3,}', '\n\n', '\n'.join(lines)).strip()
    return cleaned[:MAX_DESCRIPTION_LENGTH]


def parse_api_time(value) -> datetime:
    if isinstance(value, bool) or value is None:
        raise TaskError('API 返回的发送时间格式无效，须精确到秒。')
    if isinstance(value, (int, float)) and math.isfinite(value):
        raw_int = int(value)
        if float(raw_int) != float(value):
            raise TaskError('API 返回的时间戳须为整数秒或毫秒。')
        digits = len(str(abs(raw_int)))
        if digits == 10:
            return datetime.fromtimestamp(raw_int, tz=SHANGHAI)
        if digits == 13:
            return datetime.fromtimestamp(raw_int / 1000.0, tz=SHANGHAI)
        raise TaskError('API 返回的时间戳须为 10 位秒级或 13 位毫秒级整数。')
    if isinstance(value, str):
        text = value.strip()
        if re.fullmatch(r'\d{10}', text):
            return datetime.fromtimestamp(int(text), tz=SHANGHAI)
        if re.fullmatch(r'\d{13}', text):
            return datetime.fromtimestamp(int(text) / 1000.0, tz=SHANGHAI)
        if not _TIME_SECONDS_RE.fullmatch(text):
            raise TaskError('API 返回的发送时间须精确到秒（如 2026-11-17T10:00:00+08:00 或 2026-11-17 10:00:00）。')
        try:
            parsed = datetime.fromisoformat(text.replace('Z', '+00:00'))
            return (parsed.replace(tzinfo=SHANGHAI) if parsed.tzinfo is None else parsed).astimezone(SHANGHAI)
        except (ValueError, OverflowError) as error:
            raise TaskError('API 返回的发送时间无效，请检查日期与时分秒。') from error
    raise TaskError('API 返回的发送时间格式无效，须精确到秒。')


def parse_extract_path(path: str) -> tuple[str | int, ...]:
    if not isinstance(path, str):
        raise TaskError('JSON 提取路径须为字符串。')
    text = path.strip()
    if not text:
        return ()
    if len(text) > MAX_PATH_LENGTH:
        raise TaskError('JSON 提取路径不能超过 256 个字符。')
    tokens: list[str | int] = []
    pos, length = 0, len(text)
    while pos < length:
        ch = text[pos]
        if ch == '.':
            if pos == 0 or pos == length - 1:
                raise TaskError('JSON 提取路径格式无效（不能以点号开头或结尾）。')
            pos += 1
            if text[pos] in ('.', '['):
                raise TaskError('JSON 提取路径格式无效（存在连续分隔符）。')
            match = _PATH_IDENT_RE.match(text, pos)
            if not match:
                raise TaskError('JSON 提取路径字段名无效。')
            tokens.append(match.group(0))
            pos = match.end()
        elif ch == '[':
            pos += 1
            if pos >= length:
                raise TaskError('JSON 提取路径括号未闭合。')
            if text[pos] in ('"', "'"):
                quote = text[pos]
                pos += 1
                buf = []
                closed = False
                while pos < length:
                    cur = text[pos]
                    if cur == '\\' and pos + 1 < length:
                        buf.append(text[pos + 1])
                        pos += 2
                        continue
                    if cur == quote:
                        pos += 1
                        closed = True
                        break
                    buf.append(cur)
                    pos += 1
                if not closed or pos >= length or text[pos] != ']' or not buf:
                    raise TaskError('JSON 提取路径引号键名格式无效。')
                tokens.append(''.join(buf))
                pos += 1
            else:
                end = text.find(']', pos)
                if end == -1:
                    raise TaskError('JSON 提取路径括号未闭合。')
                idx_text = text[pos:end].strip()
                if not re.fullmatch(r'-?\d+', idx_text):
                    raise TaskError('JSON 提取路径数组下标须为整数（如 items[0] 或 list[-1]）。')
                tokens.append(int(idx_text))
                pos = end + 1
        elif pos == 0:
            match = _PATH_IDENT_RE.match(text, pos)
            if not match:
                raise TaskError('JSON 提取路径格式无效（示例：data.content 或 items[0].text）。')
            tokens.append(match.group(0))
            pos = match.end()
        else:
            raise TaskError('JSON 提取路径格式无效（示例：data.content 或 items[0].text）。')
        if len(tokens) > MAX_PATH_DEPTH:
            raise TaskError('JSON 提取路径层级不能超过 16 层。')
    return tuple(tokens)


def extract_json_value(payload, tokens: tuple[str | int, ...]):
    current = payload
    for token in tokens:
        if isinstance(token, str):
            if not isinstance(current, dict) or token not in current:
                raise TaskError(f'JSON 响应中未找到字段「{token}」。', 502)
            current = current[token]
        else:
            if not isinstance(current, list):
                raise TaskError(f'JSON 路径下标 [{token}] 对应位置不是数组。', 502)
            try:
                current = current[token]
            except IndexError as error:
                raise TaskError(f'JSON 数组下标 [{token}] 超出范围。', 502) from error
    return current


def _normalize_content_text(value, *, empty_message='API 返回的发送内容为空。') -> str:
    if value is None or isinstance(value, (bool, dict, list)):
        raise TaskError('API 提取结果不是有效文本，请检查响应格式或提取路径。', 502)
    if isinstance(value, (int, float)):
        if not math.isfinite(value):
            raise TaskError('API 提取结果不是有效文本。', 502)
        text = str(value)
    elif isinstance(value, str):
        text = value.strip()
    else:
        raise TaskError('API 提取结果不是有效文本。', 502)
    if not text:
        raise TaskError(empty_message, 502)
    if len(text) > MAX_CONTENT_LENGTH:
        raise TaskError('API 返回的发送内容超过 8000 字符上限。', 502)
    return text


def validate_api_source(raw, *, purpose: str = 'content') -> dict:
    if not isinstance(raw, dict):
        raise TaskError('请提供有效的 API 配置对象。')
    url = validate_https_url(raw.get('url'))
    method_raw = raw.get('method', 'GET')
    if not isinstance(method_raw, str):
        raise TaskError('请求方式仅支持 GET 或 POST。')
    method = method_raw.strip().upper()
    if method not in ('GET', 'POST'):
        raise TaskError('请求方式仅支持 GET 或 POST。')

    body_raw = raw.get('request_body')
    if method == 'GET':
        if body_raw not in (None, ''):
            raise TaskError('GET 请求不支持请求体，请清空或切换为 POST。')
        request_body = None
    else:
        if body_raw in (None, ''):
            request_body = None
        elif isinstance(body_raw, str):
            try:
                request_body = json.loads(body_raw)
            except ValueError as error:
                raise TaskError('POST 请求体须为有效的 JSON。') from error
        else:
            request_body = body_raw
        if request_body is not None:
            try:
                encoded = json.dumps(request_body, ensure_ascii=False, allow_nan=False).encode('utf-8')
            except (TypeError, ValueError) as error:
                raise TaskError('POST 请求体须为有效的 JSON。') from error
            if len(encoded) > MAX_BODY_BYTES:
                raise TaskError('POST 请求体不能超过 8192 字节。')

    resp_type_raw = raw.get('response_type', 'standard')
    if not isinstance(resp_type_raw, str):
        raise TaskError('响应解析方式无效。')
    response_type = resp_type_raw.strip().lower()
    if response_type not in ('standard', 'json', 'text'):
        raise TaskError('响应解析方式仅支持 standard、json 或 text。')

    extract_path = ''
    if response_type == 'json':
        extract_path_raw = raw.get('extract_path', '')
        parse_extract_path(extract_path_raw)
        extract_path = extract_path_raw.strip()

    item_id_raw = raw.get('item_id', '')
    if item_id_raw is None:
        item_id_raw = ''
    if not isinstance(item_id_raw, str) or len(item_id_raw.strip()) > MAX_ITEM_ID_LENGTH:
        raise TaskError('条目 ID 长度不能超过 64 个字符。')
    item_id = item_id_raw.strip()

    item_index = raw.get('item_index')
    if item_index is not None:
        if isinstance(item_index, bool) or not isinstance(item_index, int) or not 0 <= item_index < MAX_FEED_ITEMS:
            raise TaskError('条目序号须为 0～49 的整数。')

    timeout = raw.get('timeout_seconds', DEFAULT_TIMEOUT_SECONDS)
    if isinstance(timeout, bool) or not isinstance(timeout, (int, float)) or not math.isfinite(timeout) or not 1 <= timeout <= 15:
        raise TaskError('API 请求超时须为 1～15 秒。')

    result = {
        'url': url,
        'method': method,
        'request_body': request_body,
        'response_type': response_type,
        'extract_path': extract_path,
        'item_id': item_id,
        'item_index': item_index,
        'timeout_seconds': float(timeout),
    }

    if purpose == 'content':
        fetch_before = raw.get('fetch_before_seconds', DEFAULT_FETCH_BEFORE_SECONDS)
        if isinstance(fetch_before, bool) or not isinstance(fetch_before, int) or not 1 <= fetch_before <= 25:
            raise TaskError('提前获取时间须为 1～25 秒的整数。')
        fallback = raw.get('fallback_content', '')
        if fallback is None:
            fallback = ''
        if not isinstance(fallback, str) or len(fallback.strip()) > MAX_CONTENT_LENGTH:
            raise TaskError('兜底内容须为 0～8000 个字符。')
        result['fetch_before_seconds'] = fetch_before
        result['fallback_content'] = fallback.strip()
    elif purpose == 'schedule':
        same_as_content = raw.get('same_as_content', False)
        if not isinstance(same_as_content, bool):
            raise TaskError('同源复用设置无效。')
        result['same_as_content'] = same_as_content

    return result


def source_summary(source: dict | None) -> dict | None:
    if not isinstance(source, dict):
        return None
    summary = {
        'url_display': sanitize_url_for_display(source.get('url', '')),
        'method': source.get('method', 'GET'),
        'response_type': source.get('response_type', 'standard'),
        'extract_path': source.get('extract_path', ''),
        'item_id': source.get('item_id', ''),
        'item_index': source.get('item_index'),
        'timeout_seconds': source.get('timeout_seconds', DEFAULT_TIMEOUT_SECONDS),
    }
    if 'fetch_before_seconds' in source:
        summary['fetch_before_seconds'] = source['fetch_before_seconds']
        summary['has_fallback'] = bool(source.get('fallback_content'))
    if 'same_as_content' in source:
        summary['same_as_content'] = bool(source.get('same_as_content'))
    return summary


def _optional_plan_hints(obj: dict) -> dict:
    hints: dict = {}
    rc = obj.get('repeat_count')
    if not isinstance(rc, bool) and isinstance(rc, int) and 1 <= rc <= 20:
        hints['repeat_count'] = rc
    iv = obj.get('interval')
    if not isinstance(iv, bool) and isinstance(iv, (int, float)) and math.isfinite(iv) and 0.2 <= iv <= 3600:
        hints['interval'] = float(iv)
    wk = obj.get('weekly')
    if isinstance(wk, bool):
        hints['weekly'] = wk
    return hints


def _normalize_standard_item(raw_item, idx: int, *, inherited_desc: str = '', inherited_title: str = '', inherited_hints: dict | None = None) -> dict:
    if isinstance(raw_item, str):
        content = _normalize_content_text(raw_item)
        return {
            'id': f'item-{idx + 1}',
            'title': inherited_title,
            'content': content,
            'run_at': '',
            'description': inherited_desc,
            **(inherited_hints or {}),
        }
    if not isinstance(raw_item, dict):
        raise TaskError(f'标准 API 第 {idx + 1} 条数据格式无效。', 502)
    raw_id = raw_item.get('id')
    item_id = str(raw_id).strip()[:MAX_ITEM_ID_LENGTH] if isinstance(raw_id, (str, int)) and not isinstance(raw_id, bool) and str(raw_id).strip() else ''
    raw_title = raw_item.get('title')
    title = str(raw_title).strip()[:MAX_TITLE_LENGTH] if isinstance(raw_title, str) and raw_title.strip() else inherited_title
    desc = sanitize_description_text(raw_item.get('description')) or inherited_desc

    content = ''
    if raw_item.get('content') is not None and raw_item.get('content') != '':
        content = _normalize_content_text(raw_item.get('content'))

    run_at = ''
    if raw_item.get('run_at') is not None and raw_item.get('run_at') != '':
        run_at = parse_api_time(raw_item.get('run_at')).isoformat()

    hints = {**(inherited_hints or {}), **_optional_plan_hints(raw_item)}
    return {
        'id': item_id,
        'title': title,
        'content': content,
        'run_at': run_at,
        'description': desc,
        **hints,
    }


def _parse_standard_envelope(payload) -> dict:
    if not isinstance(payload, dict):
        raise TaskError('灵犀标准 API 响应须为 JSON 对象。', 502)
    if 'code' in payload and payload['code'] is not None:
        code_str = str(payload['code']).strip()
        if code_str not in ('0', '200'):
            msg = str(payload.get('message') or '').strip()[:120]
            detail = f'：{msg}' if msg else ''
            raise TaskError(f'API 返回业务错误（{code_str[:40]}）{detail}', 502)

    raw_msg = str(payload.get('message') or '').strip()[:120]
    data_field = payload.get('data')
    if isinstance(data_field, dict):
        body = data_field
    elif isinstance(data_field, list):
        body = {'items': data_field}
    elif data_field is None and 'data' in payload:
        body = {}
    else:
        body = payload

    updated_at = str(payload.get('updated_at') or body.get('updated_at') or '').strip()[:64]
    top_title = str(body.get('title') or '').strip()[:MAX_TITLE_LENGTH]
    top_desc = sanitize_description_text(body.get('description'))
    top_hints = _optional_plan_hints(body)

    top_content = ''
    if body.get('content') is not None and body.get('content') != '':
        top_content = _normalize_content_text(body.get('content'))
    top_run_at = ''
    if body.get('run_at') is not None and body.get('run_at') != '':
        top_run_at = parse_api_time(body.get('run_at')).isoformat()

    items: list[dict] = []
    if 'items' in body and body['items'] is not None:
        raw_items = body['items']
        if not isinstance(raw_items, list):
            raise TaskError('标准 API 的 items 字段须为数组。', 502)
        if len(raw_items) > MAX_FEED_ITEMS:
            raise TaskError(f'API 返回条目数超过 {MAX_FEED_ITEMS} 条上限。', 502)
        for idx, entry in enumerate(raw_items):
            inherit_desc = top_desc if len(raw_items) == 1 else ''
            items.append(_normalize_standard_item(entry, idx, inherited_desc=inherit_desc, inherited_title=top_title if len(raw_items) == 1 else '', inherited_hints=top_hints))
    elif top_content or top_run_at:
        items.append({
            'id': str(body.get('id') or '').strip()[:MAX_ITEM_ID_LENGTH],
            'title': top_title,
            'content': top_content,
            'run_at': top_run_at,
            'description': top_desc,
            **top_hints,
        })

    return {
        'items': items,
        'top_content': top_content,
        'top_run_at': top_run_at,
        'top_title': top_title,
        'description': top_desc or (items[0]['description'] if items else ''),
        'updated_at': updated_at,
        'message': raw_msg,
    }


def _select_standard_item(envelope: dict, source: dict) -> dict | None:
    items = envelope['items']
    item_id = source.get('item_id') or ''
    item_index = source.get('item_index')
    if item_id:
        for item in items:
            if item.get('id') == item_id:
                return item
        raise TaskError(f'API 返回列表中未找到绑定条目（id={item_id}）。', 502)
    if item_index is not None:
        if 0 <= item_index < len(items):
            return items[item_index]
        raise TaskError(f'API 返回列表中不存在第 {item_index + 1} 条记录。', 502)
    return items[0] if items else None


def parse_feed_response(raw_bytes: bytes, source: dict, *, purpose: str = 'content') -> dict:
    try:
        raw_text = raw_bytes.decode('utf-8')
    except UnicodeDecodeError as error:
        raise TaskError('API 返回了非 UTF-8 文本响应。', 502) from error

    response_type = source['response_type']
    if response_type == 'text':
        if purpose == 'content':
            return {'text': _normalize_content_text(raw_text), 'title': '', 'description': '', 'item_id': '', 'updated_at': ''}
        if purpose == 'schedule':
            dt = parse_api_time(raw_text.strip())
            return {'run_at': dt.isoformat(), 'title': '', 'description': '', 'item_id': '', 'updated_at': ''}
        lines = [line.strip() for line in raw_text.splitlines() if line.strip()]
        if len(lines) > MAX_FEED_ITEMS:
            raise TaskError(f'纯文本响应超过 {MAX_FEED_ITEMS} 行上限。', 502)
        items = [
            {'id': f'line-{i + 1}', 'title': '', 'content': _normalize_content_text(line), 'run_at': '', 'description': ''}
            for i, line in enumerate(lines)
        ]
        return {'items': items, 'description': '', 'updated_at': '', 'message': ''}

    try:
        payload = json.loads(raw_text)
    except ValueError as error:
        raise TaskError('API 没有返回有效的 JSON 数据。', 502) from error

    if response_type == 'json':
        tokens = parse_extract_path(source.get('extract_path', ''))
        extracted = extract_json_value(payload, tokens)
        if purpose == 'content':
            return {'text': _normalize_content_text(extracted), 'title': '', 'description': '', 'item_id': '', 'updated_at': ''}
        if purpose == 'schedule':
            dt = parse_api_time(extracted)
            return {'run_at': dt.isoformat(), 'title': '', 'description': '', 'item_id': '', 'updated_at': ''}
        if isinstance(extracted, list):
            if len(extracted) > MAX_FEED_ITEMS:
                raise TaskError(f'JSON 数组超过 {MAX_FEED_ITEMS} 条上限。', 502)
            items = [_normalize_standard_item(entry, idx) for idx, entry in enumerate(extracted)]
        elif isinstance(extracted, dict):
            items = [_normalize_standard_item(extracted, 0)]
        else:
            items = [{'id': 'item-1', 'title': '', 'content': _normalize_content_text(extracted), 'run_at': '', 'description': ''}]
        return {'items': items, 'description': items[0]['description'] if items else '', 'updated_at': '', 'message': ''}

    # standard (Lingxi Feed API v1)
    envelope = _parse_standard_envelope(payload)
    if purpose == 'feed':
        return {
            'items': envelope['items'],
            'description': envelope['description'],
            'updated_at': envelope['updated_at'],
            'message': envelope['message'],
        }

    selected = _select_standard_item(envelope, source)
    if purpose == 'content':
        text = ''
        if selected and selected.get('content'):
            text = selected['content']
        elif not source.get('item_id') and source.get('item_index') is None and envelope['top_content']:
            text = envelope['top_content']
        if not text:
            raise TaskError('API 返回结果中缺少有效的发送内容。', 502)
        return {
            'text': text,
            'title': (selected.get('title') if selected else '') or envelope['top_title'],
            'description': (selected.get('description') if selected else '') or envelope['description'],
            'item_id': selected.get('id', '') if selected else '',
            'updated_at': envelope['updated_at'],
        }

    # purpose == 'schedule'
    run_at = ''
    if selected and selected.get('run_at'):
        run_at = selected['run_at']
    elif not source.get('item_id') and source.get('item_index') is None and envelope['top_run_at']:
        run_at = envelope['top_run_at']
    if not run_at:
        raise TaskError('API 返回结果中缺少精确到秒的发送时间（run_at）。', 502)
    return {
        'run_at': run_at,
        'title': (selected.get('title') if selected else '') or envelope['top_title'],
        'description': (selected.get('description') if selected else '') or envelope['description'],
        'item_id': selected.get('id', '') if selected else '',
        'updated_at': envelope['updated_at'],
    }


def _ensure_public_host(host: str, port: int) -> None:
    try:
        infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except OSError as error:
        raise TaskError('无法解析外部 API 域名，请检查网络或地址。', 502) from error
    addresses = [info[4][0] for info in infos if info and len(info) > 4 and info[4]]
    if not addresses:
        raise TaskError('外部 API 域名未返回可用网络地址。', 502)
    for raw in addresses:
        if not _is_public_ip(raw):
            raise TaskError('外部 API 域名解析到本机或内网地址，已拒绝访问。', 400)


def _request_fingerprint(source: dict) -> tuple[str, str, str]:
    body = source.get('request_body')
    canonical_body = '' if body is None else json.dumps(body, ensure_ascii=False, sort_keys=True, separators=(',', ':'))
    return (source['method'], source['url'], canonical_body)


class ContentFetchCoordinator:
    """Singleflight + short positive TTL cache for external HTTPS API fetches."""

    def __init__(self, *, session_factory=None, clock=None, now=None, ttl_seconds: float = CACHE_TTL_SECONDS):
        self._session_factory = session_factory or (lambda: requests.Session(impersonate='chrome'))
        self._clock = clock or time.monotonic
        self._now = now or (lambda: datetime.now(SHANGHAI))
        self._ttl = ttl_seconds
        self._lock = threading.Lock()
        self._cache: dict[tuple[str, str, str], tuple[float, dict]] = {}
        self._inflight: dict[tuple[str, str, str], dict] = {}

    def _evict_locked(self, now_mono: float) -> None:
        expired = [key for key, (ts, _) in self._cache.items() if now_mono - ts > self._ttl]
        for key in expired:
            self._cache.pop(key, None)
        if len(self._cache) > MAX_CACHE_ENTRIES:
            oldest = sorted(self._cache.items(), key=lambda item: item[1][0])
            for key, _ in oldest[:len(self._cache) - MAX_CACHE_ENTRIES]:
                self._cache.pop(key, None)

    def _http_fetch_once(self, source: dict, timeout_seconds: float) -> dict:
        url = source['url']
        parts = urlsplit(url)
        host = (parts.hostname or '').lower()
        port = parts.port or 443
        _ensure_public_host(host, port)

        display_url = sanitize_url_for_display(url)
        connect_timeout = min(3.0, timeout_seconds)
        started = self._clock()
        response = None
        try:
            with self._session_factory() as client:
                kwargs: dict = {
                    'headers': dict(_CLEAN_HEADERS),
                    'timeout': (connect_timeout, timeout_seconds),
                    'allow_redirects': False,
                    'stream': True,
                }
                if source['method'] == 'POST':
                    kwargs['json'] = {} if source.get('request_body') is None else source['request_body']
                response = client.request(source['method'], url, **kwargs)
                status = response.status_code
                if status in REDIRECT_STATUSES:
                    raise TaskError(f'目标 API 返回重定向（HTTP {status}），已禁止自动跳转，请填写最终 HTTPS 地址。', 502)
                if not 200 <= status < 300:
                    raise TaskError(f'API 返回 HTTP {status}（{display_url}）。', 502)

                chunks: list[bytes] = []
                total = 0
                for chunk in response.iter_content(chunk_size=8192):
                    if not chunk:
                        continue
                    total += len(chunk)
                    if total > MAX_RESPONSE_BYTES:
                        raise TaskError('API 响应体积超过 128 KB 上限，已停止接收。', 502)
                    chunks.append(chunk)
                elapsed_ms = int(round((self._clock() - started) * 1000))
                return {
                    'body': b''.join(chunks),
                    'http_status': status,
                    'elapsed_ms': max(0, elapsed_ms),
                    'fetched_at': self._now().isoformat(),
                }
        except TaskError:
            raise
        except RequestException as error:
            raise TaskError(f'API 请求失败或超时（{display_url}）。', 502) from error
        finally:
            if response is not None and hasattr(response, 'close'):
                try:
                    response.close()
                except Exception:
                    pass

    def fetch_raw(self, source: dict, *, timeout: float | None = None, cancel: threading.Event | None = None, use_cache: bool = True) -> dict:
        effective_timeout = float(source['timeout_seconds'] if timeout is None else min(timeout, source['timeout_seconds']))
        fingerprint = _request_fingerprint(source)
        leader = False
        slot = None

        with self._lock:
            now_mono = self._clock()
            self._evict_locked(now_mono)
            if use_cache:
                cached = self._cache.get(fingerprint)
                if cached is not None and now_mono - cached[0] <= self._ttl:
                    return {**cached[1], 'cache_hit': True}
                existing = self._inflight.get(fingerprint)
                if existing is not None:
                    slot = existing
                else:
                    slot = {'event': threading.Event(), 'result': None, 'error': None}
                    self._inflight[fingerprint] = slot
                    leader = True

        if not use_cache:
            raw = self._http_fetch_once(source, effective_timeout)
            return {**raw, 'cache_hit': False}

        if not leader:
            deadline = self._clock() + effective_timeout + 1.0
            while not slot['event'].is_set():
                if cancel is not None and cancel.is_set():
                    raise TaskError('任务已停止，已取消 API 获取。')
                remaining = deadline - self._clock()
                if remaining <= 0:
                    raise TaskError('等待合并的 API 请求超时。', 502)
                slot['event'].wait(min(0.1, remaining))
            if slot['error'] is not None:
                raise slot['error']
            return {**slot['result'], 'cache_hit': True}

        try:
            raw = self._http_fetch_once(source, effective_timeout)
        except Exception as error:
            slot['error'] = error if isinstance(error, TaskError) else TaskError('API 请求失败。', 502)
            with self._lock:
                if self._inflight.get(fingerprint) is slot:
                    self._inflight.pop(fingerprint, None)
            slot['event'].set()
            raise slot['error']

        slot['result'] = raw
        with self._lock:
            self._cache[fingerprint] = (self._clock(), raw)
            if self._inflight.get(fingerprint) is slot:
                self._inflight.pop(fingerprint, None)
        slot['event'].set()
        return {**raw, 'cache_hit': False}

    def resolve_content(self, source: dict, *, timeout: float | None = None, cancel: threading.Event | None = None, use_cache: bool = True) -> dict:
        raw = self.fetch_raw(source, timeout=timeout, cancel=cancel, use_cache=use_cache)
        parsed = parse_feed_response(raw['body'], source, purpose='content')
        return {
            **parsed,
            'http_status': raw['http_status'],
            'elapsed_ms': raw['elapsed_ms'],
            'fetched_at': raw['fetched_at'],
            'cache_hit': raw['cache_hit'],
        }

    def resolve_schedule(self, source: dict, *, timeout: float | None = None, cancel: threading.Event | None = None, use_cache: bool = True) -> dict:
        raw = self.fetch_raw(source, timeout=timeout, cancel=cancel, use_cache=use_cache)
        parsed = parse_feed_response(raw['body'], source, purpose='schedule')
        return {
            **parsed,
            'http_status': raw['http_status'],
            'elapsed_ms': raw['elapsed_ms'],
            'fetched_at': raw['fetched_at'],
            'cache_hit': raw['cache_hit'],
        }

    def resolve_feed(self, source: dict, *, timeout: float | None = None, cancel: threading.Event | None = None, use_cache: bool = True) -> dict:
        raw = self.fetch_raw(source, timeout=timeout, cancel=cancel, use_cache=use_cache)
        parsed = parse_feed_response(raw['body'], source, purpose='feed')
        return {
            **parsed,
            'http_status': raw['http_status'],
            'elapsed_ms': raw['elapsed_ms'],
            'fetched_at': raw['fetched_at'],
            'cache_hit': raw['cache_hit'],
        }
