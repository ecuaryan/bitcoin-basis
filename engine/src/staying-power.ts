/**
 * "Can you keep it?" (docs/loans-spec.md): whether the household's income and savings can carry its loans without
 * selling Bitcoin, and what the end of a loan's interest-only period asks for. Read-only over ledger state; never part
 * of tax math. Every figure here is an ESTIMATE built on the household's own numbers and today's rate.
 */
import { sum } from './book.ts';
import { dayNumber, yearOf } from './dates.ts';
import { aprOn, loanSummary, monthlyInterest } from './loans.ts';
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

/**
 * ESTIMATE: the monthly payment the loan requires on `today` with `extraCents` more owed: a month's interest during the
 * interest-only period (or when no end is given, or a balloon is past due); in a repayment period, the equal payment
 * that pays what is owed off over the months left. A closed loan requires nothing. Voluntary principal is not counted.
 */
export function requiredPayment(loan: Loan, today: LocalDate, extraCents = 0): Cents {
  if (loan.closed) return 0;
  const owed = principalOn(loan, today) + extraCents;
  const apr = aprOn(loan, today);
  if (loan.interestOnlyUntil === null || today <= loan.interestOnlyUntil || loan.repayYears === null) return monthlyInterest(owed, apr, loan.dayCount);
  const left = loan.repayYears * 12 - wholeMonthsBetween(loan.interestOnlyUntil, today);
  return amortizedPayment(owed, apr, loan.dayCount, left);
}

/** Principal paid over the last `PACE_MONTHS` months through `today`, a month on average, rounded down. */
export function paceOf(loan: Loan, today: LocalDate): Cents {
  const since = addMonths(today, -PACE_MONTHS);
  const paid = sum(loan.payments.filter((p) => p.date > since && p.date <= today).map((p) => p.principalCents));
  return Math.floor(paid / PACE_MONTHS);
}

/** Debt payments as a share of income in 1/10000ths, rounded up so it never understates; null with no income. */
function shareOfIncomeBp(debtCents: Cents, incomeCents: Cents): number | null {
  return incomeCents <= 0 ? null : Number((BigInt(debtCents) * 10_000n + BigInt(incomeCents) - 1n) / BigInt(incomeCents));
}

/** Months of bills savings cover, in tenths, rounded down so it never overstates; null with no bills. */
function cushionTenthsOf(savingsCents: Cents, billsCents: Cents): number | null {
  return billsCents <= 0 ? null : Number((BigInt(savingsCents) * 10n) / BigInt(billsCents));
}

/** The household-wide rows: debt payments of income and months of bills savings cover. */
export interface Household {
  situation: Situation;
  /** Other debt payments + every open loan's required payment. */
  debtPaymentsCents: Cents;
  /** Null with no income. */
  debtToIncomeBp: number | null;
  /** Null with no bills. */
  cushionTenths: number | null;
  cushionTargetMonths: number;
}

/**
 * The household rows on `today` (null until income, bills and savings are saved). With `draw`, as if that loan owed
 * `cents` more: its required payment rises, and so do the bills (by the same amount).
 */
export function household(state: LedgerState, today: LocalDate, draw?: { loanId: LoanId; cents: Cents }): Household | null {
  const situation = state.settings.situation;
  if (situation === null) return null;
  const loans = state.loans.filter((l) => !l.closed);
  const required = sum(loans.map((l) => requiredPayment(l, today)));
  const drawn = draw === undefined ? undefined : loans.find((l) => l.id === draw.loanId);
  const extra = drawn === undefined || draw === undefined ? 0 : requiredPayment(drawn, today, draw.cents) - requiredPayment(drawn, today);
  const debtPaymentsCents = situation.otherDebtCents + required + extra;
  return {
    situation,
    debtPaymentsCents,
    debtToIncomeBp: shareOfIncomeBp(debtPaymentsCents, situation.incomeCents),
    cushionTenths: cushionTenthsOf(situation.savingsCents, situation.billsCents + extra),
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
  /** Principal paid a month on average over the last `PACE_MONTHS` months (0: none). */
  paceCents: Cents;
  /** ESTIMATE: principal owed on the date if paid down at that pace (what is owed now with no pace). */
  owedThenCents: Cents;
  /**
   * ESTIMATE: the break-even price on the date: today's break-even cost plus the purchases' interest from tomorrow
   * through the date at today's rate (on their share of the balance as it is paid down), per BTC held, half-up. Null
   * with nothing held, or when coins that already left cover it all.
   */
  breakEvenThenCents: Cents | null;
  /** Coins are held and the price is already at or above `breakEvenThenCents` (or nothing is left to cover). */
  aboveAlready: boolean;
  /**
   * How much a year the price would have to rise, compounded, to reach `breakEvenThenCents` by the date, in tenths of a
   * percent, rounded up. Null with no price, no break-even, the date passed or the price already above.
   */
  growthPerYearTenths: number | null;
  /** ESTIMATE: the monthly payment after the date: over `repayYears`, or a refinance over `REFINANCE_YEARS`, at today's rate. */
  paymentThenCents: Cents;
  paymentYears: number;
  /** Debt payments of income with that payment in place of this loan's payment now (null without income or bills saved). */
  debtToIncomeThenBp: number | null;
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
  // The purchases' part of the balance: repayments go to money drawn for other things first (as the interest split does).
  const otherOwed = Math.min(owedNow, Math.max(0, s.otherDrawsCents - s.principalRepaidCents));
  const purchasesOwed = owedNow - otherOwed;
  let weight = 0n;
  for (let k = 0; !passed; k++) {
    const from = addMonths(today, k);
    if (from >= date) break;
    const to = addMonths(today, k + 1) < date ? addMonths(today, k + 1) : date;
    const onPurchases = Math.min(purchasesOwed, Math.max(0, owedNow - pace * k));
    if (onPurchases === 0) break;
    weight += BigInt(onPurchases) * BigInt(apr) * BigInt(dayNumber(to) - dayNumber(from));
  }
  const futureInterest = Number(divRoundHalfUp(weight, MILLION * yearDays(loan.dayCount)));
  const cost = s.purchasesCostCents + s.interestOnPurchasesCents + s.unpaidInterestOnPurchasesCents - s.proceedsCents - s.recoveredCents + futureInterest;
  const breakEvenThenCents = s.heldSats === 0 || cost <= 0 ? null : Number(divRoundHalfUp(BigInt(cost) * BigInt(SATS_PER_BTC), BigInt(s.heldSats)));
  // Held coins with nothing left to cover (what already left covers it all) are above break-even at any price.
  const aboveAlready = s.heldSats > 0 && (breakEvenThenCents === null || (priceCents !== null && priceCents >= breakEvenThenCents));
  const years = (dayNumber(date) - dayNumber(today)) / 365;
  const growthPerYearTenths =
    passed || aboveAlready || breakEvenThenCents === null || priceCents === null || priceCents <= 0
      ? null
      : Math.ceil(((breakEvenThenCents / priceCents) ** (1 / years) - 1) * 1000 - 1e-9);
  const paymentYears = loan.repayYears ?? REFINANCE_YEARS;
  // Once a repayment period has begun, its payment is the one owed now.
  const paymentThenCents = passed && loan.repayYears !== null ? requiredPayment(loan, today) : amortizedPayment(owedThen, apr, loan.dayCount, paymentYears * 12);
  const h = household(state, today);
  const debtToIncomeThenBp = h === null ? null : shareOfIncomeBp(h.debtPaymentsCents - requiredPayment(loan, today) + paymentThenCents, h.situation.incomeCents);
  return {
    date,
    repayYears: loan.repayYears,
    passed,
    monthsAway,
    daysAway: passed ? 0 : dayNumber(date) - dayNumber(addMonths(today, monthsAway)),
    paceCents: pace,
    owedThenCents: owedThen,
    breakEvenThenCents,
    aboveAlready,
    growthPerYearTenths,
    paymentThenCents,
    paymentYears,
    debtToIncomeThenBp,
  };
}

