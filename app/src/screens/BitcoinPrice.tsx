import { useEffect, useState } from 'react';
import { CHART_RANGES, chartLine, pointWhen, startWhen, type ChartRange, type RangePrices } from '../data/price-chart.ts';
import type { PricePoint } from '../data/price-history.ts';
import { usePrice } from '../data/price-provider.tsx';
import type { PriceService } from '../data/price.ts';
import { cx } from '../lib/cx.ts';
import { formatMoney } from '../lib/format.ts';
import { percentOf, shownWhole } from '../lib/period-change.ts';
import { Card } from '../ui/Card.tsx';
import { useChartScrub } from '../ui/chart-scrub.ts';
import { PriceAge, PriceRefreshButton, usePriceAge } from '../ui/PriceFreshness.tsx';
import { CHART_INSET, RangeChart } from '../ui/RangeChart.tsx';
import { Segmented } from '../ui/Segmented.tsx';
import { ChangeIcon } from '../ui/WorthLine.tsx';

/*
 * The Bitcoin price chart, on Holdings and before sign-in (`PublicPrice`): 1H · 1D · 1W · 1M · YTD · 1Y · ALL, the range's high and low always on it, and a drag
 * along it to read any point. It ends at the live price every screen shows. Market prices are public, so Hide amounts
 * leaves all of it shown.
 */

/** The last choice, kept while the app is open. */
let chosenRange: ChartRange = '1d';

/** Ranges fetched this session, per price service (the demo's made-up prices never mix with real ones). */
const kept = new WeakMap<PriceService, Map<ChartRange, { at: number; prices: RangePrices }>>();
/** A range is asked for again when a new live price comes in (every minute) and it is at least this old. */
const FRESH_MS = 45_000;

/** The range's prices: null while loading, or with `failed` when they could not be had (tried again with each new live price). */
function useRangePrices(range: ChartRange): { prices: RangePrices | null; failed: boolean } {
  const { service, quote } = usePrice();
  const [, setFetched] = useState(0);
  const [failed, setFailed] = useState<{ service: PriceService; range: ChartRange } | null>(null);
  const fetchedAt = quote?.fetchedAt ?? 0;
  useEffect(() => {
    const had = kept.get(service)?.get(range);
    if (had !== undefined && Date.now() - had.at < FRESH_MS) return;
    const ctl = new AbortController();
    (service.chart?.(range, ctl.signal) ?? Promise.reject(new Error('No chart.'))).then(
      (prices) => {
        const ranges = kept.get(service) ?? new Map<ChartRange, { at: number; prices: RangePrices }>();
        kept.set(service, ranges.set(range, { at: Date.now(), prices }));
        if (ctl.signal.aborted) return;
        setFailed(null);
        setFetched((n) => n + 1);
      },
      () => {
        if (!ctl.signal.aborted) setFailed({ service, range });
      },
    );
    return () => ctl.abort();
  }, [service, range, fetchedAt]);
  const prices = kept.get(service)?.get(range)?.prices ?? null;
  return { prices, failed: prices === null && failed?.service === service && failed.range === range };
}

const dollars = (cents: number) => formatMoney(cents, { precision: 'dollars' });
const PRICE = 'font-display text-[30px] font-semibold leading-none tracking-[-0.02em] tabular-nums';

/** A percent past this says nothing (all time starts at a few cents): only the dollars are shown. */
const MAX_PERCENT = 10_000;

/** How far `cents` is from `start`, both as shown in whole dollars, so the figures on screen add up. */
function moveFrom(start: number, cents: number): { sign: number; dollars: string; percent: string | null; spoken: string } {
  const diff = shownWhole(cents) - shownWhole(start);
  const percent = Math.abs(cents - start) / start < MAX_PERCENT / 100 ? (percentOf(cents - start, start)?.text ?? null) : null;
  const sign = Math.sign(diff);
  const text = dollars(Math.abs(diff));
  return { sign, dollars: text, percent, spoken: sign === 0 ? 'no change' : `${sign > 0 ? 'up' : 'down'} ${text}${percent === null ? '' : `, ${percent}%`}` };
}

function Move({ move, words }: { move: ReturnType<typeof moveFrom>; words: string }) {
  return (
    <span className="flex min-h-5 flex-wrap items-baseline gap-x-2 text-sm">
      <span className={cx('inline-flex items-center gap-[0.35em] whitespace-nowrap font-semibold tabular-nums', move.sign > 0 ? 'text-gain' : move.sign < 0 ? 'text-loss' : 'text-muted')}>
        {move.sign === 0 ? null : <ChangeIcon down={move.sign < 0} />}
        <span className="sr-only">{move.sign > 0 ? 'up ' : move.sign < 0 ? 'down ' : ''}</span>
        {move.dollars}
        {move.percent === null ? null : <span>{move.percent}%</span>}
      </span>{' '}
      <span className="text-muted">{words}</span>
    </span>
  );
}

/** The readout over the chart: now and the range's change, or while scrubbing that point's time, price and change so far. */
function Drawn({ range, prices, height }: { range: ChartRange; prices: RangePrices; height: number }) {
  const { quote } = usePrice();
  const old = usePriceAge(quote) !== null || quote === null || quote.source === 'manual';
  const line = chartLine(prices, quote);
  const { points } = line;
  const scrub = useChartScrub(points, CHART_INSET);
  const end = points.length - 1;
  // Clamped: a new answer can have fewer points than the one under a resting finger.
  const shown = Math.min(scrub.index ?? end, end);
  const now = old ? 'Latest' : 'Now';
  const when = (i: number) => (i === end ? now : pointWhen(line, i));
  const cents = (points[shown] as PricePoint).cents;
  // The past 24 hours count from the same price as the change at the top of the screen, so the two agree.
  const start = range === '1d' && quote !== null && quote.source !== 'manual' && quote.prevDayUsdCents !== null && quote.prevDayUsdCents > 0 ? quote.prevDayUsdCents : (points[0] as PricePoint).cents;
  const move = shown === 0 ? null : moveFrom(start, cents);
  const from = startWhen(line);
  const { label, words } = CHART_RANGES.find((r) => r.value === range) as (typeof CHART_RANGES)[number];
  const moveWords = shown === end ? words : `since ${from}`;
  const { highIndex, lowIndex } = line;
  return (
    <>
      <div data-testid="price-readout" className="flex flex-col gap-1.5">
        <span className="text-[13px] text-muted">
          {scrub.index === null ? (
            <>
              Bitcoin price
              <PriceAge quote={quote} />
            </>
          ) : (
            when(shown)
          )}
        </span>
        <span className={PRICE}>{dollars(cents)}</span>
        {move === null ? <span className="min-h-5 text-sm text-muted">Start of the range</span> : <Move move={move} words={moveWords} />}
      </div>
      <div className="flex flex-col gap-1">
        <RangeChart
          line={line}
          scrub={scrub}
          shown={shown}
          height={height}
          label={`Bitcoin price, ${words}`}
          valueText={`${when(shown)}: ${dollars(cents)}${move === null ? '' : `, ${move.spoken} ${moveWords}`}`}
        />
        <p className="sr-only">
          {label} high {dollars((points[highIndex] as PricePoint).cents)}, {when(highIndex)}. Low {dollars((points[lowIndex] as PricePoint).cents)}, {when(lowIndex)}.
        </p>
        <div aria-hidden="true" className="flex justify-between text-xs text-muted" style={{ paddingInline: CHART_INSET }}>
          <span>{from}</span>
          <span>{now}</span>
        </div>
      </div>
    </>
  );
}

/** No line yet: the price if there is one, and a space the size of the chart that says why. */
function Waiting({ failed, height }: { failed: boolean; height: number }) {
  const { quote } = usePrice();
  const known = quote !== null && quote.source !== 'manual';
  const text = failed ? 'The price chart isn’t available right now' : 'Loading the price chart…';
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <span className="text-[13px] text-muted">
          Bitcoin price
          {known ? <PriceAge quote={quote} /> : null}
        </span>
        <span className={PRICE}>{known ? dollars(quote.usdCents) : '—'}</span>
        <span className="min-h-5" />
      </div>
      {/* The chart's height and its line of dates, so nothing below moves when it arrives. */}
      <div role="img" aria-label={text} className={cx('flex items-center justify-center rounded-xl bg-surface-2 text-xs text-muted', !failed && 'animate-pulse')} style={{ height: height + 20 }}>
        {failed ? text : null}
      </div>
    </>
  );
}

/**
 * `height`: the chart's own height in px; by default what suits Holdings. `refresh`: a refresh button in the card's
 * corner (not on a phone's Holdings, where the one at the top of the app is right above).
 */
export function BitcoinPriceCard({ wide, height = wide ? 280 : 210, refresh = false }: { wide: boolean; height?: number; refresh?: boolean }) {
  const [range, setRange] = useState<ChartRange>(chosenRange);
  const { prices, failed } = useRangePrices(range);
  const choose = (r: ChartRange) => {
    chosenRange = r;
    setRange(r);
  };
  return (
    <Card as="section" aria-label="Price chart" data-price-chip={refresh || undefined} className="relative flex flex-col gap-3">
      <h2 className="sr-only">Bitcoin price</h2>
      {refresh && <PriceRefreshButton className="absolute right-4 top-4 lg:right-5 lg:top-5" />}
      {/* Keyed by range, so a point being read in one is never carried into another. */}
      {prices === null ? <Waiting failed={failed} height={height} /> : <Drawn key={range} range={range} prices={prices} height={height} />}
      <Segmented dense options={CHART_RANGES.map((r) => ({ value: r.value, label: r.label }))} value={range} onChange={choose} label="Price chart range" className={wide ? 'w-full max-w-[460px] self-center' : 'w-full'} />
    </Card>
  );
}
