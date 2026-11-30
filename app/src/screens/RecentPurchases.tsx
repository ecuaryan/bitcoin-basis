import { useMemo, useState } from 'react';
import { useLedger } from '../data/ledger-provider.tsx';
import { usePrice } from '../data/price-provider.tsx';
import { buildItems } from '../lib/entry-list.ts';
import { cx } from '../lib/cx.ts';
import { loanTagFor } from '../lib/loans-view.ts';
import { worthNow } from '../lib/worth-now.ts';
import { Card } from '../ui/Card.tsx';
import { SectionHeader, ShowAllLink } from '../ui/SectionHeader.tsx';
import { EntrySheet } from './entry-parts.tsx';
import { LoanBadge } from './loans/loan-parts.tsx';
import { PurchaseCells, PurchaseTableHead, RetirementTag, ROW, ROW_BUTTON, ROW_ITEM, TABLE, TierTag } from './purchase-table.tsx';
import { recentPurchases, type PurchaseRow } from './recent-purchases.ts';

/** Rows on Holdings; "See all" opens every purchase (`AllPurchases`). */
export const PURCHASES_SHOWN = 5;

export function PurchaseRowView({ row, walletName, frozen, priceCents, onOpen }: { row: PurchaseRow; walletName: string; frozen: boolean; priceCents: number | null; onOpen(): void }) {
  const { state } = useLedger();
  const loan = row.retirement ? null : loanTagFor(state, row.run.item.id);
  return (
    <li className={ROW_ITEM}>
      <button type="button" aria-haspopup="dialog" onClick={onOpen} className={ROW_BUTTON}>
        <PurchaseCells
          date={row.date}
          worth={worthNow(row.sats, row.costCents, priceCents)}
          frozen={frozen}
          tail={
            <>
              <span className="sr-only">, </span>
              <span className="min-w-0 truncate text-muted @min-[56rem]:text-soft">{walletName}</span>
              {loan ? <LoanBadge tag={loan.tag} /> : null}
              {row.retirement ? <RetirementTag /> : row.tier === null ? null : <TierTag tier={row.tier} />}
            </>
          }
        />
      </button>
    </li>
  );
}

/** Holdings: the latest purchases (taxable and retirement), what each cost and what it is worth now. */
export function RecentPurchases() {
  const { entries, state, today } = useLedger();
  const { quote } = usePrice();
  const priceCents = quote?.usdCents ?? null;
  const [openId, setOpenId] = useState<string | null>(null);
  const rows = useMemo(() => recentPurchases(buildItems(entries)), [entries]);
  const wallets = useMemo(() => new Map(state.wallets.map((w) => [w.id, w])), [state.wallets]);
  if (rows.length === 0) return null;
  const open = rows.find((r) => r.run.item.id === openId) ?? null;
  return (
    <Card as="section" aria-label="Recent purchases" className="@container flex flex-col">
      <SectionHeader title="Recent purchases" className="-mt-2" />
      <div className={TABLE}>
        <PurchaseTableHead tail="Wallet" />
        <ul aria-label="Purchases, newest first" className={cx(ROW, 'm-0 list-none p-0')}>
          {rows.slice(0, PURCHASES_SHOWN).map((r) => {
            const w = wallets.get(r.wallet);
            return <PurchaseRowView key={r.run.item.id} row={r} walletName={w?.name ?? 'Unknown wallet'} frozen={w?.frozen ?? false} priceCents={priceCents} onOpen={() => setOpenId(r.run.item.id)} />;
          })}
        </ul>
      </div>
      {rows.length > PURCHASES_SHOWN ? (
        <ShowAllLink to="/purchases">Show all {rows.length} purchases</ShowAllLink>
      ) : null}
      {open && <EntrySheet run={open.run} state={state} today={today} onClose={() => setOpenId(null)} />}
    </Card>
  );
}
