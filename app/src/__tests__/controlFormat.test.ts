import { playbackLabel, stepVolume, trackArtist, trackTitle } from '../media/format';
import { countdown, formatWhen, powerLabel } from '../power/format';
import type { MediaPlayback } from '../types';

const playing: MediaPlayback = {
  available: true,
  reason: null,
  player: 'spotify',
  status: 'Playing',
  artist: 'Nils Frahm',
  title: 'Says',
  album: 'Spaces',
};

test('stepVolume stays inside 0 and 100', () => {
  expect(stepVolume(50, 5)).toBe(55);
  expect(stepVolume(98, 5)).toBe(100);
  expect(stepVolume(3, -5)).toBe(0);
  expect(stepVolume(null, 5)).toBe(5);
});

test('trackTitle and trackArtist fall back cleanly', () => {
  expect(trackTitle(playing)).toBe('Says');
  expect(trackArtist(playing)).toBe('Nils Frahm');
  expect(trackTitle({ ...playing, title: null })).toBe('Nothing playing');
  expect(trackArtist({ ...playing, artist: null, album: null })).toBe('spotify');
});

test('playbackLabel names the player state', () => {
  expect(playbackLabel(playing)).toBe('Playing');
  expect(playbackLabel({ ...playing, status: null })).toBe('No player');
  expect(playbackLabel({ ...playing, available: false })).toBe('Unavailable');
});

test('formatWhen uses today and tomorrow for near times', () => {
  const now = new Date(2026, 11, 12, 20, 0, 0);
  const today = new Date(2026, 11, 12, 22, 30, 0).toISOString();
  const tomorrow = new Date(2026, 11, 13, 9, 5, 0).toISOString();
  const later = new Date(2026, 11, 20, 7, 0, 0).toISOString();

  expect(formatWhen(today, now)).toMatch(/^today at /);
  expect(formatWhen(tomorrow, now)).toMatch(/^tomorrow at /);
  expect(formatWhen(later, now)).toMatch(/^[A-Z][a-z]{2} \d{1,2} at /);
  expect(formatWhen('not a date', now)).toBe('soon');
});

test('countdown reads in minutes and hours', () => {
  expect(countdown(0)).toBe('now');
  expect(countdown(45 * 60)).toBe('45 min');
  expect(countdown(3600)).toBe('1 h');
  expect(countdown(9000)).toBe('2 h 30 min');
});

test('powerLabel names both actions', () => {
  expect(powerLabel('reboot')).toBe('Reboot');
  expect(powerLabel('shutdown')).toBe('Shut down');
});
