import { averageCostPerBtc } from '@bitcoin-basis/engine';
import { additionWorth, type Addition } from './additions.ts';

/** What the All additions table can be sorted by: each column, and the gain (after any loan interest) in dollars or as a percent. */
export type SortKey = 'date' | 'btc' | 'perBtc' | 'paid' | 'now' | 'gain' | 'pct';
export type SortDir = 'desc' | 'asc';
export interface Sort {
  key: SortKey;
  dir: SortDir;
}

export const DEFAULT_SORT: Sort = { key: 'date', dir: 'desc' };

/** The Sort menu: each choice in plain words; every order a heading can reach is here. */
export const SORT_CHOICES: { value: string; label: string; sort: Sort }[] = [
  { value: 'date-desc', label: 'Newest first', sort: { key: 'date', dir: 'desc' } },
  { value: 'date-asc', label: 'Oldest first', sort: { key: 'date', dir: 'asc' } },
  { value: 'gain-desc', label: 'Biggest gain', sort: { key: 'gain', dir: 'desc' } },
  { value: 'gain-asc', label: 'Biggest loss', sort: { key: 'gain', dir: 'asc' } },
  { value: 'pct-desc', label: 'Best %', sort: { key: 'pct', dir: 'desc' } },
  { value: 'pct-asc', label: 'Worst %', sort: { key: 'pct', dir: 'asc' } },
  { value: 'paid-desc', label: 'Cost, most first', sort: { key: 'paid', dir: 'desc' } },
  { value: 'paid-asc', label: 'Cost, least first', sort: { key: 'paid', dir: 'asc' } },
  { value: 'now-desc', label: 'Worth now, most first', sort: { key: 'now', dir: 'desc' } },
  { value: 'now-asc', label: 'Worth now, least first', sort: { key: 'now', dir: 'asc' } },
  { value: 'btc-desc', label: 'Bitcoin, most first', sort: { key: 'btc', dir: 'desc' } },
  { value: 'btc-asc', label: 'Bitcoin, least first', sort: { key: 'btc', dir: 'asc' } },
  { value: 'perBtc-asc', label: 'Cost per BTC, lowest first', sort: { key: 'perBtc', dir: 'asc' } },
  { value: 'perBtc-desc', label: 'Cost per BTC, highest first', sort: { key: 'perBtc', dir: 'desc' } },
];

export function sortValue(s: Sort): string {
  return `${s.key}-${s.dir}`;
}

/** `gain-asc` back to a sort; anything else is the default. */
export function parseSort(text: string | null): Sort {
  const m = /^(date|btc|perBtc|paid|now|gain|pct)-(asc|desc)$/.exec(text ?? '');
  return m === null ? DEFAULT_SORT : { key: m[1] as SortKey, dir: m[2] as SortDir };
}

/** A heading clicked: the same column flips; a new one starts newest or biggest first (cost per BTC: lowest first). */
export function nextSort(current: Sort, key: SortKey): Sort {
  if (current.key === key) return { key, dir: current.dir === 'desc' ? 'asc' : 'desc' };
  return { key, dir: key === 'perBtc' ? 'asc' : 'desc' };
}

/**
 * The rows in the order asked for. A row with nothing to compare (no price yet for now, gain and percent; no known cost) goes last
 * either way; ties keep the newest first, so the order never jumps around.
 */
export function sortAdditions(rows: readonly Addition[], sort: Sort, priceCents: number | null): Addition[] {
  const value = (r: Addition): number | null => {
    switch (sort.key) {
      case 'date':
        return Date.parse(r.at);
      case 'btc':
        return r.sats;
      case 'perBtc':
        return r.costCents === null ? null : averageCostPerBtc(r.costCents, r.sats);
      case 'paid':
        return r.costCents;
      case 'now':
        return additionWorth(r, priceCents).valueCents;
      case 'gain':
        return additionWorth(r, priceCents).gainCents;
      case 'pct': {
        // The exact ratio, not the whole percent shown, so close ones still sort right.
        const gain = additionWorth(r, priceCents).gainCents;
        return gain === null || r.costCents === null || r.costCents <= 0 ? null : gain / r.costCents;
      }
    }
  };
  const sign = sort.dir === 'desc' ? -1 : 1;
  const order = new Map(rows.map((r, i) => [r, i]));
  return [...rows].sort((a, b) => {
    const va = value(a);
    const vb = value(b);
    if (va === null || vb === null) return va === vb ? (order.get(a) ?? 0) - (order.get(b) ?? 0) : va === null ? 1 : -1;
    return sign * (va - vb) || (order.get(a) ?? 0) - (order.get(b) ?? 0);
  });
}
