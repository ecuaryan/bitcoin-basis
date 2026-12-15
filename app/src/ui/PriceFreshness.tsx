import { useCallback, useEffect, useState } from 'react';
import type { PriceQuote } from '../data/price.ts';
import { usePrice } from '../data/price-provider.tsx';
import { cx } from '../lib/cx.ts';
import { shortWhen } from '../lib/format.ts';
import { dropCoin } from './coin-drop.ts';
import { RefreshIcon } from './more-icons.tsx';

/** A live price older than this shows its time. */
export const PRICE_OLD_MS = 5 * 60_000;
/** A live price older than this shows its time in amber. */
export const PRICE_VERY_OLD_MS = 30 * 60_000;

/**
 * `as of 3:12 PM` when the live price shown is not current: older than 5 minutes, or a kept price the server
 * sent while it could not reach its sources (`stale`). Null for a current price, the demo's fixed one and a typed one.
 */
export function priceAge(quote: PriceQuote | null, nowMs: number): { text: string; veryOld: boolean } | null {
  if (quote === null || quote.source !== 'live') return null;
  const age = nowMs - quote.asOf;
  if (!quote.stale && age <= PRICE_OLD_MS) return null;
  return { text: `as of ${shortWhen(quote.asOf, nowMs)}`, veryOld: age > PRICE_VERY_OLD_MS };
}

/** The time now, updated every 30 seconds while `on`, so a price that ages while you look says so. */
function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

/** `priceAge` of a price on screen, kept up to date while you look. */
export function usePriceAge(quote: PriceQuote | null): ReturnType<typeof priceAge> {
  const now = useNow(quote?.source === 'live');
  return priceAge(quote, Math.max(now, quote?.fetchedAt ?? 0));
}

/**
 * ` · as of 3:12 PM` after a price that is not current (muted; amber past 30 minutes), nothing otherwise. `alone`: just
 * `as of 3:12 PM`, on a line of its own.
 */
export function PriceAge({ quote, alone = false, className }: { quote: PriceQuote | null; alone?: boolean; className?: string }) {
  const age = usePriceAge(quote);
  if (age === null) return null;
  if (alone) return <span className={cx(age.veryOld ? 'text-amber' : 'text-muted', className)}>{age.text}</span>;
  return (
    <>
      {' '}
      <span aria-hidden="true">·</span> <span className={age.veryOld ? 'text-amber' : undefined}>{age.text}</span>
    </>
  );
}

/**
 * `Price as of Nov 27, 2026, 3:12 PM` on a line of its own, under figures worked out at the live price, when that price
 * is not current. Nothing otherwise.
 */
export function PriceAgeLine({ className }: { className?: string }) {
  const { quote } = usePrice();
  const age = usePriceAge(quote);
  if (age === null) return null;
  return <span className={cx('text-xs', age.veryOld ? 'text-amber' : 'text-muted', className)}>Price {age.text}</span>;
}

/** One turn of the refresh icon (`animate-spin`). */
export const SPIN_MS = 1000;

/**
 * Asking for the price again, and whether the icon turns: while it loads, and for one full turn after a tap. An answer
 * often takes under a tenth of a second and can be the same price, which would look as if the tap did nothing.
 * With a mouse, the Bitcoin coin comes down too (`dropCoin`).
 */
export function usePriceRefresh(): { spinning: boolean; press(): void } {
  const { status, refresh } = usePrice();
  const [taps, setTaps] = useState(0);
  const [turned, setTurned] = useState(0);
  useEffect(() => {
    if (taps === 0) return;
    const t = setTimeout(() => setTurned(taps), SPIN_MS);
    return () => clearTimeout(t);
  }, [taps]);
  const press = useCallback(() => {
    setTaps((n) => n + 1);
    refresh();
    dropCoin();
  }, [refresh]);
  return { spinning: status === 'loading' || taps !== turned, press };
}

/**
 * A small refresh icon beside the price: asks for the live price again now and spins (`usePriceRefresh`). Its hit area
 * is 44px, made with padding and an equal negative margin, so the text around it does not move.
 */
export function PriceRefreshButton({ className }: { className?: string }) {
  const { spinning, press } = usePriceRefresh();
  return (
    <button
      type="button"
      onClick={press}
      aria-label="Refresh the price"
      title="Refresh the price"
      className={cx('-m-3.5 flex-none self-center rounded-full bg-transparent p-3.5 text-muted hover:text-soft active:text-soft', className)}
    >
      <RefreshIcon size={16} className={cx('block', spinning && 'animate-spin')} />
    </button>
  );
}
