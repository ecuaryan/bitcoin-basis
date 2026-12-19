/**
 * A table's heading row stays at the top of the screen while its rows scroll under it, and leaves with the table's last row
 * (it is a child of the table's own grid). It sits 8px down; the strip above it (`before:`) hides the rows there and never
 * takes a tap. No top border on it: the strip starts under one. Any `overflow` but `clip` on a parent stops it working.
 */
export const STICKY_HEAD =
  "sticky top-2 z-10 bg-surface before:pointer-events-none before:absolute before:inset-x-0 before:bottom-full before:h-2.5 before:bg-surface before:content-['']";

/** On each row's button: one reached with Tab or a screen reader stops below the heading, not under it. */
export const BELOW_STICKY_HEAD = 'scroll-mt-12';
