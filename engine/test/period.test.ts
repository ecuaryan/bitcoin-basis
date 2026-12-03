/** Worth as of an earlier moment (Holdings' "change over" line): hand-worked examples. All data here is made up. */
import { describe, expect, test } from 'vitest';
import { worthAsOf } from '../src/period.ts';
import { holdings } from '../src/reports.ts';
import { replay } from '../src/replay.ts';
import { allBitcoin } from '../src/retirement.ts';
import type { Entry } from '../src/types.ts';
import { buy, cents, edit, move, noon, pick, sats, sell, TZ, wallet } from './helpers.ts';
import { exampleCoins, exampleLoan } from './loan-helpers.ts';

/** The period starts at midnight UTC on June 1, 2026, when Bitcoin was $50,000. */
const START = '2026-06-01T00:00:00Z';
const P0 = cents('50000');

const freeze = (id: string, w: string, date: string): Entry => ({ id, kind: 'wallet-freeze', at: noon(date), tz: TZ, wallet: w });
const del = (id: string, target: string, date: string): Entry => ({ id, kind: 'delete', at: noon(date), tz: TZ, replaces: target, reason: 'typo' });
const snapshot = (id: string, w: string, date: string, btc: string): Entry => ({ id, kind: 'retirement-snapshot', at: noon(date), tz: TZ, wallet: w, sats: sats(btc) });
const rbuy = (id: string, w: string, date: string, btc: string, dollars: string): Entry => ({ id, kind: 'retirement-buy', at: noon(date), tz: TZ, wallet: w, sats: sats(btc), costCents: cents(dollars) });

/** One BTC bought in January for $40,000: $50,000 at the start. */
const base = (): Entry[] => [wallet('ex'), wallet('cold', 'self-custody'), buy('L1', 'ex', '2026-01-10', '1', '40000')];

const at = (entries: Entry[], when = START, price = P0) => worthAsOf(entries, when, price);

describe('what was held at the start, at the start price', () => {
  test('coins bought after the start are not counted (1 BTC × $50,000)', () => {
    expect(at([...base(), buy('B', 'ex', '2026-07-01', '0.5', '30000')])).toEqual({ sats: sats('1'), valueCents: cents('50000') });
  });

  test('an entry dated exactly at the start counts; one a second later does not', () => {
    const exactly = { ...buy('B', 'ex', '2026-06-01', '0.5', '25000'), at: START };
    expect(at([...base(), exactly])).toEqual({ sats: sats('1.5'), valueCents: cents('75000') });
    expect(at([...base(), { ...exactly, at: '2026-06-01T00:00:01Z' }])).toEqual({ sats: sats('1'), valueCents: cents('50000') });
  });

  test('records that start after the start: nothing held, worth $0', () => {
    expect(at([wallet('ex'), buy('B', 'ex', '2026-07-01', '0.5', '30000')])).toEqual({ sats: 0, valueCents: 0 });
  });

  test('a wallet added after the start still holds coins bought before it', () => {
    const late = { ...wallet('late'), at: noon('2026-09-01') };
    expect(at([late, buy('B', 'late', '2026-02-01', '0.2', '9000')])).toEqual({ sats: sats('0.2'), valueCents: cents('10000') });
  });

  test('sales and network fees before the start count; a sale after it does not', () => {
    // March: 0.5 BTC to cold, 10,000 sats fee; April: 0.1 BTC sold. Left at the start: 0.3999 in ex + 0.5 in cold = 0.8999 BTC.
    const entries = [
      ...base(),
      move('M', 'ex', 'cold', '2026-03-01', sats('0.5'), 10_000, '6', [pick('L1', '0.5001')]),
      sell('S1', 'ex', '2026-04-01', [pick('L1', '0.1')], '4500'),
      sell('S2', 'cold', '2026-07-01', [pick('M:L1', '0.5')], '30000'),
    ];
    // 0.3999 BTC $19,995 + 0.5 BTC $25,000.
    expect(at(entries)).toEqual({ sats: sats('0.8999'), valueCents: cents('44995') });
  });

  test('each lot is valued on its own, like the hero: three 0.1 BTC lots at $33,333.33', () => {
    const entries = [wallet('ex'), buy('A', 'ex', '2026-01-01', '0.1', '3000'), buy('B', 'ex', '2026-02-01', '0.1', '3000'), buy('C', 'ex', '2026-03-01', '0.1', '3000')];
    // Each $3,333.333 → $3,333.33; 0.3 BTC in one piece would be $10,000.00.
    expect(at(entries, START, cents('33333.33')).valueCents).toBe(cents('9999.99'));
  });

  test('an entry replay refuses counts no more here than in the full replay', () => {
    expect(at([...base(), sell('S', 'ex', '2026-03-01', [pick('L1', '2')], '100000')])).toEqual({ sats: sats('1'), valueCents: cents('50000') });
  });
});

describe("today's corrected records decide what was held", () => {
  test('an edit made after the start applies: the purchase was 0.8 BTC, not 1', () => {
    const L1 = buy('L1', 'ex', '2026-01-10', '1', '40000');
    const fixed = edit(L1, { id: 'E1', sats: sats('0.8'), costCents: cents('32000'), reason: 'typo' });
    expect(at([wallet('ex'), L1, fixed])).toEqual({ sats: sats('0.8'), valueCents: cents('40000') });
  });

  test('an edit that moves a purchase to after the start takes it out', () => {
    const B = buy('B', 'ex', '2026-05-01', '0.5', '24000');
    expect(at([...base(), B, edit(B, { id: 'E2', at: noon('2026-07-01'), reason: 'wrong date' })])).toEqual({ sats: sats('1'), valueCents: cents('50000') });
  });

  test('a purchase deleted after the start never counts, and no earlier version comes back', () => {
    const B = buy('B', 'ex', '2026-05-01', '0.5', '24000');
    const B2 = edit(B, { id: 'E3', sats: sats('0.6'), reason: 'fee' });
    expect(at([...base(), B, B2, del('D', 'E3', '2026-08-01')])).toEqual({ sats: sats('1'), valueCents: cents('50000') });
  });
});

describe('wallet status as of the start', () => {
  const ftx = (): Entry[] => [...base(), wallet('ftx'), buy('F', 'ftx', '2026-02-01', '0.5', '20000')];

  test('a wallet frozen before the start is left out', () => {
    expect(at([...ftx(), freeze('Z', 'ftx', '2026-04-01')])).toEqual({ sats: sats('1'), valueCents: cents('50000') });
  });

  test('a wallet frozen after the start still counted then (and not now)', () => {
    const entries = [...ftx(), freeze('Z', 'ftx', '2026-07-01')];
    expect(at(entries)).toEqual({ sats: sats('1.5'), valueCents: cents('75000') });
    expect(at(entries, '2026-12-01T00:00:00Z')).toEqual({ sats: sats('1'), valueCents: cents('50000') });
  });

  test("a retirement wallet's balance then: its balance note before purchases were logged", () => {
    // March note 0.2 BTC; July purchase 0.1 BTC (purchases replace notes); August note 0.3 BTC.
    const entries = [...base(), wallet('ira', 'retirement'), snapshot('S1', 'ira', '2026-03-01', '0.2'), rbuy('R1', 'ira', '2026-07-01', '0.1', '6000'), snapshot('S2', 'ira', '2026-08-01', '0.3')];
    expect(at(entries)).toEqual({ sats: sats('1.2'), valueCents: cents('60000') });
    expect(at(entries, '2026-07-15T00:00:00Z')).toEqual({ sats: sats('1.1'), valueCents: cents('55000') });
  });

  test('a retirement purchase before the start: purchases, not the later-dated note', () => {
    const entries = [...base(), wallet('ira', 'retirement'), rbuy('R0', 'ira', '2026-02-01', '0.05', '2000'), snapshot('S1', 'ira', '2026-03-01', '0.2')];
    expect(at(entries)).toEqual({ sats: sats('1.05'), valueCents: cents('52500') });
  });
});

describe('agrees with the full replay', () => {
  test("after every entry it is the hero's figure (allBitcoin over replay), loan records and all", () => {
    const entries = [...exampleCoins(), ...exampleLoan()];
    const state = replay(entries);
    const total = allBitcoin(state, holdings(state), P0).total;
    expect(at(entries, '2030-01-01T00:00:00Z')).toEqual({ sats: total.sats, valueCents: total.valueCents });
  });

  test('mid-way it is what replay held at that moment', () => {
    const entries = exampleCoins();
    const when = '2025-02-15T00:00:00Z';
    const then = replay(entries.filter((e) => e.kind === 'wallet' || e.at <= when));
    const total = allBitcoin(then, holdings(then), P0).total;
    expect(at(entries, when)).toEqual({ sats: total.sats, valueCents: total.valueCents });
    expect(total.sats).toBe(sats('0.14962331'));
  });
});
