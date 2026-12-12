import { estimatedIncomeForYear, incomeForYear, isValidLocalDate, parseDollars, type IncomeChange } from '@bitcoin-basis/engine';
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
 * Under the income field: each change as a row that opens it, "+ Income changed", then each tax year that needs it
 * as a row: last year (to add the actual from W-2s and 1099s), this year when a change falls in it, and any year
 * with its actual saved.
 */
export function IncomeChanges({ year }: { year: number }) {
  const { state } = useLedger();
  const s = state.settings;
  const [open, setOpen] = useState<IncomeChange | 'new' | null>(null);
  const [openYear, setOpenYear] = useState<number | null>(null);
  const changesIn = (y: number) => s.incomeChanges.some((c) => c.from.startsWith(String(y)) && c.from !== `${String(y)}-01-01`);
  const years = [...new Set([year - 1, ...(changesIn(year) ? [year] : []), ...Object.keys(s.incomeByYear).map(Number)])].sort((a, b) => a - b);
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
      <button type="button" aria-haspopup="dialog" onClick={() => setOpen('new')} className="press-soft flex min-h-11 w-fit items-center gap-1 bg-transparent px-1 text-[13px] quiet-action">
        <PlusIcon size={14} />
        Income changed
      </button>
      <ul className="m-0 flex list-none flex-col border-t border-line p-0" aria-label="Income for taxes, by year">
        {years.map((y, i) => {
          const actual = s.incomeByYear[String(y)] !== undefined;
          return (
            <FactRow
              key={y}
              f={{ k: `${y} for taxes`, v: <Money cents={incomeForYear(s, y)} />, sub: actual ? 'From your W-2s and 1099s' : changesIn(y) ? 'Estimate, each pay for its days' : 'Estimate: add your W-2 total', onOpen: () => setOpenYear(y) }}
              last={i === years.length - 1}
            />
          );
        })}
      </ul>
      <Sheet open={openYear !== null} onClose={() => setOpenYear(null)} title={`${openYear ?? ''} income`}>
        {openYear !== null ? <YearForm year={openYear} onClose={() => setOpenYear(null)} /> : null}
      </Sheet>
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

/** A tax year's actual income, from the W-2s and 1099s; or back to the estimate. */
function YearForm({ year, onClose }: { year: number; onClose(): void }) {
  const { state } = useLedger();
  const { masked } = usePrefs();
  const write = useWriter();
  const toast = useToast();
  const saved = state.settings.incomeByYear[String(year)];
  const [amount, setAmount] = useState(saved === undefined ? '' : centsText(saved));
  const [tried, setTried] = useState(false);
  const cents = parseDollars(cleanNumber(amount));
  const error = amount.trim() === '' ? 'Enter the total (0 if none).' : cents === null ? 'Enter a dollar amount.' : null;
  const save = useSubmit(async () => {
    if ((await write({ kind: 'settings', patch: { incomeByYear: { [String(year)]: cents as number } } })) === null) return;
    toast.show('Saved.', { success: true });
    onClose();
  });
  const clear = useSubmit(async () => {
    if ((await write({ kind: 'settings', patch: { incomeByYear: { [String(year)]: null } } })) === null) return;
    toast.show('Back to the estimate.', { success: true });
    onClose();
  });
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        setTried(true);
        if (error === null) void save.run();
      }}
    >
      <p className="m-0 text-sm text-soft">
        Estimate from your pay: <Money cents={estimatedIncomeForYear(state.settings, year)} />
      </p>
      <MoneyInput
        label={`${year} income, from your W-2s and 1099s`}
        value={amount}
        onChange={setAmount}
        masked={masked}
        hint="Box 1 of each W-2, plus 1099 income (contract work: profit after business expenses). Leave out Bitcoin income you log here: it is added for you."
        error={tried ? error : null}
      />
      {saved !== undefined ? (
        <Button variant="secondary" onClick={() => void clear.run()} disabled={clear.busy} className="self-start">
          Use the estimate instead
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
