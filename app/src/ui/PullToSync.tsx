import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import { useLedger } from '../data/ledger-provider.tsx';
import { usePrice } from '../data/price-provider.tsx';
import { reloadIfNewer } from '../register-sw.ts';
import { useVaultOptional } from '../data/vault-provider.tsx';
import { prefersReducedMotion } from './motion.ts';
import { onCoinDrop } from './coin-drop.ts';
import { confirmHaptic } from './haptics.ts';
import { BitcoinLogo } from './bitcoin-logo.tsx';

const THRESHOLD = 64;
const MAX_PULL = 96;
const PULL_TICK_MS = 25;
/** How far the coin comes per pixel scrolled up with a mouse or trackpad: about four notches of a wheel refresh. */
const WHEEL_PULL = 0.16;
/** Scroll events this close together (a flick's glide too) are one scroll; a pause this long lets the coin go. */
const WHEEL_GAP_MS = 250;
/** Wheel events count in pixels, or in lines (Firefox with a mouse). */
const LINE_PX = 33;
/** After a refresh button: the coin spins at least this long, and at most that long for a slow answer. */
const DROP_MS = 700;
const DROP_MAX_MS = 10_000;
type Phase = 'idle' | 'pulling' | 'ready' | 'checking' | 'updating' | 'done' | 'closing' | 'failed';
const COIN = 40;
/**
 * The coin's top: off the top of the screen at rest, sliding down as you pull, and past the header (its price chip
 * ends at 64px) by the time letting go will refresh, so it waits below the price, not over it.
 */
const coinY = (pull: number) => -COIN - 4 + pull * 1.75;

/** Is `t` inside something scrolled down by itself? Scrolling up there is its own. */
function insideScrolled(t: EventTarget | null): boolean {
  for (let el = t instanceof Element ? t : null; el !== null && el !== document.body && el !== document.documentElement; el = el.parentElement) if (el.scrollTop > 0) return true;
  return false;
}

/**
 * Chrome's own pull-to-refresh is switched off (`overscroll-behavior-y: contain`, it reloads the page and
 * drops the keys), and pulling down from the top of any screen in the app (a loan, a wallet and Settings too) refreshes instead: the Bitcoin price, and entries
 * saved on your other devices.
 * A Bitcoin coin (the Bitcoin logo) slides down from the top as you pull, turning with your finger; let go and it
 * spins below the header while it refreshes, then shoots back up off the top as the price chip glints with the new
 * price. Nothing on the screen moves, and the coin only crosses the price on its way in and out.
 * (Reduced motion: no turning or spinning.)
 * While the coin is out the pull owns the gesture (its touchmoves are cancelled): moving back up takes the coin back up
 * instead of scrolling the page, until the finger passes where it started. To keep scrolling smooth, that blocking
 * listener is there only while the screen is at the top, where a pull can start.
 * Sheets, sliders and the chart scrub keep their own drags.
 *
 * With a mouse or trackpad, scrolling up when the page is already at the top pulls the coin down the same way. There is
 * no letting go of a wheel: far enough refreshes, and a pause before that sends the coin back. Only a scroll that
 * starts at the top counts, so flicking back up a long page never refreshes. It is easier to do without meaning to
 * than a pull, so it doesn't load a newer version of the app over signed-in records (the app offers that by itself).
 *
 * A refresh button clicked with a mouse brings the coin down as well (`dropCoin`), for the price alone: it waits for the
 * answer, and only a new price gets the glint. Without one the coin just goes back up.
 *
 * `signedIn={false}`: on the lock screen, where only the price (and the app's version) can be refreshed.
 */
export function PullToSync({ signedIn = true }: { signedIn?: boolean }) {
  const vault = useVaultOptional();
  const { isDemo } = useLedger();
  const { refresh: refreshPrice, status: priceStatus } = usePrice();
  const { pathname } = useLocation();
  const [phase, setPhase] = useState<Phase>('idle');
  const [pull, setPull] = useState(0);
  const [wheeling, setWheeling] = useState(false);
  // Every screen under the header; /log only opens the Log sheet, which keeps its own drags.
  const enabled = pathname !== '/log' || !signedIn;
  const state = useRef({ y0: 0, x0: 0, on: false, pull: 0, phase: 'idle' as Phase });
  const wheel = useRef({ at: -Infinity, mine: false, dist: 0, used: false });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const coin = useRef<HTMLDivElement>(null);
  const latestStatus = useRef(priceStatus);
  useEffect(() => {
    latestStatus.current = priceStatus;
  }, [priceStatus]);

  useEffect(() => {
    if (!enabled) return;
    let gone = false;
    const s = state.current;
    const set = (p: Phase) => {
      s.phase = p;
      setPhase(p);
    };
    const busy = () => s.phase === 'checking' || s.phase === 'updating' || s.phase === 'done';
    const later = (f: () => void, ms: number) => {
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = setTimeout(f, ms);
    };
    /** Not far enough: the coin goes back up. */
    const letGo = (how: 'closing' | 'failed' = 'closing') => {
      s.pull = 0;
      setPull(0);
      set(how);
      later(() => set('idle'), 200);
    };
    const own = (t: EventTarget | null) => t instanceof Element && t.closest('[role="dialog"], [role="slider"], input[type="range"], [data-no-pull]') !== null;
    const onStart = (e: TouchEvent) => {
      const t = e.touches[0];
      s.on = false;
      if (e.touches.length !== 1 || t === undefined || busy() || window.scrollY > 0 || document.querySelector('[role="dialog"]') !== null || own(e.target)) return;
      s.y0 = t.clientY;
      s.x0 = t.clientX;
      s.pull = 0;
      s.on = true;
    };
    const onMove = (e: TouchEvent) => {
      const t = e.touches[0];
      if (!s.on || t === undefined) return;
      const dy = t.clientY - s.y0;
      // Sideways first (a swipe, the chart): not a pull. Once the coin is out, only going back past the start ends it.
      if (dy <= 0 || window.scrollY > 0 || (s.pull === 0 && Math.abs(t.clientX - s.x0) > dy)) {
        if (s.pull > 0) letGo();
        if (dy <= 0) s.on = dy === 0;
        return;
      }
      // The pull owns this gesture: no page scroll while the coin follows the finger, either way.
      if (e.cancelable) e.preventDefault();
      if (timer.current !== null) clearTimeout(timer.current);
      setWheeling(false);
      s.pull = Math.min(MAX_PULL, dy * 0.5);
      setPull(s.pull);
      const next = s.pull >= THRESHOLD ? 'ready' : 'pulling';
      if (next !== s.phase) {
        // A tick on Android as the coin locks in: long enough to feel through a moving finger.
        if (next === 'ready') confirmHaptic(PULL_TICK_MS);
        set(next);
      }
    };
    const onEnd = () => {
      if (!s.on) return;
      s.on = false;
      if (s.phase !== 'ready') {
        letGo();
        return;
      }
      run('asked');
    };
    const run = (newVersion: 'asked' | 'locked') => {
      if (timer.current !== null) clearTimeout(timer.current);
      set('checking');
      setPull(THRESHOLD);
      void (async () => {
        refreshPrice();
        if (vault !== null && !isDemo) {
          await (signedIn ? vault.sync().catch(() => undefined) : new Promise((r) => setTimeout(r, 600)));
          // A newer version of the app is out: load it (signing in again), as refreshing the page would.
          if (await reloadIfNewer(vault, newVersion)) {
            set('updating');
            return;
          }
        }
        else await new Promise((r) => setTimeout(r, 600));
        if (!gone) await land();
      })();
    };
    const land = async () => {
      set('done');
      await landCoin(coin.current);
      if (gone) return;
      setPull(0);
      set('idle');
    };
    /** A refresh button was clicked and has asked for the price itself. */
    const onDrop = () => {
      if (busy() || s.on) return;
      if (timer.current !== null) clearTimeout(timer.current);
      setWheeling(false);
      set('checking');
      setPull(0);
      // Drawn above the screen first, so it comes down from there.
      requestAnimationFrame(() => requestAnimationFrame(() => !gone && s.phase === 'checking' && setPull(THRESHOLD)));
      void (async () => {
        const start = performance.now();
        do await new Promise((r) => setTimeout(r, performance.now() - start < DROP_MS ? DROP_MS : 50));
        while (!gone && latestStatus.current === 'loading' && performance.now() - start < DROP_MAX_MS);
        if (gone) return;
        if (latestStatus.current === 'ok') await land();
        else letGo('failed');
      })();
    };
    const offDrop = onCoinDrop(onDrop);
    const onWheel = (e: WheelEvent) => {
      const w = wheel.current;
      const starts = e.timeStamp - w.at > WHEEL_GAP_MS;
      w.at = e.timeStamp;
      if (starts) {
        w.dist = 0;
        w.used = false;
        const up = e.deltaY < 0 && Math.abs(e.deltaY) > Math.abs(e.deltaX) && !e.ctrlKey; // ctrl: a pinch, or zooming
        w.mine = up && !s.on && !busy() && window.scrollY <= 0 && document.querySelector('[role="dialog"]') === null && !insideScrolled(e.target);
      }
      if (!w.mine) return;
      w.dist -= e.deltaY * (e.deltaMode === WheelEvent.DOM_DELTA_LINE ? LINE_PX : 1);
      if (w.dist <= 0) {
        // Back down past where it started: the page scrolls again.
        w.mine = false;
        if (!w.used) letGo();
        return;
      }
      // The coin moves, not the page (a Mac would stretch it), until this scroll is over.
      if (e.cancelable) e.preventDefault();
      if (w.used) return; // one refresh per scroll, however long it glides on
      s.pull = w.dist * WHEEL_PULL;
      setWheeling(true);
      if (s.pull >= THRESHOLD) {
        w.used = true;
        run(signedIn ? 'locked' : 'asked');
        return;
      }
      setPull(s.pull);
      if (s.phase !== 'pulling') set('pulling');
      later(letGo, WHEEL_GAP_MS);
    };
    // The blocking listeners only while at the top (the browser decides at touchstart whether to wait for it).
    let blocking = false;
    window.addEventListener('wheel', onWheel, { passive: true });
    const onScroll = () => {
      const atTop = window.scrollY <= 0;
      if (atTop === blocking || s.on) return;
      blocking = atTop;
      // Away from the top it only notes when a scroll began, so it never holds one up.
      window.removeEventListener('wheel', onWheel);
      window.addEventListener('wheel', onWheel, { passive: !atTop });
      if (atTop) window.addEventListener('touchmove', onMove, { passive: false });
      else window.removeEventListener('touchmove', onMove);
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('touchstart', onStart, { passive: true });
    window.addEventListener('touchend', onEnd, { passive: true });
    window.addEventListener('touchcancel', onEnd, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('touchstart', onStart);
      window.removeEventListener('touchmove', onMove);
      window.removeEventListener('wheel', onWheel);
      window.removeEventListener('touchend', onEnd);
      window.removeEventListener('touchcancel', onEnd);
      gone = true;
      offDrop();
      if (timer.current !== null) clearTimeout(timer.current);
      // Nothing is left to finish it: never leave the coin out.
      s.on = false;
      s.pull = 0;
      setPull(0);
      set('idle');
    };
  }, [enabled, vault, isDemo, refreshPrice, signedIn]);

  if (!enabled || phase === 'idle') return null;
  const calm = prefersReducedMotion();
  const text = phase === 'checking' ? 'Refreshing…' : phase === 'updating' ? 'Opening the new version…' : phase === 'done' ? 'Up to date' : phase === 'ready' ? 'Let go to refresh' : phase === 'failed' ? 'Couldn’t get the price' : phase === 'closing' ? '' : 'Pull to refresh';
  const busy = phase === 'checking' || phase === 'updating';
  const ready = phase === 'ready' || busy;
  const dragging = phase === 'pulling' || phase === 'ready';
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="pull-to-sync"
      className="pointer-events-none fixed inset-x-0 top-0 z-40 mx-auto max-w-[560px] [perspective:400px]"
    >
      <span className="sr-only">{text}</span>
      <div
        ref={coin}
        aria-hidden="true"
        data-testid="pull-coin"
        className="absolute"
        style={{
          left: `calc(50% - ${COIN / 2}px)`,
          top: 0,
          transform: `translateY(${coinY(pull)}px) scale(${ready ? 1.08 : 0.85 + Math.min(1, pull / THRESHOLD) * 0.15})`,
          transition: calm || (dragging && !wheeling) ? 'none' : dragging ? 'transform 120ms ease-out' : 'transform 240ms cubic-bezier(0.3, 1.3, 0.5, 1)',
        }}
      >
        <span
          className={`block rounded-full transition-[filter] duration-150 ${busy && !calm ? 'animate-coin-spin' : ''}`}
          style={{
            width: COIN,
            height: COIN,
            filter: ready ? 'drop-shadow(0 0 10px rgb(247 147 26 / 0.75))' : 'drop-shadow(0 4px 10px rgb(247 147 26 / 0.35))',
            transform: busy || calm ? undefined : `rotateY(${pull * 5.6}deg)`,
            // A wheel moves in steps: turn between them.
            ...(wheeling && dragging && !calm ? { transition: 'filter 150ms, transform 120ms ease-out' } : {}),
          }}
        >
          <BitcoinLogo size={COIN} />
        </span>
      </div>
    </div>
  );
}

/**
 * The finish: a little hop, then the coin shoots back up off the top while the price chip glints. With reduced motion
 * it just slides away and the chip's border lights up briefly.
 */
async function landCoin(el: HTMLElement | null): Promise<void> {
  if (el === null) return;
  const calm = prefersReducedMotion();
  const start = getComputedStyle(el).transform;
  const y = start === 'none' ? 0 : new DOMMatrixReadOnly(start).m42;
  const away = `translateY(${-COIN * 2}px) scale(0.85)`;
  const frames: Keyframe[] = calm
    ? [{ transform: start === 'none' ? '' : start }, { transform: away }]
    : [{ transform: start === 'none' ? '' : start }, { offset: 0.3, transform: `translateY(${y + 8}px) scale(1.12)`, easing: 'cubic-bezier(0.5, 0, 0.7, 0.4)' }, { transform: away }];
  const leave = el.animate(frames, { duration: calm ? 200 : 380, easing: 'cubic-bezier(0.4, 0, 0.6, 1)', fill: 'forwards' }).finished.catch(() => undefined);
  // The glint starts as the coin passes the chip on its way up.
  await new Promise((r) => setTimeout(r, calm ? 0 : 240));
  const chip = document.querySelector<HTMLElement>('[data-price-chip]');
  // It swells by a few pixels, however wide it is (the lock screen's chart is as wide as the window).
  const swell = chip === null ? 1 : 1 + Math.min(0.06, 8 / Math.max(1, chip.offsetWidth));
  const glint = chip
    ?.animate(
      calm
        ? [{ borderColor: '#f7931a' }, { borderColor: '' }]
        : [
            { borderColor: '#f7931a', boxShadow: '0 0 0 0 rgb(247 147 26 / 0.65)', transform: `scale(${swell})` },
            { borderColor: '', boxShadow: '0 0 0 12px rgb(247 147 26 / 0)', transform: 'scale(1)' },
          ],
      { duration: 650, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
    )
    .finished.catch(() => undefined);
  await Promise.all([leave, glint]);
  el.style.visibility = 'hidden';
}
