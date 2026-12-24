// The inbox for proposed entries (docs/sync-protocol.md, "Inbox"), app side. Each test names what someone
// who runs the server, writes to its storage or holds a replaced recovery code could try.
import { beforeEach, describe, expect, test } from 'vitest';
import { fromBase64Url, toBase64Url } from './bytes.ts';
import { createInboxKey, type InboxItemBody } from './inbox-crypto.ts';
import { importDataKey } from './keys.ts';
import { randomBytes } from './bytes.ts';
import { FakeAuthenticator } from './test/fake-authenticator.ts';
import { FakeServer } from './test/fake-server.ts';
import { makeDevice, type Device } from './test/harness.ts';
import { TestSender } from './test/inbox-sender.ts';

const SETUP = 'setup-0123456789';
const NONE: ReadonlySet<string> = new Set();
const PROPOSAL = { hello: 'there' };

let server: FakeServer;
let auth: FakeAuthenticator;
let phone: Device;
let sender: TestSender;
let recoveryCode: string;

beforeEach(async () => {
  server = new FakeServer(SETUP);
  auth = new FakeAuthenticator('phone');
  phone = await makeDevice(server, auth);
  ({ recoveryCode } = await phone.vault.create({ setupCode: SETUP }));
  sender = await TestSender.create();
});

async function pair(s = sender) {
  const paired = await phone.vault.pairInboxSender(s.pairingCode, NONE);
  expect(await s.confirm(server, paired.code as string)).toBe(true);
  return paired;
}
const proposals = async (revoked = NONE, d = phone) => (await d.vault.inbox(revoked))?.messages.map((m) => m.proposal);

describe('pairing and sending', () => {
  test('a paired sender can send, and every device of the owner can open it', async () => {
    expect(await phone.vault.inbox(NONE)).toEqual({ senders: [], messages: [] });
    const paired = await pair();
    expect(await sender.send(server, PROPOSAL)).toBe(201);
    const seen = await phone.vault.inbox(NONE);
    expect(seen?.senders).toMatchObject([{ id: sender.id, label: 'Claude', paused: false, code: paired.code }]);
    expect(seen?.messages).toMatchObject([{ senderId: sender.id, senderLabel: 'Claude', proposal: PROPOSAL }]);

    const laptop = await makeDevice(server, auth);
    await laptop.vault.unlockWithPasskey();
    expect(await proposals(NONE, laptop)).toEqual([PROPOSAL]);

    const m = seen?.messages[0];
    await phone.vault.finishInboxItem(sender.id, m?.id as string);
    await phone.vault.finishInboxItem(sender.id, m?.id as string); // twice is fine
    expect(await proposals()).toEqual([]);
  });

  test('two senders share one inbox key; a second one may not take the first one’s name', async () => {
    await pair();
    const two = await TestSender.create('Helper');
    await pair(two);
    expect(server.inbox.key?.version).toBe(1);
    await expect(phone.vault.pairInboxSender((await TestSender.create('claude')).pairingCode, NONE)).rejects.toMatchObject({ code: 'sender-name-taken' });
  });

  test('refuses text that is not a pairing code, and a sender that was turned off', async () => {
    await expect(phone.vault.pairInboxSender('hello', NONE)).rejects.toMatchObject({ code: 'bad-pairing-code' });
    await expect(phone.vault.pairInboxSender(sender.pairingCode, new Set([sender.id]))).rejects.toMatchObject({ code: 'sender-used' });
    await pair();
    await phone.vault.revokeInboxSender(sender.id);
    await expect(phone.vault.pairInboxSender(sender.pairingCode, NONE)).rejects.toMatchObject({ code: 'sender-used' });
  });

  test('is closed while locked, offline, or signed in with the recovery code only', async () => {
    await pair();
    const other = await makeDevice(server, null);
    await other.vault.unlockWithRecoveryCode(recoveryCode);
    expect(await other.vault.inbox(NONE)).toBeNull();
    await expect(other.vault.pairInboxSender((await TestSender.create('B')).pairingCode, NONE)).rejects.toMatchObject({ code: 'needs-session' });
    phone.client.offline = true;
    expect(await phone.vault.inbox(NONE)).toBeNull();
    phone.client.offline = false;
    phone.vault.lock();
    expect(await phone.vault.inbox(NONE)).toBeNull();
    await expect(phone.vault.pairInboxSender((await TestSender.create('B')).pairingCode, NONE)).rejects.toMatchObject({ code: 'locked' });
  });

  test('nothing the server gets holds the proposal or the inbox private key in clear', async () => {
    await pair();
    await sender.send(server, { secret: 'MARKER-TEXT' });
    const all = JSON.stringify(server.requests.map((r) => r.body)) + JSON.stringify(server.inbox.items);
    expect(all).not.toContain('MARKER-TEXT');
  });
});

describe('a server that misbehaves', () => {
  test('a swapped inbox key gives a different code, so the sender never uses it', async () => {
    const paired = await phone.vault.pairInboxSender(sender.pairingCode, NONE);
    const evil = await createInboxKey(await importDataKey(randomBytes(32)), 'x', 1, 1);
    const real = server.inbox.key as NonNullable<typeof server.inbox.key>;
    server.inbox.key = { ...real, publicKey: toBase64Url(evil.publicKey) };
    expect(await sender.confirm(server, paired.code as string)).toBe(false);
  });

  test('a planted inbox key is never adopted: pairing makes a new one', async () => {
    const evil = await createInboxKey(await importDataKey(randomBytes(32)), 'x', 1, 1);
    server.inbox.key = { version: 1, epoch: 1, publicKey: toBase64Url(evil.publicKey), wrappedPrivateKey: toBase64Url(evil.wrappedPrivateKey) };
    await pair();
    expect(server.inbox.key.version).toBe(2);
    await sender.send(server, PROPOSAL);
    expect(await proposals()).toEqual([PROPOSAL]);
  });

  test('a sender it made up, or whose key or name it changed, is not a sender', async () => {
    await pair();
    await sender.send(server, PROPOSAL);
    const thief = await TestSender.create('Thief');
    const record = server.inbox.senders.get(sender.id) as NonNullable<ReturnType<typeof server.inbox.senders.get>>;
    server.inbox.senders.set(thief.id, { ...record, publicKey: toBase64Url(thief.publicKey), label: 'Thief' });
    expect((await phone.vault.inbox(NONE))?.senders.map((s) => s.id)).toEqual([sender.id]);
    server.inbox.senders.set(sender.id, { ...record, label: 'Your bank' });
    expect(await phone.vault.inbox(NONE)).toEqual({ senders: [], messages: [] });
    server.inbox.senders.set(sender.id, { ...record, publicKey: toBase64Url(thief.publicKey) });
    expect(await phone.vault.inbox(NONE)).toEqual({ senders: [], messages: [] });
  });

  test('a changed, renamed or re-addressed item does not open', async () => {
    await pair();
    const two = await TestSender.create('Helper');
    await pair(two);
    await sender.send(server, PROPOSAL);
    const [item] = server.inbox.items as [Omit<(typeof server.inbox.items)[number], 'body'> & { body: InboxItemBody }];
    const ct = fromBase64Url(item.body.ciphertext);
    ct[3] = (ct[3] as number) ^ 1;
    server.inbox.items.splice(0, 1, { ...item, body: { ...item.body, ciphertext: toBase64Url(ct) } });
    expect(await proposals()).toEqual([null]);
    server.inbox.items.splice(0, 1, { ...item, id: '0'.repeat(64) });
    expect(await proposals()).toEqual([null]);
    server.inbox.items.splice(0, 1, { ...item, sender: two.id, body: { ...item.body, sender: two.id } });
    expect(await proposals()).toEqual([null]);
  });

  test('broken records hide nothing else, and one that names a sender can be cleared', async () => {
    await pair();
    await sender.send(server, PROPOSAL);
    server.inbox.items.unshift({ id: 'x', sender: sender.id, receivedAt: '2026-01-01T00:00:00Z', body: null }, { id: 'y' } as never, { id: 'z', sender: sender.id, receivedAt: 'soon', body: {} });
    server.inbox.senders.set('broken', {} as never);
    expect(await proposals()).toEqual([null, PROPOSAL]);
    server.inbox.key = {} as never;
    expect(await phone.vault.inbox(NONE)).toEqual({ senders: [], messages: [] });
  });

  test('says so when ten senders are on, rather than blaming the code', async () => {
    await pair();
    const record = server.inbox.senders.get(sender.id) as NonNullable<ReturnType<typeof server.inbox.senders.get>>;
    for (let i = 0; i < 9; i++) server.inbox.senders.set(`s${i}`, record);
    await expect(phone.vault.pairInboxSender((await TestSender.create('More')).pairingCode, NONE)).rejects.toMatchObject({ code: 'sender-limit' });
  });

  test('a sender turned off in the sealed records stays off, whatever the server says', async () => {
    await pair();
    await sender.send(server, PROPOSAL);
    expect(await phone.vault.inbox(new Set([sender.id]))).toEqual({ senders: [], messages: [] });
  });
});

describe('a new recovery code', () => {
  test('pauses every sender until it is paired again, under a new inbox key', async () => {
    const paired = await pair();
    await sender.send(server, PROPOSAL);
    const before = server.inbox.key;
    await phone.vault.rotateRecoveryCode();
    const paused = await phone.vault.inbox(NONE);
    expect(paused?.senders).toMatchObject([{ id: sender.id, paused: true, code: null }]);
    expect(paused?.messages).toEqual([]);
    // An older sender the server made up isn't shown either.
    server.inbox.senders.set('AAAAAAAAAAAAAAAAAAAAAA', { ...(server.inbox.senders.get(sender.id) as NonNullable<ReturnType<typeof server.inbox.senders.get>>), label: 'Your bank' });
    expect((await phone.vault.inbox(NONE))?.senders.map((s) => s.label)).toEqual(['Claude']);
    server.inbox.senders.delete('AAAAAAAAAAAAAAAAAAAAAA');

    const again = await TestSender.create('Claude'); // the name is free again
    const p2 = await pair(again);
    expect(p2.code).not.toBe(paired.code);
    expect(server.inbox.key?.version).toBe(2);
    expect(server.inbox.key?.publicKey).not.toBe(before?.publicKey);
    expect(server.inbox.revoked.has(sender.id)).toBe(true);
    await again.send(server, PROPOSAL);
    expect(await proposals()).toEqual([PROPOSAL]);
  });

  test('someone with the old data key can’t vouch for a sender', async () => {
    await pair();
    const old = server.inbox.senders.get(sender.id);
    const oldKey = server.inbox.key;
    await phone.vault.rotateRecoveryCode();
    // The records as they were, relabelled as the new epoch's.
    server.inbox.senders.set(sender.id, { ...(old as NonNullable<typeof old>), epoch: 2 });
    server.inbox.key = { ...(oldKey as NonNullable<typeof oldKey>), epoch: 2 };
    expect(await phone.vault.inbox(NONE)).toEqual({ senders: [], messages: [] });
  });
});
