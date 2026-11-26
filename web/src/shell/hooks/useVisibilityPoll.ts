import { useEffect, useRef } from 'react';

/**
 * Polls strictly while the document is visible and `enabled` is true.
 * Guarantees one clean timer per mounted view and full cleanup on unmount.
 */
export function useVisibilityPoll(
  callback: () => void,
  intervalMs: number,
  enabled = true,
): void {
  const cbRef = useRef(callback);
  cbRef.current = callback;

  useEffect(() => {
    if (!enabled || intervalMs <= 0) return undefined;
    const timer = window.setInterval(() => {
      if (!document.hidden) {
        cbRef.current();
      }
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs, enabled]);
}
