import type { Cents, LotId, Sats, Tier } from '@bitcoin-basis/engine';
import type { EntryItem, EntryRun } from '../lib/entry-list.ts';
import { fromParts, sumWorth, type PartKind, type WhereNow, type WorthNow } from '../lib/worth-now.ts';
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
  /** Where its coins are now. Null: all still held (retirement, which is never sold here). */
  now: WhereNow | null;
  /** ESTIMATE: the loan interest it has run up so far, paid or not (0 unless a loan paid for it). */
  interestCents: Cents;
  /** Null for retirement purchases, which have no tier. */
  tier: Tier | null;
  retirement: boolean;
}

/**
 * Everything that brought Bitcoin in, newest first: purchases (logged, retirement, and imported lots unless they cost
 * nothing), income, cash back, gifts and inherited coins. Not a frozen platform's payouts (your own coins coming back),
 * removed entries or unresolved edits. `interest` is each purchase's, from `loanInterest`; `where` is `whereNow`.
 */
export function additions(items: readonly EntryItem[], interest: ReadonlyMap<LotId, Cents> = new Map(), where: ReadonlyMap<LotId, WhereNow> = new Map()): Addition[] {
  const rows: Addition[] = [];
  for (const item of items) {
    if (item.deleted || item.conflict) continue;
    const e = item.current;
    const add = (at: string, row: Pick<Addition, 'kind' | 'wallet' | 'sats' | 'costCents' | 'tier'> & { retirement?: boolean }) =>
      rows.push({ retirement: false, interestCents: interest.get(item.id) ?? 0, now: row.retirement === true ? null : (where.get(item.id) ?? null), ...row, run: { item, count: 1, items: [item], net: null }, at, date: localInputFor(at, e.tz).slice(0, 10) });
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

/** The coins of a row still held: their Bitcoin, what they cost and what they are worth. */
function heldWorth(r: Pick<Addition, 'sats' | 'costCents' | 'now'>, priceCents: number | null): WorthNow {
  return sumWorth(r.now === null ? [{ sats: r.sats, costCents: r.costCents ?? 0 }] : r.now.held, priceCents);
}

/**
 * A row's Bitcoin and cost as it came in, with the worth now, gain and percent of only the coins still held: coins given
 * away or sold are not the owner's gain any more. None held: no worth and no gain. The gain is before any loan interest
 * (`interestCents`, shown on its own line); no gain without a known cost.
 */
export function additionWorth(r: Pick<Addition, 'sats' | 'costCents' | 'now'>, priceCents: number | null): WorthNow {
  const held = heldWorth(r, priceCents);
  const row = { sats: r.sats, costCents: r.costCents ?? 0 };
  if (held.sats === 0) return { ...row, valueCents: null, gainCents: null, percent: null };
  if (r.costCents === null) return { ...row, valueCents: held.valueCents, gainCents: null, percent: null };
  return { ...held, ...row };
}

/** The gain as an exact share of what the coins still held cost, for sorting (the percent shown is whole). */
export function gainRatio(r: Pick<Addition, 'sats' | 'costCents' | 'now'>, priceCents: number | null): number | null {
  const held = heldWorth(r, priceCents);
  return r.costCents === null || held.gainCents === null || held.costCents <= 0 ? null : held.gainCents / held.costCents;
}

const ALL_GONE: Record<PartKind, string> = { sold: 'Sold', spent: 'Spent', given: 'Given away', lost: 'Lost', 'closed-out': 'Closed out', fees: 'Paid in fees' };

/** In place of Now when none of a row's coins are held: how they left, or that they are frozen. Null: some are held. */
export function insteadOfNow(now: WhereNow | null): string | null {
  if (now === null || now.held.length > 0) return null;
  if (now.frozenSats > 0) return 'Frozen';
  // A network fee on the way out is not how they left.
  const how = [...now.gone.keys()].filter((k) => k !== 'fees');
  return how.length > 1 ? 'None left' : ALL_GONE[how[0] ?? 'fees'];
}

/** What of a row is gone while the rest is still held, by how (`frozen`: in a frozen wallet), biggest first. Empty: all held, or none. */
export function partsGone(now: WhereNow | null): { kind: PartKind | 'frozen'; sats: Sats }[] {
  if (now === null || now.held.length === 0) return [];
  const parts = [...now.gone].map(([kind, sats]): { kind: PartKind | 'frozen'; sats: Sats } => ({ kind, sats }));
  if (now.frozenSats > 0) parts.push({ kind: 'frozen', sats: now.frozenSats });
  return parts.sort((a, b) => b.sats - a.sats);
}

export interface AdditionsTotal {
  /** Every row's Bitcoin and cost; the worth now, gain (before interest, of the rows whose cost is known) and percent of only what is still held. */
  worth: WorthNow;
  /** The part still held: its Bitcoin, and what it cost. */
  held: { sats: Sats; costCents: Cents };
  /** What the loans have charged so far for the rows that show a gain. */
  interestCents: number;
  /** Rows with no known cost (in the Bitcoin and Now, not in the cost or gain). */
  unknownCost: number;
}

/** The Total row: each row valued on its own and summed, so the rows add up to it exactly. */
export function additionsTotal(rows: readonly Addition[], priceCents: number | null): AdditionsTotal {
  const sum = <T>(list: readonly T[], f: (r: T) => number) => list.reduce((s, r) => s + f(r), 0);
  const all = rows.map((r) => ({ r, held: heldWorth(r, priceCents) }));
  const value = (list: typeof all) => (priceCents === null ? null : sum(list, (x) => x.held.valueCents ?? 0));
  const known = all.filter((x) => x.r.costCents !== null);
  const heldCost = sum(known, (x) => x.held.costCents);
  const gain = fromParts(sum(known, (x) => x.held.sats), heldCost, value(known));
  return {
    worth: { ...gain, sats: sum(rows, (r) => r.sats), costCents: sum(rows, (r) => r.costCents ?? 0), valueCents: value(all) },
    held: { sats: sum(all, (x) => x.held.sats), costCents: heldCost },
    interestCents: sum(known, (x) => (x.held.sats > 0 ? x.r.interestCents : 0)),
    unknownCost: rows.length - known.length,
  };
}
