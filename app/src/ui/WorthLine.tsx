import { maskDigits, nearestDollar } from '../lib/format.ts';
import { cx } from '../lib/cx.ts';
import type { WorthNow } from '../lib/worth-now.ts';
import { Money } from './Amount.tsx';
import { PlainMoney } from './plain-money.tsx';
import { usePrefs } from './prefs.tsx';

/*
 * One way to say what coins did, everywhere in the app: what you paid → what it is worth now, then ▲ or ▼ with the
 * change and the percent. The triangle and the colour say up or down, so no words or signs are needed; screen readers
 * still hear "paid …, now …, up …".
 */

type Precision = 'cents' | 'dollars';

/** A small filled triangle: up for a gain, down for a loss. Sized to the text it sits in. */
export function ChangeIcon({ down = false, className }: { down?: boolean; className?: string | undefined }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 10 9" className={cx('inline-block h-[0.6em] w-[0.66em] flex-none', down && 'rotate-180', className)}>
      <path d="M5 .5 9.5 8.5H.5Z" fill="currentColor" />
    </svg>
  );
}

function ArrowIcon({ className }: { className?: string | undefined }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 14 10" className={cx('inline-block h-[0.7em] w-[1em] flex-none', className)}>
      <path d="M1 5h11M8 1l4 4-4 4" stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function Dollars({ cents, precision, plain }: { cents: number; precision: Precision; plain: boolean }) {
  return plain ? <PlainMoney cents={cents} precision={precision} /> : <Money cents={cents} precision={precision} />;
}

/** `465%`, `under 1%`; digits hidden with the amounts. */
export function percentText(percent: number, masked: boolean): string {
  const text = percent === 0 ? 'under 1%' : `${Math.abs(percent).toLocaleString('en-US')}%`;
  return masked ? maskDigits(text) : text;
}

/**
 * `▲ $4.23 · 465%`, `▼ $18.10 · 17%`, `even`, or `—` with no price. `plain` inside a button or link (no hold-to-peek
 * control nested in another control). `showPercent={false}` where the percent has its own column.
 */
export function Change({
  gainCents,
  percent,
  precision = 'cents',
  plain = true,
  showPercent = true,
  className,
}: {
  gainCents: number | null;
  percent: number | null;
  precision?: Precision;
  plain?: boolean;
  showPercent?: boolean;
  className?: string | undefined;
}) {
  const { masked } = usePrefs();
  if (gainCents === null) return <span className={cx('text-muted', className)}>—</span>;
  if (gainCents === 0) return <span className={cx('text-muted', className)}>even</span>;
  const up = gainCents > 0;
  return (
    <span className={cx('inline-flex items-center gap-[0.35em] whitespace-nowrap font-semibold', up ? 'text-gain' : 'text-loss', className)}>
      <ChangeIcon down={!up} />
      <span>
        <span className="sr-only">{up ? 'up ' : 'down '}</span>
        <Dollars cents={Math.abs(gainCents)} precision={precision} plain={plain} />
        {showPercent && percent !== null ? (
          <>
            <span aria-hidden="true" className="mx-[0.4em] opacity-60">
              ·
            </span>
            <span className="sr-only">, </span>
            {percentText(percent, masked)}
          </>
        ) : null}
      </span>
    </span>
  );
}

/** {@link Change} for a `WorthNow`. */
export function GainWords({ worth, plain = false, precision = 'cents', showPercent = true, className }: { worth: WorthNow; plain?: boolean; precision?: Precision; showPercent?: boolean; className?: string | undefined }) {
  return <Change gainCents={worth.gainCents} percent={worth.percent} precision={precision} plain={plain} showPercent={showPercent} className={className} />;
}

/** `$0.91 → $5.14`: what you paid, muted, then what it is worth now. `—` for now with no price. */
export function PaidToNow({ paidCents, valueCents, precision = 'cents', plain = true, nowWord = 'now', className }: { paidCents: number; valueCents: number | null; precision?: Precision; plain?: boolean; nowWord?: string; className?: string | undefined }) {
  return (
    <span className={cx('inline-flex items-center whitespace-nowrap', className)}>
      <span className="sr-only">Paid </span>
      <span className="text-muted">
        <Dollars cents={paidCents} precision={precision} plain={plain} />
      </span>
      <ArrowIcon className="mx-[0.45em] text-muted" />
      <span className="sr-only">, {nowWord} </span>
      <span className="font-semibold">{valueCents === null ? '—' : <Dollars cents={valueCents} precision={precision} plain={plain} />}</span>
    </span>
  );
}

export interface ShownWorth {
  /** Null when the cost was never logged. */
  paidCents: number | null;
  valueCents: number | null;
  gainCents: number | null;
  percent: number | null;
  /** Exact, to the cent: shown in cents even where the place shows whole dollars (see `smallShown`). */
  cents?: boolean;
}

/** Under this, paid and worth are shown to the cent (`smallShown`). */
export const SMALL_CENTS = 100_00;

/**
 * Whole dollars hide what a small amount did ($3.10 worth $2.59 reads "$3 → $3, even"). When both paid and worth are
 * under $100, the exact figures in cents instead (a difference of under $1 from any whole-dollar total above them);
 * else null. Without a price or a logged cost, null: there is no change to hide.
 */
export function smallShown(w: { costCents: number; valueCents: number | null; gainCents: number | null; percent: number | null }): ShownWorth | null {
  if (w.valueCents === null || w.gainCents === null || Math.abs(w.costCents) >= SMALL_CENTS || Math.abs(w.valueCents) >= SMALL_CENTS) return null;
  return { paidCents: w.costCents, valueCents: w.valueCents, gainCents: w.gainCents, percent: w.percent, cents: true };
}

/** A `WorthNow` as shown: paid, now, change and percent, exactly. */
export function shownOf(w: WorthNow): ShownWorth {
  return { paidCents: w.costCents, valueCents: w.valueCents, gainCents: w.gainCents, percent: w.percent };
}

/**
 * Whole dollars that agree with each other: now cut to the dollar (as `precision="dollars"` shows it, so it matches a
 * big number above it), paid to the nearest dollar, and the change as their difference, so paid + change = now on the
 * screen. Paid is what you paid, whatever the price. Under $1 keeps its cents. `costCents` and `valueCents` may come
 * already whole (parts that add up to a total). No change with no price or no known gain.
 */
export function wholeShown(w: { costCents: number; valueCents: number | null; gainCents: number | null; percent: number | null }): ShownWorth {
  const whole = (c: number): number => (Math.abs(c) < 100 ? c : Math.trunc(c / 100) * 100);
  const paidCents = nearestDollar(w.costCents);
  if (w.valueCents === null || w.gainCents === null) return { paidCents, valueCents: w.valueCents === null ? null : whole(w.valueCents), gainCents: null, percent: null };
  const valueCents = whole(w.valueCents);
  return { paidCents, valueCents, gainCents: valueCents - paidCents, percent: w.percent };
}

/**
 * Paid → now over the change, right-aligned: the figures of one row. With the cost never logged: now, then `Cost not
 * logged`.
 */
export function WorthPair({ shown, precision: asked = 'cents', plain = true, align = 'end', costNote = 'Cost not logged', nowWord = 'now', className, changeClassName }: { shown: ShownWorth; precision?: Precision; plain?: boolean; align?: 'end' | 'center'; costNote?: string | undefined; nowWord?: string; className?: string | undefined; changeClassName?: string | undefined }) {
  const precision: Precision = shown.cents === true ? 'cents' : asked;
  return (
    <span className={cx('flex flex-col gap-1', align === 'end' ? 'items-end text-right' : 'items-center text-center', className)}>
      {shown.paidCents === null ? (
        <span className="font-semibold">{shown.valueCents === null ? '—' : <Dollars cents={shown.valueCents} precision={precision} plain={plain} />}</span>
      ) : (
        <PaidToNow paidCents={shown.paidCents} valueCents={shown.valueCents} precision={precision} plain={plain} nowWord={nowWord} />
      )}
      {shown.paidCents === null ? (
        <span className={cx('text-muted', changeClassName)}>{costNote}</span>
      ) : shown.valueCents === null ? null : (
        <Change gainCents={shown.gainCents} percent={shown.percent} precision={precision} plain={plain} className={changeClassName} />
      )}
    </span>
  );
}

/** A panel's Change value: ▲ or ▼ with the dollars, the percent under it; `even`, or `—` with no price. */
export function ChangeStack({ gainCents, percent, precision = 'cents' }: { gainCents: number | null; percent: number | null; precision?: Precision }) {
  const { masked } = usePrefs();
  if (gainCents === null || gainCents === 0) return <span className="text-muted">{gainCents === 0 ? 'even' : '—'}</span>;
  const up = gainCents > 0;
  return (
    <>
      <span className={cx('inline-flex items-center gap-[0.35em] whitespace-nowrap', up ? 'text-gain' : 'text-loss')}>
        <ChangeIcon down={!up} />
        <span>
          <span className="sr-only">{up ? 'up ' : 'down '}</span>
          <Money cents={Math.abs(gainCents)} precision={precision} />
        </span>
      </span>
      {percent === null ? null : (
        <span className={cx('text-xs font-semibold', up ? 'text-gain' : 'text-loss')}>
          <span className="sr-only">, </span>
          {percentText(percent, masked)}
        </span>
      )}
    </>
  );
}

/** The cell styles of a summary panel, shared with the Holdings hero's panel. */
export const PANEL = {
  cell: 'flex min-w-0 flex-col gap-1 px-3.5 not-first:border-l not-first:border-line',
  dt: 'text-[11px] font-medium text-muted',
  dd: 'm-0 text-[15px] font-semibold leading-tight',
};

/**
 * The summary panel: Paid · Worth now · Change (the percent under it). `showWorth={false}` under a big number that
 * already says what it is worth.
 */
export function WorthSummary({ shown, precision: asked = 'cents', showWorth = true, showPaid = true, label = 'What you paid and what it is worth now', className }: { shown: ShownWorth; precision?: Precision; showWorth?: boolean; showPaid?: boolean; label?: string; className?: string | undefined }) {
  const { paidCents, valueCents, gainCents, percent } = shown;
  const precision: Precision = shown.cents === true ? 'cents' : asked;
  const { cell, dt, dd } = PANEL;
  return (
    <dl aria-label={label} className={cx('m-0 grid rounded-[14px] bg-surface-2 py-3', showWorth && showPaid ? 'grid-cols-[1fr_1fr_1.15fr]' : 'grid-cols-[1fr_1.3fr]', className)}>
      {showPaid ? (
        <div className={cell}>
          <dt className={dt}>Paid</dt>
          <dd className={dd}>{paidCents === null ? <span className="text-muted">Not logged</span> : <Money cents={paidCents} precision={precision} />}</dd>
        </div>
      ) : null}
      {showWorth ? (
        <div className={cell}>
          <dt className={dt}>Worth now</dt>
          <dd className={dd}>{valueCents === null ? '—' : <Money cents={valueCents} precision={precision} />}</dd>
        </div>
      ) : null}
      <div className={cell}>
        <dt className={dt}>Change</dt>
        <dd className={cx(dd, 'flex flex-col gap-1')}>
          <ChangeStack gainCents={gainCents} percent={percent} precision={precision} />
        </dd>
      </div>
    </dl>
  );
}
