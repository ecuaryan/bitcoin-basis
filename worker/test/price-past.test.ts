// The price at a past hour: which source answers, what is kept, and when a price is refused. The exchanges limit
// requests by address and a Worker shares its own, so one good answer has to serve many hours.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { historicalPrice } from '../src/price-past.ts';
import { HttpError } from '../src/http.ts';

const HOUR = 3600;
const DAY = 24 * HOUR;
const ORIGIN = 'https://basis.example';
/** 2026-11-27T15:20:00Z. */
const NOW = Date.parse('2026-11-27T15:20:00Z') / 1000;
const OHLC = '/0/public/OHLC';
const CANDLES = '/products/BTC-USD/candles';
const TRADES = '/0/public/Trades';
const MEMPOOL = '/api/v1/historical-price';

type Reply = { status: number; body: unknown };
const busy: Reply = { status: 429, body: { message: 'Public rate limit exceeded' } };
const tooMany: Reply = { status: 200, body: { error: ['EGeneral:Too many requests'] } };

/** Each hour's made-up opening price in dollars, by exchange, so an answer shows which hour and whose it is. */
const krakenOpen = (t: number) => 50_000 + (t / HOUR) % 1000;
const coinbaseOpen = (t: number) => 70_000 + (t / HOUR) % 1000;
const krakenHours = (): Reply => ({
  status: 200,
  body: { error: [], result: { XXBTZUSD: Array.from({ length: 720 }, (_, i) => NOW - (NOW % HOUR) - (719 - i) * HOUR).map((t) => [t, `${krakenOpen(t)}.0`, '90000.0', '1.0', '60000.0', '1', '1', 3]) } },
});
const coinbaseHours = (url: URL): Reply => {
  const [from, to] = [url.searchParams.get('start'), url.searchParams.get('end')].map((v) => Date.parse(v ?? '') / 1000) as [number, number];
  const rows = [];
  for (let t = to - (to % HOUR); t >= from; t -= HOUR) rows.push([t, 1, 99_000, coinbaseOpen(t), 60_000, 12.5]);
  return rows.length > 300 ? { status: 400, body: { message: 'too many' } } : { status: 200, body: rows };
};
const trade = (usd: string, late = 1.9) => (url: URL): Reply => ({ status: 200, body: { error: [], result: { XXBTZUSD: [[usd, '0.018', Number(url.searchParams.get('since')) + late, 'b', 'm', '', 1]], last: '1' } } });
/** mempool's price, from `off` seconds away from the time asked for. */
const sample = (usd: number, off = 0) => (url: URL): Reply => ({ status: 200, body: { prices: [{ time: Number(url.searchParams.get('timestamp')) + off, USD: usd }], exchangeRates: {} } });

let routes: Record<string, Reply | ((url: URL) => Reply)> = {};
const seen: URL[] = [];
const paths = () => seen.map((u) => u.pathname);
const store = new Map<string, { body: string; ttl: number }>();

beforeEach(() => {
  seen.length = 0;
  store.clear();
  routes = {};
  vi.stubGlobal('fetch', (input: string) => {
    const url = new URL(input);
    seen.push(url);
    const r = routes[url.pathname] ?? { status: 503, body: 'down' };
    const { status, body } = typeof r === 'function' ? r(url) : r;
    return Promise.resolve(new Response(JSON.stringify(body), { status }));
  });
  vi.stubGlobal('caches', {
    default: {
      match: (req: Request) => Promise.resolve(store.has(req.url) ? new Response(store.get(req.url)?.body) : undefined),
      put: async (req: Request, res: Response) => void store.set(req.url, { body: await res.text(), ttl: Number(/\d+/.exec(res.headers.get('Cache-Control') ?? '')?.[0]) }),
    },
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const hourAgo = (sec: number) => NOW - sec - ((NOW - sec) % HOUR);
async function ask(ts: number, env: Record<string, string> = {}, nowSec = NOW): Promise<{ ts: number; usdCents: number; source: string } | number> {
  const url = new URL(`${ORIGIN}/api/price/history?ts=${ts}`);
  try {
    return (await (await historicalPrice(new Request(url), { ORIGIN, ...env }, url, nowSec * 1000)).json()) as { ts: number; usdCents: number; source: string };
  } catch (e) {
    if (e instanceof HttpError) return e.status;
    throw e;
  }
}

describe('the last month: Kraken\'s hours', () => {
  it('one request serves a day, a week and 29 days ago, and the hours after them', async () => {
    routes = { [OHLC]: krakenHours };
    for (const back of [0, DAY, 7 * DAY, 29 * DAY, 7 * DAY - HOUR]) {
      const ts = hourAgo(back);
      expect(await ask(ts + 600), String(back)).toEqual({ ts, usdCents: krakenOpen(ts) * 100, source: 'kraken' });
    }
    expect(seen.map((u) => u.pathname + u.search)).toEqual([`${OHLC}?pair=XBTUSD&interval=60`]);
  });

  it('an hour past the ones kept asks again', async () => {
    routes = { [OHLC]: krakenHours };
    await ask(hourAgo(DAY), {}, NOW);
    store.set(`${ORIGIN}/__price/hours/v1/kraken`, { body: JSON.stringify({ hours: [[hourAgo(2 * DAY), 1]] }), ttl: 1 });
    expect(await ask(hourAgo(DAY))).toMatchObject({ source: 'kraken', usdCents: krakenOpen(hourAgo(DAY)) * 100 });
    expect(paths()).toEqual([OHLC, OHLC]);
  });

  it('Kraken busy: Coinbase\'s hours, the ones still going on kept for hours, not a month', async () => {
    routes = { [OHLC]: tooMany, [CANDLES]: coinbaseHours };
    const ts = hourAgo(DAY);
    expect(await ask(ts)).toEqual({ ts, usdCents: coinbaseOpen(ts) * 100, source: 'coinbase' });
    expect([...store.values()].map((v) => v.ttl)).toEqual([6 * HOUR]);
  });
});

describe('further back: Coinbase\'s hours, 300 at a time', () => {
  it.each([45, 90, 365, 1826, 4000])('%i days ago: one request, kept a month, serves the hours around it too', async (days) => {
    routes = { [CANDLES]: coinbaseHours };
    const ts = hourAgo(days * DAY);
    const block = ts - (ts % (300 * HOUR));
    for (const t of [ts, block, block + 299 * HOUR]) expect(await ask(t)).toEqual({ ts: t, usdCents: coinbaseOpen(t) * 100, source: 'coinbase' });
    expect(paths()).toEqual([CANDLES]);
    expect([...store.values()].map((v) => v.ttl)).toEqual([30 * DAY]);
  });

  it('turned away twice: asked again, and then answered', async () => {
    let n = 0;
    routes = { [CANDLES]: (url) => (n++ < 2 ? busy : coinbaseHours(url)) };
    expect(await ask(hourAgo(365 * DAY))).toMatchObject({ source: 'coinbase' });
    expect(paths()).toEqual([CANDLES, CANDLES, CANDLES]);
  });

  it('still busy: Kraken\'s first trade in the hour', async () => {
    routes = { [CANDLES]: busy, [TRADES]: trade('47985.30000') };
    const ts = hourAgo(365 * DAY);
    expect(await ask(ts)).toEqual({ ts, usdCents: 4_798_530, source: 'kraken' });
    expect(seen[seen.length - 1]?.search).toBe(`?pair=XBTUSD&since=${ts}&count=1`);
  });

  it.each([
    ['a trade after the hour', trade('338.7', HOUR)],
    ['a trade before it', trade('338.7', -1)],
    ['an error', tooMany],
    ['no trades', { status: 200, body: { error: [], result: { XXBTZUSD: [], last: '1' } } }],
    ['a nonsense price', trade('-5')],
  ])('%s from Kraken is not a price', async (_label, kraken) => {
    routes = { [CANDLES]: { status: 200, body: [] }, [TRADES]: kraken, [MEMPOOL]: sample(330) };
    expect(await ask(hourAgo(365 * DAY))).toMatchObject({ source: 'mempool', usdCents: 33_000 });
  });
});

describe('mempool, last', () => {
  it('while the exchanges are busy: its price only if it is from about that hour, and kept for minutes', async () => {
    routes = { [CANDLES]: busy, [TRADES]: tooMany, [MEMPOOL]: sample(48_000, HOUR) };
    expect(await ask(hourAgo(365 * DAY))).toMatchObject({ source: 'mempool', usdCents: 4_800_000 });
    expect([...store.values()].map((v) => v.ttl)).toEqual([300]);
    store.clear();
    routes[MEMPOOL] = sample(50_525.1, -157 * HOUR);
    expect(await ask(hourAgo(1826 * DAY)), 'a price from six days before').toBe(502);
    routes[MEMPOOL] = { status: 200, body: { prices: [{ USD: 50_525.1 }] } };
    expect(await ask(hourAgo(1826 * DAY)), 'a price that does not say when it is from').toBe(502);
    expect(store.size).toBe(0);
  });

  it('before the exchanges, or with both turned off, its nearest price stands in', async () => {
    const early = Date.parse('2012-04-07T12:00:00Z') / 1000;
    routes = { [CANDLES]: { status: 200, body: [] }, [TRADES]: trade('87', 400 * DAY), [MEMPOOL]: sample(4.9, -50 * HOUR) };
    expect(await ask(early)).toEqual({ ts: early, usdCents: 490, source: 'mempool' });
    expect([...store.values()].map((v) => v.ttl)).toEqual([30 * DAY]);
    store.clear();
    routes[TRADES] = tooMany;
    expect(await ask(early)).toMatchObject({ source: 'mempool' });
    seen.length = 0;
    expect(await ask(hourAgo(1826 * DAY), { KRAKEN_URL: 'off', COINBASE_URL: 'off' })).toMatchObject({ source: 'mempool' });
    expect(paths()).toEqual([MEMPOOL]);
  });

  it('no price anywhere is a 404; everything down is a 502', async () => {
    routes = { [CANDLES]: { status: 200, body: [] }, [TRADES]: trade('87', 400 * DAY), [MEMPOOL]: { status: 200, body: { prices: [] } } };
    expect(await ask(Date.parse('2009-06-01T00:00:00Z') / 1000)).toBe(404);
    routes = {};
    expect(await ask(hourAgo(DAY))).toBe(502);
  });
});
