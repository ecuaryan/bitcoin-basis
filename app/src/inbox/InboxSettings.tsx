import { localDate } from '@bitcoin-basis/engine';
import { useState } from 'react';
import { explainError } from '../data/explain-error.ts';
import { useLedger } from '../data/ledger-provider.tsx';
import { longDate } from '../lib/format.ts';
import { Button } from '../ui/Button.tsx';
import { Card } from '../ui/Card.tsx';
import { TextAreaField } from '../ui/form-fields.tsx';
import { Sheet } from '../ui/Sheet.tsx';
import { useToast } from '../ui/Toast.tsx';
import { useSubmit } from '../ui/use-submit.ts';
import type { InboxSender } from '../vault/index.ts';
import { parsePairingCode } from '../vault/inbox-crypto.ts';
import { useInbox } from './inbox-provider.tsx';

const P = 'm-0 text-[13px] leading-[1.45] text-soft';

/** Settings, Security and devices: who may send entries for review, adding one, turning one off. */
export function InboxSettings() {
  const { senders, failed } = useInbox();
  const [adding, setAdding] = useState(false);
  return (
    <Card as="section" id="inbox" aria-label="Entries sent for review" className="flex scroll-mt-6 flex-col gap-3 !p-4">
      <h2 className="m-0 text-[15px] font-semibold">Entries sent for review</h2>
      <p className={P}>Let an assistant like Claude send entries for you to check. It can’t read your records, and nothing is saved until you approve it.</p>
      {senders === null ? (
        <p className={P}>{failed ? 'Couldn’t load this from your server just now. It tries again at the next sync.' : 'To see or change this, go online and unlock with your passkey.'}</p>
      ) : (
        <>
          {senders.length > 0 ? (
            <ul className="m-0 flex list-none flex-col divide-y divide-line p-0">
              {senders.map((s) => (
                <SenderRow key={s.id} sender={s} />
              ))}
            </ul>
          ) : null}
          <div>
            <Button onClick={() => setAdding(true)}>Add a sender</Button>
          </div>
        </>
      )}
      <Sheet open={adding} onClose={() => setAdding(false)} title="Add a sender">
        <AddSender onClose={() => setAdding(false)} />
      </Sheet>
    </Card>
  );
}

function SenderRow({ sender }: { sender: InboxSender }) {
  const { turnOff } = useInbox();
  const { state } = useLedger();
  const toast = useToast();
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = useSubmit(async () => {
    setError(null);
    try {
      await turnOff(sender);
      toast.show(`${sender.label} is turned off.`, { success: true });
    } catch (e) {
      setError(explainError(e));
    }
  });
  return (
    <li className="flex flex-col gap-2 py-2.5">
      <div className="flex items-center gap-3">
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-sm font-semibold">{sender.label}</span>
          <span className="text-xs text-muted">{sender.paused ? 'Paused: you have a new recovery code. Add it again to go on.' : `Can send since ${longDate(localDate(sender.pairedAt, state.settings.timeZone))}`}</span>
        </span>
        {asking ? null : (
          <Button variant="danger" aria-label={`Turn off ${sender.label}`} onClick={() => setAsking(true)}>
            Turn off
          </Button>
        )}
      </div>
      {asking ? (
        <div role="group" aria-label={`Turn off ${sender.label}`} className="flex flex-col gap-2.5">
          <p className={P}>{sender.label} can’t send anything more, and anything still waiting from it goes away. What you saved stays.</p>
          <div className="flex gap-2.5">
            <Button onClick={() => setAsking(false)}>Keep</Button>
            <Button variant="danger" disabled={submit.busy} onClick={() => void submit.run()}>
              Turn off
            </Button>
          </div>
        </div>
      ) : null}
      {error === null ? null : (
        <p role="alert" className="m-0 text-[13px] text-loss">
          {error}
        </p>
      )}
    </li>
  );
}

/** Paste its code, allow it by name, then hand the confirmation code back. */
function AddSender({ onClose }: { onClose(): void }) {
  const { pair } = useInbox();
  const [code, setCode] = useState('');
  const [label, setLabel] = useState<string | null>(null);
  const [paired, setPaired] = useState<InboxSender | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const read = useSubmit(async () => {
    setError(null);
    try {
      setLabel((await parsePairingCode(code)).label);
    } catch {
      setError('That is not a pairing code. It starts with bbpair1.');
    }
  });
  const allow = useSubmit(async () => {
    setError(null);
    try {
      setPaired(await pair(code));
    } catch (e) {
      setError(explainError(e));
    }
  });

  if (paired !== null) {
    return (
      <div className="flex flex-col gap-4 p-1">
        <p className={P}>One last step: give this code to {paired.label}. It isn’t secret. It proves {paired.label} reached your records and nobody else’s.</p>
        <output aria-label="Confirmation code" className="select-all rounded-2xl border border-line bg-bg px-3 py-4 text-center font-mono text-lg font-semibold tracking-wide">
          {paired.code}
        </output>
        <p className={P}>If {paired.label} says the code doesn’t match, turn it off here.</p>
        <div className="flex gap-2.5">
          <Button
            size="big"
            onClick={() =>
              void navigator.clipboard.writeText(paired.code ?? '').then(
                () => setCopied(true),
                () => setError('Can’t copy here. Press and hold the code to copy it.'),
              )
            }
          >
            {copied ? 'Copied' : 'Copy'}
          </Button>
          <Button variant="primary" size="big" className="flex-1" onClick={onClose}>
            Done
          </Button>
        </div>
        {error === null ? null : (
          <p role="alert" className="m-0 text-[13px] text-loss">
            {error}
          </p>
        )}
      </div>
    );
  }
  if (label !== null) {
    return (
      <div className="flex flex-col gap-4 p-1">
        <p className="m-0 font-display text-xl font-semibold tracking-tight">Let “{label}” send you entries?</p>
        <ul className={`${P} flex list-disc flex-col gap-1.5 pl-5`}>
          <li>It can’t see your balances, entries or anything else.</li>
          <li>You see every number before anything is saved.</li>
          <li>You can turn it off here at any time.</li>
        </ul>
        {error === null ? null : (
          <p role="alert" className="m-0 text-[13px] text-loss">
            {error}
          </p>
        )}
        <div className="flex gap-2.5">
          <Button size="big" onClick={() => setLabel(null)}>
            Back
          </Button>
          <Button variant="primary" size="big" className="flex-1" disabled={allow.busy} onClick={() => void allow.run()}>
            {allow.busy ? 'Adding…' : 'Allow'}
          </Button>
        </div>
      </div>
    );
  }
  return (
    <form
      className="flex flex-col gap-4 p-1"
      onSubmit={(e) => {
        e.preventDefault();
        void read.run();
      }}
    >
      <TextAreaField label="Pairing code from the sender" value={code} onChange={(e) => setCode(e.target.value)} rows={4} autoComplete="off" autoCapitalize="off" spellCheck={false} placeholder="bbpair1:…" error={error} />
      <Button type="submit" variant="primary" size="big" disabled={read.busy || code.trim() === ''}>
        Continue
      </Button>
    </form>
  );
}
