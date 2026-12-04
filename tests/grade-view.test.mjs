// Checks G1–G3: the "List layout" setting (By status / By grade) and the "Status bars" setting
// (Full width / Pills), their defaults and switching; the "By grade" grouping (A, B, C, No grade;
// empty labels and grades left out; folding remembered; parked under its grade; the focus and
// category chip applied first); pill against full-width bands; and drops per grade. Bundled first
// with the esbuild that ships with the Paseo CLI (nothing installed). The query is the real one
// from the Paseo plugin package. Run:
//   node tests/grade-view.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

import { cli, esbuild, sharedConfig, config, useTestConfig, TEST_CONFIG } from "./support.mjs";
const out = fs.mkdtempSync(path.join(os.tmpdir(), "rc-gradeview-"));
test.after(() => fs.rmSync(out, { recursive: true, force: true }));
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
const entries = {
  groups: "../client/grade-groups.ts",
  model: "../client/model.ts",
  chips: "../client/category-chips.ts",
  settings: "../shared/settings.ts",
  cache: "../client/settings-store.ts",
  look: "../client/look.ts",
  fold: "../client/fold-store.ts",
  drag: "../client/drag.ts",
};
await esbuild.build({
  entryPoints: Object.fromEntries(Object.entries(entries).map(([name, rel]) => [name, new URL(rel, import.meta.url).pathname])),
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
const g = await load("groups");
const m = await load("model");
const chips = await load("chips");
const s = await load("settings");
const c = await load("cache");
const l = await load("look");
const fold = await load("fold");
const drag = await load("drag");
const { createCollectionQuery } = await import(pathToFileURL(cli + "/@getpaseo/plugin/dist/client/query.js").href);
const read = (rel) => fs.readFileSync(new URL(rel, import.meta.url), "utf8");

// ---------- G1 / G3: the two settings ----------

test("settings: List layout defaults to By status, Status bars to Full width; bad values fall back", () => {
  const d = s.defaultSettings();
  assert.equal(d.behaviour.listLayout, "status");
  assert.equal(d.look.bandWidth, "full");
  assert.deepEqual(s.LIST_LAYOUTS, ["status", "grade", "oneGrade"]);
  assert.deepEqual(s.BAND_WIDTHS, ["full", "text"]);
  // A file from before these settings gets the defaults; a bad value only resets itself.
  const old = s.normalizeSettings({ look: { bandShape: "pill" }, behaviour: { waitingOrder: "newest" } });
  assert.equal(old.behaviour.listLayout, "status");
  assert.equal(old.look.bandWidth, "full");
  assert.equal(old.look.bandShape, "pill");
  const bad = s.normalizeSettings({ look: { bandWidth: "half", bandShape: "square" }, behaviour: { listLayout: "x", showWorking: false } });
  assert.equal(bad.look.bandWidth, "full");
  assert.equal(bad.look.bandShape, "square");
  assert.equal(bad.behaviour.listLayout, "status");
  assert.equal(bad.behaviour.showWorking, false);
  // The reset buttons bring the defaults back.
  assert.equal(s.resetBehaviour({ ...d.behaviour, listLayout: "grade" }).listLayout, "status");
  assert.equal(s.defaultLook().bandWidth, "full");
});

test("settings: switching each one is independent and kept by the server merge", () => {
  let now = s.defaultSettings();
  now = s.mergeSettings(now, { behaviour: { ...now.behaviour, listLayout: "grade" } });
  assert.equal(now.behaviour.listLayout, "grade");
  assert.equal(now.look.bandWidth, "full");
  now = s.mergeSettings(now, { look: { ...now.look, bandWidth: "text" } });
  assert.deepEqual([now.behaviour.listLayout, now.look.bandWidth], ["grade", "text"]);
  now = s.mergeSettings(now, { behaviour: { ...now.behaviour, listLayout: "status" } });
  assert.deepEqual([now.behaviour.listLayout, now.look.bandWidth], ["status", "text"]);
});

test("settings: a switch shows at once in the app's copy (live), before the server answers", async () => {
  const stored = new Map();
  const storage = { getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => stored.set(k, v) };
  const cache = c.createSettingsCache(storage);
  cache.set(s.defaultSettings());
  let heard = 0;
  cache.subscribe(() => (heard += 1));
  let answer;
  const put = (patch) => new Promise((resolve) => (answer = () => resolve({ ok: true, settings: s.mergeSettings(s.defaultSettings(), patch) })));
  const behaviour = { ...cache.snapshot().behaviour, listLayout: "grade" };
  const saving = cache.saveBehaviour(put, behaviour);
  assert.equal(cache.snapshot().behaviour.listLayout, "grade");
  assert.ok(heard >= 1);
  answer();
  assert.deepEqual(await saving, { ok: true });
  assert.equal(cache.snapshot().behaviour.listLayout, "grade");
  // Remembered across a restart of the app (web storage copy).
  assert.equal(c.createSettingsCache(storage).snapshot().behaviour.listLayout, "grade");
  // Pills too.
  await cache.saveLook(async (patch) => ({ ok: true, settings: s.mergeSettings(cache.snapshot(), patch) }), {
    ...cache.snapshot().look,
    bandWidth: "text",
  });
  assert.equal(c.createSettingsCache(storage).snapshot().look.bandWidth, "text");
});

test("settings page: both choices are there with the user's words", () => {
  const behaviour = read("../client/behaviour-settings.tsx");
  assert.match(behaviour, /List layout/);
  assert.match(behaviour, /\["status", "By status"\]/);
  assert.match(behaviour, /\["grade", "By grade"\]/);
  assert.match(behaviour, /set\(\{ listLayout: value \}\)/);
  const page = read("../client/settings-page.tsx");
  assert.match(page, /Status bars/);
  assert.match(page, /\["full", "Full width"\]/);
  assert.match(page, /\["text", "Pills"\]/);
  assert.match(page, /bandWidth: value/);
  // H3: no preview of the list on the page any more.
  assert.doesNotMatch(page, /Preview/);
});

// ---------- G3: pill against full width ----------

test("status bars: full width stretches, pills end after their text, in every shape", () => {
  const look = s.defaultLook();
  const light = ["#ffffff", "#111111"];
  for (const shape of s.SHAPES) {
    for (const section of ["waiting", "working", "parked"]) {
      const full = l.bandStyle({ ...look, bandShape: shape }, section, ...light);
      const pill = l.bandStyle({ ...look, bandShape: shape, bandWidth: "text" }, section, ...light);
      assert.equal(full.band.alignSelf, "stretch", shape);
      assert.equal(pill.band.alignSelf, "flex-start", shape);
      // Only the width changes: colour, corners, padding and text stay the same.
      assert.deepEqual({ ...pill.band, alignSelf: "stretch" }, full.band);
      assert.deepEqual(pill.text, full.text);
    }
  }
  // The waiting warning stays red as a pill.
  assert.equal(l.bandStyle({ ...look, bandWidth: "text" }, "waiting", ...light, true).band.backgroundColor, l.WARNING_RED);
  // Both layouts draw their status labels with the same SectionBand (so the setting reaches both).
  const view = read("../client/grade-view.tsx");
  assert.match(view, /<SectionBand/);
});

// ---------- G2: the grouping ----------

const ROOT = "/srv/alex/work";
let n = 0;
function agent(over = {}) {
  n += 1;
  const id = over.id ?? "a" + n;
  return {
    ref: { kind: "agent", key: "host:" + id, hostId: "host", id },
    hostId: "host",
    id,
    background: false,
    cwd: ROOT,
    status: "idle",
    requiresAttention: false,
    attentionReason: null,
    metadata: {},
    lastActivityAt: "2026-11-28T10:00:00.000Z",
    createdAt: "2026-11-28T09:00:00.000Z",
    title: id,
    ...over,
  };
}
const grade = (value) => (value ? { "session-cockpit": { grade: value } } : {});
const since = (hour) => ({ "session-cockpit.waiting": { since: `2026-11-28T${hour}:00:00Z`, reason: "finished" } });
const parkedMeta = { "session-cockpit.parked": { at: "2026-11-28T09:00:00Z" } };

// What cockpit.tsx asks Paseo for (one query per section, grouped by grade), then the blocks.
function blocks(snapshots, { show = () => true, kept = {}, working = true, folded, openIn } = {}) {
  const query = (section) =>
    createCollectionQuery()(snapshots, {
      where: (a) => m.sectionOf(a) === section && show(a),
      orderBy: section === "waiting" ? m.waitingComparator("grade") : m.compareWorking,
      groupBy: (a) => g.groupOf(m.gradeOf(a)),
    });
  const sections = [
    { section: "waiting", live: query("waiting"), kept: kept.waiting ?? [] },
    ...(working ? [{ section: "working", live: query("working"), kept: kept.working ?? [] }] : []),
    { section: "parked", live: query("parked"), kept: kept.parked ?? [] },
  ];
  return g.gradeBlocks(sections, (ref) => ref.id, (row) => row.id, (row) => m.gradeOf(row), { folded, openIn });
}
const shape = (list) =>
  list.map((b) => `${b.grade}(${b.count})` + (b.folded ? "*" : "") + ": " + b.parts.map((p) => p.section + "[" + p.rows.map((r) => r.key).join(",") + "]").join(" "));

const sample = () => [
  agent({ id: "none-wait", metadata: since("05") }),
  agent({ id: "b-wait", metadata: { ...grade("B"), ...since("06") } }),
  agent({ id: "a-wait2", metadata: { ...grade("A"), ...since("09") } }),
  agent({ id: "a-wait1", metadata: { ...grade("A"), ...since("04") } }),
  agent({ id: "a-run", status: "running", metadata: grade("A") }),
  agent({ id: "c-park", metadata: { ...grade("C"), ...parkedMeta } }),
  agent({ id: "a-park", metadata: { ...grade("A"), ...parkedMeta } }),
  agent({ id: "none-run", status: "running" }),
];

test("by grade: A, B, C, No grade top to bottom; under each Waiting, Working, Parked; empty labels and grades left out", () => {
  assert.deepEqual(g.GRADE_LABELS, { A: "A", B: "B", C: "C", none: "No grade" });
  assert.deepEqual(shape(blocks(sample())), [
    "A(4): waiting[a-wait1,a-wait2] working[a-run] parked[a-park]",
    "B(1): waiting[b-wait]",
    "C(1): parked[c-park]",
    "none(2): waiting[none-wait] working[none-run]",
  ]);
  // the user's check: a B session that waits shows under B → Waiting for you.
  const b = blocks(sample()).find((block) => block.grade === "B");
  assert.equal(b.parts[0].section, "waiting");
  assert.equal(b.parts[0].rows[0].item.id, "b-wait");
  // No grade at all: nothing.
  assert.deepEqual(blocks([]), []);
  // Rows only: no thin lines in this layout.
  for (const block of blocks(sample())) for (const part of block.parts) assert.ok(part.rows.every((r) => r.kind !== "line"));
});

test("by grade: unassigned last, also when it is the only one; an unknown group key counts as No grade", () => {
  assert.deepEqual(
    blocks([agent({ id: "x", metadata: since("05") }), agent({ id: "y", metadata: { ...grade("C"), ...since("05") } })]).map((b) => b.grade),
    ["C", "none"],
  );
  const odd = g.gradeBlocks([{ section: "waiting", live: [{ key: "Z", items: [{ id: "z" }] }, { key: "A", items: [{ id: "a" }] }], kept: [] }], (r) => r.id, (r) => r.id, () => null);
  assert.deepEqual(odd.map((b) => b.grade), ["A", "none"]);
});

test("by grade: a parked session sits under its own grade's Parked; a parked one asking for permission is back in Waiting", () => {
  const list = [
    agent({ id: "b-park", metadata: { ...grade("B"), ...parkedMeta } }),
    agent({ id: "b-asks", requiresAttention: true, attentionReason: "permission", metadata: { ...grade("B"), ...parkedMeta } }),
  ];
  assert.deepEqual(shape(blocks(list)), ["B(2): waiting[b-asks] parked[b-park]"]);
  // Parked "as working" (by hand) sits under Working of its grade.
  const working = agent({ id: "c-held", metadata: { ...grade("C"), "session-cockpit.parked": { at: "2026-11-28T09:00:00Z", where: "working" } } });
  assert.deepEqual(shape(blocks([working])), ["C(1): working[c-held]"]);
  // With "Show Working" off, no Working label (the caller leaves the section out).
  assert.deepEqual(shape(blocks(sample(), { working: false })), [
    "A(3): waiting[a-wait1,a-wait2] parked[a-park]",
    "B(1): waiting[b-wait]",
    "C(1): parked[c-park]",
    "none(1): waiting[none-wait]",
  ]);
});

test("by grade: the focus switch and the category chip filter first; a grade they empty disappears", () => {
  const list = sample().map((a) => ({ ...a, category: a.id.startsWith("a-") || a.id === "none-run" ? "x" : "y" }));
  const shown = (focus, chip) => (a) => chips.filterShows(focus, chip, m.gradeOf(a), a.category);
  assert.deepEqual(shape(blocks(list, { show: shown("all", "x") })), [
    "A(4): waiting[a-wait1,a-wait2] working[a-run] parked[a-park]",
    "none(1): working[none-run]",
  ]);
  assert.deepEqual(shape(blocks(list, { show: shown("hideC", "y") })), ["B(1): waiting[b-wait]", "none(1): waiting[none-wait]"]);
});

test("by grade: kept rows of a computer that is not connected join their grade and status, after the live rows", () => {
  const kept = {
    waiting: [{ id: "mac-a", metadata: grade("A") }],
    parked: [{ id: "mac-none", metadata: {} }],
  };
  const list = blocks(sample(), { kept });
  const a = list.find((b) => b.grade === "A");
  assert.deepEqual(a.parts[0].rows.map((r) => [r.kind, r.key]), [["live", "a-wait1"], ["live", "a-wait2"], ["kept", "kept:mac-a"]]);
  assert.equal(a.count, 5);
  const none = list.find((b) => b.grade === "none");
  assert.deepEqual(none.parts.map((p) => p.section), ["waiting", "working", "parked"]);
  assert.equal(none.parts[2].rows[0].key, "kept:mac-none");
});

test("by grade: folding is per grade, keeps the count, hides the rows from the walk order", () => {
  const list = blocks(sample(), { folded: { B: true, none: true } });
  assert.deepEqual(list.map((b) => [b.grade, b.folded, b.count]), [["A", false, 4], ["B", true, 1], ["C", false, 1], ["none", true, 2]]);
  assert.deepEqual(g.gradeVisibleKeys(list), ["a-wait1", "a-wait2", "a-run", "a-park", "c-park"]);
});

test("by grade: the fold state is remembered per grade, apart from the section folds", () => {
  const stored = new Map();
  const io = { getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => stored.set(k, v) };
  const store = fold.createGradeFoldStore(io);
  assert.deepEqual(store.snapshot(), { A: false, B: false, C: false, none: false });
  let heard = 0;
  store.subscribe(() => (heard += 1));
  store.toggle("B");
  store.toggle("none");
  assert.equal(heard, 2);
  assert.deepEqual(fold.createGradeFoldStore(io).snapshot(), { A: false, B: true, C: false, none: true });
  store.toggle("B");
  assert.deepEqual(fold.createGradeFoldStore(io).snapshot(), { A: false, B: false, C: false, none: true });
  // The section folds of the "By status" layout are untouched, and the other way round.
  assert.deepEqual(fold.createFoldStore(io).snapshot(), { waiting: false, working: false, parked: false });
  fold.createFoldStore(io).toggle("parked");
  assert.deepEqual(fold.createGradeFoldStore(io).snapshot(), { A: false, B: false, C: false, none: true });
  // Broken storage: start unfolded.
  assert.deepEqual(fold.createGradeFoldStore({ getItem: () => "{oops", setItem() {} }).snapshot(), { A: false, B: false, C: false, none: false });
});

test("by grade: while a row is dragged, its own grade shows every status label (also empty ones)", () => {
  assert.deepEqual(shape(blocks(sample(), { openIn: "B" })), [
    "A(4): waiting[a-wait1,a-wait2] working[a-run] parked[a-park]",
    "B(1): waiting[b-wait] working[] parked[]",
    "C(1): parked[c-park]",
    "none(2): waiting[none-wait] working[none-run]",
  ]);
  // A grade with no row stays away even then.
  assert.deepEqual(blocks([agent({ id: "q", metadata: since("05") })], { openIn: "A" }).map((b) => b.grade), ["none"]);
  // Without Working, no empty Working label either.
  assert.deepEqual(shape(blocks(sample(), { openIn: "C", working: false })).slice(2, 3), ["C(1): waiting[] parked[c-park]"]);
});

// ---------- G2: drops per grade ----------

function node() {
  const on = new Map();
  return {
    attrs: {},
    style: {},
    on,
    addEventListener: (t, f) => on.set(t, f),
    removeEventListener: (t) => on.delete(t),
    setAttribute(name, value) { this.attrs[name] = value; },
    removeAttribute(name) { delete this.attrs[name]; },
    contains: () => false,
  };
}

test("drop per grade: a row is taken only by the status labels of its own grade; the drop changes the status only", () => {
  assert.equal(g.gradeDropAllowed("A", "A"), true);
  assert.equal(g.gradeDropAllowed("B", "A"), false);
  assert.equal(g.gradeDropAllowed("none", null), true);
  assert.equal(g.gradeDropAllowed("none", "C"), false);
  assert.equal(g.gradeDropAllowed("C", null), false);

  const grades = new Map([["row-b", "B"]]);
  const accepts = (target) => (reference) => g.gradeDropAllowed(target, grades.get(reference.key) ?? null);
  const ref = { kind: "agent", key: "row-b", hostId: "h", id: "1" };
  const row = node();
  const parkedB = node();
  const parkedA = node();
  const waitingB = node();
  const dropped = [];
  const stopRow = drag.attachRowDrag(row, ref, "waiting");
  const stops = [
    drag.attachBandDrop(parkedB, "parked", (r, from) => dropped.push(["B parked", r.key, from]), accepts("B")),
    drag.attachBandDrop(parkedA, "parked", (r, from) => dropped.push(["A parked", r.key, from]), accepts("A")),
    drag.attachBandDrop(waitingB, "waiting", (r, from) => dropped.push(["B waiting", r.key, from]), accepts("B")),
  ];
  const dt = { setData() {}, effectAllowed: "", dropEffect: "" };
  row.on.get("dragstart")({ dataTransfer: dt });
  const over = () => ({ dataTransfer: dt, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } });
  // Parked under A: another grade, so it does not take the row and does not light up.
  const overA = over();
  parkedA.on.get("dragover")(overA);
  assert.equal(overA.defaultPrevented, false);
  assert.equal(parkedA.style.outline || "", "");
  parkedA.on.get("drop")({ preventDefault() {} });
  // Waiting under B: its own grade but its own status, so no.
  const overW = over();
  waitingB.on.get("dragover")(overW);
  assert.equal(overW.defaultPrevented, false);
  // Parked under B: yes.
  const overB = over();
  parkedB.on.get("dragover")(overB);
  assert.equal(overB.defaultPrevented, true);
  assert.equal(parkedB.style.outline, "2px dashed currentColor");
  parkedB.on.get("drop")({ preventDefault() {} });
  assert.deepEqual(dropped, [["B parked", "row-b", "waiting"]]);
  // What the drop writes is today's band rule (park), nothing about the grade.
  assert.deepEqual(drag.dropValue("parked", "waiting", new Date("2026-12-03T10:00:00Z")), { at: "2026-12-03T10:00:00.000Z" });
  stopRow();
  for (const stop of stops) stop();
  // Without a row rule a band takes rows of every grade, as in the "By status" layout.
  const plain = node();
  const anyRow = node();
  const got = [];
  const stopAny = drag.attachRowDrag(anyRow, { kind: "agent", key: "other", hostId: "h", id: "2" }, "waiting");
  const stopPlain = drag.attachBandDrop(plain, "parked", (r) => got.push(r.key));
  anyRow.on.get("dragstart")({ dataTransfer: dt });
  plain.on.get("drop")({ preventDefault() {} });
  assert.deepEqual(got, ["other"]);
  stopAny();
  stopPlain();
});

test("cockpit wiring: By grade draws GradeList with the same rows, drop handler and fold store", () => {
  const src = read("../client/cockpit.tsx");
  assert.match(src, /listLayout\) === "grade"/);
  const at = src.indexOf("<GradeList");
  const end = src.indexOf("/>", src.indexOf("emptyStyle=", at));
  const body = src.slice(at, end);
  for (const part of ["entryView(entry", "onDrop={onBandDrop}", "acceptsRow={acceptsGradeRow}", "onToggleGrade={gradeFoldStore.toggle}", "foldable={foldable}", "warningActive(waitingCount"])
    assert.ok(body.includes(part), "GradeList gets " + part);
  // The "By status" layout is still there, unchanged.
  for (const section of ["waiting", "working", "parked"]) assert.ok(src.includes(`<DropBand section="${section}"`));
  const view = read("../client/grade-view.tsx");
  // Each status label (with its rows) is a drop target narrowed to its grade.
  assert.match(view, /attachBandDrop\(\s*node\.current,\s*section,[\s\S]*acceptsRow\(grade, reference\)/);
  // Grade headings fold; status labels inside a grade do not.
  assert.match(view, /onToggle=\{foldable \? \(\) => onToggleGrade\(block\.grade\) : undefined\}/);
  const band = view.slice(view.indexOf("<SectionBand"), view.indexOf("/>", view.indexOf("<SectionBand")));
  assert.ok(!band.includes("onToggle"));
});
