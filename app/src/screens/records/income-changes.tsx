import { incomeForYear, isValidLocalDate, parseDollars, type IncomeChange } from '@bitcoin-basis/engine';
import { useState } from 'react';
import { useLedger } from '../../data/ledger-provider.tsx';
import { shortDate } from '../../lib/format.ts';
import { Money } from '../../ui/Amount.tsx';
import { Button } from '../../ui/Button.tsx';
import { TextField } from '../../ui/form-fields.tsx';
import { MoneyInput } from '../../ui/formatted-inputs.tsx';
import { PlusIcon } from '../../ui/icons.tsx';
import { usePrefs } from '../../ui/prefs.tsx';
import { Sheet } from '../../ui/Sheet.tsx';
import { useSubmit } from '../../ui/use-submit.ts';
import { useToast } from '../../ui/Toast.tsx';
import { useWriter } from '../../ui/use-writer.ts';
import { centsText, cleanNumber } from '../log/model.ts';
import { FormFooter } from '../log/parts.tsx';
import { FactRow } from '../loans/loan-details.tsx';

/**
 * Under the income field: each change as a row that opens it, "+ Income changed", and this year's income for taxes
 * when a change falls in it (each amount by the days it applied).
 */
export function IncomeChanges({ year }: { year: number }) {
  const { state } = useLedger();
  const s = state.settings;
  const [open, setOpen] = useState<IncomeChange | 'new' | null>(null);
  const inYear = s.incomeChanges.some((c) => c.from.startsWith(String(year)) && c.from !== `${String(year)}-01-01`);
  return (
    <div className="-mt-1 flex flex-col">
      {s.incomeChanges.length > 0 ? (
        <ul className="m-0 flex list-none flex-col border-t border-line p-0">
          {s.incomeChanges.map((c, i) => (
            <FactRow
              key={c.from}
              f={{ k: `From ${shortDate(c.from)}`, v: <><Money cents={c.yearlyCents} precision="dollars" /> a year</>, onOpen: () => setOpen(c) }}
              last={i === s.incomeChanges.length - 1}
            />
          ))}
        </ul>
      ) : null}
      {inYear ? (
        <p className="m-0 py-2 text-[13px] text-muted">
          For {year} taxes: <Money cents={incomeForYear(s, year)} />, each amount for the days it applied.
        </p>
      ) : null}
      <button type="button" aria-haspopup="dialog" onClick={() => setOpen('new')} className="press-soft flex min-h-11 w-fit items-center gap-1 bg-transparent px-1 text-[13px] quiet-action">
        <PlusIcon size={14} />
        Income changed
      </button>
      <Sheet open={open !== null} onClose={() => setOpen(null)} title={open === 'new' ? 'Income changed' : 'Income change'}>
        {open !== null ? <ChangeForm change={open === 'new' ? null : open} onClose={() => setOpen(null)} /> : null}
      </Sheet>
    </div>
  );
}

/** A new yearly income from a date; for one already saved, change it or remove it. */
function ChangeForm({ change, onClose }: { change: IncomeChange | null; onClose(): void }) {
  const { state, today } = useLedger();
  const { masked } = usePrefs();
  const write = useWriter();
  const toast = useToast();
  const [amount, setAmount] = useState(change === null ? '' : centsText(change.yearlyCents));
  const [from, setFrom] = useState(change?.from ?? today);
  const [tried, setTried] = useState(false);
  const yearly = parseDollars(cleanNumber(amount));
  const taken = state.settings.incomeChanges.some((c) => c.from === from && c.from !== change?.from);
  const errors = {
    amount: amount.trim() === '' ? 'Enter the new income (0 for none).' : yearly === null ? 'Enter a dollar amount.' : null,
    from: !isValidLocalDate(from) ? 'Pick the day it changed.' : taken ? 'There is already a change on this day: open it to change it.' : null,
  };
  const save = useSubmit(async () => {
    const patch = { ...(change !== null && change.from !== from ? { removeIncomeChange: change.from } : {}), incomeChange: { from, yearlyCents: yearly as number } };
    if ((await write({ kind: 'settings', patch })) === null) return;
    toast.show('Saved.', { success: true });
    onClose();
  });
  const remove = useSubmit(async () => {
    if (change === null || (await write({ kind: 'settings', patch: { removeIncomeChange: change.from } })) === null) return;
    toast.show('Removed.', { success: true });
    onClose();
  });
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        setTried(true);
        if (errors.amount === null && errors.from === null) void save.run();
      }}
    >
      <MoneyInput label="New income (a year)" value={amount} onChange={setAmount} masked={masked} hint="Before tax, the whole household. 0 if no work." error={tried ? errors.amount : null} />
      <TextField label="From" type="date" value={from} onChange={(e) => setFrom(e.target.value)} hint="The first day of the new pay." error={tried ? errors.from : null} />
      {change !== null ? (
        <Button variant="danger" onClick={() => void remove.run()} disabled={remove.busy} className="self-start">
          Remove this change
        </Button>
      ) : null}
      <FormFooter>
        <Button variant="secondary" onClick={onClose} size="big">
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={save.busy} size="big" className="flex-1">
          {save.busy ? 'Saving…' : 'Save'}
        </Button>
      </FormFooter>
    </form>
  );
}
