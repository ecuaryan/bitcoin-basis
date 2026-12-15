// Public BTC/USD price, fetched server-side from mempool.space (or a self-hosted mempool at MEMPOOL_URL),
// so the browser never contacts a third party: no IP, Origin, Referer or cookies leave for the source.
// Answers are cents per BTC (integers). No session is needed (the data is public), but only the app's own
// pages may ask, requests are rate limited, and answers are cached so the sources see few calls.
// The live price: Coinbase Exchange's last BTC-USD trade (COINBASE_URL, `off` to skip it); if that fails, Kraken's
// (KRAKEN_URL, `off` to skip it); then mempool, whose price is a median it works out only every few minutes; if all
// fail, the last good price, kept for a few hours and marked stale with the time it is from. Only with none of these
// is it an error. The price at a past hour (`/api/price/history`) is Kraken's first trade in it, else mempool's. The charts' history
// (`/api/price/chart`, `/api/price/series`) is in price-chart.ts.
import { coinbaseBase, krakenBase, mempoolBase } from './config.ts';
import { fail, HttpError, json } from './http.ts';
import { cacheGet, cachePut, decimalDollarsToCents, dollarsToCents, HOUR, isRecord, limit, sameOriginOnly, upstream, UPSTREAM_TIMEOUT_MS, type PriceEnv } from './price-upstream.ts';

/** The genesis block (2009-01-03). Nothing earlier has a price. */
const GENESIS = 1_231_006_505;
/**
 * How long a live price is shared before the next request asks the source again: a few seconds, so a tap on the
 * price shows the latest trade, while all the app's devices together still ask the source at most every 5 seconds
 * per data centre.
 */
const LIVE_TTL = 5;
/** A Coinbase trade older than this means BTC-USD isn't trading there right now: ask the next source. */
const COINBASE_MAX_AGE_MS = 2 * 60 * 1000;
/** How long the last good live price is kept, to answer with (marked stale) while every source is down. */
const LAST_GOOD_TTL = 6 * HOUR;
/**
 * A live lookup takes at most UPSTREAM_TIMEOUT_MS in all, as a single upstream call always could: Coinbase gets
 * LIVE_COINBASE_MS, Kraken LIVE_KRAKEN_MS, mempool the rest.
 */
const LIVE_COINBASE_MS = 3000;
const LIVE_KRAKEN_MS = 2500;
const LIVE_MEMPOOL_MS = UPSTREAM_TIMEOUT_MS - LIVE_COINBASE_MS - LIVE_KRAKEN_MS;
/** Past hours never change; the latest two hours may still be filled in upstream. */
const HISTORY_TTL = 30 * 24 * HOUR;
const RECENT_TTL = 5 * 60;
/** A past hour: Kraken gets this long, then mempool; so a source that hangs does not keep a screen waiting. */
const PAST_KRAKEN_MS = 2500;
const PAST_MEMPOOL_MS = 4000;

/** `?ts=<unix seconds>`, validated and rounded DOWN to the hour. */
export function historyHour(param: string | null, nowMs: number): number {
  if (param === null || !/^\d{1,11}$/.test(param)) fail(400);
  const ts = Number(param);
  if (ts < GENESIS || ts > Math.floor(nowMs / 1000)) fail(400);
  return ts - (ts % HOUR);
}

/**
 * Kraken's first BTC-USD trade in the hour that starts at `ts`, in cents: `{ "error": [], "result": { "XXBTZUSD":
 * [["47985.30000", "0.018", 1639681201.9, ...]], "last": "..." } }`, strictly. It answers the first trade after `ts`
 * however much later that is, so one outside the hour (its early days, or before 2013) is no answer: a 502.
 */
async function krakenAt(base: string, ts: number): Promise<number> {
  const body = await upstream(base, `/0/public/Trades?pair=XBTUSD&since=${ts}&count=1`, PAST_KRAKEN_MS);
  if (!isRecord(body) || !Array.isArray(body['error']) || body['error'].length > 0 || !isRecord(body['result'])) return fail(502);
  const trades = body['result']['XXBTZUSD'];
  const first = Array.isArray(trades) ? (trades as unknown[])[0] : null;
  if (!Array.isArray(first)) return fail(502);
  const [price, , time] = first as unknown[];
  if (typeof time !== 'number' || !(time >= ts && time < ts + HOUR)) return fail(502);
  return decimalDollarsToCents(price) ?? fail(502);
}

async function cached(key: string, ttl: number, produce: () => Promise<Record<string, unknown>>): Promise<Response> {
  const hit = await cacheGet(key);
  if (hit !== null) return json(hit);
  const body = await produce();
  await cachePut(key, body, ttl);
  return json(body);
}

type LiveSource = 'coinbase' | 'kraken' | 'mempool';

interface LiveAnswer {
  usdCents: number;
  /** When the price is from (ms since epoch): Coinbase's trade time, else when the Worker fetched it from its source. */
  asOf: number;
  /** Where it came from, so the app can name it (an entry's note says where its price came from). */
  source: LiveSource;
  /** Every source failed and this is the last good price kept. */
  stale?: true;
}

/** A stored live answer, or null if absent or not the current shape. */
function asLive(v: unknown): LiveAnswer | null {
  if (!isRecord(v)) return null;
  const { usdCents, asOf, source } = v;
  if (typeof usdCents !== 'number' || !Number.isSafeInteger(usdCents) || usdCents <= 0) return null;
  if (typeof asOf !== 'number' || !Number.isSafeInteger(asOf) || asOf <= 0) return null;
  if (source !== 'coinbase' && source !== 'kraken' && source !== 'mempool') return null;
  return { usdCents, asOf, source, ...(v['stale'] === true ? { stale: true as const } : {}) };
}

/** mempool's live price: `{ "USD": 60195, ... }`, whole dollars. */
async function mempoolLive(base: string): Promise<number> {
  const data = await upstream(base, '/api/v1/prices', LIVE_MEMPOOL_MS);
  return (isRecord(data) ? dollarsToCents(data['USD']) : null) ?? fail(502);
}

/** An ISO time in UTC (`2026-12-01T05:33:17.352345678Z`, any number of decimals) in ms; null if not one. */
export function isoUtcMs(v: unknown): number | null {
  if (typeof v !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?Z$/.exec(v);
  if (m === null) return null;
  const [, y, mo, d, h, mi, s, frac = ''] = m;
  const ms = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s), Number(frac.padEnd(3, '0').slice(0, 3)));
  return new Date(ms).toISOString().slice(0, 19) === v.slice(0, 19) ? ms : null;
}

/**
 * Coinbase Exchange's last BTC-USD trade: `{ "price": "60195.12", "time": "...", ... }`, strictly. A trade older than
 * `COINBASE_MAX_AGE_MS` (trading halted or paused: the ticker keeps answering its last trade) is refused, so the next
 * source answers; the price is dated by its trade, never later than now.
 */
async function coinbaseLive(base: string, nowMs: number): Promise<{ usdCents: number; asOf: number }> {
  const body = await upstream(base, '/products/BTC-USD/ticker', LIVE_COINBASE_MS);
  if (!isRecord(body)) return fail(502);
  const usdCents = decimalDollarsToCents(body['price']) ?? fail(502);
  const traded = isoUtcMs(body['time']) ?? fail(502);
  if (nowMs - traded > COINBASE_MAX_AGE_MS) return fail(502);
  return { usdCents, asOf: Math.min(traded, nowMs) };
}

/** Kraken's last BTC-USD trade: `{ "error": [], "result": { "XXBTZUSD": { "c": ["60195.12000", "0.001"], ... } } }`, strictly. */
async function krakenLive(base: string): Promise<number> {
  const body = await upstream(base, '/0/public/Ticker?pair=XBTUSD', LIVE_KRAKEN_MS);
  if (!isRecord(body) || !Array.isArray(body['error']) || body['error'].length > 0 || !isRecord(body['result'])) return fail(502);
  const pair = body['result']['XXBTZUSD'];
  const last = isRecord(pair) && Array.isArray(pair['c']) ? (pair['c'] as unknown[])[0] : null;
  return decimalDollarsToCents(last) ?? fail(502);
}

/** The live price from the first source that answers: Coinbase, Kraken (each unless turned off), then mempool. All failing is a 502. */
async function liveFromUpstream(coinbase: string | 'off', kraken: string | 'off', mempool: string): Promise<LiveAnswer> {
  if (coinbase !== 'off') {
    try {
      return { ...(await coinbaseLive(coinbase, Date.now())), source: 'coinbase' };
    } catch {
      // next source
    }
  }
  if (kraken !== 'off') {
    try {
      return { usdCents: await krakenLive(kraken), asOf: Date.now(), source: 'kraken' };
    } catch {
      // next source
    }
  }
  return { usdCents: await mempoolLive(mempool), asOf: Date.now(), source: 'mempool' };
}

/**
 * `{ usdCents, asOf, source }`, shared for `LIVE_TTL` seconds. If Coinbase, Kraken and mempool all fail, the last good
 * price (kept 6 hours) with `stale: true`, itself shared for `LIVE_TTL`, so an outage doesn't send every request to
 * every source until it times out; a 502 only when there is none.
 */
export async function livePrice(req: Request, env: PriceEnv): Promise<Response> {
  sameOriginOnly(req, env.ORIGIN);
  const mempool = mempoolBase(env) ?? fail(500);
  const coinbase = coinbaseBase(env) ?? fail(500);
  const kraken = krakenBase(env) ?? fail(500);
  await limit(req, env);
  const freshKey = `${env.ORIGIN}/__price/live`;
  const lastGoodKey = `${env.ORIGIN}/__price/live-last-good`;
  const fresh = asLive(await cacheGet(freshKey));
  if (fresh !== null) return json(fresh);
  let answer: LiveAnswer;
  try {
    answer = await liveFromUpstream(coinbase, kraken, mempool);
  } catch (e) {
    const lastGood = e instanceof HttpError && e.status === 502 ? asLive(await cacheGet(lastGoodKey)) : null;
    if (lastGood === null) throw e;
    const stale = { ...lastGood, stale: true as const };
    await cachePut(freshKey, { ...stale }, LIVE_TTL);
    return json(stale);
  }
  await Promise.all([cachePut(freshKey, { ...answer }, LIVE_TTL), cachePut(lastGoodKey, { ...answer }, LAST_GOOD_TTL)]);
  return json(answer);
}

/**
 * `{ ts, usdCents, source }` for `?ts=` rounded down to the hour. Kraken first (unless turned off): it has every trade,
 * while mempool's history is daily or weekly further back, and from a deployed Worker often does not answer (seen
 * December 2026). A 404 when neither has a price for that hour.
 */
export async function historicalPrice(req: Request, env: PriceEnv, url: URL, nowMs = Date.now()): Promise<Response> {
  sameOriginOnly(req, env.ORIGIN);
  const ts = historyHour(url.searchParams.get('ts'), nowMs);
  const base = mempoolBase(env) ?? fail(500);
  const kraken = krakenBase(env) ?? fail(500);
  await limit(req, env);
  const recent = Math.floor(nowMs / 1000) - ts < 2 * HOUR;
  return cached(`${env.ORIGIN}/__price/history/v2/${ts}`, recent ? RECENT_TTL : HISTORY_TTL, async () => {
    if (kraken !== 'off') {
      try {
        return { ts, usdCents: await krakenAt(kraken, ts), source: 'kraken' };
      } catch {
        // next source
      }
    }
    const data = await upstream(base, `/api/v1/historical-price?currency=USD&timestamp=${ts}`, kraken === 'off' ? UPSTREAM_TIMEOUT_MS : PAST_MEMPOOL_MS);
    if (!isRecord(data) || !Array.isArray(data['prices'])) return fail(502);
    const prices = data['prices'] as unknown[];
    if (prices.length === 0) fail(404); // no price for that hour
    const first = prices[0];
    const usdCents = isRecord(first) ? dollarsToCents(first['USD']) : null;
    if (usdCents === null) fail(502);
    return { ts, usdCents, source: 'mempool' };
  });
}
