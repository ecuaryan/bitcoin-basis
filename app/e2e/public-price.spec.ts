import { expect, test, type Page } from '@playwright/test';
import { setUp } from './fake.ts';
import { expectNoViolations, openDemo } from './helpers.ts';

/** The public price before sign-in: on the lock screen, and where the app is already set up but not open here. */
const cardOf = (page: Page) => page.getByRole('region', { name: 'Price chart' });
const unlockOf = (page: Page) => page.getByRole('button', { name: 'Unlock', exact: true });

async function lock(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Lock', exact: true }).first().click();
  await expect(unlockOf(page)).toBeVisible();
}

test('the lock screen shows the price and its chart; every range works, locked all along', async ({ page }) => {
  await setUp(page);
  await lock(page);
  const card = cardOf(page);
  await expect(card.getByTestId('price-readout')).toContainText(/Bitcoin price\s*\$[\d,]+/);
  for (const r of ['1H', '1W', 'ALL']) {
    await card.getByRole('radio', { name: r, exact: true }).click();
    await expect(card.getByTestId('range-high')).toHaveText(/^\$[\d,]+$/);
    await expect(card.getByTestId('range-low')).toHaveText(/^\$[\d,]+$/);
  }
  await card.getByRole('slider').press('Home');
  await expect(card).toContainText('Start of the range');

  // The refresh button in its corner brings a new price, still locked.
  await page.evaluate(() => {
    const f = window.__bbFake;
    if (f) f.server.priceCents = 9_612_300;
  });
  await card.getByRole('button', { name: 'Refresh the price' }).click();
  await card.getByRole('slider').press('End');
  await expect(card.getByTestId('price-readout')).toContainText('$96,123');
  expect(await page.evaluate(() => window.__bbFake?.vault.status.state)).toBe('locked');
  await expectNoViolations(page);

  // A recovery code is typed with nothing else on the screen.
  await page.getByRole('button', { name: 'Use my recovery code instead' }).click();
  await expect(card).toHaveCount(0);
  await page.getByRole('button', { name: 'Use my passkey instead' }).click();
  await expect(card).toBeVisible();

  await unlockOf(page).click();
  await expect(page.getByRole('heading', { name: 'Holdings' })).toBeVisible();
});

test('Unlock is in view without scrolling, on small phones too, and stays put when the chart cannot load', async ({ page, isMobile }) => {
  await setUp(page);
  await page.evaluate(() => window.__bbFake?.server.failing.set('/api/price/chart', 502));
  for (const size of isMobile ? [{ width: 320, height: 568 }, { width: 375, height: 553 }, { width: 375, height: 667 }, { width: 390, height: 844 }, { width: 430, height: 932 }] : [{ width: 1280, height: 640 }, { width: 1440, height: 1000 }]) {
    await page.setViewportSize(size);
    await lock(page);
    await expect(cardOf(page)).toBeVisible();
    await expect(unlockOf(page)).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await unlockOf(page).click();
    await expect(page.getByRole('heading', { name: 'Holdings' })).toBeVisible();
  }
  await lock(page);
  const card = cardOf(page);
  await expect(card).toContainText('The price chart isn’t available right now');
  const before = await unlockOf(page).boundingBox();
  await page.evaluate(() => window.__bbFake?.server.failing.delete('/api/price/chart'));
  await card.getByRole('radio', { name: '1Y', exact: true }).click();
  await expect(card.getByTestId('range-high')).toBeVisible();
  // Nothing under the chart jumps when it arrives (a fraction of a pixel of centering aside).
  expect(Math.abs(((await unlockOf(page).boundingBox())?.y ?? 0) - (before?.y ?? 0))).toBeLessThan(1);
});

test('the chart is as wide as the window at every width, and as tall as on Holdings where it fits', async ({ page, isMobile }) => {
  test.skip(isMobile, 'desktop only');
  const size = async () => {
    const card = await cardOf(page).boundingBox();
    return { width: card?.width ?? 0, chart: (await cardOf(page).getByRole('slider').boundingBox())?.height ?? 0 };
  };
  await openDemo(page);
  await expect(cardOf(page).getByTestId('range-high')).toBeVisible();
  const holdings = await size();

  await setUp(page);
  await lock(page);
  await expect(cardOf(page).getByTestId('range-high')).toBeVisible();
  expect((await size()).chart).toBe(holdings.chart);
  // Dragged narrower and back: only the page's margins beside it (24px, 40px on a desktop), never a jump to a phone's width.
  for (const width of [1440, 1100, 1023, 923, 700, 640, 639, 500, 1920]) {
    await page.setViewportSize({ width, height: 1040 });
    // The page, not the window: beside a scrollbar that takes up room (Linux, Windows) the page is narrower.
    const beside = () => page.evaluate(() => document.body.clientWidth - (document.querySelector('[aria-label="Price chart"]') as HTMLElement).offsetWidth);
    await expect.poll(beside, `${width}px`).toBe(width >= 1024 ? 80 : 48);
    // Everything else keeps its usual width, right under the chart.
    const unlock = await unlockOf(page).boundingBox();
    expect(unlock?.width).toBeLessThanOrEqual(392);
    await expect(unlockOf(page)).toBeInViewport({ ratio: 1 });
    if (width >= 640) {
      const card = await cardOf(page).boundingBox();
      expect((unlock?.y ?? 0) - ((card?.y ?? 0) + (card?.height ?? 0)), `${width}px`).toBeLessThan(80);
    }
  }
  // A shorter window makes a shorter chart, with the rest in view.
  await page.setViewportSize({ width: 1440, height: 789 });
  await expect.poll(async () => (await size()).chart).toBeLessThan(holdings.chart);
  await expect(page.getByRole('button', { name: 'Show the demo' })).toBeInViewport({ ratio: 1 });
});

test('a device that has not opened the records yet sees the price too', async ({ page }) => {
  await setUp(page);
  await page.evaluate(() => window.__bbFake?.vault.forgetDevice());
  await expect(page.getByRole('heading', { name: 'These records are already set up.' })).toBeVisible();
  await expect(cardOf(page).getByTestId('range-high')).toBeVisible();
  await expect(page.getByRole('button', { name: 'I already use Bitcoin Basis' })).toBeInViewport({ ratio: 1 });
  await expectNoViolations(page);
});
