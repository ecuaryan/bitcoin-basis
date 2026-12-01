import { localDate } from '@bitcoin-basis/engine';
import { Link } from 'react-router';
import { cx } from '../../lib/cx.ts';
import { walletKindLabel } from '../../lib/wallet-label.ts';
import { useState } from 'react';
import { useLedger } from '../../data/ledger-provider.tsx';
import { shortDate } from '../../lib/format.ts';
import { buttonClasses, Button } from '../../ui/Button.tsx';
import { Card } from '../../ui/Card.tsx';
import { UnlockYearSheet } from '../tax/Tax.tsx';
import { AddWalletButton } from '../wallet/AddWallet.tsx';
import { yearLockHistory } from '../tax/tax-logic.ts';
import { wholeShown, type ShownWorth } from '../../ui/WorthLine.tsx';
import { useHoldingsView } from '../use-holdings-view.ts';
import { WALLET_LIST, WALLET_TABLE, WalletRow, walletShown } from '../WalletsTable.tsx';

/** Years that were closed after filing (newest first), with their history. Unlocking needs a reason. */
export function ClosedYearsView() {
  const { state, entries } = useLedger();
  const [unlocking, setUnlocking] = useState<number | null>(null);
  const history = yearLockHistory(entries);
  return (
    <div className="flex flex-col gap-3">
      <h2 className="m-0 hidden font-display text-2xl font-semibold lg:block">Closed years</h2>
      <Card className="flex flex-col gap-2 !p-4">
        {state.closedYears.length === 0 ? (
          <p className="m-0 text-sm text-muted">No year is closed. Close a year in Tax season once it is filed, so its numbers cannot drift.</p>
        ) : (
          [...state.closedYears].sort((a, b) => b - a).map((y) => (
            <div key={y} className="flex min-h-12 items-center justify-between gap-3 border-b border-line-soft last:border-0">
              <span className="text-[15px] font-semibold">{y}</span>
              <Button onClick={() => setUnlocking(y)}>Unlock {y}…</Button>
            </div>
          ))
        )}
        <Link to="/tax" className={buttonClasses('secondary', 'mt-1 w-fit text-text no-underline')}>
          Open Tax season
        </Link>
      </Card>
      {history.length > 0 && (
        <Card as="section" aria-label="Closing history" className="flex flex-col gap-1 !p-4">
          <h2 className="m-0 mb-1 text-[15px] font-semibold">History</h2>
          {history.map((h) => (
            <div key={h.id} className="flex flex-col border-t border-line-soft py-2 text-sm">
              <span className="font-semibold">
                {h.kind === 'close-year' ? `Closed ${h.year}` : `Unlocked ${h.year}`}
                <span className="font-normal text-muted"> · {shortDate(localDate(h.at, h.tz))}</span>
              </span>
              {h.reason && <span className="text-xs text-muted">Why: {h.reason}</span>}
            </div>
          ))}
        </Card>
      )}
      {unlocking !== null && <UnlockYearSheet year={unlocking} onClose={() => setUnlocking(null)} />}
    </div>
  );
}

/**
 * Every wallet, in the rows Holdings uses: name over BTC and its kind (where Holdings has the balance check), paid →
 * now over the change in the same whole dollars as Holdings and the wallet's own page (retirement wallets too: what
 * was paid when their purchases are logged, else what they are worth). Frozen ones are not counted; an archived,
 * empty one has no figures.
 */
export function WalletsView() {
  const { state, holdings } = useLedger();
  const { view } = useHoldingsView();
  const sats = new Map([...holdings.wallets.map((w) => [w.wallet, w.sats] as const), ...holdings.retirement.map((r) => [r.wallet, r.sats] as const)]);
  const cards = new Map([...view.wallets, ...view.frozen].map((c) => [c.id, c] as const));
  const retirement = new Map(view.retirement.map((c) => [c.id, c] as const));
  const live = state.wallets.filter((w) => !w.frozen && !w.archived);
  const apart = state.wallets.filter((w) => w.frozen || w.archived);
  const row = (w: (typeof state.wallets)[number]) => {
    const card = cards.get(w.id);
    const r = retirement.get(w.id);
    const figures: ShownWorth | 'frozen' | null =
      card !== undefined ? (card.frozen ? 'frozen' : walletShown(card)) : r !== undefined ? (r.costKnown ? wholeShown(r.shown) : { paidCents: null, valueCents: r.shown.valueCents, gainCents: null, percent: null }) : null;
    return <WalletRow key={w.id} id={w.id} name={w.name} sats={sats.get(w.id) ?? 0} figures={figures} note={{ text: walletKindLabel(w), amber: false }} />;
  };
  return (
    <div className="flex flex-col gap-3">
      <h2 className="m-0 hidden font-display text-2xl font-semibold lg:block">Wallets</h2>
      {live.length + apart.length === 0 ? (
        <p className="m-0 text-sm text-muted">No wallets yet.</p>
      ) : (
        // One grid for both lists, so their columns line up.
        <Card as="section" aria-label="Wallets" className="@container">
          <div className={WALLET_TABLE}>
            {live.length > 0 ? (
              <ul aria-label="Wallets" className={WALLET_LIST}>
                {live.map(row)}
              </ul>
            ) : null}
            {apart.length > 0 ? (
              <>
                <h2 className={cx('col-span-full m-0 pb-1 text-xs font-semibold text-muted', live.length > 0 && 'mt-3 border-t border-line pt-4')}>Frozen and archived</h2>
                <ul aria-label="Frozen and archived wallets" className={WALLET_LIST}>
                  {apart.map(row)}
                </ul>
              </>
            ) : null}
          </div>
        </Card>
      )}
      <AddWalletButton className="self-start" />
    </div>
  );
}
