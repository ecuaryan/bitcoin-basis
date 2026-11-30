import { averageCostPerBtc, type Lot, type Tier } from '@bitcoin-basis/engine';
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
import { ChangeIcon, ChangeStack, PANEL, percentText, WorthPair, WorthSummary, shownOf, wholeShown, type ShownWorth } from '../ui/WorthLine.tsx';
import { usePrefs } from '../ui/prefs.tsx';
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
export function TierLegend({ tiers, shares, retirement = false, className }: { tiers: Tier[]; shares?: Record<Tier, string>; retirement?: boolean; className?: string }) {
  return (
    <div className={cx('flex flex-wrap gap-x-3.5 gap-y-1 text-[11px] text-muted lg:text-xs lg:gap-x-4', className)}>
      {tiers.map((t) => (
        <span key={t} className="flex items-center gap-1.5">
          <span className={cx('size-2.5 rounded-[3px]', TIER_BG[t])} aria-hidden="true" />
          {TIER_LABEL[t]}
          {shares === undefined ? null : <span className="text-soft">{shares[t]}</span>}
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
 * Phone: a row per year; desktop: a column per year. The legend gives each tier's share of the taxable coins.
 */
export function StackCard({ view, wide, onPick }: { view: HoldingsView; wide: boolean; onPick(year: number): void }) {
  const retirement = view.stack.some((r) => r.retirementSats > 0);
  const help = useHelp('What do the colors mean?', retirement ? STACK_COLORS_HELP : TIER_COLORS_HELP);
  const legend = (
    <div className={cx('flex items-center gap-1', !wide && 'mt-0.5')}>
      <TierLegend tiers={tiersPresent(view.mix)} shares={view.tierShares} retirement={retirement} />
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
      <span className="text-xs text-muted">{view.all === null ? '' : 'Shares are of taxable coins. '}Pick a year to see each lot and where it came from.</span>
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
 * The retirement half of "Taxable and retirement": what the accounts gained (over the ones with purchases logged),
 * Paid · Worth now in whole dollars that add up to the split, then each account (a link to its wallet).
 */
export function RetirementFigures({ view }: { view: HoldingsView }) {
  const { masked } = usePrefs();
  const all = view.split;
  if (all === null || view.retirement.length === 0) return null;
  const unknown = all.retirement.unknownCostSats > 0;
  const shown = unknown ? { paidCents: null, valueCents: all.retirement.valueCents, gainCents: null, percent: null } : wholeShown(all.retirement);
  const gain = shown.gainCents;
  const { dt, dd } = PANEL;
  const cell = 'flex min-w-0 flex-col gap-1 px-3.5';
  return (
    <section id={RETIREMENT_ID} tabIndex={-1} aria-label="Retirement accounts" className="flex scroll-mt-6 flex-col gap-3 outline-none focus-visible:ring-2 focus-visible:ring-accent">
      <h3 className="m-0 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm font-semibold">
        <span className={cx('size-2.5 flex-none rounded-[3px]', RETIRE_BG)} aria-hidden="true" />
        Retirement
        <span className="text-xs font-normal text-muted">
          <Amount sats={all.retirement.sats} short showUnit alwaysBtc interactive={false} /> · kept apart from tax
        </span>
      </h3>
      {gain === null ? null : (
        <div className="flex flex-col gap-1.5">
          <span className="text-xs text-muted">{gain < 0 ? 'Loss' : 'Gain'}</span>
          <span className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
            <span className={cx('inline-flex items-center gap-2 font-display text-[30px] font-semibold leading-none tracking-[-0.02em]', gain < 0 ? 'text-loss' : 'text-gain')}>
              {gain === 0 ? null : <ChangeIcon down={gain < 0} className="text-[0.7em]" />}
              <Money cents={Math.abs(gain)} precision="dollars" />
            </span>
            {shown.percent === null || gain === 0 ? null : <span className={cx('text-base font-medium', gain < 0 ? 'text-loss' : 'text-gain')}>{percentText(Math.abs(shown.percent), masked)}</span>}
          </span>
        </div>
      )}
      <dl aria-label="What the retirement accounts cost and are worth now" className="m-0 grid max-w-[26rem] grid-cols-2 rounded-[14px] bg-surface-2 py-3">
        <div className={cell}>
          <dt className={dt}>Paid</dt>
          <dd className={dd}>{shown.paidCents === null ? <span className="text-[13px] font-normal text-muted">Some cost not logged</span> : <Money cents={shown.paidCents} precision="dollars" />}</dd>
        </div>
        <div className={cx(cell, 'border-l border-line')}>
          <dt className={dt}>Worth now</dt>
          <dd className={dd}>{shown.valueCents === null ? '—' : <Money cents={shown.valueCents} precision="dollars" />}</dd>
        </div>
      </dl>
      <ul aria-label="Retirement accounts, each" className="m-0 flex list-none flex-col p-0">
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
      {unknown ? <p className="m-0 text-xs text-muted">Gain counts only coins with a logged cost. Log a retirement account&apos;s purchases to include it.</p> : null}
    </section>
  );
}

// ---- All your Bitcoin: the hero total and its taxable / retirement split -------------------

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
export function HeroSummary({ view, row = false, className }: { view: HoldingsView; row?: boolean; className?: string }) {
  const { quote, status } = usePrice();
  const shown = heroShown(view);
  const average = heroAverage(view);
  const { dt, dd } = PANEL;
  // Four cells in one grid (a `dl` may hold only dt/dd groups). The right column has a divider; with two rows, a line
  // between them, and the lower divider starts below that line so the two never touch.
  const cell = 'flex min-w-0 flex-col gap-1 px-3.5';
  const divider = 'border-l border-line';
  // In a row (desktop, beside the big number) the four sit side by side, each after the first with a divider.
  const lower = row || shown === null ? (row && shown !== null ? divider : '') : 'relative pt-3 before:absolute before:top-0 before:border-t before:border-line';
  const lowerDivider = row || shown === null ? divider : 'border-l border-transparent after:absolute after:top-3 after:bottom-0 after:-left-px after:border-l after:border-line';
  return (
    <div className={cx('flex flex-col gap-2', className)}>
      <dl aria-label="What you paid, how it has changed, and the price" className={cx('m-0 grid rounded-[14px] bg-surface-2 py-3', row ? (shown === null ? 'grid-cols-2' : 'grid-cols-[auto_auto_auto_auto] py-3.5 [&>div]:px-5') : 'grid-cols-[1fr_1.3fr] gap-y-3')}>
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
