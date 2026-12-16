/**
 * Lets a refresh button bring the pull-to-refresh coin down (`PullToSync`, the only one on screen, says how), so
 * refreshing looks the same whether you pull or press.
 */
let drop: (() => void) | null = null;

/** `PullToSync` while it is on screen. Returns the way to take it back. */
export function onCoinDrop(fn: () => void): () => void {
  drop = fn;
  return () => {
    if (drop === fn) drop = null;
  };
}

/** Call right after asking for the price: the coin spins until the answer is in. */
export function dropCoin(): void {
  drop?.();
}
