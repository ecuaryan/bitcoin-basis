// Protocol v3 (post-quantum key delivery) on the server: ML-KEM key records, v3 deliveries, and the
// `pq` rules once the switch-over rotation has written `pq: true` into the current recovery record.
// The server can't check any key material; it checks sizes, epochs, who may write, and the mode.
import type { R2Bucket } from '@cloudflare/workers-types';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { b64u, SoftAuthenticator } from './authenticator.ts';
import { claimVault, Client, fakeKem, fakeRotation, fakeV3Delivery, startServer } from './harness.ts';

const server = startServer();
beforeAll(() => server.listen(), 60_000);
beforeEach(() => server.reset(), 60_000);
afterAll(() => server.close());

const env = () => server.getWorker<{ DATA: R2Bucket }>().getEnv();
const jsonAt = async (key: string) => {
  const o = await (await env()).DATA.get(key);
  return o ? ((await o.json()) as Record<string, unknown>) : null;
};

/** `client` rotates to `version` with `body` (a fresh rotate step-up from `auth`). */
async function rotate(client: Client, auth: SoftAuthenticator, body: Record<string, unknown>) {
  return client.post('/api/recovery/rotate', { ...body, stepUp: await client.stepUp(auth, 'rotate') });
}

/** A fresh client (its own IP for the rate limiter) signed in with `auth`: a session whose `cid` is `auth`. */
async function as(auth: SoftAuthenticator) {
  const c = new Client(server);
  expect((await c.login(auth)).status).toBe(200);
  return c;
}

/** Registers `added` (stepping up with `existing`) with an ML-KEM key and, optionally, a v3 delivery. */
async function addPasskeyV3(client: Client, added: SoftAuthenticator, existing: SoftAuthenticator, epoch: number, v3 = true) {
  return client.addPasskey(added, existing, { kem: fakeKem(), ...(v3 ? { delivery: { ...fakeV3Delivery(), epoch } } : {}) }, epoch);
}

describe('ML-KEM key records', () => {
  it('only the passkey\'s own session stores one, for the current epoch, once, and always the same key', async () => {
    const { client, auth, vault } = await claimVault(server);
    const second = new SoftAuthenticator();
    expect((await client.addPasskey(second, auth)).status).toBe(201);
    const kem = fakeKem();
    const body = { credentialId: auth.id, epoch: 1, ...kem };
    // No session, a recovery session, or another passkey's session: refused.
    expect((await new Client(server).post('/api/credentials/kem', body)).status).toBe(401);
    const rec = new Client(server);
    expect((await rec.post('/api/recovery/login', { authToken: vault.authToken })).status).toBe(200);
    expect((await rec.post('/api/credentials/kem', body)).status).toBe(401);
    expect((await (await as(second)).post('/api/credentials/kem', body)).status).toBe(403);
    // Sizes are checked; the epoch must be the current one.
    const own = await as(auth);
    expect((await own.post('/api/credentials/kem', { ...body, publicKey: b64u(randomBytes(1567)) })).status).toBe(400);
    expect((await own.post('/api/credentials/kem', { ...body, wrappedSeed: b64u(randomBytes(80)) })).status).toBe(400);
    expect((await own.post('/api/credentials/kem', { ...body, binding: b64u(randomBytes(16)) })).status).toBe(400);
    expect((await own.post('/api/credentials/kem', { ...body, epoch: 2 })).status).toBe(409);
    expect(await own.post('/api/credentials/kem', body)).toMatchObject({ status: 201, data: { epoch: 1 } });
    expect(await jsonAt(`epoch/000001/kem/${auth.id}`)).toMatchObject({ ...kem, createdAt: expect.any(String) });
    // A second write for the epoch is refused (only-if-new), whatever it holds.
    expect((await own.post('/api/credentials/kem', body)).status).toBe(409);
    expect((await own.post('/api/credentials/kem', { ...body, ...fakeKem() })).status).toBe(409);
    expect(await jsonAt(`epoch/000001/kem/${auth.id}`)).toMatchObject(kem);
    // After a (classic) rotation the same key is vouched for again in the new epoch; a different one never.
    expect((await rotate(own, auth, fakeRotation(2, [auth.id, second.id]).body)).status).toBe(201);
    expect((await own.post('/api/credentials/kem', { ...body, epoch: 2, ...fakeKem() })).status).toBe(409);
    expect((await own.post('/api/credentials/kem', { ...body, epoch: 2, binding: b64u(randomBytes(28)) })).status).toBe(201);
  });

  it('are returned with keys, logins and the credential list; v3 deliveries with their ciphertext', async () => {
    const { client, auth } = await claimVault(server);
    expect((await client.get(`/api/keys?credential=${auth.id}`)).data.kem).toBeNull();
    const kem = fakeKem();
    expect((await client.post('/api/credentials/kem', { credentialId: auth.id, epoch: 1, ...kem })).status).toBe(201);
    expect((await client.get(`/api/keys?credential=${auth.id}`)).data.kem).toEqual({ epoch: 1, ...kem });
    expect((await new Client(server).login(auth)).data.credential.kem).toEqual({ epoch: 1, ...kem });
    expect((await client.get('/api/credentials')).data.credentials).toEqual([{ id: auth.id, publicKey: expect.any(String), epoch: 1, binding: expect.any(String), bindingV: 2, kem: { epoch: 1, ...kem } }]);
    const r = fakeRotation(2, [auth.id], true);
    expect((await rotate(client, auth, r.body)).status).toBe(201);
    const d = r.body.deliveries[auth.id] as { v: 3; ephemeralPublicKey: string; kemCiphertext: string; wrappedDk: string; binding: string };
    const delivery = { epoch: 2, v: 3, ephemeralPublicKey: d.ephemeralPublicKey, kemCiphertext: d.kemCiphertext, wrappedDk: d.wrappedDk };
    expect((await client.get(`/api/keys?credential=${auth.id}`)).data).toEqual({ epoch: 2, delivery, history: r.body.history, kem: { epoch: 1, ...kem } });
    expect((await new Client(server).login(auth)).data.keys.delivery).toEqual(delivery);
    // The rotation's v3 binding (over both keys) is what vouches for the passkey now.
    expect((await client.get('/api/credentials')).data.credentials[0]).toMatchObject({ epoch: 2, binding: d.binding, bindingV: 3 });
  });

  it('can come with a registration; a v3 delivery needs one', async () => {
    const { client, auth } = await claimVault(server);
    const second = new SoftAuthenticator();
    expect((await client.addPasskey(second, auth, { delivery: { ...fakeV3Delivery(), epoch: 1 } })).status).toBe(400);
    expect((await client.addPasskey(second, auth, { kem: { ...fakeKem(), publicKey: 'x' } })).status).toBe(400);
    expect((await client.addPasskey(second, auth, { delivery: { ...fakeV3Delivery(), v: 4, epoch: 1 }, kem: fakeKem() })).status).toBe(400);
    expect((await addPasskeyV3(client, second, auth, 1, false)).status).toBe(201);
    expect(await jsonAt(`epoch/000001/kem/${second.id}`)).toMatchObject({ publicKey: expect.any(String) });
    expect(await jsonAt(`epoch/000001/cred/${second.id}`)).not.toHaveProperty('v');
  });
});

describe('the switch-over rotation and the pq rules', () => {
  it('pq: every passkey gets a v3 delivery, and each one\'s ML-KEM key is vouched for in the current epoch', async () => {
    const { client, auth } = await claimVault(server);
    const second = new SoftAuthenticator();
    expect((await client.addPasskey(second, auth)).status).toBe(201);
    const ids = [auth.id, second.id];
    expect((await (await as(auth)).post('/api/credentials/kem', { credentialId: auth.id, epoch: 1, ...fakeKem() })).status).toBe(201);
    // `second` has no ML-KEM key yet.
    expect((await rotate(client, auth, fakeRotation(2, ids, true).body)).status).toBe(409);
    expect((await (await as(second)).post('/api/credentials/kem', { credentialId: second.id, epoch: 1, ...fakeKem() })).status).toBe(201);
    // A v2 delivery in a pq rotation, a v3 one in a classic rotation, or a `pq` that isn't `true`: refused.
    const mixed = fakeRotation(2, ids, true).body;
    mixed.deliveries[second.id] = fakeRotation(2, [second.id]).body.deliveries[second.id] as (typeof mixed.deliveries)[string];
    expect((await rotate(client, auth, mixed)).status).toBe(409);
    const v3NoPq = fakeRotation(2, ids, true).body;
    delete (v3NoPq as { pq?: boolean }).pq;
    expect((await rotate(client, auth, v3NoPq)).status).toBe(409);
    expect((await rotate(client, auth, { ...fakeRotation(2, ids).body, pq: false })).status).toBe(400);
    expect((await client.get('/api/recovery/params')).data).toMatchObject({ pq: false, pqSince: null });

    expect((await rotate(client, auth, fakeRotation(2, ids, true).body)).status).toBe(201);
    // The flag lives in the commit object, written last.
    expect(await jsonAt('recovery/000002')).toMatchObject({ pq: true });
    expect((await client.get('/api/recovery/params')).data).toMatchObject({ version: 2, pq: true });
    expect(await jsonAt(`epoch/000002/cred/${second.id}`)).toMatchObject({ v: 3, kemCiphertext: expect.any(String) });
  });

  it('once on, anything classic is refused (409): rotations, deliveries, registrations', async () => {
    const { client, auth } = await claimVault(server);
    expect((await client.post('/api/credentials/kem', { credentialId: auth.id, epoch: 1, ...fakeKem() })).status).toBe(201);
    expect((await rotate(client, auth, fakeRotation(2, [auth.id], true).body)).status).toBe(201);
    // A classic rotation, or a pq one with a v2 delivery.
    expect((await rotate(client, auth, fakeRotation(3, [auth.id]).body)).status).toBe(409);
    const classic = fakeRotation(3, [auth.id], true).body;
    classic.deliveries[auth.id] = fakeRotation(3, [auth.id]).body.deliveries[auth.id] as (typeof classic.deliveries)[string];
    expect((await rotate(client, auth, classic)).status).toBe(409);
    // A new passkey without an ML-KEM key, or with one but a classic delivery.
    expect((await client.addPasskey(new SoftAuthenticator(), auth, {}, 2)).status).toBe(409);
    expect((await addPasskeyV3(client, new SoftAuthenticator(), auth, 2, false)).status).toBe(409);
    const third = new SoftAuthenticator();
    expect((await addPasskeyV3(client, third, auth, 2)).status).toBe(201);
    // The next rotation: `auth` is vouched for by its v3 delivery of epoch 2 (no new KEM record needed),
    // `third` by the KEM record it registered with.
    expect((await rotate(client, auth, fakeRotation(3, [auth.id, third.id], true).body)).status).toBe(201);
    expect(await jsonAt('recovery/000003')).toMatchObject({ pq: true });
    // "On since": the switch-over (version 2) and its time, the same for every device, not the newest rotation's.
    const switched = (await jsonAt('recovery/000002')) as { createdAt: string };
    // Recorded by the server in the switch-over record and carried forward, so params reads one object.
    expect(await jsonAt('recovery/000002')).toMatchObject({ pqSince: { version: 2, createdAt: switched.createdAt } });
    expect(await jsonAt('recovery/000003')).toMatchObject({ pqSince: { version: 2, createdAt: switched.createdAt } });
    expect((await client.get('/api/recovery/params')).data).toMatchObject({ version: 3, pq: true, pqSince: { version: 2, createdAt: switched.createdAt } });
    // A passkey vouched for by neither in the current epoch blocks the rotation.
    const fourth = new SoftAuthenticator();
    expect((await addPasskeyV3(client, fourth, auth, 3)).status).toBe(201);
    await (await env()).DATA.delete(`epoch/000003/kem/${fourth.id}`);
    expect((await rotate(client, auth, fakeRotation(4, [auth.id, third.id, fourth.id], true).body)).status).toBe(409);
  });

  it('a rotation for 16 passkeys with v3 deliveries fits the raised body limit; a far bigger one is refused', async () => {
    const { client, auth } = await claimVault(server);
    const all = [auth];
    for (let i = 0; i < 15; i++) {
      const a = new SoftAuthenticator();
      expect((await addPasskeyV3(await as(auth), a, auth, 1, false)).status).toBe(201);
      all.push(a);
    }
    expect((await (await as(auth)).post('/api/credentials/kem', { credentialId: auth.id, epoch: 1, ...fakeKem() })).status).toBe(201);
    const { body } = fakeRotation(2, all.map((a) => a.id), true);
    const withStepUp = { ...body, stepUp: await client.stepUp(auth, 'rotate') };
    expect(JSON.stringify(withStepUp).length).toBeGreaterThan(32 * 1024);
    expect((await client.post('/api/recovery/rotate', withStepUp)).status).toBe(201);
    expect((await client.post('/api/recovery/rotate', { ...body, version: 3, padding: 'x'.repeat(200 * 1024) })).status).toBe(413);
  });
});
