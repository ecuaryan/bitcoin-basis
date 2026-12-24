/** Income as dated changes (docs/tax-spec.md, "Income"). Expected figures worked out by hand; all data made up. */
import { describe, expect, test } from 'vitest';
import { estimatedIncomeForYear, incomeForYear, monthlyIncomeOn, yearlyIncomeOn } from '../src/income.ts';
import { taxContext } from '../src/planner/context.ts';
import { replay } from '../src/replay.ts';
import type { IncomeChange, SettingsEntry } from '../src/types.ts';
import { parseEntry } from '../src/validate.ts';
import { cents, noon, TZ } from './helpers.ts';

const set = (id: string, date: string, patch: SettingsEntry['patch']): SettingsEntry => ({ id, kind: 'settings', at: noon(date), tz: TZ, patch });
const income = (wages: number, changes: IncomeChange[] = [], byYear: Record<string, number> = {}) => ({ wagesCents: wages, incomeChanges: changes, incomeByYear: byYear });
const CUT: IncomeChange = { from: '2026-12-01', yearlyCents: cents('123120') };

describe('income in effect on a day', () => {
  test('the latest change on or before the day, else the income before any change', () => {
    const s = income(cents('136800'), [CUT, { from: '2027-06-01', yearlyCents: 0 }]);
    expect(yearlyIncomeOn(s, '2026-11-30')).toBe(cents('136800'));
    expect(yearlyIncomeOn(s, '2026-12-01')).toBe(cents('123120'));
    expect(yearlyIncomeOn(s, '2027-06-01')).toBe(0);
    // $123,120 ÷ 12 = $10,260; $100,000.01 ÷ 12 = 833,333.4… → $8,333.33.
    expect(monthlyIncomeOn(s, '2026-12-11')).toBe(cents('10260'));
    expect(monthlyIncomeOn(income(10_000_001), '2026-12-11')).toBe(833_333);
  });
});

describe('income of a tax year', () => {
  test('each amount by the days it applied (2026: 334 days at $136,800, 31 at $123,120)', () => {
    // (13,680,000 × 334 + 12,312,000 × 31) ÷ 365 = 13,563,813.69… → $135,638.14.
    expect(incomeForYear(income(cents('136800'), [CUT]), 2026)).toBe(cents('135638.14'));
    expect(incomeForYear(income(cents('136800'), [CUT]), 2025)).toBe(cents('136800'));
    expect(incomeForYear(income(cents('136800'), [CUT]), 2027)).toBe(cents('123120'));
  });
  test('a leap year counts 366 days; a change on Jan 1 covers the whole year; several in one year', () => {
    // Half of 2028 (Jan 1 – Jun 30: 182 days) at $100,000, then 184 days at $0: 100,000 × 182 ÷ 366 = 49,726.775… → $49,726.78.
    expect(incomeForYear(income(cents('100000'), [{ from: '2028-07-01', yearlyCents: 0 }]), 2028)).toBe(cents('49726.78'));
    expect(incomeForYear(income(cents('100000'), [{ from: '2027-01-01', yearlyCents: cents('50000') }]), 2027)).toBe(cents('50000'));
    // 90 days at 36,500, 91 at 73,000, 184 at 0: (36,500 × 90 + 73,000 × 91) ÷ 365 = 27,200.
    const s = income(cents('36500'), [{ from: '2026-04-01', yearlyCents: cents('73000') }, { from: '2026-07-01', yearlyCents: 0 }]);
    expect(incomeForYear(s, 2026)).toBe(cents('27200'));
    expect(incomeForYear(income(0), 2026)).toBe(0);
  });
});

test('a year’s actual income (W-2s and 1099s) replaces its estimate; set and cleared year by year', () => {
  const s = income(cents('136800'), [CUT], { '2026': cents('137250.50') });
  expect(incomeForYear(s, 2026)).toBe(cents('137250.50'));
  expect(estimatedIncomeForYear(s, 2026)).toBe(cents('135638.14'));
  expect(incomeForYear(s, 2027)).toBe(cents('123120'));
  const state = replay([
    set('S1', '2026-01-02', { wagesCents: cents('136800'), incomeChange: CUT }),
    set('S2', '2027-02-01', { incomeByYear: { '2026': cents('137250.50'), '2025': cents('120000') } }),
    set('S3', '2027-02-02', { incomeByYear: { '2025': null } }),
  ]);
  expect(state.errors).toEqual([]);
  expect(state.settings.incomeByYear).toEqual({ '2026': cents('137250.50') });
  expect(taxContext(state, state.settings, 2026, '2026-12-20').wagesCents).toBe(cents('137250.50'));
  expect(taxContext(state, state.settings, 2025, '2025-12-20').wagesCents).toBe(cents('136800'));
  expect(parseEntry(set('S', '2027-02-01', { incomeByYear: { '2026': null } })).ok).toBe(true);
  expect(parseEntry(set('S', '2027-02-01', { incomeByYear: { '26': 1 } })).ok).toBe(false);
  expect(parseEntry(set('S', '2027-02-01', { incomeByYear: { '2026': -1 } })).ok).toBe(false);
});

test('tax estimates use the year’s income: a sale in 2026 sees the cut for December only, one in 2027 all year', () => {
  const state = replay([set('S1', '2026-01-02', { wagesCents: cents('136800') }), set('S2', '2026-12-11', { incomeChange: CUT })]);
  expect(taxContext(state, state.settings, 2026, '2026-12-20').wagesCents).toBe(cents('135638.14'));
  expect(taxContext(state, state.settings, 2027, '2027-02-01').wagesCents).toBe(cents('123120'));
});

describe('saving changes', () => {
  test('added in date order, one per date; removed by date; one entry can move a change', () => {
    const state = replay([
      set('S1', '2026-01-02', { wagesCents: cents('136800') }),
      set('S2', '2026-12-11', { incomeChange: { from: '2027-06-01', yearlyCents: 0 } }),
      set('S3', '2026-12-11', { incomeChange: CUT }),
      set('S4', '2026-12-12', { incomeChange: { from: '2026-12-01', yearlyCents: cents('120000') } }),
      set('S5', '2026-12-13', { incomeChange: { from: '2028-01-01', yearlyCents: cents('90000') } }),
      set('S6', '2026-12-13', { incomeChange: { from: '2026-03-01', yearlyCents: cents('140000') } }),
    ]);
    expect(state.errors).toEqual([]);
    expect(state.settings.incomeChanges.map((c) => c.from)).toEqual(['2026-03-01', '2026-12-01', '2027-06-01', '2028-01-01']);
    expect(state.settings.incomeChanges[1]).toEqual({ from: '2026-12-01', yearlyCents: cents('120000') });
    const moved = replay([...[set('S1', '2026-12-11', { incomeChange: CUT })], set('S2', '2026-12-12', { removeIncomeChange: '2026-12-01', incomeChange: { ...CUT, from: '2026-11-16' } })]);
    expect(moved.settings.incomeChanges).toEqual([{ ...CUT, from: '2026-11-16' }]);
    const gone = replay([set('S1', '2026-12-11', { incomeChange: CUT }), set('S2', '2026-12-12', { removeIncomeChange: '2026-12-01' })]);
    expect(gone.settings.incomeChanges).toEqual([]);
  });
  test('validation', () => {
    expect(parseEntry(set('S', '2026-12-11', { incomeChange: CUT })).ok).toBe(true);
    expect(parseEntry(set('S', '2026-12-11', { incomeChange: { from: '2026-13-01', yearlyCents: 1 } })).ok).toBe(false);
    expect(parseEntry(set('S', '2026-12-11', { incomeChange: { from: '2026-12-01', yearlyCents: -1 } })).ok).toBe(false);
    expect(parseEntry(set('S', '2026-12-11', { removeIncomeChange: 'soon' })).ok).toBe(false);
  });
});

describe('senders of proposed entries turned off', () => {
  test('are remembered for good, once each, and change nothing else', () => {
    const none = replay([]).settings;
    expect(none.revokedSenders).toEqual([]);
    const s = replay([set('S1', '2026-12-11', { revokeSender: 'abc_-1' }), set('S2', '2026-12-12', { revokeSender: 'def' }), set('S3', '2026-12-13', { revokeSender: 'abc_-1' }), set('S4', '2026-12-14', { wagesCents: 5 })]).settings;
    expect(s).toEqual({ ...none, revokedSenders: ['abc_-1', 'def'], wagesCents: 5 });
    expect(parseEntry(set('S', '2026-12-11', { revokeSender: 'a|b' })).ok).toBe(false);
  });
});
