// @vitest-environment happy-dom
import type { Household, Loan, LoanSummary } from '@bitcoin-basis/engine';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { fire, renderApp, type Rendered } from '../../test/render.tsx';
import { DrawSlider } from './draw-slider.tsx';
import { awayText, overGuideline, percentOfBp, tenthsText, upToDollar } from './keep-it.tsx';

let app: Rendered | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

describe('Can you keep it? wording', () => {
  it('rounds the share up and judges the color on the percent shown', () => {
    expect(percentOfBp(3_600)).toBe(36);
    expect(percentOfBp(3_601)).toBe(37);
    expect(overGuideline(3_600)).toBe(false);
    expect(overGuideline(3_601)).toBe(true);
  });
  it('months in tenths, dollars up, and time away', () => {
    expect(tenthsText(46)).toBe('4.6');
    expect(tenthsText(0)).toBe('0.0');
    expect(tenthsText(120)).toBe('12.0');
    expect(upToDollar(3_292)).toBe(3_300);
    expect(upToDollar(3_300)).toBe(3_300);
    expect(awayText(103, 20)).toBe('8 years 7 months away');
    expect(awayText(12, 0)).toBe('1 year away');
    expect(awayText(1, 3)).toBe('1 month away');
    expect(awayText(0, 1)).toBe('1 day away');
    expect(awayText(0, 9)).toBe('9 days away');
    expect(awayText(0, 0)).toBe('Today');
  });
});

const loan = { id: 'l1', closed: false, dayCount: 'actual/365' } as Loan;
const s = { principalOwedCents: 400_964, availableCreditCents: 599_036, aprMillionths: 77_500, monthlyInterestCents: 2_590 } as LoanSummary;
const h = (over: Partial<Household>): Household => ({ situation: { incomeCents: 1, otherDebtCents: 0, livingCents: 1, savingsCents: 0, asOf: '2026-12-01' }, loanPayments: [], debtPaymentsCents: 0, debtToIncomeBp: 2_500, mustPayCents: 1, cushionTenths: 61, cushionTargetMonths: 6, ...over });

describe('If you draw more: debt of income and savings cover', () => {
  const draw = async (dollars: string) => {
    const input = app?.container.querySelector<HTMLInputElement>('input[type="text"]');
    if (!input) throw new Error('no box');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, dollars);
    await fire(input, 'input', { bubbles: true });
  };
  it('are left out until bills and savings are saved', async () => {
    app = await renderApp(
      <MemoryRouter>
        <DrawSlider loan={loan} s={s} household={() => null} />
      </MemoryRouter>,
    );
    expect(app.container.textContent).not.toContain('Debt, of income');
  });
  it('move with the draw, colored by the figure shown', async () => {
    const asked: number[] = [];
    app = await renderApp(
      <MemoryRouter>
        <DrawSlider loan={loan} s={s} household={(c) => (asked.push(c), c === 0 ? h({}) : h({ debtToIncomeBp: 3_601, cushionTenths: 59 }))} />
      </MemoryRouter>,
    );
    const rowText = (label: string) => [...(app?.container.querySelectorAll('dt') ?? [])].find((d) => d.textContent === label)?.parentElement;
    expect(rowText('Debt, of income')?.textContent).toBe('Debt, of income25%');
    expect(rowText('Savings cover')?.textContent).toBe('Savings cover6.1 months');
    expect(rowText('Savings cover')?.querySelector('.text-gain')).not.toBeNull();
    await draw('3000');
    expect(asked).toContain(300_000);
    expect(rowText('Debt, of income')?.textContent).toBe('Debt, of income25%would be37%');
    expect(rowText('Debt, of income')?.querySelector('.text-amber')?.textContent).toBe('37%');
    expect(rowText('Savings cover')?.querySelector('.text-amber')?.textContent).toBe('5.9 months');
  });
  it('the slider is gone once the draw period has ended', async () => {
    app = await renderApp(
      <MemoryRouter>
        <DrawSlider loan={{ ...loan, interestOnlyUntil: '2026-06-30' }} s={{ ...s, asOf: '2026-12-11' }} household={() => h({})} />
      </MemoryRouter>,
    );
    expect(app.container.textContent).toBe('');
  });
  it('hide with Hide amounts', async () => {
    app = await renderApp(
      <MemoryRouter>
        <DrawSlider loan={loan} s={s} household={() => h({})} />
      </MemoryRouter>,
      { hidden: true },
    );
    const text = app.container.textContent ?? '';
    expect(text).toContain('Debt, of income••%');
    expect(text).toContain('Savings cover•.• months');
  });
});
