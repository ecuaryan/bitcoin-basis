import type { ReactNode } from 'react';
import { HideButton, LockButton, useIsWide } from './AppShell.tsx';
import { BackLink } from './BackLink.tsx';
import { ChevronLeftIcon } from './more-icons.tsx';

/** The square button style of a detail page's back button (and its menu button). */
export const ROUND_BTN = 'press flex no-underline size-11 flex-none items-center justify-center rounded-xl border border-line bg-surface text-soft hover:text-text';

/**
 * The header of every page you open from another (a wallet, a loan, all purchases): back, the title, then Hide amounts
 * and Lock on desktop, as on the main screens, and anything the page adds (a menu button). One size and spacing for all.
 */
export function DetailHeader({ title, sub, after }: { title: string; sub?: ReactNode; after?: ReactNode }) {
  const wide = useIsWide();
  return (
    <header className="flex items-center gap-3">
      <BackLink fallback="/" fallbackLabel="Back to Holdings" className={ROUND_BTN}>
        <ChevronLeftIcon size={18} />
      </BackLink>
      {sub === undefined ? (
        <h1 className="m-0 min-w-0 flex-1 truncate font-display text-[28px] font-semibold leading-tight tracking-tight lg:text-4xl">{title}</h1>
      ) : (
        <div className="flex min-w-0 flex-1 flex-col">
          <h1 className="m-0 truncate font-display text-[28px] font-semibold leading-tight tracking-tight lg:text-4xl">{title}</h1>
          {sub}
        </div>
      )}
      {wide ? <HideButton variant="text" /> : null}
      {wide ? <LockButton variant="text" /> : null}
      {after}
    </header>
  );
}
