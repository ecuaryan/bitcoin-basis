/**
 * Cryptography of the inbox for proposed entries, exactly as docs/sync-protocol.md, "Inbox".
 *
 * Used by the app (opens) and by `tools/inbox.mjs` (seals), which Node runs straight from this file: keep it
 * to erasable TypeScript and to imports from `bytes.ts` only.
 *
 * - The inbox key is an ECDH P-256 pair. Its private key is sealed under the data key of its epoch.
 * - A sender has an ECDSA P-256 pair. The app vouches for its public key with a binding under the data key.
 * - An item is sealed to the inbox key with a fresh ECDH key, then signed by the sender.
 */
import { concatBytes, fromBase64Url, fromUtf8, randomBytes, toBase64Url, toHex, utf8, wipe, type Bytes } from './bytes.ts';

const INBOX_KEY_AAD = 'bitcoin-basis/inbox/key/v1';
const SENDER_ID_PREFIX = 'bitcoin-basis/inbox/sender-id/v1|';
const SENDER_AAD = 'bitcoin-basis/inbox/sender/v1';
const PAIR_PREFIX = 'bitcoin-basis/inbox/pair/v1';
const ITEM_AAD = 'bitcoin-basis/inbox/item/v1';
const SIGNATURE_PREFIX = 'bitcoin-basis/inbox/sig/v1';
const INFO_INBOX_KEK = 'bitcoin-basis/kek/inbox/v1';
const PAIRING_CODE = 'bbpair1';

const ECDH: EcKeyImportParams = { name: 'ECDH', namedCurve: 'P-256' };
const ECDSA: EcKeyImportParams = { name: 'ECDSA', namedCurve: 'P-256' };
const SIGN: EcdsaParams = { name: 'ECDSA', hash: 'SHA-256' };
const IV = 12;
const TAG = 16;
const POINT = 65;
const SIGNATURE = 64;
/** Padded sizes of a proposal. */
export const ITEM_BUCKETS: readonly number[] = [1024, 4096, 16384];
export const SENDER_LABEL = /^[A-Za-z0-9._-](?:[A-Za-z0-9 ._-]{0,38}[A-Za-z0-9._-])?$/;

export type InboxErrorCode = 'malformed' | 'too-large' | 'bad-signature' | 'open-failed';

export class InboxError extends Error {
  override readonly name = 'InboxError';
  readonly code: InboxErrorCode;
  constructor(code: InboxErrorCode, message?: string) {
    super(message ?? `inbox: ${code}`);
    this.code = code;
  }
}

/** An item as posted and stored (binary fields base64url). */
export interface InboxItemBody {
  readonly v: 1;
  readonly sender: string;
  readonly keyVersion: number;
  readonly ephemeralPublicKey: string;
  readonly iv: string;
  readonly ciphertext: string;
  readonly signature: string;
}

/** Which inbox key an item or sender belongs to. */
export interface InboxScope {
  readonly vaultId: string;
  readonly keyVersion: number;
  readonly senderId: string;
}

// `|` separates fields, so no field may contain it (base64url ids, checked labels and integers never do).
function field(value: string | number): string {
  const text = String(value);
  if (text === '' || text.includes('|')) throw new InboxError('malformed', 'bad field');
  return text;
}
const transcript = (...fields: readonly (string | number)[]): string => fields.map(field).join('|');

async function sha256(data: Bytes): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', data));
}

function decode(text: string, size: number): Bytes {
  let out: Bytes;
  try {
    out = fromBase64Url(text);
  } catch {
    throw new InboxError('malformed', 'bad base64url');
  }
  if (out.length !== size) throw new InboxError('malformed', 'wrong size');
  return out;
}

// --- Inbox key -----------------------------------------------------------------------------------

function inboxKeyAad(vaultId: string, version: number, epoch: number, publicKey: Bytes): Bytes {
  return concatBytes(utf8(`${transcript(INBOX_KEY_AAD, vaultId, version, epoch)}|`), publicKey);
}

/** A new inbox key, its private key already sealed under `dk` (the current epoch's data key). */
export async function createInboxKey(dk: CryptoKey, vaultId: string, version: number, epoch: number): Promise<{ publicKey: Bytes; wrappedPrivateKey: Bytes }> {
  const pair = await crypto.subtle.generateKey(ECDH, true, ['deriveBits']);
  const publicKey = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  try {
    const iv = randomBytes(IV);
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: inboxKeyAad(vaultId, version, epoch, publicKey) }, dk, pkcs8);
    return { publicKey, wrappedPrivateKey: concatBytes(iv, new Uint8Array(ct)) };
  } finally {
    wipe(pkcs8);
  }
}

/** The inbox private key, non-extractable. Opening it proves a holder of `dk` made this pair. */
export async function openInboxKey(dk: CryptoKey, vaultId: string, version: number, epoch: number, publicKey: Bytes, wrapped: Bytes): Promise<CryptoKey> {
  let pkcs8: Bytes | null = null;
  try {
    const aad = inboxKeyAad(vaultId, version, epoch, publicKey);
    pkcs8 = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: wrapped.slice(0, IV), additionalData: aad }, dk, wrapped.slice(IV)));
    return await crypto.subtle.importKey('pkcs8', pkcs8, ECDH, false, ['deriveBits']);
  } catch {
    throw new InboxError('open-failed', 'inbox key');
  } finally {
    wipe(pkcs8);
  }
}

// --- Senders -------------------------------------------------------------------------------------

/** The id names exactly one key: 16 bytes of its hash, base64url. */
export async function senderIdOf(publicKey: Bytes): Promise<string> {
  return toBase64Url((await sha256(concatBytes(utf8(SENDER_ID_PREFIX), publicKey))).slice(0, 16));
}

function senderAad(scope: InboxScope, epoch: number, label: string, publicKey: Bytes): Bytes {
  if (!SENDER_LABEL.test(label)) throw new InboxError('malformed', 'bad label');
  return concatBytes(utf8(`${transcript(SENDER_AAD, scope.vaultId, scope.senderId, epoch, scope.keyVersion, label)}|`), publicKey);
}

/** `iv || tag` under the data key: a key holder vouches for this sender. */
export async function bindSender(dk: CryptoKey, scope: InboxScope, epoch: number, label: string, publicKey: Bytes): Promise<Bytes> {
  const iv = randomBytes(IV);
  const tag = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: senderAad(scope, epoch, label, publicKey) }, dk, new Uint8Array(0));
  return concatBytes(iv, new Uint8Array(tag));
}

export async function verifySender(dk: CryptoKey, scope: InboxScope, epoch: number, label: string, publicKey: Bytes, binding: Bytes): Promise<boolean> {
  if (binding.length !== IV + TAG || publicKey.length !== POINT) return false;
  try {
    if ((await senderIdOf(publicKey)) !== scope.senderId) return false;
    await crypto.subtle.decrypt({ name: 'AES-GCM', iv: binding.slice(0, IV), additionalData: senderAad(scope, epoch, label, publicKey) }, dk, binding.slice(IV));
    return true;
  } catch {
    return false;
  }
}

// --- Pairing -------------------------------------------------------------------------------------

export function formatPairingCode(label: string, publicKey: Bytes): string {
  if (!SENDER_LABEL.test(label)) throw new InboxError('malformed', 'bad label');
  return `${PAIRING_CODE}:${toBase64Url(utf8(label))}:${toBase64Url(publicKey)}`;
}

/** Reads a pasted pairing code (spaces and line breaks from the paste ignored), checking the key is a real P-256 point. */
export async function parsePairingCode(text: string): Promise<{ label: string; publicKey: Bytes; senderId: string }> {
  const [kind, name, key, extra] = text.replace(/\s+/g, '').split(':');
  if (kind !== PAIRING_CODE || name === undefined || key === undefined || extra !== undefined) throw new InboxError('malformed', 'not a pairing code');
  let label: string;
  try {
    label = fromUtf8(fromBase64Url(name));
  } catch {
    throw new InboxError('malformed', 'bad label');
  }
  if (!SENDER_LABEL.test(label)) throw new InboxError('malformed', 'bad label');
  const publicKey = decode(key, POINT);
  try {
    await crypto.subtle.importKey('raw', publicKey, ECDSA, false, ['verify']);
  } catch {
    throw new InboxError('malformed', 'bad public key');
  }
  return { label, publicKey, senderId: await senderIdOf(publicKey) };
}

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** 80 bits both sides compute, so a server that swapped the inbox key or the sender is noticed. `ABCD-EFGH-…` */
export async function confirmationCode(scope: InboxScope, label: string, inboxPublicKey: Bytes, senderPublicKey: Bytes): Promise<string> {
  const head = utf8(`${transcript(PAIR_PREFIX, scope.vaultId, scope.keyVersion, scope.senderId, label)}|`);
  const hash = await sha256(concatBytes(head, inboxPublicKey, senderPublicKey));
  let acc = 0;
  let bits = 0;
  let out = '';
  for (const byte of hash.slice(0, 10)) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += BASE32.charAt((acc >>> bits) & 31);
    }
    acc &= (1 << bits) - 1;
  }
  return (out.match(/.{4}/g) as string[]).join('-');
}

// --- Items ---------------------------------------------------------------------------------------

function pad(plain: Bytes): Bytes {
  const size = ITEM_BUCKETS.find((b) => plain.length + 1 <= b);
  if (size === undefined) throw new InboxError('too-large');
  const out = new Uint8Array(size);
  out.set(plain);
  out[plain.length] = 0x80;
  return out;
}

function unpad(padded: Bytes): Bytes {
  let i = padded.length - 1;
  while (i >= 0 && padded[i] === 0) i--;
  if (padded[i] !== 0x80) throw new InboxError('malformed', 'bad padding');
  return padded.slice(0, i);
}

async function itemKey(privateKey: CryptoKey, peerPublic: Bytes, ephemeralPublic: Bytes, inboxPublic: Bytes): Promise<CryptoKey> {
  const peer = await crypto.subtle.importKey('raw', peerPublic, ECDH, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: peer }, privateKey, 256));
  try {
    const base = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
    const salt = await sha256(concatBytes(ephemeralPublic, inboxPublic));
    return await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: utf8(INFO_INBOX_KEK) }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  } finally {
    wipe(shared);
  }
}

const itemAad = (s: InboxScope): Bytes => utf8(transcript(ITEM_AAD, s.vaultId, s.keyVersion, s.senderId));

/** What the sender signs and the server and the app check. */
export function signedBytes(s: InboxScope, ephemeralPublic: Bytes, iv: Bytes, ciphertext: Bytes): Bytes {
  return concatBytes(utf8(`${transcript(SIGNATURE_PREFIX, s.vaultId, s.keyVersion, s.senderId)}|`), ephemeralPublic, iv, ciphertext);
}

/** Seal a proposal to the inbox key and sign it. */
export async function sealItem(plain: Bytes, scope: InboxScope, inboxPublic: Bytes, signingKey: CryptoKey): Promise<InboxItemBody> {
  const ephemeral = await crypto.subtle.generateKey(ECDH, false, ['deriveBits']);
  const ephemeralPublic = new Uint8Array(await crypto.subtle.exportKey('raw', ephemeral.publicKey));
  const key = await itemKey(ephemeral.privateKey, inboxPublic, ephemeralPublic, inboxPublic);
  const iv = randomBytes(IV);
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: itemAad(scope) }, key, pad(plain)));
  const signature = new Uint8Array(await crypto.subtle.sign(SIGN, signingKey, signedBytes(scope, ephemeralPublic, iv, ciphertext)));
  return {
    v: 1,
    sender: scope.senderId,
    keyVersion: scope.keyVersion,
    ephemeralPublicKey: toBase64Url(ephemeralPublic),
    iv: toBase64Url(iv),
    ciphertext: toBase64Url(ciphertext),
    signature: toBase64Url(signature),
  };
}

/** Check the sender's signature, then open the item. `scope` and `senderPublic` come from the vouched-for sender, never from the item. */
export async function openItem(body: InboxItemBody, scope: InboxScope, senderPublic: Bytes, inboxPrivate: CryptoKey, inboxPublic: Bytes): Promise<Bytes> {
  if (body.v !== 1 || body.sender !== scope.senderId || body.keyVersion !== scope.keyVersion) throw new InboxError('malformed', 'not this sender');
  const ephemeralPublic = decode(body.ephemeralPublicKey, POINT);
  const iv = decode(body.iv, IV);
  const size = ITEM_BUCKETS.find((b) => Math.ceil(((b + TAG) * 4) / 3) === body.ciphertext.length);
  if (size === undefined) throw new InboxError('malformed', 'wrong size');
  const ciphertext = decode(body.ciphertext, size + TAG);
  const signature = decode(body.signature, SIGNATURE);
  let signed: boolean;
  try {
    const verifyKey = await crypto.subtle.importKey('raw', senderPublic, ECDSA, false, ['verify']);
    signed = await crypto.subtle.verify(SIGN, verifyKey, signature, signedBytes(scope, ephemeralPublic, iv, ciphertext));
  } catch {
    throw new InboxError('bad-signature');
  }
  if (!signed) throw new InboxError('bad-signature');
  let padded: Bytes;
  try {
    const key = await itemKey(inboxPrivate, ephemeralPublic, ephemeralPublic, inboxPublic);
    padded = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: itemAad(scope) }, key, ciphertext));
  } catch {
    throw new InboxError('open-failed');
  }
  return unpad(padded);
}

/** The server's name for an item: hex SHA-256 of its ciphertext. */
export async function itemIdOf(ciphertext: Bytes): Promise<string> {
  return toHex(await sha256(ciphertext));
}
