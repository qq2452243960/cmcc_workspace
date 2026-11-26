import { ApiError, apiRequest } from '../core/http';

export interface ChatAccountState {
  has_credentials: boolean;
  verified: boolean;
  phone_masked?: string;
  login_id?: string;
}

export type ChatStreamEvent =
  | { type: 'clear' }
  | { type: 'warning'; message: string }
  | { type: 'progress'; text: string }
  | { type: 'delta'; text: string }
  | { type: 'card'; kind?: string; content: unknown }
  | { type: 'done' }
  | { type: 'error'; message: string; authentication?: boolean };

export function fetchChatStatus(loginId: string): Promise<ChatAccountState> {
  const qs = loginId ? `?login_id=${encodeURIComponent(loginId)}` : '';
  return apiRequest<ChatAccountState>(`/api/status${qs}`);
}

export function selectChatLogin(id: string): Promise<ChatAccountState> {
  return apiRequest<ChatAccountState>('/api/login/select', { body: { id } });
}

export function startNewConversation(loginId: string): Promise<{ ok: boolean }> {
  return apiRequest<{ ok: boolean }>('/api/conversation/new', {
    body: { login_id: loginId },
  });
}

export async function streamChatMessage(
  payload: { message: string; login_id: string },
  signal: AbortSignal,
  onEvent: (event: ChatStreamEvent) => void,
): Promise<boolean> {
  const response = await fetch('/api/chat', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });

  if (response.headers.get('X-Workspace-Access')) {
    const next = encodeURIComponent(window.location.pathname + window.location.search);
    window.location.replace(`/access?next=${next}`);
    throw new ApiError('需要验证工作台访问密码。', response.status, 'WORKSPACE_ACCESS_REQUIRED');
  }

  if (!response.ok) {
    let message = '发送失败，请重试。';
    if ((response.headers.get('Content-Type') ?? '').includes('application/json')) {
      const data = (await response.json()) as { error?: string };
      if (data.error) message = data.error;
    }
    throw new ApiError(message, response.status);
  }

  if (!response.body) {
    throw new Error('浏览器不支持流式接收。');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let ended = false;

  const dispatchPacket = (raw: string) => {
    const lines = raw
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart());
    if (lines.length === 0) return;
    const parsed = JSON.parse(lines.join('\n')) as ChatStreamEvent;
    if (parsed.type === 'error') {
      throw new Error(parsed.message || '灵犀返回错误。');
    }
    if (parsed.type === 'done') {
      ended = true;
    }
    onEvent(parsed);
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      buffer = buffer.replace(/\r\n/g, '\n');
      let cut = buffer.indexOf('\n\n');
      while (cut >= 0) {
        dispatchPacket(buffer.slice(0, cut));
        buffer = buffer.slice(cut + 2);
        cut = buffer.indexOf('\n\n');
      }
      if (done) break;
    }
    if (buffer.trim()) {
      dispatchPacket(buffer);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }

  return ended;
}
