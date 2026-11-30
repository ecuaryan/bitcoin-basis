import { expect, test, type Locator } from '@playwright/test';
import { expectNoViolations, go, openDemo } from './helpers.ts';

/** Whole dollars and cents in a row's text, in order (paid, now, change). */
const dollars = async (l: Locator) => ((await l.innerText()).match(/\$[\d,]+\.\d\d/g) ?? []).map((d) => Math.round(Number(d.replace(/[$,]/g, '')) * 100));

test('All purchases: every purchase, filtered by wallet and year, sorted by any column, with a Total that adds up', async ({ page }) => {
  await openDemo(page);
  await page.getByRole('link', { name: /^Show all \d+ purchases$/ }).click();
  await expect(page).toHaveURL(/\/purchases$/);
  await expect(page.getByRole('heading', { name: 'All purchases', level: 1 })).toBeVisible();
  const list = page.getByRole('list', { name: 'Purchases' });
  const rows = list.getByRole('button');
  const all = await rows.count();
  await expect(page.getByRole('status').filter({ hasText: `${all} purchases` })).toBeVisible();
  await expectNoViolations(page);

  // A year: the count says how many of all, and the Total adds up the rows exactly (paid and now, to the cent).
  await page.getByLabel('Year', { exact: true }).selectOption('2025');
  const shown = await rows.count();
  expect(shown).toBeLessThan(all);
  await expect(page.getByRole('status').filter({ hasText: `${shown} of ${all} purchases` })).toBeVisible();
  let paid = 0;
  let now = 0;
  for (let i = 0; i < shown; i++) {
    const [p = 0, n = 0] = await dollars(rows.nth(i));
    paid += p;
    now += n;
  }
  const [totalPaid, totalNow, totalGain] = await dollars(page.getByRole('group', { name: 'Total' }));
  expect([totalPaid, totalNow]).toEqual([paid, now]);
  expect(totalGain).toBe(now - paid);

  // Sort by the biggest loss (the menu), then flip a column by its heading; the filter stays.
  await page.getByLabel('Sort', { exact: true }).selectOption('gain-asc');
  await expect(page).toHaveURL(/year=2025&sort=gain-asc/);
  const gains = async () => {
    const out: number[] = [];
    for (let i = 0; i < (await rows.count()); i++) {
      const text = await rows.nth(i).innerText();
      const [, , g = 0] = await dollars(rows.nth(i));
      out.push(/down/.test(await rows.nth(i).getAttribute('aria-label') ?? '') || /▼/.test(text) ? -g : g);
    }
    return out;
  };
  const ascending = await gains();
  expect([...ascending].sort((a, b) => a - b)).toEqual(ascending);
  await page.getByRole('button', { name: /^Sort by paid/ }).click();
  await expect(page.getByLabel('Sort', { exact: true })).toHaveValue('paid-desc');
  const firstPaid = (await dollars(rows.first()))[0] ?? 0;
  const lastPaid = (await dollars(rows.last()))[0] ?? 0;
  expect(firstPaid).toBeGreaterThanOrEqual(lastPaid);
  await page.getByRole('button', { name: /^Sort by paid/ }).click();
  await expect(page.getByLabel('Sort', { exact: true })).toHaveValue('paid-asc');
  await expect(page.getByRole('status').filter({ hasText: `${shown} of ${all} purchases` })).toBeVisible();

  // A wallet too, and a row opens its purchase.
  await page.getByLabel('Wallet', { exact: true }).selectOption({ label: 'Strike' });
  await expect(rows.first()).toContainText('Strike');
  await rows.first().click();
  await expect(page.getByRole('dialog')).toContainText('Bought');
  await page.keyboard.press('Escape');

  // Opened from a link, the filters come from the address.
  await go(page, '/');
  await go(page, '/purchases?year=2025&sort=gain-asc');
  await expect(page.getByLabel('Year', { exact: true })).toHaveValue('2025');
  await expect(page.getByLabel('Sort', { exact: true })).toHaveValue('gain-asc');
});
