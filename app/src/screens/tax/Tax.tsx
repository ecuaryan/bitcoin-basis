import { type IncomeItem, form8949Csv, incomeCsv, LOAN_INTEREST_CPA_NOTE, loanInterestByYear, yearOf, yearSummary } from '@bitcoin-basis/engine';
import { taxTableNotice } from '../../lib/tax-table-notice.ts';
import { useSubmit } from '../../ui/use-submit.ts';
import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useLedger } from '../../data/ledger-provider.tsx';
import { cx } from '../../lib/cx.ts';
import { countOf, formatMoney, shortDate } from '../../lib/format.ts';
import { Money } from '../../ui/Amount.tsx';
import { useIsWide } from '../../ui/AppShell.tsx';
import { buttonClasses, Button } from '../../ui/Button.tsx';
import { Card } from '../../ui/Card.tsx';
import { downloadText } from '../../ui/download.ts';
import { Field, SelectBox } from '../../ui/Field.tsx';
import { DownloadIcon, InfoIcon } from '../../ui/more-icons.tsx';
import { PageHeader } from '../../ui/PageHeader.tsx';
import { Sheet } from '../../ui/Sheet.tsx';
import { useToast } from '../../ui/Toast.tsx';
import { entryInstant, newIdGenerator } from '../../ui/new-entry.ts';
import { ChevronRightIcon, LockIcon } from '../../ui/icons.tsx';
import { PlainMoney } from '../../ui/plain-money.tsx';
import { buildItems } from '../../lib/entry-list.ts';
import { EntrySheet } from '../entry-parts.tsx';
import { answerReason, CHARITY_RULE, charityRows, defaultTaxYear, TERM_WORDS, FEE_SALE_HELP, feeOnlyYes, flagsForYear, form1099Rows, nextYearLosses, overExclusion, totalsByKind, yearIsOver, yearsAvailable, yearTaxView } from './tax-logic.ts';
import { LOSSES_CHECK, staleLosses } from '../../lib/losses.ts';
import { useWriter } from '../../ui/use-writer.ts';
import { useTitle } from '../../ui/use-title.ts';
import { useHelp } from '../../ui/Help.tsx';
import { NoIncomeNote, TaxProfilePrompt } from './TaxProfilePrompt.tsx';
import { YearResult } from './YearResult.tsx';
import { newestFirst } from '../../lib/newest-first.ts';

/** Received coins, newest first; each row opens its entry. */
function ReceivedList({ items, fallback, onOpen }: { items: readonly IncomeItem[]; fallback: string; onOpen(entryId: string): void }) {
  return (
    <ul className="m-0 flex list-none flex-col p-0">
      {newestFirst(items, (i) => i.date).map((i) => (
        <li key={i.entryId} className="border-t border-line-soft">
          <button type="button" aria-haspopup="dialog" onClick={() => onOpen(i.entryId)} className="group flex min-h-11 w-full items-center justify-between gap-3 bg-transparent py-2 text-left text-sm text-text">
            <span className="text-soft">
              {i.description ?? fallback} · {shortDate(i.date)}
            </span>
            <span className="flex flex-none items-center gap-2">
              <PlainMoney cents={i.valueCents} />
              <ChevronRightIcon size={14} className="text-muted transition-transform group-hover:translate-x-0.5" />
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

// ---- Close and unlock ---------------------------------------------------------------------

function CloseYearSheet({ year, onClose }: { year: number; onClose(): void }) {
  const { entries, state, isDemo, today, append } = useLedger();
  const toast = useToast();
  const write = useWriter();
  const [closedNow, setClosedNow] = useState(false);
  // Worked out when the sheet opens, so closing the year does not change what is offered.
  const [carry] = useState(() => nextYearLosses(state, state.settings, year, today));
  const closer = useSubmit(async () => {
    if (!state.closedYears.includes(year)) await append([{ id: newIdGenerator(entries)(), kind: 'close-year', at: entryInstant(isDemo, today), tz: state.settings.timeZone, year }]);
    if (carry === null) {
      toast.show(`${year} is closed.`, { success: true });
      onClose();
    } else setClosedNow(true);
  });
  const saver = useSubmit(async () => {
    if (carry === null) return;
    await write({ kind: 'settings', patch: { carryforwardByYear: { [String(year + 1)]: carry } } });
    toast.show(`Saved for ${year + 1}.`, { success: true });
    onClose();
  });
  if (closedNow && carry !== null) {
    return (
      <Sheet open onClose={onClose} title={`${year} is closed`}>
        <div className="flex flex-col gap-4 pb-3">
          <section aria-label={`Losses left for ${year + 1}`} className="flex flex-col gap-2 rounded-2xl border border-line bg-bg p-3.5">
            <span className="text-sm font-semibold">Losses left for {year + 1}</span>
            <dl className="m-0 flex flex-col gap-1 text-sm">
              <div className="flex justify-between gap-3">
                <dt className="text-soft">Short-term</dt>
                <dd className="m-0 font-semibold">
                  <Money cents={carry.st} />
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-soft">Long-term</dt>
                <dd className="m-0 font-semibold">
                  <Money cents={carry.lt} />
                </dd>
              </div>
            </dl>
          </section>
          <p className="m-0 text-[13px] leading-snug text-muted">{LOSSES_CHECK}</p>
          <div className="flex gap-2.5">
            <Button className="flex-1" onClick={onClose}>
              Not now
            </Button>
            <Button variant="primary" className="flex-[1.6]" disabled={saver.busy} onClick={() => void saver.run()}>
              {saver.busy ? 'Saving…' : `Use these for ${year + 1}`}
            </Button>
          </div>
        </div>
      </Sheet>
    );
  }
  return (
    <Sheet open onClose={onClose} title={`Close ${year}?`}>
      <div className="flex flex-col gap-4 pb-3">
        <p className="m-0 text-[15px] leading-relaxed text-soft">
          Close a year once your return is filed. After that, buys, sales, moves and gifts dated in {year} are refused, so the numbers you filed cannot drift. You can unlock it later, but you will have to say why, and the reason is kept.
        </p>
        <div className="flex gap-2.5">
          <Button className="flex-1" onClick={onClose}>
            Not yet
          </Button>
          <Button variant="primary" className="flex-[1.6]" disabled={closer.busy} onClick={() => void closer.run()}>
            {closer.busy ? 'Saving…' : `Close ${year}`}
          </Button>
        </div>
      </div>
    </Sheet>
  );
}

export function UnlockYearSheet({ year, onClose }: { year: number; onClose(): void }) {
  const { entries, state, isDemo, today, append } = useLedger();
  const toast = useToast();
  const [reason, setReason] = useState('');
  const unlocker = useSubmit(async () => {
    if (state.closedYears.includes(year)) await append([{ id: newIdGenerator(entries)(), kind: 'unlock-year', at: entryInstant(isDemo, today), tz: state.settings.timeZone, year, reason: reason.trim() }]);
    toast.show(`${year} is unlocked.`, { success: true });
    onClose();
  });
  return (
    <Sheet open onClose={onClose} title={`Unlock ${year}?`}>
      <div className="flex flex-col gap-4 pb-3">
        <p className="m-0 text-[15px] leading-relaxed text-soft">Unlocking lets entries in {year} change again. Your reason is saved with it, so you can see later why a filed year was reopened.</p>
        <Field label="Why are you unlocking it?" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="For example: late 1099-DA with a new cost" />
        <div className="flex gap-2.5">
          <Button className="flex-1" onClick={onClose}>
            Keep it closed
          </Button>
          <Button variant="primary" className="flex-[1.6]" disabled={reason.trim() === '' || unlocker.busy} onClick={() => void unlocker.run()}>
            {unlocker.busy ? 'Saving…' : `Unlock ${year}`}
          </Button>
        </div>
      </div>
    </Sheet>
  );
}

// ---- Screen -------------------------------------------------------------------------------

/** One line about deducting the interest; the details (Form 4952, itemizing, tracing) behind its "?". */
function InterestNote() {
  const help = useHelp('When is loan interest deductible?', LOAN_INTEREST_CPA_NOTE);
  return (
    <>
      <p className="m-0 flex items-center gap-1 text-[13px] leading-[1.4] text-soft">
        May be deductible as investment interest. Ask your CPA.
        {help.button}
      </p>
      {help.panel}
    </>
  );
}

export function Tax() {
  const wide = useIsWide();
  const { entries, state, today } = useLedger();
  const [params, setParams] = useSearchParams();
  const years = useMemo(() => yearsAvailable(state, today), [state, today]);
  const asked = Number(params.get('year'));
  const year = years.includes(asked) ? asked : defaultTaxYear(years, today);
  const [sheet, setSheet] = useState<'close' | 'unlock' | null>(null);
  // An income row opens its entry, to edit it (say, a gift logged as income) or remove it.
  const [openIncome, setOpenIncome] = useState<string | null>(null);
  const incomeItem = useMemo(() => (openIncome === null ? null : (buildItems(entries).find((i) => i.current.id === openIncome) ?? null)), [entries, openIncome]);
  useTitle('Tax season');

  const summary = useMemo(() => yearSummary(state, year), [state, year]);
  const view = useMemo(() => yearTaxView(state, state.settings, year, today), [state, year, today]);
  const totals = useMemo(() => totalsByKind(summary), [summary]);
  const forms = useMemo(() => form1099Rows(state, year, entries), [state, year, entries]);
  const gifts = useMemo(() => overExclusion(state, year), [state, year]);
  const flags = useMemo(() => flagsForYear(state, year), [state, year]);
  const charity = useMemo(() => charityRows(summary), [summary]);
  const loanInterest = useMemo(() => loanInterestByYear(state).find((y) => y.year === year) ?? null, [state, year]);
  const closed = state.closedYears.includes(year);
  const stale = year === yearOf(today) ? staleLosses(state.settings, year) : null;
  const yes = summary.digitalAssetAnswer === 'yes';
  const feeHelp = useHelp('Why does a network fee count?', FEE_SALE_HELP);
  const feeOnly = feeOnlyYes(summary);

  const picker = (
    <SelectBox label="Tax year" hideLabel value={String(year)} onChange={(e) => setParams({ year: e.target.value }, { replace: true })} className="w-[104px]" selectClassName="!min-h-11 !rounded-xl !font-bold !bg-surface">
      {years.map((y) => (
        <option key={y} value={y}>
          {y}
        </option>
      ))}
    </SelectBox>
  );

  const answer = (
    <section aria-label="Digital asset question" className="flex flex-col gap-1.5 rounded-[20px] border border-line bg-surface p-4 lg:p-5">
      <span className="text-xs normal-nums tracking-[0.06em] text-muted">FORM 1040 · DIGITAL ASSETS</span>
      <span className="font-display text-[26px] font-semibold">Answer: {yes ? 'Yes' : 'No'}</span>
      <span className="text-[13px] leading-[1.45] text-soft">
        {answerReason(summary)}
        {feeOnly ? <span className="ml-1.5 inline-flex align-middle">{feeHelp.button}</span> : null}
      </span>
      {feeOnly ? feeHelp.panel : null}
    </section>
  );

  const income = (
    <Card as="section" aria-label="Income received" className="flex flex-col gap-2.5 !p-4">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="m-0 text-[15px] font-semibold">Income received</h2>
        {/* A total only over two or more: with one, its row already says it. */}
        {summary.income.length > 1 ? (
          <span className="text-sm font-semibold">
            <Money cents={summary.incomeCents} />
          </span>
        ) : null}
      </div>
      {summary.income.length === 0 ? (
        <p className="m-0 text-sm text-muted">No promo, reward or mining sats this year.</p>
      ) : (
        <>
          <p className="m-0 text-xs text-muted">Counts as ordinary income, listed on Schedule 1 (Other income), at the value the day you got it. Added to your wages in tax estimates.</p>
          <ReceivedList items={summary.income} fallback="Income" onOpen={setOpenIncome} />
          <Button className="self-start" onClick={() => downloadText(`income-${year}.csv`, incomeCsv(state, year))}>
            <DownloadIcon size={16} /> Income list (CSV)
          </Button>
        </>
      )}
    </Card>
  );

  // Bitcoin back on purchases: not income (a discount on what was bought), listed so nothing looks missing.
  const rewards =
    summary.rewards.length === 0 ? null : (
      <Card as="section" aria-label="Bitcoin back on purchases" className="flex flex-col gap-2.5 !p-4">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="m-0 text-[15px] font-semibold">Bitcoin back on purchases</h2>
          {summary.rewards.length > 1 ? (
            <span className="text-sm font-semibold">
              <Money cents={summary.rewardsCents} />
            </span>
          ) : null}
        </div>
        <p className="m-0 text-xs text-muted">Not income: a discount on what you bought, as card cash back is. Each one's value when you got it is your cost for those coins. If a provider sends a 1099 for one, change it to income.</p>
        <ReceivedList items={summary.rewards} fallback="Bitcoin back" onOpen={setOpenIncome} />
      </Card>
    );

  const form1099 =
    forms.length === 0 ? null : (
      <Card as="section" aria-label="Tax forms from exchanges" className="flex flex-col gap-3 !p-4">
        <h2 className="m-0 text-[15px] font-semibold">
          Tax forms from exchanges <span className="text-xs font-normal text-muted">(1099-DA)</span>
        </h2>
        <p className="m-0 text-[13px] leading-[1.4] text-muted">Exchanges send a 1099-DA listing your sales. Compare it with this so nothing is missed or counted twice.</p>
        {forms.map((f) => (
          <div key={f.wallet.id} className="flex flex-col gap-1">
            <span className="text-sm font-semibold">{f.wallet.name}</span>
            <span className="text-xs leading-[1.4] text-muted">
              {f.sales === 0 ? (
                'No sales, so no form expected'
              ) : (
                <>
                  Should show {countOf(f.sales, 'sale')} · <Money cents={f.proceedsCents} /> received
                </>
              )}
            </span>
            {f.gifts > 0 && (
              <details className="text-xs leading-[1.4] text-muted">
                <summary className="flex min-h-11 cursor-pointer items-center font-semibold text-soft">
                  You also gave {countOf(f.gifts, 'gift')} from here
                </summary>
                <span>
                  <Money cents={f.giftValueCents} /> worth, your cost <Money cents={f.giftCostCents} />. Some exchanges report gifts to other users as sales. If yours did, match each one to the gift you logged and use its cost: a gift is not a sale.
                </span>
              </details>
            )}
          </div>
        ))}
      </Card>
    );

  const giftCard = (
    <Card as="section" aria-label="Gifts given" className="flex flex-col gap-2 !p-4">
      <h2 className="m-0 text-[15px] font-semibold">Gifts given</h2>
      <p className="m-0 text-sm text-soft">
        {summary.gifts.length + summary.charityGifts.length === 0
          ? 'None this year.'
          : `${countOf(summary.gifts.length + summary.charityGifts.length, 'gift')}, ${gifts.over.length === 0 ? `none over the ${formatMoney(gifts.limitCents, { precision: 'dollars' })} yearly limit per person` : `${gifts.over.length} over the ${formatMoney(gifts.limitCents, { precision: 'dollars' })} yearly limit`}`}
      </p>
      {gifts.over.map((g) => (
        <p key={g.recipient} className="m-0 text-[13px] text-amber">
          {g.recipient}: <Money cents={g.valueCents} /> is over the yearly limit per person. A gift tax return may be needed: confirm with your CPA.
        </p>
      ))}
      {charity.length > 0 && (
        <>
          <ul aria-label="Charity gifts" className="m-0 flex list-none flex-col p-0">
            {charity.map((c) => (
              <li key={c.key} className="flex flex-col gap-0.5 border-t border-line-soft py-2 text-sm">
                <span className="flex items-baseline justify-between gap-3">
                  <span className="text-soft">
                    {c.recipient} · {shortDate(c.date)}
                  </span>
                  <Money cents={c.valueCents} />
                </span>
                <span className="text-xs text-muted">
                  Deduction <Money cents={c.deductionCents} /> · {TERM_WORDS[c.term]}
                </span>
              </li>
            ))}
          </ul>
          <p className="m-0 text-xs text-muted">{CHARITY_RULE}</p>
        </>
      )}
    </Card>
  );

  const loanCard =
    loanInterest === null ? null : (
      <Card as="section" aria-label="Loan interest" className="flex flex-col gap-2.5 !p-4">
        <h2 className="m-0 text-[15px] font-semibold">Loan interest paid in {year}</h2>
        <ul className="m-0 flex list-none flex-col p-0">
          {loanInterest.loans.map((l) => (
            <li key={l.loanId} className="flex flex-col gap-0.5 border-t border-line-soft py-2 text-sm first:border-t-0 first:pt-0">
              <span className="flex items-baseline justify-between gap-3">
                <span className="text-soft">{l.name}</span>
                <span className="font-semibold">
                  <Money cents={l.interestPaidCents} />
                </span>
              </span>
              {l.onPurchasesCents !== l.interestPaidCents ? (
                <span className="text-xs text-muted">
                  About <Money cents={l.onPurchasesCents} /> of it on money used to buy Bitcoin
                </span>
              ) : null}
            </li>
          ))}
        </ul>
        {loanInterest.paidBefore.map((p) => (
          <p key={`${p.loanId}-${p.date}`} className="m-0 text-xs text-muted">
            {p.name}: <Money cents={p.interestPaidCents} /> paid by {shortDate(p.date)}, not split by year
          </p>
        ))}
        <InterestNote />
      </Card>
    );

  const flagCard =
    flags.length > 0 ? (
      <Card as="section" aria-label="Ask your CPA" className="flex flex-col gap-2 !p-4">
        <h2 className="m-0 text-[15px] font-semibold">Ask your CPA</h2>
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
          {flags.map((f, i) => (
            <li key={`${f.entryId}-${f.code}-${i}`} className="flex items-start gap-2.5 text-[13px] leading-[1.4] text-soft">
              <InfoIcon size={16} className="mt-px flex-none text-accent" />
              {f.message}
            </li>
          ))}
        </ul>
      </Card>
    ) : null;

  const downloads = (
    <div className="grid grid-cols-2 gap-2.5">
      {/* Same tab: a new tab would start locked (and without the demo, which lives only in this page's memory). */}
      <Link to={`/tax/summary/${year}`} className={buttonClasses('secondary', 'min-h-[52px] !rounded-2xl !px-3 text-sm no-underline text-text')}>
        <DownloadIcon size={18} />
        For my CPA
      </Link>
      <Button className="min-h-[52px] !rounded-2xl !px-3 text-sm" onClick={() => downloadText(`form-8949-${year}.csv`, form8949Csv(state, year))}>
        <DownloadIcon size={18} />
        Form 8949
      </Button>
    </div>
  );

  const closeArea = closed ? (
    <div className="flex flex-col gap-2.5 rounded-[20px] border border-line bg-surface p-4">
      <span className="flex items-center gap-2 text-[15px] font-semibold">
        <LockIcon size={18} /> {year} is closed
      </span>
      <span className="text-[13px] text-muted">New entries dated {year} are refused. Unlock it if a late form or correction needs a change.</span>
      <Button className="self-start" onClick={() => setSheet('unlock')}>
        Unlock {year}…
      </Button>
    </div>
  ) : yearIsOver(year, today) ? (
    <Button variant="primary" className="min-h-[54px] w-full !rounded-2xl text-base" onClick={() => setSheet('close')}>
      <LockIcon size={18} />
      Close {year} once it&apos;s filed
    </Button>
  ) : (
    <p className="m-0 text-[13px] text-muted">You can close {year} after you file.</p>
  );

  const note = (
    <p className="m-0 text-xs leading-[1.45] text-muted">
      Estimates, not tax advice. {taxTableNotice(year)} Gray areas are marked: confirm with your CPA.
    </p>
  );

  return (
    <div className="flex flex-col gap-4 lg:gap-6">
      {wide ? (
        <PageHeader title="Tax season">{picker}</PageHeader>
      ) : (
        // Tax is a bottom tab on a phone, so there is nothing to go back to.
        <header className="flex items-center gap-3">
          <h1 className="m-0 min-w-0 flex-1 truncate font-display text-[28px] font-semibold tracking-tight">Tax season</h1>
          {picker}
        </header>
      )}
      <div className={cx(wide ? 'grid grid-cols-2 items-start gap-6' : 'flex flex-col gap-3')}>
        <div className="flex flex-col gap-3">
          {answer}
          <TaxProfilePrompt />
          <NoIncomeNote />
          {stale !== null && (
            <p className="m-0 text-[13px] leading-snug text-amber">
              Your losses from past years are saved for {stale.savedFor}.{' '}
              <Link to="/settings#taxes" className="font-semibold">
                Update them for {year}
              </Link>
            </p>
          )}
          <YearResult year={year} view={view} totals={totals} />
        </div>
        <div className="flex flex-col gap-3">
          {form1099}
          {income}
          {rewards}
          {giftCard}
          {loanCard}
          {flagCard}
          {downloads}
          {closeArea}
          {note}
        </div>
      </div>
      {sheet === 'close' && <CloseYearSheet year={year} onClose={() => setSheet(null)} />}
      {sheet === 'unlock' && <UnlockYearSheet year={year} onClose={() => setSheet(null)} />}
      {incomeItem ? <EntrySheet run={{ item: incomeItem, count: 1, items: [incomeItem], net: null }} state={state} today={today} onClose={() => setOpenIncome(null)} /> : null}
    </div>
  );
}
