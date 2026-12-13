import { Text, View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';

const SIZE = 196;
const STROKE = 12;
const RADIUS = (SIZE - STROKE) / 2;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

type Props = {
  capacity: number | null;
  status: string | null;
  present: boolean;
};

function ringColor(capacity: number | null, status: string | null): string {
  if (capacity === null) {
    return '#626C7D';
  }
  if (status === 'Charging') {
    return '#59E0B0';
  }
  if (capacity <= 15) {
    return '#F26D6D';
  }
  if (capacity <= 35) {
    return '#F2C14E';
  }
  return '#59E0B0';
}

export function BatteryGauge({ capacity, status, present }: Props) {
  const progress = present && capacity !== null ? Math.min(Math.max(capacity, 0), 100) / 100 : 0;
  const color = ringColor(present ? capacity : null, status);

  return (
    <View className="items-center justify-center" style={{ width: SIZE, height: SIZE }}>
      <Svg width={SIZE} height={SIZE}>
        <Circle
          cx={SIZE / 2}
          cy={SIZE / 2}
          r={RADIUS}
          stroke="#242C3A"
          strokeWidth={STROKE}
          fill="none"
        />
        <Circle
          cx={SIZE / 2}
          cy={SIZE / 2}
          r={RADIUS}
          stroke={color}
          strokeWidth={STROKE}
          strokeLinecap="round"
          strokeDasharray={`${CIRCUMFERENCE} ${CIRCUMFERENCE}`}
          strokeDashoffset={CIRCUMFERENCE * (1 - progress)}
          fill="none"
          transform={`rotate(-90 ${SIZE / 2} ${SIZE / 2})`}
        />
      </Svg>
      <View className="absolute items-center">
        {present && capacity !== null ? (
          <>
            <Text className="font-mono text-5xl text-fog-100">{capacity}</Text>
            <Text className="mt-1 text-xs uppercase tracking-[3px] text-fog-400">
              percent
            </Text>
          </>
        ) : (
          <>
            <Text className="text-2xl text-fog-300">No battery</Text>
            <Text className="mt-1 text-xs uppercase tracking-[3px] text-fog-500">
              on AC power
            </Text>
          </>
        )}
      </View>
    </View>
  );
}
