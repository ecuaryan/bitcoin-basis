import { DEBT_GUIDELINE_BP, household, interestOnlyEnd, parseDollars, type Household, type IncomeSteadiness, type InterestOnlyEnd, type Loan, type LoanSummary } from '@bitcoin-basis/engine';
import { useMemo, useState, type ReactNode } from 'react';
import { useLedger } from '../../data/ledger-provider.tsx';
import { usePrice } from '../../data/price-provider.tsx';
import { cx } from '../../lib/cx.ts';
import { MASKED_PERCENT, shortDate } from '../../lib/format.ts';
import { Money } from '../../ui/Amount.tsx';
import { Button } from '../../ui/Button.tsx';
import { Card } from '../../ui/Card.tsx';
import { MoneyInput } from '../../ui/formatted-inputs.tsx';
import { useHelp } from '../../ui/Help.tsx';
import { usePrefs } from '../../ui/prefs.tsx';
import { SectionHeader } from '../../ui/SectionHeader.tsx';
import { Segmented } from '../../ui/Segmented.tsx';
import { Sheet } from '../../ui/Sheet.tsx';
import { useSubmit } from '../../ui/use-submit.ts';
import { useToast } from '../../ui/Toast.tsx';
import { useWriter } from '../../ui/use-writer.ts';
import { centsText, cleanNumber } from '../log/model.ts';
import { FormFooter } from '../log/parts.tsx';
import { Approx } from './loan-parts.tsx';

export const KEEP_IT_HELP =
  'Two checks lenders and planners use, on your own numbers. Debt payments: what your loans require each month (interest while interest-only) plus your other debt payments, as a share of income before tax. 36% or less is the usual guideline; lenders often stop at 43%. Savings cover: how many months of bills your savings would pay if income stopped. 3 to 6 months is the usual advice, more when income is less steady. Where an interest-only period ends: what you would owe then, the payment after it, and the price your coins would need by then. All estimates at today’s rate. Not advice: they show the trade-off, the choice is yours.';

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

/** A yearly rise in tenths of a percent: `9.2%`, dots under Hide amounts (it would give the break-even away). */
function GrowthText({ tenths }: { tenths: number }) {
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
  const { state, today } = useLedger();
  const price = usePrice().quote?.usdCents ?? null;
  const help = useHelp('What do these checks mean?', KEEP_IT_HELP);
  const h = useMemo(() => household(state, today), [state, today]);
  const end = useMemo(() => interestOnlyEnd(state, loan.id, price, today), [state, loan.id, price, today]);
  const [editing, setEditing] = useState(false);
  if (loan.closed) return null;
  return (
    <Card as="section" aria-label="Can you keep it?" className="flex flex-col">
      <SectionHeader title="Can you keep it?" help={help.button} right={<span className="text-xs text-muted">Without selling</span>} className="-mt-2" />
      {help.panel}
      {h === null ? (
        <div className="flex flex-col items-start gap-3 pt-1">
          <p className="m-0 text-sm leading-relaxed text-soft">See whether your income and savings can carry this loan without selling Bitcoin.</p>
          <Button onClick={() => setEditing(true)}>Add bills and savings</Button>
        </div>
      ) : (
        <>
          <dl className="m-0 flex flex-col">
            <DebtLine h={h} />
            <Line
              label="Savings cover"
              value={h.cushionTenths === null ? '—' : <><MonthsText tenths={h.cushionTenths} /> months of bills</>}
              tone={h.cushionTenths === null ? undefined : h.cushionTenths >= h.cushionTargetMonths * 10 ? 'good' : 'warn'}
              sub={cushionSub(h, state.settings.incomeSteadiness)}
              last
            />
          </dl>
          <SteadinessPicker />
          {end === null ? <NoEndDate onSettings={onSettings} /> : <EndLines end={end} s={s} />}
          <button type="button" aria-haspopup="dialog" onClick={() => setEditing(true)} className="flex min-h-11 items-center self-start bg-transparent p-0 text-left text-[13px] font-semibold text-soft hover:text-text">
            Bills and savings as of {shortDate(h.situation.asOf)} · Change
          </button>
        </>
      )}
      <SituationSheet open={editing} onClose={() => setEditing(false)} />
    </Card>
  );
}

function DebtLine({ h }: { h: Household }) {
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
  if (h.cushionTenths !== null && h.cushionTenths >= h.cushionTargetMonths * 10) return `Enough for ${a} “${word}” income (${h.cushionTargetMonths})`;
  return `${a === 'an' ? 'An' : 'A'} “${word}” income wants ${h.cushionTargetMonths}`;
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

function NoEndDate({ onSettings }: { onSettings(): void }) {
  return (
    <p className="m-0 border-b border-line py-3 text-[13px] leading-relaxed text-muted">
      Add when interest-only ends, in{' '}
      <button type="button" aria-haspopup="dialog" onClick={onSettings} className="inline min-h-0 bg-transparent p-0 font-semibold text-soft underline decoration-line underline-offset-[3px] hover:text-text">
        Loan settings
      </button>
      , to see what’s due then and the break-even you’d need.
    </p>
  );
}

/** The end of the interest-only period: the date, the payment after it, and the price the coins need by then. */
function EndLines({ end, s }: { end: InterestOnlyEnd; s: LoanSummary }) {
  const balloon = end.repayYears === null;
  const year = end.date.slice(0, 4);
  const pace =
    end.paceCents > 0 && !end.passed ? (
      <span className="block">
        <Approx />
        <Money cents={upToDollar(end.owedThenCents)} precision="dollars" /> left by then, at your pace (<Money cents={end.paceCents} precision="dollars" /> a month)
      </span>
    ) : null;
  const payment = (
    <Line
      label={balloon ? 'If you refinance' : end.passed ? 'You pay' : 'Then you pay'}
      value={
        <>
          <Approx />
          <Money cents={upToDollar(end.paymentThenCents)} precision="dollars" /> a month
        </>
      }
      tone={toneOfShare(end.debtToIncomeThenBp)}
      sub={
        <>
          <span className="block">{balloon ? `${end.paymentYears} years at today’s rate` : `For ${end.paymentYears} years at today’s rate`}</span>
          {end.debtToIncomeThenBp === null ? null : (
            <span className="block">
              <PercentText bp={end.debtToIncomeThenBp} /> of income
            </span>
          )}
        </>
      }
      last={end.passed || s.heldSats === 0}
    />
  );
  return (
    <dl className="m-0 flex flex-col">
      <Line
        label={balloon ? 'All due' : end.passed ? 'Interest-only ended' : 'Interest-only ends'}
        value={shortDate(end.date)}
        tone={end.passed && balloon ? 'warn' : undefined}
        sub={
          end.passed ? (
            balloon ? (
              'This date has passed'
            ) : (
              `Now paid over ${end.paymentYears} years`
            )
          ) : (
            <>
              <span className="block">{awayText(end.monthsAway, end.daysAway)}</span>
              {pace}
            </>
          )
        }
      />
      {payment}
      {end.passed || s.heldSats === 0 ? null : (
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
                {end.aboveAlready ? <span className="block">The price is above it now</span> : end.growthPerYearTenths === null ? null : <span className="block"><GrowthText tenths={end.growthPerYearTenths} /> a year from today</span>}
              </>
            )
          }
          last
        />
      )}
    </dl>
  );
}

// ---- Bills and savings --------------------------------------------------------------------------

/** Income, other debt payments, bills and savings, for every loan. Saved with today's date. */
export function SituationSheet({ open, onClose }: { open: boolean; onClose(): void }) {
  return (
    <Sheet open={open} onClose={onClose} title="Can you keep it?">
      {open ? <SituationForm onClose={onClose} /> : null}
    </Sheet>
  );
}

function SituationForm({ onClose }: { onClose(): void }) {
  const { state } = useLedger();
  const { masked } = usePrefs();
  const write = useWriter();
  const toast = useToast();
  const saved = state.settings.situation;
  // The first time, income starts from Settings › Taxes (a year ÷ 12), to change if it has changed since.
  const fromWages = saved === null && state.settings.wagesCents > 0;
  const [income, setIncome] = useState(saved !== null ? centsText(saved.incomeCents) : fromWages ? centsText(Math.round(state.settings.wagesCents / 12)) : '');
  const [debt, setDebt] = useState(saved === null ? '' : centsText(saved.otherDebtCents));
  const [bills, setBills] = useState(saved === null ? '' : centsText(saved.billsCents));
  const [savings, setSavings] = useState(saved === null ? '' : centsText(saved.savingsCents));
  const [tried, setTried] = useState(false);
  const read = (text: string): number | null => parseDollars(cleanNumber(text));
  const need = (text: string, what: string): string | null => (text.trim() === '' ? `Enter ${what} (0 if none).` : read(text) === null ? 'Enter a dollar amount.' : null);
  const errors = {
    income: need(income, 'your income'),
    debt: need(debt, 'other debt payments'),
    bills: bills.trim() === '' ? 'Enter your bills.' : read(bills) === null ? 'Enter a dollar amount.' : read(bills) === 0 ? 'Bills can’t be $0.' : null,
    savings: need(savings, 'your savings'),
  };
  const ok = Object.values(errors).every((e) => e === null);
  const submit = useSubmit(async () => {
    const situation = { incomeCents: read(income) as number, otherDebtCents: read(debt) as number, billsCents: read(bills) as number, savingsCents: read(savings) as number };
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
      <p className="m-0 text-sm leading-relaxed text-soft">For every loan. Saved with today’s date, so a change starts now.</p>
      <MoneyInput
        label="Income now, per month"
        value={income}
        onChange={setIncome}
        masked={masked}
        hint={fromWages ? 'Household, before tax. From your yearly income in Settings ÷ 12: change it if it has changed.' : 'Household, before tax.'}
        error={tried ? errors.income : null}
      />
      <MoneyInput label="Other debt payments, per month" value={debt} onChange={setDebt} masked={masked} hint="Mortgage, car, cards. Loans you track here are added for you." error={tried ? errors.debt : null} />
      <MoneyInput label="All bills, per month" value={bills} onChange={setBills} masked={masked} hint="What the household needs each month, debts included." error={tried ? errors.bills : null} />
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
