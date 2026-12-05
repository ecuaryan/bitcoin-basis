// Step 0 of docs/post-quantum-plan.md: a device accepts a newer data-key epoch only if it chains
// back, epoch by epoch, to the keys it already holds (docs/sync-protocol.md, "Accepting a newer
// epoch"). The attacker here can write to the storage bucket directly (no keys needed: passkey ECDH
// public keys are stored in clear), and in some tests also holds an old, revoked recovery code.
import type { Entry } from '@bitcoin-basis/engine';
import { describe, expect, test } from 'vitest';
import { buildDemoBook } from '../demo/demo-data.ts';
import { concatBytes, fromBase64Url, randomBytes, toBase64Url, wipe, type Bytes } from './bytes.ts';
import { bindCredential, deliverDataKey, deriveRecoveryKek, importDataKey, makeKeyCheck, openHistoryBytes, sealHistory, unwrapDataKeyBytes, verifyKeyCheck, wrapAad } from './keys.ts';
import { createMemoryDb } from './idb.ts';
import { RECORD_KEY, parseRecord, type VaultRecord } from './record.ts';
import { parseRecoveryCode } from './recovery-code.ts';
import { blobEpoch } from './seal.ts';
import { FakeAuthenticator } from './test/fake-authenticator.ts';
import { FakeServer } from './test/fake-server.ts';
import { makeDevice, settle, type Device } from './test/harness.ts';
import { keysReadable } from './vault.ts';

const SETUP = 'setup-0123456789';
const BOOK: readonly Entry[] = buildDemoBook().entries;
const b64 = toBase64Url;

const record = async (d: Device) => parseRecord(await d.db.get('vault', RECORD_KEY));
const vaultIdOf = (server: FakeServer) => (server.claimed as { vaultId: string }).vaultId;
const blobEpochs = (server: FakeServer) => new Set(server.keys().map((k) => blobEpoch(server.blobs.get(k) as Bytes)));
const outboxEpochs = async (d: Device) => (await d.db.entries('outbox')).map(([, v]) => blobEpoch(v as Bytes));

/** The owner deletes a planted epoch from storage by hand. */
function unplant(server: FakeServer, epoch: number) {
  server.recovery.delete(epoch);
  server.histories.delete(epoch);
  for (const k of [...server.deliveries.keys()]) if (k.startsWith(`${epoch}/`)) server.deliveries.delete(k);
}

/** Device A set up with a passkey and a few entries; `phone` is that passkey (share it to model a synced passkey). */
async function setup() {
  const server = new FakeServer(SETUP);
  const phone = new FakeAuthenticator('phone');
  const a = await makeDevice(server, phone);
  const { recoveryCode } = await a.vault.create({ setupCode: SETUP });
  await a.vault.store.append(BOOK.slice(0, 3));
  await a.vault.sync();
  return { server, phone, a, recoveryCode };
}

/**
 * Plants epoch `epoch` straight into storage: a key DK′ of the attacker's own, a history under it
 * (`older`: the raw keys of epochs 1..epoch-1 the attacker claims; random by default), a delivery of
 * DK′ to every passkey's public key (with a binding), and a recovery record that makes it current.
 */
async function plant(server: FakeServer, epoch: number, older: Bytes = randomBytes(32 * (epoch - 1))) {
  const vaultId = vaultIdOf(server);
  const raw = randomBytes(32);
  const dk = await importDataKey(raw);
  server.histories.set(epoch, b64(await sealHistory(older, dk, vaultId, epoch)));
  for (const [id, c] of server.creds) {
    const pub = fromBase64Url(c.credentialKey.publicKey);
    const d = await deliverDataKey(raw, pub, vaultId, epoch, id);
    server.deliveries.set(`${epoch}/${id}`, { ephemeralPublicKey: b64(d.ephemeralPublicKey), wrappedDk: b64(d.wrappedDk), binding: b64(await bindCredential(dk, vaultId, id, epoch, pub)) });
  }
  server.recovery.set(epoch, { salt: b64(randomBytes(32)), authVerifier: b64(randomBytes(32)), wrappedDk: b64(randomBytes(60)) });
  return dk;
}

/** The raw keys DK_1..DK_version an attacker gets from the (revoked) recovery code of `version` and a copy of storage. */
async function rawKeysFromCode(server: FakeServer, code: string, version: number): Promise<Bytes> {
  const vaultId = vaultIdOf(server);
  const rec = server.recovery.get(version);
  if (rec === undefined) throw new Error('no such recovery version');
  const { secret } = await parseRecoveryCode(code);
  const kek = await deriveRecoveryKek(secret, fromBase64Url(rec.salt));
  const dk = await unwrapDataKeyBytes(fromBase64Url(rec.wrappedDk), kek, wrapAad(vaultId, { type: 'recovery', version }));
  const imported = await importDataKey(dk);
  const h = server.histories.get(version);
  const older = h === undefined ? new Uint8Array(0) : await openHistoryBytes(fromBase64Url(h), imported, vaultId, version);
  return concatBytes(older, dk);
}

/** The record as a build from before key checks wrote it (same format number, no `keyCheck`). */
const withoutKeyCheck = (r: VaultRecord): Record<string, unknown> => {
  const out: Record<string, unknown> = { ...r };
  delete out.keyCheck;
  return out;
};

/** Rewrite the stored record (as an older build, or a tamperer, would have left it). */
async function rewriteRecord(d: Device, fn: (r: VaultRecord) => Record<string, unknown>) {
  const r = await record(d);
  if (r === null) throw new Error('no record');
  await d.db.write([{ type: 'put', store: 'vault', key: RECORD_KEY, value: fn(r) }]);
}

describe('a planted newer epoch is refused, and the device keeps its keys', () => {
  test('next epoch planted (fake DK′, fake history): sync refuses it, nothing is sealed under it', async () => {
    const { server, a } = await setup();
    await plant(server, 2);
    const result = await a.vault.sync();
    expect(result).toMatchObject({ ok: false, reason: 'error' });
    expect(a.vault.status.sync.error).toMatch(/epoch 2/);
    // The old keys are kept: everything still reads, and the record still trusts epoch 1 only.
    expect(await a.vault.store.list()).toEqual(BOOK.slice(0, 3));
    const r = await record(a);
    expect(r?.keyCheck?.epoch).toBe(1);
    expect(r?.histories['2']).toBeUndefined();
    expect(r?.credentials[0]?.delivery.epoch).toBe(1);
    // Nothing of the planted epoch is learned: no raised epoch, the recovery wrapping kept, no notice.
    expect(r).toMatchObject({ epoch: 1, recovery: { version: 1 }, recoveryChanged: false });
    expect(Object.keys(r?.learned ?? {})).toEqual(['1']);
    // A write is sealed under the key it trusts (epoch 1), never under DK′; the server refuses it for now.
    await a.vault.store.append(BOOK.slice(3, 4));
    await settle();
    expect(await outboxEpochs(a)).toEqual([1]);
    expect(blobEpochs(server)).toEqual(new Set([1]));
    // Unlocking again online is refused too (the login hands out the planted delivery).
    a.vault.lock();
    await expect(a.vault.unlockWithPasskey()).rejects.toMatchObject({ code: 'untrusted-key' });
    expect(a.vault.status.state).toBe('locked');
    // Offline, the device still opens with what it trusts (its waiting write included).
    a.client.offline = true;
    await a.vault.unlockWithPasskey();
    expect(await a.vault.store.list()).toEqual(BOOK.slice(0, 4));
  });

  test('skipping ahead (n → n+2, garbage for n+1, no history for n+1) is refused', async () => {
    const { server, a } = await setup();
    await plant(server, 3);
    server.histories.delete(2);
    expect(await a.vault.sync()).toMatchObject({ ok: false, reason: 'error' });
    expect((await record(a))?.keyCheck?.epoch).toBe(1);
    expect((await record(a))?.epoch).toBe(1);
    expect(blobEpochs(server)).toEqual(new Set([1]));
  });

  test('skipping ahead with the revoked key of epoch n: the genuine history of n+1 does not take the garbage key', async () => {
    const { server, phone, a, recoveryCode: oldCode } = await setup();
    // B (the same synced passkey) is unlocked at epoch 1, then offline while A rotates to epoch 2.
    const b = await makeDevice(server, phone);
    await b.vault.unlockWithPasskey();
    b.client.offline = true;
    await a.vault.rotateRecoveryCode();
    await a.vault.store.append(BOOK.slice(3, 4));
    await a.vault.sync();
    // The attacker holds the old code (DK_1) and storage write, but not DK_2: plants epoch 3 whose
    // history has the real DK_1 and garbage in slot 2.
    const dk1 = await rawKeysFromCode(server, oldCode, 1);
    await plant(server, 3, concatBytes(dk1, randomBytes(32)));
    wipe(dk1);
    b.client.offline = false;
    expect(await b.vault.sync()).toMatchObject({ ok: false, reason: 'error' });
    expect(b.vault.status.sync.error).toMatch(/epoch 2/);
    expect((await record(b))?.keyCheck?.epoch).toBe(1);
    await b.vault.store.append(BOOK.slice(4, 5));
    await settle();
    expect(await outboxEpochs(b)).toEqual([1]);
    expect(blobEpochs(server)).toEqual(new Set([1, 2]));
    // A (which holds DK_2) refuses epoch 3 as well.
    expect(await a.vault.sync()).toMatchObject({ ok: false, reason: 'error' });
    expect((await record(a))?.keyCheck?.epoch).toBe(2);
  });

  test('adopting a synced passkey whose newest delivery is planted is refused', async () => {
    const server = new FakeServer(SETUP);
    const auth = new FakeAuthenticator('synced', { honorExclude: true });
    const a = await makeDevice(server, auth);
    const { recoveryCode } = await a.vault.create({ setupCode: SETUP });
    const b = await makeDevice(server, auth);
    await b.vault.unlockWithRecoveryCode(recoveryCode);
    await plant(server, 2);
    // B's recovery session ended with the (planted) newer version; lend it A's passkey session, so
    // the adopt step is reached at all.
    b.client.setCookie(a.client.cookie);
    await expect(b.vault.addPasskey()).rejects.toMatchObject({ code: 'untrusted-key' });
    expect(b.vault.status.passkeyUnlock).toBe(false);
    expect((await record(b))?.keyCheck?.epoch).toBe(1);
  });

  test('signing in with a passkey after a recovery-code unlock refuses a planted epoch', async () => {
    const { server, phone, recoveryCode } = await setup();
    // B has the passkey in its record, but unlocks with the code this time.
    const b = await makeDevice(server, phone);
    await b.vault.unlockWithPasskey();
    b.vault.lock();
    await b.vault.unlockWithRecoveryCode(recoveryCode);
    await plant(server, 2);
    await expect(b.vault.connect()).rejects.toMatchObject({ code: 'untrusted-key' });
    expect((await record(b))?.keyCheck?.epoch).toBe(1);
  });
});

describe('after the owner removes a planted epoch', () => {
  test('a passkey device carries on: the next sync works and its waiting writes go up', async () => {
    const { server, a } = await setup();
    await plant(server, 2);
    expect((await a.vault.sync()).ok).toBe(false);
    await a.vault.store.append(BOOK.slice(3, 4));
    await settle();
    unplant(server, 2);
    expect(await a.vault.sync()).toMatchObject({ ok: true });
    expect(a.vault.status.sync.pending).toBe(0);
    expect(blobEpochs(server)).toEqual(new Set([1]));
    expect(server.keys()).toHaveLength(2);
  });

  test('a device with only the recovery code: it learned of the epoch (as before) and stays put; forget and restore gets it back', async () => {
    const { server, a, recoveryCode } = await setup();
    const b = await makeDevice(server, null);
    await b.vault.unlockWithRecoveryCode(recoveryCode);
    await plant(server, 2);
    // It can't check the newer key, so it notes it at once (and can't write meanwhile).
    expect((await b.vault.sync()).ok).toBe(false);
    expect((await record(b))?.epoch).toBe(2);
    expect(b.vault.status.recoveryCodeChanged).toBe(true);
    await expect(b.vault.store.append(BOOK.slice(3, 4))).rejects.toMatchObject({ code: 'recovery-code-changed' });
    // Removed again: without a passkey it can't tell a planted epoch from a genuine one someone deleted,
    // so it does not lower its epoch on the server's word.
    unplant(server, 2);
    await b.vault.sync();
    expect((await record(b))?.epoch).toBe(2);
    await expect(b.vault.store.append(BOOK.slice(3, 4))).rejects.toMatchObject({ code: 'recovery-code-changed' });
    // Forget the device and restore it with the code: it writes again, and reads other devices' blobs.
    await b.vault.forgetDevice();
    await b.vault.unlockWithRecoveryCode(recoveryCode);
    await b.vault.store.append(BOOK.slice(3, 4));
    await b.vault.sync();
    await a.vault.store.append(BOOK.slice(4, 5));
    await a.vault.sync();
    await b.vault.sync();
    expect(b.vault.status.sync.staleEpoch).toBe(0);
    expect(new Set((await b.vault.store.list()).map((e) => e.id))).toEqual(new Set(BOOK.slice(0, 5).map((e) => e.id)));
  });

  test('a genuine epoch deleted by someone with the revoked code: a device without a passkey never seals under the old key again', async () => {
    const { server, a, recoveryCode: oldCode } = await setup();
    const b = await makeDevice(server, null);
    await b.vault.unlockWithRecoveryCode(oldCode);
    // A rotates (revoking the old code); B, with no passkey, learns of epoch 2 and drops its wrapping.
    await a.vault.rotateRecoveryCode();
    await b.vault.sync();
    expect((await record(b))?.epoch).toBe(2);
    // The attacker (old code, storage write) deletes the recovery record that makes epoch 2 current.
    server.recovery.delete(2);
    expect(server.epoch()).toBe(1);
    await b.vault.sync();
    expect((await record(b))?.epoch).toBe(2);
    await expect(b.vault.store.append(BOOK.slice(3, 4))).rejects.toMatchObject({ code: 'recovery-code-changed' });
    expect(await outboxEpochs(b)).toEqual([]);
    expect(blobEpochs(server)).toEqual(new Set([1]));
  });

  test('a passkey device that noted an epoch it could not check (the network failed) never lowers it; it takes the genuine key once reachable', async () => {
    const { server, phone, a } = await setup();
    const b = await makeDevice(server, phone);
    await b.vault.unlockWithPasskey();
    await a.vault.rotateRecoveryCode();
    server.failing.set('/api/keys', 503);
    expect((await b.vault.sync()).ok).toBe(false);
    expect((await record(b))?.epoch).toBe(2);
    expect((await record(b))?.keyCheck?.epoch).toBe(1);
    server.failing.delete('/api/keys');
    // Someone with the revoked code and storage write deletes the recovery record of epoch 2: the server
    // drops back to epoch 1, but B keeps the epoch it noted, stays read-only and seals nothing under DK_1.
    const rec2 = server.recovery.get(2);
    server.recovery.delete(2);
    expect(server.epoch()).toBe(1);
    await b.vault.sync();
    expect((await record(b))?.epoch).toBe(2);
    await expect(b.vault.store.append(BOOK.slice(3, 4))).rejects.toMatchObject({ code: 'needs-session' });
    expect(await outboxEpochs(b)).toEqual([]);
    // The genuine epoch is reachable again: the next sync checks its key and takes it.
    if (rec2 !== undefined) server.recovery.set(2, rec2);
    expect(await b.vault.sync()).toMatchObject({ ok: true });
    expect((await record(b))?.keyCheck?.epoch).toBe(2);
    await b.vault.store.append(BOOK.slice(3, 4));
    expect((await b.vault.sync()).ok).toBe(true);
    expect(blobEpochs(server)).toEqual(new Set([1, 2]));
  });

  test('a malformed plant (no delivery for this passkey, or a history that does not open) is refused and leaves nothing behind', async () => {
    for (const spoil of ['delivery', 'history'] as const) {
      const { server, a } = await setup();
      await plant(server, 2);
      if (spoil === 'delivery') for (const k of [...server.deliveries.keys()]) if (k.startsWith('2/')) server.deliveries.delete(k);
      if (spoil === 'history') server.histories.set(2, b64(randomBytes(80)));
      expect(await a.vault.sync()).toMatchObject({ ok: false, reason: 'error' });
      expect(a.vault.status.sync.error).toMatch(/epoch|does not open/);
      expect(await record(a)).toMatchObject({ epoch: 1, recovery: { version: 1 }, recoveryChanged: false, keyCheck: { epoch: 1 } });
      expect(a.vault.status.recoveryCodeChanged).toBe(false);
      unplant(server, 2);
      expect(await a.vault.sync()).toMatchObject({ ok: true });
    }
  });
});

describe('genuine rotations are accepted', () => {
  test('a single rotation on another device', async () => {
    const { server, phone, a } = await setup();
    const b = await makeDevice(server, phone);
    await b.vault.unlockWithPasskey();
    await a.vault.rotateRecoveryCode();
    expect((await b.vault.sync()).ok).toBe(true);
    const r = await record(b);
    expect(r?.keyCheck).toMatchObject({ epoch: 2 });
    expect(r?.keyCheck?.unconfirmed).toBeUndefined();
    await b.vault.store.append(BOOK.slice(3, 4));
    await b.vault.sync();
    expect(blobEpoch(server.blobs.get(server.keys().at(-1) as string) as Bytes)).toBe(2);
  });

  test('catch-up across three rotations, while unlocked: every step is walked', async () => {
    const { server, phone, a } = await setup();
    const b = await makeDevice(server, phone);
    await b.vault.unlockWithPasskey();
    b.client.offline = true;
    for (let i = 0; i < 3; i++) {
      await a.vault.rotateRecoveryCode();
      await a.vault.store.append(BOOK.slice(3 + i, 4 + i));
      await a.vault.sync();
    }
    b.client.offline = false;
    expect((await b.vault.sync()).ok).toBe(true);
    await b.vault.sync();
    const r = await record(b);
    expect(r?.keyCheck?.epoch).toBe(4);
    // The intermediate histories it walked through are kept, so it can check them offline too.
    expect(Object.keys(r?.histories ?? {}).sort()).toEqual(['2', '3', '4']);
    expect(await b.vault.store.list()).toEqual(BOOK.slice(0, 6));
    await b.vault.store.append(BOOK.slice(6, 7));
    await b.vault.sync();
    expect(blobEpoch(server.blobs.get(server.keys().at(-1) as string) as Bytes)).toBe(4);
  });

  test('catch-up across three rotations, at the next unlock (login path), then offline unlock', async () => {
    const { server, phone, a } = await setup();
    const b = await makeDevice(server, phone);
    await b.vault.unlockWithPasskey();
    b.vault.lock();
    for (let i = 0; i < 3; i++) await a.vault.rotateRecoveryCode();
    await a.vault.store.append(BOOK.slice(3, 5));
    await a.vault.sync();
    await b.vault.unlockWithPasskey();
    await b.vault.sync();
    expect((await record(b))?.keyCheck?.epoch).toBe(4);
    expect(await b.vault.store.list()).toEqual(BOOK.slice(0, 5));
    b.vault.lock();
    b.client.offline = true;
    await b.vault.unlockWithPasskey();
    expect(await b.vault.store.list()).toEqual(BOOK.slice(0, 5));
  });

  test('the recovery code of the newest epoch unlocks a device several epochs behind', async () => {
    const { server, phone, a } = await setup();
    const b = await makeDevice(server, phone);
    await b.vault.unlockWithPasskey();
    b.vault.lock();
    await a.vault.rotateRecoveryCode();
    const { recoveryCode } = await a.vault.rotateRecoveryCode();
    await b.vault.unlockWithRecoveryCode(recoveryCode);
    expect((await record(b))?.keyCheck?.epoch).toBe(3);
    expect(await b.vault.store.list()).toEqual(BOOK.slice(0, 3));
    expect(server.epoch()).toBe(3);
  });
});

describe('the key check in the device record', () => {
  test('reveals nothing usable and matches only its own key, vault and epoch', async () => {
    const dk = await importDataKey(randomBytes(32));
    const other = await importDataKey(randomBytes(32));
    const check = await makeKeyCheck(dk, 'vault1', 3);
    expect(check).toHaveLength(28);
    expect(await verifyKeyCheck(dk, 'vault1', 3, check)).toBe(true);
    expect(await verifyKeyCheck(other, 'vault1', 3, check)).toBe(false);
    expect(await verifyKeyCheck(dk, 'vault1', 2, check)).toBe(false);
    expect(await verifyKeyCheck(dk, 'vault2', 3, check)).toBe(false);
    expect(await verifyKeyCheck(dk, 'vault1', 3, check.slice(1))).toBe(false);
  });

  test('a record from before key checks still parses (no format bump), and gets one on first use', async () => {
    const { server, phone } = await setup();
    const b = await makeDevice(server, phone);
    await b.vault.unlockWithPasskey();
    await b.vault.store.append(BOOK.slice(3, 4));
    b.client.offline = true;
    await settle();
    b.vault.lock();
    // An older build wrote no keyCheck; the outbox entry written offline must survive.
    await rewriteRecord(b, withoutKeyCheck);
    expect((await record(b))?.keyCheck).toBeNull();
    const reopened = await makeDevice(server, phone, { db: b.db });
    reopened.client.offline = true;
    expect(reopened.vault.status.state).toBe('locked');
    await reopened.vault.unlockWithPasskey();
    expect(await reopened.vault.store.list()).toEqual(BOOK.slice(0, 4));
    expect((await record(reopened))?.keyCheck?.epoch).toBe(1);
    // From then on it is enforced.
    reopened.vault.lock();
    reopened.client.offline = false;
    await plant(server, 2);
    await expect(reopened.vault.unlockWithPasskey()).rejects.toMatchObject({ code: 'untrusted-key' });
  });

  test('a record from before key checks, unlocked online after a planted epoch: its own delivery is the anchor', async () => {
    const { server, phone } = await setup();
    const b = await makeDevice(server, phone);
    await b.vault.unlockWithPasskey();
    b.vault.lock();
    await rewriteRecord(b, withoutKeyCheck);
    await plant(server, 2);
    const reopened = await makeDevice(server, phone, { db: b.db });
    await expect(reopened.vault.unlockWithPasskey()).rejects.toMatchObject({ code: 'untrusted-key' });
    expect((await record(reopened))?.keyCheck).toBeNull();
  });

  test('offline unlock with a tampered record (a delivery of another key to this passkey) is refused', async () => {
    const { server, phone, a } = await setup();
    a.vault.lock();
    const vaultId = vaultIdOf(server);
    // A delivery of a key of the tamperer's own to this passkey (its public key is in the record, in clear).
    const c = (await record(a))?.credentials[0];
    if (c === undefined) throw new Error('no credential');
    const forged = await deliverDataKey(randomBytes(32), fromBase64Url(c.publicKey), vaultId, 1, c.id);
    await rewriteRecord(a, (r) => ({ ...r, credentials: [{ ...c, delivery: { epoch: 1, ephemeralPublicKey: b64(forged.ephemeralPublicKey), wrappedDk: b64(forged.wrappedDk) } }] }));
    const reopened = await makeDevice(server, phone, { db: a.db });
    reopened.client.offline = true;
    await expect(reopened.vault.unlockWithPasskey()).rejects.toMatchObject({ code: 'untrusted-key' });
    expect(reopened.vault.status.state).toBe('locked');
    expect(reopened.vault.holdsKeyMaterial()).toBe(false);
  });
});

describe('a fresh device', () => {
  test('trusts the newest key, and confirms it once its records open', async () => {
    const { server, phone } = await setup();
    const c = await makeDevice(server, phone);
    const res = await c.vault.unlockWithPasskey();
    expect(res.sync).toMatchObject({ ok: true });
    const r = await record(c);
    expect(r?.keyCheck).toEqual({ epoch: 1, check: expect.any(String) });
    await c.vault.store.append(BOOK.slice(3, 4));
  });

  test('whose records do not open with the key it was given stops with a hard error and keeps nothing', async () => {
    const { server, phone } = await setup();
    await plant(server, 2);
    const c = await makeDevice(server, phone);
    await expect(c.vault.unlockWithPasskey()).rejects.toMatchObject({ code: 'untrusted-key' });
    expect(c.vault.status.state).toBe('empty');
    expect(c.vault.holdsKeyMaterial()).toBe(false);
    expect(await record(c)).toBeNull();
    expect(c.db.dump()).toEqual([]);
  });

  test('saves nothing until a full sync has confirmed its key', async () => {
    const { server, phone } = await setup();
    const c = await makeDevice(server, phone);
    c.client.hangList = true;
    const unlocking = c.vault.unlockWithPasskey();
    // Unlocks, then hangs in the first full sync. Wait by the clock, not by a count of turns: Web Crypto answers
    // from another thread, and on a busy runner a fixed number of turns can pass before it does. A failed
    // unlock stops the wait at once (it would leave the vault 'empty').
    let failed: { e: unknown } | null = null;
    unlocking.catch((e: unknown) => {
      failed = { e };
    });
    const until = Date.now() + 10_000;
    while (c.vault.status.state !== 'unlocked' && failed === null && Date.now() < until) await new Promise((r) => setTimeout(r, 5));
    if (failed !== null) throw (failed as { e: unknown }).e;
    expect(c.vault.status.state).toBe('unlocked');
    expect((await record(c))?.keyCheck?.unconfirmed).toBe(true);
    c.client.offline = true;
    await expect(c.vault.store.append(BOOK.slice(3, 4))).rejects.toMatchObject({ code: 'offline' });
  });

  test('the rule: no unreadable blob, or fewer than one in ten', () => {
    expect(keysReadable({ readable: 0, unreadable: 0 })).toBe(true);
    expect(keysReadable({ readable: 10, unreadable: 1 })).toBe(true);
    expect(keysReadable({ readable: 9, unreadable: 1 })).toBe(false);
    expect(keysReadable({ readable: 0, unreadable: 1 })).toBe(false);
    expect(keysReadable({ readable: 5, unreadable: 20 })).toBe(false);
  });
});

describe('the upgrade path: records from before key checks', () => {
  test.each([1, 3])('%i rotation(s) elsewhere, then unlocked online with its passkey: walks every step, gets a confirmed check', async (n) => {
    const { server, phone, a } = await setup();
    const b = await makeDevice(server, phone);
    await b.vault.unlockWithPasskey();
    b.vault.lock();
    await rewriteRecord(b, withoutKeyCheck);
    for (let i = 0; i < n; i++) await a.vault.rotateRecoveryCode();
    await a.vault.store.append(BOOK.slice(3, 4));
    await a.vault.sync();
    const reopened = await makeDevice(server, phone, { db: b.db });
    await reopened.vault.unlockWithPasskey();
    await reopened.vault.sync();
    const r = await record(reopened);
    expect(r?.keyCheck).toEqual({ epoch: n + 1, check: expect.any(String) });
    // The histories in between came from GET /api/history during the unlock.
    expect(Object.keys(r?.histories ?? {}).sort()).toEqual(Array.from({ length: n }, (_, i) => String(i + 2)));
    expect(await reopened.vault.store.list()).toEqual(BOOK.slice(0, 4));
  });

  test('unlocked with the recovery code on the device (its local wrapping, offline): a confirmed check', async () => {
    const { server, recoveryCode } = await setup();
    const b = await makeDevice(server, null);
    await b.vault.unlockWithRecoveryCode(recoveryCode);
    b.vault.lock();
    await rewriteRecord(b, withoutKeyCheck);
    const reopened = await makeDevice(server, null, { db: b.db });
    reopened.client.offline = true;
    await reopened.vault.unlockWithRecoveryCode(recoveryCode);
    expect((await record(reopened))?.keyCheck).toEqual({ epoch: 1, check: expect.any(String) });
    expect(await reopened.vault.store.list()).toEqual(BOOK.slice(0, 3));
  });

  test('unlocked with the new recovery code online after a rotation elsewhere: a confirmed check for the new epoch', async () => {
    const { server, a, recoveryCode } = await setup();
    const b = await makeDevice(server, null);
    await b.vault.unlockWithRecoveryCode(recoveryCode);
    b.vault.lock();
    await rewriteRecord(b, withoutKeyCheck);
    const { recoveryCode: next } = await a.vault.rotateRecoveryCode();
    const reopened = await makeDevice(server, null, { db: b.db });
    await reopened.vault.unlockWithRecoveryCode(next);
    expect((await record(reopened))?.keyCheck).toEqual({ epoch: 2, check: expect.any(String) });
    expect(await reopened.vault.store.list()).toEqual(BOOK.slice(0, 3));
  });

  test('unlocked with a passkey the record does not hold: unconfirmed; a planted key is refused when the records do not open', async () => {
    const { server, phone, recoveryCode } = await setup();
    // B was restored with the code, so its record holds no passkey; then an older build left no check.
    const b = await makeDevice(server, phone);
    await b.vault.unlockWithRecoveryCode(recoveryCode);
    b.vault.lock();
    await rewriteRecord(b, withoutKeyCheck);
    await plant(server, 2);
    const reopened = await makeDevice(server, phone, { db: b.db });
    await reopened.vault.unlockWithPasskey();
    await settle();
    expect((await record(reopened))?.keyCheck).toMatchObject({ epoch: 2, unconfirmed: true });
    expect(reopened.vault.status.sync).toMatchObject({ phase: 'error' });
    await expect(reopened.vault.store.append(BOOK.slice(3, 4))).rejects.toMatchObject({ code: 'untrusted-key' });
    // The refusal stays: the next sync compares again instead of clearing the error.
    expect(await reopened.vault.sync()).toMatchObject({ ok: false, reason: 'error' });
    expect(reopened.vault.status.sync.error).toMatch(/do not open/);
    expect(blobEpochs(server)).toEqual(new Set([1]));
    // Once the owner removes it, the recovery code proves the real key and replaces the unconfirmed check.
    reopened.vault.lock();
    unplant(server, 2);
    await reopened.vault.unlockWithRecoveryCode(recoveryCode);
    expect((await record(reopened))?.keyCheck).toEqual({ epoch: 1, check: expect.any(String) });
    expect(await reopened.vault.store.list()).toEqual(BOOK.slice(0, 3));
    // It doesn't lower the epoch it heard of on the code's word, and its record still holds the planted
    // delivery, so it stays read-only; forgetting it and restoring with the code gets it writing again.
    await reopened.vault.sync();
    await expect(reopened.vault.store.append(BOOK.slice(3, 4))).rejects.toMatchObject({ code: 'needs-session' });
    await reopened.vault.forgetDevice();
    await reopened.vault.unlockWithRecoveryCode(recoveryCode);
    await reopened.vault.store.append(BOOK.slice(3, 4));
    expect((await reopened.vault.sync()).ok).toBe(true);
    expect(blobEpochs(server)).toEqual(new Set([1]));
  });
});

describe('more paths', () => {
  test('while a fresh device is unconfirmed it does not rotate; the recovery code confirms it', async () => {
    const { server, phone, recoveryCode } = await setup();
    const c = await makeDevice(server, phone);
    server.failing.set('/api/blobs', 503);
    expect((await c.vault.unlockWithPasskey()).sync).toMatchObject({ ok: false });
    expect((await record(c))?.keyCheck?.unconfirmed).toBe(true);
    await expect(c.vault.rotateRecoveryCode()).rejects.toMatchObject({ code: 'needs-session' });
    expect(server.epoch()).toBe(1);
    c.vault.lock();
    await c.vault.unlockWithRecoveryCode(recoveryCode);
    expect((await record(c))?.keyCheck).toEqual({ epoch: 1, check: expect.any(String) });
    server.failing.delete('/api/blobs');
    await c.vault.sync();
    await c.vault.rotateRecoveryCode();
    expect(server.epoch()).toBe(2);
  });

  test('an unconfirmed fresh device rotates once a full sync has confirmed its key', async () => {
    const { server, phone } = await setup();
    const c = await makeDevice(server, phone);
    server.failing.set('/api/blobs', 503);
    await c.vault.unlockWithPasskey();
    server.failing.delete('/api/blobs');
    await c.vault.rotateRecoveryCode();
    expect(server.epoch()).toBe(2);
    expect((await record(c))?.keyCheck).toEqual({ epoch: 2, check: expect.any(String) });
  });

  test('fetching a history during unlock has the unlock timeout', async () => {
    const { server, phone, a } = await setup();
    const b = await makeDevice(server, phone, { unlockNetworkMs: 50 });
    await b.vault.unlockWithPasskey();
    b.vault.lock();
    await a.vault.rotateRecoveryCode();
    await a.vault.rotateRecoveryCode();
    b.client.hang = (path) => path.startsWith('/api/history');
    await expect(b.vault.unlockWithPasskey()).rejects.toMatchObject({ code: 'timeout' });
    expect(b.vault.status.state).toBe('locked');
    expect((await record(b))?.keyCheck?.epoch).toBe(1);
  });

  test('a bad delivery stored on the device: online, the server\'s delivery is tried instead (and kept)', async () => {
    const { server, phone, a } = await setup();
    a.vault.lock();
    const c = (await record(a))?.credentials[0];
    if (c === undefined) throw new Error('no credential');
    const forged = await deliverDataKey(randomBytes(32), fromBase64Url(c.publicKey), vaultIdOf(server), 1, c.id);
    await rewriteRecord(a, (r) => ({ ...r, credentials: [{ ...c, delivery: { epoch: 1, ephemeralPublicKey: b64(forged.ephemeralPublicKey), wrappedDk: b64(forged.wrappedDk) } }] }));
    const reopened = await makeDevice(server, phone, { db: a.db });
    await reopened.vault.unlockWithPasskey();
    const genuine = server.deliveries.get(`1/${c.id}`);
    expect((await record(reopened))?.credentials[0]?.delivery).toEqual({ epoch: 1, ephemeralPublicKey: genuine?.ephemeralPublicKey, wrappedDk: genuine?.wrappedDk });
    expect(await reopened.vault.store.list()).toEqual(BOOK.slice(0, 3));
  });

  test('a damaged key check is dropped (not every unlock locked out): unconfirmed until the recovery code confirms it', async () => {
    for (const bad of [{ epoch: 1, check: 'not-a-check' }, { epoch: 0, check: 'A'.repeat(38) }, { epoch: 1, check: 'A'.repeat(37) + 'B' }, 'x']) {
      const r = parseRecord({ format: 2, vaultId: 'v', credentials: [], epoch: 1, keyCheck: bad });
      expect(r).toMatchObject({ keyCheck: null, keyCheckLost: true });
    }
    expect(parseRecord({ format: 2, vaultId: 'v', credentials: [], epoch: 1 })?.keyCheckLost).toBeUndefined();
    const { server, phone, a, recoveryCode } = await setup();
    a.vault.lock();
    await rewriteRecord(a, (r) => ({ ...r, keyCheck: { epoch: 1, check: 'not-a-check' } }));
    const reopened = await makeDevice(server, phone, { db: a.db });
    reopened.client.offline = true;
    await reopened.vault.unlockWithPasskey();
    const r = await record(reopened);
    expect(r?.keyCheck).toMatchObject({ epoch: 1, unconfirmed: true });
    expect(r?.keyCheckLost).toBeUndefined();
    await expect(reopened.vault.store.append(BOOK.slice(3, 4))).rejects.toMatchObject({ code: 'offline' });
    reopened.vault.lock();
    await reopened.vault.unlockWithRecoveryCode(recoveryCode);
    expect((await record(reopened))?.keyCheck).toEqual({ epoch: 1, check: expect.any(String) });
    await reopened.vault.store.append(BOOK.slice(3, 4));
  });

  test('a refused fresh unlock removes only what it stored (leftovers of an older record that did not parse stay)', async () => {
    const { server, phone } = await setup();
    await plant(server, 2);
    const db = createMemoryDb();
    const leftovers = [
      { type: 'put', store: 'vault', key: RECORD_KEY, value: { format: 1, vaultId: 'older' } },
      { type: 'put', store: 'blobs', key: 'e/0000000000001-0000000000000000', value: new Uint8Array(3) },
      { type: 'put', store: 'outbox', key: 'older-1', value: new Uint8Array(3) },
    ] as const;
    await db.write([...leftovers]);
    const before = db.dump();
    const c = await makeDevice(server, phone, { db });
    expect(c.vault.status.state).toBe('empty');
    await expect(c.vault.unlockWithPasskey()).rejects.toMatchObject({ code: 'untrusted-key' });
    expect(c.vault.status.state).toBe('empty');
    expect(db.dump()).toEqual(before);
  });
});
