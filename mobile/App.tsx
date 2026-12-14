import './global.css';

import { StatusBar } from 'expo-status-bar';
import * as ScreenCapture from 'expo-screen-capture';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, BackHandler, Platform, Text, View } from 'react-native';
import type { AppStateStatus } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';

import { applyMedia, fetchHealth } from './src/api/hostClient';
import { BottomNav } from './src/components/BottomNav';
import type { NavTarget } from './src/components/BottomNav';
import { LockGate } from './src/components/LockGate';
import { UpdatePrompt } from './src/components/UpdatePrompt';
import {
  publishMediaStatus,
  useMediaNotification,
} from './src/notifications/mediaNotification';
import { useCloseLoginSheetOnConnect } from './src/network/tailnetLogin';
import { isTailnetAvailable, needsSignIn, useNodeStatus } from './src/network/tailnetNode';
import type { TailnetPeer } from './src/network/tailnetNode';
import { DashboardScreen } from './src/screens/DashboardScreen';
import { HostPickerScreen } from './src/screens/HostPickerScreen';
import { SettingsScreen } from './src/screens/SettingsScreen';
import { TailnetSignInScreen } from './src/screens/TailnetSignInScreen';
import { TokenScreen } from './src/screens/TokenScreen';
import { TuningScreen } from './src/screens/TuningScreen';
import {
  BACKGROUND_LOCK_MS,
  lockAfterBackground,
  resolveLockOn,
  shouldGate,
} from './src/security/lockView';
import { loadAppLock } from './src/storage/appLock';
import { loadHostConfig } from './src/storage/credentials';
import { loadPhoneKey } from './src/storage/phoneKey';
import type { BoreasCapability, HostConfig } from './src/types';
import { PACKAGE_NAME } from './src/update/channel';
import { downloadAndInstall, openInstallSettings } from './src/update/updater';
import { useUpdateCheck } from './src/update/useUpdateCheck';

type Route = 'dashboard' | 'tuning' | 'settings' | 'hosts' | 'token';

/** The host name only, so two names of the same laptop compare equal. */
function hostOf(baseUrl: string): string {
  return baseUrl
    .trim()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
    .replace(/\/+$/, '')
    .toLowerCase();
}

export default function App() {
  const [config, setConfig] = useState<HostConfig | null>(null);
  // The screens stack, so the system Back button pops one screen at a time.
  // It starts empty: the root is the machine list until a host is saved, then
  // the dashboard. Settings is only ever pushed, never a root.
  const [routes, setRoutes] = useState<Route[]>([]);
  const [ready, setReady] = useState(false);
  // The app lock is its own setting. A phone that never chose one keeps the
  // lock it had before the setting existed: the one a saved login brought.
  const [lockPref, setLockPref] = useState<boolean | null>(null);
  const [hasPhoneLogin, setHasPhoneLogin] = useState(false);
  const lockOn = resolveLockOn(lockPref, hasPhoneLogin);
  const [unlocked, setUnlocked] = useState(false);
  // The host names its own tuning capability. Null means it has not said yet.
  const [boreas, setBoreas] = useState<BoreasCapability | null>(null);
  // The machine picked on the host list, before its token is typed.
  const [pickedHost, setPickedHost] = useState('');

  // The notification shade keeps the player after the card leaves the screen,
  // so its buttons send the command from here, where the host config lives.
  const configRef = useRef(config);
  configRef.current = config;
  useMediaNotification(
    config,
    useCallback((action) => {
      const host = configRef.current;
      if (!host) {
        return;
      }
      applyMedia(host, action)
        .then(publishMediaStatus)
        .catch(() => undefined);
    }, []),
  );

  const paired = Boolean(config);
  const rootRoute: Route = paired ? 'dashboard' : 'hosts';
  const route = routes[routes.length - 1] ?? rootRoute;

  // The gate: the app stays on the tailnet sign-in screen until the embedded
  // node is connected. A build without the node, like Expo Go, skips it.
  const [node] = useNodeStatus(2500);
  const tailnetSupported = isTailnetAvailable();
  // A saved Tailscale sign-in is enough to use the app. A node that the person
  // turned off stays off: only a sign-out returns to the sign-in screen, and
  // nothing turns the node back on by itself. A node that still waits for a
  // sign-in link is not signed in, so the app stays on the sign-in screen until
  // Tailscale confirms the node.
  const tailnetReady =
    !tailnetSupported ||
    (!needsSignIn(node) && (node.signedIn || node.state === 'connected'));

  // Close the sign-in sheet from here, not from a screen: this gate can swap
  // the sign-in screen for the host list the moment the node connects, and a
  // screen that just left cannot close the sheet.
  useCloseLoginSheetOnConnect(node.state === 'connected');

  const appState = useRef<AppStateStatus>(AppState.currentState);
  const backgroundAt = useRef<number | null>(null);
  const lockTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // The back handler is registered once, so it reads the newest values here.
  const routesRef = useRef(routes);
  routesRef.current = routes;
  const readyRef = useRef(ready);
  readyRef.current = ready;
  const unlockedRef = useRef(unlocked);
  unlockedRef.current = unlocked;
  const gateRef = useRef(tailnetReady);
  gateRef.current = tailnetReady;
  const lockOnRef = useRef(lockOn);
  lockOnRef.current = lockOn;

  // One look at GitHub a day, and only once the app is open, past the lock
  // gate and past the tailnet gate.
  const update = useUpdateCheck({
    enabled: ready && unlocked && tailnetReady,
  });

  // Always start at the machine list: pick the host, then type its token. The
  // saved phone login decides whether the lock gate runs at all.
  useEffect(() => {
    let active = true;
    loadHostConfig()
      .then((saved) => {
        if (active) {
          setConfig(saved);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (active) {
          setReady(true);
        }
      });
    Promise.all([loadPhoneKey(), loadAppLock()])
      .then(([key, pref]) => {
        if (!active) {
          return;
        }
        setHasPhoneLogin(key !== null);
        setLockPref(pref);
        // A saved choice wins. Without one, the lock follows the saved login,
        // which is the lock this phone had before the setting existed.
        setUnlocked(!resolveLockOn(pref, key !== null));
      })
      .catch(() => {
        // A broken read must not open a locked app. Leave the app closed.
      });
    return () => {
      active = false;
    };
  }, []);

  /** Re-read the app lock choice and the saved login, after a change or a resume. */
  const readLockState = useCallback(() => {
    Promise.all([loadPhoneKey(), loadAppLock()])
      .then(([key, pref]) => {
        setHasPhoneLogin(key !== null);
        // A phone that never chose keeps the choice this session already has.
        setLockPref((current) => pref ?? current);
      })
      .catch(() => undefined);
  }, []);

  // System Back pops one screen. At the root it does nothing, so Android
  // exits or backgrounds the app as it normally does.
  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      // The lock gate and the first load have nothing to pop.
      if (!readyRef.current || !unlockedRef.current) {
        return true;
      }
      // The tailnet gate has no screen under it, so Back leaves the app.
      if (!gateRef.current) {
        return false;
      }

      const stack = routesRef.current;
      // An empty stack is a root screen, so Back leaves the app as usual.
      if (stack.length > 0) {
        setRoutes(stack.slice(0, -1));
        return true;
      }
      return false;
    });
    return () => subscription.remove();
  }, []);

  const push = useCallback((next: Route) => {
    setRoutes((stack) => (stack[stack.length - 1] === next ? stack : [...stack, next]));
  }, []);

  const reset = useCallback((next: Route) => {
    setRoutes([next]);
  }, []);

  const pop = useCallback(() => {
    setRoutes((stack) => (stack.length > 0 ? stack.slice(0, -1) : stack));
  }, []);

  // A tab is a root screen. Settings opens above it, so Back returns here.
  const selectTab = useCallback(
    (tab: NavTarget) => {
      if (tab === 'settings') {
        push('settings');
        return;
      }
      reset(tab);
    },
    [push, reset],
  );

  // A machine that is already paired needs no token, so it opens the dashboard.
  const pickHost = useCallback(
    (peer: TailnetPeer) => {
      const name = peer.dnsName || peer.hostname;
      setPickedHost(name);
      if (config && hostOf(config.baseUrl) === hostOf(name)) {
        reset('dashboard');
        return;
      }
      push('token');
    },
    [config, push, reset],
  );

  const enterHostByHand = useCallback(() => {
    setPickedHost('');
    push('token');
  }, [push]);

  // Screenshots are allowed for now, so the app can be checked on a real
  // phone. Set this to true to block them again.
  const BLOCK_SCREENSHOTS = false;

  // Block screenshots and hide the app in the Android recents preview.
  useEffect(() => {
    if (Platform.OS !== 'android' || !BLOCK_SCREENSHOTS) {
      return;
    }
    ScreenCapture.preventScreenCaptureAsync().catch(() => undefined);
    return () => {
      ScreenCapture.allowScreenCaptureAsync().catch(() => undefined);
    };
  }, []);

  useEffect(() => {
    const clearLockTimer = () => {
      if (lockTimer.current) {
        clearTimeout(lockTimer.current);
        lockTimer.current = null;
      }
    };

    const subscription = AppState.addEventListener('change', (next) => {
      const previous = appState.current;
      appState.current = next;

      if (next === 'background') {
        backgroundAt.current = Date.now();
        clearLockTimer();
        // App lock off: nothing to lock, and no prompt to raise.
        if (!lockOnRef.current) {
          return;
        }
        // A JS timer can pause in the background, so the resume check below also runs.
        lockTimer.current = setTimeout(() => setUnlocked(false), BACKGROUND_LOCK_MS);
        return;
      }

      if (next === 'active' && previous !== 'active') {
        const away = backgroundAt.current ? Date.now() - backgroundAt.current : 0;
        backgroundAt.current = null;
        clearLockTimer();
        // The choice may have changed while the app was away.
        readLockState();
        if (lockAfterBackground(away) && lockOnRef.current) {
          setUnlocked(false);
        }
      }
    });

    return () => {
      clearLockTimer();
      subscription.remove();
    };
  }, [readLockState]);

  // Ask the handshake for the Boreas state. The tab stays hidden until the
  // host says its hardware and install can take a tuning command.
  useEffect(() => {
    if (!ready || !unlocked || !config) {
      setBoreas(null);
      return;
    }
    let active = true;
    const read = () => {
      fetchHealth(config, 4000)
        .then((health) => {
          if (active) {
            setBoreas(health.boreas ?? null);
          }
        })
        .catch(() => undefined);
    };
    read();
    const timer = setInterval(read, 60_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [config, ready, unlocked]);

  const tuningSupported = boreas?.supported === true;

  // The host can report a different laptop after a re-pair. Leave a tab that
  // no longer has a backend.
  useEffect(() => {
    if (route === 'tuning' && boreas && !boreas.supported) {
      reset('dashboard');
    }
  }, [boreas, reset, route]);

  const screen = () => {
    if (!ready) {
      return (
        <View className="flex-1 items-center justify-center">
          <ActivityIndicator color="#59E0B0" />
          <Text className="mt-3 text-xs uppercase tracking-[3px] text-fog-500">Latch</Text>
        </View>
      );
    }
    if (shouldGate(lockOn, unlocked, ready)) {
      return <LockGate onUnlocked={() => setUnlocked(true)} />;
    }
    if (!tailnetReady) {
      return <TailnetSignInScreen />;
    }
    // Step two: the machine. Step three: its token.
    if (route === 'hosts') {
      // Pushed from Settings, so the person can go back to the host they had.
      return (
        <HostPickerScreen
          onPick={pickHost}
          onManual={enterHostByHand}
          onBack={routes.length > 0 ? pop : undefined}
        />
      );
    }
    if (route === 'token') {
      return (
        <TokenScreen
          host={pickedHost}
          initial={config}
          onBack={pop}
          onSaved={(next) => {
            setConfig(next);
            reset('dashboard');
          }}
        />
      );
    }
    // Signed in to the tailnet with no host saved: pick the machine first.
    if (!config) {
      return <HostPickerScreen onPick={pickHost} onManual={enterHostByHand} />;
    }
    if (route === 'settings') {
      return (
        <SettingsScreen
          initial={config}
          onSaved={(next) => {
            setConfig(next);
            reset('dashboard');
          }}
          onSwitchHost={() => push('hosts')}
          onTailnetSignedOut={() => {
            // No authenticated screen under the sign-in gate any more.
            setRoutes([]);
            setBoreas(null);
          }}
          onPhoneLoginChange={readLockState}
          onAppLockChange={readLockState}
          onCancel={paired ? pop : undefined}
          onUnpaired={() => {
            setConfig(null);
            setPickedHost('');
            // Back to the root: the machine list.
            setRoutes([]);
          }}
          onCheckForUpdates={() => {
            void update.checkNow();
          }}
          checkingForUpdates={update.checking}
          updateNote={update.message}
        />
      );
    }
    return (
      <View className="flex-1">
        {route === 'tuning' ? (
          <TuningScreen config={config} />
        ) : (
          <DashboardScreen
            config={config}
            onOpenSettings={() => push('settings')}
            onPhoneLoginChange={readLockState}
          />
        )}
        <BottomNav
          active={route === 'tuning' ? 'tuning' : 'dashboard'}
          onSelect={selectTab}
          showTuning={tuningSupported}
        />
      </View>
    );
  };

  const needsBottomEdge =
    !ready ||
    shouldGate(lockOn, unlocked, ready) ||
    !tailnetReady ||
    !config ||
    // Settings pads itself, so it keeps the real bottom inset for its sheets.
    route === 'hosts' ||
    route === 'token';

  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      <View className="flex-1 bg-ink-950">
        <SafeAreaView
          className="flex-1"
          edges={needsBottomEdge ? ['top', 'bottom'] : ['top', 'left', 'right']}
        >
          {screen()}
        </SafeAreaView>
        {update.update ? (
          <UpdatePrompt
            update={update.update}
            onInstall={downloadAndInstall}
            onLater={update.dismiss}
            onOpenSettings={() => {
              void openInstallSettings(PACKAGE_NAME);
            }}
          />
        ) : null}
      </View>
    </SafeAreaProvider>
  );
}
