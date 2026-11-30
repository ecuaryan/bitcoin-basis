import { allBitcoin, averageCostPerBtc } from '@bitcoin-basis/engine';
import { DetailHeader } from '../ui/DetailHeader.tsx';
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useLedger } from '../data/ledger-provider.tsx';
import { usePrice } from '../data/price-provider.tsx';
import { countOf } from '../lib/format.ts';
import { buildItems } from '../lib/entry-list.ts';
import { cx } from '../lib/cx.ts';
import { sumWorth } from '../lib/worth-now.ts';
import { Amount } from '../ui/Amount.tsx';
import { Card } from '../ui/Card.tsx';
import { SelectBox } from '../ui/Field.tsx';
import { PlainMoney } from '../ui/plain-money.tsx';
import { SectionCount } from '../ui/SectionHeader.tsx';
import { useTitle } from '../ui/use-title.ts';
import { EntrySheet } from './entry-parts.tsx';
import { C, Gain, MAIN, Percent, ROW, SUB, TABLE, WIDE_ONLY } from './purchase-table.tsx';
import { nextSort, parseSort, sortPurchases, sortValue, SORT_CHOICES, type Sort, type SortKey } from './purchase-sort.ts';
import { PurchaseRowView } from './RecentPurchases.tsx';
import { recentPurchases } from './recent-purchases.ts';

const ALL = '';

/** A column heading that sorts by it: an arrow beside the one in use; a second tap flips it. */
const SPOKEN: Record<SortKey, string> = { date: 'date', btc: 'Bitcoin', perBtc: 'cost per BTC', paid: 'paid', now: 'worth now', gain: 'gain or loss', pct: 'percent' };

function SortHead({ label, k, sort, onSort, className }: { label: string; k: SortKey; sort: Sort; onSort(k: SortKey): void; className?: string }) {
  const on = sort.key === k;
  const order = k === 'date' ? (sort.dir === 'desc' ? 'newest first' : 'oldest first') : sort.dir === 'desc' ? 'biggest first' : 'smallest first';
  return (
    <button
      type="button"
      onClick={() => onSort(k)}
      aria-label={`Sort by ${SPOKEN[k]}${on ? `, sorted ${order}` : ''}`}
      className={cx('inline-flex items-center gap-1 bg-transparent p-0 text-xs font-semibold uppercase tracking-[0.06em] hover:text-text', on ? 'text-amber' : 'text-muted', className)}
    >
      {label}
      {on ? <span aria-hidden="true">{sort.dir === 'desc' ? '↓' : '↑'}</span> : null}
    </button>
  );
}

/** Every purchase in the Recent purchases table, filtered by wallet and year, sorted by any column, with a Total row. */
export function AllPurchases() {
  useTitle('All purchases');
  const { entries, state, today, holdings } = useLedger();
  const { quote } = usePrice();
  const priceCents = quote?.usdCents ?? null;
  const [params, setParams] = useSearchParams();
  const [openId, setOpenId] = useState<string | null>(null);
  const all = useMemo(() => recentPurchases(buildItems(entries)), [entries]);
  const walletsById = useMemo(() => new Map(state.wallets.map((w) => [w.id, w])), [state.wallets]);
  const walletChoices = useMemo(() => [...new Set(all.map((r) => r.wallet))].map((id) => ({ id, name: walletsById.get(id)?.name ?? 'Unknown wallet' })).sort((a, b) => a.name.localeCompare(b.name)), [all, walletsById]);
  const years = useMemo(() => [...new Set(all.map((r) => r.date.slice(0, 4)))].sort().reverse(), [all]);

  // The filters live here and are mirrored to the address (so Back returns to them), never read back mid-change.
  const [filters, setFilters] = useState(() => ({ wallet: params.get('wallet') ?? ALL, year: params.get('year') ?? ALL, sort: params.get('sort') ?? '' }));
  useEffect(() => {
    const next = new URLSearchParams();
    if (filters.wallet !== ALL) next.set('wallet', filters.wallet);
    if (filters.year !== ALL) next.set('year', filters.year);
    if (filters.sort !== '' && filters.sort !== 'date-desc') next.set('sort', filters.sort);
    setParams(next, { replace: true });
  }, [filters, setParams]);
  const wallet = walletChoices.some((w) => w.id === filters.wallet) ? filters.wallet : ALL;
  const year = years.includes(filters.year) ? filters.year : ALL;
  const sort = parseSort(filters.sort);
  const set = (key: 'wallet' | 'year' | 'sort', value: string) => setFilters((f) => ({ ...f, [key]: value }));
  const onSort = (k: SortKey) => set('sort', sortValue(nextSort(sort, k)));

  const rows = useMemo(() => sortPurchases(all.filter((r) => (wallet === ALL || r.wallet === wallet) && (year === ALL || r.date.startsWith(year))), sort, priceCents), [all, wallet, year, sort, priceCents]);
  const total = sumWorth(rows, priceCents);
  const avg = averageCostPerBtc(total.costCents, total.sats);
  // Unfiltered, the total bought is not what you hold: say why the two differ, once, under the table.
  const heldSats = useMemo(() => allBitcoin(state, holdings, priceCents).total.sats, [state, holdings, priceCents]);
  const unfiltered = filters.wallet === ALL && filters.year === ALL;
  const open = all.find((r) => r.run.item.id === openId) ?? null;

  return (
    <div className="flex flex-col gap-4 lg:gap-5">
      <DetailHeader title="All purchases" />

      <div className="grid grid-cols-2 items-end gap-2.5 lg:flex lg:flex-wrap lg:gap-3.5">
        <SelectBox label="Wallet" value={wallet} onChange={(e) => set('wallet', e.target.value)} className="lg:w-56">
          <option value={ALL}>All wallets</option>
          {walletChoices.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </SelectBox>
        <SelectBox label="Year" value={year} onChange={(e) => set('year', e.target.value)} className="lg:w-36">
          <option value={ALL}>All years</option>
          {years.map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </SelectBox>
        <SelectBox label="Sort" value={sortValue(sort)} onChange={(e) => set('sort', e.target.value)} className="col-span-2 lg:w-64">
          {SORT_CHOICES.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </SelectBox>
        <span className="col-span-2 pb-1 text-xs text-muted lg:pb-3.5">
          <SectionCount>{rows.length === all.length ? countOf(all.length, 'purchase') : `${rows.length} of ${countOf(all.length, 'purchase')}`}</SectionCount>
        </span>
      </div>

      <Card as="section" aria-label="All purchases" className="@container flex flex-col">
        {rows.length === 0 ? (
          <p className="m-0 text-[15px] text-muted">No purchases match. Try another wallet or year.</p>
        ) : (
          <div className={TABLE}>
            <div className={cx(ROW, 'border-b border-line pb-2')}>
              <SortHead label="Date" k="date" sort={sort} onSort={onSort} className="col-start-1 justify-self-start" />
              <SortHead label="Bitcoin" k="btc" sort={sort} onSort={onSort} className={cx(C.btc, 'justify-self-end')} />
              <span className={cx(C.perBtc, WIDE_ONLY, 'justify-self-end')}>
                <SortHead label="Cost per BTC" k="perBtc" sort={sort} onSort={onSort} />
              </span>
              <SortHead label="Paid" k="paid" sort={sort} onSort={onSort} className={cx(C.paid, 'justify-self-end')} />
              <SortHead label="Now" k="now" sort={sort} onSort={onSort} className={cx(C.now, 'justify-self-end')} />
              <span className="col-start-6 hidden justify-self-end @min-[56rem]:inline">
                <SortHead label="Gain or loss" k="gain" sort={sort} onSort={onSort} />
              </span>
              <span className="col-start-7 hidden justify-self-end @min-[56rem]:inline">
                <SortHead label="%" k="pct" sort={sort} onSort={onSort} />
              </span>
              <span className="col-start-8 hidden text-xs font-semibold uppercase tracking-[0.06em] text-muted @min-[56rem]:inline">Wallet</span>
            </div>
            <ul aria-label="Purchases" className={cx(ROW, 'm-0 list-none p-0')}>
              {rows.map((r) => {
                const w = walletsById.get(r.wallet);
                return <PurchaseRowView key={r.run.item.id} row={r} walletName={w?.name ?? 'Unknown wallet'} frozen={w?.frozen ?? false} priceCents={priceCents} onOpen={() => setOpenId(r.run.item.id)} />;
              })}
            </ul>
            {/* Each purchase valued on its own, then summed, so the rows add up to this exactly. */}
            <div role="group" aria-label="Total" className={cx(ROW, 'gap-y-0.5 border-t border-line pt-3 @min-[56rem]:items-center')}>
              <span className={cx(C.date, MAIN, 'font-semibold')}>
                Total
                {/* "bought" and the count only when wide: on a phone they would widen the date column past the card. */}
                <span className={WIDE_ONLY}> bought</span>
                <span className={cx(SUB, WIDE_ONLY, 'font-normal text-muted')}>
                  {'\u00a0·\u00a0'}
                  {countOf(rows.length, 'purchase')}
                </span>
              </span>
              <span className={cx(C.btc, MAIN, 'font-semibold')}>
                <Amount sats={total.sats} interactive={false} alwaysBtc />
                <span className="sr-only"> BTC</span>
              </span>
              <span className={cx(C.perBtc, SUB, 'whitespace-nowrap text-muted @min-[56rem]:text-soft')}>
                <span className="sr-only">, average cost per BTC </span>
                <span aria-hidden="true">avg </span>
                {avg === null ? '—' : <PlainMoney cents={avg} precision="dollars" />}
              </span>
              <span className={cx(C.paid, MAIN, 'font-semibold')}>
                <span className="sr-only">, paid </span>
                <PlainMoney cents={total.costCents} />
              </span>
              <span className={cx(C.now, MAIN, 'font-semibold')}>
                <span className="sr-only">, now </span>
                {total.valueCents === null ? '—' : <PlainMoney cents={total.valueCents} />}
              </span>
              <Gain worth={total} className={cx(C.gain, SUB, 'font-semibold @min-[56rem]:text-sm')} />
              <Percent worth={total} className={cx(C.pct, SUB)} />
            </div>
          </div>
        )}
        {rows.length > 0 && unfiltered && heldSats !== total.sats ? (
          <p className="m-0 mt-3 text-xs leading-snug text-muted">
            You hold <Amount sats={heldSats} showUnit alwaysBtc interactive={false} />: these purchases, plus Bitcoin you received, minus Bitcoin sold, spent, given or paid in fees{state.wallets.some((w) => w.frozen) ? ', and coins in frozen wallets' : ''}.
          </p>
        ) : null}
      </Card>
      {open && <EntrySheet run={open.run} state={state} today={today} onClose={() => setOpenId(null)} />}
    </div>
  );
}
