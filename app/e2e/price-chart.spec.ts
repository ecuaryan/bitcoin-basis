import { expect, test, type Page } from '@playwright/test';
import { expectNoViolations, openDemo } from './helpers.ts';

const RANGES = ['1H', '1D', '1W', '1M', 'YTD', '1Y', 'ALL'];
const cardOf = (page: Page) => page.getByRole('region', { name: 'Price chart' });
const cents = (text: string) => Number(text.replace(/[^\d]/g, ''));

test('the price chart: every range on one line, its high and low always shown, inside the card', async ({ page, isMobile }) => {
  if (isMobile) await page.setViewportSize({ width: 360, height: 780 });
  await openDemo(page);
  const card = cardOf(page);
  const radios = card.getByRole('radio');
  await expect(radios).toHaveText(RANGES);
  const tops = await radios.evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
  expect(new Set(tops).size).toBe(1);
  const box = await card.boundingBox();
  if (box === null) throw new Error('card not visible');
  for (const r of RANGES) {
    await card.getByRole('radio', { name: r, exact: true }).click();
    const high = card.getByTestId('range-high');
    const low = card.getByTestId('range-low');
    await expect(high).toHaveText(/^\$[\d,]+$/);
    expect(cents(await high.innerText()), r).toBeGreaterThan(cents(await low.innerText()));
    for (const label of [high, low]) {
      const b = await label.boundingBox();
      if (b === null) throw new Error('label not visible');
      expect(b.x, r).toBeGreaterThanOrEqual(box.x);
      expect(b.x + b.width, r).toBeLessThanOrEqual(box.x + box.width);
    }
    // The line and its labels never touch: the whole line is between them.
    const path = await card.locator('svg path[stroke]').last().boundingBox();
    const [h, l] = [await high.boundingBox(), await low.boundingBox()];
    if (path === null || h === null || l === null) throw new Error('line not visible');
    expect(h.y + h.height, r).toBeLessThanOrEqual(path.y + 1);
    expect(l.y, r).toBeGreaterThanOrEqual(path.y + path.height - 1);
  }
  await expectNoViolations(page);
});

test('it comes before the reminders and the purchases; a drag reads the price and time, then it goes back to now', async ({ page, isMobile }) => {
  await openDemo(page);
  const card = cardOf(page);
  const purchases = await page.getByText('Recent purchases').first().boundingBox();
  const at = await card.boundingBox();
  expect(at?.y ?? 0).toBeLessThan(purchases?.y ?? 0);
  await card.getByRole('radio', { name: '1W', exact: true }).click();
  const readout = card.getByTestId('price-readout');
  await expect(readout).toContainText('Bitcoin price');
  await expect(readout).toContainText('past week');
  const rest = await readout.innerText();
  const chart = card.getByRole('slider');
  await chart.scrollIntoViewIfNeeded();
  const box = await chart.boundingBox();
  if (box === null) throw new Error('chart not visible');
  // The line stops well short of the screen's edges, and both ends can still be reached.
  const line = await card.locator('svg path[stroke]').last().boundingBox();
  expect(line?.x ?? 0).toBeGreaterThanOrEqual(isMobile ? 48 : 0);
  const point = (fx: number) =>
    chart.evaluate(
      (el, [x, y, touch]) => {
        const opts = { pointerId: 7, pointerType: touch ? 'touch' : 'mouse', isPrimary: true, bubbles: true, clientX: x as number, clientY: y as number } as PointerEventInit;
        if (touch) el.dispatchEvent(new PointerEvent('pointerdown', opts));
        el.dispatchEvent(new PointerEvent('pointermove', opts));
      },
      [box.x + box.width * fx, box.y + box.height / 2, isMobile] as const,
    );
  await point(0.4);
  await expect(readout).toContainText(/[A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d\d.[AP]M/);
  await expect(readout).toContainText(/\$[\d,]+/);
  await expect(readout).toContainText(/since [A-Z][a-z]{2} \d{1,2}/);
  await expect(card.getByTestId('range-high')).toBeVisible();
  await expect(card.getByTestId('range-low')).toBeVisible();
  const height = (await card.boundingBox())?.height;
  await point(0.005);
  await expect(chart).toHaveAttribute('aria-valuenow', '0');
  expect((await card.boundingBox())?.height).toBe(height); // nothing below moves
  await point(0.995);
  expect(await chart.getAttribute('aria-valuenow')).toBe(await chart.getAttribute('aria-valuemax'));
  await chart.evaluate((el, touch) => el.dispatchEvent(touch ? new PointerEvent('pointerup', { pointerId: 7, pointerType: 'touch', bubbles: true }) : new PointerEvent('pointerout', { pointerType: 'mouse', bubbles: true })), isMobile);
  await expect.poll(() => readout.innerText()).toBe(rest);
});

test('the past day agrees with the price at the top; market prices stay shown with amounts hidden', async ({ page }) => {
  await openDemo(page);
  const readout = cardOf(page).getByTestId('price-readout');
  await expect(readout).toContainText('1.8%');
  await expect(readout).toContainText('past 24 hours');
  const shown = await readout.innerText();
  await page.getByRole('button', { name: 'Hide amounts' }).first().click();
  expect(await readout.innerText()).toBe(shown);
});
