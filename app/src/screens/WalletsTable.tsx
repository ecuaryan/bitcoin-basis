import { cx } from '../lib/cx.ts';
import { countOf } from '../lib/format.ts';
import { type HoldingsView, type WalletCard } from '../lib/holdings-view.ts';
import { Amount } from '../ui/Amount.tsx';
import { Card } from '../ui/Card.tsx';
import { ChevronRightIcon } from '../ui/icons.tsx';
import { WorthPair, wholeShown, type ShownWorth } from '../ui/WorthLine.tsx';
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

/** Whole dollars that add up to the Wallets total (`w.shown`), the change their difference; cost alone before a price. */
export function walletShown(w: WalletCard): ShownWorth {
  return wholeShown({ costCents: w.shown?.costCents ?? w.costCents, valueCents: w.shown?.valueCents ?? null, gainCents: w.shown?.gainCents ?? null, percent: w.worth?.percent ?? null });
}

function WalletLine({ w }: { w: WalletCard }) {
  const s = status(w);
  return (
    <li className={cx(ROW, 'border-b border-line-soft last:border-b-0')}>
      <Link to={`/wallet/${w.id}`} className={cx(ROW, 'group -mx-2 rounded-xl px-2 py-3 text-text no-underline hover:bg-surface-2 hover:text-text active:bg-surface-2')}>
        <span className={C.left}>
          <span className={C.name}>{w.name}</span>
          <span className={C.sub}>
            <span className="sr-only">, </span>
            <Amount sats={w.sats} interactive={false} short alwaysBtc showUnit />
          </span>
          <span className={cx(C.statusNarrow, s.amber ? 'text-amber' : 'text-muted')}>
            <span className="sr-only">, </span>
            {s.text}
          </span>
        </span>
        {w.frozen ? <span className={cx(C.figures, 'text-right text-muted')}>Not counted</span> : <WorthPair shown={walletShown(w)} precision="dollars" className={C.figures} changeClassName="text-xs" />}
        <span className={cx(C.statusWide, s.amber ? 'text-amber' : 'text-muted')}>
          <span className="sr-only">, </span>
          {s.text}
        </span>
        <ChevronRightIcon size={16} className={cx(C.chevron, 'text-muted transition-transform group-hover:translate-x-0.5')} />
      </Link>
    </li>
  );
}

/** Holdings: every wallet in one aligned table, the counted ones with a total that matches the unrealized gain, then frozen ones. */
export function WalletsCard({ view }: { view: HoldingsView }) {
  const total = view.walletsTotal;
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
        {view.wallets.length > 1 ? (
          <div role="group" aria-label="All counted wallets" className={cx(ROW, 'border-t border-line py-3')}>
            <span className={C.left}>
              <span className={C.name}>Total</span>
              <span className={C.sub}>
                <span className="sr-only">, </span>
                <Amount sats={total.worth.sats} interactive={false} short alwaysBtc showUnit /> · {countOf(view.wallets.length, 'wallet')}
              </span>
            </span>
            <WorthPair
              shown={wholeShown({ costCents: total.shownCostCents, valueCents: total.shownValueCents, gainCents: total.shownGainCents, percent: total.worth.percent })}
              precision="dollars"
              className={cx(C.figures, 'font-semibold')}
              changeClassName="text-xs"
            />
          </div>
        ) : null}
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
