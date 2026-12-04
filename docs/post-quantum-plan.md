# Plan: post-quantum key delivery (protocol v3)

Status: **built and live** ([decision 0009](decisions/0009-post-quantum-key-delivery.md), [sync protocol](sync-protocol.md) › Post-quantum key delivery). Reviewed by an independent agent before it was built (2026-12-03); its findings are folded in below. Off until the owner turns it on in Settings.

## Why

A future quantum computer running Shor's algorithm breaks elliptic-curve key agreement (ECDH P-256). It does not meaningfully weaken AES-256 or SHA-256: NIST IR 8547 keeps AES and SHA-2 approved, and AES-256 is in its top post-quantum category.

| Piece | Today | Quantum-safe? |
|---|---|---|
| Records (blobs), histories, bindings | AES-256-GCM | Yes |
| Passkey KEK, recovery KEK, auth token | HKDF-SHA-256 over PRF output / 128-bit recovery secret | Yes |
| Passkey's ECDH private key at rest | AES-256-GCM under the passkey KEK | Yes |
| **Delivery of a data key to a passkey** | **ECDH P-256 + HKDF + AES-GCM** | **No** |
| HTTPS | Already hybrid post-quantum (X25519MLKEM768); carries only ciphertext and tokens anyway | Yes |
| Passkey sign-in signature (ES256) | The authenticator's | No (step 0, now built, stops a forger from planting a key unless they hold the device's newest one) |

The server stores each passkey's ECDH public key in clear next to every delivery (`epoch/<e>/cred/<id>`). Anyone with a copy of the data or backup bucket could, with a large enough quantum computer, unwrap that epoch's data key and, through the histories, every older one. Storage is append-only and the backup is locked for 365 days, so those objects persist ("harvest now, decrypt later"). What is exposed is the privacy of the records, never the ability to spend bitcoin (the app holds no wallet keys).

## Step 0 (do first, needed with or without quantum): check a new epoch's key before trusting it

**Built** (2026-12-03): see `sync-protocol.md`, "Accepting a newer epoch". The device record keeps an optional `keyCheck` (no format bump), the Worker has a read-only `GET /api/history?epoch=<e>` for the walk, a mismatch is `untrusted-key`, and recovery-code unlock runs the check too. Tests: `app/src/vault/key-chain.test.ts`.

Found by the review, confirmed in the code. When a device learns of a newer epoch (`refreshOnce`, `vault.ts` ~1007–1044) it opens that epoch's delivery and history and adopts them without checking where they came from. Someone who can **write to the storage bucket** (no keys needed; the passkey public keys are in clear) can plant `recovery/<n+1>`, a history and deliveries under a key DK′ of their own. Devices then adopt DK′, overwrite their older keys with the planted history's, and seal every **new** record under DK′, which that person can read. Records saved before stay safe. Through the API the same needs a passkey session plus a `rotate` step-up, so a future quantum forger of ES256 signatures could do it too.

**Fix:** walk the chain one epoch at a time. Epoch `k+1` is accepted only if slot `k` of its history is the very key accepted for epoch `k` (`sameDataKey`), starting from the newest key the device already holds. A device offline across several rotations walks every step, never jumping. A key the device holds is never replaced by one from a history. The device record keeps a key check for its newest epoch, so every path runs the same test.

The paths that must run it:
- `refreshOnce`;
- passkey unlock with an existing record;
- `passkeyLogin`;
- `adoptSyncedPasskey`;
- offline unlock.

**What it can't stop:** anyone who already holds the device's newest key (for example, a revoked recovery code of that epoch plus storage write access) can still pass. That is inherent, and is stated.

**Fresh device:** with no keys, it trusts the newest epoch. If records then fail to open with the keys it got, it stops with a hard error. Today `encrypted-store.ts` only counts such records silently.

**Tests:**
- a planted rotation is refused, including one that skips epochs;
- a genuine multi-rotation catch-up is accepted;
- restoring from backup is unaffected.

## Design

Add **ML-KEM-1024** (FIPS 203) beside the existing ECDH. A delivery opens only with both secrets (a "hybrid"). It stays as strong as today if ML-KEM ever fails, and becomes quantum-safe if ECDH fails.

- **Why 1024, not 768:** CNSA 2.0 requires it, it adds margin, and the extra size here is trivial (public key and ciphertext 1,568 bytes each).
- **Native Web Crypto only, no library.** Verified on 2026-12-03:
  - Chrome 158 can generate a key pair, import and export it in `raw-public` form, run `encapsulateBits`/`decapsulateBits`, and `wrapKey`/`unwrapKey` the 64-byte `raw-seed` into a **non-extractable** private key.
  - Node 24.16 (unit tests) and Playwright's Chromium 159 (e2e) work too.
  - The WICG spec defines the formats and calls. Wrapping a seed follows from the generic wrap rules rather than being spelled out, so a test pins it.
  - MDN lists Chrome and Chrome Android from version 155.
  - `@noble/post-quantum` is not used: it is self-audited only and would put the private key in JS memory.
- **Not available yet:** Safari, every iPhone/iPad browser (WebKit), and Firefox stable. See "Unsupported browsers".

### Keys and formulas

**Per passkey, per epoch, a KEM key record** `epoch/<e>/kem/<credentialId>`, made on a device that has that passkey's PRF output:
- `publicKey`: ML-KEM-1024 encapsulation key, 1,568 bytes, stored in clear.
- `wrappedSeed`: the 64-byte seed, wrapped with `wrapKey('raw-seed', …)` using AES-GCM under the same passkey KEK as the ECDH key.
  - AAD = `bitcoin-basis/credkem/v3|<vaultId>|<credentialId>`, distinct from the ECDH key's AAD; random 12-byte IV.
  - Stored as `iv || ct+tag`, 92 bytes.
  - Unwrapped only as a non-extractable key with usage `decapsulateBits`.
- `binding`: made under the current `DK_e`.
- **One key pair per passkey, ever.** If any KEM record exists for the passkey, a device unwraps and reuses that seed rather than making a new pair. If two devices race, only-if-new picks one, and the loser re-reads and adopts the stored record.
- **Vouching.** A passkey's KEM key counts as vouched for in epoch `e` if it has either:
  - a KEM record bound under `DK_e`; or
  - a v3 delivery for `e` whose binding covers both keys, like the ECDH key today.

  After the switch, each rotation re-binds through its v3 deliveries, so passkeys need no new KEM record. Before the switch, a v2 rotation leaves only an EC-only binding, so the next unlock re-uploads the same key as `epoch/<e>/kem/<id>`.

**Hybrid delivery (v3)** of `DK_e`:
1. `ss_ec = ECDH(ephemeral P-256 private, credential EC public)`.
2. `(kemCiphertext, ss_kem) = encapsulateBits(ML-KEM-1024, credential KEM public)`.
3. `KEK = HKDF-SHA-256(ikm = ss_ec ‖ ss_kem, salt = 32 zero bytes, info = "bitcoin-basis/kek/delivery/v3" ‖ SHA-256(ephemeralPublic ‖ credentialEcPublic ‖ kemCiphertext ‖ kemPublic))`.
   - This puts the shared secrets in Z and the transcript in FixedInfo, the concatenation combiner NIST SP 800-227 §4.6.2 approves.
   - Including the ciphertexts follows SP 800-227 §4.6.3.
4. `wrappedDk = AES-256-GCM(DK_e)` with AAD = `bitcoin-basis/wrap/v3|<vaultId>|epoch:<e>|passkey:<credentialId>`.
5. Stored: `{ v: 3, ephemeralPublicKey (65), kemCiphertext (1568), wrappedDk (60), binding?, createdAt }`.

**Binding (v3):** an AES-GCM tag under `DK_e` over an empty message.
- AAD = `bitcoin-basis/credbind/v3|<vaultId>|<credentialId>|<e>|` ‖ EC public (65) ‖ KEM public (1568).
- It covers both public keys, so a storage writer can't swap in their own KEM key.

### Storage and server

- `POST /api/credentials/kem`: writes `epoch/<current>/kem/<id>` (only-if-new).
  - Needs a **passkey session for that same credential** (`cid` = id).
  - The binding must be made under the current epoch's key, and sizes are checked.
  - `epoch/` is already in the backup's small prefixes.
- **The post-quantum flag lives in the commit object.** The switch-over rotation writes `pq: true` inside `recovery/<n+1>`, the object written last, which is what makes the epoch current. This avoids a separate `meta/pq` and the write-order problems it caused.
- **Once the current recovery record has `pq: true`, the server refuses (409):**
  - any delivery that is not v3;
  - any registration without a KEM key;
  - any rotation without `pq: true`, or without a v3 delivery for every passkey, or where any passkey's KEM key is not vouched for in the current epoch.
- `GET /api/credentials`, `GET /api/keys` and `POST /api/login/verify` return the KEM record (public key, wrapped seed, binding) and the delivery's `kemCiphertext` where present.
- The JSON body limit (32 KiB today) is raised for `/api/recovery/rotate`. A v3 delivery is about 2.4–3.1 KB per passkey, so about ten passkeys would hit the limit.
- The Worker still has no delete or overwrite path.

### App

- **Device record:** add `kemPublicKey`/`wrappedKemSeed` to the stored credential, `kemCiphertext` to the stored delivery, and `pqSince` (the first post-quantum epoch this device has seen) as **optional** fields, with no format bump. Bumping the format would make every device "empty" and lose its unsynced outbox.
- **The device decides post-quantum mode, not the server's flag.** A storage writer could rewrite the recovery record without `pq` and delete KEM records. So a device sets `pqSince` when it opens a v3 delivery or performs the switch, and from then on:
  - it only produces v3 deliveries;
  - it refuses to produce or accept a v2 delivery for any epoch at or after `pqSince`;
  - it refuses to register a passkey without a KEM key, whatever the server says.
  - The server flag is a second line of defence.
- **Session** holds the non-extractable KEM private key next to the ECDH one.
- **Quiet upgrade.** On a passkey unlock, if the device is online, has a passkey session and ML-KEM, and this passkey's KEM key isn't vouched for in the current epoch:
  - reuse the existing seed, or make the passkey's only key pair if none exists;
  - bind it under the current `DK_e` and upload it.
  - No extra prompt, because the PRF KEK is already derived for this unlock.
- **Settings** shows "Post-quantum: N of M passkeys ready".
- **Unlock** opens v3 deliveries with both keys. v2 deliveries still open for epochs before the switch.
  - A v2 delivery for an epoch at or after `pqSince` is refused (see "Device record").
- **Turning it on** (Settings › Security › "Turn on post-quantum protection"):
  - Enabled only when every passkey has a current-epoch KEM record that verifies under the current key, and this browser has ML-KEM.
  - It runs the existing recovery-code rotation with `pq: true`, delivers `DK_{n+1}` v3 to every passkey with v3 bindings, and shows the **new recovery code** once.
- **Sessions already open elsewhere:** a session that doesn't hold its passkey's KEM key (unlocked before the upgrade) can't open the new delivery. It shows "Unlock again to continue" instead of an error.
- **Browsers without ML-KEM** get a clear message, not a raw `KeyError`.

### Cleaning up what's already stored

The switch protects records saved afterwards. Records from before it stay readable to someone with a storage copy and a quantum computer while the old ECDH-only deliveries `epoch/000001…n/cred/*` exist. After the switch nothing reads them: unlock uses the newest delivery, and rotation checks only the current epoch. So:
1. **`tools/delete-classic-deliveries.mjs`** works like `restore-backup.mjs`: a dry run by default, run by the owner with `wrangler login`, and never part of the Worker.
   - It deletes `epoch/<e>/cred/*` for every epoch before the first post-quantum one.
   - It refuses unless the current recovery record has `pq: true` and every passkey has a v3 delivery in the current epoch.
2. **Backup copies** stay locked for 365 days from upload; the earliest were made in Nov 2026. Nobody has to remember them: the cleanup tool adds an **R2 lifecycle rule** to the backup bucket. It is scoped to exactly those prefixes (`vault/<vaultId>/epoch/<e>/cred/` for each pre-switch epoch `e`) and deletes them by age, 366 days after upload, the day after their lock ends. It is a one-time change to the owner's Cloudflare account, made only with the owner's approval, and tried on staging first. The tool prints the rule back so it can be checked to cover nothing else.
3. **`restore-backup.mjs`** skips those deliveries, so a restore never brings them back.

**What cleanup cannot reach (stated in the docs):**
- Copies someone took before the cleanup.
- Old devices that never sync again (an old laptop, a stolen phone, OS or browser-profile backups): their IndexedDB still holds a v2 delivery, the public keys and every record. On a device that syncs, the delivery is replaced.
- The PRF output crosses the phone-as-passkey (caBLE) tunnel and the CTAP link to security keys, both P-256. The PRF input and salt are fixed, so a captured PRF output would open that passkey's keys for good.
  - Mitigations: the QR pre-shared key protects the caBLE tunnel; the PRF input could be made per-epoch later.
  - Not handled now.

### Unsupported browsers (the owner's call before turning it on)

Before the switch nothing changes anywhere. After it, a browser without ML-KEM (today Safari, all iPhone browsers and Firefox) can't open a passkey delivery. There the app unlocks only with the **recovery code**. Using that code daily turns the master secret into a routine one, which is a real cost. So it should be switched on only when every device the owner unlocks on runs Chrome (desktop or Android), or after WebKit ships ML-KEM.

## Known half-written states (added to `sync-protocol.md`)

- A v2 registration racing the switch lands in epoch `n` with no KEM key. Rotations then refuse, and the cleanup tool refuses, until that `cred/<id>` (and its delivery) is deleted by hand and the passkey added again. This is the same shape as the existing known race.
- A switch-over rotation that fails before `recovery/<n+1>` leaves nothing current, as today.

## Not covered

- **Passkey signatures (ES256)** belong to the authenticator; post-quantum passkeys are only a draft (IETF ML-DSA for WebAuthn). After step 0, a quantum forger who signs in gets only ciphertext and can't plant a key.
- **The recovery code stays 128 bits.** A quantum search would need about 2^64 sequential steps, and NIST treats 128-bit symmetric keys as adequate.

## Build order

1. **Step 0**, with tests, shipped on its own.
2. **`keys.ts`:**
   - KEM key generation;
   - seed wrap/unwrap (with a test that pins `raw-seed` wrapping);
   - hybrid deliver/open;
   - a byte-array `info` variant of `deriveKek`;
   - v3 binding;
   - `supportsMlKem()`.
   - Fixed vectors: a fixed seed via `importKey('raw-seed')`, a fixed ciphertext and the expected KEK. Plus wrong-key, tamper and wipe cases.
3. **Worker:**
   - the KEM route;
   - size checks;
   - the `pq` rules on the recovery record;
   - responses;
   - the body limit.
   - Tests: wrong `cid`, a second write gets 409, non-v3 after `pq` gets 409, a rotation missing a v3 delivery or KEM record gets 409, a large rotation fits.
4. **Vault:**
   - optional record fields;
   - the session KEM key;
   - quiet upgrade and per-epoch refresh;
   - unlock v3;
   - the switch-over rotation;
   - messages for "Unlock again" and no ML-KEM.
   - Security tests: a planted KEM record or a swapped KEM key gets nothing.
   - Items 2–6 are built (not yet shipped; the staging drill is still to do), with `sync-protocol.md` v3, `deploy.md`, decision 0009 and the CHANGELOG entry from item 7.
5. **Settings UI** (status line and button): mockup on the canvas first.
6. **Tools:** the cleanup tool and the restore skip.
   - Staging drill end to end: set up v2 → upgrade → switch → cleanup → restore → fresh device → recovery-code device.
7. **Docs:** decision 0009, `sync-protocol.md` v3, the threat model, CHANGELOG.

## Owner's steps after it ships

Nothing in these steps deletes a record. Only copies of keys that nothing uses any more are removed, and only after the new ones are proven to work.

1. **Check the browsers and the app version.** Every device used to unlock must run Chrome (desktop or Android); if any is an iPhone or uses Safari, wait. Reload the app on each device and open Settings › Security: it must show the "Post-quantum protection" card, which proves the new version is running. An older cached copy can't open the new recovery wrapping.
2. **Save a plain copy first.** Go to Records › Download › "Backup file (keeps everything)" and keep the file somewhere safe. It holds every entry and needs no key to read.
3. **Rehearsal (done by Claude before step 4).** The whole sequence runs on the throwaway staging server: switch, cleanup, restore from backup, fresh device, recovery-code device.
4. **Unlock once with each passkey** on a Chrome device. The upgrades happen silently.
5. **Turn it on.** Go to Settings › Security › Turn on post-quantum protection, and save the new recovery code like last time.
6. **Prove access before any cleanup:**
   - unlock on the Mac;
   - unlock on Android;
   - unlock with the new recovery code in a fresh browser profile.
7. **Clean up the old key copies.** Only after step 6 passes, run or approve the cleanup tool and the backup lifecycle rule. For a year the locked backup still holds everything the vault needs, and `restore-backup.mjs` can put it back.
