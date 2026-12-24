/**
 * A proposal: entries someone the owner paired sends for review (docs/sync-protocol.md, "The proposal").
 * It is untrusted input: anything unexpected is refused, never guessed at or dropped.
 *
 * Also run by `tools/inbox.mjs` straight from this file, so it has no imports and only erasable TypeScript.
 */

/** The coins an earlier step put in that wallet, or the ones the Log form would pick by itself. */
export type StepCoins = { readonly step: number } | 'auto';

interface StepBase<K extends string> {
  readonly kind: K;
  /** ISO instant, UTC. */
  readonly at: string;
  readonly tz: string;
  readonly note?: string;
}
export interface BuyStep extends StepBase<'buy'> {
  readonly wallet: string;
  readonly sats: number;
  /** Total paid, fees included. */
  readonly costCents: number;
  readonly proof?: string;
}
export interface ReceiveStep extends StepBase<'receive'> {
  readonly wallet: string;
  readonly sats: number;
  readonly valueCents: number;
  readonly source: 'income' | 'rebate';
  readonly description?: string;
}
export interface MoveStep extends StepBase<'move'> {
  readonly from: string;
  readonly to: string;
  /** Sats that arrive. */
  readonly sats: number;
  readonly feeSats: number;
  readonly feeValueCents: number;
  readonly coins: StepCoins;
}
export interface GiveStep extends StepBase<'give'> {
  readonly wallet: string;
  readonly sats: number;
  readonly valueCents: number;
  readonly to: 'person' | 'charity';
  readonly recipient: string;
  readonly coins: StepCoins;
}
export type Step = BuyStep | ReceiveStep | MoveStep | GiveStep;

export interface Proposal {
  readonly v: 1;
  readonly id: string;
  readonly createdAt: string;
  readonly title: string;
  readonly source?: string;
  readonly steps: readonly Step[];
}

export const MAX_STEPS = 20;
/** 21 million BTC. */
const MAX_SATS = 2_100_000_000_000_000;
/** $100 billion: far above any entry, far below where cents stop being exact. */
const MAX_CENTS = 10_000_000_000_000;

export class ProposalError extends Error {
  override readonly name = 'ProposalError';
}
function bad(message: string): never {
  throw new ProposalError(message);
}

type Obj = Record<string, unknown>;

/** An object with only these fields (`?` marks the optional ones). */
function shape(v: unknown, where: string, fields: readonly string[]): Obj {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return bad(`${where}: not an object`);
  const o = v as Obj;
  const known = new Set(fields.map((f) => f.replace('?', '')));
  for (const k of Object.keys(o)) if (!known.has(k)) bad(`${where}: unknown field "${k.slice(0, 40)}"`);
  for (const f of fields) if (!f.endsWith('?') && o[f] === undefined) bad(`${where}: "${f}" is missing`);
  return o;
}

/** One line of visible text: no control, direction-changing or other invisible characters, no outer spaces. */
function text(v: unknown, where: string, max: number): string {
  if (typeof v !== 'string' || v === '' || v.length > max || v !== v.trim()) return bad(`${where}: needs 1 to ${max} characters, without spaces around them`);
  // Controls, direction changes, characters that show nothing, and spaces other than the plain one.
  if (/[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]|(?! )\p{Zs}/u.test(v)) return bad(`${where}: has invisible characters`);
  return v;
}

function whole(v: unknown, where: string, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min || v > max) return bad(`${where}: needs a whole number from ${min} to ${max}`);
  return v;
}

function oneOf<T extends string>(v: unknown, where: string, options: readonly T[]): T {
  return options.find((o) => o === v) ?? bad(`${where}: needs one of ${options.join(', ')}`);
}

const INSTANT = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{3})?Z$/;
function instant(v: unknown, where: string): string {
  if (typeof v !== 'string' || !INSTANT.test(v)) return bad(`${where}: needs a UTC time like 2026-01-31T18:05:00Z`);
  const ms = Date.parse(v);
  // Date.parse takes some days that don't exist (Feb 30) and moves them.
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 19) !== v.slice(0, 19)) return bad(`${where}: that time doesn't exist`);
  // Bitcoin's first block.
  if (ms < Date.UTC(2009, 0, 3)) return bad(`${where}: is before Bitcoin`);
  return v;
}

function zone(v: unknown, where: string): string {
  const name = text(v, where, 60);
  // A named zone only: offsets like "+07:00" are also accepted by Intl.
  if (!/^[A-Za-z]/.test(name)) return bad(`${where}: needs a time zone name`);
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: name });
  } catch {
    return bad(`${where}: unknown time zone`);
  }
  return name;
}

/** Wallet names are compared like the importer does: case and spacing ignored. */
export const walletKey = (name: string): string => name.trim().replace(/\s+/g, ' ').toLowerCase();

/** The wallet a step puts coins in (none for a gift). */
const arrivesIn = (s: Step): string | null => (s.kind === 'give' ? null : s.kind === 'move' ? s.to : s.wallet);

function coins(v: unknown, where: string, wallet: string, earlier: readonly Step[]): StepCoins {
  if (v === 'auto') return 'auto';
  const step = whole(shape(v, where, ['step']).step, `${where}.step`, 0, MAX_STEPS);
  const from = earlier[step];
  if (from === undefined) return bad(`${where}: step ${step} is not an earlier step`);
  const at = arrivesIn(from);
  if (at === null || walletKey(at) !== walletKey(wallet)) return bad(`${where}: step ${step} puts no coins in ${wallet}`);
  return { step };
}

const BASE = ['kind', 'at', 'tz', 'note?'];

function parseStep(v: unknown, where: string, earlier: readonly Step[]): Step {
  const kind = oneOf(typeof v === 'object' && v !== null ? (v as Obj).kind : undefined, `${where}.kind`, ['buy', 'receive', 'move', 'give']);
  const base = (o: Obj) => ({
    at: instant(o.at, `${where}.at`),
    tz: zone(o.tz, `${where}.tz`),
    ...(o.note === undefined ? {} : { note: text(o.note, `${where}.note`, 500) }),
  });
  const wallet = (o: Obj, f: string) => text(o[f], `${where}.${f}`, 80);
  const sats = (o: Obj) => whole(o.sats, `${where}.sats`, 1, MAX_SATS);
  const cents = (o: Obj, f: string) => whole(o[f], `${where}.${f}`, 0, MAX_CENTS);
  switch (kind) {
    case 'buy': {
      const o = shape(v, where, [...BASE, 'wallet', 'sats', 'costCents', 'proof?']);
      return { kind, ...base(o), wallet: wallet(o, 'wallet'), sats: sats(o), costCents: cents(o, 'costCents'), ...(o.proof === undefined ? {} : { proof: text(o.proof, `${where}.proof`, 200) }) };
    }
    case 'receive': {
      const o = shape(v, where, [...BASE, 'wallet', 'sats', 'valueCents', 'source', 'description?']);
      return {
        kind, ...base(o), wallet: wallet(o, 'wallet'), sats: sats(o), valueCents: cents(o, 'valueCents'), source: oneOf(o.source, `${where}.source`, ['income', 'rebate']),
        ...(o.description === undefined ? {} : { description: text(o.description, `${where}.description`, 200) }),
      };
    }
    case 'move': {
      const o = shape(v, where, [...BASE, 'from', 'to', 'sats', 'feeSats', 'feeValueCents', 'coins']);
      const from = wallet(o, 'from');
      const to = wallet(o, 'to');
      if (walletKey(from) === walletKey(to)) return bad(`${where}: moves to the same wallet`);
      if (o.feeSats === 0 && o.feeValueCents !== 0) return bad(`${where}: a fee of 0 sats is worth nothing`);
      return { kind, ...base(o), from, to, sats: sats(o), feeSats: whole(o.feeSats, `${where}.feeSats`, 0, MAX_SATS), feeValueCents: cents(o, 'feeValueCents'), coins: coins(o.coins, `${where}.coins`, from, earlier) };
    }
    case 'give': {
      const o = shape(v, where, [...BASE, 'wallet', 'sats', 'valueCents', 'to', 'recipient', 'coins']);
      const from = wallet(o, 'wallet');
      return {
        kind, ...base(o), wallet: from, sats: sats(o), valueCents: cents(o, 'valueCents'), to: oneOf(o.to, `${where}.to`, ['person', 'charity']),
        recipient: text(o.recipient, `${where}.recipient`, 80), coins: coins(o.coins, `${where}.coins`, from, earlier),
      };
    }
  }
}

/** Version 4 (random): the ids of the entries it becomes are made from it. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Read a proposal. Throws `ProposalError` with a plain reason. */
export function parseProposal(value: unknown): Proposal {
  const o = shape(value, 'proposal', ['v', 'id', 'createdAt', 'title', 'source?', 'steps']);
  if (o.v !== 1) return bad('proposal: unknown version');
  if (typeof o.id !== 'string' || !UUID.test(o.id)) return bad('proposal.id: needs a random (version 4) lowercase UUID');
  if (!Array.isArray(o.steps) || o.steps.length < 1 || o.steps.length > MAX_STEPS) return bad(`proposal.steps: needs 1 to ${MAX_STEPS} steps`);
  const steps: Step[] = [];
  o.steps.forEach((s: unknown, i) => {
    const step = parseStep(s, `step ${i}`, steps);
    const before = steps.at(-1);
    if (before !== undefined && Date.parse(step.at) < Date.parse(before.at)) bad(`step ${i}: is earlier than the step before it`);
    steps.push(step);
  });
  return {
    v: 1, id: o.id, createdAt: instant(o.createdAt, 'proposal.createdAt'), title: text(o.title, 'proposal.title', 80),
    ...(o.source === undefined ? {} : { source: text(o.source, 'proposal.source', 200) }), steps,
  };
}
