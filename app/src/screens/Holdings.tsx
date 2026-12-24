import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useLedger } from '../data/ledger-provider.tsx';
import { createLocalPriceCache, createLocalSeriesCache, floorToHour, loadChartHistory, seriesPoints, seriesTimes, type ChartHistory, type PricePoint } from '../data/price-history.ts';
import { usePrice } from '../data/price-provider.tsx';
import { demoPriceSeries } from '../demo/demo-data.ts';
import { cx } from '../lib/cx.ts';
import { averageLines, type AverageBasis, type HoldingsView } from '../lib/holdings-view.ts';
import { useHoldingsView } from './use-holdings-view.ts';
import { InboxCard } from '../inbox/InboxCard.tsx';
import { BalanceNudge } from './BalanceNudge.tsx';
import { BitcoinPriceCard } from './BitcoinPrice.tsx';
import { LoanNudge, LoansSection } from './loans/loan-parts.tsx';
import { RecentlyAdded } from './RecentlyAdded.tsx';
import { WalletsCard } from './WalletsTable.tsx';
import { Percent } from './purchase-table.tsx';
import { ChangeIcon, PANEL, wholeShown } from '../ui/WorthLine.tsx';
import { LOSSES_HELP, LOSSES_TITLE } from '../lib/losses.ts';
import { useHelp } from '../ui/Help.tsx';
import { AddWalletButton, AddWalletSheet } from './wallet/AddWallet.tsx';
import { Amount, Money } from '../ui/Amount.tsx';
import { DesktopCenter, HideButton, LockButton, useIsWide, useLogSheet } from '../ui/AppShell.tsx';
import { Button, buttonClasses } from '../ui/Button.tsx';
import { PlusIcon } from '../ui/icons.tsx';
import { UploadIcon } from '../ui/more-icons.tsx';
import { Card } from '../ui/Card.tsx';
import { SyncIndicator } from '../ui/SyncIndicator.tsx';
import { PageHeader } from '../ui/PageHeader.tsx';
import { PriceChart } from '../ui/PriceChart.tsx';
import { Segmented } from '../ui/Segmented.tsx';
import { PeriodChangeLine } from './PeriodChange.tsx';
import { HeroSummary, heroFigures, RETIRE_BG, RetirementFigures, StackCard, TAXABLE_ID, WalletLinkCard, YearSheet } from './holdings-parts.tsx';
import { useTitle } from '../ui/use-title.ts';

const YEARS_BACK = 3;

const SERIES_DAYS = YEARS_BACK * 365;

/**
 * Price history for the chart: one point per day, from one request (kept an hour on this device), or the demo's
 * made-up days when it has no real price. If the server has no series, a few quarterly lookups (cached) instead.
 */
function usePriceSeries(): { points: PricePoint[]; loading: boolean; daily: boolean } {
  const { service, quote } = usePrice();
  const { isDemo, today } = useLedger();
  const [live, setLive] = useState<ChartHistory>({ points: [], daily: false });
  const [loaded, setLoaded] = useState(false);
  const madeUp = isDemo && quote?.source === 'fixed';
  // The demo's first price says which of the two it is.
  const waiting = isDemo && quote === null;
  const nowMs = madeUp ? Date.parse(`${today}T16:00:00Z`) : null;
  const demo = useMemo<ChartHistory | null>(() => (nowMs === null ? null : { points: seriesPoints(demoPriceSeries(nowMs, SERIES_DAYS)), daily: true }), [nowMs]);
  const past = demo ?? live;

  useEffect(() => {
    if (nowMs !== null || waiting) return;
    const ctl = new AbortController();
    // Whole hours only, so the cached times don't record when the app was opened.
    const end = floorToHour(Date.now());
    const fallbackTimes = seriesTimes(end, YEARS_BACK * 12, YEARS_BACK * 4 + 1).slice(0, -1).map(floorToHour);
    void loadChartHistory(service, { days: SERIES_DAYS, nowMs: end, fallbackTimes, seriesCache: createLocalSeriesCache(), pointCache: createLocalPriceCache(), signal: ctl.signal, pauseMs: 250 }).then((h) => {
      if (!ctl.signal.aborted) {
        setLive(h);
        setLoaded(true);
      }
    });
    return () => ctl.abort();
  }, [service, nowMs, waiting]);

  const points = useMemo(() => {
    // A price the person typed is not a market price: it never joins the chart.
    const last = past.points[past.points.length - 1];
    if (madeUp || quote === null || quote.source === 'manual' || (last !== undefined && quote.asOf <= last.ms)) return past.points;
    return [...past.points, { ms: quote.asOf, cents: quote.usdCents }];
  }, [past, quote, madeUp]);
  return { points, loading: demo === null && !loaded, daily: past.daily };
}

/** No price yet: a soft placeholder the size of the number while it loads, a dash if it could not be fetched. */
function WorthPlaceholder({ loading }: { loading: boolean }) {
  if (loading) return <span role="img" aria-label="Getting the price" className="inline-block h-[0.9em] w-[4.6em] animate-pulse rounded-xl bg-surface-2 align-[-0.05em]" />;
  return <span aria-label="No price right now">$—</span>;
}


const UNREALIZED_HELP = 'What you would gain or lose if you sold today (an unrealized gain or loss). No tax is due until you sell.';

/** The "?" beside the taxable "Gain or loss". */
function useUnrealizedHelp() {
  return useHelp('Is this gain taxed?', UNREALIZED_HELP);
}

/** The unused losses from earlier returns, with a "?" that says what they are. */

/** No wallet yet: one card, one button, and the sheet opens right here. */
function FirstRun() {
  // Setup sends people here with `?add=wallet` so the sheet is already open.
  const [params, setParams] = useSearchParams();
  const [open, setOpen] = useState(() => params.get('add') === 'wallet');
  useEffect(() => {
    if (params.get('add') === 'wallet') setParams({}, { replace: true });
  }, [params, setParams]);
  return (
    <DesktopCenter>
      <Card className="flex flex-col items-start gap-4">
        <p className="m-0 font-display text-2xl font-semibold tracking-tight">Know what your Bitcoin cost.</p>
        <p className="m-0 text-[15px] leading-relaxed text-muted">Start with the wallet or exchange you use most, or bring in a spreadsheet of your history.</p>
        <div className="flex w-full flex-col gap-2.5 sm:flex-row">
          <Button variant="primary" onClick={() => setOpen(true)}>
            <PlusIcon size={16} />
            Add a wallet
          </Button>
          <Link to="/records?v=io" className={buttonClasses('secondary', 'text-text no-underline hover:text-text')}>
            <UploadIcon size={16} />
            Import a spreadsheet or backup
          </Link>
        </div>
      </Card>
      <AddWalletSheet open={open} onClose={() => setOpen(false)} />
    </DesktopCenter>
  );
}

/** A wallet, but nothing logged in it yet: just the next step (no $0, no empty chart). */
function WalletReady({ view }: { view: HoldingsView }) {
  const log = useLogSheet();
  const first = view.wallets[0];
  // Only a retirement wallet so far: its purchases go in through the retirement form.
  const ira = first === undefined ? view.retirement[0] : undefined;
  const title = view.wallets.length === 1 && first ? `${first.name} is ready.` : view.wallets.length === 0 && view.retirement.length === 1 && ira ? `${ira.name} is ready.` : 'Your wallet is ready.';
  return (
    <DesktopCenter>
      <Card className="flex flex-col items-start gap-4">
        <p className="m-0 font-display text-2xl font-semibold tracking-tight">{title}</p>
        <p className="m-0 text-[15px] leading-relaxed text-muted">Log what you bought, or bring in your history.</p>
        <div className="flex w-full flex-col gap-2.5 sm:flex-row">
          <Button variant="primary" onClick={() => log.open(ira ? { kind: 'retirement-buy', wallet: ira.id } : { kind: 'buy', ...(first ? { wallet: first.id } : {}) })}>
            <PlusIcon size={16} />
            Log a purchase
          </Button>
          <Link to="/records?v=io" className={buttonClasses('secondary', 'text-text no-underline hover:text-text')}>
            <UploadIcon size={16} />
            Import history
          </Link>
        </div>
      </Card>
      <section aria-label="Wallets" className="flex flex-col gap-2">
        <div className="flex items-center justify-between px-0.5 pt-1">
          <h2 className="m-0 text-[15px] font-semibold">Wallets</h2>
          <AddWalletButton compact />
        </div>
        {view.wallets.map((w) => (
          <WalletLinkCard key={w.id} w={w} />
        ))}
        {view.retirement.map((r) => (
          <WalletLinkCard key={r.id} w={{ id: r.id, name: r.name, type: 'retirement', typeLabel: 'Retirement', sats: r.sats, costCents: r.worth.costCents, averageCostCentsPerBtc: null, confirmedLabel: 'Kept apart from tax', needsAttention: false, frozen: false, worth: null, shown: null }} />
        ))}
      </section>
    </DesktopCenter>
  );
}

/** Every taxable lot was bought in the last month, so a short chart is expected. */
function isYoung(view: HoldingsView, today: string): boolean {
  // Lots are newest first in each year: the oldest year's last lot is the first ever bought.
  const first = view.stack.find((r) => r.lots.length > 0)?.lots.at(-1)?.acquiredDate;
  if (first === undefined) return true;
  return Date.parse(`${today}T00:00:00Z`) - Date.parse(`${first}T00:00:00Z`) < 30 * 86_400_000;
}

/** The switch's last choice, kept while the app is open (back from a wallet, it is still what was picked). */
let chosenBasis: AverageBasis | null = null;

/**
 * "Price vs. your average cost": three years of price against a dashed average-cost line. With retirement coins a
 * switch picks whose average the line is (All, the default, Taxable or Retirement), and the line under the chart says
 * which one it is, so the card belongs with the whole picture above the Taxable label.
 */
function AverageChartCard({ view, wide }: { view: HoldingsView; wide: boolean }) {
  const { today } = useLedger();
  const { points, loading, daily } = usePriceSeries();
  const lines = averageLines(view);
  const [basis, setBasis] = useState<AverageBasis | null>(chosenBasis);
  const line = lines.find((l) => l.basis === basis) ?? lines[0] ?? null;
  const first = points[0];
  const from = first ? new Date(first.ms).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' }) : '';
  const choose = (b: AverageBasis) => {
    chosenBasis = b;
    setBasis(b);
  };
  const switcher =
    line !== null && lines.length > 1 ? (
      <Segmented options={lines.map((l) => ({ value: l.basis, label: l.label }))} value={line.basis} onChange={choose} label="Average cost line for" className={wide ? 'w-[300px]' : 'w-full'} />
    ) : null;
  const caption = (
    <span className="inline-flex items-center gap-2">
      <span className="w-4 flex-none border-t-2 border-dashed border-soft" aria-hidden="true" />
      <span>
        {line === null ? 'Your average cost' : line.caption}: {line === null ? '—' : <Money cents={line.centsPerBtc} precision="dollars" className="font-semibold text-soft" />}
      </span>
    </span>
  );
  const chart = (
    <PriceChart
      points={points}
      averageCostCents={line?.centsPerBtc ?? null}
      width={wide ? 640 : 320}
      height={wide ? 220 : 96}
      {...(wide ? { strokeWidth: 2.5 } : {})}
      label={`Bitcoin price over three years against ${line === null ? 'your average cost' : line.caption.replace(/^Average cost/, 'the average cost')}`}
      status={loading ? 'loading' : 'ready'}
      young={isYoung(view, today)}
      markHigh={daily}
    />
  );
  return (
    <Card as="section" aria-label="Average cost versus price" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h2 className={cx('m-0 font-semibold', wide ? 'text-[15px]' : 'text-sm')}>Price vs. your average cost</h2>
        <div className="flex items-center gap-3">
          {wide ? switcher : null}
          <span className={cx('text-muted', wide ? 'text-[13px]' : 'text-xs')}>{YEARS_BACK} years</span>
        </div>
      </div>
      {wide ? null : switcher}
      {chart}
      <div className={cx('flex flex-col gap-1.5 text-muted', wide ? 'text-xs' : 'text-xs')}>
        <div className="flex justify-between gap-2">
          <span className="whitespace-nowrap">{from}</span>
          {wide ? caption : null}
          <span className="whitespace-nowrap">Today</span>
        </div>
        {wide ? null : caption}
      </div>
    </Card>
  );
}

/**
 * What counts for tax, in the hero's style: the unrealized gain big (whole dollars, which the wallets add up to), then
 * one panel: Paid · Worth now over Average cost · Past losses. The short/long split of the losses is in Tax season; a
 * stale saving says so under the panel. Its own card without retirement coins, else the left half of
 * "Taxable and retirement" (`inCard`), headed like the retirement half.
 */
function TaxableFigures({ view, inCard = false }: { view: HoldingsView; inCard?: boolean }) {
  const gainHelp = useUnrealizedHelp();
  const lossHelp = useHelp(`What are ${LOSSES_TITLE.toLowerCase()}?`, LOSSES_HELP);
  const { today } = useLedger();
  const year = today.slice(0, 4);
  const taxable = view.split !== null;
  const total = view.walletsTotal;
  const shown = wholeShown({ costCents: total.shownCostCents, valueCents: total.shownValueCents, gainCents: total.shownGainCents, percent: total.worth.percent });
  const gain = shown.gainCents;
  const avg = view.averageCostCentsPerBtc;
  const { dt, dd } = PANEL;
  const cell = 'flex min-w-0 flex-col gap-1 px-3.5';
  const lower = 'relative pt-3 before:absolute before:top-0 before:border-t before:border-line';
  const body = (
    <>
      {inCard ? (
        <h3 className="m-0 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm font-semibold">
          <span className="size-2.5 flex-none rounded-[3px] bg-accent" aria-hidden="true" />
          Taxable
          <span className="text-xs font-normal text-muted">
            <Amount sats={view.totalSats} short showUnit alwaysBtc interactive={false} /> · counts for tax
          </span>
        </h3>
      ) : null}
      <div className="flex flex-col gap-1.5">
        <span className="flex min-h-5 flex-wrap items-baseline gap-1 text-xs text-muted @min-[40rem]:text-[13px]">
          Gain or loss
          {inCard ? null : (
            <>
              {' '}
              on <Amount sats={view.totalSats} short alwaysBtc interactive={false} /> {taxable ? 'taxable BTC' : 'BTC'}
            </>
          )}
          {gainHelp.button}
        </span>
        <span className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
          <span className={cx('inline-flex items-center gap-2 font-display text-[30px] font-semibold leading-none tracking-[-0.02em] @min-[40rem]:text-4xl', gain === null ? undefined : gain < 0 ? 'text-loss' : 'text-gain')}>
            {gain === null || gain === 0 ? null : <ChangeIcon down={gain < 0} className="text-[0.7em]" />}
            {gain === null ? '—' : <Money cents={Math.abs(gain)} precision="dollars" />}
          </span>
          <Percent worth={total.worth} className="text-base" />
        </span>
        {gainHelp.panel}
      </div>
      <dl aria-label="What you paid, what it is worth now, the average cost and past losses" className="m-0 grid max-w-[26rem] grid-cols-2 gap-y-3 rounded-[14px] bg-surface-2 py-3">
        <div className={cell}>
          <dt className={dt}>Paid</dt>
          <dd className={dd}>{shown.paidCents === null ? '—' : <Money cents={shown.paidCents} precision="dollars" />}</dd>
        </div>
        <div className={cx(cell, 'border-l border-line')}>
          <dt className={dt}>Worth now</dt>
          <dd className={dd}>{shown.valueCents === null ? '—' : <Money cents={shown.valueCents} precision="dollars" />}</dd>
        </div>
        <div className={cx(cell, lower, 'before:left-3.5 before:right-0')}>
          <dt className={dt}>Average cost</dt>
          <dd className={dd}>
            {avg === null ? (
              <span className="text-[13px] font-normal text-muted">{view.totalSats > 0 ? 'Some cost not logged' : '—'}</span>
            ) : (
              <>
                <Money cents={avg} precision="dollars" /> <span className="text-xs font-medium text-muted">per BTC</span>
              </>
            )}
          </dd>
        </div>
        <div className={cx(cell, lower, 'border-l border-transparent before:-left-px before:right-3.5 after:absolute after:-left-px after:bottom-0 after:top-3 after:border-l after:border-line')}>
          <dt className={cx(dt, 'flex items-center gap-1')}>
            {LOSSES_TITLE}
            {lossHelp.button}
          </dt>
          <dd className={dd}>{view.carryforwardCents > 0 ? <Money cents={view.carryforwardCents} precision="dollars" /> : <span className="text-[13px] font-normal text-muted">None for {year}</span>}</dd>
        </div>
      </dl>
      {lossHelp.panel}
      {view.staleLossesFor === null ? null : (
        <p className="m-0 text-xs leading-snug text-amber">
          Past losses are saved for {view.staleLossesFor}.{' '}
          <Link to="/settings#taxes" className="font-semibold">
            Update them for {year}
          </Link>
        </p>
      )}
    </>
  );
  const frame = 'flex scroll-mt-6 flex-col gap-3.5 outline-none focus-visible:ring-2 focus-visible:ring-accent';
  return inCard ? (
    <section id={TAXABLE_ID} tabIndex={-1} aria-label="Your taxable figures" className={cx('@container', frame)}>
      {body}
    </section>
  ) : (
    <Card as="section" id={TAXABLE_ID} tabIndex={-1} aria-label="Your taxable figures" className={cx('@container', frame)}>
      {body}
    </Card>
  );
}

/**
 * With retirement coins, one card: a thin bar of the two shares by BTC, then Taxable (its figures) beside Retirement
 * (its gain, Paid · Worth now and each account); stacked on a phone. Without, just the taxable figures.
 */
function TaxableAndRetirement({ view, wide }: { view: HoldingsView; wide: boolean }) {
  const all = view.split;
  if (all === null || view.retirement.length === 0) return <TaxableFigures view={view} />;
  return (
    <Card as="section" aria-label="Taxable and retirement" className="flex flex-col gap-3.5">
      <h2 className="m-0 text-[15px] font-semibold">Taxable and retirement</h2>
      {/* Shares by BTC. The halves below carry the figures, so the bar itself is decoration. */}
      <div className="flex h-1.5 gap-0.5" aria-hidden="true">
        <span className="min-w-0.5 rounded-full bg-accent" style={{ flexGrow: all.taxable.sats, flexBasis: 0 }} />
        <span className={cx('min-w-0.5 rounded-full', RETIRE_BG)} style={{ flexGrow: all.retirement.sats, flexBasis: 0 }} />
      </div>
      <div className={cx('grid', wide ? 'grid-cols-2' : 'grid-cols-1')}>
        <div className={wide ? 'pr-6' : 'pb-4'}>
          <TaxableFigures view={view} inCard />
        </div>
        <div className={wide ? 'border-l border-line pl-6' : 'border-t border-line pt-4'}>
          <RetirementFigures view={view} />
        </div>
      </div>
    </Card>
  );
}

// ---- Phone -----------------------------------------------------------------------------

/**
 * One order on both sizes, most looked-at first: what it is all worth and the gain, the Bitcoin price, anything to do, recently added,
 * the loans (above or below break-even), taxable and retirement (one card), the wallets, then the look-back cards
 * (stack by year, with each tier's share in its legend, and average cost against price). Each figure is shown once.
 */
function PhoneHoldings({ view }: { view: HoldingsView }) {
  const { status } = usePrice();
  const [year, setYear] = useState<number | null>(null);
  const picked = view.stack.find((r) => r.year === year) ?? null;
  const hero = heroFigures(view);
  return (
    <div className="flex flex-col gap-4">
      <section aria-label={hero.region} className="flex flex-col gap-1.5">
        <span className="text-[13px] tracking-[0.02em] text-muted">{hero.label}</span>
        <span className="font-display text-[46px] font-semibold leading-none tracking-[-0.03em] text-accent">
          {hero.worthCents === null ? <WorthPlaceholder loading={status === 'loading'} /> : <Money cents={hero.worthCents} precision="dollars" countUp />}
        </span>
        <span className="mt-1 text-[17px] font-semibold">
          <Amount sats={hero.sats} showUnit countUp valueCents={hero.worthCents} className="-my-2.5 inline-flex min-h-11 items-center" />
        </span>
        <PeriodChangeLine worthNowCents={hero.worthCents} wide={false} className="mt-2" />
        <HeroSummary view={view} className="mt-2.5" />
      </section>

      <InboxCard />
      <BitcoinPriceCard wide={false} />
      <BalanceNudge />
      <LoanNudge />
      <RecentlyAdded />
      <LoansSection />

      <TaxableAndRetirement view={view} wide={false} />
      <WalletsCard view={view} />

      <StackCard view={view} wide={false} onPick={setYear} />
      <AverageChartCard view={view} wide={false} />
      <YearSheet row={picked} onClose={() => setYear(null)} />
    </div>
  );
}

// ---- Desktop ---------------------------------------------------------------------------

function DesktopHoldings({ view }: { view: HoldingsView }) {
  const { status } = usePrice();
  const [year, setYear] = useState<number | null>(null);
  const picked = view.stack.find((r) => r.year === year) ?? null;
  const hero = heroFigures(view);
  return (
    <div className="flex flex-col gap-5">
      {/* The big number on the left, its four figures in a row on the right; Hide amounts and Lock at the top right, as on every screen. */}
      <header className="relative">
        <div className="absolute top-0 right-0 flex items-center gap-2.5">
          <SyncIndicator />
          <HideButton variant="text" />
          <LockButton variant="text" />
        </div>
        <section aria-label={hero.region} className="flex flex-col gap-1">
          <span className="flex min-h-11 items-center text-sm text-muted">{hero.label}</span>
          <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4">
            <span className="flex flex-col gap-2">
              <span className="font-display text-[64px] font-semibold leading-none tracking-[-0.03em] text-accent">
                {hero.worthCents === null ? <WorthPlaceholder loading={status === 'loading'} /> : <Money cents={hero.worthCents} precision="dollars" countUp />}
              </span>
              <span className="text-xl font-semibold">
                <Amount sats={hero.sats} showUnit countUp valueCents={hero.worthCents} className="-my-2 inline-flex min-h-11 items-center" />
              </span>
            </span>
            <HeroSummary view={view} className="mb-1" />
          </div>
          <PeriodChangeLine worthNowCents={hero.worthCents} wide className="mt-2" />
        </section>
      </header>

      <InboxCard />
      <BitcoinPriceCard wide />
      <BalanceNudge />
      <LoanNudge />
      <RecentlyAdded />
      <LoansSection />
      <TaxableAndRetirement view={view} wide />
      <WalletsCard view={view} />
      <StackCard view={view} wide onPick={setYear} />
      <AverageChartCard view={view} wide />
      <YearSheet row={picked} onClose={() => setYear(null)} />
    </div>
  );
}

// ---- Screen ----------------------------------------------------------------------------

export function Holdings() {
  const wide = useIsWide();
  const { ready, entries } = useLedger();
  const { view } = useHoldingsView();
  useTitle('Holdings');
  if (!ready) return <div aria-busy="true" className="min-h-[60dvh]" />;
  if (view.isEmpty || entries.every((e) => e.kind === 'wallet')) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Holdings" />
        {view.isEmpty ? <FirstRun /> : <WalletReady view={view} />}
      </div>
    );
  }
  return (
    <>
      <h1 className="sr-only">Holdings</h1>
      {wide ? <DesktopHoldings view={view} /> : <PhoneHoldings view={view} />}
    </>
  );
}
