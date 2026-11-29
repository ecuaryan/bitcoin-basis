import { useMemo } from 'react';
import { useLedger } from '../data/ledger-provider.tsx';
import { usePrice } from '../data/price-provider.tsx';
import { buildHoldingsView, type HoldingsView } from '../lib/holdings-view.ts';

/** The Holdings view at the current price. Wallet pages use it too, so a wallet shows the same whole dollars as its row. */
export function useHoldingsView(): { view: HoldingsView } {
  const { state, holdings, today } = useLedger();
  const { quote } = usePrice();
  const priceCents = quote?.usdCents ?? null;
  const view = useMemo(() => buildHoldingsView(state, holdings, priceCents, today), [state, holdings, priceCents, today]);
  return { view };
}
