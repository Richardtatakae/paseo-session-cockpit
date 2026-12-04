// Checks the grade groups: in each section (Waiting for you, Working, Parked) the rows sit in the
// fixed order A, B, C, no grade, with a thin line only between two non-empty visible groups; the
// focus switch and the category chip filter first; the order is the same for counts and for
// anything that walks the list; the lines stay out of drag and drop. Bundled first with the
// esbuild that ships with the Paseo CLI (nothing installed). The query is the real one from the
// Paseo plugin package. Run:
//   node tests/grade-groups.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

import { cli, esbuild, sharedConfig, config, useTestConfig, TEST_CONFIG } from "./support.mjs";
const out = fs.mkdtempSync(path.join(os.tmpdir(), "rc-groups-"));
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
await esbuild.build({
  entryPoints: {
    groups: new URL("../client/grade-groups.ts", import.meta.url).pathname,
    model: new URL("../client/model.ts", import.meta.url).pathname,
    focus: new URL("../client/focus.ts", import.meta.url).pathname,
    chips: new URL("../client/category-chips.ts", import.meta.url).pathname,
    offline: new URL("../client/offline-cache.ts", import.meta.url).pathname,
  },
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
const f = await load("focus");
const o = await load("offline");
const chips = await load("chips");
const { createCollectionQuery } = await import(
  pathToFileURL(cli + "/@getpaseo/plugin/dist/client/query.js").href
);

const read = (rel) => fs.readFileSync(new URL(rel, import.meta.url), "utf8");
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
const created = (hour) => ({ createdAt: `2026-11-28T${hour}:00:00Z` });

// What cockpit.tsx asks Paseo for, for one section: the section's rows, in the section's own
// order, grouped by grade; then the entries it draws. `show` stands for the focus switch and the
// category chip.
function drawn(snapshots, section, { order = "grade", show = () => true, kept = [] } = {}) {
  const orderBy = section === "waiting" ? m.waitingComparator(order) : m.compareWorking;
  const groups = createCollectionQuery()(snapshots, {
    where: (a) => m.sectionOf(a) === section && show(a),
    orderBy,
    groupBy: (a) => g.groupOf(m.gradeOf(a)),
  });
  return g.sectionEntries(groups, kept, (ref) => ref.id, (row) => row.id, (row) => m.gradeOf(row));
}
const names = (entries) => entries.map((e) => (e.kind === "line" ? "|" : e.key)).join(" ");
const rows = (entries) => entries.filter((e) => e.kind !== "line").map((e) => e.key);

test("the group order is fixed: A, B, C, no grade", () => {
  assert.deepEqual(g.GRADE_GROUPS, ["A", "B", "C", "none"]);
  assert.equal(g.groupOf(null), "none");
  assert.equal(g.groupOf("B"), "B");
  // A grade that is not A, B or C reads as no grade (gradeOf), so it sits with the ungraded.
  assert.equal(g.groupOf(m.gradeOf(agent({ metadata: { "session-cockpit": { grade: "Z" } } }))), "none");
});

test("Waiting for you: A, B, C, none, in every waiting order; within a group today's order", () => {
  const list = [
    agent({ id: "none-old", metadata: since("05") }),
    agent({ id: "c1", metadata: { ...grade("C"), ...since("06") } }),
    agent({ id: "a-new", metadata: { ...grade("A"), ...since("11") } }),
    agent({ id: "b1", metadata: { ...grade("B"), ...since("07") } }),
    agent({ id: "a-old", metadata: { ...grade("A"), ...since("04") } }),
    agent({ id: "none-new", metadata: since("12") }),
    agent({ id: "b2", metadata: { ...grade("B"), ...since("03") } }),
  ];
  // The default order already sorted by grade; longest waiting first inside each group.
  assert.equal(
    names(drawn(list, "waiting", { order: "grade" })),
    "a-old a-new | b2 b1 | c1 | none-old none-new",
  );
  // "Longest waiting" used to mix the grades; now the groups come first, the order stays inside.
  assert.equal(
    names(drawn(list, "waiting", { order: "longest" })),
    "a-old a-new | b2 b1 | c1 | none-old none-new",
  );
  // "Newest first" keeps newest first inside each group.
  assert.equal(
    names(drawn(list, "waiting", { order: "newest" })),
    "a-new a-old | b1 b2 | c1 | none-new none-old",
  );
});

test("Working: A, B, C, none; within a group the oldest session first (as before)", () => {
  const run = (id, value, hour) => agent({ id, status: "running", metadata: grade(value), ...created(hour) });
  const list = [run("w-none", null, "05"), run("w-c", "C", "04"), run("w-a2", "A", "08"), run("w-a1", "A", "06"), run("w-b", "B", "03")];
  assert.equal(names(drawn(list, "working")), "w-a1 w-a2 | w-b | w-c | w-none");
  // A helper-marked row put in Working by hand sits in its grade group too.
  const marked = agent({
    id: "w-marked",
    metadata: { ...grade("B"), "session-cockpit.parked": { at: "2026-11-28T09:00:00Z", where: "working" } },
    ...created("01"),
  });
  assert.equal(names(drawn([...list, marked], "working")), "w-a1 w-a2 | w-marked w-b | w-c | w-none");
});

test("Parked: A, B, C, none, always; within a group the oldest session first (as before)", () => {
  const park = (id, value, hour) => agent({ id, metadata: { ...grade(value), ...parkedMeta }, ...created(hour) });
  const list = [park("p-none", null, "01"), park("p-c", "C", "02"), park("p-b", "B", "03"), park("p-a", "A", "09"), park("p-none2", null, "00")];
  assert.equal(names(drawn(list, "parked")), "p-a | p-b | p-c | p-none2 p-none");
});

test("a line stands only between two non-empty groups: none above, none below, no label", () => {
  const e = (id, value) => agent({ id, metadata: { ...grade(value), ...since("05") } });
  const lines = (list) => drawn(list, "waiting").filter((x) => x.kind === "line").length;
  assert.equal(names(drawn([], "waiting")), "");
  assert.equal(lines([e("x", "A")]), 0, "one row, no line");
  assert.equal(lines([e("x", "A"), e("y", "A")]), 0, "one group, no line");
  assert.equal(names(drawn([e("x", null)], "waiting")), "x", "only ungraded: no line");
  assert.equal(names(drawn([e("a", "A"), e("n", null)], "waiting")), "a | n", "B and C empty: one line");
  assert.equal(names(drawn([e("a", "A"), e("c", "C")], "waiting")), "a | c", "B empty: one line, not two");
  assert.equal(names(drawn([e("b", "B"), e("n", null)], "waiting")), "b | n", "A empty: no line above B");
  assert.equal(names(drawn([e("a", "A"), e("b", "B"), e("c", "C"), e("n", null)], "waiting")), "a | b | c | n");
  const all = drawn([e("a", "A"), e("b", "B"), e("c", "C"), e("n", null)], "waiting");
  assert.notEqual(all[0].kind, "line");
  assert.notEqual(all[all.length - 1].kind, "line");
  for (let i = 1; i < all.length; i += 1) assert.ok(!(all[i].kind === "line" && all[i - 1].kind === "line"), "never two lines in a row");
  // A line is only a line: it carries no label or text.
  for (const line of all.filter((x) => x.kind === "line")) assert.deepEqual(Object.keys(line).sort(), ["key", "kind"]);
  // Line keys are unique within the section.
  const keys = all.map((x) => x.key);
  assert.equal(new Set(keys).size, keys.length);
});

test("filtered views: groups and lines come from what is visible", () => {
  const e = (id, value, category) => agent({ id, metadata: { ...grade(value), ...since("05") }, category });
  const list = [e("a1", "A", "x"), e("b1", "B", "y"), e("c1", "C", "x"), e("n1", null, "y"), e("n2", null, "x")];
  const focusAnd = (focus, chip = null) => (a) =>
    f.focusShows(focus, m.gradeOf(a)) && (chip === null || a.category === chip);
  assert.equal(names(drawn(list, "waiting", { show: focusAnd("all") })), "a1 | b1 | c1 | n1 n2");
  // "Hide C": the C group is gone, so is its line; ungraded stay.
  assert.equal(names(drawn(list, "waiting", { show: focusAnd("hideC") })), "a1 | b1 | n1 n2");
  // "A only": one group, no line at all.
  assert.equal(names(drawn(list, "waiting", { show: focusAnd("aOnly") })), "a1");
  // A category chip on top of the focus: only x rows; the B group is empty, so no line for it.
  assert.equal(names(drawn(list, "waiting", { show: focusAnd("all", "x") })), "a1 | c1 | n2");
  assert.equal(names(drawn(list, "waiting", { show: focusAnd("hideC", "x") })), "a1 | n2");
  assert.equal(names(drawn(list, "waiting", { show: focusAnd("aOnly", "y") })), "");
  // The chip's own rule is the one the cockpit uses (filterShows), on every group alike.
  const shown = (a) => chips.filterShows("hideC", "y", m.gradeOf(a), a.category);
  assert.equal(names(drawn(list, "waiting", { show: shown })), "b1 | n1");
});

test("rows of a computer that is not connected join their group, after the live rows", () => {
  const live = [
    agent({ id: "l-a", metadata: { ...grade("A"), ...since("05") } }),
    agent({ id: "l-n", metadata: since("06") }),
  ];
  const row = (id, value, hour) =>
    o.toCachedRow(agent({ id, hostId: "mac", metadata: { ...grade(value), ...since(hour) } }), "waiting", Date.parse(`2026-11-28T${hour}:00:00Z`));
  const kept = [row("k-n", null, "01"), row("k-b", "B", "02"), row("k-a", "A", "03")];
  const entries = drawn(live, "waiting", { kept });
  assert.equal(names(entries), "l-a kept:k-a | kept:k-b | l-n kept:k-n");
  // Only kept rows: grouped and lined as well.
  assert.equal(names(drawn([], "waiting", { kept })), "kept:k-a | kept:k-b | kept:k-n");
  // The React key of a kept row differs from a live row's key.
  assert.ok(entries.filter((x) => x.kind === "kept").every((x) => x.key.startsWith("kept:")));
});

test("keyboard and counts follow the order on screen", () => {
  const e = (id, value) => agent({ id, metadata: { ...grade(value), ...since("05") } });
  const list = [e("n", null), e("c", "C"), e("a", "A"), e("b", "B")];
  const entries = drawn(list, "waiting");
  // The order a walk down the list takes: the drawn order, lines skipped.
  assert.deepEqual(g.visibleKeys(entries), ["a", "b", "c", "n"]);
  assert.deepEqual(g.visibleKeys(entries), rows(entries));
  // The section count is the number of rows drawn; lines never count.
  assert.equal(g.rowCount(entries), 4);
  assert.equal(entries.length, 7);
  assert.equal(g.rowCount([]), 0);
  // A new grade moves a row into its group: the order and the lines are rebuilt from the data.
  list[0] = e("n", "A");
  assert.equal(names(drawn(list, "waiting")), "a n | b | c");
  assert.equal(g.rowCount(drawn(list, "waiting")), 4);
});

test("keys.ts has no up/down walk of its own: the grade keys act on the hovered row only", () => {
  const keys = read("../client/keys.ts");
  assert.ok(!/arrow|ArrowUp|ArrowDown/i.test(keys), "no list navigation in keys.ts");
  assert.ok(!keys.includes("GRADE_GROUPS"), "keys.ts does not depend on the order");
});

test("wiring: three sections, grouped by grade, drawn from one entry list each", () => {
  const src = read("../client/cockpit.tsx");
  assert.equal((src.match(/groupBy: \(agent\) => groupOf\(gradeOf\(agent\)\),/g) ?? []).length, 3);
  for (const section of ["Waiting", "Working", "Parked"]) {
    const name = section.toLowerCase();
    assert.ok(src.includes(`const ${name}Entries = entriesOf(${name}, kept${section});`), section);
    assert.ok(src.includes(`const ${name}Count = rowCount(${name}Entries);`), section);
    assert.ok(src.includes(`${name}Folded ? [] : ${name}Entries`), section);
  }
  // The query still filters by computer, focus and chip before the groups are made.
  assert.equal((src.match(/matchesComputer\(agent, computers\) && shows\(agent\)/g) ?? []).length, 3);
});

test("the line: 1 px, the theme's border colour, little space, no label", () => {
  const src = read("../client/cockpit.tsx");
  const start = src.indexOf("function GroupLine(");
  const end = src.indexOf("\n}\n", start);
  assert.ok(start > 0 && end > start);
  const body = src.slice(start, end);
  assert.ok(body.includes("height: 1"));
  assert.ok(body.includes("backgroundColor: theme.colors.border"), "same colour as the other borders, so light and dark both work");
  assert.ok(/marginVertical: [0-3]\b/.test(body), "at most 3 px above and below");
  assert.ok(!body.includes("<Text"), "no label");
});

test("the line does not touch drag and drop", () => {
  const src = read("../client/cockpit.tsx");
  const start = src.indexOf("function GroupLine(");
  const body = src.slice(start, src.indexOf("\n}\n", start));
  assert.ok(body.includes('pointerEvents="none"'));
  for (const banned of ["attachRowDrag", "attachBandDrop", "attachChipDrop", "draggable", "onPress", "Pressable"])
    assert.ok(!body.includes(banned), "the line must not use " + banned);
  // The pointer fallback only knows sections and chips (registered by attachBandDrop and
  // attachChipDrop), never rows or lines, and drag.ts knows nothing of lines or groups.
  const drag = read("../client/drag.ts");
  assert.ok(!/GroupLine|grade-groups|SectionEntry/.test(drag));
  assert.equal((drag.match(/targets\.add\(/g) ?? []).length, 2, "only the sections and the chips are drop targets");
  // The lines sit inside the section's DropBand, so a drop on a line lands on its section.
  for (const [section, entries] of [["waiting", "waitingEntries"], ["working", "workingEntries"], ["parked", "parkedEntries"]]) {
    const at = src.indexOf(`<DropBand section="${section}"`);
    const rowsAt = src.indexOf(entries + ")", at);
    const close = src.indexOf("</DropBand>", at);
    assert.ok(at > 0 && rowsAt > at && rowsAt < close, section + " rows and lines are inside their DropBand");
  }
  // The chips take drops as before.
  assert.equal((src.match(/attachChipDrop\(/g) ?? []).length, 1);
});
