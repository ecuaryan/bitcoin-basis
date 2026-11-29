import { averageCostPerBtc, type Lot, type Tier, type Worth } from '@bitcoin-basis/engine';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { dayChangeTenthsPercent } from '../data/price.ts';
import { cx } from '../lib/cx.ts';
import { countOf, formatMoney, shortDate } from '../lib/format.ts';
import { type HoldingsView, type StackRetirementPurchase, type StackYear, type WalletCard } from '../lib/holdings-view.ts';
import { describeOrigin, TIER_HELP, TIER_LABEL } from '../lib/origin.ts';
import { useLedger } from '../data/ledger-provider.tsx';
import { Amount, Money } from '../ui/Amount.tsx';
import { Card } from '../ui/Card.tsx';
import { Sheet } from '../ui/Sheet.tsx';
import { useHelp, useLotHelp } from '../ui/Help.tsx';
import { ChevronRightIcon } from '../ui/icons.tsx';
import { usePrice } from '../data/price-provider.tsx';
import { PriceUnavailableLine } from '../ui/PriceProblem.tsx';
import { PriceAge, PriceRefreshButton } from '../ui/PriceFreshness.tsx';
import { sumWorth, worthNow } from '../lib/worth-now.ts';
import { ChangeIcon, ChangeStack, PANEL, WorthPair, WorthSummary, shownOf, wholeShown, type ShownWorth } from '../ui/WorthLine.tsx';
import { loanTagFor } from '../lib/loans-view.ts';
import { LoanBadge } from './loans/loan-parts.tsx';

export const TIER_BG: Record<Tier, string> = {
  documented: 'bg-accent',
  reconstructed: 'bg-cream',
  estimated: 'bg-tier-estimated',
  unknown: 'bg-tier-unknown',
};
const TIER_ORDER: Tier[] = ['documented', 'reconstructed', 'estimated', 'unknown'];

// ---- Hero ------------------------------------------------------------------------------

/** The 24-hour change: an arrow and color by its sign; one that rounds to 0.0% is plain (`0.0% in 24h`). */
export function DayChange({ tenths, className }: { tenths: number; className?: string | undefined }) {
  const text = `${(Math.abs(tenths) / 10).toFixed(1)}% in 24h`;
  if (tenths === 0) return <span className={cx('text-muted', className)}>{text}</span>;
  return (
    <span className={cx('inline-flex items-center gap-[0.35em]', tenths > 0 ? 'text-gain' : 'text-loss', className)}>
      <ChangeIcon down={tenths < 0} />
      <span>
        <span className="sr-only">{tenths > 0 ? 'Up ' : 'Down '}</span>
        {text}
      </span>
    </span>
  );
}

/**
 * The price of one Bitcoin in the hero's panel: the price, when it is from if not current, and the change over the
 * past 24 hours beside a small refresh button. `—` with no price (the panel then says why, below it); a typed-in price
 * says it is yours. A failed refresh keeps the price it had.
 */
export function PriceNow() {
  const { quote, status } = usePrice();
  if (quote === null) return <span className={status === 'error' ? undefined : 'text-[13px] font-normal text-muted'}>{status === 'error' ? '—' : 'Getting the price…'}</span>;
  if (quote.source === 'manual') {
    return (
      <>
        {formatMoney(quote.usdCents, { precision: 'dollars' })}
        <span className="text-xs font-medium text-amber">Your price</span>
      </>
    );
  }
  const tenths = dayChangeTenthsPercent(quote);
  return (
    <>
      {/* The market price, public: shown even with amounts hidden, as before. */}
      {formatMoney(quote.usdCents, { precision: 'dollars' })}
      <PriceAge quote={quote} alone className="text-xs font-medium" />
      {/* The change and the button stay together, so the button never sits alone on a line. */}
      <span className="inline-flex items-center gap-x-2.5 whitespace-nowrap text-xs font-medium">
        {tenths === null ? null : <DayChange tenths={tenths} />}
        <PriceRefreshButton />
      </span>
    </>
  );
}

// ---- Stack -----------------------------------------------------------------------------

/** Retirement's own colour, wherever retirement Bitcoin is colour-coded (never cream: that is the Reconstructed tier). */
export const RETIRE_BG = 'bg-retire';

/** Largest year fills this share of the bar track (matches the design). */
const MAX_BAR_PERCENT = 83;

/** A year's segments in bar order: the taxable tiers, then retirement. Shares of the year's BTC. */
function segments(row: StackYear): { key: string; bg: string; sats: number }[] {
  return [...TIER_ORDER.map((t) => ({ key: t, bg: TIER_BG[t], sats: row.byTier[t] })), { key: 'retirement', bg: RETIRE_BG, sats: row.retirementSats }].filter((s) => s.sats > 0);
}

export function StackRows({ stack, onPick }: { stack: StackYear[]; onPick(year: number): void }) {
  const max = Math.max(1, ...stack.map((r) => r.sats));
  return (
    <ul className="-my-1 grid list-none grid-cols-[3.75rem_minmax(0,1fr)_auto] gap-x-3 gap-y-1 p-0">
      {stack.map((row) => (
        <li key={row.year} className="col-span-full grid grid-cols-subgrid">
          <button
            type="button"
            onClick={() => onPick(row.year)}
            className="press-soft col-span-full grid grid-cols-subgrid items-center rounded-lg bg-transparent px-0 py-1 text-left text-text hover:bg-surface-2/60 active:bg-surface-2/60"
          >
            <span className="flex flex-col gap-px">
              <span className="text-[13px] font-semibold">{row.year}</span>
              <span className="text-[11px] text-muted">
                <ShortBtc sats={row.sats} />
              </span>
            </span>
            <span className="flex h-3.5 overflow-hidden rounded-[7px] bg-surface-2" aria-hidden="true">
              <span className="flex h-full origin-left animate-grow" style={{ width: `${(row.sats / max) * MAX_BAR_PERCENT}%` }}>
                {segments(row).map((s) => (
                  <span key={s.key} className={cx('h-full', s.bg)} style={{ width: `${(s.sats / row.sats) * 100}%` }} />
                ))}
              </span>
            </span>
            <YearFigures row={row} />
            <span className="sr-only">Show the {row.year} lots and where each came from.</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** A year's paid → worth now over its change: `$27,900 → $86,400` over `▲ $58,500 · 210%`. Plain text, inside the year's button. */
function YearFigures({ row, wide = false }: { row: StackYear; wide?: boolean }) {
  // Whole dollars that add up to the hero across the years (`row.shown`); the change is their difference.
  const shown = wholeShown({ costCents: row.shown.costCents, valueCents: row.shown.valueCents, gainCents: row.shown.gainCents, percent: row.worth.percent });
  return <WorthPair shown={shown} precision="dollars" align={wide ? 'center' : 'end'} className={wide ? 'w-full border-t border-line pt-2 text-[13px]' : 'text-xs'} changeClassName={wide ? 'text-xs' : 'text-[11px]'} />;
}

function ShortBtc({ sats }: { sats: number }) {
  return <Amount sats={sats} interactive={false} short />;
}

export function StackColumns({ stack, onPick }: { stack: StackYear[]; onPick(year: number): void }) {
  const max = Math.max(1, ...stack.map((r) => r.sats));
  const BAR = 120; // px for the tallest year
  return (
    <ul className="m-0 grid h-56 list-none items-end gap-3.5 p-0" style={{ gridTemplateColumns: `repeat(${Math.max(1, stack.length)}, minmax(0, 1fr))` }}>
      {stack.map((row) => (
        <li key={row.year} className="h-full">
          <button
            type="button"
            onClick={() => onPick(row.year)}
            className="press-soft flex h-full w-full flex-col items-center justify-end gap-2 rounded-xl bg-transparent p-0 text-text hover:bg-surface-2/50"
          >
            <span className="text-xs font-semibold">
              <ShortBtc sats={row.sats} />
            </span>
            <span className="flex w-[70%] flex-col overflow-hidden rounded-t-[10px] rounded-b-[4px]" style={{ height: (row.sats / max) * BAR }} aria-hidden="true">
              {/* Top to bottom: retirement, then the tiers with Documented at the base. */}
              {segments(row)
                .reverse()
                .map((s) => (
                  <span key={s.key} className={cx('w-full', s.bg)} style={{ height: `${(s.sats / row.sats) * 100}%` }} />
                ))}
            </span>
            <span className="text-xs text-muted">{row.year}</span>
            <YearFigures row={row} wide />
            <span className="sr-only">Show the {row.year} lots and where each came from.</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** What the colors mean: the documentation tiers given, then Retirement when `retirement`. */
export function TierLegend({ tiers, retirement = false, className }: { tiers: Tier[]; retirement?: boolean; className?: string }) {
  return (
    <div className={cx('flex flex-wrap gap-x-3.5 gap-y-1 text-[11px] text-muted lg:text-xs lg:gap-x-4', className)}>
      {tiers.map((t) => (
        <span key={t} className="flex items-center gap-1.5">
          <span className={cx('size-2.5 rounded-[3px]', TIER_BG[t])} aria-hidden="true" />
          {TIER_LABEL[t]}
        </span>
      ))}
      {retirement ? (
        <span className="flex items-center gap-1.5">
          <span className={cx('size-2.5 rounded-[3px]', RETIRE_BG)} aria-hidden="true" />
          Retirement
        </span>
      ) : null}
    </div>
  );
}

/** What the four colors mean, for a "?" next to a legend. */
export const TIER_COLORS_HELP = 'The colour says how sure the cost is. Documented: a receipt or export backs it up. Reconstructed: rebuilt from statements. Estimated: a best guess. Unknown: no cost yet.';

/** The stack's "?" when retirement is in it. */
export const STACK_COLORS_HELP = `${TIER_COLORS_HELP} Retirement (blue): bought in a retirement account, kept apart from tax.`;

/** Tiers that actually have coins, documented first. */
export function tiersPresent(mix: Record<Tier, number>): Tier[] {
  const present = TIER_ORDER.filter((t) => mix[t] > 0);
  return present.length > 0 ? present : ['documented', 'reconstructed'];
}

/** `Fidelity IRA`, `Fidelity IRA and Old 401k`, `A, B and C`. */
function namesList(names: readonly string[]): string {
  return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1] as string}`;
}

/**
 * "Your stack, by year bought": all your Bitcoin (taxable lots and retirement purchases) by the year it was bought.
 * Phone: a row per year; desktop: a column per year. The documented share under it is the taxable lots' only.
 */
export function StackCard({ view, wide, onPick }: { view: HoldingsView; wide: boolean; onPick(year: number): void }) {
  const retirement = view.stack.some((r) => r.retirementSats > 0);
  const help = useHelp('What do the colors mean?', retirement ? STACK_COLORS_HELP : TIER_COLORS_HELP);
  const legend = (
    <div className={cx('flex items-center gap-1', !wide && 'mt-0.5')}>
      <TierLegend tiers={tiersPresent(view.mix)} retirement={retirement} />
      {help.button}
    </div>
  );
  const undated = view.stackUndated;
  return (
    <Card as="section" aria-label="Your coins by year bought" className={cx('flex flex-col', wide ? 'gap-3.5' : 'gap-2.5')}>
      {wide ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="m-0 text-[15px] font-semibold">Your stack, by year bought</h2>
          {legend}
        </div>
      ) : (
        <h2 className="m-0 text-[15px] font-semibold">Your stack, by year bought</h2>
      )}
      {wide ? <StackColumns stack={view.stack} onPick={onPick} /> : <StackRows stack={view.stack} onPick={onPick} />}
      {wide ? null : legend}
      {help.panel}
      {undated ? (
        <p className="m-0 flex items-baseline gap-1.5 text-xs text-muted">
          <span className={cx('size-2.5 flex-none self-center rounded-[3px]', RETIRE_BG)} aria-hidden="true" />
          <span>
            Not in a year: <Amount sats={undated.sats} short showUnit alwaysBtc interactive={false} className="text-soft" /> in retirement, because no purchases are logged for {namesList(undated.wallets)}.
          </span>
        </p>
      ) : null}
      <span className="text-xs text-muted">
        {view.all === null ? '' : 'Taxable: '}
        {view.tierShares.documented} documented. Pick a year to see each lot and where it came from.
      </span>
    </Card>
  );
}

// ---- Coins of one year, with their origin ----------------------------------------------

function CoinRow({ lot, priceCents }: { lot: Lot; priceCents: number | null }) {
  const { entries, state } = useLedger();
  const [open, setOpen] = useState(false);
  const origin = entries.find((e) => e.id === lot.originEntryId);
  const wallets = new Map(state.wallets.map((w) => [w.id, w]));
  const wallet = wallets.get(lot.wallet);
  // Null (shown as —) when nothing is held or the figure is too large to represent, never a crash.
  const perBtc = averageCostPerBtc(lot.costCents, lot.sats);
  const loan = loanTagFor(state, lot.id);
  return (
    <li className="border-b border-line last:border-b-0">
      <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="flex min-h-14 w-full items-center gap-3 bg-transparent py-3 text-left text-text">
        <span className={cx('my-0.5 w-1 flex-none self-stretch rounded-full', TIER_BG[lot.tier])} aria-hidden="true" />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex items-center gap-1.5 text-sm font-semibold">
            <Amount sats={lot.sats} interactive={false} />
            {loan ? <LoanBadge tag={loan.tag} /> : null}
          </span>
          <span className="text-xs text-muted">{shortDate(lot.acquiredDate)}</span>
          <span className="truncate text-xs text-muted">{wallet?.name ?? 'Unknown wallet'}</span>
        </span>
        <WorthPair shown={shownOf(worthNow(lot.sats, lot.costCents, priceCents))} className="flex-none text-[13px]" changeClassName="text-xs" />
        <ChevronRightIcon size={16} className={cx('flex-none text-muted transition-transform duration-150', open && 'rotate-90')} />
      </button>
      {open && (
        <dl className="mb-3 ml-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-xl bg-bg px-3 py-2.5 text-xs">
          <dt className="text-muted">Came from</dt>
          <dd>{describeOrigin(lot, origin, wallets)}</dd>
          <dt className="text-muted">Cost</dt>
          <dd>
            <Money cents={lot.costCents} />
            {perBtc !== null && (
              <span className="text-muted">
                {' '}
                · <Money cents={perBtc} /> per BTC
              </span>
            )}
          </dd>
          <dt className="text-muted">Receipt</dt>
          <dd>{lot.proof || 'None yet'}</dd>
          <dt className="text-muted">How sure</dt>
          <dd>
            {TIER_LABEL[lot.tier]}. {TIER_HELP[lot.tier]}
          </dd>
        </dl>
      )}
    </li>
  );
}

/** A retirement purchase in a year's lots: its own colour and "Retirement" where a lot shows its tier (no tax tier). */
function RetirementPurchaseRow({ purchase: p }: { purchase: StackRetirementPurchase }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="border-b border-line last:border-b-0">
      <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="flex min-h-14 w-full items-center gap-3 bg-transparent py-3 text-left text-text">
        <span className={cx('my-0.5 w-1 flex-none self-stretch rounded-full', RETIRE_BG)} aria-hidden="true" />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-sm font-semibold">
            <Amount sats={p.sats} interactive={false} />
          </span>
          <span className="text-xs text-muted">{shortDate(p.date)}</span>
          <span className="truncate text-xs text-muted">{p.walletName}</span>
        </span>
        <WorthPair shown={shownOf(p)} className="flex-none text-[13px]" changeClassName="text-xs" />
        <ChevronRightIcon size={16} className={cx('flex-none text-muted transition-transform duration-150', open && 'rotate-90')} />
      </button>
      {open && (
        <dl className="mb-3 ml-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-xl bg-bg px-3 py-2.5 text-xs">
          <dt className="text-muted">Came from</dt>
          <dd>Retirement purchase in {p.walletName}. Kept apart from tax.</dd>
          <dt className="text-muted">Cost</dt>
          <dd>
            <Money cents={p.costCents} />
            {p.averageCostCentsPerBtc !== null && (
              <span className="text-muted">
                {' '}
                · <Money cents={p.averageCostCentsPerBtc} /> per BTC
              </span>
            )}
          </dd>
          <dt className="text-muted">Receipt</dt>
          <dd>{p.proof || 'None yet'}</dd>
        </dl>
      )}
    </li>
  );
}

export function YearSheet({ row, onClose }: { row: StackYear | null; onClose(): void }) {
  const { quote } = usePrice();
  const priceCents = quote?.usdCents ?? null;
  const lotHelp = useLotHelp();
  return (
    <Sheet open={row !== null} onClose={onClose} title={row ? `${row.year} lots` : ''}>
      {row && (
        <>
          <p className="mb-2 flex items-baseline gap-1 text-sm text-muted">
            <span>
              {countOf(row.pieces.length, 'lot')}, newest first. Tap one to see where it came from.
            </span>
            {lotHelp.button}
          </p>
          {lotHelp.panel ? <div className="mb-2">{lotHelp.panel}</div> : null}
          <TierLegend tiers={row.lots.length > 0 ? tiersPresent(row.byTier) : []} retirement={row.retirementSats > 0} className="mb-2" />
          <YearTotal row={row} priceCents={priceCents} />
          <ul className="m-0 list-none p-0">
            {row.pieces.map((piece) =>
              piece.kind === 'lot' ? <CoinRow key={piece.lot.id} lot={piece.lot} priceCents={priceCents} /> : <RetirementPurchaseRow key={piece.purchase.id} purchase={piece.purchase} />,
            )}
          </ul>
        </>
      )}
    </Sheet>
  );
}

/** What everything bought that year cost and is worth now, taxable and retirement, each piece valued on its own. */
function YearTotal({ row, priceCents }: { row: StackYear; priceCents: number | null }) {
  return <WorthSummary shown={shownOf(sumWorth([...row.lots, ...row.retirement], priceCents))} label={`${row.year} total`} className="mb-2" />;
}

// ---- Wallets ---------------------------------------------------------------------------

/** A frozen wallet (a platform that stopped withdrawals) is listed with the others but never counted. */
const FROZEN_LABEL = 'Frozen, not counted';

export function WalletLinkCard({ w }: { w: WalletCard }) {
  return (
    <Link to={`/wallet/${w.id}`} className="press-soft flex min-h-11 items-center justify-between gap-3 rounded-2xl border border-line bg-surface py-3 pl-3.5 pr-2.5 text-text no-underline hover:bg-surface-2 hover:text-text active:bg-surface-2">
      <span className="flex flex-col gap-0.5">
        <span className="text-sm font-semibold">{w.name}</span>
        <span className={cx('text-xs normal-nums', w.needsAttention && !w.frozen ? 'text-amber' : 'text-muted')}>
          {w.typeLabel} · {w.frozen ? FROZEN_LABEL : w.needsAttention ? 'Needs a check' : w.confirmedLabel}
        </span>
      </span>
      <span className={cx('flex items-center gap-1.5 text-sm font-semibold', w.frozen && 'text-muted')}>
        <Amount sats={w.sats} interactive={false} />
        <ChevronRightIcon size={16} className="flex-none text-muted" />
      </span>
    </Link>
  );
}

// ---- Extra cards (below the design's first screen) -------------------------------------

/** Targets for the split rows under the hero. */
const RETIREMENT_ID = 'retirement';
export const TAXABLE_ID = 'taxable';

export function DocumentationCard({ view }: { view: HoldingsView }) {
  const total = Math.max(1, view.totalSats);
  const tiers = TIER_ORDER.filter((t) => view.mix[t] > 0);
  const share = view.tierShares;
  return (
    <Card as="section" aria-label={view.all === null ? 'How well your coins are documented' : 'How well your taxable coins are documented'} className="flex flex-col gap-3">
      <div className="flex flex-col gap-0.5">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="m-0 text-[15px] font-semibold">How well it is documented</h2>
          <span className="text-xs text-muted">{share.documented}</span>
        </div>
      </div>
      <div className="flex h-3.5 overflow-hidden rounded-[7px] bg-surface-2" role="img" aria-label={tiers.map((t) => `${TIER_LABEL[t]} ${share[t].replace('%', ' percent')}`).join(', ')}>
        {tiers.map((t) => (
          <span key={t} className={cx('h-full', TIER_BG[t])} style={{ width: `${(view.mix[t] * 100) / total}%` }} />
        ))}
      </div>
      <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-xs">
        {tiers.map((t) => (
          <li key={t} className="flex items-center justify-between gap-3">
            <span className="flex items-center gap-1.5 text-muted">
              <span className={cx('size-2.5 rounded-[3px]', TIER_BG[t])} aria-hidden="true" />
              {TIER_LABEL[t]}
            </span>
            <span>
              <Amount sats={view.mix[t]} interactive={false} /> · {share[t]}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** One retirement account: name, BTC and any note on the left; paid → now over the change on the right. */
function RetirementRow({ id, name, sats, figures, children }: { id: string; name: string; sats: number; figures: ReactNode; children?: ReactNode }) {
  return (
    <li className="border-b border-line last:border-b-0">
      <Link to={`/wallet/${id}`} className="flex items-center gap-3 py-3 text-text no-underline hover:text-text">
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-sm font-semibold [overflow-wrap:anywhere]">{name}</span>
          <span className="text-xs text-muted">
            <Amount sats={sats} interactive={false} short showUnit alwaysBtc />
          </span>
          {children}
        </span>
        {figures}
        <ChevronRightIcon size={16} className="flex-none text-muted" />
      </Link>
    </li>
  );
}

/**
 * Your retirement accounts (an IRA, a Roth): part of all your Bitcoin, never of the taxable figures, so the card sits
 * with the whole picture, above the Taxable label. Each shows its worth and, with purchases logged, cost and gain.
 */
export function RetirementCard({ view }: { view: HoldingsView }) {
  if (view.retirement.length === 0) return null;
  return (
    <Card as="section" id={RETIREMENT_ID} tabIndex={-1} aria-label="Retirement accounts" className="flex scroll-mt-6 flex-col gap-2 outline-none focus-visible:ring-2 focus-visible:ring-accent">
      <div className="flex flex-col gap-0.5">
        <h2 className="m-0 flex items-center gap-2 text-[15px] font-semibold">
          <span className={cx('size-2.5 flex-none rounded-[3px]', RETIRE_BG)} aria-hidden="true" />
          Retirement
        </h2>
        <p className="m-0 text-xs text-muted">{view.all === null ? 'Kept apart from tax.' : 'Kept apart from tax. Counted in all your Bitcoin at the top.'}</p>
      </div>
      <ul className="m-0 flex list-none flex-col p-0">
        {view.retirement.map((r) => (
          <RetirementRow
            key={r.id}
            id={r.id}
            name={r.name}
            sats={r.sats}
            figures={<WorthPair shown={r.costKnown ? wholeShown(r.shown) : { paidCents: null, valueCents: r.shown.valueCents, gainCents: null, percent: null }} precision="dollars" className="flex-none text-[13px]" changeClassName="text-xs" />}
          >
            {r.noteDiffers ? <span className="text-xs text-amber">Balance note differs</span> : null}
          </RetirementRow>
        ))}
      </ul>
    </Card>
  );
}

// ---- All your Bitcoin: the hero total and its taxable / retirement split -------------------

/** Move to a section on this screen and put focus there (for screen readers and keyboards), without a second scroll. */
function jumpTo(id: string) {
  const el = document.getElementById(id);
  el?.scrollIntoView({ block: 'start' });
  el?.focus({ preventScroll: true });
}

/**
 * What the hero shows. With retirement coins it is all your Bitcoin (taxable plus retirement, from the engine's
 * `allBitcoin`); without, exactly the taxable figures, as before.
 */
export function heroFigures(view: HoldingsView): { all: boolean; label: string; region: string; worthCents: number | null; sats: number } {
  if (view.all === null) return { all: false, label: 'Your Bitcoin is worth', region: 'What your Bitcoin is worth', worthCents: view.worthCents, sats: view.totalSats };
  return { all: true, label: 'All your Bitcoin is worth', region: 'What all your Bitcoin is worth', worthCents: view.all.total.valueCents, sats: view.all.total.sats };
}

/**
 * Paid and the change under the hero's big number (which already says what it is worth), in whole dollars that add up
 * to it: all your Bitcoin with retirement coins, else the taxable total. Nothing with no price, or while some retirement
 * cost is not logged (the change then covers only part of the coins).
 */
export function heroShown(view: HoldingsView): ShownWorth | null {
  const total = view.all?.total;
  const t = view.walletsTotal;
  if (total !== undefined && total.unknownCostSats > 0) return null;
  const shown = total !== undefined ? wholeShown(total) : wholeShown({ costCents: t.shownCostCents, valueCents: t.shownValueCents, gainCents: t.shownGainCents, percent: t.worth.percent });
  return shown.gainCents === null ? null : shown;
}

/**
 * What one Bitcoin cost on average: all your Bitcoin (the taxable average without retirement coins). Null while some
 * cost is not logged (`unknown`) or with no coins.
 */
export function heroAverage(view: HoldingsView): { cents: number | null; unknown: boolean } {
  const total = view.all?.total;
  if (total === undefined) return { cents: view.averageCostCentsPerBtc, unknown: view.averageCostCentsPerBtc === null && view.totalSats > 0 };
  if (total.unknownCostSats > 0) return { cents: null, unknown: true };
  return { cents: total.sats > 0 ? averageCostPerBtc(total.costCents, total.sats) : null, unknown: false };
}

/**
 * The panel under the hero's big number, no sentences to read: your Bitcoin on top (Paid · Change, in whole dollars
 * that add up to the big number), one Bitcoin below (Average cost · Price now, with its 24-hour move). With no price,
 * the top row waits and the plain message with Retry follows the panel.
 */
export function HeroSummary({ view, className }: { view: HoldingsView; className?: string }) {
  const { quote, status } = usePrice();
  const shown = heroShown(view);
  const average = heroAverage(view);
  const { dt, dd } = PANEL;
  // Four cells in one grid (a `dl` may hold only dt/dd groups). The right column has a divider; with two rows, a line
  // between them, and the lower divider starts below that line so the two never touch.
  const cell = 'flex min-w-0 flex-col gap-1 px-3.5';
  const divider = 'border-l border-line';
  const lower = shown === null ? '' : 'relative pt-3 before:absolute before:top-0 before:border-t before:border-line';
  const lowerDivider = shown === null ? divider : 'border-l border-transparent after:absolute after:top-3 after:bottom-0 after:-left-px after:border-l after:border-line';
  return (
    <div className={cx('flex flex-col gap-2', className)}>
      <dl aria-label="What you paid, how it has changed, and the price" className="m-0 grid grid-cols-[1fr_1.3fr] gap-y-3 rounded-[14px] bg-surface-2 py-3">
        {shown === null ? null : (
          <>
            <div className={cell}>
              <dt className={dt}>Paid</dt>
              <dd className={dd}>
                <Money cents={shown.paidCents ?? 0} precision="dollars" />
              </dd>
            </div>
            <div className={cx(cell, divider)}>
              <dt className={dt}>Change</dt>
              <dd className={cx(dd, 'flex flex-col gap-1')}>
                <ChangeStack gainCents={shown.gainCents} percent={shown.percent} precision="dollars" />
              </dd>
            </div>
          </>
        )}
        <div className={cx(cell, lower, 'before:left-3.5 before:right-0')}>
          <dt className={dt}>Average cost</dt>
          <dd className={dd}>
            {average.cents === null ? (
              <span className="text-[13px] font-normal text-muted">{average.unknown ? 'Some cost not logged' : '—'}</span>
            ) : (
              <>
                <Money cents={average.cents} precision="dollars" /> <span className="text-[11px] font-medium text-muted">per BTC</span>
              </>
            )}
          </dd>
        </div>
        <div className={cx(cell, lower, lowerDivider, 'before:-left-px before:right-3.5')}>
          <dt className={dt}>Price now</dt>
          <dd className={cx(dd, 'flex flex-col items-start gap-1')}>
            <PriceNow />
          </dd>
        </div>
      </dl>
      {quote === null && status === 'error' ? <PriceUnavailableLine className="text-[13px]" /> : null}
    </div>
  );
}

function SplitRowBody({ swatch, label, what, btc, worth, wide, costNote }: { swatch: string; label: string; what: string; btc: ReactNode; worth: Worth; wide: boolean; costNote?: string }) {
  return (
    <>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex items-center gap-2 text-sm font-semibold">
          <span className={cx('size-2.5 flex-none rounded-[3px]', swatch)} aria-hidden="true" />
          {label}
        </span>
        {wide ? (
          <span className="text-xs text-muted">
            {what} · {btc}
          </span>
        ) : (
          // Phone: two short lines, so neither breaks in an odd place.
          <span className="flex flex-col text-xs text-muted">
            <span>
              {what}
              <span className="sr-only"> · </span>
            </span>
            <span>{btc}</span>
          </span>
        )}
      </span>
      {/* Whole dollars that add up to the total at the top (`view.split`); the change is their difference. */}
      <WorthPair
        shown={worth.valueCents !== null && worth.gainCents === null ? { paidCents: null, valueCents: worth.valueCents, gainCents: null, percent: null } : wholeShown(worth)}
        precision="dollars"
        costNote={costNote}
        className="flex-none text-[13px]"
        changeClassName="text-xs"
      />
      <ChevronRightIcon size={16} className="-ml-1 flex-none text-muted" />
    </>
  );
}

const SPLIT_ROW = 'press-soft flex min-h-11 w-full items-center gap-3 rounded-xl bg-transparent px-2 py-2.5 text-left text-text no-underline hover:bg-surface-2 hover:text-text active:bg-surface-2';

/**
 * Right under the all-Bitcoin hero: how it splits into taxable and retirement, as a thin bar and two rows. Taxable
 * jumps to the taxable figures below; Retirement opens the one retirement wallet, or jumps to the Retirement card when
 * there are several. Only with retirement coins.
 */
export function SplitCard({ view, wide }: { view: HoldingsView; wide: boolean }) {
  const all = view.split;
  if (all === null) return null;
  const unknown = all.retirement.unknownCostSats > 0;
  const only = view.retirement.length === 1 ? view.retirement[0] : undefined;
  // Always BTC: the dollars are already at the right, and sats would wrap the line.
  const satsLine = (sats: number) => <Amount sats={sats} short showUnit alwaysBtc interactive={false} />;
  const retirement = (
    <SplitRowBody
      swatch={RETIRE_BG}
      label="Retirement"
      what="Kept apart from tax"
      btc={satsLine(all.retirement.sats)}
      worth={unknown ? { ...all.retirement, gainCents: null } : all.retirement}
      costNote="Some cost not logged"
      wide={wide}
    />
  );
  return (
    <Card as="section" aria-label="Taxable and retirement" className="flex flex-col gap-2 !px-2.5 !pt-3.5 !pb-2 lg:!px-3">
      {/* Shares by BTC. The rows below carry the figures, so the bar itself is decoration. */}
      <div className="mx-2 flex h-1.5 gap-0.5" aria-hidden="true">
        <span className="min-w-0.5 rounded-full bg-accent" style={{ flexGrow: all.taxable.sats, flexBasis: 0 }} />
        <span className={cx('min-w-0.5 rounded-full', RETIRE_BG)} style={{ flexGrow: all.retirement.sats, flexBasis: 0 }} />
      </div>
      <ul className={cx('m-0 list-none p-0', wide ? 'grid grid-cols-2 gap-2' : 'flex flex-col divide-y divide-line')}>
        <li className={cx(!wide && 'pb-0.5')}>
          <button type="button" onClick={() => jumpTo(TAXABLE_ID)} className={SPLIT_ROW}>
            <SplitRowBody swatch="bg-accent" label="Taxable" what="Counts for tax" btc={satsLine(all.taxable.sats)} worth={all.taxable} wide={wide} />
            <span className="sr-only">Go to the taxable figures.</span>
          </button>
        </li>
        <li className={cx(wide ? 'border-l border-line pl-2' : 'pt-0.5')}>
          {only ? (
            <Link to={`/wallet/${only.id}`} className={SPLIT_ROW}>
              {retirement}
              <span className="sr-only">Open {only.name}.</span>
            </Link>
          ) : (
            <button type="button" onClick={() => jumpTo(RETIREMENT_ID)} className={SPLIT_ROW}>
              {retirement}
              <span className="sr-only">Go to your retirement wallets.</span>
            </button>
          )}
        </li>
      </ul>
      {unknown ? <p className="m-0 px-2 pb-1 text-xs text-muted">Gain counts only coins with a logged cost. Log a retirement account&apos;s purchases to include it.</p> : null}
    </Card>
  );
}
