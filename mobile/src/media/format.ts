import type { MediaPlayback } from '../types';

/** The track line: artist and title, or the best label there is. */
export function trackTitle(playback: MediaPlayback): string {
  return playback.title ?? (playback.player ? 'Nothing playing' : 'No player open');
}

export function trackArtist(playback: MediaPlayback): string | null {
  return playback.artist ?? playback.album ?? playback.player;
}

/** Volume stays inside 0 to 100, whatever the button sends. */
export function stepVolume(level: number | null, delta: number): number {
  const base = typeof level === 'number' ? level : 0;
  return Math.max(0, Math.min(100, Math.round(base + delta)));
}

/** "Playing", "Paused", "Stopped", or a dash when no player answers. */
export function playbackLabel(playback: MediaPlayback): string {
  if (!playback.available) {
    return 'Unavailable';
  }
  return playback.status ?? 'No player';
}
