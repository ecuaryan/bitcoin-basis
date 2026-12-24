import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, renameSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { FakeAuthenticator } from "../../app/src/vault/test/fake-authenticator.ts";
import { FakeServer } from "../../app/src/vault/test/fake-server.ts";
import { makeDevice } from "../../app/src/vault/test/harness.ts";
import { checkOrigin, confirm, pair, readConfig, readProposal, send, ToolError } from "../inbox.mjs";

const TOOL = resolve(import.meta.dirname, "../inbox.mjs");
const ORIGIN = "https://basis.example";
const NONE = new Set();
const step = { kind: "buy", wallet: "Exchange A", at: "2026-03-02T18:00:00Z", tz: "UTC", sats: 1000, costCents: 50 };
const PROPOSAL = JSON.stringify({ title: "A purchase", steps: [step] });

let dir, server, vault, calls;
/** The tool's fetch, answered by the fake server; notes what the tool sent. */
const doFetch = async (url, init) => {
  calls.push({ url, ...init });
  expect(url.startsWith(`${ORIGIN}/`)).toBe(true);
  return server.client().fetch(url.slice(ORIGIN.length), { ...init, credentials: "same-origin" });
};

beforeEach(async () => {
  dir = join(mkdtempSync(join(tmpdir(), "bb-inbox-")), "conf");
  calls = [];
  server = new FakeServer("setup-0123456789");
  ({ vault } = await makeDevice(server, new FakeAuthenticator("phone")));
  await vault.create({ setupCode: "setup-0123456789" });
});

describe("the sender's tool", () => {
  it("pairs, confirms and sends; the app opens exactly what was sent", async () => {
    const code = await pair({ dir, origin: ORIGIN });
    await expect(send({ dir, proposal: readProposal(PROPOSAL), doFetch })).rejects.toThrow(/Not confirmed/);
    const paired = await vault.pairInboxSender(code, NONE);
    await confirm({ dir, code: paired.code.toLowerCase().replaceAll("-", " "), doFetch });
    const proposal = readProposal(PROPOSAL);
    const id = await send({ dir, proposal, doFetch });
    expect((await vault.inbox(NONE)).messages).toMatchObject([{ id, senderLabel: "Claude", proposal }]);
    expect(calls.every((c) => c.redirect === "error" && (c.method === "GET" || c.headers.Origin === ORIGIN))).toBe(true);
    expect(JSON.stringify(calls)).not.toContain("A purchase");
  });

  it("keeps nothing when the code is wrong or the server swapped the inbox key", async () => {
    const paired = await vault.pairInboxSender(await pair({ dir, origin: ORIGIN }), NONE);
    await expect(confirm({ dir, code: "AAAA-AAAA-AAAA-AAAA", doFetch })).rejects.toThrow(/doesn’t match/);
    const real = server.inbox.key;
    const other = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
    server.inbox.key = { ...real, publicKey: Buffer.from(await crypto.subtle.exportKey("raw", other.publicKey)).toString("base64url") };
    await expect(confirm({ dir, code: paired.code, doFetch })).rejects.toThrow(/doesn’t match/);
    expect(readConfig(dir).pinned).toBeNull();
    server.inbox.key = real;
    await confirm({ dir, code: paired.code, doFetch });
    // Swapped later: it seals only to the key it confirmed, and stops.
    server.inbox.key = { ...real, version: 2 };
    await expect(send({ dir, proposal: readProposal(PROPOSAL), doFetch })).rejects.toThrow(/changed since pairing/);
    expect(server.inbox.items).toEqual([]);
  });

  it("says why when the sender was turned off", async () => {
    const paired = await vault.pairInboxSender(await pair({ dir, origin: ORIGIN }), NONE);
    await confirm({ dir, code: paired.code, doFetch });
    await vault.revokeInboxSender(paired.id);
    await expect(send({ dir, proposal: readProposal(PROPOSAL), doFetch })).rejects.toThrow(/turned off/);
  });

  it("keeps its key in a file only you can read, and refuses one others could", async () => {
    await pair({ dir, origin: ORIGIN });
    const file = join(dir, "inbox-sender.json");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    await expect(pair({ dir, origin: ORIGIN })).rejects.toThrow(/Already set up/);
    const before = readConfig(dir).publicKey;
    await pair({ dir, origin: ORIGIN, again: true });
    expect(readConfig(dir).publicKey).not.toBe(before);
    chmodSync(file, 0o644);
    expect(() => readConfig(dir)).toThrow(ToolError);
    chmodSync(file, 0o600);
    renameSync(file, `${file}.real`);
    symlinkSync(`${file}.real`, file);
    expect(() => readConfig(dir)).toThrow(ToolError);
  });

  it("only takes a plain https address", () => {
    expect(checkOrigin("https://basis.example/")).toBe(ORIGIN);
    expect(checkOrigin("http://localhost:8787")).toBe("http://localhost:8787");
    for (const bad of ["basis.example", "http://basis.example", "https://u:p@basis.example", "https://basis.example/x", "https://basis.example/?a", "file:///etc"]) expect(() => checkOrigin(bad), bad).toThrow(ToolError);
  });

  it("the same proposal always has the same id, a corrected one another; a lost answer says to run it again", async () => {
    const id = readProposal(PROPOSAL).id;
    expect(readProposal(PROPOSAL).id).toBe(id);
    expect(readProposal(JSON.stringify({ steps: [step], title: "A purchase", id: "x" })).id).toBe(id);
    expect(readProposal(JSON.stringify({ title: "A purchase", steps: [{ ...step, sats: 1001 }] })).id).not.toBe(id);
    const paired = await vault.pairInboxSender(await pair({ dir, origin: ORIGIN }), NONE);
    await confirm({ dir, code: paired.code, doFetch });
    const lost = async (url, init) => {
      const res = await doFetch(url, init);
      if (init.method === "POST") throw new TypeError("connection lost");
      return res;
    };
    await expect(send({ dir, proposal: readProposal(PROPOSAL), doFetch: lost })).rejects.toThrow(/may have been sent/);
    expect(server.inbox.items).toHaveLength(1);
  });

  it("the example in the guide is a proposal the app takes", () => {
    const guide = readFileSync(resolve(import.meta.dirname, "../../docs/sending-entries.md"), "utf8");
    const example = /```json\n(.*?)```/s.exec(guide)[1];
    expect(readProposal(example).steps.map((s) => s.kind)).toEqual(["buy", "move", "give", "give"]);
  });

  it("refuses a proposal the app would refuse", () => {
    expect(() => readProposal("nope")).toThrow("not JSON");
    expect(() => readProposal(JSON.stringify({ title: "x", steps: [{ ...step, sats: 1.5 }] }))).toThrow("step 0.sats");
  });

  it("runs from the command line without printing its private key", () => {
    const run = (...args) => execFileSync(process.execPath, [TOOL, ...args], { env: { ...process.env, BB_INBOX_DIR: dir }, encoding: "utf8", stdio: "pipe" });
    expect(run("status")).toBe("Not set up.\n");
    const out = run("pair", "--origin", ORIGIN, "--label", "Claude");
    expect(out).toMatch(/bbpair1:Q2xhdWRl:[\w-]{87}\n/);
    expect(out).not.toContain(JSON.parse(readFileSync(join(dir, "inbox-sender.json"), "utf8")).privateKey.d);
    expect(run("status")).toContain("waiting for the confirmation code");
    const file = join(dir, "p.json");
    writeFileSync(file, PROPOSAL);
    expect(run("check", file)).toBe("Looks right: 1 entry (buy). Nothing sent.\n");
    expect(() => run("send", file)).toThrow(/Not confirmed yet/);
    expect(() => run("nonsense")).toThrow(/Use: pair/);
  });
});
