import { Pause, Play, SkipBack, SkipForward } from 'lucide-react-native';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Pressable, Text, View } from 'react-native';

import { applyMedia, describeError, fetchMedia } from '../api/hostClient';
import { playbackLabel, trackArtist, trackTitle } from '../media/format';
import { publishMediaStatus } from '../notifications/mediaNotification';
import type { HostConfig, MediaAction, MediaStatus } from '../types';
import { Card } from './Card';
import { VolumePill } from './VolumePill';

const POLL_MS = 10_000;

type Props = {
  config: HostConfig;
};

/**
 * The player and the output volume on the laptop. A tap sends one fixed
 * command and the host reads the new state back, so the card never guesses.
 *
 * The volume bar talks to the host while the finger moves, at most once every
 * 120 ms, and it always sends the last value when the finger lifts.
 */
export function MediaCard({ config }: Props) {
  const [status, setStatus] = useState<MediaStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [muteBusy, setMuteBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  // A drag owns the volume, so a poll must not pull the bar back under it.
  const dragging = useRef(false);
  const queued = useRef<number | null>(null);
  const sending = useRef(false);
  // The level to come back to after a mute.
  const restore = useRef(50);

  useEffect(() => {
    let active = true;
    const read = () => {
      if (dragging.current) {
        return;
      }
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
    async (
      key: string,
      action: MediaAction,
      value?: string | number | boolean,
      quiet = false,
    ) => {
      if (busy) {
        return;
      }
      setBusy(key);
      try {
        setStatus(await applyMedia(config, action, value));
        setNote(null);
      } catch (err) {
        const message = describeError(err);
        if (quiet) {
          // A button in the shade cannot open a dialog over another app.
          setNote(message);
        } else {
          Alert.alert('Could not send it', message);
        }
      } finally {
        setBusy(null);
      }
    },
    [busy, config],
  );

  const flushVolume = useCallback(async () => {
    if (sending.current) {
      return;
    }
    sending.current = true;
    let next: MediaStatus | null = null;
    let failure: string | null = null;
    try {
      while (queued.current !== null) {
        const value = queued.current;
        queued.current = null;
        try {
          next = await applyMedia(config, 'volume', value);
        } catch (err) {
          failure = describeError(err);
        }
      }
    } finally {
      sending.current = false;
    }
    if (next) {
      setStatus(next);
      setNote(null);
    } else if (failure) {
      setNote(failure);
    }
  }, [config]);

  const setVolume = useCallback(
    (value: number) => {
      queued.current = value;
      void flushVolume();
    },
    [flushVolume],
  );

  const toggleMute = useCallback(async () => {
    if (!status || muteBusy) {
      return;
    }
    const volume = status.volume;
    setMuteBusy(true);
    try {
      if (volume.muted) {
        // Unmute, then put the level back where the person left it.
        await applyMedia(config, 'mute', false);
        setStatus(await applyMedia(config, 'volume', restore.current));
      } else {
        if ((volume.level ?? 0) > 0) {
          restore.current = volume.level as number;
        }
        setStatus(await applyMedia(config, 'mute', true));
      }
      setNote(null);
    } catch (err) {
      setNote(describeError(err));
    } finally {
      setMuteBusy(false);
    }
  }, [config, muteBusy, status]);

  // The shade shows this player, and its buttons reach the host from the app.
  useEffect(() => {
    publishMediaStatus(status);
  }, [status]);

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
        <View className="mt-4 border-t border-ink-700 pt-4">
          <View className="mb-2 flex-row items-center justify-between">
            <Text className="text-[11px] uppercase tracking-[2px] text-fog-500">Volume</Text>
            <Text className="text-xs text-fog-500">{muted ? 'Muted' : 'Drag to set'}</Text>
          </View>
          <VolumePill
            level={level}
            muted={muted}
            disabled={muteBusy}
            onVolume={setVolume}
            onToggleMute={() => void toggleMute()}
            onDraggingChange={(on) => {
              dragging.current = on;
            }}
          />
          {note ? (
            <Text accessibilityLiveRegion="polite" className="mt-2 text-xs text-rose-400">
              {note}
            </Text>
          ) : null}
        </View>
      ) : null}
    </Card>
  );
}
