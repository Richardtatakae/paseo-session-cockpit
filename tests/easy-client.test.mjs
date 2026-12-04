// B3 easy output, app side: the gate ("open only in the session on screen"), the "new" markers,
// the switch (slash command and pill), the Mac add-on calls, the batch hand-over to the show screen,
// the controller and the runtime wiring with a fake Paseo client. Bundled first with the esbuild
// that ships with the Paseo CLI (nothing installed). Run:
//   node tests/easy-client.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

import { cli, esbuild, sharedConfig, config, useTestConfig, TEST_CONFIG } from "./support.mjs";
const out = fs.mkdtempSync(path.join(os.tmpdir(), "rc-easy-client-"));
test.after(() => fs.rmSync(out, { recursive: true, force: true }));
const entries = {
  gate: "../client/easy-gate.ts",
  sw: "../client/easy-switch.ts",
  mac: "../client/mac-pages.ts",
  batch: "../client/open-batch.ts",
  ctl: "../client/easy-output.ts",
  store: "../client/easy-store.ts",
  runtime: "../client/easy-runtime.ts",
  hosts: "../client/hosts.ts",
  contracts: "../shared/contracts.ts",
};
const stubs = {
  name: "stubs",
  setup(build) {
    build.onResolve({ filter: /^(react|react-native)$/ }, (args) => ({ path: args.path, namespace: "stub" }));
    build.onLoad({ filter: /.*/, namespace: "stub" }, (args) => ({
      contents:
        args.path === "react"
          ? "export function useSyncExternalStore() { return null; } export function useCallback(f) { return f; }"
          : 'export const Platform = { OS: "web" };',
      loader: "js",
    }));
  },
};
await esbuild.build({
  entryPoints: Object.fromEntries(
    Object.entries(entries).map(([name, rel]) => [name, new URL(rel, import.meta.url).pathname]),
  ),
  bundle: true,
  splitting: true,
  format: "esm",
  platform: "node",
  outdir: out,
  outExtension: { ".js": ".mjs" },
  nodePaths: [cli],
  plugins: [sharedConfig, stubs],
  logLevel: "silent",
});
const load = (name) => import(pathToFileURL(path.join(out, name + ".mjs")).href);
const g = await load("gate");
const sw = await load("sw");
const mac = await load("mac");
const batch = await load("batch");
const ctl = await load("ctl");
const store = await load("store");
const runtime = await load("runtime");
const hosts = await load("hosts");
const c = await load("contracts");

const SERVER = TEST_CONFIG.serverId;
const MAC = TEST_CONFIG.mac.serverId;
const ROOT = "/srv/alex/work";
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let seq = 0;
function record(agentId, kind = "easy", extra = {}) {
  seq += 1;
  return {
    id: "p" + seq,
    agentId,
    workspaceId: "ws-" + agentId,
    kind,
    url: "http://127.0.0.1:6791/easy/" + seq,
    title: "Page " + seq,
    extraCount: 0,
    createdAt: new Date(Date.UTC(2026, 11, 3, 10, 0, seq)).toISOString(),
    ...extra,
  };
}
const hosted = (r, hostId = SERVER) => ({ ...r, hostId });
const open = { canOpen: true, busy: false, attempted: new Set() };

// --- the gate ------------------------------------------------------------------------------------

test("a page opens when its own agent is on screen", () => {
  const a = hosted(record("agentA"));
  const screen = g.screenAgent({ sidebar: undefined, focusedServer: "agentA" });
  assert.deepEqual(g.pickToOpen([a], screen, open).map((r) => r.id), [a.id]);
});

test("a page of another agent never opens, it waits", () => {
  const a = hosted(record("agentA"));
  const b = hosted(record("agentB"));
  const screen = g.screenAgent({ sidebar: undefined, focusedServer: "agentB" });
  assert.deepEqual(g.pickToOpen([a, b], screen, open).map((r) => r.id), [b.id]);
  const other = g.screenAgent({ sidebar: undefined, focusedServer: g.OTHER_AGENT });
  assert.deepEqual(g.pickToOpen([a, b], other, open), [], "some other session on screen: nothing");
  assert.deepEqual(g.pickToOpen([a, b], g.screenAgent({ sidebar: undefined, focusedServer: null }), open), [], "no session on screen");
});

test("switching to the agent opens its waiting pages", () => {
  const a = hosted(record("agentA"));
  const before = g.screenAgent({ sidebar: undefined, focusedServer: "agentB" });
  assert.deepEqual(g.pickToOpen([a], before, open), []);
  const after = g.screenAgent({ sidebar: undefined, focusedServer: "agentA" });
  assert.deepEqual(g.pickToOpen([a], after, open).map((r) => r.id), [a.id]);
});

test("the same agent id on the other computer does not count", () => {
  const onMac = hosted(record("agentA"), MAC);
  const screen = g.screenAgent({ sidebar: undefined, focusedServer: "agentA" });
  assert.deepEqual(g.pickToOpen([onMac], screen, open), []);
  assert.equal(g.screenAgent({ sidebar: { hostId: MAC, agentId: "agentA" }, focusedServer: null }), null, "a Mac session on screen opens nothing here");
  const macSidebar = g.screenAgent({ sidebar: { hostId: MAC, agentId: "agentA" }, focusedServer: undefined });
  assert.deepEqual(g.pickToOpen([hosted(record("agentA"))], macSidebar, open), [], "server page, Mac agent on screen");
});

test("when the sources disagree nothing counts as on screen", () => {
  assert.equal(g.screenAgent({ sidebar: { hostId: SERVER, agentId: "agentB" }, focusedServer: "agentA" }), null);
  assert.equal(g.screenAgent({ sidebar: { hostId: MAC, agentId: "agentA" }, focusedServer: "agentA" }), null);
  assert.equal(g.screenAgent({ sidebar: { hostId: SERVER, agentId: "agentA" }, focusedServer: null }), null, "server row active, no composer focused");
  assert.equal(g.screenAgent({ sidebar: null, focusedServer: null }), null);
  assert.deepEqual(g.screenAgent({ sidebar: { hostId: SERVER, agentId: "agentA", workspaceId: "w" }, focusedServer: "agentA" }), {
    hostId: SERVER,
    agentId: "agentA",
    workspaceId: "w",
  });
  assert.deepEqual(g.screenAgent({ sidebar: { hostId: SERVER, agentId: "agentA" }, focusedServer: undefined }), { hostId: SERVER, agentId: "agentA" });
  assert.equal(g.screenAgent({ sidebar: undefined, focusedServer: undefined }), null);
});

test("outside the desktop app, while busy, or once tried: nothing opens", () => {
  const a = hosted(record("agentA"));
  const screen = { hostId: SERVER, agentId: "agentA" };
  assert.deepEqual(g.pickToOpen([a], screen, { ...open, canOpen: false }), []);
  assert.deepEqual(g.pickToOpen([a], screen, { ...open, busy: true }), []);
  assert.deepEqual(g.pickToOpen([a], screen, { ...open, attempted: new Set([a.id]) }), []);
});

test("easy page first, then the asset, then a show page; older first", () => {
  const show = hosted(record("agentA", "show"));
  const asset2 = hosted(record("agentA", "asset"));
  const easy = hosted(record("agentA", "easy"));
  const asset1 = hosted({ ...record("agentA", "asset"), createdAt: "2026-12-03T09:00:00.000Z" });
  const order = g.pickToOpen([show, asset2, easy, asset1], { hostId: SERVER, agentId: "agentA" }, open).map((r) => r.id);
  assert.deepEqual(order, [easy.id, asset1.id, asset2.id, show.id]);
});

test("markers count per computer and agent and leave out tried pages", () => {
  const a1 = hosted(record("agentA"));
  const a2 = hosted(record("agentA", "asset", { extraCount: 2 }));
  const m1 = hosted(record("agentA"), MAC);
  const map = g.markers([a1, a2, m1], new Set());
  assert.deepEqual(map.get(g.markerKey(SERVER, "agentA")), { count: 2, extra: 2 });
  assert.deepEqual(map.get(g.markerKey(MAC, "agentA")), { count: 1, extra: 0 });
  assert.equal(g.markers([a1], new Set([a1.id])).size, 0);
  assert.equal(g.markerText({ count: 1, extra: 0 }), "1 new");
  assert.equal(g.markerText({ count: 2, extra: 3 }), "2 new +3");
  assert.equal(g.markerText(null), null);
  assert.equal(g.markerText({ count: 0, extra: 0 }), null);
});

// --- the switch -------------------------------------------------------------------------------------

test("slash command arguments", () => {
  assert.equal(sw.parseEasyArgs(""), true);
  assert.equal(sw.parseEasyArgs(undefined), true);
  assert.equal(sw.parseEasyArgs(" On "), true);
  assert.equal(sw.parseEasyArgs("OFF"), false);
  assert.equal(sw.parseEasyArgs("maybe"), null);
  assert.equal(sw.parseEasyArgs("on please"), null);
  assert.deepEqual(sw.easyPatch(true), { [c.EASY_KEY]: true });
  assert.deepEqual(sw.easyPatch(false), { [c.EASY_KEY]: null });
  assert.equal(sw.pillLook(true).label, "Easy output on");
  assert.equal(sw.pillLook(false).icon, "BookOpen");
});

test("only the user's visible sessions get a pill", () => {
  const base = { id: "agentA", cwd: ROOT + "/clients", workspaceId: "w1", metadata: { [c.EASY_KEY]: true } };
  assert.deepEqual(sw.pillTarget(base), { agentId: "agentA", workspaceId: "w1", on: true });
  assert.equal(sw.pillTarget({ ...base, metadata: {} }).on, false);
  assert.equal(sw.pillTarget({ ...base, cwd: "/srv/alex" }), null, "Sam's session");
  assert.equal(sw.pillTarget({ ...base, cwd: "/srv/alex/other-privat" }), null, "Kim's session");
  assert.equal(sw.pillTarget({ ...base, background: true }), null);
  assert.equal(sw.pillTarget({ ...base, archivedAt: "2026-12-01T00:00:00Z" }), null);
  assert.equal(sw.pillTarget({ ...base, workspaceId: "" }), null);
  assert.equal(sw.pillTarget(null), null);
});

test("pill plan: add, flip, move, drop", () => {
  const current = new Map([
    ["a", { agentId: "a", workspaceId: "w1", on: false }],
    ["b", { agentId: "b", workspaceId: "w1", on: false }],
    ["c", { agentId: "c", workspaceId: "w1", on: true }],
  ]);
  const wanted = [
    { agentId: "a", workspaceId: "w1", on: true },
    { agentId: "b", workspaceId: "w2", on: false },
    { agentId: "d", workspaceId: "w1", on: false },
  ];
  const full = sw.planPills(current, wanted, true);
  assert.deepEqual(full.update.map((t) => t.agentId), ["a"]);
  assert.deepEqual(full.add.map((t) => t.agentId), ["b", "d"]);
  assert.deepEqual(full.remove.sort(), ["b", "c"]);
  assert.deepEqual(sw.planPills(current, wanted, false).remove, ["b"], "a single update removes nothing else");
});

// --- Mac add-on calls ---------------------------------------------------------------------------------

function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    const answer = await handler(url, init);
    if (answer instanceof Error) throw answer;
    return { ok: answer.status < 400, status: answer.status, json: async () => answer.body };
  };
  return { fn, calls };
}

test("Mac pages: valid records kept, the rest dropped", async () => {
  const good = record("macAgent");
  const parsed = mac.parseMacPages({
    pages: [good, { ...good }, { ...record("bad id!") }, { ...record("x"), url: "file:///etc/passwd" }, { nope: 1 }],
  });
  assert.deepEqual(parsed.map((r) => r.id), [good.id]);
  assert.equal(mac.parseMacPages({}), null);
  assert.equal(mac.parseMacPages(null), null);

  const f = fakeFetch(() => ({ status: 200, body: { pages: [good] } }));
  const pages = await mac.fetchMacPages(f.fn);
  assert.deepEqual(pages.map((r) => r.id), [good.id]);
  assert.equal(f.calls[0].url, "http://127.0.0.1:6792/pages");
  assert.equal(f.calls[0].init.method, "GET");
  assert.equal(f.calls[0].init.headers["X-Session-Cockpit"], "1");
  assert.equal(await mac.fetchMacPages(fakeFetch(() => new Error("refused")).fn), null);
  assert.equal(await mac.fetchMacPages(fakeFetch(() => ({ status: 500, body: {} })).fn), null);
  assert.equal(await mac.fetchMacPages(null), null);
  const slow = fakeFetch((url, init) => new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted")))));
  assert.equal(await mac.fetchMacPages(slow.fn, 20), null, "a hanging add-on times out");
});

test("Mac poll pace", () => {
  assert.equal(mac.macPollDelay(0), 3000);
  assert.equal(mac.macPollDelay(2), 3000);
  assert.equal(mac.macPollDelay(3), 30000);
  assert.equal(mac.macPagesUrl(), "http://127.0.0.1:6792/pages");
  assert.equal(mac.postMacDone, undefined, "B3b: the Cockpit no longer reports Mac pages done");
  assert.equal(mac.setMacEasy, undefined, "B3b: the Cockpit no longer switches Mac sessions");
});

// --- batch hand-over ------------------------------------------------------------------------------------

test("the show screen takes a batch once and opens it in order", async () => {
  const items = [
    { id: "x1", url: "http://a/1", workspaceId: "w" },
    { id: "x2", url: "http://a/2", workspaceId: "w" },
    { id: "x3", url: "http://a/3", workspaceId: "" },
  ];
  const { batchId, done } = batch.queueBatch(items);
  const taken = batch.takeBatch(batchId);
  assert.ok(taken);
  assert.equal(batch.takeBatch(batchId), null, "a second mount gets nothing");
  const opened = [];
  const results = batch.runBatch(taken.items, (input) => opened.push(input));
  taken.finish(results);
  assert.deepEqual(opened, [
    { url: "http://a/1", workspaceId: "w" },
    { url: "http://a/2", workspaceId: "w" },
  ]);
  assert.deepEqual((await done).map((r) => r.opened), [true, true, false]);
  assert.deepEqual(batch.runBatch(items.slice(0, 1), undefined)[0].opened, false, "no browser pane");
  const thrown = batch.runBatch(items.slice(0, 1), () => {
    throw new Error("pane closed");
  });
  assert.deepEqual(thrown[0], { id: "x1", opened: false, error: "pane closed" });
});

test("a batch nobody takes counts as not opened", async () => {
  const { done } = batch.queueBatch([{ id: "y1", url: "http://a", workspaceId: "w" }], 20);
  const results = await done;
  assert.equal(results[0].opened, false);
  assert.match(results[0].error, /did not open/);
});

// --- controller -------------------------------------------------------------------------------------------

function harness({ canOpen = true, focus = null } = {}) {
  const state = { focus, canOpen, opened: [], doneServer: [], logs: [] };
  const controller = ctl.createEasyController({
    canOpen: () => state.canOpen,
    focusedServer: (candidates) => (state.focus === null || state.focus === undefined ? state.focus : candidates.includes(state.focus) ? state.focus : g.OTHER_AGENT),
    openPages: async (items) => {
      state.opened.push(items.map((i) => i.id));
      return items.map((i) => ({ id: i.id, opened: Boolean(i.workspaceId), ...(i.workspaceId ? {} : { error: "no workspace" }) }));
    },
    doneServer: async (ids, opened, error) => state.doneServer.push({ ids, opened, error }),
    log: (m) => state.logs.push(m),
  });
  return { state, controller };
}

test("controller: a page for the agent on screen opens at once and is reported done", async () => {
  const { state, controller } = harness({ focus: "agentA" });
  const easy = record("agentA");
  const asset = record("agentA", "asset");
  controller.serverSnapshot([asset, easy]);
  await tick();
  await tick();
  assert.deepEqual(state.opened, [[easy.id, asset.id]]);
  assert.deepEqual(state.doneServer, [{ ids: [easy.id, asset.id], opened: true, error: undefined }]);
  assert.equal(controller.records().length, 0);
});

test("controller: another session's page waits with a marker, then opens on switch", async () => {
  const { state, controller } = harness({ focus: "agentB" });
  const page = record("agentA");
  controller.serverEvent({ type: "added", record: page });
  await tick();
  assert.deepEqual(state.opened, [], "the user is in another session: no jump");
  assert.deepEqual(controller.markers().get(g.markerKey(SERVER, "agentA")), { count: 1, extra: 0 });
  assert.equal(controller.hasWork(), true);
  controller.tick();
  await tick();
  assert.deepEqual(state.opened, [], "still in the other session");
  state.focus = "agentA";
  controller.tick();
  await tick();
  await tick();
  assert.deepEqual(state.opened, [[page.id]]);
  assert.equal(controller.markers().size, 0, "marker gone");
  assert.equal(controller.hasWork(), false);
  controller.tick();
  await tick();
  assert.equal(state.opened.length, 1, "never opened twice");
});

test("controller: removed records drop out; the phone app only shows markers", async () => {
  const { state, controller } = harness({ focus: "agentA", canOpen: false });
  const page = record("agentA");
  controller.serverEvent({ type: "added", record: page });
  await tick();
  assert.deepEqual(state.opened, []);
  assert.equal(controller.markers().size, 1);
  controller.serverEvent({ type: "removed", ids: [page.id] });
  assert.equal(controller.markers().size, 0);
});

test("controller: Mac pages only feed the markers, they never open here", async () => {
  const { state, controller } = harness({ focus: null });
  const page = record("macAgent");
  controller.macSnapshot([page]);
  await tick();
  assert.deepEqual(controller.markers().get(g.markerKey(MAC, "macAgent")), { count: 1, extra: 0 });
  assert.equal(controller.hasWork(), false, "no focus timer for Mac pages");
  controller.setSidebar({ hostId: MAC, agentId: "macAgent", workspaceId: "macWs" });
  controller.tick();
  await tick();
  assert.deepEqual(state.opened, [], "the Mac add-on's client part opens it");
  assert.deepEqual(state.doneServer, []);
  controller.setSidebar(undefined);
  state.focus = undefined;
  controller.tick();
  await tick();
  assert.deepEqual(state.opened, [], "not even when the composer cannot be read");
  controller.macSnapshot([]);
  assert.equal(controller.markers().size, 0, "gone once the Mac reports it handled");
  controller.macSnapshot([page]);
  controller.macSnapshot(null);
  assert.equal(controller.markers().size, 0, "Mac not reachable: no stale marker");
});

test("controller: a failed open is reported once and not retried", async () => {
  const { state, controller } = harness({ focus: "agentA" });
  const page = record("agentA", "show", { workspaceId: "" });
  controller.serverSnapshot([page]);
  await tick();
  await tick();
  assert.deepEqual(state.doneServer, [{ ids: [page.id], opened: false, error: "no workspace" }]);
  controller.serverSnapshot([page]);
  await tick();
  assert.equal(state.opened.length, 1, "a later list with the same record does not open it again");
  assert.equal(controller.markers().size, 0);
});

// --- runtime with a fake Paseo client ------------------------------------------------------------------------

function fakeClient({ agents }) {
  const composers = new Map();
  const composerOf = (id) => {
    if (!composers.has(id)) composers.set(id, { context: "agent", prompt: "" });
    return composers.get(id);
  };
  const fc = {
    focused: null,
    screens: [],
    rpcs: [],
    metadata: [],
    pills: new Map(),
    commands: [],
    subscriptions: [],
    agentListeners: [],
    composers(selector) {
      if (selector.focused) return fc.focused ? [composerOf(fc.focused)] : [];
      return [composerOf(selector.agentId)];
    },
    openScreen(input) {
      fc.screens.push(input);
    },
    async rpc(contract, input) {
      fc.rpcs.push({ name: contract.name, input });
      if (contract.name === "pages.list") return { records: fc.listed ?? [] };
      return { ok: true, removed: input.ids?.length ?? 0 };
    },
    subscribe(contract, input, onEvent) {
      const handle = () => {};
      handle.ready = Promise.resolve();
      fc.subscriptions.push({ name: contract.name, onEvent });
      return handle;
    },
    addSlashCommand(contribution) {
      fc.commands.push(contribution);
      return () => {};
    },
    addComposerPill(contribution) {
      const pill = { ...contribution, removed: false };
      fc.pills.set(contribution.agentId, pill);
      return {
        update(patch) {
          pill.button = { ...pill.button, ...patch };
        },
        remove() {
          pill.removed = true;
        },
      };
    },
    paseo: {
      agents: {
        async list() {
          return { entries: agents.map((agent) => ({ agent })), pageInfo: { hasMore: false, nextCursor: null } };
        },
        subscribe(listener) {
          fc.agentListeners.push(listener);
          return () => {};
        },
        ref(id) {
          return {
            async setMetadata(patch) {
              fc.metadata.push({ id, patch });
            },
          };
        },
      },
    },
  };
  return fc;
}

test("runtime: slash command and pill switch without a message to the agent", async () => {
  delete globalThis.paseoDesktop;
  const agents = [
    { id: "richA", cwd: ROOT + "/journal", workspaceId: "w1", metadata: {} },
    { id: "samA", cwd: "/srv/alex", workspaceId: "w2", metadata: {} },
  ];
  const fc = fakeClient({ agents });
  const stop = runtime.installEasyOutput(fc);
  try {
    await tick();
    await tick();
    assert.deepEqual([...fc.pills.keys()], ["richA"], "pill only for the user's session");
    assert.equal(fc.pills.get("richA").button.label, "Easy output off");
    assert.equal(fc.commands.length, 1);
    const command = fc.commands[0];
    assert.equal(command.name, "easy-output");
    assert.equal(command.context, "agent");

    const ctx = (agent, args) => ({ args, agent: { ...agent, hostId: SERVER, metadata: agent.metadata } });
    await command.onSubmit(ctx(agents[0], ""));
    assert.deepEqual(fc.metadata, [{ id: "richA", patch: { [c.EASY_KEY]: true } }]);
    assert.equal(fc.pills.get("richA").button.label, "Easy output on");
    await assert.rejects(command.onSubmit(ctx(agents[0], "sometimes")), { message: sw.EASY_USAGE });
    await assert.rejects(command.onSubmit(ctx(agents[1], "on")), { message: sw.EASY_NOT_HERE });
    await assert.rejects(
      command.onSubmit({ args: "on", agent: { ...agents[0], id: "macAgent", hostId: MAC } }),
      { message: sw.EASY_NOT_HERE },
      "a Mac session is the Mac add-on's business",
    );
    assert.equal(fc.metadata.length, 1, "nothing written for a refused call");
    await command.onSubmit(ctx(agents[0], "off"));
    assert.deepEqual(fc.metadata[1], { id: "richA", patch: { [c.EASY_KEY]: null } });

    await fc.pills.get("richA").button.behavior.onPress();
    await tick();
    assert.deepEqual(fc.metadata[2], { id: "richA", patch: { [c.EASY_KEY]: true } });
    assert.equal(fc.pills.get("richA").button.label, "Easy output on");

    fc.agentListeners[0]({ kind: "upsert", agent: { ...agents[0], archivedAt: "2026-12-03T00:00:00Z" } });
    assert.equal(fc.pills.get("richA").removed, true, "archived session loses its pill");
    assert.equal(fc.screens.length, 0, "the switch never opens anything");
  } finally {
    stop();
  }
});

test("runtime: pages open through the show screen only for the focused composer's agent", async () => {
  globalThis.paseoDesktop = {};
  // The Mac poll must not reach anything real here.
  const realFetch = globalThis.fetch;
  const macCalls = [];
  const macPage = record("macAgent");
  globalThis.fetch = async (url, init) => {
    macCalls.push({ url, method: init.method, header: init.headers["X-Session-Cockpit"] });
    return { ok: true, status: 200, json: async () => ({ pages: [macPage] }) };
  };
  const fc = fakeClient({ agents: [] });
  const stop = runtime.installEasyOutput(fc);
  try {
    await tick();
    const pending = fc.subscriptions.find((s) => s.name === "pages.pending");
    assert.ok(pending);
    assert.ok(fc.rpcs.some((r) => r.name === "pages.list"), "listed once the subscription is ready");
    fc.focused = "agentB";
    const page = record("agentA");
    pending.onEvent({ type: "added", record: page });
    await wait(900);
    assert.equal(fc.screens.length, 0, "another session on screen: nothing opens");
    assert.equal(store.readMarker(SERVER, "agentA").count, 1, "the row's marker");

    fc.focused = "agentA";
    await wait(600);
    assert.equal(fc.screens.length, 1);
    assert.equal(fc.screens[0].screenId, "show");
    const taken = batch.takeBatch(fc.screens[0].params.batch);
    assert.ok(taken);
    taken.finish(batch.runBatch(taken.items, () => {}));
    await tick();
    await tick();
    const done = fc.rpcs.find((r) => r.name === "pages.done");
    assert.deepEqual(done.input, { ids: [page.id], opened: true });
    assert.equal(store.readMarker(SERVER, "agentA"), null);
    assert.ok(macCalls.length > 0, "the Mac add-on is read while the window is shown");
    assert.ok(
      macCalls.every((call) => call.url === "http://127.0.0.1:6792/pages" && call.method === "GET" && call.header === "1"),
      "only GET /pages: no done, no switch on the Mac",
    );
    assert.equal(store.readMarker(MAC, "macAgent").count, 1, "the Mac row's marker");
    assert.equal(fc.screens.length, 1, "the Mac page was not opened");
  } finally {
    stop();
    globalThis.fetch = realFetch;
    delete globalThis.paseoDesktop;
  }
});
