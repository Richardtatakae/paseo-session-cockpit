// Pages right of the chat: placement choice with a fake 0.19 workspace layout, the 0.18 path
// (no layout API) and the fallback on errors. Bundled first with the esbuild that ships with the
// Paseo CLI (nothing installed). Run:
//   node --test tests/pane-right.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

import { cli, esbuild, sharedConfig, config, useTestConfig, TEST_CONFIG } from "./support.mjs";
const out = fs.mkdtempSync(path.join(os.tmpdir(), "rc-pane-right-"));
test.after(() => fs.rmSync(out, { recursive: true, force: true }));
await esbuild.build({
  plugins: [sharedConfig],
  entryPoints: {
    pane: new URL("../client/pane-right.ts", import.meta.url).pathname,
    batch: new URL("../client/open-batch.ts", import.meta.url).pathname,
  },
  bundle: true,
  splitting: true,
  format: "esm",
  platform: "node",
  outdir: out,
  outExtension: { ".js": ".mjs" },
  logLevel: "silent",
});
const pane = await import(pathToFileURL(path.join(out, "pane.mjs")).href);
const batch = await import(pathToFileURL(path.join(out, "batch.mjs")).href);

// A small model of Paseo 0.19's workspace layout: panes in reading order, openBrowser adds a
// browser tab to the focused pane and focuses it, move/focus/subscribe as in the kit.
function fakeLayout({ syncOpen = true } = {}) {
  let n = 0;
  const L = {
    panes: [{ id: "chat", kind: "main", tabIds: ["t-chat"], activeTabId: "t-chat" }],
    tabs: new Map([["t-chat", { id: "t-chat", panelId: "paseo/agent", params: { agentId: "A" } }]]),
    focusedPaneId: "chat",
    calls: [],
    listeners: new Set(),
    pending: [],
  };
  const paneOf = (tabId) => L.panes.find((p) => p.tabIds.includes(tabId)) ?? null;
  const emit = () => {
    for (const listener of [...L.listeners]) listener({ type: "changed" });
  };
  const addTab = (tabId, panelId, params, paneId) => {
    L.tabs.set(tabId, { id: tabId, panelId, params });
    const p = L.panes.find((x) => x.id === paneId);
    p.tabIds = [...p.tabIds, tabId];
    p.activeTabId = tabId;
  };
  const removeFromPane = (tabId) => {
    const p = paneOf(tabId);
    if (!p) return;
    const i = p.tabIds.indexOf(tabId);
    p.tabIds = p.tabIds.filter((id) => id !== tabId);
    if (p.activeTabId === tabId) p.activeTabId = p.tabIds[Math.max(0, i - 1)] ?? null;
    if (p.tabIds.length === 0 && L.panes.length > 1) L.panes = L.panes.filter((x) => x !== p);
  };
  L.layout = {
    get() {
      return {
        panes: L.panes.map((p) => ({ ...p, tabIds: [...p.tabIds] })),
        tabs: [...L.tabs.values()].map((t) => ({ ...t, paneId: paneOf(t.id)?.id ?? null })),
        focusedPaneId: L.focusedPaneId,
        focusedTabId: L.panes.find((p) => p.id === L.focusedPaneId)?.activeTabId ?? null,
      };
    },
    move(tabId, placement) {
      L.calls.push(["move", tabId, placement]);
      if (L.failMove) throw new Error(L.failMove);
      if (placement.type === "pane") {
        if (!L.panes.some((p) => p.id === placement.paneId)) throw new Error(`Pane "${placement.paneId}" does not exist`);
        removeFromPane(tabId);
        const p = L.panes.find((x) => x.id === placement.paneId);
        p.tabIds = [...p.tabIds, tabId];
        p.activeTabId = tabId;
      } else {
        const id = "right" + ++n;
        removeFromPane(tabId);
        const at = L.panes.findIndex((p) => p.id === placement.paneId);
        L.panes.splice(at + 1, 0, { id, kind: "main", tabIds: [tabId], activeTabId: tabId });
        L.focusedPaneId = id; // a split takes the focus, as in the UI
      }
      emit();
      return { tabId, paneId: paneOf(tabId).id };
    },
    focus(tabId) {
      L.calls.push(["focus", tabId]);
      const p = paneOf(tabId);
      if (!p) return;
      p.activeTabId = tabId;
      L.focusedPaneId = p.id;
      emit();
    },
    subscribe(listener) {
      L.listeners.add(listener);
      return () => L.listeners.delete(listener);
    },
  };
  // What navigation.openBrowser does in 0.19: a new browser tab in the focused pane, focused.
  L.openBrowser = ({ url }) => {
    L.calls.push(["openBrowser", url]);
    const tabId = "b" + ++n;
    const add = () => {
      addTab(tabId, "paseo/browser", { browserId: "br-" + tabId }, L.focusedPaneId);
      emit();
    };
    if (syncOpen) add();
    else L.pending.push(add);
  };
  L.closePane = (paneId) => {
    for (const id of L.panes.find((p) => p.id === paneId).tabIds) L.tabs.delete(id);
    L.panes = L.panes.filter((p) => p.id !== paneId);
    if (L.focusedPaneId === paneId) L.focusedPaneId = L.panes[0].id;
  };
  return L;
}

const page = (id, url, agentId = "A") => ({ id, url, workspaceId: "w", agentId });

function placerFor(L, extra = {}) {
  const logs = [];
  const placer = pane.createRightPanePlacer({ getLayout: () => L.layout, log: (m) => logs.push(m), ...extra });
  return { placer, logs };
}

test("0.19: the first page opens in a new pane right of the chat, the chat keeps the focus", () => {
  const L = fakeLayout();
  const { placer } = placerFor(L);
  const results = batch.runBatch([page("p1", "http://a/1")], L.openBrowser, placer);
  assert.deepEqual(results, [{ id: "p1", opened: true }]);
  const move = L.calls.find((c) => c[0] === "move");
  assert.deepEqual(move[2], { type: "split", paneId: "chat", side: "right", size: 0.5 });
  const s = L.layout.get();
  assert.deepEqual(s.panes.map((p) => p.id), ["chat", "right2"]);
  assert.equal(s.panes[0].activeTabId, "t-chat", "the chat is shown again");
  assert.equal(s.focusedTabId, "t-chat", "the chat has the focus");
  assert.equal(s.panes[1].activeTabId, "b1", "the page is shown on the right");
  assert.equal(placer.paneFor("w"), "right2");
});

test("0.19: further pages go into the same right pane as tabs, no new split", () => {
  const L = fakeLayout();
  const { placer } = placerFor(L);
  batch.runBatch([page("p1", "http://a/1"), page("p2", "http://a/2")], L.openBrowser, placer);
  batch.runBatch([page("p3", "http://a/3")], L.openBrowser, placer);
  const s = L.layout.get();
  assert.equal(s.panes.length, 2, "one right pane only");
  assert.deepEqual(s.panes[1].tabIds.map((id) => s.tabs.find((t) => t.id === id).panelId), ["paseo/browser", "paseo/browser", "paseo/browser"]);
  assert.equal(s.panes[1].activeTabId, s.panes[1].tabIds[2], "the newest page is the one shown");
  assert.deepEqual(s.panes[0].tabIds, ["t-chat"], "the chat pane holds only the chat");
  assert.equal(s.focusedTabId, "t-chat");
  const splits = L.calls.filter((c) => c[0] === "move" && c[2].type === "split");
  assert.equal(splits.length, 1);
});

test("0.19: a right pane that already shows pages is reused after an app restart (nothing remembered)", () => {
  const L = fakeLayout();
  L.panes.push({ id: "old", kind: "main", tabIds: ["b-old"], activeTabId: "b-old" });
  L.tabs.set("b-old", { id: "b-old", panelId: "paseo/browser", params: { browserId: "x" } });
  const { placer } = placerFor(L);
  batch.runBatch([page("p1", "http://a/1")], L.openBrowser, placer);
  const move = L.calls.find((c) => c[0] === "move");
  assert.deepEqual(move[2], { type: "pane", paneId: "old" });
  assert.equal(L.layout.get().panes.length, 2);
});

test("0.19: after the user closed the right pane, the next page creates it again", () => {
  const L = fakeLayout();
  const { placer } = placerFor(L);
  batch.runBatch([page("p1", "http://a/1")], L.openBrowser, placer);
  const first = placer.paneFor("w");
  L.closePane(first);
  assert.equal(L.layout.get().panes.length, 1);
  batch.runBatch([page("p2", "http://a/2")], L.openBrowser, placer);
  const s = L.layout.get();
  assert.equal(s.panes.length, 2, "a new right pane");
  assert.notEqual(placer.paneFor("w"), first);
  assert.equal(s.panes[0].id, "chat");
  assert.equal(s.focusedTabId, "t-chat");
});

test("0.19: the note pane on the left and a page focused on the right are handled", () => {
  const L = fakeLayout();
  L.panes.unshift({ id: "note", kind: "main", tabIds: ["t-note"], activeTabId: "t-note" });
  L.tabs.set("t-note", { id: "t-note", panelId: "session-cockpit/notes", params: {} });
  const { placer } = placerFor(L);
  batch.runBatch([page("p1", "http://a/1")], L.openBrowser, placer);
  let s = L.layout.get();
  assert.deepEqual(s.panes.map((p) => p.id), ["note", "chat", "right2"], "the note stays left, untouched");
  assert.deepEqual(s.panes[0].tabIds, ["t-note"]);
  // the user clicks into the page pane; the next page must not land right of the page pane.
  L.layout.focus(s.panes[2].activeTabId);
  batch.runBatch([page("p2", "http://a/2")], L.openBrowser, placer);
  s = L.layout.get();
  assert.equal(s.panes.length, 3, "still note, chat, pages");
  assert.equal(s.panes[2].tabIds.length, 2);
  assert.equal(s.panes[2].activeTabId, s.panes[2].tabIds[1], "the new page is shown, not the old one");
  assert.equal(s.panes[1].activeTabId, "t-chat");
});

test("0.19: the pane of the page's own chat counts, not the first chat", () => {
  const state = {
    panes: [
      { id: "p1", kind: "main", tabIds: ["a"], activeTabId: "a" },
      { id: "p2", kind: "main", tabIds: ["b"], activeTabId: "b" },
      { id: "ex", kind: "explorer", tabIds: [], activeTabId: null },
    ],
    tabs: [
      { id: "a", paneId: "p1", panelId: "paseo/agent", params: { agentId: "A" } },
      { id: "b", paneId: "p2", panelId: "paseo/agent", params: { agentId: "B" } },
    ],
    focusedPaneId: "p1",
    focusedTabId: "a",
  };
  assert.equal(pane.chatPaneOf(state, "B"), "p2");
  assert.equal(pane.chatPaneOf(state, "gone"), "p1", "unknown agent: the focused chat");
  assert.equal(pane.chatPaneOf(state), "p1");
  assert.equal(pane.rightTarget(state, null, null), null);
  assert.deepEqual(pane.rightTarget(state, "p1", "p1"), { type: "split", paneId: "p1", side: "right", size: 0.5 }, "never into the chat's own pane");
  assert.deepEqual(pane.rightTarget(state, "p1", "p2"), { type: "pane", paneId: "p2" });
  assert.deepEqual(pane.rightTarget(state, "p1", "ex"), { type: "split", paneId: "p1", side: "right", size: 0.5 }, "never the Explorer");
});

test("0.19: a tab that appears a moment later is still moved; one that never appears is left", () => {
  const L = fakeLayout({ syncOpen: false });
  const timers = [];
  const { placer, logs } = placerFor(L, { setTimer: (fn) => (timers.push(fn), timers.length), clearTimer: () => {} });
  batch.runBatch([page("p1", "http://a/1")], L.openBrowser, placer);
  assert.equal(L.calls.filter((c) => c[0] === "move").length, 0);
  L.pending.shift()();
  assert.equal(L.calls.filter((c) => c[0] === "move").length, 1, "moved once it appeared");
  assert.equal(L.listeners.size, 0, "stopped watching");
  batch.runBatch([page("p2", "http://a/2")], L.openBrowser, placer);
  timers.at(-1)();
  assert.equal(L.listeners.size, 0);
  assert.ok(logs.some((m) => /did not appear/.test(m)));
});

test("0.18: no layout API, the page opens the old way", () => {
  assert.equal(pane.layoutGetter({}), null);
  const stop = pane.installRightPane({ openPanel() {} });
  assert.equal(pane.currentPlacer(), null);
  stop();
  const opened = [];
  const results = batch.runBatch([page("p1", "http://a/1")], (input) => opened.push(input), pane.currentPlacer());
  assert.deepEqual(results, [{ id: "p1", opened: true }]);
  assert.deepEqual(opened, [{ url: "http://a/1", workspaceId: "w" }], "openBrowser gets only url and workspace, as before");
});

test("0.19 client: installRightPane uses client.workspaceLayout and cleans up", () => {
  const L = fakeLayout();
  const client = {
    asked: [],
    workspaceLayout(id) {
      this.asked.push(id);
      return L.layout;
    },
  };
  const stop = pane.installRightPane(client);
  const placer = pane.currentPlacer();
  assert.ok(placer);
  batch.runBatch([page("p1", "http://a/1")], L.openBrowser, placer);
  assert.deepEqual(client.asked, ["w"]);
  assert.equal(L.layout.get().panes.length, 2);
  stop();
  assert.equal(pane.currentPlacer(), null);
});

test("errors fall back: the page opens where openBrowser puts it and counts as opened", () => {
  // layout unreadable (workspace not loaded yet)
  const L1 = fakeLayout();
  const p1 = pane.createRightPanePlacer({
    getLayout: () => ({ ...L1.layout, get: () => { throw new Error("PluginWorkspaceUnavailableError"); } }),
  });
  assert.deepEqual(batch.runBatch([page("x1", "http://a/1")], L1.openBrowser, p1), [{ id: "x1", opened: true }]);
  assert.equal(L1.layout.get().panes[0].activeTabId, "b1", "old behaviour: the page in the focused pane");
  // move throws
  const L2 = fakeLayout();
  L2.failMove = "Pane cannot be split any further";
  const logs = [];
  const p2 = pane.createRightPanePlacer({ getLayout: () => L2.layout, log: (m) => logs.push(m) });
  assert.deepEqual(batch.runBatch([page("x2", "http://a/2")], L2.openBrowser, p2), [{ id: "x2", opened: true }]);
  assert.ok(logs.some((m) => /could not move/.test(m)));
  // getLayout itself throws
  const L3 = fakeLayout();
  const p3 = pane.createRightPanePlacer({ getLayout: () => { throw new Error("boom"); } });
  assert.deepEqual(batch.runBatch([page("x3", "http://a/3")], L3.openBrowser, p3), [{ id: "x3", opened: true }]);
  // a broken placer object
  const L4 = fakeLayout();
  assert.deepEqual(batch.runBatch([page("x4", "http://a/4")], L4.openBrowser, { prepare: () => { throw new Error("x"); } }), [{ id: "x4", opened: true }]);
  // openBrowser itself fails: still reported as not opened
  assert.deepEqual(batch.runBatch([page("x5", "http://a/5")], () => { throw new Error("closed"); }, p2)[0], { id: "x5", opened: false, error: "closed" });
});
