import type { ButtonHTMLAttributes } from 'react';
import { cx } from '../lib/cx.ts';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';

const VARIANTS: Record<ButtonVariant, string> = {
  primary: 'bg-accent text-bg font-bold hover:bg-amber active:brightness-95',
  secondary: 'bg-surface text-text border border-line font-semibold hover:bg-surface-2',
  ghost: 'bg-transparent text-soft font-semibold hover:bg-surface hover:text-text',
  /** A secondary button for removing something (always followed by a confirm that says what happens). */
  danger: 'bg-surface text-loss border border-line font-semibold hover:bg-surface-2',
};

/**
 * `normal`: 44px, for actions inside a card. `big`: 56px, the one size for a sheet's footer and a page's main actions;
 * a big primary button carries the orange glow.
 */
export type ButtonSize = 'normal' | 'big';

const SIZES: Record<ButtonSize, string> = {
  normal: 'min-h-11 rounded-xl text-[15px]',
  big: 'min-h-14 rounded-[18px] text-[17px]',
};
const GLOW = 'shadow-[0_10px_30px_rgba(247,147,26,0.35)]';

/** 44px minimum touch target. Primary is the one orange button on a screen. */
export function buttonClasses(variant: ButtonVariant = 'secondary', extra?: string, size: ButtonSize = 'normal'): string {
  return cx('press inline-flex items-center justify-center gap-2 px-4 disabled:cursor-not-allowed disabled:opacity-50', SIZES[size], VARIANTS[variant], size === 'big' && variant === 'primary' && GLOW, extra);
}

export function Button({ variant = 'secondary', size = 'normal', className, type = 'button', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; size?: ButtonSize }) {
  return <button type={type} className={buttonClasses(variant, className, size)} {...rest} />;
}
