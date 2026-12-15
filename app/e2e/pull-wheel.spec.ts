import { expect, test, type Page } from '@playwright/test';
import { setUp } from './fake.ts';
import { openDemo } from './helpers.ts';

/** With a mouse or trackpad: scrolling up at the top of the page pulls the coin down, and far enough refreshes. */
test.skip(({ isMobile }) => isMobile, 'desktop only');

const layer = (page: Page) => page.getByTestId('pull-to-sync');
/** One scroll in steps, close enough together to be the same one. */
async function scroll(page: Page, steps: number, dy: number): Promise<void> {
  for (let i = 0; i < steps; i++) await page.mouse.wheel(0, dy);
}
/** Longer than the pause that ends a scroll. */
const pause = (page: Page) => page.waitForTimeout(400);

/** Counts the app's syncs and price requests from here on. */
async function count(page: Page): Promise<() => Promise<number>> {
  await page.evaluate(() => {
    const w = window as unknown as { __syncs: number };
    w.__syncs = 0;
    const f = window.__bbFake;
    if (!f) return;
    const orig = f.vault.sync.bind(f.vault);
    f.vault.sync = () => {
      w.__syncs++;
      return orig();
    };
  });
  return () => page.evaluate(() => (window as unknown as { __syncs: number }).__syncs);
}

test('on the lock screen it refreshes the price, over the chart too, and stays locked', async ({ page }) => {
  await setUp(page);
  await page.getByRole('button', { name: 'Lock', exact: true }).first().click();
  const readout = page.getByTestId('price-readout');
  await expect(page.getByTestId('range-high')).toBeVisible();
  await page.evaluate(() => {
    const f = window.__bbFake;
    if (f) f.server.priceCents = 12_345_600;
  });
  await page.getByRole('slider').hover();
  await scroll(page, 6, -100);
  await expect(page.getByTestId('pull-coin')).toBeVisible();
  await expect(layer(page)).toHaveCount(0);
  await page.mouse.move(5, 5);
  await expect(readout).toContainText('$123,456');
  expect(await page.evaluate(() => window.__bbFake?.vault.status.state)).toBe('locked');
});

test('signed in it checks for changes, once per scroll however long it glides on', async ({ page }) => {
  await setUp(page);
  const syncs = await count(page);
  await page.mouse.move(800, 500);
  // No waits: on a slow machine a gap could pass for a pause.
  const until = Date.now() + 1500;
  while (Date.now() < until) await page.mouse.wheel(0, -20);
  await expect(layer(page)).toHaveCount(0);
  expect(await syncs()).toBe(1);
  await pause(page);
  await scroll(page, 6, -100);
  await expect.poll(syncs).toBe(2);
});

test('a little scroll lets the coin go again; scrolling back down puts it away and moves the page', async ({ page }) => {
  await openDemo(page);
  await page.mouse.move(800, 500);
  await page.mouse.wheel(0, -100);
  await expect(page.getByTestId('pull-coin')).toBeVisible();
  await expect(layer(page)).toContainText('Pull to refresh');
  await expect(layer(page)).toHaveCount(0);

  await pause(page);
  await page.mouse.wheel(0, -100);
  await scroll(page, 4, 100);
  await expect(layer(page)).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
});

test('flicking back up a long page stops at the top without refreshing, and so does a dialog', async ({ page }) => {
  await openDemo(page);
  await page.mouse.move(800, 500);
  await scroll(page, 5, 100);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(200);
  await pause(page);
  await page.evaluate(() => {
    const w = window as unknown as { __coin: boolean };
    w.__coin = false;
    new MutationObserver(() => (w.__coin ||= document.querySelector('[data-testid="pull-to-sync"]') !== null)).observe(document.body, { subtree: true, childList: true });
  });
  const seen = () => page.evaluate(() => (window as unknown as { __coin: boolean }).__coin);
  await scroll(page, 60, -100);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  expect(await seen()).toBe(false);

  await page.getByRole('button', { name: 'Log', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await pause(page);
  await scroll(page, 8, -100);
  await pause(page);
  expect(await seen()).toBe(false);
});

/** What the coin said while it was out, from here on (it can be gone within a second). */
async function listen(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const w = window as unknown as { __said: string[] };
    w.__said = [];
    new MutationObserver(() => {
      const text = document.querySelector('[data-testid="pull-to-sync"]')?.textContent ?? '';
      if (text !== '' && w.__said.at(-1) !== text) w.__said.push(text);
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  return () => page.evaluate(() => (window as unknown as { __said: string[] }).__said);
}

test('the refresh button brings the coin down too: it lands on a new price, and goes back up without one', async ({ page }) => {
  await setUp(page);
  await page.getByRole('button', { name: 'Lock', exact: true }).first().click();
  const refresh = page.getByRole('button', { name: 'Refresh the price' });
  const readout = page.getByTestId('price-readout');
  await expect(page.getByTestId('range-high')).toBeVisible();
  const said = await listen(page);
  await page.evaluate(() => {
    const f = window.__bbFake;
    if (f) f.server.priceCents = 12_345_600;
  });
  // Clicking again while it is out never starts a second one.
  await refresh.click();
  await refresh.click();
  await expect(page.getByTestId('pull-coin')).toBeVisible();
  await expect(layer(page)).toHaveCount(0);
  await expect(readout).toContainText('$123,456');
  expect(await said()).toEqual(['Refreshing…', 'Up to date']);

  await page.evaluate(() => window.__bbFake?.server.failing.set('/api/price', 503));
  await refresh.click();
  await expect(page.getByTestId('pull-coin')).toBeVisible();
  await expect(layer(page)).toHaveCount(0);
  await expect(readout).toContainText('$123,456');
  expect(await said()).toEqual(['Refreshing…', 'Up to date', 'Refreshing…', 'Couldn’t get the price']);
});

test('signed in, the refresh button in the sidebar brings the coin down for the price alone', async ({ page }) => {
  await openDemo(page);
  const said = await listen(page);
  await page.getByRole('region', { name: 'Bitcoin price' }).getByRole('button', { name: 'Refresh the price' }).click();
  await expect(page.getByTestId('pull-coin')).toBeVisible();
  await expect(layer(page)).toHaveCount(0);
  expect((await said())[0]).toBe('Refreshing…');
});
