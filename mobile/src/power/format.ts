/** A short time for a scheduled action, in the phone's own time zone. */
export function formatWhen(at: string, now: Date = new Date()): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) {
    return 'soon';
  }
  const time = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (date.toDateString() === now.toDateString()) {
    return `today at ${time}`;
  }
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  if (date.toDateString() === tomorrow.toDateString()) {
    return `tomorrow at ${time}`;
  }
  const day = date.toLocaleDateString([], { month: 'short', day: 'numeric' });
  return `${day} at ${time}`;
}

/** "45 min", "1 h", "2 h 30 min". */
export function countdown(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return 'now';
  }
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) {
    return `${minutes} min`;
  }
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

export function powerLabel(action: 'reboot' | 'shutdown'): string {
  return action === 'reboot' ? 'Reboot' : 'Shut down';
}
