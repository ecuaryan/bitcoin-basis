import { isUuidV7, localDate, lowestCostOrder, picksFor, replay, satsGivenBelowCost, taxYear, type Entry, type LedgerState, type Lot, type LotPick, type Wallet } from '@bitcoin-basis/engine';
import { lotsAvailable, usableWallets } from '../screens/log/model.ts';
import { withSource } from '../screens/log/hooks.ts';
import { walletKey, type Proposal, type Step } from './proposal.ts';
import { provenance } from './provenance.ts';

/** One step as it will be saved, with what the review shows about it. */
export interface BuiltStep {
  readonly step: Step;
  readonly entry: Entry;
  readonly wallet: Wallet;
  /** A move's destination. */
  readonly to: Wallet | null;
  readonly picks: readonly LotPick[];
  /** The lots `picks` name, as they were before this step. */
  readonly lots: readonly Lot[];
  /** Gifts: sats from lots that cost more than they were worth that day (nobody can claim that loss). */
  readonly belowCostSats: number;
  /** An entry already in the book for the same coins, wallet and day: it may have been logged by hand. */
  readonly twin: Entry | null;
}

export interface Built {
  readonly steps: readonly BuiltStep[];
  /** Why it can't be saved, in plain words. Then `steps` holds only what could be worked out. */
  readonly problem: string | null;
}

/** The time in a UUIDv7 id (0 for any other id). */
const idTime = (id: string): number => (isUuidV7(id) ? parseInt(id.slice(0, 8) + id.slice(9, 13), 16) : 0);

/**
 * The ids a proposal's entries get, always the same in the same book: saved on two devices (or twice), it is still one
 * entry each, since the store keeps the first of an id. A UUIDv7 in step order: a time, the step, the proposal's own
 * random bits.
 *
 * The engine reads id order as creation order to tell whether a year was closed when an entry was made. So the time is
 * the last step's, or just after the newest year close or unlock if that is later; it never comes from the sender's clock.
 */
export function entryIds(proposal: Pick<Proposal, 'id' | 'steps'>, entries: readonly Entry[]): string[] {
  const last = Math.max(...proposal.steps.map((s) => Date.parse(s.at)));
  const locks = entries.filter((e) => e.kind === 'close-year' || e.kind === 'unlock-year').map((e) => idTime(e.id) + 1000);
  const ts = Math.max(last, ...locks).toString(16).padStart(12, '0');
  return proposal.steps.map((_, i) => `${ts.slice(0, 8)}-${ts.slice(8)}-7${i.toString(16).padStart(3, '0')}-${proposal.id.slice(19)}`);
}

/** How far ahead of this device's clock a step may be dated. */
const CLOCK_SLACK_MS = 60_000;

/** Same kind, wallets, sats and local day as an entry in force. */
function twinOf(e: Entry, entries: readonly Entry[], applied: ReadonlySet<string>): Entry | null {
  const key = (x: Entry): string | null => {
    if (x.kind === 'move') return [x.kind, x.from, x.to, x.sats, localDate(x.at, x.tz)].join('|');
    if (x.kind === 'buy' || x.kind === 'receive' || x.kind === 'give') return [x.kind, x.wallet, x.sats, localDate(x.at, x.tz)].join('|');
    return null;
  };
  const mine = key(e);
  return entries.find((x) => applied.has(x.id) && key(x) === mine) ?? null;
}

/**
 * Turn a proposal into entries against the owner's book: names into wallets, "the coins from step 1" into exact lots.
 * Stops at the first step that doesn't fit. Nothing is guessed: a name must match exactly one wallet in use.
 */
export function buildEntries(proposal: Proposal, label: string, entries: readonly Entry[], state: LedgerState, nowMs: number = Date.now()): Built {
  const steps: BuiltStep[] = [];
  const stop = (problem: string): Built => ({ steps, problem });
  const byName = (name: string): Wallet | string => {
    const found = usableWallets(state).filter((w) => walletKey(w.name) === walletKey(name));
    if (found.length === 1) return found[0] as Wallet;
    return found.length === 0 ? `You have no wallet in use named “${name}”.` : `You have more than one wallet named “${name}”.`;
  };
  const ids = entryIds(proposal, entries);
  const applied = new Set(state.applied);
  let now = state;
  let last = -Infinity;
  for (const [i, step] of proposal.steps.entries()) {
    if (Date.parse(step.at) > nowMs + CLOCK_SLACK_MS) return stop(`Entry ${i + 1} is dated in the future.`);
    const year = taxYear(step.at, step.tz);
    if (state.closedYears.includes(year)) return stop(`Entry ${i + 1} is dated in ${year}, which is closed. Unlock it in Records first.`);
    const wallet = byName(step.kind === 'move' ? step.from : step.wallet);
    if (typeof wallet === 'string') return stop(wallet);
    const to = step.kind === 'move' ? byName(step.to) : null;
    if (typeof to === 'string') return stop(to);

    // Two steps at the same time still replay in order: each at least a second after the one before.
    const ms = Math.max(Date.parse(step.at), last + 1000);
    last = ms;
    const at = `${new Date(ms).toISOString().slice(0, 19)}Z`;
    const base = { id: ids[i] as string, at, tz: step.tz };
    const note = withSource(step.note ?? '', provenance(label, proposal.id));
    const proof = wallet.defaultProof.trim();
    const withProof = (p: string) => (p === '' ? {} : { proof: p });

    let picks: LotPick[] = [];
    let lots: Lot[] = [];
    if (step.kind === 'move' || step.kind === 'give') {
      const need = step.kind === 'move' ? step.sats + step.feeSats : step.sats;
      lots = lotsAvailable(now, [...entries, ...steps.map((s) => s.entry)], wallet.id, at);
      const { coins } = step;
      if (coins !== 'auto') {
        const root = steps[coins.step]?.entry.id;
        lots = lots.filter((l) => l.id.split(':')[0] === root);
      } else if (step.kind === 'give') lots = lowestCostOrder(lots, wallet.id);
      const r = picksFor(lots, need);
      if (!r.ok) return stop(coins === 'auto' ? `${wallet.name} didn’t have enough bitcoin at that time.` : `Entry ${i + 1} needs more bitcoin than entry ${coins.step + 1} brings in.`);
      picks = r.value;
    }

    let entry: Entry;
    switch (step.kind) {
      case 'buy':
        entry = { ...base, kind: 'buy', wallet: wallet.id, sats: step.sats, costCents: step.costCents, tier: 'documented', ...withProof(step.proof ?? proof), note };
        break;
      case 'receive':
        entry = {
          ...base, kind: 'receive', wallet: wallet.id, sats: step.sats, valueCents: step.valueCents,
          source: { type: step.source, ...(step.description === undefined ? {} : { description: step.description }) }, ...withProof(proof), note,
        };
        break;
      case 'move':
        entry = { ...base, kind: 'move', from: wallet.id, to: (to as Wallet).id, sats: step.sats, feeSats: step.feeSats, feeValueCents: step.feeValueCents, picks, note };
        break;
      case 'give':
        entry = { ...base, kind: 'give', wallet: wallet.id, sats: step.sats, valueCents: step.valueCents, to: step.to, recipient: step.recipient, picks, note };
        break;
    }
    steps.push({ step, entry, wallet, to, picks, lots, belowCostSats: step.kind === 'give' ? satsGivenBelowCost(lots, picks, step.sats, step.valueCents) : 0, twin: twinOf(entry, entries, applied) });
    now = replay([...entries, ...steps.map((s) => s.entry)]);
    if (!now.applied.includes(entry.id)) return stop(now.errors.find((e) => e.entryId === entry.id)?.message ?? 'This entry could not be applied to your book.');
  }
  return { steps, problem: null };
}
