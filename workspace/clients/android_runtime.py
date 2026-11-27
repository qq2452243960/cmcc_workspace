"""Android foreground-service entry; all requests and task state stay on this phone."""
import hmac
import json
import logging
import os
import secrets
import threading

from werkzeug.wrappers import Request, Response

from workspace.lifecycle import start_runtime_services, stop_runtime_services

_server = None
_app = None


class AndroidMobileTokenGate:
    """Outermost WSGI middleware requiring the WebView-bound lingxi_mobile cookie."""

    def __init__(self, application, token):
        self.application = application
        self.token = token
        self._token_bytes = token.encode('utf-8') if isinstance(token, str) else b''

    def __call__(self, environ, start_response):
        values = Request(environ).cookies.getlist('lingxi_mobile')
        if (not self._token_bytes or len(values) != 1
                or not hmac.compare_digest(values[0].encode('utf-8'), self._token_bytes)):
            response = Response(
                json.dumps({'error': '请从本地工具台应用打开页面。'}, ensure_ascii=False),
                status=403,
                mimetype='application/json',
            )
            response.headers['Cache-Control'] = 'no-store'
            response.headers['X-Content-Type-Options'] = 'nosniff'
            response.headers['X-Frame-Options'] = 'DENY'
            response.headers['Content-Security-Policy'] = "default-src 'none'; frame-ancestors 'none'"
            return response(environ, start_response)
        return self.application(environ, start_response)


def install_mobile_token_gate(app, token):
    """Wrap app.wsgi_app at the outermost layer outside AccessGate and DispatcherMiddleware."""
    inner = app.wsgi_app.application if isinstance(app.wsgi_app, AndroidMobileTokenGate) else app.wsgi_app
    app.wsgi_app = AndroidMobileTokenGate(inner, token)
    return app.wsgi_app


def start(files_dir):
    global _server, _app
    os.environ['LINGXI_ANDROID'] = '1'
    os.environ['LINGXI_DATA_DIR'] = files_dir + '/workspace'
    from app import app
    from waitress import create_server
    _app = app
    token = secrets.token_urlsafe(32)
    # Guard both the root app and mounted apps outside AccessGate and DispatcherMiddleware.
    install_mobile_token_gate(app, token)
    _server = create_server(app, host='127.0.0.1', port=0, threads=32, channel_timeout=240)
    app.extensions['network_settings'].attach(_server.effective_port,[('127.0.0.1',_server.effective_port)],override='android')
    threading.Thread(target=_server.run, daemon=True, name='android-http').start()
    start_runtime_services(app)
    return json.dumps({'url': f'http://127.0.0.1:{_server.effective_port}/', 'token': token})


def stop():
    stop_runtime_services(_app, server=_server, label='移动端', logger=logging.getLogger(__name__))
