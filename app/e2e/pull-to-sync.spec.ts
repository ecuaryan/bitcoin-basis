import { expect, test, type Page } from '@playwright/test';
import { setUp } from './fake.ts';
import { go, openDemo } from './helpers.ts';

async function drag(page: Page, from: { x: number; y: number }, dy: number): Promise<void> {
  // A finger touches a page that is on screen and still: wait until nothing has changed for 200 ms (at most 3 s),
  // then for a drawn frame. A touch that lands while the page is still being drawn is hit-tested against the old
  // frame, and on a slow runner Chrome then gives the gesture to scrolling (pointercancel, no touchmoves).
  await page.evaluate(
    () =>
      new Promise<void>((done) => {
        const finish = () => {
          observer.disconnect();
          clearTimeout(cap);
          requestAnimationFrame(() => requestAnimationFrame(() => done()));
        };
        let quiet = setTimeout(finish, 200);
        const cap = setTimeout(finish, 3000);
        const observer = new MutationObserver(() => {
          clearTimeout(quiet);
          quiet = setTimeout(finish, 200);
        });
        observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
      }),
  );
  const cdp = await page.context().newCDPSession(page);
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd',  y: number | null) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: y === null ? [] : [{ x: from.x, y }] });
  await send('touchStart', from.y);
  for (let i = 1; i <= 12; i++) await send('touchMove', from.y + (dy * i) / 12);
  await send('touchEnd', null);
}

test.beforeEach(({ browserName }, info) => {
  test.skip(info.project.name !== 'phone' || browserName !== 'chromium', 'phone only');
});

test('pulling down from the top checks for changes and never reloads the page', async ({ page }) => {
  await setUp(page);
  await page.evaluate(() => {
    const w = window as unknown as { __marker: string; __syncs: number };
    w.__marker = 'alive';
    w.__syncs = 0;
    const f = window.__bbFake;
    if (!f) return;
    const orig = f.vault.sync.bind(f.vault);
    f.vault.sync = () => {
      w.__syncs++;
      return orig();
    };
  });
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).overscrollBehaviorY)).toBe('contain');
  await drag(page, { x: 200, y: 120 }, 300);
  await expect(page.getByTestId('pull-coin')).toBeVisible();
  await expect(page.getByText('Up to date')).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { __syncs: number }).__syncs)).toBeGreaterThan(0);
  expect(await page.evaluate(() => (window as unknown as { __marker: string }).__marker)).toBe('alive');
  await expect(page.getByTestId('pull-to-sync')).toHaveCount(0);
});

test('pulling down also refreshes the Bitcoin price', async ({ page }) => {
  await setUp(page);
  // A wallet turns the price on.
  await page.getByRole('button', { name: 'Add a wallet' }).first().click();
  const sheet = page.getByRole('dialog', { name: 'Add a wallet' });
  await sheet.getByLabel('Name', { exact: true }).fill('Strike');
  await sheet.getByRole('button', { name: 'Add wallet' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const price = page.getByRole('button', { name: /^Bitcoin price/ });
  await expect(price).not.toContainText('$123,456');
  // The server's price moves; a pull shows it without waiting for the next scheduled check.
  await page.evaluate(() => {
    const f = window.__bbFake;
    if (f) f.server.priceCents = 12_345_600;
  });
  await drag(page, { x: 200, y: 120 }, 300);
  await expect(price).toContainText('$123,456');
});

test('the coin drops in under the header: the price stays in view and nothing on the screen moves', async ({ page }) => {
  await setUp(page);
  await page.getByRole('button', { name: 'Add a wallet' }).first().click();
  const sheet = page.getByRole('dialog', { name: 'Add a wallet' });
  await sheet.getByLabel('Name', { exact: true }).fill('Strike');
  await sheet.getByRole('button', { name: 'Add wallet' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const price = page.getByRole('button', { name: /^Bitcoin price/ });
  const main = page.locator('main');
  const before = await main.boundingBox();
  // Pull past the line and hold.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 200, y: 120 }] });
  for (let i = 1; i <= 12; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 200, y: 120 + 25 * i }] });
  await expect(page.getByTestId('pull-to-sync')).toContainText('Let go to refresh');
  const [p, c, during] = await Promise.all([price.boundingBox(), page.getByTestId('pull-coin').boundingBox(), main.boundingBox()]);
  expect(p !== null && c !== null && during !== null && before !== null).toBe(true);
  if (p === null || c === null || during === null || before === null) return;
  expect(c.y).toBeGreaterThanOrEqual(p.y + p.height);
  expect(during.y).toBe(before.y);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(page.getByTestId('pull-to-sync')).toHaveCount(0);
});

test('moving back up during a pull takes the coin back up with it; the page does not scroll', async ({ page }) => {
  await setUp(page);
  await page.getByRole('button', { name: 'Add a wallet' }).first().click();
  const sheet = page.getByRole('dialog', { name: 'Add a wallet' });
  await sheet.getByLabel('Name', { exact: true }).fill('Strike');
  await sheet.getByRole('button', { name: 'Add wallet' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', y?: number) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: y === undefined ? [] : [{ x: 200, y }] });
  const coinTop = async () => (await page.getByTestId('pull-coin').boundingBox())?.y ?? -Infinity;
  // Headless Chromium does not turn these touches into a page scroll, so check what stops a real one: every touchmove
  // of the pull, down and back up, is cancelled (this listener runs after the app's).
  await page.evaluate(() => {
    const w = window as unknown as { __moves: boolean[] };
    w.__moves = [];
    window.addEventListener('touchmove', (e) => w.__moves.push(e.defaultPrevented), { passive: true });
  });
  await touch('touchStart', 300);
  for (let y = 310; y <= 400; y += 10) await touch('touchMove', y);
  const low = await coinTop();
  // Hold, then move back up, still below where the finger started.
  for (let y = 390; y >= 320; y -= 10) await touch('touchMove', y);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await expect(page.getByTestId('pull-coin')).toBeVisible();
  expect(await coinTop()).toBeLessThan(low);
  const moves = await page.evaluate(() => (window as unknown as { __moves: boolean[] }).__moves);
  expect(moves.length).toBeGreaterThan(12);
  expect(moves.every(Boolean)).toBe(true);
  // Past where it started: the pull is over and the page may scroll again.
  await touch('touchMove', 280);
  await expect(page.getByTestId('pull-to-sync')).toHaveCount(0);
  expect((await page.evaluate(() => (window as unknown as { __moves: boolean[] }).__moves)).at(-1)).toBe(false);
  await touch('touchEnd');
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});

test('a loan, a wallet and Settings refresh on a pull too, not just the main tabs', async ({ page }) => {
  await openDemo(page);
  for (const path of ['/loans/loan-home-equity', '/wallet/wallet-strike', '/purchases', '/settings']) {
    await go(page, path);
    // Each screen loads on first visit: pull once it is there.
    await expect(page.getByTestId('loading-skeleton')).toHaveCount(0);
    await expect(page.locator('main h1').first()).toBeVisible();
    await drag(page, { x: 200, y: 200 }, 300);
    await expect(page.getByTestId('pull-coin'), path).toBeVisible();
    await expect(page.getByText('Up to date'), path).toBeVisible();
    await expect(page.getByTestId('pull-to-sync'), path).toHaveCount(0);
  }
});

test('the lock screen refreshes its price on a pull too, and stays locked', async ({ page }) => {
  await setUp(page);
  await page.getByRole('button', { name: 'Lock', exact: true }).first().click();
  const readout = page.getByTestId('price-readout');
  await expect(readout).toContainText(/\$[\d,]+/);
  await page.evaluate(() => {
    const w = window as unknown as { __syncs: number };
    w.__syncs = 0;
    const f = window.__bbFake;
    if (!f) return;
    f.server.priceCents = 12_345_600;
    const orig = f.vault.sync.bind(f.vault);
    f.vault.sync = () => {
      w.__syncs++;
      return orig();
    };
  });
  await drag(page, { x: 200, y: 110 }, 300);
  await expect(page.getByTestId('pull-coin')).toBeVisible();
  await expect(page.getByText('Up to date')).toBeVisible();
  await expect(page.getByTestId('pull-to-sync')).toHaveCount(0);
  await expect(readout).toContainText('$123,456');
  expect(await page.evaluate(() => [window.__bbFake?.vault.status.state, (window as unknown as { __syncs: number }).__syncs])).toEqual(['locked', 0]);
});

test('a tap on a refresh button brings the coin down too: on the lock screen, and on the price at the top', async ({ page }) => {
  await setUp(page);
  await page.getByRole('button', { name: 'Add a wallet' }).first().click();
  const sheet = page.getByRole('dialog', { name: 'Add a wallet' });
  await sheet.getByLabel('Name', { exact: true }).fill('Strike');
  await sheet.getByRole('button', { name: 'Add wallet' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const priceIs = (cents: number) =>
    page.evaluate((c) => {
      const f = window.__bbFake;
      if (f) f.server.priceCents = c;
    }, cents);
  const chip = page.getByRole('button', { name: /^Bitcoin price/ });
  await priceIs(12_345_600);
  await chip.tap();
  await expect(page.getByTestId('pull-coin')).toBeVisible();
  await expect(page.getByTestId('pull-to-sync')).toHaveCount(0);
  await expect(chip).toContainText('$123,456');

  await page.getByRole('button', { name: 'Lock', exact: true }).first().click();
  await expect(page.getByTestId('range-high')).toBeVisible();
  await priceIs(12_445_600);
  await page.getByRole('button', { name: 'Refresh the price' }).tap();
  await expect(page.getByTestId('pull-coin')).toBeVisible();
  await expect(page.getByTestId('pull-to-sync')).toHaveCount(0);
  await expect(page.getByTestId('price-readout')).toContainText('$124,456');
  // The pull still works right after.
  await drag(page, { x: 200, y: 110 }, 300);
  await expect(page.getByText('Up to date')).toBeVisible();
  await expect(page.getByTestId('pull-to-sync')).toHaveCount(0);
});

test('a short pull does nothing', async ({ page }) => {
  await setUp(page);
  await page.evaluate(() => ((window as unknown as { __syncs: number }).__syncs = 0));
  await drag(page, { x: 200, y: 120 }, 40);
  await expect(page.getByTestId('pull-to-sync')).toHaveCount(0);
});

test('Android gets one tick as the pull reaches the point where letting go refreshes', async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { __buzz: unknown[] };
    w.__buzz = [];
    Object.defineProperty(navigator, 'vibrate', { configurable: true, value: (p: unknown) => w.__buzz.push(p) > 0 });
  });
  await setUp(page);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 200, y: 200 }] });
  for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 200, y: 200 + 15 * i }] });
  expect(await page.evaluate(() => (window as unknown as { __buzz: unknown[] }).__buzz)).toEqual([]);
  for (let i = 9; i <= 14; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 200, y: 200 + 15 * i }] });
  expect(await page.evaluate(() => (window as unknown as { __buzz: unknown[] }).__buzz)).toEqual([25]);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
});

test.describe('with motion', () => {
  test.use({ reducedMotion: 'no-preference' });

  test('the coin comes in from the top and leaves off the top as soon as the refresh is done', async ({ page }) => {
    await setUp(page);
    // Every frame from the pull to the end: where the coin was last seen, and how long it stayed after "Up to date".
    const watch = page.evaluate(
      () =>
        new Promise<{ lastBottom: number; doneFor: number }>((resolve) => {
          let lastBottom = 0;
          let doneAt = 0;
          let seen = false;
          const frame = () => {
            const layer = document.querySelector('[data-testid="pull-to-sync"]');
            const coin = document.querySelector('[data-testid="pull-coin"]');
            if (layer !== null && coin !== null) {
              seen = true;
              if (doneAt === 0 && layer.textContent?.includes('Up to date') === true) doneAt = performance.now();
              if (getComputedStyle(coin).visibility !== 'hidden') lastBottom = coin.getBoundingClientRect().bottom;
            } else if (seen) {
              resolve({ lastBottom, doneFor: performance.now() - doneAt });
              return;
            }
            requestAnimationFrame(frame);
          };
          frame();
        }),
    );
    await drag(page, { x: 200, y: 120 }, 300);
    const { lastBottom, doneFor } = await watch;
    expect(lastBottom).toBeLessThanOrEqual(0);
    expect(doneFor).toBeLessThan(1000);
  });
});
