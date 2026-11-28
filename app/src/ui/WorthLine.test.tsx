// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { renderApp, type Rendered } from '../test/render.tsx';
import { worthNow } from '../lib/worth-now.ts';
import { Change, PaidToNow, WorthPair, WorthSummary, shownOf, wholeShown } from './WorthLine.tsx';

let app: Rendered | null = null;
beforeEach(() => window.localStorage.clear());
afterEach(() => {
  app?.unmount();
  app = null;
});
const text = () => app?.container.textContent ?? '';
const up = worthNow(1_000_000, 72_000, 10_000_000); // paid $720, now $1,000
const down = worthNow(1_000_000, 104_000, 10_000_000); // paid $1,040, now $1,000

describe('Change', () => {
  it('a gain: an up triangle, the dollars and the percent, no sign', async () => {
    app = await renderApp(<Change gainCents={up.gainCents} percent={up.percent} />);
    expect(text()).toBe('up $280.00·, 39%');
    expect(app.container.querySelector('svg:not(.rotate-180)')).not.toBeNull();
    expect(app.container.querySelector('.text-gain')).not.toBeNull();
  });
  it('a loss: a down triangle, never a minus', async () => {
    app = await renderApp(<Change gainCents={down.gainCents} percent={down.percent} />);
    expect(text()).toBe('down $40.00·, 4%');
    expect(text()).not.toContain('−');
    expect(app.container.querySelector('svg.rotate-180')).not.toBeNull();
    expect(app.container.querySelector('.text-loss')).not.toBeNull();
  });
  it('even, a dash with no price, and under 1%', async () => {
    app = await renderApp(
      <>
        <Change gainCents={0} percent={0} />|<Change gainCents={null} percent={null} />|<Change gainCents={40} percent={0} />
      </>,
    );
    expect(text()).toBe('even|—|up $0.40·, under 1%');
  });
  it('hides the dollars and the percent but keeps the word', async () => {
    app = await renderApp(<Change gainCents={up.gainCents} percent={up.percent} />, { hidden: true });
    expect(text()).not.toMatch(/\d/);
    expect(text()).toContain('up');
  });
});

describe('PaidToNow and WorthPair', () => {
  it('reads paid, then now', async () => {
    app = await renderApp(<PaidToNow paidCents={72_000} valueCents={100_000} />);
    expect(text()).toBe('Paid $720.00, now $1,000.00');
  });
  it('a dash for now with no price, and no change line', async () => {
    app = await renderApp(<WorthPair shown={shownOf(worthNow(1_000_000, 72_000, null))} />);
    expect(text()).toBe('Paid $720.00, now —');
  });
  it('paid → now over the change', async () => {
    app = await renderApp(<WorthPair shown={shownOf(up)} />);
    expect(text()).toBe('Paid $720.00, now $1,000.00up $280.00·, 39%');
  });
  it('with the cost never logged: now, then a note', async () => {
    app = await renderApp(<WorthPair shown={{ paidCents: null, valueCents: 100_000, gainCents: null, percent: null }} costNote="Some cost not logged" />);
    expect(text()).toBe('$1,000.00Some cost not logged');
  });
});

describe('WorthSummary', () => {
  it('Paid, Worth now and Change with the percent under it', async () => {
    app = await renderApp(<WorthSummary shown={shownOf(down)} />);
    const terms = [...app.container.querySelectorAll('dt')].map((d) => d.textContent);
    const values = [...app.container.querySelectorAll('dd')].map((d) => d.textContent);
    expect(terms).toEqual(['Paid', 'Worth now', 'Change']);
    expect(values).toEqual(['$1,040.00', '$1,000.00', 'down $40.00, 4%']);
  });
  it('without Worth now under a big number that already says it', async () => {
    app = await renderApp(<WorthSummary shown={shownOf(up)} showWorth={false} />);
    expect([...app.container.querySelectorAll('dt')].map((d) => d.textContent)).toEqual(['Paid', 'Change']);
  });
  it('even, and no price', async () => {
    app = await renderApp(
      <>
        <WorthSummary shown={shownOf(worthNow(1_000_000, 100_000, 10_000_000))} />
        <WorthSummary shown={shownOf(worthNow(1_000_000, 100_000, null))} />
      </>,
    );
    const values = [...app.container.querySelectorAll('dd')].map((d) => d.textContent);
    expect(values).toEqual(['$1,000.00', '$1,000.00', 'even', '$1,000.00', '—', '—']);
  });
});

describe('wholeShown', () => {
  it('cuts now and change to the dollar and makes paid their difference, so they add up', () => {
    const s = wholeShown({ costCents: 72_049, valueCents: 100_099, gainCents: 28_050, percent: 39 });
    expect(s).toEqual({ paidCents: 72_000, valueCents: 100_000, gainCents: 28_000, percent: 39 });
    expect((s.paidCents as number) + (s.gainCents as number)).toBe(s.valueCents);
  });
  it('cuts a loss toward zero, and keeps cents under $1', () => {
    expect(wholeShown({ costCents: 104_050, valueCents: 100_099, gainCents: -3_951, percent: -4 })).toEqual({ paidCents: 103_900, valueCents: 100_000, gainCents: -3_900, percent: -4 });
    expect(wholeShown({ costCents: 0, valueCents: 61, gainCents: 61, percent: null })).toEqual({ paidCents: 0, valueCents: 61, gainCents: 61, percent: null });
  });
  it('with no price: the cost to the dollar, and nothing else', () => {
    expect(wholeShown({ costCents: 72_049, valueCents: null, gainCents: null, percent: null })).toEqual({ paidCents: 72_000, valueCents: null, gainCents: null, percent: null });
  });
});
