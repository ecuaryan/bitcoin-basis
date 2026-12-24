import { uuidv7, type Entry } from '@bitcoin-basis/engine';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLedger } from '../data/ledger-provider.tsx';
import { useVault, useVaultStatus } from '../data/vault-provider.tsx';
import type { InboxContents, InboxMessage, InboxSender } from '../vault/index.ts';
import { parseProposal, type Proposal } from './proposal.ts';
import { alreadySaved } from './provenance.ts';

/** A proposal waiting for the owner. */
export interface Waiting {
  readonly message: InboxMessage;
  readonly proposal: Proposal;
}

export interface Inbox {
  /** Null until it could be read (locked, offline, not signed in with a passkey, or the demo). */
  readonly senders: readonly InboxSender[] | null;
  /** The server answered with an error, or not at all. */
  readonly failed: boolean;
  readonly waiting: readonly Waiting[];
  /** Items from a paired sender that didn't open or aren't a proposal this app understands. */
  readonly unreadable: readonly InboxMessage[];
  /** Saved or discarded: take it off the list here and on the server. */
  finish(messages: readonly InboxMessage[]): void;
  pair(code: string): Promise<InboxSender>;
  /** Turn a sender off for good: first in the sealed records, then at the server. */
  turnOff(sender: InboxSender): Promise<void>;
}

const EMPTY: Inbox = { senders: null, failed: false, waiting: [], unreadable: [], finish: () => undefined, pair: () => Promise.reject(new Error('no inbox')), turnOff: () => Promise.reject(new Error('no inbox')) };
const InboxContext = createContext<Inbox>(EMPTY);
export const useInbox = (): Inbox => useContext(InboxContext);

function sort(messages: readonly InboxMessage[], entries: readonly Entry[]): { waiting: Waiting[]; unreadable: InboxMessage[]; saved: InboxMessage[] } {
  const waiting: Waiting[] = [];
  const unreadable: InboxMessage[] = [];
  const saved: InboxMessage[] = [];
  const seen = new Set<string>();
  for (const message of messages) {
    let proposal: Proposal;
    try {
      proposal = parseProposal(message.proposal);
    } catch {
      unreadable.push(message);
      continue;
    }
    // The same proposal sent twice is shown once; a different one under the same id is still shown.
    const same = JSON.stringify([message.senderId, { ...proposal, createdAt: '' }]);
    if (alreadySaved(entries, proposal.id) || seen.has(same)) saved.push(message);
    else waiting.push({ message, proposal });
    seen.add(same);
  }
  return { waiting, unreadable, saved };
}

/** What paired senders sent for review, read again after every sync while unlocked. Nothing here outlives a lock. */
export function InboxProvider({ children }: { children: ReactNode }) {
  const vault = useVault();
  const status = useVaultStatus();
  const { entries, state, append, isDemo, ready } = useLedger();
  const [contents, setContents] = useState<InboxContents | null>(null);
  const [failed, setFailed] = useState(false);
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const open = status.state === 'unlocked' && !isDemo && ready;
  const revokedList = state.settings.revokedSenders;
  const revoked = useMemo(() => new Set(revokedList), [revokedList]);
  const synced = status.sync.lastSyncedAt;

  const turn = useRef(0);
  const refresh = useCallback(() => {
    const mine = ++turn.current;
    return vault.inbox(revoked).then(
      (next) => {
        if (mine !== turn.current) return;
        setFailed(false);
        if (next !== null) setContents(next);
      },
      () => {
        // Keep what is on screen: the next sync asks again.
        if (mine === turn.current) setFailed(true);
      },
    );
  }, [vault, revoked]);

  useEffect(() => {
    if (open && synced !== null) void refresh();
  }, [open, synced, refresh]);
  // Locked: forget what was opened, and any answer still on its way.
  useEffect(
    () =>
      vault.subscribe((s) => {
        if (s.state === 'unlocked') return;
        turn.current++;
        setContents(null);
        setFailed(false);
        setGone(new Set());
      }),
    [vault],
  );

  const finish = useCallback(
    (messages: readonly InboxMessage[]) => {
      setGone((g) => new Set([...g, ...messages.map((m) => m.id)]));
      // Not told now: a saved one is recognized next time, a discarded one is offered again.
      for (const m of messages) void vault.finishInboxItem(m.senderId, m.id).catch(() => undefined);
    },
    [vault],
  );
  const pair = useCallback(
    async (code: string) => {
      const sender = await vault.pairInboxSender(code, revoked);
      await refresh();
      return sender;
    },
    [vault, revoked, refresh],
  );
  const turnOff = useCallback(
    async (sender: InboxSender) => {
      await append([{ id: uuidv7(), kind: 'settings', at: `${new Date().toISOString().slice(0, 19)}Z`, tz: state.settings.timeZone, patch: { revokeSender: sender.id } }]);
      // Off here whatever the server does; if it wasn't told now, every later read tells it again.
      await vault.revokeInboxSender(sender.id).catch(() => undefined);
    },
    [append, state.settings.timeZone, vault],
  );

  const sorted = useMemo(() => {
    const live = open ? (contents?.messages ?? []) : [];
    return sort(live.filter((m) => !gone.has(m.id) && !revoked.has(m.senderId)), entries);
  }, [open, contents, gone, revoked, entries]);
  // Saved before (on another device, or the server lost track): it isn't shown, and the server is told once more.
  const told = useRef(new Set<string>());
  useEffect(() => {
    for (const m of sorted.saved) {
      if (told.current.has(m.id)) continue;
      told.current.add(m.id);
      void vault.finishInboxItem(m.senderId, m.id).catch(() => undefined);
    }
  }, [sorted, vault]);

  const value = useMemo<Inbox>(
    () => ({ senders: open && contents !== null ? contents.senders.filter((s) => !revoked.has(s.id)) : null, failed, waiting: sorted.waiting, unreadable: sorted.unreadable, finish, pair, turnOff }),
    [open, contents, failed, revoked, sorted, finish, pair, turnOff],
  );
  return <InboxContext.Provider value={value}>{children}</InboxContext.Provider>;
}
