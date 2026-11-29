import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, apiRequest, copyToClipboard, resetHttpStateForTest } from '../core/http';
import { useAccountEpoch } from '../shell/hooks/useAccountEpoch';
import { useRefreshQueue } from '../shell/hooks/useRefreshQueue';
import { useSubmitGuard } from '../shell/hooks/useSubmitGuard';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resetHttpStateForTest();
  document.head.innerHTML = '';
});

describe('core http and safety hooks', () => {
  it('copies through writeText without reading the clipboard', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    expect(await copyToClipboard('test link')).toBe(true);
    expect(writeText).toHaveBeenCalledWith('test link');
  });

  it('copies the selected text inside a dialog and restores focus when clipboard access is denied', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) } });
    const dialog = document.createElement('dialog');
    dialog.open = true;
    const button = document.createElement('button');
    dialog.append(button);
    document.body.append(dialog);
    button.focus();
    const exec = vi.fn(() => {
      const field = dialog.querySelector('textarea')!;
      expect(document.activeElement).toBe(field);
      expect(field.value.slice(field.selectionStart, field.selectionEnd)).toBe('test link');
      return true;
    });
    Object.defineProperty(document, 'execCommand', { configurable: true, value: exec });
    try {
      expect(await copyToClipboard('test link')).toBe(true);
      expect(exec).toHaveBeenCalledWith('copy');
      exec.mockImplementation(() => { throw new Error('disabled'); });
      expect(await copyToClipboard('test link')).toBe(false);
      expect(document.activeElement).toBe(button);
      expect(dialog.querySelector('textarea')).toBeNull();
    } finally {
      Reflect.deleteProperty(document, 'execCommand');
      dialog.remove();
    }
  });

  it('returns friendly ApiError instead of SyntaxError on HTML 500 response', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('<!doctype html><html>500</html>', {
        status: 500,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      }),
    );

    await expect(apiRequest('/api/lingxi/tasks')).rejects.toMatchObject({
      name: 'ApiError',
      status: 500,
      code: 'NON_JSON_RESPONSE',
    });
  });

  it('parses structured JSON errors without losing error code or retry_after', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ error: '请求频繁', code: '-800', retry_after: 60 }), {
        status: 429,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    let caught: unknown;
    try {
      await apiRequest('/api/test');
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).code).toBe('-800');
    expect((caught as ApiError).retryAfter).toBe(60);
  });

  it('queues notifications arriving mid-flight instead of dropping them', async () => {
    let releaseFirst!: () => void;
    let calls = 0;
    const { result } = renderHook(() =>
      useRefreshQueue(async () => {
        calls += 1;
        if (calls === 1) {
          await new Promise<void>((resolve) => {
            releaseFirst = resolve;
          });
        }
      }),
    );

    const first = result.current();
    const second = result.current();
    const third = result.current();
    expect(calls).toBe(1);

    await act(async () => {
      releaseFirst();
      await Promise.all([first, second, third]);
    });
    expect(calls).toBe(2);
  });

  it('aborts prior epoch when switching accounts A -> B', () => {
    const { result } = renderHook(() => useAccountEpoch());
    const epochA = result.current.begin();
    expect(epochA.isCurrent()).toBe(true);
    const epochB = result.current.begin();
    expect(epochA.signal.aborted).toBe(true);
    expect(epochA.isCurrent()).toBe(false);
    expect(epochB.isCurrent()).toBe(true);
  });

  it('prevents double submission while in flight', async () => {
    let finish!: () => void;
    let runs = 0;
    const { result } = renderHook(() => useSubmitGuard());

    let p1!: Promise<string | undefined>;
    let p2!: Promise<string | undefined>;
    await act(async () => {
      p1 = result.current.run(async () => {
        runs += 1;
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
        return 'ok';
      });
      p2 = result.current.run(async () => {
        runs += 1;
        return 'duplicate';
      });
    });

    expect(runs).toBe(1);
    expect(result.current.submitting).toBe(true);

    await act(async () => {
      finish();
      expect(await p1).toBe('ok');
      expect(await p2).toBeUndefined();
    });
    expect(result.current.submitting).toBe(false);
  });
});
