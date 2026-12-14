import { useCallback, useEffect, useRef, useState } from 'react';

import {
  allowApproval,
  cancelWindow as cancelWindowOnHost,
  denyApproval,
  describeError,
  fetchApprovals,
} from '../api/hostClient';
import { requireDeviceUnlock } from '../security/deviceAuth';
import { loadAdminAlerts } from '../storage/adminAlerts';
import { loadAdminKey } from '../storage/adminKey';
import type { AdminRequest, HostConfig } from '../types';

/** One poll per 3 s. The card must appear while the person is looking. */
const POLL_MS = 3000;
/** How long the answer stays on screen after a tap. */
const RESULT_MS = 2000;

export type AdminDecision = 'allow-once' | 'allow-window' | 'deny';

export type Approvals = {
  pending: AdminRequest[];
  windowSeconds: number | null;
  /** True when this phone holds the sudo password an allow needs. */
  hasPassword: boolean;
  busy: AdminDecision | null;
  result: string | null;
  error: string | null;
  /** True while the phone is ending the five-minute window. */
  cancelling: boolean;
  /** `fromShade` means a button in the notification shade sent it. */
  decide: (decision: AdminDecision, request: AdminRequest, fromShade?: boolean) => void;
  /** End the five-minute window now, before its time runs out. */
  cancelWindow: () => void;
};

const EMPTY: Omit<Approvals, 'decide' | 'cancelWindow'> = {
  pending: [],
  windowSeconds: null,
  hasPassword: false,
  busy: null,
  result: null,
  error: null,
  cancelling: false,
};

const RESULT_TEXT: Record<AdminDecision, string> = {
  'allow-once': 'Allowed once',
  'allow-window': 'Allowed for 5 minutes',
  deny: 'Denied',
};

/**
 * Poll the host for admin requests, and send the three answers back.
 *
 * It polls while the dashboard is mounted, the tailnet is up, and this phone
 * shows the cards. It keeps polling in the background: that is how a request
 * reaches the notification shade while the app is away.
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
    loadAdminKey()
      .then((key) => {
        if (mounted.current) {
          setState((current) => ({ ...current, hasPassword: key !== null }));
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
        // A good poll means the host is talking to us again, and a failure
        // from an earlier request no longer helps anyone.
        error: current.busy ? current.error : null,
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
      // A request lives for 60 s, so the shade needs the poll in the background
      // too. The host is on the tailnet with this phone, so it is awake.
      void poll();
    };
    read();
    const timer = setInterval(read, POLL_MS);
    return () => clearInterval(timer);
  }, [alertsOn, enabled, poll]);

  const decide = useCallback(
    (decision: AdminDecision, request: AdminRequest, fromShade = false) => {
      void (async () => {
        // Only an allow unlocks the phone. A deny stops the command and gives
        // nothing away, so it takes one tap and no biometric prompt. A button
        // in the shade has no dialog to open over another app, and the shade
        // only shows it on an unlocked phone, so that tap is the answer.
        if (decision !== 'deny' && !fromShade) {
          const check = await requireDeviceUnlock('Allow the admin request');
          if (!check.ok) {
            if (!check.cancelled) {
              setState((current) => ({ ...current, error: check.message }));
            }
            return;
          }
        }
        setState((current) => ({ ...current, busy: decision, error: null }));
        try {
          if (decision === 'deny') {
            await denyApproval(configRef.current, request.id);
          } else {
            // The laptop keeps no password, so an allow has to carry one.
            const password = await loadAdminKey();
            if (!password) {
              setState((current) => ({
                ...current,
                busy: null,
                error: 'No admin password on this phone. Add it in Settings.',
              }));
              return;
            }
            await allowApproval(
              configRef.current,
              request.id,
              decision === 'allow-window' ? 5 : 0,
              password,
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

  const endWindow = useCallback(() => {
    void (async () => {
      // Stopping an allowance grants nothing, so it takes no phone unlock.
      setState((current) =>
        current.cancelling ? current : { ...current, cancelling: true, error: null },
      );
      try {
        await cancelWindowOnHost(configRef.current);
      } catch (error) {
        if (mounted.current) {
          setState((current) => ({
            ...current,
            cancelling: false,
            error: describeError(error),
          }));
        }
        return;
      }
      if (!mounted.current) {
        return;
      }
      // The window is gone, so the line goes at once, not at the next poll.
      setState((current) => ({
        ...current,
        cancelling: false,
        windowSeconds: null,
        result: 'Allow window stopped',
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
  }, [poll]);

  return { ...state, decide, cancelWindow: endWindow };
}
