import './global.css';

import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';

import { DashboardScreen } from './src/screens/DashboardScreen';
import { SettingsScreen } from './src/screens/SettingsScreen';
import { loadHostConfig } from './src/storage/credentials';
import type { HostConfig } from './src/types';

type Route = 'dashboard' | 'settings';

export default function App() {
  const [config, setConfig] = useState<HostConfig | null>(null);
  const [route, setRoute] = useState<Route>('settings');
  const [ready, setReady] = useState(false);

  useEffect(() => {
    loadHostConfig()
      .then((saved) => {
        setConfig(saved);
        setRoute(saved ? 'dashboard' : 'settings');
      })
      .catch(() => setRoute('settings'))
      .finally(() => setReady(true));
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
            />
          </SafeAreaView>
        )}
      </View>
    </SafeAreaProvider>
  );
}
