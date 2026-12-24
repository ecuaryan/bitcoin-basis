// The inbox for proposed entries (docs/sync-protocol.md, "Inbox"), against the real Worker. Items are made by the
// same code the app and the sender's tool use, so the two sides are checked against each other.
import type { R2Bucket } from '@cloudflare/workers-types';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { fromBase64Url, toBase64Url, utf8 } from '../../app/src/vault/bytes.ts';
import { sealItem, senderIdOf, type InboxScope } from '../../app/src/vault/inbox-crypto.ts';
import { claimVault, Client, fakeEcKey, fakeRotation, startServer } from './harness.ts';

const server = startServer();
beforeAll(() => server.listen(), 60_000);
beforeEach(() => server.reset(), 60_000);
afterAll(() => server.close());

const env = () => server.getWorker<{ DATA: R2Bucket; BACKUP: R2Bucket }>().getEnv();
const keysUnder = async (prefix: string) => (await (await env()).DATA.list({ prefix })).objects.map((o) => o.key);
const rand = (n: number) => toBase64Url(crypto.getRandomValues(new Uint8Array(n)));

const inboxKey = async (version = 1, epoch = 1) => {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  return { version, epoch, publicKey: toBase64Url(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))), wrappedPrivateKey: rand(12 + 138 + 16) };
};

async function makeSender(label = 'Claude', epoch = 1, keyVersion = 1) {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  const publicKey = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const senderId = await senderIdOf(publicKey);
  return { privateKey: pair.privateKey, record: { senderId, publicKey: toBase64Url(publicKey), label, epoch, keyVersion, binding: rand(28) } };
}
type Sender = Awaited<ReturnType<typeof makeSender>>;

async function paired() {
  const { client, auth, vault } = await claimVault(server);
  const key = await inboxKey();
  expect((await client.post('/api/inbox/key', key)).status).toBe(201);
  const sender = await makeSender();
  expect((await client.post('/api/inbox/senders', sender.record)).status).toBe(201);
  const seal = (s: Sender = sender, scope: Partial<InboxScope> = {}, text = rand(8)) =>
    sealItem(utf8(text), { vaultId: vault.vaultId, keyVersion: 1, senderId: s.record.senderId, ...scope }, fromBase64Url(key.publicKey), s.privateKey);
  /** Someone without a session, like the sender's tool. */
  const outside = new Client(server);
  return { client, auth, vault, key, sender, seal, outside };
}

describe('inbox key', () => {
  it('is public to read, passkey-only to make, one version at a time, for the current epoch', async () => {
    const outside = new Client(server);
    expect((await outside.get('/api/inbox/key')).status).toBe(404);
    const { client, vault } = await claimVault(server);
    expect((await outside.get('/api/inbox/key')).status).toBe(404);
    const key = await inboxKey();
    expect((await outside.post('/api/inbox/key', key)).status).toBe(401);
    expect((await client.post('/api/inbox/key', { ...key, version: 2 })).status).toBe(409);
    expect((await client.post('/api/inbox/key', { ...key, epoch: 2 })).status).toBe(409);
    expect((await client.post('/api/inbox/key', { ...key, publicKey: rand(65).replace(/^./, 'A') })).status).toBe(400);
    expect((await client.post('/api/inbox/key', key)).status).toBe(201);
    expect((await client.post('/api/inbox/key', key)).status).toBe(409);
    const res = await outside.get('/api/inbox/key');
    expect(res.data).toEqual({ vaultId: vault.vaultId, version: 1, publicKey: key.publicKey });
  });
});

describe('senders', () => {
  it('only a passkey session can add or turn off one, and its id must name its key', async () => {
    const { client, sender, outside } = await paired();
    const s = await makeSender('Helper');
    expect((await outside.post('/api/inbox/senders', s.record)).status).toBe(401);
    expect((await outside.post('/api/inbox/senders/revoke', { senderId: sender.record.senderId })).status).toBe(401);
    expect((await client.post('/api/inbox/senders', { ...s.record, senderId: rand(16) })).status).toBe(400);
    for (const label of ['', ' a', 'a|b', 'a\nb', 'x'.repeat(41), 5]) expect((await client.post('/api/inbox/senders', { ...s.record, label })).status, String(label)).toBe(400);
    expect((await client.post('/api/inbox/senders', { ...s.record, epoch: 2 })).status).toBe(409);
    expect((await client.post('/api/inbox/senders', { ...s.record, keyVersion: 2 })).status).toBe(409);
    expect((await client.post('/api/inbox/senders', sender.record)).status).toBe(409);
    expect((await client.post('/api/inbox/senders/revoke', { senderId: rand(16) })).status).toBe(404);
    expect((await client.post('/api/inbox/senders/revoke', { senderId: '../key/000001' })).status).toBe(400);
  });

  it('allows ten at once, not counting ones turned off', async () => {
    const { client, sender } = await paired();
    for (let i = 0; i < 9; i++) expect((await client.post('/api/inbox/senders', (await makeSender(`S${i}`)).record)).status).toBe(201);
    const more = (await makeSender('More')).record;
    expect((await client.post('/api/inbox/senders', more)).status).toBe(409);
    expect((await client.post('/api/inbox/senders/revoke', { senderId: sender.record.senderId })).status).toBe(201);
    expect((await client.post('/api/inbox/senders', more)).status).toBe(201);
  });
});

describe('items', () => {
  it('takes a signed item from a paired sender and lists it to the owner until it is done', async () => {
    const { client, sender, seal, outside } = await paired();
    const body = await seal();
    const sent = await outside.post('/api/inbox/items', body);
    expect(sent.status).toBe(201);
    const list = await client.get('/api/inbox');
    expect(list.data).toMatchObject({ key: { version: 1, epoch: 1 }, senders: [{ id: sender.record.senderId, label: 'Claude' }], items: [{ id: sent.data.id, sender: sender.record.senderId, body }] });
    expect((await outside.get('/api/inbox')).status).toBe(401);
    const done = { sender: sender.record.senderId, id: sent.data.id };
    expect((await outside.post('/api/inbox/done', done)).status).toBe(401);
    expect((await client.post('/api/inbox/done', { ...done, id: 'f'.repeat(64) })).status).toBe(404);
    expect((await client.post('/api/inbox/done', { ...done, id: '../x' })).status).toBe(400);
    expect((await client.post('/api/inbox/done', done)).status).toBe(201);
    expect((await client.post('/api/inbox/done', done)).status).toBe(409);
    expect((await client.get('/api/inbox')).data.items).toEqual([]);
    // A replay after it is done is still refused.
    expect((await outside.post('/api/inbox/items', body)).status).toBe(409);
  });

  it('nobody else can write anything', async () => {
    const { sender, seal, outside } = await paired();
    const before = await keysUnder('');
    const body = await seal();
    const stranger = await makeSender();
    const flipped = (t: string) => { const b = fromBase64Url(t); b[9] = (b[9] as number) ^ 1; return toBase64Url(b); };
    const tries: [string, unknown, number][] = [
      ['an unpaired sender', await seal(stranger), 401],
      ["a stranger under the sender's id", await seal(stranger, { senderId: sender.record.senderId }), 401],
      ['an item for another vault', await seal(sender, { vaultId: 'other' }), 401],
      ['another inbox key version', await seal(sender, { keyVersion: 2 }), 401],
      ['a changed ciphertext', { ...body, ciphertext: flipped(body.ciphertext) }, 401],
      ['a changed iv', { ...body, iv: flipped(body.iv) }, 401],
      ['another ephemeral key', { ...body, ephemeralPublicKey: fakeEcKey() }, 401],
      ['a changed signature', { ...body, signature: flipped(body.signature) }, 401],
      ['an odd size', { ...body, ciphertext: rand(1000) }, 400],
      ['a size between two buckets', { ...body, ciphertext: rand(2000) }, 400],
      ['another version', { ...body, v: 2 }, 400],
      ['a path as sender', { ...body, sender: '../../meta/claimed' }, 400],
      ['nothing', {}, 400],
    ];
    for (const [what, b, status] of tries) expect((await outside.post('/api/inbox/items', b)).status, what).toBe(status);
    expect((await outside.post('/api/inbox/items', body, { origin: 'https://evil.example' })).status).toBe(403);
    expect(await keysUnder('')).toEqual(before);
  });

  it('a re-encoded signature (s → n − s) is still the same item', async () => {
    const { seal, outside } = await paired();
    const body = await seal();
    expect((await outside.post('/api/inbox/items', body)).status).toBe(201);
    const sig = fromBase64Url(body.signature);
    const n = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
    const s = BigInt(`0x${[...sig.slice(32)].map((b) => b.toString(16).padStart(2, '0')).join('')}`);
    const hex = (n - s).toString(16).padStart(64, '0');
    for (let i = 0; i < 32; i++) sig[32 + i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    expect((await outside.post('/api/inbox/items', { ...body, signature: toBase64Url(sig) })).status).toBe(409);
  });

  it('a sender that is turned off can send nothing more, and what it sent is gone from the list', async () => {
    const { client, sender, seal, outside } = await paired();
    await outside.post('/api/inbox/items', await seal());
    expect((await client.post('/api/inbox/senders/revoke', { senderId: sender.record.senderId })).status).toBe(201);
    expect((await outside.post('/api/inbox/items', await seal())).status).toBe(401);
    expect((await client.get('/api/inbox')).data).toMatchObject({ senders: [], items: [] });
    // Its id can't come back.
    expect((await client.post('/api/inbox/senders', sender.record)).status).toBe(409);
  });

  it('one sender can have twenty waiting; another is not held up by it', async () => {
    const { client, seal, outside } = await paired();
    const two = await makeSender('Helper');
    await client.post('/api/inbox/senders', two.record);
    let last = '';
    for (let i = 0; i < 20; i++) last = (await outside.post('/api/inbox/items', await seal())).data.id;
    expect((await outside.post('/api/inbox/items', await seal())).status).toBe(429);
    expect((await outside.post('/api/inbox/items', await seal(two))).status).toBe(201);
    const { items, senders } = (await client.get('/api/inbox')).data;
    expect(items).toHaveLength(21);
    const first = senders.find((s: { label: string }) => s.label === 'Claude').id;
    expect((await client.post('/api/inbox/done', { sender: first, id: last })).status).toBe(201);
    outside.ip = '198.51.100.250-more';
    expect((await outside.post('/api/inbox/items', await seal())).status).toBe(201);
  });

  it('a new recovery code stops items sealed to the old inbox key', async () => {
    const { client, auth, seal, outside } = await paired();
    const { body } = fakeRotation(2, [auth.id]);
    expect((await client.post('/api/recovery/rotate', { ...body, stepUp: await client.stepUp(auth, 'rotate') })).status).toBe(201);
    expect((await outside.post('/api/inbox/items', await seal())).status).toBe(409);
    expect((await client.post('/api/inbox/key', await inboxKey(2, 2))).status).toBe(201);
    expect((await outside.post('/api/inbox/items', await seal())).status).toBe(409);
  });
});

it('a broken record planted in storage hides nothing else', async () => {
  const { client, sender, seal, outside } = await paired();
  const sent = await outside.post('/api/inbox/items', await seal());
  const { DATA } = await env();
  await DATA.put('inbox/sender/AAAAAAAAAAAAAAAAAAAAAA', 'not json');
  await DATA.put(`inbox/item/${sender.record.senderId}/${'0'.repeat(64)}`, 'not json');
  const list = await client.get('/api/inbox');
  expect(list.status).toBe(200);
  expect(list.data.senders).toContainEqual(expect.objectContaining({ id: sender.record.senderId, label: 'Claude' }));
  expect(list.data.items).toContainEqual(expect.objectContaining({ id: sent.data.id }));
  expect(list.data.items).toContainEqual(expect.objectContaining({ id: '0'.repeat(64), body: null }));
});

it('a recovery session has no access to the inbox', async () => {
  const { vault, sender } = await paired();
  const c = new Client(server);
  expect((await c.post('/api/recovery/login', { authToken: vault.authToken })).status).toBe(200);
  expect((await c.get('/api/inbox')).status).toBeGreaterThanOrEqual(401);
  for (const [path, body] of [['key', await inboxKey(2)], ['senders', (await makeSender('B')).record], ['senders/revoke', { senderId: sender.record.senderId }], ['done', { sender: sender.record.senderId, id: 'f'.repeat(64) }]] as const)
    expect((await c.post(`/api/inbox/${path}`, body)).status, path).toBeGreaterThanOrEqual(401);
});

it('is limited per address and never backed up', async () => {
  const { seal, outside } = await paired();
  await outside.post('/api/inbox/items', await seal());
  const e = await env();
  await server.getWorker().scheduled({ cron: '0 9 * * *' });
  expect((await e.BACKUP.list()).objects.length).toBeGreaterThan(0);
  expect((await e.BACKUP.list()).objects.filter((o) => o.key.includes('inbox/'))).toEqual([]);
  let limited = false;
  for (let i = 0; i < 40 && !limited; i++) limited = (await outside.get('/api/inbox/key')).status === 429;
  expect(limited).toBe(true);
});
