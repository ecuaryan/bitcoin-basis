// What every price endpoint shares (price.ts, price-chart.ts): who may ask, how a source is asked, and the cache.
import { fail, json } from './http.ts';

export interface PriceEnv {
  ORIGIN: string;
  /** Base URL of a mempool instance. Default https://mempool.space (see `mempoolBase`). */
  MEMPOOL_URL?: string;
  /** Base URL of the first live-price source, Coinbase Exchange. Default https://api.exchange.coinbase.com; `off` skips it. */
  COINBASE_URL?: string;
  /** Base URL of the second live-price source, Kraken. Default https://api.kraken.com; `off` skips it. */
  KRAKEN_URL?: string;
  DEV_ALLOW_HTTP?: string;
  /** Cloudflare's rate-limit binding (`RateLimit`), described by the one method used so tests can load this file. */
  PRICE_LIMITER?: { limit(options: { key: string }): Promise<{ success: boolean }> };
}

export const HOUR = 3600;
export const DAY = 24 * HOUR;
export const UPSTREAM_TIMEOUT_MS = 8000;
const MAX_UPSTREAM_BYTES = 64 * 1024;
/** Coinbase refuses to send candles to a caller without one, and a Worker sends none itself. Generic: it names no app and nobody. */
const USER_AGENT = 'price-relay';

/** Dollars (number) to integer cents, or null if not a sane positive price. */
export function dollarsToCents(v: unknown): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0 || v > 100_000_000) return null;
  return Math.round(v * 100);
}

/** A decimal dollar string (`"60195.12"`, as Coinbase and Kraken send) to integer cents, half up, without floats; null if not a sane price. */
export function decimalDollarsToCents(v: unknown): number | null {
  if (typeof v !== 'string') return null;
  const m = /^(\d{1,9})(?:\.(\d{1,12}))?$/.exec(v);
  if (!m) return null;
  const frac = (m[2] ?? '').padEnd(3, '0');
  const cents = Number(m[1]) * 100 + Number(frac.slice(0, 2)) + (Number(frac[2]) >= 5 ? 1 : 0);
  return cents > 0 && cents <= 10_000_000_000 ? cents : null;
}

export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Only the app's own pages (or the address bar) may ask: no other site can use this as a proxy. */
export function sameOriginOnly(req: Request, origin: string): void {
  const site = req.headers.get('Sec-Fetch-Site');
  if (site !== null && site !== 'same-origin' && site !== 'none') fail(403);
  const from = req.headers.get('Origin');
  if (from !== null && from !== origin) fail(403);
}

export async function limit(req: Request, env: PriceEnv): Promise<void> {
  if (!env.PRICE_LIMITER) return;
  const ip = req.headers.get('CF-Connecting-IP') ?? 'unknown';
  if (!(await env.PRICE_LIMITER.limit({ key: `price:${ip}` })).success) fail(429);
}

/** GETs JSON from a price source: no cookies, no Origin, no Referer, no redirects, bounded size and time. Any failure is a 502. */
export async function upstream(base: string, path: string, timeoutMs = UPSTREAM_TIMEOUT_MS, maxBytes = MAX_UPSTREAM_BYTES): Promise<unknown> {
  try {
    const res = await fetch(`${base}${path}`, { headers: { Accept: 'application/json', 'User-Agent': USER_AGENT }, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) fail(502);
    if (Number(res.headers.get('Content-Length') ?? 0) > maxBytes) fail(502);
    return JSON.parse(await readCapped(res, maxBytes)) as unknown;
  } catch {
    return fail(502);
  }
}

/**
 * The body as text, read piece by piece and given up on past `maxBytes`: a source that streams an endless answer
 * (no Content-Length) fails like any other, so the next source or the last good price still answers.
 */
async function readCapped(res: Response, maxBytes: number): Promise<string> {
  const reader = res.body?.getReader();
  if (reader === undefined) return '';
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return fail(502);
    }
    parts.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.byteLength;
  }
  return new TextDecoder().decode(all);
}

/** Cache API (per data centre). Best effort: a cache failure never fails the request. */
const edgeCache = (): Cache | undefined => (globalThis as { caches?: { default?: Cache } }).caches?.default;

export async function cacheGet(key: string): Promise<unknown> {
  const hit = await edgeCache()?.match(new Request(key)).catch(() => undefined);
  return hit ? ((await hit.json().catch(() => null)) as unknown) : null;
}

export async function cachePut(key: string, body: Record<string, unknown>, ttl: number): Promise<void> {
  await edgeCache()?.put(new Request(key), json(body, 200, { 'Cache-Control': `public, max-age=${ttl}` })).catch(() => undefined);
}
