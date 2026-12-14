import { useEffect, useRef, useState } from 'react';

import { fetchMediaArt } from '../api/hostClient';
import { playbackLabel, trackArtist, trackTitle } from '../media/format';
import type { HostConfig, MediaAction, MediaStatus } from '../types';
import { hideMedia, notificationsAvailable, onMediaAction, showMedia } from './latchNotify';

/** The actions the shade may send. Anything else is ignored. */
const TRANSPORT: MediaAction[] = ['previous', 'playpause', 'next'];

/**
 * The player state every screen can read. The card writes it, the shade reads
 * it, so the notification does not depend on which screen is open.
 */
let lastStatus: MediaStatus | null = null;
const watchers = new Set<() => void>();

export function publishMediaStatus(status: MediaStatus | null): void {
  lastStatus = status;
  for (const notify of watchers) {
    notify();
  }
}

/**
 * Keep one silent media notification in the shade while the laptop has a player.
 *
 * The buttons come back through JavaScript, so they take the same path as the
 * buttons in the app: one allowlisted command to the host. The cover art is a
 * web URL when the player gives one, and otherwise the laptop sends the file.
 */
export function useMediaNotification(
  config: HostConfig | null,
  onAction: (action: MediaAction) => void,
): void {
  const [status, setStatus] = useState<MediaStatus | null>(lastStatus);
  const [art, setArt] = useState('');
  const handler = useRef(onAction);
  handler.current = onAction;
  // One picture per track: the same bytes never travel twice.
  const kept = useRef({ key: '', image: '' });

  useEffect(() => {
    const notify = () => setStatus(lastStatus);
    watchers.add(notify);
    notify();
    return () => {
      watchers.delete(notify);
    };
  }, []);

  const playback = status?.playback;
  const playing = playback?.status === 'Playing';
  const active =
    notificationsAvailable &&
    Boolean(status?.capabilities.playback) &&
    Boolean(playback?.available) &&
    playback?.player != null &&
    playback?.status !== 'Stopped';

  const title = playback ? trackTitle(playback) : '';
  const text = playback ? trackArtist(playback) ?? playbackLabel(playback) : '';
  const position = playback?.position ?? -1;
  const length = playback?.length ?? -1;
  const module = playback?.art ?? '';
  const artKey = module ? `${module}|${playback?.title ?? ''}|${playback?.artist ?? ''}` : '';

  useEffect(() => {
    if (!artKey || !config) {
      kept.current = { key: '', image: '' };
      setArt('');
      return;
    }
    if (/^https?:\/\//i.test(module)) {
      // A web picture: Android fetches it for the notification.
      setArt(module);
      return;
    }
    if (kept.current.key === artKey) {
      setArt(kept.current.image);
      return;
    }
    let alive = true;
    fetchMediaArt(config)
      .then((image) => {
        if (!alive) {
          return;
        }
        kept.current = { key: artKey, image };
        setArt(image);
      })
      .catch(() => {
        // No picture is not an error. The shade shows the app logo instead.
        if (alive) {
          setArt('');
        }
      });
    return () => {
      alive = false;
    };
  }, [artKey, config, module]);

  useEffect(() => {
    if (!active) {
      hideMedia();
      return;
    }
    showMedia(title, text, playing, position, length, art);
  }, [active, art, length, playing, position, text, title]);

  useEffect(() => {
    return onMediaAction(({ action }) => {
      if (TRANSPORT.includes(action as MediaAction)) {
        handler.current(action as MediaAction);
      }
    }).remove;
  }, []);
}
