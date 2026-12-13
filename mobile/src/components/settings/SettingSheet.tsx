import { X } from 'lucide-react-native';
import type { ReactNode } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { colors } from '../../theme/colors';

type Props = {
  visible: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
};

/** A bottom sheet for detail that does not belong on the settings screen itself. */
export function SettingSheet({ visible, title, onClose, children }: Props) {
  const insets = useSafeAreaInsets();

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <View className="flex-1 justify-end bg-black/60">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close the sheet"
          onPress={onClose}
          className="absolute inset-0"
        />
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          className="max-h-[88%] rounded-t-3xl border-t border-ink-700 bg-ink-950"
        >
          <View style={{ paddingBottom: insets.bottom + 24 }} className="flex-shrink px-4 pt-3">
            <View className="flex-row items-center justify-between">
              <Text
                accessibilityRole="header"
                numberOfLines={1}
                ellipsizeMode="tail"
                className="mr-3 flex-1 text-lg font-semibold text-fog-100"
              >
                {title}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Close"
                onPress={onClose}
                className="h-10 w-10 items-center justify-center rounded-full bg-ink-900"
              >
                <X size={18} color={colors.fog300} />
              </Pressable>
            </View>
            <ScrollView
              className="mt-2 flex-shrink"
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={{ paddingBottom: 8 }}
            >
              {children}
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </View>
    </Modal>
  );
}
