// @vitest-environment happy-dom
import type { Loan, LoanSummary } from '@bitcoin-basis/engine';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { fire, renderApp, type Rendered } from '../../test/render.tsx';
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
    app = await renderApp(
      <MemoryRouter>
        <DrawSlider loan={loan()} s={summary()} />
      </MemoryRouter>,
    );
    expect(app.container.querySelector<HTMLInputElement>('input[type="text"]')?.value).toBe('');
    expect(app.container.textContent).toContain('more');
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
    const amount = () => app?.container.querySelector<HTMLInputElement>('input[type="text"]')?.value;
    await slideTo(456);
    expect(amount()).toBe('45,600');
    await slideTo(460);
    expect(amount()).toBe('46,000');
    app.unmount();
    app = await renderApp(
      <MemoryRouter>
        <DrawSlider loan={loan()} s={summary()} />
      </MemoryRouter>,
    );
    await slideTo(60);
    expect(amount()).toBe('5,990.36');
  });
  it('takes a typed amount, keeps the slider and the box in step, and holds a typed amount to what is available', async () => {
    app = await renderApp(
      <MemoryRouter>
        <DrawSlider loan={loan()} s={summary({ availableCreditCents: 4_600_000 })} />
      </MemoryRouter>,
    );
    const slider = app.container.querySelector<HTMLInputElement>('input[type="range"]');
    const box = app.container.querySelector<HTMLInputElement>('input[type="text"]');
    if (!slider || !box) throw new Error('no slider or box');
    const setValue = async (input: HTMLInputElement, value: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
      await fire(input, 'input', { bubbles: true });
    };
    expect(box.labels?.[0]?.textContent).toBe('Amount to draw, in dollars');
    await setValue(box, '3125.5');
    expect(app.container.textContent).toContain('$7,135.14'); // Owed: $4,009.64 + $3,125.50
    expect(slider.value).toBe('31');
    await setValue(slider, '20');
    expect(box.value).toBe('2,000');
    await setValue(box, '99999');
    expect(app.container.textContent).toContain('$50,009.64'); // Owed: $4,009.64 + all $46,000 available, not $99,999
    expect(slider.value).toBe('460');
    await fire(box, 'focusout');
    expect(box.value).toBe('46,000');
    await setValue(box, '99999999999999999999');
    expect(slider.value).toBe('460');
    await fire(box, 'focusout');
    expect(box.value).toBe('46,000');
  });
  it('hides the typed amount with Hide amounts, like every figure on the card', async () => {
    app = await renderApp(
      <MemoryRouter>
        <DrawSlider loan={loan()} s={summary({ availableCreditCents: 4_600_000 })} />
      </MemoryRouter>,
      { hidden: true },
    );
    const slider = app.container.querySelector<HTMLInputElement>('input[type="range"]');
    const box = app.container.querySelector<HTMLInputElement>('input[type="text"]');
    if (!slider || !box) throw new Error('no slider or box');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(slider, '20');
    await fire(slider, 'input', { bubbles: true });
    expect(box.value).toBe('•••••');
    expect(app.container.textContent).not.toContain('2,000');
  });
  it('links to What if › Buy with the loan, and the draw in dollars when there is one', () => {
    expect(whatIfBuyHref('loan-home-equity', 200_000)).toBe('/what-if?mode=buy&loan=loan-home-equity&spend=2000.00');
    expect(whatIfBuyHref('a b', 599_036)).toBe('/what-if?mode=buy&loan=a+b&spend=5990.36');
    expect(whatIfBuyHref('loan-home-equity', 0)).toBe('/what-if?mode=buy&loan=loan-home-equity');
  });


});
