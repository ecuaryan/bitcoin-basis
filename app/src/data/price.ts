import { parseRangePrices, type ChartRange, type RangePrices } from './price-chart.ts';

/**
 * Bitcoin price (USD only), in integer cents per BTC. The app asks its own Worker (`/api/price`, `/api/price/chart`,
 * `/api/price/history`, `/api/price/series`), which fetches prices server-side (the live price from Coinbase
 * Exchange, then Kraken, then mempool.space; the charts and the price at a past hour from Kraken first): the browser
 * never contacts a third party, so they never see your IP address or when you open the app. The CSP allows only 'self'.
 */
export const PRICE_API = '/api/price';

export interface PriceQuote {
  /** Cents per BTC. */
  usdCents: number;
  /** Cents per BTC about 24 hours earlier, if known (for "today" change). */
  prevDayUsdCents: number | null;
  /** When the quote was fetched (ms since epoch). */
  fetchedAt: number;
  /**
   * When the price is from (ms since epoch): when the Worker got it from its source. Older than `fetchedAt` when
   * Coinbase, Kraken and mempool were all down and the Worker answered the last good price it kept (`stale`).
   */
  asOf: number;
  /** The Worker could not reach its sources and sent the last good price it had. */
  stale: boolean;
  /** Where a live price came from: Coinbase, Kraken when Coinbase failed, or mempool.space (or the server's own mempool) when both did. */
  provider?: PriceProvider;
  /** `manual`: a price the person typed because the live one could not be loaded (this session only). */
  source: 'live' | 'fixed' | 'manual';
}

export type PriceProvider = 'Coinbase' | 'Kraken' | 'mempool.space';

/** The Worker's `source` as a name to show; mempool when it sends none (an older Worker). */
export function priceProvider(json: unknown): PriceProvider {
  const from = isRecord(json) ? json['source'] : undefined;
  return from === 'coinbase' ? 'Coinbase' : from === 'kraken' ? 'Kraken' : 'mempool.space';
}

/** The price at a past hour, and where it came from (absent for a made-up one: the demo's). */
export interface PastPrice {
  cents: number;
  provider?: PriceProvider;
}

export interface PriceService {
  current(signal?: AbortSignal): Promise<PriceQuote>;
  /** The price at a Unix timestamp (seconds). The server rounds it down to the hour. */
  historical(unixSeconds: number, signal?: AbortSignal): Promise<PastPrice>;
  /** One point per UTC day for the last `days` days, oldest first, in one request. Absent where there is none. */
  series?(days: number, signal?: AbortSignal): Promise<DailyPrice[]>;
  /** One range of the price chart, with its high and low. Absent where there is none. */
  chart?(range: ChartRange, signal?: AbortSignal): Promise<RangePrices>;
}

/** One UTC day of the price series. */
export interface DailyPrice {
  /** The day's start, 00:00 UTC (ms since epoch). */
  dayMs: number;
  /** The day's last price, cents per BTC. */
  closeCents: number;
  /** The day's highest price, cents per BTC. */
  highCents: number;
}

export type FetchLike = (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** `{ usdCents }` from the Worker: a positive safe integer, or null. */
export function parsePriceCents(json: unknown): number | null {
  if (!isRecord(json)) return null;
  const v = json['usdCents'];
  return typeof v === 'number' && Number.isSafeInteger(v) && v > 0 && v <= 10_000_000_000 ? v : null;
}

const DAY_SECONDS = 86_400;
const saneCents = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0 && v <= 10_000_000_000;

/** The Worker's `{ points: [[dayStart, closeCents, highCents], ...] }`, strictly: oldest first, whole days, sane cents. Null otherwise. */
export function parsePriceSeries(json: unknown): DailyPrice[] | null {
  if (!isRecord(json) || !Array.isArray(json['points'])) return null;
  const out: DailyPrice[] = [];
  for (const p of json['points'] as unknown[]) {
    if (!Array.isArray(p) || p.length !== 3) return null;
    const [day, close, high] = p as unknown[];
    if (typeof day !== 'number' || !Number.isSafeInteger(day) || day <= 0 || day % DAY_SECONDS !== 0) return null;
    if (!saneCents(close) || !saneCents(high) || high < close) return null;
    const prev = out[out.length - 1];
    if (prev !== undefined && prev.dayMs >= day * 1000) return null;
    out.push({ dayMs: day * 1000, closeCents: close, highCents: high });
  }
  return out;
}

/** The Worker keeps a fresh live answer one minute; allow for that and a little more. */
const FRESH_MAX_AGE_MS = 2 * 60_000;

/**
 * When a live answer's price is from: the Worker's `asOf` (never later than `fetchedAt`), or `fetchedAt` if it
 * sent none (an older Worker). A fresh (not stale) answer is at most about a minute old whatever this device's
 * clock says, so a clock that runs ahead does not make a current price look old.
 */
export function quoteAsOf(json: unknown, fetchedAt: number, stale: boolean): number {
  const v = isRecord(json) ? json['asOf'] : undefined;
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v <= 0) return fetchedAt;
  const asOf = Math.min(v, fetchedAt);
  return stale ? asOf : Math.max(asOf, fetchedAt - FRESH_MAX_AGE_MS);
}

export class PriceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PriceError';
  }
}

/** The live service, through this app's own Worker. `fetchFn` and `now` are injectable for tests. */
export function createMempoolPriceService(fetchFn: FetchLike = (url, init) => fetch(url, { ...init, credentials: 'omit', referrerPolicy: 'no-referrer' }), now: () => number = Date.now): PriceService {
  async function get(path: string, signal?: AbortSignal): Promise<unknown> {
    let res;
    try {
      res = await fetchFn(path, signal ? { signal } : {});
    } catch {
      throw new PriceError('Could not reach the price service.');
    }
    if (res.status === 404) throw new PriceError('No price for that date.');
    if (!res.ok) throw new PriceError(`The price service answered ${res.status}.`);
    try {
      return await res.json();
    } catch {
      throw new PriceError('The price service sent something unreadable.');
    }
  }

  async function historical(unixSeconds: number, signal?: AbortSignal): Promise<PastPrice> {
    // Whole hours only (the Worker rounds down to the hour anyway), so the exact time of a purchase never leaves the device.
    const ts = Math.floor(unixSeconds / 3600) * 3600;
    if (!Number.isSafeInteger(ts) || ts <= 0) throw new PriceError('No price for that date.');
    const body = await get(`${PRICE_API}/history?ts=${ts}`, signal);
    const cents = parsePriceCents(body);
    if (cents === null) throw new PriceError('No price for that date.');
    return { cents, provider: priceProvider(body) };
  }

  async function series(days: number, signal?: AbortSignal): Promise<DailyPrice[]> {
    const points = parsePriceSeries(await get(`${PRICE_API}/series?days=${Math.max(1, Math.floor(days))}`, signal));
    if (points === null || points.length === 0) throw new PriceError('The price service sent an unexpected answer.');
    return points;
  }

  async function chart(range: ChartRange, signal?: AbortSignal): Promise<RangePrices> {
    const prices = parseRangePrices(await get(`${PRICE_API}/chart?range=${range}`, signal));
    if (prices === null) throw new PriceError('The price service sent an unexpected answer.');
    return prices;
  }

  return {
    historical,
    series,
    chart,
    async current(signal) {
      // Both at once: the price does not wait its turn behind the one from 24 hours ago, which is a nicety (none, no
      // change shown).
      const live = get(PRICE_API, signal);
      const dayAgo = historical(Math.floor(now() / 1000) - 86_400, signal).then(
        (p) => p.cents,
        () => null,
      );
      const body = await live;
      const fetchedAt = now();
      const cents = parsePriceCents(body);
      if (cents === null) throw new PriceError('The price service sent an unexpected answer.');
      const stale = isRecord(body) && body['stale'] === true;
      return { usdCents: cents, prevDayUsdCents: await dayAgo, fetchedAt, asOf: quoteAsOf(body, fetchedAt, stale), stale, provider: priceProvider(body), source: 'live' };
    },
  };
}

/** A price that never changes: for demo data and tests. */
export function createFixedPriceService(usdCents: number, prevDayUsdCents: number | null = null, history?: (unixSeconds: number) => number, chart?: (range: ChartRange) => RangePrices): PriceService {
  return {
    current: () => {
      const at = Date.now();
      return Promise.resolve({ usdCents, prevDayUsdCents, fetchedAt: at, asOf: at, stale: false, source: 'fixed' });
    },
    historical: (ts) => Promise.resolve({ cents: history ? history(ts) : usdCents }),
    ...(chart ? { chart: (range: ChartRange) => Promise.resolve(chart(range)) } : {}),
  };
}

/**
 * The demo's prices: the real ones, or `madeUp` if the first live price can't be had (offline, no server). Decided once
 * and for every figure, so a made-up price never stands beside a real one; leaving the demo and coming back asks again.
 */
export function createDemoPriceService(live: PriceService, madeUp: PriceService): PriceService {
  // Not tied to a caller's signal: a screen that leaves must not decide it for the rest.
  let picked: Promise<{ service: PriceService; first: PriceQuote | null }> | null = null;
  const pick = () =>
    (picked ??= live.current().then(
      (first) => ({ service: live, first }),
      () => ({ service: madeUp, first: null }),
    ));
  let firstUsed = false;
  return {
    async current(signal) {
      const { service, first } = await pick();
      if (first === null || firstUsed) return service.current(signal);
      firstUsed = true;
      return first;
    },
    historical: async (ts, signal) => (await pick()).service.historical(ts, signal),
    async series(days, signal) {
      const { service } = await pick();
      if (service.series === undefined) throw new PriceError('No price history.');
      return service.series(days, signal);
    },
    async chart(range, signal) {
      const { service } = await pick();
      if (service.chart === undefined) throw new PriceError('No price chart.');
      return service.chart(range, signal);
    },
  };
}

/**
 * Change over the past 24 hours (against the price 24 hours before the quote was fetched) in tenths of a percent
 * (18 = 1.8%), or null. Integer math on cents, rounded half away from zero, the same for a fall as for a rise.
 */
export function dayChangeTenthsPercent(q: Pick<PriceQuote, 'usdCents' | 'prevDayUsdCents'>): number | null {
  if (q.prevDayUsdCents === null || q.prevDayUsdCents <= 0) return null;
  const diff = q.usdCents - q.prevDayUsdCents;
  const magnitude = Math.floor((Math.abs(diff) * 2000 + q.prevDayUsdCents) / (2 * q.prevDayUsdCents));
  return diff < 0 ? 0 - magnitude : magnitude; // never −0
}
