"""Sign business-test clients in through the real workspace login endpoint.

Access-boundary tests import app.create_app directly to exercise anonymous users.
"""
from flask.testing import FlaskClient

from app import create_app as create_workspace_app

PASSWORD = 'business-test-password'
_SAFE_METHODS = frozenset(('GET', 'HEAD', 'OPTIONS'))


def _has_csrf_header(headers) -> bool:
    if not headers:
        return False
    items = headers.items() if isinstance(headers, dict) else headers
    return any(str(k).lower() == 'x-csrf-token' for k, _ in items)


def _header_host(headers) -> str:
    if not headers:
        return ''
    items = headers.items() if isinstance(headers, dict) else headers
    for k, v in items:
        if str(k).lower() == 'host':
            return str(v)
    return ''


class SignedInWorkspaceClient(FlaskClient):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self._csrf_tokens: dict[tuple[str, str], str] = {}
        response = self.post('/api/access/login', json={'password': PASSWORD})
        if response.status_code != 200:
            raise AssertionError('Business test could not sign in to the workspace')

    def workspace_csrf_token(self, *, base_url=None, environ_overrides=None, headers=None) -> str:
        host_header = _header_host(headers)
        cache_key = (base_url or '', host_header)
        cached = self._csrf_tokens.get(cache_key)
        if cached:
            return cached
        req_kwargs = {}
        if base_url is not None:
            req_kwargs['base_url'] = base_url
        if environ_overrides is not None:
            req_kwargs['environ_overrides'] = environ_overrides
        if host_header:
            req_kwargs['headers'] = {'Host': host_header}
        resp = super().open('/api/csrf', method='GET', **req_kwargs)
        token = (resp.get_json(silent=True) or {}).get('csrf_token', '') if resp.status_code == 200 else ''
        if token:
            self._csrf_tokens[cache_key] = token
        return token

    def open(self, *args, **kwargs):
        attach_csrf = kwargs.pop('csrf', True)
        method = str(kwargs.get('method') or 'GET').upper()
        path = args[0] if args else kwargs.get('path', '')
        path_str = path if isinstance(path, str) else ('' if isinstance(path, dict) else getattr(path, 'path', ''))
        is_recharge = path_str == '/recharge' or path_str.startswith('/recharge/')
        if attach_csrf and method not in _SAFE_METHODS and not is_recharge:
            headers = kwargs.get('headers')
            if not _has_csrf_header(headers):
                token = self.workspace_csrf_token(
                    base_url=kwargs.get('base_url'),
                    environ_overrides=kwargs.get('environ_overrides'),
                    headers=headers,
                )
                if token:
                    if headers is None:
                        kwargs['headers'] = {'X-CSRF-Token': token}
                    elif isinstance(headers, dict):
                        kwargs['headers'] = {**headers, 'X-CSRF-Token': token}
                    else:
                        kwargs['headers'] = [*headers, ('X-CSRF-Token', token)]
        return super().open(*args, **kwargs)


def create_app(**kwargs):
    app = create_workspace_app(**kwargs)
    app.extensions['access_security'].set_password(PASSWORD, PASSWORD)
    app.test_client_class = SignedInWorkspaceClient
    return app
