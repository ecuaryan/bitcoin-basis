import { allBitcoin, averageCostPerBtc, formatAprPercent, loanSummary, parseDollars, planBuy } from '@bitcoin-basis/engine';
import { useMemo, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { useLedger } from '../../data/ledger-provider.tsx';
import { cx } from '../../lib/cx.ts';
import { Amount, Money } from '../../ui/Amount.tsx';
import { useIsWide, useLogSheet } from '../../ui/AppShell.tsx';
import { Button } from '../../ui/Button.tsx';
import { Card } from '../../ui/Card.tsx';
import { SelectBox } from '../../ui/Field.tsx';
import { MoneyInput } from '../../ui/formatted-inputs.tsx';
import { PriceAgeLine } from '../../ui/PriceFreshness.tsx';
import { Note } from './sell-parts.tsx';
import { NoPrice, useWhatIfPrice, WhatIfPriceField } from './what-if-price.tsx';

const CASH = '';

/** A figure as it stands, or after the purchase with what it is now (`before`). */
type Shown<T> = { after: T; before?: T };

/** One fact: the new number, with what it is now under it (no line under it when nothing is entered). */
function Row({ label, after, before, last = false }: { label: string; after: ReactNode; before?: ReactNode; last?: boolean }) {
  return (
    <div className={cx('flex min-h-[56px] items-center justify-between gap-4 py-2.5', !last && 'border-b border-line')}>
      <dt className="text-[15px] text-soft">{label}</dt>
      <dd className="m-0 text-right text-[15px] font-semibold">
        {after}
        {before === undefined ? null : <span className="block text-xs font-normal text-muted">was {before}</span>}
      </dd>
    </div>
  );
}

/** `money` for a `Shown` figure's after and (when there is one) before. */
const both = <T,>(x: Shown<T>, show: (v: T) => ReactNode): { after: ReactNode; before?: ReactNode } => (x.before === undefined ? { after: show(x.after) } : { after: show(x.after), before: show(x.before) });

const money = (cents: number | null, precision: 'dollars' | 'cents' = 'dollars', unit = '') =>
  cents === null ? (
    '—'
  ) : (
    <>
      <Money cents={cents} precision={precision} />
      {unit}
    </>
  );

function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className="rounded-[20px] border border-line bg-surface px-4 pt-3.5 pb-1 lg:px-5">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="m-0 text-[15px] font-semibold">{title}</h2>
        {aside === undefined ? null : <span className="text-[13px] text-muted">{aside}</span>}
      </div>
      <dl className="m-0">{children}</dl>
    </section>
  );
}

/**
 * What if → Buy: what a purchase at What if's price (today's unless you typed one) would get, and how it would move your average cost and, when a loan pays, that loan.
 * With no amount entered, the same figures as they stand today.
 */
export function Buy() {
  const wide = useIsWide();
  const { open: openLog } = useLogSheet();
  const { state, holdings, today } = useLedger();
  const { price, custom } = useWhatIfPrice();
  const loans = useMemo(() => state.loans.filter((l) => !l.closed), [state.loans]);
  // A loan page's "If you draw more" opens here with its draw (if any) and that loan.
  const [params] = useSearchParams();
  const [spend, setSpend] = useState(() => (/^\d+(\.\d{1,2})?$/.test(params.get('spend') ?? '') ? (params.get('spend') as string) : '1000'));
  const [paidWith, setPaidWith] = useState(() => params.get('loan') ?? CASH);
  const loanId = loans.some((l) => l.id === paidWith) ? paidWith : CASH;
  const spendCents = parseDollars(spend);

  const summary = useMemo(() => (loanId === CASH ? null : loanSummary(state, loanId, price, today)), [state, loanId, price, today]);
  const outcome = useMemo(() => {
    if (price === null) return { kind: 'wait' as const };
    // Nothing entered (or $0): the figures as they stand. Anything else that isn't an amount says so.
    if (spend.trim() === '' || spendCents === 0) return { kind: 'now' as const };
    if (spendCents === null) return { kind: 'bad' as const, message: 'Enter how much you would spend, in dollars.' };
    const r = planBuy({ spendCents, priceCents: price, holdings: allBitcoin(state, holdings, price).total, loan: summary });
    return r.ok ? { kind: 'plan' as const, plan: r.value } : { kind: 'bad' as const, message: r.error.message };
  }, [price, spend, spendCents, state, holdings, summary]);

  const inputs = (
    <section aria-label="Purchase" className="flex flex-col gap-3">
      <WhatIfPriceField />
      <MoneyInput label="Spend" value={spend} onChange={setSpend} />
      {outcome.kind === 'plan' && price !== null ? (
        <p className="m-0 text-sm text-muted">
          ≈ <Amount sats={outcome.plan.sats} showUnit alwaysBtc interactive={false} className="font-semibold text-text" /> at <Money cents={price} precision="dollars" />
        </p>
      ) : null}
      <SelectBox label="Paid with" value={loanId} onChange={(e) => setPaidWith(e.target.value)}>
        <option value={CASH}>Cash</option>
        {loans.map((l) => (
          <option key={l.id} value={l.id}>
            {l.name}
          </option>
        ))}
      </SelectBox>
      {summary === null ? null : (
        <p className="m-0 -mt-1 text-[13px] text-muted">
          {formatAprPercent(summary.aprMillionths)} APR
          {summary.availableCreditCents === null ? null : (
            <>
              {' · '}
              <Money cents={Math.max(0, summary.availableCreditCents)} /> available
            </>
          )}
        </p>
      )}
    </section>
  );

  let results: ReactNode;
  if (outcome.kind === 'wait') {
    results = <NoPrice need="Planning a purchase needs today's price." />;
  } else if (outcome.kind === 'bad') {
    results = (
      <Card role="alert" className="text-[15px] text-loss">
        {outcome.message}
      </Card>
    );
  } else {
    // After the purchase with what it is now, or (nothing entered) as it stands.
    const total = price === null ? null : allBitcoin(state, holdings, price).total;
    const view =
      outcome.kind === 'plan'
        ? { loan: outcome.plan.loan, averageCost: outcome.plan.averageCost, totalSats: outcome.plan.totalSats as Shown<number> }
        : {
            loan: summary === null ? null : { breakEven: { after: summary.breakEvenPriceCents }, interestPerMonth: { after: summary.monthlyInterestCents }, available: summary.availableCreditCents === null ? null : { after: summary.availableCreditCents } },
            averageCost: total === null || total.unknownCostSats > 0 ? null : { after: averageCostPerBtc(total.costCents, total.sats) },
            totalSats: { after: total?.sats ?? 0 },
          };
    const loan: { breakEven: Shown<number | null>; interestPerMonth: Shown<number>; available: Shown<number> | null } | null = view.loan;
    const averageCost: Shown<number | null> | null = view.averageCost;
    const avail = loan?.available ?? null;
    const btc = (sats: number) => <Amount sats={sats} showUnit alwaysBtc interactive={false} />;
    results = (
      <>
        {loan === null || summary === null ? null : (
          <Section title={summary.name} aside={outcome.kind === 'plan' ? <>if you draw {money(spendCents)}</> : 'today'}>
            <Row label="Break-even" {...both(loan.breakEven, (c) => money(c))} last={false} />
            <Row label="Interest" {...both(loan.interestPerMonth, (c) => money(c, 'cents', ' a month'))} last={avail === null} />
            {avail === null ? null : (
              <Row
                label="Available"
                {...both(avail, (c) =>
                  c < 0 ? (
                    <span className="text-loss">
                      Over the limit by <Money cents={-c} />
                    </span>
                  ) : (
                    <Money cents={c} />
                  ),
                )}
                {...(avail.before === undefined ? {} : { before: <Money cents={Math.max(0, avail.before)} /> })}
                last
              />
            )}
          </Section>
        )}
        <Section title="All your Bitcoin">
          {averageCost === null ? null : <Row label="Average cost" {...both(averageCost, (c) => money(c, 'dollars', ' per BTC'))} />}
          <Row label="Bitcoin" {...both(view.totalSats, btc)} last />
        </Section>
        {custom ? null : <PriceAgeLine className="-mt-1 self-end" />}
      </>
    );
  }

  return (
    <div className={cx(wide ? 'grid grid-cols-[minmax(0,380px)_minmax(0,1fr)] items-start gap-8' : 'flex flex-col gap-3.5')}>
      <div className="flex flex-col gap-3">{inputs}</div>
      <div className="flex flex-col gap-3">
        {results}
        <Note tone={custom ? 'warn' : 'plain'}>
          Planning only. Nothing is saved until you log the purchase.{loanId === CASH ? '' : ' Interest uses today’s rate.'}
          {custom ? ' Logging it fills in the BTC at your price, not today’s.' : ''}
        </Note>
        <Button
          variant="primary"
          size="big"
          disabled={outcome.kind !== 'plan'}
          onClick={() => outcome.kind === 'plan' && spendCents !== null && openLog({ kind: 'buy', sats: outcome.plan.sats, costCents: spendCents, ...(loanId === CASH ? {} : { loan: loanId }) })}
        >
          I bought it, log it
        </Button>
      </div>
    </div>
  );
}
