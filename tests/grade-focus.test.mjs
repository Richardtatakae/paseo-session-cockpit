// Checks H1 and H2: the quieter "By grade" styles (tinted grade headings, quiet status labels) and
// the "One grade at a time" layout (which grade is active, switching down and back up, nothing
// waiting, No grade last, the category chip, the overview of the other grades) plus the third
// value of the "List layout" setting. Bundled first with the esbuild that ships with the Paseo CLI
// (nothing installed). The query is the real one from the Paseo plugin package. Run:
//   node --test tests/grade-focus.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

import { cli, esbuild, sharedConfig, config, useTestConfig, TEST_CONFIG } from "./support.mjs";
const out = fs.mkdtempSync(path.join(os.tmpdir(), "rc-gradefocus-"));
test.after(() => fs.rmSync(out, { recursive: true, force: true }));
const entries = {
  groups: "../client/grade-groups.ts",
  model: "../client/model.ts",
  chips: "../client/category-chips.ts",
  settings: "../shared/settings.ts",
  look: "../client/look.ts",
  band: "../client/band.ts",
  fold: "../client/fold-store.ts",
};
// The fold store reads React's store hook; a stub is enough here.
const stubs = {
  name: "stubs",
  setup(build) {
    build.onResolve({ filter: /^react$/ }, (args) => ({ path: args.path, namespace: "stub" }));
    build.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
      contents: "export function useSyncExternalStore() { return null; }",
      loader: "js",
    }));
  },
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
const l = await load("look");
const band = await load("band");
const fold = await load("fold");
const { createCollectionQuery } = await import(pathToFileURL(cli + "/@getpaseo/plugin/dist/client/query.js").href);
const read = (rel) => fs.readFileSync(new URL(rel, import.meta.url), "utf8");

// ---------- the setting ----------

test("setting: List layout has a third value One grade at a time; the default stays By status", () => {
  assert.deepEqual(s.LIST_LAYOUTS, ["status", "grade", "oneGrade"]);
  assert.equal(s.defaultSettings().behaviour.listLayout, "status");
  assert.equal(s.normalizeSettings({ behaviour: { listLayout: "oneGrade" } }).behaviour.listLayout, "oneGrade");
  assert.equal(s.normalizeSettings({ behaviour: { listLayout: "onegrade" } }).behaviour.listLayout, "status");
  assert.equal(s.resetBehaviour({ ...s.defaultSettings().behaviour, listLayout: "oneGrade" }).listLayout, "status");
  const now = s.mergeSettings(s.defaultSettings(), { behaviour: { ...s.defaultSettings().behaviour, listLayout: "oneGrade" } });
  assert.equal(now.behaviour.listLayout, "oneGrade");
  // On the settings page: the option added to the existing choice, in the user's words.
  const page = read("../client/behaviour-settings.tsx");
  assert.match(page, /\["status", "By status"\],\s*\["grade", "By grade"\],\s*\["oneGrade", "One grade at a time"\],/);
});

// ---------- the active grade ----------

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
const waits = (id, value, hour = "05") => agent({ id, metadata: { ...grade(value), ...since(hour) } });
const runs = (id, value) => agent({ id, status: "running", metadata: grade(value) });
const parks = (id, value) => agent({ id, metadata: { ...grade(value), ...parkedMeta } });

// What cockpit.tsx does for "One grade at a time": one query per section, grouped by grade, the
// blocks without folds, then gradeFocus.
function focus(snapshots, { show = () => true, kept = {}, working = true, folded = {} } = {}) {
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
  return g.gradeFocus(g.gradeBlocks(sections, (ref) => ref.id, (row) => row.id, (row) => m.gradeOf(row), { folded }));
}
const activeShape = (f) =>
  f.active ? `${f.active.grade}: ` + f.active.parts.map((p) => p.section + "[" + p.rows.map((r) => r.key).join(",") + "]").join(" ") : null;
const overviewShape = (f) => f.overview.map((o) => o.grade + ": " + o.items.map((i) => i.entry.key + "=" + i.status).join(" "));

test("active grade: the highest grade with a waiting session; inside it Waiting, then Working, then Parked", () => {
  const f = focus([waits("b1", "B"), waits("a1", "A"), runs("a2", "A"), parks("a3", "A"), waits("c1", "C")]);
  assert.equal(activeShape(f), "A: waiting[a1] working[a2] parked[a3]");
  assert.equal(f.nothingWaiting, false);
});

test("active grade: switches down when no A session waits any more (all working or parked)", () => {
  const before = [waits("a1", "A"), waits("b1", "B"), runs("b2", "B")];
  assert.equal(focus(before).active.grade, "A");
  // a1 now works: B is next, with its own Working.
  const working = [runs("a1", "A"), waits("b1", "B"), runs("b2", "B")];
  assert.equal(activeShape(focus(working)), "B: waiting[b1] working[b2]");
  // a1 parked instead: the same.
  const parked = [parks("a1", "A"), waits("b1", "B")];
  assert.equal(focus(parked).active.grade, "B");
  // Nothing in A or B waits: C.
  assert.equal(focus([runs("a1", "A"), parks("b1", "B"), waits("c1", "C")]).active.grade, "C");
});

test("active grade: switches back up at once when a higher-grade session waits again", () => {
  const list = [runs("a1", "A"), waits("c1", "C"), waits("b1", "B")];
  assert.equal(focus(list).active.grade, "B");
  // a1 finishes its turn: the very next list is A, nothing in between.
  const next = [waits("a1", "A"), waits("c1", "C"), waits("b1", "B")];
  assert.equal(focus(next).active.grade, "A");
  // A parked session that asks for permission counts as waiting again.
  const asks = agent({ id: "a9", requiresAttention: true, attentionReason: "permission", metadata: { ...grade("A"), ...parkedMeta } });
  assert.equal(focus([asks, waits("b1", "B")]).active.grade, "A");
});

test("nothing waiting anywhere: the flag is set and the A grade (or the highest one with sessions) is shown", () => {
  const f = focus([runs("a1", "A"), parks("a2", "A"), runs("b1", "B")]);
  assert.equal(f.nothingWaiting, true);
  assert.equal(activeShape(f), "A: working[a1] parked[a2]");
  assert.deepEqual(overviewShape(f), ["B: b1=working"]);
  // No A session at all: the highest grade that has one.
  assert.equal(focus([parks("c1", "C"), runs("b1", "B")]).active.grade, "B");
  assert.equal(focus([runs("x", null)]).active.grade, "none");
  // Empty list: nothing active, nothing in the overview.
  const empty = focus([]);
  assert.equal(empty.active, null);
  assert.deepEqual(empty.overview, []);
});

test("No grade comes last: it is active only when no graded session waits", () => {
  assert.equal(focus([waits("x", null), parks("c1", "C")]).active.grade, "none");
  assert.equal(focus([waits("x", null, "01"), waits("c1", "C", "09")]).active.grade, "C");
  assert.deepEqual(g.activeGrade([]), null);
});

test("the category chip (and the focus switch) filter first: a hidden grade neither shows nor counts", () => {
  const list = [waits("a1", "A"), waits("b1", "B"), runs("b2", "B"), parks("c1", "C")].map((a) => ({
    ...a,
    category: a.id.startsWith("a") ? "x" : "y",
  }));
  const shown = (mode, chip) => (a) => chips.filterShows(mode, chip, m.gradeOf(a), a.category);
  const y = focus(list, { show: shown("all", "y") });
  assert.equal(activeShape(y), "B: waiting[b1] working[b2]");
  assert.deepEqual(overviewShape(y), ["C: c1=parked"]);
  const x = focus(list, { show: shown("all", "x") });
  assert.equal(activeShape(x), "A: waiting[a1]");
  assert.deepEqual(x.overview, []);
});

// ---------- the overview ----------

test("overview: every other grade, A → B → C → No grade, one item per session, waiting first", () => {
  const list = [
    runs("none-run", null),
    waits("none-wait", null),
    parks("c-park", "C"),
    waits("c-wait", "C"),
    runs("a-run", "A"),
    waits("b-wait", "B"),
    parks("b-park", "B"),
    runs("b-run", "B"),
  ];
  const f = focus(list);
  assert.equal(activeShape(f), "B: waiting[b-wait] working[b-run] parked[b-park]");
  assert.deepEqual(overviewShape(f), [
    "A: a-run=working",
    "C: c-wait=waiting c-park=parked",
    "none: none-wait=waiting none-run=working",
  ]);
  // Only rows, no thin lines.
  for (const group of f.overview) assert.ok(group.items.every((item) => item.entry.kind !== "line"));
  // Kept rows of a computer that is not connected join their grade, after the live ones.
  const withKept = focus(list, { kept: { parked: [{ id: "mac-c", metadata: grade("C") }] } });
  assert.deepEqual(overviewShape(withKept)[1], "C: c-wait=waiting c-park=parked kept:mac-c=parked");
  assert.equal(withKept.overview[1].items[2].entry.kind, "kept");
  // With "Show Working" off, no working sessions anywhere.
  assert.deepEqual(overviewShape(focus(list, { working: false })), ["C: c-wait=waiting c-park=parked", "none: none-wait=waiting"]);
});

test("the active grade is never folded, whatever the By grade fold state says", () => {
  const f = focus([waits("a1", "A"), waits("b1", "B")], { folded: { A: true, B: true } });
  assert.equal(f.active.folded, false);
  // The cockpit passes no folds in this layout.
  assert.match(read("../client/cockpit.tsx"), /folded: oneGrade \? \{\} : gradeFolded/);
});

// ---------- H1: the styles ----------

const LIGHT = { surface0: "#ffffff", foreground: "#111111", foregroundMuted: "#6b7280", accent: "#2563eb", accentForeground: "#ffffff", border: "#e5e7eb" };
const DARK = { surface0: "#18181b", foreground: "#f4f4f5", foregroundMuted: "#a1a1aa", accent: "#60a5fa", accentForeground: "#0b1220", border: "#3f3f46" };

test("grade headings: lightly tinted per grade, different for A, B, C, readable in light and dark", () => {
  const look = s.defaultLook();
  for (const colors of [LIGHT, DARK]) {
    const tints = ["A", "B", "C", "none"].map((grade) => l.gradeHeadingStyle(look, grade, colors, false).box.backgroundColor);
    assert.equal(new Set(tints).size, 4, "four different tints");
    for (const tint of tints) {
      assert.match(tint, /^#[0-9a-f]{6}$/);
      assert.ok(band.contrast(colors.foreground, tint) >= 7, "heading text reads on " + tint);
      assert.ok(band.contrast(colors.foregroundMuted, tint) >= 3, "count reads on " + tint);
      // Light: a tint, not a fill (close to the background).
      assert.ok(band.contrast(tint, colors.surface0) < 1.5, "calm tint " + tint);
    }
    // The badge keeps the grade box colour; No grade has none.
    assert.deepEqual(l.gradeHeadingStyle(look, "A", colors, false).badge, l.gradeColors(look, "A", colors.accent, colors.accentForeground));
    assert.equal(l.gradeHeadingStyle(look, "none", colors, false).badge, null);
  }
  // The tint follows an own grade colour and the theme colour.
  const own = { ...look, gradeColor: { ...look.gradeColor, A: "#16a34a" } };
  assert.equal(l.gradeHeadingStyle(own, "A", LIGHT, true).box.backgroundColor, band.mixColors("#16a34a", "#ffffff", l.HEADING_TINT.light));
  const themed = { ...look, gradeColor: { ...look.gradeColor, B: "theme" } };
  assert.equal(l.gradeHeadingStyle(themed, "B", DARK, true).box.backgroundColor, band.mixColors(DARK.accent, DARK.surface0, l.HEADING_TINT.dark));
  // A theme colour that cannot be read: no tint, the badge still shows.
  const odd = l.gradeHeadingStyle(themed, "B", { ...LIGHT, accent: "var(--accent)" }, true);
  assert.equal(odd.box.backgroundColor, undefined);
  assert.equal(odd.badge.background, "var(--accent)");
});

test("status labels inside a grade are quiet: no fill, small muted text, a coloured dot; smaller than the heading", () => {
  for (const size of s.SIZES ?? ["small", "medium", "large"]) {
    const look = { ...s.defaultLook(), bandText: size };
    for (const colors of [LIGHT, DARK]) {
      const heading = l.gradeHeadingStyle(look, "A", colors, false);
      for (const section of ["waiting", "working", "parked"]) {
        const quiet = l.quietBandStyle(look, section, colors.surface0, colors.foreground, colors.foregroundMuted);
        assert.equal(quiet.band.backgroundColor, undefined);
        assert.equal(quiet.text.color, colors.foregroundMuted);
        assert.ok(quiet.text.fontSize < heading.fontSize, "label smaller than the heading");
        assert.ok(quiet.text.fontSize < l.bandStyle(look, section, colors.surface0, colors.foreground).text.fontSize + 1);
        assert.match(quiet.dot.backgroundColor, /^#[0-9a-f]{6}$/);
      }
      // Three different dots.
      const dots = ["waiting", "working", "parked"].map((section) => l.quietBandStyle(look, section, colors.surface0, colors.foreground, colors.foregroundMuted).dot.backgroundColor);
      assert.equal(new Set(dots).size, 3);
    }
  }
  // The waiting warning: red dot, red-ish word, still no red bar; readable.
  for (const colors of [LIGHT, DARK]) {
    const alert = l.quietBandStyle(s.defaultLook(), "waiting", colors.surface0, colors.foreground, colors.foregroundMuted, true);
    assert.equal(alert.dot.backgroundColor, l.WARNING_RED);
    assert.notEqual(alert.text.color, colors.foregroundMuted);
    assert.equal(alert.band.backgroundColor, undefined);
    assert.ok(band.contrast(alert.text.color, colors.surface0) >= 4.5);
  }
  // Both grade layouts draw their status labels quiet; By status keeps its bars.
  const view = read("../client/grade-view.tsx");
  const tag = view.slice(view.indexOf("<SectionBand"), view.indexOf("/>", view.indexOf("<SectionBand")));
  assert.ok(/\bquiet\b/.test(tag));
  assert.equal((view.match(/<SectionBand/g) ?? []).length, 1, "one place draws the status labels of both grade layouts");
  const cockpit = read("../client/cockpit.tsx");
  assert.ok(!/<SectionBand[^>]*\bquiet\b/.test(cockpit));
});

test("mixColors: 0 is the base, 1 the colour, unreadable colours give null", () => {
  assert.equal(band.mixColors("#dc2626", "#ffffff", 0), "#ffffff");
  assert.equal(band.mixColors("#dc2626", "#ffffff", 1), "#dc2626");
  assert.equal(band.mixColors("#000", "#ffffff", 0.5), "#808080");
  assert.equal(band.mixColors("rgb(255, 0, 0)", "#000000", 0.5), "#800000");
  assert.equal(band.mixColors("var(--x)", "#ffffff", 0.5), null);
  // luminance still reads what it read before.
  assert.equal(band.luminance("#ffffff"), 1);
  assert.equal(band.luminance("nope"), null);
});

// ---------- wiring ----------

test("cockpit wiring: One grade at a time draws GradeFocusList with the same rows, drops, and the folded overview", () => {
  const src = read("../client/cockpit.tsx");
  assert.match(src, /listLayout\) === "oneGrade"/);
  assert.match(src, /const focused = oneGrade \? gradeFocus\(blocks, openGoalGrades\(goals\)\) : null;/);
  const at = src.indexOf("<GradeFocusList");
  assert.ok(at > 0);
  const body = src.slice(at, src.indexOf("/>", src.indexOf("emptyStyle=", at)));
  for (const part of [
    "focus={focused}",
    "entryView(entry",
    "renderOverview={(item) => overviewView(item, view, look, setGrade)}",
    "overviewOpen={overviewOpen}",
    "onToggleOverview={overviewFoldStore.toggle}",
    "onDrop={onBandDrop}",
    "acceptsRow={acceptsGradeRow}",
    "warningActive(waitingCount",
  ])
    assert.ok(body.includes(part), "GradeFocusList gets " + part);
  assert.match(src, /const overviewOpen = useOverviewOpen\(\);/);
  const view = read("../client/grade-view.tsx");
  // The active grade uses the H1 heading (not foldable) and the same drop targets as By grade.
  const list = view.slice(view.indexOf("export function GradeFocusList"));
  assert.match(list, /<GradeHeading look=\{look\} theme=\{theme\} grade=\{active\.grade\} count=\{active\.count\} first \/>/);
  assert.match(list, /<GradeParts/);
  assert.match(list, /NOTHING_WAITING/);
  assert.match(view, /export const NOTHING_WAITING = "Nothing is waiting";/);
});

// ---------- H2b: the user's three corrections ----------

const between = (src, start, end) => {
  const from = src.indexOf(start);
  assert.ok(from >= 0, "found " + start);
  const to = src.indexOf(end, from + start.length);
  return src.slice(from, to < 0 ? undefined : to);
};

test("H2b-1: an overview line cannot be selected: no open, no button, no drag, no key target", () => {
  const view = read("../client/grade-view.tsx");
  const line = between(view, "export function OverviewLine(", "\n}\n");
  // The line is a plain View; the only pressable things in it are the grade boxes.
  assert.ok(!line.includes("<Pressable"), "no Pressable around the line");
  assert.ok(!/accessibilityRole="button"/.test(line));
  assert.ok(!/onPress=\{onPress\}/.test(line));
  assert.match(line, /<GradeBox/);
  assert.match(line, /onPress=\{onGrade \? \(\) => onGrade\(value\) : undefined\}/);
  const src = read("../client/cockpit.tsx");
  const live = between(src, "function OverviewAgentLine(", "\n}\n");
  const kept = between(src, "function overviewView(", "\n}\n");
  for (const part of [live, kept]) {
    for (const banned of ["openAgent", "rowClicked", "rowHoverIn", "attachRowDrag", "useRowDrag", "onHoverIn", "onPress="])
      assert.ok(!part.includes(banned), "overview line has no " + banned);
  }
  // The keys (a/b/c/0, w) act only on the row under the mouse or the row last clicked, which an
  // overview line never registers; and it is no drop source for the status labels.
  assert.ok(!view.slice(view.indexOf("export function OverviewLine(")).includes("attachBandDrop"));
});

test("H2b-2: the overview starts folded to one line, opens and closes on click, and remembers the choice", () => {
  const stored = new Map();
  const io = { getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => stored.set(k, v) };
  const store = fold.createOverviewFoldStore(io);
  assert.equal(store.snapshot(), false, "closed at the start");
  let heard = 0;
  store.subscribe(() => (heard += 1));
  store.toggle();
  assert.equal(store.snapshot(), true);
  assert.equal(heard, 1);
  assert.equal(fold.createOverviewFoldStore(io).snapshot(), true, "remembered");
  store.toggle();
  assert.equal(fold.createOverviewFoldStore(io).snapshot(), false);
  // Apart from the other folds; broken storage starts closed.
  assert.deepEqual(fold.createFoldStore(io).snapshot(), { waiting: false, working: false, parked: false });
  assert.deepEqual(fold.createGradeFoldStore(io).snapshot(), { A: false, B: false, C: false, none: false });
  assert.equal(fold.createOverviewFoldStore({ getItem: () => "{oops", setItem() {} }).snapshot(), false);
  // The header line counts every session in the overview.
  const f = focus([waits("a1", "A"), waits("b1", "B"), runs("b2", "B"), parks("c1", "C"), runs("x", null)]);
  assert.equal(g.overviewCount(f), 4);
  assert.equal(g.overviewCount({ overview: [] }), 0);
  // Drawn: the header always (with ▸/▾ and the count), the grades only while open.
  const view = read("../client/grade-view.tsx");
  assert.match(view, /export const OTHER_GRADES = "Other grades";/);
  assert.match(view, /<OverviewToggle theme=\{theme\} count=\{overviewCount\(focus\)\} open=\{overviewOpen\} onToggle=\{onToggleOverview\} \/>/);
  assert.match(view, /\{overviewOpen\s*\? focus\.overview\.map/);
  assert.match(view, /\{open \? "▾" : "▸"\}/);
});

test("H2b-3: changing a grade in the overview moves the session at once, and can change the active grade", () => {
  // B working session set to A while A is active: it now sits in A's list.
  const before = [waits("a1", "A"), runs("b1", "B"), waits("c1", "C")];
  assert.deepEqual(overviewShape(focus(before)), ["B: b1=working", "C: c1=waiting"]);
  const after = [waits("a1", "A"), runs("b1", "A"), waits("c1", "C")];
  assert.equal(activeShape(focus(after)), "A: waiting[a1] working[b1]");
  assert.deepEqual(overviewShape(focus(after)), ["C: c1=waiting"]);
  // A waiting C session set to A while B is active (nothing in A waited): A becomes active.
  const b = [runs("a1", "A"), waits("b1", "B"), waits("c1", "C")];
  assert.equal(focus(b).active.grade, "B");
  const up = [runs("a1", "A"), waits("b1", "B"), waits("c1", "A")];
  assert.equal(activeShape(focus(up)), "A: waiting[c1] working[a1]");
  assert.deepEqual(overviewShape(focus(up)), ["B: b1=waiting"]);
  // Clearing the grade moves it to No grade, in the overview.
  const cleared = [waits("a1", "A"), runs("b1", null)];
  assert.deepEqual(overviewShape(focus(cleared)), ["none: b1=working"]);
  // Wiring: the boxes write through the same setGrade as a row, with the row's toggle rule; the
  // grade comes from the live session.
  const src = read("../client/cockpit.tsx");
  const live = between(src, "function OverviewAgentLine(", "\n}\n");
  assert.match(live, /const grade = agent \? gradeOf\(agent\) : null;/);
  assert.match(live, /setGrade\(reference, grade === value \? null : value\)/);
  assert.match(live, /grade=\{grade\} onGrade=\{onGrade\}/);
  // A kept row shows its grade but its boxes do nothing.
  const kept = between(src, "function overviewView(", "\n}\n");
  assert.match(kept, /grade=\{gradeOf\(entry\.item\)\}/);
  assert.ok(!kept.slice(0, kept.indexOf("OverviewAgentLine")).includes("onGrade"));
});
