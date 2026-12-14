import type { AdminRequest } from '../types';

/**
 * The card's small rules, kept pure so the tests can call them.
 */

/** The command on one line, with single spaces. */
export function commandText(argv: string[]): string {
  return argv.join(' ').replace(/\s+/g, ' ').trim();
}

/**
 * Wrap the command for the card. A long command stops after `maxLines`, and
 * the last line ends with an ellipsis, so the card stays short.
 */
export function commandLines(argv: string[], width = 44, maxLines = 6): string[] {
  const words = commandText(argv).split(' ').filter(Boolean);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= width) {
      current = candidate;
      continue;
    }
    if (current) {
      lines.push(current);
    }
    current = word;
  }
  if (current) {
    lines.push(current);
  }
  if (lines.length <= maxLines) {
    return lines;
  }
  const kept = lines.slice(0, maxLines);
  kept[maxLines - 1] = `${kept[maxLines - 1].slice(0, width - 1)}…`;
  return kept;
}

/** The folder, cut from the left, so the last part stays readable. */
export function folderLabel(cwd: string, max = 48): string {
  const value = cwd.trim();
  if (!value) {
    return '';
  }
  if (value.length <= max) {
    return value;
  }
  return `…${value.slice(-(max - 1))}`;
}

export function countdownLabel(secondsLeft: number): string {
  if (secondsLeft <= 0) {
    return 'Expired';
  }
  return `${secondsLeft} s left`;
}

/** An allow needs a live request, a stored password, and no other answer running. */
export function allowEnabled(request: AdminRequest | null, busy: boolean): boolean {
  return request !== null && request.store && !busy;
}

/** The window text on the dashboard, in whole minutes. */
export function windowLabel(secondsLeft: number): string {
  const minutes = Math.max(1, Math.ceil(secondsLeft / 60));
  return `Admin requests are allowed for ${minutes} more ${minutes === 1 ? 'minute' : 'minutes'}.`;
}

/** The command on the card, or a plain note when the host sent none. */
export function requestTitle(request: AdminRequest): string {
  const text = commandText(request.argv);
  return text || 'sudo';
}
