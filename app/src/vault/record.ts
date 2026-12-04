/** The `vault` record kept in IndexedDB: public metadata and wrapped keys only. Binary fields are base64url. */

export const RECORD_KEY = 'vault';
/**
 * Bumped when the record's shape changes; an older record is treated as no vault on this device (and
 * its outbox is lost). New fields are therefore added as optional instead, as `keyCheck` was.
 */
export const RECORD_FORMAT = 2;

/**
 * A data key delivered to a passkey for one epoch (ephemeral ECDH public key + wrapped DK). With
 * `kemCiphertext` it is a v3 (hybrid ECDH + ML-KEM) delivery. Optional: no format change.
 */
export interface StoredDelivery {
  readonly epoch: number;
  readonly ephemeralPublicKey: string;
  readonly kemCiphertext?: string;
  readonly wrappedDk: string;
}

export interface StoredCredential {
  readonly id: string;
  readonly prfSalt: string;
  /** The passkey's ECDH private key (PKCS#8), wrapped with its PRF KEK. */
  readonly wrappedPrivateKey: string;
  /** The passkey's ECDH public key (65 bytes, uncompressed). */
  readonly publicKey: string;
  /** The newest data-key delivery this device holds for the passkey. */
  readonly delivery: StoredDelivery;
  /** Protocol v3: the passkey's ML-KEM-1024 public key (1,568 bytes), its one key pair ever. Optional. */
  readonly kemPublicKey?: string;
  /** Its 64-byte seed, wrapped with the same PRF KEK as the ECDH key (`iv || ct+tag`, 92 bytes). */
  readonly wrappedKemSeed?: string;
}

/** The recovery code's wrapping of DK_version (version = epoch). */
export interface StoredRecovery {
  readonly version: number;
  readonly salt: string;
  readonly wrappedDk: string;
}

/**
 * A check of the data key of the newest epoch this device accepted (`keys.ts` `makeKeyCheck`): an
 * AES-GCM tag under that key, so a key offered later for that epoch can be compared with it. Every
 * path that adopts keys must chain back to it. Optional: records written before it existed have none,
 * and get one from the keys the device holds the next time it unlocks.
 */
export interface StoredKeyCheck {
  readonly epoch: number;
  /** `iv (12) || tag (16)`, base64url. */
  readonly check: string;
  /**
   * Set on a fresh device that trusted the server's newest key with nothing to compare it with. Until
   * a full sync shows the server's records open with the keys it got, it saves nothing.
   */
  readonly unconfirmed?: true;
}

export interface VaultRecord {
  readonly format: typeof RECORD_FORMAT;
  readonly vaultId: string;
  /** `null` on a device first unlocked with a synced passkey, or after the code was rotated elsewhere. */
  readonly recovery: StoredRecovery | null;
  /** Passkeys with PRF that can unlock this device. */
  readonly credentials: readonly StoredCredential[];
  /** The newest data-key epoch this device has heard of. */
  readonly epoch: number;
  /** The key check of the newest epoch whose key this device accepted (`null`: none yet). */
  readonly keyCheck: StoredKeyCheck | null;
  /**
   * The stored key check was damaged (not a valid check), so it was dropped: the next key this device
   * takes is `unconfirmed` (as on a fresh device) unless the recovery code proves it.
   */
  readonly keyCheckLost?: true;
  /**
   * Protocol v3: the first post-quantum epoch this device has seen (it opened a v3 delivery for it, or
   * made the switch). From then on it produces only v3 deliveries, refuses a v2 one for any epoch at or
   * after it, and registers no passkey without an ML-KEM key, whatever the server says. Optional.
   */
  readonly pqSince?: number;
  /** When post-quantum protection was turned on (the server's switch-over record, ms), for "On since"; shown only. Optional. */
  readonly pqSinceAt?: number;
  /** Epoch → that epoch's history (older data keys sealed under its key), as on the server. */
  readonly histories: Readonly<Record<string, string>>;
  /**
   * Epoch → device time (ms) when this device first heard of it. A blob of an older epoch whose
   * server key is stamped well after that moment can't come from an honest server (uploads under
   * an older epoch are refused once a newer one exists), so it is refused as a possible forgery
   * with a revoked key.
   */
  readonly learned: Readonly<Record<string, number>>;
  /** The recovery code was replaced on another device; this device dropped its copy of the old wrapping. */
  readonly recoveryChanged: boolean;
  /** A lock happened offline: end the server session the next time we are online. */
  readonly logoutPending: boolean;
  /** Last pulled server key. */
  readonly cursor: string | null;
  readonly origin: string;
}

const str = (v: unknown): v is string => typeof v === 'string';
const pos = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;

function parseDelivery(v: unknown): StoredDelivery | null {
  const o = v as Record<string, unknown> | null | undefined;
  if (!o || !pos(o.epoch) || !str(o.ephemeralPublicKey) || !str(o.wrappedDk)) return null;
  if (o.kemCiphertext === undefined) return { epoch: o.epoch, ephemeralPublicKey: o.ephemeralPublicKey, wrappedDk: o.wrappedDk };
  return str(o.kemCiphertext) ? { epoch: o.epoch, ephemeralPublicKey: o.ephemeralPublicKey, kemCiphertext: o.kemCiphertext, wrappedDk: o.wrappedDk } : null;
}

/** `iv (12) || tag (16)` in unpadded base64url: exactly 38 characters. */
const KEY_CHECK = /^[A-Za-z0-9_-]{37}[AQgw]$/;

/** `undefined`: no check stored (an older record); `null`: one was stored but is damaged. */
function parseKeyCheck(v: unknown): StoredKeyCheck | null | undefined {
  if (v === undefined || v === null) return undefined;
  const o = v as Record<string, unknown>;
  if (typeof o !== 'object' || !pos(o.epoch) || !str(o.check) || !KEY_CHECK.test(o.check)) return null;
  return o.unconfirmed === true ? { epoch: o.epoch, check: o.check, unconfirmed: true } : { epoch: o.epoch, check: o.check };
}

/** Validate a stored record (it may come from an older build or be damaged). */
export function parseRecord(v: unknown): VaultRecord | null {
  if (typeof v !== 'object' || v === null) return null;
  const r = v as Record<string, unknown>;
  if (r.format !== RECORD_FORMAT || !str(r.vaultId) || !Array.isArray(r.credentials) || !pos(r.epoch)) return null;
  const rec = r.recovery as Record<string, unknown> | null | undefined;
  const recovery = rec && pos(rec.version) && str(rec.salt) && str(rec.wrappedDk) ? { version: rec.version, salt: rec.salt, wrappedDk: rec.wrappedDk } : null;
  const credentials = (r.credentials as unknown[]).flatMap((c) => {
    const o = c as Record<string, unknown> | null;
    const delivery = parseDelivery(o?.delivery);
    if (!(o && str(o.id) && str(o.prfSalt) && str(o.wrappedPrivateKey) && str(o.publicKey) && delivery)) return [];
    const base = { id: o.id, prfSalt: o.prfSalt, wrappedPrivateKey: o.wrappedPrivateKey, publicKey: o.publicKey, delivery };
    // Both ML-KEM fields or neither (one without the other is damage: the key is fetched again).
    return [str(o.kemPublicKey) && str(o.wrappedKemSeed) ? { ...base, kemPublicKey: o.kemPublicKey, wrappedKemSeed: o.wrappedKemSeed } : base];
  });
  const learned: Record<string, number> = {};
  if (typeof r.learned === 'object' && r.learned !== null) {
    for (const [k, t] of Object.entries(r.learned as Record<string, unknown>)) if (/^[1-9]\d*$/.test(k) && typeof t === 'number' && Number.isFinite(t)) learned[k] = t;
  }
  const keyCheck = parseKeyCheck(r.keyCheck);
  const keyCheckLost = keyCheck === null || (keyCheck === undefined && r.keyCheckLost === true);
  const histories: Record<string, string> = {};
  if (typeof r.histories === 'object' && r.histories !== null) {
    for (const [k, h] of Object.entries(r.histories as Record<string, unknown>)) if (/^[1-9]\d*$/.test(k) && str(h)) histories[k] = h;
  }
  return {
    format: RECORD_FORMAT,
    vaultId: r.vaultId,
    recovery,
    credentials,
    epoch: r.epoch,
    keyCheck: keyCheck ?? null,
    ...(keyCheckLost ? { keyCheckLost: true as const } : {}),
    ...(pos(r.pqSince) ? { pqSince: r.pqSince } : {}),
    ...(pos(r.pqSinceAt) ? { pqSinceAt: r.pqSinceAt } : {}),
    histories,
    learned,
    recoveryChanged: r.recoveryChanged === true,
    logoutPending: r.logoutPending === true,
    cursor: str(r.cursor) ? r.cursor : null,
    origin: str(r.origin) ? r.origin : '',
  };
}
