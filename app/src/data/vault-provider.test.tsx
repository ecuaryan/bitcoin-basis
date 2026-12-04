// @vitest-environment happy-dom
import { act } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { deviceWithVault, renderWithVault } from '../test/vault-fixture.tsx';
import type { Rendered } from '../test/render.tsx';
import { settle } from '../vault/test/harness.ts';
import type { PostQuantumStatus } from '../vault/index.ts';
import { usePostQuantumStatus } from './vault-provider.tsx';

let app: Rendered | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

describe('usePostQuantumStatus', () => {
  it('reports ML-KEM support, on/off and passkeys ready, and follows the vault (no visible UI yet)', async () => {
    const { device } = await deviceWithVault('unlocked');
    const seen: (PostQuantumStatus | null)[] = [];
    function Probe() {
      seen.push(usePostQuantumStatus());
      return null;
    }
    app = await renderWithVault(<Probe />, device);
    await act(settle);
    expect(seen.at(-1)).toEqual({ supported: true, on: false, ready: 1, total: 1, canTurnOn: true, since: null, stuck: false });
    await act(async () => {
      await device.vault.turnOnPostQuantum();
      await settle();
    });
    expect(seen.at(-1)).toMatchObject({ on: true, canTurnOn: false });
    act(() => device.vault.lock());
    await act(settle);
    expect(seen.at(-1)).toMatchObject({ on: true, ready: null, total: null });
  });
});
