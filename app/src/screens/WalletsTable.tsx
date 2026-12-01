import { cx } from '../lib/cx.ts';
import { type HoldingsView, type WalletCard } from '../lib/holdings-view.ts';
import { Amount } from '../ui/Amount.tsx';
import { Card } from '../ui/Card.tsx';
import { ChevronRightIcon } from '../ui/icons.tsx';
import { smallShown, WorthPair, wholeShown, type ShownWorth } from '../ui/WorthLine.tsx';
import { Link } from 'react-router';
import { AddWalletButton } from './wallet/AddWallet.tsx';

/**
 * One grid, each row a subgrid, so the figures line up. Narrow: Wallet (name over BTC over the balance check) · paid →
 * now over the change · a chevron. Wide: the balance check gets its own column.
 */
const TABLE = 'grid grid-cols-[minmax(0,1fr)_max-content_1rem] gap-x-3 tabular-nums @min-[38rem]:grid-cols-[minmax(0,1fr)_max-content_minmax(max-content,0.8fr)_1rem] @min-[38rem]:gap-x-6';
const ROW = 'col-span-full grid grid-cols-subgrid items-center';
const C = {
  left: 'col-start-1 flex min-w-0 flex-col gap-0.5',
  name: 'text-sm font-semibold [overflow-wrap:anywhere]',
  sub: 'text-xs text-muted',
  figures: 'col-start-2 text-[13px]',
  statusNarrow: 'text-xs @min-[38rem]:hidden',
  statusWide: 'col-start-3 hidden text-xs @min-[38rem]:block',
  chevron: 'col-start-3 @min-[38rem]:col-start-4',
};

/** A frozen wallet (a platform that stopped withdrawals) is listed but never counted. */
const FROZEN_LABEL = 'Frozen, not counted';

function status(w: WalletCard): { text: string; amber: boolean } {
  if (w.frozen) return { text: FROZEN_LABEL, amber: false };
  if (w.needsAttention) return { text: 'Needs a check', amber: true };
  return { text: w.confirmedLabel, amber: false };
}

/**
 * Whole dollars that add up to the taxable figures (`w.shown`), the change their difference; cost alone before a price.
 * A small wallet (paid and worth under $100) is exact, in cents, so a loss of a few cents is not shown as "even".
 */
export function walletShown(w: WalletCard): ShownWorth {
  const small = w.worth === null ? null : smallShown(w.worth);
  if (small !== null) return small;
  return wholeShown({ costCents: w.shown?.costCents ?? w.costCents, valueCents: w.shown?.valueCents ?? null, gainCents: w.shown?.gainCents ?? null, percent: w.worth?.percent ?? null });
}

/**
 * One wallet row, shared by Holdings and Records › Wallets: the name over its BTC and a note (Holdings: the balance
 * check; Records: what kind of wallet), then paid → now over the change (`figures`: a `ShownWorth`, `frozen` for "Not
 * counted", or null for nothing, as for an archived, empty wallet), then a chevron. Wide, the note gets its own column.
 */
export function WalletRow({ id, name, sats, figures, note: s }: { id: string; name: string; sats: number; figures: ShownWorth | 'frozen' | null; note: { text: string; amber: boolean } }) {
  return (
    <li className={cx(ROW, 'border-b border-line-soft last:border-b-0')}>
      <Link to={`/wallet/${id}`} className={cx(ROW, 'group -mx-2 rounded-xl px-2 py-3 text-text no-underline hover:bg-surface-2 hover:text-text active:bg-surface-2')}>
        <span className={C.left}>
          <span className={C.name}>{name}</span>
          <span className={C.sub}>
            <span className="sr-only">, </span>
            <Amount sats={sats} interactive={false} short alwaysBtc showUnit />
          </span>
          <span className={cx(C.statusNarrow, s.amber ? 'text-amber' : 'text-muted')}>
            <span className="sr-only">, </span>
            {s.text}
          </span>
        </span>
        {figures === 'frozen' ? <span className={cx(C.figures, 'text-right text-muted')}>Not counted</span> : figures === null ? <span className={C.figures} /> : <WorthPair shown={figures} precision="dollars" className={C.figures} changeClassName="text-xs" />}
        <span className={cx(C.statusWide, s.amber ? 'text-amber' : 'text-muted')}>
          <span className="sr-only">, </span>
          {s.text}
        </span>
        <ChevronRightIcon size={16} className={cx(C.chevron, 'text-muted transition-transform group-hover:translate-x-0.5')} />
      </Link>
    </li>
  );
}

/** The grid the rows line up in, and a list of rows inside it. */
export const WALLET_TABLE = TABLE;
export const WALLET_LIST = cx(ROW, 'm-0 list-none p-0');

function WalletLine({ w }: { w: WalletCard }) {
  return <WalletRow id={w.id} name={w.name} sats={w.sats} figures={w.frozen ? 'frozen' : walletShown(w)} note={status(w)} />;
}

/** Holdings: every wallet in one aligned table, the counted ones (they add up to the taxable figures above), then frozen ones. */
export function WalletsCard({ view }: { view: HoldingsView }) {
  return (
    <Card as="section" aria-label="Wallets" className="@container flex flex-col gap-1">
      <div className="flex items-center justify-between gap-3">
        <h2 className="m-0 text-[15px] font-semibold">Wallets</h2>
        <AddWalletButton compact />
      </div>
      <div className={TABLE}>
        <ul aria-label="Wallets, biggest first" className={cx(ROW, 'm-0 list-none border-t border-line p-0')}>
          {view.wallets.map((w) => (
            <WalletLine key={w.id} w={w} />
          ))}
        </ul>
        {view.frozen.length > 0 ? (
          <ul aria-label="Frozen wallets, not counted" className={cx(ROW, 'm-0 list-none border-t border-line p-0')}>
            {view.frozen.map((w) => (
              <WalletLine key={w.id} w={w} />
            ))}
          </ul>
        ) : null}
      </div>
    </Card>
  );
}
