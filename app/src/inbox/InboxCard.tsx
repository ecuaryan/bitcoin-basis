import { localDate } from '@bitcoin-basis/engine';
import { lazy, Suspense, useState } from 'react';
import { useLedger } from '../data/ledger-provider.tsx';
import { shortDate } from '../lib/format.ts';
import { ChevronRightIcon } from '../ui/icons.tsx';
import { LoadingCoin } from '../ui/LoadingCoin.tsx';
import { Sheet } from '../ui/Sheet.tsx';
import { useInbox, type Waiting } from './inbox-provider.tsx';
import type { Proposal } from './proposal.ts';

const InboxReview = lazy(async () => ({ default: (await import('./InboxReview.tsx')).InboxReview }));

const NAMES = { buy: ['purchase', 'purchases'], receive: ['receipt', 'receipts'], move: ['move', 'moves'], give: ['gift', 'gifts'] } as const;

export const entriesWord = (n: number): string => `${n} ${n === 1 ? 'entry' : 'entries'}`;

/** "1 purchase, 1 move, 2 gifts": made here from the entries, never the sender's own words. */
export function contentsLine(p: Proposal): string {
  return (['buy', 'receive', 'move', 'give'] as const)
    .map((k) => ({ k, n: p.steps.filter((s) => s.kind === k).length }))
    .filter(({ n }) => n > 0)
    .map(({ k, n }) => `${n} ${NAMES[k][n === 1 ? 0 : 1]}`)
    .join(', ');
}

/** Home: one row per proposal waiting for review, oldest first. Nothing when there is none. */
export function InboxCard() {
  const { waiting, unreadable, finish } = useInbox();
  const { state } = useLedger();
  // The one being reviewed stays open on its own copy, whatever a sync does to the list meanwhile.
  const [review, setReview] = useState<Waiting | null>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      {waiting.length > 0 || unreadable.length > 0 ? (
        <section aria-label="Entries to review" className="flex w-full flex-col divide-y divide-line rounded-2xl border border-accent/50 bg-surface lg:max-w-[640px]">
          {waiting.map((w) => (
            <button
              key={w.message.id}
              type="button"
              onClick={() => {
                setReview(w);
                setOpen(true);
              }}
              className="flex min-h-14 w-full items-center gap-3 bg-transparent px-3.5 py-2.5 text-left text-text"
            >
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-sm font-semibold">
                  {w.message.senderLabel} sent {entriesWord(w.proposal.steps.length)} to review
                </span>
                <span className="text-xs text-muted">
                  {contentsLine(w.proposal)} · {shortDate(localDate(w.message.receivedAt, state.settings.timeZone))}
                </span>
              </span>
              <span className="flex flex-none items-center gap-1 text-sm font-semibold text-accent">
                Review
                <ChevronRightIcon size={14} />
              </span>
            </button>
          ))}
          {unreadable.length > 0 ? (
            <div className="flex min-h-14 items-center gap-3 px-3.5 py-2">
              <span className="min-w-0 flex-1 text-xs leading-snug text-muted">
                {unreadable.length === 1 ? 'Something sent for review could not be opened.' : `${unreadable.length} things sent for review could not be opened.`} Nothing was saved.
              </span>
              <button type="button" onClick={() => finish(unreadable)} className="min-h-11 flex-none bg-transparent px-1 text-xs font-semibold text-muted hover:text-text">
                Clear
              </button>
            </div>
          ) : null}
        </section>
      ) : null}
      <Sheet open={open} onClose={() => setOpen(false)} title={review === null ? 'Review' : `${entriesWord(review.proposal.steps.length)} from ${review.message.senderLabel}`} fixedHeight className="sm:max-w-xl">
        {review === null ? null : (
          <Suspense fallback={<LoadingCoin text="Loading…" className="min-h-[40dvh]" />}>
            <InboxReview key={review.message.id} waiting={review} onClose={() => setOpen(false)} />
          </Suspense>
        )}
      </Sheet>
    </>
  );
}
