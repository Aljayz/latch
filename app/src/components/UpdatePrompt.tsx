import { Download, ShieldCheck } from 'lucide-react-native';
import { useState } from 'react';
import { ActivityIndicator, Modal, Pressable, Text, View } from 'react-native';

import { formatSize } from '../update/release';
import type { UpdateInfo } from '../update/updater';

type Props = {
  update: UpdateInfo;
  onInstall: (update: UpdateInfo) => Promise<void>;
  onLater: () => void;
  onOpenSettings: () => void;
};

export function UpdatePrompt({ update, onInstall, onLater, onOpenSettings }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const size = formatSize(update.sizeBytes);

  const install = async () => {
    setBusy(true);
    setError(null);
    try {
      await onInstall(update);
      onLater();
    } catch {
      setError('Android did not open the installer. Allow "Install unknown apps" for Latch.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal transparent animationType="fade" visible onRequestClose={busy ? undefined : onLater}>
      <View className="flex-1 items-center justify-center bg-black/70 px-6">
        <View className="w-full rounded-3xl border border-ink-700 bg-ink-900 p-6">
          <View className="flex-row items-center">
            <ShieldCheck size={16} color="#59E0B0" />
            <Text className="ml-2 text-[11px] uppercase tracking-[2px] text-fog-500">
              Official release
            </Text>
          </View>
          <Text className="mt-3 text-2xl font-semibold text-fog-100">Update ready</Text>
          <Text className="mt-2 text-sm leading-5 text-fog-400">
            {update.currentVersion} to {update.version}
            {size ? `, ${size}.` : '.'} Latch downloads the file, then Android installs it.
          </Text>

          {error ? (
            <View className="mt-4 rounded-2xl border border-ink-700 bg-ink-800 p-4">
              <Text className="text-sm leading-5 text-fog-300">{error}</Text>
              <Pressable accessibilityRole="button" onPress={onOpenSettings} className="mt-3">
                <Text className="text-sm text-mint-400">Open the install settings</Text>
              </Pressable>
            </View>
          ) : null}

          <Pressable
            accessibilityRole="button"
            disabled={busy}
            onPress={install}
            className={`mt-6 flex-row items-center justify-center rounded-2xl px-4 py-3.5 ${
              busy ? 'bg-mint-500/40' : 'bg-mint-400'
            }`}
          >
            {busy ? (
              <ActivityIndicator color="#0A0C10" />
            ) : (
              <Download size={18} color="#0A0C10" />
            )}
            <Text className="ml-2 text-sm font-semibold text-ink-950">
              {busy ? 'Downloading…' : 'Install now'}
            </Text>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            disabled={busy}
            onPress={onLater}
            className="mt-3 items-center rounded-2xl border border-ink-700 px-4 py-3.5"
          >
            <Text className="text-sm text-fog-300">Later</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}
