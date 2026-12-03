import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { expectNoViolations, go, openDemo } from './helpers.ts';

/*
 * The change over a period under the Holdings hero, on the demo book (made-up figures): worth now (the hero's
 * $199,106) − worth at the start, buys and sales included. The demo's price rose 1.8% in the past 24 hours.
 */

const region = (page: Page): Locator => page.getByRole('region', { name: 'Change over time' });
const line = (page: Page): Locator => region(page).getByRole('paragraph');
const pick = (page: Page, label: string): Locator => region(page).getByRole('radiogroup', { name: 'Change over' }).getByRole('radio', { name: label });

test('switching periods updates the line; the choice is kept while the app is open', async ({ page }) => {
  await openDemo(page);
  await expect(page.getByRole('region', { name: 'What all your Bitcoin is worth' }).getByText('$199,106', { exact: true }).first()).toBeVisible();
  await expect(pick(page, '24H')).toHaveAttribute('aria-checked', 'true');
  await expect(line(page)).toHaveText('up $3,521, 1.8% past 24 hours');
  await expectNoViolations(page);

  await pick(page, '1W').click();
  await expect(line(page)).toHaveText('up $1,331, 0.7% past week');
  await pick(page, '1M').click();
  await expect(line(page)).toHaveText('up $2,927, 1.5% past month');
  await pick(page, '1Y').click();
  await expect(line(page)).toHaveText('up $74,378, 60% past year');
  // Five years ago the demo book held nothing: all of it is the change, and there is no percent.
  await pick(page, '5Y').click();
  await expect(line(page)).toHaveText('up $199,106 past 5 years');
  await expectNoViolations(page);

  // Arrow keys move the choice (a radio group).
  await pick(page, '5Y').press('ArrowLeft');
  await expect(pick(page, '1Y')).toHaveAttribute('aria-checked', 'true');
  await expect(line(page)).toContainText('past year');

  await go(page, '/records');
  await expect(region(page)).toHaveCount(0);
  await go(page, '/');
  await expect(pick(page, '1Y')).toHaveAttribute('aria-checked', 'true');
  await expect(line(page)).toContainText('$74,378');
});

test('with amounts hidden the dollars and the percent are masked', async ({ page }) => {
  await openDemo(page);
  await page.getByRole('button', { name: 'Hide amounts' }).first().click();
  await expect(line(page)).toContainText('$•••••');
  await expect(line(page)).toContainText('••%');
  await expect(line(page)).toContainText('past 24 hours');
  await expect(line(page)).not.toContainText(/\$\d|\d%/);
  await pick(page, '1Y').click();
  await expect(line(page)).toContainText('past year');
  await expect(line(page)).not.toContainText(/\$\d|\d%/);
  expect((await new AxeBuilder({ page }).include('section[aria-label="Change over time"]').analyze()).violations).toEqual([]);
});

test('a purchase today is part of the change: buying more raises it', async ({ page }) => {
  await openDemo(page);
  await expect(line(page)).toContainText('$3,521');
  await page.getByRole('button', { name: 'Log', exact: true }).first().click();
  const d = page.getByRole('dialog', { name: 'Log' });
  await d.getByRole('tab', { name: 'Bought' }).click();
  await d.getByLabel('Amount', { exact: true }).fill('0.01');
  await d.getByLabel('Total paid, including fees').fill('750');
  await d.getByRole('button', { name: 'Save purchase' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // 0.01 BTC is worth $948.12 now: the hero goes from $199,106.05 to $200,054.17, and the change with it.
  await expect(page.getByRole('region', { name: 'What all your Bitcoin is worth' }).getByText('$200,054', { exact: true }).first()).toBeVisible();
  await expect(line(page)).toHaveText('up $4,469, 2.3% past 24 hours');
});
