import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import { useLedger } from '../data/ledger-provider.tsx';
import { usePrice } from '../data/price-provider.tsx';
import { reloadIfNewer } from '../register-sw.ts';
import { useVaultOptional } from '../data/vault-provider.tsx';
import { prefersReducedMotion } from './motion.ts';
import { confirmHaptic } from './haptics.ts';
import { BitcoinLogo } from './bitcoin-logo.tsx';

const THRESHOLD = 64;
const MAX_PULL = 96;
const PULL_TICK_MS = 25;
type Phase = 'idle' | 'pulling' | 'ready' | 'checking' | 'updating' | 'done' | 'closing';
const COIN = 40;
/**
 * The coin's top: off the top of the screen at rest, sliding down as you pull, and past the header (its price chip
 * ends at 64px) by the time letting go will refresh, so it waits below the price, not over it.
 */
const coinY = (pull: number) => -COIN - 4 + pull * 1.75;

/**
 * Phone only: Chrome's own pull-to-refresh is switched off (`overscroll-behavior-y: contain`, it reloads the page and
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
 */
export function PullToSync() {
  const vault = useVaultOptional();
  const { isDemo } = useLedger();
  const { refresh: refreshPrice } = usePrice();
  const { pathname } = useLocation();
  const [phase, setPhase] = useState<Phase>('idle');
  const [pull, setPull] = useState(0);
  // Every screen under the header; /log only opens the Log sheet, which keeps its own drags.
  const enabled = pathname !== '/log';
  const state = useRef({ y0: 0, x0: 0, on: false, pull: 0, phase: 'idle' as Phase });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const coin = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!enabled) return;
    let gone = false;
    const s = state.current;
    const set = (p: Phase) => {
      s.phase = p;
      setPhase(p);
    };
    const own = (t: EventTarget | null) => t instanceof Element && t.closest('[role="dialog"], [role="slider"], input[type="range"], [data-no-pull]') !== null;
    const onStart = (e: TouchEvent) => {
      const t = e.touches[0];
      s.on = false;
      if (e.touches.length !== 1 || t === undefined || s.phase === 'checking' || s.phase === 'updating' || window.scrollY > 0 || document.querySelector('[role="dialog"]') !== null || own(e.target)) return;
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
        if (s.pull > 0) {
          s.pull = 0;
          setPull(0);
          set('closing');
          timer.current = setTimeout(() => set('idle'), 200);
        }
        if (dy <= 0) s.on = dy === 0;
        return;
      }
      // The pull owns this gesture: no page scroll while the coin follows the finger, either way.
      if (e.cancelable) e.preventDefault();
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
        s.pull = 0;
        setPull(0);
        set('closing');
        timer.current = setTimeout(() => set('idle'), 200);
        return;
      }
      set('checking');
      setPull(THRESHOLD);
      void (async () => {
        refreshPrice();
        if (vault !== null && !isDemo) {
          await vault.sync().catch(() => undefined);
          // A newer version of the app is out: load it (signing in again), as refreshing the page would.
          if (await reloadIfNewer(vault, 'asked')) {
            set('updating');
            return;
          }
        }
        else await new Promise((r) => setTimeout(r, 600));
        if (gone) return;
        set('done');
        await landCoin(coin.current);
        if (gone) return;
        setPull(0);
        set('idle');
      })();
    };
    // The blocking touchmove listener only while at the top (the browser decides at touchstart whether to wait for it).
    let blocking = false;
    const onScroll = () => {
      const atTop = window.scrollY <= 0;
      if (atTop === blocking || s.on) return;
      blocking = atTop;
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
      window.removeEventListener('touchend', onEnd);
      window.removeEventListener('touchcancel', onEnd);
      gone = true;
      if (timer.current !== null) clearTimeout(timer.current);
    };
  }, [enabled, vault, isDemo, refreshPrice]);

  if (!enabled || phase === 'idle') return null;
  const calm = prefersReducedMotion();
  const text = phase === 'checking' ? 'Refreshing…' : phase === 'updating' ? 'Opening the new version…' : phase === 'done' ? 'Up to date' : phase === 'ready' ? 'Let go to refresh' : 'Pull to refresh';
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
          transition: calm || dragging ? 'none' : 'transform 240ms cubic-bezier(0.3, 1.3, 0.5, 1)',
        }}
      >
        <span
          className={`block rounded-full transition-[filter] duration-150 ${busy && !calm ? 'animate-coin-spin' : ''}`}
          style={{
            width: COIN,
            height: COIN,
            filter: ready ? 'drop-shadow(0 0 10px rgb(247 147 26 / 0.75))' : 'drop-shadow(0 4px 10px rgb(247 147 26 / 0.35))',
            transform: busy || calm ? undefined : `rotateY(${pull * 5.6}deg)`,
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
  const glint = document
    .querySelector<HTMLElement>('[data-price-chip]')
    ?.animate(
      calm
        ? [{ borderColor: '#f7931a' }, { borderColor: '' }]
        : [
            { borderColor: '#f7931a', boxShadow: '0 0 0 0 rgb(247 147 26 / 0.65)', transform: 'scale(1.06)' },
            { borderColor: '', boxShadow: '0 0 0 12px rgb(247 147 26 / 0)', transform: 'scale(1)' },
          ],
      { duration: 650, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
    )
    .finished.catch(() => undefined);
  await Promise.all([leave, glint]);
  el.style.visibility = 'hidden';
}
