import type { TuningStatus } from '../types';

/** "balanced" -> "Balanced". Empty and null read as an unknown value. */
export function modeLabel(name: string | null | undefined): string {
  if (!name) {
    return 'Unknown';
  }
  return name.charAt(0).toUpperCase() + name.slice(1);
}

const MODE_HINT: Record<string, string> = {
  silent: 'Quieter fans and lower power limits.',
  balanced: 'Everyday work, with a balance of speed and noise.',
  turbo: 'Full power. The fans get loud.',
};

export function modeHint(status: TuningStatus, profile: string | null): string {
  if (!profile) {
    return 'Boreas did not report the active mode.';
  }
  return MODE_HINT[profile.toLowerCase()] ?? 'A custom profile saved in Boreas.';
}

/** 2900 -> "2.9k". Small numbers stay exact. */
export function formatRpm(value: number | null): string {
  if (value == null) {
    return '—';
  }
  return value >= 1000 ? `${(value / 1000).toFixed(1)}k` : String(value);
}

const EFFECT_LABEL: Record<string, string> = {
  static: 'Static',
  breathe: 'Breathe',
  cycle: 'Cycle',
  rainbow: 'Rainbow',
  star: 'Star',
  rain: 'Rain',
  highlight: 'Highlight',
  laser: 'Laser',
  ripple: 'Ripple',
  strobe: 'Strobe',
  comet: 'Comet',
  flash: 'Flash',
  zones: 'Zones',
  keys: 'Per key',
  heatmap: 'CPU heat',
  gpu: 'GPU mode',
  battery: 'Battery',
};

/** "heatmap" -> "CPU heat". An unknown effect keeps its own name. */
export function effectLabel(name: string | null | undefined): string {
  if (!name) {
    return 'Unknown';
  }
  return EFFECT_LABEL[name] ?? modeLabel(name);
}

/** "next_mode" and "next" both read as "next". */
export function keyAction(value: string | null | undefined): string {
  if (!value) {
    return 'none';
  }
  if (value.startsWith('next')) {
    return 'next';
  }
  if (value.startsWith('open')) {
    return 'open';
  }
  return 'none';
}

/** [255, 0, 0] -> "#ff0000". */
export function formatColor(color: number[] | null): string {
  if (!color || color.length < 3) {
    return '—';
  }
  return `#${color
    .slice(0, 3)
    .map((part) => Math.max(0, Math.min(255, part)).toString(16).padStart(2, '0'))
    .join('')}`;
}
