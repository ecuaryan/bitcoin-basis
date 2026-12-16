import { cx } from '../lib/cx.ts';
import { BitcoinLogo } from './bitcoin-logo.tsx';

/**
 * Something is on its way: the Bitcoin coin turning over a few words. It fades in after a moment, so what comes quickly
 * never flashes it. (Reduced motion: the coin stands still; the words say it.)
 */
export function LoadingCoin({ text, className }: { text: string; className?: string }) {
  return (
    <div role="status" className={cx('flex animate-fade-in flex-col items-center justify-center gap-3 text-xs text-muted [animation-delay:200ms] [animation-fill-mode:both]', className)}>
      <span aria-hidden="true" className="block animate-coin-spin rounded-full">
        <BitcoinLogo size={32} />
      </span>
      {text}
    </div>
  );
}
