import { averageCostPerBtc, type Lot } from '@bitcoin-basis/engine';
import type { ReactNode } from 'react';
import { cx } from '../lib/cx.ts';
import { shortDate } from '../lib/format.ts';
import { TIER_LABEL } from '../lib/origin.ts';
import type { PartKind, WorthNow } from '../lib/worth-now.ts';
import { Amount } from '../ui/Amount.tsx';
import { PlainMoney } from '../ui/plain-money.tsx';
import { Change, percentText } from '../ui/WorthLine.tsx';
import { usePrefs } from '../ui/prefs.tsx';
import { TIER_BG } from './holdings-parts.tsx';
import { Approx } from './loans/loan-parts.tsx';
import { BELOW_STICKY_HEAD, STICKY_HEAD } from '../ui/sticky-head.ts';

/** The purchase-style table shared by the wallet's lots and Holdings' Recently added. */

// One grid for the whole table; every row is a subgrid, so columns line up across rows.
// Narrow (phones, a narrow desktop column): Date · Bitcoin (@ cost per BTC) · Paid · Now (gain, percent).
// Wide (56rem of card and up): Date · Bitcoin · Cost per BTC · Paid · Now · Gain or loss · % · a last column (Term for lots,
// Wallet for purchases), one line each. On narrow cards that last column is the row's third line, beside the percent.
export const TABLE =
  'grid grid-cols-[max-content_repeat(3,minmax(max-content,1fr))] gap-x-2 tabular-nums @min-[56rem]:grid-cols-[max-content_repeat(5,minmax(max-content,1fr))_max-content_minmax(max-content,2fr)] @min-[56rem]:gap-x-4';
export const ROW = 'col-span-full grid grid-cols-subgrid';
// The narrowest phones (under 19.5rem of card) step the figures down a size so every column still fits.
export const MAIN = 'text-[13px] @max-[19.5rem]:text-xs @min-[56rem]:text-sm';
export const SUB = 'text-xs @min-[56rem]:text-[13px]';
export const C = {
  date: 'col-start-1 row-span-2 flex flex-col gap-0.5 @min-[56rem]:row-span-1 @min-[56rem]:flex-row @min-[56rem]:gap-0',
  // What you got (Bitcoin, cost per BTC), then the money side by side: Paid · Now · Gain or loss, as in the summary panels.
  btc: 'col-start-2 row-start-1 text-right',
  perBtc: 'col-start-2 row-start-2 text-right @min-[56rem]:col-start-3 @min-[56rem]:row-start-1',
  paid: 'col-start-3 row-start-1 text-right @min-[56rem]:col-start-4',
  now: 'col-start-4 row-start-1 text-right @min-[56rem]:col-start-5',
  gain: 'col-start-4 row-start-2 justify-end text-right @min-[56rem]:col-start-6 @min-[56rem]:row-start-1',
  pct: 'col-start-4 row-start-3 text-right @min-[56rem]:col-start-7 @min-[56rem]:row-start-1',
  // A line of its own under the gain: across the row when narrow, under Now, the gain and the percent when wide. Never wider than
  // that (w-0 min-w-full), so it can't push a column out.
  interest: 'col-span-full col-start-1 row-start-4 w-0 min-w-full text-right @min-[56rem]:col-span-3 @min-[56rem]:col-start-5 @min-[56rem]:row-start-2',
  tail: 'col-span-3 col-start-1 row-start-3 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 @min-[56rem]:col-span-1 @min-[56rem]:col-start-8 @min-[56rem]:row-start-1',
};
export const WIDE_ONLY = 'hidden @min-[56rem]:inline';
export const NARROW_ONLY = '@min-[56rem]:hidden';

export function tone(cents: number | null): string {
  return cents === null || cents === 0 ? 'text-muted' : cents > 0 ? 'text-gain' : 'text-loss';
}

/** `10%`, `under 1%` in the gain or loss colour (the ▲ or ▼ is on the gain beside it); digits hidden with the amounts. Empty with no percent. */
export function Percent({ worth, className }: { worth: WorthNow; className?: string }) {
  const { masked } = usePrefs();
  const { percent, gainCents } = worth;
  if (percent === null || gainCents === null || gainCents === 0) return null;
  return <span className={cx('whitespace-nowrap font-medium', tone(gainCents), className)}>{percentText(percent, masked)}</span>;
}

/** `▲ $340.12`, `▼ $55.20`, `even`, or `—` with no price. */
export function Gain({ worth, className }: { worth: WorthNow; className?: string }) {
  return <Change gainCents={worth.gainCents} percent={null} showPercent={false} className={className} />;
}

/** Date over year on a phone; one line (`Mar 30, 2026`) when wide. */
export function DateCell({ date, children }: { date: string; children?: ReactNode }) {
  const [monthDay = '', year = ''] = shortDate(date).split(', ');
  return (
    <span className={C.date}>
      <span className={cx(MAIN, 'whitespace-nowrap font-semibold')}>
        {monthDay}
        <span className={WIDE_ONLY}>, {year}</span>
      </span>
      <span className={cx(SUB, NARROW_ONLY, 'text-muted')}>{year}</span>
      {children}
    </span>
  );
}

export function TierTag({ tier }: { tier: Lot['tier'] }) {
  if (tier === 'documented') return null;
  return (
    <span className="flex flex-none items-center gap-1 rounded-md border border-line px-1.5 text-xs font-semibold leading-4 text-soft">
      <span aria-hidden="true" className={cx('size-1.5 rounded-full', TIER_BG[tier])} />
      {TIER_LABEL[tier]}
    </span>
  );
}

/** How received Bitcoin came in (`Income`, `Cash back`, `Gift`), beside the wallet. A purchase has none. */
export function KindTag({ children }: { children: ReactNode }) {
  return <span className="flex-none rounded-md border border-line px-1.5 text-xs font-semibold leading-4 text-soft">{children}</span>;
}

/**
 * `≈ ▲ $481.59 after $108.51 interest`, the line under the gain of coins a loan paid for, the same in every table: what is left
 * of the gain after the interest they have run up so far, paid or not, and how much that interest is.
 */
export function AfterInterest({ afterCents, interestCents, className }: { afterCents: number; interestCents: number; className?: string | undefined }) {
  return (
    <span className={cx('whitespace-nowrap text-xs text-muted', className)}>
      <span className="sr-only">, </span>
      <Approx />
      <Change gainCents={afterCents} percent={null} showPercent={false} className="text-[13px] @min-[56rem]:text-sm" /> after{' '}
      <span className="font-semibold text-text">
        <PlainMoney cents={interestCents} />
      </span>{' '}
      interest
    </span>
  );
}

const LEFT_WORD: Record<PartKind | 'frozen', string> = { sold: 'sold', spent: 'spent', given: 'given away', lost: 'lost', 'closed-out': 'closed out', fees: 'paid in fees', frozen: 'frozen' };

/** `Without 0.0010 0000 given away`: Now and the gain beside it are of the rest. */
function GoneLine({ gone }: { gone: readonly { kind: PartKind | 'frozen'; sats: number }[] }) {
  return (
    <span className="text-xs text-muted">
      <span className="sr-only">, </span>Without{' '}
      {gone.map((g, i) => (
        <span key={g.kind}>
          {i === 0 ? '' : i === gone.length - 1 ? ' and ' : ', '}
          <Amount sats={g.sats} interactive={false} alwaysBtc /> {LEFT_WORD[g.kind]}
        </span>
      ))}
    </span>
  );
}

/** Marks retirement Bitcoin in a list (the one place `retire` blue appears beside the word). */
export function RetirementTag() {
  return (
    <span className="flex flex-none items-center gap-1 rounded-md border border-line px-1.5 text-xs font-semibold leading-4 text-soft">
      <span aria-hidden="true" className="size-1.5 rounded-full bg-retire" />
      Retirement
    </span>
  );
}

/**
 * The column heads (visual only: each cell carries its own screen-reader words). `tail` names the last column; `cost` is
 * Cost where some rows were received, not paid for.
 */
export function PurchaseTableHead({ tail, cost = 'Paid' }: { tail: string; cost?: 'Paid' | 'Cost' }) {
  return (
    <div aria-hidden="true" className={cx(ROW, STICKY_HEAD, 'border-b border-line pb-2 text-xs font-semibold uppercase tracking-[0.06em] text-muted')}>
      <span className="col-start-1">Date</span>
      <span className={C.btc}>Bitcoin</span>
      <span className={cx(C.perBtc, WIDE_ONLY)}>Cost per BTC</span>
      <span className={C.paid}>{cost}</span>
      <span className={C.now}>Now</span>
      <span className="col-span-2 col-start-6 hidden text-right @min-[56rem]:inline">Gain or loss</span>
      <span className="col-start-8 hidden @min-[56rem]:inline">{tail}</span>
    </div>
  );
}

interface CellsProps {
  date: string;
  worth: WorthNow;
  frozen?: boolean;
  /** In place of the worth now and the gain: the coins have left (`Given away`, `Sold`). */
  instead?: string | null;
  /** What of these coins has left, by how; the worth and gain are of the rest. */
  gone?: readonly { kind: PartKind | 'frozen'; sats: number }[];
  tail: ReactNode;
  /** What screen readers hear before the cost. */
  costWord?: 'paid' | 'cost';
  /** False: the cost is not known (a dash), so there is no gain either. */
  costKnown?: boolean;
  /** What a loan has charged for these coins so far: a line under the gain says what is left after it. */
  interestCents?: number;
}

/** One purchase's cells, the same in every purchase table: date, Bitcoin, cost per BTC, paid, now, gain, percent, and the last column. */
export function PurchaseCells({ date, worth, frozen = false, instead = null, gone = [], tail, costWord = 'paid', costKnown = true, interestCents = 0 }: CellsProps) {
  const perBtc = costKnown ? averageCostPerBtc(worth.costCents, worth.sats) : null;
  return (
    <>
      <DateCell date={date} />
      <span className={cx(C.btc, MAIN, 'font-semibold')}>
        <Amount sats={worth.sats} interactive={false} alwaysBtc />
        <span className="sr-only"> BTC</span>
      </span>
      <span className={cx(C.perBtc, SUB, 'whitespace-nowrap text-muted @min-[56rem]:text-soft')}>
        <span aria-hidden="true" className={NARROW_ONLY}>
          @{' '}
        </span>
        <span className="sr-only">, cost per BTC </span>
        {perBtc === null ? '—' : <PlainMoney cents={perBtc} precision="dollars" />}
      </span>
      <span className={cx(C.paid, MAIN)}>
        <span className="sr-only">, {costWord} </span>
        {costKnown ? <PlainMoney cents={worth.costCents} /> : '—'}
      </span>
      {frozen || instead !== null ? (
        <span className={cx(C.now, MAIN, 'text-muted')}>
          <span className="sr-only">, </span>
          {instead ?? 'Frozen'}
        </span>
      ) : (
        <>
          <span className={cx(C.now, MAIN)}>
            <span className="sr-only">, now </span>
            {worth.valueCents === null ? '—' : <PlainMoney cents={worth.valueCents} />}
          </span>
          <Gain worth={worth} className={cx(C.gain, SUB, '@min-[56rem]:text-sm')} />
          <Percent worth={worth} className={cx(C.pct, SUB)} />
          {(interestCents > 0 && worth.gainCents !== null) || gone.length > 0 ? (
            <span className={cx(C.interest, 'flex flex-col items-end gap-0.5')}>
              {interestCents > 0 && worth.gainCents !== null ? <AfterInterest afterCents={worth.gainCents - interestCents} interestCents={interestCents} /> : null}
              {gone.length > 0 ? <GoneLine gone={gone} /> : null}
            </span>
          ) : null}
        </>
      )}
      <span className={cx(C.tail, SUB)}>{tail}</span>
    </>
  );
}

/** A row's button: the whole row opens the purchase. */
export const ROW_BUTTON = cx(ROW, BELOW_STICKY_HEAD, 'min-h-[54px] content-center gap-y-0.5 bg-transparent py-2.5 text-left text-text @min-[56rem]:min-h-12 @min-[56rem]:items-center');
export const ROW_ITEM = cx(ROW, 'border-b border-line-soft last:border-b-0');
