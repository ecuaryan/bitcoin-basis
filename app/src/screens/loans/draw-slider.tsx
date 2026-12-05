import { monthlyInterest, type Loan, type LoanSummary } from '@bitcoin-basis/engine';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { usePrice } from '../../data/price-provider.tsx';
import { Amount, Money } from '../../ui/Amount.tsx';
import { Card } from '../../ui/Card.tsx';
import { ArrowRightIcon } from '../../ui/icons.tsx';
import { SectionHeader } from '../../ui/SectionHeader.tsx';
import { Approx } from './loan-parts.tsx';

/** The slider moves in $100 steps; its last step is all of what is available, to the cent. */
const STEP_CENTS = 100_00;

/** What if › Buy paid with this loan, with the draw as the amount when there is one (else What if's own amount). */
export function whatIfBuyHref(loanId: string, drawCents: number): string {
  const q = new URLSearchParams({ mode: 'buy', loan: loanId });
  if (drawCents > 0) q.set('spend', (drawCents / 100).toFixed(2));
  return `/what-if?${q.toString()}`;
}

/** What a draw buys at this price: rounded down to whole sats, as What if › Buy does (never more than the money buys). */
export function satsFor(drawCents: number, priceCents: number): number {
  return Number((BigInt(drawCents) * 100_000_000n) / BigInt(priceCents));
}

/**
 * "If you draw more": slide from nothing to all of what is available and see what is owed, the monthly interest and
 * what is left to draw change as it moves (today's rate, the loan's day count), and about how much bitcoin it would buy at
 * today's price. Only for looking: nothing is saved.
 * Shown for an open loan with a credit limit and something left to draw.
 */
export function DrawSlider({ loan, s }: { loan: Loan; s: LoanSummary }) {
  const [steps, setSteps] = useState(0);
  const price = usePrice().quote?.usdCents ?? null;
  const available = s.availableCreditCents;
  if (loan.closed || available === null || available <= 0) return null;
  const max = Math.ceil(available / STEP_CENTS);
  const draw = Math.min(available, Math.min(steps, max) * STEP_CENTS);
  const owedAfter = s.principalOwedCents + draw;
  const monthlyAfter = monthlyInterest(owedAfter, s.aprMillionths, loan.dayCount);
  const drawing = draw > 0;
  return (
    <Card as="section" aria-label="If you draw more" className="flex flex-col gap-3">
      <SectionHeader title="If you draw more" right={<span className="text-xs text-muted">Nothing is saved</span>} className="-mt-2" />
      {/* A fixed height, so the card does not grow the moment the slider moves. */}
      <div className="h-7 font-display text-[28px] font-semibold leading-none tracking-[-0.01em] tabular-nums" aria-live="polite">
        {drawing ? (
          <>
            {/* Whole dollars, as the slider moves in $100 steps; cents only if the last step has some. */}
            <Money cents={draw} precision={draw % 100 === 0 ? 'dollars' : 'cents'} /> <span className="text-base font-medium leading-none text-muted">more</span>
          </>
        ) : (
          <span className="text-base font-medium leading-none text-muted">Slide below to try a draw</span>
        )}
      </div>
      <dl className="m-0 flex flex-col text-[14px] leading-5 tabular-nums">
        <Row label="Owed" now={<Money cents={s.principalOwedCents} />} after={drawing ? <Money cents={owedAfter} /> : null} />
        <Row
          label="Monthly interest"
          now={
            <>
              <Approx />
              <Money cents={s.monthlyInterestCents} />
            </>
          }
          after={
            drawing ? (
              <>
                <Approx />
                <Money cents={monthlyAfter} />
              </>
            ) : null
          }
        />
        <Row label="Available" now={<Money cents={available} />} after={drawing ? <Money cents={available - draw} /> : null} />
        {/* Always there (a dash until there is a draw and a price), so the card keeps its height. */}
        <div className="flex items-baseline justify-between gap-4 pt-2.5">
          <dt className="text-soft">Would buy</dt>
          <dd className="m-0 text-right font-semibold">
            {drawing && price !== null && price > 0 ? (
              <>
                <Approx />
                <Amount sats={satsFor(draw, price)} showUnit alwaysBtc interactive={false} />
              </>
            ) : (
              <span className="font-normal text-muted">—</span>
            )}
          </dd>
        </div>
      </dl>
      {/* Under the figures, so a thumb on it does not cover them. */}
      <input
        type="range"
        aria-label="Amount to draw"
        aria-valuetext={drawing ? `${(draw / 100).toFixed(2)} dollars more` : 'Nothing more'}
        min={0}
        max={max}
        step={1}
        value={Math.min(steps, max)}
        onChange={(e) => setSteps(Number(e.target.value))}
        className="h-7 w-full accent-accent"
      />
      {/* Always there, so nothing moves: average cost, break-even and holdings live on What if › Buy. */}
      <Link to={whatIfBuyHref(loan.id, draw)} className="self-start text-[13px] font-semibold text-link">
        More in What if
      </Link>
    </Card>
  );
}

/** One figure: today's, then (while sliding) an arrow and what it would be, in bold. */
function Row({ label, now, after }: { label: string; now: ReactNode; after: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-line py-2.5">
      <dt className="text-soft">{label}</dt>
      <dd className="m-0 flex flex-wrap items-baseline justify-end gap-x-2 text-right">
        {after === null ? (
          <span className="font-semibold">{now}</span>
        ) : (
          <>
            <span className="text-muted">{now}</span>
            {/* An icon, not the → character: a fallback font for it can make the row a few pixels taller. */}
            <ArrowRightIcon size={14} strokeWidth={2} className="self-center text-muted" />
            <span className="sr-only">would be</span>
            <span className="font-semibold">{after}</span>
          </>
        )}
      </dd>
    </div>
  );
}
