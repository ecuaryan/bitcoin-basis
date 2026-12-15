import { describe, expect, it } from 'vitest';
import { chartLine, parseRangePrices, pointWhen, startWhen, type RangePrices } from './price-chart.ts';
import { createMempoolPriceService, PriceError, type PriceQuote } from './price.ts';

const HOUR = 3_600_000;
const T = Date.parse('2026-12-15T07:00:00Z');
const wire = { step: 3600, points: [[T / 1000 - 7200, 500], [T / 1000 - 3600, 450], [T / 1000, 480]], high: [T / 1000 - 5400, 600], low: [T / 1000 - 1800, 400] };
const range = parseRangePrices(wire) as RangePrices;
const quote = (over: Partial<PriceQuote> = {}): PriceQuote => ({ usdCents: 490, prevDayUsdCents: null, fetchedAt: T + 5000, asOf: T + 4000, stale: false, source: 'live', ...over });

describe('parseRangePrices', () => {
  it('reads the Worker\'s answer', () => {
    expect(range).toEqual({ stepMs: HOUR, points: [{ ms: T - 2 * HOUR, cents: 500 }, { ms: T - HOUR, cents: 450 }, { ms: T, cents: 480 }], high: { ms: T - 1.5 * HOUR, cents: 600 }, low: { ms: T - HOUR / 2, cents: 400 } });
  });

  it('is strict: any other shape, out of order, or a price outside the high and low, is null', () => {
    const bad = [null, 1, {}, { ...wire, step: 0 }, { ...wire, points: [wire.points[0]] }, { ...wire, points: [...wire.points].reverse() }, { ...wire, high: null }, { ...wire, high: [1, 470] }, { ...wire, low: [1, 460] }, { ...wire, points: [[1, 450.5], [2, 450]] }, { ...wire, points: [[1, 450, 1], [2, 450]] }];
    for (const b of bad) expect(parseRangePrices(b), JSON.stringify(b)).toBeNull();
  });

  it('the service asks this app\'s own Worker, and refuses an unreadable answer', async () => {
    const urls: string[] = [];
    let body: unknown = wire;
    const service = createMempoolPriceService((url) => {
      urls.push(url);
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
    });
    expect(await service.chart?.('ytd')).toEqual(range);
    expect(urls).toEqual(['/api/price/chart?range=ytd']);
    body = {};
    await expect(service.chart?.('1d')).rejects.toBeInstanceOf(PriceError);
  });
});

describe('chartLine', () => {
  it('goes through the high and the low, and ends at the live price', () => {
    const line = chartLine(range, quote());
    expect(line.points.map((p) => p.cents)).toEqual([500, 600, 450, 400, 490]);
    expect([line.highIndex, line.lowIndex]).toEqual([1, 3]);
    expect(line.points.at(-1)?.ms).toBe(T + 4000);
  });

  it('a live price fetched a moment before the chart is still now; an older, typed or demo one is not', () => {
    expect(chartLine(range, quote({ asOf: T - 60_000 })).points.at(-1)).toEqual({ ms: T, cents: 490 });
    for (const q of [null, quote({ asOf: T - HOUR }), quote({ source: 'manual' }), quote({ source: 'fixed' })]) expect(chartLine(range, q).points.at(-1)).toEqual({ ms: T, cents: 480 });
  });

  it('a live price past the low is the new low', () => {
    const line = chartLine(range, quote({ usdCents: 390 }));
    expect(line.lowIndex).toBe(line.points.length - 1);
  });
});

describe('when', () => {
  it('a time where points are hours or less, the last point now', () => {
    const line = chartLine(range, quote());
    expect(pointWhen(line, 4)).toBe('Now');
    // The person's own clock; the high, half way through an hour, is named by the hour.
    expect(pointWhen(line, 1)).toBe(new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(T - 2 * HOUR));
    expect(pointWhen(line, 1)).toMatch(/^Dec 1[45], \d{1,2}:00.[AP]M$/);
  });

  it('a day where points are days: the one just over', () => {
    const day = (iso: string, cents: number) => ({ ms: Date.parse(iso), cents });
    const line = chartLine({ stepMs: 24 * HOUR, points: [day('2026-01-01T00:00:00Z', 5), day('2026-01-02T00:00:00Z', 6), day('2026-01-03T00:00:00Z', 5), day('2026-01-03T09:00:00Z', 5)], high: day('2026-01-02T12:00:00Z', 9), low: day('2026-01-01T12:00:00Z', 2) }, null);
    expect(line.points.map((_, i) => pointWhen(line, i))).toEqual(['Jan 1, 2026', 'Jan 1, 2026', 'Jan 1, 2026', 'Jan 2, 2026', 'Jan 2, 2026', 'Now']);
    expect(startWhen(line)).toBe('Jan 1, 2026');
  });
});
