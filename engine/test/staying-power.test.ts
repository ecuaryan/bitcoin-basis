/**
 * "Can you keep it?" (docs/loans-spec.md). Expected figures were worked out independently with Python's Decimal (see
 * each test's note); all data here is made up.
 */
import { describe, expect, test } from 'vitest';
import { loanSummary } from '../src/loans.ts';
import { replay } from '../src/replay.ts';
import { addMonths, amortizedPayment, breakEvenPath, dueDateOf, household, interestOnlyEnd, paceOf, requiredPayment, wholeMonthsBetween } from '../src/staying-power.ts';
import type { Entry, LoanEntry, OldSituationInput, SettingsEntry, SituationInput } from '../src/types.ts';
import { parseEntry } from '../src/validate.ts';
import { buy, cents, noon, sats, sell, TZ, wallet } from './helpers.ts';
import { link, loan, payment } from './loan-helpers.ts';

const TODAY = '2026-12-11';

function must<T>(v: T | null | undefined): T {
  if (v === null || v === undefined) throw new Error('missing');
  return v;
}
const PRICE = cents('88400');
const SITUATION: SituationInput = { otherDebtCents: cents('1500'), livingCents: cents('3700'), savingsCents: cents('24000') };
const OLD: OldSituationInput = { incomeCents: cents('6750'), otherDebtCents: cents('1500'), billsCents: cents('5200'), savingsCents: cents('24000') };

function settings(id: string, date: string, patch: SettingsEntry['patch']): SettingsEntry {
  return { id, kind: 'settings', at: noon(date), tz: TZ, patch };
}

/** One $50,000 purchase of 0.5 BTC on a 7.75% line, interest-only until Jul 1, 2035. */
function ledger(terms: Partial<LoanEntry> = { interestOnlyUntil: '2035-07-01' }, more: Entry[] = []): Entry[] {
  return [wallet('ex'), buy('P1', 'ex', '2026-01-05', '0.5', '50000'), loan('h', '2026-01-02', 77_500, terms), link('K1', 'h', 'P1'), settings('S1', '2026-12-01', { situation: SITUATION, wagesCents: cents('81000') }), ...more];
}

describe('dates by month', () => {
  test('addMonths keeps the day, or the month’s last day', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2028-01-31', 1)).toBe('2028-02-29');
    expect(addMonths('2026-12-11', -6)).toBe('2026-06-11');
    expect(addMonths('2026-03-15', -15)).toBe('2024-12-15');
    expect(addMonths('2026-12-11', 103)).toBe('2035-07-11');
  });
  test('wholeMonthsBetween counts whole months only', () => {
    expect(wholeMonthsBetween('2026-12-11', '2035-07-01')).toBe(102);
    expect(wholeMonthsBetween('2026-12-11', '2035-07-11')).toBe(103);
    expect(wholeMonthsBetween('2026-01-31', '2026-02-28')).toBe(1);
    expect(wholeMonthsBetween('2026-12-11', '2026-12-11')).toBe(0);
    expect(wholeMonthsBetween('2026-12-11', '2026-01-01')).toBe(0);
  });
});

describe('amortizedPayment', () => {
  test('matches the standard formula (Decimal: 533.62, 537.94, 599.55, 88.85)', () => {
    expect(amortizedPayment(cents('65000'), 77_500, 'actual/365', 240)).toBe(cents('533.62'));
    expect(amortizedPayment(cents('65000'), 77_500, 'actual/360', 240)).toBe(cents('537.94'));
    expect(amortizedPayment(cents('100000'), 60_000, 'actual/365', 360)).toBe(cents('599.55'));
    expect(amortizedPayment(cents('1000'), 120_000, 'actual/365', 12)).toBe(cents('88.85'));
  });
  test('edges: nothing owed, no months left, no interest', () => {
    expect(amortizedPayment(0, 77_500, 'actual/365', 240)).toBe(0);
    expect(amortizedPayment(cents('500'), 77_500, 'actual/365', 0)).toBe(cents('500'));
    expect(amortizedPayment(cents('1000'), 0, 'actual/365', 3)).toBe(33_333);
  });
});

describe('household rows', () => {
  test('nothing until income, bills and savings are saved', () => {
    const state = replay(ledger().filter((e) => e.kind !== 'settings'));
    expect(household(state, TODAY)).toBeNull();
  });

  test('debt payments of income round up, savings cover rounds down', () => {
    const state = replay(ledger());
    expect(state.errors).toEqual([]);
    // A month's interest on $50,000 at 7.75%: 322.9166… → $322.92. (1,500 + 322.92) ÷ 6,750 = 27.0062% → 2,701.
    expect(requiredPayment(must(state.loans[0]), TODAY)).toBe(cents('322.92'));
    const h = must(household(state, TODAY));
    expect(h.situation).toEqual({ ...SITUATION, asOf: '2026-12-01' });
    expect(h.loanPayments).toEqual([{ loanId: 'h', name: 'HELOC', cents: cents('322.92') }]);
    expect(h.debtPaymentsCents).toBe(cents('1822.92'));
    expect(h.debtToIncomeBp).toBe(2_701);
    // Debts + everything else + the loan's payment: 1,500 + 3,700 + 322.92 = 5,522.92. 24,000 ÷ that = 4.345… → 43 tenths.
    expect(h.mustPayCents).toBe(cents('5522.92'));
    expect(h.cushionTenths).toBe(43);
    expect(h.cushionTargetMonths).toBe(6);
  });

  test('a draw adds its extra interest to debt payments and to bills', () => {
    const state = replay(ledger());
    const h = must(household(state, TODAY, { loanId: 'h', cents: cents('10000') }));
    // $60,000 → $387.50 a month: $64.58 more.
    expect(h.debtPaymentsCents).toBe(cents('1887.50'));
    expect(h.debtToIncomeBp).toBe(2_797);
    // 24,000 ÷ (1,500 + 3,700 + 387.50) = 4.295… → 42 tenths: the same as after really drawing it.
    expect(h.loanPayments[0]?.cents).toBe(cents('387.50'));
    expect(h.cushionTenths).toBe(42);
    const drawn = replay(ledger(undefined, [{ id: 'D9', kind: 'loan-draw', at: noon(TODAY), tz: TZ, loan: 'h', cents: cents('10000') }]));
    expect(must(household(drawn, TODAY))).toMatchObject({ debtPaymentsCents: h.debtPaymentsCents, debtToIncomeBp: h.debtToIncomeBp, cushionTenths: h.cushionTenths });
    expect(must(household(state, TODAY, { loanId: 'nope', cents: cents('10000') })).debtPaymentsCents).toBe(cents('1822.92'));
  });

  test('no income or no bills; steadiness sets the target; the latest save wins and is dated by its entry', () => {
    const none = replay(ledger(undefined, [settings('S2', '2026-12-05', { situation: { ...SITUATION, otherDebtCents: 0, livingCents: 0 }, wagesCents: 0, incomeSteadiness: 'shaky' })]));
    const h = must(household(none, TODAY));
    expect(h.debtToIncomeBp).toBeNull();
    // The loan's payment is still a must-pay: 24,000 ÷ 322.92 = 74.3 months.
    expect(h.cushionTenths).toBe(743);
    const nothing = replay([settings('S1', '2026-12-01', { situation: { ...SITUATION, otherDebtCents: 0, livingCents: 0 } })]);
    expect(must(household(nothing, TODAY)).cushionTenths).toBeNull();
    expect(h.cushionTargetMonths).toBe(9);
    expect(h.situation.asOf).toBe('2026-12-05');
    // Changing only the steadiness keeps the figures and their date.
    const steady = replay(ledger(undefined, [settings('S2', '2026-12-09', { incomeSteadiness: 'steady' })]));
    expect(must(household(steady, TODAY)).situation.asOf).toBe('2026-12-01');
    expect(must(household(steady, TODAY)).cushionTargetMonths).toBe(3);
  });

  test('saved in the first shape: everything else is the bills less the debt payments in them', () => {
    const old = replay(ledger(undefined, [settings('S2', '2026-12-05', { situation: OLD })]));
    expect(old.errors).toEqual([]);
    expect(must(household(old, TODAY))).toMatchObject({ situation: { ...SITUATION, asOf: '2026-12-05' }, debtToIncomeBp: 2_701, cushionTenths: 43 });
    const withIncome = replay(ledger(undefined, [settings('S2', '2026-12-05', { situation: { incomeCents: 1, otherDebtCents: cents('1500'), livingCents: cents('3700'), savingsCents: cents('24000') } })]));
    expect(must(household(withIncome, TODAY)).situation).toEqual({ ...SITUATION, asOf: '2026-12-05' });
    const odd = replay(ledger(undefined, [settings('S2', '2026-12-05', { situation: { ...OLD, billsCents: cents('1000') } })]));
    expect(must(household(odd, TODAY)).situation.livingCents).toBe(0);
  });

  test('income is the one in Settings in effect today: a cut counts from its date', () => {
    // $81,000 a year → $72,900 from Dec 1: $6,075 a month. 1,822.92 ÷ 6,075 = 30.0069% → 3,001.
    const cut = replay(ledger(undefined, [settings('S2', '2026-12-11', { incomeChange: { from: '2026-12-01', yearlyCents: cents('72900') } })]));
    expect(must(household(cut, TODAY))).toMatchObject({ incomeCents: cents('6075'), debtToIncomeBp: 3_001 });
    expect(must(household(cut, '2026-11-30')).incomeCents).toBe(cents('6750'));
  });

  test('closed loans require nothing; every open loan counts', () => {
    const two = replay([
      ...ledger(),
      loan('g', '2026-02-01', 60_000, { id: 'loan-g', name: 'Second line' }),
      { id: 'D1', kind: 'loan-draw', at: noon('2026-02-01'), tz: TZ, loan: 'g', cents: cents('12000') },
    ]);
    // $12,000 at 6%: $60.00 a month more.
    expect(must(household(two, TODAY)).debtPaymentsCents).toBe(cents('1882.92'));
    const closed = replay([...ledger(), { id: 'C1', kind: 'loan-update', at: noon('2026-12-02'), tz: TZ, loan: 'h', closed: true }]);
    expect(requiredPayment(must(closed.loans[0]), TODAY)).toBe(0);
    expect(must(household(closed, TODAY))).toMatchObject({ loanPayments: [], debtPaymentsCents: cents('1500'), mustPayCents: cents('5200') });
  });
});

describe('required payment and pace', () => {
  test('pace is the principal of the last 6 months ÷ 6, rounded down', () => {
    const state = replay(
      ledger(undefined, [
        payment('Y1', 'h', '2026-06-11', '300', '900'), // the day 6 months back: not counted
        payment('Y2', 'h', '2026-07-01', '300', '1000'),
        payment('Y3', 'h', '2026-11-01', '300', '801'),
        payment('Y4', 'h', '2026-12-20', '300', '5000'), // after today
      ]),
    );
    expect(paceOf(must(state.loans[0]), TODAY)).toBe(Math.floor(cents('1801') / 6));
  });

  test('a repayment period pays what is owed over the months left; a passed balloon still asks for interest', () => {
    const repay = replay(ledger({ interestOnlyUntil: '2026-06-30', repayYears: 20 }));
    // Jun 30 → Dec 11 is 5 whole months: 235 left on $50,000 at 7.75%.
    expect(requiredPayment(must(repay.loans[0]), TODAY)).toBe(amortizedPayment(cents('50000'), 77_500, 'actual/365', 235));
    const balloon = replay(ledger({ interestOnlyUntil: '2026-06-30' }));
    expect(requiredPayment(must(balloon.loans[0]), TODAY)).toBe(cents('322.92'));
    const open = replay(ledger({}));
    expect(requiredPayment(must(open.loans[0]), TODAY)).toBe(cents('322.92'));
  });
});

describe('interestOnlyEnd', () => {
  test('a balloon: break-even by then, growth a year, and a refinance (Decimal: 173,571.92 · 8.3% · 410.47)', () => {
    const state = replay(ledger());
    const end = must(interestOnlyEnd(state, 'h', PRICE, TODAY));
    // Accrued Jan 5 – Dec 11 (341 days): 3,620.21. Interest Dec 12 – Jul 1, 2035 (3,124 days): 33,165.75.
    // (50,000 + 3,620.21 + 33,165.75) ÷ 0.5 BTC = 173,571.92. (173,571.92 ÷ 88,400)^(365/3124) − 1 = 8.20…% → 8.3%.
    expect(end).toMatchObject({ date: '2035-07-01', repayYears: null, passed: false, monthsAway: 102, paceCents: 0, owedThenCents: cents('50000') });
    expect(end.daysAway).toBe(20);
    expect(end.breakEvenThenCents).toBe(cents('173571.92'));
    expect(end.aboveAlready).toBe(false);
    expect(end.growthPerYearTenths).toBe(83);
    expect(end.paymentYears).toBe(20);
    expect(end.paymentThenCents).toBe(cents('410.47'));
    // (1,500 + 410.47) ÷ 6,750 = 28.30…% → 2,831.
    expect(end.debtToIncomeThenBp).toBe(2_831);
  });

  test('paid over time, paying down: the pace is only a note; the payment and break-even assume no paydown', () => {
    const more = [payment('Y1', 'h', '2026-09-01', '320', '600'), payment('Y2', 'h', '2026-10-01', '320', '600')];
    const state = replay(ledger({ interestOnlyUntil: '2035-07-01', repayYears: 15 }, more));
    const end = must(interestOnlyEnd(state, 'h', PRICE, TODAY));
    expect(end.paceCents).toBe(cents('200'));
    expect(end.owedThenCents).toBe(cents('48800') - 102 * cents('200'));
    expect(end).toMatchObject({ refinance: false, paymentYears: 15, dueDate: '2050-07-01', overdue: false });
    expect(end.paymentThenCents).toBe(amortizedPayment(cents('48800'), 77_500, 'actual/365', 180));
    // A one-off $30,000 paydown would make a pace of $5,000 a month: it changes nothing but the note.
    const lump = must(interestOnlyEnd(replay(ledger(undefined, [payment('Y1', 'h', '2026-11-01', '300', '30000')])), 'h', PRICE, TODAY));
    expect(lump.owedThenCents).toBe(0);
    expect(lump.paymentThenCents).toBe(amortizedPayment(cents('20000'), 77_500, 'actual/365', 240));
  });

  test('the pace is the net fall in the balance: drawing while paying is not paying down', () => {
    const state = replay(
      ledger(undefined, [
        { id: 'D1', kind: 'loan-draw', at: noon('2026-08-01'), tz: TZ, loan: 'h', cents: cents('3000') },
        payment('Y1', 'h', '2026-09-01', '300', '500'),
        payment('Y2', 'h', '2026-10-01', '300', '500'),
      ]),
    );
    expect(paceOf(must(state.loans[0]), TODAY)).toBe(0);
    const paid = replay(ledger(undefined, [payment('Y1', 'h', '2026-09-01', '300', '3000'), { id: 'D1', kind: 'loan-draw', at: noon('2026-10-01'), tz: TZ, loan: 'h', cents: cents('600') }]));
    expect(paceOf(must(paid.loans[0]), TODAY)).toBe(cents('400'));
  });

  test('the yearly rise only with a year or more to go; the rise needed always (Decimal: 96.4% for the example)', () => {
    expect(must(interestOnlyEnd(replay(ledger()), 'h', PRICE, TODAY)).riseNeededTenths).toBe(964);
    for (const until of ['2026-12-11', '2026-12-12', '2027-01-10', '2027-12-10']) {
      const end = must(interestOnlyEnd(replay(ledger({ interestOnlyUntil: until })), 'h', PRICE, TODAY));
      expect(end.growthPerYearTenths).toBeNull();
      expect(Number.isFinite(end.riseNeededTenths)).toBe(true);
    }
    expect(must(interestOnlyEnd(replay(ledger({ interestOnlyUntil: '2027-12-11' })), 'h', PRICE, TODAY)).growthPerYearTenths).not.toBeNull();
  });

  test('past the end of the repayment years: past due, interest only, a refinance', () => {
    const state = replay(ledger({ interestOnlyUntil: '2025-06-30', repayYears: 1 }).map((e) => (e.kind === 'loan' ? { ...e, opened: '2025-01-02' } : e)));
    expect(requiredPayment(must(state.loans[0]), TODAY)).toBe(cents('322.92'));
    const end = must(interestOnlyEnd(state, 'h', PRICE, TODAY));
    expect(end).toMatchObject({ dueDate: '2026-06-30', overdue: true, refinance: true, paymentYears: 20 });
    expect(end.paymentThenCents).toBe(cents('410.47'));
  });

  test('interest on money drawn for other things is left out (repaid first)', () => {
    const draw: Entry = { id: 'D1', kind: 'loan-draw', at: noon('2026-02-01'), tz: TZ, loan: 'h', cents: cents('10000') };
    const withOther = must(interestOnlyEnd(replay(ledger(undefined, [draw])), 'h', PRICE, TODAY));
    const without = must(interestOnlyEnd(replay(ledger()), 'h', PRICE, TODAY));
    // The other draw's own interest so far is outside the purchases' cost; its future interest is too.
    expect(must(withOther.breakEvenThenCents) - must(without.breakEvenThenCents)).toBeLessThan(cents('1'));
    expect(withOther.owedThenCents).toBe(cents('60000'));
  });

  test('already above, no price, nothing held, passed', () => {
    const state = replay(ledger());
    expect(interestOnlyEnd(state, 'h', cents('200000'), TODAY)).toMatchObject({ aboveAlready: true, growthPerYearTenths: null });
    expect(interestOnlyEnd(state, 'h', null, TODAY)).toMatchObject({ aboveAlready: false, growthPerYearTenths: null });
    const sold = replay(ledger(undefined, [sell('X1', 'ex', '2026-06-01', [{ lotId: 'P1', sats: sats('0.5') }], '60000')]));
    expect(interestOnlyEnd(sold, 'h', PRICE, TODAY)).toMatchObject({ breakEvenThenCents: null, aboveAlready: false });
    const passed = must(interestOnlyEnd(replay(ledger({ interestOnlyUntil: '2026-06-30' })), 'h', PRICE, TODAY));
    expect(passed).toMatchObject({ passed: true, monthsAway: 0, daysAway: 0, growthPerYearTenths: null, owedThenCents: cents('50000') });
    expect(passed.paymentThenCents).toBe(amortizedPayment(cents('50000'), 77_500, 'actual/365', 240));
    const repaying = must(interestOnlyEnd(replay(ledger({ interestOnlyUntil: '2026-06-30', repayYears: 20 })), 'h', PRICE, TODAY));
    expect(repaying.paymentThenCents).toBe(requiredPayment(must(replay(ledger({ interestOnlyUntil: '2026-06-30', repayYears: 20 })).loans[0]), TODAY));
  });

  test('coins that left covering everything: above break-even at any price', () => {
    const state = replay(ledger(undefined, [sell('X1', 'ex', '2026-06-01', [{ lotId: 'P1', sats: sats('0.25') }], '200000')]));
    expect(interestOnlyEnd(state, 'h', PRICE, TODAY)).toMatchObject({ breakEvenThenCents: null, aboveAlready: true, growthPerYearTenths: null });
  });

  test('null without a date, for a closed or unknown loan; no income gives no share', () => {
    expect(interestOnlyEnd(replay(ledger({})), 'h', PRICE, TODAY)).toBeNull();
    expect(interestOnlyEnd(replay(ledger()), 'zz', PRICE, TODAY)).toBeNull();
    const closed = replay([...ledger(), { id: 'C1', kind: 'loan-update', at: noon('2026-12-02'), tz: TZ, loan: 'h', closed: true }]);
    expect(interestOnlyEnd(closed, 'h', PRICE, TODAY)).toBeNull();
    const bare = replay(ledger().filter((e) => e.kind !== 'settings'));
    expect(must(interestOnlyEnd(bare, 'h', PRICE, TODAY)).debtToIncomeThenBp).toBeNull();
  });
});

describe('breakEvenPath', () => {
  test('today, each month, and the end: a straight climb to the card’s break-even by then (Decimal: 107,240.42 · 107,898.64)', () => {
    const state = replay(ledger());
    const path = must(breakEvenPath(state, 'h', PRICE, TODAY));
    const end = must(interestOnlyEnd(state, 'h', PRICE, TODAY));
    // Today: (50,000 + 3,620.21) ÷ 0.5 BTC, the loan card's break-even price.
    expect(path[0]).toMatchObject({ date: TODAY, cents: cents('107240.42'), growthPerYearTenths: null });
    expect(path[0]?.cents).toBe(must(loanSummary(state, 'h', PRICE, TODAY)).breakEvenPriceCents);
    // Jan 11, 2027 (31 days): 50,000 × 7.75% × 31 ÷ 365 = 329.11 more interest.
    expect(path[1]).toMatchObject({ date: '2027-01-11', cents: cents('107898.64') });
    // 102 whole months, then Jul 1, 2035 itself: the same figures as the card.
    expect(path).toHaveLength(104);
    expect(path[102]?.date).toBe('2035-06-11');
    expect(path.at(-1)).toMatchObject({ date: end.date, cents: end.breakEvenThenCents, riseNeededTenths: end.riseNeededTenths, growthPerYearTenths: end.growthPerYearTenths });
    for (let i = 1; i < path.length; i += 1) expect(must(path[i]).cents).toBeGreaterThan(must(path[i - 1]).cents);
    // The yearly rise only from a year out.
    expect(path.slice(0, 12).every((p) => p.growthPerYearTenths === null && p.riseNeededTenths !== null)).toBe(true);
    expect(path[12]?.growthPerYearTenths).not.toBeNull();
  });

  test('a price above the early break-even: no rise until the line passes it; no price, no rise', () => {
    const path = must(breakEvenPath(replay(ledger()), 'h', cents('120000'), TODAY));
    expect(path[0]).toMatchObject({ riseNeededTenths: null, growthPerYearTenths: null });
    expect(path.at(-1)?.riseNeededTenths).not.toBeNull();
    expect(must(breakEvenPath(replay(ledger()), 'h', null, TODAY)).every((p) => p.riseNeededTenths === null)).toBe(true);
  });

  test('null with no end ahead, nothing to cover, or no open loan', () => {
    expect(breakEvenPath(replay(ledger({})), 'h', PRICE, TODAY)).toBeNull();
    expect(breakEvenPath(replay(ledger({ interestOnlyUntil: '2026-06-30' })), 'h', PRICE, TODAY)).toBeNull();
    expect(breakEvenPath(replay(ledger({ interestOnlyUntil: TODAY })), 'h', PRICE, TODAY)).toBeNull();
    expect(breakEvenPath(replay(ledger()), 'zz', PRICE, TODAY)).toBeNull();
    const sold = replay(ledger(undefined, [sell('X1', 'ex', '2026-06-01', [{ lotId: 'P1', sats: sats('0.5') }], '60000')]));
    expect(breakEvenPath(sold, 'h', PRICE, TODAY)).toBeNull();
    const closed = replay([...ledger(), { id: 'C1', kind: 'loan-update', at: noon('2026-12-02'), tz: TZ, loan: 'h', closed: true }]);
    expect(breakEvenPath(closed, 'h', PRICE, TODAY)).toBeNull();
  });
});

test('dueDateOf: none, the balloon date, or the end of the repayment years', () => {
  expect(dueDateOf(must(replay(ledger({})).loans[0]))).toBeNull();
  expect(dueDateOf(must(replay(ledger()).loans[0]))).toBe('2035-07-01');
  expect(dueDateOf(must(replay(ledger({ interestOnlyUntil: '2036-02-29', repayYears: 20 })).loans[0]))).toBe('2056-02-29');
});

describe('validation', () => {
  const base = loan('h', '2026-01-02', 77_500);
  test('loan terms', () => {
    expect(parseEntry({ ...base, interestOnlyUntil: '2035-07-01', repayYears: 20 }).ok).toBe(true);
    expect(parseEntry({ ...base, repayYears: 20 })).toEqual({ ok: false, error: 'years to pay over need the date interest-only ends' });
    expect(parseEntry({ ...base, interestOnlyUntil: '2026-01-02' })).toEqual({ ok: false, error: 'interest-only must end after the loan opened' });
    expect(parseEntry({ ...base, interestOnlyUntil: '2035-07-01', repayYears: 41 }).ok).toBe(false);
    expect(parseEntry({ ...base, interestOnlyUntil: '2035-07-01', repayYears: 0 }).ok).toBe(false);
  });
  test('situation and steadiness', () => {
    expect(parseEntry(settings('S', TODAY, { situation: SITUATION, incomeSteadiness: 'shaky' })).ok).toBe(true);
    expect(parseEntry(settings('S', TODAY, { situation: { ...SITUATION, savingsCents: -1 } })).ok).toBe(false);
    expect(parseEntry(settings('S', TODAY, { situation: OLD })).ok).toBe(true);
    expect(parseEntry(settings('S', TODAY, { situation: { incomeCents: 1, otherDebtCents: 1, billsCents: 1 } as OldSituationInput })).ok).toBe(false);
    expect(parseEntry(settings('S', TODAY, { situation: { ...SITUATION, billsCents: 1 } as SituationInput })).ok).toBe(false);
    expect(parseEntry(settings('S', TODAY, { incomeSteadiness: 'fine' as 'okay' })).ok).toBe(false);
  });
});
