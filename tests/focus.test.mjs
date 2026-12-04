// Checks the focus switch (All / Hide C / A only): which grades each state shows, the hidden
// count, the reminder line, the remembered state (like the fold memory) and the wiring.
// Bundled first with the esbuild that ships with the Paseo CLI (nothing installed). Run:
//   node tests/focus.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

import { cli, esbuild, sharedConfig, config, useTestConfig, TEST_CONFIG } from "./support.mjs";
const out = fs.mkdtempSync(path.join(os.tmpdir(), "rc-focus-"));
test.after(() => fs.rmSync(out, { recursive: true, force: true }));
const entries = {
  focus: "../client/focus.ts",
  store: "../client/focus-store.ts",
  model: "../client/model.ts",
  contracts: "../shared/contracts.ts",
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
const f = await load("focus");
const st = await load("store");
const m = await load("model");
const c = await load("contracts");

const GRADES = ["A", "B", "C", null];

test("each focus state shows the right grades", () => {
  const shown = (focus) => GRADES.filter((g) => f.focusShows(focus, g));
  assert.deepEqual(shown("all"), ["A", "B", "C", null]);
  assert.deepEqual(shown("hideC"), ["A", "B", null], "Hide C keeps ungraded rows");
  assert.deepEqual(shown("aOnly"), ["A"], "A only hides B, C and ungraded");
});

test("hidden count", () => {
  const list = ["A", "A", "B", "C", "C", "C", null];
  assert.equal(f.hiddenCount("all", list), 0);
  assert.equal(f.hiddenCount("hideC", list), 3);
  assert.equal(f.hiddenCount("aOnly", list), 5);
  assert.equal(f.hiddenCount("aOnly", []), 0);
});

test("reminder line", () => {
  assert.equal(f.focusLine("all", 7), null);
  assert.equal(f.focusLine("aOnly", 4), "Focus: A only · 4 hidden");
  assert.equal(f.focusLine("hideC", 2), "Focus: Hide C · 2 hidden");
  assert.equal(f.focusLine("hideC", 0), "Focus: Hide C · 0 hidden");
  assert.deepEqual(f.FOCUS_OPTIONS.map(([v]) => v), ["all", "hideC", "aOnly"]);
});

test("a regraded row follows the new grade", () => {
  const withGrade = (g) => m.gradeOf({ metadata: { [c.GRADE_KEY]: { grade: g } } });
  assert.equal(f.focusShows("aOnly", withGrade("A")), true);
  assert.equal(f.focusShows("aOnly", withGrade("B")), false);
  assert.equal(f.focusShows("hideC", withGrade("C")), false);
  assert.equal(f.focusShows("hideC", m.gradeOf({ metadata: {} })), true);
});

function memory(initial) {
  const map = new Map(initial ? [["session-cockpit.focus", initial]] : []);
  return { map, io: { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v) } };
}

test("the store: default All, remembered, bad values ignored", () => {
  const a = memory();
  const store = st.createFocusStore(a.io);
  assert.equal(store.snapshot(), "all");
  let calls = 0;
  store.subscribe(() => calls++);
  store.set("aOnly");
  assert.equal(store.snapshot(), "aOnly");
  assert.equal(calls, 1);
  store.set("aOnly");
  assert.equal(calls, 1, "no change, no notice");
  assert.equal(st.createFocusStore(a.io).snapshot(), "aOnly");
  store.set("hideC");
  assert.equal(st.createFocusStore(a.io).snapshot(), "hideC");
  store.set("bogus");
  assert.equal(store.snapshot(), "hideC");
  assert.equal(st.createFocusStore(memory("{broken").io).snapshot(), "all");
  assert.equal(st.createFocusStore(memory('"nope"').io).snapshot(), "all");
  assert.equal(st.createFocusStore(null).snapshot(), "all");
  const none = st.createFocusStore(null);
  none.set("aOnly");
  assert.equal(none.snapshot(), "aOnly", "memory copy works without storage");
  const broken = st.createFocusStore({ getItem: () => null, setItem: () => { throw new Error("full"); } });
  broken.set("hideC");
  assert.equal(broken.snapshot(), "hideC");
});

test("wiring: every section and the hidden count use the focus", () => {
  const src = fs.readFileSync(new URL("../client/cockpit.tsx", import.meta.url), "utf8");
  // K3: the sections and the hidden count go through shows(), which is the focus plus the chip;
  // the category counts use the focus alone.
  assert.equal((src.match(/filterShows\(focus, chip, gradeOf\(agent\)/g) ?? []).length, 1);
  assert.equal((src.match(/matchesComputer\(agent, computers\) && shows\(agent\)/g) ?? []).length, 3);
  assert.equal((src.match(/return !shows\(agent\)/g) ?? []).length, 1);
  assert.equal((src.match(/focusShows\(focus, gradeOf\(agent\)\)/g) ?? []).length, 1);
  assert.ok(src.includes("<FocusSwitch"));
  assert.ok(src.includes("focusStore.set(value)"));
});
