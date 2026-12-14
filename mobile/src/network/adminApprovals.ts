import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { allowApproval, denyApproval, describeError, fetchApprovals } from '../api/hostClient';
import { requireDeviceUnlock } from '../security/deviceAuth';
import { loadAdminAlerts } from '../storage/adminAlerts';
import type { AdminRequest, HostConfig } from '../types';

/** One poll per 3 s. The card must appear while the person is looking. */
const POLL_MS = 3000;
/** How long the answer stays on screen after a tap. */
const RESULT_MS = 2000;

export type AdminDecision = 'allow-once' | 'allow-window' | 'deny';

export type Approvals = {
  pending: AdminRequest[];
  windowSeconds: number | null;
  busy: AdminDecision | null;
  result: string | null;
  error: string | null;
  decide: (decision: AdminDecision, request: AdminRequest) => void;
};

const EMPTY: Omit<Approvals, 'decide'> = {
  pending: [],
  windowSeconds: null,
  busy: null,
  result: null,
  error: null,
};

const RESULT_TEXT: Record<AdminDecision, string> = {
  'allow-once': 'Allowed once',
  'allow-window': 'Allowed for 5 minutes',
  deny: 'Denied',
};

/**
 * Poll the host for admin requests, and send the three answers back.
 *
 * It polls only while the dashboard is on screen, the app is in the foreground,
 * the tailnet is up, and this phone shows the cards.
 */
export function useApprovals(config: HostConfig, enabled: boolean): Approvals {
  const [state, setState] = useState(EMPTY);
  const [alertsOn, setAlertsOn] = useState(true);
  const mounted = useRef(true);
  const resultTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const configRef = useRef(config);
  configRef.current = config;

  useEffect(() => {
    mounted.current = true;
    loadAdminAlerts()
      .then((on) => {
        if (mounted.current) {
          setAlertsOn(on);
        }
      })
      .catch(() => undefined);
    return () => {
      mounted.current = false;
      if (resultTimer.current) {
        clearTimeout(resultTimer.current);
      }
    };
  }, []);

  const poll = useCallback(async () => {
    try {
      const reply = await fetchApprovals(configRef.current);
      if (!mounted.current) {
        return;
      }
      setState((current) => ({
        ...current,
        pending: reply.pending,
        windowSeconds: reply.window?.secondsLeft ?? null,
      }));
    } catch {
      // A missed poll is not worth a message. The next one is 3 s away.
    }
  }, []);

  useEffect(() => {
    if (!enabled || !alertsOn) {
      setState((current) => ({ ...current, pending: [], windowSeconds: null }));
      return;
    }
    const read = () => {
      // A poll in the background is wasted work, and the host may be asleep.
      if (AppState.currentState === 'active') {
        void poll();
      }
    };
    read();
    const timer = setInterval(read, POLL_MS);
    return () => clearInterval(timer);
  }, [alertsOn, enabled, poll]);

  const decide = useCallback(
    (decision: AdminDecision, request: AdminRequest) => {
      void (async () => {
        // A locked phone cannot approve anything.
        const check = await requireDeviceUnlock(
          decision === 'deny' ? 'Deny the admin request' : 'Allow the admin request',
        );
        if (!check.ok) {
          if (!check.cancelled) {
            setState((current) => ({ ...current, error: check.message }));
          }
          return;
        }
        setState((current) => ({ ...current, busy: decision, error: null }));
        try {
          if (decision === 'deny') {
            await denyApproval(configRef.current, request.id);
          } else {
            await allowApproval(
              configRef.current,
              request.id,
              decision === 'allow-window' ? 5 : 0,
            );
          }
        } catch (error) {
          if (!mounted.current) {
            return;
          }
          setState((current) => ({
            ...current,
            busy: null,
            error: describeError(error),
          }));
          return;
        }
        if (!mounted.current) {
          return;
        }
        setState((current) => ({
          ...current,
          busy: null,
          result: RESULT_TEXT[decision],
          pending: current.pending.filter((item) => item.id !== request.id),
        }));
        if (resultTimer.current) {
          clearTimeout(resultTimer.current);
        }
        resultTimer.current = setTimeout(() => {
          if (mounted.current) {
            setState((current) => ({ ...current, result: null }));
          }
        }, RESULT_MS);
        void poll();
      })();
    },
    [poll],
  );

  return { ...state, decide };
}
