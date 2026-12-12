import { Ionicons } from '@expo/vector-icons';
import {
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Volume1,
  Volume2,
  VolumeX,
} from 'lucide-react-native';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Pressable, Text, View } from 'react-native';

import { applyMedia, describeError, fetchMedia } from '../api/hostClient';
import { playbackLabel, stepVolume, trackArtist, trackTitle } from '../media/format';
import type { HostConfig, MediaAction, MediaStatus } from '../types';
import { Card } from './Card';

const POLL_MS = 10_000;
const VOLUME_STEP = 5;

type Props = {
  config: HostConfig;
};

/**
 * The player and the output volume on the laptop. A tap sends one fixed
 * command and the host reads the new state back, so the card never guesses.
 */
export function MediaCard({ config }: Props) {
  const [status, setStatus] = useState<MediaStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const read = () => {
      fetchMedia(config)
        .then((next) => {
          if (active) {
            setStatus(next);
          }
        })
        .catch(() => undefined);
    };
    read();
    const timer = setInterval(read, POLL_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [config]);

  const run = useCallback(
    async (key: string, action: MediaAction, value?: string | number | boolean) => {
      if (busy) {
        return;
      }
      setBusy(key);
      try {
        setStatus(await applyMedia(config, action, value));
      } catch (err) {
        Alert.alert('Could not send it', describeError(err));
      } finally {
        setBusy(null);
      }
    },
    [busy, config],
  );

  if (!status || !status.supported || !status.available) {
    return null;
  }

  const playback = status.playback;
  const volume = status.volume;
  const playing = playback.status === 'Playing';
  const level = volume.level ?? 0;
  const muted = volume.muted === true;

  return (
    <Card className="mt-4">
      <View className="flex-row items-center justify-between">
        <Text className="text-[11px] uppercase tracking-[2px] text-fog-500">Media</Text>
        <Text className="text-xs text-fog-500">{playbackLabel(playback)}</Text>
      </View>

      {status.capabilities.playback ? (
        <>
          <View className="mt-4 flex-row items-center">
            <View className="flex-1 pr-3">
              <Text numberOfLines={1} className="text-base font-semibold text-fog-100">
                {trackTitle(playback)}
              </Text>
              <Text numberOfLines={1} className="mt-0.5 text-xs text-fog-400">
                {trackArtist(playback) ?? playback.reason ?? '—'}
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={playing ? 'Pause the player' : 'Play the player'}
              onPress={() => run('playpause', 'playpause')}
              disabled={busy !== null}
              className={`h-12 w-12 items-center justify-center rounded-full bg-mint-400 ${
                busy ? 'opacity-50' : ''
              }`}
            >
              {playing ? (
                <Pause size={20} color="#0A0C10" />
              ) : (
                <Play size={20} color="#0A0C10" />
              )}
            </Pressable>
          </View>

          <View className="mt-4 flex-row items-center justify-center">
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Previous track"
              onPress={() => run('previous', 'previous')}
              disabled={busy !== null}
              className="mx-2 h-11 w-11 items-center justify-center rounded-2xl border border-ink-700 bg-ink-900"
            >
              <SkipBack size={18} color="#F2F5F9" />
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Next track"
              onPress={() => run('next', 'next')}
              disabled={busy !== null}
              className="mx-2 h-11 w-11 items-center justify-center rounded-2xl border border-ink-700 bg-ink-900"
            >
              <SkipForward size={18} color="#F2F5F9" />
            </Pressable>
          </View>
        </>
      ) : (
        <Text className="mt-3 text-sm leading-5 text-fog-400">
          {playback.reason ?? 'Playback is not available.'} Install `playerctl` on the laptop to
          control the player here.
        </Text>
      )}

      {status.capabilities.volume ? (
        <View className="mt-4 flex-row items-center border-t border-ink-700 pt-4">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={muted ? 'Unmute the laptop' : 'Mute the laptop'}
            onPress={() => run('mute', 'mute', !muted)}
            disabled={busy !== null}
            className="h-10 w-10 items-center justify-center rounded-xl bg-ink-800"
          >
            {muted ? (
              <VolumeX size={18} color="#F2C14E" />
            ) : level >= 50 ? (
              <Volume2 size={18} color="#59E0B0" />
            ) : (
              <Volume1 size={18} color="#59E0B0" />
            )}
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Lower the volume"
            onPress={() => run('down', 'volume', stepVolume(level, -VOLUME_STEP))}
            disabled={busy !== null || muted}
            className="ml-3 h-10 w-10 items-center justify-center rounded-xl border border-ink-700"
          >
            <Ionicons name="remove" size={18} color="#C3CBD8" />
          </Pressable>

          <Text className="mx-3 min-w-[44px] text-center font-mono text-base text-fog-100">
            {level}%
          </Text>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Raise the volume"
            onPress={() => run('up', 'volume', stepVolume(level, VOLUME_STEP))}
            disabled={busy !== null || muted}
            className="h-10 w-10 items-center justify-center rounded-xl border border-ink-700"
          >
            <Ionicons name="add" size={18} color="#C3CBD8" />
          </Pressable>
        </View>
      ) : null}
    </Card>
  );
}
