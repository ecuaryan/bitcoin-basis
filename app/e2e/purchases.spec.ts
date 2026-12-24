import { expect, test, type Locator } from '@playwright/test';
import { expectNoViolations, go, openDemo } from './helpers.ts';

/** Whole dollars and cents in a row's text, in order (paid, now, change). */
const dollars = async (l: Locator) => ((await l.innerText()).match(/\$[\d,]+\.\d\d/g) ?? []).map((d) => Math.round(Number(d.replace(/[$,]/g, '')) * 100));

test('All additions: everything bought or received, filtered by wallet, year and kind, sorted by any column, with a Total that adds up', async ({ page }) => {
  await openDemo(page);
  await page.getByRole('link', { name: /^Show all \d+ additions$/ }).click();
  await expect(page).toHaveURL(/\/purchases$/);
  await expect(page.getByRole('heading', { name: 'All additions', level: 1 })).toBeVisible();
  const list = page.getByRole('list', { name: 'Additions' });
  const rows = list.getByRole('button');
  const all = await rows.count();
  await expect(page.getByRole('status').filter({ hasText: `${all} additions` })).toBeVisible();
  await expectNoViolations(page);

  // A year: the count says how many of all, and the Total adds up the rows exactly (paid and now, to the cent).
  await page.getByLabel('Year', { exact: true }).selectOption('2025');
  const shown = await rows.count();
  expect(shown).toBeLessThan(all);
  await expect(page.getByRole('status').filter({ hasText: `${shown} of ${all} additions` })).toBeVisible();
  const gains = async () => {
    const out: number[] = [];
    for (let i = 0; i < (await rows.count()); i++) {
      const text = await rows.nth(i).innerText();
      const [, , g = 0] = await dollars(rows.nth(i));
      out.push(/down/.test(await rows.nth(i).getAttribute('aria-label') ?? '') || /▼/.test(text) ? -g : g);
    }
    return out;
  };
  let paid = 0;
  let now = 0;
  let interest = 0;
  for (let i = 0; i < shown; i++) {
    const [p = 0, n = 0, , , int = 0] = await dollars(rows.nth(i));
    paid += p;
    now += n;
    interest += int; // `≈ ▲ $… after $… interest`, on what the loan paid for
  }
  const [totalPaid, totalNow, totalGain, totalAfter, totalInterest] = await dollars(page.getByRole('group', { name: 'Total' }));
  expect([totalPaid, totalNow]).toEqual([paid, now]);
  expect(interest).toBeGreaterThan(0);
  expect(totalInterest).toBe(interest);
  // The gain is of what is still held, so with some sold or given away it is not simply now − cost.
  const gain = (await gains()).reduce((a, b) => a + b, 0);
  expect(gain).toBeGreaterThan(0);
  expect(gain).not.toBe(now - paid);
  expect(totalGain).toBe(gain);
  expect(totalAfter).toBe(gain - interest);
  await expect(list.getByText(/^, Without .* given away and .* spent$/)).toBeVisible();
  await expect(page.getByText(/^Now and the gain count only what you still have of these: .* BTC, which cost \$/)).toBeVisible();

  // Sort by the biggest loss (the menu), then flip a column by its heading; the filter stays.
  await page.getByLabel('Sort', { exact: true }).selectOption('gain-asc');
  await expect(page).toHaveURL(/year=2025&sort=gain-asc/);
  const ascending = await gains();
  expect([...ascending].sort((a, b) => a - b)).toEqual(ascending);
  await page.getByRole('button', { name: /^Sort by cost(,|$)/ }).click();
  await expect(page.getByLabel('Sort', { exact: true })).toHaveValue('paid-desc');
  const firstPaid = (await dollars(rows.first()))[0] ?? 0;
  const lastPaid = (await dollars(rows.last()))[0] ?? 0;
  expect(firstPaid).toBeGreaterThanOrEqual(lastPaid);
  await page.getByRole('button', { name: /^Sort by cost(,|$)/ }).click();
  await expect(page.getByLabel('Sort', { exact: true })).toHaveValue('paid-asc');
  await expect(page.getByRole('status').filter({ hasText: `${shown} of ${all} additions` })).toBeVisible();

  // A wallet too, and a row opens its purchase.
  await page.getByLabel('Wallet', { exact: true }).selectOption({ label: 'Strike' });
  await expect(rows.first()).toContainText('Strike');
  await rows.first().click();
  await expect(page.getByRole('dialog')).toContainText(/Bought|Received/);
  await page.keyboard.press('Escape');

  // Opened from a link, the filters come from the address.
  await go(page, '/');
  await go(page, '/purchases?year=2025&sort=gain-asc');
  await expect(page.getByLabel('Year', { exact: true })).toHaveValue('2025');
  await expect(page.getByLabel('Sort', { exact: true })).toHaveValue('gain-asc');
});

test('a purchase paid with a loan shows its gain before and after interest: the loan page’s own line, here, in its details and under Hide amounts', async ({ page }) => {
  await openDemo(page);
  await go(page, '/loans/loan-home-equity');
  const loanRow = page.getByRole('list', { name: 'Purchases' }).getByRole('button').first();
  await expect(loanRow).toBeVisible();
  const line = /≈.*about (?:up|down) (\$[\d,]+\.\d\d) after \$[\d,]+\.\d\d interest/;
  const [whole = 'none', after = 'none'] = line.exec((await loanRow.textContent()) ?? '') ?? [];
  expect(after).toMatch(/^\$/);
  await go(page, '/purchases?year=2025');
  const rows = page.getByRole('list', { name: 'Additions' }).getByRole('button');
  const funded = rows.filter({ hasText: 'Home equity line' });
  await expect(funded).toHaveCount(4);
  // Word for word the loan page's line.
  await expect(funded.first()).toContainText(whole);
  // Only those: the rest have no interest to take off.
  await expect(rows.filter({ hasText: 'interest' })).toHaveCount(4);
  await funded.first().click();
  const sheet = page.getByRole('dialog');
  await expect(sheet).toContainText('Loan interest so far');
  await expect(sheet.getByRole('definition').filter({ hasText: after })).toBeVisible();
  await expectNoViolations(page);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Hide amounts' }).first().click();
  await expect(funded.first()).not.toContainText(/\$\d|\d%/);
});

test('income and gifts are listed with what they are, and can be shown on their own', async ({ page }) => {
  await openDemo(page);
  await go(page, '/purchases');
  const rows = page.getByRole('list', { name: 'Additions' }).getByRole('button');
  await expect(rows.first()).toBeVisible();
  const all = await rows.count();
  const show = page.getByLabel('Show', { exact: true });
  await show.selectOption({ label: 'Income' });
  await expect(page).toHaveURL(/kind=income/);
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Income');
  await expect(rows.first()).toContainText('$45.87'); // what it was worth that day
  await show.selectOption({ label: 'Gift' });
  await expect(rows.first()).toContainText('$410.00'); // the giver's cost
  await show.selectOption({ label: 'Purchases' });
  await expect(rows).toHaveCount(all - 2);
  await expect(rows.filter({ hasText: /Income|Gift/ })).toHaveCount(0);
});
