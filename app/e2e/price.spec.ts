import { expect, test, type Page } from '@playwright/test';
import { DEMO_PRICE_CENTS } from '../src/demo/demo-data.ts';
import { formatMoney } from '../src/lib/format.ts';
import { setUp } from './fake.ts';
import { expectNoViolations, go } from './helpers.ts';

/** The test build's own price endpoints answer the demo's fixed price (see test-support/fake-boot.ts), shown in whole dollars. */
const PRICE_WHOLE = formatMoney(DEMO_PRICE_CENTS, { precision: 'dollars' });
// Today's price lives in the header on every screen: a card in the desktop sidebar, a chip (also the refresh) on a phone.
const priceOf = (page: Page) => page.getByRole('region', { name: 'Bitcoin price' }).or(page.getByRole('button', { name: /^Bitcoin price/ }));
// On a desktop's Holdings the price chart has one of its own too.
const refreshOf = (page: Page) => page.getByRole('button', { name: /Refresh the price/ }).first();
const AS_OF = /as of ([A-Z][a-z]{2} \d{1,2}, )?\d{1,2}:\d\d [AP]M/;

async function addWallet(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: 'Add a wallet' }).first().click();
  const sheet = page.getByRole('dialog', { name: 'Add a wallet' });
  await sheet.getByLabel('Name', { exact: true }).fill(name);
  await sheet.getByRole('button', { name: 'Add wallet' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

async function logPurchase(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Log', exact: true }).first().click();
  const log = page.getByRole('dialog', { name: 'Log' });
  await log.getByLabel('Amount', { exact: true }).fill('0.01');
  await log.getByLabel('Total paid, including fees').fill('500');
  await log.getByRole('button', { name: 'Save purchase' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

/** Make the price endpoints fail (503) or work again. */
async function priceDown(page: Page, down: boolean): Promise<void> {
  await page.evaluate((d) => {
    const failing = window.__bbFake?.server.failing;
    for (const path of ['/api/price', '/api/price/history']) {
      if (d) failing?.set(path, 503);
      else failing?.delete(path);
    }
  }, down);
}

test('the test build serves a fixed price, so Holdings and Sell show real figures', async ({ page }) => {
  await setUp(page);
  await addWallet(page, 'Kraken');
  await logPurchase(page);
  await expect(priceOf(page)).toContainText(PRICE_WHOLE);
  await go(page, '/what-if');
  await expect(priceOf(page)).toContainText(PRICE_WHOLE);
  await expect(page.getByRole('region', { name: 'Amount to sell' })).toContainText(`at ${PRICE_WHOLE}`);
});

test('a flaky price: a failed refresh keeps the price; a kept price says when it is from', async ({ page }) => {
  await setUp(page);
  await addWallet(page, 'Kraken');
  await logPurchase(page);
  const hero = priceOf(page);
  await expect(hero).toContainText(PRICE_WHOLE);
  await expect(hero).not.toContainText('as of');
  const refresh = refreshOf(page);
  await expect(refresh).toBeVisible();
  const box = await refresh.boundingBox();
  expect(box?.width).toBeGreaterThanOrEqual(44);
  expect(box?.height).toBeGreaterThanOrEqual(44);

  // The server fails: the price stays, with no warning.
  await priceDown(page, true);
  await refresh.click();
  await expect(hero).toContainText(PRICE_WHOLE);
  await expect(page.getByText('Can’t load today’s Bitcoin price.')).toHaveCount(0);
  await expectNoViolations(page);

  // The server answers the last good price it kept (mempool down): the time says it is not current.
  // (Kept just now: a kept price older than the one on screen would not replace it.)
  await priceDown(page, false);
  await page.evaluate(() => {
    const server = window.__bbFake?.server;
    if (server) server.priceKeptAt = Date.now();
  });
  await refresh.click();
  await expect(hero).toContainText(AS_OF);
  await expectNoViolations(page);
  // The wallet page's worth uses the same price, so it says so too.
  await page.getByRole('link', { name: /^Kraken/ }).click();
  await expect(page.getByRole('region', { name: 'Balance' })).toContainText(/Price as of ([A-Z][a-z]{2} \d{1,2}, \d{4}, )?\d{1,2}:\d\d [AP]M/);
  await page.goBack();

  // A current price again: the time goes away.
  await page.evaluate(() => {
    const server = window.__bbFake?.server;
    if (server) server.priceKeptAt = null;
  });
  await refresh.click();
  await expect(hero).not.toContainText('as of');
});

test('no price: a plain message with Retry, or a price you enter, labeled as yours everywhere it is used', async ({ page }) => {
  await setUp(page);
  await priceDown(page, true);
  await addWallet(page, 'Kraken');
  await logPurchase(page);

  // Holdings: the one message, Retry, and "Use a price I enter".
  await expect(page.getByText('Can’t load today’s Bitcoin price.').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry' }).first()).toBeVisible();
  await expectNoViolations(page);

  // Sell explains it needs a price, and offers the same.
  await go(page, '/what-if');
  const price = page.getByRole('region', { name: 'Price', exact: true });
  await expect(price).toContainText('Can’t load today’s Bitcoin price.');
  await expect(price).toContainText('Selling needs a price');
  await expectNoViolations(page);
  await price.getByRole('button', { name: 'Use a price I enter' }).click();
  const sheet = page.getByRole('dialog', { name: 'Use a price I enter' });
  await sheet.getByLabel('Price of 1 BTC').fill('90000');
  await expectNoViolations(page);
  await sheet.getByRole('button', { name: 'Use this price' }).click();
  await expect(page.getByRole('region', { name: 'Amount to sell' })).toContainText('at your price $90,000');
  const banner = page.getByRole('region', { name: 'Your price' });
  await expect(banner).toContainText('Using your price $90,000.00 per BTC. Not saved.');
  await go(page, '/');
  await expect(page.getByText('Using your price $90,000.00').first()).toBeVisible();
  await expect(priceOf(page)).toContainText('$90,000');
  await expect(priceOf(page)).toContainText('Your price');
  await expect(page.getByRole('region', { name: 'Your price' })).toBeVisible();

  // Stop goes back to asking; Retry picks the live price up once it answers again.
  await page.getByRole('region', { name: 'Your price' }).getByRole('button', { name: 'Stop' }).click();
  await expect(page.getByRole('region', { name: 'Your price' })).toHaveCount(0);
  await expect(page.getByText('Can’t load today’s Bitcoin price.').first()).toBeVisible();
  await priceDown(page, false);
  await page.getByRole('button', { name: 'Retry' }).first().click();
  await expect(priceOf(page)).toContainText(PRICE_WHOLE);
});

test('a price you enter is used for a purchase in dollars only if you save it, and the note says it was yours', async ({ page }) => {
  await setUp(page);
  await priceDown(page, true);
  await addWallet(page, 'Kraken');
  await logPurchase(page);
  await page.getByRole('button', { name: 'Use a price I enter' }).first().click();
  await page.getByRole('dialog', { name: 'Use a price I enter' }).getByLabel('Price of 1 BTC').fill('100000');
  await page.getByRole('button', { name: 'Use this price' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.getByRole('button', { name: 'Log', exact: true }).first().click();
  const log = page.getByRole('dialog', { name: 'Log' });
  await log.getByRole('button', { name: 'USD' }).click();
  await log.getByLabel('Amount', { exact: true }).fill('100');
  await expect(log).toContainText('That buys 0.0010 0000 BTC');
  await log.getByRole('button', { name: 'Save purchase' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await go(page, '/records');
  await page.getByRole('region', { name: 'Recent entries' }).getByRole('button').filter({ hasText: /0\.0010/ }).first().click();
  await expect(page.getByRole('dialog')).toContainText('Price source: your price at $100,000.00 per BTC');
});

test('the chart loads its daily history in one request; a server without it falls back to a few lookups', async ({ page }) => {
  await setUp(page);
  await addWallet(page, 'Kraken');
  await logPurchase(page);
  const card = page.getByRole('region', { name: 'Average cost versus price' }).first();
  await expect(card.getByTestId('chart-high-label')).toHaveText(/^High \$[\d,]+ · [A-Z][a-z]{2} \d{1,2}, 20\d{2}$/);
  expect(Number(await card.getByRole('slider').getAttribute('aria-valuemax'))).toBeGreaterThan(1000);

  // An older server: no series route. Next time the chart is built from separate lookups, without a "High" mark.
  await page.evaluate(() => {
    window.localStorage.removeItem('bb.price-series.v1');
    window.__bbFake?.server.failing.set('/api/price/series', 404);
  });
  await go(page, '/records');
  await expect(card).toHaveCount(0);
  await go(page, '/');
  const slider = card.getByRole('slider');
  await expect(slider).toBeVisible({ timeout: 15_000 });
  await expect.poll(async () => Number(await slider.getAttribute('aria-valuemax'))).toBeGreaterThan(5);
  expect(Number(await slider.getAttribute('aria-valuemax'))).toBeLessThan(20);
  await expect(card.getByTestId('chart-high-label')).toHaveCount(0);
});

test('no price: What if plans at a price typed in its own box, and asks again once the box is empty', async ({ page }) => {
  await setUp(page);
  await priceDown(page, true);
  await addWallet(page, 'Kraken');
  await logPurchase(page);

  await go(page, '/what-if');
  const box = page.getByRole('textbox', { name: 'Bitcoin price', exact: true });
  await expect(box).toHaveValue('');
  await expect(page.getByRole('region', { name: 'Price', exact: true })).toContainText('Can’t load today’s Bitcoin price.');

  await box.fill('80000');
  await box.blur();
  await expect(page.getByRole('region', { name: 'Amount to sell' })).toContainText('at your price $80,000');
  await expect(page.getByText('Your price for these plans. Not saved.')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Price', exact: true })).toHaveCount(0);
  // Only What if uses it: the rest of the app still has no price.
  await expect(page.getByRole('region', { name: 'Your price' })).toHaveCount(0);
  await expectNoViolations(page);

  await box.fill('');
  await box.blur();
  await expect(page.getByRole('region', { name: 'Price', exact: true })).toContainText('Can’t load today’s Bitcoin price.');
});
