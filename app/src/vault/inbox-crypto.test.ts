import { describe, expect, it } from 'vitest';
import { fromBase64Url, randomBytes, toBase64Url, utf8, type Bytes } from './bytes.ts';
import {
  bindSender, confirmationCode, createInboxKey, formatPairingCode, itemIdOf, openInboxKey, openItem, parsePairingCode, sealItem, senderIdOf, verifySender,
  type InboxItemBody, type InboxScope,
} from './inbox-crypto.ts';
import { importDataKey } from './keys.ts';

const VAULT = toBase64Url(new Uint8Array(16).fill(7));

async function sender() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  const publicKey = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  return { publicKey, privateKey: pair.privateKey, id: await senderIdOf(publicKey) };
}

async function setup() {
  const dk = await importDataKey(randomBytes(32));
  const made = await createInboxKey(dk, VAULT, 1, 1);
  const s = await sender();
  const scope: InboxScope = { vaultId: VAULT, keyVersion: 1, senderId: s.id };
  const priv = await openInboxKey(dk, VAULT, 1, 1, made.publicKey, made.wrappedPrivateKey);
  return { dk, made, s, scope, priv };
}

/** Flip one bit of a base64url field. */
function flip(text: string, at = 0): string {
  const b = fromBase64Url(text);
  b[at] = (b[at] as number) ^ 1;
  return toBase64Url(b);
}

describe('inbox key', () => {
  it('opens only with the same data key, vault, version, epoch and public key, and is not extractable', async () => {
    const { dk, made, priv } = await setup();
    expect(priv.extractable).toBe(false);
    const other = await importDataKey(randomBytes(32));
    const swapped = (await createInboxKey(dk, VAULT, 1, 1)).publicKey;
    const tries: [CryptoKey, string, number, number, Bytes][] = [
      [other, VAULT, 1, 1, made.publicKey],
      [dk, toBase64Url(randomBytes(16)), 1, 1, made.publicKey],
      [dk, VAULT, 2, 1, made.publicKey],
      [dk, VAULT, 1, 2, made.publicKey],
      [dk, VAULT, 1, 1, swapped],
    ];
    for (const [k, v, ver, ep, pub] of tries) await expect(openInboxKey(k, v, ver, ep, pub, made.wrappedPrivateKey)).rejects.toMatchObject({ code: 'open-failed' });
  });
});

describe('sender binding', () => {
  it('vouches for exactly one key, name, epoch and inbox key', async () => {
    const { dk, s, scope } = await setup();
    const binding = await bindSender(dk, scope, 3, 'Claude', s.publicKey);
    expect(await verifySender(dk, scope, 3, 'Claude', s.publicKey, binding)).toBe(true);
    const o = await sender();
    expect(await verifySender(dk, scope, 3, 'Claude', o.publicKey, binding)).toBe(false);
    expect(await verifySender(dk, { ...scope, senderId: o.id }, 3, 'Claude', o.publicKey, binding)).toBe(false);
    expect(await verifySender(dk, scope, 4, 'Claude', s.publicKey, binding)).toBe(false);
    expect(await verifySender(dk, scope, 3, 'Clause', s.publicKey, binding)).toBe(false);
    expect(await verifySender(dk, { ...scope, keyVersion: 2 }, 3, 'Claude', s.publicKey, binding)).toBe(false);
    expect(await verifySender(dk, scope, 3, 'a|b', s.publicKey, binding)).toBe(false);
    expect(await verifySender(await importDataKey(randomBytes(32)), scope, 3, 'Claude', s.publicKey, binding)).toBe(false);
  });
});

describe('pairing', () => {
  it('round-trips a code, also when the paste broke it across lines', async () => {
    const s = await sender();
    const code = formatPairingCode('Claude on a Mac', s.publicKey);
    const broken = ` ${code.slice(0, 30)}\n ${code.slice(30)} `;
    expect(await parsePairingCode(broken)).toEqual({ label: 'Claude on a Mac', publicKey: s.publicKey, senderId: s.id });
  });

  it('refuses anything else', async () => {
    const s = await sender();
    const key = toBase64Url(s.publicKey);
    const offCurve = toBase64Url(new Uint8Array(65).fill(4));
    const name = (t: string) => toBase64Url(utf8(t));
    for (const bad of ['', 'hello', `bbpair2:${name('A')}:${key}`, `bbpair1:${name('A')}`, `bbpair1:${name('A')}:${key}:x`, `bbpair1:${name('a|b')}:${key}`, `bbpair1:${name(' A')}:${key}`, `bbpair1:${name('A\u202eB')}:${key}`, `bbpair1:${name('x'.repeat(41))}:${key}`, `bbpair1:${name('A')}:${offCurve}`, `bbpair1:${name('A')}:${key.slice(4)}`])
      await expect(parsePairingCode(bad), bad).rejects.toMatchObject({ code: 'malformed' });
  });

  it('shows a different code when any part of the pairing was swapped', async () => {
    const { made, s, scope, dk } = await setup();
    const code = await confirmationCode(scope, 'Claude', made.publicKey, s.publicKey);
    expect(code).toMatch(/^[A-Z2-7]{4}(-[A-Z2-7]{4}){3}$/);
    expect(await confirmationCode(scope, 'Claude', made.publicKey, s.publicKey)).toBe(code);
    const evil = (await createInboxKey(dk, VAULT, 1, 1)).publicKey;
    const other = await sender();
    for (const c of [
      confirmationCode(scope, 'Claude', evil, s.publicKey),
      confirmationCode(scope, 'Claude', made.publicKey, other.publicKey),
      confirmationCode(scope, 'Claude 2', made.publicKey, s.publicKey),
      confirmationCode({ ...scope, keyVersion: 2 }, 'Claude', made.publicKey, s.publicKey),
      confirmationCode({ ...scope, vaultId: 'other' }, 'Claude', made.publicKey, s.publicKey),
    ]) expect(await c).not.toBe(code);
  });
});

describe('items', () => {
  it('round-trips, and shows only a padded size', async () => {
    const { made, s, scope, priv } = await setup();
    for (const [n, size] of [[1, 1024], [1023, 1024], [1024, 4096], [16383, 16384]] as const) {
      const plain = randomBytes(n);
      const body = await sealItem(plain, scope, made.publicKey, s.privateKey);
      expect(fromBase64Url(body.ciphertext).length).toBe(size + 16);
      expect(await openItem(body, scope, s.publicKey, priv, made.publicKey)).toEqual(plain);
    }
    await expect(sealItem(randomBytes(16384), scope, made.publicKey, s.privateKey)).rejects.toMatchObject({ code: 'too-large' });
  });

  it('refuses every changed field', async () => {
    const { made, s, scope, priv } = await setup();
    const body = await sealItem(utf8('{}'), scope, made.publicKey, s.privateKey);
    const open = (b: InboxItemBody, sc = scope, pub: Bytes = s.publicKey) => openItem(b, sc, pub, priv, made.publicKey);
    for (const f of ['iv', 'ciphertext', 'signature'] as const) await expect(open({ ...body, [f]: flip(body[f], 5) }), f).rejects.toMatchObject({ code: 'bad-signature' });
    await expect(open({ ...body, ephemeralPublicKey: flip(body.ephemeralPublicKey, 5) })).rejects.toMatchObject({ code: 'bad-signature' });
    await expect(open({ ...body, keyVersion: 2 })).rejects.toMatchObject({ code: 'malformed' });
    await expect(open({ ...body, sender: 'x' })).rejects.toMatchObject({ code: 'malformed' });
    await expect(open({ ...body, ciphertext: body.ciphertext.slice(4) })).rejects.toMatchObject({ code: 'malformed' });
    await expect(open(body, { ...scope, vaultId: 'other' })).rejects.toMatchObject({ code: 'bad-signature' });
    const other = await sender();
    await expect(open(body, scope, other.publicKey)).rejects.toMatchObject({ code: 'bad-signature' });
  });

  it("can't be passed off as another sender's: re-signing someone's sealed item doesn't open", async () => {
    const { made, s, scope, priv } = await setup();
    const body = await sealItem(utf8('{}'), scope, made.publicKey, s.privateKey);
    const thief = await sender();
    const theirs: InboxScope = { ...scope, senderId: thief.id };
    const { signedBytes } = await import('./inbox-crypto.ts');
    const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, thief.privateKey, signedBytes(theirs, fromBase64Url(body.ephemeralPublicKey), fromBase64Url(body.iv), fromBase64Url(body.ciphertext)));
    const stolen = { ...body, sender: thief.id, signature: toBase64Url(new Uint8Array(sig)) };
    await expect(openItem(stolen, theirs, thief.publicKey, priv, made.publicKey)).rejects.toMatchObject({ code: 'open-failed' });
  });

  it('only the inbox key opens it', async () => {
    const { dk, made, s, scope } = await setup();
    const body = await sealItem(utf8('{}'), scope, made.publicKey, s.privateKey);
    const k2 = await createInboxKey(dk, VAULT, 2, 1);
    const p2 = await openInboxKey(dk, VAULT, 2, 1, k2.publicKey, k2.wrappedPrivateKey);
    await expect(openItem(body, scope, s.publicKey, p2, k2.publicKey)).rejects.toMatchObject({ code: 'open-failed' });
  });

  it('is named by its ciphertext, so a re-encoded signature is still the same item', async () => {
    const id = await itemIdOf(utf8('abc'));
    expect(id).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});
