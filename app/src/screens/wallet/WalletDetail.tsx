import { retirementPurchases, retirementWorth, uuidv7, valueOfPieces, worthOf, type BalanceConfirmEntry, type Entry, type Lot, type RetirementHolding, type RetirementPurchaseView, type RetirementSnapshotCheck, type RetirementSnapshotEntry, type Wallet, type Worth } from '@bitcoin-basis/engine';
import { DetailHeader, ROUND_BTN } from '../../ui/DetailHeader.tsx';
import { useSubmit } from '../../ui/use-submit.ts';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { useLedger } from '../../data/ledger-provider.tsx';
import { usePrice } from '../../data/price-provider.tsx';
import { PriceAgeLine } from '../../ui/PriceFreshness.tsx';
import { cx } from '../../lib/cx.ts';
import { confirmedLabel, countOf, heldLabel, shortDate } from '../../lib/format.ts';
import { Amount, Money } from '../../ui/Amount.tsx';
import { useIsWide, useLogSheet } from '../../ui/AppShell.tsx';
import { Button, buttonClasses } from '../../ui/Button.tsx';
import { PlusIcon } from '../../ui/icons.tsx';
import { Card } from '../../ui/Card.tsx';
import { Callout, TextField } from '../../ui/form-fields.tsx';
import { BtcInput } from '../../ui/formatted-inputs.tsx';
import { useToast } from '../../ui/Toast.tsx';
import { usePrefs } from '../../ui/prefs.tsx';
import { useAmount } from '../log/hooks.ts';
import { describeEntry } from '../../lib/describe-entry.ts';
import { buildItems, entryRows, NO_FILTER, RECHECK_REASON } from '../../lib/entry-list.ts';
import { EntrySheet } from '../entry-parts.tsx';
import { EntryTable } from '../entry-table.tsx';
import { entriesCount } from '../records/records-entries.tsx';
import { EmptyLine, SectionCount, SectionHeader, ShowMore } from '../../ui/SectionHeader.tsx';
import { localInputFor, longDate, nowInstant, trialReplay } from '../log/model.ts';
import { CloseOutSheet } from './CloseOut.tsx';
import { checkHistory, lastConfirmed, walletEntries, walletLots } from './model.ts';
import { WalletMenu, type WalletMenuStart } from './WalletMenu.tsx';
import { LOTS_SHOWN, LotsSection } from './LotsTable.tsx';
import { NARROW_ONLY, PurchaseCells, PurchaseTableHead, ROW, ROW_BUTTON, ROW_ITEM, TABLE } from '../purchase-table.tsx';
import { useTitle } from '../../ui/use-title.ts';
import { WorthSummary, wholeShown, type ShownWorth } from '../../ui/WorthLine.tsx';
import { useHoldingsView } from '../use-holdings-view.ts';
import { walletShown } from '../WalletsTable.tsx';
import { fromParts } from '../../lib/worth-now.ts';
import { WALLET_TYPE_LABEL } from '../../lib/wallet-label.ts';


function DotsIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <circle cx="5" cy="12" r="1.8" />
      <circle cx="12" cy="12" r="1.8" />
      <circle cx="19" cy="12" r="1.8" />
    </svg>
  );
}


// ---- Header ----------------------------------------------------------------------------

function Header({ wallet, onMenu }: { wallet: Wallet; onMenu(): void }) {
  return (
    <DetailHeader
      title={wallet.name}
      after={
        <button type="button" onClick={onMenu} aria-label="Wallet options" className={ROUND_BTN}>
          <DotsIcon />
        </button>
      }
    />
  );
}

// ---- Balance ---------------------------------------------------------------------------

function Balance({ wallet, lots, sats, costCents, avg, priceCents, shown }: { wallet: Wallet; lots: readonly Lot[]; sats: number; costCents: number; avg: number | null; priceCents: number | null; shown: ShownWorth | null }) {
  // Lot by lot, so the lots listed on this page add up to it exactly.
  const worth = valueOfPieces(lots, priceCents);
  // Archived wallets still count (their coins are in your totals); only frozen wallets are left out.
  const counted = !wallet.frozen;
  return (
    <section aria-label="Balance" className="flex flex-col gap-1.5">
      <span className="text-xs normal-nums tracking-[0.06em] text-muted">
        {WALLET_TYPE_LABEL[wallet.type].toUpperCase()}
        {wallet.archived ? ' · ARCHIVED' : ''}
      </span>
      <span className="font-display text-[34px] font-semibold leading-none tracking-[-0.02em] lg:text-5xl">
        <Amount sats={sats} showUnit valueCents={wallet.frozen ? null : worth} />
      </span>
      {wallet.frozen ? (
        <span className="text-[13px] text-muted">
          Cost <Money cents={costCents} /> · not counted in what your Bitcoin is worth
        </span>
      ) : (
        <>
          <span className="text-[13px] text-muted">Average cost {avg === null ? '—' : <><Money cents={avg} precision="dollars" /> per BTC</>}</span>
          {worth !== null && counted ? (
            <>
              <WorthSummary shown={shown ?? wholeShown(fromParts(sats, costCents, worth))} precision="dollars" className="mt-2 max-w-[26rem]" />
              <PriceAgeLine />
            </>
          ) : null}
        </>
      )}
    </section>
  );
}

// ---- Confirm balance -------------------------------------------------------------------

type Unit2 = 'btc' | 'sats';

/** With amounts hidden there is nothing to compare: the check asks to show them first (never "Yes" to a hidden figure). */
function ShowToCheck({ walletName }: { walletName: string }) {
  const { toggleHidden } = usePrefs();
  return (
    <>
      <p className="m-0 text-[15px] leading-snug text-soft">Show amounts to check what {walletName} shows.</p>
      <Button variant="secondary" onClick={toggleHidden} className="self-start">
        Show amounts
      </Button>
    </>
  );
}

/** "What X shows", in BTC or sats, then Check (or Save). Hands back the sats, or null when nothing usable was entered. */
function BalanceForm({ walletName, inputRef, error, saving, submitLabel, onSubmit, onEdit, onBack }: { walletName: string; inputRef: React.RefObject<HTMLInputElement | null>; error: string | null; saving: boolean; submitLabel: string; onSubmit(sats: number | null): void; onEdit(): void; onBack?(): void }) {
  const [unit, setUnit] = useState<Unit2>('btc');
  const amount = useAmount(null, null);
  const unitPicker = (
    <select
      aria-label="Unit of the balance"
      value={unit}
      onChange={(e) => {
        const u = e.target.value as Unit2;
        setUnit(u);
        amount.setUnit(u);
        amount.setText('');
      }}
      className="cursor-pointer appearance-none rounded-lg bg-surface-2 px-2.5 py-1.5 text-xs font-semibold text-soft"
    >
      <option value="btc">BTC ▾</option>
      <option value="sats">sats ▾</option>
    </select>
  );
  const common = { ref: inputRef, label: `What ${walletName} shows`, frameClassName: 'flex-1', error, trailing: unitPicker } as const;
  const changed = (t: string) => {
    amount.setText(t);
    onEdit();
  };
  return (
    <form
      className="flex flex-col gap-2.5"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(amount.unit === 'usd' || amount.text.trim() === '' ? null : amount.sats);
      }}
    >
      <div className="flex items-end gap-2">
        {unit === 'btc' ? <BtcInput {...common} value={amount.text} onChange={changed} /> : <TextField {...common} inputMode="numeric" autoComplete="off" placeholder="0" value={amount.text} onChange={(e) => changed(e.target.value.replace(/\D/g, ''))} />}
        <Button type="submit" variant="secondary" disabled={saving} className="mb-0 h-[52px]">
          {saving ? 'Saving…' : submitLabel}
        </Button>
      </div>
      {onBack === undefined ? null : (
        <Button variant="ghost" onClick={onBack} className="-ml-4 self-start">
          Back
        </Button>
      )}
    </form>
  );
}

function ConfirmBalance({ wallet, sats, inputRef, onLost }: { wallet: Wallet; sats: number; inputRef: React.RefObject<HTMLInputElement | null>; onLost(sats: number): void }) {
  const { entries, state, append, today } = useLedger();
  const toast = useToast();
  const { open } = useLogSheet();
  const [different, setDifferent] = useState(false);
  const [pending, setPending] = useState<{ entry: BalanceConfirmEntry; diff: number; since: string[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(false);
  const { masked } = usePrefs();
  const confirmed = lastConfirmed(state, wallet.id);
  const lastCheck = state.balanceChecks.filter((c) => c.wallet === wallet.id).at(-1);
  const wallets = useMemo(() => new Map(state.wallets.map((w) => [w.id, w])), [state.wallets]);
  const checks = useMemo(() => checkHistory(buildItems(entries), state, wallet.id), [entries, state, wallet.id]);

  useEffect(() => {
    if (different) inputRef.current?.focus();
  }, [different, inputRef]);

  const entryFor = (reported: number): BalanceConfirmEntry => ({ id: uuidv7(), kind: 'balance-confirm', wallet: wallet.id, sats: reported, at: nowInstant(Date.now()), tz: state.settings.timeZone });
  function reset() {
    setDifferent(false);
    setPending(null);
    setChoosing(false);
    setError(null);
  }

  /** Record a match. A repeat of the last check (same balance, nothing logged since) adds no new entry. */
  async function confirmMatch(entry: BalanceConfirmEntry) {
    const last = walletEntries(entries, state, wallet.id)[0];
    if (last !== undefined && last.kind === 'balance-confirm' && last.sats === entry.sats) {
      if (confirmed !== today) {
        // Same check, new day: the old confirmation is replaced, so the history stays one line.
        const again: BalanceConfirmEntry = { ...entry, replaces: last.id, reason: RECHECK_REASON };
        if (trialReplay(entries, state, [again], last.id).problems.length === 0) await append([again]);
        else await append([entry]);
      }
    } else {
      await append([entry]);
    }
    toast.show(`Confirmed. ${wallet.name} matches.`, { success: true });
    reset();
  }

  /** Yes: the app's own balance is what the wallet shows. */
  async function yesNow() {
    await confirmMatch(entryFor(sats));
  }

  async function checkNow(reported: number | null) {
    setError(null);
    setPending(null);
    setChoosing(false);
    if (reported === null) {
      setError('Enter the balance you see.');
      return;
    }
    const entry = entryFor(reported);
    const t = trialReplay(entries, state, [entry]);
    const result = t.after.balanceChecks.find((c) => c.entryId === entry.id);
    if (result === undefined) {
      setError(t.problems[0] ?? 'That could not be checked.');
      return;
    }
    if (result.matches) {
      await confirmMatch(entry);
    } else {
      setPending({ entry, diff: result.differenceSats, since: result.entriesSinceLastMatch });
    }
  }

  const missing = pending === null ? 0 : Math.abs(pending.diff);
  function dismiss() {
    setPending(null);
    setChoosing(false);
  }
  const submit = useSubmit((what: { kind: 'yes' } | { kind: 'check'; reported: number | null }) => (what.kind === 'yes' ? yesNow() : checkNow(what.reported)));
  const saving = submit.busy;
  const sinceEntries = pending === null ? [] : pending.since.map((id) => entries.find((e) => e.id === id)).filter((e): e is Entry => e !== undefined);
  return (
    <Card as="section" aria-label="Does it match?" className="flex flex-col gap-3">
      <SectionHeader title="Does it match?" right={<SectionCount>{confirmedLabel(confirmed, today)}</SectionCount>} className="-my-2" />
      {confirmed === null ? <p className="-mt-1.5 m-0 text-xs leading-snug text-muted">A quick check that nothing was missed. If the numbers differ, a buy or fee wasn&apos;t logged.</p> : null}
      {masked ? (
        <ShowToCheck walletName={wallet.name} />
      ) : (
        <p className="m-0 text-[15px] leading-snug">
          Does {wallet.name} show{' '}
          <strong className="font-semibold">
            <Amount sats={sats} showUnit interactive={false} />
          </strong>
          ?
        </p>
      )}
      {masked ? null : !different ? (
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" disabled={saving} onClick={() => void submit.run({ kind: 'yes' })}>
            {saving ? 'Saving…' : 'Yes'}
          </Button>
          <Button variant="ghost" onClick={() => setDifferent(true)}>
            No, it&apos;s different
          </Button>
        </div>
      ) : (
        <BalanceForm
          walletName={wallet.name}
          inputRef={inputRef}
          error={error}
          saving={saving}
          submitLabel="Check"
          onSubmit={(reported) => void submit.run({ kind: 'check', reported })}
          onEdit={() => setPending(null)}
          onBack={reset}
        />
      )}
      {pending === null && lastCheck !== undefined && !lastCheck.matches ? <p className="m-0 text-xs text-amber">The last check did not match. Enter the balance again after you have logged what is missing.</p> : null}
      {pending !== null ? (
        <div role="status" className="flex flex-col gap-2.5 rounded-2xl border border-amber/40 bg-amber/10 p-3.5 text-[13px] leading-snug">
          <p className="m-0">
            <strong className="font-semibold text-amber">
              {wallet.name} shows <Amount sats={Math.abs(pending.diff)} interactive={false} showUnit /> {pending.diff > 0 ? 'more' : 'less'}.
            </strong>{' '}
            {pending.diff > 0 ? 'Something is not logged yet, maybe a purchase or a deposit.' : 'Something left that is not logged yet, maybe a sale or a withdrawal.'}
          </p>
          {sinceEntries.length > 0 ? (
            <div className="flex flex-col gap-1">
              <span className="text-xs text-muted">Logged since the last time it matched</span>
              <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
                {sinceEntries.slice(0, 6).map((e) => {
                  const line = describeEntry(e, wallets);
                  return (
                    <li key={e.id} className="flex justify-between gap-3 text-xs">
                      <span>
                        {line.summary} · {shortDate(localInputFor(e.at, e.tz).slice(0, 10))}
                      </span>
                      {line.sats !== null ? <Amount sats={line.sats} interactive={false} short /> : null}
                    </li>
                  );
                })}
              </ul>
              {sinceEntries.length > 6 ? <span className="text-xs text-muted">and {sinceEntries.length - 6} more</span> : null}
            </div>
          ) : null}
          {choosing ? (
            <div role="group" aria-label="What happened?" className="flex flex-col gap-2">
              <span className="text-xs text-muted">What happened?</span>
              <div className="flex flex-wrap gap-2">
                {pending.diff < 0 ? (
                  <>
                    <Button variant="secondary" onClick={() => open({ kind: 'sell', wallet: wallet.id, sats: missing })}>
                      Sold or spent
                    </Button>
                    <Button variant="secondary" onClick={() => open({ kind: 'move', wallet: wallet.id, sats: missing })}>
                      Moved to another wallet
                    </Button>
                    <Button variant="secondary" onClick={() => onLost(missing)}>
                      Lost or stolen
                    </Button>
                  </>
                ) : (
                  <>
                    <Button variant="secondary" onClick={() => open({ kind: 'buy', wallet: wallet.id, sats: missing })}>
                      Bought
                    </Button>
                    <Button variant="secondary" onClick={() => open({ kind: 'receive', wallet: wallet.id, sats: missing })}>
                      Received
                    </Button>
                  </>
                )}
              </div>
            </div>
          ) : (
            <Button variant="primary" onClick={() => setChoosing(true)} className="self-start">
              Log the missing <Amount sats={missing} interactive={false} showUnit />
            </Button>
          )}
          <Button variant="ghost" onClick={dismiss} className="-ml-4 self-start">
            Not now
          </Button>
        </div>
      ) : null}
      {checks.length > 0 ? (
        <details className="-mb-2 text-xs text-muted">
          <summary className="flex min-h-11 w-fit items-center font-semibold text-soft hover:text-text">History</summary>
          <ul className="m-0 mb-2 flex list-none flex-col gap-1 p-0">
            {checks.map((c) => (
              <li key={c.date} className="flex justify-between gap-3">
                <span>
                  {shortDate(c.date)}
                  {c.times > 1 ? ` · ${countOf(c.times, 'check')}` : ''}
                </span>
                <span className={c.matched ? 'text-muted' : 'text-amber'}>{c.matched ? 'Matched' : 'Did not match'}</span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </Card>
  );
}

// ---- Entries (the shared list: tap one for its details, history, Edit and Remove) ------

function History({ wallet }: { wallet: Wallet }) {
  const { entries, state, today } = useLedger();
  const [all, setAll] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const wallets = useMemo(() => new Map(state.wallets.map((w) => [w.id, w])), [state.wallets]);
  const items = useMemo(() => buildItems(entries), [entries]);
  const rows = useMemo(() => entryRows(items, { ...NO_FILTER, wallet: wallet.id }, wallets), [items, wallet.id, wallets]);
  const shown = all ? rows : rows.slice(0, 5);
  const open = rows.find((r) => r.item.id === openId) ?? null;
  return (
    <Card as="section" aria-label="Entries" className="flex flex-col">
      <SectionHeader title="Entries" right={all || rows.length <= 5 ? <SectionCount>{entriesCount(rows.length)}</SectionCount> : null} className="-mt-2" />
      {rows.length === 0 ? <EmptyLine>Nothing logged for {wallet.name} yet.</EmptyLine> : null}
      {shown.length > 0 ? <EntryTable runs={shown} wallets={wallets} onOpen={setOpenId} walletId={wallet.id} label={`${wallet.name} entries, newest first`} /> : null}
      {rows.length > shown.length ? <ShowMore onClick={() => setAll(true)}>Show all {entriesCount(rows.length)}</ShowMore> : null}
      {open && <EntrySheet run={open} state={state} today={today} onClose={() => setOpenId(null)} />}
    </Card>
  );
}

// ---- Frozen wallets --------------------------------------------------------------------

function FrozenSections({ wallet, sats, costCents, rows, onCloseOut }: { wallet: Wallet; sats: number; costCents: number; rows: Entry[]; onCloseOut(): void }) {
  const { state, today } = useLedger();
  const { open } = useLogSheet();
  const freeze = rows.find((e) => e.kind === 'wallet-freeze');
  const since = freeze === undefined ? null : localInputFor(freeze.at, freeze.tz).slice(0, 10);
  const payouts = rows.filter((e) => e.kind === 'receive' && e.source.type === 'frozen-payout').reverse();
  const closed = state.closeOuts.find((c) => c.wallet === wallet.id);
  const events: { title: React.ReactNode; sub: string; done: boolean }[] = [
    { title: 'Withdrawals stopped', sub: `${since === null ? '' : `${longDate(since)} · `}You marked it frozen`, done: true },
    ...payouts.flatMap((e) =>
      e.kind === 'receive'
        ? [
            {
              title: (
                <>
                  Payout received: <Amount sats={e.sats} interactive={false} showUnit />
                </>
              ),
              sub: `${longDate(localInputFor(e.at, e.tz).slice(0, 10))} · worth now counted in the wallet it went to`,
              done: true,
            },
          ]
        : [],
    ),
    closed === undefined ? { title: 'Not closed out yet', sub: 'Close it out when recovery is certain, to record the loss', done: false } : { title: 'Closed out', sub: `Loss date ${longDate(closed.lossDate)}`, done: true },
  ];
  return (
    <>
      <section aria-label="Frozen balance" className="flex flex-col gap-1.5">
        <span className="text-xs tracking-[0.06em] text-amber">FROZEN{since === null ? '' : ` SINCE ${longDate(since).toUpperCase()}`}</span>
        <span className="font-display text-[34px] font-semibold leading-none tracking-[-0.02em] lg:text-5xl">
          <Amount sats={sats} showUnit />
        </span>
        <span className="text-[13px] text-muted">
          Cost <Money cents={costCents} /> · not counted in what your Bitcoin is worth
        </span>
      </section>
      <Card as="section" aria-label="What happened" className="flex flex-col gap-3">
        <h2 className="m-0 text-[15px] font-semibold">What happened</h2>
        <ol className="m-0 flex list-none flex-col p-0">
          {events.map((ev, i) => (
            <li key={i} className="flex gap-3">
              <div className="flex flex-col items-center">
                <span className={cx('mt-1 size-3 flex-none rounded-full', ev.done ? 'bg-accent' : 'border-2 border-accent')} aria-hidden="true" />
                <span className={cx('w-0.5 flex-1', i < events.length - 1 ? 'bg-line' : 'bg-transparent')} aria-hidden="true" />
              </div>
              <div className="flex flex-col gap-0.5 pb-3.5">
                <span className="text-sm font-semibold">{ev.title}</span>
                <span className="text-xs text-muted">{ev.sub}</span>
              </div>
            </li>
          ))}
        </ol>
      </Card>
      {closed === undefined && sats > 0 ? (
        <Card as="section" aria-label="Close it out" className="flex flex-col gap-3">
          <span className="text-xs tracking-[0.06em] text-muted">IF YOU CLOSE IT OUT</span>
          <div className="flex items-baseline justify-between">
            <span className="text-sm text-soft">Loss recorded</span>
            <span className="font-display text-2xl font-semibold">
              <Money cents={Math.max(0, costCents - wallet.recoveredCents)} />
            </span>
          </div>
          <span className="text-xs text-muted">
            Cost <Money cents={costCents} /> minus payouts <Money cents={wallet.recoveredCents} />
          </span>
          <div className="flex flex-wrap gap-2.5">
            <Button variant="secondary" onClick={() => open({ kind: 'receive', payoutFrom: wallet.id })}>
              Log a payout
            </Button>
            <Button variant="primary" onClick={onCloseOut}>
              Review and close out
            </Button>
          </div>
          <span className="text-xs text-muted">As of {longDate(today)}. Not tax advice. Confirm with your CPA.</span>
        </Card>
      ) : null}
    </>
  );
}

// ---- Retirement wallets ----------------------------------------------------------------

/** The balance a retirement wallet shows, laid out like any wallet's: its purchases' total (with cost and gain), else its latest balance note. */
function RetirementBalance({ holding, worth, shown }: { holding: RetirementHolding | undefined; worth: Worth; shown: ShownWorth | null }) {
  const from = holding?.balanceFrom ?? 'none';
  return (
    <section aria-label="Balance" className="flex flex-col gap-1.5">
      <span className="text-xs normal-nums tracking-[0.06em] text-muted">RETIREMENT · KEPT APART FROM TAX</span>
      <span className="font-display text-[34px] font-semibold leading-none tracking-[-0.02em] lg:text-5xl">{from === 'none' ? '—' : <Amount sats={holding?.sats ?? 0} showUnit />}</span>
      {from === 'purchases' ? (
        <>
          <span className="text-[13px] text-muted">Average cost {holding?.averageCostCentsPerBtc == null ? '—' : <><Money cents={holding.averageCostCentsPerBtc} precision="dollars" /> per BTC</>}</span>
          {worth.valueCents !== null ? (
            <>
              <WorthSummary shown={shown ?? (worth.gainCents === null ? { paidCents: null, valueCents: worth.valueCents, gainCents: null, percent: null } : wholeShown(worth))} precision="dollars" className="mt-2 max-w-[26rem]" />
              <PriceAgeLine />
            </>
          ) : null}
        </>
      ) : from === 'snapshot' && holding?.snapshot ? (
        <span className="text-[13px] text-muted">
          From your balance note on {longDate(holding.snapshot.date)}
          {worth.valueCents !== null ? (
            <>
              , worth <Money cents={worth.valueCents} precision="dollars" />
            </>
          ) : null}
          . Log its purchases to see cost and gain.
        </span>
      ) : (
        <span className="text-[13px] text-muted">Nothing logged yet. Log a purchase to see cost and gain.</span>
      )}
    </section>
  );
}

/** The latest balance note does not match the purchases logged up to its date: say by how much, never pick one silently. */
function NoteDiffers({ wallet, check, onLog }: { wallet: Wallet; check: RetirementSnapshotCheck; onLog(sats: number): void }) {
  const diff = check.differenceSats;
  return (
    <div role="status" className="flex flex-col gap-2.5 rounded-2xl border border-amber/40 bg-amber/10 p-3.5 text-[13px] leading-snug">
      <p className="m-0">
        <strong className="font-semibold text-amber">
          On {shortDate(check.date)}, {wallet.name} showed <Amount sats={Math.abs(diff)} interactive={false} showUnit /> {diff > 0 ? 'more' : 'less'}
        </strong>{' '}
        than the purchases logged up to then. {diff > 0 ? 'A purchase may be missing.' : 'Some coins may have left the account. Sales inside a retirement account are not tracked yet.'}
      </p>
      {diff > 0 && !wallet.archived ? (
        <Button variant="secondary" onClick={() => onLog(diff)} className="self-start">
          Log the missing <Amount sats={diff} interactive={false} showUnit />
        </Button>
      ) : null}
    </div>
  );
}

/**
 * The same check as any wallet's "Does it match?": does the account show what its purchases add up to? Each answer is
 * kept as a balance note. With no purchases logged yet, it only notes the balance (that is the balance shown).
 */
function RetirementCheck({ wallet, holding, onLog }: { wallet: Wallet; holding: RetirementHolding | undefined; onLog(sats: number): void }) {
  const { state, append, today } = useLedger();
  const toast = useToast();
  const inputRef = useRef<HTMLInputElement>(null);
  const [different, setDifferent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const last = state.retirementSnapshots.filter((s) => s.wallet === wallet.id).at(-1);
  const { masked } = usePrefs();
  const byPurchases = holding?.balanceFrom === 'purchases';
  const sats = holding?.sats ?? 0;
  const check = holding?.snapshot ?? null;

  useEffect(() => {
    if (different) inputRef.current?.focus();
  }, [different]);

  const submit = useSubmit(async (reported: number | null) => {
    if (reported === null) {
      setError('Enter the balance you see.');
      return;
    }
    // The same matching balance noted again on the same day adds nothing.
    const repeat = last !== undefined && last.sats === reported && last.date === today && check !== null && check.matches === (reported === sats);
    if (!repeat) {
      const entry: RetirementSnapshotEntry = { id: uuidv7(), kind: 'retirement-snapshot', wallet: wallet.id, sats: reported, at: nowInstant(Date.now()), tz: state.settings.timeZone };
      await append([entry]);
    }
    toast.show(byPurchases && reported === sats ? `Confirmed. ${wallet.name} matches.` : 'Balance noted.', { success: true });
    setDifferent(false);
    setError(null);
  });

  const status = byPurchases ? (check === null ? confirmedLabel(null, today) : check.matches ? confirmedLabel(check.date, today) : `Did not match ${shortDate(check.date)}`) : last === undefined ? 'No note yet' : `Noted ${shortDate(last.date)}`;
  const form = (
    <BalanceForm
      walletName={wallet.name}
      inputRef={inputRef}
      error={error}
      saving={submit.busy}
      submitLabel={byPurchases ? 'Check' : 'Save'}
      onSubmit={(reported) => void submit.run(reported)}
      onEdit={() => setError(null)}
      {...(byPurchases ? { onBack: () => setDifferent(false) } : {})}
    />
  );
  return (
    <Card as="section" aria-label={byPurchases ? 'Does it match?' : 'Balance note'} className="flex flex-col gap-3">
      <SectionHeader title={byPurchases ? 'Does it match?' : 'Balance note'} right={<SectionCount>{status}</SectionCount>} className="-my-2" />
      {byPurchases ? (
        <>
          {check === null ? <p className="-mt-1.5 m-0 text-xs leading-snug text-muted">A quick check that nothing was missed. If the numbers differ, a purchase wasn&apos;t logged.</p> : null}
          {masked ? (
            <ShowToCheck walletName={wallet.name} />
          ) : (
            <p className="m-0 text-[15px] leading-snug">
              Does {wallet.name} show{' '}
              <strong className="font-semibold">
                <Amount sats={sats} showUnit interactive={false} />
              </strong>
              ?
            </p>
          )}
          {wallet.archived || masked ? null : different ? (
            form
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" disabled={submit.busy} onClick={() => void submit.run(sats)}>
                {submit.busy ? 'Saving…' : 'Yes'}
              </Button>
              <Button variant="ghost" onClick={() => setDifferent(true)}>
                No, it&apos;s different
              </Button>
            </div>
          )}
          {check !== null && !check.matches ? <NoteDiffers wallet={wallet} check={check} onLog={onLog} /> : null}
        </>
      ) : (
        <>
          <p className="-mt-1.5 m-0 text-xs leading-snug text-muted">What {wallet.name} shows. Once you log its purchases, it is checked against them.</p>
          {last !== undefined ? (
            <p className="m-0 text-[15px] leading-snug">
              Last noted{' '}
              <strong className="font-semibold">
                <Amount sats={last.sats} showUnit interactive={false} />
              </strong>{' '}
              on {longDate(last.date)}.
            </p>
          ) : null}
          {wallet.archived ? null : form}
        </>
      )}
      {wallet.archived ? <span className="text-xs text-muted">Bring the wallet back from its options to check its balance.</span> : null}
    </Card>
  );
}

/** Each purchase in the same table as every other purchase list, with how long it has been held. A row opens the entry. */
function RetirementPurchases({ wallet, purchases, onLog }: { wallet: Wallet; purchases: RetirementPurchaseView[]; onLog(): void }) {
  const { entries, state, today } = useLedger();
  const [all, setAll] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const items = useMemo(() => new Map(buildItems(entries).map((i) => [i.id, i])), [entries]);
  const newest = useMemo(() => [...purchases].sort((a, b) => (a.at > b.at ? -1 : a.at < b.at ? 1 : 0)), [purchases]);
  const shown = all ? newest : newest.slice(0, LOTS_SHOWN);
  const openItem = openId === null ? undefined : items.get(openId);
  return (
    <Card as="section" aria-label="Purchases" className="@container flex flex-col">
      <SectionHeader
        title="Purchases, newest first"
        right={
          wallet.archived ? null : (
            <button type="button" onClick={onLog} className="press-soft flex min-h-11 flex-none items-center gap-1 bg-transparent px-1 text-[13px] quiet-action">
              <PlusIcon size={14} />
              Log a purchase
            </button>
          )
        }
        className="-mt-2"
      />
      {purchases.length === 0 ? (
        <EmptyLine>No purchases logged yet.</EmptyLine>
      ) : (
        <div className={cx(TABLE, 'mt-1')}>
          <PurchaseTableHead tail="Held" />
          <ul aria-label={`${wallet.name} purchases, newest first`} className={cx(ROW, 'm-0 list-none p-0')}>
            {shown.map((p) => (
              <li key={p.id} className={ROW_ITEM}>
                <button type="button" aria-haspopup="dialog" onClick={() => setOpenId(p.id)} className={ROW_BUTTON}>
                  <PurchaseCells
                    date={p.date}
                    worth={fromParts(p.sats, p.costCents, p.valueCents)}
                    tail={
                      <span className="whitespace-nowrap text-muted @min-[56rem]:text-soft">
                        <span className="sr-only">, </span>
                        {/* Wide tables say "Held" in the column head; on a phone the line says it. */}
                        <span className={NARROW_ONLY}>Held </span>
                        {heldLabel(p.heldDays).replace(/^Held /, '')}
                      </span>
                    }
                  />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {purchases.length > shown.length ? <ShowMore onClick={() => setAll(true)}>Show all {countOf(purchases.length, 'purchase')}</ShowMore> : null}
      {openItem ? <EntrySheet run={{ item: openItem, count: 1, items: [openItem], net: null }} state={state} today={today} onClose={() => setOpenId(null)} /> : null}
    </Card>
  );
}

function RetirementDetail({ wallet, onMenu, wide }: { wallet: Wallet; onMenu(): void; wide: boolean }) {
  const { state, holdings, today } = useLedger();
  const { quote } = usePrice();
  const { open } = useLogSheet();
  const priceCents = quote?.usdCents ?? null;
  const holding = holdings.retirement.find((r) => r.wallet === wallet.id);
  const purchases = useMemo(() => retirementPurchases(state, wallet.id, priceCents, today), [state, wallet.id, priceCents, today]);
  // Purchase by purchase, so the purchases listed on this page add up to it exactly.
  const worth = holding === undefined ? worthOf(0, 0, priceCents) : retirementWorth(state, holding, priceCents);
  // As its row on Holdings shows it, so the whole dollars match there.
  const card = useHoldingsView().view.retirement.find((r) => r.id === wallet.id);
  const shown = card === undefined || card.shown.valueCents === null ? null : card.costKnown ? wholeShown(card.shown) : null;
  const log = (sats?: number) => open({ kind: 'retirement-buy', wallet: wallet.id, ...(sats === undefined ? {} : { sats }) });
  const left = (
    <>
      <RetirementBalance holding={holding} worth={worth} shown={shown} />
      <RetirementCheck wallet={wallet} holding={holding} onLog={(sats) => log(sats)} />
    </>
  );
  const purchasesNode = <RetirementPurchases wallet={wallet} purchases={purchases} onLog={() => log()} />;
  // The same layout as any wallet: balance and check beside the entries, then the purchases table across the page.
  return (
    <div className="flex flex-col gap-5">
      <Header wallet={wallet} onMenu={onMenu} />
      {wallet.archived ? <Callout>This wallet is archived. Bring it back from its options (the three dots) to log purchases again.</Callout> : null}
      {wide ? (
        <>
          <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] items-start gap-6">
            <div className="flex flex-col gap-5">{left}</div>
            <History wallet={wallet} />
          </div>
          {purchasesNode}
        </>
      ) : (
        <>
          {left}
          <History wallet={wallet} />
          {purchasesNode}
        </>
      )}
    </div>
  );
}

// ---- Screen ----------------------------------------------------------------------------

export function WalletDetail() {
  const { id } = useParams();
  const { entries, state, holdings, today, ready } = useLedger();
  const { quote } = usePrice();
  const wide = useIsWide();
  const [menu, setMenu] = useState(false);
  const [menuStart, setMenuStart] = useState<WalletMenuStart | null>(null);
  const [closeOut, setCloseOut] = useState(false);
  const confirmRef = useRef<HTMLInputElement>(null);
  const wallet = state.wallets.find((w) => w.id === id);
  const walletsById = useMemo(() => new Map(state.wallets.map((w) => [w.id, w])), [state.wallets]);
  const holding = holdings.wallets.find((w) => w.wallet === id);
  const lots = useMemo(() => (id === undefined ? [] : walletLots(state, id)), [state, id]);
  const rows = useMemo(() => (id === undefined ? [] : walletEntries(entries, state, id)), [entries, state, id]);
  // As its row on Holdings shows it (whole dollars that add up to the Wallets total), so the two always match.
  const card = useHoldingsView().view.wallets.find((w) => w.id === id);
  useTitle(ready ? (wallet?.name ?? 'Wallet') : null);

  if (!ready) return <div aria-busy="true" className="min-h-[60dvh]" />;
  if (wallet === undefined) {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="m-0 font-display text-[28px] font-semibold tracking-tight lg:text-4xl">Wallet</h1>
        <Card>That wallet is not in your book.</Card>
        <Link to="/" className={buttonClasses('secondary', 'w-fit no-underline text-text')}>
          Back to Holdings
        </Link>
      </div>
    );
  }
  const holdingSats = holding?.sats ?? 0;
  const openMenu = () => {
    setMenuStart(null);
    setMenu(true);
  };
  const openLost = (sats: number) => {
    setMenuStart({ view: 'lost', sats });
    setMenu(true);
  };
  const menuNode = (
    <>
      <WalletMenu
        key={menuStart === null ? 'menu' : 'lost'}
        start={menuStart}
        open={menu}
        onClose={() => setMenu(false)}
        wallet={wallet}
        holdingSats={holdingSats}
        onCloseOut={() => setCloseOut(true)}
      />
      <CloseOutSheet open={closeOut} onClose={() => setCloseOut(false)} wallet={wallet} />
    </>
  );

  if (wallet.type === 'retirement') {
    return (
      <>
        <RetirementDetail wallet={wallet} onMenu={openMenu} wide={wide} />
        {menuNode}
      </>
    );
  }

  const costCents = holding?.costCents ?? 0;
  const priceCents = quote?.usdCents ?? null;
  const frozenView = wallet.frozen;
  const left = (
    <>
      {frozenView ? (
        <FrozenSections wallet={wallet} sats={holdingSats} costCents={costCents} rows={rows} onCloseOut={() => setCloseOut(true)} />
      ) : (
        <Balance wallet={wallet} lots={lots} sats={holdingSats} costCents={costCents} avg={holding?.averageCostCentsPerBtc ?? null} priceCents={priceCents} shown={card === undefined ? null : walletShown(card)} />
      )}
      {/* An archived wallet has nothing to check: it is put away, usually empty. */}
      {!frozenView && !wallet.archived ? <ConfirmBalance wallet={wallet} sats={holdingSats} inputRef={confirmRef} onLost={openLost} /> : null}
    </>
  );
  // An archived, empty wallet has no lots: no empty table for them.
  const lotsNode = wallet.archived && lots.length === 0 ? null : <LotsSection lots={lots} today={today} entries={entries} walletsById={walletsById} priceCents={priceCents} frozen={frozenView} />;

  return (
    <div className="flex flex-col gap-5">
      <Header wallet={wallet} onMenu={openMenu} />
      {wallet.archived ? <Callout>This wallet is archived. Bring it back from its options (the three dots) to use it again.</Callout> : null}
      {wide ? (
        <>
          <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] items-start gap-6">
            <div className="flex flex-col gap-5">{left}</div>
            <History wallet={wallet} />
          </div>
          {/* The lots table gets the full width: one line per lot, every column. */}
          {lotsNode}
        </>
      ) : (
        <>
          {/* The same order as on desktop: balance, entries, then the lots. */}
          {left}
          <History wallet={wallet} />
          {lotsNode}
        </>
      )}
      {menuNode}
    </div>
  );
}

