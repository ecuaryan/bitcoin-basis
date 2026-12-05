import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { go } from './helpers.ts';

async function demo(page: Page): Promise<void> {
  await page.addInitScript(() => window.localStorage.setItem('bb.hide', '0'));
  await page.goto('/');
  await page.getByRole('button', { name: 'Try the demo' }).click();
  await expect(page.getByText('All your Bitcoin is worth', { exact: true })).toBeVisible();
}

async function openLog(page: Page, tab: string): Promise<void> {
  await page.getByRole('button', { name: 'Log', exact: true }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Log' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('tab', { name: tab }).click();
}

async function axeClean(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations, JSON.stringify(results.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) })))).toEqual([]);
}

const dialog = (page: Page) => page.getByRole('dialog').last();

test('log a buy: review shows no tax, saving raises the total', async ({ page }) => {
  await demo(page);
  await openLog(page, 'Bought');
  const d = dialog(page);
  await d.getByLabel('Amount', { exact: true }).fill('0.01');
  await d.getByLabel('Total paid, including fees').fill('750');
  await axeClean(page);
  await d.getByRole('button', { name: 'Save purchase' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText('2.1100 0000 BTC')).toBeVisible();
});

test('log a move with a network fee', async ({ page }) => {
  await demo(page);
  await openLog(page, 'Moved');
  const d = dialog(page);
  await d.getByLabel('From', { exact: true }).selectOption({ label: 'Strike' });
  await d.getByLabel('To', { exact: true }).selectOption({ label: 'Cold storage' });
  await d.getByLabel('Amount that arrives').fill('0.01');
  await d.getByLabel('Network fee in sats (optional)').fill('1500');
  await axeClean(page);
  await d.getByRole('button', { name: 'Save move' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('Moved: "Add a wallet…" only where coins arrive; the fee value fills in from the price; the first error comes into view', async ({ page }) => {
  await demo(page);
  await openLog(page, 'Moved');
  const d = dialog(page);
  await expect(d.getByLabel('From', { exact: true }).locator('option', { hasText: 'Add a wallet…' })).toHaveCount(0);
  await expect(d.getByLabel('To', { exact: true }).locator('option', { hasText: 'Add a wallet…' })).toHaveCount(1);
  await d.getByLabel('From', { exact: true }).selectOption({ label: 'Strike' });
  await d.getByLabel('To', { exact: true }).selectOption({ label: 'Cold storage' });
  await d.getByLabel('Amount that arrives').fill('0.01');
  await d.getByLabel('Network fee in sats (optional)').fill('1500');
  // 1,500 sats at the demo price ($94,812.40) is $1.42, filled in and editable.
  await expect(d.getByLabel('Fee worth in dollars')).toHaveValue('1.42');
  await expect(d).toContainText('From the demo price at $94,812.40 per BTC at that time.');
  // A bad fee: the error is on the fee, scrolled into view above the pinned Save button, with the cursor in it.
  await d.getByLabel('Network fee in sats (optional)').fill('15.5');
  await d.getByRole('button', { name: 'Save move' }).click();
  const fee = d.getByLabel('Network fee in sats (optional)');
  await expect(d.getByText('Enter the fee as whole sats, like 2000.')).toBeVisible();
  await expect(fee).toBeFocused();
  const save = await d.getByRole('button', { name: 'Save move' }).boundingBox();
  const err = await d.getByText('Enter the fee as whole sats, like 2000.').boundingBox();
  expect(save).not.toBeNull();
  expect(err).not.toBeNull();
  if (save !== null && err !== null) expect(err.y + err.height).toBeLessThanOrEqual(save.y);
  await axeClean(page);
});

test('sell with hand-picked coins saves the pick', async ({ page }) => {
  await demo(page);
  await openLog(page, 'Sold');
  const d = dialog(page);
  await d.getByLabel('From wallet').selectOption({ label: 'Strike' });
  await d.getByLabel('Amount', { exact: true }).fill('0.002');
  await d.getByRole('radio', { name: 'Pick lots' }).click();
  await d.getByRole('checkbox').nth(1).check();
  await d.getByRole('button', { name: 'Review sale' }).click();
  await expect(d.getByText('Taxable gain')).toBeVisible();
  await expect(d.getByRole('region', { name: 'Lots used' })).toContainText('(1)');
  await axeClean(page);
  await d.getByRole('button', { name: 'Save sale' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('selling from self-custody is refused and offers a prepare-a-sale move', async ({ page }) => {
  await demo(page);
  await openLog(page, 'Sold');
  const d = dialog(page);
  await d.getByLabel('From wallet').selectOption({ label: 'Cold storage' });
  await d.getByLabel('Amount', { exact: true }).fill('0.001');
  await expect(d.getByText('Coins in self-custody cannot be sold directly')).toBeVisible();
  await d.getByRole('button', { name: 'Prepare a sale' }).click();
  await expect(d.getByText('Preparing a sale')).toBeVisible();
  await d.getByLabel('To (an exchange)').selectOption({ label: 'Strike' });
  await d.getByRole('button', { name: 'Save move, then sell' }).click();
  // Now on the sale form for the moved coins.
  await expect(d.getByLabel('From wallet')).toHaveValue('wallet-strike');
  await expect(d.getByLabel('Amount', { exact: true })).toHaveValue('0.0010 0000');
});

test('gift to a person shows the gift note; charity gift shows the CPA note', async ({ page }) => {
  await demo(page);
  await openLog(page, 'Gave');
  let d = dialog(page);
  await d.getByLabel('Who is it for?').fill('Sam');
  await d.getByLabel('From wallet').selectOption({ label: 'Strike' });
  await d.getByLabel('Amount', { exact: true }).fill('0.001');
  await d.getByRole('button', { name: 'Review gift' }).click();
  await expect(d.getByRole('region', { name: 'Gift note' })).toBeVisible();
  await axeClean(page);
  await d.getByRole('button', { name: 'Save gift' }).click();
  await expect(d.getByText('Gift saved')).toBeVisible();
  await expect(d.getByRole('link', { name: 'Open to print' })).toBeVisible();
  await d.getByRole('button', { name: 'Done' }).click();

  await openLog(page, 'Gave');
  d = dialog(page);
  await d.getByRole('radio', { name: 'A charity or church' }).click();
  await d.getByLabel('Charity or church').fill('Hope Church');
  await d.getByLabel('From wallet').selectOption({ label: 'Strike' });
  await d.getByLabel('Amount', { exact: true }).fill('0.001');
  await d.getByRole('button', { name: 'Review gift' }).click();
  await expect(d.getByText('Confirm with your CPA').first()).toBeVisible();
  await expect(d.getByText('lower of cost and value')).toBeVisible();
  await d.getByRole('button', { name: 'Save gift' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('confirm a balance: yes, then no with a different number', async ({ page }) => {
  await demo(page);
  await go(page, '/wallet/wallet-strike');
  await expect(page.getByRole('heading', { name: 'Strike', level: 1 })).toBeVisible();
  await expect(page.getByText('0.4200 0000 BTC').first()).toBeVisible();
  const card = page.getByRole('region', { name: 'Does it match?' });
  await expect(card).toContainText('Does Strike show 0.4200 0000 BTC?');
  await card.getByRole('button', { name: 'Yes' }).click();
  await expect(page.getByText('Confirmed. Strike matches.')).toBeVisible();
  await expect(card.getByText('Confirmed today', { exact: true })).toBeVisible();
  await expect(card.getByLabel('What Strike shows')).toHaveCount(0);
  await card.getByRole('button', { name: "No, it's different" }).click();
  const box = card.getByLabel('What Strike shows');
  await expect(box).toBeFocused();
  await box.fill('0.4265');
  await card.getByRole('button', { name: 'Check', exact: true }).click();
  await expect(page.getByText(/Strike shows .* more\./)).toBeVisible();
  await expect(card.getByRole('button', { name: /^Log the missing 0\.0065 0000 BTC/ })).toBeVisible();
  await expect(card.getByRole('button', { name: 'Save anyway' })).toHaveCount(0);
  await axeClean(page);
});

test('mismatch: wallet shows more, so ask Bought or Received with the amount filled in; Not now saves nothing', async ({ page }) => {
  await demo(page);
  await go(page, '/wallet/wallet-strike');
  const card = page.getByRole('region', { name: 'Does it match?' });
  const entries = page.getByRole('region', { name: 'Entries' });
  await expect(entries.getByRole('listitem').first()).toBeVisible();
  const before = await entries.getByRole('listitem').count();
  await card.getByRole('button', { name: "No, it's different" }).click();
  await card.getByLabel('What Strike shows').fill('0.4265');
  await card.getByRole('button', { name: 'Check', exact: true }).click();
  await card.getByRole('button', { name: /^Log the missing/ }).click();
  await expect(card.getByRole('button', { name: 'Bought' })).toBeVisible();
  await expect(card.getByRole('button', { name: 'Sold or spent' })).toHaveCount(0);
  await axeClean(page);
  await card.getByRole('button', { name: 'Received' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('tab', { name: 'Received', selected: true })).toBeVisible();
  await expect(dialog.getByLabel('Amount', { exact: true })).toHaveValue('0.0065 0000');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await card.getByRole('button', { name: 'Not now' }).click();
  await expect(card.getByRole('button', { name: /^Log the missing/ })).toHaveCount(0);
  await expect(entries.getByRole('listitem')).toHaveCount(before);
});

test('mismatch: wallet shows less, so ask what happened; each answer opens with the amount', async ({ page }) => {
  await demo(page);
  await go(page, '/wallet/wallet-strike');
  const card = page.getByRole('region', { name: 'Does it match?' });
  await card.getByRole('button', { name: "No, it's different" }).click();
  await card.getByLabel('What Strike shows').fill('0.41');
  await card.getByRole('button', { name: 'Check', exact: true }).click();
  await card.getByRole('button', { name: /^Log the missing 0\.0100 0000 BTC/ }).click();
  await expect(card.getByRole('button', { name: 'Bought' })).toHaveCount(0);
  await card.getByRole('button', { name: 'Moved to another wallet' }).click();
  let dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('tab', { name: 'Moved', selected: true })).toBeVisible();
  await expect(dialog.getByLabel('Amount that arrives')).toHaveValue('0.0100 0000');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await card.getByRole('button', { name: 'Sold or spent' }).click();
  dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('tab', { name: 'Sold or spent', selected: true })).toBeVisible();
  await expect(dialog.getByLabel('Amount', { exact: true })).toHaveValue('0.0100 0000');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await card.getByRole('button', { name: 'Lost or stolen' }).click();
  dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('How much was lost or stolen')).toHaveValue('0.0100 0000');
  await axeClean(page);
});

test('confirming the same balance again does not add another entry, and checks never show as entries', async ({ page }) => {
  await demo(page);
  await go(page, '/wallet/wallet-strike');
  const card = page.getByRole('region', { name: 'Does it match?' });
  const entries = page.getByRole('region', { name: 'Entries' });
  await expect(entries.getByRole('listitem').first()).toBeVisible();
  await expect(entries.getByText('Balance confirmed')).toHaveCount(0);
  const before = await entries.getByRole('listitem').count();
  await card.getByRole('button', { name: 'Yes' }).click();
  await expect(page.getByText('Confirmed. Strike matches.')).toBeVisible();
  await card.getByText('History').click();
  const days = card.getByRole('listitem');
  const after1 = await days.count();
  expect(after1).toBeGreaterThan(0);
  await expect(days.first()).toContainText('Matched');
  await card.getByRole('button', { name: 'Yes' }).click();
  await card.getByRole('button', { name: 'Yes' }).click();
  await expect(card.getByText('Confirmed today', { exact: true })).toBeVisible();
  await expect(days).toHaveCount(after1);
  await expect(entries.getByRole('listitem')).toHaveCount(before);
  await expect(entries.getByText('Balance confirmed')).toHaveCount(0);
  await axeClean(page);
});

test('freeze a wallet, log a payout, close it out', async ({ page }) => {
  await demo(page);
  await go(page, '/wallet/wallet-cold');
  await page.getByRole('button', { name: 'Wallet options' }).click();
  await page.getByRole('button', { name: /Platform frozen or failed/ }).click();
  await page.getByRole('button', { name: 'Review', exact: true }).click();
  await axeClean(page);
  await page.getByRole('button', { name: 'Mark frozen' }).click();
  await expect(page.getByText(/FROZEN SINCE/)).toBeVisible();
  // On Holdings it is listed after the total, not counted.
  await go(page, '/');
  await expect(page.getByRole('region', { name: 'Wallets' }).getByRole('list', { name: 'Frozen wallets, not counted' })).toContainText('Cold storage');
  await go(page, '/wallet/wallet-cold');

  await page.getByRole('button', { name: 'Log a payout' }).click();
  const d = dialog(page);
  await d.getByLabel('Amount', { exact: true }).fill('0.001');
  await d.getByLabel('Wallet it arrived in').selectOption({ label: 'Strike' });
  await d.getByRole('button', { name: 'Review payout' }).click();
  await expect(d.getByText('No tax yet')).toBeVisible();
  await d.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.getByRole('button', { name: 'Review and close out' }).click();
  const c = dialog(page);
  await expect(c.getByText('IF YOU CLOSE IT OUT')).toBeVisible();
  await c.getByLabel('Why are you closing it out?').fill('The platform plan took effect');
  await c.getByRole('button', { name: 'Review and close out' }).click();
  await expect(c.getByText('Capital loss')).toBeVisible();
  await expect(c.getByText('Confirm with your CPA').first()).toBeVisible();
  await axeClean(page);
  await c.getByRole('button', { name: 'Close out wallet' }).click();
  await expect(page.getByText('Closed out', { exact: true }).first()).toBeVisible();
});

test('lost or stolen coins are flagged for the CPA', async ({ page }) => {
  await demo(page);
  await go(page, '/wallet/wallet-strike');
  await page.getByRole('button', { name: 'Wallet options' }).click();
  await page.getByRole('button', { name: /Coins lost or stolen/ }).click();
  const d = dialog(page);
  await d.getByLabel('How much was lost or stolen').fill('0.001');
  await d.getByRole('button', { name: 'Review', exact: true }).click();
  await expect(d.getByText('No deduction recorded')).toBeVisible();
  await d.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('edit an entry needs a reason; closed years are locked', async ({ page }) => {
  await demo(page);
  await openLog(page, 'Bought');
  let d = dialog(page);
  await d.getByLabel('Amount', { exact: true }).fill('0.002');
  await d.getByLabel('Total paid, including fees').fill('150');
  await d.getByRole('button', { name: 'Save purchase' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await go(page, '/wallet/wallet-strike');
  const entries = page.getByRole('region', { name: 'Entries' });
  await entries.getByRole('button', { name: /^Bought/ }).first().click();
  // 0.002 BTC for $150: $75,000 per BTC.
  await expect(page.getByRole('dialog')).toContainText(/Cost per BTC\s*\$75,000\.00/);
  await page.getByRole('dialog').getByRole('button', { name: 'Edit purchase', exact: true }).click();
  d = dialog(page);
  await expect(d.getByRole('heading', { name: 'Edit this purchase' })).toBeVisible();
  await d.getByLabel('Amount', { exact: true }).fill('0.003');
  await d.getByRole('button', { name: 'Review change' }).click();
  await d.getByRole('button', { name: 'Save purchase' }).click();
  await expect(d.getByText('Say why you are changing this.')).toBeVisible();
  await d.getByLabel('Why are you changing it?').fill('Typo in the amount');
  await d.getByRole('button', { name: 'Save purchase' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(entries.getByText('Edited', { exact: true }).first()).toBeVisible();

  // Close 2025, then a 2025 entry says it is locked and offers no Edit or Remove.
  await go(page, '/tax?year=2025');
  await page.getByRole('button', { name: /Close 2025 once/ }).click();
  await page.getByRole('dialog', { name: 'Close 2025?' }).getByRole('button', { name: 'Close 2025' }).click();
  await expect(page.getByText('2025 is closed', { exact: true })).toBeVisible();
  await go(page, '/wallet/wallet-strike');
  const more = page.getByRole('button', { name: /^Show all \d+ entries/ });
  const target = entries.getByRole('button', { name: /^Bought.*, 2025/ }).first();
  // The list renders after the book loads: wait for either the 2025 row or the "Show all" button.
  await expect(target.or(more).first()).toBeVisible();
  if (!(await target.isVisible()) && (await more.count()) > 0) await more.click();
  await target.click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByText(/Locked: 2025 is closed/)).toBeVisible();
  await expect(sheet.getByRole('button', { name: /^(Edit|Remove)/ })).toHaveCount(0);
});

test('add a wallet from the log form', async ({ page }) => {
  await demo(page);
  await openLog(page, 'Bought');
  const d = dialog(page);
  await d.getByLabel('Wallet', { exact: true }).selectOption({ label: 'Add a wallet…' });
  const add = page.getByRole('dialog', { name: 'Add a wallet' });
  await add.getByLabel('Name').fill('Kraken');
  await axeClean(page);
  await add.getByRole('button', { name: 'Add wallet' }).click();
  await expect(page.getByRole('dialog', { name: 'Log' }).getByLabel('Wallet', { exact: true })).toHaveValue(/kraken/);
});

test('double-clicking Save on a purchase logs it once', async ({ page }) => {
  await demo(page);
  await openLog(page, 'Bought');
  const d = dialog(page);
  await d.getByLabel('Amount', { exact: true }).fill('0.01');
  await d.getByLabel('Total paid, including fees').fill('750');
  // Two clicks on the same button in the same instant, as a double tap on a slow connection would.
  await d.getByRole('button', { name: 'Save purchase' }).evaluate((b: HTMLButtonElement) => {
    b.click();
    b.click();
  });
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // All Bitcoin 3.7167 2105 + 0.01 once, not twice.
  await expect(page.getByText('2.1100 0000 BTC')).toBeVisible();
  await expect(page.getByText('3.7367 2105 BTC')).toHaveCount(0);
});

test('the Log sheet footer button stays put across tabs and from form to review', async ({ page }) => {
  await demo(page);
  await openLog(page, 'Bought');
  const d = dialog(page);
  const footer = d.locator('button[type="submit"]').last();
  const y = async () => (await footer.boundingBox())?.y ?? -1;
  const panelBox = async () => (await d.boundingBox())?.height ?? -1;
  const y0 = await y();
  const h0 = await panelBox();
  expect(y0).toBeGreaterThan(0);
  for (const tab of ['Received', 'Moved', 'Sold', 'Gave', 'Bought']) {
    await d.getByRole('tab', { name: tab }).click();
    expect(await y(), `footer on ${tab}`).toBe(y0);
    expect(await panelBox(), `height on ${tab}`).toBe(h0);
  }
  // Form to review (Sold has a review step).
  await d.getByRole('tab', { name: 'Sold' }).click();
  await d.getByLabel('From wallet').selectOption({ label: 'Strike' });
  await d.getByLabel('Amount', { exact: true }).fill('0.002');
  await footer.click();
  await expect(d.getByRole('heading', { name: 'Log your sale' })).toBeVisible();
  expect(await y(), 'footer on review').toBe(y0);
  expect(await panelBox(), 'height on review').toBe(h0);
});

test('Bitcoin back on a purchase: not income, listed apart on Tax season, its value its cost', async ({ page }) => {
  await demo(page);
  await openLog(page, 'Received');
  const d = dialog(page);
  await d.getByRole('radio', { name: 'Cash back' }).click();
  await expect(d).toContainText('Not income: a discount on what you bought.');
  await d.getByLabel('Amount', { exact: true }).fill('0.0001');
  await d.getByLabel('What you bought (optional)').fill('Coffee');
  await axeClean(page);
  await d.getByRole('button', { name: 'Review cash back' }).click();
  await expect(dialog(page)).toContainText('Not income');
  await expect(dialog(page)).toContainText('Bitcoin back on a purchase');
  await expect(dialog(page)).toContainText('If the provider sends a 1099 for it, log it as income instead.');
  await expect(dialog(page).getByText('Confirm with your CPA')).toHaveCount(0);
  await dialog(page).getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await go(page, '/tax?year=2026');
  await expect(page.getByRole('region', { name: 'Bitcoin back on purchases' })).toContainText('Coffee');
  // Income is unchanged: the demo's promo sats only.
  await expect(page.getByRole('region', { name: 'Income received' })).toContainText('$45.87');
  await expect(page.getByRole('region', { name: 'Income received' })).not.toContainText('Coffee');
  await axeClean(page);
});

test('Paste puts the copied amount in the box, in the unit it was written in', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await demo(page);
  await openLog(page, 'Bought');
  const d = page.getByRole('dialog', { name: 'Log' });
  const box = d.getByLabel('Amount', { exact: true });
  const copy = (text: string) => page.evaluate((t) => navigator.clipboard.writeText(t), text);

  await copy('0.00123456 BTC');
  await d.getByRole('button', { name: 'Paste' }).click();
  await expect(box).toHaveValue('0.0012 3456');
  await expect(d.getByRole('button', { name: 'BTC', exact: true })).toHaveAttribute('aria-pressed', 'true');

  await copy('12,345 sats');
  await d.getByRole('button', { name: 'Paste' }).click();
  await expect(box).toHaveValue('12,345');
  await expect(d.getByRole('button', { name: 'sats', exact: true })).toHaveAttribute('aria-pressed', 'true');

  await copy('no amount here');
  await d.getByRole('button', { name: 'Paste' }).click();
  await expect(d).toContainText('No amount on the clipboard.');
  await expect(box).toHaveValue('12,345');
});

test('the + button on a wallet page starts with that wallet, except where coins are not bought', async ({ page }) => {
  await demo(page);
  const plus = page.getByRole('button', { name: 'Log', exact: true }).first();
  const d = page.getByRole('dialog', { name: 'Log' });
  const close = async () => {
    await d.getByRole('button', { name: 'Close' }).click();
    await expect(d).toHaveCount(0);
  };

  await go(page, '/wallet/wallet-retirement');
  await plus.click();
  await expect(d.getByRole('tab', { name: 'Bought' })).toHaveAttribute('aria-selected', 'true');
  await expect(d.getByLabel('Wallet', { exact: true })).toHaveValue('wallet-retirement');
  await close();

  // Self-custody: coins arrive by a move, so it starts on the usual exchange as anywhere else.
  await go(page, '/wallet/wallet-cold');
  await plus.click();
  await expect(d.getByLabel('Wallet', { exact: true })).toHaveValue('wallet-strike');
  await close();

  await go(page, '/');
  await plus.click();
  await expect(d.getByLabel('Wallet', { exact: true })).toHaveValue('wallet-strike');
});
