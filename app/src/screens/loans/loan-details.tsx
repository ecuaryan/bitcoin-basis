import { formatAprPercent, type Loan, type LoanSummary } from '@bitcoin-basis/engine';
import type { ReactNode } from 'react';
import { useLedger } from '../../data/ledger-provider.tsx';
import { cx } from '../../lib/cx.ts';
import { shortDate } from '../../lib/format.ts';
import { statementDayText } from '../../lib/loans-view.ts';
import { Amount, Money } from '../../ui/Amount.tsx';
import { Card } from '../../ui/Card.tsx';
import { ChevronRightIcon } from '../../ui/icons.tsx';
import { Button } from '../../ui/Button.tsx';
import { Approx, CreditLine } from './loan-parts.tsx';

/** One fact: a label, its value on the right, an optional line under the value; `onOpen` makes the row a button. */
export type Fact = { k: string; v: ReactNode; sub?: ReactNode; onOpen?: () => void };

export function FactRow({ f, last }: { f: Fact; last: boolean }) {
  const body = (
    <>
      <span className="text-sm text-soft">{f.k}</span>
      <span className="ml-auto flex flex-col items-end gap-0.5 text-right">
        <span className="text-sm font-semibold">{f.v}</span>
        {f.sub ? <span className="text-xs leading-snug text-muted">{f.sub}</span> : null}
      </span>
      {f.onOpen ? <ChevronRightIcon size={16} className="flex-none self-center text-muted" /> : null}
    </>
  );
  const row = cx('flex min-h-12 w-full items-baseline gap-x-3 py-2.5', !last && 'border-b border-line');
  return f.onOpen ? (
    <li>
      <button type="button" aria-haspopup="dialog" onClick={f.onOpen} className={cx(row, 'bg-transparent text-left text-text')}>
        {body}
      </button>
    </li>
  ) : (
    <li className={row}>{body}</li>
  );
}

/**
 * The rate's history from `loan.rates`, newest first: `Since Jul 1, 2026. Before that: 6.75% from Mar 1, 2025.` A rate set
 * for a day still to come is listed first (`Then 7.00% from …`). One rate: `From the start, Mar 1, 2025`.
 */
export function rateHistory(rates: Loan['rates'], today: string): string {
  const current = Math.max(0, rates.findLastIndex((r) => r.from <= today));
  const at = (i: number) => rates[i] as Loan['rates'][number];
  const from = (i: number) => (i === 0 ? `from the start, ${shortDate(at(i).from)}` : `from ${shortDate(at(i).from)}`);
  const parts: string[] = [];
  const later = rates.slice(current + 1).map((r) => `${formatAprPercent(r.aprMillionths)} from ${shortDate(r.from)}`);
  if (later.length > 0) parts.push(`Then ${later.join(', ')}.`);
  parts.push(current === 0 ? `From the start, ${shortDate(at(0).from)}.` : `Since ${shortDate(at(current).from)}.`);
  const earlier = rates
    .slice(0, current)
    .map((r, i) => `${formatAprPercent(r.aprMillionths)} ${from(i)}`)
    .reverse();
  if (earlier.length > 0) parts.push(`Before that: ${earlier.join(', ')}.`);
  return parts.join(' ');
}

/** Where the money went beyond the purchases, and what was paid back: only the parts there are. */
function borrowedSub(s: LoanSummary): ReactNode {
  const parts: ReactNode[] = [];
  if (s.purchasesDrawnCents > 0 && s.otherDrawsCents > 0) parts.push(<><Money cents={s.otherDrawsCents} /> for other things</>);
  else if (s.otherDrawsCents > 0) parts.push('All for other things');
  if (s.principalRepaidCents > 0) parts.push(<><Money cents={s.principalRepaidCents} /> paid back</>);
  if (s.creditCents > 0) parts.push(<><Money cents={s.creditCents} /> paid ahead</>);
  return parts.length === 0 ? null : parts.map((p, i) => (
    <span key={i}>
      {i > 0 ? ' · ' : null}
      {p}
    </span>
  ));
}

/** The rate's start day, for a rate that has changed: `Variable · since Dec 11, 2025`. */
function rateSince(rates: Loan['rates'], today: string): string | null {
  if (rates.length < 2) return null;
  const current = rates[Math.max(0, rates.findLastIndex((r) => r.from <= today))] as Loan['rates'][number];
  return `Variable · since ${shortDate(current.from)}`;
}

/** An average month's interest on today's balance, with a day's under it (open loans with something owed). */
function monthlyFact(s: LoanSummary): Fact[] {
  if (s.closed || s.monthlyInterestCents === 0) return [];
  return [
    {
      k: 'Monthly interest',
      v: (
        <>
          <Approx />
          <Money cents={s.monthlyInterestCents} />
        </>
      ),
      sub: (
        <>
          <span className="block">Average, on today&rsquo;s balance</span>
          <span className="block whitespace-nowrap">
            <Approx />
            <Money cents={s.dailyInterestCents} /> a day
          </span>
        </>
      ),
    },
  ];
}

/**
 * The loan, all in one card: what is owed and available, the things you do to it (log a payment, try a draw, a new
 * rate), then its own facts, each said once: the rate (opens its history and a new rate), about a month's interest on
 * today's balance, what was borrowed, the interest left out of the result when some went to other things, the
 * interest-only date, coins in a frozen wallet, the statement day, and `children` (the statement check) last.
 */
export function TheLoan({ loan, s, onRate, onPay, onDraw, onSettings, children }: { loan: Loan; s: LoanSummary; onRate(): void; onPay(): void; onDraw: (() => void) | null; onSettings(): void; children?: ReactNode }) {
  // The interest-only date and the statement day open the settings they are changed in.
  const settings = loan.closed ? {} : { onOpen: onSettings };
  const { today } = useLedger();
  const day = statementDayText(loan.statementDay);
  const other = s.interestNotOnPurchasesCents;
  const facts: Fact[] = [
    {
      k: 'Rate',
      v: `${formatAprPercent(s.aprMillionths)} APR`,
      sub: loan.closed ? rateHistory(loan.rates, today) : rateSince(loan.rates, today),
      ...(loan.closed ? {} : { onOpen: onRate }),
    },
    ...monthlyFact(s),
    { k: 'Borrowed in all', v: <Money cents={s.drawnCents} />, sub: borrowedSub(s) },
    ...(s.purchaseCount > 0 && other > 0
      ? [
          {
            k: 'Interest on purchases',
            v: (
              <>
                {s.interestOnPurchasesEstimated ? <Approx /> : null}
                <Money cents={s.interestOnPurchasesCents} />
              </>
            ),
            sub: (
              <>
                Of <Money cents={s.interestPaidCents} /> paid. The rest was {s.otherDrawsCents > 0 ? (s.unallocatedInterestCents > 0 ? 'on money for other things and days before any purchase' : 'on money for other things') : 'for days before any purchase'}.
              </>
            ),
          },
        ]
      : []),
    ...(loan.interestOnlyUntil === null
      ? []
      : [
          {
            k: loan.interestOnlyUntil < today ? 'Interest-only ended' : 'Interest-only until',
            v: shortDate(loan.interestOnlyUntil),
            sub: loan.repayYears === null ? (loan.interestOnlyUntil < today ? 'All of it was due then' : 'Then all of it is due') : `Then paid over ${loan.repayYears} ${loan.repayYears === 1 ? 'year' : 'years'}`,
            ...settings,
          },
        ]),
    ...(s.frozenSats > 0 ? [{ k: 'In a frozen wallet', v: <Amount sats={s.frozenSats} short showUnit interactive={false} />, sub: 'Not counted in what it is worth' }] : []),
    { k: 'Statement closes', v: day === 'Not set' || day.startsWith('Last') ? day : `${day} of each month`, ...settings },
  ];
  return (
    <Card as="section" aria-label="The loan" className="@container flex flex-col gap-4">
      <h2 className="sr-only">The loan</h2>
      <CreditLine owed={s.principalOwedCents} available={s.availableCreditCents} limit={s.creditLimitCents} />
      {loan.closed ? null : (
        <div className={cx('grid gap-2', onDraw === null ? 'grid-cols-2' : 'grid-cols-3')}>
          <Button variant="primary" onClick={onPay} className="whitespace-nowrap px-1 text-[14px]">
            Log payment
          </Button>
          {onDraw === null ? null : (
            <Button variant="secondary" aria-haspopup="dialog" onClick={onDraw} className="whitespace-nowrap px-1 text-[14px]">
              Try a draw
            </Button>
          )}
          <Button variant="secondary" aria-haspopup="dialog" onClick={onRate} className="whitespace-nowrap px-1 text-[14px]">
            New rate
          </Button>
        </div>
      )}
      <ul className="m-0 flex list-none flex-col border-t border-line p-0">
        {facts.map((f, i) => (
          <FactRow key={f.k} f={f} last={i === facts.length - 1} />
        ))}
      </ul>
      {children}
    </Card>
  );
}

/** The loan's settings (name, statement day, day count, the interest-only date, closing it), last on the page. */
export function LoanSettingsRow({ onOpen }: { onOpen(): void }) {
  return (
    <Card className="py-0 lg:py-0">
      <ul className="m-0 list-none p-0">
        <FactRow f={{ k: 'Loan settings', v: null, onOpen }} last />
      </ul>
    </Card>
  );
}
