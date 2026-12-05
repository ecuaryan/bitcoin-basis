import { expect, test } from '@playwright/test';
import { setUp } from './fake.ts';
import { expectNoViolations, go, openDemo } from './helpers.ts';

test('Retirement: log a purchase, see its gain, edit and remove it; Holdings shows all Bitcoin', async ({ page }) => {
  await openDemo(page);
  await go(page, '/wallet/wallet-retirement');
  const purchases = page.getByRole('region', { name: 'Purchases' });
  await expect(purchases.getByRole('listitem')).toHaveCount(3);
  await expect(purchases).toContainText('paid $4,120.00, now $9,481.24up $5,361.24130%');

  // No "Log a purchase" in the list's header: the + button starts on Bought with this wallet picked.
  await expect(purchases.getByRole('button', { name: 'Log a purchase' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Log', exact: true }).first().click();
  const log = page.getByRole('dialog', { name: 'Log' });
  await expect(log.getByRole('tab', { name: 'Bought' })).toHaveAttribute('aria-selected', 'true');
  await expect(log.getByLabel('Wallet', { exact: true })).toHaveValue('wallet-retirement');
  await log.getByLabel('Amount', { exact: true }).fill('0.01');
  await log.getByLabel('Total paid, including fees').fill('500');
  await expectNoViolations(page);
  await log.getByRole('button', { name: 'Save purchase' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(purchases.getByRole('listitem')).toHaveCount(4);
  const row = purchases.getByRole('button').filter({ hasText: 'Bought today' });
  await expect(row).toContainText('paid $500.00, now $948.12up $448.1290%');

  // Edit through the usual entry sheet, with a reason.
  await row.click();
  const entry = page.getByRole('dialog', { name: 'Bought (retirement)' });
  await expect(entry).toContainText('No, retirement');
  await expect(entry).toContainText(/Cost per BTC\s*\$50,000\.00/);
  await expect(entry).toContainText('$948.12');
  await expectNoViolations(page);
  await entry.getByRole('button', { name: 'Edit purchase' }).click();
  const edit = page.getByRole('dialog').last();
  await edit.getByLabel('Total paid, including fees').fill('600');
  await edit.getByRole('button', { name: 'Review change' }).click();
  await expect(edit.getByText('No tax', { exact: true })).toBeVisible();
  await edit.getByLabel('Why are you changing it?').fill('Fee was higher');
  await edit.getByRole('button', { name: 'Save purchase' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(row).toContainText('paid $600.00, now $948.12up $348.1258%');

  // Remove it again.
  await row.click();
  await page.getByRole('dialog', { name: 'Bought (retirement)' }).getByRole('button', { name: 'Remove this purchase' }).click();
  const remove = page.getByRole('dialog', { name: 'Remove this purchase?' });
  await remove.getByLabel('Why are you removing it?').fill('Test entry');
  await remove.getByRole('button', { name: 'Remove purchase' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(purchases.getByRole('listitem')).toHaveCount(3);

  // Holdings: the hero is all your Bitcoin, split into taxable and retirement right under it.
  await go(page, '/');
  await expect(page.getByRole('region', { name: 'What all your Bitcoin is worth' })).toContainText('$199,106');
  const split = page.getByRole('region', { name: 'Taxable and retirement' });
  await expect(split.getByRole('region', { name: 'Your taxable figures' })).toContainText('1.8500 BTC · counts for tax');
  const retirement = split.getByRole('region', { name: 'Retirement accounts' });
  await expect(retirement).toContainText('0.2500 BTC · kept apart from tax');
  await expect(retirement).toContainText('$23,703');
  // One account: its figures are the ones above (gain $11,383), and the row is just the way in.
  await expect(retirement).toContainText('$11,383');
  await expect(retirement.getByRole('link', { name: /^Retirement account/ })).toHaveAttribute('href', /\/wallet\//);
  await expect(page.getByRole('region', { name: 'All your Bitcoin', exact: true })).toHaveCount(0);
  await expectNoViolations(page);
});

test('Retirement: a spreadsheet row for a retirement wallet becomes a retirement purchase', async ({ page }) => {
  await setUp(page);
  await page.getByRole('button', { name: 'Add a wallet' }).click();
  const add = page.getByRole('dialog', { name: 'Add a wallet' });
  await add.getByLabel('Name').fill('My IRA');
  await add.getByRole('radio', { name: 'Retirement' }).click();
  await add.getByRole('button', { name: 'Add wallet' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.getByRole('link', { name: 'Records', exact: true }).click();
  await page.getByRole('link', { name: /^Import and/ }).click();
  const csv = ['wallet,acquired_utc,btc,sats,cost_usd,cost_per_btc,tier,origin', 'Strike,2023-01-20 14:02:11,0.01,1000000,230.00,,Documented,Email receipt', 'my ira,2023-02-01 10:00:00,0.02,2000000,400.00,,,Statement'].join('\n');
  await page.getByLabel('Choose your spreadsheet').setInputFiles({ name: 'mixed.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  const status = page.getByRole('status').filter({ hasText: 'mixed.csv' });
  await expect(status).toContainText('1 retirement purchase will be added');
  await expect(status).toContainText('Kept apart from tax math.');
  await expectNoViolations(page);
  await status.getByRole('button', { name: 'Create wallet and add 1 lot and 1 retirement purchase' }).click();
  await expect(page.getByText('Added 1 lot, 1 retirement purchase and 1 wallet.')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Taxable and retirement' })).toContainText('Retirement');
});

test('Retirement: a new wallet in the spreadsheet written as retirement purchases is asked about, then made as Retirement', async ({ page }) => {
  await setUp(page);
  await page.getByRole('link', { name: 'Records', exact: true }).click();
  await page.getByRole('link', { name: /^Import and/ }).click();
  const csv = ['wallet,acquired_utc,btc,sats,cost_usd,cost_per_btc,tier,origin', 'Coinbase,2023-01-20 14:02:11,0.01,1000000,230.00,,Documented,Email receipt', 'Swan IRA,2023-02-01 10:00:00,0.02,2000000,400.00,,,Statement'].join('\n');
  await page.getByLabel('Choose your spreadsheet').setInputFiles({ name: 'history.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  const status = page.getByRole('status').filter({ hasText: 'history.csv' });
  await expect(status).toContainText('Is it a retirement account?');
  await expect(status.getByRole('button', { name: /^Create/ })).toHaveCount(0);
  await status.getByRole('radiogroup', { name: 'What kind of wallet is Swan IRA' }).getByRole('radio', { name: /Retirement/ }).click();
  await expect(status).toContainText('1 retirement purchase will be added');
  await status.getByRole('button', { name: /^Create wallets and add/ }).click();
  await expect(page.getByText(/Added 1 lot, 1 retirement purchase and 2 wallets/)).toBeVisible();
  await expect(page.getByRole('region', { name: 'Taxable and retirement' })).toContainText('Retirement');
});

test('Retirement: picking a retirement wallet under Bought opens its purchase form, keeping what was entered, and back', async ({ page }) => {
  await openDemo(page);
  await page.getByRole('button', { name: 'Log', exact: true }).first().click();
  const log = page.getByRole('dialog', { name: 'Log' });
  await log.getByRole('tab', { name: 'Bought' }).click();
  await log.getByLabel('Amount', { exact: true }).fill('0.01');
  await log.getByLabel('Total paid, including fees').fill('500');
  await log.getByLabel('Wallet', { exact: true }).selectOption({ label: 'Retirement account (retirement)' });

  await expect(log.getByRole('tab', { name: 'Bought' })).toHaveAttribute('aria-selected', 'true');
  await expect(log).toContainText('Kept apart from tax math.');
  await expect(log.getByLabel('Amount', { exact: true })).toHaveValue('0.0100 0000');
  await expect(log.getByLabel('Total paid, including fees')).toHaveValue('500.00');
  await expectNoViolations(page);

  await log.getByLabel('Wallet', { exact: true }).selectOption({ label: 'Strike' });
  await expect(log).not.toContainText('Kept apart from tax math.');
  await expect(log.getByLabel('Wallet', { exact: true })).toHaveValue('wallet-strike');
  await expect(log.getByLabel('Amount', { exact: true })).toHaveValue('0.0100 0000');

  await log.getByLabel('Wallet', { exact: true }).selectOption({ label: 'Retirement account (retirement)' });
  await log.getByRole('button', { name: 'Save purchase' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await go(page, '/wallet/wallet-retirement');
  await expect(page.getByRole('region', { name: 'Purchases' }).getByRole('listitem')).toHaveCount(4);
});
