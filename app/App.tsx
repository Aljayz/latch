import './global.css';

import { StatusBar } from 'expo-status-bar';
import * as ScreenCapture from 'expo-screen-capture';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Platform, Text, View } from 'react-native';
import type { AppStateStatus } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';

import { LockGate } from './src/components/LockGate';
import { UpdatePrompt } from './src/components/UpdatePrompt';
import { DashboardScreen } from './src/screens/DashboardScreen';
import { SettingsScreen } from './src/screens/SettingsScreen';
import { loadHostConfig } from './src/storage/credentials';
import type { HostConfig } from './src/types';
import { PACKAGE_NAME } from './src/update/channel';
import { downloadAndInstall, openInstallSettings } from './src/update/updater';
import { useUpdateCheck } from './src/update/useUpdateCheck';

type Route = 'dashboard' | 'settings';

/**
 * Keep the session for a short trip to another app. A longer trip locks the app.
 * A system prompt can also flip AppState, but it returns in far less than a minute.
 */
const BACKGROUND_LOCK_MS = 60_000;

export default function App() {
  const [config, setConfig] = useState<HostConfig | null>(null);
  const [route, setRoute] = useState<Route>('settings');
  const [ready, setReady] = useState(false);
  const [unlocked, setUnlocked] = useState(false);

  const appState = useRef<AppStateStatus>(AppState.currentState);
  const backgroundAt = useRef<number | null>(null);
  const lockTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // One look at GitHub a day, and only once the app is open and unlocked.
  const update = useUpdateCheck({ enabled: ready && unlocked });

  useEffect(() => {
    loadHostConfig()
      .then((saved) => {
        setConfig(saved);
        setRoute(saved ? 'dashboard' : 'settings');
      })
      .catch(() => setRoute('settings'))
      .finally(() => setReady(true));
  }, []);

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
        ) : route === 'dashboard' && config ? (
          <SafeAreaView className="flex-1" edges={['top', 'left', 'right']}>
            <DashboardScreen config={config} onOpenSettings={() => setRoute('settings')} />
          </SafeAreaView>
        ) : (
          <SafeAreaView className="flex-1" edges={['top', 'bottom']}>
            <SettingsScreen
              initial={config}
              onSaved={(next) => {
                setConfig(next);
                setRoute('dashboard');
              }}
              onCancel={paired ? () => setRoute('dashboard') : undefined}
              onUnpaired={() => {
                setConfig(null);
                setRoute('settings');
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
