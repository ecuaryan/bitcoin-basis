// @vitest-environment happy-dom
import type { Loan, LoanSummary } from '@bitcoin-basis/engine';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { fire, renderApp, type Rendered } from '../../test/render.tsx';
import { DrawSlider, satsFor, whatIfBuyHref } from './draw-slider.tsx';

let app: Rendered | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});
const loan = (over: Partial<Loan> = {}) => ({ id: 'l1', closed: false, dayCount: 'actual/365', ...over }) as Loan;
const summary = (over: Partial<LoanSummary> = {}) => ({ principalOwedCents: 400_964, availableCreditCents: 599_036, aprMillionths: 77_500, monthlyInterestCents: 2_590, ...over }) as LoanSummary;

describe('If you draw more', () => {
  it('is there for an open loan with something left to draw', async () => {
    app = await renderApp(
      <MemoryRouter>
        <DrawSlider loan={loan()} s={summary()} />
      </MemoryRouter>,
    );
    expect(app.container.textContent).toContain('Slide below to try a draw');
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
  it('shows whole dollars as it slides, and cents only when the last step has some', async () => {
    const slideTo = async (steps: number) => {
      const input = app?.container.querySelector<HTMLInputElement>('input[type="range"]');
      if (!input) throw new Error('no slider');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, String(steps));
      await fire(input, 'input', { bubbles: true });
    };
    app = await renderApp(
      <MemoryRouter>
        <DrawSlider loan={loan()} s={summary({ availableCreditCents: 4_600_000 })} />
      </MemoryRouter>,
    );
    await slideTo(456);
    expect(app.container.textContent).toContain('$45,600 more');
    await slideTo(460);
    expect(app.container.textContent).toContain('$46,000 more');
    expect(app.container.textContent).not.toContain('$46,000.00 more');
    app.unmount();
    app = await renderApp(
      <MemoryRouter>
        <DrawSlider loan={loan()} s={summary()} />
      </MemoryRouter>,
    );
    await slideTo(60);
    expect(app.container.textContent).toContain('$5,990.36 more');
  });
  it('links to What if › Buy with the loan, and the draw in dollars when there is one', () => {
    expect(whatIfBuyHref('loan-home-equity', 200_000)).toBe('/what-if?mode=buy&loan=loan-home-equity&spend=2000.00');
    expect(whatIfBuyHref('a b', 599_036)).toBe('/what-if?mode=buy&loan=a+b&spend=5990.36');
    expect(whatIfBuyHref('loan-home-equity', 0)).toBe('/what-if?mode=buy&loan=loan-home-equity');
  });
  it('buys whole sats, rounded down, at the price', () => {
    expect(satsFor(200_000, 9_481_240)).toBe(2_109_428);
    expect(satsFor(100, 10_000_000)).toBe(1_000);
    expect(satsFor(1, 30_000_000)).toBe(3);
  });

});
