// Post-quantum epochs in storage (protocol v3, docs/sync-protocol.md), shared by delete-classic-deliveries.mjs
// and restore-backup.mjs: which recovery record turned it on, and which deliveries are the classic ones before it.

export const six = (n) => String(n).padStart(6, "0");
export const RECOVERY = /^recovery\/(\d{6})$/;
export const DELIVERY = /^epoch\/(\d{6})\/cred\/([^/]+)$/;

/** The epoch of a classic delivery that may go (`epoch/<e>/cred/<id>`, e < firstPq), else `null`. */
export function classicDeliveryEpoch(key, firstPq) {
  const m = DELIVERY.exec(key);
  if (m === null) return null;
  const e = Number(m[1]);
  return e >= 1 && e < firstPq ? e : null;
}

/** Recovery versions from a list of keys (relative to the vault root), highest first. */
export function recoveryVersions(keys) {
  return keys
    .map((k) => RECOVERY.exec(k))
    .filter((m) => m !== null)
    .map((m) => Number(m[1]))
    .filter((v) => v >= 1)
    .sort((a, b) => b - a);
}

/**
 * The current version and the first post-quantum epoch: walking down from the current recovery record while
 * each one below it also says `pq: true`. `firstPq` is `null` when the current record doesn't say it (off).
 * `versions` come from a listing; `readRecovery(v)` returns the parsed record and throws on any failure.
 * Anything unexpected aborts (nothing is deleted or skipped): a read error, a gap in the versions, or a
 * switch-over the walk doesn't agree with (`pqSince.version`, which the Worker writes into the switch-over
 * record and carries forward). A record tampered to drop `pq` could still move `firstPq` up, so every
 * delivery is also checked to be classic before it is deleted or skipped (`isClassicDelivery`).
 */
export async function postQuantumSince(versions, readRecovery) {
  if (versions.length === 0) return { current: null, firstPq: null };
  const [current, ...older] = versions;
  const top = await readRecovery(current);
  if (top?.pq !== true) return { current, firstPq: null };
  let first = current;
  for (const v of older) {
    if (v !== first - 1) throw new Error(`recovery/${six(first - 1)} is missing (a gap in the recovery records); nothing was changed`);
    if ((await readRecovery(v))?.pq !== true) break;
    first = v;
  }
  if (older.length === 0 && current > 1) throw new Error(`recovery/${six(current - 1)} is missing (a gap in the recovery records); nothing was changed`);
  const recorded = top.pqSince?.version;
  if (recorded !== undefined && recorded !== first) throw new Error(`the recovery records disagree on when post-quantum protection was turned on (version ${recorded} or ${first}); nothing was changed`);
  return { current, firstPq: first };
}

/** A stored delivery's body that is classic (v2): no `v: 3` and no ML-KEM ciphertext. */
export function isClassicDelivery(body) {
  return typeof body === "object" && body !== null && body.v !== 3 && body.kemCiphertext === undefined;
}
