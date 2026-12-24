import { describe, expect, it } from 'vitest';
import { parseProposal } from './proposal.ts';

const ID = '00000000-0000-4000-8000-000000000001';
const at = '2026-03-02T18:00:00Z';
const buy = { kind: 'buy', wallet: 'Exchange A', at, tz: 'America/Denver', sats: 200_000, costCents: 12_000 };
const move = { kind: 'move', from: 'Exchange A', to: 'Exchange B', at: '2026-03-02T18:05:00Z', tz: 'America/Denver', sats: 200_000, feeSats: 0, feeValueCents: 0, coins: { step: 0 } };
const give = { kind: 'give', wallet: 'exchange  b', at: '2026-03-02T18:10:00Z', tz: 'America/Denver', sats: 100_000, valueCents: 5_000, to: 'person', recipient: 'Sam', coins: { step: 1 } };
const receive = { kind: 'receive', wallet: 'Exchange A', at, tz: 'UTC', sats: 1_000, valueCents: 50, source: 'income' };
const proposal = (steps: unknown[], more: object = {}) => ({ v: 1, id: ID, createdAt: at, title: 'A purchase and a gift', steps, ...more });

describe('parseProposal', () => {
  it('reads every kind of step', () => {
    const p = proposal([{ ...buy, note: 'Monthly', proof: 'Email' }, move, give, { ...give, coins: 'auto' }], { source: 'Two emails' });
    expect(parseProposal(p)).toEqual(p);
    expect(parseProposal(proposal([{ ...receive, description: 'Interest' }])).steps).toHaveLength(1);
  });

  it.each<[string, unknown]>([
    ['not an object', null],
    ['another version', { ...proposal([buy]), v: 2 }],
    ['an unknown field', proposal([buy], { hidden: 'x' })],
    ['an unknown field in a step', proposal([{ ...buy, tier: 'unknown' }])],
    ['an inherited name as a field', proposal([{ ...buy, constructor: 1 }])],
    ['a missing field', proposal([{ ...buy, costCents: undefined }])],
    ['a bad id', proposal([buy], { id: 'x' })],
    ['no steps', proposal([])],
    ['too many steps', proposal(Array.from({ length: 21 }, () => buy))],
    ['a kind that is not offered', proposal([{ ...buy, kind: 'sell' }])],
    ['a fraction of a sat', proposal([{ ...buy, sats: 1.5 }])],
    ['no sats', proposal([{ ...buy, sats: 0 }])],
    ['negative cost', proposal([{ ...buy, costCents: -1 }])],
    ['a number as text', proposal([{ ...buy, sats: '200000' }])],
    ['more than all bitcoin', proposal([{ ...buy, sats: 2_100_000_000_000_001 }])],
    ['a local time', proposal([{ ...buy, at: '2026-03-02T18:00:00' }])],
    ['a day that does not exist', proposal([{ ...buy, at: '2026-02-30T18:00:00Z' }])],
    ['a time before Bitcoin', proposal([{ ...buy, at: '2008-12-31T00:00:00Z' }])],
    ['an unknown time zone', proposal([{ ...buy, tz: 'Mars/Base' }])],
    ['an offset as a zone', proposal([{ ...buy, tz: '+07:00' }])],
    ['a line break in a note', proposal([{ ...buy, note: 'a\nSent for review by X' }])],
    ['text that changes direction', proposal([buy], { title: 'Buy \u202e05$' })],
    ['a zero-width character', proposal([{ ...give, recipient: 'S\u200bam', coins: 'auto' }])],
    ...['\u3164', '\u115f', '\u2800', '\ufe0f', '\u00a0', '\ud800'].map((c): [string, unknown] => [`U+${c.charCodeAt(0).toString(16)}`, proposal([buy], { title: `a${c}b` })]),
    ['blank text', proposal([buy], { title: ' ' })],
    ['a later step', proposal([{ ...move, coins: { step: 1 } }, buy])],
    ['its own step', proposal([buy, { ...move, coins: { step: 1 } }])],
    ["another wallet's coins", proposal([buy, { ...give, coins: { step: 0 } }])],
    ['coins from a gift', proposal([buy, { ...give, wallet: 'Exchange A', coins: { step: 0 } }, { ...give, wallet: 'Exchange A', coins: { step: 1 } }])],
    ['steps out of order', proposal([move, buy].map((s) => ({ ...s, coins: s === move ? 'auto' : undefined })))],
    ['a move to the same wallet', proposal([buy, { ...move, to: 'EXCHANGE a' }])],
    ['a fee of nothing worth something', proposal([buy, { ...move, feeValueCents: 5 }])],
    ['a source it does not know', proposal([{ ...receive, source: 'gift' }])],
  ])('refuses %s', (_, value) => {
    expect(() => parseProposal(value)).toThrow(expect.objectContaining({ name: 'ProposalError' }));
  });
});
