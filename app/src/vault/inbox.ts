/**
 * The inbox for proposed entries, app side (docs/sync-protocol.md, "Inbox"): pair a sender, list and open
 * what it sent. Everything the server says is checked: a sender must be vouched for under the current data key, and
 * an item must be signed by that sender and open with the inbox key. The vault passes in the current data key.
 */
import { ApiError, type ApiClient, type InboxKeyJSON, type InboxListing, type InboxSenderJSON } from './api.ts';
import { fromBase64Url, fromUtf8, toBase64Url, type Bytes } from './bytes.ts';
import { VaultError } from './errors.ts';
import { bindSender, confirmationCode, createInboxKey, InboxError, itemIdOf, openInboxKey, openItem, parsePairingCode, verifySender, type InboxItemBody, type InboxScope } from './inbox-crypto.ts';

export interface InboxContext {
  readonly vaultId: string;
  /** The current epoch and its data key: nothing older counts. */
  readonly epoch: number;
  readonly dk: CryptoKey;
  /** Older epochs' data keys, only to check who a paused sender is. */
  readonly keys: ReadonlyMap<number, CryptoKey>;
  readonly api: ApiClient;
}

export interface InboxSender {
  readonly id: string;
  readonly label: string;
  /** When it was paired (ISO, the server's clock). */
  readonly pairedAt: string;
  /** Paused: the recovery code was replaced since, so it must be paired again. */
  readonly paused: boolean;
  /** What its owner compares when pairing. Null while paused. */
  readonly code: string | null;
}

export interface InboxMessage {
  /** The item's id (checked against its contents before it is opened). */
  readonly id: string;
  readonly senderId: string;
  readonly senderLabel: string;
  readonly receivedAt: string;
  /** The proposal as sent (JSON, not yet checked), or null when the item could not be opened. */
  readonly proposal: unknown;
}

export interface InboxContents {
  readonly senders: readonly InboxSender[];
  /** Oldest first. */
  readonly messages: readonly InboxMessage[];
}

/** How many the server takes at once (worker/src/inbox.ts). */
const MAX_SENDERS = 10;

interface OpenKey {
  readonly version: number;
  readonly publicKey: Bytes;
  readonly privateKey: CryptoKey;
}

/** The server's current inbox key, if a holder of the current data key made it. */
async function openKey(ctx: InboxContext, key: InboxKeyJSON | null): Promise<OpenKey | null> {
  if (key === null || key.epoch !== ctx.epoch) return null;
  try {
    const publicKey = fromBase64Url(key.publicKey);
    return { version: key.version, publicKey, privateKey: await openInboxKey(ctx.dk, ctx.vaultId, key.version, key.epoch, publicKey, fromBase64Url(key.wrappedPrivateKey)) };
  } catch {
    return null;
  }
}

/** Is this sender vouched for under the data key of the epoch it names? */
async function vouched(ctx: InboxContext, s: InboxSenderJSON): Promise<boolean> {
  const dk = s.epoch === ctx.epoch ? ctx.dk : ctx.keys.get(s.epoch);
  if (dk === undefined) return false;
  try {
    return await verifySender(dk, { vaultId: ctx.vaultId, keyVersion: s.keyVersion, senderId: s.id }, s.epoch, s.label, fromBase64Url(s.publicKey), fromBase64Url(s.binding));
  } catch {
    return false;
  }
}

export async function readInbox(ctx: InboxContext, listing: InboxListing, revoked: ReadonlySet<string>): Promise<InboxContents> {
  const key = await openKey(ctx, listing.key);
  const senders: InboxSender[] = [];
  const messages: InboxMessage[] = [];
  for (const s of listing.senders) {
    if (revoked.has(s.id)) continue;
    if (s.epoch < ctx.epoch) {
      if (await vouched(ctx, s)) senders.push({ id: s.id, label: s.label, pairedAt: s.createdAt, paused: true, code: null });
      continue;
    }
    // Not vouched for: planted in storage, or from an epoch this device doesn't know yet. Never shown as a sender.
    if (key === null || s.keyVersion !== key.version || !(await vouched(ctx, s))) continue;
    const scope: InboxScope = { vaultId: ctx.vaultId, keyVersion: s.keyVersion, senderId: s.id };
    const publicKey = fromBase64Url(s.publicKey);
    senders.push({ id: s.id, label: s.label, pairedAt: s.createdAt, paused: false, code: await confirmationCode(scope, s.label, key.publicKey, publicKey) });
    for (const item of listing.items) {
      if (item.sender !== s.id) continue;
      messages.push({ senderId: s.id, senderLabel: s.label, receivedAt: item.receivedAt, ...(await openOne(item, scope, publicKey, key)) });
    }
  }
  messages.sort((a, b) => (a.receivedAt < b.receivedAt ? -1 : a.receivedAt > b.receivedAt ? 1 : 0));
  return { senders, messages };
}

async function openOne(item: InboxListing['items'][number], scope: InboxScope, senderPublic: Bytes, key: OpenKey): Promise<{ id: string; proposal: unknown }> {
  try {
    // The body is as the server gave it: `openItem` checks every field.
    const body = item.body as InboxItemBody;
    if ((await itemIdOf(fromBase64Url(body.ciphertext))) !== item.id) return { id: item.id, proposal: null };
    const plain = await openItem(body, scope, senderPublic, key.privateKey, key.publicKey);
    return { id: item.id, proposal: JSON.parse(fromUtf8(plain)) as unknown };
  } catch {
    return { id: item.id, proposal: null };
  }
}

/** Reads a pasted pairing code. Throws `VaultError('bad-pairing-code')`. */
export async function readPairingCode(text: string): Promise<{ label: string; senderId: string; publicKey: Bytes }> {
  try {
    return await parsePairingCode(text);
  } catch (e) {
    if (e instanceof InboxError) throw new VaultError('bad-pairing-code', undefined, { cause: e });
    throw e;
  }
}

/**
 * Pair a sender: vouch for its key under the current data key, making the inbox key first if there is none the
 * current data key opens. Returns the code the owner gives back to the sender.
 */
export async function pairSender(ctx: InboxContext, text: string, revoked: ReadonlySet<string>): Promise<InboxSender> {
  const { label, senderId, publicKey } = await readPairingCode(text);
  if (revoked.has(senderId)) throw new VaultError('sender-used', 'this sender was turned off');
  let listing = await ctx.api.inbox();
  const active = (await readInbox(ctx, { ...listing, items: [] }, revoked)).senders.filter((s) => !s.paused);
  if (active.some((s) => s.label.toLowerCase() === label.toLowerCase())) throw new VaultError('sender-name-taken');
  // Senders from before a new recovery code are dead for good: free their places.
  for (const s of listing.senders) if (s.epoch < ctx.epoch) await ctx.api.inboxRevoke(s.id).catch(() => undefined);

  if (listing.senders.filter((s) => s.epoch >= ctx.epoch).length >= MAX_SENDERS) throw new VaultError('sender-limit');

  let key = await openKey(ctx, listing.key);
  if (key === null) {
    const version = (listing.key?.version ?? 0) + 1;
    const made = await createInboxKey(ctx.dk, ctx.vaultId, version, ctx.epoch);
    try {
      await ctx.api.inboxCreateKey({ version, epoch: ctx.epoch, publicKey: toBase64Url(made.publicKey), wrappedPrivateKey: toBase64Url(made.wrappedPrivateKey) });
    } catch (e) {
      // Another device made one at the same moment: use that one, if it opens.
      if (!(e instanceof ApiError && e.kind === 'conflict')) throw e;
    }
    listing = await ctx.api.inbox();
    key = await openKey(ctx, listing.key);
    if (key === null) throw new VaultError('server', 'the inbox key on the server is not one this vault made');
  }

  const scope: InboxScope = { vaultId: ctx.vaultId, keyVersion: key.version, senderId };
  const binding = await bindSender(ctx.dk, scope, ctx.epoch, label, publicKey);
  try {
    await ctx.api.inboxPair({ senderId, publicKey: toBase64Url(publicKey), label, epoch: ctx.epoch, keyVersion: key.version, binding: toBase64Url(binding) });
  } catch (e) {
    if (e instanceof ApiError && e.kind === 'conflict') throw new VaultError('sender-used', undefined, { cause: e });
    throw e;
  }
  return { id: senderId, label, pairedAt: new Date().toISOString(), paused: false, code: await confirmationCode(scope, label, key.publicKey, publicKey) };
}
