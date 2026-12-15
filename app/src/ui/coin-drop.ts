/**
 * Lets a refresh button bring the pull-to-refresh coin down (`PullToSync`, the only one on screen, says how). With a mouse
 * there is nothing to pull, so the button is where the coin is seen; on a touch screen the pull has it and the button
 * only turns its icon.
 */
let drop: (() => void) | null = null;

/** `PullToSync` while it is on screen. Returns the way to take it back. */
export function onCoinDrop(fn: () => void): () => void {
  drop = fn;
  return () => {
    if (drop === fn) drop = null;
  };
}

/** Call right after asking for the price: the coin spins until the answer is in. Nothing on a touch screen. */
export function dropCoin(): void {
  if (typeof window.matchMedia === 'function' && window.matchMedia('(hover: hover) and (pointer: fine)').matches) drop?.();
}
