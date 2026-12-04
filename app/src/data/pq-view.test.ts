import { describe, expect, it } from 'vitest';
import type { PostQuantumStatus } from '../vault/index.ts';
import { describePq, sinceDate, STUCK } from './pq-view.ts';

const base: PostQuantumStatus = { supported: true, on: false, ready: 1, total: 2, canTurnOn: false, since: null, stuck: false };

describe('the post-quantum status line', () => {
  it('off and not every passkey ready: grey, the count, and what to do', () => {
    expect(describePq(base)).toEqual({ status: 'Off · 1 of 2 passkeys ready', tone: 'off', note: 'Unlock once with your other passkey in Chrome. It gets ready by itself.', canTurnOn: false });
    expect(describePq({ ...base, ready: 1, total: 3 }).note).toBe('Unlock once with each of your other passkeys in Chrome. They get ready by themselves.');
    expect(describePq({ ...base, ready: 0, total: 1 })).toMatchObject({ status: 'Off · 0 of 1 passkey ready', note: 'Unlock once with your passkey in Chrome. It gets ready by itself.' });
  });

  it('every passkey ready: orange, with the button', () => {
    expect(describePq({ ...base, ready: 2, canTurnOn: true })).toEqual({ status: 'Off · both passkeys ready', tone: 'ready', note: null, canTurnOn: true });
    expect(describePq({ ...base, ready: 4, total: 4, canTurnOn: true }).status).toBe('Off · all 4 passkeys ready');
    expect(describePq({ ...base, ready: 1, total: 1, canTurnOn: true }).status).toBe('Off · your passkey is ready');
  });

  it('on: green, with the date it was turned on (with the year)', () => {
    const since = new Date(2026, 11, 3, 15, 30).getTime();
    expect(sinceDate(since)).toBe('Dec 3, 2026');
    expect(describePq({ ...base, on: true, since })).toEqual({ status: 'On since Dec 3, 2026', tone: 'on', note: null, canTurnOn: false });
    expect(describePq({ ...base, on: true, supported: false, since: null })).toMatchObject({ status: 'On', note: null });
  });

  it('a browser without ML-KEM, or counts unknown (no passkey session online)', () => {
    expect(describePq({ ...base, supported: false })).toEqual({ status: 'Off', tone: 'off', note: 'Not available in this browser. Use Chrome to turn it on.', canTurnOn: false });
    expect(describePq({ ...base, ready: null, total: null })).toEqual({ status: 'Off', tone: 'off', note: null, canTurnOn: false });
  });

  it('this passkey stuck on a damaged key record: says so and where to look, instead of "unlock once"', () => {
    expect(describePq({ ...base, ready: 1, total: 2, stuck: true })).toEqual({ status: 'Off · 1 of 2 passkeys ready', tone: 'off', note: STUCK, canTurnOn: false });
    expect(describePq({ ...base, ready: null, total: null, stuck: true }).status).toBe('Off');
    expect(STUCK).toContain('Damaged post-quantum key');
  });
});
