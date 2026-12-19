import { expect, test, type Page } from '@playwright/test';
import { go, openDemo } from './helpers.ts';

/** The heading row and the table it belongs to, by the words it starts with, inside a named region. */
async function measure(page: Page, region: string, first: string) {
  return page.getByRole('region', { name: region, exact: true }).evaluate((el, word) => {
    const head = [...el.querySelectorAll<HTMLElement>('div')].find((d) => getComputedStyle(d).position === 'sticky' && d.textContent.startsWith(word));
    const table = head?.parentElement;
    if (!head || !table) return null;
    const h = head.getBoundingClientRect();
    const t = table.getBoundingClientRect();
    // What is really drawn (and tapped) across the heading row: only the heading, never a row showing through.
    const onTop = [0.1, 0.5, 0.95].every((x) => head.contains(document.elementFromPoint(h.left + h.width * x, h.top + h.height / 2)));
    return { top: h.top, bottom: h.bottom, tableTop: t.top, tableBottom: t.bottom, onTop, filled: getComputedStyle(head).backgroundColor };
  }, first);
}

const scrollTable = async (page: Page, region: string, first: string, to: 'middle' | 'past') => {
  const m = await measure(page, region, first);
  if (m === null) throw new Error(`no heading in ${region}`);
  await page.evaluate((y) => window.scrollBy({ top: y, behavior: 'instant' }), to === 'middle' ? m.tableTop + (m.tableBottom - m.tableTop) / 2 : m.tableBottom + 20);
};

const PLACES = [
  { path: '/', region: 'Recently added', first: 'Date' },
  { path: '/purchases', region: 'All additions', first: 'Date' },
  { path: '/wallet/wallet-strike', region: 'Lots in this wallet', first: 'Date' },
  { path: '/loans/loan-home-equity', region: 'Purchases', first: 'Date' },
  { path: '/records?v=entries', region: 'Entries', first: 'Date', wideOnly: true },
  { path: '/what-if', region: 'Lots used', first: 'Lot' },
];

for (const { path, region, first, wideOnly } of PLACES) {
  test(`The table heading stays at the top while its rows scroll, then leaves with them: ${path}`, async ({ page }, info) => {
    test.skip(wideOnly === true && info.project.name === 'phone', 'an entry list has no headings on a phone');
    await openDemo(page);
    // A short window, so every table has room to scroll.
    await page.setViewportSize({ width: page.viewportSize()?.width ?? 390, height: 420 });
    await go(page, path);
    await expect(page.getByRole('region', { name: region, exact: true })).toBeVisible();
    // Lots used starts folded when long.
    const fold = page.getByRole('region', { name: region, exact: true }).getByRole('button', { name: /^Lots used in/, expanded: false });
    if ((await fold.count()) > 0) await fold.click();
    await page.waitForTimeout(300);
    const before = await measure(page, region, first);
    expect(Math.abs((before?.top ?? 99) - (before?.tableTop ?? 0))).toBeLessThan(1.5); // in its own place to start (under the table's top line, if any)
    await scrollTable(page, region, first, 'middle');
    const stuck = await measure(page, region, first);
    expect(stuck?.tableTop).toBeLessThan(0);
    expect(stuck?.top).toBeCloseTo(8, 0);
    expect(stuck?.onTop).toBe(true);
    expect(stuck?.filled).toBe('rgb(22, 21, 20)');
    await scrollTable(page, region, first, 'past');
    const after = await measure(page, region, first);
    // Gone with the last row (where the page is long enough to scroll that far), never left over what follows.
    expect(after?.bottom).toBeLessThanOrEqual((after?.tableBottom ?? 0) + 1);
  });
}

test('Sorting from the heading while partway down goes back to the top of the table', async ({ page }) => {
  await openDemo(page);
  await go(page, '/purchases');
  await expect(page.getByRole('list', { name: 'Additions' })).toBeVisible();
  await page.waitForTimeout(300);
  await scrollTable(page, 'All additions', 'Date', 'middle');
  const cost = page.getByRole('button', { name: /^Sort by cost(,|$)/ });
  await expect(cost).toBeInViewport();
  await cost.click();
  await expect(page).toHaveURL(/sort=paid/);
  await expect(page.getByRole('list', { name: 'Additions' }).getByRole('button').first()).toBeInViewport();
  const m = await measure(page, 'All additions', 'Date');
  expect(m?.tableTop).toBeGreaterThanOrEqual(0);
  await expect(cost).toBeFocused();
});

test('Moving back up the rows with the keyboard never leaves one under the heading', async ({ page }) => {
  await openDemo(page);
  await go(page, '/purchases');
  const rows = page.getByRole('list', { name: 'Additions' }).getByRole('button');
  await expect(rows.first()).toBeVisible();
  await rows.nth(30).focus();
  for (let i = 0; i < 12; i++) await page.keyboard.press('Shift+Tab');
  await expect(rows.nth(18)).toBeFocused();
  const m = await measure(page, 'All additions', 'Date');
  const box = await rows.nth(18).boundingBox();
  expect(box?.y ?? 0).toBeGreaterThanOrEqual((m?.bottom ?? 0) - 1);
});
