import {
  ApiError,
  apiRequest,
  checkWorkspaceResponseHeaders,
  getWorkspaceCsrfToken,
  handleWorkspaceCsrfRejected,
} from '../core/http';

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

export interface LingxiInstantBatchItem {
  login_id: string;
  account_name: string;
  phone_masked: string;
  status: 'waiting' | 'preparing' | 'receiving' | 'success' | 'failed' | 'cancelled' | string;
  sent_at: string | null;
  finished_at: string | null;
  text: string;
  cards: string[];
  truncated: boolean;
  error: string;
}

export interface LingxiInstantBatch {
  id: string;
  state: 'running' | 'stopping' | 'completed' | 'partial' | 'failed' | 'cancelled' | 'interrupted' | string;
  title: string;
  content: string;
  description: string;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
  total: number;
  waiting_count: number;
  sending_count: number;
  success_count: number;
  failed_count: number;
  cancelled_count: number;
  items: LingxiInstantBatchItem[];
}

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

export function startLingxiChatBatch(payload: {
  login_ids: string[];
  content: string;
  title?: string;
  description?: string;
}): Promise<{ batch: LingxiInstantBatch; message: string }> {
  return apiRequest<{ batch: LingxiInstantBatch; message: string }>('/api/lingxi/chat/batch/start', {
    method: 'POST',
    body: payload,
  });
}

export function fetchLingxiChatBatch(
  batchId: string,
  signal?: AbortSignal,
): Promise<{ batch: LingxiInstantBatch }> {
  return apiRequest<{ batch: LingxiInstantBatch }>(
    `/api/lingxi/chat/batch/${encodeURIComponent(batchId)}`,
    { signal },
  );
}

export function stopLingxiChatBatch(
  batchId: string,
): Promise<{ batch: LingxiInstantBatch; message: string }> {
  return apiRequest<{ batch: LingxiInstantBatch; message: string }>(
    `/api/lingxi/chat/batch/${encodeURIComponent(batchId)}/stop`,
    { method: 'POST', body: {} },
  );
}

export async function streamChatMessage(
  payload: { message: string; login_id: string },
  signal: AbortSignal,
  onEvent: (event: ChatStreamEvent) => void,
): Promise<boolean> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const csrfToken = await getWorkspaceCsrfToken();
  if (csrfToken) {
    headers['X-CSRF-Token'] = csrfToken;
  }
  const response = await fetch('/api/chat', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify(payload),
    signal,
  });

  checkWorkspaceResponseHeaders(response);

  if (!response.ok) {
    let message = '发送失败，请重试。';
    let code = '';
    if ((response.headers.get('Content-Type') ?? '').includes('application/json')) {
      try {
        const data = (await response.json()) as { error?: string; code?: string };
        if (data.error) message = data.error;
        if (typeof data.code === 'string') code = data.code;
      } catch {
        // Non-JSON error body
      }
    }
    if (response.status === 403 && code === 'CSRF_REJECTED') {
      handleWorkspaceCsrfRejected();
    }
    throw new ApiError(message, response.status, code);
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
