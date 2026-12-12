import { household, isValidLocalDate, loanPurchases, loanSummary, parseDollars, type Loan, type LoanSummary } from '@bitcoin-basis/engine';
import { DetailHeader } from '../../ui/DetailHeader.tsx';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { useLedger } from '../../data/ledger-provider.tsx';
import { usePrice } from '../../data/price-provider.tsx';
import { cx } from '../../lib/cx.ts';
import { buildItems, type EntryItem, type EntryRun } from '../../lib/entry-list.ts';
import { countOf, shortDate } from '../../lib/format.ts';
import { recordedBalanceOn, statementToCheck } from '../../lib/loans-view.ts';
import { Money } from '../../ui/Amount.tsx';
import { useIsWide } from '../../ui/AppShell.tsx';
import { Button, buttonClasses } from '../../ui/Button.tsx';
import { Card } from '../../ui/Card.tsx';
import { Callout, TextField } from '../../ui/form-fields.tsx';
import { MoneyInput } from '../../ui/formatted-inputs.tsx';
import { useHelp } from '../../ui/Help.tsx';
import { ChevronRightIcon, PlusIcon } from '../../ui/icons.tsx';
import { ChevronDownIcon } from '../../ui/more-icons.tsx';
import { Segmented } from '../../ui/Segmented.tsx';
import { ChangeIcon } from '../../ui/WorthLine.tsx';
import { Sheet } from '../../ui/Sheet.tsx';
import { PlainMoney } from '../../ui/plain-money.tsx';
import { EmptyLine, ShowMore } from '../../ui/SectionHeader.tsx';
import { useToast } from '../../ui/Toast.tsx';
import { useSubmit } from '../../ui/use-submit.ts';
import { useTitle } from '../../ui/use-title.ts';
import { EntrySheet } from '../entry-parts.tsx';
import { cleanNumber } from '../log/model.ts';
import { LoanSettingsRow, TheLoan } from './loan-details.tsx';
import { Approx, BREAK_EVEN_HELP, LOAN_RESULT_HELP, LoanTop, PAYOFF_HELP } from './loan-parts.tsx';
import { Purchases } from './loan-purchases.tsx';
import { CloseLoanSheet, LoanSettingsSheet, PaymentSheet, RateSheet, useReopen } from './loan-sheets.tsx';
import { ManagePurchasesSheet } from './LoanSetup.tsx';
import { canDrawMore, DrawSlider } from './draw-slider.tsx';
import { KeepIt } from './keep-it.tsx';
import { BreakEvenLine } from './break-even-line.tsx';
import { useLoanWriter } from './loan-writer.ts';


type SheetName = 'pay' | 'rate' | 'settings' | 'close' | 'purchases' | 'draw';

const runOf = (item: EntryItem): EntryRun => ({ item, count: 1, items: [item], net: null });

// ---- Is it paying off? --------------------------------------------------------------------------

/**
 * The Bitcoin side: the Holdings card's top half (`LoanTop`) without what is owed (the loan card shows it), with its
 * "?"s, and the break-even line ahead, to read the break-even for any day it might be paid off.
 */
function PayingOff({ loan, s }: { loan: Loan; s: LoanSummary }) {
  const estimate = useHelp('What is in this number?', LOAN_RESULT_HELP);
  const breakEven = useHelp('What is in the break-even price?', BREAK_EVEN_HELP);
  const payoff = useHelp('What does paying it off today use?', PAYOFF_HELP);
  return (
    <Card as="section" id="paying-off" aria-label="Is it paying off?" className="@container flex scroll-mt-4 flex-col gap-4 lg:gap-5 lg:px-6 lg:py-5">
      <h2 className="m-0 text-[15px] font-semibold">Is it paying off?</h2>
      <LoanTop s={s} extras={{ estimate, breakEven, payoff }} credit={false} />
      <BreakEvenLine loan={loan} s={s} />
    </Card>
  );
}

/** Under the title: the gain after interest, one tap from its card (on a phone the loan card fills the first screen). */
function GainPeek({ s }: { s: LoanSummary }) {
  if (s.purchaseCount === 0 || s.overallResultCents === null) return undefined;
  const cents = s.overallResultCents;
  return (
    <button
      type="button"
      data-testid="gain-peek"
      onClick={() => document.getElementById('paying-off')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
      className="flex min-h-7 w-fit items-center gap-1 bg-transparent p-0 text-left text-[13px] text-muted"
    >
      <span className={cx('font-semibold tabular-nums', cents < 0 ? 'text-loss' : 'text-gain')}>
        {s.overallResultEstimated ? <Approx /> : null}
        {cents === 0 ? null : <ChangeIcon down={cents < 0} className="mr-0.5 text-[0.75em]" />}
        <span className="sr-only">{cents < 0 ? 'down ' : cents > 0 ? 'up ' : ''}</span>
        {/* Plain: a hidden amount here is not its own hold-to-show button inside this one. */}
        <PlainMoney cents={Math.abs(cents)} />
      </span>
      after interest
      <ChevronDownIcon size={14} />
    </button>
  );
}

// ---- History ------------------------------------------------------------------------------------

type HistoryTab = 'purchases' | 'payments';

/** Purchases and payments in one card, a tab each: purchases first, where the gain is. */
function History({ loan, purchases, payments }: { loan: Loan; purchases: { count: number; node: ReactNode }; payments: ReactNode }) {
  const [tab, setTab] = useState<HistoryTab>(purchases.count === 0 && loan.payments.length > 0 ? 'payments' : 'purchases');
  return (
    <Card as="section" aria-label="History" className="flex flex-col gap-3">
      <h2 className="m-0 text-[15px] font-semibold">History</h2>
      <Segmented<HistoryTab>
        label="Show"
        value={tab}
        onChange={setTab}
        className="grid grid-cols-2"
        options={[
          { value: 'purchases' as const, label: `Purchases · ${purchases.count}` },
          { value: 'payments' as const, label: `Payments · ${loan.payments.length}` },
        ]}
      />
      {tab === 'purchases' ? purchases.node : payments}
    </Card>
  );
}

// ---- Payments ---------------------------------------------------------------------------------

/** A tab of the History card: each payment, newest first (logging one is the loan card's "Log payment"). */
function Payments({ loan, onOpen }: { loan: Loan; onOpen(item: EntryItem): void }) {
  const { entries } = useLedger();
  const [all, setAll] = useState(false);
  const items = useMemo(() => new Map(buildItems(entries).map((i) => [i.current.id, i])), [entries]);
  const list = useMemo(() => [...loan.payments].sort((a, b) => (a.date === b.date ? (a.entryId < b.entryId ? 1 : -1) : a.date < b.date ? 1 : -1)), [loan.payments]);
  const shown = all ? list : list.slice(0, 4);
  return (
    <section aria-label="Payments" className="flex flex-col">
      {list.length === 0 ? <EmptyLine>No payments logged yet.</EmptyLine> : null}
      <ul className="m-0 flex list-none flex-col p-0">
        {shown.map((p, i) => (
          <li key={p.entryId} className={cx(i < shown.length - 1 && 'border-b border-line')}>
            <button
              type="button"
              aria-haspopup="dialog"
              onClick={() => {
                const item = items.get(p.entryId);
                if (item) onOpen(item);
              }}
              className="flex min-h-[56px] w-full items-center gap-3 bg-transparent py-2 text-left text-text"
            >
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex items-baseline justify-between gap-3 text-sm font-semibold">
                  <span>{shortDate(p.date)}</span>
                  <PlainMoney cents={p.interestCents + p.principalCents} />
                </span>
                <span className="text-xs text-muted">
                  Interest through {shortDate(p.interestThrough)}
                  {p.principalCents > 0 ? (
                    <>
                      {' · '}
                      <PlainMoney cents={p.principalCents} /> paid down
                    </>
                  ) : null}
                </span>
              </span>
              <ChevronRightIcon size={16} className="flex-none text-muted" />
            </button>
          </li>
        ))}
      </ul>
      {list.length > shown.length ? <ShowMore onClick={() => setAll(true)}>Show all {countOf(list.length, 'payment')}</ShowMore> : null}
    </section>
  );
}

// ---- Statement check ---------------------------------------------------------------------------

function StatementCheck({ loan, s, onPay }: { loan: Loan; s: LoanSummary; onPay(): void }) {
  const { state, today } = useLedger();
  const toast = useToast();
  const writer = useLoanWriter();
  const ask = useMemo(() => statementToCheck(state, loan, today), [state, loan, today]);
  const [different, setDifferent] = useState(false);
  const [text, setText] = useState('');
  const [date, setDate] = useState(ask.date);
  const [error, setError] = useState<string | null>(null);
  const [gap, setGap] = useState<{ diff: number; date: string; balance: number } | null>(null);
  const last = s.statements.at(-1);
  // This statement already matched: one quiet line, with a way to check another.
  const checked = s.statements.some((x) => x.date === ask.date && x.matches);

  async function record(date: string, balanceCents: number) {
    const already = s.statements.some((x) => x.date === date && x.balanceCents === balanceCents);
    if (!already) {
      const made = writer.make([{ draft: { kind: 'loan-statement', loan: loan.id, balanceCents }, date }]);
      if (made.problems.length > 0) {
        setError(made.problems.join(' '));
        return;
      }
      await writer.save(made.entries);
    }
    toast.show('Matches your statement.', { success: true });
    setDifferent(false);
    setGap(null);
    setText('');
  }
  const submit = useSubmit(async (what: 'yes' | 'check' | 'draw') => {
    if (what === 'yes') return ask.owedCents < 0 ? undefined : record(ask.date, ask.owedCents);
    if (what === 'draw' && gap !== null) {
      const made = writer.make([
        { draft: { kind: 'loan-draw', loan: loan.id, cents: gap.diff, note: 'Found by a statement check' }, date: gap.date },
        { draft: { kind: 'loan-statement', loan: loan.id, balanceCents: gap.balance }, date: gap.date },
      ]);
      if (made.problems.length > 0) {
        setError(made.problems.join(' '));
        return;
      }
      await writer.save(made.entries);
      toast.show('Draw added. It matches now.', { success: true });
      setDifferent(false);
      setGap(null);
      setText('');
      return;
    }
    setError(null);
    setGap(null);
    const cents = parseDollars(cleanNumber(text));
    if (cents === null) return setError('Enter what your statement shows.');
    if (!isValidLocalDate(date) || date > today) return setError('Pick the statement’s date.');
    // The engine's own figure (a credit is negative), so "Matches" and an added draw agree with its check.
    const recorded = recordedBalanceOn(state, loan.id, date);
    if (cents === recorded) return record(date, cents);
    setGap({ diff: cents - recorded, date, balance: cents });
  });
  const busy = submit.busy;

  if (checked && !different && gap === null) {
    return (
      <section aria-label="Statement check" className="flex flex-col items-start gap-0.5 border-t border-line pt-3">
        <span className="text-sm text-soft">
          <span aria-hidden="true" className="mr-1.5 text-gain">
            ✓
          </span>
          Matches your {shortDate(ask.date)} statement
        </span>
        <button type="button" onClick={() => setDifferent(true)} className="min-h-11 bg-transparent p-0 text-sm quiet-action">
          Check another statement
        </button>
      </section>
    );
  }
  return (
    <section aria-label="Statement check" className="flex flex-col gap-3 border-t border-line pt-4">
      {ask.owedCents < 0 ? (
        <p className="m-0 text-[15px] leading-snug">
          Your records show <strong className="font-semibold"><Money cents={-ask.owedCents} /></strong> more paid than drawn by {shortDate(ask.date)}: nothing owed, and a credit.
        </p>
      ) : (
        <p className="m-0 text-[15px] font-semibold leading-snug">
          {shortDate(ask.date)} statement shows <Money cents={ask.owedCents} /> owed?
        </p>
      )}
      <p className="-mt-1.5 m-0 text-xs leading-snug text-muted">The balance only, not the interest due.</p>
      {!different ? (
        <div className="flex flex-wrap gap-2">
          {ask.owedCents < 0 ? null : (
            <Button variant="secondary" disabled={busy} onClick={() => void submit.run('yes')}>
              {busy ? 'Saving…' : 'Yes'}
            </Button>
          )}
          <Button variant="ghost" onClick={() => setDifferent(true)}>
            {ask.owedCents < 0 ? 'Check a statement' : <>It&apos;s different</>}
          </Button>
        </div>
      ) : (
        <form
          className="flex flex-col gap-2.5"
          onSubmit={(e) => {
            e.preventDefault();
            void submit.run('check');
          }}
        >
          <div className="grid grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] items-start gap-2">
            <MoneyInput
              label="What it shows"
              value={text}
              onChange={(t) => {
                setText(t);
                setGap(null);
              }}
              error={error}
            />
            <TextField label="Statement date" type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} className="!px-2" />
          </div>
          <div className="flex gap-2">
            <Button type="submit" variant="secondary" disabled={busy}>
              {busy ? 'Saving…' : 'Check'}
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                setDifferent(false);
                setGap(null);
                setError(null);
              }}
            >
              Back
            </Button>
          </div>
        </form>
      )}
      {gap !== null ? (
        <div role="status" className="flex flex-col gap-2.5 rounded-2xl border border-amber/40 bg-amber/10 p-3.5 text-[13px] leading-snug">
          <p className="m-0">
            <strong className="font-semibold text-amber">
              Your statement shows <Money cents={Math.abs(gap.diff)} /> {gap.diff > 0 ? 'more' : 'less'} than your records.
            </strong>{' '}
            {gap.diff > 0
              ? 'Money drawn may be missing (taken out for something else), or a payment that lowered it is logged too big.'
              : 'A payment that lowered what you owe may be missing, or part of a payment is logged as interest.'}
          </p>
          <div className="flex flex-wrap gap-2">
            {gap.diff > 0 ? (
              <Button variant="secondary" disabled={busy} onClick={() => void submit.run('draw')}>
                Add a draw of <Money cents={gap.diff} />
              </Button>
            ) : (
              <Button variant="secondary" onClick={onPay}>
                <PlusIcon size={16} />
                Log a payment
              </Button>
            )}
            <Button variant="ghost" onClick={() => setGap(null)}>
              Not now
            </Button>
          </div>
        </div>
      ) : null}
      {gap === null && last !== undefined && !last.matches ? <p className="m-0 text-xs text-amber">The last check did not match.</p> : null}
    </section>
  );
}

// ---- Closed --------------------------------------------------------------------------------------

function ClosedNote({ loan }: { loan: Loan }) {
  const reopen = useReopen(loan);
  return (
    <Callout>
      <span className="flex flex-wrap items-center justify-between gap-2">
        This loan is closed. It is kept here with its records.
        <Button variant="secondary" disabled={reopen.busy} onClick={() => void reopen.run()}>
          {reopen.busy ? 'Saving…' : 'Reopen this loan'}
        </Button>
      </span>
    </Callout>
  );
}

// ---- Screen -----------------------------------------------------------------------------------

export function LoanPage() {
  const { id } = useParams();
  const { state, today, ready } = useLedger();
  const { quote } = usePrice();
  const wide = useIsWide();
  const [params, setParams] = useSearchParams();
  const [sheet, setSheet] = useState<SheetName | null>(() => (params.get('pay') === '1' ? 'pay' : null));
  const [entry, setEntry] = useState<EntryItem | null>(null);
  const loan = state.loans.find((l) => l.id === id);
  const price = quote?.usdCents ?? null;
  const s = useMemo(() => (loan ? loanSummary(state, loan.id, price, today) : null), [state, loan, price, today]);
  const purchases = useMemo(() => (loan ? loanPurchases(state, loan.id, price, today) : []), [state, loan, price, today]);
  // Can you keep it?'s figures as if this loan owed `drawCents` more (for "If you draw more").
  const loanId = loan?.id;
  const householdWith = useCallback((drawCents: number) => household(state, today, loanId === undefined || drawCents <= 0 ? undefined : { loanId, cents: drawCents }), [state, today, loanId]);
  useTitle(ready ? (loan?.name ?? 'Loan') : null);
  useEffect(() => {
    if (params.get('pay') === '1') setParams({}, { replace: true });
  }, [params, setParams]);

  if (!ready) return <div aria-busy="true" className="min-h-[60dvh]" />;
  if (loan === undefined || s === null) {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="m-0 font-display text-[28px] font-semibold tracking-tight lg:text-4xl">Loan</h1>
        <Card>That loan is not in your book.</Card>
        <Link to="/" className={buttonClasses('secondary', 'w-fit no-underline text-text')}>
          Back to Holdings
        </Link>
      </div>
    );
  }
  const close = () => setSheet(null);
  // The order answers, in turn: the loan (owed, available, the rate, what to do), whether the Bitcoin it bought is
  // paying off, whether income and savings can carry it, then its history and settings.
  const theLoan = (
    <TheLoan loan={loan} s={s} onPay={() => setSheet('pay')} onRate={() => setSheet('rate')} onDraw={canDrawMore(loan, s) ? () => setSheet('draw') : null} onSettings={() => setSheet('settings')}>
      <StatementCheck key={`${loan.id}-${s.statements.length}`} loan={loan} s={s} onPay={() => setSheet('pay')} />
    </TheLoan>
  );
  const payingOff = <PayingOff loan={loan} s={s} />;
  const keep = <KeepIt loan={loan} s={s} onSettings={() => setSheet('settings')} />;
  const history = (
    <History
      loan={loan}
      purchases={{ count: purchases.length, node: <Purchases loan={loan} s={s} purchases={purchases} onManage={() => setSheet('purchases')} onOpen={setEntry} /> }}
      payments={<Payments loan={loan} onOpen={setEntry} />}
    />
  );
  const settings = <LoanSettingsRow onOpen={() => setSheet('settings')} />;
  return (
    <div className="flex flex-col gap-5">
      <DetailHeader title={loan.name} sub={<GainPeek s={s} />} />
      {loan.closed ? <ClosedNote loan={loan} /> : null}
      {wide ? (
        // The loan and the plan on the left; the Bitcoin and the wide purchase list on the right.
        <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] items-start gap-5">
          <div className="flex flex-col gap-5">
            {theLoan}
            {keep}
            {settings}
          </div>
          <div className="flex flex-col gap-5">
            {payingOff}
            {history}
          </div>
        </div>
      ) : (
        <>
          {theLoan}
          {payingOff}
          {keep}
          {history}
          {settings}
        </>
      )}
      <Sheet open={sheet === 'draw'} onClose={close} title="Try a draw">
        {sheet === 'draw' ? <DrawSlider loan={loan} s={s} household={householdWith} /> : null}
      </Sheet>
      <PaymentSheet loan={loan} open={sheet === 'pay'} onClose={close} />
      <RateSheet loan={loan} rate={s.aprMillionths} open={sheet === 'rate'} onClose={close} />
      <LoanSettingsSheet loan={loan} open={sheet === 'settings'} onClose={close} onCloseLoan={() => setSheet('close')} />
      <CloseLoanSheet loan={loan} owedCents={s.principalOwedCents} open={sheet === 'close'} onClose={close} />
      <ManagePurchasesSheet loan={loan} open={sheet === 'purchases'} onClose={close} />
      {entry ? <EntrySheet run={runOf(entry)} state={state} today={today} onClose={() => setEntry(null)} /> : null}
    </div>
  );
}
