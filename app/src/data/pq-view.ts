import type { PostQuantumStatus } from '../vault/index.ts';

/** Grey while off and not ready, orange once every passkey is ready, green when on. */
export type PqTone = 'off' | 'ready' | 'on';

export interface PqView {
  /** The status line, e.g. `Off · 1 of 2 passkeys ready`, `On since Dec 3, 2026`. */
  readonly status: string;
  readonly tone: PqTone;
  /** A second line saying what to do, or `null`. */
  readonly note: string | null;
  /** Show the "Turn on" button. */
  readonly canTurnOn: boolean;
}

/** This device's passkey can't get ready: a damaged ML-KEM key record on the server (docs/sync-protocol.md). */
export const STUCK = 'This passkey can’t get ready: your server holds a damaged post-quantum key for it, which has to be removed by hand. See “Damaged post-quantum key” in docs/sync-protocol.md.';

/** `Dec 3, 2026` from a device timestamp (local day, always with the year). */
export function sinceDate(ms: number): string {
  return new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

/** Settings › Security, "Post-quantum protection": what to say for this status. */
export function describePq(s: PostQuantumStatus): PqView {
  if (s.on) return { status: s.since === null ? 'On' : `On since ${sinceDate(s.since)}`, tone: 'on', note: null, canTurnOn: false };
  if (!s.supported) return { status: 'Off', tone: 'off', note: 'Not available in this browser. Use Chrome to turn it on.', canTurnOn: false };
  if (s.stuck) return { status: s.ready !== null && s.total !== null ? `Off · ${s.ready} of ${s.total} ${s.total === 1 ? 'passkey' : 'passkeys'} ready` : 'Off', tone: 'off', note: STUCK, canTurnOn: false };
  const { ready, total } = s;
  if (ready === null || total === null || total === 0) return { status: 'Off', tone: 'off', note: null, canTurnOn: false };
  if (ready >= total) {
    const all = total === 1 ? 'your passkey is ready' : total === 2 ? 'both passkeys ready' : `all ${total} passkeys ready`;
    return { status: `Off · ${all}`, tone: 'ready', note: null, canTurnOn: s.canTurnOn };
  }
  const missing = total - ready;
  const note =
    total === 1
      ? 'Unlock once with your passkey in Chrome. It gets ready by itself.'
      : missing === 1
        ? 'Unlock once with your other passkey in Chrome. It gets ready by itself.'
        : 'Unlock once with each of your other passkeys in Chrome. They get ready by themselves.';
  return { status: `Off · ${ready} of ${total} ${total === 1 ? 'passkey' : 'passkeys'} ready`, tone: 'off', note, canTurnOn: false };
}
