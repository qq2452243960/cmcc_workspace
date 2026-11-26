import { useCallback, useEffect, useRef } from 'react';

/**
 * Coalesces concurrent refreshes and guarantees notifications arriving mid-flight
 * (e.g. `accounts-changed`) trigger one follow-up refresh instead of being dropped.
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
      queuedRef.current = { hasPending: true, arg };
      return;
    }
    inFlightRef.current = true;
    try {
      await taskRef.current(arg);
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current && queuedRef.current.hasPending) {
        const nextArg = queuedRef.current.arg as TArg;
        queuedRef.current = { hasPending: false, arg: undefined };
        void taskRef.current(nextArg);
      }
    }
  }, []);
}
