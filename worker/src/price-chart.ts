// The charts' Bitcoin price history, fetched server-side like every price (see price.ts for the rules they share).
// `/api/price/chart?range=` is the Holdings price chart: one range of real trades, with its highest and lowest traded
// price. It comes from Coinbase Exchange's candles (the exchange the live price comes from), else Kraken's, so the high
// and low are prices somebody paid, not the highest of a few samples. `/api/price/series?days=` is the average-cost
// chart's daily series. Both read the same daily history for the years back (`dailyHistory`), so the all-time high is one
// figure wherever it is shown.
import { coinbaseBase, krakenBase, mempoolBase } from './config.ts';
import { fail, json } from './http.ts';
import { cacheGet, cachePut, DAY, decimalDollarsToCents, dollarsToCents, HOUR, isRecord, limit, sameOriginOnly, upstream, UPSTREAM_TIMEOUT_MS, type PriceEnv } from './price-upstream.ts';

/** What one stretch of trading did: its start (unix seconds) and prices in cents. */
export interface Candle {
  t: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

// ---- Candles from an exchange -------------------------------------------------------------

/** Coinbase answers at most this many candles at a time. */
const COINBASE_PAGE = 300;
/** Pages asked for at once: its public limit is 10 requests a second. */
const COINBASE_AT_ONCE = 5;
/** Kraken answers the latest 720 candles of these lengths (seconds), whatever is asked for. */
const KRAKEN_STEPS = [60, 300, 900, 1800, HOUR, 4 * HOUR, DAY] as const;
const KRAKEN_CANDLES = 720;
const MAX_KRAKEN_BYTES = 256 * 1024;

/** A candle in cents, or null unless every price is sane and they fit together. */
function candle(t: unknown, open: number | null, high: number | null, low: number | null, close: number | null): Candle | null {
  if (typeof t !== 'number' || !Number.isSafeInteger(t) || t <= 0) return null;
  if (open === null || high === null || low === null || close === null) return null;
  if (low > Math.min(open, close) || high < Math.max(open, close)) return null;
  return { t, open, high, low, close };
}

/** Oldest first, one per time, from `fromSec` on. */
function inOrder(candles: readonly Candle[], fromSec: number): Candle[] {
  const byTime = new Map<number, Candle>();
  for (const c of candles) if (c.t >= fromSec) byTime.set(c.t, c);
  return [...byTime.values()].sort((a, b) => a.t - b.t);
}

/** Coinbase's `[[time, low, high, open, close, volume], ...]`, strictly; null for any other shape. */
export function coinbaseCandles(data: unknown): Candle[] | null {
  if (!Array.isArray(data)) return null;
  const out: Candle[] = [];
  for (const row of data as unknown[]) {
    if (!Array.isArray(row)) return null;
    const [t, low, high, open, close] = row as unknown[];
    const c = candle(t, dollarsToCents(open), dollarsToCents(high), dollarsToCents(low), dollarsToCents(close));
    if (c === null) return null;
    out.push(c);
  }
  return out;
}

/** Kraken's `{ error: [], result: { XXBTZUSD: [[time, open, high, low, close, ...], ...] } }`, strictly; null for any other shape. */
export function krakenCandles(data: unknown): Candle[] | null {
  if (!isRecord(data) || !Array.isArray(data['error']) || data['error'].length > 0 || !isRecord(data['result'])) return null;
  const rows = data['result']['XXBTZUSD'];
  if (!Array.isArray(rows)) return null;
  const out: Candle[] = [];
  for (const row of rows as unknown[]) {
    if (!Array.isArray(row)) return null;
    const [t, open, high, low, close] = row as unknown[];
    const c = candle(t, decimalDollarsToCents(open), decimalDollarsToCents(high), decimalDollarsToCents(low), decimalDollarsToCents(close));
    if (c === null) return null;
    out.push(c);
  }
  return out;
}

const isoSec = (sec: number) => new Date(sec * 1000).toISOString().slice(0, 19) + 'Z';

/** Coinbase's candles from `fromSec` to now, a page at a time. Any page failing fails them all: a hole could hide the low. */
async function fromCoinbase(base: string, fromSec: number, step: number, nowSec: number): Promise<Candle[]> {
  const starts: number[] = [];
  for (let s = fromSec; s <= nowSec; s += COINBASE_PAGE * step) starts.push(s);
  const out: Candle[] = [];
  for (let i = 0; i < starts.length; i += COINBASE_AT_ONCE) {
    const pages = await Promise.all(
      starts.slice(i, i + COINBASE_AT_ONCE).map((s) => {
        const end = Math.min(nowSec, s + (COINBASE_PAGE - 1) * step);
        return upstream(base, `/products/BTC-USD/candles?granularity=${step}&start=${isoSec(s)}&end=${isoSec(end)}`);
      }),
    );
    for (const page of pages) out.push(...(coinbaseCandles(page) ?? fail(502)));
  }
  return inOrder(out, fromSec);
}

// ---- One range ----------------------------------------------------------------------------

export const RANGES = ['1h', '1d', '1w', '1m', 'ytd', '1y', 'all'] as const;
export type Range = (typeof RANGES)[number];

/** A range's answer is shared this long. The app draws the live price at its end, so it never looks behind. */
const CHART_TTL = 60;
/** About as many points as a wide chart can show. The high and low are kept apart, so thinning never loses them. */
export const MAX_CHART_POINTS = 400;

/** `sec` minus whole calendar months (UTC), kept in the shorter month: Mar 31 − 1 month is Feb 28 (29). */
function monthsBefore(sec: number, months: number): number {
  const d = new Date(sec * 1000);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return Math.floor(d.getTime() / 1000);
}

/** Where a range starts and how long its candles are (seconds), for every range but all of it. */
export function rangeWindow(range: Exclude<Range, 'all'>, nowSec: number): { from: number; step: number } {
  const from = (sec: number, step: number) => ({ from: sec - (sec % step), step });
  switch (range) {
    case '1h':
      return from(nowSec - HOUR, 60);
    case '1d':
      return from(nowSec - DAY, 300);
    case '1w':
      return from(nowSec - 7 * DAY, HOUR);
    case '1m':
      return from(monthsBefore(nowSec, 1), HOUR);
    case '1y':
      return from(monthsBefore(nowSec, 12), DAY);
    case 'ytd': {
      // The new year takes over at noon UTC on January 1: until then it is still the old year somewhere in the
      // Americas, and a year a few minutes old would be an empty chart.
      const start = Date.UTC(new Date((nowSec - DAY / 2) * 1000).getUTCFullYear(), 0, 1) / 1000;
      const days = (nowSec - start) / DAY;
      return { from: start, step: days <= 31 ? HOUR : DAY };
    }
  }
}

/** A price at a time: unix seconds, cents. */
export type ChartPoint = [sec: number, cents: number];

export interface PriceChart {
  /** Seconds each candle covered, so the app knows how exact a time is (an hour, a day). */
  step: number;
  /** Oldest first: the price the range opened at, then the price at the end of each candle (the last one: now). */
  points: ChartPoint[];
  /** The highest and lowest traded price, at the middle of the candle that had it. */
  high: ChartPoint;
  low: ChartPoint;
}

/** Candles (oldest first, at least one) as the app's chart. */
export function toChart(candles: readonly Candle[], step: number, nowSec: number): PriceChart {
  const first = candles[0] ?? fail(502);
  let hi = first;
  let lo = first;
  for (const c of candles) {
    if (c.high > hi.high) hi = c;
    if (c.low < lo.low) lo = c;
  }
  const end = (c: Candle) => Math.max(c.t + 1, Math.min(c.t + step, nowSec));
  const within = (c: Candle, part: number) => c.t + Math.floor((end(c) - c.t) * part);
  // Both in one candle: a candle that closed up is taken to have fallen first, one that closed down to have risen first.
  const same = hi === lo;
  const up = hi.close >= hi.open;
  const all: ChartPoint[] = [[first.t, first.open], ...candles.map((c): ChartPoint => [end(c), c.close])];
  // Thinned from the end back, so the latest stays; the first always stays.
  const stride = Math.ceil(all.length / MAX_CHART_POINTS);
  const points = all.filter((_, i) => i === 0 || (all.length - 1 - i) % stride === 0);
  return {
    step,
    points,
    high: [within(hi, same ? (up ? 2 / 3 : 1 / 3) : 1 / 2), hi.high],
    low: [within(lo, same ? (up ? 1 / 3 : 2 / 3) : 1 / 2), lo.low],
  };
}

/** Candles that end long before now are not this range (trading halted, or an old answer): the next source is asked. */
function current(candles: Candle[], step: number, nowSec: number): Candle[] {
  const last = candles[candles.length - 1] ?? fail(502);
  return last.t + step < nowSec - Math.max(600, step) ? fail(502) : candles;
}

/** A range from the first exchange that answers it whole: Coinbase, then Kraken (each unless turned off). Both failing is a 502. */
async function rangeChart(coinbase: string | 'off', kraken: string | 'off', range: Exclude<Range, 'all'>, nowSec: number): Promise<PriceChart> {
  const { from, step } = rangeWindow(range, nowSec);
  if (coinbase !== 'off') {
    try {
      return toChart(current(await fromCoinbase(coinbase, from, step, nowSec), step, nowSec), step, nowSec);
    } catch {
      // next source
    }
  }
  if (kraken === 'off') return fail(502);
  // Its shortest candles that still reach back to the start.
  const k = KRAKEN_STEPS.find((s) => s >= step && (nowSec - from) / s < KRAKEN_CANDLES - 1) ?? DAY;
  const data = await upstream(kraken, `/0/public/OHLC?pair=XBTUSD&interval=${k / 60}`, UPSTREAM_TIMEOUT_MS, MAX_KRAKEN_BYTES);
  return toChart(current(inOrder(krakenCandles(data) ?? fail(502), from - (from % k)), k, nowSec), k, nowSec);
}

/** `?range=`: one of RANGES. */
function chartRange(param: string | null): Range {
  return RANGES.find((r) => r === param) ?? fail(400);
}

/** `{ step, points, high, low }` for `?range=` (see `PriceChart`), shared for a minute. */
export async function priceChart(req: Request, env: PriceEnv, url: URL, nowMs = Date.now()): Promise<Response> {
  sameOriginOnly(req, env.ORIGIN);
  const range = chartRange(url.searchParams.get('range'));
  const coinbase = coinbaseBase(env) ?? fail(500);
  const kraken = krakenBase(env) ?? fail(500);
  await limit(req, env);
  const key = `${env.ORIGIN}/__price/chart/v1/${range}`;
  const hit = await cacheGet(key);
  if (hit !== null) return json(hit);
  const nowSec = Math.floor(nowMs / 1000);
  const chart = range === 'all' ? toChart((await dailyHistory(env, nowMs)).map(([t, close, high, low]) => ({ t, open: close, high, low, close })), DAY, nowSec) : await rangeChart(coinbase, kraken, range, nowSec);
  await cachePut(key, { ...chart }, CHART_TTL);
  return json(chart);
}

// ---- The daily history ----------------------------------------------------------------------

/** mempool's whole history in one answer is about 1.1 MB (2026); room to grow, still bounded. */
const MAX_SERIES_BYTES = 3 * 1024 * 1024;
/** The daily series covers at most ten years; asking for more answers this much. */
export const MAX_SERIES_DAYS = 3660;
/** The daily history is worked out once and kept this long, so the sources see about one round of calls an hour. */
const DAILY_TTL = HOUR;
/** Without Coinbase's days (it did not answer) it is kept only this long, then tried again. */
const DAILY_PARTIAL_TTL = 5 * 60;
/** The first day of Coinbase Exchange's BTC-USD candles (2015-07-20). Earlier days are mempool's. */
const COINBASE_FIRST_DAY = 1_437_350_400;

/** `?days=<whole days>`, 1 or more; more than MAX_SERIES_DAYS is capped. */
export function seriesDays(param: string | null): number {
  if (param === null || !/^\d{1,6}$/.test(param)) fail(400);
  const days = Number(param);
  if (days < 1) fail(400);
  return Math.min(days, MAX_SERIES_DAYS);
}

/** One UTC day: its start (unix seconds), its last price, its highest and its lowest, in cents. */
export type HistoryDay = [day: number, closeCents: number, highCents: number, lowCents: number];

/**
 * mempool's whole history (`{ prices: [{ time, USD }, ...] }`, hourly lately, daily or weekly further back, in any
 * order) to one point per UTC day from `fromSec` on, oldest first. Each day keeps its last price, its highest and its
 * lowest. Strict: anything but that shape, or a price in the window that is not a sane positive number, is null.
 */
export function dailySeries(data: unknown, fromSec: number): HistoryDay[] | null {
  if (!isRecord(data) || !Array.isArray(data['prices'])) return null;
  const days = new Map<number, { closeAt: number; close: number; high: number; low: number }>();
  for (const p of data['prices'] as unknown[]) {
    if (!isRecord(p)) return null;
    const { time, USD } = p;
    if (typeof time !== 'number' || !Number.isSafeInteger(time) || time < 0 || typeof USD !== 'number' || !Number.isFinite(USD)) return null;
    if (time < fromSec) continue;
    const cents = dollarsToCents(USD);
    if (cents === null) return null;
    const day = time - (time % DAY);
    const d = days.get(day);
    if (d === undefined) days.set(day, { closeAt: time, close: cents, high: cents, low: cents });
    else {
      if (time >= d.closeAt) Object.assign(d, { closeAt: time, close: cents });
      d.high = Math.max(d.high, cents);
      d.low = Math.min(d.low, cents);
    }
  }
  return [...days.entries()].sort((a, b) => a[0] - b[0]).map(([day, d]): HistoryDay => [day, d.close, d.high, d.low]);
}

/** A stored history, or null if absent or not the current shape. */
function asHistory(v: unknown): HistoryDay[] | null {
  if (!isRecord(v) || !Array.isArray(v['days'])) return null;
  const ok = (v['days'] as unknown[]).every((p) => Array.isArray(p) && p.length === 4 && p.every((n) => typeof n === 'number' && Number.isSafeInteger(n) && n > 0));
  return ok ? (v['days'] as HistoryDay[]) : null;
}

/**
 * Every day there is a price for, oldest first: Coinbase's days (real highs and lows) from 2015, mempool's before that.
 * One of the two failing leaves the other's days; both failing, or none from the last days, is a 502.
 */
async function dailyHistory(env: PriceEnv, nowMs: number): Promise<HistoryDay[]> {
  const mempool = mempoolBase(env) ?? fail(500);
  const coinbase = coinbaseBase(env) ?? fail(500);
  const key = `${env.ORIGIN}/__price/daily/v1`;
  const kept = asHistory(await cacheGet(key));
  if (kept !== null) return kept;
  const nowSec = Math.floor(nowMs / 1000);
  const [early, traded] = await Promise.all([
    upstream(mempool, '/api/v1/historical-price?currency=USD', UPSTREAM_TIMEOUT_MS, MAX_SERIES_BYTES).then((d) => dailySeries(d, 0) ?? [], () => []),
    coinbase === 'off' ? [] : fromCoinbase(coinbase, COINBASE_FIRST_DAY, DAY, nowSec).then((c) => current(c, DAY, nowSec), () => []),
  ]);
  const days = new Map<number, HistoryDay>();
  for (const d of early) days.set(d[0], d);
  for (const c of traded) days.set(c.t, [c.t, c.close, c.high, c.low]);
  const all = [...days.values()].sort((a, b) => a[0] - b[0]);
  // Nothing lately is no history: refused, not kept.
  if ((all[all.length - 1]?.[0] ?? 0) < nowSec - 3 * DAY) fail(502);
  const whole = early.length > 0 && (coinbase === 'off' || traded.length > 0);
  await cachePut(key, { days: all }, whole ? DAILY_TTL : DAILY_PARTIAL_TTL);
  return all;
}

/**
 * `{ points: [[dayStart, closeCents, highCents], ...] }` for the last `?days=` UTC days (today included), oldest
 * first: the average-cost chart's history in one request, from `dailyHistory`. A 502 when there is nothing for the window.
 */
export async function priceSeries(req: Request, env: PriceEnv, url: URL, nowMs = Date.now()): Promise<Response> {
  sameOriginOnly(req, env.ORIGIN);
  const days = seriesDays(url.searchParams.get('days'));
  await limit(req, env);
  const now = Math.floor(nowMs / 1000);
  const from = now - (now % DAY) - (days - 1) * DAY;
  const points = (await dailyHistory(env, nowMs)).filter((p) => p[0] >= from).map(([day, close, high]) => [day, close, high]);
  if (points.length === 0) fail(502);
  return json({ points });
}
