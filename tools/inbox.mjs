#!/usr/bin/env node
// Sends proposed entries to your own Bitcoin Basis for review (docs/sync-protocol.md, "Inbox").
// How to write a proposal, with an example: docs/sending-entries.md.
// It can only propose: it holds no key that opens your records, and nothing is saved until you approve it in the app.
//
//   node tools/inbox.mjs pair --origin https://your-instance [--label Claude] [--again]
//   node tools/inbox.mjs confirm ABCD-EFGH-IJKL-MNOP
//   node tools/inbox.mjs check proposal.json      check a proposal, send nothing
//   node tools/inbox.mjs send proposal.json       seal it, sign it and send it
//   node tools/inbox.mjs status
//
// The signing key and what it is paired with live in ~/.config/bitcoin-basis/inbox-sender.json, readable only by you.
// No dependencies: Node 24 runs the app's own sealing and checking code (TypeScript) directly.
import { createHash, randomUUID } from 'node:crypto';
import { constants, closeSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { parseProposal, ProposalError } from '../app/src/inbox/proposal.ts';
import { fromBase64Url, toBase64Url, utf8 } from '../app/src/vault/bytes.ts';
import { confirmationCode, formatPairingCode, sealItem, SENDER_LABEL, senderIdOf } from '../app/src/vault/inbox-crypto.ts';

const ECDSA = { name: 'ECDSA', namedCurve: 'P-256' };

/** A problem to show as one plain line. */
export class ToolError extends Error {}
const stop = (message) => {
  throw new ToolError(message);
};

export const defaultDir = () => process.env.BB_INBOX_DIR ?? join(homedir(), '.config', 'bitcoin-basis');
const fileIn = (dir) => join(dir, 'inbox-sender.json');

/** An https origin with nothing after it (plain http only for this machine). */
export function checkOrigin(text) {
  let url;
  try {
    url = new URL(text);
  } catch {
    return stop('--origin must be your instance’s address, like https://example.com');
  }
  const local = url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
  if ((url.protocol !== 'https:' && !local) || url.username !== '' || url.password !== '' || url.pathname !== '/' || url.search !== '' || url.hash !== '') return stop('--origin must be an https address with nothing after the host');
  return url.origin;
}

/** Reads the key file, refusing one that anyone else could read or that is a link to somewhere else. */
export function readConfig(dir) {
  let fd;
  try {
    fd = openSync(fileIn(dir), constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    return stop(`Can’t open ${fileIn(dir)} (${e.code}).`);
  }
  try {
    const s = fstatSync(fd);
    if (!s.isFile() || s.uid !== process.getuid() || (s.mode & 0o077) !== 0) return stop(`${fileIn(dir)} must be yours and readable only by you (chmod 600).`);
    return JSON.parse(readFileSync(fd, 'utf8'));
  } finally {
    closeSync(fd);
  }
}

/** Writes the key file whole, never readable by anyone else, even for a moment. */
function writeConfig(dir, config) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const d = lstatSync(dir);
  if (!d.isDirectory() || d.uid !== process.getuid() || (d.mode & 0o022) !== 0) stop(`${dir} must be a folder only you can write to.`);
  const temp = join(dir, `.inbox-sender-${randomUUID()}`);
  const fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    writeSync(fd, `${JSON.stringify(config, null, 2)}\n`);
  } catch (e) {
    rmSync(temp, { force: true });
    throw e;
  } finally {
    closeSync(fd);
  }
  renameSync(temp, fileIn(dir));
}

const REASON = {
  400: 'the server refused it as malformed (is it running this version?)',
  401: 'the server doesn’t accept this sender (turned off in Settings, or not paired)',
  404: 'nothing is paired there yet',
  409: 'already sent, or the recovery code was replaced since pairing: pair again',
  429: 'too many waiting or too many requests: review the waiting ones, or try later',
};

async function call(doFetch, origin, method, path, body) {
  let res;
  try {
    res = await doFetch(`${origin}${path}`, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
      headers: { Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json', Origin: origin }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    return stop(method === 'POST' ? `No answer from ${origin}. It may have been sent: run this again, the same proposal is never shown or saved twice.` : `Can’t reach ${origin}.`);
  }
  if (!res.ok) return stop(`Not sent: ${REASON[res.status] ?? `the server answered ${res.status}`}.`);
  return res.json();
}

/** Makes a new signing key and returns the code to paste in the app. */
export async function pair({ dir, origin, label = 'Claude', again = false }) {
  if (!SENDER_LABEL.test(label)) stop('--label: 1 to 40 letters, digits, spaces, dots, dashes or underscores.');
  const at = checkOrigin(origin);
  if (readConfig(dir) !== null && !again) stop('Already set up. Use --again to replace the key with a new one (the old one stops working once you turn it off in Settings).');
  const keys = await crypto.subtle.generateKey(ECDSA, true, ['sign', 'verify']);
  const publicKey = new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey));
  writeConfig(dir, { origin: at, label, publicKey: toBase64Url(publicKey), privateKey: await crypto.subtle.exportKey('jwk', keys.privateKey), pinned: null });
  return formatPairingCode(label, publicKey);
}

/** Checks the code the app showed against the inbox key the server gives, and keeps that key only if they match. */
export async function confirm({ dir, code, doFetch = fetch }) {
  const config = readConfig(dir) ?? stop('Pair first.');
  const typed = code.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const key = await call(doFetch, config.origin, 'GET', '/api/inbox/key');
  const publicKey = fromBase64Url(config.publicKey);
  const scope = { vaultId: key.vaultId, keyVersion: key.version, senderId: await senderIdOf(publicKey) };
  const expected = (await confirmationCode(scope, config.label, fromBase64Url(key.publicKey), publicKey)).replaceAll('-', '');
  if (typed !== expected) {
    return stop('The code doesn’t match. Nothing was set up. Check it for typos; if it is what the app shows, turn this sender off in Settings and don’t use it: the server or the pairing code was changed on the way.');
  }
  writeConfig(dir, { ...config, pinned: { vaultId: key.vaultId, version: key.version, publicKey: key.publicKey } });
}

/**
 * The proposal's id, made from what it says (a version 4 UUID's shape around a SHA-256): sending the same thing again, say
 * after a lost answer, is the same proposal, and a corrected one is a new one. Only the owner's app ever sees it.
 */
function idFor({ title, source, steps }) {
  const h = createHash('sha256').update(JSON.stringify([title, source ?? null, steps])).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${'89ab'[parseInt(h[16], 16) % 4]}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Checks a proposal as the app will. `v`, `id` and `createdAt` are the tool's to fill in. */
export function readProposal(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return stop('That file is not JSON.');
  }
  try {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return stop('That file is not a proposal.');
    const checked = parseProposal({ ...value, v: 1, id: randomUUID(), createdAt: new Date().toISOString() });
    return { ...checked, id: idFor(checked) };
  } catch (e) {
    if (e instanceof ProposalError) return stop(e.message);
    throw e;
  }
}

/** Seals to the pinned inbox key only, signs and sends. Returns the item's id. */
export async function send({ dir, proposal, doFetch = fetch }) {
  const config = readConfig(dir) ?? stop('Pair first.');
  if (config.pinned === null) stop('Not confirmed yet: run confirm with the code the app shows.');
  const { vaultId, version, publicKey } = config.pinned;
  const now = await call(doFetch, config.origin, 'GET', '/api/inbox/key');
  if (now.vaultId !== vaultId || now.version !== version || now.publicKey !== publicKey) stop('The inbox key changed since pairing (a new recovery code?). Pair again.');
  const signingKey = await crypto.subtle.importKey('jwk', config.privateKey, ECDSA, false, ['sign']);
  const scope = { vaultId, keyVersion: version, senderId: await senderIdOf(fromBase64Url(config.publicKey)) };
  const body = await sealItem(utf8(JSON.stringify(proposal)), scope, fromBase64Url(publicKey), signingKey);
  return (await call(doFetch, config.origin, 'POST', '/api/inbox/items', body)).id;
}

async function main(argv) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { origin: { type: 'string' }, label: { type: 'string' }, again: { type: 'boolean' } } });
  const [command, arg] = positionals;
  const dir = defaultDir();
  switch (command) {
    case 'pair': {
      if (values.origin === undefined) stop('Add --origin https://your-instance');
      const code = await pair({ dir, origin: values.origin, label: values.label, again: values.again });
      console.log(`Paste this in the app: Settings › Entries sent for review\n\n${code}\n\nThen run: node tools/inbox.mjs confirm <the code the app shows>`);
      return;
    }
    case 'confirm':
      if (arg === undefined) stop('Add the code the app shows.');
      await confirm({ dir, code: positionals.slice(1).join('') });
      console.log('Paired. Proposals can be sent now.');
      return;
    case 'check':
    case 'send': {
      if (arg === undefined) stop('Add a proposal file.');
      const proposal = readProposal(readFileSync(resolve(arg), 'utf8'));
      const steps = `${proposal.steps.length} ${proposal.steps.length === 1 ? 'entry' : 'entries'} (${proposal.steps.map((s) => s.kind).join(', ')})`;
      if (command === 'check') console.log(`Looks right: ${steps}. Nothing sent.`);
      else {
        await send({ dir, proposal });
        console.log(`Sent for review: ${steps}, proposal ${proposal.id}. Nothing is saved until it is approved in the app.`);
      }
      return;
    }
    case 'status': {
      const c = readConfig(dir);
      console.log(c === null ? 'Not set up.' : `${c.label} → ${c.origin}: ${c.pinned === null ? 'waiting for the confirmation code' : 'paired'}.`);
      return;
    }
    default:
      stop('Use: pair, confirm, check, send or status (see the top of tools/inbox.mjs).');
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e instanceof ToolError || e?.code === 'ENOENT' || e?.code?.startsWith?.('ERR_PARSE_ARGS') ? e.message : e);
    process.exitCode = 1;
  });
}
