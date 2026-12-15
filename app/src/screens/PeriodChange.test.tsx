// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { LedgerProvider } from '../data/ledger-provider.tsx';
import { createMemoryStore } from '../data/memory-store.ts';
import { PriceProvider } from '../data/price-provider.tsx';
import type { PastPrice, PriceQuote, PriceService } from '../data/price.ts';
import { periodStartMs } from '../lib/period-change.ts';
import { PrefsProvider } from '../ui/prefs.tsx';
import { PeriodChangeLine } from './PeriodChange.tsx';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const HOUR = 3_600_000;
const T0 = Date.parse('2026-12-15T15:20:00Z');
const hourOf = (nowMs: number) => periodStartMs('1M', nowMs) / 1000;
let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  window.localStorage.clear();
});

describe('the change over a month, as the hours pass', () => {
  it('a new hour keeps the figure up until its price is in, or while it can\'t be had; with none for a day there is no figure', async () => {
    let nowMs = T0;
    const asked = new Map<number, { resolve: (p: PastPrice) => void; reject: (e: Error) => void }[]>();
    const service: PriceService = {
      current: () => Promise.resolve<PriceQuote>({ usdCents: 4_500_000, prevDayUsdCents: null, fetchedAt: nowMs, asOf: nowMs, stale: false, source: 'live' }),
      historical: (sec) => new Promise((resolve, reject) => asked.set(sec, [...(asked.get(sec) ?? []), { resolve, reject }])),
    };
    document.body.innerHTML = '<div id="root"></div>';
    root = createRoot(document.getElementById('root') as HTMLElement);
    await act(async () =>
      root?.render(
        <PrefsProvider>
          <LedgerProvider store={createMemoryStore()}>
            <PriceProvider service={service}>
              <PeriodChangeLine worthNowCents={1_000_000} wide />
            </PriceProvider>
          </LedgerProvider>
        </PrefsProvider>,
      ),
    );
    const month = [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find((r) => r.textContent === '1M');
    await act(async () => month?.click());
    const line = () => document.querySelector('p');
    const loading = () => document.querySelector('[aria-label="Getting the price"]') !== null;
    const newQuote = async (at: number) => {
      nowMs = at;
      await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
    };

    expect(loading()).toBe(true);
    await act(async () => asked.get(hourOf(T0))?.[0]?.resolve({ cents: 6_000_000 }));
    expect(line()?.textContent).toContain('10,000');

    // The next hour: asked for, and meanwhile the figure stays.
    await newQuote(T0 + HOUR);
    expect(asked.get(hourOf(T0 + HOUR))).toHaveLength(1);
    expect(loading()).toBe(false);
    expect(line()?.textContent).toContain('10,000');

    // It can't be had for now: the figure still stays, while it is tried again.
    await act(async () => asked.get(hourOf(T0 + HOUR))?.[0]?.reject(new Error('down')));
    expect(line()?.textContent).toContain('10,000');
    await newQuote(T0 + HOUR + 60_000);
    expect(asked.get(hourOf(T0 + HOUR))).toHaveLength(2);
    expect(line()?.textContent).toContain('10,000');

    // More than a day on with no price: no figure, and still none (not a blinking bar) while it is tried again.
    const later = T0 + 26 * HOUR;
    await newQuote(later);
    await act(async () => asked.get(hourOf(later))?.[0]?.reject(new Error('down')));
    expect(line()?.textContent).toContain('—');
    await newQuote(later + 60_000);
    expect(asked.get(hourOf(later))).toHaveLength(2);
    expect(loading()).toBe(false);
    expect(line()?.textContent).toContain('—');
    await act(async () => asked.get(hourOf(later))?.[1]?.resolve({ cents: 6_000_000 }));
    expect(line()?.textContent).toContain('10,000');
  });
});
