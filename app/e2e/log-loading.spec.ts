import { expect, test } from '@playwright/test';
import { openDemo } from './helpers.ts';

/** The server now and then leaves a file waiting for many seconds: Log must not look broken meanwhile. */
test('Log opens at once even when its forms are slow to load, and can be closed meanwhile', async ({ page }) => {
  let release: () => void = () => {};
  const held = new Promise<void>((r) => (release = r));
  let asked = 0;
  await page.route(/\/assets\/LogBody-.*\.js$/, async (route) => {
    asked += 1;
    await held;
    await route.continue();
  });
  await openDemo(page);
  const log = page.getByRole('button', { name: 'Log', exact: true }).first();
  const sheet = page.getByRole('dialog', { name: 'Log' });
  await log.click();
  await expect(sheet).toBeVisible({ timeout: 1000 });
  await expect(sheet.getByRole('status')).toHaveText('Loading…');
  expect(asked).toBe(1);
  await sheet.getByRole('button', { name: 'Close' }).click();
  await expect(sheet).toHaveCount(0);
  await log.click();
  await expect(sheet.getByRole('status')).toHaveText('Loading…');
  const before = await sheet.boundingBox();
  release();
  // The forms arrive inside the same sheet, which doesn't move.
  await expect(sheet.getByRole('tab', { name: 'Bought' })).toBeVisible();
  await expect(sheet.getByText('Loading…')).toHaveCount(0);
  expect(await sheet.boundingBox()).toEqual(before);
});

test('the price chart shows it is loading, in a space of its own size, until its prices are here', async ({ page }) => {
  let release: () => void = () => {};
  const held = new Promise<void>((r) => (release = r));
  const DAY = 24 * 3600;
  const now = Math.floor(Date.now() / 1000);
  // Every price answers but the chart's: with any missing, the demo would draw its own made-up chart instead.
  await page.route('**/api/price**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/price') return route.fulfill({ json: { usdCents: 5_000_000, asOf: Date.now(), source: 'coinbase' } });
    if (url.pathname === '/api/price/history') return route.fulfill({ json: { ts: Number(url.searchParams.get('ts')), usdCents: 4_000_000, source: 'kraken' } });
    if (url.pathname !== '/api/price/chart') return route.fulfill({ json: { points: Array.from({ length: 1095 }, (_, i) => [now - (now % DAY) - (1094 - i) * DAY, 4_200_000, 4_300_000]) } });
    await held;
    const points = Array.from({ length: 25 }, (_, i) => [now - (24 - i) * 3600, 4_900_000 + i * 4000]);
    return route.fulfill({ json: { step: 3600, points, high: points.at(-1), low: points[0] } });
  });
  await openDemo(page);
  const card = page.getByRole('region', { name: 'Price chart' });
  await expect(card.getByRole('status')).toHaveText('Loading the price chart…');
  await page.waitForTimeout(500);
  await expect(card.getByTestId('range-high')).toHaveCount(0); // still held: what follows is the real chart arriving
  const before = await card.boundingBox();
  release();
  await expect(card.getByTestId('range-high')).toBeVisible();
  await expect(card.getByRole('status')).toHaveCount(0);
  expect((await card.boundingBox())?.height).toBe(before?.height);
  // Its own refresh button, on a phone too.
  await expect(card.getByRole('button', { name: 'Refresh the price' })).toBeVisible();
});
