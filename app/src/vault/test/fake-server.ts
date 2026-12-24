/**
 * An in-memory server that follows docs/sync-protocol.md closely enough to test the client:
 * setup-code claim, challenge tokens (single use, purpose-bound), revocable passkey and recovery
 * sessions (cookies per client), step-up for registration and rotation, data-key epochs (deliveries,
 * histories, epoch-checked uploads), only-if-new storage, bucket-size checks and paged listing, and
 * protocol v3 (ML-KEM key records, v3 deliveries, the `pq` flag in the recovery record and its rules).
 * It does not verify WebAuthn signatures (the real Worker does, with @simplewebauthn/server).
 */
import type { InboxItemJSON, InboxKeyJSON, InboxSenderJSON } from '../api.ts';
import { fromBase64Url, fromUtf8, randomBytes, toBase64Url, toBytes, toHex, type Bytes } from '../bytes.ts';
import { itemIdOf, type InboxItemBody } from '../inbox-crypto.ts';
import { blobEpoch, isValidBlobSize } from '../seal.ts';

export interface StoredCred {
  publicKey: string;
  prfSalt: string;
  credentialKey: { publicKey: string; wrappedPrivateKey: string; epoch: number; binding: string };
}
export interface StoredRecovery {
  salt: string;
  authVerifier: string;
  wrappedDk: string;
  /** Written by the switch-over rotation and every one after it. */
  pq?: true;
  /** The switch-over's version and time, carried forward (as the Worker does). */
  pqSince?: { version: number; createdAt: string };
  createdAt?: string;
}
export interface StoredDelivery {
  /** 3: a hybrid (ECDH + ML-KEM) delivery, with `kemCiphertext`. */
  v?: 3;
  ephemeralPublicKey: string;
  kemCiphertext?: string;
  wrappedDk: string;
  /** Rotations only: the credential re-bound under that epoch's key (v3: over both public keys). */
  binding?: string;
}
/** A passkey's ML-KEM key record for one epoch. */
export interface StoredKem {
  publicKey: string;
  wrappedSeed: string;
  binding: string;
}

export interface FakeClient {
  readonly fetch: (input: string, init: RequestInit) => Promise<Response>;
  /** Simulate no connectivity for this client. */
  offline: boolean;
  /** Blob listing requests never answer (a slow or hanging network). */
  hangList: boolean;
  /** Requests whose path matches never answer, and ignore their abort signal (a server that went quiet). */
  hang: ((path: string) => boolean) | null;
  /** Requests whose path matches reach the server, but the answer is lost (the network fails on the way back). */
  loseAnswer: ((path: string) => boolean) | null;
  /** Drop this client's session cookie (expired). */
  expireSession(): void;
  /** The raw cookie value (a stolen copy, for tests). */
  readonly cookie: string | null;
  /** Replace the cookie (replay a stolen one, for tests). */
  setCookie(cookie: string | null): void;
}

interface Session {
  kind: 'passkey' | 'recovery';
  cid?: string;
  rv?: number;
}

type Result = { status: number; json?: unknown; session?: Session | 'clear' };

export class FakeServer {
  claimed: { vaultId: string } | null = null;
  readonly creds = new Map<string, StoredCred>();
  readonly recovery = new Map<number, StoredRecovery>();
  /** `<epoch>/<credentialId>` → delivery. */
  readonly deliveries = new Map<string, StoredDelivery>();
  /** `<epoch>/<credentialId>` → ML-KEM key record. */
  readonly kems = new Map<string, StoredKem>();
  /** epoch → history (base64url). */
  readonly histories = new Map<number, string>();
  readonly blobs = new Map<string, Bytes>();
  /** Revoked session ids (the cookie value stands in for the id). */
  readonly revoked = new Set<string>();
  /** Every request body seen (for "nothing secret is sent" checks). */
  readonly requests: { path: string; body: string | Bytes }[] = [];
  /** Page size cap (the real server allows up to 200). */
  maxPage = 200;
  /** Runs before each request is handled (e.g. to let another device act first, modelling a race). */
  beforeRequest: ((method: string, path: string) => Promise<void>) | null = null;
  /** Answer requests to these paths with this status (e.g. 503) until removed. */
  readonly failing = new Map<string, number>();
  /** Server clock for blob keys (ms). Tests may move it to model a slow upload. */
  clock = 1_800_000_000_000;
  /**
   * The Bitcoin price the Worker would pass on from mempool.space, in cents per BTC: `GET /api/price` answers
   * `priceCents`, `GET /api/price/history?ts=` answers `priceAt(ts)` (null: no price, 404). Fixed, so tests never drift.
   */
  priceCents = 9_500_000;
  /**
   * When set, `GET /api/price` answers as the Worker does while mempool is down and it still has the last good
   * price: `priceCents` from this time (ms), marked stale. Otherwise the answer is from now.
   */
  priceKeptAt: number | null = null;
  priceAt: (unixSeconds: number) => number | null = () => this.priceCents;
  /**
   * `GET /api/price/series?days=` answers this day's last and highest price for each of the last `days` UTC days
   * (null: none that day). By default `priceAt` at the day's start, for both.
   */
  priceDay: (dayStartSeconds: number) => { closeCents: number; highCents: number } | null = (day) => {
    const c = this.priceAt(day);
    return c === null ? null : { closeCents: c, highCents: c };
  };
  /** `GET /api/price/chart?range=` answers this (null: every exchange down, 502): `{ step, points, high, low }`. */
  priceChart: (range: string) => unknown = () => null;
  /** The inbox (docs/sync-protocol.md, "Inbox"): as stored, so tests can plant and tamper. */
  readonly inbox = {
    key: null as InboxKeyJSON | null,
    senders: new Map<string, Omit<InboxSenderJSON, 'id'>>(),
    revoked: new Set<string>(),
    items: [] as InboxItemJSON[],
    /** `<sender>/<item id>`. */
    done: new Set<string>(),
  };
  private readonly sessions = new Map<string, Session>();
  private readonly challenges = new Map<string, { challenge: string; type: 'create' | 'get'; purpose?: string; cookie?: string }>();

  constructor(readonly setupCode: string) {}

  client(): FakeClient {
    let cookie: string | null = null;
    const c: FakeClient = {
      offline: false,
      hangList: false,
      hang: null,
      loseAnswer: null,
      expireSession: () => {
        cookie = null;
      },
      get cookie() {
        return cookie;
      },
      setCookie: (v) => {
        cookie = v;
      },
      fetch: async (input, init) => {
        if (c.offline) throw new TypeError('fetch failed');
        if (c.hang?.(input) === true) return new Promise<Response>(() => undefined);
        if (c.hangList && (init.method ?? 'GET') === 'GET' && input.startsWith('/api/blobs')) return new Promise<Response>(() => undefined);
        if (init.credentials !== 'same-origin') throw new Error('fake server: credentials must be same-origin');
        const res = await this.handle(input, init, cookie);
        if (res.session === 'clear') cookie = null;
        else if (res.session !== undefined) {
          cookie = toHex(randomBytes(16));
          this.sessions.set(cookie, res.session);
        }
        if (c.loseAnswer?.(input) === true) throw new TypeError('fetch failed');
        return new Response(res.json === undefined ? null : JSON.stringify(res.json), { status: res.status, headers: { 'Content-Type': 'application/json' } });
      },
    };
    return c;
  }

  /** Sorted blob keys. */
  keys(): string[] {
    return [...this.blobs.keys()].sort();
  }

  /** The current recovery version = data-key epoch (0 before the claim). */
  epoch(): number {
    const vs = [...this.recovery.keys()];
    return vs.length === 0 ? 0 : Math.max(...vs);
  }

  private live(cookie: string | null): Session | null {
    if (cookie === null || this.revoked.has(cookie)) return null;
    const s = this.sessions.get(cookie);
    if (s === undefined) return null;
    if (s.kind === 'recovery' && s.rv !== this.epoch()) return null;
    return s;
  }

  private newestDelivery(credId: string): { epoch: number; v?: 3; ephemeralPublicKey: string; kemCiphertext?: string; wrappedDk: string } | null {
    for (let e = this.epoch(); e >= 1; e--) {
      const d = this.deliveries.get(`${e}/${credId}`);
      if (d !== undefined) {
        return d.v === 3 ? { epoch: e, v: 3, ephemeralPublicKey: d.ephemeralPublicKey, kemCiphertext: d.kemCiphertext as string, wrappedDk: d.wrappedDk } : { epoch: e, ephemeralPublicKey: d.ephemeralPublicKey, wrappedDk: d.wrappedDk };
      }
    }
    return null;
  }

  /** A credential's newest ML-KEM key record, with its epoch. */
  newestKem(credId: string): (StoredKem & { epoch: number }) | null {
    for (let e = this.epoch(); e >= 1; e--) {
      const k = this.kems.get(`${e}/${credId}`);
      if (k !== undefined) return { epoch: e, ...k };
    }
    return null;
  }

  /** The current recovery record has `pq: true` (protocol v3 is on). */
  pqOn(): boolean {
    return this.recovery.get(this.epoch())?.pq === true;
  }

  /** The switch-over as the current recovery record carries it (`null` when off). */
  pqSince(): { version: number; createdAt: string } | null {
    return this.pqOn() ? (this.recovery.get(this.epoch())?.pqSince ?? null) : null;
  }

  private async recoveryTokenOk(authToken: unknown): Promise<boolean> {
    const rec = this.recovery.get(this.epoch());
    if (rec === undefined || !isB64u(authToken, 32)) return false;
    return toBase64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', fromBase64Url(authToken as string)))) === rec.authVerifier;
  }

  private async handle(input: string, init: RequestInit, cookie: string | null): Promise<Result> {
    const url = new URL(input, 'https://basis.example');
    const method = init.method ?? 'GET';
    const headers = (init.headers ?? {}) as Record<string, string>;
    await this.beforeRequest?.(method, url.pathname);
    const failure = this.failing.get(url.pathname);
    if (failure !== undefined) return { status: failure, json: { error: 'injected' } };
    const session = this.live(cookie);
    let body: unknown = null;
    if (method !== 'GET') {
      const ct = headers['Content-Type'];
      if (url.pathname === '/api/blobs') {
        if (ct !== 'application/octet-stream') return { status: 415 };
        const raw = toBytes(init.body as Uint8Array);
        this.requests.push({ path: url.pathname, body: raw });
        body = raw;
      } else {
        if (ct !== 'application/json') return { status: 415 };
        this.requests.push({ path: url.pathname, body: init.body as string });
        body = JSON.parse(init.body as string) as unknown;
      }
    }
    const b = body as Record<string, unknown>;
    switch (`${method} ${url.pathname}`) {
      case 'GET /api/status':
        return { status: 200, json: { claimed: this.claimed !== null } };
      case 'GET /api/price':
        return { status: 200, json: this.priceKeptAt === null ? { usdCents: this.priceCents, asOf: Date.now(), source: 'mempool' } : { usdCents: this.priceCents, asOf: this.priceKeptAt, source: 'mempool', stale: true } };
      case 'GET /api/price/history': {
        const ts = Number(url.searchParams.get('ts'));
        const cents = Number.isSafeInteger(ts) && ts > 0 ? this.priceAt(Math.floor(ts / 3600) * 3600) : null;
        return cents === null ? { status: 404, json: { error: 'no price' } } : { status: 200, json: { usdCents: cents } };
      }
      case 'GET /api/price/chart': {
        const chart = this.priceChart(url.searchParams.get('range') ?? '');
        return chart === null ? { status: 502, json: { error: 'bad_gateway' } } : { status: 200, json: chart };
      }
      case 'GET /api/price/series': {
        const raw = url.searchParams.get('days') ?? '';
        if (!/^\d{1,6}$/.test(raw) || Number(raw) < 1) return { status: 400, json: { error: 'bad_request' } };
        const days = Math.min(Number(raw), 3660);
        const now = Math.floor(Date.now() / 1000);
        const today = now - (now % 86_400);
        const points: [number, number, number][] = [];
        for (let d = today - (days - 1) * 86_400; d <= today; d += 86_400) {
          const p = this.priceDay(d);
          if (p !== null) points.push([d, p.closeCents, p.highCents]);
        }
        return points.length === 0 ? { status: 502, json: { error: 'bad_gateway' } } : { status: 200, json: { points } };
      }
      case 'POST /api/register/options': {
        if (session === null) {
          if (this.claimed !== null) return { status: 401 };
          if (b.setupCode !== this.setupCode) return { status: 401 };
        }
        const challenge = toBase64Url(randomBytes(32));
        const challengeToken = toBase64Url(randomBytes(16));
        this.challenges.set(challengeToken, { challenge, type: 'create' });
        return {
          status: 200,
          json: {
            challengeToken,
            options: {
              rp: { id: 'basis.example', name: 'Bitcoin Basis' },
              user: { id: toBase64Url(randomBytes(16)), name: 'owner', displayName: 'Bitcoin Basis' },
              challenge,
              pubKeyCredParams: [{ alg: -7, type: 'public-key' }],
              authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
              excludeCredentials: [...this.creds.keys()].map((id) => ({ id, type: 'public-key' })),
              extensions: { prf: {} },
            },
          },
        };
      }
      case 'POST /api/register/verify': {
        const claim = b.claim as { vaultId: string; recovery: StoredRecovery } | undefined;
        if (claim !== undefined && this.claimed !== null) return { status: 409 };
        if (claim === undefined && this.claimed === null) return { status: 400 };
        const response = b.response as { id: string; rawId: string; type: string; response: { clientDataJSON: string; publicKey?: string } };
        const key = b.credentialKey as StoredCred['credentialKey'] | undefined;
        const delivery = b.delivery as (StoredDelivery & { epoch: number }) | undefined;
        if (!isB64u(b.prfSalt, 32) || !key || !isB64u(key.publicKey, 65) || !isB64u(key.binding, 28) || typeof key.wrappedPrivateKey !== 'string') return { status: 400 };
        if (!delivery || !isB64u(delivery.ephemeralPublicKey, 65) || !isB64u(delivery.wrappedDk, 60)) return { status: 400 };
        const kem = b.kem as StoredKem | undefined;
        if (kem !== undefined && !isKem(kem)) return { status: 400 };
        if (delivery.v !== undefined && (delivery.v !== 3 || !isB64u(delivery.kemCiphertext, 1568) || kem === undefined)) return { status: 400 };
        if (claim !== undefined && (!isB64u(claim.vaultId, 16) || !isB64u(claim.recovery.salt, 32) || !isB64u(claim.recovery.authVerifier, 32) || !isB64u(claim.recovery.wrappedDk, 60))) return { status: 400 };
        let stepUpToken: string | null = null;
        if (claim === undefined) {
          if (session === null) return { status: 401 };
          const stepUp = b.stepUp as { authToken?: string; challengeToken?: string; response?: { id: string; response: { clientDataJSON: string } } } | undefined;
          if (stepUp === undefined) return { status: 401 };
          if (stepUp.authToken !== undefined) {
            if (!(await this.recoveryTokenOk(stepUp.authToken))) return { status: 401 };
          } else {
            if (!this.peekChallenge(stepUp.challengeToken, stepUp.response?.response.clientDataJSON ?? '', 'get', 'register', cookie)) return { status: 401 };
            if (!this.creds.has(stepUp.response?.id ?? '')) return { status: 401 };
            stepUpToken = stepUp.challengeToken as string;
          }
        }
        const epoch = claim === undefined ? this.epoch() : 1;
        if (key.epoch !== epoch || delivery.epoch !== epoch) return { status: 409 };
        if (claim === undefined && this.pqOn() && (kem === undefined || delivery.v !== 3)) return { status: 409 };
        if (response.id !== response.rawId || response.type !== 'public-key') return { status: 400 };
        if (this.creds.has(response.id)) return { status: 409 };
        if (!this.peekChallenge(b.challengeToken, response.response.clientDataJSON, 'create')) return { status: 400 };
        this.challenges.delete(b.challengeToken as string);
        if (stepUpToken !== null) this.challenges.delete(stepUpToken);
        if (claim !== undefined) {
          this.claimed = { vaultId: claim.vaultId };
          this.recovery.set(1, claim.recovery);
        }
        this.deliveries.set(
          `${epoch}/${response.id}`,
          delivery.v === 3 ? { v: 3, ephemeralPublicKey: delivery.ephemeralPublicKey, kemCiphertext: delivery.kemCiphertext as string, wrappedDk: delivery.wrappedDk } : { ephemeralPublicKey: delivery.ephemeralPublicKey, wrappedDk: delivery.wrappedDk },
        );
        if (kem !== undefined) this.kems.set(`${epoch}/${response.id}`, { publicKey: kem.publicKey, wrappedSeed: kem.wrappedSeed, binding: kem.binding });
        this.creds.set(response.id, { publicKey: response.response.publicKey ?? '', prfSalt: b.prfSalt as string, credentialKey: key });
        return { status: 201, json: { credentialId: response.id }, session: { kind: 'passkey', cid: response.id } };
      }
      case 'POST /api/login/options':
      case 'POST /api/stepup/options': {
        const stepup = url.pathname === '/api/stepup/options';
        if (stepup && (session === null || session.kind !== 'passkey')) return { status: 401 };
        if (stepup && b.purpose !== 'register' && b.purpose !== 'rotate') return { status: 400 };
        const challenge = toBase64Url(randomBytes(32));
        const challengeToken = toBase64Url(randomBytes(16));
        this.challenges.set(challengeToken, { challenge, type: 'get', ...(stepup ? { purpose: b.purpose as string, cookie: cookie as string } : {}) });
        return { status: 200, json: { challengeToken, options: { challenge, rpId: 'basis.example', userVerification: 'required', allowCredentials: [] } } };
      }
      case 'POST /api/login/verify': {
        const response = b.response as { id: string; response: { clientDataJSON: string; signature: string } };
        if (!this.peekChallenge(b.challengeToken, response.response.clientDataJSON, 'get')) return { status: 401 };
        const cred = this.creds.get(response.id);
        if (cred === undefined || this.claimed === null || response.response.signature === '') return { status: 401 };
        this.challenges.delete(b.challengeToken as string);
        const delivery = this.newestDelivery(response.id);
        if (delivery === null) return { status: 500 };
        return {
          status: 200,
          json: {
            vaultId: this.claimed.vaultId,
            credential: { prfSalt: cred.prfSalt, ...cred.credentialKey, kem: this.newestKem(response.id) },
            keys: { epoch: this.epoch(), delivery, history: this.histories.get(delivery.epoch) ?? null },
          },
          session: { kind: 'passkey', cid: response.id },
        };
      }
      case 'GET /api/credentials': {
        if (session?.kind !== 'passkey') return { status: 401 };
        const current = this.epoch();
        return {
          status: 200,
          json: {
            credentials: [...this.creds].map(([id, c]) => {
              const d = c.credentialKey.epoch === current ? undefined : this.deliveries.get(`${current}/${id}`);
              const kem = this.newestKem(id);
              return d?.binding === undefined
                ? { id, publicKey: c.credentialKey.publicKey, epoch: c.credentialKey.epoch, binding: c.credentialKey.binding, bindingV: 2, kem }
                : { id, publicKey: c.credentialKey.publicKey, epoch: current, binding: d.binding, bindingV: d.v === 3 ? 3 : 2, kem };
            }),
          },
        };
      }
      case 'GET /api/keys': {
        if (session?.kind !== 'passkey') return { status: 401 };
        const id = url.searchParams.get('credential') ?? '';
        const delivery = this.newestDelivery(id);
        return { status: 200, json: { epoch: this.epoch(), delivery, history: delivery === null ? null : (this.histories.get(delivery.epoch) ?? null), kem: this.newestKem(id) } };
      }
      case 'POST /api/credentials/kem': {
        if (session?.kind !== 'passkey') return { status: 401 };
        const id = b.credentialId as string;
        if (!isKem(b)) return { status: 400 };
        if (session.cid !== id) return { status: 403 };
        if (!this.creds.has(id)) return { status: 404 };
        const current = this.epoch();
        if (b.epoch !== current) return { status: 409 };
        const before = this.newestKem(id);
        if (before !== null && before.publicKey !== b.publicKey) return { status: 409 };
        if (this.kems.has(`${current}/${id}`)) return { status: 409 };
        this.kems.set(`${current}/${id}`, { publicKey: b.publicKey as string, wrappedSeed: b.wrappedSeed as string, binding: b.binding as string });
        return { status: 201, json: { epoch: current } };
      }
      case 'GET /api/history': {
        if (session?.kind !== 'passkey') return { status: 401 };
        const e = Number(url.searchParams.get('epoch'));
        if (!Number.isSafeInteger(e) || e < 1) return { status: 400 };
        return { status: 200, json: { epoch: e, history: e > 1 && e <= this.epoch() ? (this.histories.get(e) ?? null) : null } };
      }
      case 'GET /api/recovery/params': {
        const v = this.epoch();
        if (this.claimed === null || v === 0) return { status: 404 };
        return { status: 200, json: { vaultId: this.claimed.vaultId, version: v, salt: (this.recovery.get(v) as StoredRecovery).salt, pq: this.pqOn(), pqSince: this.pqSince() } };
      }
      case 'POST /api/recovery/login': {
        const v = this.epoch();
        if (v === 0 || !(await this.recoveryTokenOk(b.authToken))) return { status: 401 };
        const rec = this.recovery.get(v) as StoredRecovery;
        return { status: 200, json: { wrappedDk: rec.wrappedDk, version: v, history: this.histories.get(v) ?? null }, session: { kind: 'recovery', rv: v } };
      }
      case 'POST /api/recovery/rotate': {
        if (session?.kind !== 'passkey') return { status: 401 };
        const v = this.epoch() + 1;
        if (b.version !== v) return { status: 409 };
        if (!isB64u(b.salt, 32) || !isB64u(b.authVerifier, 32) || !isB64u(b.wrappedDk, 60) || !isB64u(b.history, 12 + 32 * (v - 1) + 16)) return { status: 400 };
        const deliveries = b.deliveries as Record<string, StoredDelivery>;
        const ids = [...this.creds.keys()];
        if (Object.keys(deliveries).length !== ids.length || !ids.every((id) => Object.hasOwn(deliveries, id))) return { status: 409 };
        if (!ids.every((id) => isB64u(deliveries[id]?.binding, 28))) return { status: 400 };
        if (b.pq !== undefined && b.pq !== true) return { status: 400 };
        const pq = b.pq === true;
        if (ids.some((id) => deliveries[id]?.v === 3 && !isB64u(deliveries[id].kemCiphertext, 1568))) return { status: 400 };
        if (this.pqOn() && !pq) return { status: 409 };
        if (ids.some((id) => (deliveries[id]?.v === 3) !== pq)) return { status: 409 };
        const cur = this.epoch();
        if (pq && !ids.every((id) => this.kems.has(`${cur}/${id}`) || (this.deliveries.get(`${cur}/${id}`)?.v === 3 && this.deliveries.get(`${cur}/${id}`)?.binding !== undefined))) return { status: 409 };
        const stepUp = b.stepUp as { challengeToken?: string; response?: { id: string; response: { clientDataJSON: string } } } | undefined;
        if (!stepUp || !this.peekChallenge(stepUp.challengeToken, stepUp.response?.response.clientDataJSON ?? '', 'get', 'rotate', cookie)) return { status: 401 };
        if (!this.creds.has(stepUp.response?.id ?? '')) return { status: 401 };
        this.challenges.delete(stepUp.challengeToken as string);
        this.histories.set(v, b.history as string);
        for (const id of ids) this.deliveries.set(`${v}/${id}`, deliveries[id] as StoredDelivery);
        const createdAt = new Date(this.clock).toISOString();
        const before = this.recovery.get(v - 1);
        const since = pq ? (before?.pq === true && before.pqSince !== undefined ? before.pqSince : { version: v, createdAt }) : null;
        this.recovery.set(v, { salt: b.salt as string, authVerifier: b.authVerifier as string, wrappedDk: b.wrappedDk as string, ...(since === null ? {} : { pq: true as const, pqSince: since }), createdAt });
        return { status: 201, json: { version: v } };
      }
      case 'POST /api/blobs': {
        if (session === null) return { status: 401 };
        const raw = body as Bytes;
        if (!isValidBlobSize(raw.length) || raw[0] !== 2) return { status: 400 };
        if (blobEpoch(raw) !== this.epoch()) return { status: 409 };
        const key = `e/${String(this.clock++).padStart(13, '0')}-${toHex(randomBytes(8))}`;
        this.blobs.set(key, raw);
        return { status: 201, json: { key } };
      }
      case 'GET /api/blobs': {
        if (session === null) return { status: 401 };
        const after = url.searchParams.get('after');
        if (after !== null && !/^e\/\d{13}/.test(after)) return { status: 400 };
        const limit = Math.min(Number(url.searchParams.get('limit') ?? '100'), 200, this.maxPage);
        const keys = this.keys().filter((k) => after === null || k > after);
        const page = keys.slice(0, limit);
        return { status: 200, json: { blobs: page.map((key) => ({ key, data: toBase64Url(this.blobs.get(key) as Bytes) })), more: keys.length > page.length } };
      }
      case 'GET /api/inbox/key': {
        const { key } = this.inbox;
        return key === null || this.claimed === null ? { status: 404 } : { status: 200, json: { vaultId: this.claimed.vaultId, version: key.version, publicKey: key.publicKey } };
      }
      case 'GET /api/inbox': {
        if (session?.kind !== 'passkey') return { status: 401 };
        const senders = [...this.inbox.senders].filter(([id]) => !this.inbox.revoked.has(id)).map(([id, s]) => ({ id, ...s }));
        const items = this.inbox.items.filter((i) => senders.some((s) => s.id === i.sender) && !this.inbox.done.has(`${i.sender}/${i.id}`));
        return { status: 200, json: { key: this.inbox.key, senders, items } };
      }
      case 'POST /api/inbox/key': {
        if (session?.kind !== 'passkey') return { status: 401 };
        if (b.version !== (this.inbox.key?.version ?? 0) + 1 || b.epoch !== this.epoch()) return { status: 409 };
        this.inbox.key = b as unknown as InboxKeyJSON;
        return { status: 201, json: { version: b.version } };
      }
      case 'POST /api/inbox/senders': {
        if (session?.kind !== 'passkey') return { status: 401 };
        const { senderId, ...s } = b as unknown as Omit<InboxSenderJSON, 'id' | 'createdAt'> & { senderId: string };
        if (s.epoch !== this.epoch() || s.keyVersion !== this.inbox.key?.version || this.inbox.senders.has(senderId)) return { status: 409 };
        this.inbox.senders.set(senderId, { ...s, createdAt: new Date(this.clock).toISOString() });
        return { status: 201, json: { senderId } };
      }
      case 'POST /api/inbox/senders/revoke': {
        if (session?.kind !== 'passkey') return { status: 401 };
        const id = b.senderId as string;
        if (!this.inbox.senders.has(id)) return { status: 404 };
        if (this.inbox.revoked.has(id)) return { status: 409 };
        this.inbox.revoked.add(id);
        return { status: 201, json: {} };
      }
      case 'POST /api/inbox/items': {
        // The real server checks the signature and the sender (worker/test/inbox.test.ts); here only the shape of the answer matters.
        const body = b as unknown as InboxItemBody;
        if (!this.inbox.senders.has(body.sender) || this.inbox.revoked.has(body.sender)) return { status: 401 };
        const id = await itemIdOf(fromBase64Url(body.ciphertext));
        if (this.inbox.items.some((i) => i.id === id)) return { status: 409 };
        this.inbox.items.push({ id, sender: body.sender, receivedAt: new Date(this.clock).toISOString(), body });
        return { status: 201, json: { id } };
      }
      case 'POST /api/inbox/done': {
        if (session?.kind !== 'passkey') return { status: 401 };
        const key = `${b.sender as string}/${b.id as string}`;
        if (this.inbox.done.has(key)) return { status: 409 };
        this.inbox.done.add(key);
        return { status: 201, json: {} };
      }
      case 'POST /api/logout':
        if (cookie !== null && this.sessions.has(cookie)) this.revoked.add(cookie);
        return { status: 200, json: {}, session: 'clear' };
      default:
        return { status: 404 };
    }
  }

  /** Checks a challenge token (purpose, session, clientData) without spending it. */
  private peekChallenge(token: unknown, clientDataJSON: string, type: 'create' | 'get', purpose?: string, cookie?: string | null): boolean {
    if (typeof token !== 'string') return false;
    const c = this.challenges.get(token);
    if (c === undefined || c.type !== type || c.purpose !== purpose) return false;
    if (purpose !== undefined && c.cookie !== cookie) return false;
    const data = JSON.parse(fromUtf8(fromBase64Url(clientDataJSON))) as { type: string; challenge: string };
    return data.type === `webauthn.${type}` && data.challenge === c.challenge;
  }
}

function isKem(v: unknown): boolean {
  const k = v as Record<string, unknown> | null;
  return k !== null && typeof k === 'object' && isB64u(k.publicKey, 1568) && isB64u(k.wrappedSeed, 92) && isB64u(k.binding, 28);
}

function isB64u(v: unknown, bytes: number): boolean {
  if (typeof v !== 'string' || /[+/=]/.test(v)) return false;
  try {
    return fromBase64Url(v).length === bytes;
  } catch {
    return false;
  }
}
