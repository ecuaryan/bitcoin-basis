import { formatCents, monthlyInterest, parseDollars, planBuy, type Loan, type LoanSummary } from '@bitcoin-basis/engine';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { usePrice } from '../../data/price-provider.tsx';
import { Amount, Money } from '../../ui/Amount.tsx';
import { Card } from '../../ui/Card.tsx';
import { MoneyInput } from '../../ui/formatted-inputs.tsx';
import { ArrowRightIcon } from '../../ui/icons.tsx';
import { usePrefs } from '../../ui/prefs.tsx';
import { SectionHeader } from '../../ui/SectionHeader.tsx';
import { Approx } from './loan-parts.tsx';

/** The slider moves in $100 steps; its last step is all of what is available, to the cent. */
const STEP_CENTS = 100_00;

/** The box's text for a draw: `3100` for whole dollars, `45990.36` with cents, nothing for $0. */
function drawText(cents: number): string {
  if (cents <= 0) return '';
  return cents % 100 === 0 ? String(cents / 100) : formatCents(cents);
}

/** What if › Buy paid with this loan, with the draw as the amount when there is one (else What if's own amount). */
export function whatIfBuyHref(loanId: string, drawCents: number): string {
  const q = new URLSearchParams({ mode: 'buy', loan: loanId });
  if (drawCents > 0) q.set('spend', (drawCents / 100).toFixed(2));
  return `/what-if?${q.toString()}`;
}

const NO_HOLDINGS = { sats: 0, costCents: 0, unknownCostSats: 0 };
const dash = <span className="font-normal text-muted">—</span>;

/**
 * "If you draw more": slide from nothing to all of what is available, or type an exact amount, and see what is owed, the
 * monthly interest and what is left to draw change as it moves (today's rate, the loan's day count), and about how much
 * bitcoin it would buy at today's price. Only for looking: nothing is saved.
 * Shown for an open loan with a credit limit and something left to draw.
 */
export function DrawSlider({ loan, s }: { loan: Loan; s: LoanSummary }) {
  // The amount as typed (plain number text); the slider writes it too, so the two always agree.
  const [text, setText] = useState('');
  const price = usePrice().quote?.usdCents ?? null;
  const { masked } = usePrefs();
  const available = s.availableCreditCents;
  if (loan.closed || available === null || available <= 0) return null;
  const max = Math.ceil(available / STEP_CENTS);
  // More than is available counts as all of it (the box says so once you leave it), even a number too long to read.
  const typed = parseDollars(text);
  const draw = typed === null ? (/[0-9]/.test(text) ? available : 0) : Math.min(available, typed);
  // A typed amount between steps puts the thumb on the nearest one; all of it is always the last.
  const steps = draw >= available ? max : Math.min(max, Math.round(draw / STEP_CENTS));
  const owedAfter = s.principalOwedCents + draw;
  const monthlyAfter = monthlyInterest(owedAfter, s.aprMillionths, loan.dayCount);
  const drawing = draw > 0;
  // The draw spent on bitcoin at today's price: What if › Buy's own numbers (it needs no holdings for the loan's part).
  const bought = drawing && price !== null && price > 0 ? planBuy({ spendCents: draw, priceCents: price, holdings: NO_HOLDINGS, loan: s }) : null;
  const plan = bought?.ok === true ? bought.value : null;
  const breakEvenAfter = plan?.loan?.breakEven.after ?? null;
  return (
    <Card as="section" aria-label="If you draw more" className="flex flex-col gap-3">
      <SectionHeader title="If you draw more" right={<span className="text-xs text-muted">Nothing is saved</span>} className="-mt-2" />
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
        <Row
          label="Would buy"
          now={
            plan === null ? (
              dash
            ) : (
              <>
                <Approx />
                <Amount sats={plan.sats} showUnit alwaysBtc interactive={false} />
              </>
            )
          }
          after={null}
        />
        {/* The loan's break-even if the draw buys that bitcoin: the price at which its whole result would be zero. */}
        <Row
          label="Break-even"
          now={
            s.breakEvenPriceCents === null ? (
              dash
            ) : (
              <>
                {s.overallResultEstimated ? <Approx /> : null}
                <Money cents={s.breakEvenPriceCents} />
              </>
            )
          }
          after={
            breakEvenAfter === null ? null : (
              <>
                {s.overallResultEstimated ? <Approx /> : null}
                <Money cents={breakEvenAfter} />
              </>
            )
          }
          last
        />
      </dl>
      {/*
        The controls sit under the figures, so neither a thumb on the slider nor the keyboard for the box covers them.
        The box is the one place the amount is shown (whole dollars, cents only when there are some), full width so a
        large amount fits; the slider writes into it.
      */}
      <div className="flex flex-col gap-2">
        <input
          type="range"
          aria-label="Amount to draw"
          aria-valuetext={drawing ? `${(draw / 100).toFixed(2)} dollars more` : 'Nothing more'}
          min={0}
          max={max}
          step={1}
          value={steps}
          onChange={(e) => setText(drawText(Math.min(available, Number(e.target.value) * STEP_CENTS)))}
          className="h-7 w-full accent-accent"
        />
        <MoneyInput
          label="Amount to draw, in dollars"
          hideLabel
          value={text}
          onChange={setText}
          onBlur={() => setText(drawText(draw))}
          enterKeyHint="done"
          masked={masked}
          large
          placeholder="0"
          trailing="more"
        />
      </div>
      {/* Always there, so nothing moves: average cost, break-even and holdings live on What if › Buy. */}
      <Link to={whatIfBuyHref(loan.id, draw)} className="self-start text-[13px] font-semibold text-link">
        More in What if
      </Link>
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
