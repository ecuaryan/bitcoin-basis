/**
 * Holdings' "change over" line: how much your Bitcoin's worth went up or down over a period (worth now − worth at the
 * start; buys and sales are not taken out). Pure; the screen part is `screens/PeriodChange.tsx`, the worth at the start
 * is the engine's `worthAsOf`.
 */

export type Period = '24H' | '1W' | '1M' | '1Y' | '5Y';

export const PERIODS: readonly { value: Period; label: string; words: string }[] = [
  { value: '24H', label: '24H', words: 'past 24 hours' },
  { value: '1W', label: '1W', words: 'past week' },
  { value: '1M', label: '1M', words: 'past month' },
  { value: '1Y', label: '1Y', words: 'past year' },
  { value: '5Y', label: '5Y', words: 'past 5 years' },
];

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const MONTHS_BACK: Record<Exclude<Period, '24H' | '1W'>, number> = { '1M': 1, '1Y': 12, '5Y': 60 };

/** `ms` minus whole calendar months (UTC), kept in the shorter month: Mar 31 − 1 month is Feb 28 (29). */
export function monthsBefore(ms: number, months: number): number {
  const d = new Date(ms);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d.getTime();
}

/**
 * When a period starts. 24H: exactly 24 hours before `nowMs` (the quote's fetch time), the moment the header's 24-hour
 * change is measured from. The others go back 7 days or whole calendar months, floored to the hour (the price history
 * is hourly, and a whole hour says nothing about when the app was opened).
 */
export function periodStartMs(period: Period, nowMs: number): number {
  if (period === '24H') return nowMs - DAY_MS;
  const back = period === '1W' ? nowMs - 7 * DAY_MS : monthsBefore(nowMs, MONTHS_BACK[period]);
  return Math.floor(back / HOUR_MS) * HOUR_MS;
}

/** How far back `keptStart` looks: a day is a small part of every period that uses it but 1W, and it stands only for a moment. */
const KEPT_HOURS = 24;

/**
 * The start to use while the price at `startSec` is being fetched: the latest hour in the day before it whose price is
 * at hand. Every hour the start moves on an hour, and the figure should stay put until the new one is in, not go blank.
 */
export function keptStart(startSec: number, priceAt: (sec: number) => number | null): { sec: number; cents: number } | null {
  for (let h = 1; h <= KEPT_HOURS; h++) {
    const sec = startSec - h * (HOUR_MS / 1000);
    const cents = priceAt(sec);
    if (cents !== null) return { sec, cents };
  }
  return null;
}

/** Cents as a whole-dollar figure shows them (the hero's cut): toward zero, but under $1 keeps its cents. */
export function shownWhole(cents: number): number {
  return Math.abs(cents) < 100 ? cents : Math.trunc(cents / 100) * 100;
}

export interface PercentText {
  /** The magnitude without `%`: tenths under 10% (`1.8`), whole from there (`25`, `1,250`). */
  text: string;
  /** −1, 0 or 1, by the rounded figure. */
  sign: -1 | 0 | 1;
}

/** `numerator ÷ denominator` as a percent, half away from zero, integer math. Null when the denominator is not positive. */
export function percentOf(numerator: number, denominator: number): PercentText | null {
  if (denominator <= 0) return null;
  const n = BigInt(Math.abs(numerator));
  const d = BigInt(denominator);
  const tenths = (n * 2000n + d) / (2n * d);
  const text = tenths < 100n ? `${tenths / 10n}.${tenths % 10n}` : Number((n * 200n + d) / (2n * d)).toLocaleString('en-US');
  return { text, sign: tenths === 0n ? 0 : numerator < 0 ? -1 : 1 };
}

export interface PeriodChange {
  /** Shown worth now − shown worth at the start, so it agrees with the hero's big number. */
  changeCents: number;
  /** Of the worth at the start; null when nothing was held then. */
  percent: PercentText | null;
}

/** The change shown: both worths cut as the hero cuts its number, then subtracted; the percent is of the same figures. */
export function periodChange(worthNowCents: number, worthStartCents: number): PeriodChange {
  const now = shownWhole(worthNowCents);
  const start = shownWhole(worthStartCents);
  return { changeCents: now - start, percent: percentOf(now - start, start) };
}
