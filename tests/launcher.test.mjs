// Checks the launcher's pure logic (suggestions, typed paths, recents, default host, default
// model) and the start call against a fake API. Run:
//   node tests/launcher.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

import { cli, esbuild, sharedConfig, config, useTestConfig, TEST_CONFIG } from "./support.mjs";
const out = fs.mkdtempSync(path.join(os.tmpdir(), "rc-launcher-"));
const temps = [out];
await esbuild.build({
  plugins: [sharedConfig],
  entryPoints: {
    model: new URL("../client/launcher-model.ts", import.meta.url).pathname,
    start: new URL("../client/launcher-start.ts", import.meta.url).pathname,
  },
  bundle: true, format: "esm", platform: "node", outdir: out,
  outExtension: { ".js": ".mjs" }, nodePaths: [cli], logLevel: "silent",
});
const m = await import(pathToFileURL(path.join(out, "model.mjs")).href);
const { startSession } = await import(pathToFileURL(path.join(out, "start.mjs")).href);

const ROOT = "/srv/alex/work";
const LIST = ["", "clients", "journal", "plan", "side-project", "clients/client-a",
  "clients/client-b", "clients/client-b/roadmap", "clients/client-b/infrastructure",
  "knowledge/client-b-notes", "side-project/web-portfolio", "projects/session-cockpit"];
const candidates = m.folderCandidates(ROOT, LIST);
const labels = (list) => list.map((c) => c.label);

const SERVER_ID = "host_server_1";
const MAC_ID = "host_mac_1";

const CODEX_ON = [{ id: "codex", label: "Codex" }];
// The Mac's snapshot as `paseo provider ls` showed it on 29.11.2026, in Paseo's order.
const MAC_SNAPSHOT = { entries: [
  { provider: "claude", label: "Claude", status: "ready", enabled: true },
  { provider: "codex", label: "Codex", status: "ready", enabled: true },
  { provider: "copilot", label: "Copilot", status: "unavailable", enabled: true },
  { provider: "opencode", label: "OpenCode", status: "ready", enabled: true },
  { provider: "pi", label: "Pi", status: "unavailable", enabled: true },
  { provider: "omp", label: "Oh My Pi", status: "ready", enabled: false },
  { provider: "antigravity", label: "Antigravity", status: "error", enabled: true, error: "Authentication required" },
  { provider: "muse", label: "Muse Code", status: "unavailable", enabled: true },
] };

test("other agents are offered only on the Mac, and only the ones it lists as ready", () => {
  const claudeOnly = [{ id: "claude", label: "Claude" }];
  assert.deepEqual(m.launchAgents(), claudeOnly);
  assert.deepEqual(m.launchAgents(SERVER_ID, CODEX_ON), claudeOnly);
  assert.deepEqual(m.launchAgents("host_other", CODEX_ON), claudeOnly);
  assert.deepEqual(m.launchAgents(MAC_ID, []), claudeOnly);
  assert.deepEqual(m.launchAgents(MAC_ID, CODEX_ON), [
    { id: "claude", label: "Claude" },
    { id: "codex", label: "Codex" },
  ]);
});

test("Mac: OpenCode is offered after Claude and Codex, with Paseo's label", () => {
  const { ready } = m.macAgentChoices(MAC_SNAPSHOT);
  assert.deepEqual(m.launchAgents(MAC_ID, ready), [
    { id: "claude", label: "Claude" },
    { id: "codex", label: "Codex" },
    { id: "opencode", label: "OpenCode" },
  ]);
});

test("Mac: Cursor (custom ACP provider in the Mac's config) is offered once listed as ready; server never", () => {
  const withCursor = { entries: [...MAC_SNAPSHOT.entries, { provider: "cursor", label: "Cursor", status: "ready", enabled: true }] };
  const { ready } = m.macAgentChoices(withCursor);
  assert.deepEqual(m.launchAgents(MAC_ID, ready).map((agent) => agent.label), ["Claude", "Codex", "OpenCode", "Cursor"]);
  assert.deepEqual(m.launchAgents(SERVER_ID, ready), [{ id: "claude", label: "Claude" }]);
  assert.equal(m.pickAgent(m.launchAgents(MAC_ID, ready), "cursor"), "cursor");
  assert.equal(m.pickAgent(m.launchAgents(MAC_ID, m.macAgentChoices(MAC_SNAPSHOT).ready), "cursor"), "claude");
});

test("Mac: Antigravity in error is not a pill, one grey hint says to sign in", () => {
  const { ready, hint } = m.macAgentChoices(MAC_SNAPSHOT);
  assert.ok(!ready.some((agent) => agent.id === "antigravity"));
  assert.equal(hint, "Antigravity: sign in first (run agy in Terminal)");
  // Unavailable and disabled providers are neither offered nor mentioned.
  assert.ok(!/Copilot|Pi|Oh My Pi|Muse/.test(hint));
  // Once signed in it is offered by itself, in Paseo's order, and the hint is gone.
  const signedIn = { entries: MAC_SNAPSHOT.entries.map((e) => (e.provider === "antigravity" ? { ...e, status: "ready", error: undefined } : e)) };
  const next = m.macAgentChoices(signedIn);
  assert.deepEqual(next.ready.map((agent) => agent.id), ["codex", "opencode", "antigravity"]);
  assert.equal(next.hint, null);
});

test("other errors give the generic hint, one line; several share it", () => {
  const snap = { entries: [
    { provider: "foo", label: "Foo", status: "error", enabled: true, error: "Binary not found.\nSecond line" },
    { provider: "bar", label: "Bar", status: "error", enabled: true },
    { provider: "baz", status: "error", enabled: true, error: "x".repeat(200) },
  ] };
  const { ready, hint } = m.macAgentChoices(snap);
  assert.deepEqual(ready, []);
  assert.ok(!hint.includes("\n"));
  assert.ok(hint.startsWith("Foo: not ready (Binary not found) \u00b7 Bar: not ready \u00b7 baz: not ready ("));
  assert.ok(hint.length < 200);
});

test("loading providers count as ready, a compact snapshot is used when entries are empty", () => {
  const loading = { entries: [{ provider: "codex", label: "Codex", status: "loading", enabled: true }] };
  assert.deepEqual(m.macAgentChoices(loading).ready, CODEX_ON);
  const compact = { entries: [], compactSnapshot: { entries: [{ provider: "opencode", label: "OpenCode", status: "ready", enabled: true }] } };
  assert.deepEqual(m.macAgentChoices(compact).ready, [{ id: "opencode", label: "OpenCode" }]);
  assert.deepEqual(m.macAgentChoices({ entries: [] }), { ready: [], hint: null });
});

test("server and unknown host: Claude only, even when a snapshot lists more", () => {
  const { ready } = m.macAgentChoices(MAC_SNAPSHOT);
  const claudeOnly = [{ id: "claude", label: "Claude" }];
  assert.deepEqual(m.launchAgents(SERVER_ID, ready), claudeOnly);
  assert.deepEqual(m.launchAgents("host_unknown", ready), claudeOnly);
  assert.deepEqual(m.launchAgents(null, ready), claudeOnly);
  assert.deepEqual(m.launchAgents(undefined, ready), claudeOnly);
});

test("the provider snapshot says whether Codex is available", () => {
  const entry = (extra) => ({ entries: [{ provider: "codex", ...extra }] });
  assert.equal(m.providerAvailable(entry({ status: "ready", enabled: true }), "codex"), true);
  assert.equal(m.providerAvailable(entry({ status: "loading", enabled: true }), "codex"), true);
  assert.equal(m.providerAvailable(entry({ status: "ready", enabled: false }), "codex"), false);
  assert.equal(m.providerAvailable(entry({ status: "unavailable", enabled: true }), "codex"), false);
  assert.equal(m.providerAvailable(entry({ status: "error", enabled: true }), "codex"), false);
  assert.equal(m.providerAvailable(CLAUDE_ONLY, "codex"), false);
  assert.equal(m.providerAvailable({ entries: [] }, "codex"), false);
  assert.equal(
    m.providerAvailable({ entries: [], compactSnapshot: { entries: [{ provider: "codex", status: "ready", enabled: true }] } }, "codex"),
    true,
  );
});

test("the agent falls back to Claude when the wanted one is not on offer", () => {
  const both = m.launchAgents(MAC_ID, CODEX_ON);
  const one = m.launchAgents(MAC_ID, []);
  assert.equal(m.pickAgent(both, "codex"), "codex");
  assert.equal(m.pickAgent(m.launchAgents(MAC_ID, m.macAgentChoices(MAC_SNAPSHOT).ready), "opencode"), "opencode");
  assert.equal(m.pickAgent(one, "codex"), "claude");
  assert.equal(m.pickAgent(both, null), "claude");
  assert.equal(m.pickAgent(both, "something-else"), "claude");
  assert.equal(m.pickAgent(m.launchAgents(SERVER_ID, CODEX_ON), "codex"), "claude");
});

test("the last agent is remembered per computer", () => {
  let memory = {};
  memory = m.rememberAgent(memory, MAC_ID, "codex");
  memory = m.rememberAgent(memory, SERVER_ID, "claude");
  assert.deepEqual(memory, { [MAC_ID]: "codex", [SERVER_ID]: "claude" });
  const both = m.launchAgents(MAC_ID, CODEX_ON);
  assert.equal(m.pickAgent(both, memory[MAC_ID]), "codex");
  assert.equal(m.pickAgent(m.launchAgents(SERVER_ID, CODEX_ON), memory[SERVER_ID]), "claude");
  // Another computer has no entry: Claude. The earlier entries stay when one host changes.
  assert.equal(m.pickAgent(both, memory["host_other"]), "claude");
  assert.equal(m.rememberAgent(memory, MAC_ID, "claude")[MAC_ID], "claude");
  assert.equal(memory[MAC_ID], "codex");
});

test("the root is listed as work with its full path", () => {
  assert.deepEqual(candidates[0], { path: ROOT, label: "work" });
  assert.equal(m.labelFor(ROOT + "/clients/client-a", ROOT), "clients/client-a");
  assert.equal(m.labelFor("/mac/x", ROOT), "/mac/x");
});

test('"client-b" puts clients/client-b first', () => {
  const got = labels(m.suggestFolders("client-b", candidates, []));
  assert.equal(got[0], "clients/client-b");
  assert.ok(got.includes("knowledge/client-b-notes"));
  assert.ok(got.indexOf("clients/client-b/roadmap") > 0);
});

test("several words must all match; letters in order still match", () => {
  assert.equal(labels(m.suggestFolders("client-b road", candidates, []))[0], "clients/client-b/roadmap");
  assert.equal(labels(m.suggestFolders("side web", candidates, []))[0], "side-project/web-portfolio");
  assert.equal(labels(m.suggestFolders("sesscock", candidates, []))[0], "projects/session-cockpit");
  assert.deepEqual(m.suggestFolders("zzzz", candidates, []), []);
});

test("recent folders come first, newest first, when they match", () => {
  const recents = [candidates[7], candidates[5]]; // roadmap, client-a
  assert.deepEqual(labels(m.suggestFolders("", candidates, recents)).slice(0, 3),
    ["clients/client-b/roadmap", "clients/client-a", "work"]);
  assert.equal(labels(m.suggestFolders("client-b", candidates, recents))[0], "clients/client-b/roadmap");
  assert.equal(labels(m.suggestFolders("journal", candidates, recents))[0], "journal");
});

test("never more than twelve suggestions, no duplicates", () => {
  const many = m.folderCandidates(ROOT, Array.from({ length: 40 }, (_, i) => "f" + i));
  const got = m.suggestFolders("f", many, [many[3]]);
  assert.equal(got.length, 12);
  assert.equal(new Set(got.map((c) => c.path)).size, 12);
});

test("a typed full path matches by path", () => {
  assert.equal(labels(m.suggestFolders(ROOT + "/clients/client-a", candidates, []))[0], "clients/client-a");
});

test("typed folders on the server stay inside work", () => {
  assert.deepEqual(m.resolveFolderInput("clients/client-a", ROOT), { ok: true, path: ROOT + "/clients/client-a" });
  assert.deepEqual(m.resolveFolderInput("work", ROOT), { ok: true, path: ROOT });
  assert.deepEqual(m.resolveFolderInput(ROOT + "//projects/new-thing/", ROOT), { ok: true, path: ROOT + "/projects/new-thing" });
  assert.equal(m.resolveFolderInput("/etc", ROOT).ok, false);
  assert.equal(m.resolveFolderInput(ROOT + "-other/x", ROOT).ok, false);
  assert.equal(m.resolveFolderInput("clients/../../x", ROOT).ok, false);
  assert.equal(m.resolveFolderInput("~/x", ROOT).ok, false);
  assert.equal(m.resolveFolderInput("  ", ROOT).ok, false);
  assert.equal(m.resolveFolderInput("a\nb", ROOT).ok, false);
});

test("without folder search only a full path is accepted", () => {
  assert.deepEqual(m.resolveFolderInput("/mac/sam/Documents/", null), { ok: true, path: "/mac/sam/Documents" });
  assert.equal(m.resolveFolderInput("Documents", null).ok, false);
});

test("server host: the root is the user's even when the folder list is not loaded; Mac keeps full paths", () => {
  const SERVER = "host_server_1";
  const MAC = "host_mac_1";
  // The list is not loaded (loading, failed, unknown host): the root does not depend on it.
  assert.equal(m.folderRootFor(SERVER), ROOT);
  const root = m.folderRootFor(SERVER);
  assert.equal(m.resolveFolderInput("/srv/sam/secret", root).ok, false);
  assert.equal(m.resolveFolderInput("/etc", root).ok, false);
  assert.equal(m.resolveFolderInput(ROOT + "/clients", root).ok, true);
  // An unknown or missing host id gives no root, but is never the server.
  assert.equal(m.folderRootFor(null), null);
  assert.equal(m.folderRootFor("host_somebody_else"), null);
  // The Mac is the user's own: any full path is fine.
  assert.equal(m.folderRootFor(MAC), null);
  assert.deepEqual(m.resolveFolderInput("/mac/alex/Documents", m.folderRootFor(MAC)), {
    ok: true,
    path: "/mac/alex/Documents",
  });
  // The final check before starting.
  assert.equal(m.startPathError(SERVER, "/srv/sam/secret") !== null, true);
  assert.equal(m.startPathError(SERVER, ROOT + "-other/x") !== null, true);
  assert.equal(m.startPathError(SERVER, ROOT + "/../x") !== null, true);
  assert.equal(m.startPathError(SERVER, "relative/path") !== null, true);
  assert.equal(m.startPathError(SERVER, ROOT), null);
  assert.equal(m.startPathError(SERVER, ROOT + "/clients/client-a"), null);
  assert.equal(m.startPathError(MAC, "/mac/alex/Documents"), null);
});

test("recents: newest first, no duplicates, capped", () => {
  assert.deepEqual(m.pushRecent(["a", "b", "c"], "b"), ["b", "a", "c"]);
  assert.equal(m.pushRecent(Array.from({ length: 10 }, (_, i) => "p" + i), "new").length, 10);
});

test("default host: last used if online, else own, else first online", () => {
  const hosts = [
    { serverId: "mac", label: "Mac", status: "offline" },
    { serverId: "srv", label: "Server", status: "online" },
    { serverId: "x", label: "X", status: "online" },
  ];
  assert.equal(m.pickDefaultHost(hosts, "x", "srv"), "x");
  assert.equal(m.pickDefaultHost(hosts, "mac", "srv"), "srv");
  assert.equal(m.pickDefaultHost(hosts, null, null), "srv");
  assert.equal(m.pickDefaultHost(hosts.map((h) => ({ ...h, status: "offline" })), "mac", null), "mac");
  assert.equal(m.pickDefaultHost([], null, null), null);
});

test("default model: the one marked default, else the first selectable", () => {
  const snap = { entries: [
    { provider: "codex", models: [{ id: "gpt", isDefault: true }] },
    { provider: "claude", models: [{ id: "sonnet" }, { id: "opus", isDefault: true }] },
  ] };
  assert.equal(m.defaultModelId(snap, "claude"), "opus");
  assert.equal(m.defaultModelId({ entries: [{ provider: "claude", models: [{ id: "a", isSelectable: false }, { id: "b" }] }] }, "claude"), "b");
  assert.equal(m.defaultModelId({ entries: [], compactSnapshot: { entries: [{ provider: "claude", models: [{ id: "c" }] }] } }, "claude"), "c");
  assert.equal(m.defaultModelId({ entries: [] }, "claude"), null);
});

const CLAUDE_ONLY = { entries: [{ provider: "claude", status: "ready", enabled: true, models: [{ id: "c" }] }] };

function fakeApi(snapshots) {
  const calls = [];
  return {
    calls,
    providers: {
      snapshot: async () => snapshots.shift() ?? { entries: [] },
      waitForReady: async (opts) => { calls.push(["wait", opts]); return snapshots.shift() ?? { entries: [] }; },
    },
    agents: { create: async (input) => { calls.push(["create", input]); return { id: "agent-1" }; } },
  };
}
const CLAUDE = { entries: [{ provider: "claude", models: [{ id: "claude-opus-5-5", isDefault: true }] }] };

test("start: default model, folder, first message", async () => {
  const api = fakeApi([CLAUDE]);
  const got = await startSession(api, { provider: "claude", cwd: ROOT + "/clients", prompt: "hallo\nzweite Zeile" });
  assert.deepEqual(got, { agentId: "agent-1", model: "claude-opus-5-5" });
  assert.deepEqual(api.calls, [["create", { config: { provider: "claude/claude-opus-5-5" }, cwd: ROOT + "/clients", prompt: "hallo\nzweite Zeile" }]]);
});

test("start: an empty message sends no prompt; waits for providers if needed", async () => {
  const api = fakeApi([{ entries: [] }, CLAUDE]);
  await startSession(api, { provider: "claude", cwd: ROOT, prompt: "   " });
  assert.equal(api.calls[0][0], "wait");
  assert.deepEqual(api.calls[1], ["create", { config: { provider: "claude/claude-opus-5-5" }, cwd: ROOT }]);
});

const CODEX = { entries: [{ provider: "codex", models: [{ id: "gpt-5", isDefault: true }, { id: "gpt-mini" }] }] };

test("start: Codex uses the default Codex model of that host", async () => {
  const api = fakeApi([{ entries: [...CLAUDE.entries, ...CODEX.entries] }]);
  const got = await startSession(api, { provider: "codex", cwd: "/mac/alex/x", prompt: "hi" });
  assert.deepEqual(got, { agentId: "agent-1", model: "gpt-5" });
  assert.deepEqual(api.calls, [["create", { config: { provider: "codex/gpt-5" }, cwd: "/mac/alex/x", prompt: "hi" }]]);
});

test("start: OpenCode uses the default OpenCode model of that host; slashes in the model id stay", async () => {
  const OPENCODE = { entries: [{ provider: "opencode", models: [{ id: "anthropic/claude-x" }, { id: "openai/gpt", isDefault: true }] }] };
  const api = fakeApi([{ entries: [...CLAUDE.entries, ...OPENCODE.entries] }]);
  const got = await startSession(api, { provider: "opencode", cwd: "/mac/alex/x", prompt: "" });
  assert.deepEqual(got, { agentId: "agent-1", model: "openai/gpt" });
  assert.deepEqual(api.calls, [["create", { config: { provider: "opencode/openai/gpt" }, cwd: "/mac/alex/x" }]]);
});

test("start: Cursor uses its first listed model (\"default\" = Auto) when none is marked default", async () => {
  // The Mac's `paseo provider models cursor` on 29.11.2026: Auto first, no isDefault flag.
  const CURSOR = { entries: [{ provider: "cursor", models: [{ id: "default" }, { id: "grok-4.7" }, { id: "claude-opus-5-5" }] }] };
  const api = fakeApi([{ entries: [...CLAUDE.entries, ...CURSOR.entries] }]);
  const got = await startSession(api, { provider: "cursor", cwd: "/mac/alex/x", prompt: "hi" });
  assert.deepEqual(got, { agentId: "agent-1", model: "default" });
  assert.deepEqual(api.calls, [["create", { config: { provider: "cursor/default" }, cwd: "/mac/alex/x", prompt: "hi" }]]);
});

test("start: Codex waits for discovery; no Codex model means an error and no agent", async () => {
  const waiting = fakeApi([CLAUDE, CODEX]);
  await startSession(waiting, { provider: "codex", cwd: "/mac/alex/x", prompt: "" });
  assert.equal(waiting.calls[0][0], "wait");
  assert.equal(waiting.calls[1][1].config.provider, "codex/gpt-5");
  const none = fakeApi([CLAUDE, CLAUDE]);
  await assert.rejects(startSession(none, { provider: "codex", cwd: "/mac/alex/x", prompt: "" }), /no codex model/);
  assert.ok(!none.calls.some((c) => c[0] === "create"));
});

test("start: no model means a clear error and no agent", async () => {
  const api = fakeApi([{ entries: [] }, { entries: [] }]);
  await assert.rejects(startSession(api, { provider: "claude", cwd: ROOT, prompt: "" }), /no claude model/);
  assert.ok(!api.calls.some((c) => c[0] === "create"));
});

test.after(() => { for (const d of temps) fs.rmSync(d, { recursive: true, force: true }); });
