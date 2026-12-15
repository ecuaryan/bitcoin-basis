import { dayChangeTenthsPercent } from '../data/price.ts';
import { usePrice } from '../data/price-provider.tsx';
import { cx } from '../lib/cx.ts';
import { formatMoney } from '../lib/format.ts';
import { PriceAge, PriceRefreshButton, usePriceRefresh } from './PriceFreshness.tsx';
import { RefreshIcon } from './more-icons.tsx';
import { ChangeIcon } from './WorthLine.tsx';

/**
 * Today's Bitcoin price, on every screen: a chip in the phone's top bar (`PriceChip`) and a card under the brand in the
 * desktop sidebar (`PriceCard`). The market price is public, so it shows even with amounts hidden. A typed-in price
 * says it is yours; an old one says when it is from.
 */

/** The 24-hour change: an arrow and color by its sign; one that rounds to 0.0% is plain (`0.0% in 24h`). */
export function DayChange({ tenths, short = false, className }: { tenths: number; short?: boolean; className?: string | undefined }) {
  const text = `${(Math.abs(tenths) / 10).toFixed(1)}%${short ? '' : ' in 24h'}`;
  if (tenths === 0) return <span className={cx('text-muted', className)}>{text}</span>;
  return (
    <span className={cx('inline-flex items-center gap-[0.35em]', tenths > 0 ? 'text-gain' : 'text-loss', className)}>
      <ChangeIcon down={tenths < 0} />
      <span>
        <span className="sr-only">{tenths > 0 ? 'Up ' : 'Down '}</span>
        {text}
        {short ? <span className="sr-only"> in 24 hours</span> : null}
      </span>
    </span>
  );
}

/**
 * The price of one Bitcoin in the desktop sidebar's card: the price, when it is from if not current, and the change over the
 * past 24 hours beside a small refresh button. `—` with no price (the panel then says why, below it); a typed-in price
 * says it is yours. A failed refresh keeps the price it had.
 */
export function PriceNow() {
  const { quote, status } = usePrice();
  if (quote === null) return <span className={status === 'error' ? undefined : 'text-[13px] font-normal text-muted'}>{status === 'error' ? '—' : 'Getting the price…'}</span>;
  if (quote.source === 'manual') {
    return (
      <>
        {formatMoney(quote.usdCents, { precision: 'dollars' })}
        <span className="text-xs font-medium text-amber">Your price</span>
      </>
    );
  }
  const tenths = dayChangeTenthsPercent(quote);
  return (
    <>
      {/* The market price, public: shown even with amounts hidden, as before. */}
      {formatMoney(quote.usdCents, { precision: 'dollars' })}
      <PriceAge quote={quote} alone className="text-xs font-medium" />
      {/* The change and the button stay together, so the button never sits alone on a line. */}
      <span className="inline-flex items-center gap-x-2.5 whitespace-nowrap text-xs font-medium">
        {tenths === null ? null : <DayChange tenths={tenths} />}
        <PriceRefreshButton />
      </span>
    </>
  );
}

/**
 * Phone top bar: the price over its 24-hour move (or how old it is, or "Your price"), and a refresh icon; a tap anywhere
 * on it refreshes. Two lines, so a seven-figure price still fits beside the three buttons; the second line gives way
 * first (it is cut short before the price is).
 */
export function PriceChip() {
  const { quote, status } = usePrice();
  const { spinning, press } = usePriceRefresh();
  const frame = 'press flex h-11 min-w-0 items-center gap-2 rounded-[14px] border border-line bg-surface pl-3 pr-2.5 text-text';
  if (quote === null) {
    return <span data-price-chip className={cx(frame, 'whitespace-nowrap text-[13px] font-medium text-muted')}>{status === 'error' ? 'No price' : 'Price…'}</span>;
  }
  const tenths = quote.source === 'manual' ? null : dayChangeTenthsPercent(quote);
  return (
    <button type="button" data-price-chip onClick={press} title="Refresh the price" className={frame}>
      <span className="flex min-w-0 flex-col items-start leading-tight">
        <span className="whitespace-nowrap text-[15px] font-bold max-[379px]:text-sm">
          <span className="sr-only">Bitcoin price </span>
          {formatMoney(quote.usdCents, { precision: 'dollars' })}
        </span>
        <span className="max-w-full truncate text-xs font-semibold">
          {quote.source === 'manual' ? (
            <span className="text-amber">Your price</span>
          ) : (
            <>
              <PriceAge quote={quote} alone />
              {tenths === null ? null : <DayChange tenths={tenths} short className="[&:not(:first-child)]:hidden" />}
            </>
          )}
        </span>
      </span>
      <RefreshIcon size={15} aria-hidden="true" className={cx('flex-none text-muted', spinning && 'animate-spin')} />
      <span className="sr-only">. Refresh the price</span>
    </button>
  );
}

/** Desktop sidebar: "Bitcoin price", the price, its 24-hour move and the refresh button. */
export function PriceCard({ className }: { className?: string }) {
  return (
    <section aria-label="Bitcoin price" data-price-chip className={cx('flex flex-col gap-0.5 rounded-[14px] border border-line bg-surface px-3.5 py-2.5', className)}>
      <span className="text-xs text-muted">Bitcoin price</span>
      <span className="flex flex-col items-start gap-0.5 text-lg font-bold">
        <PriceNow />
      </span>
    </section>
  );
}
