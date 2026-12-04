// Checks easier sorting K5–K7: project folders as categories (server top level, clients/ and
// projects/ one level down, Mac ~/projects, hidden folders, the main folder, display names), the
// order hand pick → folder rule → project folder → model pick → General, renaming and switching
// off a folder category, the model's choices, "+ New…" on a row (reuse, folder rule only for
// project folders), dropping a row on a chip, and every chip showing while a row is dragged.
// Bundled first with the esbuild that ships with the Paseo CLI (nothing installed). No model and no
// agent is touched. Run:
//   node tests/categories-sorting.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

import { cli, esbuild, sharedConfig, config, useTestConfig, TEST_CONFIG, sampleCategories } from "./support.mjs";
const out = fs.mkdtempSync(path.join(os.tmpdir(), "rc-sorting-"));
test.after(() => fs.rmSync(out, { recursive: true, force: true }));
const entries = {
  cats: "../shared/categories.ts",
  folder: "../shared/folder-categories.ts",
  settings: "../shared/settings.ts",
  edit: "../client/category-edit.ts",
  auto: "../client/category-auto.ts",
  chips: "../client/category-chips.ts",
  pick: "../client/category-pick.ts",
  drag: "../client/drag.ts",
  keys: "../client/keys.ts",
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
const k = await load("cats");
const f = await load("folder");
const s = await load("settings");
const e = await load("edit");
const au = await load("auto");
const ch = await load("chips");
const pk = await load("pick");
const drag = await load("drag");
const keys = await load("keys");

const ROOT = "/srv/alex/work";
const MAC = "/mac/alex";
const KEY = k.CATEGORY_KEY;
const LIST = sampleCategories();
const of = (cwd, stored, list = LIST, folders = {}) => {
  const r = k.categoryOf({ cwd, metadata: stored === undefined ? {} : { [KEY]: stored } }, list, folders);
  return r.category.id + "/" + r.source;
};
const nameOf = (cwd, folders = {}, list = LIST) => k.categoryOf({ cwd, metadata: {} }, list, folders).category.name;
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

// ---- K5: which folder is a category ----

test("K5 server: first folder under work/, one level down inside clients/ and projects/", () => {
  assert.deepEqual(f.projectFolderOf(ROOT + "/garden-club"), { id: "folder-garden-club", name: "Garden Club", rule: "garden-club" });
  assert.equal(f.projectFolderOf(ROOT + "/garden-club/notes/deep/").id, "folder-garden-club", "subfolders belong to it");
  assert.deepEqual(f.projectFolderOf(ROOT + "/clients/foo-bar/x"), { id: "folder-foo-bar", name: "Foo Bar", rule: "clients/foo-bar" });
  assert.deepEqual(f.projectFolderOf(ROOT + "/projects/orchestrator"), { id: "folder-orchestrator", name: "Orchestrator", rule: "projects/orchestrator" });
  assert.equal(f.projectFolderOf(ROOT + "/clients"), null, "directly in clients/: none");
  assert.equal(f.projectFolderOf(ROOT + "/projects/"), null, "directly in projects/: none");
  assert.equal(f.projectFolderOf(ROOT), null, "the main folder: none");
  assert.equal(f.projectFolderOf("~/work/garden-club").id, "folder-garden-club", "~/ is the server home");
  assert.equal(f.projectFolderOf("/srv/alex/other-privat"), null, "outside the user's folder: none");
  assert.equal(f.projectFolderOf("/srv/alex/work-old/x"), null, "whole path parts only");
  assert.equal(f.projectFolderOf(null), null);
  assert.equal(f.projectFolderOf("relative/path"), null);
});

test("K5 hidden folders and _ folders never count", () => {
  for (const cwd of [ROOT + "/.claude", ROOT + "/.claude/skills", ROOT + "/_memory", ROOT + "/_backup/x", ROOT + "/clients/.x", ROOT + "/projects/_old", MAC + "/projects/.cache"]) {
    assert.equal(f.projectFolderOf(cwd), null, cwd);
  }
});

test("K5 Mac: only ~/projects/<name>", () => {
  assert.deepEqual(f.projectFolderOf(MAC + "/projects/my-app/src"), { id: "folder-my-app", name: "My App", rule: MAC + "/projects/my-app" });
  assert.equal(f.projectFolderOf(MAC + "/projects"), null);
  assert.equal(f.projectFolderOf(MAC), null, "the Mac home: none");
  assert.equal(f.projectFolderOf(MAC + "/Documents/notes"), null);
  assert.equal(f.projectFolderOf(MAC + "/Library/Mobile Documents/iCloud~md~obsidian/Documents/Notes Vault"), null);
  // Notes Vault keeps its explicit rule.
  assert.equal(of(MAC + "/Library/Mobile Documents/iCloud~md~obsidian/Documents/Notes Vault"), "notes-vault/rule");
  // The same project folder on the server and the Mac is one category.
  assert.equal(f.projectFolderOf(MAC + "/projects/garden-club").id, f.projectFolderOf(ROOT + "/garden-club").id);
});

test("K5 display names and stable ids", () => {
  assert.equal(f.projectFolderOf(ROOT + "/applications").name, "Applications");
  assert.equal(f.projectFolderOf(ROOT + "/Foo_Bar.v2").name, "Foo Bar V2");
  assert.equal(f.projectFolderOf(ROOT + "/Übungen").id, "folder-uebungen");
  assert.equal(f.projectFolderOf(ROOT + "/Übungen").name, "Uebungen");
  assert.equal(f.projectFolderOf(ROOT + "/side-project").name, "Side Project");
  const long = f.projectFolderOf(ROOT + "/" + "a-very-long-folder-name-that-goes-on-and-on");
  assert.ok(k.isCategoryId(long.id) && long.id.length <= 40 && !long.id.endsWith("-"));
  const odd = f.projectFolderOf(ROOT + "/日本");
  assert.ok(k.isCategoryId(odd.id), "a name without letters a-z still gets a valid id");
  assert.equal(f.projectFolderOf(ROOT + "/日本").id, odd.id, "and always the same one");
  // A list category never takes a folder id.
  assert.ok(!k.newCategoryId("Folder Stuff", []).startsWith("folder-"));
});

// ---- K5: the order ----

test("K5 order: own pick, folder rule, project folder, model pick, General", () => {
  assert.equal(of(ROOT + "/garden-club"), "folder-garden-club/folder", "the Garden Club session, no setup");
  assert.equal(nameOf(ROOT + "/garden-club"), "Garden Club");
  assert.equal(of(ROOT + "/clients/client-a/website"), "client-a/rule", "clients/client-a stays Client A");
  assert.equal(of(ROOT + "/projects/session-cockpit"), "cockpit/rule", "projects/session-cockpit stays Cockpit");
  assert.equal(of(ROOT + "/journal"), "journal/rule");
  assert.equal(of(ROOT + "/side-project/site"), "side-project/rule");
  assert.equal(of(ROOT + "/garden-club", { hand: "client-b" }), "client-b/hand", "his pick beats the folder");
  assert.equal(of(ROOT + "/garden-club", { model: "client-b" }), "folder-garden-club/folder", "the folder beats the model");
  assert.equal(of(ROOT, { model: "client-b" }), "client-b/model", "main folder: model pick as before");
  assert.equal(of(ROOT), "general/general", "main folder, no pick: General");
  assert.equal(of(ROOT + "/clients"), "general/general");
  // Picks can point at a folder category, also from a session elsewhere.
  assert.equal(of(ROOT, { hand: "folder-garden-club" }), "folder-garden-club/hand");
  assert.equal(of(ROOT, { model: "folder-garden-club" }), "folder-garden-club/model");
  assert.equal(of(MAC + "/projects/garden-club"), "folder-garden-club/folder", "Mac rows the same way");
  // A list category with the same name takes the folder's sessions (no name twice).
  const withGarden = e.addCategory(LIST, "garden club", () => "x").list;
  const gardenId = withGarden.find((item) => item.name === "garden club").id;
  assert.equal(of(ROOT + "/garden-club", undefined, withGarden), gardenId + "/folder");
});

test("K5 rename and switch off, stored as changes only", () => {
  const renamed = { "folder-garden-club": { name: "Church" } };
  assert.equal(nameOf(ROOT + "/garden-club", renamed), "Church");
  assert.equal(of(ROOT + "/garden-club", undefined, LIST, renamed), "folder-garden-club/folder", "same id after a rename");
  const off = { "folder-garden-club": { off: true } };
  assert.equal(of(ROOT + "/garden-club", undefined, LIST, off), "general/general", "off: General");
  assert.equal(of(ROOT + "/garden-club", { model: "client-b" }, LIST, off), "client-b/model", "off: the model pick counts");
  assert.equal(of(ROOT, { hand: "folder-garden-club" }, LIST, off), "general/general", "a pick of a switched-off one counts as none");

  // Edits.
  let folders = {};
  let r = e.renameFolderCategory(folders, "folder-garden-club", "  Church  ");
  assert.deepEqual(r, { ok: true, folders: { "folder-garden-club": { name: "Church" } } });
  folders = e.switchFolderCategory(r.folders, "folder-garden-club", false);
  assert.deepEqual(folders, { "folder-garden-club": { name: "Church", off: true } });
  folders = e.switchFolderCategory(folders, "folder-garden-club", true);
  assert.deepEqual(folders, { "folder-garden-club": { name: "Church" } });
  assert.deepEqual(e.renameFolderCategory(folders, "folder-garden-club", "").folders, {}, "empty: back to the folder name");
  assert.deepEqual(e.renameFolderCategory(folders, "folder-garden-club", "Garden Club").folders, {}, "its own name: nothing stored");
  assert.equal(e.renameFolderCategory({}, "folder-a", "Beta", ["beta"]).ok, false, "another folder category's name is refused");
  assert.deepEqual(e.resetFolderCategory({ "folder-a": { off: true }, "folder-b": { name: "B2" } }, "folder-a"), { "folder-b": { name: "B2" } });

  // Saved and loaded: cleaned, and a list-only change keeps them.
  const clean = s.normalizeSettings({
    categories: {
      folders: {
        "folder-garden-club": { name: " Church ", off: true },
        "folder-x": { name: "", off: "yes" },
        "client-b": { name: "Not a folder id" },
        "folder-Bad Id": { off: true },
      },
    },
  }).categories;
  assert.deepEqual(clean.folders, { "folder-garden-club": { name: "Church", off: true } });
  assert.deepEqual(s.normalizeSettings({}).categories.folders, {}, "a file without it: no changes");
  assert.deepEqual(s.normalizeSettings({ categories: { folders: "nope" } }).categories.folders, {});
  const merged = s.mergeSettings(s.normalizeSettings({ categories: { folders: renamed } }), { categories: { list: LIST } });
  assert.deepEqual(merged.categories.folders, renamed);
});

test("K5 settings group: folders with sessions and changed ones, rules of the list excluded", () => {
  assert.equal(e.folderCandidate(ROOT + "/garden-club/x", LIST), "folder-garden-club");
  assert.equal(e.folderCandidate(ROOT + "/clients/client-a", LIST), null, "the list's rule takes it");
  assert.equal(e.folderCandidate(ROOT, LIST), null);
  const items = e.folderItems(
    LIST,
    { "folder-uni": { off: true }, "folder-garden-club": { name: "Church" } },
    new Map([["folder-garden-club", 2], ["folder-knowledge", 1]]),
  );
  assert.deepEqual(
    items.map((x) => [x.id, x.name, x.off, x.count, x.changed]),
    [
      ["folder-garden-club", "Church", false, 2, true],
      ["folder-knowledge", "Knowledge", false, 1, false],
      ["folder-uni", "Uni", true, 0, true],
    ],
  );
  const joined = e.folderItems(LIST, { "folder-knowledge": { name: "journal" } }, new Map([["folder-knowledge", 1]]));
  assert.equal(joined[0].joins, "Journal", "named like a list category: goes there");
});

test("K5 categories in play and the model's choices", () => {
  const ids = ["general", "client-a", "folder-garden-club", "folder-applications", "folder-off", "folder-garden-club"];
  const inPlay = k.categoriesInPlay(LIST, { "folder-off": { off: true } }, ids);
  assert.deepEqual(
    inPlay.map((x) => x.name),
    ["Client A", "Client B", "side-project", "Cockpit", "Notes Vault", "Journal", "Applications", "Garden Club", "General"],
  );
  const many = k.categoriesInPlay(LIST, {}, Array.from({ length: 40 }, (_, i) => "folder-p" + i));
  const choices = au.modelChoices(many);
  assert.equal(choices.length, 30);
  assert.equal(choices.at(-1).id, "general");
  assert.equal(new Set(choices.map((x) => x.name.toLowerCase())).size, 30, "names stay unique");
});

test("K5 the model is asked only when nothing above decides, and may pick a folder category", async () => {
  const since = "2026-11-29T12:30:00.000Z";
  const agent = (cwd, metadata = {}) => ({
    ref: { key: "k-" + cwd },
    hostId: "host_server_1",
    id: "a1",
    background: false,
    cwd,
    status: "idle",
    createdAt: "2026-11-29T13:00:00.000Z",
    title: "Prepare the sermon notes",
    metadata,
  });
  const step = (a, folders = {}) => au.categoryAutoStep(a, { since, now: Date.parse("2026-11-29T14:00:00Z"), list: LIST, folders });
  assert.equal(step(agent(ROOT + "/garden-club")), null, "project folder decides: no model call");
  assert.equal(step(agent(ROOT + "/clients/client-a")), null);
  assert.equal(step(agent(ROOT)), "start", "main folder as before");
  assert.equal(step(agent(ROOT + "/garden-club"), { "folder-garden-club": { off: true } }), "start", "switched off: falls through");
  assert.equal(step({ ...agent(ROOT), createdAt: "2026-11-29T11:56:00.000Z" }), null, "older sessions: never");

  const writes = [];
  let stored = null;
  const asked = [];
  const choices = au.modelChoices(k.categoriesInPlay(LIST, {}, ["folder-garden-club"]));
  const categorizer = au.createCategorizer({
    write: async (_a, value) => {
      stored = value;
      writes.push(value);
    },
    reread: async () => (stored ? { [KEY]: stored } : {}),
    pick: async (input) => {
      asked.push(input);
      return { ok: true, name: "Garden Club" };
    },
    sleep: async () => {},
    now: () => Date.parse("2026-11-29T14:00:00Z"),
    nonce: () => "n1",
  });
  const outcome = await categorizer.consider(agent(ROOT), choices, since, {});
  assert.deepEqual(outcome, { kind: "done", id: "folder-garden-club" });
  assert.ok(asked[0].categories.includes("Garden Club"), "folder categories with sessions are offered");
  assert.equal(asked[0].fallback, "General");
  assert.equal(of(ROOT, stored), "folder-garden-club/model");
});

// ---- K6: "+ New…" on a row ----

test("K6 new category from a row: reuse, rule only for project folders", () => {
  const inPlay = k.categoriesInPlay(LIST, {}, ["folder-garden-club"]);
  assert.deepEqual(e.newFromRow(LIST, inPlay, "   ", ROOT), { kind: "ignore" }, "empty input does nothing");
  assert.deepEqual(e.newFromRow(LIST, inPlay, " client a ", ROOT), { kind: "existing", id: "client-a" }, "existing name, other case");
  assert.deepEqual(e.newFromRow(LIST, inPlay, "GARDEN CLUB", ROOT), { kind: "existing", id: "folder-garden-club" }, "a folder category too");

  const fromFolder = e.newFromRow(LIST, inPlay, "  Church  ", ROOT + "/garden-club/notes", () => "x");
  assert.equal(fromFolder.kind, "new");
  const church = fromFolder.list.find((item) => item.id === fromFolder.id);
  assert.deepEqual(church, { id: "church", name: "Church", rules: ["garden-club"] });
  assert.deepEqual(fromFolder.list.slice(-2).map((x) => x.id), ["church", "general"], "above General");
  // That rule now beats the folder category for every session there.
  assert.equal(of(ROOT + "/garden-club", undefined, fromFolder.list), "church/rule");

  const rule = (cwd) => e.rowRule(cwd, LIST);
  assert.equal(rule(ROOT), null, "main folder: no rule");
  assert.equal(rule(ROOT + "/clients"), null, "bare container: no rule");
  assert.equal(rule(ROOT + "/clients/acme/web"), "clients/acme");
  assert.equal(rule(ROOT + "/clients/client-a"), null, "already Client A's: no second rule");
  assert.equal(rule(MAC), null, "Mac home: no rule");
  assert.equal(rule(MAC + "/projects/app/src"), MAC + "/projects/app");
  assert.equal(rule(MAC + "/Documents/notes"), MAC + "/Documents/notes", "other Mac folders: the session's own folder");
  assert.equal(rule("/srv/alex/other-privat"), null, "elsewhere: none");
  const inMain = e.newFromRow(LIST, inPlay, "Ideas", ROOT, () => "x");
  assert.deepEqual(inMain.list.find((item) => item.id === inMain.id).rules, []);
  // A full list answers in plain words.
  const full = Array.from({ length: 29 }, (_, i) => ({ id: "c" + i, name: "C" + i, rules: [] })).concat([{ id: "general", name: "General", rules: [] }]);
  assert.equal(e.newFromRow(full, full, "One more", ROOT).kind, "error");
});

test("K6 the field does not trigger the list's keys while typing", () => {
  assert.equal(keys.isTypingTarget({ tagName: "input" }), true);
  const src = fs.readFileSync(new URL("../client/cockpit.tsx", import.meta.url), "utf8");
  assert.ok(src.includes("onSubmitEditing={() => onCreate(name)}"));
  assert.ok(src.includes("if (creating) setCreating(false);"), "Escape closes only the field");
  assert.ok(src.includes("editing || creating ? null"), "no drag while typing");
  assert.ok(src.includes("settingsCache.saveCategories(putSettings"), "saved before the pick");
});

// ---- K7: drop on a chip ----

function node(box) {
  const on = new Map();
  return {
    attrs: {},
    style: {},
    on,
    ownerDocument: null,
    addEventListener: (t, fn) => on.set(t, fn),
    removeEventListener: (t) => on.delete(t),
    setAttribute(n, v) { this.attrs[n] = v; },
    removeAttribute(n) { delete this.attrs[n]; },
    contains: () => false,
    getBoundingClientRect: () => box,
  };
}
const overEvent = () => ({ dataTransfer: { dropEffect: "" }, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } });

test("K7 dropping a row on a chip makes that category his own pick", async () => {
  const ref = { kind: "agent", key: "row", hostId: "h", id: "1" };
  const row = node();
  const chip = node();
  const band = node();
  const dropped = [];
  const bandDrops = [];
  const stopRow = drag.attachRowDrag(row, ref, "fixed");
  const stopChip = drag.attachChipDrop(chip, "#123456", (r) => dropped.push(r.key));
  const stopBand = drag.attachBandDrop(band, "parked", (r) => bandDrops.push(r.key));
  assert.equal(row.attrs.draggable, "true", "a row no section takes can still go onto a chip");
  row.on.get("dragstart")({ dataTransfer: { setData() {}, effectAllowed: "" }, stopPropagation() {} });
  // The sections stay as they were: a "fixed" row is not taken there.
  const overBand = overEvent();
  band.on.get("dragover")(overBand);
  assert.equal(overBand.defaultPrevented, false);
  const over = overEvent();
  chip.on.get("dragover")(over);
  assert.equal(over.defaultPrevented, true);
  assert.equal(chip.style.outline, "2px solid #123456", "clear highlight");
  assert.equal(chip.style.transform, "scale(1.12)");
  chip.on.get("drop")({ preventDefault() {} });
  assert.deepEqual(dropped, ["row"]);
  assert.deepEqual(bandDrops, []);
  assert.equal(chip.style.outline, "");
  // The pick written for it: only the category key, as a hand pick next to the model's pick.
  const agent = { cwd: ROOT, metadata: { [KEY]: { model: "journal", step: "done" } } };
  assert.deepEqual(pk.pickPatch(agent, "folder-garden-club"), { [KEY]: { model: "journal", step: "done", hand: "folder-garden-club" } });
  stopRow();
  stopChip();
  stopBand();
  await tick();
});

test("K7 pointer fallback drops on a chip too; waiting rows still go into the sections", async () => {
  const docOn = new Map();
  const doc = {
    body: { style: { cursor: "auto", userSelect: "" } },
    getSelection: () => ({ removeAllRanges() {} }),
    addEventListener: (type, fn, capture) => docOn.set(type + (capture ? ":c" : ""), fn),
    removeEventListener: (type, fn, capture) => { if (docOn.get(type + (capture ? ":c" : "")) === fn) docOn.delete(type + (capture ? ":c" : "")); },
    fire(type, event) { docOn.get(type + ":c")?.(event); },
  };
  const at = (box) => Object.assign(node(box), { ownerDocument: doc });
  const ref = { kind: "agent", key: "row2", hostId: "h", id: "2" };
  const row = at({ left: 0, top: 100, right: 200, bottom: 120 });
  const chip = at({ left: 0, top: 0, right: 60, bottom: 20 });
  const parked = at({ left: 0, top: 200, right: 200, bottom: 260 });
  const chipDrops = [];
  const parkDrops = [];
  const stopRow = drag.attachRowDrag(row, ref, "waiting");
  const stopChip = drag.attachChipDrop(chip, "red", (r) => chipDrops.push(r.key));
  const stopParked = drag.attachBandDrop(parked, "parked", (r, from) => parkDrops.push([r.key, from]));
  const p = (x, y) => ({ pointerId: 1, pointerType: "mouse", button: 0, buttons: 1, clientX: x, clientY: y });
  row.on.get("pointerdown")(p(10, 110));
  doc.fire("pointermove", p(10, 60));
  doc.fire("pointermove", p(20, 10));
  assert.equal(chip.style.outline, "2px solid red");
  doc.fire("pointerup", p(20, 10));
  assert.deepEqual(chipDrops, ["row2"]);
  // Into a section exactly as before.
  row.on.get("pointerdown")(p(10, 110));
  doc.fire("pointermove", p(10, 150));
  doc.fire("pointermove", p(10, 230));
  doc.fire("pointerup", p(10, 230));
  assert.deepEqual(parkDrops, [["row2", "waiting"]]);
  stopRow();
  stopChip();
  stopParked();
  await tick();
});

test("K7 every category shows as a chip while a row is dragged; All takes nothing", async () => {
  const list = k.categoriesInPlay(LIST, {}, ["folder-garden-club"]);
  const counts = new Map([["client-a", 2]]);
  assert.deepEqual(ch.chipList(list, counts, null).map((x) => x.id), [null, "client-a"], "normally only with sessions");
  const all = ch.chipList(list, counts, null, true);
  assert.deepEqual(all.map((x) => x.id), [null, ...list.map((x) => x.id)], "while dragging: all, also empty ones");
  assert.equal(all.find((x) => x.id === "folder-garden-club").count, 0);
  assert.equal(ch.chipTakesDrop(all[0]), false, "All is not a drop target");
  assert.equal(ch.chipTakesDrop(all[1]), true);

  // The drag state the chip row listens to, told a moment after the drag starts and ends.
  const heard = [];
  const stop = drag.subscribeDragging(() => heard.push(drag.isDragging()));
  const ref = { kind: "agent", key: "row3", hostId: "h", id: "3" };
  const row = node();
  const stopRow = drag.attachRowDrag(row, ref, "parked");
  row.on.get("dragstart")({ dataTransfer: { setData() {}, effectAllowed: "" }, stopPropagation() {} });
  assert.equal(drag.isDragging(), false, "not inside dragstart");
  await tick();
  assert.equal(drag.isDragging(), true);
  row.on.get("dragend")({});
  await tick();
  assert.equal(drag.isDragging(), false);
  assert.deepEqual(heard, [true, false]);
  stopRow();
  stop();

  const src = fs.readFileSync(new URL("../client/cockpit.tsx", import.meta.url), "utf8");
  assert.ok(src.includes("const counts = chipCounts(byCategory);"));
  assert.ok(src.includes("chipList(list, counts, chip, dragging)"), "O1: kept rows of a computer not connected count too");
  assert.ok(src.includes("if (chips.length <= 1 && !dragging) return null;"));
  assert.ok(src.includes("attachChipDrop(node.current, color, (reference) => shownPick.get(reference.key)?.(id))"));
});
