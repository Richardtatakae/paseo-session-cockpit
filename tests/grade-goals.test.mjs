// Checks H4: goals per grade in the "One grade at a time" layout. A grade with an unfinished goal
// stays the shown grade (even with nothing waiting and no sessions); the lower grades come up only
// when all its goals are done. Number goals ("Outreaches 4 / 13") and yes/no goals, kept with the
// Cockpit settings on the server. Bundled first with the esbuild that ships with the Paseo CLI
// (nothing installed). Run:
//   node --test tests/grade-goals.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

import { cli, esbuild, sharedConfig, config, useTestConfig, TEST_CONFIG } from "./support.mjs";
const out = fs.mkdtempSync(path.join(os.tmpdir(), "rc-goals-"));
test.after(() => fs.rmSync(out, { recursive: true, force: true }));
const entries = {
  goals: "../shared/goals.ts",
  settings: "../shared/settings.ts",
  contracts: "../shared/contracts.ts",
  store: "../server/settings-store.ts",
  cache: "../client/settings-store.ts",
  groups: "../client/grade-groups.ts",
  model: "../client/model.ts",
};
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
const gl = await load("goals");
const s = await load("settings");
const c = await load("contracts");
const st = await load("store");
const cache = await load("cache");
const g = await load("groups");
const m = await load("model");
const { createCollectionQuery } = await import(pathToFileURL(cli + "/@getpaseo/plugin/dist/client/query.js").href);
const read = (rel) => fs.readFileSync(new URL(rel, import.meta.url), "utf8");

const num = (id, grade, count, target, title = "Outreaches") => ({ id, grade, title, kind: "number", target, count, done: false });
const check = (id, grade, done, title = "Send invoice") => ({ id, grade, title, kind: "check", target: 1, count: 0, done });

// ---------- the goal list ----------

test("goals: a number goal is done at its target, a yes/no goal when ticked", () => {
  assert.equal(gl.goalDone(num("a", "A", 12, 13)), false);
  assert.equal(gl.goalDone(num("a", "A", 13, 13)), true);
  assert.equal(gl.goalDone(num("a", "A", 20, 13)), true);
  assert.equal(gl.goalDone(check("b", "A", false)), false);
  assert.equal(gl.goalDone(check("b", "A", true)), true);
  const goals = [num("a", "A", 13, 13), check("b", "B", false), num("c", "C", 0, 2)];
  assert.deepEqual([...gl.openGoalGrades(goals)].sort(), ["B", "C"]);
  assert.deepEqual(gl.goalsOf(goals, "B").map((x) => x.id), ["b"]);
  assert.deepEqual([...gl.openGoalGrades([])], []);
});

test("goals: add from the form; empty title, bad target or a full list add nothing", () => {
  const one = gl.addGoal([], { grade: "A", title: "  Outreaches \n today ", kind: "number", target: "13" }, "g1");
  assert.deepEqual(one, [num("g1", "A", 0, 13, "Outreaches today")]);
  const two = gl.addGoal(one, { grade: "B", title: "Send invoice", kind: "check", target: "" }, "g2");
  assert.deepEqual(two[1], check("g2", "B", false));
  assert.equal(gl.addGoal([], { grade: "A", title: "   ", kind: "check" }), null);
  assert.equal(gl.addGoal([], { grade: "A", title: "X", kind: "number", target: "" }), null);
  assert.equal(gl.addGoal([], { grade: "A", title: "X", kind: "number", target: "abc" }), null);
  assert.equal(gl.addGoal([], { grade: "A", title: "X", kind: "number", target: "-3" }), null);
  // 0 is raised to 1; a huge number is capped.
  assert.equal(gl.addGoal([], { grade: "A", title: "X", kind: "number", target: "0" }, "z")[0].target, 1);
  assert.equal(gl.addGoal([], { grade: "A", title: "X", kind: "number", target: "1234567" }, "z")[0].target, gl.GOAL_NUMBER_MAX);
  const full = Array.from({ length: gl.GOALS_MAX }, (_, i) => check("f" + i, "A", false));
  assert.equal(gl.addGoal(full, { grade: "A", title: "X", kind: "check" }), null);
  // The title is cut to its maximum; control characters become spaces.
  assert.equal(gl.cleanGoalTitle("x".repeat(200)).length, gl.GOAL_TITLE_MAX);
  assert.equal(gl.cleanGoalTitle("a\u0000b c"), "a b c");
  assert.match(gl.newGoalId(), /^g[0-9a-z]+$/);
});

test("goals: − and + never go below 0, the typed count is saved, the tick box toggles, × removes", () => {
  let goals = [num("a", "A", 0, 13), check("b", "A", false)];
  goals = gl.stepGoal(goals, "a", -1);
  assert.equal(goals[0].count, 0);
  goals = gl.stepGoal(gl.stepGoal(goals, "a", 1), "a", 1);
  assert.equal(goals[0].count, 2);
  goals = gl.setGoalCount(goals, "a", " 13 ");
  assert.equal(goals[0].count, 13);
  assert.equal(gl.goalDone(goals[0]), true);
  assert.deepEqual(gl.setGoalCount(goals, "a", "4x"), goals);
  assert.deepEqual(gl.setGoalCount(goals, "a", ""), goals);
  // Steps and counts leave a yes/no goal alone, the toggle leaves a number goal alone.
  assert.deepEqual(gl.stepGoal(goals, "b", 1)[1], goals[1]);
  assert.deepEqual(gl.toggleGoal(goals, "a")[0], goals[0]);
  goals = gl.toggleGoal(goals, "b");
  assert.equal(goals[1].done, true);
  goals = gl.toggleGoal(goals, "b");
  assert.equal(goals[1].done, false);
  assert.deepEqual(gl.removeGoal(goals, "a").map((x) => x.id), ["b"]);
});

// ---------- the settings ----------

test("settings: goals default to an empty list; bad goals are dropped one by one", () => {
  assert.deepEqual(s.defaultSettings().goals, []);
  assert.deepEqual(s.normalizeSettings({}).goals, []);
  assert.deepEqual(s.normalizeSettings({ goals: "nope" }).goals, []);
  const goals = s.normalizeSettings({
    goals: [
      num("a", "A", 4, 13),
      { ...num("b", "D", 1, 2) }, // no such grade
      { ...check("c", "B", true), title: "  " }, // empty title
      { ...num("a", "B", 1, 2) }, // repeated id
      { ...num("d", "C", "7", "x") }, // count as text, bad target → 1
      { ...check("e", "A", "yes") }, // done not a boolean → false
      null,
    ],
  }).goals;
  assert.deepEqual(goals, [num("a", "A", 4, 13), num("d", "C", 7, 1), check("e", "A", false)]);
  const many = Array.from({ length: 50 }, (_, i) => check("m" + i, "A", false));
  assert.equal(s.normalizeSettings({ goals: many }).goals.length, gl.GOALS_MAX);
});

test("settings: a goal patch replaces the whole list, other patches keep it; the RPC takes goals", () => {
  const base = s.normalizeSettings({ goals: [num("a", "A", 1, 13)] });
  assert.deepEqual(s.mergeSettings(base, { look: base.look }).goals, base.goals);
  const next = s.mergeSettings(base, { goals: [check("b", "B", false)] });
  assert.deepEqual(next.goals, [check("b", "B", false)]);
  assert.deepEqual(s.mergeSettings(base, { goals: [] }).goals, []);
  assert.equal(c.setSettingsRpc.input.safeParse({ goals: [check("b", "B", false)] }).success, true);
});

test("settings: goals are saved in the server file and read back the same", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rc-goals-file-"));
  try {
    const file = path.join(dir, "settings.json");
    const store = st.createSettingsStore({ file });
    await store.update({ goals: [num("a", "A", 4, 13), check("b", "B", false)] });
    const again = await st.createSettingsStore({ file }).load();
    assert.deepEqual(again.goals, [num("a", "A", 4, 13), check("b", "B", false)]);
    // Saving another setting keeps the goals.
    const after = await store.update({ look: again.look });
    assert.equal(after.goals.length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("settings: the app shows a goal change at once and keeps the server's answer", async () => {
  const local = cache.createSettingsCache(null);
  local.set(s.defaultSettings());
  let seen = null;
  let release;
  const put = (patch) => {
    seen = patch;
    return new Promise((resolve) => {
      release = () => resolve({ ok: true, settings: s.mergeSettings(s.defaultSettings(), patch) });
    });
  };
  const saving = local.saveGoals(put, [num("a", "A", 1, 13)]);
  assert.deepEqual(local.snapshot().goals, [num("a", "A", 1, 13)]);
  assert.deepEqual(Object.keys(seen), ["goals"]);
  release();
  assert.deepEqual(await saving, { ok: true });
  assert.deepEqual(local.snapshot().goals, [num("a", "A", 1, 13)]);
  // A failed save brings back the last saved list.
  const failed = await local.saveGoals(async () => ({ ok: false, settings: s.defaultSettings(), error: "disk" }), []);
  assert.equal(failed.ok, false);
  assert.deepEqual(local.snapshot().goals, [num("a", "A", 1, 13)]);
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
const since = { "session-cockpit.waiting": { since: "2026-11-28T05:00:00Z", reason: "finished" } };
const waits = (id, value) => agent({ id, metadata: { ...grade(value), ...since } });
const runs = (id, value) => agent({ id, status: "running", metadata: grade(value) });

// What cockpit.tsx does for "One grade at a time", with the open goal grades.
function focus(snapshots, goals) {
  const query = (section) =>
    createCollectionQuery()(snapshots, {
      where: (a) => m.sectionOf(a) === section,
      orderBy: section === "waiting" ? m.waitingComparator("grade") : m.compareWorking,
      groupBy: (a) => g.groupOf(m.gradeOf(a)),
    });
  const sections = ["waiting", "working", "parked"].map((section) => ({ section, live: query(section), kept: [] }));
  const blocks = g.gradeBlocks(sections, (ref) => ref.id, (row) => row.id, (row) => m.gradeOf(row), { folded: {} });
  return g.gradeFocus(blocks, gl.openGoalGrades(goals));
}
const keys = (block) => block.parts.flatMap((p) => p.rows.map((r) => r.key));

test("active grade: an open A goal keeps A on screen while all A sessions work and B waits", () => {
  const agents = [runs("a1", "A"), waits("b1", "B")];
  assert.equal(focus(agents, []).active.grade, "B");
  const held = focus(agents, [num("o", "A", 4, 13)]);
  assert.equal(held.active.grade, "A");
  assert.deepEqual(keys(held.active), ["a1"]);
  assert.deepEqual(held.overview.map((o) => o.grade), ["B"]);
  // Done → B comes up.
  assert.equal(focus(agents, [num("o", "A", 13, 13)]).active.grade, "B");
});

test("active grade: a goal grade without sessions shows as an empty block, never folded", () => {
  const f = focus([waits("b1", "B"), runs("c1", "C")], [check("x", "A", false)]);
  assert.equal(f.active.grade, "A");
  assert.equal(f.active.count, 0);
  assert.equal(f.active.folded, false);
  assert.deepEqual(f.active.parts, []);
  assert.deepEqual(f.overview.map((o) => o.grade), ["B", "C"]);
  // No sessions at all: still the goal grade.
  assert.equal(focus([], [check("x", "B", false)]).active.grade, "B");
  assert.equal(focus([], []).active, null);
});

test("active grade: all goals of a grade must be done; several goals, several grades", () => {
  const agents = [waits("c1", "C")];
  const goals = [num("o", "A", 13, 13), check("t", "A", false), num("p", "B", 0, 3)];
  assert.equal(focus(agents, goals).active.grade, "A");
  const aDone = gl.toggleGoal(goals, "t");
  assert.equal(focus(agents, aDone).active.grade, "B");
  const bDone = gl.setGoalCount(aDone, "p", "3");
  assert.equal(focus(agents, bDone).active.grade, "C");
});

test("active grade: the highest grade with a waiting session or an open goal wins", () => {
  // A waits, B has a goal → A.
  assert.equal(focus([waits("a1", "A"), runs("b1", "B")], [check("x", "B", false)]).active.grade, "A");
  // C has a goal, B waits → B.
  assert.equal(focus([waits("b1", "B")], [check("x", "C", false)]).active.grade, "B");
  // The No grade sessions come after every goal grade.
  assert.equal(focus([waits("n1", null)], [check("x", "C", false)]).active.grade, "C");
});

// ---------- wiring ----------

test("wiring: goals sit right under the active grade heading in One grade at a time only", () => {
  const view = read("../client/grade-view.tsx");
  const list = view.slice(view.indexOf("export function GradeFocusList"));
  const heading = list.indexOf("<GradeHeading");
  const goals = list.indexOf("{renderGoals(active.grade)}");
  assert.ok(heading > 0 && goals > heading && goals < list.indexOf("<GradeParts"));
  assert.match(list, /renderGoals\(null\)/);
  const cockpit = read("../client/cockpit.tsx");
  assert.match(cockpit, /renderGoals=\{\(grade\) => <GradeGoals theme=\{view\.theme\} grade=\{grade\} goals=\{goals\} \/>\}/);
  assert.equal((cockpit.match(/<GradeGoals/g) ?? []).length, 1);
  const form = read("../client/goals-view.tsx");
  assert.match(form, /export const ADD_GOAL = "\+ Goal";/);
  assert.match(form, /settingsCache\.saveGoals\(put, next\)/);
  assert.match(form, /settingsCache\.snapshot\(\)\?\.goals/);
  for (const label of ['"Number"', '"Yes/no"', 'label="×"', 'label="−"', 'label="+"', 'accessibilityRole="checkbox"', "onSubmitEditing"])
    assert.ok(form.includes(label), "goals view has " + label);
});
