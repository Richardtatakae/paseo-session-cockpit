// N1-N3, N6-N8 scratch notes: storage on disk (atomic save, history every 10 min, rotation at 30,
// conflict keeps both, restore), the start line for the user's sessions, the placement choice
// (0.19 layout API -> split left of the chat, 0.18 -> file panel), the editor (save after 1 s,
// reload while not typing, conflict message), N7/N8 (open or closed next to the chat, Cockpit button, close) and a build.
// Bundled with the esbuild that ships with the Paseo CLI (nothing installed). Run:
//   node --test tests/notes.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

import { cli, esbuild, sharedConfig, config, useTestConfig, TEST_CONFIG } from "./support.mjs";
const out = fs.mkdtempSync(path.join(os.tmpdir(), "rc-notes-"));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "rc-notes-data-"));
test.after(() => {
  fs.rmSync(out, { recursive: true, force: true });
  fs.rmSync(scratch, { recursive: true, force: true });
});
const entries = {
  store: "../server/session-notes.ts",
  shared: "../shared/notes.ts",
  model: "../client/notes-model.ts",
  mode: "../client/notes-mode.ts",
  keeper: "../client/notes-keeper.ts",
  notesStore: "../client/notes-store.ts",
  toggle: "../client/notes-toggle.ts",
};
await esbuild.build({
  plugins: [sharedConfig],
  entryPoints: Object.fromEntries(Object.entries(entries).map(([n, rel]) => [n, new URL(rel, import.meta.url).pathname])),
  bundle: true,
  splitting: true,
  format: "esm",
  platform: "node",
  outdir: out,
  outExtension: { ".js": ".mjs" },
  nodePaths: [cli],
  logLevel: "silent",
});
const load = (name) => import(pathToFileURL(path.join(out, name + ".mjs")).href);
const st = await load("store");
const sh = await load("shared");
const m = await load("model");
const md = await load("mode");
const kp = await load("keeper");
const ns = await load("notesStore");
const tg = await load("toggle");

const ID = "0b6f2c1e-1111-4a2b-9c3d-abcdefabcdef";
let dirCount = 0;
function makeStore(clock) {
  const dir = path.join(scratch, "n" + ++dirCount);
  const store = st.createNoteStore({ dir, now: () => new Date(clock.t) });
  return { dir, store, hist: () => (fs.existsSync(path.join(dir, "history", ID)) ? fs.readdirSync(path.join(dir, "history", ID)).sort() : []) };
}

// ---------- N1 storage ----------

test("save: creates the folder, writes atomically, no temp files left, revision changes", async () => {
  const clock = { t: Date.parse("2026-12-03T10:00:00Z") };
  const { dir, store } = makeStore(clock);
  const first = await store.load(ID);
  assert.deepEqual([first.ok, first.text, first.revision], [true, "", ""]);
  assert.equal(first.path, path.join(dir, ID + ".md"));
  const saved = await store.save(ID, "erste Idee", "");
  assert.equal(saved.ok, true);
  assert.equal(saved.conflict, false);
  assert.equal(fs.readFileSync(path.join(dir, ID + ".md"), "utf8"), "erste Idee");
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.endsWith(".tmp")), []);
  const again = await store.load(ID);
  assert.equal(again.revision, saved.revision);
  assert.notEqual(saved.revision, "");
  // Atomic: the file is replaced by rename, so a reader holding the old inode still sees whole text.
  const before = fs.statSync(path.join(dir, ID + ".md")).ino;
  await store.save(ID, "erste Idee, länger", saved.revision);
  assert.notEqual(fs.statSync(path.join(dir, ID + ".md")).ino, before);
  const src = fs.readFileSync(new URL("../server/session-notes.ts", import.meta.url), "utf8");
  assert.match(src, /fs\.promises\.open\(temp, "wx"/);
  assert.match(src, /await handle\.sync\(\);/);
  assert.match(src, /fs\.promises\.rename\(temp, file\)/);
});

const NOTES = "/srv/alex/work/session-notes";

test("ids: only plain chat ids become file names", async () => {
  const clock = { t: Date.now() };
  const { store } = makeStore(clock);
  for (const bad of ["../x", "a/b", "", ".hidden", "x".repeat(200)]) {
    assert.equal((await store.save(bad, "t", "")).ok, false, bad);
    assert.equal((await store.load(bad)).ok, false, bad);
  }
  assert.equal(sh.isNoteId(ID), true);
  assert.equal(sh.notePath(ID, NOTES), "/srv/alex/work/session-notes/" + ID + ".md");
});

test("history: one version per 10 minutes while the text changes, plus before a big cut", async () => {
  const clock = { t: Date.parse("2026-12-03T10:00:00Z") };
  const { store, hist } = makeStore(clock);
  let rev = (await store.save(ID, "a", "")).revision;
  assert.deepEqual(hist(), []); // nothing replaced yet
  clock.t += 1000;
  rev = (await store.save(ID, "ab", rev)).revision;
  assert.equal(hist().length, 1); // first change keeps the replaced text
  clock.t += 60_000;
  rev = (await store.save(ID, "abc", rev)).revision;
  assert.equal(hist().length, 1); // within 10 minutes: no new version
  clock.t += 10 * 60_000;
  rev = (await store.save(ID, "abcd", rev)).revision;
  assert.equal(hist().length, 2);
  clock.t += 1000;
  rev = (await store.save(ID, "x", rev)).revision; // drops more than half: kept at once
  assert.equal(hist().length, 3);
  assert.match(hist()[0], /^2026-12-03T10-00-01-000Z\.md$/);
  const versions = await store.history(ID);
  assert.equal(versions[0].preview, "abcd"); // newest first
  assert.equal(versions[0].at, "2026-12-03T10:11:02.000Z");
  assert.equal(versions[1].preview, "abc");
});

test("history: rotation keeps the last 30 per note", async () => {
  const clock = { t: Date.parse("2026-12-03T10:00:00Z") };
  const { store, hist } = makeStore(clock);
  let rev = (await store.save(ID, "v0", "")).revision;
  for (let i = 1; i <= 40; i += 1) {
    clock.t += 11 * 60_000;
    rev = (await store.save(ID, "v" + i, rev)).revision;
  }
  const names = hist();
  assert.equal(names.length, 30);
  const versions = await store.history(ID);
  assert.equal(versions.length, 30);
  assert.equal(versions[0].preview, "v39");
  assert.equal(versions[29].preview, "v10");
});

test("conflict: the disk changed since loading -> disk version kept as a version, the user's text saved", async () => {
  const clock = { t: Date.parse("2026-12-03T10:00:00Z") };
  const { dir, store, hist } = makeStore(clock);
  const rev = (await store.save(ID, "the user's Stand", "")).revision;
  clock.t += 1000;
  // A session (on the user's word) or a second device writes the file.
  fs.writeFileSync(path.join(dir, ID + ".md"), "Von der Sitzung ergänzt");
  const result = await store.save(ID, "the user's Stand, weiter getippt", rev);
  assert.equal(result.ok, true);
  assert.equal(result.conflict, true);
  assert.equal(fs.readFileSync(path.join(dir, ID + ".md"), "utf8"), "the user's Stand, weiter getippt");
  const kept = hist().map((n) => fs.readFileSync(path.join(dir, "history", ID, n), "utf8"));
  assert.ok(kept.includes("Von der Sitzung ergänzt"));
  // Same text on disk as sent: nothing to do, no conflict.
  const same = await store.save(ID, "the user's Stand, weiter getippt", "stale");
  assert.equal(same.conflict, false);
});

test("restore: the text on screen (and a different disk text) become versions first", async () => {
  const clock = { t: Date.parse("2026-12-03T10:00:00Z") };
  const { dir, store, hist } = makeStore(clock);
  let rev = (await store.save(ID, "alt", "")).revision;
  clock.t += 11 * 60_000;
  rev = (await store.save(ID, "neu", rev)).revision;
  const [old] = await store.history(ID);
  assert.equal(old.preview, "alt");
  clock.t += 1000;
  const restored = await store.restore(ID, old.id, "neu, noch nicht gespeichert");
  assert.equal(restored.ok, true);
  assert.equal(restored.text, "alt");
  assert.equal(fs.readFileSync(path.join(dir, ID + ".md"), "utf8"), "alt");
  const texts = hist().map((n) => fs.readFileSync(path.join(dir, "history", ID, n), "utf8"));
  assert.ok(texts.includes("neu, noch nicht gespeichert"));
  assert.ok(texts.includes("neu"));
  assert.equal((await store.restore(ID, "../../etc/passwd", "")).ok, false);
  assert.equal((await store.restore(ID, "2020-01-01T00-00-00-000Z", "")).ok, false);
});

// ---------- N3 hint line ----------

test("hint: exact line, added once, older line replaced", () => {
  const line =
    "This chat's scratch note is /srv/alex/work/session-notes/" +
    ID +
    ".md; do not read it unless the user asks; write to it only when the user says so.";
  assert.equal(sh.noteHint(ID, NOTES), line);
  assert.deepEqual(sh.withNoteHint(["eigene"], ID, NOTES), ["eigene", line]);
  assert.deepEqual(sh.withNoteHint(sh.withNoteHint(undefined, ID, NOTES), ID, NOTES), [line]);
  assert.deepEqual(sh.withNoteHint([sh.noteHint("other", NOTES)], ID, NOTES), [line]);
  assert.deepEqual(sh.withNoteHint(["x"], "../bad", NOTES), ["x"]);
});

test("hint: only the user's foreground sessions under the root, independent of the page server", () => {
  const src = fs.readFileSync(new URL("../index.server.ts", import.meta.url), "utf8");
  const hook = src.slice(src.indexOf('server.addHook("agent.open.before"'), src.indexOf("const questions = createQuestionTracker"));
  assert.match(
    hook,
    /const usersForeground =\s*isUnderRoot\(request\.cwd\) && !request\.background && \(!TEST_ONLY \|\| request\.labels\[TEST_LABEL\] === "true"\);/,
  );
  assert.match(hook, /const notice = usersForeground\s*\? \{ appendSystemPrompt: withNoteHint\(withNotice, request\.agentId, config\.notesDir\) \}\s*: \{\};/);
  // Agents outside the root or in the background get nothing appended.
  assert.match(hook, /if \(!ours\) return "appendSystemPrompt" in notice \? \{ \.\.\.request, \.\.\.notice \} : undefined;/);
  assert.match(src, /server\.handle\(saveNoteRpc,/);
  assert.match(src, /createNoteStore\(\{ dir: config\.notesDir, log \}\)/);
});

// ---------- N6 placement ----------

function fakeLayout(state) {
  const calls = [];
  return {
    calls,
    layout: {
      get: () => state,
      open: (target, options) => (calls.push(["open", target, options]), { tabId: "t-note", paneId: "p-new" }),
      close: (id) => calls.push(["close", id]),
      closePane: (id) => calls.push(["closePane", id]),
      subscribe: () => () => {},
    },
  };
}
const chatState = {
  panes: [{ id: "p1", kind: "main", tabIds: ["t1", "t2"], activeTabId: "t2" }],
  tabs: [
    { id: "t1", paneId: "p1", panelId: "paseo/agent", params: { agentId: "A" } },
    { id: "t2", paneId: "p1", panelId: "paseo/agent", params: { agentId: "B" } },
  ],
  focusedPaneId: "p1",
  focusedTabId: "t2",
};

// ---------- N8 open / closed, Cockpit button, close ----------

function layoutWith(state, { openThrows = false } = {}) {
  const calls = [];
  const layout = {
    get: () => state,
    open: (target, options) => {
      calls.push(["open", target, options]);
      if (openThrows) throw new Error("cannot open");
      return { tabId: "t-note", paneId: "p-new" };
    },
    close: (id) => calls.push(["close", id]),
    closePane: (id) => calls.push(["closePane", id]),
    subscribe: () => () => {},
  };
  return { calls, layout };
}
const withNotePane = {
  ...chatState,
  panes: [{ id: "pn", kind: "main", tabIds: ["tn"], activeTabId: "tn" }, ...chatState.panes],
  tabs: [...chatState.tabs, { id: "tn", paneId: "pn", panelId: "session-cockpit/notes", params: {} }],
};
const OPEN_LEFT = { placement: { type: "split", paneId: "p1", side: "left", size: 0.2 }, intent: "background" };
function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return { data, getItem: (k) => (data.has(k) ? data.get(k) : null), setItem: (k, v) => data.set(k, String(v)) };
}

test("N8 open: the chat on screen gets the note left of it at 0.2, in the background", () => {
  const plan = m.planNote({ state: chatState, agentId: "B", mode: "open", seen: false });
  assert.deepEqual(plan, { kind: "open", paneId: "p1" });
  const f = layoutWith(chatState);
  assert.equal(m.applyPlan(f.layout, plan), true);
  assert.deepEqual(f.calls, [["open", { panelId: "notes" }, OPEN_LEFT]]);
  assert.equal(m.applyPlan(layoutWith(chatState, { openThrows: true }).layout, plan), false);
});

test("N8 closed: an open note goes completely (its own pane, or just the tab); nothing when absent", () => {
  const own = m.planNote({ state: withNotePane, agentId: "B", mode: "closed", seen: true });
  assert.deepEqual(own, { kind: "close", tabId: "tn", paneId: "pn", ownPane: true });
  const a = layoutWith(withNotePane);
  assert.equal(m.applyPlan(a.layout, own), true);
  assert.deepEqual(a.calls, [["close", "tn"]]);
  const sharedState = {
    ...chatState,
    panes: [{ id: "p1", kind: "main", tabIds: ["t1", "t2", "tn"], activeTabId: "t2" }],
    tabs: [...chatState.tabs, { id: "tn", paneId: "p1", panelId: "session-cockpit/notes", params: {} }],
  };
  const b = layoutWith(sharedState);
  m.applyPlan(b.layout, m.planNote({ state: sharedState, agentId: "B", mode: "closed", seen: true }));
  assert.deepEqual(b.calls, [["close", "tn"]]);
  assert.equal(m.planNote({ state: chatState, agentId: "B", mode: "closed", seen: false }).kind, "none");
});

test("N8 nothing to do: chat elsewhere, phone without panes, note already open", () => {
  assert.equal(m.planNote({ state: chatState, agentId: "Z", mode: "open", seen: false }).kind, "none");
  const phone = { panes: [], tabs: [{ id: "t2", paneId: null, panelId: "paseo/agent", params: { agentId: "B" } }], focusedPaneId: null, focusedTabId: "t2" };
  assert.deepEqual(m.planNote({ state: phone, agentId: "B", mode: "open", seen: false }), { kind: "none", reason: "no panes (phone)" });
  assert.equal(m.planNote({ state: withNotePane, agentId: "B", mode: "open", seen: true }).kind, "none");
  // The strip and the re-size are gone.
  assert.equal(m.STRIP_SIZE, undefined);
  assert.equal(m.sizeFor, undefined);
});

test("N8 state: open by default, remembered in local storage, unknown values fall back to open", () => {
  const storage = memoryStorage();
  const a = md.createModeStore(storage);
  assert.equal(a.get(), "open");
  let heard = 0;
  const stop = a.subscribe(() => (heard += 1));
  a.set("closed");
  a.set("closed");
  assert.equal(heard, 1);
  assert.equal(storage.data.get(md.MODE_STORAGE_KEY), "closed");
  assert.equal(md.createModeStore(storage).get(), "closed");
  stop();
  a.set("open");
  assert.equal(heard, 1);
  // Old N7 values and junk: open.
  assert.equal(md.createModeStore(memoryStorage({ [md.MODE_STORAGE_KEY]: "minimized" })).get(), "open");
  const broken = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); } };
  const c = md.createModeStore(broken);
  c.set("closed");
  assert.equal(c.get(), "closed");
  assert.equal(md.createModeStore(null).get(), "open");
});

function keeperFor(states, mode, focused = { agentId: "B", workspaceId: "W" }) {
  const layouts = new Map(Object.entries(states).map(([ws, st]) => [ws, layoutWith(st)]));
  const on = { current: focused };
  const keeper = kp.createNoteKeeper({ focused: () => on.current, layout: (ws) => layouts.get(ws)?.layout ?? null, mode });
  mode.subscribe(() => keeper.tick());
  return { keeper, layouts, on };
}
const showNote = (st) => {
  st.panes.unshift({ id: "pn", kind: "main", tabIds: ["tn"], activeTabId: "tn" });
  st.tabs.push({ id: "tn", paneId: "pn", panelId: "session-cockpit/notes", params: {} });
};
const dropNote = (st) => {
  st.panes.shift();
  st.tabs.pop();
};

test("N8 keeper: opens once per chat on screen and follows to the next workspace", () => {
  const mode = md.createModeStore(memoryStorage());
  const s = { W: structuredClone(chatState), V: structuredClone(chatState) };
  const { keeper, layouts, on } = keeperFor(s, mode);
  keeper.tick();
  assert.deepEqual(layouts.get("W").calls, [["open", { panelId: "notes" }, OPEN_LEFT]]);
  showNote(s.W);
  keeper.tick();
  assert.equal(layouts.get("W").calls.length, 1);
  on.current = { agentId: "B", workspaceId: "V" };
  keeper.tick();
  assert.deepEqual(layouts.get("V").calls, [["open", { panelId: "notes" }, OPEN_LEFT]]);
  on.current = null;
  keeper.tick();
  assert.equal(layouts.get("V").calls.length, 1);
});

test("N8 close (× or button): the pane goes, also in another workspace when it comes on screen; open brings it back", () => {
  const mode = md.createModeStore(memoryStorage());
  const s = { W: structuredClone(withNotePane), V: structuredClone(withNotePane) };
  const { keeper, layouts, on } = keeperFor(s, mode);
  keeper.tick();
  assert.equal(layouts.get("W").calls.length, 0);
  mode.set("closed"); // the × in the note, or the Cockpit button
  assert.deepEqual(layouts.get("W").calls, [["close", "tn"]]);
  dropNote(s.W);
  keeper.tick();
  assert.equal(layouts.get("W").calls.length, 1);
  on.current = { agentId: "B", workspaceId: "V" };
  keeper.tick();
  assert.deepEqual(layouts.get("V").calls, [["close", "tn"]]);
  dropNote(s.V);
  mode.set("open"); // the Cockpit button again
  assert.deepEqual(layouts.get("V").calls.at(-1), ["open", { panelId: "notes" }, OPEN_LEFT]);
});

test("N8 close is asked once: a note that stays (question open or cancelled) is not closed again every tick", () => {
  const mode = md.createModeStore(memoryStorage());
  const s = { W: structuredClone(withNotePane) };
  const { keeper, layouts } = keeperFor(s, mode);
  keeper.tick();
  mode.set("closed");
  for (let i = 0; i < 10; i += 1) keeper.tick(); // the note tab is still there
  assert.deepEqual(layouts.get("W").calls, [["close", "tn"]]);
  assert.equal(layouts.get("W").calls.some(([kind]) => kind === "closePane"), false);
  // The app closed the tab but left its pane empty: removed once, never again.
  s.W.tabs.pop();
  s.W.panes[0].tabIds = [];
  keeper.tick();
  keeper.tick();
  assert.deepEqual(layouts.get("W").calls, [["close", "tn"], ["closePane", "pn"]]);
  // Open again, then close again: one new close.
  s.W.panes.shift();
  mode.set("open");
  assert.equal(mode.get(), "open"); // the button really opens it again (no "closed by hand")
  assert.deepEqual(layouts.get("W").calls.at(-1), ["open", { panelId: "notes" }, OPEN_LEFT]);
  showNote(s.W);
  mode.set("closed");
  keeper.tick();
  assert.deepEqual(layouts.get("W").calls.filter(([kind]) => kind === "close"), [["close", "tn"], ["close", "tn"]]);
});

test("N8 closed by hand: the state turns closed and the note does not come back", () => {
  const mode = md.createModeStore(memoryStorage());
  const s = { W: structuredClone(withNotePane) };
  const { keeper, layouts } = keeperFor(s, mode);
  keeper.tick();
  dropNote(s.W); // the user closes the tab
  keeper.tick();
  assert.equal(mode.get(), "closed");
  keeper.tick();
  keeper.tick();
  assert.deepEqual(layouts.get("W").calls, []);
});

test("N8 keeper: a failed open waits before the next try", () => {
  const mode = md.createModeStore(memoryStorage());
  const clock = { t: 0 };
  const f = layoutWith(structuredClone(chatState), { openThrows: true });
  const keeper = kp.createNoteKeeper({ focused: () => ({ agentId: "B", workspaceId: "W" }), layout: () => f.layout, mode, now: () => clock.t });
  keeper.tick();
  keeper.tick();
  assert.equal(f.calls.length, 1);
  clock.t = 6000;
  keeper.tick();
  assert.equal(f.calls.length, 2);
});

test("N8 toggle (Cockpit button, command): 0.19 flips open/closed; 0.18 opens the file panel; no client -> nothing", () => {
  const focusedComposer = { context: "agent" };
  const opened = [];
  const base = {
    composers: (sel) => (sel.focused || sel.agentId === "B" ? [focusedComposer] : []),
    openPanel: (id, options) => opened.push([id, options]),
  };
  ns.agents.clear();
  ns.agents.set("B", "W");
  ns.setNoteClient(null);
  assert.equal(tg.toggleNote(), null);
  assert.equal(tg.noteCanToggle(), false);

  ns.setNoteClient({ ...base, workspaceLayout: () => null });
  assert.equal(tg.noteCanToggle(), true);
  const first = tg.toggleNote();
  const second = tg.toggleNote();
  assert.deepEqual([first, second].sort(), ["closed", "open"]);
  assert.equal(opened.length, 0);

  ns.setNoteClient(base);
  assert.equal(tg.noteCanToggle(), false);
  assert.equal(tg.toggleNote(), "explorer");
  assert.deepEqual(opened, [["notes", { workspaceId: "W", agentId: "B", location: "explorer" }]]);
  ns.setNoteClient(null);
  ns.agents.clear();
});

test("N8 source: no header button, no strip or minimize, no placeholder; × closes; Cockpit has the Note button", () => {
  const runtime = fs.readFileSync(new URL("../client/notes-runtime.ts", import.meta.url), "utf8");
  assert.doesNotMatch(runtime, /addHeaderButton/);
  assert.match(runtime, /createNoteKeeper/);
  assert.match(runtime, /title: "Note: show or hide"/);
  const panel = fs.readFileSync(new URL("../client/notes-panel.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(panel, /placeholder=|Rough thoughts|minimized|rotate|Minimize/);
  assert.match(panel, /accessibilityLabel="Close the note"[^>]*onPress=\{\(\) => noteMode\.set\("closed"\)\}/);
  // One surface: no borders, rounded boxes or second background inside the panel.
  assert.doesNotMatch(panel, /borderColor|borderTop|borderBottom|borderLeft|borderRight|borderWidth: [1-9]|surface1|surface2/);
  assert.match(panel, /backgroundColor: "transparent",\n\s*borderWidth: 0,/);
  const cockpit = fs.readFileSync(new URL("../client/cockpit.tsx", import.meta.url), "utf8");
  // Right of the gear, in the row with "+ New session" at the top of the Cockpit view.
  assert.match(cockpit, /<SettingsButton view=\{view\} onPress=\{\(\) => setSettingsOpen\(true\)\} \/>\n\s*<NoteButton view=\{view\} \/>\n\s*<\/View>/);
  assert.match(cockpit, /function NoteButton[\s\S]*?useSyncExternalStore\(noteMode\.subscribe[\s\S]*?toggleNote\(/);
});

test("follow: the chat on screen comes from the layout; with the note focused, the chat beside it", () => {
  assert.equal(m.chatOnScreen(chatState, null), "B");
  const withNote = {
    panes: [
      { id: "pn", kind: "main", tabIds: ["tn"], activeTabId: "tn" },
      { id: "p1", kind: "main", tabIds: ["t1", "t2"], activeTabId: "t1" },
    ],
    tabs: [...chatState.tabs, { id: "tn", paneId: "pn", panelId: "session-cockpit/notes", params: {} }],
    focusedPaneId: "pn",
    focusedTabId: "tn",
  };
  assert.equal(m.chatOnScreen(withNote, "B"), "A");
  assert.equal(m.chatOnScreen({ panes: [], tabs: [], focusedPaneId: null, focusedTabId: null }, "B"), "B");
  assert.equal(m.chatPane(chatState, "A"), "p1");
});

// ---------- editor ----------

function fakeTimers() {
  let t = 0;
  let next = 1;
  const pending = new Map();
  return {
    now: () => t,
    setTimer: (fn, ms) => (pending.set(next, { fn, at: t + ms }), next++),
    clearTimer: (id) => pending.delete(id),
    async advance(ms) {
      t += ms;
      for (const [id, job] of [...pending]) {
        if (job.at <= t) {
          pending.delete(id);
          job.fn();
        }
      }
      for (let i = 0; i < 20; i += 1) await Promise.resolve();
    },
  };
}

function apiOver(store) {
  return {
    load: (id) => store.load(id),
    save: (id, text, base) => store.save(id, text, base),
    history: async (id) => ({ versions: await store.history(id) }),
    restore: (id, v, current) => store.restore(id, v, current),
  };
}

const settle = () => new Promise((r) => setTimeout(r, 30));

test("editor: saves about 1 s after typing stops; switching chats saves first and loads the other note", async () => {
  const clock = { t: Date.parse("2026-12-03T10:00:00Z") };
  const { dir, store } = makeStore(clock);
  const timers = fakeTimers();
  const ed = m.createNoteEditor({ api: apiOver(store), ...timers });
  await ed.show(ID);
  assert.equal(ed.get().status, "saved");
  ed.type("H");
  ed.type("Hallo");
  assert.equal(m.statusLabel(ed.get().status), "saving…");
  await timers.advance(900);
  assert.equal(fs.existsSync(path.join(dir, ID + ".md")), false);
  await timers.advance(200);
  await settle();
  assert.equal(fs.readFileSync(path.join(dir, ID + ".md"), "utf8"), "Hallo");
  assert.equal(m.statusLabel(ed.get().status), "saved");
  ed.type("Hallo Welt");
  await ed.show("other-chat");
  assert.equal(fs.readFileSync(path.join(dir, ID + ".md"), "utf8"), "Hallo Welt");
  assert.equal(ed.get().text, "");
  assert.equal(ed.get().agentId, "other-chat");
});

test("editor: a note changed elsewhere reloads while idle, never over typed text; both changed -> message", async () => {
  const clock = { t: Date.parse("2026-12-03T10:00:00Z") };
  const { dir, store, hist } = makeStore(clock);
  const timers = fakeTimers();
  const ed = m.createNoteEditor({ api: apiOver(store), ...timers });
  await ed.show(ID);
  ed.type("mein Text");
  await timers.advance(1100);
  await settle();
  // Changed on disk while the user is idle: reloaded.
  fs.writeFileSync(path.join(dir, ID + ".md"), "von der Sitzung");
  await timers.advance(5000);
  await ed.poll();
  assert.equal(ed.get().text, "von der Sitzung");
  assert.equal(ed.get().message, m.RELOADED_MESSAGE);
  // Changed on disk while the user types: not reloaded; his text is saved and the other kept.
  ed.type("von der Sitzung + the user");
  fs.writeFileSync(path.join(dir, ID + ".md"), "zweites Gerät");
  await ed.poll();
  assert.equal(ed.get().text, "von der Sitzung + the user");
  await timers.advance(1100);
  await settle();
  assert.equal(fs.readFileSync(path.join(dir, ID + ".md"), "utf8"), "von der Sitzung + the user");
  assert.equal(ed.get().message, m.CONFLICT_MESSAGE);
  assert.ok(hist().some((n) => fs.readFileSync(path.join(dir, "history", ID, n), "utf8") === "zweites Gerät"));
});

test("editor: restore brings back a version; a failed save keeps the text and retries", async () => {
  const clock = { t: Date.parse("2026-12-03T10:00:00Z") };
  const { store } = makeStore(clock);
  let rev = (await store.save(ID, "Version eins", "")).revision;
  clock.t += 11 * 60_000;
  await store.save(ID, "Version zwei", rev);
  const timers = fakeTimers();
  let failSaves = 1;
  const api = apiOver(store);
  const flaky = { ...api, save: (...a) => (failSaves-- > 0 ? Promise.reject(new Error("offline")) : api.save(...a)) };
  const ed = m.createNoteEditor({ api: flaky, ...timers });
  await ed.show(ID);
  await ed.loadVersions();
  assert.equal(ed.get().versions[0].preview, "Version eins");
  assert.equal(await ed.restore(ed.get().versions[0].id), true);
  assert.equal(ed.get().text, "Version eins");
  ed.type("Version eins plus");
  await timers.advance(1100);
  await settle();
  assert.equal(ed.get().status, "error");
  assert.equal(ed.get().text, "Version eins plus");
  await timers.advance(5000);
  await settle();
  assert.equal(ed.get().status, "saved");
  assert.equal((await store.load(ID)).text, "Version eins plus");
});

// ---------- build ----------

test("build: the client part bundles with Paseo's esbuild, imports only the allowed packages", async () => {
  const result = await esbuild.build({
    entryPoints: [new URL("../index.client.tsx", import.meta.url).pathname],
    bundle: true,
    format: "esm",
    platform: "neutral",
    write: false,
    metafile: true,
    jsx: "automatic",
    external: ["@getpaseo/plugin", "@getpaseo/plugin/*", "react", "react/*", "react-native", "zod", "@tanstack/react-query"],
    logLevel: "silent",
  });
  const imports = new Set();
  for (const output of Object.values(result.metafile.outputs)) for (const imp of output.imports) imports.add(imp.path);
  const allowed = /^(@getpaseo\/plugin(\/.*)?|react|react\/jsx-runtime|react-native|zod|@tanstack\/react-query)$/;
  for (const imp of imports) assert.match(imp, allowed);
  const text = result.outputFiles[0].text;
  assert.match(text, /addWorkspacePanel/);
  // N7: no "Note" button in the header any more.
  assert.doesNotMatch(text, /addHeaderButton/);
  // No import of `useWorkspaceLayout` (missing in 0.18 apps); the layout is reached by feature detection.
  assert.doesNotMatch(text, /useWorkspaceLayout/);
  const manifest = JSON.parse(fs.readFileSync(new URL("../paseo-plugin.json", import.meta.url), "utf8"));
  assert.equal(manifest.requirements.paseo, ">=0.18.0 <1.0.0");
});
