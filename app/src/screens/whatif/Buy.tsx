import { allBitcoin, formatAprPercent, loanSummary, parseDollars, planBuy, type Change } from '@bitcoin-basis/engine';
import { useMemo, useState, type ReactNode } from 'react';
import { useLedger } from '../../data/ledger-provider.tsx';
import { usePrice } from '../../data/price-provider.tsx';
import { cx } from '../../lib/cx.ts';
import { Amount, Money } from '../../ui/Amount.tsx';
import { useIsWide, useLogSheet } from '../../ui/AppShell.tsx';
import { Button } from '../../ui/Button.tsx';
import { Card } from '../../ui/Card.tsx';
import { SelectBox } from '../../ui/Field.tsx';
import { MoneyInput } from '../../ui/formatted-inputs.tsx';
import { PriceAgeLine } from '../../ui/PriceFreshness.tsx';
import { PriceUnavailable } from '../../ui/PriceProblem.tsx';
import { Note } from './sell-parts.tsx';

const CASH = '';

/** One fact: the new number, with what it is now under it. */
function Row({ label, after, before, last = false }: { label: string; after: ReactNode; before: ReactNode; last?: boolean }) {
  return (
    <div className={cx('flex min-h-[56px] items-center justify-between gap-4 py-2.5', !last && 'border-b border-line')}>
      <dt className="text-[15px] text-soft">{label}</dt>
      <dd className="m-0 text-right text-[15px] font-semibold">
        {after}
        <span className="block text-xs font-normal text-muted">was {before}</span>
      </dd>
    </div>
  );
}

const money = (cents: number | null, precision: 'dollars' | 'cents' = 'dollars', unit = '') =>
  cents === null ? (
    '—'
  ) : (
    <>
      <Money cents={cents} precision={precision} />
      {unit}
    </>
  );

function Section({ title, aside, accent = false, children }: { title: string; aside?: ReactNode; accent?: boolean; children: ReactNode }) {
  return (
    <section aria-label={title} className={cx('rounded-[18px] border bg-surface px-4 pt-3.5 pb-1', accent ? 'border-[1.5px] border-accent' : 'border-line')}>
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="m-0 text-[15px] font-semibold">{title}</h2>
        {aside === undefined ? null : <span className="text-[13px] text-muted">{aside}</span>}
      </div>
      <dl className="m-0">{children}</dl>
    </section>
  );
}

/** What if → Buy: what a purchase at today's price would get, and how it would move your average cost and, when a loan pays, that loan. */
export function Buy() {
  const wide = useIsWide();
  const { open: openLog } = useLogSheet();
  const { state, holdings, today } = useLedger();
  const { quote, status } = usePrice();
  const price = quote?.usdCents ?? null;
  const loans = useMemo(() => state.loans.filter((l) => !l.closed), [state.loans]);
  const [spend, setSpend] = useState('1000');
  const [paidWith, setPaidWith] = useState(CASH);
  const loanId = loans.some((l) => l.id === paidWith) ? paidWith : CASH;
  const spendCents = parseDollars(spend);

  const summary = useMemo(() => (loanId === CASH ? null : loanSummary(state, loanId, price, today)), [state, loanId, price, today]);
  const outcome = useMemo(() => {
    if (price === null) return { kind: 'wait' as const };
    if (spendCents === null || spendCents <= 0) return { kind: 'bad' as const, message: 'Enter how much you would spend, in dollars.' };
    const r = planBuy({ spendCents, priceCents: price, holdings: allBitcoin(state, holdings, price).total, loan: summary });
    return r.ok ? { kind: 'plan' as const, plan: r.value } : { kind: 'bad' as const, message: r.error.message };
  }, [price, spendCents, state, holdings, summary]);

  const inputs = (
    <section aria-label="Purchase" className="flex flex-col gap-3">
      <MoneyInput label="Spend" value={spend} onChange={setSpend} trailing="USD" />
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
    results = status === 'error' ? <PriceUnavailable need="Planning a purchase needs today's price." /> : <Card className="text-[15px] text-muted">Getting the price…</Card>;
  } else if (outcome.kind === 'bad') {
    results = (
      <Card role="alert" className="text-[15px] text-loss">
        {outcome.message}
      </Card>
    );
  } else {
    const { plan } = outcome;
    const loan = plan.loan;
    const avail: Change<number> | null = loan?.available ?? null;
    results = (
      <>
        {loan === null || summary === null ? null : (
          <Section title={summary.name} aside={<>if you draw {money(spendCents)}</>} accent>
            <Row label="Break-even" after={money(loan.breakEven.after)} before={money(loan.breakEven.before)} last={false} />
            <Row label="Interest" after={money(loan.interestPerMonth.after, 'cents', ' a month')} before={money(loan.interestPerMonth.before, 'cents', ' a month')} last={avail === null} />
            {avail === null ? null : (
              <Row
                label="Available"
                after={
                  avail.after < 0 ? (
                    <span className="text-loss">
                      Over the limit by <Money cents={-avail.after} />
                    </span>
                  ) : (
                    <Money cents={avail.after} />
                  )
                }
                before={<Money cents={Math.max(0, avail.before)} />}
                last
              />
            )}
          </Section>
        )}
        <Section title="All your Bitcoin">
          {plan.averageCost === null ? null : <Row label="Average cost" after={money(plan.averageCost.after, 'dollars', ' per BTC')} before={money(plan.averageCost.before, 'dollars', ' per BTC')} />}
          <Row label="Bitcoin" after={<Amount sats={plan.totalSats.after} showUnit alwaysBtc interactive={false} />} before={<Amount sats={plan.totalSats.before} showUnit alwaysBtc interactive={false} />} last />
        </Section>
        <PriceAgeLine className="-mt-1 self-end" />
      </>
    );
  }

  return (
    <div className={cx(wide ? 'grid grid-cols-[minmax(0,380px)_minmax(0,1fr)] items-start gap-8' : 'flex flex-col gap-3.5')}>
      <div className="flex flex-col gap-3">{inputs}</div>
      <div className="flex flex-col gap-3">
        {results}
        <Note>Planning only: nothing is saved until you log the purchase.{loanId === CASH ? '' : ' Interest uses today’s rate.'}</Note>
        <Button
          variant="primary"
          className="min-h-[54px] !rounded-2xl"
          disabled={outcome.kind !== 'plan'}
          onClick={() => outcome.kind === 'plan' && spendCents !== null && openLog({ kind: 'buy', sats: outcome.plan.sats, costCents: spendCents, ...(loanId === CASH ? {} : { loan: loanId }) })}
        >
          I bought it, log it
        </Button>
      </div>
    </div>
  );
}
