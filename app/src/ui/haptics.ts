import { prefersReducedMotion } from './motion.ts';

/**
 * A light tap on phones that can vibrate (Android Chrome): 10 ms for a confirmed action such as a save; longer where it
 * must be felt mid-gesture (many Android motors barely register 10 ms). Only after the person has touched the page,
 * never under reduced motion, and silently nothing elsewhere.
 */
export function confirmHaptic(ms = 10): void {
  if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return;
  if (navigator.userActivation !== undefined && !navigator.userActivation.hasBeenActive) return;
  if (prefersReducedMotion()) return;
  try {
    navigator.vibrate(ms);
  } catch {
    // Some browsers throw instead of ignoring; a missing buzz is fine.
  }
}
