# 0009. Post-quantum key delivery (hybrid ECDH + ML-KEM-1024)

## Context
Every passkey receives each epoch's data key by ECDH P-256 (decision 0005). Storage is append-only and the backup is locked, so anyone who keeps a copy of it could open those deliveries later with a quantum computer ("harvest now, decrypt later"), and with them every record. The recovery code (128-bit, symmetric) and the record sealing (AES-256-GCM) are not at that risk; the key delivery is. Chrome 155+ and Node 24 now ship ML-KEM in Web Crypto, with private keys that never reach JavaScript. Safari, every iPhone browser and Firefox stable do not yet.

## Decision
Protocol v3 adds ML-KEM-1024 (FIPS 203) beside ECDH. A v3 delivery's key comes from HKDF over both shared secrets with the whole transcript (both public keys and both ciphertexts) in `info`, the concatenation combiner of NIST SP 800-227, so it holds if either primitive holds. 1024 rather than 768: CNSA 2.0 asks for it and the size cost here is small.

- Native Web Crypto only. No JavaScript ML-KEM library: it would put the private key in JS memory, and the one candidate is self-audited only. Browsers without ML-KEM are detected once and behave exactly as before.
- One ML-KEM key pair per passkey, ever, its seed wrapped under the same passkey PRF key as its ECDH key. The server refuses a second, different key.
- A v3 binding covers both public keys under the current data key, so someone who can write to storage can't swap in a KEM key of their own. A KEM key counts only when vouched for in the current epoch.
- Passkeys get their KEM key quietly: at setup and registration, or at the next online unlock (no extra prompt).
- The owner turns it on once, with a recovery-code rotation that delivers v3 to every passkey and is refused until every passkey is ready. The flag lives in the recovery record, the object written last.
- The device, not the server, decides post-quantum mode: it remembers the first post-quantum epoch it saw (`pqSince`) and from then on never makes or accepts a classic delivery. The server's flag is a second line of defence.
- No format bump of the device record: new fields are optional, so no device loses its outbox.

## Consequences
- After the switch, keys delivered to passkeys are safe from a later quantum attacker; records from before it stay exposed until the old v2 deliveries are deleted (a separate, owner-run cleanup tool, planned) and in copies taken before that.
- After the switch, a browser without ML-KEM can't open a passkey delivery: it unlocks only with the recovery code, which makes the master secret a daily one. The owner should switch only when every device they unlock on runs Chrome, or once WebKit ships ML-KEM.
- Sessions opened before their passkey had a KEM key must unlock again after the switch.
- Bigger rotations (about 3 KB per passkey): the rotation body limit is 192 KiB.
- Passkey signatures (ES256) stay classic; post-quantum WebAuthn is only a draft.
- Details: [sync-protocol.md](../sync-protocol.md) › Post-quantum key delivery; plan: [post-quantum-plan.md](../post-quantum-plan.md).
