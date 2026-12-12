import { House, Settings, SlidersHorizontal } from 'lucide-react-native';
import { Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

export type PrimaryTab = 'dashboard' | 'tuning';
export type NavTarget = PrimaryTab | 'settings';

const ITEMS = [
  { key: 'dashboard', label: 'Home', Icon: House },
  { key: 'tuning', label: 'Tuning', Icon: SlidersHorizontal },
  { key: 'settings', label: 'Settings', Icon: Settings },
] as const;

type Props = {
  active: PrimaryTab;
  onSelect: (tab: NavTarget) => void;
  /** Hidden until the host reports that its hardware can run Boreas. */
  showTuning?: boolean;
};

/**
 * A floating pill above the bottom edge, like a media app bar: three icons,
 * no labels, and a soft mint mark for the open tab.
 */
export function BottomNav({ active, onSelect, showTuning = true }: Props) {
  const insets = useSafeAreaInsets();
  const items = showTuning ? ITEMS : ITEMS.filter((item) => item.key !== 'tuning');

  return (
    <View
      pointerEvents="box-none"
      style={{ position: 'absolute', left: 0, right: 0, bottom: insets.bottom + 10 }}
      className="px-6"
    >
      <View
        className="flex-row items-center rounded-full border border-ink-700 bg-ink-900 px-2 py-2"
        style={{
          elevation: 14,
          shadowColor: '#000000',
          shadowOpacity: 0.55,
          shadowRadius: 18,
          shadowOffset: { width: 0, height: 8 },
        }}
      >
        {items.map(({ key, label, Icon }) => {
          const selected = key === active;
          return (
            <Pressable
              key={key}
              accessibilityRole="button"
              accessibilityLabel={label}
              accessibilityState={{ selected }}
              onPress={() => onSelect(key)}
              className={`mx-1 flex-1 items-center justify-center rounded-full py-2.5 ${
                selected ? 'bg-ink-800' : ''
              }`}
            >
              <Icon size={22} color={selected ? '#59E0B0' : '#8A94A6'} strokeWidth={selected ? 2.2 : 1.8} />
              <View
                className={`mt-1 h-1 w-1 rounded-full ${selected ? 'bg-mint-400' : 'bg-transparent'}`}
              />
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}
