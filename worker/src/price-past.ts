// The Bitcoin price at a past hour (`/api/price/history`), fetched server-side like every price (see price.ts for the
// rules they share): the first trade of that hour on an exchange.
//
// Exchanges limit requests by address, and a Worker shares its address with others, so any one request may be turned
// away (seen often, December 2026). So an exchange is not asked hour by hour: Kraken answers its latest 720 hours and
// Coinbase any 300 in one request, and those are kept. A past hour never changes, so one good answer serves every later
// question about its days, at once. mempool is last: it has an hourly price for about three years back, but before that
// one a week, and a price from another day is not this hour's.
import { coinbaseBase, krakenBase, mempoolBase } from './config.ts';
import { fail, json } from './http.ts';
import { COINBASE_PAGE, coinbasePage, fromKraken, isoSec, KRAKEN_CANDLES } from './price-chart.ts';
import { cacheGet, cachePut, DAY, decimalDollarsToCents, dollarsToCents, HOUR, isRecord, limit, sameOriginOnly, upstream, UPSTREAM_TIMEOUT_MS, type PriceEnv } from './price-upstream.ts';

/** The genesis block (2009-01-03). Nothing earlier has a price. */
const GENESIS = 1_231_006_505;
/** Coinbase's first whole day of BTC-USD (2015-07-21). Before it mempool's price stands in, however far from the hour. */
const EXCHANGE_DAYS = 1_437_436_800;
/** Settled hours never change. */
const SETTLED_TTL = 30 * DAY;
/** Kraken's latest hours are asked for again after this, or sooner for an hour they do not reach. */
const KRAKEN_TTL = 6 * HOUR;
/** Hours still going on, and an answer an exchange should have given. */
const RECENT_TTL = 5 * 60;
/** How long each exchange gets, and mempool after them, so a source that hangs does not keep a screen waiting. */
const EXCHANGE_MS = 2500;
const MEMPOOL_MS = 4000;
/** mempool's price counts as the hour's when it is from within this of it. */
const NEAR = 2 * HOUR;

type PastSource = 'kraken' | 'coinbase' | 'mempool';
/** Opening prices by hour: `[unix seconds, cents]`. */
type Hours = [sec: number, cents: number][];

/** `?ts=<unix seconds>`, validated and rounded DOWN to the hour. */
export function historyHour(param: string | null, nowMs: number): number {
  if (param === null || !/^\d{1,11}$/.test(param)) return fail(400);
  const ts = Number(param);
  if (ts < GENESIS || ts > Math.floor(nowMs / 1000)) return fail(400);
  return ts - (ts % HOUR);
}

/** Hours kept earlier; none if absent or not in this shape. */
async function keptHours(key: string): Promise<Hours> {
  const v = await cacheGet(key);
  if (!isRecord(v) || !Array.isArray(v['hours'])) return [];
  return (v['hours'] as unknown[]).filter((h): h is Hours[number] => Array.isArray(h) && Number.isSafeInteger(h[0]) && Number.isSafeInteger(h[1]) && (h[1] as number) > 0);
}

const at = (hours: Hours, ts: number) => hours.find(([t]) => t === ts)?.[1] ?? null;

/** The hour among Kraken's latest 720, kept for hours at a time; null when it is further back than they reach. */
async function krakenHour(base: string, origin: string, ts: number, nowSec: number): Promise<number | null> {
  if (nowSec - ts > (KRAKEN_CANDLES - 2) * HOUR) return null;
  const key = `${origin}/__price/hours/v1/kraken`;
  const kept = at(await keptHours(key), ts);
  if (kept !== null) return kept;
  const hours = (await fromKraken(base, 0, HOUR, nowSec, EXCHANGE_MS)).map((c): Hours[number] => [c.t, c.open]);
  await cachePut(key, { hours }, KRAKEN_TTL);
  return at(hours, ts);
}

/** The hour among the 300 of Coinbase's it belongs to, kept for a month once they are all over; null when nobody traded in it. */
async function coinbaseHour(base: string, origin: string, ts: number, nowSec: number): Promise<number | null> {
  const start = ts - (ts % (COINBASE_PAGE * HOUR));
  const end = start + (COINBASE_PAGE - 1) * HOUR;
  const settled = end + 2 * HOUR <= nowSec;
  const key = `${origin}/__price/hours/v1/coinbase/${start}`;
  const kept = await keptHours(key);
  const had = at(kept, ts);
  if (had !== null || (settled && kept.length > 0)) return had;
  const path = `/products/BTC-USD/candles?granularity=${HOUR}&start=${isoSec(start)}&end=${isoSec(Math.min(end, nowSec))}`;
  const hours = (await coinbasePage(base, path, { left: 2 }, EXCHANGE_MS)).map((c): Hours[number] => [c.t, c.open]);
  if (hours.length > 0) await cachePut(key, { hours }, settled ? SETTLED_TTL : KRAKEN_TTL);
  return at(hours, ts);
}

/**
 * Kraken's first BTC-USD trade in the hour that starts at `ts`, in cents: `{ "error": [], "result": { "XXBTZUSD":
 * [["47985.30000", "0.018", 1639681201.9, ...]], "last": "..." } }`, strictly. It answers the first trade after `ts`
 * however much later that is: one outside the hour (its early days, or before 2013) means it has none, null.
 */
async function krakenTrade(base: string, ts: number): Promise<number | null> {
  const body = await upstream(base, `/0/public/Trades?pair=XBTUSD&since=${ts}&count=1`, EXCHANGE_MS);
  if (!isRecord(body) || !Array.isArray(body['error']) || body['error'].length > 0 || !isRecord(body['result'])) return fail(502);
  const trades = body['result']['XXBTZUSD'];
  if (!Array.isArray(trades)) return fail(502);
  if (trades.length === 0) return null;
  const first = (trades as unknown[])[0];
  if (!Array.isArray(first)) return fail(502);
  const [price, , time] = first as unknown[];
  if (typeof time !== 'number') return fail(502);
  if (!(time >= ts && time < ts + HOUR)) return null;
  return decimalDollarsToCents(price) ?? fail(502);
}

/** mempool's price nearest the hour, and when that one is from (null if it does not say). A 404 when it has none. */
async function mempoolHour(base: string, ts: number, timeoutMs: number): Promise<{ usdCents: number; time: number | null }> {
  const data = await upstream(base, `/api/v1/historical-price?currency=USD&timestamp=${ts}`, timeoutMs);
  if (!isRecord(data) || !Array.isArray(data['prices'])) return fail(502);
  const prices = data['prices'] as unknown[];
  if (prices.length === 0) fail(404);
  const first = prices[0];
  if (!isRecord(first)) return fail(502);
  return { usdCents: dollarsToCents(first['USD']) ?? fail(502), time: typeof first['time'] === 'number' ? first['time'] : null };
}

/**
 * `{ ts, usdCents, source }` for `?ts=` rounded down to the hour: Kraken's hours, Coinbase's, Kraken's trades (each
 * unless turned off), then mempool. While an exchange that should have the hour does not answer, mempool's price is used
 * only if it is from about that hour, and kept for minutes; otherwise it is a 502, and the app asks again: no price for
 * a moment beats one from another day. A 404 when nobody has a price.
 */
export async function historicalPrice(req: Request, env: PriceEnv, url: URL, nowMs = Date.now()): Promise<Response> {
  sameOriginOnly(req, env.ORIGIN);
  const ts = historyHour(url.searchParams.get('ts'), nowMs);
  const mempool = mempoolBase(env) ?? fail(500);
  const kraken = krakenBase(env) ?? fail(500);
  const coinbase = coinbaseBase(env) ?? fail(500);
  await limit(req, env);
  const nowSec = Math.floor(nowMs / 1000);
  const key = `${env.ORIGIN}/__price/history/v4/${ts}`;
  const hit = await cacheGet(key);
  if (hit !== null) return json(hit);

  const ask: { source: PastSource; get: () => Promise<number | null> }[] = [];
  if (kraken !== 'off') ask.push({ source: 'kraken', get: () => krakenHour(kraken, env.ORIGIN, ts, nowSec) });
  if (coinbase !== 'off') ask.push({ source: 'coinbase', get: () => coinbaseHour(coinbase, env.ORIGIN, ts, nowSec) });
  if (kraken !== 'off') ask.push({ source: 'kraken', get: () => krakenTrade(kraken, ts) });
  let unanswered = false;
  for (const { source, get } of ask) {
    try {
      const usdCents = await get();
      if (usdCents !== null) return json({ ts, usdCents, source });
    } catch {
      unanswered = true;
    }
  }
  const { usdCents, time } = await mempoolHour(mempool, ts, ask.length === 0 ? UPSTREAM_TIMEOUT_MS : MEMPOOL_MS);
  const near = time !== null && Math.abs(time - ts) <= NEAR;
  if (unanswered && !near && ts >= EXCHANGE_DAYS) return fail(502);
  const body = { ts, usdCents, source: 'mempool' as const };
  await cachePut(key, body, unanswered || nowSec - ts < 2 * HOUR ? RECENT_TTL : SETTLED_TTL);
  return json(body);
}
