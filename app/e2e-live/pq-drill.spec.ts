import { execFileSync, execSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, webkit, type Browser, type BrowserContext, type Page } from '@playwright/test';

/**
 * Post-quantum rehearsal (docs/post-quantum-plan.md, owner's step 3) against a real STAGING deployment (never
 * production): the production version (v2) with two passkey devices, ~50 synthetic entries, the backup cron and
 * one classic rotation; then the new version (v3): quiet upgrades, the switch-over, both devices, a fresh device
 * with the new code, a browser without ML-KEM, the old code refused; then tools/delete-classic-deliveries.mjs
 * (and its backup lifecycle rules), a backup, a wiped data bucket restored with tools/restore-backup.mjs, and
 * everything compared.
 *
 * Environment (all required; buckets and Worker must be staging ones, see docs/deploy.md "Practising it"):
 *   BB_LIVE_URL, BB_LIVE_SETUP_CODE, BB_LIVE_CRON_KEY (POST <url>/__cron with x-cron-key),
 *   BB_LIVE_CF_ACCOUNT, BB_LIVE_DATA_BUCKET, BB_LIVE_BACKUP_BUCKET (empty at the start),
 *   BB_LIVE_DEPLOY_OLD, BB_LIVE_DEPLOY_NEW: shell commands that deploy the production version and the new
 *   version to that staging Worker (the drill runs the first at the start and the second in step 2).
 */
const BASE_URL = process.env['BB_LIVE_URL'] ?? '';
const SETUP_CODE = process.env['BB_LIVE_SETUP_CODE'] ?? '';
const CRON_KEY = process.env['BB_LIVE_CRON_KEY'] ?? '';
const CF_ACCOUNT = process.env['BB_LIVE_CF_ACCOUNT'] ?? '';
const DATA_BUCKET = process.env['BB_LIVE_DATA_BUCKET'] ?? '';
const BACKUP_BUCKET = process.env['BB_LIVE_BACKUP_BUCKET'] ?? '';
const DEPLOY_OLD = process.env['BB_LIVE_DEPLOY_OLD'] ?? '';
const DEPLOY_NEW = process.env['BB_LIVE_DEPLOY_NEW'] ?? '';
const HERE = dirname(fileURLToPath(import.meta.url));
const WRANGLER = process.env['BB_LIVE_WRANGLER'] ?? resolve(HERE, '../../node_modules/.bin/wrangler');
const RESTORE_TOOL = resolve(HERE, '../../tools/restore-backup.mjs');
const CLEANUP_TOOL = resolve(HERE, '../../tools/delete-classic-deliveries.mjs');

const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const MAC_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

// Synthetic data only: 48 opening lots in three made-up wallets.
const WALLETS = ['Zebra Vault PQ7', 'Okapi Cold PQ7', 'Lemur Desk PQ7'];
const LOTS = 48;

function syntheticCsv(): string {
  const rows = ['wallet,acquired_utc,btc,sats,cost_usd,cost_per_btc,tier,origin'];
  for (let i = 0; i < LOTS; i++) {
    const sats = 100_000 + i * 7_919;
    const perBtcCents = 2_000_000 + i * 113_000; // $20,000.00 and up
    const costCents = Math.round((sats * perBtcCents) / 100_000_000);
    const day = String((i % 27) + 1).padStart(2, '0');
    const month = String((i % 12) + 1).padStart(2, '0');
    rows.push(`${WALLETS[i % 3]},${2020 + (i % 5)}-${month}-${day} 15:00:00,${(sats / 1e8).toFixed(8)},${sats},${(costCents / 100).toFixed(2)},${(perBtcCents / 100).toFixed(2)},Documented,Synthetic receipt ${i + 1}`);
  }
  return `${rows.join('\n')}\n`;
}

interface Device {
  readonly name: string;
  readonly context: BrowserContext;
  readonly page: Page;
}

async function newDevice(browser: Browser, name: string, kind: 'phone' | 'desktop'): Promise<Device> {
  const context = await browser.newContext(
    kind === 'phone'
      ? { viewport: { width: 412, height: 915 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: ANDROID_UA, colorScheme: 'dark', baseURL: BASE_URL }
      : { viewport: { width: 1440, height: 1000 }, userAgent: MAC_UA, colorScheme: 'dark', baseURL: BASE_URL },
  );
  // "A browser without ML-KEM", on demand (sessionStorage flag): Web Crypto refuses ML-KEM-1024.
  await context.addInitScript(() => {
    if (sessionStorage.getItem('bb-drill-no-mlkem') !== '1') return;
    const generate = SubtleCrypto.prototype.generateKey;
    SubtleCrypto.prototype.generateKey = function (this: SubtleCrypto, alg: AlgorithmIdentifier, ...rest: unknown[]) {
      if ((typeof alg === 'string' ? alg : alg.name) === 'ML-KEM-1024') return Promise.reject(new DOMException('ML-KEM is not supported', 'NotSupportedError'));
      return (generate as (...a: unknown[]) => Promise<CryptoKey | CryptoKeyPair>).call(this, alg, ...rest);
    } as typeof generate;
  });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable', { enableUI: false });
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true },
  });
  return { name, context, page };
}

async function readSetupCode(page: Page): Promise<string> {
  const groups = await page.getByRole('list', { name: /Recovery code, six groups/ }).first().locator('li span.font-display').allInnerTexts();
  return groups.join('-');
}

/** The new code on the emergency kit after a rotation, then back to where the user was. */
async function readKitCodeAndLeave(page: Page): Promise<string> {
  await expect(page.getByRole('article', { name: 'Emergency kit' })).toBeVisible({ timeout: 60_000 });
  const slots = await page.getByRole('list', { name: 'Recovery code groups' }).locator('li').allInnerTexts();
  const code = slots.map((t) => t.trim().split(/\s+/).pop()).join('-');
  expect(code).toMatch(/^([0-9A-Z]{5}-){5}[0-9A-Z]{5}$/);
  await page.goBack();
  return code;
}

async function goSettings(page: Page): Promise<void> {
  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Security and devices' })).toBeVisible();
}

/**
 * Settings, then sign in (if asked) or "Check now", and wait for the toast that says the sync finished. It
 * decides only once no sync is running: "Check now" is replaced by "Sign in to sync" when one ends signed out.
 */
async function syncNow(page: Page): Promise<void> {
  await goSettings(page);
  const region = page.getByRole('region', { name: 'Sync between devices' });
  await expect(async () => {
    await expect(region).not.toContainText('Syncing', { timeout: 30_000 });
    const signIn = region.getByRole('button', { name: 'Sign in to sync' });
    if (await signIn.isVisible()) await signIn.click({ timeout: 10_000 });
    else await region.getByRole('button', { name: 'Check now' }).click({ timeout: 10_000 });
    await expect(page.getByText(/^(Connected and synced|Synced)\.$/).last()).toBeVisible({ timeout: 30_000 });
    await expect(region).toContainText('Up to date', { timeout: 10_000 });
  }).toPass({ timeout: 120_000 });
}

/** In-app navigation without a reload (a reload locks the vault). */
async function goPath(page: Page, path: string): Promise<void> {
  await page.evaluate((p) => {
    window.history.pushState({}, '', p);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, path);
}

/** Every entry as the entries list shows it (all pages), its count, and Holdings' BTC amounts and wallets. */
async function snapshot(page: Page): Promise<{ count: string; entries: string; btc: string; wallets: string[] }> {
  await goPath(page, '/records?v=entries');
  const section = page.getByRole('region', { name: 'Entries' });
  await expect(section).toContainText(/\d+ entr/, { timeout: 30_000 });
  for (;;) {
    const more = section.getByRole('button', { name: /^Show \d+ more/ });
    if ((await more.count()) === 0) break;
    await more.click();
  }
  const entries = (await section.innerText()).replace(/\s+/g, ''); // engines break lines differently
  const count = /(\d+)entr(y|ies)/.exec(entries)?.[1] ?? '';
  await goPath(page, '/');
  await expect(page.getByRole('heading', { name: 'Holdings' })).toBeVisible();
  await expect(page.getByText(/\d\.\d{4} \d{4} BTC/).first()).toBeVisible();
  const text = await page.locator('main').innerText();
  // The total held: the largest amount on Holdings (what else is listed there depends on the layout).
  const btc = [...new Set(text.match(/\d+\.\d{4} \d{4} BTC/g) ?? [])].sort((x, y) => Number(x.replace(/[^\d.]/g, '')) - Number(y.replace(/[^\d.]/g, '')));
  return { count, entries, btc: btc.at(-1) ?? '', wallets: WALLETS.filter((w) => text.includes(w)) };
}

/** Unlock with the passkey (the app may prompt on its own). */
async function passkeyUnlock(page: Page): Promise<void> {
  const unlock = page.getByRole('button', { name: 'Unlock', exact: true });
  const lock = page.getByRole('button', { name: 'Lock', exact: true });
  await expect(unlock.or(lock)).toBeVisible({ timeout: 60_000 });
  if (await unlock.isVisible()) await unlock.click();
  await expect(lock).toBeVisible({ timeout: 60_000 });
}

async function lockAndUnlock(d: Device, { offline = false }: { offline?: boolean } = {}): Promise<void> {
  await d.page.getByRole('button', { name: 'Lock', exact: true }).click();
  if (offline) await d.context.setOffline(true);
  try {
    await passkeyUnlock(d.page);
  } finally {
    if (offline) await d.context.setOffline(false);
  }
}

/** The device record (public metadata only: ids, epochs, the post-quantum fields). */
async function deviceRecord(page: Page): Promise<{ epoch: number; pqSince?: number; credentials: { id: string; kemPublicKey?: string; delivery: { epoch: number; kemCiphertext?: string } }[] }> {
  return page.evaluate(
    () =>
      new Promise((ok, fail) => {
        const open = indexedDB.open('bitcoin-basis');
        open.onerror = () => fail(open.error);
        open.onsuccess = () => {
          const get = open.result.transaction('vault').objectStore('vault').get('vault');
          get.onsuccess = () => ok(get.result);
          get.onerror = () => fail(get.error);
        };
      }),
  );
}

async function restoreWithCode(page: Page, code: string): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'I already use Bitcoin Basis', exact: true }).click();
  await page.getByLabel('Recovery code', { exact: true }).fill(code);
  await page.getByRole('button', { name: 'Restore my records' }).click();
}

async function restoreAndEnter(page: Page, code: string, addPasskey: boolean): Promise<void> {
  await restoreWithCode(page, code);
  await expect(page.getByRole('heading', { name: 'Records restored' })).toBeVisible({ timeout: 90_000 });
  await page.getByRole('button', { name: addPasskey ? 'Add a passkey on this device' : 'Not now' }).click();
  await expect(page.getByRole('heading', { name: 'Holdings' })).toBeVisible({ timeout: 90_000 });
}

// --- Cloudflare API (staging buckets only) -----------------------------------------------------------------

const API = `https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT}/r2/buckets`;
let cachedToken = '';
function token(): string {
  cachedToken ||= (JSON.parse(execFileSync(WRANGLER, ['auth', 'token', '--json'], { encoding: 'utf8' })) as { token: string }).token;
  return cachedToken;
}
const auth = () => ({ authorization: `Bearer ${token()}` });
async function listKeys(bucket: string, prefix = ''): Promise<string[]> {
  const out: string[] = [];
  let cursor = '';
  for (;;) {
    const q = `per_page=1000&prefix=${encodeURIComponent(prefix)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const body = (await (await fetch(`${API}/${bucket}/objects?${q}`, { headers: auth() })).json()) as { success: boolean; result: { key: string }[]; result_info?: { cursor?: string; is_truncated?: boolean } };
    expect(body.success, `listing ${bucket}`).toBe(true);
    out.push(...body.result.map((o) => o.key));
    if (body.result_info?.is_truncated !== true || !body.result_info.cursor) break;
    cursor = body.result_info.cursor;
  }
  return out.sort();
}
async function getJson(bucket: string, key: string): Promise<Record<string, unknown>> {
  const res = await fetch(`${API}/${bucket}/objects/${encodeURIComponent(key)}`, { headers: auth() });
  expect(res.ok, `reading ${key}`).toBe(true);
  return (await res.json()) as Record<string, unknown>;
}
async function emptyBucket(bucket: string): Promise<number> {
  const keys = await listKeys(bucket);
  for (const k of keys) expect((await fetch(`${API}/${bucket}/objects/${encodeURIComponent(k)}`, { method: 'DELETE', headers: auth() })).ok, `delete ${k}`).toBe(true);
  return keys.length;
}
interface Rule { id: string; enabled?: boolean; conditions?: { prefix?: string }; deleteObjectsTransition?: { condition?: { type?: string; maxAge?: number } } }
async function lifecycle(bucket: string): Promise<Rule[]> {
  const body = (await (await fetch(`${API}/${bucket}/lifecycle`, { headers: auth() })).json()) as { success: boolean; result?: { rules?: Rule[] } };
  expect(body.success).toBe(true);
  return body.result?.rules ?? [];
}
async function setLifecycle(bucket: string, rules: Rule[]): Promise<void> {
  const res = await fetch(`${API}/${bucket}/lifecycle`, { method: 'PUT', headers: { ...auth(), 'content-type': 'application/json' }, body: JSON.stringify({ rules }) });
  expect(res.ok, `setting lifecycle rules: ${res.ok ? '' : await res.text()}`).toBe(true);
}
async function runCron(): Promise<void> {
  expect((await fetch(`${BASE_URL}/__cron`, { method: 'POST', headers: { 'x-cron-key': CRON_KEY } })).status).toBe(200);
}
async function claimed(): Promise<boolean> {
  return ((await (await fetch(`${BASE_URL}/api/status`)).json()) as { claimed: boolean }).claimed;
}
function tool(path: string, extra: string[]): string {
  const args = [path, '--account-id', CF_ACCOUNT, '--data-bucket', DATA_BUCKET, '--backup-bucket', BACKUP_BUCKET, ...extra];
  return execFileSync('node', args, { encoding: 'utf8', env: { ...process.env, BB_WRANGLER: WRANGLER } });
}
function deploy(command: string): void {
  execSync(command, { stdio: 'ignore', timeout: 300_000 });
}
/**
 * Wait until the Worker serves the version just deployed (v3's bundle has the KEM AAD label, v2's has not)
 * and every script and stylesheet the page names loads, three checks in a row: right after a deploy, some
 * edges briefly serve the new page with assets that are not there yet.
 */
async function waitForVersion(v3: boolean): Promise<void> {
  let good = 0;
  await expect(async () => {
    const html = await (await fetch(`${BASE_URL}/?drill=${Date.now()}`)).text();
    const assets = [...new Set([...html.matchAll(/"(\/assets\/[^"]+\.(?:js|css))"/g)].map((m) => m[1] as string))];
    expect(assets.length).toBeGreaterThan(0);
    let found = false;
    for (const a of assets) {
      const res = await fetch(`${BASE_URL}${a}`);
      if (!res.ok) good = 0;
      expect(res.status, a).toBe(200);
      if (a.endsWith('.js') && (await res.text()).includes('credkem')) found = true;
    }
    if (found !== v3) good = 0;
    expect(found).toBe(v3);
    good++;
    if (good < 3) await new Promise((r) => setTimeout(r, 3000));
    expect(good).toBeGreaterThanOrEqual(3);
  }).toPass({ timeout: 180_000 });
}

const pad = (n: number) => String(n).padStart(6, '0');

test('post-quantum drill: v2 with two passkeys, upgrade to v3, switch over, clean up, back up and restore', async ({ browser }) => {
  test.skip(!BASE_URL || !SETUP_CODE || !CRON_KEY || !CF_ACCOUNT || !DATA_BUCKET || !BACKUP_BUCKET || !DEPLOY_OLD || !DEPLOY_NEW, 'Set the BB_LIVE_* variables (see the header) to run against staging.');
  test.setTimeout(45 * 60_000);
  for (const name of [DATA_BUCKET, BACKUP_BUCKET, new URL(BASE_URL).hostname]) expect(name).toMatch(/-staging-/);
  expect(await listKeys(DATA_BUCKET)).toEqual([]);
  expect(await listKeys(BACKUP_BUCKET)).toEqual([]);

  // 1. The production version (v2): set up on A, import 48 synthetic lots, a second passkey device B
  //    (restored with the code, its own passkey), the backup cron, and one classic rotation.
  deploy(DEPLOY_OLD);
  await waitForVersion(false);
  expect(await claimed()).toBe(false);
  const A = await newDevice(browser, 'A-desktop', 'desktop');
  const a = A.page;
  await a.goto('/');
  await a.getByLabel('Setup code', { exact: true }).fill(SETUP_CODE);
  await a.getByRole('button', { name: 'Claim and create my passkey' }).click();
  await expect(a.getByRole('heading', { name: 'Save your recovery code' })).toBeVisible({ timeout: 60_000 });
  const code1 = await readSetupCode(a);
  await a.getByRole('button', { name: "I've saved it" }).click();
  await a.getByLabel('Group 4 of your recovery code').fill(code1.split('-')[3] as string);
  await a.getByRole('button', { name: 'Continue' }).click();
  await expect(a.getByRole('heading', { name: "You're all set" })).toBeVisible();
  await a.getByRole('button', { name: 'Import a spreadsheet or backup' }).click();
  const csv = join(mkdtempSync(join(tmpdir(), 'bb-drill-')), 'synthetic-lots.csv');
  writeFileSync(csv, syntheticCsv());
  await a.getByLabel('Choose your spreadsheet').setInputFiles(csv);
  await a.getByRole('button', { name: `Create wallets and add ${LOTS} lots` }).click();
  await expect(a.getByText(`Added ${LOTS} lots and 3 wallets.`)).toBeVisible({ timeout: 60_000 });
  await syncNow(a);
  const base = await snapshot(a);
  expect(Number(base.count)).toBeGreaterThanOrEqual(LOTS); // the lots, plus one entry per wallet created
  expect(base.wallets).toEqual(WALLETS);
  const totalSats = Array.from({ length: LOTS }, (_, i) => 100_000 + i * 7_919).reduce((x, y) => x + y, 0);
  const totalText = (totalSats / 1e8).toFixed(8);
  expect(base.btc).toBe(`${totalText.slice(0, -4)} ${totalText.slice(-4)} BTC`);

  const B = await newDevice(browser, 'B-phone', 'phone');
  const b = B.page;
  await restoreAndEnter(b, code1, true);
  await syncNow(b);
  const baseB = await snapshot(b);
  expect(baseB.count).toBe(base.count);
  expect(baseB.btc).toBe(base.btc);
  const creds = (await listKeys(DATA_BUCKET, 'cred/')).map((k) => k.slice('cred/'.length));
  expect(creds).toHaveLength(2);

  await runCron();
  await runCron();
  await goSettings(a);
  await a.getByRole('button', { name: 'Make a new recovery code' }).click();
  await a.getByRole('dialog', { name: 'Make a new recovery code?' }).getByRole('button', { name: 'Make a new code' }).click();
  const code2 = await readKitCodeAndLeave(a);
  expect(code2).not.toBe(code1);
  await syncNow(b);
  await runCron(); // the daily backup also holds epoch 2's classic deliveries, as in production
  expect((await listKeys(DATA_BUCKET, 'recovery/')).length).toBe(2);
  expect(await listKeys(DATA_BUCKET, 'epoch/')).not.toContainEqual(expect.stringMatching(/\/kem\//));

  // 2. The new version (v3) on the same Worker: both devices reload, unlock online (the quiet upgrade) and
  //    offline, and see everything; Settings says both passkeys are ready.
  deploy(DEPLOY_NEW);
  await waitForVersion(true);
  for (const d of [A, B]) {
    await d.page.reload();
    await passkeyUnlock(d.page);
    await syncNow(d.page);
  }
  for (const id of creds) expect(await getJson(DATA_BUCKET, `epoch/${pad(2)}/kem/${id}`)).toMatchObject({ publicKey: expect.any(String), wrappedSeed: expect.any(String), binding: expect.any(String) });
  for (const d of [A, B]) {
    expect((await deviceRecord(d.page)).credentials.every((c) => typeof c.kemPublicKey === 'string')).toBe(true);
    await lockAndUnlock(d, { offline: true });
    const s = await snapshot(d.page);
    expect(s.count).toBe(base.count);
    expect(s.btc).toBe(base.btc);
    await syncNow(d.page);
  }
  expect((await snapshot(a)).entries).toBe(base.entries);
  await goSettings(a);
  const pq = a.getByRole('region', { name: 'Post-quantum protection' });
  await expect(pq).toContainText('Off · both passkeys ready');

  // 3. Turn it on (A): a new code; B follows; both unlock online and offline; a fresh device with the new code;
  //    a browser without ML-KEM; the old code refused.
  await pq.getByRole('button', { name: 'Turn on' }).click();
  const sheet = a.getByRole('dialog', { name: 'Turn on post-quantum protection?' });
  await expect(sheet).toContainText('Safari, iPhone and Firefox can then open your records only with the recovery code.');
  await sheet.getByRole('button', { name: 'Turn on and show my new code' }).click();
  const code3 = await readKitCodeAndLeave(a);
  expect(code3).not.toBe(code2);
  expect(await getJson(DATA_BUCKET, `recovery/${pad(3)}`)).toMatchObject({ pq: true, pqSince: { version: 3 } });
  for (const id of creds) expect(await getJson(DATA_BUCKET, `epoch/${pad(3)}/cred/${id}`)).toMatchObject({ v: 3, kemCiphertext: expect.any(String) });
  await syncNow(b);
  for (const d of [A, B]) {
    const r = await deviceRecord(d.page);
    expect(r.pqSince).toBe(3);
    expect(r.credentials.every((c) => c.delivery.epoch === 3 && typeof c.delivery.kemCiphertext === 'string')).toBe(true);
    await lockAndUnlock(d);
    await syncNow(d.page);
    await lockAndUnlock(d, { offline: true });
    expect((await snapshot(d.page)).btc).toBe(base.btc);
    await syncNow(d.page);
  }
  await goSettings(a);
  await expect(pq).toContainText(/On since [A-Z][a-z]{2} \d{1,2}, \d{4}/);

  const C = await newDevice(browser, 'C-fresh', 'desktop');
  await restoreAndEnter(C.page, code3, false);
  const sc = await snapshot(C.page);
  expect(sc.entries).toBe(base.entries);
  expect(sc.btc).toBe(base.btc);

  const wk = await webkit.launch();
  try {
    const W = await wk.newContext({ baseURL: BASE_URL, colorScheme: 'dark', viewport: { width: 1440, height: 1000 } });
    const w = await W.newPage();
    await w.goto('/');
    const hasMlKem = await w.evaluate(async () => {
      try {
        await crypto.subtle.generateKey({ name: 'ML-KEM-1024' } as AlgorithmIdentifier, true, ['encapsulateBits', 'decapsulateBits'] as unknown as KeyUsage[]);
        return true;
      } catch {
        return false;
      }
    });
    console.log(`WebKit has ML-KEM: ${hasMlKem}`);
    await restoreAndEnter(w, code3, false);
    const sw = await snapshot(w);
    expect(sw.entries).toBe(base.entries);
    expect(sw.btc).toBe(base.btc);
    await W.close();
  } finally {
    await wk.close();
  }
  // B's browser without ML-KEM: its passkey gets the plain message, never a raw error.
  await b.evaluate(() => sessionStorage.setItem('bb-drill-no-mlkem', '1'));
  await b.reload();
  await b.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(b.getByText(/post-quantum protection, which this browser does not support yet/)).toBeVisible({ timeout: 60_000 });
  await b.evaluate(() => sessionStorage.removeItem('bb-drill-no-mlkem'));
  await b.reload();
  await passkeyUnlock(b);

  const D = await newDevice(browser, 'D-old-code', 'desktop');
  await restoreWithCode(D.page, code2);
  await expect(D.page.getByRole('alert')).toBeVisible({ timeout: 60_000 });
  await expect(D.page.getByRole('heading', { name: 'Records restored' })).toHaveCount(0);
  await D.context.close();

  // 4. The cleanup tool: dry run, --apply; then the backup lifecycle rules (a rule already there is kept).
  const before = await listKeys(DATA_BUCKET, 'epoch/');
  const classic = before.filter((k) => /^epoch\/00000[12]\/cred\//.test(k));
  expect(classic).toHaveLength(4);
  const dry = tool(CLEANUP_TOOL, []);
  console.log(dry);
  expect(dry).toContain('post-quantum since epoch 3');
  for (const k of classic) expect(dry).toContain(`would delete ${k}`);
  expect((await listKeys(DATA_BUCKET, 'epoch/')).filter((k) => classic.includes(k))).toHaveLength(4);
  const applied = tool(CLEANUP_TOOL, ['--apply']);
  console.log(applied);
  expect(applied).toContain('Done: 4 deleted.');
  const epochKeys = await listKeys(DATA_BUCKET, 'epoch/');
  expect(epochKeys.filter((k) => classic.includes(k))).toEqual([]);
  expect(epochKeys.filter((k) => k.startsWith(`epoch/${pad(3)}/cred/`))).toHaveLength(2);
  expect(epochKeys).toEqual(before.filter((k) => !classic.includes(k)));

  const dummy: Rule = { id: 'staging-dummy-keep', enabled: true, conditions: { prefix: 'dummy-staging/' }, deleteObjectsTransition: { condition: { type: 'Age', maxAge: 30 * 86_400 } } };
  // R2's own "Default Multipart Abort Rule", typically (and an earlier run's rules, which must be kept too).
  const preexisting = (await lifecycle(BACKUP_BUCKET)).filter((r) => r.id !== dummy.id);
  await setLifecycle(BACKUP_BUCKET, [...preexisting, dummy]);
  const vaultId = ((await getJson(DATA_BUCKET, 'meta/claimed')) as { vaultId: string }).vaultId;
  const lcDry = tool(CLEANUP_TOOL, ['--backup-lifecycle']);
  console.log(lcDry);
  expect(lcDry).toContain('Would add:');
  expect((await lifecycle(BACKUP_BUCKET)).map((r) => r.id)).toEqual([...preexisting.map((r) => r.id), 'staging-dummy-keep']);
  const keptRules = await lifecycle(BACKUP_BUCKET); // R2's default rule and the dummy, as R2 returns them
  console.log(tool(CLEANUP_TOOL, ['--backup-lifecycle', '--apply']));
  const rules = await lifecycle(BACKUP_BUCKET);
  // Every rule that was there is kept unchanged; ours are exactly the pre-switch epochs, 366 days (any order).
  for (const r of keptRules) expect(rules).toContainEqual(r);
  const ours = rules.filter((r) => !preexisting.some((p) => p.id === r.id) && r.id !== dummy.id);
  expect(rules).toHaveLength(preexisting.length + 1 + ours.length);
  expect(ours.map((r) => [r.id, r.enabled, r.conditions?.prefix, r.deleteObjectsTransition?.condition?.maxAge]).sort()).toEqual([
    [`bb-classic-deliveries-${vaultId}-${pad(1)}`, true, `vault/${vaultId}/epoch/${pad(1)}/cred/`, 366 * 86_400],
    [`bb-classic-deliveries-${vaultId}-${pad(2)}`, true, `vault/${vaultId}/epoch/${pad(2)}/cred/`, 366 * 86_400],
  ]);

  // 5. After the cleanup: both devices and a fresh recovery-code device still read everything; back up, wipe
  //    the data bucket, restore (the classic deliveries stay out), and compare.
  for (const d of [A, B]) {
    await lockAndUnlock(d);
    await syncNow(d.page);
    expect((await snapshot(d.page)).btc).toBe(base.btc);
  }
  const E = await newDevice(browser, 'E-fresh', 'desktop');
  await restoreAndEnter(E.page, code3, false);
  expect((await snapshot(E.page)).entries).toBe(base.entries);
  await E.context.close();

  await runCron();
  await runCron();
  const dataKeys = (await listKeys(DATA_BUCKET)).filter((k) => !/^(used|revoked|backup-progress)\//.test(k));
  const backupKeys = await listKeys(BACKUP_BUCKET);
  for (const k of dataKeys) expect(backupKeys).toContain(`vault/${vaultId}/${k}`);
  expect(await emptyBucket(DATA_BUCKET)).toBeGreaterThan(10);
  expect(await claimed()).toBe(false);
  const restored = tool(RESTORE_TOOL, ['--apply']);
  console.log(restored.split('\n').filter((l) => !l.startsWith('  copied')).join('\n'));
  const classicBacked = backupKeys.filter((k) => /^vault\/[^/]+\/epoch\/00000[12]\/cred\//.test(k));
  expect(classicBacked).toHaveLength(4);
  expect(restored).toContain('Skipping 4 classic key delivery(ies)');
  expect(restored).toMatch(/Done: \d+ copied, 0 already present/);
  expect(await listKeys(DATA_BUCKET)).toEqual(dataKeys);
  expect(await claimed()).toBe(true);

  for (const d of [A, B, C]) {
    await d.context.clearCookies();
    if (d === C) {
      await d.page.getByRole('button', { name: 'Lock', exact: true }).click();
      await d.page.getByLabel('Recovery code', { exact: true }).fill(code3);
      await d.page.getByRole('button', { name: 'Unlock', exact: true }).click();
      await expect(d.page.getByRole('button', { name: 'Lock', exact: true })).toBeVisible({ timeout: 60_000 });
    } else {
      await lockAndUnlock(d);
      await syncNow(d.page);
    }
    const s = await snapshot(d.page);
    expect(s.btc).toBe(base.btc);
    expect(s.count).toBe(base.count);
  }
  expect((await snapshot(a)).entries).toBe(base.entries);
  expect((await snapshot(C.page)).entries).toBe(base.entries);

  for (const d of [A, B, C]) await d.context.close();
});
