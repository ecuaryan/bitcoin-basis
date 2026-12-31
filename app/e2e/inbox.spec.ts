import { expect, test, type Page } from '@playwright/test';
import { goSecurity, setUp } from './fake.ts';
import { expectNoViolations } from './helpers.ts';

/** Entries sent for review: pair a sender, review what it sent, save it or not, turn it off. Made-up data. */

const tz = 'America/Denver';
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const step = {
  buy: { kind: 'buy', wallet: 'exchange a', at: '2026-03-02T18:00:00Z', tz, sats: 200_000, costCents: 12_000 },
  move: { kind: 'move', from: 'Exchange A', to: 'Exchange B', at: '2026-03-02T18:05:00Z', tz, sats: 200_000, feeSats: 0, feeValueCents: 0, coins: { step: 0 } },
  sam: { kind: 'give', wallet: 'Exchange B', at: '2026-03-02T18:10:00Z', tz, sats: 100_000, valueCents: 6_010, to: 'person', recipient: 'Sam', coins: { step: 1 }, note: 'Birthday' },
  kim: { kind: 'give', wallet: 'Exchange B', at: '2026-03-02T18:11:00Z', tz, sats: 100_000, valueCents: 5_990, to: 'person', recipient: 'Kim', coins: { step: 1 } },
};
const proposal = (n: number, steps: object[], title = 'A purchase and two gifts') => ({ v: 1, id: id(n), createdAt: '2026-03-02T19:00:00Z', title, source: 'Two emails', steps });

/** Two wallets, and older, cheaper coins in the first. */
async function book(page: Page) {
  await page.evaluate(async (zone) => {
    const at = '2021-01-05T12:00:00Z';
    await window.__bbFake?.vault.store.append([
      { id: 'w1', kind: 'wallet', at, tz: zone, wallet: 'W1', name: 'Exchange A', type: 'exchange', defaultProof: 'Email receipt' },
      { id: 'w2', kind: 'wallet', at, tz: zone, wallet: 'W2', name: 'Exchange B', type: 'exchange', defaultProof: '' },
      { id: 'old', kind: 'buy', at: '2021-01-06T12:00:00Z', tz: zone, wallet: 'W1', sats: 500_000, costCents: 5_000, tier: 'documented' },
    ]);
  }, tz);
}

async function pairUi(page: Page, label = 'Claude', shot?: (name: string) => string) {
  await goSecurity(page);
  const code = await page.evaluate(async (l) => (await window.__bbFake?.newSender(l))?.pairingCode ?? '', label);
  await page.getByRole('button', { name: 'Add a sender' }).click();
  const sheet = page.getByRole('dialog', { name: 'Add a sender' });
  await sheet.getByLabel('Pairing code from the sender').fill('hello');
  await sheet.getByRole('button', { name: 'Continue' }).click();
  await expect(sheet.getByText('That is not a pairing code. It starts with bbpair1.')).toBeVisible();
  await sheet.getByLabel('Pairing code from the sender').fill(code);
  await sheet.getByRole('button', { name: 'Continue' }).click();
  await expect(sheet.getByText(`Let “${label}” send you entries?`)).toBeVisible();
  await expectNoViolations(page);
  if (shot !== undefined) await page.screenshot({ path: shot('allow.png') });
  await sheet.getByRole('button', { name: 'Allow' }).click();
  const confirmation = await sheet.getByLabel('Confirmation code').innerText();
  await expectNoViolations(page);
  if (shot !== undefined) await page.screenshot({ path: shot('code.png') });
  expect(await page.evaluate(([l, c]) => { const f = window.__bbFake; return f?.senders[l as string]?.confirm(f.server, c as string); }, [label, confirmation])).toBe(true);
  await sheet.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByText(/^Can send since /)).toBeVisible();
}

/** Send, then let the app look (as its next sync would). */
async function send(page: Page, value: object, label = 'Claude'): Promise<number | undefined> {
  return page.evaluate(async ([l, v]) => {
    const f = window.__bbFake;
    const status = await f?.senders[l as string]?.send(f.server, v);
    await new Promise((r) => setTimeout(r, 5));
    await f?.vault.sync();
    return status;
  }, [label, value] as const);
}
const home = (page: Page) => page.getByRole('link', { name: 'Holdings' }).first().click();
const saved = (page: Page) => page.evaluate(async () => (await window.__bbFake?.vault.store.list())?.filter((e) => e.note?.includes('Sent for review')).map((e) => [e.kind, e.at]));

test('pair, review four entries, save them all; the same ones again are not shown', async ({ page }, info) => {
  await setUp(page);
  await book(page);
  await pairUi(page, 'Claude', (n) => info.outputPath(n));
  await home(page);
  await expect(page.getByRole('region', { name: 'Entries to review' })).toHaveCount(0);
  expect(await send(page, proposal(1, [step.buy, step.move, step.sam, step.kim], 'Nothing to see here'))).toBe(201);

  const card = page.getByRole('region', { name: 'Entries to review' });
  await expect(card).toContainText('Claude sent 4 entries to review');
  await expect(card).toContainText('1 purchase, 1 move, 2 gifts');
  // The sender's own words are not the headline.
  await expect(card).not.toContainText('Nothing to see here');
  await expectNoViolations(page);
  await page.screenshot({ path: info.outputPath('home.png') });
  await card.getByRole('button', { name: /Review/ }).click();

  const sheet = page.getByRole('dialog', { name: / from Claude$/ });
  await expect(sheet.getByRole('list', { name: 'All of them' }).getByRole('listitem')).toHaveCount(4);
  // Everything it would save is on the first screen.
  await expect(sheet.getByRole('list', { name: 'All of them' }).getByRole('listitem').last()).toBeInViewport({ ratio: 1 });
  const section = (name: string) => sheet.getByRole('region', { name });
  await expect(section('1. Purchase')).toContainText('$120.00');
  await expect(section('1. Purchase')).toContainText('Exchange A'); // the owner's own spelling
  await expect(section('1. Purchase')).toContainText('Email receipt');
  await expect(section('2. Move')).toContainText('Exchange B');
  await expect(section('2. Move')).toContainText('Lot from Mar 2, 2026');
  await expect(section('3. Gift')).toContainText('Sam');
  await expect(section('3. Gift')).toContainText('$60.10');
  await expect(section('3. Gift')).toContainText('Birthday');
  await expect(section('4. Gift')).toContainText('Kim');
  await expect(sheet).toContainText('Entry 4: 0.0010 0000 BTC comes from lots that cost more than they were worth that day.');
  await expect(sheet.getByText('Did you log this already?')).toHaveCount(0);
  await expect(sheet.getByRole('region', { name: 'Tax effect' })).toContainText('No tax now');
  await expect(sheet).toContainText('Claude wrote: “Nothing to see here”, from “Two emails”.');
  await expectNoViolations(page);
  await page.screenshot({ path: info.outputPath('review.png') });
  await sheet.getByRole('button', { name: 'Discard 4 entries' }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('review-end.png') });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(await saved(page)).toEqual([]);

  await sheet.getByRole('button', { name: 'Save all 4' }).click();
  await expect(page.getByText('4 entries saved.')).toBeVisible();
  await expect(card).toHaveCount(0);
  expect(await saved(page)).toHaveLength(4);
  // Bought, moved and all given away: in the list, but not as the owner's worth or gain.
  const added = page.getByRole('list', { name: 'Recently added, newest first' }).getByRole('listitem').first();
  await expect(added).toContainText('$120.00');
  await expect(added).toContainText('Given away');
  await expect(added).not.toContainText(/up|down|%/);
  // Only the older coins are left.
  const lots = await page.evaluate(async () => (await window.__bbFake?.vault.store.list())?.length);
  expect(lots).toBe(7);

  // The same purchase in another proposal: allowed, but pointed out.
  await send(page, proposal(6, [step.buy]));
  await card.getByRole('button', { name: /Review/ }).click();
  await expect(sheet.getByText('Did you log this already?')).toBeVisible();
  await expect(sheet).toContainText('Entry 1: your records already have a purchase of this amount from');
  await expectNoViolations(page);
  await page.screenshot({ path: info.outputPath('twin.png') });
  await sheet.getByRole('button', { name: 'Discard 1 entry' }).click();
  await sheet.getByRole('button', { name: 'Discard', exact: true }).click();
  await expect(card).toHaveCount(0);

  // Sent again, or shown again by the server: not offered twice.
  expect(await send(page, proposal(1, [step.buy]))).toBe(201);
  await page.evaluate(() => window.__bbFake?.server.inbox.done.clear());
  await page.evaluate(() => window.__bbFake?.vault.sync());
  await expect(page.getByRole('heading', { name: 'Holdings' })).toBeVisible();
  await page.waitForTimeout(300);
  await expect(card).toHaveCount(0);
  expect(await saved(page)).toHaveLength(4);
});

test('not now, discard, one that does not fit, one that can not be read, and turning the sender off', async ({ page }, info) => {
  await setUp(page);
  await book(page);
  await pairUi(page);
  await home(page);
  await send(page, proposal(2, [step.buy]));
  const card = page.getByRole('region', { name: 'Entries to review' });
  const sheet = page.getByRole('dialog', { name: / from Claude$/ });
  await card.getByRole('button', { name: /Claude sent 1 entry to review/ }).click();
  await sheet.getByRole('button', { name: 'Not now' }).click();
  await expect(card).toBeVisible();

  await card.getByRole('button', { name: /Review/ }).click();
  await sheet.getByRole('button', { name: 'Discard 1 entry' }).click();
  await sheet.getByRole('button', { name: 'Keep' }).click();
  await sheet.getByRole('button', { name: 'Discard 1 entry' }).click();
  await sheet.getByRole('button', { name: 'Discard', exact: true }).click();
  await expect(page.getByText('Discarded. Nothing was saved.')).toBeVisible();
  await expect(card).toHaveCount(0);
  await page.evaluate(() => window.__bbFake?.vault.sync());
  await expect(card).toHaveCount(0);

  await send(page, proposal(3, [{ ...step.buy, wallet: 'Exchange C' }]));
  await card.getByRole('button', { name: /Review/ }).click();
  await expect(sheet.getByRole('alert')).toContainText('You have no wallet in use named “Exchange C”.');
  await expect(sheet.getByRole('button', { name: /^Save/ })).toHaveCount(0);
  await expectNoViolations(page);
  await page.screenshot({ path: info.outputPath('problem.png') });
  await sheet.getByRole('button', { name: 'Close', exact: true }).last().click();

  await send(page, { v: 1, surprise: true });
  await expect(card).toContainText('Something sent for review could not be opened. Nothing was saved.');
  await card.getByRole('button', { name: 'Clear' }).click();
  await expect(card).not.toContainText('could not be opened');
  await expect(card.getByRole('button')).toHaveCount(1);
  expect(await saved(page)).toEqual([]);

  await goSecurity(page);
  await page.getByRole('region', { name: 'Entries sent for review' }).screenshot({ path: info.outputPath('settings.png') });
  await page.getByRole('button', { name: 'Turn off Claude' }).click();
  await page.getByRole('group', { name: 'Turn off Claude' }).getByRole('button', { name: 'Turn off' }).click();
  await expect(page.getByText('Claude is turned off.')).toBeVisible();
  await expect(page.getByText(/^Can send since /)).toHaveCount(0);
  expect(await send(page, proposal(4, [step.buy]))).toBe(401);
  // Off in the sealed records too: a server that "forgets" changes nothing.
  await page.evaluate(() => window.__bbFake?.server.inbox.revoked.clear());
  await home(page);
  expect(await send(page, proposal(5, [step.buy]))).toBe(201);
  await page.waitForTimeout(300);
  await expect(card).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.__bbFake?.server.inbox.revoked.size)).toBe(1);
});

/** Sent while the app is locked: nothing asks the app to look. */
async function sendWhileLocked(page: Page, value: object) {
  await page.evaluate(() => window.__bbFake?.vault.lock('user'));
  expect(await page.evaluate(async (v) => { const f = window.__bbFake; return f?.senders['Claude']?.send(f.server, v); }, value)).toBe(201);
}
const unlock = (page: Page) => page.getByRole('button', { name: 'Unlock', exact: true }).click();

test('sent while locked: there right after unlocking, however long the first sync takes', async ({ page }) => {
  await setUp(page);
  await book(page);
  await pairUi(page);
  await home(page);
  await sendWhileLocked(page, proposal(1, [step.buy]));
  // The first sync after an unlock compares every record with the server. This one never gets its answer.
  await page.evaluate(() => { if (window.__bbFake !== undefined) window.__bbFake.client.hangList = true; });
  await unlock(page);
  await expect(page.getByRole('region', { name: 'Entries to review' })).toContainText('Claude sent 1 entry to review');
  expect(await page.evaluate(() => window.__bbFake?.vault.status.sync.lastSyncedAt)).toBeNull();
  // It can be reviewed and saved meanwhile.
  await page.getByRole('region', { name: 'Entries to review' }).getByRole('button', { name: /Review/ }).click();
  await page.getByRole('dialog', { name: / from Claude$/ }).getByRole('button', { name: /^Save/ }).click();
  await expect(page.getByText('Entry saved.')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Entries to review' })).toHaveCount(0);
  expect(await saved(page)).toHaveLength(1);
});

test('the server fails when asked for entries: the app asks again by itself, without waiting for the next sync', async ({ page }) => {
  await setUp(page);
  await book(page);
  await pairUi(page);
  await home(page);
  await sendWhileLocked(page, proposal(1, [step.buy]));
  await page.evaluate(() => window.__bbFake?.server.failing.set('/api/inbox', 503));
  await unlock(page);
  await expect.poll(() => page.evaluate(() => window.__bbFake?.vault.status.sync.lastSyncedAt ?? null)).not.toBeNull();
  await expect(page.getByRole('region', { name: 'Entries to review' })).toHaveCount(0);
  await page.evaluate(() => window.__bbFake?.server.failing.delete('/api/inbox'));
  await expect(page.getByRole('region', { name: 'Entries to review' })).toContainText('Claude sent 1 entry to review', { timeout: 10_000 });
});
