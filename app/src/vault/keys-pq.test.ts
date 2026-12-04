// Protocol v3 (post-quantum) key handling: ML-KEM-1024 seeds, hybrid deliveries, v3 bindings.
// Runs in Node, whose Web Crypto has ML-KEM-1024 (as Chrome 155+ does); no JavaScript ML-KEM anywhere.
import { afterEach, describe, expect, test, vi } from 'vitest';
import { fromBase64Url, fromHex, randomBytes, toHex, utf8, type Bytes } from './bytes.ts';
import {
  bindCredential,
  bindCredentialV3,
  deliverDataKeyV3,
  generateCredentialKey,
  generateKemKey,
  hybridKek,
  hybridKekBits,
  importDataKey,
  KEM_CIPHERTEXT_BYTES,
  KEM_PUBLIC_KEY_BYTES,
  KeyError,
  kemKeyMatches,
  kemSeedAad,
  openDeliveryV3,
  supportsMlKem,
  unwrapCredentialKey,
  unwrapDataKey,
  unwrapDataKeyBytes,
  unwrapKemSeed,
  verifyCredentialBindingV3,
  wrapAadV3,
  wrapCredentialKey,
  wrapDataKey,
  wrapKemSeed,
  WRAPPED_DK_BYTES,
  WRAPPED_KEM_SEED_BYTES,
  credentialKeyAad,
  derivePasskeyKek,
} from './keys.ts';
import * as V from './test/pq-vectors.ts';

const ML_KEM = { name: 'ML-KEM-1024' } as unknown as AlgorithmIdentifier;
const DECAP = ['decapsulateBits'] as unknown as KeyUsage[];
const subtle = crypto.subtle as unknown as { decapsulateBits(a: unknown, k: CryptoKey, c: BufferSource): Promise<ArrayBuffer> };
const DK = fromHex('40'.repeat(32));
const VAULT = 'vault-1';
const CRED = 'cred-1';

const seedKey = (extractable: boolean) => crypto.subtle.importKey('raw-seed' as 'raw', fromHex(V.SEED_HEX), ML_KEM, extractable, DECAP);
const aesKey = (hex: string) => crypto.subtle.importKey('raw', fromHex(hex), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt', 'wrapKey', 'unwrapKey']);
const b64ToJwk = (b: Bytes) => Buffer.from(b).toString('base64url');

/** A P-256 private key from a fixed scalar and its public point. */
function ecPrivate(dHex: string, pubHex: string): Promise<CryptoKey> {
  const pub = fromHex(pubHex);
  const jwk = { kty: 'EC', crv: 'P-256', d: b64ToJwk(fromHex(dHex)), x: b64ToJwk(pub.slice(1, 33)), y: b64ToJwk(pub.slice(33)), ext: false };
  return crypto.subtle.importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
}

const transcript = () => ({ ephemeralPublic: fromHex(V.EPH_PUBLIC_HEX), credentialEcPublic: fromHex(V.CRED_PUBLIC_HEX), kemCiphertext: fromBase64Url(V.KEM_CIPHERTEXT), kemPublic: fromBase64Url(V.KEM_PUBLIC) });

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ML-KEM-1024 in Web Crypto', () => {
  test('supportsMlKem() is true here, and asks once', async () => {
    expect(await supportsMlKem()).toBe(true);
    expect(supportsMlKem()).toBe(supportsMlKem());
  });

  test('raw-seed wrapping is pinned: the 64-byte seed under AES-GCM, unwrapped as a non-extractable key that can only decapsulate', async () => {
    const kek = await aesKey('33'.repeat(32));
    const wrapped = await wrapKemSeed(await seedKey(true), kek, kemSeedAad(VAULT, CRED), fromHex('44'.repeat(12)));
    expect(wrapped).toHaveLength(WRAPPED_KEM_SEED_BYTES);
    expect(toHex(wrapped)).toBe(toHex(fromBase64Url(V.WRAPPED_SEED)));
    const key = await unwrapKemSeed(wrapped, kek, kemSeedAad(VAULT, CRED));
    expect(key.type).toBe('private');
    expect(key.extractable).toBe(false);
    expect(key.usages).toEqual(['decapsulateBits']);
    expect(key.algorithm.name).toBe('ML-KEM-1024');
    await expect(crypto.subtle.exportKey('raw-seed' as 'raw', key)).rejects.toThrow();
    expect(toHex(new Uint8Array(await subtle.decapsulateBits(ML_KEM, key, fromBase64Url(V.KEM_CIPHERTEXT))))).toBe(V.SS_KEM_HEX);
  });

  test('a wrapped seed opens only with its KEK and AAD, and only at its size', async () => {
    const kek = await aesKey('33'.repeat(32));
    const wrapped = fromBase64Url(V.WRAPPED_SEED);
    await expect(unwrapKemSeed(wrapped, await aesKey('34'.repeat(32)), kemSeedAad(VAULT, CRED))).rejects.toMatchObject({ code: 'unwrap-failed' });
    await expect(unwrapKemSeed(wrapped, kek, kemSeedAad(VAULT, 'cred-2'))).rejects.toMatchObject({ code: 'unwrap-failed' });
    await expect(unwrapKemSeed(wrapped, kek, kemSeedAad('vault-2', CRED))).rejects.toMatchObject({ code: 'unwrap-failed' });
    const tampered = wrapped.slice();
    tampered[40] = (tampered[40] as number) ^ 1;
    await expect(unwrapKemSeed(tampered, kek, kemSeedAad(VAULT, CRED))).rejects.toMatchObject({ code: 'unwrap-failed' });
    await expect(unwrapKemSeed(wrapped.slice(1), kek, kemSeedAad(VAULT, CRED))).rejects.toMatchObject({ code: 'malformed' });
    await expect(wrapKemSeed(await seedKey(true), kek, kemSeedAad(VAULT, CRED), new Uint8Array(8))).rejects.toMatchObject({ code: 'malformed' });
    expect(() => kemSeedAad(VAULT, 'a|b')).toThrow(KeyError);
    // Distinct from the ECDH key's AAD.
    expect(toHex(kemSeedAad(VAULT, CRED))).not.toBe(toHex(credentialKeyAad(VAULT, CRED)));
  });

  test('kemKeyMatches: a public key is checked against the seed it is stored with', async () => {
    const mine = await seedKey(false);
    expect(await kemKeyMatches(mine, fromBase64Url(V.KEM_PUBLIC))).toBe(true);
    const other = await generateKemKey();
    expect(other.publicKey).toHaveLength(KEM_PUBLIC_KEY_BYTES);
    expect(await kemKeyMatches(mine, other.publicKey)).toBe(false);
    expect(await kemKeyMatches(mine, new Uint8Array(10))).toBe(false);
  });
});

describe('hybrid delivery (v3)', () => {
  test('fixed vector: the KEK from ss_ec, ss_kem and the transcript', async () => {
    const eph = await ecPrivate(V.EPH_D_HEX, V.EPH_PUBLIC_HEX);
    const credPub = await crypto.subtle.importKey('raw', fromHex(V.CRED_PUBLIC_HEX), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const ssEc = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: credPub }, eph, 256));
    expect(toHex(ssEc)).toBe(V.SS_EC_HEX);
    const ssKem = new Uint8Array(await subtle.decapsulateBits(ML_KEM, await seedKey(false), fromBase64Url(V.KEM_CIPHERTEXT)));
    expect(toHex(ssKem)).toBe(V.SS_KEM_HEX);
    expect(toHex(await hybridKekBits(ssEc, ssKem, transcript()))).toBe(V.KEK_HEX);
    // Every transcript part counts.
    const t = transcript();
    const flipped = t.kemPublic.slice();
    flipped[0] = (flipped[0] as number) ^ 1;
    expect(toHex(await hybridKekBits(ssEc, ssKem, { ...t, kemPublic: flipped }))).not.toBe(V.KEK_HEX);
    const ct = t.kemCiphertext.slice();
    ct[5] = (ct[5] as number) ^ 1;
    expect(toHex(await hybridKekBits(ssEc, ssKem, { ...t, kemCiphertext: ct }))).not.toBe(V.KEK_HEX);
  });

  test('fixed vector: a delivery wrapped under that KEK opens with the passkey ECDH key and the seed', async () => {
    const kekRaw = await crypto.subtle.importKey('raw', fromHex(V.KEK_HEX), { name: 'AES-GCM' }, false, ['encrypt']);
    const wrappedDk = await wrapDataKey(DK, kekRaw, wrapAadV3(VAULT, 3, CRED), fromHex('55'.repeat(12)));
    const delivery = { ephemeralPublicKey: fromHex(V.EPH_PUBLIC_HEX), kemCiphertext: fromBase64Url(V.KEM_CIPHERTEXT), wrappedDk };
    const cred = await ecPrivate(V.CRED_D_HEX, V.CRED_PUBLIC_HEX);
    const { kek, aad } = await openDeliveryV3(cred, fromHex(V.CRED_PUBLIC_HEX), await seedKey(false), fromBase64Url(V.KEM_PUBLIC), delivery, VAULT, 3, CRED);
    expect(toHex(aad)).toBe(toHex(utf8(`bitcoin-basis/wrap/v3|${VAULT}|epoch:3|passkey:${CRED}`)));
    expect(toHex(await unwrapDataKeyBytes(wrappedDk, kek, aad))).toBe(toHex(DK));
  });

  test('round trip with fresh keys; sizes as the protocol says', async () => {
    const ec = await generateCredentialKey();
    const kem = await generateKemKey();
    const d = await deliverDataKeyV3(DK, ec.publicKey, kem.publicKey, VAULT, 2, CRED);
    expect(d.ephemeralPublicKey).toHaveLength(65);
    expect(d.kemCiphertext).toHaveLength(KEM_CIPHERTEXT_BYTES);
    expect(d.wrappedDk).toHaveLength(WRAPPED_DK_BYTES);
    const { kek, aad } = await openDeliveryV3(ec.privateKey, ec.publicKey, kem.privateKey, kem.publicKey, d, VAULT, 2, CRED);
    expect(toHex(await unwrapDataKeyBytes(d.wrappedDk, kek, aad))).toBe(toHex(DK));
    // Two deliveries of the same key differ (fresh ephemeral key and encapsulation each time).
    const again = await deliverDataKeyV3(DK, ec.publicKey, kem.publicKey, VAULT, 2, CRED);
    expect(toHex(again.kemCiphertext)).not.toBe(toHex(d.kemCiphertext));
  });

  test('needs both secrets: a wrong ECDH key, a wrong ML-KEM key, or any tampered part fails', async () => {
    const ec = await generateCredentialKey();
    const kem = await generateKemKey();
    const d = await deliverDataKeyV3(DK, ec.publicKey, kem.publicKey, VAULT, 2, CRED);
    const open = async (o: Partial<{ ec: CryptoKey; kem: CryptoKey; d: typeof d; epoch: number; cred: string; ecPub: Bytes; kemPub: Bytes }>) => {
      const opened = await openDeliveryV3(o.ec ?? ec.privateKey, o.ecPub ?? ec.publicKey, o.kem ?? kem.privateKey, o.kemPub ?? kem.publicKey, o.d ?? d, VAULT, o.epoch ?? 2, o.cred ?? CRED);
      return unwrapDataKey((o.d ?? d).wrappedDk, opened.kek, opened.aad);
    };
    await expect(open({})).resolves.toBeDefined();
    await expect(open({ ec: (await generateCredentialKey()).privateKey })).rejects.toMatchObject({ code: 'unwrap-failed' });
    await expect(open({ kem: (await generateKemKey()).privateKey })).rejects.toMatchObject({ code: 'unwrap-failed' });
    const ct = d.kemCiphertext.slice();
    ct[100] = (ct[100] as number) ^ 1;
    await expect(open({ d: { ...d, kemCiphertext: ct } })).rejects.toMatchObject({ code: 'unwrap-failed' });
    const eph = (await generateCredentialKey()).publicKey;
    await expect(open({ d: { ...d, ephemeralPublicKey: eph } })).rejects.toMatchObject({ code: 'unwrap-failed' });
    await expect(open({ epoch: 3 })).rejects.toMatchObject({ code: 'unwrap-failed' });
    await expect(open({ cred: 'cred-2' })).rejects.toMatchObject({ code: 'unwrap-failed' });
    // A swapped public key in the transcript (a storage writer's KEM key) changes the KEK.
    await expect(open({ kemPub: (await generateKemKey()).publicKey })).rejects.toMatchObject({ code: 'unwrap-failed' });
    // Wrong sizes are malformed, before any secret is computed.
    await expect(open({ d: { ...d, kemCiphertext: ct.slice(1) } })).rejects.toMatchObject({ code: 'malformed' });
    await expect(deliverDataKeyV3(DK, ec.publicKey, kem.publicKey.slice(1), VAULT, 2, CRED)).rejects.toMatchObject({ code: 'malformed' });
    await expect(hybridKekBits(new Uint8Array(31), new Uint8Array(32), transcript())).rejects.toMatchObject({ code: 'malformed' });
  });

  test('the shared secrets are wiped once the KEK is derived', async () => {
    const seen: Bytes[] = [];
    const real = crypto.subtle.importKey.bind(crypto.subtle);
    vi.spyOn(crypto.subtle, 'importKey').mockImplementation(((format: string, data: Bytes, alg: AlgorithmIdentifier, ext: boolean, usages: KeyUsage[]) => {
      if (alg === 'HKDF') seen.push(data);
      return real(format as 'raw', data, alg, ext, usages);
    }) as typeof crypto.subtle.importKey);
    const ssEc = randomBytes(32);
    const ssKem = randomBytes(32);
    await hybridKek(ssEc, ssKem, transcript());
    expect(seen).toHaveLength(1);
    expect(seen[0]).toHaveLength(64);
    expect(seen[0]?.every((b) => b === 0)).toBe(true);
    // Through a whole delivery too.
    const ec = await generateCredentialKey();
    const kem = await generateKemKey();
    seen.length = 0;
    const d = await deliverDataKeyV3(DK, ec.publicKey, kem.publicKey, VAULT, 2, CRED);
    await openDeliveryV3(ec.privateKey, ec.publicKey, kem.privateKey, kem.publicKey, d, VAULT, 2, CRED);
    expect(seen).toHaveLength(2);
    for (const ikm of seen) expect(ikm.every((b) => b === 0)).toBe(true);
  });
});

describe('v3 binding', () => {
  test('vouches for both public keys at once, under one epoch key', async () => {
    const dk = await importDataKey(DK);
    const ec = (await generateCredentialKey()).publicKey;
    const kem = (await generateKemKey()).publicKey;
    const b = await bindCredentialV3(dk, VAULT, CRED, 4, ec, kem);
    expect(b).toHaveLength(28);
    expect(await verifyCredentialBindingV3(dk, VAULT, CRED, 4, ec, kem, b)).toBe(true);
    expect(await verifyCredentialBindingV3(dk, VAULT, CRED, 4, ec, (await generateKemKey()).publicKey, b)).toBe(false);
    expect(await verifyCredentialBindingV3(dk, VAULT, CRED, 4, (await generateCredentialKey()).publicKey, kem, b)).toBe(false);
    expect(await verifyCredentialBindingV3(dk, VAULT, CRED, 5, ec, kem, b)).toBe(false);
    expect(await verifyCredentialBindingV3(dk, VAULT, 'cred-2', 4, ec, kem, b)).toBe(false);
    expect(await verifyCredentialBindingV3(await importDataKey(fromHex('41'.repeat(32))), VAULT, CRED, 4, ec, kem, b)).toBe(false);
    expect(await verifyCredentialBindingV3(dk, VAULT, CRED, 4, ec, kem, b.slice(1))).toBe(false);
    // A v2 (EC-only) binding is not a v3 one.
    expect(await verifyCredentialBindingV3(dk, VAULT, CRED, 4, ec, kem, await bindCredential(dk, VAULT, CRED, 4, ec))).toBe(false);
    await expect(bindCredentialV3(dk, VAULT, CRED, 4, ec, kem.slice(1))).rejects.toMatchObject({ code: 'malformed' });
  });
});

test('a passkey keeps both private keys under one PRF KEK, with different AADs', async () => {
  const kek = await derivePasskeyKek(randomBytes(32), randomBytes(32));
  const ec = await generateCredentialKey();
  const kem = await generateKemKey();
  const wrappedEc = await wrapCredentialKey(ec.privateKey, kek, credentialKeyAad(VAULT, CRED));
  const wrappedSeed = await wrapKemSeed(kem.privateKey, kek, kemSeedAad(VAULT, CRED));
  await expect(unwrapCredentialKey(wrappedEc, kek, credentialKeyAad(VAULT, CRED))).resolves.toBeDefined();
  const back = await unwrapKemSeed(wrappedSeed, kek, kemSeedAad(VAULT, CRED));
  expect(await kemKeyMatches(back, kem.publicKey)).toBe(true);
  // The seed's AAD is not the ECDH key's, so one can't be passed off as the other.
  await expect(unwrapKemSeed(wrappedSeed, kek, credentialKeyAad(VAULT, CRED))).rejects.toMatchObject({ code: 'unwrap-failed' });
});
