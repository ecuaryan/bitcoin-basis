/** A sender for tests: what `tools/inbox.mjs` does, against the fake server. */
import { fromBase64Url, utf8, type Bytes } from '../bytes.ts';
import { confirmationCode, formatPairingCode, sealItem, senderIdOf, type InboxItemBody, type InboxScope } from '../inbox-crypto.ts';
import type { FakeServer } from './fake-server.ts';

export class TestSender {
  private pinned: { scope: InboxScope; inboxPublic: Bytes } | null = null;
  private constructor(
    readonly label: string,
    readonly id: string,
    readonly publicKey: Bytes,
    readonly privateKey: CryptoKey,
  ) {}

  static async create(label = 'Claude'): Promise<TestSender> {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
    const publicKey = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
    return new TestSender(label, await senderIdOf(publicKey), publicKey, pair.privateKey);
  }

  get pairingCode(): string {
    return formatPairingCode(this.label, this.publicKey);
  }

  /** Reads the server's inbox key and pins it if the owner's code matches. */
  async confirm(server: FakeServer, code: string): Promise<boolean> {
    if (server.inbox.key === null || server.claimed === null) return false;
    const scope: InboxScope = { vaultId: server.claimed.vaultId, keyVersion: server.inbox.key.version, senderId: this.id };
    const inboxPublic = fromBase64Url(server.inbox.key.publicKey);
    if ((await confirmationCode(scope, this.label, inboxPublic, this.publicKey)) !== code) return false;
    this.pinned = { scope, inboxPublic };
    return true;
  }

  async seal(proposal: unknown): Promise<InboxItemBody> {
    if (this.pinned === null) throw new Error('confirm first');
    return sealItem(utf8(JSON.stringify(proposal)), this.pinned.scope, this.pinned.inboxPublic, this.privateKey);
  }

  async send(server: FakeServer, proposal: unknown): Promise<number> {
    const res = await server.client().fetch('/api/inbox/items', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(await this.seal(proposal)) });
    return res.status;
  }
}
