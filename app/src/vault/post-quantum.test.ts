// Protocol v3 (docs/post-quantum-plan.md, docs/sync-protocol.md): each passkey gets one ML-KEM-1024
// key pair (the quiet upgrade), the switch-over rotation delivers every passkey's key v3 (hybrid
// ECDH + ML-KEM) and writes `pq: true`, and from then on a device that has seen a v3 delivery
// (`pqSince`) produces and accepts only v3, whatever the server says. Synthetic data only.
import type { Entry } from '@bitcoin-basis/engine';
import { describe, expect, test } from 'vitest';
import { buildDemoBook } from '../demo/demo-data.ts';
import { concatBytes, fromBase64Url, randomBytes, toBase64Url, type Bytes } from './bytes.ts';
import {
  bindCredential,
  bindCredentialV3,
  deliverDataKey,
  deliverDataKeyV3,
  deriveRecoveryKek,
  generateKemKey,
  importDataKey,
  openHistoryBytes,
  openHistoryBytesV,
  sealHistory,
  unwrapDataKeyBytes,
  verifyCredentialBindingV3,
  wrapAad,
} from './keys.ts';
import { RECORD_KEY, parseRecord } from './record.ts';
import { parseRecoveryCode } from './recovery-code.ts';
import { FakeAuthenticator } from './test/fake-authenticator.ts';
import { FakeServer } from './test/fake-server.ts';
import { makeDevice, type Device } from './test/harness.ts';

const SETUP = 'setup-0123456789';
const BOOK: readonly Entry[] = buildDemoBook().entries;
const b64 = toBase64Url;

const record = async (d: Device) => parseRecord(await d.db.get('vault', RECORD_KEY));
const vaultIdOf = (server: FakeServer) => (server.claimed as { vaultId: string }).vaultId;
const only = <T>(xs: Iterable<T>): T => {
  const all = [...xs];
  if (all.length !== 1) throw new Error(`expected one, got ${all.length}`);
  return all[0] as T;
};

/** The raw keys DK_1..DK_version from the recovery code of `version` and a copy of storage (what its holder gets). */
async function rawKeysFromCode(server: FakeServer, code: string, version: number): Promise<Bytes> {
  const vaultId = vaultIdOf(server);
  const rec = server.recovery.get(version);
  if (rec === undefined) throw new Error('no such recovery version');
  const { secret } = await parseRecoveryCode(code);
  const kek = await deriveRecoveryKek(secret, fromBase64Url(rec.salt));
  // From the switch-over on, the recovery wrapping is sealed as v3.
  const wrapped = fromBase64Url(rec.wrappedDk);
  const dk = await unwrapDataKeyBytes(wrapped, kek, wrapAad(vaultId, { type: 'recovery', version, v3: true })).catch(() => unwrapDataKeyBytes(wrapped, kek, wrapAad(vaultId, { type: 'recovery', version })));
  const h = server.histories.get(version);
  const older = h === undefined ? new Uint8Array(0) : await openHistoryBytes(fromBase64Url(h), await importDataKey(dk), vaultId, version);
  return concatBytes(older, dk);
}

/** The data key of `epoch`, as a non-extractable key, from that epoch's recovery code. */
async function dkOf(server: FakeServer, code: string, epoch: number): Promise<CryptoKey> {
  const raw = await rawKeysFromCode(server, code, epoch);
  return importDataKey(raw.slice(32 * (epoch - 1)));
}

/** A vault set up on a browser without ML-KEM (as today: no KEM keys anywhere), with a few entries. */
async function classicVault() {
  const server = new FakeServer(SETUP);
  const phone = new FakeAuthenticator('phone');
  const a = await makeDevice(server, phone, { mlKem: false });
  const { recoveryCode } = await a.vault.create({ setupCode: SETUP });
  await a.vault.store.append(BOOK.slice(0, 3));
  await a.vault.sync();
  return { server, phone, a, recoveryCode };
}

/** A vault whose passkey is ready (set up with ML-KEM here), switched over to post-quantum on device `a`. */
async function switchedVault() {
  const server = new FakeServer(SETUP);
  const phone = new FakeAuthenticator('phone');
  const a = await makeDevice(server, phone);
  await a.vault.create({ setupCode: SETUP });
  await a.vault.store.append(BOOK.slice(0, 3));
  await a.vault.sync();
  const { recoveryCode } = await a.vault.turnOnPostQuantum();
  return { server, phone, a, recoveryCode };
}

describe('the quiet upgrade (before the switch)', () => {
  test('with ML-KEM, setup gives the first passkey its ML-KEM key at once; its delivery stays classic', async () => {
    const server = new FakeServer(SETUP);
    const a = await makeDevice(server, new FakeAuthenticator('phone'));
    const { credentialId } = await a.vault.create({ setupCode: SETUP });
    const kem = server.kems.get(`1/${credentialId}`);
    expect(kem).toBeDefined();
    expect(server.deliveries.get(`1/${credentialId}`)?.v).toBeUndefined();
    const r = await record(a);
    expect(r?.credentials[0]).toMatchObject({ kemPublicKey: kem?.publicKey, wrappedKemSeed: kem?.wrappedSeed });
    expect(r?.pqSince).toBeUndefined();
    expect(await a.vault.postQuantumStatus()).toEqual({ supported: true, on: false, ready: 1, total: 1, canTurnOn: true, since: null, stuck: false });
  });

  test('a passkey without one gets it at its next online unlock in Chrome, with no extra prompt, bound under the current key', async () => {
    const { server, phone, a, recoveryCode } = await classicVault();
    expect(server.kems.size).toBe(0);
    // A browser without ML-KEM never uploads one, and can't count.
    expect(await a.vault.postQuantumStatus()).toEqual({ supported: false, on: false, ready: 0, total: 1, canTurnOn: false, since: null, stuck: false });
    const b = await makeDevice(server, phone);
    const prompts = phone.calls.get;
    await b.vault.unlockWithPasskey();
    expect(phone.calls.get - prompts).toBe(1);
    const id = only(server.creds.keys());
    const kem = server.kems.get(`1/${id}`);
    expect(kem).toBeDefined();
    const ec = fromBase64Url(server.creds.get(id)?.credentialKey.publicKey as string);
    expect(await verifyCredentialBindingV3(await dkOf(server, recoveryCode, 1), vaultIdOf(server), id, 1, ec, fromBase64Url(kem?.publicKey as string), fromBase64Url(kem?.binding as string))).toBe(true);
    expect((await record(b))?.credentials[0]).toMatchObject({ kemPublicKey: kem?.publicKey });
    expect(await b.vault.postQuantumStatus()).toMatchObject({ supported: true, on: false, ready: 1, total: 1, canTurnOn: true });
    // Unlocking again changes nothing (already vouched for).
    b.vault.lock();
    await b.vault.unlockWithPasskey();
    expect(server.kems.size).toBe(1);
  });

  test('after a classic rotation the same key pair is vouched for again in the new epoch (one key pair per passkey, ever)', async () => {
    const server = new FakeServer(SETUP);
    const phone = new FakeAuthenticator('phone');
    const a = await makeDevice(server, phone);
    const { credentialId } = await a.vault.create({ setupCode: SETUP });
    // A classic rotation (e.g. from a browser without ML-KEM) leaves only an EC-only binding.
    const c = await makeDevice(server, phone, { mlKem: false });
    await c.vault.unlockWithPasskey();
    const { recoveryCode } = await c.vault.rotateRecoveryCode();
    expect(server.deliveries.get(`2/${credentialId}`)?.v).toBeUndefined();
    await a.vault.sync();
    expect(await a.vault.postQuantumStatus()).toMatchObject({ ready: 0, total: 1 });
    a.vault.lock();
    await a.vault.unlockWithPasskey();
    const k1 = server.kems.get(`1/${credentialId}`);
    const k2 = server.kems.get(`2/${credentialId}`);
    expect(k2?.publicKey).toBe(k1?.publicKey);
    expect(k2?.wrappedSeed).toBe(k1?.wrappedSeed);
    const ec = fromBase64Url(server.creds.get(credentialId)?.credentialKey.publicKey as string);
    expect(await verifyCredentialBindingV3(await dkOf(server, recoveryCode, 2), vaultIdOf(server), credentialId, 2, ec, fromBase64Url(k2?.publicKey as string), fromBase64Url(k2?.binding as string))).toBe(true);
    expect(await a.vault.postQuantumStatus()).toMatchObject({ ready: 1, total: 1, canTurnOn: true });
  });

  test('two devices racing to make the first key pair: the one that loses takes the stored one', async () => {
    const { server, phone } = await classicVault();
    const a = await makeDevice(server, phone);
    const b = await makeDevice(server, phone);
    let raced = false;
    server.beforeRequest = async (method, path) => {
      if (method !== 'POST' || path !== '/api/credentials/kem' || raced) return;
      raced = true;
      // B unlocks and stores its key while A's upload is on its way.
      await b.vault.unlockWithPasskey();
    };
    await a.vault.unlockWithPasskey();
    server.beforeRequest = null;
    const id = only(server.creds.keys());
    const stored = only(server.kems.values());
    expect((await record(b))?.credentials[0]?.kemPublicKey).toBe(stored.publicKey);
    expect((await record(a))?.credentials[0]?.kemPublicKey).toBe(stored.publicKey);
    expect(server.kems.has(`1/${id}`)).toBe(true);
  });

  test('a device whose key is not confirmed yet uploads nothing', async () => {
    const { server, phone } = await classicVault();
    const c = await makeDevice(server, phone);
    server.failing.set('/api/blobs', 503);
    await c.vault.unlockWithPasskey();
    expect((await record(c))?.keyCheck?.unconfirmed).toBe(true);
    expect(server.kems.size).toBe(0);
  });
});

describe('turning it on: the switch-over rotation', () => {
  test('refused until every passkey is ready; then v3 to every passkey, pq in the recovery record, a new code once', async () => {
    const { server, phone, a } = await classicVault();
    // A second passkey, registered from the classic browser: no ML-KEM key.
    const key = new FakeAuthenticator('key');
    const b = await makeDevice(server, key);
    await a.vault.addPasskey();
    void b;
    const chrome = await makeDevice(server, phone);
    await chrome.vault.unlockWithPasskey();
    expect(await chrome.vault.postQuantumStatus()).toMatchObject({ on: false, ready: 1, total: 2, canTurnOn: false });
    await expect(chrome.vault.turnOnPostQuantum()).rejects.toMatchObject({ code: 'pq-not-ready' });
    expect(server.epoch()).toBe(1);
    // A browser without ML-KEM can't turn it on at all.
    await expect(a.vault.turnOnPostQuantum()).rejects.toMatchObject({ code: 'pq-unsupported' });
  });

  test('switches over: every delivery v3, pqSince recorded, the old code dead, and every device keeps reading', async () => {
    const { server, phone, a, recoveryCode: oldCode } = await classicVault();
    const chrome = await makeDevice(server, phone);
    await chrome.vault.unlockWithPasskey();
    const { recoveryCode } = await chrome.vault.turnOnPostQuantum();
    expect(recoveryCode).not.toBe(oldCode);
    expect(server.epoch()).toBe(2);
    expect(server.recovery.get(2)?.pq).toBe(true);
    const id = only(server.creds.keys());
    expect(server.deliveries.get(`2/${id}`)).toMatchObject({ v: 3, kemCiphertext: expect.any(String), binding: expect.any(String) });
    expect((await record(chrome))?.pqSince).toBe(2);
    // "On since" is the switch-over's time on the server, the same on every device, and kept for offline.
    const switchedAt = Date.parse(server.recovery.get(2)?.createdAt as string);
    expect(await chrome.vault.postQuantumStatus()).toMatchObject({ supported: true, on: true, canTurnOn: false, since: switchedAt });
    expect((await record(chrome))?.pqSinceAt).toBe(switchedAt);
    await chrome.vault.store.append(BOOK.slice(3, 4));
    expect((await chrome.vault.sync()).ok).toBe(true);
    // A fresh Chrome device unlocks with the passkey (v3) and reads everything.
    const fresh = await makeDevice(server, phone);
    await fresh.vault.unlockWithPasskey();
    expect(await fresh.vault.store.list()).toEqual(BOOK.slice(0, 4));
    expect((await record(fresh))?.pqSince).toBe(2);
    // After a later rotation, another device shows the same date, offline too.
    await chrome.vault.rotateRecoveryCode();
    const later = await makeDevice(server, phone);
    await later.vault.unlockWithPasskey();
    await later.vault.sync();
    later.vault.lock();
    later.client.offline = true;
    await later.vault.unlockWithPasskey();
    expect(await later.vault.postQuantumStatus()).toMatchObject({ on: true, since: switchedAt });
    later.client.offline = false;
    const newest = (await chrome.vault.rotateRecoveryCode()).recoveryCode;
    // The recovery code still works anywhere, the old one nowhere.
    const byCode = await makeDevice(server, null);
    await expect(byCode.vault.unlockWithRecoveryCode(oldCode)).rejects.toMatchObject({ code: 'wrong-recovery-code' });
    await expect(byCode.vault.unlockWithRecoveryCode(recoveryCode)).rejects.toMatchObject({ code: 'wrong-recovery-code' });
    await byCode.vault.unlockWithRecoveryCode(newest);
    expect(await byCode.vault.store.list()).toEqual(BOOK.slice(0, 4));
    void a;
  });

  test('a browser without ML-KEM: the passkey no longer opens there ("this browser can\'t"), never a raw KeyError; the recovery code does', async () => {
    const { server, phone, recoveryCode } = await switchedVault();
    const safari = await makeDevice(server, phone, { mlKem: false });
    await expect(safari.vault.unlockWithPasskey()).rejects.toMatchObject({ name: 'VaultError', code: 'pq-unsupported' });
    await safari.vault.unlockWithRecoveryCode(recoveryCode);
    expect(await safari.vault.store.list()).toEqual(BOOK.slice(0, 3));
    // Adding a passkey there is refused plainly too (the server wants an ML-KEM key now).
    await expect(safari.vault.addPasskey()).rejects.toMatchObject({ code: 'pq-unsupported' });
  });

  test('a session unlocked before its passkey was upgraded asks to unlock again; unlocking again opens the v3 key', async () => {
    const { server, phone } = await classicVault();
    // B unlocks online, but its upgrade doesn't get through: no ML-KEM key in this session.
    const b = await makeDevice(server, phone);
    server.failing.set('/api/credentials/kem', 503);
    await b.vault.unlockWithPasskey();
    server.failing.delete('/api/credentials/kem');
    expect((await record(b))?.credentials[0]?.kemPublicKey).toBeUndefined();
    // Meanwhile Chrome upgrades the passkey and switches over.
    const chrome = await makeDevice(server, phone);
    await chrome.vault.unlockWithPasskey();
    await chrome.vault.turnOnPostQuantum();
    // The newer key arrives v3, and this session can't open it.
    expect(await b.vault.sync()).toMatchObject({ ok: false });
    expect(b.vault.status.sync.error).toMatch(/unlock-again/);
    await expect(b.vault.store.append(BOOK.slice(3, 4))).rejects.toMatchObject({ code: 'unlock-again' });
    b.vault.lock();
    await b.vault.unlockWithPasskey();
    await b.vault.store.append(BOOK.slice(3, 4));
    expect((await b.vault.sync()).ok).toBe(true);
    expect((await record(b))?.pqSince).toBe(2);
  });

  test('unlocked offline, then signed in to sync: the sign-in opens the ML-KEM key too, so the v3 key arrives with no second unlock', async () => {
    const { server, phone } = await classicVault();
    const b = await makeDevice(server, phone);
    server.failing.set('/api/credentials/kem', 503);
    await b.vault.unlockWithPasskey();
    server.failing.delete('/api/credentials/kem');
    b.vault.lock();
    b.client.offline = true;
    await b.vault.unlockWithPasskey();
    // Meanwhile Chrome upgrades the passkey and switches over.
    const chrome = await makeDevice(server, phone);
    await chrome.vault.unlockWithPasskey();
    await chrome.vault.turnOnPostQuantum();
    b.client.offline = false;
    const prompts = phone.calls.get;
    expect(await b.vault.connect()).toMatchObject({ ok: true });
    expect(phone.calls.get - prompts).toBe(1);
    const id = only(server.creds.keys());
    expect(server.deliveries.get(`2/${id}`)?.v).toBe(3);
    const r = await record(b);
    expect(r?.pqSince).toBe(2);
    expect(r?.credentials[0]).toMatchObject({ kemPublicKey: server.kems.get(`1/${id}`)?.publicKey, delivery: { epoch: 2 } });
    await b.vault.store.append(BOOK.slice(3, 4));
    expect((await b.vault.sync()).ok).toBe(true);
  });

  test('signed in after an offline unlock, a passkey without an ML-KEM key gets one then (the quiet upgrade, no extra prompt)', async () => {
    const { server, phone } = await classicVault();
    const b = await makeDevice(server, phone);
    server.failing.set('/api/credentials/kem', 503);
    await b.vault.unlockWithPasskey();
    server.failing.delete('/api/credentials/kem');
    b.vault.lock();
    b.client.offline = true;
    await b.vault.unlockWithPasskey();
    b.client.offline = false;
    expect(server.kems.size).toBe(0);
    const prompts = phone.calls.get;
    expect(await b.vault.connect()).toMatchObject({ ok: true });
    expect(phone.calls.get - prompts).toBe(1);
    const kem = only(server.kems.values());
    expect((await record(b))?.credentials[0]?.kemPublicKey).toBe(kem.publicKey);
    expect(await b.vault.postQuantumStatus()).toMatchObject({ ready: 1, total: 1, canTurnOn: true });
    // A sign-in with the key already here changes nothing.
    expect(await b.vault.connect()).toMatchObject({ ok: true });
    expect(server.kems.size).toBe(1);
  });
});

describe('after the switch, the device decides', () => {
  test('every later rotation is v3, even when the server\'s flag is gone; new passkeys come with an ML-KEM key and a v3 delivery', async () => {
    const { server, a } = await switchedVault();
    // A storage writer drops the flag: this device keeps producing v3 only.
    delete server.recovery.get(2)?.pq;
    await a.vault.rotateRecoveryCode();
    expect(server.recovery.get(3)?.pq).toBe(true);
    for (const id of server.creds.keys()) expect(server.deliveries.get(`3/${id}`)?.v).toBe(3);
    // A new passkey: its one ML-KEM key with the registration, and a v3 delivery.
    const { credentialId } = await a.vault.addPasskey();
    expect(server.kems.get(`3/${credentialId}`)).toBeDefined();
    expect(server.deliveries.get(`3/${credentialId}`)?.v).toBe(3);
    // Both passkeys are vouched for at the next rotation (one by its v3 delivery, one by its KEM record).
    expect(await a.vault.postQuantumStatus()).toMatchObject({ on: true, ready: 2, total: 2 });
    await a.vault.rotateRecoveryCode();
    for (const id of server.creds.keys()) expect(server.deliveries.get(`4/${id}`)?.v).toBe(3);
  });

  test('a classic delivery for an epoch at or after pqSince is refused, even one that chains back (the server flag rewritten too)', async () => {
    const { server, a, recoveryCode } = await switchedVault();
    // Someone with storage write and the current code plants epoch 3 the classic way: a genuine
    // history (it chains back to DK_2) and a v2 delivery, with no `pq` anywhere.
    const vaultId = vaultIdOf(server);
    const older = await rawKeysFromCode(server, recoveryCode, 2);
    const raw3 = randomBytes(32);
    const dk3 = await importDataKey(raw3);
    server.histories.set(3, b64(await sealHistory(older, dk3, vaultId, 3)));
    for (const [id, c] of server.creds) {
      const pub = fromBase64Url(c.credentialKey.publicKey);
      const d = await deliverDataKey(raw3, pub, vaultId, 3, id);
      server.deliveries.set(`3/${id}`, { ephemeralPublicKey: b64(d.ephemeralPublicKey), wrappedDk: b64(d.wrappedDk), binding: b64(await bindCredential(dk3, vaultId, id, 3, pub)) });
    }
    server.recovery.set(3, { salt: b64(randomBytes(32)), authVerifier: b64(randomBytes(32)), wrappedDk: b64(randomBytes(60)) });
    expect(await a.vault.sync()).toMatchObject({ ok: false });
    expect(a.vault.status.sync.error).toMatch(/classic/);
    const r = await record(a);
    expect(r).toMatchObject({ epoch: 2, pqSince: 2, keyCheck: { epoch: 2 } });
  });
});

describe('a planted or swapped ML-KEM key gets nothing', () => {
  test('a planted KEM record (the attacker\'s own key, for a passkey without one): not ready, never delivered to', async () => {
    const { server, phone } = await classicVault();
    const id = only(server.creds.keys());
    const theirs = await generateKemKey();
    server.kems.set(`1/${id}`, { publicKey: b64(theirs.publicKey), wrappedSeed: b64(randomBytes(92)), binding: b64(randomBytes(28)) });
    const chrome = await makeDevice(server, phone);
    await chrome.vault.unlockWithPasskey();
    // Its seed doesn't open under the passkey's KEK, so it isn't taken; the device can't store its own
    // (one key per passkey: the server refuses a different one), so the passkey stays not ready.
    expect((await record(chrome))?.credentials[0]?.kemPublicKey).toBeUndefined();
    // Settings says why (it has to be removed by hand), not "unlock once more".
    expect(await chrome.vault.postQuantumStatus()).toMatchObject({ ready: 0, total: 1, canTurnOn: false, stuck: true });
    await expect(chrome.vault.turnOnPostQuantum()).rejects.toMatchObject({ code: 'pq-not-ready' });
    expect(server.epoch()).toBe(1);
    // Once the owner deletes it, the next unlock stores the passkey's own key.
    server.kems.delete(`1/${id}`);
    chrome.vault.lock();
    await chrome.vault.unlockWithPasskey();
    expect(await chrome.vault.postQuantumStatus()).toMatchObject({ ready: 1, total: 1, canTurnOn: true, stuck: false });
  });

  test('a swapped public key in a genuine KEM record: the v3 binding no longer verifies; nothing is delivered to it', async () => {
    const server = new FakeServer(SETUP);
    const phone = new FakeAuthenticator('phone');
    const a = await makeDevice(server, phone);
    const { credentialId } = await a.vault.create({ setupCode: SETUP });
    const genuine = server.kems.get(`1/${credentialId}`);
    const theirs = await generateKemKey();
    server.kems.set(`1/${credentialId}`, { ...(genuine as NonNullable<typeof genuine>), publicKey: b64(theirs.publicKey) });
    expect(await a.vault.postQuantumStatus()).toMatchObject({ ready: 0, total: 1 });
    await expect(a.vault.turnOnPostQuantum()).rejects.toMatchObject({ code: 'pq-not-ready' });
    expect(server.epoch()).toBe(1);
    // A fresh device doesn't take the swapped key either (it doesn't match the seed).
    const fresh = await makeDevice(server, phone);
    await fresh.vault.unlockWithPasskey();
    expect((await record(fresh))?.credentials[0]?.kemPublicKey).not.toBe(b64(theirs.publicKey));
  });

  test('after the switch, a swapped KEM key makes the next rotation refuse that passkey', async () => {
    const { server, a } = await switchedVault();
    const id = only(server.creds.keys());
    const genuine = server.kems.get(`1/${id}`) as NonNullable<ReturnType<typeof server.kems.get>>;
    server.kems.set(`1/${id}`, { ...genuine, publicKey: b64((await generateKemKey()).publicKey) });
    await expect(a.vault.rotateRecoveryCode()).rejects.toMatchObject({ code: 'server' });
    expect(server.epoch()).toBe(2);
  });
});

describe('only key holders can say it is on (security review)', () => {
  test('the switch-over seals its history and recovery wrapping as v3; a rotation before it does not', async () => {
    const { server, recoveryCode } = await switchedVault();
    const vaultId = vaultIdOf(server);
    const dk2 = await dkOf(server, recoveryCode, 2);
    expect((await openHistoryBytesV(fromBase64Url(server.histories.get(2) as string), dk2, vaultId, 2)).v3).toBe(true);
    const { server: s2, phone } = await classicVault();
    const a = await makeDevice(s2, phone, { mlKem: false });
    await a.vault.unlockWithPasskey();
    const { recoveryCode: c2 } = await a.vault.rotateRecoveryCode();
    expect((await openHistoryBytesV(fromBase64Url(s2.histories.get(2) as string), await dkOf(s2, c2, 2), vaultIdOf(s2), 2)).v3).toBe(false);
  });

  test('a recovery-code device with the server flag rolled back: it learns pqSince from the v3-sealed wrapping and history; adding a passkey and rotating stay v3, or are refused', async () => {
    const { server, recoveryCode } = await switchedVault();
    // A storage writer removes the flag from the current recovery record.
    delete (server.recovery.get(2) as { pq?: true }).pq;
    expect(server.pqOn()).toBe(false);
    const laptop = await makeDevice(server, new FakeAuthenticator('laptop'));
    await laptop.vault.unlockWithRecoveryCode(recoveryCode);
    expect((await record(laptop))?.pqSince).toBe(2);
    const { credentialId } = await laptop.vault.addPasskey();
    expect(server.deliveries.get(`2/${credentialId}`)).toMatchObject({ v: 3, kemCiphertext: expect.any(String) });
    expect(server.kems.has(`2/${credentialId}`)).toBe(true);
    const { recoveryCode: next } = await laptop.vault.rotateRecoveryCode();
    expect(server.recovery.get(3)?.pq).toBe(true);
    for (const id of server.creds.keys()) expect(server.deliveries.get(`3/${id}`)?.v).toBe(3);
    // Rolled back again: a browser without ML-KEM unlocked with the code adds no classic passkey.
    delete (server.recovery.get(3) as { pq?: true }).pq;
    const safari = await makeDevice(server, new FakeAuthenticator('safari'), { mlKem: false });
    await safari.vault.unlockWithRecoveryCode(next);
    expect((await record(safari))?.pqSince).toBe(3);
    await expect(safari.vault.addPasskey()).rejects.toMatchObject({ code: 'pq-unsupported' });
    expect(server.creds.size).toBe(2);
  });

  test('a v3 delivery with a classic key history, for an epoch at or after pqSince, is refused', async () => {
    const { server, a, recoveryCode } = await switchedVault();
    const vaultId = vaultIdOf(server);
    const older = await rawKeysFromCode(server, recoveryCode, 2);
    const raw3 = randomBytes(32);
    const dk3 = await importDataKey(raw3);
    // Planted by someone holding DK_2: a genuine v3 delivery, but the history sealed the classic way.
    server.histories.set(3, b64(await sealHistory(older, dk3, vaultId, 3)));
    for (const [id, c] of server.creds) {
      const ec = fromBase64Url(c.credentialKey.publicKey);
      const kem = fromBase64Url(server.kems.get(`1/${id}`)?.publicKey as string);
      const d = await deliverDataKeyV3(raw3, ec, kem, vaultId, 3, id);
      server.deliveries.set(`3/${id}`, { v: 3, ephemeralPublicKey: b64(d.ephemeralPublicKey), kemCiphertext: b64(d.kemCiphertext), wrappedDk: b64(d.wrappedDk), binding: b64(await bindCredentialV3(dk3, vaultId, id, 3, ec, kem)) });
    }
    server.recovery.set(3, { salt: b64(randomBytes(32)), authVerifier: b64(randomBytes(32)), wrappedDk: b64(randomBytes(60)), pq: true });
    expect(await a.vault.sync()).toMatchObject({ ok: false });
    expect(a.vault.status.sync.error).toMatch(/classic \(v2\) key history for epoch 3/);
    expect(await record(a)).toMatchObject({ epoch: 2, pqSince: 2, keyCheck: { epoch: 2 } });
  });
});

describe('a lost answer to the rotation', () => {
  test('it landed: the new code is shown and kept; it did not: the error stays and nothing changes', async () => {
    const server = new FakeServer(SETUP);
    const a = await makeDevice(server, new FakeAuthenticator('phone'));
    await a.vault.create({ setupCode: SETUP });
    a.client.loseAnswer = (path) => path === '/api/recovery/rotate';
    const { recoveryCode } = await a.vault.turnOnPostQuantum();
    expect(server.recovery.get(2)?.pq).toBe(true);
    expect(await record(a)).toMatchObject({ epoch: 2, pqSince: 2, recovery: { version: 2 } });
    const byCode = await makeDevice(server, null);
    await byCode.vault.unlockWithRecoveryCode(recoveryCode);
    expect(byCode.vault.status.state).toBe('unlocked');

    // The server refused it (nothing stored), and the answer was lost too: still an error.
    server.failing.set('/api/recovery/rotate', 503);
    await expect(a.vault.rotateRecoveryCode()).rejects.toMatchObject({ name: 'VaultError' });
    a.client.loseAnswer = null;
    server.failing.delete('/api/recovery/rotate');
    expect(server.epoch()).toBe(2);
    expect((await record(a))?.epoch).toBe(2);
  });
});

describe('other passkeys on this device after a v3 refresh', () => {
  test('a second local passkey keeps its ML-KEM key with its v3 delivery, so it unlocks offline', async () => {
    const server = new FakeServer(SETUP);
    const mac = new FakeAuthenticator('mac');
    const e = await makeDevice(server, mac);
    await e.vault.create({ setupCode: SETUP });
    await e.vault.addPasskey();
    const [p1, p2] = mac.creds;
    if (p1 === undefined || p2 === undefined) throw new Error('two passkeys expected');
    // This device's copy of the second passkey has no ML-KEM fields (stored before it had them here).
    await e.db.write([{ type: 'update', store: 'vault', key: RECORD_KEY, fn: (old) => {
      const r = parseRecord(old);
      if (r === null) return old;
      return { ...r, credentials: r.credentials.map((c) => (c.id === b64(p2.id) ? { ...c, kemPublicKey: undefined, wrappedKemSeed: undefined } : c)) };
    } }]);
    // Another device switches over; this one takes the v3 key with its first passkey's session.
    const f = await makeDevice(server, mac);
    mac.choose = (cs) => cs.find((c) => c === p1);
    await f.vault.unlockWithPasskey();
    await f.vault.turnOnPostQuantum();
    expect((await e.vault.sync()).ok).toBe(true);
    const stored = (await record(e))?.credentials.find((c) => c.id === b64(p2.id));
    expect(stored).toMatchObject({ kemPublicKey: expect.any(String), wrappedKemSeed: expect.any(String), delivery: { epoch: 2, kemCiphertext: expect.any(String) } });
    // Offline, with only the second passkey at hand.
    e.vault.lock();
    e.client.offline = true;
    mac.creds.splice(0, 1);
    await e.vault.unlockWithPasskey();
    expect(e.vault.status.state).toBe('unlocked');
    expect(await e.vault.store.list()).toEqual([]);
  });
});
