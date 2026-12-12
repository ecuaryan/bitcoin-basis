import { formatAprPercent, loanSummary, type LoanSummary } from '@bitcoin-basis/engine';
import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useLedger } from '../../data/ledger-provider.tsx';
import { usePrice } from '../../data/price-provider.tsx';
import { PriceAge } from '../../ui/PriceFreshness.tsx';
import { cx } from '../../lib/cx.ts';
import { formatMoney, shortDate } from '../../lib/format.ts';
import { breakEvenWords, gaugeLeft, loanNudgeSnoozed, paymentNudge, snoozeLoanNudge } from '../../lib/loans-view.ts';
import { Amount, Money } from '../../ui/Amount.tsx';
import { useHelp } from '../../ui/Help.tsx';
import { ChevronRightIcon } from '../../ui/icons.tsx';
import { PlainMoney } from '../../ui/plain-money.tsx';
import { SectionHeader } from '../../ui/SectionHeader.tsx';
import { usePrefs } from '../../ui/prefs.tsx';
import { ChangeIcon } from '../../ui/WorthLine.tsx';

/** What the "≈" means, for the "?" next to loan figures. */
export const LOAN_ESTIMATE_HELP =
  '≈ marks an estimate. Interest you have not paid yet (since your last payment, or left over from a statement paid in part) is worked out from your rate, and each purchase’s share of the interest is split by how long its money was borrowed. Everything else comes from what you entered.';

/** What the "?" beside the loan page's big number says. */
export const LOAN_RESULT_HELP =
  'Everything this loan bought, coins already sold or spent included, less all the interest so far: paid, and owed but not paid yet. ≈ marks an estimate: each purchase’s share of the interest is split by how long its money was borrowed.';

/** What the break-even's "?" says. */
export const BREAK_EVEN_HELP =
  'The price at which the result above is zero: the Bitcoin from this loan’s purchases that you still hold would cover what every purchase cost plus the interest so far (paid, and owed but not paid yet), less what coins already sold or spent brought in.';

/** What the "?" beside "If you paid it off today" says. */
export const PAYOFF_HELP =
  'Uses the Bitcoin from this loan’s purchases that you still hold, at today’s price, against what you owe now: the balance plus interest not paid yet, billed or not (an estimate, marked ≈).';

/** A quiet "≈" before an estimated figure (read as "about"). */
export function Approx() {
  return (
    <>
      <span aria-hidden="true" className="text-muted">
        ≈{' '}
      </span>
      <span className="sr-only">about </span>
    </>
  );
}

/** The small tag on a purchase paid with a loan: the loan's name (`Home equity line`). */
export function LoanBadge({ tag, className }: { tag: string; className?: string }) {
  // The loan's name: a long one is cut short (the full name is in its title).
  return (
    <span title={tag} className={cx('max-w-[11rem] flex-none truncate rounded-md border border-line px-1.5 text-xs font-semibold leading-4 text-soft', className)}>
      {tag}
    </span>
  );
}

/** Dollars with a sign and the gain or loss color. `plain` inside links and buttons. */
export function SignedMoney({ cents, plain = false, precision = 'dollars', className }: { cents: number; plain?: boolean; precision?: 'dollars' | 'cents'; className?: string }) {
  const tone = cents < 0 ? 'text-loss' : 'text-gain';
  return <span className={cx(tone, className)}>{plain ? <PlainMoney cents={cents} precision={precision} signed /> : <Money cents={cents} precision={precision} signed />}</span>;
}

/** The big honest number's name, on the card and the loan page. */
export const GAIN_AFTER_INTEREST = 'Gain or loss after interest';

/**
 * The big number in cents, signed and in the gain or loss color, the cents a size smaller (`−$13,662` `.16`). Cents on
 * the card and the loan page alike, so the hero is exactly the purchases table's Total. `plain` inside links.
 */
export function HeroMoney({ cents, plain }: { cents: number; plain: boolean }) {
  const { masked } = usePrefs();
  // ▲ or ▼ and the colour say up or down, as everywhere else in the app (no + or − sign); screen readers hear the word.
  const icon = cents === 0 ? null : <ChangeIcon down={cents < 0} className="mr-[0.15em] text-[0.55em] align-[0.2em]" />;
  const word = <span className="sr-only">{cents < 0 ? 'down ' : cents > 0 ? 'up ' : ''}</span>;
  if (masked)
    return (
      <span className={cx('whitespace-nowrap tabular-nums', cents < 0 ? 'text-loss' : cents > 0 ? 'text-gain' : undefined)}>
        {icon}
        {word}
        {/* Hidden: the same ▲/▼ and colour, the digits masked; no sign (a + here once sat beside a ▼). */}
        {plain ? <PlainMoney cents={Math.abs(cents)} precision="cents" /> : <Money cents={Math.abs(cents)} precision="cents" />}
      </span>
    );
  const text = formatMoney(Math.abs(cents));
  const dot = text.lastIndexOf('.');
  return (
    <span className={cx('whitespace-nowrap tabular-nums', cents < 0 ? 'text-loss' : cents > 0 ? 'text-gain' : undefined)}>
      {icon}
      {word}
      {text.slice(0, dot)}
      <span className="text-[0.62em]">{text.slice(dot)}</span>
    </span>
  );
}

/** Every open loan's summary today at the live price, oldest first. */
export function useLoanSummaries(): LoanSummary[] {
  const { state, today } = useLedger();
  const { quote } = usePrice();
  const price = quote?.usdCents ?? null;
  return useMemo(() => state.loans.filter((l) => !l.closed).flatMap((l) => loanSummary(state, l.id, price, today) ?? []), [state, today, price]);
}

/** A "?" and what it opens (from `useHelp`). */
type HelpParts = { button: ReactNode; panel: ReactNode; open?: boolean };

/** One labeled figure on the loan card: a small label (and its "?" on the loan page), the value, and an optional line under it. */
function Tile({ label, help, children, sub }: { label: string; help?: ReactNode; children: ReactNode; sub?: ReactNode }) {
  return (
    <span className="flex min-w-0 flex-col gap-1 @min-[40rem]:px-5 @min-[40rem]:first:pl-0 @min-[40rem]:last:pr-0">
      <span className="flex items-center gap-1 text-xs text-muted">
        {label}
        {help}
      </span>
      <span className="text-base font-semibold leading-snug @min-[40rem]:text-lg">{children}</span>
      {sub ? <span className="text-xs leading-snug text-muted">{sub}</span> : null}
    </span>
  );
}

/** Price against break-even: break-even is the mark in the middle, the dot is today’s price (red below, green above). */
function BreakEvenGauge({ s, breakEven, masked, help }: { s: LoanSummary; breakEven: number; masked: boolean; help?: ReactNode }) {
  const price = s.priceCents;
  const { quote } = usePrice();
  const words = breakEvenWords(price, breakEven, masked);
  const short = breakEvenWords(price, breakEven, masked, true);
  const tone = price === null || price === breakEven ? 'text-soft' : price < breakEven ? 'text-loss' : 'text-gain';
  const dot = price === null || price === breakEven ? 'bg-soft' : price < breakEven ? 'bg-loss' : 'bg-gain';
  return (
    <span className="flex flex-col gap-2.5 rounded-2xl bg-bg px-3 pb-2.5 pt-3 @min-[40rem]:px-4 @min-[40rem]:pt-4">
      <span className="flex items-end justify-between gap-3">
        <span className="flex min-w-0 flex-col gap-1.5">
          <span className="flex items-center gap-1 text-xs text-muted @min-[40rem]:text-[13px]">
            Break-even price
            {help}
          </span>
          <span className="font-display text-[26px] font-semibold leading-none tracking-[-0.015em] tabular-nums @min-[40rem]:text-[32px]">
            {s.overallResultEstimated ? <Approx /> : null}
            <PlainMoney cents={breakEven} />
          </span>
        </span>
        {short !== null ? (
          <span className={cx('mb-0.5 flex-none rounded-full px-2.5 py-1 text-xs font-semibold @min-[40rem]:text-[13px]', tone, price !== null && price < breakEven ? 'bg-loss/15' : price !== null && price > breakEven ? 'bg-gain/15' : 'bg-line')}>
            <span aria-hidden="true">{short}</span>
            <span className="sr-only">. {words}</span>
          </span>
        ) : null}
      </span>
      <span aria-hidden="true" className="relative block h-6">
        <span className="absolute left-0 right-1/2 top-[9px] h-1.5 rounded-l-full bg-loss/30" />
        <span className="absolute left-1/2 right-0 top-[9px] h-1.5 rounded-r-full bg-gain/30" />
        <span className="absolute left-1/2 top-1 -ml-px h-4 w-0.5 rounded-sm bg-text" />
        {price === null || masked ? null : (
          <span data-testid="gauge-dot" className={cx('absolute top-[5px] -ml-[7px] size-3.5 rounded-full ring-[3px] ring-bg', dot)} style={{ left: `${gaugeLeft(price, breakEven)}%` }} />
        )}
      </span>
      <span className="-mt-1.5 flex justify-between gap-2 text-xs text-muted @min-[40rem]:text-xs">
        <span>
          {price === null ? null : (
            <>
              Price now{' '}
              {/* The market's price, not yours: shown with amounts hidden, like the header price. */}
              <span className="font-semibold text-text tabular-nums">{formatMoney(price, { precision: 'dollars' })}</span>
              <PriceAge quote={quote} />
            </>
          )}
        </span>
      </span>
    </span>
  );
}

/**
 * What is owed and what is left to draw, side by side and large, the two figures checked most often; the credit bar and
 * the limit under them when the loan has one. Over the limit, the right side says by how much, in the loss colour.
 */
export function CreditLine({ owed, available, limit }: { owed: number; available: number | null; limit: number | null }) {
  const used = limit === null || available === null || limit <= 0 ? null : Math.min(100, Math.max(0, ((limit - available) / limit) * 100));
  const big = 'font-display text-[26px] font-semibold leading-none tracking-[-0.01em] tabular-nums @min-[40rem]:text-[30px]';
  return (
    <span role="group" aria-label="Owed and available" className="flex flex-col gap-2.5">
      <span className="flex items-end justify-between gap-4">
        <span className="flex min-w-0 flex-col gap-1.5">
          <span className="text-xs text-muted @min-[40rem]:text-[13px]">Owed</span>
          <span className={big}>
            <PlainMoney cents={owed} />
          </span>
        </span>
        {available === null || limit === null ? null : (
          <span className="flex min-w-0 flex-col items-end gap-1.5 text-right">
            <span className="text-xs text-muted @min-[40rem]:text-[13px]">{available < 0 ? 'Over the limit by' : 'Available'}</span>
            <span className={cx(big, available < 0 ? 'text-loss' : 'text-text')}>
              <PlainMoney cents={Math.abs(available)} />
            </span>
          </span>
        )}
      </span>
      {used === null || limit === null ? null : (
        <>
          <span aria-hidden="true" className="block h-1.5 overflow-hidden rounded-full bg-line">
            <span className={cx('block h-1.5 rounded-full', available !== null && available < 0 ? 'bg-loss' : 'bg-accent')} style={{ width: `${used}%` }} />
          </span>
          <span className="text-xs text-muted">
            Limit <PlainMoney cents={limit} />
          </span>
        </>
      )}
    </span>
  );
}

/** The loan page's additions to the top half: its "?"s (the card is one link, so it has none). */
export interface LoanTopExtras {
  estimate: HelpParts;
  breakEven: HelpParts;
  payoff: HelpParts;
}

/**
 * What is in the result, as a short list that adds up: worth now, plus what coins already sold or spent (or a frozen
 * platform paid back) brought in, less what every purchase cost and the interest on it (paid, and not paid yet). Under the loan page's "?".
 */
export function ResultBreakdown({ s }: { s: LoanSummary }) {
  if (s.valueCents === null || s.overallResultCents === null) return null;
  const approx = s.interestOnPurchasesEstimated ? <Approx /> : null;
  const rows: [string, ReactNode][] = [
    ['Worth now', <PlainMoney key="v" cents={s.valueCents} />],
    ...(s.proceedsCents > 0 ? ([['Sold or spent', <>+ <PlainMoney cents={s.proceedsCents} /></>]] as [string, ReactNode][]) : []),
    ...(s.recoveredCents > 0 ? ([['Paid back', <>+ <PlainMoney cents={s.recoveredCents} /></>]] as [string, ReactNode][]) : []),
    ['Cost of purchases', <>− <PlainMoney cents={s.purchasesCostCents} /></>],
    [s.interestNotOnPurchasesCents > 0 ? 'Interest paid on purchases' : 'Interest paid', <>{approx}− <PlainMoney cents={s.interestOnPurchasesCents} /></>],
    ...(s.unpaidInterestOnPurchasesCents > 0 ? ([['Interest not paid yet', <><Approx />− <PlainMoney cents={s.unpaidInterestOnPurchasesCents} /></>]] as [string, ReactNode][]) : []),
  ];
  const result = s.overallResultCents;
  return (
    <dl aria-label="What is in the result" className="m-0 rounded-[14px] bg-surface-2 px-3.5 py-1 text-[13px] tabular-nums">
      {rows.map(([k, v]) => (
        <div key={k} className="flex justify-between gap-4 py-1.5">
          <dt className="text-soft">{k}</dt>
          <dd className="m-0 text-right">{v}</dd>
        </div>
      ))}
      <div className={cx('flex justify-between gap-4 border-t border-line py-2 font-semibold', result > 0 ? 'text-gain' : result < 0 ? 'text-loss' : 'text-text')}>
        <dt>{GAIN_AFTER_INTEREST}</dt>
        <dd className="m-0 text-right">
          {s.overallResultEstimated ? <Approx /> : null}
          {result > 0 ? '+ ' : result < 0 ? '− ' : ''}
          <PlainMoney cents={Math.abs(result)} />
        </dd>
      </div>
    </dl>
  );
}

/**
 * The top half of a loan, the same on the Holdings card and the loan page: the whole result after interest (coins already
 * sold or spent included), price against break-even, owed and available (`CreditLine`), and up to three labeled figures. Its math is behind the loan page's "?"
 * (`ResultBreakdown`), not written out under it. Put it in a container (`@container`): wide from 40rem of it.
 */
/** `credit: false` leaves out what is owed and available, for the loan page, where its loan card shows them. */
export function LoanTop({ s, extras, credit = true }: { s: LoanSummary; extras?: LoanTopExtras; credit?: boolean }) {
  const { masked } = usePrefs();
  const plain = extras === undefined;
  const bought = s.purchaseCount > 0;
  const allHeld = s.frozenSats === 0 && s.soldSats === 0 && s.otherGoneSats === 0;
  const unpaid = s.owedNowCents - s.principalOwedCents;
  // The part of it on the latest statement, as the lender's "amount due" shows it (the rest built up since).
  const billed = s.accruedBilledThrough === null ? 0 : s.unpaidBilledInterestCents + s.accruedBilledCents;
  const limit = s.creditLimitCents;
  const available = s.availableCreditCents;
  const left = s.payoffLeftoverSats;
  return (
    <>
      {bought ? (
        <span className="flex flex-col gap-4 @min-[40rem]:grid @min-[40rem]:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)] @min-[40rem]:items-center @min-[40rem]:gap-8">
          <span className="flex flex-col gap-1.5 @min-[40rem]:gap-2">
            <span className="flex items-center gap-1 text-xs text-muted @min-[40rem]:text-[13px]">
              {GAIN_AFTER_INTEREST}
              {extras?.estimate.button}
            </span>
            <span className="font-display text-[34px] font-semibold leading-none tracking-[-0.02em] @min-[40rem]:text-5xl">
              {s.overallResultCents === null ? (
                '—'
              ) : (
                <>
                  {s.overallResultEstimated ? <Approx /> : null}
                  <HeroMoney cents={s.overallResultCents} plain={plain} />
                </>
              )}
            </span>
          </span>
          {s.breakEvenPriceCents === null ? null : <BreakEvenGauge s={s} breakEven={s.breakEvenPriceCents} masked={masked} help={extras?.breakEven.button} />}
        </span>
      ) : (
        <span className="text-[13px] text-muted">{plain ? 'No purchases linked yet. Open it to add them.' : 'No purchases linked yet. Add them below.'}</span>
      )}
      {extras?.estimate.open ? <ResultBreakdown s={s} /> : null}
      {extras?.estimate.panel}
      {extras?.breakEven.panel}
      {credit ? <CreditLine owed={s.principalOwedCents} available={available} limit={limit} /> : null}
      <span className="grid grid-cols-2 gap-x-3.5 gap-y-4 @min-[40rem]:grid-cols-3 @min-[40rem]:gap-0 @min-[40rem]:divide-x @min-[40rem]:divide-line @min-[40rem]:border-t @min-[40rem]:border-line @min-[40rem]:pt-4">
        {bought ? (
          <Tile
            label="Bitcoin held"
            sub={
              s.valueCents === null && allHeld ? null : (
                <>
                  {/* What it is worth at today's price (the "?" breakdown's Worth now), then how much of what was bought is left. */}
                  {s.valueCents === null ? null : (
                    <span className="block">
                      Worth <PlainMoney cents={s.valueCents} />
                    </span>
                  )}
                  {allHeld ? null : (
                    <span className="block">
                      of <Amount sats={s.boughtSats} showUnit interactive={false} /> bought
                    </span>
                  )}
                </>
              )
            }
          >
            <Amount sats={s.heldSats} showUnit interactive={false} />
          </Tile>
        ) : null}
        <Tile
          label="Interest paid"
          sub={
            unpaid > 0 ? (
              <>
                <span className="block">
                  <Approx />
                  <PlainMoney cents={unpaid} /> not paid yet
                </span>
                {billed > 0 && billed < unpaid && s.accruedBilledThrough !== null ? (
                  <span className="block">
                    <Approx />
                    <PlainMoney cents={billed} /> of it billed <span className="whitespace-nowrap">{shortDate(s.accruedBilledThrough)}</span>
                  </span>
                ) : null}
              </>
            ) : null
          }
        >
          <PlainMoney cents={s.interestPaidCents} />
        </Tile>
        {left !== null && s.heldSats > 0 ? (
          <Tile
            label="If paid off today"
            help={extras?.payoff.button}
            sub={left > 0 ? 'left over' : left < 0 ? 'short' : null}
          >
            {left === 0 ? 'Just enough' : <PayoffSats sats={left} estimated={s.owedNowEstimated} word={false} />}
          </Tile>
        ) : null}
      </span>
      {extras?.payoff.panel}
    </>
  );
}

/**
 * What paying it off today leaves (positive) or lacks (negative), never better than it is: a shortfall rounds up and a
 * leftover down at 4 decimals (or to the cent in USD; sats are exact), so a shortfall is never shown smaller and a
 * leftover never bigger.
 */
export function PayoffSats({ sats, estimated, word = true }: { sats: number; estimated: boolean; word?: boolean }) {
  return (
    <span className={sats < 0 ? 'text-loss' : 'text-gain'}>
      {estimated ? <Approx /> : null}
      <Amount sats={Math.abs(sats)} short showUnit interactive={false} round={sats < 0 ? 'up' : 'down'} />
      {word ? <span className="text-[0.8em] font-medium">{sats < 0 ? ' short' : ' left over'}</span> : null}
    </span>
  );
}

/** One loan on Holdings: its name and rate over `LoanTop`. The whole card opens the loan page. */
function LoanBlock({ s }: { s: LoanSummary }) {
  return (
    <Link
      to={`/loans/${s.loanId}`}
      className="press-soft @container flex flex-col gap-4 rounded-[20px] border border-line bg-surface p-4 text-text no-underline hover:bg-surface-2 hover:text-text active:bg-surface-2 lg:gap-5 lg:px-6 lg:py-5"
    >
      <span className="flex items-center gap-2">
        <span className="truncate text-[15px] font-semibold @min-[40rem]:text-base">{s.name}</span>
        <span className="flex-none rounded-md border border-line px-1.5 text-xs font-semibold leading-5 text-soft">{formatAprPercent(s.aprMillionths)} APR</span>
        <span className="ml-auto flex flex-none items-center gap-1 text-[13px] font-semibold text-soft">
          <span className="hidden @min-[40rem]:inline">Open loan</span>
          <ChevronRightIcon size={16} className="text-muted" />
        </span>
      </span>
      <LoanTop s={s} />
    </Link>
  );
}

/** Holdings: one block per open loan. Nothing at all when there is no loan. */
export function LoansSection({ className }: { className?: string }) {
  const loans = useLoanSummaries();
  const help = useHelp('What does ≈ mean?', LOAN_ESTIMATE_HELP);
  if (loans.length === 0) return null;
  return (
    <section aria-label="Loans" className={cx('flex flex-col gap-2', className)}>
      <SectionHeader title="Loans" help={help.button} className="px-0.5" />
      {help.panel ? <div className="-mt-1 px-0.5">{help.panel}</div> : null}
      <div className="flex flex-col gap-2">
        {loans.map((s) => (
          <LoanBlock key={s.loanId} s={s} />
        ))}
      </div>
    </section>
  );
}

/** Once a statement has closed and no payment is logged for it: one calm reminder. Not now waits for the next one. */
export function LoanNudge() {
  const { state, today } = useLedger();
  const nudge = useMemo(() => paymentNudge(state, today), [state, today]);
  const [snoozed, setSnoozed] = useState<string | null>(null);
  if (nudge === null || snoozed === nudge.cycleEnd || loanNudgeSnoozed(nudge.cycleEnd)) return null;
  return (
    <section aria-label="Loan payment reminder" className="flex w-full items-center gap-1 rounded-2xl border border-line bg-surface pl-3.5 lg:max-w-[640px]">
      <Link to={`/loans/${nudge.loanId}?pay=1`} className="flex min-h-14 min-w-0 flex-1 flex-col justify-center gap-0.5 py-2 text-text no-underline hover:text-text">
        <span className="flex items-center gap-1 text-sm font-semibold">
          Log your {nudge.name} payment
          <ChevronRightIcon size={14} className="flex-none text-muted" />
        </span>
        <span className="text-xs text-muted">
          Statement closed {shortDate(nudge.cycleEnd)} · about <PlainMoney cents={nudge.interestCents} /> interest
        </span>
      </Link>
      <button
        type="button"
        onClick={() => {
          snoozeLoanNudge(nudge.cycleEnd);
          setSnoozed(nudge.cycleEnd);
        }}
        className="min-h-11 flex-none bg-transparent px-3.5 text-xs font-semibold text-muted hover:text-text"
      >
        Not now
      </button>
    </section>
  );
}
