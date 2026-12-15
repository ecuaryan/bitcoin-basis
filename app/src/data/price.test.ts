import { describe, expect, it } from 'vitest';
import { createDemoPriceService, createFixedPriceService, createMempoolPriceService, dayChangeTenthsPercent, type FetchLike, parsePriceCents, parsePriceSeries, PriceError, PRICE_API, type PriceQuote, type PriceService, quoteAsOf } from './price.ts';

function fakeFetch(answers: Record<string, { status: number; body: unknown }>) {
  const urls: string[] = [];
  const fn: FetchLike = (url) => {
    urls.push(url);
    const a = answers[url.split('?')[0] ?? ''] ?? { status: 404, body: { error: 'not_found' } };
    return Promise.resolve({ ok: a.status >= 200 && a.status < 300, status: a.status, json: () => Promise.resolve(a.body) });
  };
  return { fn, urls };
}

describe('price service (through the Worker)', () => {
  it('asks only this app\'s own /api/price endpoints, never a third party', async () => {
    const { fn, urls } = fakeFetch({ [PRICE_API]: { status: 200, body: { usdCents: 10_000_000 } }, [`${PRICE_API}/history`]: { status: 200, body: { ts: 0, usdCents: 9_800_000 } } });
    const svc = createMempoolPriceService(fn, () => 1_700_000_000_000);
    const q = await svc.current();
    expect(q).toMatchObject({ usdCents: 10_000_000, prevDayUsdCents: 9_800_000, source: 'live' });
    expect(urls).toEqual(['/api/price', '/api/price/history?ts=1699912800']);
    for (const u of urls) expect(u.startsWith('/')).toBe(true);
  });

  it('historical sends whole hours only, so the exact time of an entry never leaves the device', async () => {
    const { fn, urls } = fakeFetch({ [`${PRICE_API}/history`]: { status: 200, body: { ts: 1, usdCents: 42 } } });
    const svc = createMempoolPriceService(fn);
    expect(await svc.historical(1_600_000_000.9)).toEqual({ cents: 42, provider: 'mempool.space' }); // an older server names no source
    expect(await svc.historical(1_599_998_400)).toMatchObject({ cents: 42 });
    expect(urls).toEqual(['/api/price/history?ts=1599998400', '/api/price/history?ts=1599998400']);
  });

  it('names where a past price came from', async () => {
    const { fn } = fakeFetch({ [`${PRICE_API}/history`]: { status: 200, body: { ts: 1, usdCents: 42, source: 'kraken' } } });
    expect(await createMempoolPriceService(fn).historical(1_600_000_000)).toEqual({ cents: 42, provider: 'Kraken' });
  });

  it('asks for the price now and the one 24 hours ago at the same time', async () => {
    const urls: string[] = [];
    const fn: FetchLike = (url) => {
      urls.push(url);
      return new Promise(() => undefined); // neither ever answers
    };
    void createMempoolPriceService(fn, () => 1_700_000_000_000).current();
    await Promise.resolve();
    expect(urls).toEqual(['/api/price', '/api/price/history?ts=1699912800']);
  });

  it('errors are PriceErrors; a missing yesterday price just hides the change', async () => {
    const down = fakeFetch({ [PRICE_API]: { status: 502, body: { error: 'bad_gateway' } } });
    await expect(createMempoolPriceService(down.fn).current()).rejects.toBeInstanceOf(PriceError);
    const noHistory = fakeFetch({ [PRICE_API]: { status: 200, body: { usdCents: 5 } } });
    expect((await createMempoolPriceService(noHistory.fn).current()).prevDayUsdCents).toBeNull();
    await expect(createMempoolPriceService(noHistory.fn).historical(1_600_000_000)).rejects.toThrow('No price for that date.');
  });

  it('carries when the price is from: the server\'s asOf, or the fetch time from an older server', async () => {
    const NOW = 1_700_000_000_000;
    const history = { [`${PRICE_API}/history`]: { status: 200, body: { ts: 0, usdCents: 1 } } };
    const fresh = fakeFetch({ ...history, [PRICE_API]: { status: 200, body: { usdCents: 10_000_000, asOf: NOW - 30_000 } } });
    expect(await createMempoolPriceService(fresh.fn, () => NOW).current()).toMatchObject({ fetchedAt: NOW, asOf: NOW - 30_000, stale: false });
    const stale = fakeFetch({ ...history, [PRICE_API]: { status: 200, body: { usdCents: 10_000_000, asOf: NOW - 3_600_000, stale: true } } });
    expect(await createMempoolPriceService(stale.fn, () => NOW).current()).toMatchObject({ usdCents: 10_000_000, fetchedAt: NOW, asOf: NOW - 3_600_000, stale: true });
    const old = fakeFetch({ ...history, [PRICE_API]: { status: 200, body: { usdCents: 10_000_000 } } });
    expect(await createMempoolPriceService(old.fn, () => NOW).current()).toMatchObject({ fetchedAt: NOW, asOf: NOW, stale: false, provider: 'mempool.space' });
  });

  it('names where the live price came from: Coinbase or Kraken when the Worker says so, else mempool.space', async () => {
    const history = { [`${PRICE_API}/history`]: { status: 200, body: { ts: 0, usdCents: 1 } } };
    const cb = fakeFetch({ ...history, [PRICE_API]: { status: 200, body: { usdCents: 6_019_512, asOf: 1, source: 'coinbase' } } });
    expect((await createMempoolPriceService(cb.fn).current()).provider).toBe('Coinbase');
    const kr = fakeFetch({ ...history, [PRICE_API]: { status: 200, body: { usdCents: 6_019_512, asOf: 1, source: 'kraken' } } });
    expect((await createMempoolPriceService(kr.fn).current()).provider).toBe('Kraken');
    const mp = fakeFetch({ ...history, [PRICE_API]: { status: 200, body: { usdCents: 6_019_512, asOf: 1, source: 'mempool' } } });
    expect((await createMempoolPriceService(mp.fn).current()).provider).toBe('mempool.space');
  });

  it('asOf is never later than the fetch, and a fresh answer is never more than 2 minutes old (a clock that runs ahead)', () => {
    const NOW = 1_700_000_000_000;
    expect(quoteAsOf({ asOf: NOW + 60_000 }, NOW, false)).toBe(NOW);
    expect(quoteAsOf({ asOf: NOW - 3_600_000 }, NOW, false)).toBe(NOW - 120_000);
    expect(quoteAsOf({ asOf: NOW - 3_600_000 }, NOW, true)).toBe(NOW - 3_600_000);
    for (const bad of [{}, { asOf: '1' }, { asOf: 1.5 }, { asOf: -1 }, null]) expect(quoteAsOf(bad, NOW, true), JSON.stringify(bad)).toBe(NOW);
  });

  it('accepts only positive integer cents', () => {
    expect(parsePriceCents({ usdCents: 9_712_345 })).toBe(9_712_345);
    for (const bad of [null, [], {}, { usdCents: '1' }, { usdCents: 1.5 }, { usdCents: 0 }, { usdCents: -1 }, { usdCents: Number.MAX_SAFE_INTEGER }, { USD: 97_000 }]) {
      expect(parsePriceCents(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});

describe('price series (one request for the chart)', () => {
  const D = 1_759_708_800;
  it('asks /api/price/series with whole days and reads integer cents, oldest first', async () => {
    const { fn, urls } = fakeFetch({ [`${PRICE_API}/series`]: { status: 200, body: { points: [[D, 12_450_000, 12_607_300], [D + 86_400, 12_400_000, 12_400_000]] } } });
    const svc = createMempoolPriceService(fn);
    expect(await svc.series?.(1095.7)).toEqual([
      { dayMs: D * 1000, closeCents: 12_450_000, highCents: 12_607_300 },
      { dayMs: (D + 86_400) * 1000, closeCents: 12_400_000, highCents: 12_400_000 },
    ]);
    expect(urls).toEqual(['/api/price/series?days=1095']);
  });

  it('an older server without the route, or an odd answer, is a PriceError', async () => {
    await expect(createMempoolPriceService(fakeFetch({}).fn).series?.(30)).rejects.toBeInstanceOf(PriceError);
    const empty = fakeFetch({ [`${PRICE_API}/series`]: { status: 200, body: { points: [] } } });
    await expect(createMempoolPriceService(empty.fn).series?.(30)).rejects.toBeInstanceOf(PriceError);
  });

  it('is strict about the shape', () => {
    for (const bad of [null, {}, { points: {} }, { points: [[D, 1]] }, { points: [[D + 1, 1, 1]] }, { points: [[D, 1.5, 2]] }, { points: [[D, 2, 1]] }, { points: [[D, 0, 1]] }, { points: [[D, 1, 1], [D, 1, 1]] }, { points: ['x'] }]) {
      expect(parsePriceSeries(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});

describe('24-hour change', () => {
  it('rounds half away from zero, the same for a fall as for a rise', () => {
    expect(dayChangeTenthsPercent({ usdCents: 10_005, prevDayUsdCents: 10_000 })).toBe(1);
    expect(dayChangeTenthsPercent({ usdCents: 9_995, prevDayUsdCents: 10_000 })).toBe(-1);
    expect(dayChangeTenthsPercent({ usdCents: 10_004, prevDayUsdCents: 10_000 })).toBe(0);
    expect(dayChangeTenthsPercent({ usdCents: 9_996, prevDayUsdCents: 10_000 })).toBe(0);
    expect(Object.is(dayChangeTenthsPercent({ usdCents: 9_996, prevDayUsdCents: 10_000 }), -0)).toBe(false);
    expect(dayChangeTenthsPercent({ usdCents: 10_180, prevDayUsdCents: 10_000 })).toBe(18);
    expect(dayChangeTenthsPercent({ usdCents: 9_820, prevDayUsdCents: 10_000 })).toBe(-18);
  });
  it('is null without a price from 24 hours ago', () => {
    expect(dayChangeTenthsPercent({ usdCents: 10_000, prevDayUsdCents: null })).toBeNull();
    expect(dayChangeTenthsPercent({ usdCents: 10_000, prevDayUsdCents: 0 })).toBeNull();
  });
});

describe('the demo\'s prices', () => {
  const quote = (usdCents: number): PriceQuote => ({ usdCents, prevDayUsdCents: null, fetchedAt: 1, asOf: 1, stale: false, source: 'live' });
  const madeUp = createFixedPriceService(9_000_000, 8_900_000, () => 1_000_000);

  it('are the real ones, with one request for the first', async () => {
    const prices = [quote(4_700_000), quote(4_800_000)];
    let asked = 0;
    const live: PriceService = { current: () => Promise.resolve(prices[asked++] as PriceQuote), historical: () => Promise.resolve({ cents: 4_000_000, provider: 'Kraken' }) };
    const demo = createDemoPriceService(live, madeUp);
    const [first, past] = await Promise.all([demo.current(), demo.historical(1_700_000_000)]);
    expect(first.usdCents).toBe(4_700_000);
    expect(past).toEqual({ cents: 4_000_000, provider: 'Kraken' });
    expect(asked).toBe(1);
    expect((await demo.current()).usdCents).toBe(4_800_000);
    await expect(demo.chart?.('1d')).rejects.toThrow('No price chart.');
  });

  it('are all made up when the first real one can\'t be had, even if a later one could', async () => {
    let up = false;
    const live: PriceService = { current: () => (up ? Promise.resolve(quote(4_700_000)) : Promise.reject(new Error('down'))), historical: () => Promise.resolve({ cents: 4_000_000 }) };
    const demo = createDemoPriceService(live, madeUp);
    expect(await demo.current()).toMatchObject({ usdCents: 9_000_000, source: 'fixed' });
    up = true;
    expect(await demo.current()).toMatchObject({ usdCents: 9_000_000, source: 'fixed' });
    expect(await demo.historical(1_700_000_000)).toEqual({ cents: 1_000_000 });
  });

  it('a live one that fails later is a failure, not a made-up price', async () => {
    let asked = 0;
    const live: PriceService = { current: () => (asked++ === 0 ? Promise.resolve(quote(4_700_000)) : Promise.reject(new Error('down'))), historical: () => Promise.reject(new Error('down')) };
    const demo = createDemoPriceService(live, madeUp);
    await demo.current();
    await expect(demo.current()).rejects.toThrow('down');
    await expect(demo.historical(1_700_000_000)).rejects.toThrow('down');
  });
});
