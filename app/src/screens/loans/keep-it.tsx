import { DEBT_GUIDELINE_BP, household, interestOnlyEnd, monthlyIncomeOn, parseDollars, requiredPayment, type Household, type IncomeSteadiness, type InterestOnlyEnd, type Loan, type LoanSummary } from '@bitcoin-basis/engine';
import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useLedger } from '../../data/ledger-provider.tsx';
import { usePrice } from '../../data/price-provider.tsx';
import { cx } from '../../lib/cx.ts';
import { MASKED_PERCENT, shortDate } from '../../lib/format.ts';
import { Money } from '../../ui/Amount.tsx';
import { Button } from '../../ui/Button.tsx';
import { Card } from '../../ui/Card.tsx';
import { ChevronRightIcon } from '../../ui/icons.tsx';
import { MoneyInput } from '../../ui/formatted-inputs.tsx';
import { usePrefs } from '../../ui/prefs.tsx';
import { SectionHeader } from '../../ui/SectionHeader.tsx';
import { Segmented } from '../../ui/Segmented.tsx';
import { Sheet } from '../../ui/Sheet.tsx';
import { useSubmit } from '../../ui/use-submit.ts';
import { useToast } from '../../ui/Toast.tsx';
import { useWriter } from '../../ui/use-writer.ts';
import { centsText, cleanNumber } from '../log/model.ts';
import { FormFooter } from '../log/parts.tsx';
import { taxProfileSet } from '../records/settings-logic.ts';
import { FactRow } from './loan-details.tsx';
import { Approx } from './loan-parts.tsx';

const STEADINESS: readonly { value: IncomeSteadiness; label: string }[] = [
  { value: 'shaky', label: 'Shaky' },
  { value: 'okay', label: 'Okay' },
  { value: 'steady', label: 'Steady' },
];

/** Debt payments of income, whole percent rounded up (the engine's share is already rounded up). */
export const percentOfBp = (bp: number): number => Math.ceil(bp / 100);
/** Over the guideline, judged on the percent shown, so the color never disagrees with the number. */
export const overGuideline = (bp: number): boolean => percentOfBp(bp) > DEBT_GUIDELINE_BP / 100;
/** Up to the next whole dollar: a cost or a price to reach is never shown below what it is. */
export const upToDollar = (cents: number): number => Math.ceil(cents / 100) * 100;
/** A number of tenths with one decimal: `46` → `4.6`. */
export const tenthsText = (tenths: number): string => `${Math.floor(tenths / 10)}.${tenths % 10}`;

/** `8 years 7 months away`, `3 months away`, `20 days away`, `Today`. */
export function awayText(months: number, days: number): string {
  const y = Math.floor(months / 12);
  const m = months % 12;
  const parts = [y > 0 ? `${y} ${y === 1 ? 'year' : 'years'}` : '', m > 0 ? `${m} ${m === 1 ? 'month' : 'months'}` : ''].filter((p) => p !== '');
  if (parts.length > 0) return `${parts.join(' ')} away`;
  return days > 0 ? `${days} ${days === 1 ? 'day' : 'days'} away` : 'Today';
}


/** A share of income: `37%`, dots under Hide amounts. */
export function PercentText({ bp }: { bp: number }) {
  const { masked } = usePrefs();
  return <>{masked ? MASKED_PERCENT : `${percentOfBp(bp)}%`}</>;
}

/** Months of bills: `4.6`, dots under Hide amounts. */
export function MonthsText({ tenths }: { tenths: number }) {
  const { masked } = usePrefs();
  return <>{masked ? '•.•' : tenthsText(tenths)}</>;
}

/** A rise in tenths of a percent: `9.2%`, dots under Hide amounts (it would give the break-even away). */
function TenthsPercent({ tenths }: { tenths: number }) {
  const { masked } = usePrefs();
  return <>{masked ? MASKED_PERCENT : `${tenthsText(tenths)}%`}</>;
}

/** A row: the label, the value (bold, toned) and a quiet line or two under it. */
function Line({ label, value, tone, sub, last = false }: { label: string; value: ReactNode; tone?: 'good' | 'warn' | undefined; sub?: ReactNode; last?: boolean }) {
  return (
    <div className={cx('flex items-baseline justify-between gap-4 py-2.5 text-[14px] leading-5', !last && 'border-b border-line')}>
      <dt className="flex-none text-soft">{label}</dt>
      <dd className="m-0 flex min-w-0 flex-col items-end gap-0.5 text-right">
        <span className={cx('font-semibold tabular-nums', tone === 'good' && 'text-gain', tone === 'warn' && 'text-amber')}>{value}</span>
        {sub ? <span className="text-xs leading-snug text-muted">{sub}</span> : null}
      </dd>
    </div>
  );
}

const toneOfShare = (bp: number | null): 'good' | 'warn' | undefined => (bp === null ? undefined : overGuideline(bp) ? 'warn' : 'good');

/**
 * "Can you keep it?": whether the household's income and savings can carry its loans without selling, how steady the
 * income feels (which sets the savings to aim for), and what the end of this loan's interest-only period asks for.
 * Debt payments and savings are household-wide, so every loan shows the same two rows. Shown for an open loan.
 */
export function KeepIt({ loan, s, onSettings }: { loan: Loan; s: LoanSummary; onSettings(): void }) {
  const { state, entries, today } = useLedger();
  const incomeSet = useMemo(() => taxProfileSet(entries).wages, [entries]);
  const price = usePrice().quote?.usdCents ?? null;
  const h = useMemo(() => household(state, today), [state, today]);
  const end = useMemo(() => interestOnlyEnd(state, loan.id, price, today), [state, loan.id, price, today]);
  const [editing, setEditing] = useState(false);
  if (loan.closed) return null;
  return (
    <Card as="section" aria-label="Can you keep it?" className="flex flex-col">
      <SectionHeader title="Can you keep it?" right={<span className="text-xs text-muted">Without selling</span>} className="-mt-2" />
      {h === null ? (
        <div className="flex flex-col items-start gap-3 pt-1">
          <p className="m-0 text-sm leading-relaxed text-soft">See whether your income and savings can carry this loan without selling Bitcoin.</p>
          <Button onClick={() => setEditing(true)}>Add income, bills and savings</Button>
        </div>
      ) : (
        <>
          <dl className="m-0 flex flex-col">
            <DebtLine h={h} incomeSet={incomeSet} />
            <Line
              label="Savings cover"
              value={h.cushionTenths === null ? '—' : <><MonthsText tenths={h.cushionTenths} /> months of bills</>}
              tone={h.cushionTenths === null ? undefined : h.cushionTenths >= h.cushionTargetMonths * 10 ? 'good' : 'warn'}
              sub={cushionSub(h, state.settings.incomeSteadiness)}
              last
            />
          </dl>
          <SteadinessPicker />
          {end === null ? null : <EndLines end={end} s={s} />}
          <ul className="m-0 flex list-none flex-col border-t border-line p-0">
            {end === null ? <FactRow f={{ k: 'When interest-only ends', v: <span className="font-normal text-muted">Add</span>, onOpen: onSettings }} last={false} /> : null}
            <FactRow f={{ k: 'Income, bills and savings', v: <span className="whitespace-nowrap font-normal text-muted">{shortDate(h.situation.asOf)}</span>, onOpen: () => setEditing(true) }} last />
          </ul>
        </>
      )}
      <SituationSheet open={editing} onClose={() => setEditing(false)} />
    </Card>
  );
}

function DebtLine({ h, incomeSet }: { h: Household; incomeSet: boolean }) {
  if (!incomeSet) {
    return (
      <Line
        label="Debt payments"
        value="—"
        sub={
          <Link to="/settings#taxes" className="font-semibold">
            Add your income in Settings
          </Link>
        }
      />
    );
  }
  if (h.debtToIncomeBp === null) {
    return (
      <Line
        label="Debt payments"
        value="No income now"
        tone="warn"
        sub={
          <>
            <Money cents={upToDollar(h.debtPaymentsCents)} precision="dollars" /> a month to pay
          </>
        }
      />
    );
  }
  return (
    <Line
      label="Debt payments"
      value={
        <>
          <PercentText bp={h.debtToIncomeBp} /> of income
        </>
      }
      tone={toneOfShare(h.debtToIncomeBp)}
      sub={`Guideline: ${DEBT_GUIDELINE_BP / 100}% or less`}
    />
  );
}

function cushionSub(h: Household, steadiness: IncomeSteadiness): string {
  const word = (STEADINESS.find((o) => o.value === steadiness) as { label: string }).label.toLowerCase();
  const a = steadiness === 'okay' ? 'an' : 'a';
  // One sentence either way; "Enough ·" in front when it is met (the color says the same).
  const wants = `${a} “${word}” income wants ${h.cushionTargetMonths}`;
  if (h.cushionTenths !== null && h.cushionTenths >= h.cushionTargetMonths * 10) return `Enough · ${wants}`;
  return `${wants.charAt(0).toUpperCase()}${wants.slice(1)}`;
}

/** How steady the income feels. Saved as soon as it is picked (it only sets the months of savings to aim for). */
function SteadinessPicker() {
  const { state } = useLedger();
  const write = useWriter();
  const [pending, setPending] = useState<IncomeSteadiness | null>(null);
  const value = pending ?? state.settings.incomeSteadiness;
  return (
    <div className="flex flex-col gap-1.5 border-b border-line pb-3">
      <span className="text-xs text-muted">How steady is your income?</span>
      <Segmented<IncomeSteadiness>
        label="How steady is your income?"
        value={value}
        options={STEADINESS}
        onChange={(v) => {
          setPending(v);
          void write({ kind: 'settings', patch: { incomeSteadiness: v } }).finally(() => setPending(null));
        }}
      />
    </div>
  );
}

const yearsText = (n: number): string => `${n} ${n === 1 ? 'year' : 'years'}`;

/** The first row: when interest-only ends (or the balance is due), and how far away it is. */
function whenLine(end: InterestOnlyEnd): { label: string; value: string; sub: ReactNode; tone?: 'warn' } {
  if (end.overdue) return { label: 'All due', value: shortDate(end.dueDate), sub: 'This date has passed', tone: 'warn' };
  if (end.passed) return { label: 'Interest-only ended', value: shortDate(end.date), sub: `Now paid off by ${shortDate(end.dueDate)}` };
  const away = <span className="block">{awayText(end.monthsAway, end.daysAway)}</span>;
  // A note only: what was paid down lately, carried on. The figures below assume no paydown, so they are never too rosy.
  const pace =
    end.paceCents > 0 ? (
      <span className="block">
        <Approx />
        <Money cents={upToDollar(end.owedThenCents)} precision="dollars" /> left if you keep paying it down <Money cents={end.paceCents} precision="dollars" /> a month
      </span>
    ) : null;
  return {
    label: end.repayYears === null ? 'All due' : 'Interest-only ends',
    value: shortDate(end.date),
    sub: (
      <>
        {away}
        {pace}
      </>
    ),
  };
}

/** The end of the interest-only period: the date, the payment after it, and the price the coins need by then. */
function EndLines({ end, s }: { end: InterestOnlyEnd; s: LoanSummary }) {
  const when = whenLine(end);
  const year = end.date.slice(0, 4);
  const showBreakEven = !end.passed && s.heldSats > 0;
  return (
    <dl className="m-0 flex flex-col">
      <Line label={when.label} value={when.value} tone={when.tone} sub={when.sub} />
      <Line
        label={end.refinance ? 'If you refinance' : end.passed ? 'You pay' : 'Then you pay'}
        value={
          <>
            <Approx />
            <Money cents={upToDollar(end.paymentThenCents)} precision="dollars" /> a month
          </>
        }
        tone={toneOfShare(end.debtToIncomeThenBp)}
        sub={
          <>
            <span className="block">{end.refinance ? `${yearsText(end.paymentYears)} at today’s rate` : end.passed ? 'Today’s required payment' : `For ${yearsText(end.paymentYears)} at today’s rate`}</span>
            {end.refinance ? <span className="block">If a lender approves</span> : null}
            {end.debtToIncomeThenBp === null ? null : (
              <span className="block">
                <PercentText bp={end.debtToIncomeThenBp} /> of income
              </span>
            )}
          </>
        }
        last={!showBreakEven}
      />
      {showBreakEven ? (
        <Line
          label="Break-even by then"
          value={
            end.breakEvenThenCents === null ? (
              'Covered'
            ) : (
              <>
                <Approx />
                <Money cents={upToDollar(end.breakEvenThenCents)} precision="dollars" />
              </>
            )
          }
          tone={end.aboveAlready ? 'good' : undefined}
          sub={
            end.breakEvenThenCents === null ? (
              'What already left covers it'
            ) : (
              <>
                <span className="block">With interest to {year}</span>
                <span className="block">Before tax</span>
                {end.aboveAlready ? (
                  <span className="block">The price is above it now</span>
                ) : end.growthPerYearTenths !== null ? (
                  <span className="block">
                    <TenthsPercent tenths={end.growthPerYearTenths} /> a year from today
                  </span>
                ) : end.riseNeededTenths !== null ? (
                  <span className="block">
                    <TenthsPercent tenths={end.riseNeededTenths} /> above today’s price
                  </span>
                ) : null}
              </>
            )
          }
          last
        />
      ) : null}
    </dl>
  );
}

// ---- Income, bills and savings -------------------------------------------------------------------

/** Income, debt payments, everything else and savings, for every loan. Saved with today's date. */
export function SituationSheet({ open, onClose }: { open: boolean; onClose(): void }) {
  return (
    <Sheet open={open} onClose={onClose} title="Income, bills and savings">
      {open ? <SituationForm onClose={onClose} /> : null}
    </Sheet>
  );
}

/** A worked-out line under the fields: label, then the amount, never typed. */
function SumLine({ label, sub, cents, total = false }: { label: string; sub?: string; cents: number | null; total?: boolean }) {
  return (
    <div className={cx('flex items-baseline justify-between gap-4 py-2 text-sm', total ? 'border-t border-line font-semibold' : 'text-soft')}>
      <dt className="flex flex-col">
        {label}
        {sub ? <span className="text-xs font-normal text-muted">{sub}</span> : null}
      </dt>
      <dd className="m-0 tabular-nums">{cents === null ? '—' : <Money cents={cents} />}</dd>
    </div>
  );
}

function SituationForm({ onClose }: { onClose(): void }) {
  const { state, entries, today } = useLedger();
  const { masked } = usePrefs();
  const write = useWriter();
  const toast = useToast();
  const saved = state.settings.situation;
  const incomeSet = useMemo(() => taxProfileSet(entries).wages, [entries]);
  const [debt, setDebt] = useState(saved === null ? '' : centsText(saved.otherDebtCents));
  const [living, setLiving] = useState(saved === null ? '' : centsText(saved.livingCents));
  const [savings, setSavings] = useState(saved === null ? '' : centsText(saved.savingsCents));
  const [tried, setTried] = useState(false);
  const read = (text: string): number | null => parseDollars(cleanNumber(text));
  const need = (text: string, what: string): string | null => (text.trim() === '' ? `Enter ${what} (0 if none).` : read(text) === null ? 'Enter a dollar amount.' : null);
  const errors = {
    debt: need(debt, 'your debt payments'),
    living: living.trim() === '' ? 'Enter what else you must pay.' : read(living) === null ? 'Enter a dollar amount.' : read(living) === 0 ? 'This can’t be $0.' : null,
    savings: need(savings, 'your savings'),
  };
  const ok = Object.values(errors).every((e) => e === null);
  // The loans tracked here, never typed in: their payments are added, shown so it is clear what to leave out.
  const loanPayments = useMemo(() => state.loans.filter((l) => !l.closed).map((l) => ({ id: l.id, name: l.name, cents: requiredPayment(l, today) })).filter((l) => l.cents > 0), [state.loans, today]);
  const debtCents = read(debt);
  const livingCents = read(living);
  const loansCents = loanPayments.reduce((t, l) => t + l.cents, 0);
  const debtAllCents = debtCents === null ? null : debtCents + loansCents;
  const allCents = debtAllCents === null || livingCents === null ? null : debtAllCents + livingCents;
  const submit = useSubmit(async () => {
    const situation = { otherDebtCents: debtCents as number, livingCents: livingCents as number, savingsCents: read(savings) as number };
    // Saved even when nothing changed, so "as of" says the numbers were checked today.
    const written = await write({ kind: 'settings', patch: { situation } }, { evenIfSame: true });
    if (written === null) return;
    toast.show('Saved.', { success: true });
    onClose();
  });
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        setTried(true);
        if (ok) void submit.run();
      }}
    >
      {/* Income is kept in one place, Settings, with its changes over time: shown here as a row that opens it there. */}
      <Link to="/settings#taxes" className="press-soft flex min-h-12 items-center gap-3 rounded-xl bg-surface-2 px-4 py-2 text-left text-text no-underline">
        <span className="flex min-w-0 flex-col text-sm">
          <span className="text-soft">Income before tax, per month</span>
          <span className="text-xs text-muted">{incomeSet ? 'From Settings: change it there' : 'Not entered yet: add it in Settings'}</span>
        </span>
        <span className="ml-auto text-sm font-semibold tabular-nums">{incomeSet ? <Money cents={monthlyIncomeOn(state.settings, today)} /> : '—'}</span>
        <ChevronRightIcon size={16} className="flex-none text-muted" />
      </Link>
      {/* The loans tracked here sit right under the debt field, already counted, so it is plain they are not typed in. */}
      <div className="flex flex-col gap-2">
        <MoneyInput
          label={loanPayments.length > 0 ? 'Other debt payments, per month' : 'Debt payments, per month'}
          value={debt}
          onChange={setDebt}
          masked={masked}
          hint="Mortgage, car, student loans, card minimums."
          error={tried ? errors.debt : null}
        />
        {loanPayments.length > 0 ? (
          <dl className="m-0 flex flex-col rounded-xl bg-surface-2 px-4 py-1" aria-label="Debt payments, worked out">
            {loanPayments.map((l) => (
              <SumLine key={l.id} label={`+ ${l.name}`} sub="Added for you" cents={l.cents} />
            ))}
            <SumLine label="Debt payments in all" cents={debtAllCents} total />
          </dl>
        ) : null}
      </div>
      <div className="flex flex-col gap-2">
        <MoneyInput label="Everything else you must pay, per month" value={living} onChange={setLiving} masked={masked} hint="Food, utilities, insurance, childcare. Not debt payments." error={tried ? errors.living : null} />
        <dl className="m-0 flex flex-col rounded-xl bg-surface-2 px-4 py-1" aria-label="All bills, worked out">
          <SumLine label="All bills, per month" sub={loanPayments.length > 0 ? 'Debt payments in all + everything else' : 'Debt payments + everything else'} cents={allCents} />
        </dl>
      </div>
      <MoneyInput label="Savings" value={savings} onChange={setSavings} masked={masked} hint="Cash you could live on. Not Bitcoin." error={tried ? errors.savings : null} />
      <FormFooter>
        <Button variant="secondary" onClick={onClose} size="big">
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={submit.busy} size="big" className="flex-1">
          {submit.busy ? 'Saving…' : 'Save'}
        </Button>
      </FormFooter>
    </form>
  );
}
