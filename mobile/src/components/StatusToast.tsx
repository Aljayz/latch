import { AlertTriangle, CheckCircle2, X } from 'lucide-react-native';
import { useCallback, useEffect } from 'react';
import { Pressable, Text, View } from 'react-native';

export type ToastTone = 'success' | 'error';

export type ToastMessage = {
  tone: ToastTone;
  text: string;
};

type Props = {
  toast: ToastMessage | null;
  onDismiss: () => void;
  /** Lift the toast above the bottom bar. */
  bottomOffset?: number;
};

const SUCCESS_MS = 2500;

/**
 * A floating result line. It sits over the screen on its own layer, so showing
 * or hiding it never moves anything else. A success goes away by itself; an
 * error stays until the person closes it or tries again.
 */
export function StatusToast({ toast, onDismiss, bottomOffset = 96 }: Props) {
  // Keep the newest dismissal handy for the timer, so a new toast gets a new one.
  const dismiss = useCallback(() => onDismiss(), [onDismiss]);

  useEffect(() => {
    if (!toast || toast.tone !== 'success') {
      return;
    }
    const timer = setTimeout(dismiss, SUCCESS_MS);
    return () => clearTimeout(timer);
  }, [toast, dismiss]);

  if (!toast) {
    return null;
  }

  const success = toast.tone === 'success';
  const Icon = success ? CheckCircle2 : AlertTriangle;

  return (
    <View pointerEvents="box-none" className="absolute left-4 right-4" style={{ bottom: bottomOffset }}>
      <View
        accessibilityLiveRegion="polite"
        className={`flex-row items-center rounded-2xl border px-4 py-3 ${
          success ? 'border-mint-400/40 bg-ink-800' : 'border-[#5A2A2E] bg-ink-800'
        }`}
      >
        <Icon size={16} color={success ? '#59E0B0' : '#F26D6D'} />
        <Text
          className={`ml-2 flex-1 text-sm ${success ? 'text-fog-100' : 'text-[#F97066]'}`}
          numberOfLines={3}
        >
          {toast.text}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close message"
          onPress={dismiss}
          hitSlop={8}
          className="ml-2"
        >
          <X size={16} color="#8A94A6" />
        </Pressable>
      </View>
    </View>
  );
}
