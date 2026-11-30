// @vitest-environment happy-dom
import { holdings, replay, type Entry } from '@bitcoin-basis/engine';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildHoldingsView } from '../lib/holdings-view.ts';
import { heldLabel } from '../lib/format.ts';
import { renderApp, type Rendered } from '../test/render.tsx';
import { HeroSummary, heroFigures, RetirementFigures } from './holdings-parts.tsx';

const TZ = 'America/Boise';
const PRICE = 10_000_000; // $100,000 per BTC
const base: Entry[] = [
  { id: 'w1', kind: 'wallet', at: '2024-01-01T00:00:00Z', tz: TZ, wallet: 'ex', name: 'Exchange', type: 'exchange', defaultProof: '' },
  { id: 'w2', kind: 'wallet', at: '2024-01-01T00:00:00Z', tz: TZ, wallet: 'ira', name: 'My IRA', type: 'retirement', defaultProof: '' },
  { id: 'b1', kind: 'buy', at: '2024-02-01T19:00:00Z', tz: TZ, wallet: 'ex', sats: 50_000_000, costCents: 2_000_000, tier: 'documented' },
];
const ira: Entry[] = [
  { id: 'r1', kind: 'retirement-buy', at: '2024-03-01T19:00:00Z', tz: TZ, wallet: 'ira', sats: 10_000_000, costCents: 500_000 },
  { id: 's1', kind: 'retirement-snapshot', at: '2024-04-01T19:00:00Z', tz: TZ, wallet: 'ira', sats: 12_000_000 },
];
const viewOf = (entries: Entry[]) => {
  const state = replay(entries);
  return buildHoldingsView(state, holdings(state), PRICE, '2026-11-20');
};

let app: Rendered | null = null;
beforeEach(() => window.localStorage.clear());
afterEach(() => {
  app?.unmount();
  app = null;
});
const text = () => app?.container.textContent ?? '';

// Taxable 0.5 BTC cost $20,000, worth $50,000; retirement 0.1 BTC cost $5,000, worth $10,000; at $100,000 per BTC.
describe('Hero: all your Bitcoin', () => {
  it('is taxable plus retirement when a retirement wallet holds coins', () => {
    expect(heroFigures(viewOf([...base, ...ira]))).toEqual({ all: true, label: 'All your Bitcoin is worth', region: 'What all your Bitcoin is worth', worthCents: 6_000_000, sats: 60_000_000 });
  });
  it('stays the taxable figures without retirement coins', () => {
    expect(heroFigures(viewOf(base))).toEqual({ all: false, label: 'Your Bitcoin is worth', region: 'What your Bitcoin is worth', worthCents: 5_000_000, sats: 50_000_000 });
  });
  const summary = () => [...(app?.container.querySelectorAll('dt, dd') ?? [])].map((d) => d.textContent);
  const at = { priceCents: 10_000_000 };
  it('under all your Bitcoin: what you paid and the change, in whole dollars that add up to it; then one Bitcoin', async () => {
    app = await renderApp(<HeroSummary view={viewOf([...base, ...ira])} />, at);
    // $25,000 for 0.6 BTC is $41,666.67 per BTC.
    expect(summary()).toEqual(['Paid', '$25,000', 'Change', 'up $35,000, 140%', 'Average cost', '$41,666 per BTC', 'Price now', '$100,000']);
  });
  it('without retirement coins: the taxable total and the taxable average', async () => {
    app = await renderApp(<HeroSummary view={viewOf(base)} />, at);
    expect(summary()).toEqual(['Paid', '$20,000', 'Change', 'up $30,000, 150%', 'Average cost', '$40,000 per BTC', 'Price now', '$100,000']);
  });
  it('only the price row while some retirement cost is not logged, or with no price', async () => {
    const roth: Entry[] = [
      { id: 'w3', kind: 'wallet', at: '2024-01-01T00:00:00Z', tz: TZ, wallet: 'roth', name: 'Roth', type: 'retirement', defaultProof: '' },
      { id: 's2', kind: 'retirement-snapshot', at: '2024-04-01T19:00:00Z', tz: TZ, wallet: 'roth', sats: 5_000_000 },
    ];
    app = await renderApp(<HeroSummary view={viewOf([...base, ...ira, ...roth])} />, at);
    expect(summary()).toEqual(['Average cost', 'Some cost not logged', 'Price now', '$100,000']);
    app.unmount();
    const state = replay(base);
    app = await renderApp(<HeroSummary view={buildHoldingsView(state, holdings(state), null, '2026-11-20')} />, at);
    expect(summary()).toEqual(['Average cost', '$40,000 per BTC', 'Price now', '$100,000']);
  });
});

describe('Retirement half of Taxable and retirement', () => {
  const show = async (entries: Entry[], hidden = false) => {
    app = await renderApp(
      <MemoryRouter>
        <RetirementFigures view={viewOf(entries)} />
      </MemoryRouter>,
      hidden ? { hidden: true } : {},
    );
  };
  it('gives its BTC, gain, paid and worth in whole dollars, and each account links to its wallet', async () => {
    await show([...base, ...ira]);
    expect(text()).toContain('Retirement0.1000 BTC · kept apart from tax');
    expect(text()).toContain('Gain$5,000100%');
    expect(text()).toContain('Paid$5,000Worth now$10,000');
    expect(text()).not.toMatch(/\$5,000\.00/);
    expect(app?.container.querySelector('a')?.getAttribute('href')).toBe('/wallet/ira');
    expect(text()).toContain('My IRA');
    expect(text()).toContain('Paid $5,000, now $10,000up $5,000·, 100%');
    expect(text()).toContain('Balance note differs');
    expect(app?.container.querySelectorAll('.bg-retire')).toHaveLength(1);
    expect(app?.container.querySelectorAll('.bg-cream')).toHaveLength(0);
  });
  it('with an account that has balance notes only: no gain, says the cost is missing, and lists every account', async () => {
    const roth: Entry[] = [
      { id: 'w3', kind: 'wallet', at: '2024-01-01T00:00:00Z', tz: TZ, wallet: 'roth', name: 'Roth', type: 'retirement', defaultProof: '' },
      { id: 's2', kind: 'retirement-snapshot', at: '2024-04-01T19:00:00Z', tz: TZ, wallet: 'roth', sats: 5_000_000 },
    ];
    await show([...base, ...ira, ...roth]);
    expect(text()).not.toContain('Gain$');
    expect(text()).toContain('PaidSome cost not logged');
    expect(text()).toContain('Gain counts only coins with a logged cost.');
    expect([...(app?.container.querySelectorAll('a') ?? [])].map((x) => x.getAttribute('href'))).toEqual(['/wallet/ira', '/wallet/roth']);
    expect(text()).toContain('$5,000Cost not logged');
  });
  it('is not shown without retirement coins', async () => {
    await show([...base, { id: 's0', kind: 'retirement-snapshot', at: '2024-04-01T19:00:00Z', tz: TZ, wallet: 'ira', sats: 0 }]);
    expect(text()).toBe('');
  });
  it('hides every amount and percent with hide amounts on', async () => {
    const view = viewOf([...base, ...ira]);
    app = await renderApp(
      <MemoryRouter>
        <HeroSummary view={view} row />
        <RetirementFigures view={view} />
      </MemoryRouter>,
      { hidden: true },
    );
    // The market price is public and stays (as it always has); none of your amounts do.
    expect(text()).toContain('$94,812');
    expect(text().replace('$94,812', '')).not.toMatch(/\$\d/);
    expect(text()).not.toMatch(/\d\.\d{4}/);
    expect(text()).not.toContain('%');
    expect(text()).toContain('Paid');
    expect(text()).toContain('Retirement');
  });
});

describe('heldLabel', () => {
  it('whole units, toward zero', () => {
    expect([0, 1, 59, 60, 61, 364, 365, 400, 730].map(heldLabel)).toEqual(['Bought today', 'Held 1 day', 'Held 59 days', 'Held 60 days', 'Held 2 months', 'Held 11 months', 'Held 1 year', 'Held 1 yr 1 mo', 'Held 2 years']);
  });
});
