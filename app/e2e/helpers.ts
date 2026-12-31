import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

/** Open the app with the demo book loaded and amounts shown. */
export async function openDemo(page: Page): Promise<void> {
  await page.addInitScript(() => window.localStorage.setItem('bb.hide', '0'));
  await page.goto('/');
  await page.getByRole('button', { name: 'Try the demo' }).click();
  await expect(page.getByText('All your Bitcoin is worth', { exact: true })).toBeVisible();
}

export async function expectNoViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations, JSON.stringify(results.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) })), null, 2)).toEqual([]);
}

/**
 * Move to another address inside the running app. The demo lives only in memory, so a full page load (`page.goto`)
 * would start it over; this changes the address the way a link click does.
 */
export async function go(page: Page, path: string): Promise<void> {
  const before = await page.evaluate((p) => {
    const was = { screen: window.location.pathname.split('/')[1], title: document.title };
    window.history.pushState({}, '', p);
    window.dispatchEvent(new PopStateEvent('popstate'));
    return was;
  }, path);
  // Until another screen's code has loaded, the old one stays, and a click would land on it. Each screen has its own title
  // (/demo ends on Holdings, where it may have started).
  if (path !== '/demo' && path.split(/[/?#]/)[1] !== before.screen) await expect(page).not.toHaveTitle(before.title);
}
