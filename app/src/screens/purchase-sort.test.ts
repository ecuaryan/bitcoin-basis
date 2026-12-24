import { describe, expect, it } from 'vitest';
import type { EntryRun } from '../lib/entry-list.ts';
import { DEFAULT_SORT, nextSort, parseSort, sortAdditions, sortValue, SORT_CHOICES } from './purchase-sort.ts';
import type { Addition } from './additions.ts';

// Synthetic purchases: newest first, as the table gets them.
const row = (id: string, at: string, sats: number, costCents: number): Addition => ({ run: { item: { id } } as unknown as EntryRun, kind: 'bought', at, date: at.slice(0, 10), wallet: 'w', sats, costCents, interestCents: 0, now: null, tier: 'documented', retirement: false });
const rows = [
  row('c', '2026-03-01T12:00:00Z', 10_000_000, 900_000), // 0.1 BTC for $9,000
  row('b', '2026-02-01T12:00:00Z', 20_000_000, 1_000_000), // 0.2 BTC for $10,000
  row('a', '2026-01-01T12:00:00Z', 5_000_000, 600_000), // 0.05 BTC for $6,000
];
const PRICE = 10_000_000; // $100,000: worth $10,000, $20,000, $5,000; gain +$1,000, +$10,000, −$1,000
const ids = (r: Addition[]) => r.map((x) => x.run.item.id);

describe('sortAdditions', () => {
  it('sorts by each column, either way', () => {
    expect(ids(sortAdditions(rows, { key: 'date', dir: 'asc' }, PRICE))).toEqual(['a', 'b', 'c']);
    expect(ids(sortAdditions(rows, { key: 'btc', dir: 'desc' }, PRICE))).toEqual(['b', 'c', 'a']);
    expect(ids(sortAdditions(rows, { key: 'perBtc', dir: 'asc' }, PRICE))).toEqual(['b', 'c', 'a']);
    expect(ids(sortAdditions(rows, { key: 'paid', dir: 'desc' }, PRICE))).toEqual(['b', 'c', 'a']);
    expect(ids(sortAdditions(rows, { key: 'now', dir: 'desc' }, PRICE))).toEqual(['b', 'c', 'a']);
    expect(ids(sortAdditions(rows, { key: 'gain', dir: 'asc' }, PRICE))).toEqual(['a', 'c', 'b']);
    expect(ids(sortAdditions(rows, { key: 'pct', dir: 'desc' }, PRICE))).toEqual(['b', 'c', 'a']);
  });
  it('without a price, the figures that need one keep the newest-first order', () => {
    expect(ids(sortAdditions(rows, { key: 'gain', dir: 'desc' }, null))).toEqual(['c', 'b', 'a']);
    expect(ids(sortAdditions([...rows, row('z', '2025-01-01T12:00:00Z', 1, 0)], { key: 'pct', dir: 'desc' }, PRICE))).toEqual(['b', 'c', 'a', 'z']);
  });
  it('sorts by the gain the column shows, and a gift with no known cost goes last', () => {
    const [c, b, a] = rows as [Addition, Addition, Addition];
    const list = [{ ...c, interestCents: 250_000 }, b, a, { ...row('g', '2025-01-01T12:00:00Z', 1_000, 0), costCents: null }];
    expect(ids(sortAdditions(list, { key: 'gain', dir: 'asc' }, PRICE))).toEqual(['a', 'c', 'b', 'g']);
    expect(ids(sortAdditions(list, { key: 'paid', dir: 'asc' }, PRICE)).at(-1)).toBe('g');
  });
  it('goes by what is still held, and what has all left goes last either way', () => {
    const [c, b, a] = rows as [Addition, Addition, Addition];
    const half = { ...b, now: { held: [{ sats: 1_000_000, costCents: 50_000 }], frozenSats: 0, gone: new Map([['sold' as const, 19_000_000]]) } }; // worth $1,000, +$500
    const none = { ...c, now: { held: [], frozenSats: 0, gone: new Map([['given' as const, 10_000_000]]) } };
    for (const dir of ['asc', 'desc'] as const) for (const key of ['now', 'gain', 'pct'] as const) expect(ids(sortAdditions([none, half, a], { key, dir }, PRICE)).at(-1), `${key} ${dir}`).toBe('c');
    expect(ids(sortAdditions([none, half, a], { key: 'now', dir: 'desc' }, PRICE))).toEqual(['a', 'b', 'c']);
    expect(ids(sortAdditions([none, half, a], { key: 'pct', dir: 'desc' }, PRICE))).toEqual(['b', 'a', 'c']);
  });
  it('ties keep the newest first', () => {
    const tie = [row('n', '2026-05-01T12:00:00Z', 1_000, 100), row('o', '2026-04-01T12:00:00Z', 1_000, 100)];
    expect(ids(sortAdditions(tie, { key: 'paid', dir: 'asc' }, PRICE))).toEqual(['n', 'o']);
  });
});

describe('sort choices', () => {
  it('reads and writes the address, falling back to newest first', () => {
    expect(parseSort('gain-asc')).toEqual({ key: 'gain', dir: 'asc' });
    expect(parseSort('nonsense')).toEqual(DEFAULT_SORT);
    expect(parseSort(null)).toEqual(DEFAULT_SORT);
    for (const c of SORT_CHOICES) expect(parseSort(sortValue(c.sort))).toEqual(c.sort);
    // Every order a heading can reach is a menu choice, so the menu always shows the order in use.
    const values = new Set(SORT_CHOICES.map((c) => c.value));
    for (const key of ['date', 'btc', 'perBtc', 'paid', 'now', 'gain', 'pct'] as const) for (const dir of ['asc', 'desc'] as const) expect(values.has(sortValue({ key, dir }))).toBe(true);
  });
  it('a heading flips its own column, and starts a new one biggest first (cost per BTC lowest first)', () => {
    expect(nextSort({ key: 'gain', dir: 'desc' }, 'gain')).toEqual({ key: 'gain', dir: 'asc' });
    expect(nextSort({ key: 'gain', dir: 'asc' }, 'gain')).toEqual({ key: 'gain', dir: 'desc' });
    expect(nextSort(DEFAULT_SORT, 'paid')).toEqual({ key: 'paid', dir: 'desc' });
    expect(nextSort(DEFAULT_SORT, 'perBtc')).toEqual({ key: 'perBtc', dir: 'asc' });
  });
});
