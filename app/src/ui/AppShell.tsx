import { flushPendingSaves } from '../lib/pending-saves.ts';
import { createContext, lazy, useEffect, Suspense, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation } from 'react-router';
import { PullToSync } from './PullToSync.tsx';
import { LoadingSkeleton, ReadyOutlet } from './ready-gate.tsx';
import { useLedger } from '../data/ledger-provider.tsx';
import { usePrice } from '../data/price-provider.tsx';
import { useVaultOptional } from '../data/vault-provider.tsx';
import { cx } from '../lib/cx.ts';
import { LinkHistoryPrompt } from './LinkHistoryPrompt.tsx';
import { ManualPriceBanner } from './PriceProblem.tsx';
import { PriceCard, PriceChip } from './PriceTicker.tsx';
import { SyncIndicator } from './SyncIndicator.tsx';
import type { LogPreset } from '../screens/log/draft.ts';
import { EyeIcon, EyeOffIcon, GearIcon, HoldingsIcon, LockIcon, PlusIcon, RecordsIcon, TaxIcon, WhatIfIcon } from './icons.tsx';
import { useMediaQuery } from './motion.ts';
import { usePrefs } from './prefs.tsx';
import { useToast } from './Toast.tsx';

// The Log sheet (all its forms) loads the first time it is opened.
const loadLogSheet = () => import('../screens/log/LogSheet.tsx');
const LogSheet = lazy(() => loadLogSheet().then((m) => ({ default: m.LogSheet })));

export const WIDE_QUERY = '(min-width: 1024px)';
/** Two layouts: phone (tabs along the bottom) and desktop (sidebar) from 1024px. */
export function useIsWide(): boolean {
  return useMediaQuery(WIDE_QUERY);
}

// ---- Log sheet -------------------------------------------------------------------------

export type { LogPreset };
const LogContext = createContext<{ open(preset?: LogPreset): void } | null>(null);
/** Open the "Log something" sheet from anywhere. */
export function useLogSheet(): { open(preset?: LogPreset): void } {
  const ctx = useContext(LogContext);
  if (ctx === null) throw new Error('useLogSheet needs <AppShell>');
  return ctx;
}

// ---- Header buttons --------------------------------------------------------------------

const ICON_BUTTON = 'press flex size-11 items-center justify-center rounded-xl border border-line bg-surface text-soft hover:text-text';
/** The desktop page-header buttons: icon then label, like the other buttons. */
const TEXT_BUTTON = 'press inline-flex min-h-11 items-center gap-2 rounded-xl border border-line bg-surface px-4 text-sm font-semibold text-text hover:bg-surface-2';
const HOLD_MS = 350;

/** Toggles hide-amounts. Holding it down shows everything for as long as it is held. */
export function HideButton({ variant = 'icon' }: { variant?: 'icon' | 'text' }) {
  const { hidden, masked, toggleHidden, startPeek, endPeek } = usePrefs();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const held = useRef(false);

  const down = () => {
    held.current = false;
    if (!masked) return;
    timer.current = setTimeout(() => {
      held.current = true;
      startPeek();
    }, HOLD_MS);
  };
  const up = () => {
    clearTimeout(timer.current);
    if (held.current) endPeek();
  };
  const click = () => {
    if (held.current) {
      held.current = false;
      return;
    }
    toggleHidden();
  };
  const label = hidden ? 'Show amounts' : 'Hide amounts';
  const common = { type: 'button' as const, onPointerDown: down, onPointerUp: up, onPointerLeave: up, onPointerCancel: up, onClick: click };
  if (variant === 'text') {
    return (
      <button {...common} className={TEXT_BUTTON}>
        {hidden ? <EyeOffIcon size={16} /> : <EyeIcon size={16} />}
        {label}
      </button>
    );
  }
  return (
    <button {...common} aria-label={label} className={ICON_BUTTON}>
      {hidden ? <EyeOffIcon /> : <EyeIcon />}
    </button>
  );
}

export function LockButton({ variant = 'icon' }: { variant?: 'icon' | 'text' }) {
  const toast = useToast();
  const vault = useVaultOptional();
  const { isDemo } = useLedger();
  const lock = () => {
    if (vault !== null && !isDemo) void flushPendingSaves().then(() => vault.lock());
    else toast.show('This is the demo, so there is nothing to lock.');
  };
  if (variant === 'text') {
    return (
      <button type="button" onClick={lock} className={TEXT_BUTTON}>
        <LockIcon size={16} />
        Lock
      </button>
    );
  }
  return (
    <button type="button" onClick={lock} aria-label="Lock" className={ICON_BUTTON}>
      <LockIcon />
    </button>
  );
}

export function Brand({ size = 32, name = true, className }: { size?: number; name?: boolean; className?: string }) {
  return (
    <span className={cx('flex items-center gap-2.5', className)}>
      <img src="/icons/brand-112.webp" width={size} height={size} alt="" className="block flex-none rounded-[22%]" />
      {name ? (
        <span className="font-display font-semibold tracking-[-0.01em]" style={{ fontSize: size >= 34 ? 18 : 17 }}>
          Bitcoin Basis
        </span>
      ) : null}
    </span>
  );
}

/** The logo and name as a link to Holdings. Looks the same as the plain Brand; keyboard focus is outlined. */
function BrandLink({ size, name = true, className }: { size?: number; name?: boolean; className?: string }) {
  return (
    <Link to="/" aria-label="Bitcoin Basis, go to Holdings" className="-m-1 block flex-none rounded-xl p-1 text-text no-underline hover:text-text">
      <Brand name={name} {...(size === undefined ? {} : { size })} {...(className === undefined ? {} : { className })} />
    </Link>
  );
}

/** The gear: opens Settings. Lit while Settings is open. */
function SettingsButton() {
  return (
    <NavLink to="/settings" aria-label="Settings" className={({ isActive }) => cx(ICON_BUTTON, 'no-underline', isActive && 'border-accent text-amber')}>
      <SettingsGear />
    </NavLink>
  );
}
const SettingsGear = () => <GearIcon />;

/** Leaves the demo and clears its made-up records. Always at least 44px tall. */
export function ExitDemoButton({ variant = 'link', className }: { variant?: 'link' | 'primary'; className?: string }) {
  const { clearAll } = useLedger();
  return (
    <button
      type="button"
      onClick={() => void clearAll()}
      className={cx(
        variant === 'primary' ? 'press min-h-11 rounded-xl bg-accent px-4 text-[15px] font-bold text-bg hover:bg-amber' : 'min-h-11 bg-transparent px-3 text-xs quiet-action',
        className,
      )}
    >
      Exit demo
    </button>
  );
}

/** Always visible in demo mode: the records are not real and never leave this browser. The price is, when it can be had. */
export function DemoBanner({ className }: { className?: string }) {
  const { isDemo } = useLedger();
  const { quote } = usePrice();
  if (!isDemo) return null;
  return (
    <section aria-label="Demo mode" className={cx('flex items-center justify-between gap-x-2 rounded-xl border border-accent/50 bg-surface py-0.5 pl-3.5 pr-1 text-xs text-soft', className)}>
      <span className="min-w-0 py-2 text-balance">Demo — made-up {quote === null || quote.source === 'live' ? 'records at the real Bitcoin price' : 'data'}, gone when you close it</span>
      <ExitDemoButton className="flex-none whitespace-nowrap" />
    </section>
  );
}

/**
 * Centers its content on the screen from 1024px up (first-run screens look lost when pinned to the top
 * of a wide window) and caps its width. On a phone it is just a column.
 */
export function DesktopCenter({ children, maxWidth = 'lg:max-w-[560px]', className }: { children: ReactNode; maxWidth?: string; className?: string }) {
  return (
    <div className={cx('flex flex-col lg:min-h-[calc(100dvh-8rem)] lg:items-center lg:justify-center', className)}>
      <div className={cx('flex w-full flex-col gap-6', maxWidth)}>{children}</div>
    </div>
  );
}

// ---- Shell -----------------------------------------------------------------------------

function PhoneTab({ to, label, icon, end, also = false }: { to: string; label: string; icon: ReactNode; end?: boolean; also?: boolean }) {
  return (
    <NavLink
      to={to}
      end={end ?? false}
      className={({ isActive }) =>
        cx('press flex min-h-11 w-full min-w-0 flex-col items-center justify-center gap-1 text-xs no-underline', isActive || also ? 'font-semibold text-accent' : 'font-medium text-muted hover:text-soft')
      }
    >
      {icon}
      {label}
    </NavLink>
  );
}

/** A wallet or loan page belongs to Holdings, so that tab stays lit there. */
function useInWallet(): boolean {
  const path = useLocation().pathname;
  return path.startsWith('/wallet/') || path.startsWith('/loans/');
}

function PhoneShell({ onLog }: { onLog(): void }) {
  const inWallet = useInWallet();
  return (
    <div className="relative mx-auto flex min-h-dvh max-w-[560px] flex-col overflow-x-clip">
      <div aria-hidden="true" className="pointer-events-none absolute -top-[180px] left-1/2 h-[420px] w-[520px] -translate-x-1/2 bg-[radial-gradient(closest-side,rgb(247_147_26/0.20),rgb(247_147_26/0))]" />
      <header className="relative flex items-center gap-2 px-5 pt-5">
        <BrandLink name={false} />
        {/* Today's price on every screen; the name gives way to it (the logo still links to Holdings). */}
        <div className="flex min-w-0 flex-1 justify-end">
          <PriceChip />
        </div>
        <div className="flex flex-none items-center gap-2">
          <SyncIndicator />
          <HideButton />
          <SettingsButton />
          <LockButton />
        </div>
      </header>
      <PullToSync />
      <DemoBanner className="mx-5 mt-3" />
      <ManualPriceBanner className="mx-5 mt-3" />
      <main className="relative flex flex-1 flex-col px-5 pb-[130px] pt-6">
        <Suspense fallback={<LoadingSkeleton />}>
          <ReadyOutlet />
        </Suspense>
      </main>
      <nav aria-label="Main" className="fixed inset-x-0 bottom-0 z-30 mx-auto grid h-[92px] max-w-[560px] grid-cols-5 items-center justify-items-center bg-[linear-gradient(180deg,rgb(11_11_12/0),#0b0b0c_30%)] px-3 pb-[max(20px,env(safe-area-inset-bottom))] pt-2">
        <PhoneTab to="/" end also={inWallet} label="Holdings" icon={<HoldingsIcon size={22} />} />
        <PhoneTab to="/what-if" label="What if" icon={<WhatIfIcon size={22} />} />
        <button type="button" onClick={onLog} aria-label="Log" className="-mt-[18px] flex size-[60px] items-center justify-center rounded-full bg-accent text-bg shadow-fab transition-transform duration-150 active:scale-[0.92]">
          <PlusIcon size={28} />
        </button>
        <PhoneTab to="/tax" label="Tax" icon={<TaxIcon size={22} />} />
        <PhoneTab to="/records" label="Records" icon={<RecordsIcon size={22} />} />
      </nav>
    </div>
  );
}

function SideLink({ to, label, icon, end, also = false }: { to: string; label: string; icon: ReactNode; end?: boolean; also?: boolean }) {
  return (
    <NavLink
      to={to}
      end={end ?? false}
      className={({ isActive }) =>
        cx('press flex min-h-11 items-center gap-3 rounded-xl px-3 text-[15px] no-underline', isActive || also ? 'bg-accent/12 font-semibold text-amber' : 'font-medium text-soft hover:bg-surface')
      }
    >
      <span aria-hidden="true" className="flex flex-none">
        {icon}
      </span>
      {label}
    </NavLink>
  );
}

function DesktopShell({ onLog }: { onLog(): void }) {
  const inWallet = useInWallet();
  return (
    <div className="relative flex min-h-dvh overflow-x-clip">
      <div aria-hidden="true" className="pointer-events-none absolute -top-[260px] left-[30%] h-[620px] w-[900px] bg-[radial-gradient(closest-side,rgb(247_147_26/0.16),rgb(247_147_26/0))]" />
      <nav aria-label="Main" className="sticky top-0 flex h-dvh w-[220px] flex-none flex-col gap-1.5 border-r border-line-soft px-[18px] py-7">
        <div className="flex flex-col gap-4 pb-[22px]">
          <BrandLink size={34} className="px-1.5" />
          <PriceCard />
        </div>
        <SideLink to="/" end also={inWallet} label="Holdings" icon={<HoldingsIcon size={20} />} />
        <SideLink to="/what-if" label="What if" icon={<WhatIfIcon size={20} />} />
        <SideLink to="/tax" label="Tax season" icon={<TaxIcon size={20} />} />
        <SideLink to="/records" label="Records" icon={<RecordsIcon size={20} />} />
        <div className="flex-1" />
        <SideLink to="/settings" label="Settings" icon={<GearIcon size={20} />} />
        <button type="button" onClick={onLog} className="press flex min-h-12 items-center justify-center gap-2 rounded-[14px] bg-accent text-[15px] font-bold text-bg hover:bg-amber">
          <PlusIcon size={18} />
          Log
        </button>
      </nav>
      <PullToSync />
      <main className="relative min-w-0 flex-1 px-10 pb-10 pt-8">
        <DemoBanner className="mb-4" />
        <ManualPriceBanner className="mb-4" />
        <Suspense fallback={<LoadingSkeleton />}>
          <ReadyOutlet />
        </Suspense>
      </main>
    </div>
  );
}

/** The frame around every signed-in screen: tabs along the bottom on a phone, a sidebar on desktop, and the Log sheet. */
export function AppShell() {
  const wide = useIsWide();
  const [logOpen, setLogOpen] = useState(false);
  const [logLoaded, setLogLoaded] = useState(false);
  // Fetch the sheet quietly once the first screen is up, so the + button feels instant.
  useEffect(() => {
    const t = setTimeout(() => void loadLogSheet(), 1500);
    return () => clearTimeout(t);
  }, []);
  const [preset, setPreset] = useState<LogPreset>({});
  const open = useCallback((p?: LogPreset) => {
    setPreset(p ?? {});
    setLogOpen(true);
    setLogLoaded(true);
  }, []);
  // The + button: on an exchange or retirement wallet's page it starts on Bought with that wallet picked.
  // (Coins reach a self-custody wallet by a move, and a frozen or archived one takes no purchases, so those start as usual.)
  const { state } = useLedger();
  const path = useLocation().pathname;
  const viewing = /^\/wallet\/([^/]+)$/.exec(path)?.[1];
  const here = viewing === undefined ? undefined : state.wallets.find((w) => w.id === decodeURIComponent(viewing));
  const buyHere = here !== undefined && !here.frozen && !here.archived && (here.type === 'exchange' || here.type === 'retirement') ? here : null;
  const openPlain = useCallback(() => open(buyHere === null ? undefined : { kind: buyHere.type === 'retirement' ? 'retirement-buy' : 'buy', wallet: buyHere.id }), [open, buyHere]);
  const api = useMemo(() => ({ open }), [open]);
  return (
    <LogContext.Provider value={api}>
      {wide ? <DesktopShell onLog={openPlain} /> : <PhoneShell onLog={openPlain} />}
      <LinkHistoryPrompt />
      {logLoaded ? (
        <Suspense fallback={null}>
          <LogSheet open={logOpen} onClose={() => setLogOpen(false)} preset={preset} />
        </Suspense>
      ) : null}
    </LogContext.Provider>
  );
}
