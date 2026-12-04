import { afterEach, describe, expect, it, vi } from "vitest";
import { classicDeliveryEpoch, LIFECYCLE_DAYS, lifecycleRules, makeCleanupClient, mergeRules, parseArgs, plan, postQuantumSince, recoveryVersions, run } from "../delete-classic-deliveries.mjs";
import { parseArgs as restoreArgs, plan as restorePlan, run as restoreRun } from "../restore-backup.mjs";

// Synthetic storage only: object names as the Worker writes them, bodies just enough JSON for the checks.
const V = "AAAAAAAAAAAAAAAAAAAAAA";
const text = (t) => new TextEncoder().encode(typeof t === "string" ? t : JSON.stringify(t));
const v2 = { ephemeralPublicKey: "e", wrappedDk: "w" };
const v3 = { v: 3, ephemeralPublicKey: "e", kemCiphertext: "k", wrappedDk: "w", binding: "b" };

/** A vault rotated classically to epoch 3, switched over at 4, rotated again at 5; passkeys p1 and p2. */
function storage({ pqFrom = 4, current = 5, currentDelivery = v3 } = {}) {
  const m = new Map([["meta/claimed", text({ vaultId: V })], ["cred/p1", text({})], ["cred/p2", text({})], ["e/0000000000001-aa", text("blob")]]);
  for (let e = 1; e <= current; e++) {
    m.set(`recovery/${String(e).padStart(6, "0")}`, text(e >= pqFrom ? { pq: true, pqSince: { version: pqFrom, createdAt: "2026-12-03T00:00:00.000Z" } } : {}));
    if (e > 1) m.set(`epoch/${String(e).padStart(6, "0")}/history`, text("h"));
    for (const id of ["p1", "p2"]) m.set(`epoch/${String(e).padStart(6, "0")}/cred/${id}`, text(e === current ? currentDelivery : e >= pqFrom ? v3 : v2));
    m.set(`epoch/${String(e).padStart(6, "0")}/kem/p1`, text({ publicKey: "k" }));
  }
  return m;
}

function fake(data, backup = new Map(), rules = []) {
  const store = { data, backup, rules, removed: [] };
  const which = (b) => (b === "backup" ? store.backup : store.data);
  return {
    store,
    async list(bucket, prefix = "") {
      return { keys: [...which(bucket).keys()].filter((k) => k.startsWith(prefix)).sort(), prefixes: [] };
    },
    async get(bucket, key) {
      const v = which(bucket).get(key);
      if (v === undefined) throw new Error(`Reading ${key} failed (404)`);
      return v;
    },
    async remove(bucket, key) {
      store.removed.push(key);
      which(bucket).delete(key);
    },
    async lifecycle() {
      return store.rules;
    },
    async setLifecycle(_bucket, rules) {
      store.rules = rules;
    },
  };
}
const opts = (extra = {}) => ({ ...parseArgs([]), data: "data", backup: "backup", ...extra });

describe("delete-classic-deliveries: what it selects", () => {
  it("only epoch/<e>/cred/<id> below the first post-quantum epoch", () => {
    expect(classicDeliveryEpoch("epoch/000003/cred/p1", 4)).toBe(3);
    expect(classicDeliveryEpoch("epoch/000001/cred/p1", 4)).toBe(1);
    for (const k of ["epoch/000004/cred/p1", "epoch/000003/history", "epoch/000003/kem/p1", "epoch/000003/cred/", "epoch/000003/cred/p1/x", "epoch/3/cred/p1", "recovery/000003", "cred/p1", "e/0000000000001-aa", "vault/x/epoch/000003/cred/p1", "epoch/000000/cred/p1"]) {
      expect(classicDeliveryEpoch(k, 4)).toBeNull();
    }
  });

  it("the first post-quantum epoch: the unbroken run of pq records down from the current one", async () => {
    const recs = { 5: { pq: true, pqSince: { version: 4 } }, 4: { pq: true, pqSince: { version: 4 } }, 3: {}, 2: { pq: true }, 1: {} };
    expect(recoveryVersions(["recovery/000001", "recovery/000005", "recovery/x", "recovery/000000", "epoch/000002/history"])).toEqual([5, 1]);
    expect(await postQuantumSince([5, 4, 3, 2, 1], async (v) => recs[v])).toEqual({ current: 5, firstPq: 4 });
    // A planted pq flag on an older record doesn't reach past a classic one.
    expect(await postQuantumSince([3, 2, 1], async (v) => recs[v])).toEqual({ current: 3, firstPq: null });
    expect(await postQuantumSince([], async () => null)).toEqual({ current: null, firstPq: null });
  });

  it("stops (changing nothing) on a gap, a read error, or records that disagree on the switch-over", async () => {
    const recs = { 5: { pq: true, pqSince: { version: 4 } }, 4: { pq: true, pqSince: { version: 4 } }, 3: {}, 2: {}, 1: {} };
    await expect(postQuantumSince([5, 3, 2, 1], async (v) => recs[v])).rejects.toThrow(/recovery\/000004 is missing/);
    await expect(postQuantumSince([5], async (v) => recs[v])).rejects.toThrow(/recovery\/000004 is missing/);
    // A transient read error is not "no flag": the walk would stop early and delete more.
    await expect(postQuantumSince([5, 4, 3, 2, 1], async (v) => { if (v === 4) throw new Error("Reading recovery/000004 failed (500)"); return recs[v]; })).rejects.toThrow(/500/);
    // The flag dropped from recovery/4 by a storage writer: the switch-over carried in recovery/5 disagrees.
    await expect(postQuantumSince([5, 4, 3, 2, 1], async (v) => (v === 4 ? {} : recs[v]))).rejects.toThrow(/disagree/);
  });

  it("dry run lists exactly the classic deliveries and deletes nothing; --apply deletes only those", async () => {
    const c = fake(storage());
    const before = new Map(c.store.data);
    const out = [];
    const p = await plan(c, opts());
    expect(p).toMatchObject({ vaultId: V, current: 5, firstPq: 4, passkeys: 2 });
    expect(p.keys).toEqual(["epoch/000001/cred/p1", "epoch/000001/cred/p2", "epoch/000002/cred/p1", "epoch/000002/cred/p2", "epoch/000003/cred/p1", "epoch/000003/cred/p2"]);
    expect(await run(opts(), c, (l) => out.push(l))).toMatchObject({ deleted: 0, planned: 6 });
    expect(c.store.data).toEqual(before);
    expect(out.join("\n")).toMatch(/would delete epoch\/000001\/cred\/p1/);
    expect(out.at(-1)).toMatch(/Dry run/);

    expect(await run(opts({ apply: true }), c, () => {})).toMatchObject({ deleted: 6 });
    expect(c.store.removed).toEqual(p.keys);
    expect([...before.keys()].filter((k) => !c.store.data.has(k))).toEqual(p.keys);
    // Histories, ML-KEM records, recovery records, passkeys, blobs and every post-quantum delivery stay.
    for (const k of ["epoch/000002/history", "epoch/000001/kem/p1", "recovery/000001", "cred/p1", "meta/claimed", "e/0000000000001-aa", "epoch/000004/cred/p1", "epoch/000005/cred/p2"]) expect(c.store.data.has(k)).toBe(true);
    expect(await run(opts({ apply: true }), c, () => {})).toMatchObject({ deleted: 0 });
  });

  it("refuses (deleting nothing) unless post-quantum is on and every passkey has a v3 delivery in the current epoch", async () => {
    const off = fake(storage({ pqFrom: 99 }));
    await expect(run(opts({ apply: true }), off, () => {})).rejects.toThrow(/not on: recovery\/000005/);
    const classic = fake(storage({ currentDelivery: v2 }));
    await expect(run(opts({ apply: true }), classic, () => {})).rejects.toThrow(/2 passkey\(s\) have no post-quantum \(v3\) delivery in epoch 5: p1, p2/);
    const missing = fake(storage());
    missing.store.data.delete("epoch/000005/cred/p2");
    await expect(run(opts({ apply: true }), missing, () => {})).rejects.toThrow(/1 passkey\(s\).*p2/);
    const unclaimed = fake(storage());
    unclaimed.store.data.delete("meta/claimed");
    await expect(plan(unclaimed, opts())).rejects.toThrow(/meta\/claimed/);
    const noRecovery = fake(new Map([["meta/claimed", text({ vaultId: V })]]));
    await expect(plan(noRecovery, opts())).rejects.toThrow(/no recovery record/);
    const noCreds = fake(storage());
    noCreds.store.data.delete("cred/p1");
    noCreds.store.data.delete("cred/p2");
    await expect(plan(noCreds, opts())).rejects.toThrow(/no passkeys/);
    for (const c of [off, classic, missing]) expect(c.store.removed).toEqual([]);
  });

  it("a read error stops the run; a post-quantum delivery among the classic epochs is never deleted", async () => {
    const flaky = fake(storage());
    const get = flaky.get;
    flaky.get = async (bucket, key) => {
      if (key === "recovery/000004") throw new Error("Reading recovery/000004 failed (500)");
      return get(bucket, key);
    };
    await expect(run(opts({ apply: true }), flaky, () => {})).rejects.toThrow(/500/);
    expect(flaky.store.removed).toEqual([]);

    // Both flags and the carried switch-over rewritten by a storage writer so the walk stops at 5: epoch 4's
    // deliveries are v3, so nothing is deleted.
    const tampered = fake(storage());
    tampered.store.data.set("recovery/000004", text({}));
    tampered.store.data.set("recovery/000005", text({ pq: true, pqSince: { version: 5 } }));
    await expect(run(opts({ apply: true }), tampered, () => {})).rejects.toThrow(/refusing to delete epoch\/000004\/cred\/p1: it is a post-quantum/);
    expect(tampered.store.removed).toEqual([]);
  });

  it("arguments", () => {
    expect(parseArgs(["--apply", "--backup-lifecycle", "--account-id", "x"])).toMatchObject({ apply: true, lifecycle: true, accountId: "x" });
    expect(() => parseArgs(["--nope"])).toThrow(/Unknown/);
    expect(() => parseArgs(["--data-bucket", "a", "--backup-bucket", "a"])).toThrow(/differ/);
    expect(() => parseArgs(["--account-id"])).toThrow(/needs a value/);
  });
});

describe("delete-classic-deliveries: the backup lifecycle rules", () => {
  it("reading the rules: an empty list is fine; an answer without a list stops the run (a PUT would wipe them)", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ success: true, result: { rules: [] } }), { status: 200 }));
    expect(await makeCleanupClient("acct", "tok", "https://cf.test/v4").lifecycle("backup")).toEqual([]);
    for (const result of [{}, null, { rules: {} }]) {
      vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ success: true, result }), { status: 200 }));
      await expect(makeCleanupClient("acct", "tok", "https://cf.test/v4").lifecycle("backup")).rejects.toThrow(/no list of rules/);
    }
    vi.unstubAllGlobals();
  });

  it("one rule per pre-switch epoch, scoped to exactly vault/<id>/epoch/<e>/cred/, 366 days (in seconds)", () => {
    expect(lifecycleRules(V, 4)).toEqual([1, 2, 3].map((e) => ({
      id: `bb-classic-deliveries-${V}-00000${e}`,
      enabled: true,
      conditions: { prefix: `vault/${V}/epoch/00000${e}/cred/` },
      deleteObjectsTransition: { condition: { type: "Age", maxAge: 366 * 86_400 } },
    })));
    expect(LIFECYCLE_DAYS).toBe(366);
    expect(lifecycleRules(V, 1)).toEqual([]);
  });

  it("keeps every other rule, replaces an older copy of its own, and prints the result; only with --apply", async () => {
    const other = { id: "keep-me", enabled: true, conditions: { prefix: "something/" }, deleteObjectsTransition: { condition: { type: "Age", maxAge: 86_400 } } };
    const stale = { ...lifecycleRules(V, 4)[0], enabled: false };
    expect(mergeRules([other, stale], lifecycleRules(V, 4)).map((r) => r.id)).toEqual(["keep-me", ...lifecycleRules(V, 4).map((r) => r.id)]);

    const c = fake(storage(), new Map(), [other]);
    const out = [];
    await run(opts({ lifecycle: true }), c, (l) => out.push(l));
    expect(c.store.rules).toEqual([other]);
    expect(out.join("\n")).toContain(`Would add:\n  bb-classic-deliveries-${V}-000001: prefix "vault/${V}/epoch/000001/cred/", delete after 366 days`);

    const lines = [];
    const r = await run(opts({ lifecycle: true, apply: true }), c, (l) => lines.push(l));
    expect(c.store.rules).toEqual([other, ...lifecycleRules(V, 4)]);
    expect(r.rules).toEqual(c.store.rules);
    expect(lines.join("\n")).toMatch(/afterwards \(check they cover nothing else\):\n {2}keep-me: prefix "something\/", delete after 1 days\n {2}bb-classic/);
  });
});

describe("the Cloudflare API calls (no network: fetch is replaced)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("DELETE an object; GET and PUT the bucket's lifecycle rules (PUT replaces all, so it gets the merged list)", async () => {
    const calls = [];
    vi.stubGlobal("fetch", async (url, init = {}) => {
      calls.push({ url, method: init.method ?? "GET", body: init.body, auth: init.headers?.authorization });
      return new Response(JSON.stringify({ success: true, result: url.endsWith("/lifecycle") ? { rules: [{ id: "x" }] } : { key: "k" } }), { status: 200 });
    });
    const c = makeCleanupClient("acct", "tok", "https://cf.test/v4");
    await c.remove("data", "epoch/000001/cred/a b");
    expect(await c.lifecycle("backup")).toEqual([{ id: "x" }]);
    await c.setLifecycle("backup", lifecycleRules(V, 2));
    expect(calls.map((x) => `${x.method} ${x.url}`)).toEqual([
      "DELETE https://cf.test/v4/accounts/acct/r2/buckets/data/objects/epoch%2F000001%2Fcred%2Fa%20b",
      "GET https://cf.test/v4/accounts/acct/r2/buckets/backup/lifecycle",
      "PUT https://cf.test/v4/accounts/acct/r2/buckets/backup/lifecycle",
    ]);
    expect(JSON.parse(calls[2].body)).toEqual({ rules: lifecycleRules(V, 2) });
    expect(calls.every((x) => x.auth === "Bearer tok")).toBe(true);
  });

  it("fails clearly", async () => {
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 403 }));
    const c = makeCleanupClient("acct", "tok", "https://cf.test/v4");
    await expect(c.remove("data", "k")).rejects.toThrow(/Deleting k failed \(403\)/);
    await expect(c.lifecycle("backup")).rejects.toThrow(/Reading the lifecycle rules of backup failed \(403\)/);
    await expect(c.setLifecycle("backup", [])).rejects.toThrow(/Setting the lifecycle rules of backup failed \(403\)/);
  });
});

describe("restore-backup skips the classic deliveries once post-quantum is on", () => {
  const ropts = (extra = {}) => ({ ...restoreArgs([]), data: "data", backup: "backup", ...extra });
  const backupOf = (data) => new Map([...data].map(([k, v]) => [`vault/${V}/${k}`, v]));
  const restoreFake = (backup) => {
    const store = { b: backup, d: new Map() };
    const which = (n) => (n === "backup" ? store.b : store.d);
    return {
      store,
      async list(bucket, prefix = "", delimiter = "") {
        const keys = [...which(bucket).keys()].filter((k) => k.startsWith(prefix));
        if (!delimiter) return { keys, prefixes: [] };
        return { keys: [], prefixes: [...new Set(keys.map((k) => prefix + k.slice(prefix.length).split("/")[0] + "/"))] };
      },
      async get(bucket, key) {
        const v = which(bucket).get(key);
        if (v === undefined) throw new Error("404");
        return v;
      },
      async put(bucket, key, bytes) {
        which(bucket).set(key, bytes);
        return true;
      },
    };
  };

  it("copies everything but epoch/<e>/cred/ before the switch", async () => {
    const data = storage();
    const c = restoreFake(backupOf(data));
    const p = await restorePlan(c, ropts());
    expect(p.firstPq).toBe(4);
    expect(p.classic).toHaveLength(6);
    const out = [];
    await restoreRun(ropts({ apply: true }), c, (l) => out.push(l));
    expect(out[1]).toMatch(/Skipping 6 classic key delivery\(ies\) .*epochs 1-3/);
    expect([...data.keys()].filter((k) => !c.store.d.has(k)).sort()).toEqual(p.classic);
    expect(c.store.d.has("epoch/000003/kem/p1")).toBe(true);
  });

  it("a v3 delivery of the current epoch missing from the backup, or a read error: nothing is skipped", async () => {
    const data = storage();
    const backup = backupOf(data);
    backup.delete(`vault/${V}/epoch/000005/cred/p2`);
    const c = restoreFake(backup);
    expect(await restorePlan(c, ropts())).toMatchObject({ classic: [], firstPq: null });
    await restoreRun(ropts({ apply: true }), c, () => {});
    expect(c.store.d.has("epoch/000001/cred/p1")).toBe(true);

    const flaky = restoreFake(backupOf(storage()));
    const get = flaky.get;
    flaky.get = async (bucket, key) => {
      if (key.endsWith("recovery/000004")) throw new Error("500");
      return get(bucket, key);
    };
    expect((await restorePlan(flaky, ropts())).classic).toEqual([]);
  });

  it("before the switch, nothing is skipped", async () => {
    const data = storage({ pqFrom: 99 });
    const c = restoreFake(backupOf(data));
    expect((await restorePlan(c, ropts())).classic).toEqual([]);
    await restoreRun(ropts({ apply: true }), c, () => {});
    expect(c.store.d.size).toBe(data.size);
  });
});
