/**
 * "Can you keep it?" (docs/loans-spec.md): whether the household's income and savings can carry its loans without
 * selling Bitcoin, and what the end of a loan's interest-only period asks for. Read-only over ledger state; never part
 * of tax math. Every figure here is an ESTIMATE built on the household's own numbers and today's rate.
 */
import { sum } from './book.ts';
import { dayNumber, yearOf } from './dates.ts';
import { aprOn, loanSummary, monthlyInterest, type LoanSummary } from './loans.ts';
import { monthlyIncomeOn } from './income.ts';
import { divRoundHalfUp, SATS_PER_BTC, type Cents } from './money.ts';
import type { IncomeSteadiness, LedgerState, LocalDate, Loan, LoanId, Situation } from './types.ts';

/** Debt payments at or under this share of income (36%, in 1/10000ths) is the usual guideline. */
export const DEBT_GUIDELINE_BP = 3_600;
/** Months of bills savings should cover for each kind of income. */
export const CUSHION_MONTHS: Readonly<Record<IncomeSteadiness, number>> = { shaky: 9, okay: 6, steady: 3 };
/** A balloon is assumed refinanced over this many years. */
export const REFINANCE_YEARS = 20;
/** "At your pace" is the principal paid over this many months, a month on average. */
export const PACE_MONTHS = 6;

const MILLION = 1_000_000n;

/** `date` moved by `months` (negative: back); a day past the new month's end becomes its last day. */
export function addMonths(date: LocalDate, months: number): LocalDate {
  const total = yearOf(date) * 12 + Number(date.slice(5, 7)) - 1 + months;
  const y = Math.floor(total / 12);
  const m = total - y * 12 + 1;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const d = Math.min(Number(date.slice(8, 10)), last);
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** Whole months from `from` to `to` (the most k with `addMonths(from, k) <= to`); 0 if `to` is not after `from`. */
export function wholeMonthsBetween(from: LocalDate, to: LocalDate): number {
  if (to <= from) return 0;
  const k = (yearOf(to) - yearOf(from)) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7));
  return addMonths(from, k) <= to ? k : k - 1;
}

/** Days in the lender's year as a bigint, for the monthly rate (APR × 365 ÷ that ÷ 12, as `monthlyInterest`). */
const yearDays = (dayCount: Loan['dayCount']): bigint => (dayCount === 'actual/360' ? 360n : 365n);

/**
 * ESTIMATE: the equal monthly payment that pays `principalCents` off over `months` at an APR, at the same monthly rate
 * `monthlyInterest` uses (APR × 365 ÷ the lender's year ÷ 12): P·r·(1+r)^n ÷ ((1+r)^n − 1), worked in whole numbers and
 * rounded once, half-up. 0 with nothing owed; the whole balance with no months left.
 */
export function amortizedPayment(principalCents: Cents, aprMillionths: number, dayCount: Loan['dayCount'], months: number): Cents {
  if (principalCents <= 0) return 0;
  if (months <= 0) return principalCents;
  const p = BigInt(principalCents);
  const n = BigInt(months);
  if (aprMillionths === 0) return Number(divRoundHalfUp(p, n));
  // r = a ÷ d exactly.
  const a = BigInt(aprMillionths) * 365n;
  const d = MILLION * yearDays(dayCount) * 12n;
  const grown = (d + a) ** n;
  return Number(divRoundHalfUp(p * a * grown, d * (grown - d ** n)));
}

/** Principal owed at the end of `date` from the records (never below 0). */
function principalOn(loan: Loan, date: LocalDate): Cents {
  const net = sum(loan.draws.filter((x) => x.date <= date).map((x) => x.cents)) - sum(loan.payments.filter((p) => p.date <= date).map((p) => p.principalCents));
  return Math.max(0, net);
}

/** The day the whole balance is due: the end of interest-only for a balloon, else the end of the repayment years. */
export function dueDateOf(loan: Loan): LocalDate | null {
  if (loan.interestOnlyUntil === null) return null;
  return loan.repayYears === null ? loan.interestOnlyUntil : addMonths(loan.interestOnlyUntil, loan.repayYears * 12);
}

/**
 * ESTIMATE: the monthly payment the loan requires on `today` with `extraCents` more owed: a month's interest during the
 * interest-only period (or when no end is given, or once the balance is past due); in a repayment period, the equal
 * payment that pays what is owed off over the months left. A closed loan requires nothing. Voluntary principal is not
 * counted.
 */
export function requiredPayment(loan: Loan, today: LocalDate, extraCents = 0): Cents {
  if (loan.closed) return 0;
  const owed = principalOn(loan, today) + extraCents;
  const apr = aprOn(loan, today);
  if (loan.interestOnlyUntil === null || today <= loan.interestOnlyUntil || loan.repayYears === null) return monthlyInterest(owed, apr, loan.dayCount);
  const left = loan.repayYears * 12 - wholeMonthsBetween(loan.interestOnlyUntil, today);
  // Past the end of the repayment years, what is left is past due: no monthly payment pays it, so only interest is counted.
  return left <= 0 ? monthlyInterest(owed, apr, loan.dayCount) : amortizedPayment(owed, apr, loan.dayCount, left);
}

/**
 * How fast the balance came down over the last `PACE_MONTHS` months through `today`: principal owed then − owed now
 * (draws in between count against it), a month on average, rounded down, never below 0.
 */
export function paceOf(loan: Loan, today: LocalDate): Cents {
  const since = addMonths(today, -PACE_MONTHS);
  return Math.max(0, Math.floor((principalOn(loan, since) - principalOn(loan, today)) / PACE_MONTHS));
}

/** Debt payments as a share of income in 1/10000ths, rounded up so it never understates; null with no income. */
function shareOfIncomeBp(debtCents: Cents, incomeCents: Cents): number | null {
  return incomeCents <= 0 ? null : Number((BigInt(debtCents) * 10_000n + BigInt(incomeCents) - 1n) / BigInt(incomeCents));
}

/** Months of must-pays savings cover, in tenths, rounded down so it never overstates; null with nothing to pay. */
function cushionTenthsOf(savingsCents: Cents, mustPayCents: Cents): number | null {
  return mustPayCents <= 0 ? null : Number((BigInt(savingsCents) * 10n) / BigInt(mustPayCents));
}

/** One open loan's required payment a month. */
export interface LoanPayment {
  loanId: LoanId;
  name: string;
  cents: Cents;
}

/** The household-wide rows: debt payments of income and months of must-pays savings cover. */
export interface Household {
  situation: Situation;
  /** Income a month before tax, as in effect today (Settings). */
  incomeCents: Cents;
  /** Each open loan's required payment now (with `draw`, that loan's after the draw). */
  loanPayments: readonly LoanPayment[];
  /** Other debt payments + every open loan's required payment. */
  debtPaymentsCents: Cents;
  /** Null with no income. */
  debtToIncomeBp: number | null;
  /** Debt payments + everything else. */
  mustPayCents: Cents;
  /** Savings ÷ `mustPayCents`. Null with nothing to pay. */
  cushionTenths: number | null;
  cushionTargetMonths: number;
}

/**
 * The household rows on `today` (null until income, debts, everything else and savings are saved). The loans tracked
 * here are not typed in: their required payments are added, so the rows follow the payments (and a payment that rises
 * when interest-only ends). With `draw`, as if that loan owed `cents` more.
 */
export function household(state: LedgerState, today: LocalDate, draw?: { loanId: LoanId; cents: Cents }): Household | null {
  const situation = state.settings.situation;
  if (situation === null) return null;
  const loanPayments = state.loans
    .filter((l) => !l.closed)
    .map((l) => ({ loanId: l.id, name: l.name, cents: requiredPayment(l, today, draw !== undefined && draw.loanId === l.id ? draw.cents : 0) }));
  const debtPaymentsCents = situation.otherDebtCents + sum(loanPayments.map((p) => p.cents));
  const mustPayCents = debtPaymentsCents + situation.livingCents;
  const incomeCents = monthlyIncomeOn(state.settings, today);
  return {
    situation,
    incomeCents,
    loanPayments,
    debtPaymentsCents,
    debtToIncomeBp: shareOfIncomeBp(debtPaymentsCents, incomeCents),
    mustPayCents,
    cushionTenths: cushionTenthsOf(situation.savingsCents, mustPayCents),
    cushionTargetMonths: CUSHION_MONTHS[state.settings.incomeSteadiness],
  };
}

/** What the end of the interest-only period asks for. */
export interface InterestOnlyEnd {
  date: LocalDate;
  /** Null: all of it is due then (a balloon). */
  repayYears: number | null;
  /** The date is before today. */
  passed: boolean;
  /** Whole months from today to the date (0 once passed); `daysAway` for the last month. */
  monthsAway: number;
  daysAway: number;
  /** When the whole balance is due (`date` for a balloon, else the end of the repayment years). */
  dueDate: LocalDate;
  /** That day has passed with something still owed. */
  overdue: boolean;
  /** How fast the balance came down a month over the last `PACE_MONTHS` months (0: not at all). */
  paceCents: Cents;
  /** ESTIMATE: principal owed on the date if that pace went on. Only a note: the figures below assume no paydown. */
  owedThenCents: Cents;
  /**
   * ESTIMATE: the break-even price on the date: today's break-even cost plus the purchases' interest from tomorrow
   * through the date at today's rate on their part of today's balance (no paydown assumed, so it is never understated),
   * per BTC held, half-up. Null with nothing held, or when coins that already left cover it all.
   */
  breakEvenThenCents: Cents | null;
  /** Coins are held and the price is already at or above `breakEvenThenCents` (or nothing is left to cover). */
  aboveAlready: boolean;
  /**
   * How far above today's price `breakEvenThenCents` is, in tenths of a percent, rounded up. Null with no price, no
   * break-even, the date passed or the price already above.
   */
  riseNeededTenths: number | null;
  /**
   * The same as a rise a year, compounded, in tenths of a percent, rounded up; only with a year or more to go (a yearly
   * rate over a few weeks means nothing).
   */
  growthPerYearTenths: number | null;
  /**
   * ESTIMATE, on today's balance at today's rate: a refinance over `REFINANCE_YEARS` (a balloon, or a balance past due),
   * else the payment over `repayYears` (once that period has begun, the one required now).
   */
  paymentThenCents: Cents;
  refinance: boolean;
  paymentYears: number;
  /** Debt payments of income with that payment in place of this loan's payment now (null without income or bills saved). */
  debtToIncomeThenBp: number | null;
}

/** What the break-even ahead is built from: today's break-even cost, and the purchases' part of today's balance and rate. */
interface Ahead {
  heldSats: number;
  costCents: Cents;
  purchasesOwedCents: Cents;
  apr: number;
  dayCount: Loan['dayCount'];
}

function aheadOf(loan: Loan, s: LoanSummary, today: LocalDate): Ahead {
  // The purchases' part of the balance: repayments go to money drawn for other things first (as the interest split does).
  const owedNow = s.principalOwedCents;
  const otherOwed = Math.min(owedNow, Math.max(0, s.otherDrawsCents - s.principalRepaidCents));
  return {
    heldSats: s.heldSats,
    costCents: s.purchasesCostCents + s.interestOnPurchasesCents + s.unpaidInterestOnPurchasesCents - s.proceedsCents - s.recoveredCents,
    purchasesOwedCents: owedNow - otherOwed,
    apr: aprOn(loan, today),
    dayCount: loan.dayCount,
  };
}

/**
 * ESTIMATE: the break-even price `days` from today: today's break-even cost plus the purchases' interest from tomorrow
 * for that many days at today's rate on their part of today's balance (no paydown assumed, so it is never understated),
 * per BTC held, half-up. Null with nothing held, or when coins that already left cover it all.
 */
function breakEvenIn(a: Ahead, days: number): Cents | null {
  const futureInterest = Number(divRoundHalfUp(BigInt(a.purchasesOwedCents) * BigInt(a.apr) * BigInt(days), MILLION * yearDays(a.dayCount)));
  const cost = a.costCents + futureInterest;
  return a.heldSats === 0 || cost <= 0 ? null : Number(divRoundHalfUp(BigInt(cost) * BigInt(SATS_PER_BTC), BigInt(a.heldSats)));
}

const NO_RISE = { riseNeededTenths: null, growthPerYearTenths: null } as const;

/**
 * How far above `priceCents` a break-even `days` away is, in tenths of a percent rounded up, and the same as a yearly
 * rise, compounded, with a year or more to go. Both null with no price or no break-even, or the price already at or above.
 */
function riseTo(breakEvenCents: Cents | null, priceCents: Cents | null, days: number): { riseNeededTenths: number | null; growthPerYearTenths: number | null } {
  if (breakEvenCents === null || priceCents === null || priceCents <= 0 || priceCents >= breakEvenCents) return NO_RISE;
  const ratio = breakEvenCents / priceCents;
  return {
    riseNeededTenths: Math.ceil((ratio - 1) * 1000 - 1e-9),
    growthPerYearTenths: days < 365 ? null : Math.ceil((ratio ** (365 / days) - 1) * 1000 - 1e-9),
  };
}

/** What owning a loan's coins looks like at the end of its interest-only period, as of `today` at `priceCents`. */
export function interestOnlyEnd(state: LedgerState, loanId: LoanId, priceCents: Cents | null, today: LocalDate): InterestOnlyEnd | null {
  const loan = state.loans.find((l) => l.id === loanId);
  const s = loanSummary(state, loanId, priceCents, today);
  if (loan === undefined || s === null || loan.closed || loan.interestOnlyUntil === null) return null;
  const date = loan.interestOnlyUntil;
  const passed = date < today;
  const monthsAway = wholeMonthsBetween(today, date);
  const apr = aprOn(loan, today);
  const pace = paceOf(loan, today);
  const owedNow = s.principalOwedCents;
  const owedThen = Math.max(0, owedNow - pace * monthsAway);
  const dueDate = dueDateOf(loan) as LocalDate;
  const overdue = dueDate < today && owedNow > 0;
  const days = passed ? 0 : dayNumber(date) - dayNumber(today);
  const ahead = aheadOf(loan, s, today);
  const breakEvenThenCents = breakEvenIn(ahead, days);
  // Held coins with nothing left to cover (what already left covers it all) are above break-even at any price.
  const aboveAlready = s.heldSats > 0 && (breakEvenThenCents === null || (priceCents !== null && priceCents >= breakEvenThenCents));
  const { riseNeededTenths, growthPerYearTenths } = passed ? NO_RISE : riseTo(breakEvenThenCents, priceCents, days);
  const refinance = loan.repayYears === null || overdue;
  const paymentYears = refinance ? REFINANCE_YEARS : (loan.repayYears as number);
  const paymentThenCents = passed && !refinance ? requiredPayment(loan, today) : amortizedPayment(owedNow, apr, loan.dayCount, paymentYears * 12);
  const h = household(state, today);
  const debtToIncomeThenBp = h === null ? null : shareOfIncomeBp(h.debtPaymentsCents - requiredPayment(loan, today) + paymentThenCents, h.incomeCents);
  return {
    date,
    repayYears: loan.repayYears,
    passed,
    monthsAway,
    daysAway: passed ? 0 : dayNumber(date) - dayNumber(addMonths(today, monthsAway)),
    dueDate,
    overdue,
    paceCents: pace,
    owedThenCents: owedThen,
    breakEvenThenCents,
    aboveAlready,
    riseNeededTenths,
    growthPerYearTenths,
    paymentThenCents,
    refinance,
    paymentYears,
    debtToIncomeThenBp,
  };
}


/** One day on the break-even line: the price the coins need that day to cover their cost and interest. */
export interface BreakEvenPoint {
  date: LocalDate;
  /** ESTIMATE, as `InterestOnlyEnd.breakEvenThenCents` with that day as the end. */
  cents: Cents;
  /** How far above today's price, in tenths of a percent, rounded up; null at or below it, or with no price. */
  riseNeededTenths: number | null;
  /** The same as a rise a year, compounded; only for a day a year or more away. */
  growthPerYearTenths: number | null;
}

/**
 * ESTIMATE: the break-even price from today to the end of the interest-only period, at today's rate and today's balance
 * (no paydown): today, the same day each month after, and the end itself, so the last point is the card's
 * `breakEvenThenCents`. Null when there is no such end ahead, or no break-even (nothing held, or covered already).
 */
export function breakEvenPath(state: LedgerState, loanId: LoanId, priceCents: Cents | null, today: LocalDate): BreakEvenPoint[] | null {
  const loan = state.loans.find((l) => l.id === loanId);
  const s = loanSummary(state, loanId, priceCents, today);
  if (loan === undefined || s === null || loan.closed || loan.interestOnlyUntil === null || loan.interestOnlyUntil <= today) return null;
  const end = loan.interestOnlyUntil;
  const ahead = aheadOf(loan, s, today);
  const dates: LocalDate[] = [];
  for (let k = 0, d = today; d < end; k += 1, d = addMonths(today, k)) dates.push(d);
  dates.push(end);
  const points: BreakEvenPoint[] = [];
  for (const date of dates) {
    const days = dayNumber(date) - dayNumber(today);
    const cents = breakEvenIn(ahead, days);
    if (cents === null) return null;
    points.push({ date, cents, ...riseTo(cents, priceCents, days) });
  }
  return points;
}
