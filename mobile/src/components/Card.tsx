import type { ReactNode } from 'react';
import { View } from 'react-native';

type Props = {
  children: ReactNode;
  className?: string;
};

export function Card({ children, className = '' }: Props) {
  return (
    <View className={`rounded-3xl border border-ink-700 bg-ink-900 p-5 ${className}`}>
      {children}
    </View>
  );
}
