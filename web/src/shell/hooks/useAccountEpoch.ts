import { useCallback, useEffect, useMemo, useRef } from 'react';

export interface EpochHandle {
  epoch: number;
  signal: AbortSignal;
  isCurrent: () => boolean;
}

/**
 * Tracks a monotonic request epoch + AbortController so slow responses from
 * account A never overwrite state after switching to account B.
 */
export function useAccountEpoch(): {
  begin: () => EpochHandle;
  abort: () => void;
} {
  const epochRef = useRef(0);
  const controllerRef = useRef<AbortController | null>(null);

  const abort = useCallback(() => {
    epochRef.current += 1;
    controllerRef.current?.abort();
    controllerRef.current = null;
  }, []);

  const begin = useCallback((): EpochHandle => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    epochRef.current += 1;
    const epoch = epochRef.current;
    return {
      epoch,
      signal: controller.signal,
      isCurrent: () => epochRef.current === epoch && !controller.signal.aborted,
    };
  }, []);

  useEffect(() => abort, [abort]);

  return useMemo(() => ({ begin, abort }), [begin, abort]);
}
