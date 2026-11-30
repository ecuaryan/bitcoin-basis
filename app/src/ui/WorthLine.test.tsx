// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { renderApp, type Rendered } from '../test/render.tsx';
import { worthNow } from '../lib/worth-now.ts';
import { Change, PaidToNow, smallShown, WorthPair, WorthSummary, shownOf, wholeShown } from './WorthLine.tsx';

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
  it('paid is what you paid to the nearest dollar, whatever the price; now is cut to the dollar; change is the difference', () => {
    for (const valueCents of [3_000_000, 9_481_240, 17_540_295]) {
      const s = wholeShown({ costCents: 7_631_283, valueCents, gainCents: valueCents - 7_631_283, percent: null });
      expect(s.paidCents).toBe(7_631_300);
      expect(s.valueCents).toBe(Math.trunc(valueCents / 100) * 100);
      expect((s.paidCents as number) + (s.gainCents as number)).toBe(s.valueCents);
      expect(Math.abs((s.gainCents as number) - (valueCents - 7_631_283))).toBeLessThan(150);
    }
    // The demo's taxable coins: worth $175,402.95 − cost $76,312.83 = $99,090.12, shown $76,313 + $99,090 = $175,403 (as split).
    expect(wholeShown({ costCents: 7_631_283, valueCents: 17_540_300, gainCents: 9_909_012, percent: 130 })).toMatchObject({ paidCents: 7_631_300, gainCents: 9_909_000 });
  });
  it('on a loss too, and keeps cents under $1', () => {
    expect(wholeShown({ costCents: 104_020, valueCents: 100_099, gainCents: -3_921, percent: -4 })).toEqual({ paidCents: 104_000, valueCents: 100_000, gainCents: -4_000, percent: -4 });
    expect(wholeShown({ costCents: 0, valueCents: 61, gainCents: 61, percent: null })).toEqual({ paidCents: 0, valueCents: 61, gainCents: 61, percent: null });
  });
  it('with no price: the cost to the dollar, and nothing else', () => {
    expect(wholeShown({ costCents: 72_049, valueCents: null, gainCents: null, percent: null })).toEqual({ paidCents: 72_000, valueCents: null, gainCents: null, percent: null });
  });
});

describe('smallShown', () => {
  // 0.0000 4455 BTC bought for $3.10, worth $2.59 at $58,091: whole dollars would read "$3 → $3, even".
  const tiny = worthNow(4_455, 310, 5_809_100);
  it('under $100 paid and worth: exact, in cents, so a small loss is not "even"', async () => {
    const shown = smallShown(tiny);
    expect(shown).toEqual({ paidCents: 310, valueCents: 259, gainCents: -51, percent: -16, cents: true });
    app = await renderApp(<WorthSummary shown={shown ?? wholeShown(tiny)} precision="dollars" />);
    expect(text()).toContain('Paid$3.10');
    expect(text()).toContain('Worth now$2.59');
    expect(text()).toContain('down $0.51');
    expect(text()).toContain('16%');
    app.unmount();
    app = await renderApp(<WorthPair shown={shown ?? wholeShown(tiny)} precision="dollars" />);
    expect(text()).toContain('$3.10');
    expect(text()).toContain('down $0.51');
  });
  it('$100 or more, no price, or no cost logged: none (whole dollars as before)', () => {
    expect(smallShown(worthNow(1_000_000, 72_000, 10_000_000))).toBeNull();
    expect(smallShown(worthNow(4_455, 310, null))).toBeNull();
    expect(smallShown({ costCents: 9_000, valueCents: 10_000, gainCents: 1_000, percent: 11 })).toBeNull();
    expect(smallShown({ costCents: 0, valueCents: 50, gainCents: null, percent: null })).toBeNull();
  });
});
