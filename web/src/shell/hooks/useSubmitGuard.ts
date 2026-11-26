import { useCallback, useRef, useState } from 'react';

/**
 * Prevents double submissions during confirmation / write actions and
 * exposes `submitting` so modals can lock close controls while in flight.
 */
export function useSubmitGuard(): {
  submitting: boolean;
  run: <T>(action: () => Promise<T>) => Promise<T | undefined>;
} {
  const lockRef = useRef(false);
  const [submitting, setSubmitting] = useState(false);

  const run = useCallback(async <T,>(action: () => Promise<T>): Promise<T | undefined> => {
    if (lockRef.current) return undefined;
    lockRef.current = true;
    setSubmitting(true);
    try {
      return await action();
    } finally {
      lockRef.current = false;
      setSubmitting(false);
    }
  }, []);

  return { submitting, run };
}
