import { expect, test, type Locator } from '@playwright/test';
import { expectNoViolations, go, openDemo } from './helpers.ts';

test('Sell: compare, slide, pick coins and log a sale', async ({ page }) => {
  await openDemo(page);
  await go(page, '/what-if');
  const oldest = page.getByRole('radio', { name: 'Oldest first' });
  const lowest = page.getByRole('radio', { name: 'Lowest tax' });
  await expect(oldest).toContainText('Tax this adds');
  await expect(lowest).toContainText('Losses left for next year');
  await page.getByText('Why?', { exact: true }).click();
  await expect(page.getByRole('region', { name: 'What this means' })).toContainText('Estimates, not tax advice');
  await expectNoViolations(page);

  const slider = page.getByRole('slider', { name: 'Amount to sell' });
  const big = page.getByRole('region', { name: 'Amount to sell' });
  const before = await big.innerText();
  await slider.press('End');
  await expect(big).not.toHaveText(before);

  await page.getByRole('button', { name: 'Pick lots' }).click();
  await expect(page.getByRole('dialog', { name: 'Pick lots' })).toBeVisible();
  await expectNoViolations(page);
  await page.getByRole('button', { name: 'Use these lots' }).click();
  await expect(page.getByRole('radio', { name: 'Lots you picked' })).toBeVisible();

  await page.getByRole('button', { name: 'I sold it, log it' }).click();
  const review = page.getByRole('dialog', { name: 'Log your sale' });
  await expect(review).toContainText('Estimated tax it adds');
  // The same dollars box as Log › Sold, filled in from the plan. A fee takes some off; the lots stay the plan's.
  const dollars = review.getByLabel('Dollars you received, after fees');
  await expect(review).toContainText('From your plan at $94,812.40 per BTC, before any fee.');
  const filled = await dollars.inputValue();
  const lots = review.getByText(/^Lots used/).locator('..');
  const planLots = await lots.innerText();
  await expect(review).toContainText(`Dollars received$${filled}`);
  // Cleared: dashes, nothing to save, no claim that a value was entered, and the box has not moved.
  const top = async () => (await dollars.boundingBox())?.y;
  const topBefore = await top();
  await dollars.fill('');
  await expect(review).toContainText('Enter the dollars you received, after fees.');
  await expect(review).toContainText('Dollars received—');
  await expect(review).not.toContainText('You entered this value');
  await expect(review.getByRole('button', { name: 'Save sale' })).toBeDisabled();
  expect(await top()).toBe(topBefore);
  await expectNoViolations(page);
  await review.getByRole('button', { name: 'Go back to the amount before fees' }).click();
  await expect(dollars).toHaveValue(filled);
  // Typed over from empty, key by key: the box keeps the focus.
  await dollars.fill('');
  await dollars.pressSequentially('1234.56');
  await expect(dollars).toBeFocused();
  await expect(review).toContainText('Dollars received$1,234.56');
  expect(await lots.innerText()).toBe(planLots);
  await expectNoViolations(page);
  await review.getByRole('button', { name: 'Save sale' }).click();
  await expect(page.getByText('Sale saved.')).toBeVisible();

  await go(page, '/records?v=entries&search=1');
  await page.getByRole('searchbox', { name: 'Search entries' }).fill('sold');
  await expect(page.getByRole('button', { name: /Sold/ }).first()).toBeVisible();
});

/** `$3,214.69` or `−$1,400.00` as cents (the tax figures keep their sign). */
const cents = (text: string): number => (text.startsWith('\u2212') ? -1 : 1) * Number(text.replace(/[^\d]/g, ''));

/** A gain or loss shown as `▲ $3,214.69` / `▼ $1,400.00` (read as "up …" / "down …"), as signed cents. */
const signedCents = (word: string | undefined, dollars: string | undefined): number => (word === 'down' ? -1 : 1) * Number((dollars ?? '').replace(/[^\d]/g, ''));

/** A plan card's short- or long-term figure: the label says gain or loss, the figure has no sign. */
async function figure(card: Locator, label: RegExp): Promise<number> {
  const m = new RegExp(`${label.source}\\s+(?:(?:up|down)\\s+)?(\\$[\\d,.]+)`).exec(await card.innerText());
  if (m?.[1] === undefined) throw new Error(`no ${label.source} in the card`);
  return (/loss/.test(m[0]) ? -1 : 1) * Number(m[1].replace(/[^\d]/g, ''));
}

test('Sell: plan cards line up row by row, and the lots used add up to the card', async ({ page, isMobile }) => {
  await openDemo(page);
  await go(page, '/what-if');
  const choice = page.getByRole('radiogroup', { name: 'Which lots to sell' });
  const oldest = choice.getByRole('radio', { name: 'Oldest first' });
  const lowest = choice.getByRole('radio', { name: 'Lowest tax' });
  await expect(lowest).toHaveAttribute('aria-checked', 'true');
  // The same rows in the same places on every card.
  for (const label of [/^Tax this (adds|saves)$/, /^You keep after tax$/, /^Short-term (gain|loss)$/, /^Long-term (gain|loss)$/, /^Losses left for next year$/, /^Cost estimated or unknown$/, /^Lots used$/]) {
    const a = await oldest.getByText(label).boundingBox();
    const b = await lowest.getByText(label).boundingBox();
    expect(a && b && Math.abs(a.y - b.y)).toBeLessThan(1);
  }
  // The demo's two plans add no tax; lowest tax leaves more losses for next year, so the engine prefers it.
  await expect(lowest).toContainText('Keeps more losses');
  await expect(oldest).not.toContainText(/Least tax|Saves the most|Keeps more losses/);
  for (const card of [oldest, lowest]) {
    const tax = await figure(card, /Tax this (?:adds|saves)/);
    const text = await card.innerText();
    const fs = /Federal (\$[\d,.]+) [+\u2212] state (\$[\d,.]+)/.exec(text);
    expect(fs && cents(fs[1] ?? '') + cents(fs[2] ?? '')).toBe(tax);
    const keep = await figure(card, /You keep after tax/);
    const sale = /(\$[\d,.]+) sale [\u2212+] (\$[\d,.]+) tax/.exec(text);
    // "sale − tax" shows only when there is tax; with none, what you keep is the sale.
    if (tax === 0) expect(sale).toBeNull();
    else expect(sale && cents(sale[1] ?? '') - cents(sale[2] ?? '')).toBe(keep);
  }

  const lots = page.getByRole('region', { name: 'Lots used' });
  const toggle = lots.getByRole('button', { name: /^Lots used in Lowest tax/ });
  // 11 lots (the plan card says so): folded to start.
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  const rows = lots.getByRole('list', { name: 'Lots used in Lowest tax' }).getByRole('listitem');
  await expect(rows).toHaveCount(11);
  await expect(rows.first()).toContainText(/[A-Z][a-z]{2} \d{1,2}, \d{4}/);
  const total = lots.getByRole('group', { name: 'Total of the lots used' });
  const totalGain = /(up|down)\s+(\$[\d,.]+)/.exec(await total.innerText());
  expect(signedCents(totalGain?.[1], totalGain?.[2])).toBe((await figure(lowest, /Short-term (?:gain|loss)/)) + (await figure(lowest, /Long-term (?:gain|loss)/)));
  await expectNoViolations(page);

  // The table follows the choice.
  await oldest.click();
  await expect(oldest).toHaveAttribute('aria-checked', 'true');
  await expect(lots.getByRole('button', { name: /^Lots used in Oldest first/ })).toBeVisible();

  // Hide amounts hides every figure on the cards and in the table (dates and counts stay).
  await page.getByRole('button', { name: 'Hide amounts', exact: true }).first().click();
  await expect(oldest).not.toContainText(/\$\d|\d%/);
  await expect(lowest).not.toContainText(/\$\d|\d%/);
  await expect(lots).not.toContainText(/\$\d|\d\.\d{4}/);
  await page.getByRole('button', { name: 'Show amounts', exact: true }).first().click();

  // A third plan after picking lots: full width under the two on a phone, a third column on desktop.
  await page.getByRole('button', { name: 'Pick lots' }).click();
  await page.getByRole('dialog', { name: 'Pick lots' }).getByRole('button', { name: 'Use these lots' }).click();
  const picked = choice.getByRole('radio', { name: 'Lots you picked' });
  await expect(picked).toHaveAttribute('aria-checked', 'true');
  const [g, o, h] = [await choice.boundingBox(), await oldest.boundingBox(), await picked.boundingBox()];
  if (!g || !o || !h) throw new Error('no boxes');
  if (isMobile) {
    expect(Math.abs(h.width - g.width)).toBeLessThan(1);
    expect(h.y).toBeGreaterThan(o.y + o.height);
  } else {
    expect(Math.abs(h.y - o.y)).toBeLessThan(1);
    expect(Math.abs(h.width - o.width)).toBeLessThan(1);
  }
  await expectNoViolations(page);
});

test('Sell from self-custody offers to prepare a sale', async ({ page }) => {
  await openDemo(page);
  await go(page, '/what-if');
  await page.getByRole('button', { name: /Selling from|·.*BTC/ }).first().click();
  await page.getByRole('button', { name: /Cold storage/ }).click();
  await expect(page.getByRole('button', { name: 'Prepare this sale' })).toBeVisible();
  await page.getByRole('button', { name: 'Prepare this sale' }).click();
  const sheet = page.getByRole('dialog', { name: 'Prepare this sale' });
  await expect(sheet).toContainText('Coins arriving');
  await expectNoViolations(page);
  await sheet.getByRole('button', { name: 'Save this move' }).click();
  await expect(page.getByText(/Move logged/)).toBeVisible();
});

test('Borrow: loan-to-value, price scale and a saved scenario', async ({ page }) => {
  await openDemo(page);
  await go(page, '/what-if?mode=borrow');
  const ltv = page.getByRole('region', { name: 'Loan vs. coin value' });
  await expect(ltv).toContainText('26.4%');
  await expect(ltv).toContainText('$31,250');
  await expect(page.getByRole('region', { name: 'Costs' })).toContainText('$2,875');
  await expectNoViolations(page);
  await page.getByLabel('Borrow', { exact: true }).fill('50000');
  await expect(ltv).toContainText('52.7%');
  // Past the lender's limits: no "Price could fall 0%".
  await page.getByLabel('Borrow', { exact: true }).fill('80000');
  await expect(ltv).toContainText('The lender would already sell at this price');
  await expect(ltv).not.toContainText('Price could fall');
  await page.getByLabel('Borrow', { exact: true }).fill('70000');
  await expect(ltv).toContainText('Already past the margin call');
  await expect(ltv).toContainText('Price could fall');
  await page.getByLabel('Borrow', { exact: true }).fill('abc');
  await expect(page.getByRole('alert')).toContainText('dollars');
  await page.getByLabel('Borrow', { exact: true }).fill('25000');
  await page.getByRole('button', { name: 'Save this scenario' }).click();
  await expect(page.getByRole('region', { name: 'Saved scenarios' })).toBeVisible();
});

test('Buy: cash moves the average; a loan shows break-even, interest and the limit; log it starts filled in', async ({ page }) => {
  await openDemo(page);
  await go(page, '/what-if?mode=buy');
  const all = page.getByRole('region', { name: 'All your Bitcoin' });
  await expect(all).toContainText('Average cost');
  await expect(page.getByRole('region', { name: 'Home equity line' })).toHaveCount(0);
  await expectNoViolations(page);
  await page.getByLabel('Spend').fill('10000');
  await page.getByLabel('Paid with').selectOption({ label: 'Home equity line' });
  const loan = page.getByRole('region', { name: 'Home equity line' });
  // Break-even counts the interest run up but not paid yet, before and after (the engine's own figures, checked in its tests).
  await expect(loan).toContainText('$82,717');
  await expect(loan).toContainText('was $65,068');
  await expect(loan).toContainText('$90.48 a month');
  await expect(loan).toContainText('Over the limit by $4,009.64');
  await expect(all).toContainText('2.2054 7143 BTC');
  await page.getByLabel('Spend').fill('3000');
  await expect(loan).toContainText('$2,990.36');
  await expect(loan).not.toContainText('Over the limit');
  // Nothing entered (letters don't go in): the loan and your Bitcoin as they stand today, nothing to log.
  await page.getByLabel('Spend').fill('abc');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(loan).toContainText('today');
  await expect(loan).toContainText('$65,068');
  await expect(loan).not.toContainText('was');
  // The same month as the loan page's Monthly interest.
  await expect(loan).toContainText('$25.90 a month');
  await expect(loan).toContainText('$5,990.36');
  await expect(all).toContainText('Average cost');
  await expect(all).not.toContainText('was');
  await expect(page.getByRole('button', { name: 'I bought it, log it' })).toBeDisabled();
  await page.getByLabel('Spend').fill('5000');
  await page.getByRole('button', { name: 'I bought it, log it' }).click();
  const log = page.getByRole('dialog', { name: 'Log' });
  await expect(log.getByLabel('Total paid, including fees')).toHaveValue(/5,000\.00/);
  await expect(log.getByLabel('Paid with')).toHaveValue('loan-home-equity');
});

test('Bitcoin price: today’s to start, a typed one carries across Sell, Borrow and Buy, and goes back', async ({ page }) => {
  await openDemo(page);
  await go(page, '/what-if?mode=buy');
  const box = page.getByRole('textbox', { name: 'Bitcoin price', exact: true });
  const today = await box.inputValue();
  expect(today).not.toBe('');
  await expect(page.getByText(/Today’s price/)).toBeVisible();

  // $1,000 at $50,000 is exactly 0.02 BTC.
  await box.fill('50000');
  await box.blur();
  const purchase = page.getByRole('region', { name: 'Purchase' });
  await expect(purchase).toContainText(/0\.0200 ?0000 BTC at \$50,000/);
  await expect(page.getByText('Logging it fills in the BTC at your price, not today’s.')).toBeVisible();

  // The same price on Borrow, called your price.
  await page.getByRole('radio', { name: 'Borrow' }).click();
  await expect(box).toHaveValue('50,000');
  const ltv = page.getByRole('region', { name: 'Loan vs. coin value' });
  await expect(ltv).toContainText('AT YOUR PRICE');
  await expect(ltv).toContainText('Your price');
  await expectNoViolations(page);
  await page.getByRole('button', { name: 'Save this scenario' }).click();
  await expect(page.getByRole('region', { name: 'Saved scenarios' })).toContainText('BTC at $50,000');

  // Not a price: says so, and no plan.
  await box.fill('0');
  await expect(page.getByText('Enter the price of one bitcoin in dollars, like 95000.')).toBeVisible();
  await expect(ltv).toHaveCount(0);

  // Back to today's.
  await box.fill('50000');
  await page.getByRole('button', { name: 'Use today’s price' }).click();
  await expect(ltv).toContainText('TODAY');
  // A saved scenario brings its price back.
  await page.getByRole('button', { name: 'Open scenario 1' }).click();
  await expect(box).toHaveValue('50,000');
  await page.getByRole('button', { name: 'Use today’s price' }).click();
  await page.getByRole('radio', { name: 'Sell' }).click();
  await expect(page.getByRole('region', { name: 'Amount to sell' })).not.toContainText('your price');
  expect((await box.inputValue()).replaceAll(',', '')).toBe(today.replaceAll(',', ''));
});
