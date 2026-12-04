// M2: checks the Mac folder list in the launcher: parsing, labels, ranking like the server list,
// the fetch with its header, timeout and cache, and that a vault path with spaces and "~" starts.
// Run: node tests/mac-folders.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

import { cli, esbuild, sharedConfig, config, useTestConfig, TEST_CONFIG } from "./support.mjs";
const out = fs.mkdtempSync(path.join(os.tmpdir(), "rc-mac-"));
await esbuild.build({
  plugins: [sharedConfig],
  entryPoints: {
    mac: new URL("../client/mac-folders.ts", import.meta.url).pathname,
    model: new URL("../client/launcher-model.ts", import.meta.url).pathname,
    settings: new URL("../shared/settings.ts", import.meta.url).pathname,
    start: new URL("../client/launcher-start.ts", import.meta.url).pathname,
  },
  bundle: true, format: "esm", platform: "node", outdir: out,
  outExtension: { ".js": ".mjs" }, nodePaths: [cli], logLevel: "silent",
});
const mac = await import(pathToFileURL(path.join(out, "mac.mjs")).href);
const m = await import(pathToFileURL(path.join(out, "model.mjs")).href);
const s = await import(pathToFileURL(path.join(out, "settings.mjs")).href);
const { startSession } = await import(pathToFileURL(path.join(out, "start.mjs")).href);
test.after(() => fs.rmSync(out, { recursive: true, force: true }));

const HOME = "/mac/alex";
const OBS = HOME + "/Library/Mobile Documents/iCloud~md~obsidian/Documents";
const ICLOUD = HOME + "/Library/Mobile Documents/com~apple~CloudDocs";
const VAULT = OBS + "/Notes Vault";
const ANSWER = {
  root: HOME,
  places: [
    { path: HOME, label: "~" },
    { path: OBS, label: "Obsidian" },
    { path: ICLOUD, label: "iCloud" },
  ],
  folders: [
    HOME, HOME + "/notes-vault-starter-kit", HOME + "/projects", HOME + "/Documents",
    HOME + "/projects/outreach-log", HOME + "/projects/client-b", HOME + "/projects/life-os",
    HOME + "/projects/life-os/vault-notes", HOME + "/Documents/twinkle",
    OBS, VAULT, OBS + "/hyperdrive", OBS + "/the forge", VAULT + "/Notes",
    ICLOUD, ICLOUD + "/Outreach", ICLOUD + "/Outreach/2026",
  ],
  truncated: false,
  scannedAt: "2026-11-29T00:00:00.000Z",
};

test("parse: keeps clean absolute paths, drops the rest", () => {
  const list = mac.parseMacList({ ...ANSWER, folders: [...ANSWER.folders, "relative", HOME + "/a/../b", HOME + "/x\u0007", 5] });
  assert.equal(list.root, HOME);
  assert.deepEqual(list.folders, ANSWER.folders);
  assert.equal(list.places.length, 3);
  assert.equal(mac.parseMacList(null), null);
  assert.equal(mac.parseMacList({ root: "x", folders: [] }), null);
  assert.equal(mac.parseMacList({ root: HOME }), null);
  assert.deepEqual(mac.parseMacList({ root: HOME, folders: [] }).places, mac.defaultMacPlaces());
  const bad = mac.parseMacList({ root: HOME, folders: [], places: [{ path: HOME, label: "a/b" }, { path: "rel", label: "x" }] });
  assert.deepEqual(bad.places, mac.defaultMacPlaces());
});

test("labels: relative to home, Obsidian and iCloud by their short names", () => {
  const list = mac.parseMacList(ANSWER);
  const labels = Object.fromEntries(mac.macCandidates(list).map((c) => [c.path, c.label]));
  assert.equal(labels[HOME], "~");
  assert.equal(labels[HOME + "/notes-vault-starter-kit"], "~/notes-vault-starter-kit");
  assert.equal(labels[VAULT], "Obsidian/Notes Vault");
  assert.equal(labels[OBS], "Obsidian");
  assert.equal(labels[ICLOUD + "/Outreach"], "iCloud/Outreach");
  assert.equal(mac.macLabel("/opt/elsewhere"), "/opt/elsewhere");
  assert.equal(mac.macLabel(HOME + "/Library/Mobile Documents/com~apple~CloudDocs/x"), "iCloud/x", "default places");
});

const twinFav = m.favouriteCandidate({ path: VAULT, label: "Notes Vault" });

test("no Mac favourite by default; a vault path is a valid favourite", () => {
  assert.deepEqual(s.DEFAULT_FAVOURITES.mac, []);
  assert.equal(s.cleanFavouritePath(VAULT), VAULT, "spaces and ~ inside are fine");
});

test("ranking: favourites first, then recents, then matches like on the server", () => {
  const list = mac.parseMacList(ANSWER);
  const candidates = mac.macCandidates(list);
  const recents = [HOME + "/projects/life-os"].map((p) => ({ path: p, label: mac.macLabel(p, list.places) }));
  const labels = (q) => m.suggestWithFavourites(q, [twinFav], candidates, recents).map((c) => c.label);

  const vault = labels("vault");
  assert.equal(vault[0], "Notes Vault", "favourite pinned first");
  assert.ok(!vault.includes("Obsidian/Notes Vault"), "the favourite is not listed twice");
  assert.ok(vault.indexOf("~/Documents/twinkle") < vault.indexOf("~/notes-vault-starter-kit"), "name start beats contains");

  const outreach = labels("outreach");
  assert.deepEqual(outreach.slice(0, 2), ["iCloud/Outreach", "~/projects/outreach-log"]);
  assert.ok(outreach.includes("iCloud/Outreach/2026"));

  const life = labels("life");
  assert.equal(life[0], "~/projects/life-os", "recent first");
  assert.ok(life.includes("~/projects/life-os/vault-notes"));

  const empty = labels("");
  assert.deepEqual(empty.slice(0, 3), ["Notes Vault", "~/projects/life-os", "~"]);

  assert.deepEqual(labels("forge"), ["Obsidian/the forge"]);
  assert.deepEqual(labels(OBS + "/hyper"), ["Obsidian/hyperdrive"], "a typed full path matches too");
});

test("the vault path with spaces and ~ inside is accepted and starts as it is", async () => {
  assert.deepEqual(m.resolveFolderInput(VAULT, null), { ok: true, path: VAULT });
  assert.deepEqual(m.resolveFolderInput(VAULT + "/", null), { ok: true, path: VAULT });
  assert.equal(m.resolveFolderInput("~/x", null).ok, false, "a leading ~ is still refused");
  assert.equal(m.startPathError("host_mac_1", VAULT), null);
  assert.equal(m.folderRootFor("host_mac_1"), null);
  const calls = [];
  const api = {
    providers: { snapshot: async () => ({ entries: [{ provider: "claude", models: [{ id: "m1", isDefault: true }] }] }) },
    agents: { create: async (input) => { calls.push(input); return { id: "a1" }; } },
  };
  const got = await startSession(api, { provider: "claude", cwd: VAULT, prompt: "" });
  assert.equal(got.agentId, "a1");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cwd, VAULT, "the path goes to the Mac unchanged");
});

test("server checks are unchanged by the Mac list", () => {
  assert.equal(m.folderRootFor("host_server_1"), "/srv/alex/work");
  assert.notEqual(m.startPathError("host_server_1", VAULT), null);
});

function fakeFetch(answer) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, headers: init.headers });
    return answer(url, init);
  };
  return { fn, calls };
}

test("fetch: header sent, answer kept two minutes, refresh asks again", async () => {
  let clock = 0;
  const f = fakeFetch(async () => ({ ok: true, status: 200, json: async () => ANSWER }));
  const source = mac.createMacFolderSource({ fetch: f.fn, now: () => clock });
  assert.equal(source.peek(), null);
  const [a, b] = await Promise.all([source.get(), source.get()]);
  assert.equal(a, b);
  assert.equal(f.calls.length, 1, "one request at a time");
  assert.equal(f.calls[0].url, "http://127.0.0.1:6792/folders");
  assert.equal(f.calls[0].headers["X-Session-Cockpit"], "1");
  clock = 119_000;
  await source.get();
  assert.equal(f.calls.length, 1);
  assert.ok(source.peek());
  await source.get(true);
  assert.equal(f.calls[1].url, "http://127.0.0.1:6792/folders?refresh=1");
  clock += 121_000;
  assert.equal(source.peek(), null);
  await source.get();
  assert.equal(f.calls.length, 3);
});

test("fetch: refused, odd answer and no answer within 3 s all fail", async () => {
  const refused = mac.createMacFolderSource({ fetch: async () => ({ ok: false, status: 403, json: async () => ({}) }) });
  await assert.rejects(refused.get(), /answer 403/);
  const odd = mac.createMacFolderSource({ fetch: async () => ({ ok: true, status: 200, json: async () => ({ nope: 1 }) }) });
  await assert.rejects(odd.get(), /unexpected answer/);
  const slow = mac.createMacFolderSource({
    timeoutMs: 30,
    fetch: (_url, init) =>
      new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted")))),
  });
  await assert.rejects(slow.get(), /no answer within/);
  let waited = null;
  const refresh = mac.createMacFolderSource({
    timeoutMs: 10, refreshTimeoutMs: 60,
    fetch: (_url, init) => new Promise((resolve) => {
      setTimeout(() => { waited = !init.signal.aborted; resolve({ ok: true, status: 200, json: async () => ANSWER }); }, 30);
    }),
  });
  assert.ok((await refresh.get(true)).folders.length > 0, "a refresh may take longer than the first ask");
  assert.equal(waited, true);
  const down = mac.createMacFolderSource({ fetch: async () => { throw new TypeError("Failed to fetch"); } });
  await assert.rejects(down.get(), /Failed to fetch/);
  assert.equal(down.peek(), null);
});
