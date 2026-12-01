import type { Entry, LostCause, Lot, ReceiveSource, Tier, Wallet } from '@bitcoin-basis/engine';

/** Where received coins came from: the Log form's choices, and how an entry's details name them. */
export const RECEIVE_SOURCE_LABEL: Record<ReceiveSource['type'], string> = {
  income: 'Income',
  rebate: 'Cash back',
  'frozen-payout': 'Platform payout',
  gift: 'Gift',
  inherited: 'Inherited',
};

/** What happened to lost coins: the wallet menu's choices, and how an entry names them. */
export const LOST_CAUSE_LABEL: Record<LostCause, string> = {
  'lost-keys': 'Lost keys',
  'wrong-address': 'Sent to the wrong address',
  hack: 'Hacked',
  scam: 'Scam',
};

export const TIER_LABEL: Record<Tier, string> = {
  documented: 'Documented',
  reconstructed: 'Reconstructed',
  estimated: 'Estimated',
  unknown: 'Unknown',
};

export const TIER_HELP: Record<Tier, string> = {
  documented: 'A receipt or export backs this up.',
  reconstructed: 'Rebuilt from statements or other records.',
  estimated: 'A best guess; worth firming up.',
  unknown: 'No record of the cost yet.',
};

/** Where a coin came from, in plain words, from the entry that first created it. */
export function describeOrigin(lot: Lot, entry: Entry | undefined, wallets: ReadonlyMap<string, Wallet>): string {
  if (!entry) return 'Origin entry not found';
  switch (entry.kind) {
    case 'buy':
      return 'Bought';
    case 'opening-lot':
      return `Imported: ${entry.origin}`;
    case 'receive': {
      const s = entry.source;
      if (s.type === 'income') return s.description ? `Income: ${s.description}` : 'Income';
      if (s.type === 'rebate') return s.description ? `Bitcoin back: ${s.description}` : 'Bitcoin back on a purchase';
      if (s.type === 'gift') return 'Gift received';
      if (s.type === 'inherited') return 'Inherited';
      return `Payout from ${wallets.get(s.fromWallet)?.name ?? 'a frozen wallet'}`;
    }
    default:
      return lot.proof;
  }
}
