// The inbox for proposed entries (docs/sync-protocol.md, "Inbox"): a paired sender can add sealed
// items, only the owner's devices can open them. The Worker checks shapes, epochs and the sender's
// signature; it can't read an item or vouch for a sender (devices check the binding).
import { fromB64u, sha256, toB64u } from './crypto.ts';
import { fail, json, readJson } from './http.ts';
import { requireSession } from './session.ts';
import { currentEpoch, getJson, listAll, putNew, type Claimed, type Env } from './store.ts';
import { b64u, ecPublicKey, posInt } from './validate.ts';

type Ctx = { req: Request; env: Env; url: URL };

const MAX_JSON = 32 * 1024;
const IV = 12;
const TAG = 16;
/** Padded proposal sizes, sealed. */
const CIPHERTEXT_SIZES = new Set([1, 4, 16].map((kib) => kib * 1024 + TAG));
/** Paired senders at once, and items each may have waiting. */
const MAX_SENDERS = 10;
const MAX_PENDING = 20;
const LABEL = /^[A-Za-z0-9._-](?:[A-Za-z0-9 ._-]{0,38}[A-Za-z0-9._-])?$/;
const ITEM_ID = /^[0-9a-f]{64}$/;
const enc = new TextEncoder();

export interface InboxKey { epoch: number; publicKey: string; wrappedPrivateKey: string; createdAt: string }
export interface Sender { publicKey: string; label: string; epoch: number; keyVersion: number; binding: string; createdAt: string }

const keyKey = (version: number) => `inbox/key/${String(version).padStart(6, '0')}`;
const senderKey = (id: string) => `inbox/sender/${id}`;
const revokedSenderKey = (id: string) => `inbox/revoked/${id}`;
const itemKey = (sender: string, id: string) => `inbox/item/${sender}/${id}`;
const doneKey = (sender: string, id: string) => `inbox/done/${sender}/${id}`;

const senderId = (v: unknown): string => b64u(v, 16);
const itemId = (v: unknown): string => (typeof v === 'string' && ITEM_ID.test(v) ? v : fail(400));

const names = async (env: Env, prefix: string): Promise<string[]> => (await listAll(env.DATA, prefix)).map((o) => o.key.slice(prefix.length));

async function currentKey(env: Env): Promise<{ version: number; key: InboxKey } | null> {
  const last = (await names(env, 'inbox/key/')).at(-1);
  if (last === undefined) return null;
  return { version: Number(last), key: (await getJson<InboxKey>(env.DATA, `inbox/key/${last}`)) ?? fail(500) };
}

/** A sender's items that were neither saved nor discarded. */
async function pending(env: Env, sender: string): Promise<{ id: string; receivedAt: string }[]> {
  const prefix = `inbox/item/${sender}/`;
  const [items, done] = await Promise.all([listAll(env.DATA, prefix), names(env, `inbox/done/${sender}/`)]);
  const gone = new Set(done);
  return items.map((o) => ({ id: o.key.slice(prefix.length), receivedAt: o.uploaded.toISOString() })).filter((i) => !gone.has(i.id));
}

/** The sender's signature over the item, in the exact transcript of the protocol. */
async function signatureOk(sender: Sender, vault: string, body: { sender: string; keyVersion: number; ephemeralPublicKey: string; iv: string; ciphertext: string; signature: string }): Promise<boolean> {
  const parts = [enc.encode(`bitcoin-basis/inbox/sig/v1|${vault}|${body.keyVersion}|${body.sender}|`), ...[body.ephemeralPublicKey, body.iv, body.ciphertext].map((t) => fromB64u(t) as Uint8Array)];
  const data = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    data.set(p, at);
    at += p.length;
  }
  const key = await crypto.subtle.importKey('raw', fromB64u(sender.publicKey) as Uint8Array<ArrayBuffer>, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  return crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, fromB64u(body.signature) as Uint8Array<ArrayBuffer>, data);
}

/** `limit` is the Worker's per-IP rate limiter. */
export const inboxRoutes = (limit: (c: Ctx, group: string) => Promise<void>): Record<string, (c: Ctx) => Promise<Response>> => ({
  // For a paired sender's tool, which compares it with the confirmation code before trusting it.
  'GET /api/inbox/key': async (c) => {
    await limit(c, 'inbox');
    const meta = (await getJson<Claimed>(c.env.DATA, 'meta/claimed')) ?? fail(404);
    const current = (await currentKey(c.env)) ?? fail(404);
    return json({ vaultId: meta.vaultId, version: current.version, publicKey: current.key.publicKey });
  },

  'POST /api/inbox/key': async ({ req, env }) => {
    await requireSession(req, env, 'passkey');
    const body = await readJson(req, MAX_JSON);
    const version = posInt(body.version);
    const key = { epoch: posInt(body.epoch), publicKey: ecPublicKey(body.publicKey), wrappedPrivateKey: b64u(body.wrappedPrivateKey, [IV + 64 + TAG, IV + 256 + TAG]) };
    if (version !== ((await currentKey(env))?.version ?? 0) + 1 || key.epoch !== (await currentEpoch(env.DATA))) fail(409);
    await putNew(env.DATA, keyKey(version), JSON.stringify({ ...key, createdAt: new Date().toISOString() } satisfies InboxKey));
    return json({ version }, 201);
  },

  'POST /api/inbox/senders': async ({ req, env }) => {
    await requireSession(req, env, 'passkey');
    const body = await readJson(req, MAX_JSON);
    const id = senderId(body.senderId);
    const sender = { publicKey: ecPublicKey(body.publicKey), label: body.label, epoch: posInt(body.epoch), keyVersion: posInt(body.keyVersion), binding: b64u(body.binding, IV + TAG) };
    const { label } = sender;
    if (typeof label !== 'string' || !LABEL.test(label)) return fail(400);
    // The id names exactly one key.
    const point = fromB64u(sender.publicKey) as Uint8Array;
    const named = new Uint8Array([...enc.encode('bitcoin-basis/inbox/sender-id/v1|'), ...point]);
    if (toB64u((await sha256(named)).slice(0, 16)) !== id) fail(400);
    if (sender.epoch !== (await currentEpoch(env.DATA)) || sender.keyVersion !== (await currentKey(env))?.version) fail(409);
    const [ids, revoked] = await Promise.all([names(env, 'inbox/sender/'), names(env, 'inbox/revoked/')]);
    if (ids.filter((i) => !revoked.includes(i)).length >= MAX_SENDERS) fail(409);
    await putNew(env.DATA, senderKey(id), JSON.stringify({ ...sender, label, createdAt: new Date().toISOString() } satisfies Sender));
    return json({ senderId: id }, 201);
  },

  'POST /api/inbox/senders/revoke': async ({ req, env }) => {
    await requireSession(req, env, 'passkey');
    const id = senderId((await readJson(req, MAX_JSON)).senderId);
    if ((await env.DATA.head(senderKey(id))) === null) fail(404);
    await putNew(env.DATA, revokedSenderKey(id), '');
    return json({}, 201);
  },

  // The only write without a session: authenticated by the signature of a sender the owner paired.
  'POST /api/inbox/items': async (c) => {
    await limit(c, 'inbox');
    const { env } = c;
    const raw = await readJson(c.req, MAX_JSON);
    if (raw.v !== 1) fail(400);
    const body = {
      v: 1 as const, sender: senderId(raw.sender), keyVersion: posInt(raw.keyVersion), ephemeralPublicKey: ecPublicKey(raw.ephemeralPublicKey),
      iv: b64u(raw.iv, IV), ciphertext: b64u(raw.ciphertext, [Math.min(...CIPHERTEXT_SIZES), Math.max(...CIPHERTEXT_SIZES)]), signature: b64u(raw.signature, 64),
    };
    const ciphertext = fromB64u(body.ciphertext) as Uint8Array;
    if (!CIPHERTEXT_SIZES.has(ciphertext.length)) fail(400);
    const meta = (await getJson<Claimed>(env.DATA, 'meta/claimed')) ?? fail(401);
    const sender = (await getJson<Sender>(env.DATA, senderKey(body.sender))) ?? fail(401);
    if (sender.keyVersion !== body.keyVersion || !(await signatureOk(sender, meta.vaultId, body).catch(() => false))) fail(401);
    if ((await env.DATA.head(revokedSenderKey(body.sender))) !== null) fail(401);
    // Paused by a recovery-code rotation: no device would open it.
    if (sender.epoch !== (await currentEpoch(env.DATA))) fail(409);
    if ((await pending(env, body.sender)).length >= MAX_PENDING) fail(429);
    // Named by its ciphertext, so sending the same item again is a conflict, whatever its signature looks like.
    const id = [...(await sha256(ciphertext))].map((b) => b.toString(16).padStart(2, '0')).join('');
    await putNew(env.DATA, itemKey(body.sender, id), JSON.stringify(body));
    return json({ id }, 201);
  },

  // A record that can't be read (damaged, or planted in storage) is left out or sent as null, so it never hides the rest.
  'GET /api/inbox': async ({ req, env }) => {
    await requireSession(req, env, 'passkey');
    const read = <T>(key: string): Promise<T | null> => getJson<T>(env.DATA, key).catch(() => null);
    const [versions, ids, revoked] = await Promise.all([names(env, 'inbox/key/'), names(env, 'inbox/sender/'), names(env, 'inbox/revoked/')]);
    const last = versions.at(-1);
    const key = last === undefined ? null : { ...(await read<InboxKey>(`inbox/key/${last}`)), version: Number(last) };
    const active = ids.filter((id) => !revoked.includes(id));
    const senders = await Promise.all(active.map(async (id) => ({ ...(await read<Sender>(senderKey(id))), id })));
    const items = await Promise.all(active.map(async (sender) => Promise.all((await pending(env, sender)).map(async ({ id, receivedAt }) => ({ id, sender, receivedAt, body: await read<unknown>(itemKey(sender, id)) })))));
    return json({ key, senders, items: items.flat() });
  },

  'POST /api/inbox/done': async ({ req, env }) => {
    await requireSession(req, env, 'passkey');
    const body = await readJson(req, MAX_JSON);
    const sender = senderId(body.sender);
    const id = itemId(body.id);
    if ((await env.DATA.head(itemKey(sender, id))) === null) fail(404);
    await putNew(env.DATA, doneKey(sender, id), '');
    return json({}, 201);
  },
});
