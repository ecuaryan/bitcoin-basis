import { expect, test } from '@playwright/test';
import { setUp } from './fake.ts';
import { go } from './helpers.ts';

test('a range the server cannot answer says so, keeps the price, and the other ranges still work', async ({ page }) => {
  await setUp(page);
  await page.getByRole('button', { name: 'Add a wallet' }).first().click();
  const sheet = page.getByRole('dialog', { name: 'Add a wallet' });
  await sheet.getByLabel('Name', { exact: true }).fill('Kraken');
  await sheet.getByRole('button', { name: 'Add wallet' }).click();
  await page.evaluate(() => window.__bbFake?.server.failing.set('/api/price/chart', 502));
  await page.getByRole('button', { name: 'Log', exact: true }).first().click();
  const log = page.getByRole('dialog', { name: 'Log' });
  await log.getByLabel('Amount', { exact: true }).fill('0.01');
  await log.getByLabel('Total paid, including fees').fill('500');
  await log.getByRole('button', { name: 'Save purchase' }).click();
  const card = page.getByRole('region', { name: 'Price chart' });
  await expect(card).toContainText('The price chart isn’t available right now');
  await expect(card).toContainText(/Bitcoin price\s*\$[\d,]+/);
  await page.evaluate(() => window.__bbFake?.server.failing.delete('/api/price/chart'));
  await card.getByRole('radio', { name: '1Y', exact: true }).click();
  await expect(card.getByTestId('range-high')).toBeVisible();
  // Back on the one that failed, it is asked for again.
  await go(page, '/records');
  await expect(card).toHaveCount(0);
  await go(page, '/');
  await card.getByRole('radio', { name: '1D', exact: true }).click();
  await expect(card.getByTestId('range-high')).toBeVisible();
});
