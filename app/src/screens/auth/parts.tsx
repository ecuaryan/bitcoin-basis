import type { ButtonHTMLAttributes, CSSProperties, ReactNode } from 'react';
import { Link, type LinkProps } from 'react-router';
import { cx } from '../../lib/cx.ts';
import { InfoIcon } from '../../ui/more-icons.tsx';

/** Full-screen frame for first run and unlock: dark page, soft orange glow, no tabs. */
/**
 * `glowTop: null` turns the page glow off (for screens that center a glow behind their own content). `wide`: from 1024px,
 * as wide as Holdings, for the price chart; give everything else in it `NARROW`.
 */
export function Frame({ children, glowTop = 60, wide = false, className }: { children: ReactNode; glowTop?: number | null; wide?: boolean; className?: string }) {
  return (
    <div className="relative min-h-dvh overflow-x-clip bg-bg text-text">
      {glowTop !== null && <Glow style={{ top: glowTop }} />}
      <main className={cx('relative mx-auto flex min-h-dvh w-full max-w-[440px] flex-col px-6 pb-8 lg:justify-center', wide && 'lg:max-w-[1188px]', className)}>{children}</main>
    </div>
  );
}

/** The column of buttons and fields inside a `wide` frame: no wider than in a plain one. */
export const NARROW = 'w-full lg:mx-auto lg:max-w-[392px]';

/** Soft orange glow, 520×420, horizontally centered. */
export function Glow({ style, className }: { style?: CSSProperties; className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={cx('pointer-events-none absolute left-1/2 h-[420px] w-[520px] -translate-x-1/2 bg-[radial-gradient(closest-side,rgb(247_147_26/0.22),rgb(247_147_26/0))]', className)}
      {...(style ? { style } : {})}
    />
  );
}

export function LogoMark({ size = 80 }: { size?: number }) {
  return <img src="/icons/logo-mark.webp" width={size} height={size} alt="" fetchPriority="high" decoding="async" className="block flex-none drop-shadow-[0_18px_40px_rgb(247_147_26/0.45)]" />;
}

const BIG = 'press flex w-full items-center justify-center gap-2.5 rounded-[18px] px-4 disabled:cursor-not-allowed disabled:opacity-50';
const PRIMARY = 'min-h-[58px] text-[17px] font-bold bg-accent text-bg no-underline shadow-[0_10px_30px_rgb(247_147_26/0.35)] hover:bg-amber hover:text-bg';
const SECOND = 'min-h-[52px] rounded-2xl border border-line bg-surface text-[15px] font-semibold text-text no-underline hover:bg-surface-2 hover:text-text';

export function BigButton({ variant = 'primary', className, type = 'button', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' }) {
  return <button type={type} className={cx(BIG, variant === 'primary' ? PRIMARY : SECOND, className)} {...rest} />;
}

export function BigLink({ variant = 'primary', className, ...rest }: LinkProps & { variant?: 'primary' | 'secondary' }) {
  return <Link className={cx(BIG, variant === 'primary' ? PRIMARY : SECOND, className)} {...rest} />;
}

/** A quiet text-style button (44px tall) for secondary choices. */
export function TextButton({ className, type = 'button', ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type={type} className={cx('flex min-h-11 items-center justify-center bg-transparent px-2 text-sm quiet-action', className)} {...rest} />;
}

/** Said wherever a recovery code appears. */
export function NotSeedPhrase({ className, tone = 'dark' }: { className?: string; tone?: 'dark' | 'light' }) {
  return (
    <div className={cx('flex items-start gap-2.5', className)}>
      <InfoIcon size={18} strokeWidth={2.2} className={cx('mt-px flex-none', tone === 'dark' ? 'text-amber' : 'text-[#9a4f00]')} />
      <span className={cx('text-[13px] leading-[1.45]', tone === 'dark' ? 'text-soft' : 'text-[#161514]')}>
        <strong className={tone === 'dark' ? 'text-text' : undefined}>This is NOT a Bitcoin seed phrase.</strong> It can&apos;t move Bitcoin. It only opens these records.
      </span>
    </div>
  );
}

export function ErrorLine({ children }: { children: ReactNode }) {
  if (children === null || children === undefined || children === '') return null;
  return (
    <p role="alert" className="m-0 rounded-xl border border-loss/40 bg-loss/10 px-3.5 py-2.5 text-[13px] leading-[1.45] text-loss">
      {children}
    </p>
  );
}

/** The recovery code in its six groups of five, numbered. */
export function CodeGroups({ code }: { code: string }) {
  const groups = code.split('-');
  return (
    <ol aria-label="Recovery code, six groups of five" className="m-0 grid list-none grid-cols-2 gap-2.5 p-0">
      {groups.map((g, i) => (
        <li key={i} className="flex min-h-[50px] items-center gap-2.5 rounded-xl bg-bg px-3">
          <span aria-hidden="true" className="w-3 text-xs font-semibold text-soft">
            {i + 1}
          </span>
          <span className="sr-only">Group {i + 1}: </span>
          <span className="font-display text-[21px] font-semibold tracking-[0.1em]">{g}</span>
        </li>
      ))}
    </ol>
  );
}

/** Where group `n` sits in the code: six blocks, that one lit. A picture for "group 4"; the words say it too. */
export function GroupMap({ n }: { n: number }) {
  return (
    <span aria-hidden="true" className="flex items-center justify-center gap-1.5">
      {[1, 2, 3, 4, 5, 6].map((i) => (
        <span
          key={i}
          className={i === n ? 'flex h-6 w-9 items-center justify-center rounded-md bg-accent text-xs font-bold text-bg' : 'flex h-6 w-9 items-center justify-center rounded-md border border-line text-xs text-muted'}
        >
          {i}
        </span>
      ))}
    </span>
  );
}
