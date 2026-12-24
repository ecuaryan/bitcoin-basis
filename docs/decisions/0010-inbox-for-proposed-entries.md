# 0010. An inbox for proposed entries, not a connector

## Context
Logging by hand is the chore of this app, and an assistant already has the facts (emails, screenshots). But the records are end-to-end encrypted (decision 0001) and open only with a passkey, so nothing outside the app can read or write them. A connector that could would need its own copy of the data key.

## Decision
A write-only inbox. The owner pairs a sender once; it can then send proposed entries sealed to a key only the owner's devices hold. The app shows each proposal on the normal review screen, and nothing is saved until the owner taps Save.

- The sender gets no data key and no read access of any kind, not even wallet names or whether a proposal was saved.
- Sender and server are both untrusted: the app checks the sender's signature with a key bound under the current data key, parses the proposal strictly, builds the headline from the numbers itself, and shows every field it will save.
- Turning a sender off is recorded in the sealed records, and entry ids come from the proposal, so a dishonest server can neither turn a sender back on nor get a proposal counted twice.
- Pairing goes both ways through the owner (a pairing code in, a confirmation code out), so a server in the middle is noticed. Neither code is secret.
- Classic P-256 only: iPhones have no ML-KEM and must open items. Revisit when WebKit ships it.
- A plain tool (`tools/inbox.mjs`, no dependencies) runs the app's own sealing code, so there is one implementation.

## Consequences
- An assistant can do the typing, but can't answer questions about the records.
- A recovery-code change pauses every sender until it is paired again.
- Buying, receiving (income, bitcoin back), moving and giving only. Sales, edits and removals stay by hand.
- Details: [sync-protocol.md](../sync-protocol.md) › Inbox.
