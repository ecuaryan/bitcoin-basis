import type { PricePoint } from './price-history.ts';
import type { PriceQuote } from './price.ts';

/** The ranges of the Holdings price chart, as the Worker names them (`/api/price/chart?range=`). */
export type ChartRange = '1h' | '1d' | '1w' | '1m' | 'ytd' | '1y' | 'all';

export const CHART_RANGES: readonly { value: ChartRange; label: string; words: string }[] = [
  { value: '1h', label: '1H', words: 'past hour' },
  { value: '1d', label: '1D', words: 'past 24 hours' },
  { value: '1w', label: '1W', words: 'past week' },
  { value: '1m', label: '1M', words: 'past month' },
  { value: 'ytd', label: 'YTD', words: 'this year' },
  { value: '1y', label: '1Y', words: 'past year' },
  { value: 'all', label: 'ALL', words: 'all time' },
];

/** One range of real trades: prices over time, and the highest and lowest anybody paid in it. */
export interface RangePrices {
  /** How long each point stands for (ms): how exact its time is. */
  stepMs: number;
  /** Oldest first: the price the range opened at, then one at the end of each step (the last: when it was fetched). */
  points: PricePoint[];
  high: PricePoint;
  low: PricePoint;
}

const MAX_CENTS = 10_000_000_000;
const DAY_MS = 86_400_000;

/** `[seconds, cents]`, strictly. */
function parsePoint(v: unknown): PricePoint | null {
  if (!Array.isArray(v) || v.length !== 2) return null;
  const [sec, cents] = v as unknown[];
  if (typeof sec !== 'number' || !Number.isSafeInteger(sec) || sec <= 0) return null;
  if (typeof cents !== 'number' || !Number.isSafeInteger(cents) || cents <= 0 || cents > MAX_CENTS) return null;
  return { ms: sec * 1000, cents };
}

/** The Worker's `{ step, points, high, low }`, strictly: oldest first, sane cents, nothing above the high or below the low. Null otherwise. */
export function parseRangePrices(json: unknown): RangePrices | null {
  if (typeof json !== 'object' || json === null) return null;
  const { step, points: raw, high: rawHigh, low: rawLow } = json as Record<string, unknown>;
  if (typeof step !== 'number' || !Number.isSafeInteger(step) || step <= 0 || !Array.isArray(raw) || raw.length < 2) return null;
  const high = parsePoint(rawHigh);
  const low = parsePoint(rawLow);
  if (high === null || low === null) return null;
  const points: PricePoint[] = [];
  for (const r of raw as unknown[]) {
    const p = parsePoint(r);
    const prev = points[points.length - 1];
    if (p === null || p.cents > high.cents || p.cents < low.cents || (prev !== undefined && p.ms <= prev.ms)) return null;
    points.push(p);
  }
  return { stepMs: step * 1000, points, high, low };
}

/** A range as drawn: the line, with its high and low among its points, so the line reaches both. */
export interface ChartLine {
  points: PricePoint[];
  highIndex: number;
  lowIndex: number;
  stepMs: number;
}

/** A quote this much older than the chart's last price still counts as now: the two are fetched a moment apart. */
const SAME_MOMENT_MS = 2 * 60_000;

/**
 * The line to draw. It ends at the live price, so the chart and the price at the top of the screen are one figure. A
 * live price past the high or low is the new one. A typed price is not a market price, and the demo's chart has its own
 * end: neither joins.
 */
export function chartLine(range: RangePrices, quote: PriceQuote | null): ChartLine {
  const points = [...range.points];
  const last = points[points.length - 1] as PricePoint;
  if (quote !== null && quote.source === 'live' && quote.asOf >= last.ms - SAME_MOMENT_MS) points[points.length - 1] = { ms: Math.max(quote.asOf, last.ms), cents: quote.usdCents };
  const insert = (p: PricePoint) => {
    const at = points.findIndex((q) => q.ms >= p.ms);
    if (at < 0) return; // later than now: not possible from the Worker, and nothing to draw
    if (points[at]?.ms === p.ms) points[at] = p;
    else points.splice(at, 0, p);
  };
  insert(range.low);
  insert(range.high);
  let highIndex = 0;
  let lowIndex = 0;
  points.forEach((p, i) => {
    if (p.cents > (points[highIndex] as PricePoint).cents) highIndex = i;
    if (p.cents < (points[lowIndex] as PricePoint).cents) lowIndex = i;
  });
  return { points, highIndex, lowIndex, stepMs: range.stepMs };
}

/** A whole day at a time (the years back), in UTC as the app's other price chart; anything finer in the person's own time. */
const DATE = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const WHEN = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const TIME = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
const DAY_ONLY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });

/**
 * When a point is from: `Now`, `Dec 12, 3:00 AM`, or `Dec 5, 2026` where a point is a day. A day's price stands at its
 * end, so it is named by the day just over; the high and low, in the middle of a step, by the step's start.
 */
export function pointWhen(line: ChartLine, index: number): string {
  const p = line.points[index] as PricePoint;
  if (index === line.points.length - 1) return 'Now';
  if (line.stepMs >= DAY_MS) return DATE.format(index === 0 ? p.ms : p.ms - 1);
  return WHEN.format(Math.floor(p.ms / line.stepMs) * line.stepMs);
}

/** When the range starts, as short as it can be said: `11:10 AM`, `Dec 8`, `Jan 1, 2026`. */
export function startWhen(line: ChartLine): string {
  const first = (line.points[0] as PricePoint).ms;
  const span = (line.points[line.points.length - 1] as PricePoint).ms - first;
  if (line.stepMs >= DAY_MS) return DATE.format(first);
  return (span < DAY_MS / 2 ? TIME : span < 2 * DAY_MS ? WHEN : DAY_ONLY).format(first);
}
