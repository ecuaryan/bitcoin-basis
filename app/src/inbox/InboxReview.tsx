import { useState } from 'react';
import { useLedger } from '../data/ledger-provider.tsx';
import { shortDate } from '../lib/format.ts';
import { TIER_LABEL } from '../lib/origin.ts';
import type { Draft, DraftRow } from '../screens/log/draft.ts';
import { whenLabel } from '../screens/log/model.ts';
import { Review } from '../screens/log/Review.tsx';
import { Amount, Money } from '../ui/Amount.tsx';
import { Button } from '../ui/Button.tsx';
import { Callout } from '../ui/form-fields.tsx';
import { useToast } from '../ui/Toast.tsx';
import { buildEntries, type BuiltStep } from './entries.ts';
import { useInbox, type Waiting } from './inbox-provider.tsx';
import { entriesWord } from './InboxCard.tsx';

/** Everything a step will save, from the built entry and the owner's own wallets, not from the sender's words. */
function rowsOf(b: BuiltStep, nowMs: number, homeZone: string): DraftRow[] {
  const { step, entry } = b;
  const sats = (n: number) => <Amount sats={n} interactive={false} showUnit />;
  const when: DraftRow = { label: 'When', value: `${whenLabel(entry.at, entry.tz, nowMs)}${whenLabel(entry.at, homeZone, nowMs) === whenLabel(entry.at, entry.tz, nowMs) ? '' : ` (${entry.tz.replaceAll('_', ' ')} time)`}` };
  const extra: DraftRow[] = [...(entry.proof === undefined ? [] : [{ label: 'Proof', value: entry.proof }]), ...(step.note === undefined ? [] : [{ label: 'Note', value: step.note }])];
  const byId = new Map(b.lots.map((l) => [l.id, l]));
  const lots: DraftRow = {
    label: b.picks.length === 1 ? 'Uses' : `Uses ${b.picks.length} lots`,
    value: (
      <span className="flex flex-col gap-0.5">
        {b.picks.map((p) => {
          const lot = byId.get(p.lotId);
          return (
            <span key={p.lotId}>
              {b.picks.length === 1 ? 'Lot' : <Amount sats={p.sats} interactive={false} />} from {lot === undefined ? 'an unknown day' : shortDate(lot.acquiredDate)}
            </span>
          );
        })}
      </span>
    ),
  };
  switch (step.kind) {
    case 'buy':
      return [{ label: 'Bought', value: sats(step.sats) }, { label: 'Total paid', value: <Money cents={step.costCents} /> }, { label: 'Wallet', value: b.wallet.name }, when, { label: 'How sure', value: TIER_LABEL.documented }, ...extra];
    case 'receive':
      return [
        { label: 'Received', value: sats(step.sats) }, { label: 'Kind', value: step.source === 'income' ? 'Income' : 'Bitcoin back' }, { label: 'Worth when received', value: <Money cents={step.valueCents} /> },
        ...(step.description === undefined ? [] : [{ label: step.source === 'rebate' ? 'Bought' : 'What for', value: step.description }]), { label: 'Wallet', value: b.wallet.name }, when, ...extra,
      ];
    case 'move':
      return [
        { label: 'Arrives', value: sats(step.sats) }, { label: 'From', value: b.wallet.name }, { label: 'To', value: b.to?.name ?? '' },
        { label: 'Network fee', value: step.feeSats === 0 ? 'None' : <>{sats(step.feeSats)} (<Money cents={step.feeValueCents} />)</> }, lots, when, ...extra,
      ];
    case 'give':
      return [
        { label: 'Gave', value: sats(step.sats) }, { label: 'To', value: step.to === 'person' ? step.recipient : `${step.recipient} (charity)` }, { label: 'Worth that day', value: <Money cents={step.valueCents} /> },
        { label: 'From', value: b.wallet.name }, lots, when, ...extra,
      ];
  }
}

/** One entry in a line, for the list at the top: nothing can be saved without being on the first screen. */
function Line({ built: { step, wallet, to } }: { built: BuiltStep }) {
  const amount = <Amount sats={step.sats} interactive={false} showUnit className="font-semibold text-text" />;
  switch (step.kind) {
    case 'buy':
      return (
        <>
          Buy {amount} for <Money cents={step.costCents} className="font-semibold text-text" />
        </>
      );
    case 'receive':
      return (
        <>
          Receive {amount} as {step.source === 'income' ? 'income' : 'bitcoin back'}
        </>
      );
    case 'move':
      return (
        <>
          Move {amount} from {wallet.name} to {to?.name}
        </>
      );
    case 'give':
      return (
        <>
          Give {amount} to <span className="font-semibold text-text">{step.recipient}</span>
        </>
      );
  }
}

const TITLE = { buy: 'Purchase', receive: 'Received', move: 'Move', give: 'Gift' } as const;

/** One proposal: every entry it would save, the tax effect, then save them all or discard them. */
export function InboxReview({ waiting, onClose }: { waiting: Waiting; onClose(): void }) {
  const { message, proposal } = waiting;
  const { entries, state } = useLedger();
  const { finish } = useInbox();
  const toast = useToast();
  const [discarding, setDiscarding] = useState(false);
  // Worked out once, when it opens. If the book changes meanwhile, the review's own check of these entries says so.
  const [nowMs] = useState(() => Date.now());
  const [built] = useState(() => buildEntries(proposal, message.senderLabel, entries, state, nowMs));
  const count = entriesWord(proposal.steps.length);

  const says = (
    <p className="m-0 text-[13px] leading-snug text-muted">
      {message.senderLabel} wrote: “{proposal.title}”{proposal.source === undefined ? '' : `, from “${proposal.source}”`}.
    </p>
  );
  const discard = discarding ? (
    <div role="group" aria-label="Discard" className="flex flex-col gap-2.5 rounded-2xl border border-line bg-bg px-3.5 py-3">
      <p className="m-0 text-[13px] text-soft">Discard {count}? Nothing is saved. {message.senderLabel} can send them again.</p>
      <div className="flex gap-2.5">
        <Button onClick={() => setDiscarding(false)}>Keep</Button>
        <Button
          variant="danger"
          onClick={() => {
            finish([message]);
            toast.show('Discarded. Nothing was saved.');
            onClose();
          }}
        >
          Discard
        </Button>
      </div>
    </div>
  ) : (
    <button type="button" onClick={() => setDiscarding(true)} className="min-h-11 self-start bg-transparent p-0 text-sm font-semibold text-loss">
      Discard {count}
    </button>
  );

  const groups = built.steps.map((b, i) => ({ title: `${i + 1}. ${TITLE[b.step.kind]}`, rows: rowsOf(b, nowMs, state.settings.timeZone) }));
  const twins = built.steps.flatMap((b, i) => (b.twin === null ? [] : [{ n: i + 1, kind: TITLE[b.step.kind].toLowerCase(), when: whenLabel(b.twin.at, b.twin.tz, nowMs) }]));
  const belowCost = built.steps.flatMap((b, i) => (b.belowCostSats > 0 ? [{ n: i + 1, sats: b.belowCostSats }] : []));
  if (built.problem !== null) {
    return (
      <div className="flex flex-col gap-4">
        <Callout tone="error" title={`${proposal.steps.length === 1 ? 'This' : 'These'} can’t be saved as sent`} role="alert">
          {built.problem} Fix that and open this again, or discard it and ask {message.senderLabel} to send it again.
        </Callout>
        {says}
        {discard}
        <Button size="big" onClick={onClose}>
          Close
        </Button>
      </div>
    );
  }
  const draft: Draft = {
    title: `${count} from ${message.senderLabel}`,
    saveLabel: proposal.steps.length === 1 ? 'Save entry' : `Save all ${proposal.steps.length}`,
    savedMessage: proposal.steps.length === 1 ? 'Entry saved.' : `${count} saved.`,
    rows: [],
    groups,
    summary: (
      <>
      {built.steps.length === 1 ? null : (
        <ol aria-label="All of them" className="m-0 flex list-decimal flex-col gap-1.5 pl-6 text-[15px] leading-snug text-soft marker:text-muted">
          {built.steps.map((b) => (
            <li key={b.entry.id}>
              <Line built={b} />
            </li>
          ))}
        </ol>
      )}
      {twins.length === 0 ? null : (
        <Callout tone="warn" title="Did you log this already?" role="status">
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {twins.map((t) => (
              <li key={t.n}>
                Entry {t.n}: your records already have a {t.kind === 'received' ? 'receipt' : t.kind} of this amount from {t.when}.
              </li>
            ))}
          </ul>
        </Callout>
      )}
      </>
    ),
    everyEffect: true,
    backLabel: 'Not now',
    extra: (
      <>
        {belowCost.map((b) => (
          <p key={b.n} className="m-0 text-[13px] leading-snug text-amber">
            Entry {b.n}: <Amount sats={b.sats} interactive={false} showUnit /> comes from lots that cost more than they were worth that day. Nobody can claim the loss on that part.
          </p>
        ))}
        {says}
        {discard}
      </>
    ),
    build: () => built.steps.map((b) => b.entry),
  };
  return (
    <Review
      draft={draft}
      showTitle={false}
      onBack={onClose}
      onSaved={() => {
        finish([message]);
        onClose();
      }}
    />
  );
}
