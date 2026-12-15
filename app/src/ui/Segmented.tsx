import { useId, useRef, type KeyboardEvent } from 'react';
import { cx } from '../lib/cx.ts';

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  /** A few quiet words under the label, read as part of its name: `Self-custody` / `(your own wallet)`. */
  sub?: string;
}

/** The look of a selected and an unselected option, shared with the Log sheet's tabs. */
export const SEGMENT_CLASSES = (on: boolean) => (on ? 'bg-accent/15 font-semibold text-amber' : 'font-medium text-soft hover:text-text');

/** Pick one of a few options. A radio group: arrow keys move, Tab leaves. Options share the row evenly and
 * never break a label: when they don't fit on one line (a phone, five options) they wrap to a second row. */
export function Segmented<T extends string>({ options, value, onChange, label, className, dense = false }: { options: readonly SegmentedOption<T>[]; value: T; onChange(value: T): void; label: string; className?: string; /** Many very short options (a chart's ranges): less space around each, so seven stay on one line on a phone. */ dense?: boolean }) {
  const id = useId();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);

  function onKeyDown(e: KeyboardEvent, index: number) {
    const dir = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (dir === 0) return;
    e.preventDefault();
    const next = (index + dir + options.length) % options.length;
    const opt = options[next];
    if (opt) {
      onChange(opt.value);
      refs.current[next]?.focus();
    }
  }

  return (
    <div role="radiogroup" aria-label={label} className={cx('flex flex-wrap gap-0.5 rounded-xl border border-line bg-surface p-1', className)}>
      {options.map((o, i) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            id={`${id}-${o.value}`}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(o.value)}
            onKeyDown={(e) => onKeyDown(e, i)}
            className={cx('press min-h-11 min-w-fit flex-1 rounded-lg text-sm normal-nums', dense ? 'px-1' : 'px-2.5', SEGMENT_CLASSES(on))}
          >
            {o.sub === undefined ? (
              <span className="whitespace-nowrap">{o.label}</span>
            ) : (
              <span className="flex flex-col items-center leading-tight">
                <span className="whitespace-nowrap">{o.label}</span> <span className="text-xs font-medium opacity-80">{o.sub}</span>
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
