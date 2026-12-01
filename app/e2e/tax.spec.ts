import { replay } from '@bitcoin-basis/engine';
import { expect, test } from '@playwright/test';
import { buildDemoBook, DEMO_TODAY } from '../src/demo/demo-data.ts';
import { formatMoney } from '../src/lib/format.ts';
import { yearTaxView } from '../src/screens/tax/tax-logic.ts';
import { expectNoViolations, go, openDemo } from './helpers.ts';

/** A gain or loss as Tax season reads it out: ▲/▼ shown, "gain"/"loss" read; $0.00 plain. */
const signedWords = (c: number): string => (c === 0 ? formatMoney(0) : `${c > 0 ? 'gain' : 'loss'} ${formatMoney(Math.abs(c))}`);

test('Tax season: year view and 8949 download', async ({ page }) => {
  await openDemo(page);
  await go(page, '/tax');
  await expect(page.getByRole('region', { name: 'Digital asset question' })).toContainText('Answer: Yes');
  await expect(page.getByRole('region', { name: 'Tax forms from exchanges' })).toContainText('Exchanges send a 1099-DA listing your sales');
  await expectNoViolations(page);
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Form 8949' }).click()]);
  expect(download.suggestedFilename()).toBe('form-8949-2026.csv');
  await page.getByLabel('Tax year').selectOption('2025');
  await expect(page.getByRole('region', { name: 'Digital asset question' })).toContainText('Answer: Yes');
});

test('Tax season: close a year and unlock it with a reason', async ({ page }) => {
  await openDemo(page);
  await go(page, '/tax');
  // The current year can only be closed after it ends.
  await expect(page.getByText('You can close 2026 after you file.')).toBeVisible();
  await go(page, '/tax?year=2025');
  await page.getByRole('button', { name: /Close 2025 once/ }).click();
  await page.getByRole('dialog', { name: 'Close 2025?' }).getByRole('button', { name: 'Close 2025' }).click();
  await expect(page.getByText('2025 is closed', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: /Unlock 2025/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Unlock 2025?' });
  const unlock = dialog.getByRole('button', { name: 'Unlock 2025' });
  await expect(unlock).toBeDisabled();
  await expectNoViolations(page);
  await dialog.getByLabel('Why are you unlocking it?').fill('Late 1099-DA');
  await unlock.click();
  await expect(page.getByRole('button', { name: /Close 2025 once/ })).toBeVisible();
  await go(page, '/records?v=closed');
  await expect(page.getByRole('region', { name: 'Closing history' })).toContainText('Late 1099-DA');
});

test('Tax summary page prints for a CPA', async ({ page }) => {
  await openDemo(page);
  await go(page, '/tax/summary/2026');
  await expect(page.getByRole('heading', { name: 'Bitcoin tax year summary: 2026' })).toBeVisible();
  await expectNoViolations(page);
});

test('For my CPA opens in the same tab, so the demo stays the demo, and Back returns to Tax season', async ({ page, context }) => {
  await openDemo(page);
  await go(page, '/tax?year=2026');
  let opened = false;
  context.on('page', () => (opened = true));
  await page.getByRole('link', { name: 'For my CPA' }).click();
  await expect(page.getByRole('heading', { name: 'Bitcoin tax year summary: 2026' })).toBeVisible();
  expect(opened).toBe(false);
  await page.getByRole('link', { name: 'Back to Tax season' }).click();
  await expect(page.getByRole('region', { name: 'Demo mode' })).toBeVisible();
});

test('Tax season: the year’s result shows exactly the engine’s netting, in words', async ({ page }) => {
  const state = replay(buildDemoBook().entries);
  const v = yearTaxView(state, state.settings, 2026, DEMO_TODAY);
  const carried = v.carriedIn.st + v.carriedIn.lt;
  // The net after past losses is this year's result less the losses carried in.
  expect(v.stCents + v.ltCents - carried).toBe(v.netting.net);
  await openDemo(page);
  await go(page, '/tax');
  const result = page.getByRole('region', { name: 'Your 2026 result' });
  // The answer leads; each figure is shown once, in the tiles.
  await expect(result).toContainText('No tax on Bitcoin gains for 2026');
  await expect(result).toContainText('Your losses lower your other income, and the rest carries into 2027.');
  await expect(result).toContainText(`Used against other income${formatMoney(v.netting.lossDeduction)}`);
  await expect(result).toContainText(`Losses left for 2027${formatMoney(v.carryOut.st + v.carryOut.lt)}`);
  await expect(result.getByRole('list', { name: 'What happened in 2026' })).toContainText('1 purchase paid in Bitcoin');
  await result.getByRole('button', { name: 'How it nets out, for Schedule D' }).click();
  const netted = result.getByRole('region', { name: 'After losses from past years' });
  await expect(netted).toContainText(`Short-term after past losses${signedWords(v.netting.st)}`);
  await expect(netted).toContainText(`Long-term after past losses${signedWords(v.netting.lt)}`);
  // The net after past losses, which the math above adds up to, is here with its parts.
  await expect(netted).toContainText(`Losses from past years${formatMoney(carried)}`);
  await expect(netted).toContainText(`Net after past losses${signedWords(v.netting.net)}`);
  await expectNoViolations(page);
  await page.getByRole('button', { name: 'Hide amounts' }).first().click();
  expect(await result.innerText()).not.toMatch(/\$\d/);
});

test('Tax season: an income row opens its entry, so a gift logged as income can be changed', async ({ page }) => {
  await openDemo(page);
  await go(page, '/tax?year=2026');
  const income = page.getByRole('region', { name: 'Income received' });
  await income.getByRole('button', { name: /Promo sats/ }).click();
  const sheet = page.getByRole('dialog', { name: /Received: income/ });
  await expect(sheet).toContainText('$45.87');
  await sheet.getByRole('button', { name: 'Edit income' }).click();
  await expect(page.getByRole('dialog').last()).toContainText('Gift');
  await expectNoViolations(page);
});
