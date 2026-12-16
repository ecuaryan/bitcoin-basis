import { useEffect, useState, type ComponentType } from 'react';
import { LoadingCoin } from '../../ui/LoadingCoin.tsx';
import { Sheet } from '../../ui/Sheet.tsx';
import type { LogPreset } from './draft.ts';

type Step = { title: string; back: (() => void) | null };
export interface LogBodyProps {
  preset: LogPreset;
  onClose(): void;
  onStep(step: Step | null): void;
}

let loaded: ComponentType<LogBodyProps> | null = null;

/** Fetches the forms ahead of time (from the lock screen on), so Log opens with them in place. */
export async function loadLogBody(): Promise<ComponentType<LogBodyProps>> {
  loaded ??= (await import('./LogBody.tsx')).LogBody;
  return loaded;
}

/**
 * The forms, or a loading coin until they are here. Not `lazy`: React holds back what a `Suspense` shows for 300 ms, on
 * every first opening, even when the code is already there.
 */
function Body(props: LogBodyProps) {
  const [Forms, setForms] = useState(() => loaded);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    if (Forms !== null) return;
    let live = true;
    loadLogBody().then(
      (c) => live && setForms(() => c),
      (e: unknown) => live && setError(e ?? new Error('Log did not load.')),
    );
    return () => {
      live = false;
    };
  }, [Forms]);
  if (error !== null) throw error; // `UpdateBoundary` offers the reload
  if (Forms === null) return <LoadingCoin text="Loading…" className="min-h-[40dvh]" />;
  return <Forms {...props} />;
}

/**
 * The Log sheet: five tabs (Bought, Received, Moved, Sold, Gave), each ending on a review screen. Also edits and removals.
 * It is part of the app's first download, so a tap on Log always opens it at once; the
 * forms come after.
 */
export function LogSheet({ open, onClose, preset }: { open: boolean; onClose(): void; preset: LogPreset }) {
  const [step, setStep] = useState<Step | null>(null);
  const title = step?.title ?? (preset.edit !== undefined ? 'Edit entry' : preset.remove !== undefined ? 'Remove' : 'Log');
  return (
    <Sheet open={open} onClose={onClose} title={title} onBack={step?.back ?? undefined} fixedHeight className="sm:max-w-xl">
      <Body preset={preset} onClose={onClose} onStep={setStep} />
    </Sheet>
  );
}
