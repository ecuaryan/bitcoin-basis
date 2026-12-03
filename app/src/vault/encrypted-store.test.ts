// What a full compare reports to `afterFullCompare` (the vault's fresh-device rule counts on it):
// only well-formed blobs of an epoch the store holds a key for, and not refused as stale.
import type { Entry } from '@bitcoin-basis/engine';
import { describe, expect, test } from 'vitest';
import { buildDemoBook } from '../demo/demo-data.ts';
import type { ApiClient, RemoteBlob } from './api.ts';
import { randomBytes, type Bytes } from './bytes.ts';
import { EncryptedLedgerStore, LIST_OVERLAP_MS, type Readability } from './encrypted-store.ts';
import { createMemoryDb } from './idb.ts';
import { importDataKey } from './keys.ts';
import { RECORD_KEY } from './record.ts';
import { sealEntries } from './seal.ts';
import { ManualScheduler } from './test/harness.ts';
import { emptyRecord, withEpoch } from './vault.ts';

const BOOK: readonly Entry[] = buildDemoBook().entries;
const VAULT = 'vault-under-test';
const T0 = 1_800_000_000_000;
const key = (ms: number, n: number) => `e/${String(ms).padStart(13, '0')}-${n.toString(16).padStart(16, '0')}`;

async function sealed(dk: CryptoKey, epoch: number, entries: readonly Entry[]): Promise<Bytes> {
  const [first] = await sealEntries(dk, VAULT, epoch, entries);
  if (first === undefined) throw new Error('nothing sealed');
  return first.blob;
}

/** A store holding keys for epochs 1 and 2 (`k1`, `k2`); `make` gives what the server lists and what is stored locally. */
async function run(make: (k1: CryptoKey, k2: CryptoKey) => Promise<{ listed: RemoteBlob[]; local?: [string, Bytes][] }>) {
  const k1 = await importDataKey(randomBytes(32));
  const k2 = await importDataKey(randomBytes(32));
  const { listed, local = [] } = await make(k1, k2);
  const db = createMemoryDb();
  // The device heard of epoch 2 at T0, so an epoch-1 blob listed well after that is stale.
  await db.write([
    { type: 'put', store: 'vault', key: RECORD_KEY, value: withEpoch(emptyRecord(VAULT, 'https://basis.example', T0 - 1), 2, T0) },
    ...local.map(([k, v]) => ({ type: 'put' as const, store: 'blobs' as const, key: k, value: v })),
  ]);
  const reports: Readability[] = [];
  const api = {
    listBlobs: () => Promise.resolve({ blobs: listed, more: false }),
  } as unknown as ApiClient;
  const store = new EncryptedLedgerStore({
    db,
    api,
    scheduler: new ManualScheduler(),
    isOnline: () => true,
    pollIntervalMs: 0,
    channel: null,
    onStatus: () => undefined,
    afterFullCompare: (r) => {
      reports.push(r);
      return Promise.resolve();
    },
  });
  await store.load(store.open({ vaultId: VAULT, epoch: 2, keys: new Map([[1, k1], [2, k2]]) }));
  return { k1, k2, store, reports };
}

describe('full-compare readability', () => {
  test('counts readable and unreadable blobs, leaving out wrong-size, newer-epoch and stale ones', async () => {
    const other = await importDataKey(randomBytes(32));
    const t = await run(async (k1, k2) => ({
      listed: [
        { key: key(T0 - 1000, 1), data: await sealed(k1, 1, BOOK.slice(0, 1)) },
        { key: key(T0 - 900, 2), data: await sealed(k2, 2, BOOK.slice(1, 2)) },
        { key: key(T0 - 800, 3), data: await sealed(other, 2, BOOK.slice(2, 3)) }, // does not open
        { key: key(T0 - 700, 4), data: randomBytes(100) }, // wrong size: says nothing about the keys
        { key: key(T0 - 600, 5), data: await sealed(other, 3, BOOK.slice(3, 4)) }, // an epoch it has no key for yet
        { key: key(T0 + LIST_OVERLAP_MS + 1000, 6), data: await sealed(k1, 1, BOOK.slice(4, 5)) }, // stale: old epoch, listed long after epoch 2 was heard of
      ],
    }));
    const store = t.store;
    expect((await store.sync()).ok).toBe(true);
    expect(t.reports).toEqual([{ readable: 2, unreadable: 1 }]);
    expect(store.status.staleEpoch).toBe(1);
    // A second full compare counts what it already holds (or already refused) the same way.
    store.setKeys({ vaultId: VAULT, epoch: 2, keys: new Map([[1, t.k1], [2, t.k2]]) });
    await store.sync();
    expect(t.reports.at(-1)).toEqual({ readable: 2, unreadable: 1 });
  });

  test('a local blob that does not open with the keys held counts as unreadable when listed', async () => {
    const other = await importDataKey(randomBytes(32));
    const foreign = await sealed(other, 1, BOOK.slice(0, 1));
    const t = await run(() => Promise.resolve({ listed: [{ key: key(T0 - 1000, 1), data: foreign }], local: [[key(T0 - 1000, 1), foreign]] }));
    await t.store.sync();
    expect(t.reports).toEqual([{ readable: 0, unreadable: 1 }]);
  });

  test('a refusal by the vault fails the sync, and the next sync compares (and refuses) again', async () => {
    const k = await importDataKey(randomBytes(32));
    let calls = 0;
    const store = new EncryptedLedgerStore({
      db: createMemoryDb(),
      api: { listBlobs: () => Promise.resolve({ blobs: [], more: false }) } as unknown as ApiClient,
      scheduler: new ManualScheduler(),
      isOnline: () => true,
      pollIntervalMs: 0,
      channel: null,
      onStatus: () => undefined,
      afterFullCompare: () => {
        calls++;
        return Promise.reject(new Error('refused'));
      },
    });
    await store.load(store.open({ vaultId: VAULT, epoch: 1, keys: new Map([[1, k]]) }));
    expect(await store.sync()).toMatchObject({ ok: false, reason: 'error' });
    expect(await store.sync()).toMatchObject({ ok: false, reason: 'error' });
    expect(calls).toBe(2);
    expect(store.status.error).toBe('refused');
  });
});
