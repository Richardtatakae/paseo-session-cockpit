// Checks L9 parking: section of parked rows, the server's un-park hook (writes only to agents
// that carry the park key), un-park on a permission request, the app-side transition rule,
// key w with its switch and the visible-row rule, drag-and-drop rules and the setting.
// Bundled first with the esbuild that ships with the Paseo CLI (nothing installed). Run:
//   node tests/park.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

import { cli, esbuild, sharedConfig, config, useTestConfig, TEST_CONFIG } from "./support.mjs";
const temps = [];
const out = fs.mkdtempSync(path.join(os.tmpdir(), "rc-park-"));
temps.push(out);
const entries = {
  contracts: "../shared/contracts.ts",
  settings: "../shared/settings.ts",
  model: "../client/model.ts",
  watch: "../client/park-watch.ts",
  keys: "../client/keys.ts",
  drag: "../client/drag.ts",
  park: "../server/park.ts",
};
const stubs = {
  name: "stubs",
  setup(build) {
    build.onResolve({ filter: /^(react|react-native)$/ }, (args) => ({ path: args.path, namespace: "stub" }));
    build.onLoad({ filter: /.*/, namespace: "stub" }, (args) => ({
      contents:
        args.path === "react"
          ? "export function useSyncExternalStore() { return null; }"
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
  format: "esm",
  platform: "node",
  outdir: out,
  outExtension: { ".js": ".mjs" },
  nodePaths: [cli],
  plugins: [sharedConfig, stubs],
  logLevel: "silent",
});
const load = (name) => import(pathToFileURL(path.join(out, name + ".mjs")).href);
const c = await load("contracts");
const s = await load("settings");
const m = await load("model");
const w = await load("watch");
const keys = await load("keys");
const drag = await load("drag");
const park = await load("park");

const KEY = c.PARK_KEY;
const GRADE = c.GRADE_KEY;

function agent(over = {}) {
  return {
    ref: { kind: "agent", key: over.key ?? "k1", hostId: "host_server_1", id: over.id ?? "a1" },
    status: "idle",
    requiresAttention: true,
    attentionReason: "finished",
    metadata: {},
    ...over,
  };
}
const parkedMeta = (extra = {}) => ({ [KEY]: { at: "2026-11-28T22:00:00.000Z" }, ...extra });

test("the park key has its own top-level name, apart from the grade", () => {
  assert.equal(KEY, "session-cockpit.parked");
  assert.notEqual(KEY, GRADE);
  assert.notEqual(KEY, c.WAITING_KEY);
});

test("section of parked rows", () => {
  // Not parked: as before.
  assert.equal(m.sectionOf(agent()), "waiting");
  assert.equal(m.sectionOf(agent({ status: "running", requiresAttention: false, attentionReason: null })), "working");
  // Parked and waiting: its own section "Parked", and the grade stays.
  const graded = agent({ metadata: parkedMeta({ [GRADE]: { grade: "A" } }) });
  assert.equal(m.sectionOf(graded), "parked");
  assert.equal(m.gradeOf(graded), "A");
  assert.equal(m.isParked(graded), true);
  assert.equal(m.parkedAt(graded), "2026-11-28T22:00:00.000Z");
  // Parked and running, starting, or idle without attention: Parked, not Working.
  assert.equal(m.sectionOf(agent({ metadata: parkedMeta(), status: "running" })), "parked");
  assert.equal(m.sectionOf(agent({ metadata: parkedMeta(), status: "initializing", requiresAttention: false, attentionReason: null })), "parked");
  assert.equal(m.sectionOf(agent({ metadata: parkedMeta(), requiresAttention: false, attentionReason: null })), "parked");
  assert.equal(m.sectionOf(agent({ metadata: parkedMeta(), status: "error", attentionReason: "error" })), "parked");
  // A parked row that asks for a permission always goes back to Waiting.
  assert.equal(m.sectionOf(agent({ metadata: parkedMeta(), attentionReason: "permission" })), "waiting");
  assert.equal(m.sectionOf(agent({ metadata: parkedMeta(), status: "running", attentionReason: "permission" })), "waiting");
  // A closed (stopped after 60 idle minutes) parked agent stays in Parked, unless it asks for a permission.
  assert.equal(m.sectionOf(agent({ metadata: parkedMeta(), status: "closed", requiresAttention: false, attentionReason: null })), "parked");
  assert.equal(m.sectionOf(agent({ metadata: parkedMeta(), status: "closed", attentionReason: "permission" })), "waiting");
  // A closed, unparked agent is in Waiting and can be parked.
  assert.equal(m.sectionOf(agent({ status: "closed", requiresAttention: false, attentionReason: null })), "waiting");
  assert.equal(m.canPark(agent({ status: "closed", requiresAttention: false, attentionReason: null })), true);
  // A parked value without a readable time is still parked.
  assert.equal(m.parkedAt(agent({ metadata: { [KEY]: true } })), "?");
  assert.equal(m.isParked(agent({ metadata: { [KEY]: null } })), false);
  // Who can be parked.
  assert.equal(m.canPark(agent()), true);
  assert.equal(m.canPark(agent({ attentionReason: "permission" })), false);
  assert.equal(m.canPark(agent({ metadata: parkedMeta() })), false);
  assert.equal(m.canPark(agent({ status: "running", requiresAttention: false, attentionReason: null })), false);
});

function fakePaseo({ fail = false } = {}) {
  const writes = [];
  return {
    writes,
    agents: {
      ref(id) {
        return {
          async setMetadata(patch) {
            if (fail) throw new Error("daemon said no");
            writes.push({ id, patch });
          },
        };
      },
    },
  };
}

const ROOT = c.rootDir();
const WAITING = c.WAITING_KEY;
const WAIT = { since: "2026-11-28T22:00:00.000Z", reason: "finished" };
// An agent as the hook sees it: inside the user's root unless said otherwise.
const hookAgent = (over = {}) => ({ id: "a", cwd: ROOT + "/clients", background: false, metadata: {}, ...over });

test("server hook: one write with both keys; un-park only for park-key agents inside the root", async () => {
  const paseo = fakePaseo();
  const logs = [];
  const log = (line) => logs.push(line);
  // Sam's / Kim's agents (outside the root), background agents, and unparked untracked
  // ones: no write at all.
  const none = { why: "turn ended", waiting: null };
  assert.equal(await park.writeHookMetadata(paseo, hookAgent({ id: "other" }), none, log), false);
  assert.equal(await park.writeHookMetadata(paseo, hookAgent({ metadata: { [GRADE]: { grade: "B" } } }), none, log), false);
  assert.equal(await park.writeHookMetadata(paseo, hookAgent({ metadata: { [KEY]: null } }), none, log), false);
  assert.equal(await park.writeHookMetadata(paseo, { id: "nometa" }, none, log), false);
  assert.equal(await park.writeHookMetadata(paseo, hookAgent({ cwd: "/srv/sam/x", metadata: parkedMeta() }), none, log), false);
  assert.equal(await park.writeHookMetadata(paseo, hookAgent({ cwd: ROOT + "-other/x", metadata: parkedMeta() }), none, log), false);
  assert.equal(await park.writeHookMetadata(paseo, hookAgent({ cwd: null, metadata: parkedMeta() }), none, log), false);
  assert.equal(await park.writeHookMetadata(paseo, hookAgent({ background: true, metadata: parkedMeta() }), none, log), false);
  assert.equal(paseo.writes.length, 0);
  // Parked and tracked: ONE call carrying the waiting stamp and the park key removed.
  assert.equal(
    await park.writeHookMetadata(
      paseo,
      hookAgent({ id: "parked", metadata: parkedMeta({ [GRADE]: { grade: "A" } }) }),
      { why: "turn ended", waiting: WAIT },
      log,
    ),
    true,
  );
  assert.deepEqual(paseo.writes, [{ id: "parked", patch: { [WAITING]: WAIT, [KEY]: null } }]);
  assert.match(logs.at(-1), /un-parked agent parked \(turn ended\)/);
  // Tracked, not parked: only the waiting stamp. No un-park log line.
  paseo.writes.length = 0;
  const before = logs.length;
  assert.equal(await park.writeHookMetadata(paseo, hookAgent({ id: "plain" }), { why: "turn ended", waiting: WAIT }, log), true);
  assert.deepEqual(paseo.writes, [{ id: "plain", patch: { [WAITING]: WAIT } }]);
  assert.equal(logs.length, before);
  // Parked but not tracked (e.g. test gate): only the park key.
  paseo.writes.length = 0;
  assert.equal(await park.writeHookMetadata(paseo, hookAgent({ id: "p2", metadata: parkedMeta() }), none, log), true);
  assert.deepEqual(paseo.writes, [{ id: "p2", patch: { [KEY]: null } }]);
});

test("permission un-park, and a failed write is logged, never thrown", async () => {
  const paseo = fakePaseo();
  const logs = [];
  const asked = { why: "permission asked", waiting: { since: WAIT.since, reason: "permission" } };
  assert.equal(await park.writeHookMetadata(paseo, hookAgent({ id: "p", metadata: parkedMeta() }), asked, (l) => logs.push(l)), true);
  assert.deepEqual(paseo.writes, [{ id: "p", patch: { [WAITING]: asked.waiting, [KEY]: null } }]);
  assert.match(logs[0], /permission asked/);
  const broken = fakePaseo({ fail: true });
  assert.equal(await park.writeHookMetadata(broken, hookAgent({ id: "p", metadata: parkedMeta() }), asked, (l) => logs.push(l)), false);
  assert.match(logs.at(-1), /metadata write failed for agent p: daemon said no/);
  const throwing = { agents: { ref() { throw new Error("sync boom"); } } };
  assert.equal(await park.writeHookMetadata(throwing, hookAgent({ metadata: parkedMeta() }), asked, () => {}), false);
});

test("server entry wires one metadata write into turn.after and permission.before", () => {
  const source = fs.readFileSync(new URL("../index.server.ts", import.meta.url), "utf8");
  for (const hook of ["agent.turn.after", "agent.permission.before"]) {
    const start = source.indexOf('server.addHook("' + hook + '"');
    assert.ok(start > 0, hook);
    const body = source.slice(start, source.indexOf("\n  });", start));
    assert.equal(body.split("writeHookMetadata(").length - 1, 1, hook);
    assert.doesNotMatch(body, /setMetadata/, hook);
  }
});

test("app-side transition rule (Mac sessions)", () => {
  const watcher = w.createParkWatcher();
  const parked = (over) => agent({ key: "mac1", metadata: parkedMeta(), ...over });
  // Just parked, idle: stays parked.
  assert.equal(watcher.observe(parked({})), null);
  assert.equal(watcher.observe(parked({})), null);
  // It runs (helper answered), then stops: un-park.
  assert.equal(watcher.observe(parked({ status: "running", requiresAttention: false, attentionReason: null })), null);
  assert.equal(watcher.observe(parked({ status: "idle" })), "unpark");
  // A failed turn counts as an answer too.
  const w2 = w.createParkWatcher();
  w2.observe(parked({ status: "running" }));
  assert.equal(w2.observe(parked({ status: "error", attentionReason: "error" })), "unpark");
  // Permission: at once, without a run.
  const w3 = w.createParkWatcher();
  assert.equal(w3.observe(parked({ attentionReason: "permission" })), "unpark");
  // Once the key is gone the session is forgotten; a fresh park starts over.
  assert.equal(watcher.observe(agent({ key: "mac1" })), null);
  assert.equal(watcher.size(), 0);
  assert.equal(watcher.observe(parked({})), null);
  // A new park time resets the seen run.
  const w4 = w.createParkWatcher();
  w4.observe(parked({ status: "running" }));
  const repark = agent({ key: "mac1", metadata: { [KEY]: { at: "2026-11-28T23:00:00.000Z" } } });
  assert.equal(w4.observe(repark), null);
  // Not parked: never an action.
  assert.equal(w.createParkWatcher().observe(agent({ status: "idle" })), null);
});

function fakeDocument() {
  const listeners = new Map();
  globalThis.document = {
    activeElement: null,
    hasFocus: () => true,
    addEventListener: (type, fn) => listeners.set(type + ":" + listeners.size, fn),
    removeEventListener: () => {},
  };
  return (type, event) => {
    for (const [name, fn] of listeners) if (name.startsWith(type + ":")) fn(event);
    return event;
  };
}
const keyEvent = (key) => ({ key, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {} });

test("key w toggles park, can be switched off, and acts only on rows on screen", () => {
  const fire = fakeDocument();
  let parkOn = true;
  const toggled = [];
  const graded = [];
  const allowed = new Set(["r1", "r2"]);
  const stop = keys.installGradeKeys(
    (ref, grade) => graded.push([ref.key, grade]),
    () => {},
    () => true,
    { enabled: () => parkOn, toggle: (ref) => (allowed.has(ref.key) ? (toggled.push(ref.key), true) : false) },
  );
  const r1 = { kind: "agent", key: "r1", hostId: "h", id: "1" };
  const r2 = { kind: "agent", key: "r2", hostId: "h", id: "2" };
  const r3 = { kind: "agent", key: "r3", hostId: "h", id: "3" };
  keys.rowHoverIn(r1);
  assert.equal(fire("keydown", keyEvent("w")).defaultPrevented, true);
  assert.deepEqual(toggled, ["r1"]);
  // Switched off: left alone for the rest of the app.
  parkOn = false;
  assert.equal(fire("keydown", keyEvent("w")).defaultPrevented, false);
  assert.deepEqual(toggled, ["r1"]);
  parkOn = true;
  // A row the toggle refuses (running, not parked): key not swallowed.
  keys.rowHoverOut(r1);
  keys.rowHoverIn(r3);
  assert.equal(fire("keydown", keyEvent("w")).defaultPrevented, false);
  keys.rowHoverOut(r3);
  // The row last clicked counts until it leaves the screen (its section folds).
  keys.rowClicked(r2);
  fire("keydown", keyEvent("w"));
  fire("keydown", keyEvent("a"));
  assert.deepEqual(toggled, ["r1", "r2"]);
  assert.deepEqual(graded, [["r2", "A"]]);
  keys.rowGone(r2);
  assert.equal(fire("keydown", keyEvent("w")).defaultPrevented, false);
  assert.equal(fire("keydown", keyEvent("b")).defaultPrevented, false);
  assert.deepEqual(toggled, ["r1", "r2"]);
  assert.deepEqual(graded, [["r2", "A"]]);
  // A hovered row that unmounts is forgotten too.
  keys.rowHoverIn(r1);
  keys.rowGone(r1);
  fire("keydown", keyEvent("w"));
  assert.deepEqual(toggled, ["r1", "r2"]);
  stop();
  delete globalThis.document;
});

test("drag and drop: rules, and nothing attached without DOM nodes", () => {
  assert.equal(drag.dropAllowed("parked", "waiting"), true);
  assert.equal(drag.dropAllowed("waiting", "parked"), true);
  assert.equal(drag.dropAllowed("waiting", "waiting"), false);
  assert.equal(drag.dropAllowed("parked", "parked"), false);
  assert.equal(drag.dropAllowed("parked", null), false);
  // The Working band takes a waiting row (not a parked one, not a row that is not draggable).
  assert.equal(drag.dropAllowed("working", "waiting"), true);
  assert.equal(drag.dropAllowed("working", "parked"), false);
  assert.equal(drag.dropAllowed("working", "working"), false);
  assert.equal(drag.dropAllowed("working", null), false);
  // A row marked "helper" goes back to Waiting or on to Parked.
  assert.equal(drag.dropAllowed("waiting", "working"), true);
  assert.equal(drag.dropAllowed("parked", "working"), true);
  // Not a DOM node (native app, or an unexpected ref): a no-op.
  assert.equal(typeof drag.attachRowDrag({}, { key: "x" }, "waiting"), "function");
  assert.equal(typeof drag.attachBandDrop(null, "working", () => {}), "function");

  function node() {
    const on = new Map();
    return {
      attrs: {},
      style: {},
      on,
      addEventListener: (t, f) => on.set(t, f),
      removeEventListener: (t) => on.delete(t),
      setAttribute(n, v) { this.attrs[n] = v; },
      removeAttribute(n) { delete this.attrs[n]; },
      contains: () => false,
    };
  }
  const ref = { kind: "agent", key: "row", hostId: "h", id: "1" };
  const row = node();
  const working = node();
  const waitingBand = node();
  const dropped = [];
  const stopRow = drag.attachRowDrag(row, ref, "waiting");
  const stopWorking = drag.attachBandDrop(working, "parked", (r, from) => dropped.push([r.key, from]));
  const stopWaiting = drag.attachBandDrop(waitingBand, "waiting", (r, from) => dropped.push(["wrong", from]));
  assert.equal(row.attrs.draggable, "true");
  const dt = { setData() {}, effectAllowed: "", dropEffect: "" };
  row.on.get("dragstart")({ dataTransfer: dt });
  // Over the wrong band: no drop allowed (no preventDefault), no light.
  const over = { dataTransfer: dt, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
  waitingBand.on.get("dragover")(over);
  assert.equal(over.defaultPrevented, false);
  const over2 = { ...over, defaultPrevented: false };
  working.on.get("dragover")(over2);
  assert.equal(over2.defaultPrevented, true);
  assert.equal(working.style.outline, "2px dashed currentColor");
  working.on.get("drop")({ preventDefault() {} });
  assert.deepEqual(dropped, [["row", "waiting"]]);
  assert.equal(working.style.outline, "");
  // After the drop nothing is being dragged any more.
  const over3 = { ...over, defaultPrevented: false };
  working.on.get("dragover")(over3);
  assert.equal(over3.defaultPrevented, false);
  // Row being renamed (from null): not draggable.
  stopRow();
  assert.equal(row.attrs.draggable, undefined);
  const idle = node();
  drag.attachRowDrag(idle, ref, null);
  assert.equal(idle.attrs.draggable, undefined);
  stopWorking();
  stopWaiting();
});

// Pointer fallback (29.11.2026): for when the host window swallows browser drag and drop.
function pointerWorld() {
  const docOn = new Map();
  const key = (type, capture) => type + (capture ? ":capture" : "");
  const doc = {
    body: { style: { cursor: "auto", userSelect: "" } },
    cleared: 0,
    getSelection() { return { removeAllRanges: () => { doc.cleared += 1; } }; },
    addEventListener: (type, f, capture) => docOn.set(key(type, capture), f),
    removeEventListener: (type, f, capture) => { if (docOn.get(key(type, capture)) === f) docOn.delete(key(type, capture)); },
    fire(type, event) { const f = docOn.get(key(type, true)); if (f) f(event); return Boolean(f); },
    has: (type) => docOn.has(key(type, true)),
  };
  function node(box) {
    const on = new Map();
    return {
      attrs: {},
      style: {},
      on,
      ownerDocument: doc,
      addEventListener: (t, f) => on.set(t, f),
      removeEventListener: (t) => on.delete(t),
      setAttribute(n, v) { this.attrs[n] = v; },
      removeAttribute(n) { delete this.attrs[n]; },
      contains: () => false,
      getBoundingClientRect: () => box,
    };
  }
  return { doc, node };
}
const pointer = (x, y, extra = {}) => ({ pointerId: 1, pointerType: "mouse", button: 0, buttons: 1, clientX: x, clientY: y, ...extra });

test("drag fallback: moving a row with the button held drops it on the section under the pointer", async () => {
  const { doc, node } = pointerWorld();
  const ref = { kind: "agent", key: "row", hostId: "h", id: "1" };
  const row = node({ left: 0, top: 0, right: 200, bottom: 20 });
  const waitingSection = node({ left: 0, top: 0, right: 200, bottom: 100 });
  const parkedSection = node({ left: 0, top: 200, right: 200, bottom: 260 });
  const dropped = [];
  const stopRow = drag.attachRowDrag(row, ref, "waiting");
  const stopWaiting = drag.attachBandDrop(waitingSection, "waiting", (r, from) => dropped.push(["wrong", from]));
  const stopParked = drag.attachBandDrop(parkedSection, "parked", (r, from) => dropped.push([r.key, from]));
  row.on.get("pointerdown")(pointer(10, 10));
  // A small wobble (a click or a double-press) does nothing.
  doc.fire("pointermove", pointer(13, 12));
  assert.equal(doc.body.style.cursor, "auto");
  // Past the threshold, still over its own section: following, nothing lit.
  doc.fire("pointermove", pointer(10, 40));
  assert.equal(doc.body.style.cursor, "grabbing");
  assert.equal(doc.body.style.userSelect, "none");
  assert.equal(doc.cleared, 1);
  assert.equal(waitingSection.style.outline || "", "");
  // Over the Parked section: lit.
  doc.fire("pointermove", pointer(50, 230));
  assert.equal(parkedSection.style.outline, "2px dashed currentColor");
  // A browser drag that starts now is refused, the fallback keeps the row.
  const late = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
  row.on.get("dragstart")(late);
  assert.equal(late.defaultPrevented, true);
  doc.fire("pointerup", pointer(50, 230, { buttons: 0 }));
  assert.deepEqual(dropped, [["row", "waiting"]]);
  assert.equal(parkedSection.style.outline, "");
  assert.equal(doc.body.style.cursor, "auto");
  assert.equal(doc.body.style.userSelect, "");
  assert.equal(doc.has("pointermove"), false);
  // The click that follows the release does not open the session.
  const click = { stopped: false, stopPropagation() { this.stopped = true; }, preventDefault() {} };
  assert.equal(doc.fire("click", click), true);
  assert.equal(click.stopped, true);
  assert.equal(doc.has("click"), false);
  // A click with no drag before it is left alone.
  row.on.get("pointerdown")(pointer(10, 10));
  doc.fire("pointerup", pointer(11, 10, { buttons: 0 }));
  assert.equal(doc.has("click"), false);
  assert.deepEqual(dropped, [["row", "waiting"]]);
  // Released over nothing: no drop, and the click is still swallowed.
  row.on.get("pointerdown")(pointer(10, 10));
  doc.fire("pointermove", pointer(10, 150));
  doc.fire("pointerup", pointer(10, 150, { buttons: 0 }));
  assert.deepEqual(dropped, [["row", "waiting"]]);
  assert.equal(doc.has("click"), true);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(doc.has("click"), false);
  // Touch and the right button do not start anything (touch keeps scrolling the list).
  row.on.get("pointerdown")(pointer(10, 10, { pointerType: "touch" }));
  assert.equal(doc.has("pointermove"), false);
  row.on.get("pointerdown")(pointer(10, 10, { button: 2 }));
  assert.equal(doc.has("pointermove"), false);
  // A move with the button no longer held ends the tracking.
  row.on.get("pointerdown")(pointer(10, 10));
  doc.fire("pointermove", pointer(10, 230, { buttons: 0 }));
  assert.equal(doc.has("pointermove"), false);
  assert.equal(parkedSection.style.outline, "");
  stopRow();
  stopWaiting();
  stopParked();
  // A removed section is no longer a target.
  const again = node({ left: 0, top: 0, right: 200, bottom: 20 });
  const stopAgain = drag.attachRowDrag(again, ref, "waiting");
  again.on.get("pointerdown")(pointer(10, 10));
  doc.fire("pointermove", pointer(50, 230));
  doc.fire("pointerup", pointer(50, 230, { buttons: 0 }));
  assert.deepEqual(dropped, [["row", "waiting"]]);
  stopAgain();
});

test("drag fallback: a browser drag that starts first keeps working", () => {
  const { doc, node } = pointerWorld();
  const ref = { kind: "agent", key: "row2", hostId: "h", id: "2" };
  const row = node({ left: 0, top: 200, right: 200, bottom: 220 });
  const waitingSection = node({ left: 0, top: 0, right: 200, bottom: 100 });
  const dropped = [];
  const stopRow = drag.attachRowDrag(row, ref, "parked");
  const stopWaiting = drag.attachBandDrop(waitingSection, "waiting", (r, from) => dropped.push([r.key, from]));
  row.on.get("pointerdown")(pointer(10, 210));
  const start = {
    stopped: false,
    defaultPrevented: false,
    stopPropagation() { this.stopped = true; },
    preventDefault() { this.defaultPrevented = true; },
    dataTransfer: { setData() {}, effectAllowed: "" },
  };
  row.on.get("dragstart")(start);
  // Kept away from handlers further up, not refused.
  assert.equal(start.stopped, true);
  assert.equal(start.defaultPrevented, false);
  // The browser cancels the pointer when its drag starts: the fallback stops, the drag goes on.
  doc.fire("pointercancel", { pointerId: 1 });
  assert.equal(doc.has("pointermove"), false);
  const over = { dataTransfer: {}, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
  waitingSection.on.get("dragover")(over);
  assert.equal(over.defaultPrevented, true);
  waitingSection.on.get("drop")({ preventDefault() {} });
  assert.deepEqual(dropped, [["row2", "parked"]]);
  assert.equal(doc.has("click"), false);
  stopRow();
  stopWaiting();
});

test("setting: key w is its own switch, default on", () => {
  assert.equal(s.defaultBehaviour().parkKey, true);
  assert.equal(s.normalizeSettings({ behaviour: { parkKey: false } }).behaviour.parkKey, false);
  assert.equal(s.normalizeSettings({ behaviour: { parkKey: "no" } }).behaviour.parkKey, true);
  const merged = s.mergeSettings(s.defaultSettings(), { behaviour: { parkKey: false } });
  assert.equal(merged.behaviour.parkKey, false);
  assert.equal(merged.behaviour.newKey, true);
  assert.equal(merged.behaviour.gradeKeys, true);
});

test.after(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
});

test("Drag into Working: where the park value says the row sits", () => {
  const at = "2026-11-29T10:00:00.000Z";
  const marked = (extra = {}) => ({ [KEY]: { at, where: "working" }, ...extra });
  assert.equal(m.parkWhere(agent()), null);
  assert.equal(m.parkWhere(agent({ metadata: parkedMeta() })), "parked");
  assert.equal(m.parkWhere(agent({ metadata: { [KEY]: { at, where: "parked" } } })), "parked");
  assert.equal(m.parkWhere(agent({ metadata: { [KEY]: true } })), "parked");
  assert.equal(m.parkWhere(agent({ metadata: { [KEY]: { at, where: "nonsense" } } })), "parked");
  assert.equal(m.parkWhere(agent({ metadata: marked() })), "working");
  assert.equal(m.parkWhere(agent({ metadata: { [KEY]: null } })), null);
  // where = working: the Working section, idle or running; where = parked or missing: Parked.
  assert.equal(m.sectionOf(agent({ metadata: marked() })), "working");
  assert.equal(m.sectionOf(agent({ metadata: marked(), status: "running" })), "working");
  assert.equal(m.sectionOf(agent({ metadata: marked(), requiresAttention: false, attentionReason: null })), "working");
  assert.equal(m.sectionOf(agent({ metadata: { [KEY]: { at, where: "parked" } } })), "parked");
  assert.equal(m.sectionOf(agent({ metadata: parkedMeta() })), "parked");
  // A permission request always brings it back to Waiting; a closed one stays put.
  assert.equal(m.sectionOf(agent({ metadata: marked(), attentionReason: "permission" })), "waiting");
  assert.equal(m.sectionOf(agent({ metadata: marked(), status: "running", attentionReason: "permission" })), "waiting");
  assert.equal(m.sectionOf(agent({ metadata: marked(), status: "closed", requiresAttention: false, attentionReason: null })), "working");
  // The grade stays, and a marked row cannot be parked a second time.
  assert.equal(m.gradeOf(agent({ metadata: marked({ [GRADE]: { grade: "B" } }) })), "B");
  assert.equal(m.canPark(agent({ metadata: marked() })), false);
  // The value written: Parked keeps the old shape, Working adds where.
  const now = new Date(at);
  assert.deepEqual(m.parkValue("parked", now), { at });
  assert.deepEqual(m.parkValue("working", now), { at, where: "working" });
});

test("Drag into Working: what a drop writes", () => {
  const now = new Date("2026-11-29T10:00:00.000Z");
  const at = now.toISOString();
  // Waiting row onto Working: marked as helper-waiting.
  assert.deepEqual(drag.dropValue("working", "waiting", now), { at, where: "working" });
  // Marked row onto Waiting: the key is removed (null).
  assert.equal(drag.dropValue("waiting", "working", now), null);
  // Marked row onto Parked: parked (no where).
  assert.deepEqual(drag.dropValue("parked", "working", now), { at });
  // Existing routes.
  assert.deepEqual(drag.dropValue("parked", "waiting", now), { at });
  assert.equal(drag.dropValue("waiting", "parked", now), null);
  // Not allowed: undefined (nothing is written).
  assert.equal(drag.dropValue("working", "parked", now), undefined);
  assert.equal(drag.dropValue("working", "working", now), undefined);
  assert.equal(drag.dropValue("waiting", "waiting", now), undefined);
  assert.equal(drag.dropValue("working", null, now), undefined);
});

test("Drag into Working: a marked row un-parks like a parked one (app side and server side)", () => {
  const at = "2026-11-29T10:00:00.000Z";
  const meta = { [KEY]: { at, where: "working" } };
  const watcher = w.createParkWatcher();
  const row = (over = {}) => agent({ metadata: meta, requiresAttention: false, attentionReason: null, ...over });
  // Idle marked row: stays. Runs, then stops: back to Waiting (key removed).
  assert.equal(watcher.observe(row()), null);
  assert.equal(watcher.observe(row({ status: "running" })), null);
  assert.equal(watcher.observe(row()), "unpark");
  // A permission request: at once.
  assert.equal(createWatcher().observe(row({ requiresAttention: true, attentionReason: "permission" })), "unpark");
  // Server side: the same hook rules apply to a marked agent.
  assert.equal(park.hasParkKey(meta), true);
  assert.equal(park.canUnpark({ id: "a1", cwd: "/srv/alex/work/x", metadata: meta }), true);
  assert.equal(park.canUnpark({ id: "a1", cwd: "/srv/sam/x", metadata: meta }), false);
});
function createWatcher() {
  return w.createParkWatcher();
}
