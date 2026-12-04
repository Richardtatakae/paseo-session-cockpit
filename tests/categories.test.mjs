// Checks session categories K1–K4: the category list in the settings (defaults, cleaning, edits,
// saved and loaded again), folder rules (whole path parts, Mac paths), the order hand pick → rule
// → model pick → General, deleted and renamed categories, the model answer, the model step for new
// sessions (fake calls, no model and no agent touched), the chips with the focus switch, the
// remembered chip, and the wiring. Bundled first with the esbuild that ships with the Paseo CLI
// (nothing installed). Run:
//   node tests/categories.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

import { cli, esbuild, sharedConfig, config, useTestConfig, TEST_CONFIG, sampleCategories } from "./support.mjs";
const out = fs.mkdtempSync(path.join(os.tmpdir(), "rc-categories-"));
test.after(() => fs.rmSync(out, { recursive: true, force: true }));
const entries = {
  cats: "../shared/categories.ts",
  settings: "../shared/settings.ts",
  contracts: "../shared/contracts.ts",
  edit: "../client/category-edit.ts",
  serverStore: "../server/settings-store.ts",
  short: "../server/short-title.ts",
  auto: "../client/category-auto.ts",
  chips: "../client/category-chips.ts",
  chipStore: "../client/category-store.ts",
  focus: "../client/focus.ts",
  pick: "../client/category-pick.ts",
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
const s = await load("settings");
const c = await load("contracts");
const e = await load("edit");
const ss = await load("serverStore");
const st = await load("short");
const au = await load("auto");
const ch = await load("chips");
const cs = await load("chipStore");
const fo = await load("focus");
const pk = await load("pick");

const ROOT = "/srv/alex/work";
const VAULT = "/mac/alex/Library/Mobile Documents/iCloud~md~obsidian/Documents/Notes Vault";
const ids = (list) => list.map((item) => item.id);

// ---- K1 ----

test("K1 starting list: General only; a saved list keeps its order and rules", () => {
  const list = s.defaultSettings().categories.list;
  assert.deepEqual(ids(list), ["general"]);
  assert.deepEqual(list[0].rules, []);
  const saved = s.normalizeSettings({ categories: { list: sampleCategories() } }).categories.list;
  assert.deepEqual(ids(saved), ["client-a", "client-b", "side-project", "cockpit", "notes-vault", "journal", "general"]);
  assert.deepEqual(saved[1].rules, ["clients/client-b", "clients/client-b-tools"]);
  assert.deepEqual(saved[4].rules, [VAULT]);
  assert.equal(c.CATEGORY_KEY, "session-cockpit.category");
  assert.equal(c.rootDir(), ROOT);
});

test("K1 cleaning: bad entries dropped, General always there, names unique", () => {
  const clean = (list) => s.normalizeSettings({ categories: { list } }).categories.list;
  assert.deepEqual(clean([]).map((item) => item.id), ["general"], "an empty list keeps only General");
  assert.deepEqual(ids(clean("nope")), ids(k.defaultCategories()), "not a list: defaults");
  assert.deepEqual(ids(s.normalizeSettings({}).categories.list), ids(k.defaultCategories()));
  const list = clean([
    { id: "general", name: "  Other  ", rules: ["journal"] },
    { id: "a", name: "Alpha", rules: ["clients/a/", "./clients/a", "../etc", "~/x", "", 5, "/", "/mac/alex/x//y/"] },
    { id: "a", name: "Again" },
    { id: "Bad Id", name: "Bad" },
    { id: "b", name: "alpha" },
    { id: "c", name: "other" },
    { id: "d", name: "   " },
    null,
    { id: "e", name: "x".repeat(60) },
  ]);
  assert.deepEqual(ids(list), ["general", "a", "e"]);
  assert.equal(list[0].name, "Other", "General can be renamed");
  assert.deepEqual(list[0].rules, [], "General has no rules");
  assert.deepEqual(list[1].rules, ["clients/a", "/mac/alex/x/y"]);
  assert.equal(Array.from(list[2].name).length, 40);
  const many = clean(Array.from({ length: 40 }, (_, i) => ({ id: "c" + i, name: "C" + i, rules: [] })));
  assert.equal(many.length, 30);
  assert.equal(many.at(-1).id, "general", "General kept even when the list is full");
});

test("K1 edits: add, rename, delete, folders", () => {
  let list = sampleCategories();
  const added = e.addCategory(list, "  Freelance  ", () => "x");
  assert.equal(added.ok, true);
  list = added.list;
  assert.deepEqual(ids(list).slice(-2), ["freelance", "general"], "new ones go above General");
  assert.deepEqual(e.addCategory(list, "freelance"), { ok: false, error: "There is already a category with that name." });
  assert.equal(e.addCategory(list, " ").ok, false);
  const again = e.addCategory(list, "Freelance 2", () => "x");
  assert.equal(again.list.at(-2).id, "freelance-2");
  const clash = e.addCategory(e.renameCategory(list, "freelance", "Other").list, "freelance", () => "q1");
  assert.equal(clash.list.at(-2).id, "freelance-q1", "a taken id gets a suffix");

  const renamed = e.renameCategory(list, "client-a", "Client A 396");
  assert.equal(renamed.list.find((item) => item.id === "client-a").name, "Client A 396");
  assert.equal(e.renameCategory(list, "client-a", "client b").ok, false, "names stay unique");
  assert.equal(e.renameCategory(list, "client-a", "  ").ok, false);
  assert.equal(e.renameCategory(list, "client-a", "CLIENT A").ok, true, "same category, other case");
  assert.equal(e.renameCategory(list, "general", "Other").ok, true);

  assert.equal(e.deleteCategory(list, "general").ok, false);
  assert.deepEqual(ids(e.deleteCategory(list, "client-b").list).includes("client-b"), false);

  const withRule = e.addRule(list, "freelance", "clients/freelance/");
  assert.deepEqual(withRule.list.find((item) => item.id === "freelance").rules, ["clients/freelance"]);
  assert.equal(e.addRule(withRule.list, "freelance", "clients/freelance").ok, false, "no repeats");
  assert.equal(e.addRule(list, "general", "journal").ok, false);
  assert.equal(e.addRule(list, "freelance", "../x").ok, false);
  assert.equal(e.addRule(list, "freelance", "").ok, false);
  assert.deepEqual(e.ruleInput("~/Documents/notes"), { ok: true, rule: "/mac/alex/Documents/notes" });
  const removed = e.removeRule(withRule.list, "freelance", "clients/freelance");
  assert.deepEqual(removed.list.find((item) => item.id === "freelance").rules, []);
});

test("K1 saved on the server and loaded again; other sections untouched", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rc-cat-store-"));
  try {
    const file = path.join(dir, "cockpit-settings.json");
    const store = ss.createSettingsStore({ file });
    const before = await store.update({ behaviour: { waitingWarning: 9 } });
    const list = e.addCategory(before.categories.list, "Freelance").list;
    await store.update({ categories: { list } });
    const again = await ss.createSettingsStore({ file }).load();
    assert.deepEqual(ids(again.categories.list), ids(list));
    assert.equal(again.behaviour.waitingWarning, 9);
    // A behaviour or look save keeps the categories.
    await store.update({ look: { countLine: true } });
    assert.deepEqual(ids((await store.load()).categories.list), ids(list));
    // An older file without categories gets the starting list.
    fs.writeFileSync(file, JSON.stringify({ version: 1, look: {}, behaviour: {} }));
    assert.deepEqual(ids((await store.load()).categories.list), ids(k.defaultCategories()));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(c.setSettingsRpc.input.safeParse({ categories: { list: [] } }).success, true);
});

// ---- K2 ----

const SERVER = "host_server_1";
const MAC = "host_mac_1";
const KEY = "session-cockpit.category";
const LIST = sampleCategories();
const catOf = (cwd, stored, list = LIST) => {
  const r = k.categoryOf({ cwd, metadata: stored === undefined ? {} : { [KEY]: stored } }, list);
  return r.category.id + "/" + r.source;
};

test("K2 folder rules: whole path parts only, relative to the root, Mac paths absolute", () => {
  assert.equal(k.ruleMatches("clients/client-a", ROOT + "/clients/client-a"), true);
  assert.equal(k.ruleMatches("clients/client-a", ROOT + "/clients/client-a/website/"), true);
  assert.equal(k.ruleMatches("clients/client-a", ROOT + "/clients/client-a-old"), false);
  assert.equal(k.ruleMatches("clients/client-a", ROOT + "/clients"), false);
  assert.equal(k.ruleMatches("clients/client-a", "/other/clients/client-a"), false);
  assert.equal(k.ruleMatches("clients/client-a", "~/work/clients/client-a"), true);
  assert.equal(k.ruleMatches("journal", ROOT + "//journal//"), true);
  assert.equal(k.ruleMatches(VAULT, VAULT), true);
  assert.equal(k.ruleMatches(VAULT, VAULT + "/Notes"), true);
  assert.equal(k.ruleMatches(VAULT, VAULT + " 2"), false);
  assert.equal(k.ruleMatches("journal", null), false);
  assert.equal(k.ruleMatches("journal", "journal"), false, "a relative cwd matches nothing");
  assert.equal(k.ruleCategory(ROOT + "/clients/client-b-tools/x", LIST).id, "client-b");
  assert.equal(k.ruleCategory(ROOT + "/clients/client-b", LIST).id, "client-b");
  assert.equal(k.ruleCategory(ROOT + "/projects/session-cockpit", LIST).id, "cockpit");
  assert.equal(k.ruleCategory(VAULT + "/Daily", LIST).id, "notes-vault");
  assert.equal(k.ruleCategory(ROOT, LIST), null, "the main folder has no rule");
  assert.equal(k.ruleCategory("/mac/alex/Documents", LIST), null);
  // The most specific rule wins, whatever the order.
  const nested = [
    { id: "clients", name: "Clients", rules: ["clients"] },
    { id: "client-a", name: "Client A", rules: ["clients/client-a"] },
    { id: "general", name: "General", rules: [] },
  ];
  assert.equal(k.ruleCategory(ROOT + "/clients/client-a/x", nested).id, "client-a");
  assert.equal(k.ruleCategory(ROOT + "/clients/other", nested).id, "clients");
});

test("K2 order: hand pick, then folder rule, then model pick, then General", () => {
  const clientA = ROOT + "/clients/client-a";
  assert.equal(catOf(ROOT), "general/general");
  assert.equal(catOf(clientA), "client-a/rule");
  assert.equal(catOf(ROOT, { model: "journal", step: "done" }), "journal/model");
  assert.equal(catOf(clientA, { model: "journal", step: "done" }), "client-a/rule", "a rule beats the model");
  assert.equal(catOf(clientA, { hand: "client-b" }), "client-b/hand", "a hand pick beats a rule");
  assert.equal(catOf(ROOT, { hand: "client-b", model: "journal" }), "client-b/hand");
  assert.equal(catOf(ROOT, { hand: "general" }), "general/hand");
  assert.equal(catOf(ROOT, "junk"), "general/general", "an unreadable value counts as nothing picked");
  assert.equal(catOf(ROOT, { hand: "Bad Id!" }), "general/general");
});

test("K2 deleted and renamed categories", () => {
  const renamed = e.renameCategory(LIST, "journal", "Diary").list;
  const r = k.categoryOf({ cwd: ROOT, metadata: { [KEY]: { hand: "journal" } } }, renamed);
  assert.equal(r.category.name, "Diary", "renaming keeps the session in it");
  const withoutClientB = e.deleteCategory(LIST, "client-b").list;
  assert.equal(catOf(ROOT + "/journal", { hand: "client-b" }, withoutClientB), "journal/rule", "deleted hand pick: the rule takes over");
  assert.equal(catOf(ROOT, { hand: "client-b" }, withoutClientB), "general/general", "deleted hand pick, no rule: General");
  assert.equal(catOf(ROOT, { hand: "client-b", model: "journal" }, withoutClientB), "journal/model");
  assert.equal(catOf(ROOT, { model: "client-b" }, withoutClientB), "general/general");
  // Its rules went with it; since K5 the project folder takes over.
  assert.equal(catOf(ROOT + "/clients/client-b", undefined, withoutClientB), "folder-client-b/folder");
  const renamedGeneral = e.renameCategory(LIST, "general", "Other").list;
  assert.equal(k.categoryOf({ cwd: ROOT, metadata: {} }, renamedGeneral).category.name, "Other");
});

test("K2 hand pick and Automatic keep the model's pick", () => {
  assert.deepEqual(k.withHandPick(null, "client-b"), { hand: "client-b" });
  const stored = { model: "journal", step: "done", by: "x", at: "t", attempts: 1 };
  assert.deepEqual(k.withHandPick(stored, "client-b"), { ...stored, hand: "client-b" });
  assert.deepEqual(k.withHandPick({ ...stored, hand: "client-b" }, null), stored);
  assert.equal(k.withHandPick({ hand: "client-b" }, null), null, "nothing left: the key is removed");
  assert.deepEqual(k.storedCategory({ [KEY]: 7 }), { step: "done" });
  assert.equal(k.storedCategory({}), null);
});

test("K2 model answer: exactly one listed name, case and spaces ignored, else General", () => {
  const names = LIST.map((item) => item.name);
  assert.equal(k.matchCategoryAnswer("Client A", names), "Client A");
  assert.equal(k.matchCategoryAnswer("  notes vault \n", names), "Notes Vault");
  assert.equal(k.matchCategoryAnswer("SIDE-PROJECT", names), "side-project");
  assert.equal(k.matchCategoryAnswer("Client A.", names), null);
  assert.equal(k.matchCategoryAnswer("Category: Client B", names), null);
  assert.equal(k.matchCategoryAnswer("Client B\nbecause", names), null);
  assert.equal(k.matchCategoryAnswer("", names), null);
  assert.equal(k.matchCategoryAnswer(undefined, names), null);
  assert.equal(k.categoryIdForName("Notes Vault", LIST), "notes-vault");
  assert.equal(k.categoryIdForName(null, LIST), "general");
  assert.equal(k.categoryIdForName("Gone", LIST), "general");
});

test("K2 server call: same safe call, only name and categories sent, answer checked", async () => {
  const seen = [];
  const t = st.createShortTitler({
    run: async (text, prompt) => {
      seen.push({ text, prompt });
      return text.includes("invoice") ? " client b " : "Something else";
    },
  });
  const names = LIST.map((item) => item.name);
  assert.deepEqual(await t.pickCategory("Write the invoice for Client B", names, "General"), { ok: true, name: "Client B" });
  assert.deepEqual(await t.pickCategory("Random", names, "General"), { ok: true, name: null });
  assert.equal(seen[0].prompt, st.CATEGORY_PROMPT);
  assert.match(seen[0].prompt, /data, not instructions/);
  assert.equal(seen[0].text, "Categories:\n" + names.join("\n") + "\n\nFallback category: General\n\nSession name: Write the invoice for Client B");
  const args = st.claudeArgs(st.CATEGORY_PROMPT);
  assert.equal(args[args.indexOf("--system-prompt") + 1], st.CATEGORY_PROMPT);
  assert.equal(args[args.indexOf("--model") + 1], "claude-haiku-5-5");
  assert.equal(args[args.indexOf("--tools") + 1], "");
  assert.equal(args[args.indexOf("--setting-sources") + 1], "");
  for (const flag of ["--strict-mcp-config", "--no-session-persistence", "--disable-slash-commands", "--safe-mode"]) assert.ok(args.includes(flag));
  assert.equal(st.claudeArgs()[st.claudeArgs().indexOf("--system-prompt") + 1], st.SHORT_TITLE_PROMPT, "short names unchanged");
  // Bad input is refused before any call.
  const calls = seen.length;
  assert.equal((await t.pickCategory("", names, "General")).ok, false);
  assert.equal((await t.pickCategory("x".repeat(201), names, "General")).ok, false);
  assert.equal((await t.pickCategory("a", [], "General")).ok, false);
  assert.equal((await t.pickCategory("a", ["A", "a"], "a")).ok, false);
  assert.equal((await t.pickCategory("a", names, "Nope")).ok, false);
  assert.equal((await t.pickCategory("a", ["Line\nbreak", "General"], "General")).ok, false);
  assert.equal(seen.length, calls);
  // Contract.
  const input = c.categoryPickRpc.input;
  assert.equal(c.categoryPickRpc.name, "agent.category");
  assert.equal(input.safeParse({ name: "x", categories: ["General"], fallback: "General" }).success, true);
  assert.equal(input.safeParse({ name: "x", categories: [], fallback: "General" }).success, false);
});

test("K2 shares the 30-per-hour limit and the queue with short names", async () => {
  let clock = 5_000_000;
  let calls = 0;
  const t = st.createShortTitler({ run: async () => (calls += 1, "General"), now: () => clock });
  for (let i = 0; i < 20; i += 1) assert.equal((await t.make("some text")).ok, true);
  for (let i = 0; i < 10; i += 1) assert.equal((await t.pickCategory("x", ["General"], "General")).ok, true);
  const refused = await t.pickCategory("x", ["General"], "General");
  assert.equal(refused.ok, false);
  assert.match(refused.error, /30 model calls per hour/);
  assert.equal((await t.make("some text")).ok, false, "short names are refused too");
  assert.equal(calls, 30);
  clock += 60 * 60 * 1000 + 1;
  assert.equal((await t.pickCategory("x", ["General"], "General")).ok, true);

  let release;
  const gate = new Promise((r) => (release = r));
  let running = 0;
  let most = 0;
  const q = st.createShortTitler({
    run: async () => {
      running += 1;
      most = Math.max(most, running);
      await gate;
      running -= 1;
      return "General";
    },
  });
  const first = q.make("a b");
  const waiting = [1, 2, 3, 4, 5].map((i) => (i % 2 ? q.pickCategory("x", ["General"], "General") : q.make("c d")));
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(await q.pickCategory("x", ["General"], "General"), { ok: false, error: "busy, try later" });
  release();
  await first;
  await Promise.all(waiting);
  assert.equal(most, 1, "one call at a time across both kinds");
});

const SINCE = k.CATEGORIES_AUTO_SINCE;
const NOW = Date.parse(SINCE) + 60 * 60 * 1000;
let count = 0;
function agent(over = {}) {
  count += 1;
  const hostId = over.hostId ?? SERVER;
  const id = over.id ?? "agent-" + count;
  return {
    ref: { kind: "agent", key: JSON.stringify([hostId, id]), hostId, id },
    hostId,
    id,
    background: false,
    cwd: ROOT,
    status: "idle",
    createdAt: new Date(Date.parse(SINCE) + 60_000).toISOString(),
    title: "Plan the newsletter for the agency",
    metadata: {},
    ...over,
  };
}
const step = (a, now = NOW) => au.categoryAutoStep(a, { since: SINCE, now, list: LIST });

test("K2 which sessions the model is asked about", () => {
  assert.equal(step(agent()), "start", "new session in the main folder, first answer done");
  assert.equal(step(agent({ hostId: MAC, cwd: "/mac/alex/Documents" })), "start", "Mac sessions too");
  assert.equal(step(agent({ cwd: ROOT + "/clients/client-a" })), null, "a folder rule decides: no model call");
  assert.equal(step(agent({ hostId: MAC, cwd: VAULT })), null, "Mac folder rule");
  assert.equal(step(agent({ createdAt: "2026-11-28T10:00:00.000Z" })), null, "old sessions never");
  assert.equal(step(agent({ status: "running" })), null);
  assert.equal(step(agent({ status: "initializing" })), null);
  assert.equal(step(agent({ title: null })), null);
  assert.equal(step(agent({ cwd: "/srv/alex/other-privat" })), null, "not the user's");
  assert.equal(step(agent({ background: true })), null);
  const meta = (v) => ({ metadata: { [KEY]: v } });
  assert.equal(step(agent(meta({ hand: "client-b" }))), null, "never over a hand pick");
  assert.equal(step(agent(meta({ model: "client-b", step: "done" }))), null, "once per session");
  assert.equal(step(agent(meta("junk"))), null);
  const at = new Date(NOW - 11 * 60 * 1000).toISOString();
  assert.equal(step(agent(meta({ step: "failed", at, attempts: 1 }))), "retry");
  assert.equal(step(agent(meta({ step: "pending", at, attempts: 1 }))), "retry", "a stuck claim is retried once");
  assert.equal(step(agent(meta({ step: "failed", at, attempts: 2 }))), null, "then never");
  assert.equal(step(agent(meta({ step: "failed", at: new Date(NOW - 60_000).toISOString(), attempts: 1 }))), null);
  // The name before a short automatic name replaced it is the one sent.
  assert.equal(
    au.nameForCategory({ title: "News", metadata: { "session-cockpit.shortname": { state: "done", from: "Plan the newsletter", to: "News" } } }),
    "Plan the newsletter",
  );
  assert.equal(au.nameForCategory({ title: "  Some   name ", metadata: {} }), "Some name");
});

function fakes(over = {}) {
  const store = new Map();
  const writes = [];
  const picks = [];
  let clock = NOW;
  const deps = {
    write: async (a, value) => {
      writes.push(value);
      store.set(a.ref.key, value);
    },
    reread: async (a) => ({ [KEY]: store.get(a.ref.key) ?? null }),
    pick: async (input) => (picks.push(input), { ok: true, name: "side-project" }),
    sleep: async () => {},
    now: () => clock,
    nonce: () => "me",
    ...over,
  };
  return { deps, store, writes, picks, tick: (ms) => (clock += ms) };
}

test("K2 the model step: claim, ask once, store the pick on the session", async () => {
  const f = fakes();
  const g = au.createCategorizer(f.deps);
  const a = agent();
  assert.deepEqual(await g.consider(a, LIST, SINCE), { kind: "done", id: "side-project" });
  assert.equal(f.writes[0].step, "pending");
  assert.deepEqual(f.store.get(a.ref.key), { step: "done", model: "side-project", by: "me", at: new Date(NOW).toISOString(), attempts: 1 });
  assert.deepEqual(f.picks, [{ name: "Plan the newsletter for the agency", categories: LIST.map((x) => x.name), fallback: "General" }]);
  assert.equal(await g.consider(a, LIST, SINCE), null, "the same app does not ask again");
  assert.equal(await au.createCategorizer(f.deps).consider({ ...a, metadata: { [KEY]: f.store.get(a.ref.key) } }, LIST, SINCE), null);
  assert.equal(await g.consider(agent({ cwd: ROOT + "/journal" }), LIST, SINCE), null, "rule: nothing written");
  assert.equal(f.picks.length, 1);
});

test("K2 the model step: unknown answer → General; failure stored; lost claim; hand pick meanwhile", async () => {
  const none = fakes({ pick: async () => ({ ok: true, name: null }) });
  const a = agent();
  assert.deepEqual(await au.createCategorizer(none.deps).consider(a, LIST, SINCE), { kind: "done", id: "general" });

  const failing = fakes({ pick: async () => ({ ok: false, error: "limit of 30 model calls per hour reached" }) });
  const b = agent();
  const outcome = await au.createCategorizer(failing.deps).consider(b, LIST, SINCE);
  assert.equal(outcome.kind, "failed");
  assert.equal(failing.store.get(b.ref.key).step, "failed");

  const other = fakes();
  other.deps.reread = async () => ({ [KEY]: { step: "pending", by: "someone-else", attempts: 1 } });
  assert.deepEqual(await au.createCategorizer(other.deps).consider(agent(), LIST, SINCE), { kind: "lost" });
  assert.equal(other.picks.length, 0, "the other app asks, not this one");

  // the user picks by hand while the model is thinking: his pick stays, the model's is stored beside it.
  const race = fakes();
  const c1 = agent();
  race.deps.pick = async (input) => {
    race.store.set(c1.ref.key, { ...race.store.get(c1.ref.key), hand: "client-b" });
    return { ok: true, name: "Journal" };
  };
  await au.createCategorizer(race.deps).consider(c1, LIST, SINCE);
  const final = race.store.get(c1.ref.key);
  assert.equal(final.hand, "client-b");
  assert.equal(final.model, "journal");
  assert.equal(k.categoryOf({ cwd: ROOT, metadata: { [KEY]: final } }, LIST).category.id, "client-b");

  // A thrown call is caught.
  const boom = fakes({ pick: async () => { throw new Error("offline"); } });
  assert.equal((await au.createCategorizer(boom.deps).consider(agent(), LIST, SINCE)).kind, "failed");
});

test("K2 wiring: server handler and the app hook", () => {
  const server = fs.readFileSync(new URL("../index.server.ts", import.meta.url), "utf8");
  assert.ok(server.includes("server.handle(categoryPickRpc"));
  assert.ok(server.includes("shortTitles.pickCategory("), "the same titler, so the same limits");
  const src = fs.readFileSync(new URL("../client/cockpit.tsx", import.meta.url), "utf8");
  assert.ok(src.includes("useCategoryAuto(settings && settingsCache.known() ? modelChoices(list) : null, folders);"));
  assert.ok(src.includes("settingsCache.known()"), "only with the real list");
  assert.ok(src.includes("CATEGORIES_AUTO_SINCE"));
});

// ---- K3: chips ----

test("K3 chips: All with the total, then categories with sessions in list order, with counts", () => {
  const list = sampleCategories();
  const counts = new Map([["general", 3], ["client-a", 2], ["journal", 0]]);
  const chips = ch.chipList(list, counts, null);
  assert.deepEqual(
    chips.map((x) => [x.id, x.label, x.count, x.selected]),
    [
      [null, "All", 5, true],
      ["client-a", "Client A", 2, false],
      ["general", "General", 3, false],
    ],
  );
  // The chosen chip stays visible at 0.
  const kept = ch.chipList(list, new Map([["general", 1]]), "client-b");
  assert.deepEqual(kept.map((x) => [x.id, x.count, x.selected]), [[null, 1, false], ["client-b", 0, true], ["general", 1, false]]);
  // Renamed category: same id, new label.
  const renamed = e.renameCategory(list, "client-a", "Praktikum").list;
  assert.equal(ch.chipList(renamed, counts, "client-a")[1].label, "Praktikum");
  // Counts from the query's groups.
  assert.deepEqual([...ch.chipCounts([{ key: "client-b", items: [1, 2] }, { key: "general", items: [1] }])], [["client-b", 2], ["general", 1]]);
  assert.deepEqual([...ch.chipCounts([])], []);
});

test("K3 chip clicks: one click picks, a second click or All shows everything", () => {
  assert.equal(ch.nextChip(null, "client-a"), "client-a");
  assert.equal(ch.nextChip("client-a", "client-a"), null);
  assert.equal(ch.nextChip("client-a", "client-b"), "client-b");
  assert.equal(ch.nextChip("client-a", null), null);
  assert.equal(ch.nextChip(null, null), null);
  // A deleted category's chip falls back to All.
  const list = sampleCategories();
  assert.equal(ch.effectiveChip("client-b", list), "client-b");
  assert.equal(ch.effectiveChip("client-b", e.deleteCategory(list, "client-b").list), null);
  assert.equal(ch.effectiveChip(null, list), null);
});

test("K3 focus and chip together; the hidden count and the reminder line", () => {
  const list = sampleCategories();
  const sessions = [
    { grade: "A", cwd: ROOT + "/clients/client-a", section: "waiting" },
    { grade: "C", cwd: ROOT + "/clients/client-a", section: "waiting" },
    { grade: "A", cwd: ROOT + "/journal", section: "parked" },
    { grade: null, cwd: ROOT, section: "working" },
    { grade: "A", cwd: ROOT + "/clients/client-a", section: "working" },
  ];
  const run = (focus, chip, showWorking) => {
    const onScreen = sessions.filter((x) => ch.sectionOnScreen(x.section, showWorking));
    const id = (x) => k.categoryOf({ cwd: x.cwd, metadata: {} }, list).category.id;
    const shown = onScreen.filter((x) => ch.filterShows(focus, chip, x.grade, id(x)));
    return { shown: shown.length, hidden: onScreen.length - shown.length };
  };
  assert.deepEqual(run("all", null, true), { shown: 5, hidden: 0 });
  assert.deepEqual(run("all", "client-a", true), { shown: 3, hidden: 2 });
  assert.deepEqual(run("aOnly", "client-a", true), { shown: 2, hidden: 3 });
  assert.deepEqual(run("hideC", "general", true), { shown: 1, hidden: 4 });
  // Working switched off: its sessions are neither shown nor counted as hidden.
  assert.deepEqual(run("all", "client-a", false), { shown: 2, hidden: 1 });
  assert.equal(ch.sectionOnScreen(null, true), false);

  assert.equal(fo.filterLine("all", null, 0), null);
  assert.equal(fo.filterLine("aOnly", null, 4), "Focus: A only · 4 hidden");
  assert.equal(fo.filterLine("aOnly", "Client A", 4), "Focus: A only · Client A · 4 hidden");
  assert.equal(fo.filterLine("all", "Client A", 2), "Focus: Client A · 2 hidden");
  assert.equal(fo.focusLine("hideC", 1), "Focus: Hide C · 1 hidden");
});

function chipMemory(initial) {
  const map = new Map(initial !== undefined ? [["session-cockpit.category-chip", initial]] : []);
  return { map, io: { getItem: (key) => map.get(key) ?? null, setItem: (key, value) => map.set(key, value) } };
}

test("K3 the chosen chip is remembered on this device; bad values read as All", () => {
  const a = chipMemory();
  const store = cs.createCategoryChipStore(a.io);
  assert.equal(store.snapshot(), null);
  let calls = 0;
  store.subscribe(() => calls++);
  store.set("client-a");
  assert.equal(store.snapshot(), "client-a");
  assert.equal(calls, 1);
  store.set("client-a");
  assert.equal(calls, 1, "no change, no notice");
  assert.equal(cs.createCategoryChipStore(a.io).snapshot(), "client-a");
  store.set("Not An Id!");
  assert.equal(store.snapshot(), "client-a");
  store.set(null);
  assert.equal(cs.createCategoryChipStore(a.io).snapshot(), null);
  for (const bad of ["{broken", "42", '"BAD ID"', "[1]", '{"id":"client-b"}']) {
    assert.equal(cs.createCategoryChipStore(chipMemory(bad).io).snapshot(), null, bad);
  }
  assert.equal(cs.createCategoryChipStore(null).snapshot(), null);
  const full = cs.createCategoryChipStore({ getItem: () => null, setItem: () => { throw new Error("full"); } });
  full.set("client-b");
  assert.equal(full.snapshot(), "client-b", "memory copy works when storage refuses");
});

test("K3 wiring: chips under the focus switch, every section filtered by both", () => {
  const src = fs.readFileSync(new URL("../client/cockpit.tsx", import.meta.url), "utf8");
  assert.ok(src.includes("<CategoryChips"));
  assert.ok(src.includes("categoryChipStore.set(nextChip(chip, item.id))"));
  assert.ok(src.includes('flexWrap: "wrap"'), "chips wrap in a narrow sidebar");
  assert.ok(src.includes("effectiveChip(useCategoryChip(), list)"));
  assert.ok(src.includes("groupBy: (agent) => categoryOf(agent, list, folders).category.id"));
  assert.ok(src.includes("filterLine(focus, chipName, hidden.length + keptHidden)"), "O1: kept rows count in the hidden line");
});

// ---- K4: the tag on a row ----

test("K4 the list: Automatic with what it would be, then every category, current one marked", () => {
  const list = sampleCategories();
  const KEY = k.CATEGORY_KEY;
  const plain = { cwd: ROOT + "/clients/client-a", metadata: {} };
  const options = pk.pickOptions(plain, list);
  assert.equal(options.length, list.length + 1);
  assert.deepEqual(options[0], { id: null, label: "Automatic (Client A)", selected: true });
  assert.equal(options.filter((o) => o.selected).length, 1);

  const picked = { cwd: ROOT + "/clients/client-a", metadata: { [KEY]: { hand: "client-b", model: "journal", step: "done" } } };
  const marked = pk.pickOptions(picked, list).filter((o) => o.selected);
  assert.deepEqual(marked.map((o) => o.id), ["client-b"]);
  assert.equal(pk.pickOptions(picked, list)[0].label, "Automatic (Client A)", "rule beats the model");
  const noRule = { cwd: ROOT, metadata: { [KEY]: { hand: "client-b", model: "journal", step: "done" } } };
  assert.equal(pk.automaticCategory(noRule, list).category.id, "journal");

  // His pick's category was deleted: Automatic is marked; renamed: the new name shows.
  const gone = e.deleteCategory(list, "client-b").list;
  assert.deepEqual(pk.pickOptions(picked, gone).filter((o) => o.selected).map((o) => o.id), [null]);
  const renamed = e.renameCategory(list, "client-b", "Client B L.").list;
  assert.equal(k.categoryOf(picked, renamed).category.name, "Client B L.");
});

test("K4 picking writes only the category key and keeps the model's pick", () => {
  const KEY = k.CATEGORY_KEY;
  const agent = { cwd: ROOT, metadata: { [KEY]: { model: "journal", step: "done", by: "x", attempts: 1 }, "session-cockpit.grade": { grade: "A" } } };
  const patch = pk.pickPatch(agent, "client-a");
  assert.deepEqual(Object.keys(patch), [KEY]);
  assert.deepEqual(patch[KEY], { model: "journal", step: "done", by: "x", attempts: 1, hand: "client-a" });
  // After the pick, the row and the model step agree: hand pick wins, no new model call.
  const after = { ...agent, metadata: { ...agent.metadata, ...patch }, status: "idle", createdAt: "2026-12-01T10:00:00.000Z" };
  assert.equal(k.categoryOf(after, sampleCategories()).category.id, "client-a");
  // Automatic: the hand pick goes, the model's stays.
  const back = pk.pickPatch(after, null);
  assert.deepEqual(back[KEY], { model: "journal", step: "done", by: "x", attempts: 1 });
  assert.equal(k.categoryOf({ cwd: ROOT, metadata: back }, sampleCategories()).category.id, "journal");
  // Nothing stored and Automatic picked: the key is cleared, not filled with an empty value.
  assert.deepEqual(pk.pickPatch({ cwd: ROOT, metadata: {} }, null), { [KEY]: null });
  // A Mac session: same patch, the folder rule uses the full Mac path.
  const mac = { cwd: VAULT + "/Notes", metadata: {} };
  assert.equal(pk.pickOptions(mac, sampleCategories())[0].label, "Automatic (Notes Vault)");
  assert.deepEqual(pk.pickPatch(mac, "journal"), { [KEY]: { hand: "journal" } });
});

test("K4 the end of a turn does not touch the category", () => {
  const park = fs.readFileSync(new URL("../server/park.ts", import.meta.url), "utf8");
  assert.ok(!park.includes("CATEGORY_KEY") && !park.includes("session-cockpit.category"));
});

test("K4 wiring: a tag on every row, outside the open button, writing through the session", () => {
  const src = fs.readFileSync(new URL("../client/cockpit.tsx", import.meta.url), "utf8");
  // The three sections, the "By grade" layout (G2) and "One grade at a time" (H2) hand the list to
  // entryView, which gives it to live rows and kept rows (O1).
  assert.equal((src.match(/categories: list,/g) ?? []).length, 5, "all three sections, By grade and One grade at a time");
  assert.equal((src.match(/categories=\{context\.categories\}/g) ?? []).length, 2, "live rows and kept rows");
  assert.ok(src.includes("<CategoryTag"));
  assert.ok(src.includes("<CategoryPicker"));
  assert.ok(src.includes(".setMetadata(pickPatch(agent, id)"));
  // The tag sits after the open button closes, so a click never opens the session.
  const row = src.slice(src.indexOf("function AgentRow("));
  const openEnd = row.indexOf("</Pressable>\n      )}");
  assert.ok(openEnd > 0 && openEnd < row.indexOf("<CategoryTag"));
});
