// Checks H3: the settings page without the list preview, its settings in foldable groups (List
// layout first, looks and colours lower), every group folded by default, the open groups remembered
// on this device, and every setting from before still on the page and saved the same way. Bundled
// first with the esbuild that ships with the Paseo CLI (nothing installed). Run:
//   node tests/settings-groups.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

import { cli, esbuild, sharedConfig, config, useTestConfig, TEST_CONFIG } from "./support.mjs";
const out = fs.mkdtempSync(path.join(os.tmpdir(), "rc-settings-groups-"));
test.after(() => fs.rmSync(out, { recursive: true, force: true }));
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
  entryPoints: { groups: new URL("../client/settings-groups.ts", import.meta.url).pathname },
  bundle: true,
  format: "esm",
  platform: "node",
  outdir: out,
  outExtension: { ".js": ".mjs" },
  nodePaths: [cli],
  plugins: [sharedConfig, stubs],
  logLevel: "silent",
});
const g = await import(pathToFileURL(path.join(out, "groups.mjs")).href);
const read = (rel) => fs.readFileSync(new URL(rel, import.meta.url), "utf8");
const page = read("../client/settings-page.tsx");
const behaviour = read("../client/behaviour-settings.tsx");
const categories = read("../client/category-settings.tsx");
const controls = read("../client/controls.tsx");

function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => void data.set(key, value),
  };
}

const IDS = g.SETTINGS_GROUPS.map((group) => group.id);

// ---------- no preview ----------

test("H3 page: the preview of the list is gone, with its fake rows", () => {
  for (const word of ["Preview", "GradePreview", "FakeRow", "GradeHeading", "CountLine", "SectionBand", "RowDetails", "GradeBox"])
    assert.doesNotMatch(page, new RegExp(word), word);
  assert.doesNotMatch(page, /accessibilityLabel="Preview"/);
  assert.doesNotMatch(page, /from "\.\/look-parts"/);
  assert.doesNotMatch(page, /from "\.\/grade-view"/);
});

// ---------- groups and their order ----------

test("H3 groups: grouped by meaning, List layout first, looks and colours lower, reset last", () => {
  assert.deepEqual(IDS, ["layout", "keys", "sessions", "categories", "warning", "rows", "look", "colours", "reset"]);
  assert.equal(g.SETTINGS_GROUPS[0].title, "List layout");
  assert.ok(IDS.indexOf("look") > IDS.indexOf("layout"));
  assert.ok(IDS.indexOf("colours") > IDS.indexOf("look"));
  for (const group of g.SETTINGS_GROUPS) {
    assert.ok(group.title.length > 0 && group.summary.length > 0, group.id);
    assert.ok(group.summary.length <= 50, "summary fits one line: " + group.id);
  }
  // The page draws the groups from this list, in this order, and fills every one.
  assert.match(page, /SETTINGS_GROUPS\.map\(\(group\) =>/);
  for (const id of IDS) assert.match(page, new RegExp('case "' + id + '":'), id);
});

test("H3 groups: each setting sits in the group it belongs to", () => {
  const cases = {};
  const parts = page.split(/\n      case "/).slice(1);
  for (const part of parts) cases[part.slice(0, part.indexOf('"'))] = part;
  assert.match(cases.layout, /<LayoutBehaviour /);
  assert.match(cases.keys, /<KeySettings /);
  assert.match(cases.sessions, /<NewSessionSettings /);
  assert.match(cases.categories, /<CategorySettings /);
  assert.match(cases.warning, /<WarningSettings /);
  assert.match(cases.rows, /What a row shows/);
  assert.match(cases.rows, /countLine/);
  assert.match(cases.look, /Band shape/);
  assert.match(cases.look, /Status bars/);
  assert.match(cases.look, /Text size/);
  assert.match(cases.look, /Spacing/);
  assert.doesNotMatch(cases.look, /ColorPicker/);
  assert.match(cases.colours, /Band colours/);
  assert.match(cases.colours, /Grade colours/);
  assert.match(cases.reset, /<BehaviourReset /);
  assert.match(cases.reset, /Reset look to default/);

  // Inside behaviour-settings.tsx: List layout opens the first group, keys have their own.
  const layout = behaviour.slice(behaviour.indexOf("export function LayoutBehaviour"), behaviour.indexOf("export function KeySettings"));
  assert.ok(layout.indexOf("List layout") < layout.indexOf("Order of waiting sessions"));
  for (const field of ["listLayout", "waitingOrder", "showWorking", "foldOnClick", "computers"]) assert.match(layout, new RegExp(field), field);
  const keys = behaviour.slice(behaviour.indexOf("export function KeySettings"), behaviour.indexOf("export function WarningSettings"));
  for (const field of ["gradeKeys", "newKey", "parkKey"]) assert.match(keys, new RegExp(field), field);
  const sessions = behaviour.slice(behaviour.indexOf("export function NewSessionSettings"), behaviour.indexOf("export function BehaviourReset"));
  for (const field of ["startHost", "favourites", "switchShortNames"]) assert.match(sessions, new RegExp(field), field);
  // The List layout options stay a plain list, so another layout is one more line.
  assert.match(behaviour, /options=\{\[\n\s+\["status", "By status"\],\n\s+\["grade", "By grade"\],\n/);
});

// ---------- folded by default, remembered ----------

test("H3 fold: every group starts folded, the first one too", () => {
  const store = g.createSettingsOpenStore(memoryStorage());
  for (const id of IDS) assert.equal(store.snapshot()[id], false, id);
  const none = g.createSettingsOpenStore(null);
  for (const id of IDS) assert.equal(none.snapshot()[id], false, id);
});

test("H3 fold: an opened group stays open on this device, the others stay folded", () => {
  const storage = memoryStorage();
  const store = g.createSettingsOpenStore(storage);
  let calls = 0;
  store.subscribe(() => calls++);
  store.toggle("look");
  assert.equal(store.snapshot().look, true);
  assert.equal(calls, 1);
  const again = g.createSettingsOpenStore(storage);
  assert.equal(again.snapshot().look, true);
  for (const id of IDS.filter((id) => id !== "look")) assert.equal(again.snapshot()[id], false, id);
  again.toggle("look");
  assert.equal(g.createSettingsOpenStore(storage).snapshot().look, false);
  // Its own key: section and grade folding are not touched.
  assert.deepEqual([...storage.data.keys()], ["session-cockpit.settings-open"]);
});

test("H3 fold: a broken or strange stored value means folded", () => {
  for (const raw of ["not json", "[]", '{"look":"yes","colours":1,"unknown":true}', "null"]) {
    const store = g.createSettingsOpenStore(memoryStorage({ "session-cockpit.settings-open": raw }));
    for (const id of IDS) assert.equal(store.snapshot()[id], false, raw + " " + id);
    assert.equal("unknown" in store.snapshot(), false);
  }
  const throwing = { getItem() { throw new Error("no"); }, setItem() { throw new Error("no"); } };
  const store = g.createSettingsOpenStore(throwing);
  store.toggle("layout");
  assert.equal(store.snapshot().layout, true);
});

test("H3 page: the header shows ▸ folded and ▾ open, the summary only while folded; switches stay switches", () => {
  const group = controls.slice(controls.indexOf("export function SettingsGroup"));
  assert.match(group, /open \? "▾" : "▸"/);
  assert.match(group, /accessibilityState=\{\{ expanded: open \}\}/);
  assert.match(group, /\{open \? null : \(\n\s+<Text numberOfLines=\{1\}/);
  assert.match(controls, /accessibilityRole="switch"/);
  // Opening and folding goes through the remembered store; a folded group draws nothing inside.
  assert.match(page, /onToggle=\{\(\) => settingsOpenStore\.toggle\(group\.id\)\}/);
  assert.match(page, /open=\{openGroups\[group\.id\]\}/);
  assert.match(page, /\{openGroups\[group\.id\] \? content\(group\.id\) : null\}/);
});

// ---------- every setting still there and saved the same way ----------

test("H3 page: every setting from before is still on the page", () => {
  const look = [
    /bandColor: \{ \.\.\.look\.bandColor, \[section\]: value \}/,
    /\["waiting", "working", "parked"\] as const\)\.map/,
    /bandShape: value/,
    /bandWidth: value/,
    /bandText: value/,
    /rowText: value/,
    /spacing: value/,
    /gradeColor: \{ \.\.\.look\.gradeColor, \[grade\]: value \}/,
    /row: \{ \.\.\.look\.row, folder: on \}/,
    /row: \{ \.\.\.look\.row, computer: on \}/,
    /row: \{ \.\.\.look\.row, agent: on \}/,
    /row: \{ \.\.\.look\.row, waitingTime: on \}/,
    /row: \{ \.\.\.look\.row, reason: on \}/,
    /countLine: on/,
    /change\(defaultLook\(\)\)/,
  ];
  for (const pattern of look) assert.match(page, pattern);
  const behaviourFields = [
    /set\(\{ listLayout: value \}\)/,
    /set\(\{ waitingOrder: value \}\)/,
    /set\(\{ showWorking: on \}\)/,
    /set\(\{ foldOnClick: on \}\)/,
    /set\(\{ computers: value \}\)/,
    /set\(\{ gradeKeys: on \}\)/,
    /set\(\{ newKey: on \}\)/,
    /set\(\{ parkKey: on \}\)/,
    /waitingWarning: value/,
    /favourites: \{ \.\.\.behaviour\.favourites, server \}/,
    /favourites: \{ \.\.\.behaviour\.favourites, mac \}/,
    /set\(\{ startHost: value \}\)/,
    /switchShortNames\(behaviour, on\)/,
    /resetBehaviour\(behaviour\)/,
  ];
  for (const pattern of behaviourFields) assert.match(behaviour, pattern);
  assert.match(categories, /export function CategorySettings/);
  assert.match(categories, /<FolderCategories /);
  // The group titles replace the old big headings.
  assert.doesNotMatch(behaviour, />Behaviour</);
  assert.doesNotMatch(categories, />Categories</);
});

test("H3 page: changes are saved where they were saved before", () => {
  assert.match(page, /settingsCache\.saveLook\(put, next\)/);
  assert.match(page, /settingsCache\.saveBehaviour\(put, next\)/);
  assert.match(page, /settingsCache\.saveCategories\(put, next\)/);
  assert.match(page, /const behaviourProps = \{ theme, behaviour, onChange: changeBehaviour \}/);
  assert.match(page, /<CategorySettings theme=\{theme\} categories=\{categories\} onChange=\{changeCategories\} \/>/);
  assert.match(page, /useRpc\(setSettingsRpc\)/);
});
