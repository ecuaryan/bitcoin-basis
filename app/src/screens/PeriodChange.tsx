import { worthAsOf } from '@bitcoin-basis/engine';
import { useEffect, useMemo, useState } from 'react';
import { useLedger } from '../data/ledger-provider.tsx';
import { createLocalPriceCache, type PriceCache } from '../data/price-history.ts';
import { usePrice } from '../data/price-provider.tsx';
import type { PriceService } from '../data/price.ts';
import { cx } from '../lib/cx.ts';
import { MASKED_PERCENT } from '../lib/format.ts';
import { keptStart, periodChange, periodStartMs, PERIODS, type Period, type PeriodChange as Change } from '../lib/period-change.ts';
import { Money } from '../ui/Amount.tsx';
import { usePrefs } from '../ui/prefs.tsx';
import { Segmented } from '../ui/Segmented.tsx';
import { ChangeIcon } from '../ui/WorthLine.tsx';

/*
 * Under the Holdings hero: how much your Bitcoin's worth went up or down over a period, `▲ $3,522 1.8% past 24 hours`,
 * with a switch for 24H · 1W · 1M · 1Y · 5Y. Worth now is the hero's number; worth at the start is the engine's
 * `worthAsOf` at the price then. Buys and sales are not taken out.
 */

/** The switch's last choice, kept while the app is open. */
let chosenPeriod: Period = '24H';

/** Past prices fetched this session, per price service (the demo's made-up prices never mix with real ones). */
const sessionPrices = new WeakMap<PriceService, Map<number, number>>();
function pricesOf(service: PriceService): Map<number, number> {
  let m = sessionPrices.get(service);
  if (m === undefined) {
    m = new Map();
    sessionPrices.set(service, m);
  }
  return m;
}

/** This device's cache of past prices (the chart's too). Not for the demo, whose prices may be made up. */
let deviceCache: PriceCache | null = null;
function deviceCacheOf(): PriceCache {
  deviceCache ??= createLocalPriceCache();
  return deviceCache;
}

type Outcome = { status: 'loading' } | { status: 'none' } | { status: 'ready'; change: Change };

/**
 * The change over `period` against the hero's `worthNowCents`. The start's price: for 24H the quote's own price 24 hours
 * before it was fetched (`prevDayUsdCents`, as the header's change); otherwise the price history's hour (asked for only
 * for the period picked, kept for the session and, for your own book, on this device). While a new hour's price is on
 * its way, or could not be had for now, the last one at hand stands in (`keptStart`: at most a day earlier), so the
 * figure does not blink. With none at hand there is no figure, and one that failed stays "no figure" while it is tried
 * again.
 */
function usePeriodChange(period: Period, worthNowCents: number | null): Outcome {
  const { entries, isDemo, today } = useLedger();
  const { quote, service, status } = usePrice();
  const [, setFetched] = useState(0);
  // Hours that could not be fetched, for this quote: a newer quote (the network is back) tries them again.
  const [failed, setFailed] = useState<{ at: number; secs: ReadonlySet<number> }>({ at: 0, secs: new Set() });
  // The demo has its own fixed "today"; its quote's fetch time is the real clock.
  const nowMs = quote === null ? null : isDemo && quote.source === 'fixed' ? Date.parse(`${today}T16:00:00Z`) : quote.fetchedAt;
  const startMs = nowMs === null ? null : periodStartMs(period, nowMs);
  const fetchedAt = quote?.fetchedAt ?? 0;
  const startSec = startMs === null ? null : Math.floor(startMs / 1000);

  let price: number | null = null;
  let priceSec = startSec;
  let missing = false;
  if (quote !== null && startSec !== null) {
    if (period === '24H') price = quote.prevDayUsdCents !== null && quote.prevDayUsdCents > 0 ? quote.prevDayUsdCents : null;
    else {
      const atHand = (sec: number) => pricesOf(service).get(sec) ?? (isDemo ? null : deviceCacheOf().get(sec));
      price = atHand(startSec);
      missing = price === null && !(failed.at === fetchedAt && failed.secs.has(startSec));
      if (price === null) {
        const kept = keptStart(startSec, atHand);
        if (kept !== null) {
          price = kept.cents;
          priceSec = kept.sec;
        }
      }
    }
  }
  const toFetch = missing ? startSec : null;

  useEffect(() => {
    if (toFetch === null) return;
    const ctl = new AbortController();
    service.historical(toFetch, ctl.signal).then(
      ({ cents }) => {
        pricesOf(service).set(toFetch, cents);
        if (!isDemo) deviceCacheOf().set(toFetch, cents);
        if (!ctl.signal.aborted) setFetched((n) => n + 1);
      },
      () => {
        if (!ctl.signal.aborted) setFailed((f) => ({ at: fetchedAt, secs: new Set([...(f.at === fetchedAt ? f.secs : []), toFetch]) }));
      },
    );
    return () => ctl.abort();
  }, [toFetch, service, isDemo, fetchedAt]);

  // 24H starts at the quote's own moment, not a whole second; a kept start is its own hour.
  const thenMs = priceSec === startSec ? startMs : priceSec === null ? null : priceSec * 1000;
  const then = useMemo(() => (thenMs === null || price === null ? null : worthAsOf(entries, new Date(thenMs).toISOString(), price)), [entries, thenMs, price]);

  if (worthNowCents === null) return { status: quote === null && status !== 'error' ? 'loading' : 'none' };
  if (missing && price === null && startSec !== null && !failed.secs.has(startSec)) return { status: 'loading' };
  if (then === null || then.valueCents === null) return { status: 'none' };
  return { status: 'ready', change: periodChange(worthNowCents, then.valueCents) };
}

function tone(sign: number): string {
  return sign > 0 ? 'text-gain' : sign < 0 ? 'text-loss' : 'text-muted';
}

/** `▲ $3,522 1.8%`: the change in whole dollars (cents only if a worth under $1 brought some), up or down, then the percent. */
function ChangeFigures({ change }: { change: Change }) {
  const { masked } = usePrefs();
  const { changeCents, percent } = change;
  const sign = Math.sign(changeCents);
  return (
    <>
      <span className={cx('inline-flex items-center gap-[0.35em] whitespace-nowrap text-xl font-semibold', tone(sign))}>
        {sign === 0 ? null : <ChangeIcon down={sign < 0} />}
        <span>
          {sign === 0 ? null : <span className="sr-only">{sign > 0 ? 'up ' : 'down '}</span>}
          <Money cents={Math.abs(changeCents)} precision={changeCents % 100 === 0 ? 'dollars' : 'cents'} />
        </span>
      </span>
      {percent === null ? null : (
        <span className={cx('whitespace-nowrap text-[15px] font-semibold', tone(sign))}>
          <span className="sr-only">, </span>
          {masked ? MASKED_PERCENT : `${percent.text}%`}
        </span>
      )}
    </>
  );
}

/**
 * The line and its switch, under the hero's BTC. Phone: the switch full width under the line. Desktop (`wide`): the
 * switch beside the line, about 300px. The same information on both.
 */
export function PeriodChangeLine({ worthNowCents, wide, className }: { worthNowCents: number | null; wide: boolean; className?: string }) {
  const [period, setPeriod] = useState<Period>(chosenPeriod);
  const outcome = usePeriodChange(period, worthNowCents);
  const words = PERIODS.find((p) => p.value === period)?.words;
  const choose = (p: Period) => {
    chosenPeriod = p;
    setPeriod(p);
  };
  return (
    <section aria-label="Change over time" className={cx(wide ? 'flex flex-wrap items-center gap-x-4 gap-y-2' : 'flex flex-col gap-2.5', className)}>
      <p className="m-0 flex min-h-11 flex-wrap items-center gap-x-2 gap-y-0.5">
        {outcome.status === 'ready' ? (
          <ChangeFigures change={outcome.change} />
        ) : outcome.status === 'loading' ? (
          <span role="img" aria-label="Getting the price" className="inline-block h-[1.25rem] w-[8.5rem] animate-pulse rounded-lg bg-surface-2" />
        ) : (
          <span className="text-xl font-semibold text-muted">
            <span aria-hidden="true">—</span>
            <span className="sr-only">No figure: the price isn&apos;t available</span>
          </span>
        )}{' '}
        <span className="text-sm text-muted lg:text-[15px]">{words}</span>
      </p>
      <Segmented options={PERIODS.map((p) => ({ value: p.value, label: p.label }))} value={period} onChange={choose} label="Change over" className={wide ? 'w-[300px] flex-none' : 'w-full'} />
    </section>
  );
}
