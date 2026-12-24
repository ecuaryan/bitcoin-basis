import { useMemo, useState } from 'react';
import { useLedger } from '../data/ledger-provider.tsx';
import { usePrice } from '../data/price-provider.tsx';
import { buildItems } from '../lib/entry-list.ts';
import { cx } from '../lib/cx.ts';
import { loanInterest, loanTagFor } from '../lib/loans-view.ts';
import { RECEIVE_SOURCE_LABEL } from '../lib/origin.ts';
import { whereNow } from '../lib/worth-now.ts';
import { Card } from '../ui/Card.tsx';
import { SectionHeader, ShowAllLink } from '../ui/SectionHeader.tsx';
import { additions, additionWorth, insteadOfNow, partsGone, type Addition } from './additions.ts';
import { EntrySheet } from './entry-parts.tsx';
import { LoanBadge } from './loans/loan-parts.tsx';
import { KindTag, PurchaseCells, PurchaseTableHead, RetirementTag, ROW, ROW_BUTTON, ROW_ITEM, TABLE, TierTag } from './purchase-table.tsx';

/** Rows on Holdings; "Show all" opens every one (`AllAdditions`). */
export const ADDITIONS_SHOWN = 5;

/** Every addition, with the loan interest each purchase has run up and where its coins are now. */
export function useAdditions(): Addition[] {
  const { entries, state, today } = useLedger();
  return useMemo(() => additions(buildItems(entries), loanInterest(state, today), whereNow(state)), [entries, state, today]);
}

export function AdditionRow({ row, walletName, priceCents, onOpen }: { row: Addition; walletName: string; priceCents: number | null; onOpen(): void }) {
  const { state } = useLedger();
  const loan = row.retirement ? null : loanTagFor(state, row.run.item.id);
  return (
    <li className={ROW_ITEM}>
      <button type="button" aria-haspopup="dialog" onClick={onOpen} className={ROW_BUTTON}>
        <PurchaseCells
          date={row.date}
          worth={additionWorth(row, priceCents)}
          costWord="cost"
          costKnown={row.costCents !== null}
          interestCents={row.interestCents}
          instead={insteadOfNow(row.now)}
          gone={partsGone(row.now)}
          tail={
            <>
              <span className="sr-only">, </span>
              <span className="min-w-0 truncate text-muted @min-[56rem]:text-soft">{walletName}</span>
              {row.kind === 'bought' ? null : <KindTag>{RECEIVE_SOURCE_LABEL[row.kind]}</KindTag>}
              {loan ? <LoanBadge tag={loan.tag} /> : null}
              {row.retirement ? <RetirementTag /> : row.tier === null ? null : <TierTag tier={row.tier} />}
            </>
          }
        />
      </button>
    </li>
  );
}

/** Holdings: the latest Bitcoin bought or received (retirement too), what each cost, and where it stands after any loan interest. */
export function RecentlyAdded() {
  const { state, today } = useLedger();
  const { quote } = usePrice();
  const priceCents = quote?.usdCents ?? null;
  const [openId, setOpenId] = useState<string | null>(null);
  const rows = useAdditions();
  const wallets = useMemo(() => new Map(state.wallets.map((w) => [w.id, w])), [state.wallets]);
  if (rows.length === 0) return null;
  const open = rows.find((r) => r.run.item.id === openId) ?? null;
  return (
    <Card as="section" aria-label="Recently added" className="@container flex flex-col">
      <SectionHeader title="Recently added" className="-mt-2" />
      <div className={TABLE}>
        <PurchaseTableHead tail="Wallet" cost="Cost" />
        <ul aria-label="Recently added, newest first" className={cx(ROW, 'm-0 list-none p-0')}>
          {rows.slice(0, ADDITIONS_SHOWN).map((r) => {
            const w = wallets.get(r.wallet);
            return <AdditionRow key={r.run.item.id} row={r} walletName={w?.name ?? 'Unknown wallet'} priceCents={priceCents} onOpen={() => setOpenId(r.run.item.id)} />;
          })}
        </ul>
      </div>
      {rows.length > ADDITIONS_SHOWN ? <ShowAllLink to="/purchases">Show all {rows.length} additions</ShowAllLink> : null}
      {open && <EntrySheet run={open.run} state={state} today={today} onClose={() => setOpenId(null)} />}
    </Card>
  );
}
