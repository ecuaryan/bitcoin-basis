import { replay, type BuyEntry, type Entry } from '@bitcoin-basis/engine';
import { describe, expect, it } from 'vitest';
import { amountText, choosePicks, keepSavedPicks, localInputFor, lotsAvailable, parseAmount, pastedAmount, trialReplay, zonedInstant } from './model.ts';

const wallet: Entry = { id: 'w1', kind: 'wallet', at: '2024-01-01T00:00:00Z', tz: 'America/Boise', wallet: 'ex', name: 'Ex', type: 'exchange', defaultProof: '' };
const buy = (id: string, at: string, sats: number, costCents: number): BuyEntry => ({ id, kind: 'buy', at, tz: 'America/Boise', wallet: 'ex', sats, costCents, tier: 'documented' });
const book: Entry[] = [wallet, buy('b1', '2024-02-01T17:00:00Z', 50_000_000, 2_000_000), buy('b2', '2025-03-01T17:00:00Z', 30_000_000, 2_400_000)];

describe('amounts', () => {
  it('parses BTC, sats and USD without floats', () => {
    expect(parseAmount('0.0074 2665', 'btc', null)).toBe(742_665);
    expect(parseAmount('1,500', 'sats', null)).toBe(1500);
    expect(parseAmount('$750', 'usd', 7_500_000)).toBe(1_000_000);
    expect(parseAmount('750', 'usd', null)).toBeNull();
    expect(parseAmount('0.123456789', 'btc', null)).toBeNull();
  });
  it('keeps the same amount when switching units', () => {
    expect(amountText(1_000_000, 'usd', 7_500_000)).toBe('750.00');
    expect(amountText(1_000_000, 'btc', null)).toBe('0.01000000');
  });
  it('an amount too large to represent at the price is no amount, never a crash', () => {
    expect(parseAmount('999999999999', 'usd', 1)).toBeNull();
    expect(amountText(2_100_000_000_000_000, 'usd', 100_000_000_000_000)).toBe('');
  });
});

describe('pasted amounts', () => {
  it('reads a plain BTC figure, with or without its unit', () => {
    expect(pastedAmount('0.00123456', 'btc')).toEqual({ unit: 'btc', text: '0.00123456' });
    expect(pastedAmount(' 0.00123456 BTC\n', 'usd')).toEqual({ unit: 'btc', text: '0.00123456' });
    expect(pastedAmount('₿0.5', 'sats')).toEqual({ unit: 'btc', text: '0.5' });
    expect(pastedAmount('.25', 'btc')).toEqual({ unit: 'btc', text: '0.25' });
  });
  it('takes sats and dollars by their unit, and drops grouping commas', () => {
    expect(pastedAmount('12,345 sats', 'btc')).toEqual({ unit: 'sats', text: '12345' });
    expect(pastedAmount('$1,250.00', 'btc')).toEqual({ unit: 'usd', text: '1250.00' });
    expect(pastedAmount('50 USD', 'btc')).toEqual({ unit: 'usd', text: '50' });
  });
  it('picks the number that names its unit over the first one', () => {
    expect(pastedAmount('Bought $123.45 of bitcoin: 0.0012 BTC', 'btc')).toEqual({ unit: 'usd', text: '123.45' });
    expect(pastedAmount('Order 42 filled: 0.0012 BTC', 'usd')).toEqual({ unit: 'btc', text: '0.0012' });
  });
  it('reads an unmarked number with many decimals as BTC, else in the unit picked, and caps BTC at 8 decimals', () => {
    expect(pastedAmount('0.001', 'usd')).toEqual({ unit: 'btc', text: '0.001' });
    expect(pastedAmount('25', 'usd')).toEqual({ unit: 'usd', text: '25' });
    expect(pastedAmount('0.123456789', 'btc')).toEqual({ unit: 'btc', text: '0.12345678' });
  });
  it('gives nothing when there is no number', () => {
    expect(pastedAmount('', 'btc')).toBeNull();
    expect(pastedAmount('hello', 'btc')).toBeNull();
  });
});

describe('time zones', () => {
  it('round-trips a wall-clock time in Boise', () => {
    const at = zonedInstant('2026-11-20T12:00', 'America/Boise');
    expect(at).toBe('2026-11-20T19:00:00Z');
    expect(localInputFor(at as string, 'America/Boise')).toBe('2026-11-20T12:00');
    expect(zonedInstant('2026-07-04T12:00', 'America/Boise')).toBe('2026-07-04T18:00:00Z');
  });
});

describe('coin choice and trial replay', () => {
  const state = replay(book);
  it('oldest first, or only the ticked coins', () => {
    const lots = lotsAvailable(state, book, 'ex', '2026-01-01T00:00:00Z');
    expect(choosePicks(lots, 60_000_000, 'oldest', new Set())).toEqual([
      { lotId: 'b1', sats: 50_000_000 },
      { lotId: 'b2', sats: 10_000_000 },
    ]);
    expect(choosePicks(lots, 10_000_000, 'hand', new Set(['b2']))).toEqual([{ lotId: 'b2', sats: 10_000_000 }]);
    expect(choosePicks(lots, 10_000_000, 'hand', new Set())).toBeNull();
  });
  it('gifts: lowest cost first, and ticked lots in that same order', () => {
    // b2 cost $80,000 per BTC, b1 $40,000: b1 is the lower-cost lot (and here also the oldest), so test with a cheaper newer one.
    const cheap: Entry[] = [...book, buy('b3', '2025-06-01T17:00:00Z', 20_000_000, 400_000)];
    const lots = lotsAvailable(replay(cheap), cheap, 'ex', '2026-01-01T00:00:00Z');
    expect(choosePicks(lots, 30_000_000, 'lowest-cost', new Set())).toEqual([
      { lotId: 'b3', sats: 20_000_000 },
      { lotId: 'b1', sats: 10_000_000 },
    ]);
    expect(choosePicks(lots, 25_000_000, 'hand', new Set(['b2', 'b3']), 'lowest-cost')).toEqual([
      { lotId: 'b3', sats: 20_000_000 },
      { lotId: 'b2', sats: 5_000_000 },
    ]);
    expect(choosePicks(lots, 25_000_000, 'hand', new Set(['b2', 'b3']))).toEqual([
      { lotId: 'b2', sats: 25_000_000 },
    ]);
  });
  it('an edit that keeps the amount and the lots keeps its saved split', () => {
    const saved = [{ lotId: 'b1', sats: 5 }, { lotId: 'b2', sats: 10 }];
    expect(keepSavedPicks(saved, 15, 15, 'hand', new Set(['b2', 'b1']))).toEqual(saved);
    expect(keepSavedPicks(saved, 15, 16, 'hand', new Set(['b2', 'b1']))).toBeNull();
    expect(keepSavedPicks(saved, 15, 15, 'hand', new Set(['b1']))).toBeNull();
    expect(keepSavedPicks(saved, 15, 15, 'hand', new Set(['b1', 'b3']))).toBeNull();
    expect(keepSavedPicks(saved, 15, 15, 'lowest-cost', new Set(['b2', 'b1']))).toBeNull();
    expect(keepSavedPicks(undefined, undefined, 15, 'hand', new Set())).toBeNull();
  });
  it('hides coins that did not exist yet', () => {
    expect(lotsAvailable(state, book, 'ex', '2024-06-01T00:00:00Z').map((l) => l.id)).toEqual(['b1']);
  });
  it('times a lot by the version in force: a purchase moved earlier is offered from its new date', () => {
    const edited: Entry = { ...buy('b2v2', '2025-02-01T17:00:00Z', 30_000_000, 2_400_000), replaces: 'b2', reason: 'wrong date' };
    const withEdit = [...book, edited];
    expect(lotsAvailable(replay(withEdit), withEdit, 'ex', '2025-02-15T00:00:00Z').map((l) => l.id)).toEqual(['b1', 'b2']);
    // And one moved later is not offered before it.
    const later: Entry = { ...buy('b2v3', '2025-04-01T17:00:00Z', 30_000_000, 2_400_000), replaces: 'b2v2', reason: 'wrong date' };
    const withLater = [...withEdit, later];
    expect(lotsAvailable(replay(withLater), withLater, 'ex', '2025-03-15T00:00:00Z').map((l) => l.id)).toEqual(['b1']);
  });
  it('times moved coins by the move version in force', () => {
    const cold: Entry = { id: 'w2', kind: 'wallet', at: '2024-01-01T00:00:00Z', tz: 'America/Boise', wallet: 'cold', name: 'Cold', type: 'self-custody', defaultProof: '' };
    const move: Entry = { id: 'm1', kind: 'move', at: '2024-06-01T17:00:00Z', tz: 'America/Boise', from: 'ex', to: 'cold', sats: 10_000_000, feeSats: 0, feeValueCents: 0, picks: [{ lotId: 'b1', sats: 10_000_000 }] };
    const moved: Entry = { ...move, id: 'm1v2', at: '2024-04-01T17:00:00Z', replaces: 'm1', reason: 'wrong date' };
    const all = [...book, cold, move, moved];
    expect(lotsAvailable(replay(all), all, 'cold', '2024-05-01T00:00:00Z').map((l) => l.id)).toEqual(['m1:b1']);
  });
  it('reports a sale that would break and a delete that breaks later entries', () => {
    const sell: Entry = { id: 's1', kind: 'sell', at: '2026-01-01T00:00:00Z', tz: 'America/Boise', wallet: 'ex', sats: 90_000_000, proceedsCents: 1, picks: [{ lotId: 'b1', sats: 90_000_000 }], spent: false };
    expect(trialReplay(book, state, [sell]).problems.length).toBeGreaterThan(0);
    const okSell: Entry = { ...sell, sats: 10_000_000, picks: [{ lotId: 'b1', sats: 10_000_000 }] };
    const withSell = [...book, okSell];
    const del: Entry = { id: 'd1', kind: 'delete', at: '2026-02-01T00:00:00Z', tz: 'America/Boise', replaces: 'b1', reason: 'x' };
    expect(trialReplay(withSell, replay(withSell), [del], 'b1').problems.length).toBeGreaterThan(0);
  });
  it('lets a buy be edited after a sale picked its coins (lot ids stay stable)', () => {
    const sell: Entry = { id: 's1', kind: 'sell', at: '2026-01-01T00:00:00Z', tz: 'America/Boise', wallet: 'ex', sats: 10_000_000, proceedsCents: 1, picks: [{ lotId: 'b1', sats: 10_000_000 }], spent: false };
    const withSell = [...book, sell];
    const edit: Entry = { ...buy('b1v2', '2024-02-01T17:00:00Z', 60_000_000, 2_100_000), replaces: 'b1', reason: 'typo' };
    expect(trialReplay(withSell, replay(withSell), [edit], 'b1').problems).toEqual([]);
    const tooSmall: Entry = { ...edit, sats: 5_000_000 };
    expect(trialReplay(withSell, replay(withSell), [tooSmall], 'b1').problems[0]).toMatch(/^A later entry would stop working/);
  });
});
