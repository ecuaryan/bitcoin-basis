import { useId } from 'react';
import type { ChartLine } from '../data/price-chart.ts';
import type { PricePoint } from '../data/price-history.ts';
import { cx } from '../lib/cx.ts';
import { formatMoney } from '../lib/format.ts';
import type { useChartScrub } from './chart-scrub.ts';

/** The line stops this far (px) short of the touch area on each side, so a finger reaches its ends away from the screen's edge. */
export const CHART_INSET = 16;
/** Room (px) above the high and below the low for their prices, so neither ever covers the line. */
const LABEL_ROOM = 28;

/**
 * One range of the Bitcoin price: the line, with its high and low always priced at the points themselves, and a dot where
 * it is now. While scrubbing, a hair line and dot mark the point and the line after it fades. Hand-rolled SVG like
 * `PriceChart`; what a point says is the caller's (its readout and `valueText`).
 */
export function RangeChart({ line, scrub, shown, height, label, valueText }: { line: ChartLine; scrub: ReturnType<typeof useChartScrub>; shown: number; height: number; label: string; valueText: string }) {
  const id = useId();
  const { points, highIndex, lowIndex } = line;
  const first = points[0] as PricePoint;
  const last = points[points.length - 1] as PricePoint;
  const high = points[highIndex] as PricePoint;
  const low = points[lowIndex] as PricePoint;
  const W = 1000;
  const x = (ms: number) => ((ms - first.ms) / Math.max(1, last.ms - first.ms)) * W;
  // A range that never moved is a flat line across the middle.
  const y = (cents: number) => LABEL_ROOM + (high.cents === low.cents ? 0.5 : (high.cents - cents) / (high.cents - low.cents)) * (height - 2 * LABEL_ROOM);
  const path = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(p.ms).toFixed(1)} ${y(p.cents).toFixed(1)}`).join(' ');
  const at = (p: PricePoint) => ({ left: `${x(p.ms) / (W / 100)}%`, top: `${y(p.cents)}px` });
  const scrubbing = scrub.index !== null;
  const point = points[shown] as PricePoint;
  /** Over or under its point, but never past the card's edge. */
  const tag = (p: PricePoint, side: 'above' | 'below') => (
    <span
      data-testid={side === 'above' ? 'range-high' : 'range-low'}
      className={cx('absolute -translate-x-1/2 whitespace-nowrap text-xs font-semibold leading-4 tabular-nums text-soft', side === 'above' ? '-translate-y-[calc(100%+6px)]' : 'translate-y-1.5')}
      style={{ left: `clamp(${26 - CHART_INSET}px, ${x(p.ms) / (W / 100)}%, calc(100% - ${26 - CHART_INSET}px))`, top: `${y(p.cents)}px` }}
    >
      {formatMoney(p.cents, { precision: 'dollars' })}
    </span>
  );
  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-orientation="horizontal"
      aria-valuemin={0}
      aria-valuemax={points.length - 1}
      aria-valuenow={shown}
      aria-valuetext={valueText}
      className="touch-pan-y select-none rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
      style={{ paddingInline: CHART_INSET }}
      {...scrub.handlers}
    >
      <div className="relative">
        <svg width="100%" height={height} viewBox={`0 0 ${W} ${height}`} preserveAspectRatio="none" aria-hidden="true" focusable="false" className="block overflow-visible">
          <defs>
            <linearGradient id={`${id}-fill`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#F7931A" stopOpacity="0.22" />
              <stop offset="1" stopColor="#F7931A" stopOpacity="0" />
            </linearGradient>
            <clipPath id={`${id}-past`}>
              <rect x={-W} y={-height} width={W + (scrubbing ? x(point.ms) : 2 * W)} height={3 * height} />
            </clipPath>
          </defs>
          {scrubbing && <path d={path} fill="none" stroke="#F7931A" strokeOpacity={0.28} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />}
          <g clipPath={`url(#${id}-past)`}>
            <path d={`${path} L${W} ${height} L0 ${height} Z`} fill={`url(#${id}-fill)`} />
            <path d={path} fill="none" stroke="#F7931A" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
          </g>
        </svg>
        <div aria-hidden="true" className="pointer-events-none absolute inset-0">
          {scrubbing && <div data-testid="range-scrub" className="absolute inset-y-0 w-px -translate-x-1/2 bg-soft/60" style={{ left: at(point).left }} />}
          {tag(high, 'above')}
          {tag(low, 'below')}
          <div className="absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-surface bg-accent" style={at(point)} />
        </div>
      </div>
    </div>
  );
}
