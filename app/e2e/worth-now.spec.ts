import { expect, test } from '@playwright/test';
import { expectNoViolations, go, openDemo } from './helpers.ts';

const NOW_LINE = /Paid \$[\d,]+\.\d\d, now \$[\d,]+\.\d\d(up|down) \$[\d,]+\.\d\d·, \d+%/;

// A lot row in the wallet's table, as a screen reader hears it: what it cost, what it is worth now, the gain and its percent.
const LOT_ROW = /BTC , cost per BTC \$[\d,]+ , paid \$[\d,]+\.\d\d , now \$[\d,]+\.\d\d (up|down) \$[\d,]+\.\d\d \d+%/;

test('Wallet: each lot shows what it is worth now, up or down, with the percent', async ({ page }) => {
  await openDemo(page);
  await go(page, '/wallet/wallet-strike');
  const coins = page.getByRole('region', { name: 'Lots in this wallet' });
  await expect(coins.getByRole('button', { name: LOT_ROW }).first()).toBeVisible();
  // The percent is on screen on phones too, not only in the spoken name.
  await expect(coins.getByText(/^\d+%$/).first()).toBeVisible();
  await expectNoViolations(page);
});

test('Frozen wallet: its lots show no worth or gain, and its purchase says the coins are frozen, not gone', async ({ page }) => {
  await openDemo(page);
  // The demo has no frozen wallet, so freeze Strike first.
  await go(page, '/wallet/wallet-strike');
  await page.getByRole('button', { name: 'Wallet options' }).click();
  await page.getByRole('button', { name: /Platform frozen or failed/ }).click();
  await page.getByRole('button', { name: 'Review', exact: true }).click();
  await page.getByRole('button', { name: 'Mark frozen' }).click();
  await expect(page.getByText(/FROZEN SINCE/)).toBeVisible();
  const coins = page.getByRole('region', { name: 'Lots in this wallet' });
  await expect(coins).toContainText('Frozen · not counted in what your Bitcoin is worth');
  await expect(coins.getByRole('button', { name: LOT_ROW })).toHaveCount(0);
  await page.getByRole('region', { name: 'Entries' }).getByRole('button', { name: /Bought/ }).first().click();
  const block = page.getByRole('dialog').getByRole('region', { name: 'What these coins are worth now' });
  await expect(block).toContainText('0.0324 8000 BTC of it is in a frozen wallet');
  await expect(block).not.toContainText('None of these coins are left');
  await expectNoViolations(page);
});

test('Entry: what these coins are worth now, and what already left', async ({ page }) => {
  await openDemo(page);
  await go(page, '/records?v=entries');
  await page.getByLabel('Kind').selectOption('bought');
  await page.getByRole('button', { name: /Bought/ }).first().click();
  const dialog = page.getByRole('dialog');
  const block = dialog.getByRole('region', { name: 'What these coins are worth now' });
  await expect(block).toBeVisible();
  // All of it still held: what was paid is in the details above, so only what it is worth now.
  await expect(block.getByRole('term')).toHaveText(['Worth now', 'Change']);
  await expect(block).toContainText(/(up|down) \$/);
  await expectNoViolations(page);
});

test('Holdings: a year of coins shows a total and per-coin up or down', async ({ page }) => {
  await openDemo(page);
  await page.getByRole('button', { name: /2025/ }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('2025 total')).toContainText(/(up|down) \$/);
  await expect(dialog.getByRole('button').filter({ hasText: NOW_LINE }).first()).toBeVisible();
  await expectNoViolations(page);
});

test('Wallet page: paid, worth now and change match its row on Holdings to the dollar', async ({ page }) => {
  await openDemo(page);
  // Cold storage is worth $135,581.74: its Holdings row rounds it up to $135,582 so the wallets add up to the total.
  const row = page.getByRole('list', { name: 'Wallets, biggest first' }).getByRole('link', { name: /Cold storage/ });
  await expect(row).toContainText('$46,850');
  await expect(row).toContainText('$135,582');
  await expect(row).toContainText('$88,732');
  await go(page, '/wallet/wallet-cold');
  await expect(page.getByRole('region', { name: 'Balance' }).getByRole('definition')).toHaveText(['$46,850', '$135,582', 'up $88,732, 189%']);
});

test('Entry: coins given away still say what they are worth now, on the gift and on the entry they came in with', async ({ page }) => {
  await openDemo(page);
  await go(page, '/records?v=entries');
  await page.getByLabel('Kind').selectOption('gave');
  await page.getByRole('button', { name: /Gave|Gift/ }).first().click();
  const block = page.getByRole('dialog').getByRole('region', { name: 'What these coins are worth now' });
  // 0.005 BTC at the demo price, $94,812.40.
  await expect(block).toContainText('Worth now$474.06');
  await expect(block).toContainText(/Since the gift(up|down) \$[\d,.]+/);
  await expect(block).toContainText('No longer yours, so not counted in your totals.');
  await expectNoViolations(page);
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  // The entry the coins came in with: half were given to Sam, some spent, the rest still held.
  await page.getByLabel('Kind').selectOption('received');
  await page.getByRole('button', { name: /Received: gift/ }).click();
  await expect(block).toContainText('0.0035 0000 BTC still held');
  await expect(block).toContainText('0.0050 0000 BTC of it given away on Feb 14, 2026, worth $474.06 now');
  await expectNoViolations(page);
});
