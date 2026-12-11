import { parseDollars } from '@bitcoin-basis/engine';
import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import type { PriceQuote } from '../../data/price.ts';
import { usePrice } from '../../data/price-provider.tsx';
import { Money } from '../../ui/Amount.tsx';
import { Card } from '../../ui/Card.tsx';
import { MoneyInput } from '../../ui/formatted-inputs.tsx';
import { usePrefs } from '../../ui/prefs.tsx';
import { PriceAge } from '../../ui/PriceFreshness.tsx';
import { MAX_PRICE_CENTS, PriceUnavailable } from '../../ui/PriceProblem.tsx';

/** The price What if plans with: today's, until a price is typed in its Bitcoin price box. */
export interface WhatIfPrice {
  /** Cents per BTC to plan with. Null while there is none (still loading, can't load, or the box holds no price). */
  price: number | null;
  /** A price typed in the box is in use, not today's. */
  custom: boolean;
  /** The box holds something that is not a price. */
  bad: boolean;
  /** Today's quote (live, or the person's own for the session). */
  quote: PriceQuote | null;
  status: 'loading' | 'ok' | 'error';
}

interface Box extends WhatIfPrice {
  /** What is typed in the box; null while it follows today's price. */
  typed: string | null;
  setTyped(text: string | null): void;
}

const WhatIfPriceContext = createContext<Box | null>(null);

/** Whole dollars, as the box shows a price it did not have typed in. */
const dollarsText = (cents: number): string => String(Math.floor(cents / 100));

/** Holds the What if price for Sell, Borrow and Buy, so it stays put while you switch between them. Never stored. */
export function WhatIfPriceProvider({ children }: { children: ReactNode }) {
  const { quote, status } = usePrice();
  const [typed, setTyped] = useState<string | null>(null);
  const value = useMemo<Box>(() => {
    const today = quote?.usdCents ?? null;
    // An empty box goes back to today's price.
    if (typed === null || typed.trim() === '') return { price: today, custom: false, bad: false, quote, status, typed, setTyped };
    const cents = parseDollars(typed);
    const ok = cents !== null && cents > 0 && cents <= MAX_PRICE_CENTS;
    return { price: ok ? cents : null, custom: true, bad: !ok, quote, status, typed, setTyped };
  }, [quote, status, typed]);
  return <WhatIfPriceContext.Provider value={value}>{children}</WhatIfPriceContext.Provider>;
}

/** The box itself, to set what is typed in it (a saved scenario's price). Null outside What if. */
export function useWhatIfPriceBox(): Pick<Box, 'typed' | 'setTyped'> | null {
  return useContext(WhatIfPriceContext);
}

/** The price to plan with. Outside What if (a screen rendered on its own), today's. */
export function useWhatIfPrice(): WhatIfPrice {
  const box = useContext(WhatIfPriceContext);
  const { quote, status } = usePrice();
  return box ?? { price: quote?.usdCents ?? null, custom: false, bad: false, quote, status };
}

/**
 * "Bitcoin price", the first field of each What if mode: today's price to start (live, or the person's own), which you
 * can type over to see Sell, Borrow and Buy at another price. Under it, where the price is from, or today's with a way
 * back to it.
 */
export function WhatIfPriceField() {
  const box = useContext(WhatIfPriceContext);
  const { masked } = usePrefs();
  if (box === null) return null;
  const { typed, setTyped, quote, custom, bad } = box;
  const today = quote?.usdCents ?? null;
  const yours = quote?.source === 'manual';
  const value = typed ?? (today === null ? '' : dollarsText(today));
  let hint: ReactNode = null;
  if (custom && today !== null) {
    hint = (
      <>
        {yours ? 'Your price' : 'Today'}: <Money cents={today} precision="dollars" />
        {' · '}
        <button type="button" onClick={() => setTyped(null)} className="bg-transparent p-0 font-semibold text-link">
          Use {yours ? 'your price' : 'today’s price'}
        </button>
      </>
    );
  } else if (custom) {
    hint = 'Your price for these plans. Not saved.';
  } else if (today !== null) {
    hint = yours ? (
      'Your price. Type another to see these plans at it.'
    ) : (
      <>
        Today’s price
        <PriceAge quote={quote} />. Type another to see these plans at it.
      </>
    );
  }
  return (
    <MoneyInput
      label="Bitcoin price"
      value={value}
      onChange={setTyped}
      onBlur={() => {
        if (typed !== null && typed.trim() === '') setTyped(null);
      }}
      trailing="per BTC"
      masked={masked}
      hint={hint}
      error={bad ? 'Enter the price of one bitcoin in dollars, like 95000.' : null}
    />
  );
}

/** Where a plan would be: the price is still loading, can't load, or the box holds no price. `need`: what the price is for. */
export function NoPrice({ need }: { need: string }) {
  const { status, bad } = useWhatIfPrice();
  if (bad) return <Card className="text-[15px] text-muted">Enter a Bitcoin price to see this plan.</Card>;
  if (status === 'error') return <PriceUnavailable need={need} />;
  return <Card className="text-[15px] text-muted">Getting the price…</Card>;
}
