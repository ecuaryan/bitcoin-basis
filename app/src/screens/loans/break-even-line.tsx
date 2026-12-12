import { breakEvenPath, type BreakEvenPoint, type Loan, type LoanSummary } from '@bitcoin-basis/engine';
import { useId, useMemo } from 'react';
import { useLedger } from '../../data/ledger-provider.tsx';
import { usePrice } from '../../data/price-provider.tsx';
import { cx } from '../../lib/cx.ts';
import { formatMoney, maskDigits, MASKED_PERCENT, shortDate } from '../../lib/format.ts';
import { useChartScrub } from '../../ui/chart-scrub.ts';
import { PlainMoney } from '../../ui/plain-money.tsx';
import { usePrefs } from '../../ui/prefs.tsx';
import { tenthsText, upToDollar } from './keep-it.tsx';
import { Approx } from './loan-parts.tsx';

const W = 320;
const H = 120;
const MONTH_YEAR = new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const msOf = (date: string) => Date.parse(`${date}T00:00:00Z`);

/** `Today`, or the day it would be paid off. */
const whenText = (p: BreakEvenPoint, first: boolean) => (first ? 'today' : shortDate(p.date));

/** What the price has to do by that day: `10.6% a year from today`, `4.2% above today’s price`, or already there. */
function riseText(p: BreakEvenPoint, price: number | null, masked: boolean): { text: string; good: boolean } | null {
  if (price === null) return null;
  if (price >= p.cents) return { text: 'Today’s price covers it', good: true };
  const pct = (tenths: number) => (masked ? MASKED_PERCENT : `${tenthsText(tenths)}%`);
  if (p.growthPerYearTenths !== null) return { text: `${pct(p.growthPerYearTenths)} a year from today`, good: false };
  if (p.riseNeededTenths !== null) return { text: `${pct(p.riseNeededTenths)} above today’s price`, good: false };
  return null;
}

/**
 * The break-even price from today to the end of the interest-only period, at today's rate with nothing paid down: hover
 * or drag along it to read the price the coins need if the loan were paid off that day. The last point is the "Can you
 * keep it?" card's break-even by then. Today's price is the dashed line (hidden with amounts, as it would give the
 * break-even away). Shown for an open loan with such an end ahead and coins to cover.
 */
export function BreakEvenLine({ loan, s }: { loan: Loan; s: LoanSummary }) {
  const { state, today } = useLedger();
  const price = usePrice().quote?.usdCents ?? null;
  const { masked } = usePrefs();
  const id = useId();
  const path = useMemo(() => breakEvenPath(state, loan.id, price, today), [state, loan.id, price, today]);
  const points = useMemo(() => (path ?? []).map((p) => ({ ms: msOf(p.date), cents: p.cents })), [path]);
  const scrub = useChartScrub(points);
  if (path === null || points.length < 2) return null;

  const first = points[0] as (typeof points)[number];
  const last = points[points.length - 1] as (typeof points)[number];
  const priceLine = masked ? null : price;
  const lo = Math.min(first.cents, priceLine ?? Infinity);
  const hi = Math.max(last.cents, priceLine ?? -Infinity);
  const span = Math.max(1, hi - lo);
  const y = (cents: number) => H * 0.1 + ((hi - cents) / span) * H * 0.8;
  const x = (ms: number) => ((ms - first.ms) / Math.max(1, last.ms - first.ms)) * W;
  const f = (n: number) => n.toFixed(1);
  const line = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${f(x(p.ms))} ${f(y(p.cents))}`).join(' ');

  // Clamped: the line can get shorter under a resting finger or mouse (a sync, or a new day nearer the end).
  const shown = Math.min(scrub.index ?? points.length - 1, points.length - 1);
  const point = path[shown] as BreakEvenPoint;
  const rise = riseText(point, price, masked);
  // Today is the gauge's own figure, to the cent (one figure is never shown two ways on one screen); a day ahead is an
  // estimate, up to the dollar, as the "Can you keep it?" card shows the last point.
  const isToday = shown === 0;
  const approx = !isToday || s.overallResultEstimated;
  const shownCents = isToday ? point.cents : upToDollar(point.cents);
  const money = formatMoney(shownCents, isToday ? {} : { precision: 'dollars' });
  const spoken = `If paid off ${whenText(point, isToday)}: break-even ${approx ? 'about ' : ''}${masked ? maskDigits(money) : money}${rise === null ? '' : `, ${rise.text}`}`;
  const pct = (x(points[shown]?.ms ?? last.ms) / W) * 100;
  const dotTop = (y(point.cents) / H) * 100;

  return (
    <section aria-label="Break-even ahead" className="flex flex-col gap-3 border-t border-line pt-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1" data-testid="break-even-readout">
          <span className="text-xs text-muted @min-[40rem]:text-[13px]">Break-even if paid off {whenText(point, isToday)}</span>
          <span className="font-display text-[22px] font-semibold leading-none tabular-nums">
            {approx ? <Approx /> : null}
            {isToday ? <PlainMoney cents={shownCents} /> : <PlainMoney cents={shownCents} precision="dollars" />}
          </span>
          {rise === null ? null : <span className={cx('text-xs', rise.good ? 'text-gain' : 'text-soft')}>{rise.text}</span>}
        </div>
        <span className="flex-none text-right text-xs leading-snug text-muted">
          At today’s rate
          <br />
          Interest only
        </span>
      </div>
      <div
        role="slider"
        tabIndex={0}
        aria-label="Break-even by the day it is paid off"
        aria-orientation="horizontal"
        aria-valuemin={0}
        aria-valuemax={points.length - 1}
        aria-valuenow={shown}
        aria-valuetext={spoken}
        data-testid="break-even-line"
        className="relative touch-pan-y select-none rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
        {...scrub.handlers}
      >
        <svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true" focusable="false" className="block">
          {priceLine === null ? null : (
            // Between the line and today's price: green where today's price would cover it, red where it would not.
            <>
              <defs>
                <clipPath id={`${id}-short`}>
                  <rect x="0" y="0" width={W} height={y(priceLine)} />
                </clipPath>
                <clipPath id={`${id}-over`}>
                  <rect x="0" y={y(priceLine)} width={W} height={H} />
                </clipPath>
              </defs>
              <path d={`${line} L${W} ${f(y(priceLine))} L0 ${f(y(priceLine))} Z`} fill="#F4524D" fillOpacity={0.14} clipPath={`url(#${id}-short)`} />
              <path d={`${line} L${W} ${f(y(priceLine))} L0 ${f(y(priceLine))} Z`} fill="#5BD68F" fillOpacity={0.14} clipPath={`url(#${id}-over)`} />
            </>
          )}
          {priceLine === null ? null : (
            <path d={`M0 ${f(y(priceLine))} L${W} ${f(y(priceLine))}`} stroke="#F7931A" strokeWidth={1.2} strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
          )}
          <path d={line} fill="none" stroke="#E8E4DD" strokeWidth={2.2} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        </svg>
        <div aria-hidden="true" className="pointer-events-none absolute inset-0">
          {scrub.index === null ? null : <div className="absolute inset-y-0 w-px bg-soft/60" style={{ left: `${pct}%` }} />}
          <div className="absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-bg bg-text" style={{ left: `${pct}%`, top: `${dotTop}%` }} />
          {priceLine === null ? null : (
            <span className="absolute left-0 -translate-y-full pb-0.5 text-[11px] leading-none text-accent" style={{ top: `${(y(priceLine) / H) * 100}%` }}>
              Price now
            </span>
          )}
        </div>
      </div>
      <div aria-hidden="true" className="-mt-1 flex justify-between text-xs text-muted">
        <span>Today</span>
        <span>{MONTH_YEAR.format(last.ms)}</span>
      </div>
    </section>
  );
}
