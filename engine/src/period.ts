/**
 * What your Bitcoin was worth at an earlier moment, for Holdings' "change over" line (worth now − worth then: buys,
 * sales and gifts are not taken out, so buying more raises it). A read-only view: nothing here feeds lots, cost basis,
 * gains or any tax figure. See docs/engine-spec.md › Outputs.
 */
import { newBook } from './book.ts';
import { instantMs, localDate } from './dates.ts';
import { applyEntry } from './handlers.ts';
import type { Cents, Sats } from './money.ts';
import { holdings } from './reports.ts';
import { coinReplayOrder, emptyState } from './replay.ts';
import { allBitcoin } from './retirement.ts';
import type { Entry, IsoInstant, LedgerState } from './types.ts';
import { resolveVersions } from './versions.ts';

/** Coins held at a moment and what they were worth at a price. */
export interface WorthAsOf {
  sats: Sats;
  /** Valued as the Holdings hero values coins (piece by piece); null when too large to represent. */
  valueCents: Cents | null;
}

/**
 * Your Bitcoin as of `at`, valued at `priceCents` per BTC, counted exactly as `allBitcoin` counts it (taxable lots in
 * wallets not frozen or retirement, plus every retirement wallet's balance; frozen wallets left out), so at a time after
 * every entry it is the hero's figure. Today's records decide what was held (edits and deletes made later still apply,
 * versions that were replaced or deleted never count), cut by each entry's own time: an entry dated exactly at `at`
 * counts, a later one does not. That is exactly what the full replay held at that moment, wallet status (frozen, a
 * retirement balance note) included. Records that start after `at` give 0.
 */
export function worthAsOf(entries: readonly Entry[], at: IsoInstant, priceCents: Cents): WorthAsOf {
  const cut = instantMs(at);
  const resolution = resolveVersions(entries);
  const book = newBook(emptyState(resolution), resolution.roots);
  // Wallet creations come first (a wallet exists for the whole timeline), then by time: stop at the first later entry.
  for (const e of coinReplayOrder(resolution.applied)) {
    if (e.kind !== 'wallet' && instantMs(e.at) > cut) break;
    applyEntry(book, e, localDate(e.at, e.tz));
  }
  const state: LedgerState = { ...book.state, wallets: [...book.wallets.values()], lots: [...book.lots.values()].filter((l) => l.sats > 0) };
  const total = allBitcoin(state, holdings(state), priceCents).total;
  return { sats: total.sats, valueCents: total.valueCents };
}
