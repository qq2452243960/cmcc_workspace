"""Shared China Mobile APP getBigNetToken SSO ticket helper."""
import json

APP_TOKEN_PATH = '/leadeon-abilityopen-biz/BN/obtainToken/getBigNetToken'
APP_AUTH_FAILURE_CODES = frozenset(('400007', '400009', '410000', '420000'))


def fetch_big_net_token(flow, *, source_id, url, phone):
    """Request an APP getBigNetToken ticket and extract (ret_code, token, raw_response)."""
    _, response, _ = flow.call(APP_TOKEN_PATH, {
        'sourceId': source_id,
        'url': url,
        'cellNum': phone,
    })
    code = str(response.get('retCode', 'unknown'))
    token = ''
    if code == '000000':
        body = response.get('rspBody')
        if isinstance(body, str):
            try:
                body = json.loads(body)
            except ValueError:
                body = None
        if isinstance(body, dict) and isinstance(body.get('token'), str):
            token = body['token']
    return code, token, response
