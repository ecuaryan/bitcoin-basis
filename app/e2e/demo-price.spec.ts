import { expect, test, type Page } from '@playwright/test';
import { expectNoViolations, openDemo } from './helpers.ts';

/** The demo at the real price: this server has no price service, so the test answers for it (made-up figures all the same). */
const HOUR = 3600;
async function priceServer(page: Page, usd: () => number): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  await page.route('**/api/price**', (route) => {
    const url = new URL(route.request().url());
    const body =
      url.pathname === '/api/price'
        ? { usdCents: usd() * 100, asOf: Date.now(), source: 'coinbase' }
        : url.pathname === '/api/price/history'
          ? { ts: Number(url.searchParams.get('ts')), usdCents: 4_000_000, source: 'kraken' }
          : url.pathname === '/api/price/chart'
            ? { step: HOUR, points: [[now - 24 * HOUR, 4_000_000], [now - 12 * HOUR, 4_400_000], [now, usd() * 100]], high: [now - 6 * HOUR, 5_100_000], low: [now - 18 * HOUR, 3_900_000] }
            : { points: Array.from({ length: 1095 }, (_, i) => [now - (now % (24 * HOUR)) - (1094 - i) * 24 * HOUR, 4_200_000, 4_300_000]) };
    return route.fulfill({ json: body });
  });
}

test('the demo is valued at the real price, everywhere the same one', async ({ page }) => {
  let usd = 50_000;
  await priceServer(page, () => usd);
  await openDemo(page);
  // 2.1 BTC, worked out from the live price, with the header and the chart on the same one.
  const hero = page.getByRole('region', { name: 'What all your Bitcoin is worth' });
  await expect(hero.getByText('$105,000')).toBeVisible();
  const header = page.getByRole('region', { name: 'Bitcoin price' }).or(page.getByRole('button', { name: /^Bitcoin price/ }));
  await expect(header).toContainText('$50,000');
  const card = page.getByRole('region', { name: 'Price chart' });
  await expect(card.getByTestId('price-readout')).toContainText('$50,000');
  await expect(card.getByTestId('range-high')).toHaveText('$51,000');
  await expect(card.getByTestId('range-low')).toHaveText('$39,000');
  await expect(page.getByRole('region', { name: 'Average cost versus price' }).first().getByTestId('chart-high-label')).toContainText('$50,000');
  await expect(page.getByRole('region', { name: 'Demo mode' }).first()).toContainText('made-up records at the real Bitcoin price');
  await hero.getByRole('radio', { name: '1M', exact: true }).click();
  await expect(hero).toContainText('up $21,000, 25%');
  await expectNoViolations(page);

  // It stays live.
  usd = 60_000;
  await page.getByRole('button', { name: /Refresh the price/ }).first().click();
  await expect(hero.getByText('$126,000')).toBeVisible();
  // Nothing of it is kept for your own book.
  expect(await page.evaluate(() => window.localStorage.getItem('bb.last-price'))).toBeNull();
});

test('with no price to be had, every figure is the demo\'s own', async ({ page }) => {
  await page.route('**/api/price**', (route) => route.fulfill({ status: 502, json: { error: 'bad_gateway' } }));
  await openDemo(page);
  await expect(page.getByRole('region', { name: 'What all your Bitcoin is worth' }).getByText('$199,106')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Price chart' }).getByTestId('price-readout')).toContainText('$94,812');
  await expect(page.getByRole('region', { name: 'Demo mode' }).first()).toContainText('made-up data');
});

test('a sale logged in the demo takes the real price of the day it is dated, not today\'s', async ({ page }) => {
  await priceServer(page, () => 50_000);
  await openDemo(page);
  await page.getByRole('button', { name: 'Log', exact: true }).first().click();
  const d = page.getByRole('dialog', { name: 'Log' });
  await d.getByRole('tab', { name: 'Sold' }).click();
  await d.getByLabel('Amount', { exact: true }).fill('0.01');
  // The demo's book ends on Nov 20, 2026; the server says 40,000 for any past hour.
  await expect(d).toContainText('From Kraken at $40,000.00 per BTC, before any fee');
});
