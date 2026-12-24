/** Errors the vault raises for the UI. Lower layers raise `ApiError`, `PasskeyError`, `RecoveryCodeError`, `KeyError` and `SealError`. */

export type VaultErrorCode =
  /** The action needs an unlocked vault. */
  | 'locked'
  /** No vault on this device yet (create one or restore with the recovery code). */
  | 'no-vault'
  /** This device already holds a vault. */
  | 'vault-exists'
  /** The server already belongs to a vault: restore instead of creating. */
  | 'already-claimed'
  | 'wrong-setup-code'
  /** The code is well-formed (its check passed) but doesn't open this vault, or was replaced. */
  | 'wrong-recovery-code'
  /** The server's vault is not the one stored on this device. */
  | 'vault-mismatch'
  /** The server rejected the passkey. */
  | 'passkey-rejected'
  /** The passkey or browser has no PRF: unlock with the recovery code on this device. */
  | 'prf-unavailable'
  /**
   * The passkey that is already on this device (synced from another device) signed in, but gives
   * no PRF output, so it can't unlock records here.
   */
  | 'synced-passkey-no-prf'
  /** No passkey on this device can unlock offline. */
  | 'no-passkey'
  /** Passkeys are not available in this browser. */
  | 'passkeys-unsupported'
  | 'offline'
  /** The server did not answer in time (it may be slow, or the connection stalled). */
  | 'timeout'
  /** The passkey prompt never answered (the browser showed nothing, or it was left open too long). */
  | 'passkey-timeout'
  /** This attempt was abandoned: a newer unlock started, or the person pressed "Try again". Not an error to show. */
  | 'aborted'
  /** On-device storage (IndexedDB) is held by another window of this app, or did not answer. */
  | 'storage-blocked'
  /** The server needs a fresh sign-in (call `connect()`). */
  | 'needs-session'
  /**
   * The recovery code was replaced on another device and this device was unlocked with the old one:
   * it can still read, but can't write until unlocked with the new code or a passkey.
   */
  | 'recovery-code-changed'
  /**
   * The server offered a data key that does not chain back to the keys this device already holds
   * (or, on a new device, its records don't open with the key it got). The device kept its old keys
   * and saves nothing under the offered one: someone may have tampered with the server's storage.
   */
  | 'untrusted-key'
  /**
   * Post-quantum protection (protocol v3) needs ML-KEM, which this browser's Web Crypto lacks (today:
   * Safari, every iPhone and iPad browser, Firefox). Unlock with the recovery code, or use Chrome.
   */
  | 'pq-unsupported'
  /**
   * A newer data key was delivered post-quantum, and this session was unlocked before its passkey had
   * an ML-KEM key here: unlocking again (one passkey prompt) loads it.
   */
  | 'unlock-again'
  /** Turning on post-quantum protection needs every passkey's ML-KEM key in place: unlock once with each passkey in Chrome. */
  | 'pq-not-ready'
  /** The pasted text is not a pairing code for the inbox. */
  | 'bad-pairing-code'
  /** An active sender already has this name: turn it off first. */
  | 'sender-name-taken'
  /** Ten senders are on already. */
  | 'sender-limit'
  /** This sender was paired before (its code works once): make a new pairing code. */
  | 'sender-used'
  /** Stored entries can't be removed: the ledger is append-only. */
  | 'append-only'
  /** The server answered with something the protocol doesn't allow. */
  | 'server';

export class VaultError extends Error {
  override readonly name = 'VaultError';
  constructor(readonly code: VaultErrorCode, message?: string, options?: { cause?: unknown }) {
    super(message ?? `vault: ${code}`, options);
  }
}
