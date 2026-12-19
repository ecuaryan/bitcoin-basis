import { breakEvenPath, formatAprPercent, household, interestOnlyEnd, loanPurchases, loanSummary, planBuy, replay } from '@bitcoin-basis/engine';
import { expect, test, type Page } from '@playwright/test';
import { buildDemoBook, DEMO_LOAN_ID, DEMO_PRICE_CENTS, DEMO_TODAY } from '../src/demo/demo-data.ts';
import { formatMoney, groupedBtc, shortBtc, shortDate } from '../src/lib/format.ts';
import { setUp } from './fake.ts';
import { expectNoViolations, go, openDemo } from './helpers.ts';

/** The demo loan as the engine sees it on the demo's day at the demo's price: what Holdings must show. */
const expected = (() => {
  const s = loanSummary(replay(buildDemoBook().entries), DEMO_LOAN_ID, DEMO_PRICE_CENTS, DEMO_TODAY);
  if (s === null) throw new Error('the demo has no loan');
  return s;
})();
const purchases = loanPurchases(replay(buildDemoBook().entries), DEMO_LOAN_ID, DEMO_PRICE_CENTS, DEMO_TODAY);
const total = (f: (p: (typeof purchases)[number]) => number | null) => purchases.reduce((t, p) => t + (f(p) ?? 0), 0);

async function openLog(page: Page) {
  await page.getByRole('button', { name: 'Log', exact: true }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Log' });
  await expect(dialog).toBeVisible();
  return dialog;
}

test('Holdings: the loan card shows exactly the engine’s figures for the demo loan', async ({ page }) => {
  await openDemo(page);
  const card = page.getByRole('region', { name: 'Loans' });
  await expect(card).toContainText('Home equity line');
  await expect(card).toContainText(`${formatAprPercent(expected.aprMillionths)} APR`);
  // Cents, as on the loan page: Owed plus Available is the credit limit exactly, and the break-even is never cut short.
  // Owed and Available side by side, large, with the limit under the bar.
  await expect(card.getByRole('group', { name: 'Owed and available' })).toHaveText(
    `Owed${formatMoney(expected.principalOwedCents)}Available${formatMoney(expected.availableCreditCents ?? 0)}Limit ${formatMoney(expected.creditLimitCents ?? 0)}`,
  );
  expect(expected.principalOwedCents + (expected.availableCreditCents ?? 0)).toBe(expected.creditLimitCents);
  await expect(card).toContainText(`Bitcoin held${groupedBtc(expected.heldSats)} BTC`);
  await expect(card).toContainText(`Interest paid${formatMoney(expected.interestPaidCents)}`);
  // The big number is the whole result: worth (+ sold or spent) − cost − interest. The demo's coins are all still held,
  // so it is also the gain of the coins held after interest. Its math is not written out on the card (the loan page's
  // "?" lists it).
  await expect(card).toContainText(`Gain or loss after interest`);
  await expect(card).toContainText(`${(expected.overallResultCents ?? 0) < 0 ? 'down' : 'up'} ${formatMoney(Math.abs(expected.overallResultCents ?? 0))}`);
  await expect(card).not.toContainText('− cost ');
  await expect(card).toContainText(`Bitcoin held${groupedBtc(expected.heldSats)} BTCWorth ${formatMoney(expected.valueCents ?? 0)}`);
  expect((expected.valueCents ?? 0) + expected.proceedsCents + expected.recoveredCents - expected.purchasesCostCents - expected.interestOnPurchasesCents - expected.unpaidInterestOnPurchasesCents).toBe(expected.overallResultCents);
  expect(expected.overallResultCents).toBe(expected.gainIncludingInterestCents);
  // ≈: it counts the interest run up since the last payment, an estimate until it is billed.
  await expect(card).toContainText('Break-even price');
  await expect(card).toContainText(`≈ about ${formatMoney(expected.breakEvenPriceCents ?? 0)}`);
  await expect(card.getByTestId('gauge-dot')).toBeVisible();
  const left = expected.payoffLeftoverSats ?? 0;
  // Never better than it is: a shortfall rounds up, a leftover down.
  await expect(card).toContainText(`${shortBtc(Math.abs(left), left < 0 ? 'up' : 'down')} BTC${left < 0 ? 'short' : 'left over'}`);
  await expect(page.getByRole('region', { name: 'Loan payment reminder' })).toHaveCount(0);
  await expectNoViolations(page);
  await card.getByRole('link', { name: /Home equity line/ }).click();
  await expect(page.getByRole('heading', { name: 'Home equity line', level: 1 })).toBeVisible();
  // The gain under the title, a tap from its card; the card is the Holdings card's top half, figure for figure.
  const gain = `${(expected.overallResultCents ?? 0) < 0 ? 'down' : 'up'} ${formatMoney(Math.abs(expected.overallResultCents ?? 0))}`;
  await expect(page.getByTestId('gain-peek')).toContainText(gain);
  const standing = page.getByRole('region', { name: 'Is it paying off?' });
  await expect(standing).toContainText(gain);
  await expect(standing).not.toContainText('− cost ');
  // The loan card first: owed and available, what to do, then the loan's own facts, each said once.
  const theLoan = page.getByRole('region', { name: 'The loan' });
  await expect(theLoan).toContainText(`Owed${formatMoney(expected.principalOwedCents)}`);
  await expect(standing).not.toContainText('Owed');
  for (const name of ['Log payment', 'Try a draw', 'New rate']) await expect(theLoan.getByRole('button', { name })).toBeVisible();
  await expect(theLoan).toContainText(`Rate${formatAprPercent(expected.aprMillionths)} APRVariable · since`);
  await expect(theLoan).toContainText(`Borrowed in all${formatMoney(expected.drawnCents)}${formatMoney(expected.principalRepaidCents)} paid back`);
  await expect(theLoan).not.toContainText('Owed now');
  await expect(theLoan).not.toContainText('Interest paid');
  // The purchases table: its Total row is the engine's summary of the coins held, and the rows add up to it.
  const list = page.getByRole('region', { name: 'Purchases' });
  await expect(list).toContainText('4 purchases');
  await expect(list.getByRole('list', { name: 'Purchases' }).getByRole('listitem')).toHaveCount(4);
  // The Recently added layout: Date · Paid · Bitcoin · Now, then each row's gain after its share of the interest.
  await expect(list.locator('[aria-hidden="true"]').first()).toContainText(/^Date\s*Bitcoin\s*Cost per BTC\s*Paid\s*Now/);
  await expect(list.getByRole('list', { name: 'Purchases' }).getByRole('button').first()).toHaveAccessibleName(/ BTC.*, paid \$[\d,]+\.\d\d.*, now \$[\d,]+\.\d\d.*, about (up|down) \$[\d,]+\.\d\d after \$[\d,]+\.\d\d interest/);
  expect(total((p) => p.heldCostCents)).toBe(expected.heldCostCents);
  expect(total((p) => p.valueCents)).toBe(expected.valueCents);
  expect(total((p) => p.interestShareCents)).toBe(expected.interestOnPurchasesCents);
  expect(total((p) => p.gainIncludingInterestCents)).toBe(expected.gainIncludingInterestCents);
  expect(total((p) => p.unpaidInterestShareCents)).toBe(expected.unpaidInterestOnPurchasesCents);
  for (const p of purchases) expect(p.gainIncludingInterestCents).toBe((p.upDownCents ?? 0) - p.interestShareCents - p.unpaidInterestShareCents);
  const totalRow = list.getByRole('group', { name: 'Total' });
  // Its after-interest line is the result at the top.
  await expect(totalRow).toContainText(`${formatMoney(Math.abs(expected.overallResultCents ?? 0))} after ${formatMoney(expected.interestOnPurchasesCents + expected.unpaidInterestOnPurchasesCents)} interest`);
  for (const cents of [expected.heldCostCents, expected.valueCents ?? 0]) await expect(totalRow).toContainText(formatMoney(cents));
  await expect(theLoan.getByRole('region', { name: 'Statement check' })).toContainText(`Matches your Oct 31, 2026 statement`);
  await expectNoViolations(page);
});

test('Hide amounts masks every loan figure in one fixed shape', async ({ page }) => {
  await openDemo(page);
  await page.getByRole('button', { name: 'Hide amounts' }).first().click();
  const card = page.getByRole('region', { name: 'Loans' });
  await expect(card).toContainText('$•••••');
  // Only the market price stays (Price now, as in the header): none of your figures.
  expect((await card.innerText()).replace(/Price now \$[\d,]+/, '')).not.toMatch(/\$\d|\d\.\d{4}/);
  // The distance from break-even is a gain percent: hidden too, the words kept.
  await expect(card).toContainText(/Price is ••% (above|below) break-even/);
  expect(await card.innerText()).not.toMatch(/\d%(?! APR)/);
  await expect(card.getByTestId('gauge-dot')).toHaveCount(0);
  await go(page, `/loans/${DEMO_LOAN_ID}`);
  const standing = page.getByRole('region', { name: 'Is it paying off?' });
  await expect(standing).toContainText('$•••••');
  await expect(standing).toContainText(/Price is ••% (above|below) break-even/);
  await expect(page.getByTestId('gain-peek')).toContainText('$•••••');
  for (const name of ['Is it paying off?', 'The loan', 'Can you keep it?', 'Purchases', 'Statement check']) {
    expect((await page.getByRole('region', { name }).innerText()).replace(/Price now \$[\d,]+/, ''), name).not.toMatch(/\$\d|\d\.\d{4}/);
  }
  await page.getByRole('radio', { name: /^Payments/ }).click();
  expect(await page.getByRole('region', { name: 'Payments' }).innerText()).not.toMatch(/\$\d/);
  await expectNoViolations(page);
});

test('Set up a loan, link purchases, log a payment, check the statement, change the rate', async ({ page }) => {
  await openDemo(page);
  await go(page, '/records?v=loans');
  await expect(page.getByRole('link', { name: /Home equity line/ })).toBeVisible();
  await expectNoViolations(page);
  await page.getByRole('button', { name: 'Track a loan' }).click();
  const setup = page.getByRole('dialog', { name: 'Track a loan' });
  await setup.getByRole('button', { name: 'Next: its purchases' }).click();
  await expect(setup.getByText('Give it a name, like HELOC.')).toBeVisible();
  await setup.getByLabel('Name').fill('Margin loan');
  await setup.getByLabel('Interest rate (APR)').fill('9.5');
  await setup.getByLabel('Credit limit (optional)').fill('20000');
  await expectNoViolations(page);
  await setup.getByRole('button', { name: 'Next: its purchases' }).click();
  await expect(setup.getByText('Interest starts the day the money is drawn')).toBeVisible();
  const boxes = setup.getByRole('checkbox', { disabled: false });
  await boxes.nth(0).check();
  await boxes.nth(1).check();
  await expect(setup.getByRole('status')).toContainText('2 purchases chosen');
  await expectNoViolations(page);
  await setup.getByRole('button', { name: 'Save loan' }).click();
  await expect(page.getByRole('heading', { name: 'Margin loan', level: 1 })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Purchases' })).toContainText('2 purchases');

  // A payment: interest part and the rest, which lowers what is owed.
  await page.getByRole('button', { name: 'Log payment', exact: true }).click();
  const pay = page.getByRole('dialog', { name: 'Log a payment' });
  await expect(pay.getByLabel('Interest part')).toBeVisible();
  await expectNoViolations(page);
  await pay.getByLabel('Amount paid').fill('100');
  await pay.getByLabel('Interest part').fill('20');
  await expect(pay.getByLabel('After this payment')).toContainText('$80.00');
  await pay.getByRole('button', { name: 'Save payment' }).click();
  await expect(page.getByText('Payment saved.')).toBeVisible();
  // History: purchases first, the payments a tab away.
  await page.getByRole('radio', { name: 'Payments · 1' }).click();
  await expect(page.getByRole('region', { name: 'Payments' }).getByRole('listitem')).toHaveCount(1);

  // The statement: a difference, then a match.
  const check = page.getByRole('region', { name: 'Statement check' });
  const asked = (await check.locator('p').first().innerText()).match(/\$[\d,]+\.\d\d/)?.[0] ?? '';
  const owed = Number(asked.replace(/[$,.]/g, ''));
  await check.getByRole('button', { name: "It's different" }).click();
  await check.getByLabel('What it shows').fill(formatMoney(owed + 50_000).replace('$', ''));
  await check.getByRole('button', { name: 'Check' }).click();
  await expect(check.getByRole('status').filter({ hasText: 'Your statement shows' })).toContainText('$500.00 more');
  await expectNoViolations(page);
  await check.getByRole('button', { name: /Add a draw of \$500\.00/ }).click();
  await expect(page.getByText('Draw added. It matches now.')).toBeVisible();
  // Matched: one quiet line, with a way to check another statement.
  await expect(page.getByRole('region', { name: 'Statement check' })).toContainText(/Matches your [A-Z][a-z]{2} \d{1,2}, \d{4} statement/);
  await expect(page.getByRole('region', { name: 'Statement check' }).getByRole('button', { name: 'Check another statement' })).toBeVisible();

  // The rate changed: the Rate row opens its history and the new rate.
  const theLoan = page.getByRole('region', { name: 'The loan' });
  await theLoan.getByRole('button', { name: /^Rate/ }).click();
  const rate = page.getByRole('dialog', { name: 'Rate' });
  await expect(rate).toContainText('From the start,');
  await rate.getByLabel('New rate (APR)').fill('8.25');
  await expectNoViolations(page);
  await rate.getByRole('button', { name: 'Save new rate' }).click();
  await expect(theLoan).toContainText('8.25% APR');
  // "New rate" opens the same sheet.
  await theLoan.getByRole('button', { name: 'New rate' }).click();
  await expect(page.getByRole('dialog', { name: 'Rate' })).toContainText('8.25% APR now');
  await page.getByRole('dialog', { name: 'Rate' }).getByRole('button', { name: 'Cancel' }).click();
  await expect(theLoan).toContainText('Variable · since');

  // Loan records stay out of the everyday list; Kind = Loan shows them.
  await go(page, '/records?v=entries');
  await expect(page.getByRole('region', { name: 'Entries' })).not.toContainText('Loan payment');
  await page.getByLabel('Kind').selectOption('loans');
  await expect(page.getByRole('region', { name: 'Entries' })).toContainText('Loan payment');
});

test('Bought: "Paid with" a loan saves the purchase and its link in one save, and shows the badge', async ({ page }) => {
  await openDemo(page);
  const log = await openLog(page);
  await log.getByLabel('Amount', { exact: true }).fill('0.01');
  await log.getByLabel('Total paid, including fees').fill('900');
  await log.getByLabel('Paid with').selectOption({ label: 'Home equity line' });
  await expect(log).toContainText('Counts as money drawn from Home equity line that day.');
  await log.getByRole('button', { name: 'Save purchase' }).click();
  await expect(page.getByText('Purchase saved.')).toBeVisible();
  await go(page, '/records');
  const recent = page.getByRole('region', { name: 'Recent entries' });
  await expect(recent.getByRole('button').first()).toContainText('Home equity line');
  await go(page, `/loans/${DEMO_LOAN_ID}`);
  await expect(page.getByRole('region', { name: 'Purchases' })).toContainText('5 purchases');
});

test('Bought: "Add a loan…" returns to the purchase with the new loan chosen and saves nothing until Save purchase', async ({ page }) => {
  await openDemo(page);
  const log = await openLog(page);
  await log.getByLabel('Amount', { exact: true }).fill('0.01');
  await log.getByLabel('Total paid, including fees').fill('900');
  await log.getByLabel('When').fill('2026-10-01T10:00');
  await log.getByLabel('Paid with').selectOption({ label: 'Add a loan…' });
  const setup = page.getByRole('dialog', { name: 'Track a loan' });
  await setup.getByLabel('Name').fill('Card line');
  await setup.getByLabel('Interest rate (APR)').fill('19.99');
  await setup.getByRole('button', { name: 'Use this loan' }).click();
  await expect(setup).toHaveCount(0);

  // Back on the purchase, everything as typed, the new loan chosen, and nothing saved yet.
  await expect(log).toBeVisible();
  await expect(log.getByLabel('Paid with').locator('option:checked')).toHaveText('Card line');
  await expect(log.getByLabel('Total paid, including fees')).toHaveValue('900');
  await expect(log).toContainText('The loan is saved with this purchase.');
  await expect(page.getByText('Purchase saved.')).toHaveCount(0);
  await expectNoViolations(page);

  // One save: the purchase, the loan and the link together.
  await log.getByRole('button', { name: 'Save purchase' }).click();
  await expect(page.getByText('Purchase saved.')).toBeVisible();
  await expect(log).toHaveCount(0);
  await go(page, '/records?v=loans');
  await page.getByRole('link', { name: /^Card line/ }).click();
  await expect(page.getByRole('heading', { name: 'Card line', level: 1 })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Purchases' })).toContainText('1 purchase');
  // The loan starts on the purchase's day, not today, so its rate covers the money drawn for it.
  await page.getByRole('region', { name: 'The loan' }).getByRole('button', { name: /^Rate/ }).click();
  await expect(page.getByRole('dialog', { name: 'Rate' })).toContainText('From the start, Oct 1, 2026.');
});

test('Bought: a loan added from the form is not saved if the purchase is not', async ({ page }) => {
  await openDemo(page);
  const log = await openLog(page);
  await log.getByLabel('Paid with').selectOption({ label: 'Add a loan…' });
  const setup = page.getByRole('dialog', { name: 'Track a loan' });
  await setup.getByLabel('Name').fill('Card line');
  await setup.getByLabel('Interest rate (APR)').fill('19.99');
  await setup.getByRole('button', { name: 'Use this loan' }).click();
  await expect(setup).toHaveCount(0);
  await expect(log.getByLabel('Paid with').locator('option:checked')).toHaveText('Card line');
  await log.getByRole('button', { name: 'Close' }).click();
  await expect(log).toHaveCount(0);
  await go(page, '/records?v=loans');
  await expect(page.getByRole('link', { name: /Home equity line/ })).toBeVisible();
  await expect(page.getByRole('link', { name: /Card line/ })).toHaveCount(0);
});

test('Loan payment sheet: typing and errors never move the Save button', async ({ page }) => {
  await openDemo(page);
  await go(page, `/loans/${DEMO_LOAN_ID}`);
  await page.getByRole('button', { name: 'Log payment', exact: true }).click();
  const pay = page.getByRole('dialog', { name: 'Log a payment' });
  const save = pay.getByRole('button', { name: 'Save payment' });
  await expect(save).toBeVisible();
  const top = async () => Math.round((await save.boundingBox())?.y ?? -1);
  const at = await top();
  await save.click();
  await expect(pay.getByRole('alert').first()).toBeVisible();
  expect(await top()).toBe(at);
  await pay.getByLabel('Amount paid').fill('50');
  await pay.getByLabel('Interest part').fill('60');
  await save.click();
  await expect(pay.getByText('The interest part can’t be more than what you paid.')).toBeVisible();
  expect(await top()).toBe(at);
  await pay.getByLabel('Interest part').fill('10');
  expect(await top()).toBe(at);
});

test('Import: a funded_by column creates the loan in the preview and links its rows', async ({ page }) => {
  await setUp(page);
  await page.getByRole('link', { name: 'Records', exact: true }).click();
  await page.getByRole('link', { name: /^Import and/ }).click();
  await page.getByLabel('Choose your spreadsheet').setInputFiles(new URL('./fixtures/opening-lots-funded-by.csv', import.meta.url).pathname);
  const status = page.getByRole('status').filter({ hasText: 'will be created' });
  await expect(status).toContainText('1 loan will be created');
  await expect(status).toContainText('2 lots paid with a loan');
  const add = page.getByRole('button', { name: /add 3 lots/i });
  await expect(add).toBeDisabled();
  await page.getByLabel('Interest rate for HELOC (2 lots)').fill('8.5');
  await expectNoViolations(page);
  await add.click();
  await expect(page.getByText('Added 3 lots, 1 wallet and 1 loan.')).toBeVisible();
  const card = page.getByRole('region', { name: 'Loans' });
  await expect(card).toContainText('HELOC');
  await expect(card).toContainText('Owed$12,600.00');
});

test('Loan settings, removing a payment, closing and reopening', async ({ page }) => {
  await openDemo(page);
  await go(page, `/loans/${DEMO_LOAN_ID}`);
  const theLoan = page.getByRole('region', { name: 'The loan' });
  await page.getByRole('button', { name: 'Loan settings' }).click();
  const settings = page.getByRole('dialog', { name: 'Loan settings' });
  await settings.getByLabel('Name').fill('HELOC');
  await settings.getByText('Advanced').click();
  await settings.getByRole('radio', { name: '360 days' }).click();
  await expectNoViolations(page);
  await settings.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('heading', { name: 'HELOC', level: 1 })).toBeVisible();
  await page.getByRole('button', { name: 'Loan settings' }).click();
  await expect(settings.getByRole('radio', { name: '360 days' })).toBeChecked();
  await settings.getByRole('button', { name: 'Cancel' }).click();
  await expect(settings).toHaveCount(0);
  // The interest-only date opens the settings it is changed in.
  await theLoan.getByRole('button', { name: /^Interest-only until/ }).click();
  await expect(settings.getByLabel('Interest-only until')).toBeVisible();
  await settings.getByRole('button', { name: 'Cancel' }).click();

  // A payment opens like any entry, and can be removed with a reason.
  await page.getByRole('radio', { name: 'Payments · 15' }).click();
  const payments = page.getByRole('region', { name: 'Payments' });
  await payments.getByRole('button', { name: /Nov 15/ }).click();
  const entry = page.getByRole('dialog', { name: 'Loan payment' });
  await expect(entry).toContainText('Interest part');
  await expectNoViolations(page);
  await entry.getByRole('button', { name: 'Remove this payment' }).click();
  const remove = page.getByRole('dialog', { name: 'Remove this payment?' });
  await remove.getByLabel('Why are you removing it?').fill('Logged twice');
  await remove.getByRole('button', { name: 'Remove payment' }).click();
  await expect(payments).toContainText('14 payments');

  // Close this loan lives in Loan settings.
  await page.getByRole('button', { name: 'Loan settings' }).click();
  await settings.getByRole('button', { name: 'Close this loan' }).click();
  await page.getByRole('dialog', { name: 'Close HELOC?' }).getByRole('button', { name: 'Close loan' }).click();
  await expect(page.getByText('This loan is closed.')).toBeVisible();
  // A closed loan has nothing to do: no payment, draw or rate buttons.
  await expect(theLoan.getByRole('button', { name: 'Log payment' })).toHaveCount(0);
  await go(page, '/');
  await expect(page.getByRole('region', { name: 'Loans' })).toHaveCount(0);
  await go(page, `/loans/${DEMO_LOAN_ID}`);
  await page.getByRole('button', { name: 'Reopen this loan' }).click();
  await expect(page.getByText('This loan is closed.')).toHaveCount(0);
});

test('Loan page: Bitcoin held and what it is worth, then "of … bought" once some has left', async ({ page }) => {
  await openDemo(page);
  await go(page, `/loans/${DEMO_LOAN_ID}`);
  const standing = page.getByRole('region', { name: 'Is it paying off?' });
  // The demo's loan purchases are all still held: no "of … bought".
  await expect(standing).toContainText(`Bitcoin held${groupedBtc(expected.heldSats)} BTCWorth ${formatMoney(expected.valueCents ?? 0)}`);
  await expect(standing).not.toContainText(' bought');
  await page.getByRole('button', { name: 'What does paying it off today use?' }).click();
  await expect(standing).toContainText('interest not paid yet, billed or not');
  // The demo pays every statement in full: only the days since the last one are not paid yet.
  await expect(standing).toContainText('not paid yet');

  // Give away a little from a lot the loan paid for.
  await page.getByRole('button', { name: 'Log', exact: true }).first().click();
  const log = page.getByRole('dialog', { name: 'Log' });
  await log.getByRole('tab', { name: 'Gave' }).click();
  await log.getByLabel('Who is it for?').fill('Sam');
  await log.getByLabel('From wallet').selectOption({ label: 'Strike' });
  await log.getByLabel('Amount', { exact: true }).fill('0.001');
  await log.getByRole('radio', { name: 'Pick lots' }).click();
  const list = log.getByRole('list', { name: 'Lots in this wallet' });
  for (const box of await list.getByRole('checkbox').all()) if (await box.isChecked()) await box.uncheck();
  await list.getByRole('listitem').filter({ hasText: 'Home equity line' }).first().getByRole('checkbox').check();
  await log.getByRole('button', { name: 'Review gift' }).click();
  await page.getByRole('dialog').last().getByRole('button', { name: 'Save gift' }).click();
  await page.getByRole('dialog').last().getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await expect(standing).toContainText(`Bitcoin held${groupedBtc(expected.heldSats - 100_000)} BTCWorth `);
  await expect(standing).toContainText(`of ${groupedBtc(expected.boughtSats)} BTC bought`);
  // The purchase it came from: the coins still held of what it bought, and their cost of what it cost.
  await expect(page.getByRole('region', { name: 'Purchases' }).getByRole('list', { name: 'Purchases' })).toContainText(/ held of \d\.\d{4} BTC/);
  await expectNoViolations(page);
});

test('Loan purchases: a long wallet name, a purchase partly given away and Show all never push the figures off the card', async ({ page }) => {
  await openDemo(page);
  // Give away a little from a lot the loan paid for: its row gets the long "held of" line.
  await page.getByRole('button', { name: 'Log', exact: true }).first().click();
  const log = page.getByRole('dialog', { name: 'Log' });
  await log.getByRole('tab', { name: 'Gave' }).click();
  await log.getByLabel('Who is it for?').fill('Sam');
  await log.getByLabel('From wallet').selectOption({ label: 'Strike' });
  await log.getByLabel('Amount', { exact: true }).fill('0.001');
  await log.getByRole('radio', { name: 'Pick lots' }).click();
  const lots = log.getByRole('list', { name: 'Lots in this wallet' });
  for (const box of await lots.getByRole('checkbox').all()) if (await box.isChecked()) await box.uncheck();
  await lots.getByRole('listitem').filter({ hasText: 'Home equity line' }).first().getByRole('checkbox').check();
  await log.getByRole('button', { name: 'Review gift' }).click();
  await page.getByRole('dialog').last().getByRole('button', { name: 'Save gift' }).click();
  await page.getByRole('dialog').last().getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await go(page, '/wallet/wallet-strike');
  await page.getByRole('button', { name: 'Wallet options' }).click();
  await page.getByRole('button', { name: /^Rename/ }).click();
  await page.getByLabel('Name', { exact: true }).fill('Strike long-term savings (business account)');
  await page.getByRole('button', { name: 'Save name' }).click();
  await expect(page.getByRole('heading', { name: 'Strike long-term savings (business account)', level: 1 })).toBeVisible();
  await go(page, `/loans/${DEMO_LOAN_ID}`);
  const card = page.getByRole('region', { name: 'Purchases' });
  await expect(card).toContainText('Strike long-term savings');
  await expect(card).toContainText(/ held of \d\.\d{4} BTC/);
  const show = card.getByRole('button', { name: /^Show all/ });
  if (await show.count()) await show.click();
  // Nothing in the card is wider than the card, and every row's Now is inside it.
  const fits = await card.evaluate((el) => {
    const box = el.getBoundingClientRect();
    return [...el.querySelectorAll('*')].every((c) => c.getBoundingClientRect().right <= box.right + 0.5);
  });
  expect(fits).toBe(true);
});

test('loan page: the "?" by the result lists what is in it, and the list adds up', async ({ page }) => {
  await openDemo(page);
  await go(page, `/loans/${DEMO_LOAN_ID}`);
  const where = page.getByRole('region', { name: 'Is it paying off?' });
  await expect(where.getByRole('list', { name: 'What is in the result' }).or(where.locator('dl[aria-label="What is in the result"]'))).toHaveCount(0);
  await where.getByRole('button', { name: 'What is in this number?' }).click();
  const list = where.locator('dl[aria-label="What is in the result"]');
  // Interest paid and the interest run up since the last payment (an estimate, so ≈): the result is as if settled today.
  await expect(list.getByRole('term')).toHaveText(['Worth now', 'Cost of purchases', 'Interest paid', 'Interest not paid yet', 'Gain or loss after interest']);
  await expect(list.getByRole('definition')).toHaveText([
    formatMoney(expected.valueCents ?? 0),
    `− ${formatMoney(expected.purchasesCostCents)}`,
    `− ${formatMoney(expected.interestOnPurchasesCents)}`,
    `≈ about − ${formatMoney(expected.unpaidInterestOnPurchasesCents)}`,
    `≈ about + ${formatMoney(expected.overallResultCents ?? 0)}`,
  ]);
  expect((expected.valueCents ?? 0) - expected.purchasesCostCents - expected.interestOnPurchasesCents - expected.unpaidInterestOnPurchasesCents).toBe(expected.overallResultCents);
  await expectNoViolations(page);
});

test('interest billed on a statement and not paid yet shows as "of it billed", the figure the lender asks for', async ({ page }) => {
  // Without the Nov 15 payment, October's interest was billed on Oct 31 and not paid; November's has built up since.
  const book = buildDemoBook().entries;
  const nov15 = book.find((e) => e.kind === 'loan-payment' && e.at.startsWith('2026-11-15'));
  if (nov15 === undefined) throw new Error('the demo has no Nov 15 payment');
  const s = loanSummary(replay(book.filter((e) => e.id !== nov15.id)), DEMO_LOAN_ID, DEMO_PRICE_CENTS, DEMO_TODAY);
  if (s === null) throw new Error('the demo has no loan');
  expect(s.accruedBilledThrough).toBe('2026-10-31');
  const billed = s.unpaidBilledInterestCents + s.accruedBilledCents;
  expect(billed).toBeGreaterThan(0);

  await openDemo(page);
  await go(page, `/loans/${DEMO_LOAN_ID}`);
  const standing = page.getByRole('region', { name: 'Is it paying off?' });
  // The demo pays every statement: nothing billed is waiting.
  await expect(standing).not.toContainText('of it billed');
  await page.getByRole('radio', { name: /^Payments/ }).click();
  await page.getByRole('region', { name: 'Payments' }).getByRole('button', { name: /Nov 15/ }).click();
  await page.getByRole('dialog', { name: 'Loan payment' }).getByRole('button', { name: 'Remove this payment' }).click();
  const remove = page.getByRole('dialog', { name: 'Remove this payment?' });
  await remove.getByLabel('Why are you removing it?').fill('Test');
  await remove.getByRole('button', { name: 'Remove payment' }).click();
  await expect(standing).toContainText(`${formatMoney(s.owedNowCents - s.principalOwedCents)} not paid yet`);
  await expect(standing).toContainText(`${formatMoney(billed)} of it billed Oct 31, 2026`);
});

test('the loan says about what a month of interest costs on today\'s balance, and a day under it', async ({ page }) => {
  await openDemo(page);
  await go(page, `/loans/${DEMO_LOAN_ID}`);
  // $4,009.64 owed × 7.75% ÷ 12 = $25.896… a month; ÷ 365 = $0.851… a day.
  expect(expected.monthlyInterestCents).toBe(2590);
  expect(expected.dailyInterestCents).toBe(85);
  const card = page.getByRole('region', { name: 'The loan' });
  const rate = card.getByRole('button', { name: /Rate/ });
  await expect(rate).toContainText('Variable · since Dec 11, 2025');
  await expect(rate).not.toContainText('a day');
  // Screen readers hear "about $25.90", then "about $0.85 a day".
  const month = card.getByRole('listitem').filter({ hasText: 'Monthly interest' });
  await expect(month).toContainText('about $25.90');
  await expect(month).toContainText('Average, on today’s balance≈ about $0.85 a day');
});

test('If you draw more: the slider shows what is owed, the monthly interest, what is left and what it would buy as it moves, and the card keeps its height; More in What if opens Buy with that draw', async ({ page }) => {
  await openDemo(page);
  await go(page, `/loans/${DEMO_LOAN_ID}`);
  // A sheet from the loan card's "Try a draw", so the page shows each figure once.
  await page.getByRole('region', { name: 'The loan' }).getByRole('button', { name: 'Try a draw' }).click();
  const card = page.getByRole('dialog', { name: 'Try a draw' }).getByRole('region', { name: 'If you draw more' });
  const slider = card.getByRole('slider', { name: 'Amount to draw' });
  const box = card.getByLabel('Amount to draw, in dollars');
  await expect(box).toHaveValue('');
  await expect(card).toContainText(`Owed${formatMoney(expected.principalOwedCents)}`);
  await expect(card).toContainText('Would buy—');
  const height = async () => (await card.boundingBox())?.height;
  const atRest = await height();

  // $100 steps: 20 is $2,000 more. Interest on $6,009.64 at 7.75% is $38.81 a month (× 365 ÷ 365 ÷ 12, rounded once).
  await slider.fill('20');
  await expect(box).toHaveValue('2,000');
  expect(await height(), 'the card keeps its height as the slider moves').toBe(atRest);
  // What if › Buy's own numbers for $2,000 of bitcoin paid with this loan.
  const plan = planBuy({ spendCents: 200_000, priceCents: DEMO_PRICE_CENTS, holdings: { sats: 0, costCents: 0, unknownCostSats: 0 }, loan: expected });
  if (!plan.ok || plan.value.loan === null) throw new Error('no plan');
  await expect(card).toContainText(`Would buy≈ about ${groupedBtc(plan.value.sats)} BTC`);
  await expect(card).toContainText(`Break-even≈ about ${formatMoney(expected.breakEvenPriceCents ?? 0)}would be≈ about ${formatMoney(plan.value.loan.breakEven.after ?? 0)}`);
  await expect(card).toContainText(`Owed${formatMoney(expected.principalOwedCents)}would be${formatMoney(expected.principalOwedCents + 200_000)}`);
  await expect(card).toContainText('Monthly interest≈ about $25.90would be≈ about $38.81');
  await expect(card).toContainText(`Available${formatMoney(expected.availableCreditCents ?? 0)}would be${formatMoney((expected.availableCreditCents ?? 0) - 200_000)}`);
  await expectNoViolations(page);

  // The last step is all of it, to the cent.
  await slider.fill(String(Math.ceil((expected.availableCreditCents ?? 0) / 100_00)));
  await expect(box).toHaveValue(formatMoney(expected.availableCreditCents ?? 0).slice(1));
  await expect(card).toContainText(`Available${formatMoney(expected.availableCreditCents ?? 0)}would be$0.00`);
  expect(await height()).toBe(atRest);

  await slider.fill('0');
  await expect(card).toContainText('Would buy—');

  // An exact amount can be typed; the slider follows, and the box follows the slider.
  await box.fill('2345.67');
  await expect(card).toContainText(`Owed${formatMoney(expected.principalOwedCents)}would be${formatMoney(expected.principalOwedCents + 234_567)}`);
  await expect(slider).toHaveValue('23');
  expect(await height(), 'typing keeps the height too').toBe(atRest);
  await slider.fill('0');
  await expect(box).toHaveValue('');
  // Super large amounts fit: the box has its own row, as wide as the card. More than is available counts as all of it.
  await box.fill('123456789.99');
  const boxWidth = (await box.boundingBox())?.width ?? 0;
  expect(await box.evaluate((el: HTMLInputElement) => el.scrollWidth), 'the whole amount fits').toBeLessThanOrEqual(Math.ceil(boxWidth));
  await box.blur();
  await expect(box).toHaveValue(new Intl.NumberFormat('en-US', { minimumFractionDigits: 2 }).format((expected.availableCreditCents ?? 0) / 100));
  await slider.fill('0');

  await slider.fill('20');
  await card.getByRole('link', { name: 'More in What if' }).click();
  await expect(page).toHaveURL(/\/what-if\?mode=buy&loan=.*&spend=2000\.00/);
  await expect(page.getByLabel('Spend')).toHaveValue('2,000.00');
  await expect(page.getByLabel('Paid with')).toHaveValue(DEMO_LOAN_ID);
  await expect(page.getByText('$38.81 a month')).toBeVisible();
});

test('Break-even ahead: hover or drag along the line to read the break-even for the day it is paid off; it ends at the card’s break-even by then', async ({ page }) => {
  const state = replay(buildDemoBook().entries);
  const path = breakEvenPath(state, DEMO_LOAN_ID, DEMO_PRICE_CENTS, DEMO_TODAY);
  const end = interestOnlyEnd(state, DEMO_LOAN_ID, DEMO_PRICE_CENTS, DEMO_TODAY);
  if (path === null || end === null || end.breakEvenThenCents === null) throw new Error('the demo has no break-even ahead');
  const dollars = (cents: number) => formatMoney(Math.ceil(cents / 100) * 100, { precision: 'dollars' });
  expect(path.at(-1)?.cents).toBe(end.breakEvenThenCents);
  await openDemo(page);
  await go(page, `/loans/${DEMO_LOAN_ID}`);
  const ahead = page.getByRole('region', { name: 'Is it paying off?' }).getByRole('region', { name: 'Break-even ahead' });
  const readout = ahead.getByTestId('break-even-readout');
  // At rest: the end, the same figure as "Break-even by then".
  await expect(readout).toContainText(`Break-even if paid off Jun 30, 2035≈ about ${dollars(end.breakEvenThenCents)}`);
  await expect(ahead).toContainText('At today’s rateInterest only');
  await expect(ahead).toContainText('Price now');
  // Hover along it: an earlier day, a lower break-even.
  const line = ahead.getByRole('slider', { name: 'Break-even by the day it is paid off' });
  await line.scrollIntoViewIfNeeded();
  const box = await line.boundingBox();
  if (box === null) throw new Error('no line');
  await page.mouse.move(box.x + 0.5, box.y + box.height / 2);
  const today = path[0];
  if (today === undefined) throw new Error('no first point');
  // Today: the gauge's own figure, to the cent, never a second way of showing it.
  expect(today.cents).toBe(expected.breakEvenPriceCents);
  const approx = expected.overallResultEstimated ? '≈ about ' : '';
  await expect(readout).toContainText(`Break-even if paid off today${approx}${formatMoney(today.cents)}`);
  const card = await page.getByRole('region', { name: 'Is it paying off?' }).innerText();
  // The gauge and the readout: the same text, twice.
  expect(card.split(formatMoney(today.cents)).length - 1).toBe(2);
  // The demo's price is above today's break-even.
  await expect(readout).toContainText('Today’s price covers it');
  // The keyboard walks it a month at a time.
  await line.focus();
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowRight');
  const next = path[1];
  if (next === undefined) throw new Error('no second point');
  await expect(line).toHaveAttribute('aria-valuenow', '1');
  expect(await line.getAttribute('aria-valuetext')).toContain(`If paid off ${shortDate(next.date)}: break-even about ${dollars(next.cents)}`);
  await expectNoViolations(page);
  // Hide amounts: the figures and today's price line go.
  await page.getByRole('button', { name: 'Hide amounts' }).first().click();
  await expect(readout).toContainText('$•••••');
  await expect(ahead).not.toContainText('Price now');
});

test('Can you keep it?: the engine’s figures for the demo, steadiness sets the savings to aim for, the bills sheet starts from what was saved, and Hide amounts masks it', async ({ page }) => {
  const state = replay(buildDemoBook().entries);
  const h = household(state, DEMO_TODAY);
  const end = interestOnlyEnd(state, DEMO_LOAN_ID, DEMO_PRICE_CENTS, DEMO_TODAY);
  if (h === null || end === null || h.debtToIncomeBp === null || h.cushionTenths === null || end.breakEvenThenCents === null || end.growthPerYearTenths === null) throw new Error('the demo has no household numbers or loan end');
  // ($2,600 + $25.90) ÷ $10,833.33 = 24.24% → 25%; $31,000 ÷ ($7,200 + $25.90) = 4.29 months → 4.2.
  expect(Math.ceil(h.debtToIncomeBp / 100)).toBe(25);
  expect(h.cushionTenths).toBe(42);
  await openDemo(page);
  await go(page, `/loans/${DEMO_LOAN_ID}`);
  const card = page.getByRole('region', { name: 'Can you keep it?' });
  await expect(card).toContainText('Debt payments25% of incomeGuideline: 36% or less');
  await expect(card).toContainText('Savings cover4.2 months of billsAn “okay” income wants 6');
  await expect(card).toContainText('All dueJun 30, 2035');
  await expect(card).toContainText(`If you refinance≈ about ${formatMoney(Math.ceil(end.paymentThenCents / 100) * 100, { precision: 'dollars' })} a month20 years at today’s rateIf a lender approves25% of income`);
  const g = end.growthPerYearTenths;
  await expect(card).toContainText(`Break-even by then≈ about ${formatMoney(Math.ceil(end.breakEvenThenCents / 100) * 100, { precision: 'dollars' })}With interest to 2035Before tax${Math.floor(g / 10)}.${g % 10}% a year from today`);
  await expectNoViolations(page);

  await card.getByRole('radio', { name: 'Steady' }).click();
  await expect(card).toContainText('Enough · a “steady” income wants 3');
  await expect(card.getByRole('radio', { name: 'Steady' })).toHaveAttribute('aria-checked', 'true');

  await card.getByRole('button', { name: /Income, bills and savings\s*Nov 20, 2026/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Income, bills and savings' });
  // Income is not typed here: it is Settings' $130,000 a year ÷ 12.
  await expect(sheet.getByRole('link', { name: /Income before tax, per month\s*From Settings: change it there\s*\$10,833\.33/ })).toHaveAttribute('href', '/settings#taxes');
  await expect(sheet.getByLabel('Other debt payments, per month')).toHaveValue('2,600.00');
  await expect(sheet.getByLabel('Everything else you must pay, per month')).toHaveValue('4,600.00');
  // The loan tracked here is added, not typed: $2,600 + $4,600 + $25.90.
  await expect(sheet).toContainText('+ Home equity lineAdded for you$25.90');
  await expect(sheet).toContainText('Debt payments in all$2,625.90');
  await expect(sheet).toContainText('All bills, per monthDebt payments in all + everything else$7,225.90');
  await expectNoViolations(page);
  await sheet.getByLabel('Everything else you must pay, per month').fill('0');
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(sheet).toContainText('This can’t be $0.');
  await sheet.getByLabel('Everything else you must pay, per month').fill('5600');
  await expect(sheet).toContainText('All bills, per monthDebt payments in all + everything else$8,225.90');
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(sheet).toBeHidden();
  // $31,000 ÷ $8,225.90 = 3.77 months → 3.7, dated today.
  await expect(card).toContainText('Savings cover3.7 months of bills');
  await expect(card).toContainText(`Income, bills and savings${new Date(`${DEMO_TODAY}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })}`);

  await page.getByRole('button', { name: 'Hide amounts' }).click();
  await expect(card).toContainText('Debt payments••% of income');
  await expect(card).toContainText('Savings cover•.• months of bills');
  await expect(card).toContainText('With interest to 2035Before tax••% a year from today');
});
