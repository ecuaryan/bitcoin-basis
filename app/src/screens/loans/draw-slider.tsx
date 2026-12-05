import { monthlyInterest, type Loan, type LoanSummary } from '@bitcoin-basis/engine';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { Money } from '../../ui/Amount.tsx';
import { Card } from '../../ui/Card.tsx';
import { SectionHeader } from '../../ui/SectionHeader.tsx';
import { Approx } from './loan-parts.tsx';

/** The slider moves in $100 steps; its last step is all of what is available, to the cent. */
const STEP_CENTS = 100_00;

/** Where What if › Buy opens for a draw: that amount, paid with this loan. */
export function whatIfBuyHref(loanId: string, drawCents: number): string {
  return `/what-if?${new URLSearchParams({ mode: 'buy', spend: (drawCents / 100).toFixed(2), loan: loanId }).toString()}`;
}

/**
 * "If you draw more": slide from nothing to all of what is available and see what is owed, the monthly interest and
 * what is left to draw change as it moves (today's rate, the loan's day count). Only for looking: nothing is saved.
 * Shown for an open loan with a credit limit and something left to draw.
 */
export function DrawSlider({ loan, s }: { loan: Loan; s: LoanSummary }) {
  const [steps, setSteps] = useState(0);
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
      <span className="font-display text-[28px] font-semibold leading-none tracking-[-0.01em] tabular-nums" aria-live="polite">
        {drawing ? (
          <>
            {draw === available ? <Money cents={draw} /> : <Money cents={draw} precision="dollars" />} <span className="text-base font-medium text-muted">more</span>
          </>
        ) : (
          <span className="text-base font-medium text-muted">Slide to try a draw</span>
        )}
      </span>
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
      <dl className="m-0 flex flex-col text-[14px] tabular-nums">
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
        <Row label="Available" now={<Money cents={available} />} after={drawing ? <Money cents={available - draw} /> : null} last />
      </dl>
      {drawing ? (
        <Link to={whatIfBuyHref(loan.id, draw)} className="self-start text-[13px] font-semibold text-link">
          See what it would buy
        </Link>
      ) : null}
    </Card>
  );
}

/** One figure: today's, then (while sliding) an arrow and what it would be, in bold. */
function Row({ label, now, after, last = false }: { label: string; now: ReactNode; after: ReactNode; last?: boolean }) {
  return (
    <div className={last ? 'flex items-baseline justify-between gap-4 pt-2.5' : 'flex items-baseline justify-between gap-4 border-b border-line py-2.5'}>
      <dt className="text-soft">{label}</dt>
      <dd className="m-0 flex flex-wrap items-baseline justify-end gap-x-2 text-right">
        {after === null ? (
          <span className="font-semibold">{now}</span>
        ) : (
          <>
            <span className="text-muted">{now}</span>
            <span aria-hidden="true" className="text-muted">
              →
            </span>
            <span className="sr-only">would be</span>
            <span className="font-semibold">{after}</span>
          </>
        )}
      </dd>
    </div>
  );
}
