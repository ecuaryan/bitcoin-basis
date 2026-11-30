import { dayNumber, oneYearAnniversary, termFor, type Entry, type Lot, type Wallet } from '@bitcoin-basis/engine';
import { useMemo, useState } from 'react';
import { useLedger } from '../../data/ledger-provider.tsx';
import { cx } from '../../lib/cx.ts';
import { countOf, shortDate } from '../../lib/format.ts';
import { describeOrigin } from '../../lib/origin.ts';
import { LOT_HELP, LOT_HELP_LABEL, TERM_HELP } from '../../lib/terms.ts';
import { loanTagFor } from '../../lib/loans-view.ts';
import { worthNow } from '../../lib/worth-now.ts';
import { Card } from '../../ui/Card.tsx';
import { useHelp } from '../../ui/Help.tsx';
import { EmptyLine, SectionHeader, ShowMore } from '../../ui/SectionHeader.tsx';
import { LoanBadge } from '../loans/loan-parts.tsx';
import { nextDay } from '../log/model.ts';
import { PurchaseCells, PurchaseTableHead, ROW, ROW_BUTTON, ROW_ITEM, TABLE, TierTag } from '../purchase-table.tsx';

/** Rows shown before "Show all": the table's rows are short, so a few more than a list's five. */
export const LOTS_SHOWN = 8;

export interface LotGroups {
  short: Lot[];
  long: Lot[];
  /** Every lot in the wallet. */
  total: number;
}

/**
 * The wallet's lots for the table: short-term first, then long-term, each newest first (a gift can arrive long-term,
 * so the two are grouped, not cut at one date). Without `all`, only the first `LOTS_SHOWN` across both groups.
 */
export function lotGroups(lots: readonly Lot[], today: string, all: boolean): LotGroups {
  const newest = [...lots].sort((a, b) => (a.acquiredAt > b.acquiredAt ? -1 : a.acquiredAt < b.acquiredAt ? 1 : 0));
  const short = newest.filter((l) => termFor(l, today) === 'short');
  const long = newest.filter((l) => termFor(l, today) === 'long');
  if (all) return { short, long, total: lots.length };
  return { short: short.slice(0, LOTS_SHOWN), long: long.slice(0, Math.max(0, LOTS_SHOWN - short.length)), total: lots.length };
}

/** `Long-term on Apr 12, 2027`: the day after the one-year anniversary. */
export function longTermOn(lot: Pick<Lot, 'acquiredDate'>): string {
  return `Long-term on ${shortDate(nextDay(oneYearAnniversary(lot.acquiredDate)))}`;
}

function LotRow({ lot, today, priceCents, frozen, open, onToggle, origin, walletsById }: { lot: Lot; today: string; priceCents: number | null; frozen: boolean; open: boolean; onToggle(): void; origin: Entry | undefined; walletsById: ReadonlyMap<string, Wallet> }) {
  const { state } = useLedger();
  const soon = dayNumber(nextDay(oneYearAnniversary(lot.acquiredDate))) - dayNumber(today) <= 30;
  const long = termFor(lot, today) === 'long';
  const worth = worthNow(lot.sats, lot.costCents, priceCents);
  const loan = loanTagFor(state, lot.id);
  const tags = (
    <>
      {loan ? <LoanBadge tag={loan.tag} /> : null}
      <TierTag tier={lot.tier} />
    </>
  );
  return (
    <li className={ROW_ITEM}>
      <button type="button" aria-expanded={open} onClick={onToggle} className={ROW_BUTTON}>
        <PurchaseCells
          date={lot.acquiredDate}
          worth={worth}
          frozen={frozen}
          tail={
            <>
              {/* The group heading says the term; a short-term lot says when it turns long-term, amber only in its last 30 days. */}
              {long ? null : <span className={cx('whitespace-nowrap', soon ? 'font-semibold text-amber' : 'text-muted')}>{longTermOn(lot)}</span>}
              {tags}
            </>
          }
        />
      </button>
      {open ? (
        <dl className="col-span-full mb-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-xl bg-bg px-3 py-2.5 text-xs">
          <dt className="text-muted">Came from</dt>
          <dd className="m-0">{describeOrigin(lot, origin, walletsById)}</dd>
          <dt className="text-muted">Receipt</dt>
          <dd className="m-0">{lot.proof || 'None yet'}</dd>
        </dl>
      ) : null}
    </li>
  );
}

function GroupHeading({ title, note, className }: { title: string; note: string; className: string }) {
  return (
    <div className="col-span-full flex items-baseline justify-between gap-3 pb-0.5 pt-3.5 @min-[56rem]:justify-start">
      <h3 className={cx('m-0 text-[13px] font-bold', className)}>{title}</h3>
      <span className="text-xs text-muted">{note}</span>
    </div>
  );
}


/** The wallet's lots as a table: what each cost, what it is worth now, and when it turns long-term. */
export function LotsSection({ lots, today, entries, walletsById, priceCents, frozen = false }: { lots: Lot[]; today: string; entries: readonly Entry[]; walletsById: ReadonlyMap<string, Wallet>; priceCents: number | null; frozen?: boolean }) {
  const [all, setAll] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const groups = useMemo(() => lotGroups(lots, today, all), [lots, today, all]);
  const shownCount = groups.short.length + groups.long.length;
  // One "?": what a lot is, then the two tax clocks the table groups by.
  const lotHelp = useHelp(`${LOT_HELP_LABEL.slice(0, -1)}, and what are short-term and long-term?`, `${LOT_HELP} ${TERM_HELP}`);
  const row = (l: Lot) => (
    <LotRow
      key={l.id}
      lot={l}
      today={today}
      priceCents={priceCents}
      frozen={frozen}
      open={openId === l.id}
      onToggle={() => setOpenId(openId === l.id ? null : l.id)}
      origin={entries.find((e) => e.id === l.originEntryId)}
      walletsById={walletsById}
    />
  );
  return (
    <Card as="section" aria-label="Lots in this wallet" className="@container flex flex-col">
      <SectionHeader title="Lots, newest first" help={lotHelp.button} className="-mt-2" />
      {lotHelp.panel}
      {lots.length === 0 ? (
        <EmptyLine>No lots here.</EmptyLine>
      ) : (
        <div className={cx(TABLE, 'mt-1')}>
          <PurchaseTableHead tail="Term" />
          {frozen ? <p className="col-span-full m-0 pt-2.5 text-xs text-muted">Frozen · not counted in what your Bitcoin is worth</p> : null}
          {groups.short.length > 0 ? (
            <>
              <GroupHeading title="Short-term" note="Gains taxed like wages" className="text-amber" />
              <ul aria-label="Short-term lots" className={cx(ROW, 'm-0 list-none p-0')}>
                {groups.short.map(row)}
              </ul>
            </>
          ) : null}
          {groups.long.length > 0 ? (
            <>
              <GroupHeading title="Long-term" note="Gains taxed at a lower rate" className="text-soft" />
              <ul aria-label="Long-term lots" className={cx(ROW, 'm-0 list-none p-0')}>
                {groups.long.map(row)}
              </ul>
            </>
          ) : null}
        </div>
      )}
      {groups.total > shownCount ? <ShowMore onClick={() => setAll(true)}>Show all {countOf(groups.total, 'lot')}</ShowMore> : null}
    </Card>
  );
}
