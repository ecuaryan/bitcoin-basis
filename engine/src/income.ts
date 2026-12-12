/**
 * Household income as dated changes (docs/engine-spec.md, "Income"): `wagesCents` is the yearly income before any change,
 * and each `incomeChanges` entry is a new yearly amount from its date (a raise, a cut, a new job; $0 for no work).
 * Tax years add each amount up by the days it applied; "Can you keep it?" uses the amount in effect today.
 */
import { dayNumber } from './dates.ts';
import { divRoundHalfUp, type Cents } from './money.ts';
import type { LocalDate, Settings } from './types.ts';

type Income = Pick<Settings, 'wagesCents' | 'incomeChanges' | 'incomeByYear'>;

/** The yearly income in effect on `date`: the latest change on or before it, else the income before any change. */
export function yearlyIncomeOn(s: Income, date: LocalDate): Cents {
  let yearly = s.wagesCents;
  for (const c of s.incomeChanges) if (c.from <= date) yearly = c.yearlyCents;
  return yearly;
}

/** A month of the income in effect on `date`, half-up. */
export function monthlyIncomeOn(s: Income, date: LocalDate): Cents {
  return Number(divRoundHalfUp(BigInt(yearlyIncomeOn(s, date)), 12n));
}

/** The income of tax year `year`: its actual income when entered, else the estimate (`estimatedIncomeForYear`). */
export function incomeForYear(s: Income, year: number): Cents {
  return s.incomeByYear[String(year)] ?? estimatedIncomeForYear(s, year);
}

/**
 * The estimated income of tax year `year`: each yearly amount × the days of the year it was in effect ÷ the days in
 * the year, added up exactly and rounded once, half-up. With no change in the year, the amount in effect all year.
 */
export function estimatedIncomeForYear(s: Income, year: number): Cents {
  const start = dayNumber(`${String(year)}-01-01`);
  const end = dayNumber(`${String(year + 1)}-01-01`);
  let total = 0n;
  let day = start;
  let yearly = yearlyIncomeOn(s, `${String(year)}-01-01`);
  for (const c of s.incomeChanges) {
    const at = dayNumber(c.from);
    if (at <= start) continue;
    if (at >= end) break;
    total += BigInt(yearly) * BigInt(at - day);
    day = at;
    yearly = c.yearlyCents;
  }
  total += BigInt(yearly) * BigInt(end - day);
  return Number(divRoundHalfUp(total, BigInt(end - start)));
}
