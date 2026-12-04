#!/usr/bin/env node
// After post-quantum protection is on (protocol v3, docs/sync-protocol.md), delete the classic (v2, ECDH-only)
// deliveries epoch/<e>/cred/<id> of every epoch e before the first post-quantum one: nothing reads them any more,
// and someone with a copy of storage and a future quantum computer could open the old data keys from them.
// Dry run by default; nothing is deleted without --apply.
//   node tools/delete-classic-deliveries.mjs --account-id <id> [--apply] [--backup-lifecycle]
//        [--data-bucket bitcoin-basis-data] [--backup-bucket bitcoin-basis-backup]
// Refuses unless the current recovery record has `pq: true` and every passkey (cred/<id>) has a v3 delivery in
// the current epoch; stops on any read error, a gap in the recovery records or a switch-over they disagree on.
// Only keys of exactly the form epoch/<6 digits>/cred/<id> with an epoch below the first post-quantum one, whose
// body is a classic delivery (no v: 3, no kemCiphertext), are ever deleted: never histories, ML-KEM records,
// recovery records, passkeys or blobs.
// --backup-lifecycle also adds, to the backup bucket (locked, so nothing can be deleted there now), one R2
// lifecycle rule per pre-switch epoch e, scoped to exactly vault/<vaultId>/epoch/<e>/cred/, deleting objects
// 366 days after upload (the day after their lock ends). Without --apply it only prints the rules; with it, it
// keeps every existing rule, adds these, and prints the bucket's rules as they are afterwards.
// Uses the Cloudflare API with your `wrangler login` (or CLOUDFLARE_API_TOKEN), like restore-backup.mjs. The token
// is never printed. Object names are printed; nothing else about the data is.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { classicDeliveryEpoch, isClassicDelivery, postQuantumSince, recoveryVersions, six } from "./pq-epochs.mjs";
import { apiBase, DEFAULTS, getToken, makeClient } from "./restore-backup.mjs";

export { classicDeliveryEpoch, isClassicDelivery, postQuantumSince, recoveryVersions, six };

export const LIFECYCLE_DAYS = 366;
const DAY_SECONDS = 86_400;
const RULE_PREFIX = "bb-classic-deliveries-";

/** The lifecycle rules for the backup copies of the classic deliveries of epochs 1 .. firstPq − 1. */
export function lifecycleRules(vaultId, firstPq) {
  const rules = [];
  for (let e = 1; e < firstPq; e++) {
    rules.push({
      id: `${RULE_PREFIX}${vaultId}-${six(e)}`,
      enabled: true,
      conditions: { prefix: `vault/${vaultId}/epoch/${six(e)}/cred/` },
      deleteObjectsTransition: { condition: { type: "Age", maxAge: LIFECYCLE_DAYS * DAY_SECONDS } },
    });
  }
  return rules;
}

/** The bucket's rules with ours added: every other rule kept as it is, any older copy of ours replaced. */
export function mergeRules(existing, ours) {
  const ids = new Set(ours.map((r) => r.id));
  return [...existing.filter((r) => !ids.has(r.id)), ...ours];
}

export function parseArgs(argv) {
  const o = { apply: false, lifecycle: false, help: false, accountId: process.env.CLOUDFLARE_ACCOUNT_ID ?? null, data: DEFAULTS.data, backup: DEFAULTS.backup };
  const value = (i, name) => {
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("--")) throw new Error(`${name} needs a value`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--apply") o.apply = true;
    else if (a === "--backup-lifecycle") o.lifecycle = true;
    else if (a === "--help" || a === "-h") o.help = true;
    else if (a === "--account-id") o.accountId = value(i++, a);
    else if (a === "--data-bucket") o.data = value(i++, a);
    else if (a === "--backup-bucket") o.backup = value(i++, a);
    else throw new Error(`Unknown option ${a}`);
  }
  if (o.data === o.backup) throw new Error("data and backup bucket must differ");
  return o;
}

/** An object's JSON; any failure (a read error, not JSON) throws, so the run stops before deleting anything. */
const json = async (client, bucket, key) => {
  const bytes = await client.get(bucket, key);
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new Error(`${key} is not readable JSON; nothing was deleted`);
  }
};

/** What would be deleted, after every check. Throws (deleting nothing) when a check fails. */
export async function plan(client, o) {
  const claimed = await json(client, o.data, "meta/claimed").catch(() => null);
  const vaultId = claimed?.vaultId;
  if (typeof vaultId !== "string" || !/^[A-Za-z0-9_-]{22}$/.test(vaultId)) throw new Error(`${o.data} has no readable meta/claimed: is this the right bucket?`);
  const { current, firstPq } = await postQuantumSince(recoveryVersions((await client.list(o.data, "recovery/")).keys), (v) => json(client, o.data, `recovery/${six(v)}`));
  if (current === null) throw new Error(`${o.data} has no recovery record.`);
  if (firstPq === null) throw new Error(`Post-quantum protection is not on: recovery/${six(current)} has no "pq": true. Turn it on in Settings first; nothing was deleted.`);
  const ids = (await client.list(o.data, "cred/")).keys.map((k) => k.slice("cred/".length)).filter((id) => id !== "" && !id.includes("/"));
  if (ids.length === 0) throw new Error(`${o.data} has no passkeys (cred/).`);
  const notV3 = [];
  for (const id of ids) {
    const d = await json(client, o.data, `epoch/${six(current)}/cred/${id}`).catch(() => null);
    if (d?.v !== 3 || typeof d.kemCiphertext !== "string") notV3.push(id);
  }
  if (notV3.length > 0) throw new Error(`${notV3.length} passkey(s) have no post-quantum (v3) delivery in epoch ${current}: ${notV3.join(", ")}. Nothing was deleted (see docs/sync-protocol.md, known races).`);
  const keys = (await client.list(o.data, "epoch/")).keys.filter((k) => classicDeliveryEpoch(k, firstPq) !== null).sort();
  // Every one must really be classic: a post-quantum delivery among them means the records were tampered with.
  for (const k of keys) await assertClassic(client, o.data, k);
  return { vaultId, current, firstPq, passkeys: ids.length, keys, rules: lifecycleRules(vaultId, firstPq) };
}

async function assertClassic(client, bucket, key) {
  if (!isClassicDelivery(await json(client, bucket, key))) throw new Error(`refusing to delete ${key}: it is a post-quantum (v3) delivery, so the recovery records look tampered with. Nothing more was deleted.`);
}

const printRules = (rules, out) => {
  if (rules.length === 0) out("  (none)");
  for (const r of rules) {
    const age = r.deleteObjectsTransition?.condition;
    const when = age?.type === "Age" ? `delete after ${age.maxAge / DAY_SECONDS} days` : age?.type === "Date" ? `delete on ${age.date}` : "no delete";
    out(`  ${r.id}: prefix "${r.conditions?.prefix ?? ""}", ${when}${r.enabled === false ? " (disabled)" : ""}`);
  }
};

export async function run(o, client, out = console.log) {
  const p = await plan(client, o);
  out(`Vault ${p.vaultId}: post-quantum since epoch ${p.firstPq} (current ${p.current}); all ${p.passkeys} passkey(s) have a v3 delivery.`);
  out(`${p.keys.length} classic delivery(ies) in ${o.data} from epochs 1-${p.firstPq - 1}.`);
  let deleted = 0;
  if (!o.apply) {
    for (const k of p.keys) out(`  would delete ${k}`);
  } else {
    for (const k of p.keys) {
      // Checked again right before each delete: nothing outside epoch/<e>/cred/ (e < firstPq), and nothing post-quantum.
      if (classicDeliveryEpoch(k, p.firstPq) === null) throw new Error(`refusing to delete ${k}`);
      await assertClassic(client, o.data, k);
      await client.remove(o.data, k);
      deleted++;
      out(`  deleted ${k}`);
    }
  }
  let rules = null;
  if (o.lifecycle) {
    const existing = await client.lifecycle(o.backup);
    out(`Backup bucket ${o.backup}: lifecycle rules now:`);
    printRules(existing, out);
    out(o.apply ? "Adding:" : "Would add:");
    printRules(p.rules, out);
    if (o.apply) {
      await client.setLifecycle(o.backup, mergeRules(existing, p.rules));
      rules = await client.lifecycle(o.backup);
      out(`Lifecycle rules on ${o.backup} afterwards (check they cover nothing else):`);
      printRules(rules, out);
    }
  }
  out(o.apply ? `Done: ${deleted} deleted.` : "Dry run: nothing was deleted or changed. Run again with --apply.");
  return { deleted, planned: p.keys.length, rules };
}

/** The Cloudflare API client of restore-backup.mjs, plus delete and the bucket's lifecycle rules. */
export function makeCleanupClient(accountId, token, base = apiBase()) {
  const c = makeClient(accountId, token, base);
  const bucketUrl = (bucket) => `${base}/accounts/${accountId}/r2/buckets/${bucket}`;
  const headers = { authorization: `Bearer ${token}` };
  return {
    ...c,
    async remove(bucket, key) {
      const res = await fetch(`${bucketUrl(bucket)}/objects/${encodeURIComponent(key)}`, { method: "DELETE", headers });
      if (!res.ok) throw new Error(`Deleting ${key} failed (${res.status})`);
    },
    async lifecycle(bucket) {
      const res = await fetch(`${bucketUrl(bucket)}/lifecycle`, { headers });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || body.success !== true) throw new Error(`Reading the lifecycle rules of ${bucket} failed (${res.status}).`);
      // Setting rules replaces them all, so an answer without the list must stop the run, never read as "none".
      const rules = body.result?.rules;
      if (!Array.isArray(rules)) throw new Error(`Reading the lifecycle rules of ${bucket} gave no list of rules; nothing was changed.`);
      return rules;
    },
    // PUT replaces every rule of the bucket, so it is always sent the existing rules plus ours (mergeRules).
    async setLifecycle(bucket, rules) {
      const res = await fetch(`${bucketUrl(bucket)}/lifecycle`, { method: "PUT", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ rules }) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || body.success !== true) throw new Error(`Setting the lifecycle rules of ${bucket} failed (${res.status}).`);
    },
  };
}

const HELP = `Usage: node tools/delete-classic-deliveries.mjs --account-id <id> [--apply] [--backup-lifecycle]
  [--data-bucket ${DEFAULTS.data}] [--backup-bucket ${DEFAULTS.backup}]
Deletes epoch/<e>/cred/<id> for every epoch e before the first post-quantum one. Dry run unless --apply.
Refuses unless post-quantum protection is on and every passkey has a v3 delivery in the current epoch.
--backup-lifecycle: also add R2 lifecycle rules on the backup bucket deleting exactly
vault/<vaultId>/epoch/<e>/cred/ (same epochs) ${LIFECYCLE_DAYS} days after upload; printed, and set only with --apply.
Needs \`npx wrangler login\` (or CLOUDFLARE_API_TOKEN). See docs/deploy.md.`;

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const o = parseArgs(process.argv.slice(2));
    if (o.help) {
      console.log(HELP);
    } else {
      if (!o.accountId) throw new Error("Give your account id with --account-id <id> (or CLOUDFLARE_ACCOUNT_ID). `npx wrangler whoami` shows it.");
      await run(o, makeCleanupClient(o.accountId, getToken()));
    }
  } catch (e) {
    console.error(`delete-classic-deliveries: ${e.message}`);
    process.exit(1);
  }
}
