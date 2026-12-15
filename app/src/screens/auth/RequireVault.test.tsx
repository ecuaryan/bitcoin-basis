// @vitest-environment happy-dom
import { act } from 'react';
import { Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeAuthenticator } from '../../vault/test/fake-authenticator.ts';
import { FakeServer } from '../../vault/test/fake-server.ts';
import { makeDevice, settle } from '../../vault/test/harness.ts';
import { SETUP_CODE, deviceWithVault, renderWithVault, restoredLockedDevice } from '../../test/vault-fixture.tsx';
import { click, type Rendered } from '../../test/render.tsx';
import { PasskeyError } from '../../vault/passkey.ts';
import { VaultError } from '../../vault/errors.ts';
import { currentPlatform } from '../../data/platform.ts';
import { RequireVault } from './RequireVault.tsx';
import { SLOW_AFTER_MS, Unlock } from './Unlock.tsx';
import type { UnlockOptions, UnlockResult } from '../../vault/index.ts';

let app: Rendered | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const tree = (
  <Routes>
    <Route path="/welcome" element={<p>WELCOME PAGE</p>} />
    <Route
      path="*"
      element={
        <RequireVault>
          <p>THE APP</p>
        </RequireVault>
      }
    />
  </Routes>
);

describe('route guard', () => {
  it('no vault on this device: Welcome', async () => {
    const device = await makeDevice(new FakeServer('x'), new FakeAuthenticator('a'));
    app = await renderWithVault(tree, device, { route: '/records' });
    expect(app.container.textContent).toContain('WELCOME PAGE');
  });

  it('vault locked: Unlock, in place', async () => {
    const { device } = await deviceWithVault('locked');
    app = await renderWithVault(tree, device, { route: '/records' });
    expect(app.container.textContent).toContain('Your records are encrypted on this device');
    expect(app.container.textContent).not.toContain('THE APP');
  });

  it('vault unlocked: the app, and locking brings Unlock back', async () => {
    const { device } = await deviceWithVault('unlocked');
    app = await renderWithVault(tree, device);
    expect(app.container.textContent).toContain('THE APP');
    await act(async () => {
      device.vault.lock();
      await settle();
    });
    expect(app.container.textContent).not.toContain('THE APP');
    expect(app.container.textContent).toContain('Your records are encrypted on this device');
  });

  it('demo mode with no vault: the app (and the demo flag is ignored once a vault exists)', async () => {
    const empty = await makeDevice(new FakeServer('x'), new FakeAuthenticator('a'));
    app = await renderWithVault(tree, empty, { demo: true });
    expect(app.container.textContent).toContain('THE APP');
    app.unmount();
    const { device } = await deviceWithVault('locked');
    app = await renderWithVault(tree, device, { demo: true });
    expect(app.container.textContent).not.toContain('THE APP');
  });
});

describe('Unlock', () => {
  beforeEach(() => {
    // happy-dom never has focus; a real visible, focused page does.
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });
  /** The Unlock button, whatever it says: the first one that isn't in the price card. */
  const mainButton = () => [...document.querySelectorAll('button')].find((b) => b.closest('[aria-label="Price chart"]') === null);
  const label = () => mainButton()?.textContent ?? '';

  it.each([
    ['android', 'Fingerprint or screen lock'],
    ['macos', 'Touch ID or password'],
    ['ios', 'Face ID or passcode'],
    ['windows', 'Passkey on this device'],
    ['other', 'Passkey on this device'],
  ] as const)('on %s the button says Unlock and the line under it says %s', async (platform, text) => {
    const { device } = await deviceWithVault('locked');
    app = await renderWithVault(<Unlock platform={platform} />, device);
    expect(label()).toBe('Unlock');
    expect(app.container.textContent).toContain(text);
    expect(app.container.textContent).toContain('Use my recovery code instead');
    if (platform !== 'ios') expect(app.container.textContent).not.toContain('Face ID');
  });

  it('shows the public price without unlocking; typing the recovery code gets the screen to itself', async () => {
    const { device } = await deviceWithVault('locked');
    app = await renderWithVault(<Unlock platform="android" />, device);
    const card = () => document.querySelector('[aria-label="Price chart"]');
    expect(card()?.textContent).toContain('$90,000');
    expect(card()?.querySelectorAll('[role=radio]')).toHaveLength(7);
    expect(device.vault.status.state).toBe('locked');
    const find = (text: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === text) as HTMLButtonElement;
    await click(find('Use my recovery code instead'));
    expect(card()).toBeNull();
    await click(find('Use my passkey instead'));
    expect(card()).not.toBeNull();
  });

  it('on Android neither Face ID nor Touch ID appears anywhere', async () => {
    const { device } = await deviceWithVault('locked');
    app = await renderWithVault(<Unlock platform="android" />, device);
    expect(app.container.textContent).not.toMatch(/Face ID|Touch ID/);
  });

  it('a device without a passkey shows only the recovery code, with a reason', async () => {
    const { device, server, code } = await deviceWithVault('unlocked');
    const other = await restoredLockedDevice(server, code);
    expect(other.vault.status.passkeyUnlock).toBe(false);
    app = await renderWithVault(<Unlock platform="macos" />, other);
    const text = app.container.textContent ?? '';
    expect(text).toContain('has no passkey for these records yet');
    expect(text).not.toContain('Touch ID');
    expect(app.container.querySelector('input')).not.toBeNull();
    await vi.waitFor(() => expect(device.vault.status.state).toBe('unlocked'), { timeout: 5000 });
  });

  it('says gently why it locked itself', async () => {
    const { device } = await deviceWithVault('unlocked');
    device.vault.lock('idle');
    app = await renderWithVault(<Unlock platform="android" />, device);
    expect(app.container.textContent).toContain('Locked after 5 minutes of no activity.');
    app.unmount();
    const second = (await deviceWithVault('unlocked')).device;
    second.vault.lock('hidden');
    app = await renderWithVault(<Unlock platform="android" />, second);
    expect(app.container.textContent).toContain('Locked while the app was in the background.');
  });

  /** A page reload: a new Vault on the same stored data, locked, with nobody having pressed Lock. */
  async function reloaded() {
    return (await reloadedWithAuth()).device;
  }
  async function reloadedWithAuth() {
    const server = new FakeServer(SETUP_CODE);
    const auth = new FakeAuthenticator('test');
    const first = await makeDevice(server, auth);
    await first.vault.create({ setupCode: SETUP_CODE });
    await settle();
    const device = await makeDevice(server, auth, { db: first.db });
    expect(device.vault.status.lockReason).toBeNull();
    return { device, auth };
  }

  /** Let timers and promise chains run: anything the screen does by itself has happened. */
  const arrive = () =>
    act(async () => {
      await new Promise((r) => setTimeout(r, 5));
      await settle();
    });

  /** An unlock that reports `step` and then waits until it is aborted. */
  function pending(step: 'passkey' | 'signing-in') {
    const signals: AbortSignal[] = [];
    const fn = (o: UnlockOptions = {}): Promise<UnlockResult> => {
      o.onStep?.(step);
      if (o.signal !== undefined) signals.push(o.signal);
      return new Promise((_, reject) => o.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'VaultError', code: 'aborted' }))));
    };
    return { fn, signals };
  }

  it('never asks for the passkey by itself, not even on a fresh load of a visible page: the price is there to be read', async () => {
    const device = await reloaded();
    let asked = 0;
    const real = device.vault.unlockWithPasskey.bind(device.vault);
    device.vault.unlockWithPasskey = (o) => {
      asked += 1;
      return real(o);
    };
    app = await renderWithVault(<Unlock platform="android" />, device);
    await arrive();
    expect(asked).toBe(0);
    expect(label()).toBe('Unlock');
    await click(mainButton() as HTMLButtonElement);
    expect(asked).toBe(1);
    await vi.waitFor(() => expect(device.vault.status.state).toBe('unlocked'), { timeout: 5000 });
  });

  it('a prompt the phone never shows: the button stays live, another tap starts over and unlocks', async () => {
    const { device, auth } = await reloadedWithAuth();
    auth.hangGets = 1;
    app = await renderWithVault(<Unlock platform="android" />, device);
    await click(mainButton() as HTMLButtonElement);
    await arrive();
    expect(auth.calls.get).toBeGreaterThan(0);
    expect(label()).toBe('Waiting for your fingerprint…');
    const button = mainButton() as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    await click(button);
    // Unlocking runs real WebCrypto, which can take longer than one settle on a slow CI machine.
    await vi.waitFor(() => expect(device.vault.status.state).toBe('unlocked'), { timeout: 5000 });
    await act(settle);
    expect(auth.getSignals[0]?.aborted).toBe(true);
    expect(app.container.querySelector('[role=alert]')).toBeNull();
  });

  it('shows each step on the button; after signing in starts, the button waits', async () => {
    const { device } = await deviceWithVault('locked');
    const p = pending('signing-in');
    device.vault.unlockWithPasskey = p.fn;
    app = await renderWithVault(<Unlock platform="android" />, device);
    await click(mainButton() as HTMLButtonElement);
    expect(label()).toBe('Signing in…');
    expect((mainButton() as HTMLButtonElement).disabled).toBe(true);
  });

  it('after 20 s on one step: "Taking too long? Try again" aborts and resets', async () => {
    const { device } = await deviceWithVault('locked');
    const p = pending('signing-in');
    device.vault.unlockWithPasskey = p.fn;
    app = await renderWithVault(<Unlock platform="macos" />, device);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await click(mainButton() as HTMLButtonElement);
    const tryAgain = () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Taking too long? Try again');
    await act(async () => {
      vi.advanceTimersByTime(SLOW_AFTER_MS - 1000);
    });
    expect(tryAgain()).toBeUndefined();
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(tryAgain()).toBeDefined();
    await click(tryAgain() as HTMLButtonElement);
    expect(p.signals[0]?.aborted).toBe(true);
    expect(label()).toBe('Unlock');
    expect(tryAgain()).toBeUndefined();
    expect(app.container.querySelector('[role=alert]')).toBeNull();
  });

  it('a server that is slow before the prompt: the phone still unlocks offline with its local copy', async () => {
    const { device } = await deviceWithVault('locked');
    // Short real timeouts would need a rebuilt device; the vault's own tests cover the timing. Here: offline.
    device.client.offline = true;
    app = await renderWithVault(<Unlock platform="android" />, device);
    await click(mainButton() as HTMLButtonElement);
    await act(settle);
    await vi.waitFor(() => expect(device.vault.status.state).toBe('unlocked'), { timeout: 5000 });
  });

  it('a dismissed prompt says so, and the button is ready again', async () => {
    const device = await reloaded();
    device.vault.unlockWithPasskey = () => Promise.reject(new PasskeyError('cancelled'));
    app = await renderWithVault(<Unlock platform="android" />, device);
    await click(mainButton() as HTMLButtonElement);
    expect(app.container.querySelector('[role=alert]')?.textContent).toContain('Cancelled. Tap to try again.');
    expect(label()).toBe('Unlock');
  });

  it('refused as untrusted-key: says what happened, and offers to forget this device behind one confirmation', async () => {
    const { device } = await deviceWithVault('locked');
    device.vault.unlockWithPasskey = () => Promise.reject(new VaultError('untrusted-key'));
    app = await renderWithVault(<Unlock platform="android" />, device);
    const find = (text: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === text) as HTMLButtonElement;
    expect(find('Forget this device…')).toBeUndefined();
    await click(find('Unlock'));
    await act(settle);
    expect(app.container.textContent).toContain('does not match the one this device trusts');
    await click(find('Forget this device…'));
    expect(app.container.textContent).toContain("Changes on this device that haven't synced yet will be lost");
    expect(app.container.textContent).toContain('Clean up your server first');
    await click(find('Keep it'));
    expect(device.vault.status.state).toBe('locked');
    await click(find('Forget this device…'));
    await click(find('Forget this device'));
    await act(settle);
    expect(device.vault.status.state).toBe('empty');
  });

  it('currentPlatform reads this browser', () => {
    expect(['android', 'ios', 'macos', 'windows', 'other']).toContain(currentPlatform());
  });
});
