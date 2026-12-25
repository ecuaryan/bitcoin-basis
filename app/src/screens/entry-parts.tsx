import { averageCostPerBtc, formatAprPercent, localDate, retirementPurchases, type Entry, type GiveEntry, type LedgerState } from '@bitcoin-basis/engine';
import { useMemo, type ReactNode } from 'react';
import { Link } from 'react-router';
import { usePrice } from '../data/price-provider.tsx';
import { loanInterest, loanTags, statementDayText } from '../lib/loans-view.ts';
import { cx } from '../lib/cx.ts';
import { describeEntry, entryNoun } from '../lib/describe-entry.ts';
import { isRecheck, type EntryItem, type EntryRun } from '../lib/entry-list.ts';
import { countOf, heldLabel, longDate, satsToCents, shortDate } from '../lib/format.ts';
import { LOST_CAUSE_LABEL, RECEIVE_SOURCE_LABEL, TIER_LABEL } from '../lib/origin.ts';
import { entryWorth, fromParts, type PartKind } from '../lib/worth-now.ts';
import { Amount, Money } from '../ui/Amount.tsx';
import { useLogSheet } from '../ui/AppShell.tsx';
import { Button } from '../ui/Button.tsx';
import { PencilIcon, TrashIcon } from '../ui/more-icons.tsx';
import { PlainMoney } from '../ui/plain-money.tsx';
import { Sheet } from '../ui/Sheet.tsx';
import { Change, WorthSummary, shownOf } from '../ui/WorthLine.tsx';
import { DELETABLE_KINDS, EDITABLE_KINDS, lockedYear } from './log/model.ts';
import { loanNames } from './entry-table.tsx';
import { Approx } from './loans/loan-parts.tsx';

function facts(e: Entry, name: (id: string) => string, loan: (id: string) => string): [string, ReactNode][] {
  const coins = (label: string, sats: number): [string, ReactNode] => [label, <Amount key={label} sats={sats} showUnit interactive={false} />];
  const cash = (label: string, cents: number): [string, ReactNode] => [label, <Money key={label} cents={cents} />];
  /** The dollars for one whole Bitcoin (none for zero coins). */
  const perBtc = (label: string, cents: number, sats: number): [string, ReactNode][] => {
    const each = averageCostPerBtc(cents, sats);
    return each === null ? [] : [cash(label, each)];
  };
  switch (e.kind) {
    case 'buy':
      return [['Wallet', name(e.wallet)], coins('Bitcoin', e.sats), cash('Paid', e.costCents), ...perBtc('Cost per BTC', e.costCents, e.sats), ...documentation(e.tier)];
    case 'receive':
      return [['Wallet', name(e.wallet)], coins('Bitcoin', e.sats), cash('Worth that day', e.valueCents), ...perBtc('Price that day', e.valueCents, e.sats), ['Source', RECEIVE_SOURCE_LABEL[e.source.type]]];
    case 'move':
      return [['From', name(e.from)], ['To', name(e.to)], coins('Coins arriving', e.sats), coins('Network fee', e.feeSats), ['Lots used', countOf(e.picks.length, 'lot')]];
    case 'sell':
      return [['Wallet', name(e.wallet)], coins('Bitcoin', e.sats), cash(e.spent ? 'Value spent' : 'Proceeds', e.proceedsCents), ...perBtc('Price per BTC', e.proceedsCents, e.sats), ['Lots used', countOf(e.picks.length, 'lot')], ...(e.description ? ([['What for', e.description]] as [string, ReactNode][]) : [])];
    case 'give':
      return [['Wallet', name(e.wallet)], coins('Bitcoin', e.sats), cash('Worth that day', e.valueCents), ...perBtc('Price that day', e.valueCents, e.sats), ['To', e.to === 'charity' ? `${e.recipient} (charity)` : e.recipient], ['Lots used', countOf(e.picks.length, 'lot')]];
    case 'lost':
      return [['Wallet', name(e.wallet)], coins('Bitcoin', e.sats), ['Cause', LOST_CAUSE_LABEL[e.cause]]];
    case 'retirement-buy':
      return [['Wallet', name(e.wallet)], coins('Bitcoin', e.sats), cash('Paid', e.costCents), ...perBtc('Cost per BTC', e.costCents, e.sats), ['Counts for tax', 'No, retirement']];
    case 'opening-lot':
      return [['Wallet', name(e.wallet)], coins('Bitcoin', e.sats), cash('Cost', e.costCents), ...perBtc('Cost per BTC', e.costCents, e.sats), ...documentation(e.tier), ['Where the record is', e.origin]];
    case 'balance-confirm':
    case 'retirement-snapshot':
      return [['Wallet', name(e.wallet)], coins('Balance', e.sats)];
    case 'giving-paid':
    case 'close-year':
    case 'unlock-year':
      return [['Year', String(e.year)]];
    case 'loan':
      return [['Loan', e.name], ['Rate', formatAprPercent(e.aprMillionths)], ['Started', longDate(e.opened)], ['Statement closing day', statementDayText(e.statementDay ?? null)], ...(e.creditLimitCents === undefined ? [] : [cash('Credit limit', e.creditLimitCents)])];
    case 'loan-update':
      return [
        ['Loan', loan(e.loan)],
        ...(e.name !== undefined ? ([['New name', e.name]] as [string, ReactNode][]) : []),
        ...(e.aprMillionths !== undefined ? ([['New rate', `${formatAprPercent(e.aprMillionths)}${e.rateFrom ? ` from ${longDate(e.rateFrom)}` : ''}`]] as [string, ReactNode][]) : []),
        ...(e.creditLimitCents !== undefined ? [cash('Credit limit', e.creditLimitCents)] : []),
        ...(e.statementDay !== undefined ? ([['Statement closing day', statementDayText(e.statementDay)]] as [string, ReactNode][]) : []),
        ...(e.closed !== undefined ? ([['Status', e.closed ? 'Closed' : 'Open']] as [string, ReactNode][]) : []),
      ];
    case 'loan-draw':
      return [['Loan', loan(e.loan)], cash('Drawn', e.cents)];
    case 'loan-link':
      return [['Loan', loan(e.loan)], ...(e.drawDate ? ([['Money drawn on', longDate(e.drawDate)]] as [string, ReactNode][]) : []), ...(e.drawCents !== undefined ? [cash('Drawn', e.drawCents)] : [])];
    case 'loan-payment':
      return [['Loan', loan(e.loan)], cash('Paid', e.interestCents + e.principalCents), cash('Interest part', e.interestCents), cash('Lowered what you owe by', e.principalCents)];
    case 'loan-statement':
      return [['Loan', loan(e.loan)], cash('Statement shows owed', e.balanceCents)];
    default:
      return 'wallet' in e ? [['Wallet', name(e.wallet)]] : [];
  }
}

const GONE_WORD: Record<PartKind, string> = { sold: 'sold', spent: 'spent', fees: 'paid in network fees', given: 'given away', lost: 'lost', 'closed-out': 'closed out on a frozen platform' };
const BOUGHT_KINDS = new Set(['buy', 'receive', 'opening-lot']);

/** What the coins from one buy or receive are worth now, wherever they moved to. */
function WorthBlock({ item, state, today }: { item: EntryItem; state: LedgerState; today: string }) {
  const { quote } = usePrice();
  const priceCents = quote?.usdCents ?? null;
  const w = useMemo(() => entryWorth(state, [item.id, ...item.versions.map((v) => v.id)], priceCents), [state, item, priceCents]);
  // Paid for with a loan: the gain after the interest it has run up, the same figure as in Recently added.
  const interestCents = loanInterest(state, today).get(item.id) ?? 0;
  const after = fromParts(w.held.sats, w.held.costCents, w.held.valueCents, interestCents);
  const none = w.held.sats === 0 && w.frozen.sats === 0;
  // All of it still held: what was paid and how much are in the details above, so only what it is worth now is new.
  const bought = 'sats' in item.current ? item.current.sats : null;
  const allHeld = bought !== null && w.held.sats === bought && w.frozen.sats === 0 && w.gone.length === 0;
  return (
    <section aria-label="What these coins are worth now" className="flex flex-col gap-2">
      <h2 className="m-0 text-[15px] font-semibold">What these coins are worth now</h2>
      {none ? (
        <p className="m-0 text-sm text-muted">None of these coins are left.</p>
      ) : null}
      {w.held.sats > 0 ? (
        <>
          {allHeld ? null : (
            <p className="m-0 text-xs text-muted">
              <Amount sats={w.held.sats} showUnit interactive={false} /> still held, in any wallet.
            </p>
          )}
          <WorthSummary shown={shownOf(w.held)} showPaid={!allHeld} />
          {interestCents > 0 && after.gainCents !== null ? (
            <FactList
              rows={[
                ['Loan interest so far', <span key="interest"><Approx /><Money cents={interestCents} /></span>],
                ['After interest', <span key="after" className="whitespace-nowrap"><Approx /><Change gainCents={after.gainCents} percent={after.percent} plain={false} /></span>],
              ]}
            />
          ) : null}
        </>
      ) : null}
      {w.frozen.sats > 0 ? (
        <p className="m-0 text-sm text-soft">
          <Amount sats={w.frozen.sats} showUnit interactive={false} /> of it is in a frozen wallet (cost <Money cents={w.frozen.costCents} />), not counted in what your Bitcoin is worth.
        </p>
      ) : null}
      {w.gone.map((g, i) => (
        <p key={i} className="m-0 text-sm text-soft">
          <Amount sats={g.sats} showUnit interactive={false} /> of it {GONE_WORD[g.kind]} on {shortDate(g.date)}
          {/* Someone has these: what they are worth to them today. Only here, never in a list or a total. */}
          {g.kind === 'given' && priceCents !== null ? (
            <>
              , worth <Money cents={satsToCents(g.sats, priceCents)} className="font-semibold text-text" /> now
            </>
          ) : null}
        </p>
      ))}
    </section>
  );
}

/** Coins given away: what they are worth now, and how that changed since the day they were given. */
function GiftWorthBlock({ gift }: { gift: GiveEntry }) {
  const { quote } = usePrice();
  const priceCents = quote?.usdCents ?? null;
  const now = fromParts(gift.sats, gift.valueCents, priceCents === null ? null : satsToCents(gift.sats, priceCents));
  return (
    <section aria-label="What these coins are worth now" className="flex flex-col gap-2">
      <h2 className="m-0 text-[15px] font-semibold">What these coins are worth now</h2>
      <FactList
        rows={[
          ['Worth now', now.valueCents === null ? '—' : <Money key="now" cents={now.valueCents} />],
          ['Since the gift', <Change key="since" gainCents={now.gainCents} percent={now.percent} plain={false} />],
        ]}
      />
      <p className="m-0 text-xs text-muted">No longer yours, so not counted in your totals.</p>
    </section>
  );
}

/** A retirement purchase: what it cost, what it is worth now and how long it has been held. */
function RetirementWorthBlock({ item, state, today }: { item: EntryItem; state: LedgerState; today: string }) {
  const { quote } = usePrice();
  const priceCents = quote?.usdCents ?? null;
  const p = useMemo(() => retirementPurchases(state, null, priceCents, today).find((x) => x.id === item.id), [state, priceCents, today, item.id]);
  if (p === undefined) return null;
  const rows: [string, ReactNode][] = [['Held', heldLabel(p.heldDays).replace(/^Held /, '')]];
  return (
    <section aria-label="What these coins are worth now" className="flex flex-col gap-2">
      <h2 className="m-0 text-[15px] font-semibold">What these coins are worth now</h2>
      <WorthSummary shown={shownOf(p)} />
      <FactList rows={rows} />
    </section>
  );
}

function FactList({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="m-0 flex flex-col rounded-2xl border border-line bg-bg px-4 py-1">
      {rows.map(([k, v], i) => (
        <div key={k} className={cx('flex min-h-11 items-center justify-between gap-4 text-sm', i < rows.length - 1 && 'border-b border-line')}>
          <dt className="text-soft">{k}</dt>
          <dd className="m-0 text-right font-semibold">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Edit and Remove, named for what they act on. Each goes through a review that says what happens. */
function EntryActions({ run, state, onClose }: { run: EntryRun; state: LedgerState; onClose(): void }) {
  const { open } = useLogSheet();
  const { item, count } = run;
  const e = item.current;
  if (item.deleted || item.conflict) return null;
  const locked = lockedYear(e, state);
  if (locked !== null) return <p className="m-0 text-sm font-semibold text-amber">Locked: {locked} is closed. Unlock the year in Records to change this.</p>;
  const noun = entryNoun(e);
  const canEdit = count === 1 && EDITABLE_KINDS.has(e.kind);
  const canRemove = count === 1 && DELETABLE_KINDS.has(e.kind);
  if (!canEdit && !canRemove) return null;
  const go = (preset: Parameters<typeof open>[0]) => {
    onClose();
    open(preset);
  };
  return (
    <div className="flex flex-wrap gap-2">
      {canEdit ? (
        <Button variant="secondary" onClick={() => go({ edit: e.id })}>
          <PencilIcon size={16} />
          Edit {noun}
        </Button>
      ) : null}
      {canRemove ? (
        <Button variant="danger" onClick={() => go({ remove: e.id })}>
          <TrashIcon size={16} />
          Remove this {noun}
        </Button>
      ) : null}
    </div>
  );
}

/** The documentation row only when it says something: Documented is the usual case, so it is not repeated on every purchase. */
function documentation(tier: keyof typeof TIER_LABEL): [string, string][] {
  return tier === 'documented' ? [] : [['Documentation', TIER_LABEL[tier]]];
}

function versionLabel(v: Entry, n: number, total: number): string {
  if (v.kind === 'delete') return 'Removed';
  if (n === 1) return total === 1 ? 'Entered' : 'First entered';
  if (isRecheck(v)) return 'Checked again';
  return `Edited (version ${n} of ${total})`;
}

/** One entry (or a run of look-alikes): what it says, what its coins are worth now, its history, and Edit / Remove. */
export function EntrySheet({ run, state, today, onClose }: { run: EntryRun; state: LedgerState; today: string; onClose(): void }) {
  const { item, count } = run;
  const wallets = useMemo(() => new Map(state.wallets.map((w) => [w.id, w])), [state.wallets]);
  const name = (id: string) => wallets.get(id)?.name ?? 'Unknown wallet';
  const loans = loanNames(state);
  const e = item.current;
  const line = describeEntry(e, wallets, loans);
  const paidWith = (e.kind === 'buy' || e.kind === 'opening-lot') && !item.deleted ? loanTags(state).get(item.id) : undefined;
  const rows: [string, ReactNode][] = [
    // The time zone only when it is not this device's (then it explains the date).
    ['When', e.tz === Intl.DateTimeFormat().resolvedOptions().timeZone ? shortDate(localDate(e.at, e.tz)) : `${shortDate(localDate(e.at, e.tz))} · ${e.tz.replace(/_/g, ' ')} time`],
    ...facts(e, name, (id) => loans.get(id) ?? 'A loan'),
    ...(paidWith
      ? ([
          [
            'Paid with',
            <Link key="loan" to={`/loans/${paidWith.loanId}`} onClick={onClose} className="font-semibold">
              {paidWith.name}
            </Link>,
          ],
        ] as [string, ReactNode][])
      : []),
    ...(e.proof ? ([['Receipt', e.proof]] as [string, ReactNode][]) : []),
    ...(e.note ? ([['Note', e.note]] as [string, ReactNode][]) : []),
  ];
  const history = [...item.versions].reverse();
  const problems = state.errors.filter((x) => item.versions.some((v) => v.id === x.entryId));
  const title = item.deleted ? `${line.title} (removed)` : count > 1 ? `${line.title} ×${count}` : line.title;
  return (
    <Sheet open onClose={onClose} title={title}>
      <div className="flex flex-col gap-4 pb-3">
        {item.deleted ? <p className="m-0 rounded-xl border border-line px-3 py-2 text-[13px] text-loss">Removed. It no longer counts in your totals; its history is kept below.</p> : null}
        {item.conflict && <p className="m-0 rounded-xl border border-accent px-3 py-2 text-[13px] text-amber">Two devices edited this entry. Neither applies until one is removed.</p>}
        {problems.map((p) => (
          <p key={p.entryId + p.code} className="m-0 rounded-xl border border-line px-3 py-2 text-[13px] text-loss">
            Not counted: {p.message}
          </p>
        ))}
        {run.net !== null ? <p className="m-0 text-sm text-soft">{countOf(count, 'change')} in a row: {run.net}.</p> : null}
        <FactList rows={rows} />
        {e.kind === 'give' && e.to === 'person' && !item.deleted ? (
          <Link to={`/gift-note/${e.id}`} onClick={onClose} className="w-fit text-sm font-semibold">
            Open the gift note
          </Link>
        ) : null}
        <EntryActions run={run} state={state} onClose={onClose} />
        {!item.deleted && BOUGHT_KINDS.has(e.kind) && <WorthBlock item={item} state={state} today={today} />}
        {!item.deleted && e.kind === 'give' && <GiftWorthBlock gift={e} />}
        {!item.deleted && e.kind === 'retirement-buy' && <RetirementWorthBlock item={item} state={state} today={today} />}
        <section aria-label="History" className="flex flex-col gap-2">
          <h2 className="m-0 text-[15px] font-semibold">History</h2>
          <ol className="m-0 flex list-none flex-col gap-2 p-0">
            {history.map((v, i) => {
              const l = describeEntry(v, wallets, loans);
              const n = history.length - i;
              const isNow = v.id === e.id && !item.deleted && i === 0;
              return (
                <li key={v.id} className="flex flex-col gap-0.5 rounded-xl border border-line bg-bg px-3 py-2 text-sm">
                  <span className="flex items-center justify-between gap-3">
                    <span className={cx('font-semibold', v.kind === 'delete' && 'text-loss')}>
                      {versionLabel(v, n, history.length)}
                      {isNow && history.length > 1 && ' · current'}
                    </span>
                    <span className="text-xs text-muted">{shortDate(localDate(v.at, v.tz))}</span>
                  </span>
                  {/* Never edited: the figures are the ones above, so they are not repeated. */}
                  {v.kind !== 'delete' && history.length > 1 && (
                    <span className="text-xs text-soft">
                      {l.sats !== null && <Amount sats={l.sats} showUnit interactive={false} />}
                      {l.sats !== null && l.cents !== null && ' · '}
                      {l.cents !== null && <PlainMoney cents={l.cents} />}
                    </span>
                  )}
                  {v.reason && !isRecheck(v) && <span className="text-xs text-muted">Why: {v.reason}</span>}
                </li>
              );
            })}
          </ol>
          <p className="m-0 text-xs text-muted">Edits and removals are saved as new entries. The older versions are kept.</p>
        </section>
      </div>
    </Sheet>
  );
}
