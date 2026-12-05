// @vitest-environment happy-dom
import type { Loan, LoanSummary } from '@bitcoin-basis/engine';
import { afterEach, describe, expect, it } from 'vitest';
import { renderApp, type Rendered } from '../../test/render.tsx';
import { DrawSlider, whatIfBuyHref } from './draw-slider.tsx';

let app: Rendered | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});
const loan = (over: Partial<Loan> = {}) => ({ id: 'l1', closed: false, dayCount: 'actual/365', ...over }) as Loan;
const summary = (over: Partial<LoanSummary> = {}) => ({ principalOwedCents: 400_964, availableCreditCents: 599_036, aprMillionths: 77_500, monthlyInterestCents: 2_590, ...over }) as LoanSummary;

describe('If you draw more', () => {
  it('is there for an open loan with something left to draw', async () => {
    app = await renderApp(<DrawSlider loan={loan()} s={summary()} />);
    expect(app.container.textContent).toContain('Slide to try a draw');
    expect(app.container.querySelector('input[type="range"]')?.getAttribute('max')).toBe('60');
  });
  it('is not there for a closed loan, one with no limit, or one with nothing left to draw', async () => {
    for (const [l, s] of [
      [loan({ closed: true }), summary()],
      [loan(), summary({ availableCreditCents: null })],
      [loan(), summary({ availableCreditCents: 0 })],
      [loan(), summary({ availableCreditCents: -5_000 })],
    ] as const) {
      app = await renderApp(<DrawSlider loan={l} s={s} />);
      expect(app.container.textContent).toBe('');
      app.unmount();
      app = null;
    }
  });
  it('links to What if › Buy with the draw in dollars and the loan', () => {
    expect(whatIfBuyHref('loan-home-equity', 200_000)).toBe('/what-if?mode=buy&spend=2000.00&loan=loan-home-equity');
    expect(whatIfBuyHref('a b', 599_036)).toBe('/what-if?mode=buy&spend=5990.36&loan=a+b');
  });
});
