"""CMLIVE task login, actual media playback and official progress reporting."""
import base64
from contextlib import contextmanager
from ipaddress import ip_address
import json
import os
import socket
import subprocess
import time
from urllib.parse import parse_qs, urljoin, urlsplit

from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from cryptography.hazmat.primitives.padding import PKCS7

from workspace.accounts.login import AppLoginSession, AppLoginError
from workspace.accounts.tokens import APP_AUTH_FAILURE_CODES, APP_TOKEN_PATH as APP_TOKEN, fetch_big_net_token
from workspace.http_transport import requests
from recharge.cmcc import APP_UA
from .client import CheckinError


ORIGIN = 'https://v.cmcc-cs.cn'
API = ORIGIN + '/cmlive/api/'
ENTRY = ORIGIN + '/cmlive/live/feed'
SCOPE = 'checkin:cmlive'
VIDEO_TASKS = {
    '看精彩视频': ('10', '2', 'v.cmcc-cs.cn', '/cmlive/live/feed'),
    '看直播0元领会员': ('10', '3', 'v.cmcc-cs.cn', '/cmlive/live/room'),
}
LIVE_MEDIA_HOST_SUFFIXES = ('.cmcc-cs.cn', '.10086.cn', '.migucloud.com', '.miguvideo.com')
MAX_MEDIA_REDIRECTS = 3
MEDIA_REDIRECT_STATUSES = frozenset({301, 302, 303, 307, 308})


def _valid_live_media_url(url):
    if not isinstance(url, str) or not 0 < len(url) <= 4096:
        return False
    if any(ord(char) <= 0x20 or ord(char) == 0x7f or char.isspace() for char in url):
        return False
    try:
        parts = urlsplit(url)
        port = parts.port
    except ValueError:
        return False
    host = (parts.hostname or '').lower()
    if (parts.scheme != 'https' or parts.username is not None or parts.password is not None
            or port not in (None, 443) or not host):
        return False
    try:
        ip_address(host)
        return False
    except ValueError:
        pass
    return any(host == suffix[1:] or host.endswith(suffix) for suffix in LIVE_MEDIA_HOST_SUFFIXES)


def _ensure_public_media_host(host):
    try:
        infos = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    except OSError as error:
        raise CheckinError('无法解析官方媒体服务器地址。', 'VIDEO_CONTENT_UNAVAILABLE') from error
    addresses = [info[4][0] for info in infos if info and len(info) > 4 and info[4]]
    if not addresses:
        raise CheckinError('官方媒体服务器未返回可用网络地址。', 'VIDEO_CONTENT_UNAVAILABLE')
    for raw in addresses:
        try:
            ip = ip_address(str(raw).split('%', 1)[0])
        except ValueError as error:
            raise CheckinError('官方媒体服务器返回了无效网络地址。', 'VIDEO_CONTENT_UNAVAILABLE') from error
        if not ip.is_global or ip.is_multicast:
            raise CheckinError('官方媒体地址解析到非公网地址，已拒绝播放。', 'VIDEO_CONTENT_UNAVAILABLE')


def _resolve_safe_media_url(url):
    current = url
    if not _valid_live_media_url(current):
        raise CheckinError('官方媒体地址不在受信任的 HTTPS 域名范围内。', 'VIDEO_CONTENT_UNAVAILABLE')
    with requests.Session(impersonate='chrome', headers={'User-Agent': APP_UA}) as client:
        for hop in range(MAX_MEDIA_REDIRECTS + 1):
            _ensure_public_media_host(urlsplit(current).hostname)
            try:
                response = client.get(
                    current,
                    headers={'Range': 'bytes=0-0'},
                    timeout=(5, 10),
                    allow_redirects=False,
                    stream=True,
                )
            except requests.RequestsError as error:
                raise CheckinError('官方媒体地址核验失败，未开始播放。', 'PLAYBACK_INCOMPLETE') from error
            try:
                status = response.status_code
                headers = getattr(response, 'headers', {}) or {}
                location = (next((v for k, v in headers.items() if str(k).lower() == 'location'), None)
                            if hasattr(headers, 'items') else None)
            finally:
                if hasattr(response, 'close'):
                    response.close()
            if status in MEDIA_REDIRECT_STATUSES:
                if hop >= MAX_MEDIA_REDIRECTS:
                    raise CheckinError('官方媒体地址重定向次数过多，已拒绝播放。', 'VIDEO_CONTENT_UNAVAILABLE')
                if (not isinstance(location, str) or not location
                        or any(ord(char) <= 0x20 or ord(char) == 0x7f or char.isspace() for char in location)):
                    raise CheckinError('官方媒体重定向目标地址无效。', 'VIDEO_CONTENT_UNAVAILABLE')
                next_url = urljoin(current, location)
                if not _valid_live_media_url(next_url):
                    raise CheckinError('官方媒体重定向目标不在受信任的 HTTPS 域名范围内。', 'VIDEO_CONTENT_UNAVAILABLE')
                current = next_url
                continue
            return current
    raise CheckinError('官方媒体地址重定向次数过多，已拒绝播放。', 'VIDEO_CONTENT_UNAVAILABLE')


def play_media(url, seconds, *, loop=False, stopped=None):
    url = _resolve_safe_media_url(url)
    check_stopped = stopped or (lambda: False)
    if os.environ.get('LINGXI_ANDROID') == '1':
        from threading import Event
        from java import jclass, dynamic_proxy
        player = jclass('android.media.MediaPlayer')()
        prepared = Event()
        failed = []
        try:
            player.setVolume(0, 0)
            player.setDataSource(url)
            if loop:
                player.setLooping(True)
            if hasattr(player, 'prepareAsync') and hasattr(player, 'setOnPreparedListener'):
                class _Prepared(dynamic_proxy(jclass('android.media.MediaPlayer$OnPreparedListener'))):
                    def onPrepared(self, _mp):
                        prepared.set()
                class _Error(dynamic_proxy(jclass('android.media.MediaPlayer$OnErrorListener'))):
                    def onError(self, _mp, what, extra):
                        failed.append((what, extra))
                        prepared.set()
                        return True
                player.setOnPreparedListener(_Prepared())
                player.setOnErrorListener(_Error())
                player.prepareAsync()
                prepare_deadline = time.monotonic() + 20
                while not prepared.wait(0.2):
                    if check_stopped():
                        raise CheckinError('视频任务已停止，未提交完成记录。', 'STOPPED', 409)
                    if time.monotonic() >= prepare_deadline:
                        raise CheckinError('视频加载超时，未提交完成记录。', 'PLAYBACK_INCOMPLETE')
                if failed:
                    raise CheckinError('视频加载失败，未提交完成记录。', 'PLAYBACK_INCOMPLETE')
            else:
                player.prepare()
            player.start()
            wall_start = time.monotonic()
            previous = played = 0
            deadline = wall_start + seconds + (30 if loop else 5)
            while (played < seconds * 1000 or time.monotonic() - wall_start < seconds) and time.monotonic() < deadline:
                if check_stopped():
                    raise CheckinError('视频任务已停止，未提交完成记录。', 'STOPPED', 409)
                position = player.getCurrentPosition()
                if position >= previous:
                    played += position - previous
                elif previous - position >= 500:
                    duration = player.getDuration()
                    if duration > previous:
                        played += duration - previous + position
                previous = position
                time.sleep(0.2)
            if played < seconds * 1000 or time.monotonic() - wall_start < seconds:
                raise CheckinError('视频未实际播放到要求的时长。', 'PLAYBACK_INCOMPLETE')
            return {'played_seconds': played / 1000, 'player': 'MediaPlayer'}
        finally:
            player.release()
    try:
        from imageio_ffmpeg import get_ffmpeg_exe
    except ImportError as error:
        raise CheckinError('此客户端缺少视频播放组件，任务尚未完成。', 'PLAYBACK_UNAVAILABLE') from error
    command = [
        get_ffmpeg_exe(), '-nostdin', '-v', 'error', '-protocol_whitelist', 'https,tls,tcp,crypto',
        '-re', *(['-stream_loop', '-1'] if loop else []), '-i', url,
        '-t', str(seconds), '-map', '0:v:0', '-an', '-progress', 'pipe:1',
        '-nostats', '-f', 'null', '-',
    ]
    creationflags = subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0
    started = time.monotonic()
    if stopped is None and not loop:
        try:
            result = subprocess.run(
                command, capture_output=True, text=True, encoding='utf8', errors='replace',
                timeout=seconds + 30, creationflags=creationflags,
            )
        except (OSError, subprocess.TimeoutExpired) as error:
            raise CheckinError('视频播放未完成，尚未提交任务完成记录。', 'PLAYBACK_INCOMPLETE') from error
        output, returncode = result.stdout, result.returncode
    else:
        try:
            process = subprocess.Popen(
                command, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                text=True, encoding='utf-8', errors='replace', creationflags=creationflags,
            )
        except OSError as error:
            raise CheckinError('视频播放未完成，尚未提交任务完成记录。', 'PLAYBACK_INCOMPLETE') from error
        try:
            while True:
                if check_stopped():
                    raise CheckinError('视频任务已停止，未提交完成记录。', 'STOPPED', 409)
                if time.monotonic() - started > seconds + 30:
                    raise CheckinError('视频播放超时，未提交完成记录。', 'PLAYBACK_INCOMPLETE')
                try:
                    output, _ = process.communicate(timeout=0.5)
                    break
                except subprocess.TimeoutExpired:
                    continue
            returncode = process.returncode
        finally:
            if process.poll() is None:
                process.kill()
                process.communicate()
    progress = dict(line.split('=', 1) for line in output.splitlines() if '=' in line)
    played = float(progress.get('out_time_us', '0')) / 1000000
    frames = int(progress.get('frame', '0'))
    if returncode or not frames or played < seconds or time.monotonic() - started < seconds:
        raise CheckinError('视频未实际播放到要求的时长。', 'PLAYBACK_INCOMPLETE')
    return {'played_seconds': played, 'frames': frames}


class CheckinVideo:
    def __init__(self, credentials, cache, *, player=play_media, recover=None):
        self.credentials, self.cache, self.player = credentials, cache, player
        self.recover = recover

    def _call(self, client, method, path, body=None, *, writing=False):
        try:
            response = client.request(method, API + path,
                **({'json': body or {}} if method == 'POST' else {'params': body or {}}),
                timeout=(10, 25), allow_redirects=False)
        except requests.RequestsError as error:
            raise CheckinError('视频服务连接中断，请核对官方进度。', 'RESULT_UNCERTAIN' if writing else 'UPSTREAM_NETWORK',
                               uncertain=writing) from error
        try:
            value = response.json()
        except ValueError as error:
            raise CheckinError('视频服务响应格式异常。', 'UPSTREAM_FORMAT', uncertain=writing) from error
        if not isinstance(value, dict):
            raise CheckinError('视频服务响应格式异常。', 'UPSTREAM_FORMAT', uncertain=writing)
        if response.status_code == 401 or str(value.get('rtnCode')) == '401':
            if not writing and hasattr(client, '_credential_binding') and self.cache.recover(client):
                return self._call(client, method, path, body)
            raise CheckinError('视频活动会话需要恢复，请重新查询。', 'VIDEO_LOGIN_REQUIRED', 401, uncertain=writing)
        if response.status_code != 200 or str(value.get('rtnCode')) != '0':
            raise CheckinError('视频服务未确认本次操作，请核对官方进度。', 'VIDEO_REJECTED', uncertain=writing)
        return value.get('object')

    @contextmanager
    def _session(self):
        snapshot = self.credentials()
        with requests.Session(impersonate='chrome', headers={
                'User-Agent': APP_UA, 'Origin': ORIGIN, 'Referer': ENTRY}) as client:
            identity_recovered = False
            def initialize():
                nonlocal identity_recovered
                latest = self.credentials()
                if latest['phone'] != snapshot['phone']:
                    raise CheckinError('账号已变更，请重新查询。', 'ACCOUNT_MISMATCH', 409)
                flow = AppLoginSession.from_credentials(latest)
                try:
                    code, ticket, _ = fetch_big_net_token(flow, source_id='017027', url=ENTRY, phone=snapshot['phone'])
                except AppLoginError as error:
                    raise CheckinError('视频活动换票失败，请重新查询。', 'VIDEO_LOGIN_REQUIRED', 401) from error
                if code in APP_AUTH_FAILURE_CODES and self.recover is not None and not identity_recovered:
                    identity_recovered = True
                    try:
                        self.recover(latest)
                    except AppLoginError as error:
                        raise CheckinError('该号码的 APP 身份未能恢复，请在账号管理重新登录。',
                                           'VIDEO_LOGIN_REQUIRED', 401) from error
                    return initialize()
                if code != '000000' or not ticket:
                    safe = code if code.isalnum() and len(code) <= 20 else 'unknown'
                    raise CheckinError(f'官方视频换票未完成（{safe}）。', 'VIDEO_LOGIN_REQUIRED', 401)
                token = self._call(client, 'POST', 'user/auth/cmpassLoginByCmToken',
                                   {'cmpassToken': ticket})
                if not isinstance(token, str) or not token:
                    raise CheckinError('视频登录响应无效。', 'UPSTREAM_FORMAT')
                client.headers['Authorization'] = token
                return {'phone_verified': False}
            self.cache.connect(SCOPE, snapshot, client, initialize, headers=('Authorization',))
            user = self._call(client, 'GET', 'user/auth/getCurrentUserInfoNew')
            decoder = Cipher(algorithms.AES(b'1234123412ABCDEF'),
                             modes.CBC(b'ABCDEF1234123412')).decryptor()
            raw = decoder.update(base64.b64decode(user['phone'])) + decoder.finalize()
            unpadder = PKCS7(128).unpadder()
            phone = (unpadder.update(raw) + unpadder.finalize()).decode()
            if phone != snapshot['phone']:
                raise CheckinError('视频活动账号不一致。', 'ACCOUNT_MISMATCH', 409)
            self.cache.sync(client, data={'phone_verified': True})
            yield client, user

    def complete(self, task, info, *, before_submit):
        with self._session() as (client, user):
            detail = self._call(client, 'POST', 'advert/signIn/getOneTaskInfo',
                                {'taskToken': info['taskToken']})['data']
            if str(detail['status']) in {'1', '2'}:
                return []
            seconds = float(detail['scanTime'])
            if str(detail['status']) != '0' or not 0 < seconds <= 30:
                raise CheckinError('官方视频任务要求已变化。', 'TASK_CHANGED', 409)
            query = parse_qs(urlsplit(task['jumpUrl']).query)
            if task['taskName'] == '看直播0元领会员':
                room_id, channel = query['id'][0], query['cmliveChannelId'][0]
                room = self._call(client, 'POST', 'room/front/roomBeat', {
                    'password': '', 'roomId': room_id, 'channelId': channel, 'sourceApp': ''})
                status = str(room['status'])
                url = room.get('playbackUrl') if status == '6' else room.get('pullUrl')
                playback = []
                try:
                    if status not in {'1', '2', '6'} or not _valid_live_media_url(url):
                        raise CheckinError('官方直播间当前没有可播放的直播或回放。', 'VIDEO_CONTENT_UNAVAILABLE')
                    playback.append({'room_id': room_id, 'replay': status == '6', **self.player(url, seconds)})
                finally:
                    try:
                        self._call(client, 'POST', 'room/front/leaveRoom', {'roomId': room_id, 'channelId': channel})
                    except CheckinError:
                        if playback:
                            playback[0]['room_leave_confirmed'] = False
                return self._finish(client, detail, playback, before_submit)
            payload = {
                'applyChannel': query['cmliveChannelId'][0],
                'belongChannelId': query['belongChannelId'][0],
                'collectId': int(query['collectId'][0]),
                'provinceCode': user['provinceCode'], 'cityCode': user['cityCode'],
                'userInfo': {'historyVideos': [], 'provinceCode': user['provinceCode'],
                    'cityCode': user['cityCode'], 'tagId': '', 'videoId': '',
                    'videoType': '', 'seeTime': '', 'totalTime': ''},
                'recommendPage': 1, 'recommendNum': 10, 'recSwitch': 1,
                'abVersion': '', 'timestamp': int(time.time() * 1000),
                'servNumber': base64.b64decode(user['phone']).hex().upper(), 'careVersion': 1,
            }
            feed = self._call(client, 'POST', 'video/video/mixFeedList', payload)
            clips = [clip for clip in feed['feedVideoList']
                     if str(clip.get('videoSource')) == '0'
                     and clip.get('videoUrl', '').startswith('https://activity.cmcc-cs.cn/')
                     and _valid_live_media_url(clip.get('videoUrl'))][:4]
            if len(clips) != 4:
                raise CheckinError('未取得任务需要的四个可播放视频。', 'VIDEO_CONTENT_UNAVAILABLE')
            playback = []
            for clip in clips:
                playback.append({'clip_id': clip['id'], **self.player(clip['videoUrl'], seconds)})
            return self._finish(client, detail, playback, before_submit)

    def _finish(self, client, detail, playback, before_submit):
        before_submit()
        result = self._call(client, 'POST', 'advert/signIn/openFinish',
                            {'cToken': detail['cToken']}, writing=True)
        if not isinstance(result, dict) or not result.get('data'):
            raise CheckinError('官方尚未确认视频任务完成。', 'RESULT_UNCERTAIN', 409, uncertain=True)
        return playback
