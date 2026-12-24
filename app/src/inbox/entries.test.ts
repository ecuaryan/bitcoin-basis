import { isUuidV7, parseEntry, replay, type Entry, type GiveEntry, type MoveEntry } from '@bitcoin-basis/engine';
import { describe, expect, it } from 'vitest';
import { buildEntries, entryIds } from './entries.ts';
import { parseProposal } from './proposal.ts';
import { alreadySaved } from './provenance.ts';

const ID = '00000000-0000-4000-8000-000000000001';
const tz = 'America/Denver';
const wallet = (n: number, name: string): Entry => ({ id: `w-${n}`, kind: 'wallet', at: '2020-01-01T00:00:00Z', tz, wallet: `W${n}`, name, type: 'exchange', defaultProof: n === 1 ? 'Email receipt' : '' });
/** Exchange A already holds older, cheaper coins, so "which coins" matters. */
const old: Entry = { id: 'old', kind: 'buy', at: '2021-01-05T12:00:00Z', tz, wallet: 'W1', sats: 500_000, costCents: 5_000, tier: 'documented' };
const book = [wallet(1, 'Exchange A'), wallet(2, 'Exchange B'), old];

const steps = [
  { kind: 'buy', wallet: 'exchange a', at: '2026-03-02T18:00:00Z', tz, sats: 200_001, costCents: 12_000 },
  { kind: 'move', from: 'Exchange A', to: 'Exchange B', at: '2026-03-02T18:05:00Z', tz, sats: 200_001, feeSats: 0, feeValueCents: 0, coins: { step: 0 } },
  { kind: 'give', wallet: 'Exchange B', at: '2026-03-02T18:10:00Z', tz, sats: 100_000, valueCents: 6_010, to: 'person', recipient: 'Sam', coins: { step: 1 }, note: 'Birthday' },
  { kind: 'give', wallet: 'Exchange B', at: '2026-03-02T18:10:00Z', tz, sats: 100_001, valueCents: 5_990, to: 'person', recipient: 'Kim', coins: { step: 1 } },
];
const proposal = (s: unknown[] = steps) => parseProposal({ v: 1, id: ID, createdAt: '2026-03-02T19:00:00Z', title: 'Gifts', steps: s });
const NOW = Date.parse('2026-03-03T00:00:00Z');
const build = (p = proposal(), entries: readonly Entry[] = book) => buildEntries(p, 'Claude', entries, replay(entries), NOW);
const [N1, N2, N3, N4] = entryIds(proposal(), book) as [string, string, string, string];

describe('buildEntries', () => {
  it('buys, moves and gives exactly those coins, leaving the older ones alone', () => {
    const { steps: out, problem } = build();
    expect(problem).toBeNull();
    const entries = out.map((s) => s.entry);
    expect(entries.map((e) => e.kind)).toEqual(['buy', 'move', 'give', 'give']);
    expect((entries[1] as MoveEntry).picks).toEqual([{ lotId: N1, sats: 200_001 }]);
    expect((entries[2] as GiveEntry).picks).toEqual([{ lotId: `${N2}:${N1}`, sats: 100_000 }]);
    expect((entries[3] as GiveEntry).picks).toEqual([{ lotId: `${N2}:${N1}`, sats: 100_001 }]);
    const after = replay([...book, ...entries]);
    expect(after.errors).toEqual([]);
    expect(after.lots.filter((l) => l.sats > 0).map((l) => [l.id, l.sats, l.costCents])).toEqual([['old', 500_000, 5_000]]);
    expect(after.gifts.map((g) => g.entryId)).toEqual([N3, N4]);
  });

  it('gives an entry the same id every time, so saving twice is one entry', () => {
    const ids = build().steps.map((s) => s.entry.id);
    expect(ids).toEqual([N1, N2, N3, N4]);
    expect([...ids].sort()).toEqual(ids);
    expect(ids.every(isUuidV7)).toBe(true);
    expect(build().steps.every((s) => parseEntry(s.entry).ok)).toBe(true);
    expect(build(parseProposal({ ...proposal(), id: ID.replace(/1$/, '2') })).steps[0]?.entry.id).not.toBe(N1);
    const saved = build().steps.map((s) => s.entry);
    expect(replay([...book, ...saved, ...saved]).lots).toEqual(replay([...book, ...saved]).lots);
  });

  it('keeps steps at the same time in order, and says where each entry came from', () => {
    const entries = build().steps.map((s) => s.entry);
    expect(entries[3]?.at).toBe('2026-03-02T18:10:01Z');
    expect(entries[0]).toMatchObject({ proof: 'Email receipt', note: `Sent for review by Claude · ${ID}` });
    expect(entries[2]?.note).toBe(`Birthday\nSent for review by Claude · ${ID}`);
  });

  it("'auto' picks what the Log form would: oldest first to move, lowest cost first to give", () => {
    const dear: Entry = { ...old, id: 'dear', at: '2020-06-01T12:00:00Z', costCents: 400_000 };
    const at = '2026-03-02T18:00:00Z';
    const p = proposal([
      { kind: 'move', from: 'Exchange A', to: 'Exchange B', at, tz, sats: 90, feeSats: 10, feeValueCents: 1, coins: 'auto' },
      { kind: 'give', wallet: 'Exchange A', at, tz, sats: 100, valueCents: 5, to: 'charity', recipient: 'Shelter', coins: 'auto' },
    ]);
    const out = build(p, [...book, dear]);
    expect(out.problem).toBeNull();
    expect(out.steps.map((s) => s.picks)).toEqual([[{ lotId: 'dear', sats: 100 }], [{ lotId: 'old', sats: 100 }]]);
  });

  it('logs income and rebates', () => {
    const r = { kind: 'receive', wallet: 'Exchange A', at: '2026-03-02T18:00:00Z', tz, sats: 100, valueCents: 5 };
    const out = build(proposal([{ ...r, source: 'income', description: 'Interest' }, { ...r, source: 'rebate' }]));
    expect(out.steps.map((s) => s.entry)).toMatchObject([{ kind: 'receive', source: { type: 'income', description: 'Interest' } }, { kind: 'receive', source: { type: 'rebate' } }]);
  });

  it('stops, in plain words, when something does not fit', () => {
    const one = (s: object) => build(proposal([{ ...steps[0], ...s }])).problem;
    expect(one({ wallet: 'Exchange C' })).toBe('You have no wallet in use named “Exchange C”.');
    expect(build(proposal(), [...book, wallet(3, 'Exchange  B')]).problem).toBe('You have more than one wallet named “Exchange B”.');
    expect(build(proposal([steps[0], { ...steps[1], sats: 200_002 }])).problem).toBe('Entry 2 needs more bitcoin than entry 1 brings in.');
    expect(build(proposal([{ ...steps[2], wallet: 'Exchange B', coins: 'auto' }])).problem).toBe('Exchange B didn’t have enough bitcoin at that time.');
    expect(one({ at: '2026-03-03T00:02:00Z' })).toBe('Entry 1 is dated in the future.');
    // Coins that arrive later can't be given earlier.
    expect(build(proposal([{ ...steps[2], wallet: 'Exchange A', at: '2020-12-01T00:00:00Z', coins: 'auto' }])).problem).toBe('Exchange A didn’t have enough bitcoin at that time.');
  });
});

describe('closed years', () => {
  const uuidAt = (iso: string) => `${Date.parse(iso).toString(16).padStart(12, '0').replace(/^(.{8})/, '$1-')}-7000-8000-000000000000`;
  const year = (kind: 'close-year' | 'unlock-year', iso: string): Entry => ({ id: uuidAt(iso), kind, at: iso, tz, year: 2026, ...(kind === 'unlock-year' ? { reason: 'Missed one' } : {}) }) as Entry;
  const buy = (createdAt = '2026-03-02T19:00:00Z') => parseProposal({ v: 1, id: ID, createdAt, title: 'x', steps: [steps[0]] });
  const at = (iso: string) => Date.parse(iso);

  it('nothing gets into a closed year, whatever time the sender claims', () => {
    const closed = [...book, year('close-year', '2027-01-10T00:00:00Z')];
    for (const created of ['2010-01-01T00:00:00Z', '2027-01-05T00:00:00Z', '2030-01-01T00:00:00Z'])
      expect(buildEntries(buy(created), 'Claude', closed, replay(closed), at('2027-01-12T00:00:00Z')).problem).toBe('Entry 1 is dated in 2026, which is closed. Unlock it in Records first.');
  });

  it('once the year is unlocked, it can be saved', () => {
    const open = [...book, year('close-year', '2027-01-05T00:00:00Z'), year('unlock-year', '2027-01-10T00:00:00Z')];
    const out = buildEntries(buy('2027-01-07T00:00:00Z'), 'Claude', open, replay(open), at('2027-01-12T00:00:00Z'));
    expect(out.problem).toBeNull();
    expect(replay([...open, ...out.steps.map((s) => s.entry)]).errors).toEqual([]);
  });

  it('what was saved stays when the year is closed later, also if the sender’s clock was years ahead', () => {
    const entries = buildEntries(buy('2030-01-01T00:00:00Z'), 'Claude', book, replay(book), NOW).steps.map((s) => s.entry);
    const later = replay([...book, ...entries, year('close-year', '2027-01-10T00:00:00Z')]);
    expect(later.errors).toEqual([]);
    expect(later.lots.some((l) => l.id === entries[0]?.id)).toBe(true);
  });
});

describe('what the review points out', () => {
  it('an entry already logged by hand: same kind, wallet, amount and day', () => {
    const byHand: Entry = { ...old, id: 'hand', at: '2026-03-02T15:00:00Z', sats: 200_001, costCents: 12_000 };
    expect(build(proposal([steps[0]]), [...book, byHand]).steps[0]?.twin?.id).toBe('hand');
    expect(build(proposal([steps[0]]), [...book, { ...byHand, at: '2026-03-04T15:00:00Z' }]).steps[0]?.twin).toBeNull();
    expect(build().steps.map((s) => s.twin)).toEqual([null, null, null, null]);
  });

  it('a gift of coins that cost more than they were worth', () => {
    expect(build().steps.map((s) => s.belowCostSats)).toEqual([0, 0, 0, 100_001]);
  });
});

describe('alreadySaved', () => {
  it('goes by the app’s own last line, not a note a sender wrote to look like it', () => {
    const other = ID.replace(/1$/, '2');
    const saved = build(proposal([{ ...steps[0], note: `Sent for review by Claude · ${other}` }])).steps.map((s) => s.entry);
    expect(alreadySaved(saved, other)).toBe(false);
    expect(alreadySaved(saved, ID)).toBe(true);
  });

  it('recognizes a saved proposal, also after an edit, and nothing else', () => {
    const saved = build().steps.map((s) => s.entry);
    expect(alreadySaved(book, ID)).toBe(false);
    expect(alreadySaved([...book, ...saved], ID)).toBe(true);
    expect(alreadySaved([...book, ...saved], ID.replace(/1$/, '2'))).toBe(false);
    expect(alreadySaved([...book, { ...old, id: 'n', note: `see ${ID}` }], ID)).toBe(false);
  });
});
