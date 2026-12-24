/**
 * Typed client for the sync Worker's API (docs/sync-protocol.md, "API").
 *
 * Same origin only: relative URLs, `credentials: 'same-origin'` (the session is an HttpOnly
 * cookie), JSON bodies except the blob upload. Binary fields in JSON are unpadded base64url
 * (the decoder also accepts standard base64).
 * Every failure is an `ApiError` with a `kind` the vault can act on. Every request has a timeout
 * (default 15 s, uploads 60 s), so a stalled connection becomes a `timeout` error, never a hang.
 */
import { linkedController, raceAbort } from './abort.ts';
import { fromBase64Url, type Bytes } from './bytes.ts';
import type { AuthenticationResponseJSON, PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON, RegistrationResponseJSON } from './passkey.ts';

export type ApiErrorKind =
  /** No response at all (offline, DNS, CORS). */
  | 'network'
  /** No answer in time: a slow server or a stalled connection (e.g. a phone just back from the background). */
  | 'timeout'
  /** The caller gave up (its `AbortSignal` fired). */
  | 'aborted'
  | 'bad-request'
  /** 401: no session, or wrong recovery token. */
  | 'unauthorized'
  /** 403: wrong origin, setup code, or vault already claimed. */
  | 'forbidden'
  | 'not-found'
  /** 409: the key already exists (only-if-new write). */
  | 'conflict'
  | 'too-large'
  | 'rate-limited'
  | 'server'
  /** The server answered, but not with what the protocol says. */
  | 'bad-response';

export class ApiError extends Error {
  override readonly name = 'ApiError';
  constructor(
    readonly kind: ApiErrorKind,
    readonly status: number | null,
    message?: string,
    options?: { cause?: unknown },
  ) {
    super(message ?? `API ${kind}${status === null ? '' : ` (${status})`}`, options);
  }
}

export interface ChallengeOptions<T> {
  readonly options: T;
  readonly challengeToken: string;
}

export interface RecoveryRecordInput {
  readonly salt: string;
  readonly authVerifier: string;
  readonly wrappedDk: string;
}

/** A DK delivered to one passkey: v2 (ECDH), or v3 (`v: 3`: ECDH + ML-KEM-1024, with the ML-KEM ciphertext). */
export interface DeliveryInput {
  readonly v?: 3;
  readonly ephemeralPublicKey: string;
  readonly kemCiphertext?: string;
  readonly wrappedDk: string;
}

/** A passkey's ML-KEM key as uploaded: public key, seed wrapped under its PRF KEK, v3 binding under that epoch's key. */
export interface KemInput {
  readonly publicKey: string;
  readonly wrappedSeed: string;
  readonly binding: string;
}

/** A passkey's ML-KEM key record and the epoch it is stored for (vouched for under that epoch's key). */
export interface KemRecordJSON extends KemInput {
  readonly epoch: number;
}

export interface DeliveryJSON extends DeliveryInput {
  readonly epoch: number;
}

/** A passkey's ECDH key as the server stores it (`binding` proves a key holder registered it). */
export interface CredentialKeyJSON {
  readonly publicKey: string;
  readonly wrappedPrivateKey: string;
  readonly epoch: number;
  readonly binding: string;
}

/** Step-up proof: a fresh passkey assertion over a step-up challenge, or (registration only) the recovery auth token. */
export type StepUp = { readonly response: AuthenticationResponseJSON; readonly challengeToken: string } | { readonly authToken: string };

export interface RegisterVerifyBody {
  readonly response: RegistrationResponseJSON;
  readonly challengeToken: string;
  readonly prfSalt: string;
  readonly credentialKey: CredentialKeyJSON;
  readonly delivery: DeliveryJSON;
  /** The passkey's ML-KEM key for this epoch (protocol v3); required once the vault is post-quantum. */
  readonly kem?: KemInput;
  readonly claim?: { readonly vaultId: string; readonly recovery: RecoveryRecordInput };
  /** Required for every registration after the claim. */
  readonly stepUp?: StepUp;
}

/** The current epoch and the newest delivery (and its epoch's history) for one credential. */
export interface EpochKeys {
  readonly epoch: number;
  readonly delivery: DeliveryJSON | null;
  readonly history: string | null;
  /** The credential's newest ML-KEM key record (`GET /api/keys` only; `null`: none). */
  readonly kem?: KemRecordJSON | null;
}

export interface LoginResult {
  readonly vaultId: string;
  readonly credential: CredentialKeyJSON & { readonly prfSalt: string; readonly kem: KemRecordJSON | null };
  readonly keys: EpochKeys & { readonly delivery: DeliveryJSON };
}

export interface RecoveryLoginResult {
  readonly wrappedDk: string;
  readonly version: number;
  readonly history: string | null;
}

export interface RotateBody extends RecoveryRecordInput {
  /** The new version = the new epoch (current + 1); the client needs it for the AADs. */
  readonly version: number;
  /** The new epoch's history: every older DK sealed under the new one. */
  readonly history: string;
  /** The new DK for every registered passkey, by credential id, with the passkey re-bound under the new DK (v3: over both keys). */
  readonly deliveries: Readonly<Record<string, DeliveryInput & { readonly binding: string }>>;
  /** Protocol v3: the switch-over rotation and every one after it (all deliveries v3). */
  readonly pq?: true;
  readonly stepUp: StepUp;
}

export interface ServerCredential {
  readonly id: string;
  readonly publicKey: string;
  readonly epoch: number;
  readonly binding: string;
  /** 3: `binding` is a v3 one (over the EC and the ML-KEM public key), from a v3 rotation delivery. */
  readonly bindingV: 2 | 3;
  readonly kem: KemRecordJSON | null;
}

export interface RecoveryParams {
  readonly vaultId: string;
  readonly version: number;
  readonly salt: string;
  /** The current recovery record says protocol v3 is on (only the server's word; devices keep their own `pqSince`). */
  readonly pq: boolean;
  /** When it was turned on (the switch-over recovery record's `createdAt`, ms), `null` when off or unknown. Shown only. */
  readonly pqSinceAt: number | null;
}

export interface RemoteBlob {
  readonly key: string;
  readonly data: Bytes;
}

export interface BlobPage {
  readonly blobs: readonly RemoteBlob[];
  readonly more: boolean;
}

export const MAX_PAGE = 200;

/** The current inbox key (docs/sync-protocol.md, "Inbox"). */
export interface InboxKeyJSON {
  readonly version: number;
  readonly epoch: number;
  readonly publicKey: string;
  readonly wrappedPrivateKey: string;
}
/** A paired sender's record: the key it signs with and the binding that vouches for it. */
export interface InboxSenderJSON {
  readonly id: string;
  readonly publicKey: string;
  readonly label: string;
  readonly epoch: number;
  readonly keyVersion: number;
  readonly binding: string;
  readonly createdAt: string;
}
/** A sealed item as listed. Its fields are checked when it is opened. */
export interface InboxItemJSON {
  readonly id: string;
  readonly sender: string;
  readonly receivedAt: string;
  readonly body: unknown;
}
export interface InboxListing {
  readonly key: InboxKeyJSON | null;
  readonly senders: readonly InboxSenderJSON[];
  readonly items: readonly InboxItemJSON[];
}


/** Per-call options: the caller's cancel signal and a tighter timeout (the client's default otherwise). */
export interface RequestOptions {
  readonly signal?: AbortSignal | undefined;
  readonly timeoutMs?: number | undefined;
}

/** The server can't be reached right now (offline, or too slow): the vault falls back to the local copy. */
export function isUnreachable(e: unknown): boolean {
  return e instanceof ApiError && (e.kind === 'network' || e.kind === 'timeout');
}

export interface ApiClient {
  status(): Promise<{ claimed: boolean }>;
  registerOptions(auth: { setupCode: string } | null): Promise<ChallengeOptions<PublicKeyCredentialCreationOptionsJSON>>;
  /** Stores the credential and starts a session (cookie). */
  registerVerify(body: RegisterVerifyBody): Promise<{ credentialId: string }>;
  loginOptions(opts?: RequestOptions): Promise<ChallengeOptions<PublicKeyCredentialRequestOptionsJSON>>;
  loginVerify(body: { response: AuthenticationResponseJSON; challengeToken: string }, opts?: RequestOptions): Promise<LoginResult>;
  recoveryParams(opts?: RequestOptions): Promise<RecoveryParams>;
  recoveryLogin(authToken: string, opts?: RequestOptions): Promise<RecoveryLoginResult>;
  /** Needs a passkey session and a `rotate` step-up. */
  recoveryRotate(body: RotateBody): Promise<{ version: number }>;
  /** A step-up challenge for this (passkey) session, valid five minutes, for one purpose. */
  stepUpOptions(purpose: 'register' | 'rotate'): Promise<ChallengeOptions<PublicKeyCredentialRequestOptionsJSON>>;
  /** Every registered passkey's ECDH public key and binding (passkey session). */
  credentials(): Promise<ServerCredential[]>;
  /** The current epoch and a credential's newest delivery (passkey session). */
  keys(credentialId: string): Promise<EpochKeys>;
  /** Store this session's passkey's ML-KEM key for the current epoch (only-if-new; passkey session for that passkey). */
  storeKem(body: KemInput & { readonly credentialId: string; readonly epoch: number }, opts?: RequestOptions): Promise<{ epoch: number }>;
  /** Epoch `epoch`'s history (older keys sealed under DK_epoch), `null` if there is none (passkey session). */
  history(epoch: number, opts?: RequestOptions): Promise<string | null>;
  uploadBlob(blob: Bytes): Promise<{ key: string }>;
  /** `after` is a key or any `e/<13 digits>` prefix; `null` lists from the start. */
  listBlobs(after: string | null, limit?: number): Promise<BlobPage>;
  /** The inbox key, the senders that are on, and items neither saved nor discarded (passkey session, like all of these). */
  inbox(): Promise<InboxListing>;
  inboxCreateKey(body: InboxKeyJSON): Promise<void>;
  inboxPair(body: Omit<InboxSenderJSON, 'id' | 'createdAt'> & { readonly senderId: string }): Promise<void>;
  inboxRevoke(senderId: string): Promise<void>;
  /** The item was saved or discarded. */
  inboxDone(sender: string, id: string): Promise<void>;
  logout(opts?: RequestOptions): Promise<void>;
}

export interface ApiClientOptions {
  /** Defaults to the global `fetch`. */
  readonly fetch?: (input: string, init: RequestInit) => Promise<Response>;
  /** Prefix for every path; default `''` (same origin). */
  readonly baseUrl?: string;
  /** Default 15 000 ms for every request. */
  readonly timeoutMs?: number;
  /** Default 60 000 ms for a blob upload. */
  readonly uploadTimeoutMs?: number;
}

export function createApiClient(options: ApiClientOptions = {}): ApiClient {
  const doFetch = options.fetch ?? ((input: string, init: RequestInit) => fetch(input, init));
  const base = options.baseUrl ?? '';
  const defaultTimeout = options.timeoutMs ?? 15_000;
  const uploadTimeout = options.uploadTimeoutMs ?? 60_000;

  async function request(method: 'GET' | 'POST', path: string, body?: unknown, raw?: Bytes, opts: RequestOptions = {}): Promise<unknown> {
    const ctrl = linkedController(opts.signal);
    let timedOut = false;
    const ms = opts.timeoutMs ?? (raw !== undefined ? uploadTimeout : defaultTimeout);
    const timer = globalThis.setTimeout(() => {
      timedOut = true;
      ctrl.abort();
    }, ms);
    const stopped = () => (timedOut ? new ApiError('timeout', null, `the server did not answer within ${Math.round(ms / 1000)} s`) : new ApiError('aborted', null, 'request cancelled'));
    try {
      // Raced against the signal too: a fetch implementation that ignores `signal` still can't hang us.
      return await raceAbort(send(method, path, body, raw, ctrl.signal, stopped), ctrl.signal, stopped);
    } finally {
      globalThis.clearTimeout(timer);
      ctrl.abort(); // detach from the caller's signal
    }
  }

  async function send(method: 'GET' | 'POST', path: string, body: unknown, raw: Bytes | undefined, signal: AbortSignal, stopped: () => ApiError): Promise<unknown> {
    const init: RequestInit = { method, credentials: 'same-origin', headers: { Accept: 'application/json' }, cache: 'no-store', signal };
    if (raw !== undefined) {
      init.headers = { ...init.headers, 'Content-Type': 'application/octet-stream' };
      init.body = raw;
    } else if (method === 'POST') {
      init.headers = { ...init.headers, 'Content-Type': 'application/json' };
      init.body = JSON.stringify(body ?? {});
    }
    let res: Response;
    try {
      res = await doFetch(base + path, init);
    } catch (e) {
      if (signal.aborted) throw stopped();
      throw new ApiError('network', null, 'could not reach the server', { cause: e });
    }
    if (!res.ok) throw new ApiError(kindFor(res.status), res.status);
    const text = await res.text().catch(() => '');
    if (text === '') return {};
    try {
      return JSON.parse(text) as unknown;
    } catch (e) {
      throw new ApiError('bad-response', res.status, 'response is not JSON', { cause: e });
    }
  }

  const post = (path: string, body?: unknown, opts?: RequestOptions) => request('POST', path, body, undefined, opts);

  return {
    async status() {
      const r = obj(await request('GET', '/api/status'));
      return { claimed: bool(r.claimed) };
    },
    async registerOptions(auth) {
      return challenge<PublicKeyCredentialCreationOptionsJSON>(await post('/api/register/options', auth ?? {}));
    },
    async registerVerify(body) {
      const r = obj(await post('/api/register/verify', body));
      return { credentialId: str(r.credentialId) };
    },
    async loginOptions(opts) {
      return challenge<PublicKeyCredentialRequestOptionsJSON>(await post('/api/login/options', {}, opts));
    },
    async loginVerify(body, opts) {
      const r = obj(await post('/api/login/verify', body, opts));
      const c = obj(r.credential);
      const keys = epochKeys(r.keys);
      if (keys.delivery === null) throw bad('login without a delivery');
      return {
        vaultId: str(r.vaultId),
        credential: { prfSalt: str(c.prfSalt), publicKey: str(c.publicKey), wrappedPrivateKey: str(c.wrappedPrivateKey), epoch: int(c.epoch), binding: str(c.binding), kem: kemRecord(c.kem) },
        keys: { ...keys, delivery: keys.delivery },
      };
    },
    async recoveryParams(opts) {
      const r = obj(await request('GET', '/api/recovery/params', undefined, undefined, opts));
      return { vaultId: str(r.vaultId), version: int(r.version), salt: str(r.salt), pq: r.pq === true, pqSinceAt: r.pq === true ? sinceAt(r.pqSince) : null };
    },
    async recoveryLogin(authToken, opts) {
      const r = obj(await post('/api/recovery/login', { authToken }, opts));
      return { wrappedDk: str(r.wrappedDk), version: int(r.version), history: optStr(r.history) };
    },
    async recoveryRotate(body) {
      const r = obj(await post('/api/recovery/rotate', body));
      return { version: r.version === undefined ? body.version : int(r.version) };
    },
    async stepUpOptions(purpose) {
      return challenge<PublicKeyCredentialRequestOptionsJSON>(await post('/api/stepup/options', { purpose }));
    },
    async credentials() {
      const r = obj(await request('GET', '/api/credentials'));
      if (!Array.isArray(r.credentials)) throw bad('credentials');
      return r.credentials.map((c: unknown) => {
        const o = obj(c);
        return { id: str(o.id), publicKey: str(o.publicKey), epoch: int(o.epoch), binding: str(o.binding), bindingV: o.bindingV === 3 ? 3 : 2, kem: kemRecord(o.kem) };
      });
    },
    async keys(credentialId) {
      return epochKeys(await request('GET', `/api/keys?${new URLSearchParams({ credential: credentialId }).toString()}`));
    },
    async storeKem(body, opts) {
      const r = obj(await post('/api/credentials/kem', body, opts));
      return { epoch: int(r.epoch) };
    },
    async history(epoch, opts) {
      const r = obj(await request('GET', `/api/history?${new URLSearchParams({ epoch: String(epoch) }).toString()}`, undefined, undefined, opts));
      return optStr(r.history);
    },
    async uploadBlob(blob) {
      const r = obj(await request('POST', '/api/blobs', undefined, blob));
      return { key: str(r.key) };
    },
    async listBlobs(after, limit = MAX_PAGE) {
      const q = new URLSearchParams({ limit: String(Math.min(Math.max(1, limit), MAX_PAGE)) });
      if (after !== null) q.set('after', after);
      const r = obj(await request('GET', `/api/blobs?${q.toString()}`));
      if (!Array.isArray(r.blobs)) throw bad('blobs');
      const blobs = r.blobs.map((b: unknown) => {
        const o = obj(b);
        try {
          return { key: str(o.key), data: fromBase64Url(str(o.data)) };
        } catch (e) {
          if (e instanceof ApiError) throw e;
          throw bad('blob data');
        }
      });
      let prev = after;
      for (const b of blobs) {
        if (prev !== null && !(b.key > prev)) throw bad('blobs are not ascending after the cursor');
        prev = b.key;
      }
      return { blobs, more: bool(r.more) };
    },
    async inbox() {
      const r = obj(await request('GET', '/api/inbox'));
      if (!Array.isArray(r.senders) || !Array.isArray(r.items)) throw bad('no inbox lists');
      return {
        key: each([r.key], (o) => ({ version: int(o.version), epoch: int(o.epoch), publicKey: str(o.publicKey), wrappedPrivateKey: str(o.wrappedPrivateKey) }))[0] ?? null,
        // One broken record (storage damage, or someone's doing) must not hide the rest: it is left out.
        senders: each(r.senders, (o) => ({ id: str(o.id), publicKey: str(o.publicKey), label: str(o.label), epoch: int(o.epoch), keyVersion: int(o.keyVersion), binding: str(o.binding), createdAt: time(o.createdAt) })),
        items: each(r.items, (o) => ({ id: str(o.id), sender: str(o.sender), receivedAt: time(o.receivedAt), body: o.body })),
      };
    },
    async inboxCreateKey(body) {
      await post('/api/inbox/key', body);
    },
    async inboxPair(body) {
      await post('/api/inbox/senders', body);
    },
    async inboxRevoke(senderId) {
      await post('/api/inbox/senders/revoke', { senderId });
    },
    async inboxDone(sender, id) {
      await post('/api/inbox/done', { sender, id });
    },
    async logout(opts) {
      await post('/api/logout', {}, opts);
    },
  };
}

function kindFor(status: number): ApiErrorKind {
  if (status === 400) return 'bad-request';
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not-found';
  if (status === 409) return 'conflict';
  if (status === 413) return 'too-large';
  if (status === 429) return 'rate-limited';
  if (status >= 500) return 'server';
  return 'bad-response';
}

const bad = (what: string) => new ApiError('bad-response', null, `unexpected response: ${what}`);

function obj(v: unknown): Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw bad('not an object');
  return v as Record<string, unknown>;
}
function str(v: unknown): string {
  if (typeof v !== 'string') throw bad('expected a string');
  return v;
}
function bool(v: unknown): boolean {
  if (typeof v !== 'boolean') throw bad('expected a boolean');
  return v;
}
function int(v: unknown): number {
  const n = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 1) throw bad('expected a positive integer');
  return n;
}
/** A time from the server, to show: any valid one, as `YYYY-MM-DDTHH:MM:SSZ` (a broken one must not break a screen). */
function time(v: unknown): string {
  const ms = Date.parse(str(v));
  if (Number.isNaN(ms) || ms < 0 || ms > 253_402_300_799_000) throw bad('expected a time');
  return `${new Date(ms).toISOString().slice(0, 19)}Z`;
}
function optStr(v: unknown): string | null {
  return v === null || v === undefined ? null : str(v);
}
function delivery(v: unknown): DeliveryJSON {
  const o = obj(v);
  if (o.v === undefined) return { epoch: int(o.epoch), ephemeralPublicKey: str(o.ephemeralPublicKey), wrappedDk: str(o.wrappedDk) };
  if (o.v !== 3) throw bad('unknown delivery version');
  return { epoch: int(o.epoch), v: 3, ephemeralPublicKey: str(o.ephemeralPublicKey), kemCiphertext: str(o.kemCiphertext), wrappedDk: str(o.wrappedDk) };
}
function kemRecord(v: unknown): KemRecordJSON | null {
  if (v === null || v === undefined) return null;
  const o = obj(v);
  return { epoch: int(o.epoch), publicKey: str(o.publicKey), wrappedSeed: str(o.wrappedSeed), binding: str(o.binding) };
}
/** The records that can be read, in order. */
function each<T>(list: readonly unknown[], read: (o: Record<string, unknown>) => T): T[] {
  return list.flatMap((v) => {
    try {
      return [read(obj(v))];
    } catch {
      return [];
    }
  });
}
function epochKeys(v: unknown): EpochKeys {
  const r = obj(v);
  return { epoch: int(r.epoch), delivery: r.delivery === null || r.delivery === undefined ? null : delivery(r.delivery), history: optStr(r.history), kem: kemRecord(r.kem) };
}
function challenge<T>(v: unknown): ChallengeOptions<T> {
  const r = obj(v);
  return { options: obj(r.options) as T, challengeToken: str(r.challengeToken) };
}

/** The switch-over time from `pqSince: { version, createdAt }` (ISO), or `null` when it isn't one. */
function sinceAt(v: unknown): number | null {
  if (typeof v !== 'object' || v === null) return null;
  const at = (v as { createdAt?: unknown }).createdAt;
  const ms = typeof at === 'string' ? Date.parse(at) : NaN;
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}
