import { describe, expect, it } from 'vitest';
import { replay, type Entry } from '@bitcoin-basis/engine';
import { buildItems } from '../lib/entry-list.ts';
import { buildDemoBook } from '../demo/demo-data.ts';
import { entryWorth, whereNow } from '../lib/worth-now.ts';
import { additions, additionsTotal, additionWorth, insteadOfNow, partsGone } from './additions.ts';

const tz = 'UTC';
const buy = (id: string, at: string, extra: Record<string, unknown> = {}) => ({ id, kind: 'buy', at, tz, wallet: 'w1', sats: 1000, costCents: 500, tier: 'documented', ...extra }) as unknown as Entry;
const lot = (id: string, acquiredAt: string, costCents: number) => ({ id, kind: 'opening-lot', at: '2026-11-01T00:00:00Z', tz, wallet: 'w1', acquiredAt, sats: 2000, costCents, tier: 'reconstructed', origin: 'x' }) as unknown as Entry;
const ira = (id: string, at: string) => ({ id, kind: 'retirement-buy', at, tz, wallet: 'w2', sats: 3000, costCents: 900 }) as unknown as Entry;

const got = (id: string, at: string, source: Record<string, unknown>, valueCents = 800) => ({ id, kind: 'receive', at, tz, wallet: 'w1', sats: 1000, valueCents, source }) as unknown as Entry;

describe('additions', () => {
  it('lists buys, retirement purchases and imported lots, newest first by when they were bought', () => {
    const rows = additions(buildItems([buy('b1', '2026-10-01T10:00:00Z'), lot('l1', '2026-10-15T10:00:00Z', 700), ira('r1', '2026-09-01T10:00:00Z'), buy('b2', '2026-11-20T10:00:00Z')]));
    expect(rows.map((r) => r.run.item.id)).toEqual(['b2', 'l1', 'b1', 'r1']);
    // An imported lot is dated when it was bought, not when it was imported.
    expect(rows[1]).toMatchObject({ date: '2026-10-15', tier: 'reconstructed', retirement: false });
    expect(rows[3]).toMatchObject({ wallet: 'w2', tier: null, retirement: true, costCents: 900 });
  });

  it('leaves out imported lots that cost nothing, removed entries and other kinds', () => {
    const entries = [lot('free', '2026-10-15T10:00:00Z', 0), buy('gone', '2026-10-01T10:00:00Z'), { id: 'del', kind: 'delete', at: '2026-10-02T00:00:00Z', tz, replaces: 'gone', reason: 'Mistake' } as unknown as Entry, { id: 'm1', kind: 'move', at: '2026-10-03T00:00:00Z', tz, from: 'w1', to: 'w2', sats: 10, feeSats: 0 } as unknown as Entry];
    expect(additions(buildItems(entries))).toEqual([]);
  });

  it('lists Bitcoin received with how it came in, at its value that day (a gift at the giver’s cost)', () => {
    const rows = additions(
      buildItems([
        got('inc', '2026-10-05T10:00:00Z', { type: 'income' }),
        got('back', '2026-10-04T10:00:00Z', { type: 'rebate' }),
        got('gift', '2026-10-03T10:00:00Z', { type: 'gift', giverCostCents: 300, giverAcquiredAt: '2020-01-01T00:00:00Z' }),
        got('who', '2026-10-02T10:00:00Z', { type: 'gift' }),
        got('heir', '2026-10-01T10:00:00Z', { type: 'inherited' }),
        got('own', '2026-10-06T10:00:00Z', { type: 'frozen-payout', fromWallet: 'w9' }), // your own coins coming back
      ]),
    );
    expect(rows.map((r) => [r.run.item.id, r.kind, r.costCents, r.tier])).toEqual([
      ['inc', 'income', 800, 'documented'],
      ['back', 'rebate', 800, 'documented'],
      ['gift', 'gift', 300, 'documented'],
      ['who', 'gift', null, 'unknown'],
      ['heir', 'inherited', 800, 'documented'],
    ]);
    // A gift is dated the day it came, not the day the giver bought it.
    expect(rows[2]?.date).toBe('2026-10-03');
  });

  it('keeps the loan interest beside the gain, and the Total adds up the rows', () => {
    const PRICE = 100_000_000; // 1,000 sats are worth $10.00
    const rows = additions(buildItems([buy('b1', '2026-10-03T10:00:00Z'), buy('b2', '2026-10-02T10:00:00Z'), got('who', '2026-10-01T10:00:00Z', { type: 'gift' })]), new Map([['b1', 120]]));
    const worth = rows.map((r) => additionWorth(r, PRICE));
    // $10.00 − $5.00: before the $1.20 of interest, which has its own line.
    expect(worth[0]).toMatchObject({ valueCents: 1000, gainCents: 500, percent: 100 });
    expect(rows[0]?.interestCents).toBe(120);
    expect(worth[1]).toMatchObject({ valueCents: 1000, gainCents: 500, percent: 100 });
    // No known cost: worth something, but no gain to show.
    expect(worth[2]).toMatchObject({ valueCents: 1000, gainCents: null, percent: null });
    const t = additionsTotal(rows, PRICE);
    expect(t).toMatchObject({ interestCents: 120, unknownCost: 1 });
    expect(t.worth).toMatchObject({ sats: 3000, costCents: 1000, valueCents: 3000, gainCents: 1000 });
    expect(additionsTotal(rows, null).worth).toMatchObject({ valueCents: null, gainCents: null });
  });

  it('shows the latest version of an edited purchase', () => {
    const rows = additions(buildItems([buy('b1', '2026-10-01T10:00:00Z'), buy('b1v2', '2026-10-01T10:00:00Z', { replaces: 'b1', costCents: 650 })]));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.costCents).toBe(650);
  });
});

describe('coins that have left', () => {
  const PRICE = 100_000_000; // 1,000 sats are worth $10.00
  const at = '2026-10-01T10:00:00Z';
  const wallet = (id: string) => ({ id: `e-${id}`, kind: 'wallet', at: '2026-01-01T00:00:00Z', tz, wallet: id, name: id, type: 'exchange', defaultProof: '' }) as unknown as Entry;
  const give = (id: string, w: string, sats: number, lotId: string, to = 'person') => ({ id, kind: 'give', at: '2026-10-03T10:00:00Z', tz, wallet: w, sats, valueCents: 1, to, recipient: 'Sam', picks: [{ lotId, sats }] }) as unknown as Entry;
  const move = { id: 'm', kind: 'move', at: '2026-10-02T10:00:00Z', tz, from: 'w1', to: 'w2', sats: 1000, feeSats: 0, feeValueCents: 0, picks: [{ lotId: 'b', sats: 1000 }] } as unknown as Entry;
  const rowsOf = (entries: Entry[]) => {
    const state = replay(entries);
    expect(state.errors).toEqual([]);
    return additions(buildItems(entries), new Map([['b', 100]]), whereNow(state));
  };
  const base = [wallet('w1'), wallet('w2'), buy('b', at)];

  it('bought, moved and all given away: no worth and no gain, and it says so', () => {
    const [row] = rowsOf([...base, move, give('g1', 'w2', 400, 'm:b'), give('g2', 'w2', 600, 'm:b')]);
    if (row === undefined) throw new Error('no row');
    expect(additionWorth(row, PRICE)).toEqual({ sats: 1000, costCents: 500, valueCents: null, gainCents: null, percent: null });
    expect(insteadOfNow(row.now)).toBe('Given away');
    expect(partsGone(row.now)).toEqual([]);
    const t = additionsTotal([row], PRICE);
    expect(t).toMatchObject({ held: { sats: 0, costCents: 0 }, interestCents: 0 });
    expect(t.worth).toMatchObject({ sats: 1000, costCents: 500, valueCents: 0, gainCents: 0 });
  });

  it('partly given away: the worth, gain and percent of the rest only', () => {
    const [row] = rowsOf([...base, move, give('g1', 'w2', 400, 'm:b')]);
    if (row === undefined) throw new Error('no row');
    // 600 of 1,000 sats left: worth $6.00, cost $3.00.
    expect(additionWorth(row, PRICE)).toEqual({ sats: 1000, costCents: 500, valueCents: 600, gainCents: 300, percent: 100 });
    expect(insteadOfNow(row.now)).toBeNull();
    expect(partsGone(row.now)).toEqual([{ kind: 'given', sats: 400 }]);
    expect(additionsTotal([row], PRICE)).toMatchObject({ held: { sats: 600, costCents: 300 }, interestCents: 100 });
  });

  it('names how they left; a fee on the way out is not it, and coins in a frozen wallet are frozen', () => {
    const sell = { id: 's', kind: 'sell', at: '2026-10-03T10:00:00Z', tz, wallet: 'w1', sats: 400, proceedsCents: 9, spent: false, picks: [{ lotId: 'b', sats: 400 }] } as unknown as Entry;
    const withFee = { ...move, sats: 900, feeSats: 100, feeValueCents: 1 } as unknown as Entry;
    const freeze = { id: 'f', kind: 'wallet-freeze', at: '2026-10-05T00:00:00Z', tz, wallet: 'w2' } as unknown as Entry;
    const word = (entries: Entry[]) => insteadOfNow(rowsOf(entries)[0]?.now ?? null);
    expect(word([...base, sell, give('g', 'w1', 600, 'b')])).toBe('None left');
    expect(word([...base, withFee, give('g', 'w2', 900, 'm:b', 'charity')])).toBe('Given away');
    expect(word([...base, move, freeze])).toBe('Frozen');
    expect(partsGone(rowsOf([...base, withFee])[0]?.now ?? null)).toEqual([{ kind: 'fees', sats: 100 }]);
  });

  it('agrees with the details of every purchase in the demo book', () => {
    const { entries } = buildDemoBook();
    const state = replay(entries);
    const rows = additions(buildItems(entries), new Map(), whereNow(state)).filter((r) => !r.retirement);
    expect(rows.some((r) => partsGone(r.now).length > 0)).toBe(true);
    for (const r of rows) {
      const w = entryWorth(state, [r.run.item.id, ...r.run.item.versions.map((v) => v.id)], PRICE);
      const row = additionWorth(r, PRICE);
      expect(row.valueCents ?? 0, r.run.item.id).toBe(w.held.valueCents);
      expect((r.now?.held ?? []).reduce((s, l) => s + l.sats, 0)).toBe(w.held.sats);
      expect(r.now?.frozenSats).toBe(w.frozen.sats);
      expect([...(r.now?.gone.values() ?? [])].reduce((s, n) => s + n, 0)).toBe(w.gone.reduce((s, g) => s + g.sats, 0));
      expect(r.sats).toBe(w.held.sats + w.frozen.sats + w.gone.reduce((s, g) => s + g.sats, 0));
    }
  });
});
