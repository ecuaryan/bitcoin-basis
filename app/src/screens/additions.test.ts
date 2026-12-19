import { describe, expect, it } from 'vitest';
import type { Entry } from '@bitcoin-basis/engine';
import { buildItems } from '../lib/entry-list.ts';
import { additions, additionsTotal, additionWorth } from './additions.ts';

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
