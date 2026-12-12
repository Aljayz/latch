import './global.css';

import { StatusBar } from 'expo-status-bar';
import * as ScreenCapture from 'expo-screen-capture';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, BackHandler, Platform, Text, View } from 'react-native';
import type { AppStateStatus } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';

import { fetchHealth } from './src/api/hostClient';
import { BottomNav } from './src/components/BottomNav';
import type { NavTarget } from './src/components/BottomNav';
import { LockGate } from './src/components/LockGate';
import { UpdatePrompt } from './src/components/UpdatePrompt';
import { DashboardScreen } from './src/screens/DashboardScreen';
import { SettingsScreen } from './src/screens/SettingsScreen';
import { TuningScreen } from './src/screens/TuningScreen';
import { loadHostConfig } from './src/storage/credentials';
import type { BoreasCapability, HostConfig } from './src/types';
import { PACKAGE_NAME } from './src/update/channel';
import { downloadAndInstall, openInstallSettings } from './src/update/updater';
import { useUpdateCheck } from './src/update/useUpdateCheck';

type Route = 'dashboard' | 'tuning' | 'settings';

/**
 * Keep the session for a short trip to another app. A longer trip locks the app.
 * A system prompt can also flip AppState, but it returns in far less than a minute.
 */
const BACKGROUND_LOCK_MS = 60_000;

export default function App() {
  const [config, setConfig] = useState<HostConfig | null>(null);
  // The screens stack, so the system Back button pops one screen at a time.
  const [routes, setRoutes] = useState<Route[]>(['settings']);
  const [ready, setReady] = useState(false);
  const [unlocked, setUnlocked] = useState(false);
  // The host names its own tuning capability. Null means it has not said yet.
  const [boreas, setBoreas] = useState<BoreasCapability | null>(null);

  const route = routes[routes.length - 1] ?? 'settings';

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

  // One look at GitHub a day, and only once the app is open and unlocked.
  const update = useUpdateCheck({ enabled: ready && unlocked });

  useEffect(() => {
    loadHostConfig()
      .then((saved) => {
        setConfig(saved);
        setRoutes(saved ? ['dashboard'] : ['settings']);
      })
      .catch(() => setRoutes(['settings']))
      .finally(() => setReady(true));
  }, []);

  // System Back pops one screen. At the root it does nothing, so Android
  // exits or backgrounds the app as it normally does.
  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      // The lock gate and the first load have nothing to pop.
      if (!readyRef.current || !unlockedRef.current) {
        return true;
      }
      const stack = routesRef.current;
      if (stack.length > 1) {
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
    setRoutes((stack) => (stack.length > 1 ? stack.slice(0, -1) : stack));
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

  // Block screenshots and hide the app in the Android recents preview.
  useEffect(() => {
    if (Platform.OS !== 'android') {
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
        // A JS timer can pause in the background, so the resume check below also runs.
        lockTimer.current = setTimeout(() => setUnlocked(false), BACKGROUND_LOCK_MS);
        return;
      }

      if (next === 'active' && previous !== 'active') {
        const away = backgroundAt.current ? Date.now() - backgroundAt.current : 0;
        backgroundAt.current = null;
        clearLockTimer();
        if (away >= BACKGROUND_LOCK_MS) {
          setUnlocked(false);
        }
      }
    });

    return () => {
      clearLockTimer();
      subscription.remove();
    };
  }, []);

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

  const paired = Boolean(config);

  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      <View className="flex-1 bg-ink-950">
        {!ready ? (
          <View className="flex-1 items-center justify-center">
            <ActivityIndicator color="#59E0B0" />
            <Text className="mt-3 text-xs uppercase tracking-[3px] text-fog-500">Latch</Text>
          </View>
        ) : !unlocked ? (
          <SafeAreaView className="flex-1" edges={['top', 'bottom']}>
            <LockGate onUnlocked={() => setUnlocked(true)} />
          </SafeAreaView>
        ) : config && route !== 'settings' ? (
          <SafeAreaView className="flex-1" edges={['top', 'left', 'right']}>
            <View className="flex-1">
              {route === 'tuning' ? (
                <TuningScreen config={config} />
              ) : (
                <DashboardScreen config={config} onOpenSettings={() => push('settings')} />
              )}
              <BottomNav
                active={route === 'tuning' ? 'tuning' : 'dashboard'}
                onSelect={selectTab}
                showTuning={tuningSupported}
              />
            </View>
          </SafeAreaView>
        ) : (
          <SafeAreaView className="flex-1" edges={['top', 'bottom']}>
            <SettingsScreen
              initial={config}
              onSaved={(next) => {
                setConfig(next);
                reset('dashboard');
              }}
              onCancel={paired ? pop : undefined}
              onUnpaired={() => {
                setConfig(null);
                reset('settings');
              }}
              onCheckForUpdates={() => {
                void update.checkNow();
              }}
              checkingForUpdates={update.checking}
              updateNote={update.message}
            />
          </SafeAreaView>
        )}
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
