import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchStarDayStatus, openStarDayPage } from '../../api/starDay';
import type { StarDayStatusResponse } from '../../api/starDay';
import { WORKSPACE_EVENTS, subscribeWindowEvents } from '../../core/events';
import { useRefreshQueue } from '../../shell/hooks/useRefreshQueue';
import { useVisibilityPoll } from '../../shell/hooks/useVisibilityPoll';

export interface StarDayFeedback {
  type: 'success' | 'error';
  text: string;
}

export function useStarDayData() {
  const [model, setModel] = useState<StarDayStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [feedback, setFeedback] = useState<StarDayFeedback | null>(null);
  const workingRef = useRef(false);

  const setWorkingSync = useCallback((next: boolean) => {
    workingRef.current = next;
    setWorking(next);
  }, []);

  // F-02: /open is called ONLY when openPage=true (initial mount / explicit user refresh)
  const refresh = useRefreshQueue<boolean>(async (openPage = false) => {
    try {
      if (openPage) await openStarDayPage();
      const data = await fetchStarDayStatus();
      setModel(data);
    } catch (error) {
      setFeedback({
        type: 'error',
        text: error instanceof Error ? error.message : '星动日状态读取失败。',
      });
    } finally {
      setLoading(false);
    }
  });

  useEffect(() => {
    void refresh(true);
    return subscribeWindowEvents([WORKSPACE_EVENTS.accountsChanged, 'focus'], () => {
      void refresh(false);
    });
  }, [refresh]);

  useVisibilityPoll(() => {
    if (!workingRef.current) void refresh(false);
  }, 5000);

  const runLocked = useCallback(
    async (action: () => Promise<void>) => {
      if (workingRef.current) return;
      setWorkingSync(true);
      try {
        await action();
      } finally {
        setWorkingSync(false);
      }
    },
    [setWorkingSync],
  );

  const mutate = useCallback(
    async (action: () => Promise<void>, refreshAfter = true) => {
      await runLocked(async () => {
        try {
          await action();
          if (refreshAfter) await refresh(false);
        } catch (error) {
          setFeedback({
            type: 'error',
            text: error instanceof Error ? error.message : '操作失败。',
          });
        }
      });
    },
    [refresh, runLocked],
  );

  return {
    model,
    setModel,
    loading,
    working,
    feedback,
    setFeedback,
    refresh,
    mutate,
    runLocked,
  };
}
