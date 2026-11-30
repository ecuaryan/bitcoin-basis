/** Buy planner: what a purchase at today's price would get, and how it would move your average cost and a loan's numbers. */
import { MAX_ENTRY_CENTS, mulDivOrNull, mulDivRoundHalfUp, SATS_PER_BTC, type Cents, type Sats } from '../money.ts';
import type { LoanSummary } from '../loans.ts';
import { averageCostPerBtc } from '../reports.ts';
import { err, ok } from '../result.ts';
import type { Result } from '../types.ts';

/** The parts of a loan's summary the plan moves. */
export type BuyLoan = Pick<
  LoanSummary,
  'purchasesCostCents' | 'interestOnPurchasesCents' | 'unpaidInterestOnPurchasesCents' | 'proceedsCents' | 'recoveredCents' | 'heldSats' | 'breakEvenPriceCents' | 'principalOwedCents' | 'aprMillionths' | 'availableCreditCents'
>;

export interface BuyRequest {
  readonly spendCents: Cents;
  /** Cents per BTC. */
  readonly priceCents: Cents;
  /** All your Bitcoin now (e.g. `allBitcoin(...).total`). */
  readonly holdings: { readonly sats: Sats; readonly costCents: Cents; readonly unknownCostSats: Sats };
  /** The loan that would pay (its `loanSummary`), or null for cash. */
  readonly loan: BuyLoan | null;
}

export interface Change<T> {
  readonly before: T;
  readonly after: T;
}

export interface BuyPlan {
  /** spend ÷ price, rounded down to whole sats (never more than the money buys). */
  readonly sats: Sats;
  readonly totalSats: Change<Sats>;
  /** Cents per BTC; null when some coins have no recorded cost (no average to move). */
  readonly averageCost: Change<Cents | null> | null;
  readonly loan: {
    /** The price at which the loan's whole result is zero (see `LoanSummary.breakEvenPriceCents`). */
    readonly breakEven: Change<Cents | null>;
    /** ESTIMATE: a month's interest on the principal owed at today's rate (APR ÷ 12), half-up. */
    readonly interestPerMonth: Change<Cents>;
    /** Null without a credit limit. Negative after: over the limit. */
    readonly available: Change<Cents> | null;
  } | null;
}

export type BuyError = { code: 'invalid-input'; message: string };

const monthly = (owedCents: Cents, aprMillionths: number): Cents => mulDivRoundHalfUp(owedCents, aprMillionths, 12_000_000);
const perBtc = (cents: Cents, sats: Sats): Cents | null => (cents > 0 ? mulDivOrNull(cents, SATS_PER_BTC, sats) : null);

export function planBuy(r: BuyRequest): Result<BuyPlan, BuyError> {
  if (!Number.isSafeInteger(r.spendCents) || r.spendCents <= 0 || r.spendCents > MAX_ENTRY_CENTS) return err({ code: 'invalid-input', message: 'Enter how much you would spend, in dollars.' });
  if (!Number.isSafeInteger(r.priceCents) || r.priceCents <= 0) return err({ code: 'invalid-input', message: 'The price must be above zero.' });
  const sats = Number((BigInt(r.spendCents) * BigInt(SATS_PER_BTC)) / BigInt(r.priceCents));
  if (sats === 0) return err({ code: 'invalid-input', message: 'That buys less than one sat at this price.' });
  const h = r.holdings;
  const known = h.unknownCostSats === 0;
  const loan = r.loan;
  return ok({
    sats,
    totalSats: { before: h.sats, after: h.sats + sats },
    averageCost: known ? { before: averageCostPerBtc(h.costCents, h.sats), after: averageCostPerBtc(h.costCents + r.spendCents, h.sats + sats) } : null,
    loan:
      loan === null
        ? null
        : {
            breakEven: {
              before: loan.breakEvenPriceCents,
              after: perBtc(loan.purchasesCostCents + loan.interestOnPurchasesCents + loan.unpaidInterestOnPurchasesCents - loan.proceedsCents - loan.recoveredCents + r.spendCents, loan.heldSats + sats),
            },
            interestPerMonth: { before: monthly(loan.principalOwedCents, loan.aprMillionths), after: monthly(loan.principalOwedCents + r.spendCents, loan.aprMillionths) },
            available: loan.availableCreditCents === null ? null : { before: loan.availableCreditCents, after: loan.availableCreditCents - r.spendCents },
          },
  });
}
