import type { Entry } from '@bitcoin-basis/engine';

/** The last line of every saved entry's note: who sent it, and which proposal it came from. */
export const provenance = (label: string, proposalId: string): string => `Sent for review by ${label} · ${proposalId}`;

/**
 * True when this proposal was saved before: the server may show an item again, the sealed records say otherwise. Edits and
 * removals keep the older version, so this holds after them too. Only the note's last line counts: that is the app's own, never
 * something a sender wrote.
 */
export function alreadySaved(entries: readonly Entry[], proposalId: string): boolean {
  const tail = ` · ${proposalId}`;
  return entries.some((e) => {
    const line = e.note?.split('\n').at(-1) ?? '';
    return line.startsWith('Sent for review by ') && line.endsWith(tail);
  });
}
