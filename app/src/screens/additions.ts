import type { Cents, LotId, Sats, Tier } from '@bitcoin-basis/engine';
import type { EntryItem, EntryRun } from '../lib/entry-list.ts';
import { satsToCents } from '../lib/format.ts';
import { fromParts, type WorthNow } from '../lib/worth-now.ts';
import { localInputFor } from './log/model.ts';

/** How Bitcoin came in: bought (imports and retirement too), or received and how. */
export type AddedKind = 'bought' | 'income' | 'rebate' | 'gift' | 'inherited';

/** One row of the Recently added table: Bitcoin bought or received, with what it cost. */
export interface Addition {
  run: EntryRun;
  kind: AddedKind;
  /** When the Bitcoin was bought or received (an imported lot's own date, not the day it was imported). */
  at: string;
  /** Local date of `at`, in the entry's time zone. */
  date: string;
  wallet: string;
  sats: Sats;
  /** What was paid; for Bitcoin received, its cost for tax (its value that day; a gift's is the giver's). Null: a gift whose giver's cost is not known. */
  costCents: Cents | null;
  /** ESTIMATE: the loan interest it has run up so far, paid or not (0 unless a loan paid for it). */
  interestCents: Cents;
  /** Null for retirement purchases, which have no tier. */
  tier: Tier | null;
  retirement: boolean;
}

/**
 * Everything that brought Bitcoin in, newest first: purchases (logged, retirement, and imported lots unless they cost
 * nothing), income, cash back, gifts and inherited coins. Not a frozen platform's payouts (your own coins coming back),
 * removed entries or unresolved edits. `interest` is each purchase's, from `loanInterest`.
 */
export function additions(items: readonly EntryItem[], interest: ReadonlyMap<LotId, Cents> = new Map()): Addition[] {
  const rows: Addition[] = [];
  for (const item of items) {
    if (item.deleted || item.conflict) continue;
    const e = item.current;
    const add = (at: string, row: Pick<Addition, 'kind' | 'wallet' | 'sats' | 'costCents' | 'tier'> & { retirement?: boolean }) =>
      rows.push({ retirement: false, interestCents: interest.get(item.id) ?? 0, ...row, run: { item, count: 1, items: [item], net: null }, at, date: localInputFor(at, e.tz).slice(0, 10) });
    if (e.kind === 'buy') add(e.at, { kind: 'bought', wallet: e.wallet, sats: e.sats, costCents: e.costCents, tier: e.tier });
    else if (e.kind === 'opening-lot' && e.costCents > 0) add(e.acquiredAt, { kind: 'bought', wallet: e.wallet, sats: e.sats, costCents: e.costCents, tier: e.tier });
    else if (e.kind === 'retirement-buy') add(e.at, { kind: 'bought', wallet: e.wallet, sats: e.sats, costCents: e.costCents, tier: null, retirement: true });
    else if (e.kind === 'receive' && e.source.type !== 'frozen-payout') {
      const gift = e.source.type === 'gift';
      const costCents = e.source.type === 'gift' ? (e.source.giverCostCents ?? null) : e.valueCents;
      add(e.at, { kind: e.source.type, wallet: e.wallet, sats: e.sats, costCents, tier: e.tier ?? (gift && costCents === null ? 'unknown' : 'documented') });
    }
  }
  const time = (r: Addition) => Date.parse(r.at);
  return rows.sort((a, b) => time(b) - time(a) || (a.run.item.id < b.run.item.id ? 1 : -1));
}

/** A row's worth now and its gain, before any loan interest (`interestCents`, shown on its own line). No gain without a known cost. */
export function additionWorth(r: Pick<Addition, 'sats' | 'costCents'>, priceCents: number | null): WorthNow {
  const valueCents = priceCents === null ? null : satsToCents(r.sats, priceCents);
  if (r.costCents === null) return { sats: r.sats, costCents: 0, valueCents, gainCents: null, percent: null };
  return fromParts(r.sats, r.costCents, valueCents);
}

export interface AdditionsTotal {
  /** Every row's Bitcoin, cost and worth now; the gain is of the rows whose cost is known, before interest. */
  worth: WorthNow;
  /** What those rows' loans have charged so far. */
  interestCents: number;
  /** Rows with no known cost (in the Bitcoin and Now, not in the cost or gain). */
  unknownCost: number;
}

/** The Total row: each row valued on its own and summed, so the rows add up to it exactly. */
export function additionsTotal(rows: readonly Addition[], priceCents: number | null): AdditionsTotal {
  const sum = (list: readonly Addition[], f: (r: Addition) => number) => list.reduce((s, r) => s + f(r), 0);
  const value = (list: readonly Addition[]) => (priceCents === null ? null : sum(list, (r) => satsToCents(r.sats, priceCents)));
  const known = rows.filter((r) => r.costCents !== null);
  const interestCents = sum(known, (r) => r.interestCents);
  const gain = fromParts(sum(known, (r) => r.sats), sum(known, (r) => r.costCents ?? 0), value(known));
  return { worth: { ...gain, sats: sum(rows, (r) => r.sats), valueCents: value(rows) }, interestCents, unknownCost: rows.length - known.length };
}
