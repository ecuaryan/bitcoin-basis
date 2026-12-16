import { expect, test, type Page } from '@playwright/test';
import { setUp } from './fake.ts';
import { openDemo } from './helpers.ts';

/** With a mouse: the refresh button brings the coin down, and scrolling is only ever scrolling. */
test.skip(({ isMobile }) => isMobile, 'desktop only');

const layer = (page: Page) => page.getByTestId('pull-to-sync');
const scrollY = (page: Page) => page.evaluate(() => window.scrollY);

test('scrolling up at the top does nothing, and scrolling down right after it moves the page at once', async ({ page }) => {
  // Nothing may hold up the wheel: in Safari a blocking listener stops the page from scrolling at all.
  await page.addInitScript(() => {
    const w = window as unknown as { __blocking: string[] };
    w.__blocking = [];
    const add = EventTarget.prototype.addEventListener;
    EventTarget.prototype.addEventListener = function (type, fn, options) {
      if (type === 'wheel' && typeof options === 'object' && options?.passive === false) w.__blocking.push(String(this));
      return add.call(this, type, fn, options);
    };
  });
  await openDemo(page);
  const said = await listen(page);
  await page.mouse.move(800, 500);
  for (let i = 0; i < 15; i++) await page.mouse.wheel(0, -100);
  await page.mouse.wheel(0, 100);
  await expect.poll(() => scrollY(page)).toBe(100);
  expect(await said()).toEqual([]);
  expect(await page.evaluate(() => (window as unknown as { __blocking: string[] }).__blocking)).toEqual([]);
  // A Mac stretches the whole app away from the top of its window otherwise.
  expect(await page.evaluate(() => [document.documentElement, document.body].map((e) => getComputedStyle(e).overscrollBehaviorY))).toEqual(['none', 'none']);
});

test('the page scrolls while the coin is out', async ({ page }) => {
  await openDemo(page);
  await page.getByRole('region', { name: 'Bitcoin price' }).getByRole('button', { name: 'Refresh the price' }).click();
  await expect(page.getByTestId('pull-coin')).toBeVisible();
  await page.mouse.move(800, 500);
  await page.mouse.wheel(0, 200);
  await expect.poll(() => scrollY(page)).toBe(200);
  await expect(layer(page)).toHaveCount(0);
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

test('signed in, the refresh buttons in the sidebar and on the chart both bring the coin down for the price', async ({ page }) => {
  await setUp(page);
  await page.getByRole('button', { name: 'Add a wallet' }).first().click();
  const sheet = page.getByRole('dialog', { name: 'Add a wallet' });
  await sheet.getByLabel('Name', { exact: true }).fill('Strike');
  await sheet.getByRole('button', { name: 'Add wallet' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // Holdings has its chart once there is a purchase.
  await expect(page.getByRole('region', { name: 'Price chart' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Log', exact: true }).first().click();
  const log = page.getByRole('dialog', { name: 'Log' });
  await log.getByLabel('Amount', { exact: true }).fill('0.01');
  await log.getByLabel('Total paid, including fees').fill('500');
  await log.getByRole('button', { name: 'Save purchase' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const sidebar = page.getByRole('region', { name: 'Bitcoin price' });
  const chart = page.getByRole('region', { name: 'Price chart' });
  for (const [card, cents, text] of [[sidebar, 12_345_600, '$123,456'], [chart, 12_445_600, '$124,456']] as const) {
    await page.evaluate((c) => {
      const f = window.__bbFake;
      if (f) f.server.priceCents = c;
    }, cents);
    await card.getByRole('button', { name: 'Refresh the price' }).click();
    await expect(page.getByTestId('pull-coin')).toBeVisible();
    await expect(layer(page)).toHaveCount(0);
    // Wherever it was clicked, the two prices on screen agree.
    await expect(sidebar).toContainText(text);
    await expect(chart.getByTestId('price-readout')).toContainText(text);
  }
});
