import { Fingerprint, Lock } from 'lucide-react-native';
import { useState } from 'react';
import { Text, View } from 'react-native';

import { ActionButton } from './ActionButton';
import { requireDeviceUnlock } from '../security/deviceAuth';

type Props = {
  label?: string;
  onUnlocked: () => void;
};

/** Full-screen gate shown on start and when the app comes back from the background. */
export function LockGate({ label, onUnlocked }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const unlock = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await requireDeviceUnlock('Unlock Latch');
      if (result.ok) {
        onUnlocked();
      } else {
        setError(result.message);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <View className="flex-1 items-center justify-center bg-ink-950 px-8">
      <View className="h-16 w-16 items-center justify-center rounded-3xl border border-ink-700 bg-ink-900">
        <Lock size={26} color="#59E0B0" />
      </View>
      <Text className="mt-6 text-[11px] uppercase tracking-[4px] text-fog-500">Latch</Text>
      <Text className="mt-2 text-2xl font-semibold text-fog-100">Locked</Text>
      <Text className="mt-2 text-center text-sm leading-5 text-fog-400">
        {label ? `Enter this phone's screen lock to open Latch for ${label}.` : "Enter this phone's screen lock to open Latch."}
      </Text>

      {error ? (
        <Text className="mt-4 text-center text-sm text-rose-400">{error}</Text>
      ) : null}

      <View className="mt-8 w-full">
        <ActionButton
          label="Unlock with this phone"
          onPress={unlock}
          loading={busy}
          icon={<Fingerprint size={18} color="#0A0C10" />}
        />
      </View>
    </View>
  );
}
