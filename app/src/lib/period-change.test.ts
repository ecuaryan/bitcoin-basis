import { describe, expect, it } from 'vitest';
import { monthsBefore, percentOf, periodChange, periodStartMs, shownWhole, keptStart } from './period-change.ts';

const ms = (iso: string): number => Date.parse(iso);

describe('when each period starts', () => {
  const now = ms('2026-11-20T16:42:31.250Z');

  it('24H is exactly 24 hours back (the header measures its 24-hour change from there)', () => {
    expect(new Date(periodStartMs('24H', now)).toISOString()).toBe('2026-11-19T16:42:31.250Z');
  });

  it('the others go back 7 days or calendar months, floored to the hour', () => {
    expect(new Date(periodStartMs('1W', now)).toISOString()).toBe('2026-11-13T16:00:00.000Z');
    expect(new Date(periodStartMs('1M', now)).toISOString()).toBe('2026-10-20T16:00:00.000Z');
    expect(new Date(periodStartMs('1Y', now)).toISOString()).toBe('2025-11-20T16:00:00.000Z');
    expect(new Date(periodStartMs('5Y', now)).toISOString()).toBe('2021-11-20T16:00:00.000Z');
  });

  it('a month back from the 31st stays in the shorter month', () => {
    expect(new Date(monthsBefore(ms('2026-03-31T10:00:00Z'), 1)).toISOString()).toBe('2026-02-28T10:00:00.000Z');
    expect(new Date(monthsBefore(ms('2028-02-29T10:00:00Z'), 12)).toISOString()).toBe('2027-02-28T10:00:00.000Z');
    expect(new Date(monthsBefore(ms('2026-01-15T00:00:00Z'), 1)).toISOString()).toBe('2025-12-15T00:00:00.000Z');
  });
});

describe('the figures shown', () => {
  it('cuts each worth as the hero does (toward zero; under $1 keeps its cents)', () => {
    expect(shownWhole(19_910_699)).toBe(19_910_600);
    expect(shownWhole(40)).toBe(40);
    expect(shownWhole(0)).toBe(0);
  });

  it('change = shown worth now − shown worth then, percent of worth then', () => {
    // $199,106.99 now, $195,584.10 then: $199,106 − $195,584 = $3,522, 1.8%.
    expect(periodChange(19_910_699, 19_558_410)).toEqual({ changeCents: 352_200, percent: { text: '1.8', sign: 1 } });
    // A fall: $5,224 off $200,330 is 2.6%.
    expect(periodChange(19_510_600, 20_033_000)).toEqual({ changeCents: -522_400, percent: { text: '2.6', sign: -1 } });
  });

  it('nothing held at the start: the change is all of it, with no percent', () => {
    expect(periodChange(5_000_000, 0)).toEqual({ changeCents: 5_000_000, percent: null });
  });

  it('percent: tenths under 10%, whole from there, half away from zero', () => {
    expect(percentOf(25, 1000)).toEqual({ text: '2.5', sign: 1 });
    expect(percentOf(-995, 10_000)).toEqual({ text: '10', sign: -1 });
    expect(percentOf(7_290, 1000)).toEqual({ text: '729', sign: 1 });
    expect(percentOf(125, 10)).toEqual({ text: '1,250', sign: 1 });
    expect(percentOf(4, 10_000)).toEqual({ text: '0.0', sign: 0 });
    expect(percentOf(0, 100)).toEqual({ text: '0.0', sign: 0 });
    expect(percentOf(5, 0)).toBeNull();
  });
});

describe('keptStart', () => {
  const START = 1_797_350_400;
  const from = (prices: Record<number, number>) => (sec: number) => prices[sec] ?? null;
  it('is the latest hour before the start whose price is at hand, a day back at most', () => {
    expect(keptStart(START, from({ [START - 3600]: 1, [START - 7200]: 2 }))).toEqual({ sec: START - 3600, cents: 1 });
    expect(keptStart(START, from({ [START - 24 * 3600]: 3 }))).toEqual({ sec: START - 24 * 3600, cents: 3 });
    expect(keptStart(START, from({ [START - 25 * 3600]: 4, [START + 3600]: 5 }))).toBeNull();
  });
});
