// Checks title cleaning, the rename guard and the header band colours with plain node.
// Bundled first with the esbuild that ships with the Paseo CLI (nothing installed). Run:
//   node tests/rename-band.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

import { cli, esbuild, sharedConfig, config, useTestConfig, TEST_CONFIG } from "./support.mjs";
const out = fs.mkdtempSync(path.join(os.tmpdir(), "rc-rename-"));
const entries = { contracts: "../shared/contracts.ts", rename: "../server/rename.ts", band: "../client/band.ts", hosts: "../client/hosts.ts", macRename: "../client/mac-rename.ts" };
await esbuild.build({
  plugins: [sharedConfig],
  entryPoints: Object.fromEntries(
    Object.entries(entries).map(([name, rel]) => [name, new URL(rel, import.meta.url).pathname]),
  ),
  bundle: true,
  format: "esm",
  platform: "node",
  outdir: out,
  outExtension: { ".js": ".mjs" },
  nodePaths: [cli],
  logLevel: "silent",
});
const load = (name) => import(pathToFileURL(path.join(out, name + ".mjs")).href);
const c = await load("contracts");
const r = await load("rename");
const b = await load("band");
const h = await load("hosts");
const m = await load("macRename");

test("cleanTitle trims, flattens and caps at 200 characters", () => {
  assert.equal(c.cleanTitle("  New  name \n second line\t"), "New name second line");
  assert.equal(c.cleanTitle("   "), null);
  assert.equal(c.cleanTitle(""), null);
  assert.equal(c.cleanTitle("a\u0000b c"), "a b c");
  assert.equal(c.cleanTitle("x".repeat(250)).length, 200);
  // A cut never splits an emoji into half a character.
  assert.equal(Array.from(c.cleanTitle("\u{1F600}".repeat(201))).length, 200);
});

test("agent ids cannot pose as CLI options", () => {
  assert.equal(c.isAgentId("b9cbb568-640f-4ed7-80f4-d8ef522591a7"), true);
  assert.equal(c.isAgentId("--name=x"), false);
  assert.equal(c.isAgentId("-x"), false);
  assert.equal(c.isAgentId("a b"), false);
  assert.equal(c.isAgentId(""), false);
});

test("row folder: only the folder's own name, home is ~", () => {
  assert.equal(c.folderName("/srv/alex/work/clients/client-b"), "client-b");
  assert.equal(c.folderName("/srv/alex/work"), "work");
  assert.equal(c.folderName("/srv/alex/work/"), "work");
  assert.equal(c.folderName("/mac/alex/Library/Mobile Documents/iCloud~md~obsidian/Documents/Notes Vault"), "Notes Vault");
  assert.equal(c.folderName("~/work/journal"), "journal");
  assert.equal(c.folderName("/mac/alex"), "~");
  assert.equal(c.folderName("/srv/alex/"), "~");
  assert.equal(c.folderName("~"), "~");
  assert.equal(c.folderName("/"), "/");
});

function fakes(agents) {
  const calls = [];
  return {
    calls,
    deps: {
      fetchAgent: async (id) => agents[id] ?? null,
      run: async (file, args) => {
        calls.push([file, ...args]);
      },
    },
  };
}

test("rename runs the CLI with an argument list for agents under the root", async () => {
  const id = "11111111-2222-4333-8444-555555555555";
  const { calls, deps } = fakes({ [id]: { id, cwd: "~/work/clients" } });
  assert.deepEqual(await r.renameAgent(deps, id, "  Neuer Name\n"), { ok: true, title: "Neuer Name" });
  assert.deepEqual(calls, [[r.PASEO_BIN, "agent", "update", id, "--name=Neuer Name"]]);
});

test("rename refuses other agents, prefixes, bad ids and empty titles", async () => {
  const inside = "11111111-2222-4333-8444-555555555555";
  const outside = "99999999-2222-4333-8444-555555555555";
  const { calls, deps } = fakes({
    [inside]: { id: inside, cwd: "/srv/alex/work" },
    [outside]: { id: outside, cwd: "/srv/alex/work-other" },
    "1111": { id: inside, cwd: "/srv/alex/work" },
  });
  assert.equal((await r.renameAgent(deps, outside, "x")).ok, false);
  assert.equal((await r.renameAgent(deps, "1111", "x")).ok, false);
  assert.equal((await r.renameAgent(deps, "unknown-id", "x")).ok, false);
  assert.equal((await r.renameAgent(deps, "-rf", "x")).ok, false);
  assert.equal((await r.renameAgent(deps, inside, " \n ")).ok, false);
  assert.deepEqual(calls, []);
});

test("header bands: light/dark detection and readable contrast", () => {
  assert.equal(b.isDarkTheme("#ffffff", "#09090b"), false);
  assert.equal(b.isDarkTheme("#18181b", "#fafafa"), true);
  assert.equal(b.isDarkTheme("rgb(20, 20, 20)", "#fafafa"), true);
  assert.equal(b.isDarkTheme("hsl(0 0% 5%)", "#fafafa"), true);
  assert.equal(b.isDarkTheme("hsl(0 0% 95%)", "#09090b"), false);
  for (const surface of ["#ffffff", "#0b0b0c"]) {
    const waiting = b.sectionBand("waiting", surface, "#888888");
    const working = b.sectionBand("working", surface, "#888888");
    assert.notEqual(waiting.background, working.background);
    assert.ok(b.contrast(waiting.background, waiting.foreground) >= 4.5);
    assert.ok(b.contrast(working.background, working.foreground) >= 4.5);
  }
});

test.after(() => fs.rmSync(out, { recursive: true, force: true }));

test("rename route: Mac rows go to the Mac add-on, not to the server's rename call", () => {
  assert.equal(h.renameRoute("host_mac_1"), "mac");
  assert.equal(h.renameRoute("host_server_1"), "server");
  // Unknown hosts keep the server call; it refuses them ("agent not found" / outside the root).
  assert.equal(h.renameRoute("host_somethingElse"), "server");
  assert.equal(h.renameRoute(null), "server");
  assert.equal(h.renameRoute(undefined), "server");
  assert.equal(h.RENAME_IN_TAB_MESSAGE, undefined, "the old note is gone");
});

test("Mac rename: POST to the Mac add-on with header and JSON; answers and failures", async () => {
  const id = "b9cbb568-640f-4ed7-80f4-d8ef522591a7";
  const calls = [];
  const answering = (status, body) => async (url, init) => {
    calls.push({ url, init });
    return { ok: status >= 200 && status < 300, status, json: async () => (body instanceof Error ? Promise.reject(body) : body) };
  };
  assert.deepEqual(await m.renameOnMac(answering(200, { ok: true, title: "Neu" }), id, "Neu"), { ok: true, title: "Neu" });
  assert.equal(calls[0].url, "http://127.0.0.1:6792/rename");
  assert.equal(calls[0].init.method, "POST");
  assert.deepEqual(calls[0].init.headers, { "X-Session-Cockpit": "1", "Content-Type": "application/json" });
  assert.deepEqual(JSON.parse(calls[0].init.body), { agentId: id, title: "Neu" });
  assert.deepEqual(await m.renameOnMac(answering(404, { ok: false, error: "agent not found" }), id, "x"), { ok: false, error: "agent not found" });
  assert.deepEqual(await m.renameOnMac(answering(403, new Error("not json")), id, "x"), { ok: false, error: "answer 403" });
  assert.deepEqual(await m.renameOnMac(answering(200, { ok: false }), id, "x"), { ok: false, error: "answer 200" });
  const down = async () => { throw new TypeError("Failed to fetch"); };
  assert.deepEqual(await m.renameOnMac(down, id, "x"), { ok: false, error: m.MAC_RENAME_UNREACHABLE });
  assert.deepEqual(await m.renameOnMac(null, id, "x"), { ok: false, error: m.MAC_RENAME_UNREACHABLE });
  const hanging = (_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted"))));
  const slow = await m.renameOnMac(hanging, id, "x", 20);
  assert.equal(slow.ok, false);
  assert.match(slow.error, /no answer from the Mac/);
});
