import { useEffect, useState } from 'react';
import { PriceProvider, usePrice } from '../../data/price-provider.tsx';
import { BitcoinPriceCard } from '../BitcoinPrice.tsx';
import { useIsWide } from '../../ui/AppShell.tsx';

/** The chart's height: as tall as fits with the screen's main button still in view, within these. */
const TALLEST = 210;
const SHORTEST = 110;

/**
 * How tall the chart can be with `rest` px of the screen around it. Worked out again only when the width changes (the
 * phone was turned): a browser bar sliding away while scrolling must not resize the chart under a finger.
 */
function useChartHeight(rest: number): number {
  const [size, setSize] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }));
  useEffect(() => {
    const onResize = () => setSize((s) => (s.width === window.innerWidth ? s : { width: window.innerWidth, height: window.innerHeight }));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return Math.round(Math.min(TALLEST, Math.max(SHORTEST, size.height - rest)));
}

/**
 * Holdings' Bitcoin price chart, on the screens before sign-in: the market price is public, so reading it takes no
 * unlocking. It keeps its own live price, asked for only while it is on screen (the app's own price waits for records
 * to value). Nothing about the person or their records is in it.
 */
export function PublicPrice({ rest }: { rest: number }) {
  const { service } = usePrice();
  const wide = useIsWide();
  const height = useChartHeight(rest);
  return (
    <PriceProvider service={service}>
      <BitcoinPriceCard wide={wide} height={height} />
    </PriceProvider>
  );
}
