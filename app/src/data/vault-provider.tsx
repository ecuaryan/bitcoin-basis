import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { PostQuantumStatus, Vault, VaultStatus } from '../vault/index.ts';
import { sessionMemory } from './session-memory.ts';
import { kitHandoff } from './recovery-handoff.ts';

const VaultContext = createContext<Vault | null>(null);

/** Shares the one `Vault` for this page. The vault is the only owner of keys; screens call its public API. */
export function VaultProvider({ vault, children }: { vault: Vault; children: ReactNode }) {
  // A recovery code waiting to be printed, saved scenarios must not outlive the unlocked session.
  useEffect(() => vault.subscribe((s) => {
        if (s.state !== 'unlocked') {
          kitHandoff.clear();
          sessionMemory.clear();
        }
      }), [vault]);
  return <VaultContext.Provider value={vault}>{children}</VaultContext.Provider>;
}

export function useVault(): Vault {
  const v = useContext(VaultContext);
  if (v === null) throw new Error('useVault needs <VaultProvider>');
  return v;
}

/** The vault when there is one (component tests and the demo-only shell may have none). */
export function useVaultOptional(): Vault | null {
  return useContext(VaultContext);
}

const NO_STATUS = { subscribe: () => () => undefined, snapshot: () => null };

export function useVaultStatus(): VaultStatus {
  const vault = useVault();
  return useSyncExternalStore(
    (cb) => vault.subscribe(cb),
    () => vault.status,
  );
}

/** Like `useVaultStatus`, but `null` when there is no vault. */
export function useVaultStatusOptional(): VaultStatus | null {
  const vault = useVaultOptional();
  return useSyncExternalStore(vault === null ? NO_STATUS.subscribe : (cb) => vault.subscribe(cb), vault === null ? NO_STATUS.snapshot : () => vault.status);
}

/**
 * Post-quantum protection for Settings (protocol v3): ML-KEM in this browser, on or off, and "N of M
 * passkeys ready". Asked again whenever the vault's status changes (unlock, sign-in, sync, rotation);
 * `null` until the first answer. Turning it on is `vault.turnOnPostQuantum()`, which returns the new
 * recovery code like `rotateRecoveryCode()` (hand it to the kit the same way).
 */
export function usePostQuantumStatus(): PostQuantumStatus | null {
  const vault = useVault();
  const status = useVaultStatus();
  const [pq, setPq] = useState<PostQuantumStatus | null>(null);
  useEffect(() => {
    let live = true;
    vault.postQuantumStatus().then(
      (s) => {
        if (live) setPq(s);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [vault, status]);
  return pq;
}

export function usePendingKit() {
  return useSyncExternalStore(kitHandoff.subscribe, kitHandoff.get);
}
