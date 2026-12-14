import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import type { AdminDecision } from '../network/adminApprovals';
import { folderLabel } from '../network/adminApprovalView';
import type { AdminRequest } from '../types';
import {
  askForPermission,
  clearRequest,
  notificationsAvailable,
  onRequestAction,
  showRequest,
} from './latchNotify';

/** The short line the shade shows: the command sudo will run. */
function commandLine(request: AdminRequest): string {
  const argv = request.argv.join(' ');
  return `${request.user}: ${argv}`.slice(0, 220);
}

/**
 * Put each waiting sudo request in the phone's notification shade while Latch is
 * away, with Allow and Deny on it.
 *
 * The app answers from the shade through its own JavaScript, because only the
 * app can read the sudo password and reach the host.
 */
export function useRequestNotifications(
  pending: AdminRequest[],
  onDecide: (decision: AdminDecision, request: AdminRequest, fromShade: boolean) => void,
): void {
  const [active, setActive] = useState(AppState.currentState === 'active');
  const shown = useRef(new Map<string, AdminRequest>());
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  const decideRef = useRef(onDecide);
  decideRef.current = onDecide;

  useEffect(() => {
    if (!notificationsAvailable) {
      return;
    }
    void askForPermission();
  }, []);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      const nowActive = state === 'active';
      setActive(nowActive);
      if (nowActive) {
        // The person is looking at the cards, so the shade stays quiet. Only
        // the requests go: the player notification has a job of its own.
        for (const id of shown.current.keys()) {
          clearRequest(id);
        }
        shown.current.clear();
      }
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    if (!notificationsAvailable || active) {
      return;
    }
    for (const request of pending) {
      if (!shown.current.has(request.id)) {
        shown.current.set(request.id, request);
        showRequest(
          request.id,
          'Sudo request from the laptop',
          commandLine(request),
          folderLabel(request.cwd, 34),
        );
      }
    }
    for (const id of [...shown.current.keys()]) {
      if (!pending.some((item) => item.id === id)) {
        shown.current.delete(id);
        clearRequest(id);
      }
    }
  }, [active, pending]);

  useEffect(() => {
    return onRequestAction(({ id, decision }) => {
      const request = pendingRef.current.find((item) => item.id === id);
      if (!request) {
        clearRequest(id);
        return;
      }
      shown.current.delete(id);
      clearRequest(id);
      decideRef.current(decision === 'allow' ? 'allow-once' : 'deny', request, true);
    }).remove;
  }, []);
}
