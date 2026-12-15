import { useEffect, useState } from 'react';
import { PriceProvider, usePrice } from '../../data/price-provider.tsx';
import { BitcoinPriceCard } from '../BitcoinPrice.tsx';
import { useMediaQuery } from '../../ui/motion.ts';
import { PullToSync } from '../../ui/PullToSync.tsx';

/** From here the chart and its range buttons are laid out as on a desktop (Tailwind's `sm`, which the screens around it use). */
const WIDE = '(min-width: 640px)';

/** The chart's height: Holdings' own, or as tall as fits with the screen's main button still in view. */
const TALLEST = 210;
const TALLEST_WIDE = 280;
const SHORTEST = 110;

/**
 * How tall the chart can be with `rest` px of the screen around it. On a phone it is worked out again only when the
 * width changes (it was turned): a browser bar sliding away while scrolling must not resize the chart under a finger.
 */
function useChartHeight(rest: number, wide: boolean): number {
  const [size, setSize] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }));
  useEffect(() => {
    const onResize = () => {
      const { innerWidth: width, innerHeight: height } = window;
      setSize((s) => (s.width === width && (!wide || s.height === height) ? s : { width, height }));
    };
    window.addEventListener('resize', onResize);
    onResize(); // the window may have changed while this was being drawn
    return () => window.removeEventListener('resize', onResize);
  }, [wide]);
  return Math.round(Math.min(wide ? TALLEST_WIDE : TALLEST, Math.max(SHORTEST, size.height - rest)));
}

/**
 * Holdings' Bitcoin price chart, on the screens before sign-in: the market price is public, so reading it takes no
 * unlocking. It keeps its own live price, asked for only while it is on screen (the app's own price waits for records
 * to value). Nothing about the person or their records is in it. `rest`: the height of everything else on the screen, on a
 * phone; `restWide`: from 640px. It is always as wide as the window.
 */
export function PublicPrice({ rest, restWide }: { rest: number; restWide: number }) {
  const { service } = usePrice();
  const wide = useMediaQuery(WIDE);
  const height = useChartHeight(wide ? restWide : rest, wide);
  return (
    <PriceProvider service={service}>
      <PullToSync signedIn={false} />
      <BitcoinPriceCard wide={wide} height={height} refresh />
    </PriceProvider>
  );
}
