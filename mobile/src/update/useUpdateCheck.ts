import { useCallback, useEffect, useRef, useState } from 'react';

import { checkForUpdate, checkForUpdateOnceADay, type UpdateInfo } from './updater';

type Options = {
  /** Run the daily check only after the app is open and unlocked. */
  enabled: boolean;
};

export type UpdateState = {
  update: UpdateInfo | null;
  checking: boolean;
  message: string | null;
  checkNow: () => Promise<UpdateInfo | null>;
  dismiss: () => void;
};

export function useUpdateCheck({ enabled }: Options): UpdateState {
  const [update, setUpdate] = useState<UpdateInfo | null>(null);
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const running = useRef(false);

  const run = useCallback(async (daily: boolean) => {
    if (running.current) {
      return null;
    }
    running.current = true;
    setChecking(true);
    setMessage(null);
    try {
      const found = daily ? await checkForUpdateOnceADay() : await checkForUpdate();
      if (found) {
        setUpdate(found);
      }
      return found;
    } catch {
      // A failed check is quiet. The next open tries again.
      return null;
    } finally {
      running.current = false;
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    if (!enabled) {
      return;
    }
    void run(true);
  }, [enabled, run]);

  const checkNow = useCallback(async () => {
    const found = await run(false);
    setMessage(found ? null : 'Latch is up to date.');
    return found;
  }, [run]);

  const dismiss = useCallback(() => setUpdate(null), []);

  return { update, checking, message, checkNow, dismiss };
}
