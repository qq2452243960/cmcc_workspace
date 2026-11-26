import { useCallback, useEffect, useRef } from 'react';

/**
 * Coalesces concurrent refreshes and guarantees notifications arriving mid-flight
 * (e.g. `accounts-changed`) trigger one follow-up refresh instead of being dropped.
 * High-priority explicit arguments (e.g. non-empty loginId or `true`) are never
 * overwritten by low-priority background poll arguments (`''`, `false`, `undefined`).
 */
export function useRefreshQueue<TArg = void>(
  task: (arg: TArg) => Promise<void>,
): (arg: TArg) => Promise<void> {
  const mountedRef = useRef(true);
  const inFlightRef = useRef(false);
  const queuedRef = useRef<{ hasPending: boolean; arg: TArg | undefined }>({
    hasPending: false,
    arg: undefined,
  });
  const taskRef = useRef(task);
  taskRef.current = task;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  return useCallback(async (arg: TArg) => {
    if (!mountedRef.current) return;
    if (inFlightRef.current) {
      if (!queuedRef.current.hasPending || Boolean(arg)) {
        queuedRef.current = { hasPending: true, arg };
      }
      return;
    }
    inFlightRef.current = true;
    let currentArg = arg;
    try {
      while (mountedRef.current) {
        try {
          await taskRef.current(currentArg);
        } catch {
          // Swallow task errors here so subsequent queued refreshes are never wedged.
        }
        if (!mountedRef.current || !queuedRef.current.hasPending) {
          break;
        }
        currentArg = queuedRef.current.arg as TArg;
        queuedRef.current = { hasPending: false, arg: undefined };
      }
    } finally {
      inFlightRef.current = false;
    }
  }, []);
}
