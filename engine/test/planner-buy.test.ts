/** Buy planner: what a purchase would get and how it moves average cost and a loan. Synthetic data only. */
import { describe, expect, test } from 'vitest';
import { planBuy, type BuyLoan, type BuyRequest } from '../src/planner/index.ts';
import { MAX_ENTRY_CENTS } from '../src/money.ts';

const HOLDINGS = { sats: 250_000_000, costCents: 150_000_00, unknownCostSats: 0 }; // 2.5 BTC for $150,000
const LOAN: BuyLoan = {
  purchasesCostCents: 30_000_00,
  interestOnPurchasesCents: 1_200_00,
  unpaidInterestOnPurchasesCents: 0,
  proceedsCents: 0,
  recoveredCents: 0,
  heldSats: 36_000_000, // 0.36 BTC
  breakEvenPriceCents: 86_666_67,
  principalOwedCents: 30_000_00,
  aprMillionths: 77_500, // 7.75%
  dayCount: 'actual/365',
  availableCreditCents: 20_000_00,
};
const base: BuyRequest = { spendCents: 10_000_00, priceCents: 94_812_40, holdings: HOLDINGS, loan: null };

describe('planBuy', () => {
  test('cash: the coins it buys (rounded down) and the new average cost', () => {
    const r = planBuy(base);
    if (!r.ok) throw new Error(r.error.message);
    expect(r.value.sats).toBe(10_547_143); // $10,000 ÷ $94,812.40, rounded down
    expect(r.value.totalSats).toEqual({ before: 250_000_000, after: 260_547_143 });
    expect(r.value.averageCost).toEqual({ before: 60_000_00, after: 61_409_23 });
    expect(r.value.loan).toBeNull();
  });

  test('a loan: break-even, a month of interest and the limit, before and after', () => {
    const r = planBuy({ ...base, loan: LOAN });
    if (!r.ok) throw new Error(r.error.message);
    expect(r.value.loan).toEqual({
      breakEven: { before: 86_666_67, after: 88_512_41 }, // ($31,200 + $10,000) ÷ 0.46547143 BTC
      interestPerMonth: { before: 193_75, after: 258_33 },
      available: { before: 20_000_00, after: 10_000_00 },
    });
  });

  test('a loan charged on a 360-day year: the month is the same as the loan page\'s (× 365 ÷ 360)', () => {
    // $30,000 × 7.75% × 365 ÷ 360 ÷ 12 = $196.440… → $196.44; $40,000: $261.921… → $261.92.
    const r = planBuy({ ...base, loan: { ...LOAN, dayCount: 'actual/360' } });
    if (!r.ok) throw new Error(r.error.message);
    expect(r.value.loan?.interestPerMonth).toEqual({ before: 196_44, after: 261_92 });
  });

  test('interest run up but not paid yet counts in the break-even after, as it does before', () => {
    // $360 not paid yet: before ($31,200 + $360) ÷ 0.36 BTC; after ($31,560 + $10,000) ÷ 0.46547143 BTC.
    const r = planBuy({ ...base, loan: { ...LOAN, unpaidInterestOnPurchasesCents: 360_00, breakEvenPriceCents: 87_666_67 } });
    if (!r.ok) throw new Error(r.error.message);
    expect(r.value.loan?.breakEven).toEqual({ before: 87_666_67, after: 89_285_82 });
  });

  test('over the limit goes negative; no limit means no available; a fully recovered loan has no break-even', () => {
    const over = planBuy({ ...base, spendCents: 25_000_00, loan: LOAN });
    if (!over.ok) throw new Error(over.error.message);
    expect(over.value.loan?.available).toEqual({ before: 20_000_00, after: -5_000_00 });
    const open = planBuy({ ...base, loan: { ...LOAN, availableCreditCents: null, proceedsCents: 100_000_00, breakEvenPriceCents: null } });
    if (!open.ok) throw new Error(open.error.message);
    expect(open.value.loan?.available).toBeNull();
    expect(open.value.loan?.breakEven).toEqual({ before: null, after: null });
  });

  test('coins without a recorded cost: no average to move, the total still moves', () => {
    const r = planBuy({ ...base, holdings: { ...HOLDINGS, unknownCostSats: 1 } });
    if (!r.ok) throw new Error(r.error.message);
    expect(r.value.averageCost).toBeNull();
    expect(r.value.totalSats.after).toBe(260_547_143);
  });

  test('no Bitcoin yet: the average is the price paid', () => {
    const r = planBuy({ ...base, holdings: { sats: 0, costCents: 0, unknownCostSats: 0 } });
    if (!r.ok) throw new Error(r.error.message);
    expect(r.value.averageCost?.before).toBeNull();
    expect(r.value.averageCost?.after).toBe(94_812_41); // a cent above the price: the sats are rounded down
  });

  test('bad input is refused with a plain message', () => {
    for (const spendCents of [0, -1, 1.5, MAX_ENTRY_CENTS + 1]) expect(planBuy({ ...base, spendCents }).ok).toBe(false);
    for (const priceCents of [0, -5, Number.NaN]) expect(planBuy({ ...base, priceCents }).ok).toBe(false);
    const tiny = planBuy({ ...base, spendCents: 1, priceCents: 1_000_000_000_00 });
    expect(tiny.ok ? null : tiny.error.message).toBe('That buys less than one sat at this price.');
  });
});
