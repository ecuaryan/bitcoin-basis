import { expect, test, type Page } from '@playwright/test';
import { goSecurity, setUp } from './fake.ts';
import { expectNoViolations, go, openDemo } from './helpers.ts';

/**
 * Protocol v3 in a real browser: Playwright's Chromium has native ML-KEM-1024 in Web Crypto, so this
 * runs the quiet upgrade, the switch-over rotation and an unlock after it with no JavaScript ML-KEM.
 * There is no Settings UI for it yet: the switch is called on the vault directly.
 */

async function lockAndUnlock(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Lock', exact: true }).click();
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Holdings' })).toBeVisible();
}

const status = (page: Page) => page.evaluate(() => window.__bbFake?.vault.postQuantumStatus());
const kemEpochs = (page: Page) => page.evaluate(() => [...(window.__bbFake?.server.kems.keys() ?? [])].map((k) => Number(k.split('/')[0])).sort());

test('post-quantum: quiet upgrade at unlock, the switch-over, and unlocking after it (native ML-KEM)', async ({ page }) => {
  await setUp(page);
  // Setup in a browser with ML-KEM gave the passkey its ML-KEM key at once.
  expect(await status(page)).toEqual({ supported: true, on: false, ready: 1, total: 1, canTurnOn: true, since: null, stuck: false });
  expect(await kemEpochs(page)).toEqual([1]);

  // A browser without ML-KEM rotates the recovery code the classic way: the key isn't vouched for in epoch 2.
  await page.evaluate(async () => {
    const f = window.__bbFake;
    if (f === undefined) throw new Error('no fake');
    const other = await f.otherDevice({ mlKem: false });
    await other.unlockWithPasskey();
    await other.rotateRecoveryCode();
    other.dispose();
    await f.vault.sync();
  });
  expect(await status(page)).toMatchObject({ ready: 0, total: 1, canTurnOn: false });

  // The next unlock here re-uploads the same key for epoch 2, with no extra prompt.
  const prompts = await page.evaluate(() => window.__bbFake?.auth.calls.get);
  await lockAndUnlock(page);
  expect(await page.evaluate(() => window.__bbFake?.auth.calls.get)).toBe((prompts ?? 0) + 1);
  expect(await kemEpochs(page)).toEqual([1, 2]);
  expect(await status(page)).toMatchObject({ ready: 1, total: 1, canTurnOn: true });

  // The switch-over: a v3 delivery to the passkey and `pq: true` in the new recovery record.
  const code = await page.evaluate(async () => (await window.__bbFake?.vault.turnOnPostQuantum())?.recoveryCode);
  expect(code).toMatch(/^[0-9A-Z]{5}(-[0-9A-Z]{5}){5}$/);
  const after = await page.evaluate(() => {
    const s = window.__bbFake?.server;
    const id = [...(s?.creds.keys() ?? [])][0] ?? '';
    return { epoch: s?.epoch(), pq: s?.recovery.get(3)?.pq, v: s?.deliveries.get(`3/${id}`)?.v };
  });
  expect(after).toEqual({ epoch: 3, pq: true, v: 3 });
  expect(await status(page)).toMatchObject({ supported: true, on: true, canTurnOn: false });

  // Unlocking again opens the v3 delivery with both keys.
  await lockAndUnlock(page);

  // A browser without ML-KEM now gets a plain refusal, not a raw KeyError.
  const refused = await page.evaluate(async () => {
    const other = await window.__bbFake?.otherDevice({ mlKem: false });
    try {
      await other?.unlockWithPasskey();
      return 'unlocked';
    } catch (e) {
      return `${(e as Error).name}:${(e as { code?: string }).code ?? ''}`;
    } finally {
      other?.dispose();
    }
  });
  expect(refused).toBe('VaultError:pq-unsupported');
});

test('Settings, Post-quantum protection: ready, not ready (what to do), turning it on (new code on the kit), then on with its date', async ({ page }) => {
  await setUp(page);
  await goSecurity(page);
  const group = page.getByRole('region', { name: 'Post-quantum protection' });
  await expect(group).toContainText('Off · your passkey is ready');
  // It sits between "This device" and the recovery code.
  const titles = await page.locator('section[aria-label] > h2').allInnerTexts();
  expect(titles.indexOf('Post-quantum protection')).toBe(titles.indexOf('This device') + 1);
  expect(titles.indexOf('Post-quantum protection')).toBeLessThan(titles.indexOf('Recovery code'));
  await expectNoViolations(page);

  // A classic rotation elsewhere: the passkey isn't ready for the new epoch; the group says what to do.
  await page.evaluate(async () => {
    const f = window.__bbFake;
    if (f === undefined) throw new Error('no fake');
    const other = await f.otherDevice({ mlKem: false });
    await other.unlockWithPasskey();
    await other.rotateRecoveryCode();
    other.dispose();
    await f.vault.sync();
  });
  await expect(group).toContainText('Off · 0 of 1 passkey ready');
  await expect(group).toContainText('Unlock once with your passkey in Chrome. It gets ready by itself.');
  await expect(group.getByRole('button', { name: 'Turn on' })).toHaveCount(0);
  await expectNoViolations(page);

  // Unlocking here makes it ready; then Turn on asks first.
  await page.getByRole('button', { name: 'Lock', exact: true }).click();
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  // Back on Settings, where it locked.
  await expect(group).toContainText('Off · your passkey is ready');
  await group.getByRole('button', { name: 'Turn on' }).click();
  const sheet = page.getByRole('dialog', { name: 'Turn on post-quantum protection?' });
  await expect(sheet).toContainText('You get a new recovery code. Save it like last time; the old one stops working for anything new.');
  await expect(sheet).toContainText('Safari, iPhone and Firefox can then open your records only with the recovery code.');
  await expectNoViolations(page);
  await sheet.getByRole('button', { name: 'Turn on and show my new code' }).click();
  await expect(page.getByRole('article', { name: 'Emergency kit' })).toBeVisible();
  const slots = await page.getByRole('list', { name: 'Recovery code groups' }).locator('li').allInnerTexts();
  expect(slots.map((t) => t.trim().split(/\s+/).pop()).join('-')).toMatch(/^([0-9A-Z]{5}-){5}[0-9A-Z]{5}$/);
  expect(await page.evaluate(() => window.__bbFake?.server.recovery.get(3)?.pq)).toBe(true);

  await page.goBack();
  await expect(group).toContainText(/On since [A-Z][a-z]{2} \d{1,2}, \d{4}/);
  await expect(group.getByRole('button')).toHaveCount(0);
  await expectNoViolations(page);
});

test('the demo shows no post-quantum group', async ({ page }) => {
  await openDemo(page);
  await go(page, '/settings');
  await expect(page.getByRole('heading', { name: 'Security and devices' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Post-quantum protection' })).toHaveCount(0);
});
