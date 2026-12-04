// Checks the behaviour settings F1–F6 and the Mac sessions in the list: defaults and fallback,
// the three waiting orders, the waiting warning, favourites (ranking, matching, typed input),
// the computer for new sessions, the host filter, the fold memory and the key switches.
// Bundled first with the esbuild that ships with the Paseo CLI (nothing installed). Run:
//   node tests/behaviour.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

import { cli, esbuild, sharedConfig, config, useTestConfig, TEST_CONFIG } from "./support.mjs";
const temps = [];
const out = fs.mkdtempSync(path.join(os.tmpdir(), "rc-behaviour-"));
temps.push(out);
const entries = {
  settings: "../shared/settings.ts",
  model: "../client/model.ts",
  launcher: "../client/launcher-model.ts",
  favourites: "../client/favourites.ts",
  look: "../client/look.ts",
  hosts: "../client/hosts.ts",
  cache: "../client/settings-store.ts",
  fold: "../client/fold-store.ts",
  keys: "../client/keys.ts",
  band: "../client/band.ts",
};
// React and React Native are not installed here. The hooks are skipped; keys.ts only needs
// Platform, which is set to "web" so the key listeners install on a fake document.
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
const s = await load("settings");
const m = await load("model");
const l = await load("launcher");
const f = await load("favourites");
const look = await load("look");
const h = await load("hosts");
const c = await load("cache");
const fold = await load("fold");
const keys = await load("keys");
const band_ = await load("band");

const SERVER = "host_server_1";
const MAC = "host_mac_1";
const ROOT = "/srv/alex/work";

let n = 0;
function agent(over) {
  n += 1;
  const id = over.id ?? "a" + n;
  const hostId = over.hostId ?? SERVER;
  return {
    ref: { kind: "agent", key: hostId + ":" + id, hostId, id },
    hostId,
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

test("behaviour defaults, per-field fallback and merge", () => {
  const d = s.defaultBehaviour();
  assert.deepEqual(d, {
    listLayout: "status",
    waitingOrder: "grade",
    showWorking: true,
    foldOnClick: true,
    computers: "both",
    gradeKeys: true,
    newKey: true,
    parkKey: true,
    waitingWarning: 5,
    favourites: { server: [], mac: [] },
    startHost: "last",
    shortNames: true,
    shortNamesSince: s.SHORT_NAMES_DEFAULT_SINCE,
  });
  // A fresh object each time.
  d.favourites.mac.push({ path: "/x", label: "" });
  assert.equal(s.defaultBehaviour().favourites.mac.length, 0);

  const b = s.normalizeSettings({
    behaviour: {
      waitingOrder: "random",
      showWorking: false,
      foldOnClick: "no",
      computers: "mac",
      gradeKeys: false,
      newKey: 1,
      waitingWarning: 2.5,
      startHost: "mac",
      extra: true,
      favourites: {
        server: [
          { path: ROOT + "/clients/", label: "  Clients\n " },
          { path: ROOT + "/clients", label: "again" },
          { path: "relative/path", label: "x" },
          { path: ROOT + "/../etc", label: "x" },
          "junk",
        ],
        mac: "nope",
      },
    },
  }).behaviour;
  assert.equal(b.waitingOrder, "grade");
  assert.equal(b.showWorking, false);
  assert.equal(b.foldOnClick, true);
  assert.equal(b.computers, "mac");
  assert.equal(b.gradeKeys, false);
  assert.equal(b.newKey, true);
  assert.equal(b.waitingWarning, 5);
  assert.equal(b.startHost, "mac");
  assert.equal("extra" in b, false);
  assert.deepEqual(b.favourites.server, [{ path: ROOT + "/clients", label: "Clients" }]);
  assert.deepEqual(b.favourites.mac, s.defaultBehaviour().favourites.mac);
  // An emptied list stays empty: removing the Notes Vault favourite sticks.
  assert.deepEqual(s.normalizeSettings({ behaviour: { favourites: { mac: [] } } }).behaviour.favourites.mac, []);
  for (const bad of [-1, 100, "3", null]) {
    assert.equal(s.normalizeSettings({ behaviour: { waitingWarning: bad } }).behaviour.waitingWarning, 5);
  }
  assert.equal(s.normalizeSettings({ behaviour: { waitingWarning: 0 } }).behaviour.waitingWarning, 0);

  // A behaviour change keeps the look, and the other behaviour fields.
  const base = s.normalizeSettings({ look: { bandShape: "pill" }, behaviour: { gradeKeys: false } });
  const merged = s.mergeSettings(base, { behaviour: { waitingOrder: "newest" } });
  assert.equal(merged.look.bandShape, "pill");
  assert.equal(merged.behaviour.gradeKeys, false);
  assert.equal(merged.behaviour.waitingOrder, "newest");
});

test("F1: the three orders of the waiting section", () => {
  const since = (iso) => ({ "session-cockpit.waiting": { since: iso, reason: "finished" } });
  const g = (grade, iso) => ({ "session-cockpit": { grade }, ...since(iso) });
  const list = () => [
    agent({ id: "none-old", metadata: since("2026-11-28T08:00:00Z") }),
    agent({ id: "c", metadata: g("C", "2026-11-28T09:00:00Z") }),
    agent({ id: "a-new", metadata: g("A", "2026-11-28T11:00:00Z") }),
    agent({ id: "b", metadata: g("B", "2026-11-28T07:00:00Z") }),
    agent({ id: "none-new", metadata: since("2026-11-28T12:00:00Z") }),
  ];
  const ids = (order) => list().sort(m.waitingComparator(order)).map((a) => a.id);
  assert.deepEqual(ids("grade"), ["a-new", "b", "c", "none-old", "none-new"]);
  assert.deepEqual(ids("longest"), ["b", "none-old", "c", "a-new", "none-new"]);
  assert.deepEqual(ids("newest"), ["none-new", "a-new", "c", "none-old", "b"]);
  // Same waiting time: a stable order by key, either way.
  const same = [agent({ id: "y", metadata: since("2026-11-28T08:00:00Z") }), agent({ id: "x", metadata: since("2026-11-28T08:00:00Z") })];
  assert.deepEqual([...same].sort(m.waitingComparator("newest")).map((a) => a.id), ["x", "y"]);
  assert.deepEqual([...same].sort(m.waitingComparator("longest")).map((a) => a.id), ["x", "y"]);
});

test("F4: the waiting warning turns the band red above N, 0 is off, text stays readable", () => {
  assert.equal(look.warningActive(6, 5), true);
  assert.equal(look.warningActive(5, 5), false);
  assert.equal(look.warningActive(0, 5), false);
  assert.equal(look.warningActive(100, 0), false);
  assert.equal(look.warningActive(2, 1), true);
  const lk = s.defaultLook();
  const band = look.bandColors(lk, "waiting", "#ffffff", "#000000", true);
  assert.equal(band.background, look.WARNING_RED);
  assert.equal(band.foreground, look.pickTextColor(look.WARNING_RED));
  assert.ok(band_.contrast(band.background, band.foreground) >= 4.5);
  // Without the alert the normal colour comes back.
  assert.notEqual(look.bandColors(lk, "waiting", "#ffffff", "#000000", false).background, look.WARNING_RED);
  assert.equal(look.bandStyle(lk, "waiting", "#ffffff", "#000000", true).band.backgroundColor, look.WARNING_RED);
});

test("F5: favourites are pinned first, match by name or path, and lose to nothing", () => {
  const vault = l.favouriteCandidate({ path: "/mac/alex/notes-vault-starter-kit", label: "Notes Vault" });
  assert.deepEqual(vault, { path: "/mac/alex/notes-vault-starter-kit", label: "Notes Vault" });
  assert.equal(l.favouriteCandidate({ path: "/mac/alex/notes/", label: "" }).label, "notes");
  const recents = [{ path: "/mac/alex/vaults-old", label: "/mac/alex/vaults-old" }];
  // Mac: no folder list, only favourites and recent folders.
  assert.equal(l.suggestWithFavourites("vault", [vault], [], recents)[0], vault);
  assert.equal(l.suggestWithFavourites("", [vault], [], recents)[0], vault);
  assert.equal(l.suggestWithFavourites("notes", [vault], [], [])[0], vault);
  assert.equal(l.suggestWithFavourites("starter", [vault], [], [])[0], vault);
  assert.equal(l.suggestWithFavourites("Vault", [vault], [], [])[0], vault);
  assert.deepEqual(l.suggestWithFavourites("journal", [vault], [], []), []);
  // Server: a favourite beats a better-matching folder and a recent one.
  const cands = l.folderCandidates(ROOT, ["", "clients", "clients/client-b", "knowledge/client-b-ideas"]);
  const fav = l.favouriteCandidate({ path: ROOT + "/knowledge/client-b-ideas", label: "" });
  const rec = [{ path: ROOT + "/clients/client-b", label: "clients/client-b" }];
  const got = l.suggestWithFavourites("client-b", [fav], cands, rec).map((x) => x.label);
  assert.deepEqual(got.slice(0, 2), ["client-b-ideas", "clients/client-b"]);
  // No duplicate when a favourite is also listed or recent; the favourite's name wins.
  const dupe = l.suggestWithFavourites("", [fav], cands, [{ path: fav.path, label: "knowledge/client-b-ideas" }]);
  assert.equal(dupe.filter((x) => x.path === fav.path).length, 1);
  assert.equal(dupe[0].label, "client-b-ideas");
  // Several favourites keep their own order.
  const a = l.favouriteCandidate({ path: "/mac/alex/a-vault", label: "" });
  assert.deepEqual(l.suggestWithFavourites("vault", [vault, a], [], []).map((x) => x.path), [vault.path, a.path]);
  // The old entry point still works without favourites.
  assert.equal(l.suggestFolders("client-b", cands, [])[0].label, "clients/client-b");
  // A picked Mac favourite is a full path the launcher accepts without a root.
  assert.deepEqual(l.resolveFolderInput(vault.path, null), { ok: true, path: vault.path });
});

test("F5: typed favourites on the settings page", () => {
  assert.deepEqual(f.favouriteInput("clients/client-b", "server"), { ok: true, path: ROOT + "/clients/client-b" });
  assert.deepEqual(f.favouriteInput(ROOT + "/journal/", "server"), { ok: true, path: ROOT + "/journal" });
  assert.equal(f.favouriteInput("/srv/alex", "server").ok, false);
  assert.equal(f.favouriteInput("/srv/alex/.claude", "server").ok, false);
  assert.equal(f.favouriteInput("", "server").ok, false);
  assert.deepEqual(f.favouriteInput("~/notes-vault-starter-kit", "mac"), { ok: true, path: "/mac/alex/notes-vault-starter-kit" });
  assert.deepEqual(f.favouriteInput("/mac/alex/Documents//notes/", "mac"), { ok: true, path: "/mac/alex/Documents/notes" });
  assert.equal(f.favouriteInput("Documents", "mac").ok, false);
  assert.equal(f.favouriteInput("/mac/alex/../x", "mac").ok, false);
});

test("F6: the computer for new sessions", () => {
  const ids = { server: SERVER, mac: MAC };
  const hosts = [
    { serverId: SERVER, label: "server-1", status: "online" },
    { serverId: MAC, label: "the user's Mac", status: "online" },
  ];
  assert.equal(l.pickStartHost("last", hosts, MAC, SERVER, ids), MAC);
  assert.equal(l.pickStartHost("last", hosts, null, SERVER, ids), SERVER);
  assert.equal(l.pickStartHost("server", hosts, MAC, SERVER, ids), SERVER);
  assert.equal(l.pickStartHost("mac", hosts, SERVER, SERVER, ids), MAC);
  // The wanted computer is offline: fall back to the usual rule.
  const macOff = hosts.map((x) => (x.serverId === MAC ? { ...x, status: "offline" } : x));
  assert.equal(l.pickStartHost("mac", macOff, null, SERVER, ids), SERVER);
  assert.equal(l.pickStartHost("server", hosts.filter((x) => x.serverId === MAC), null, null, ids), MAC);
});

test("host filter: server agents only under work/, Mac agents everywhere, others like the server", () => {
  assert.equal(h.computerKind(SERVER), "server");
  assert.equal(h.computerKind(MAC), "mac");
  assert.equal(h.computerKind("host_other"), "other");
  // This server is shared: sessions outside the user's root never show.
  assert.equal(m.inCockpit(agent({ cwd: ROOT + "/journal" })), true);
  assert.equal(m.inCockpit(agent({ cwd: "/srv/alex/other-privat" })), false);
  assert.equal(m.inCockpit(agent({ cwd: "/srv/alex/projects/session-cockpit" })), false);
  assert.equal(m.inCockpit(agent({ cwd: "/mac/alex/notes-vault-starter-kit" })), false);
  // the user's Mac: every folder.
  assert.equal(m.inCockpit(agent({ hostId: MAC, cwd: "/mac/alex/notes-vault-starter-kit" })), true);
  assert.equal(m.inCockpit(agent({ hostId: MAC, cwd: "/" })), true);
  assert.equal(m.inCockpit(agent({ hostId: MAC, background: true })), false);
  // Any other host: only the user's root, as on the server.
  assert.equal(m.inCockpit(agent({ hostId: "host_other", cwd: "/mac/someone" })), false);
  assert.equal(m.inCockpit(agent({ hostId: "host_other", cwd: ROOT })), true);
  // F2 computer filter.
  const onServer = agent({});
  const onMac = agent({ hostId: MAC });
  assert.deepEqual([m.matchesComputer(onServer, "both"), m.matchesComputer(onMac, "both")], [true, true]);
  assert.deepEqual([m.matchesComputer(onServer, "server"), m.matchesComputer(onMac, "server")], [true, false]);
  assert.deepEqual([m.matchesComputer(onServer, "mac"), m.matchesComputer(onMac, "mac")], [false, true]);
  // Rows of the Mac say "Mac" even when its name does not.
  assert.equal(look.computerLabel(MAC, SERVER, [{ serverId: MAC, label: "alex-mbp" }]), "Mac");
  assert.equal(look.computerLabel(SERVER, SERVER, []), "Server");
});

test("app cache: a behaviour save keeps the look and rolls back on failure", async () => {
  const storage = new Map();
  const cache = c.createSettingsCache({ getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v) });
  cache.set(s.normalizeSettings({ look: { bandShape: "pill" } }));
  const next = { ...cache.snapshot().behaviour, showWorking: false };
  const ok = await cache.saveBehaviour(async (patch) => ({ ok: true, settings: s.mergeSettings(cache.snapshot(), patch) }), next);
  assert.equal(ok.ok, true);
  assert.equal(cache.snapshot().behaviour.showWorking, false);
  assert.equal(cache.snapshot().look.bandShape, "pill");
  // Survives a restart of the app (the web storage copy).
  const again = c.createSettingsCache({ getItem: (k) => storage.get(k) ?? null, setItem: () => {} });
  assert.equal(again.snapshot().behaviour.showWorking, false);
  const failed = await cache.saveBehaviour(async () => {
    throw new Error("offline");
  }, { ...next, waitingWarning: 9 });
  assert.equal(failed.ok, false);
  assert.equal(cache.snapshot().behaviour.waitingWarning, 5);
});

test("F2: folded sections are remembered on the device", () => {
  const storage = new Map();
  const io = { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v) };
  const store = fold.createFoldStore(io);
  assert.deepEqual(store.snapshot(), { waiting: false, working: false, parked: false });
  let calls = 0;
  store.subscribe(() => calls++);
  store.toggle("working");
  assert.deepEqual(store.snapshot(), { waiting: false, working: true, parked: false });
  assert.equal(calls, 1);
  assert.deepEqual(fold.createFoldStore(io).snapshot(), { waiting: false, working: true, parked: false });
  // The Parked section folds and is remembered too.
  store.toggle("parked");
  assert.deepEqual(fold.createFoldStore(io).snapshot(), { waiting: false, working: true, parked: true });
  // A stored state from before the Parked section starts it unfolded.
  storage.set("session-cockpit.folded", JSON.stringify({ waiting: true, working: false }));
  assert.deepEqual(fold.createFoldStore(io).snapshot(), { waiting: true, working: false, parked: false });
  storage.set("session-cockpit.folded", "{broken");
  assert.deepEqual(fold.createFoldStore(io).snapshot(), { waiting: false, working: false, parked: false });
});

test("F3: grade keys and key n can be switched off", () => {
  const listeners = new Map();
  globalThis.document = {
    activeElement: null,
    hasFocus: () => true,
    addEventListener: (type, fn) => listeners.set(type + (listeners.has(type) ? "2" : ""), fn),
    removeEventListener: () => {},
  };
  const press = (key) => {
    const event = { key, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {} };
    for (const [type, fn] of listeners) if (type.startsWith("keydown")) fn(event);
    return event;
  };
  let gradesOn = true;
  let newOn = true;
  const graded = [];
  let opened = 0;
  const reference = { kind: "agent", key: "k", hostId: SERVER, id: "x" };
  const stopGrades = keys.installGradeKeys((ref, grade) => graded.push(grade), () => {}, () => gradesOn);
  const stopN = keys.installLauncherKey(() => opened++, () => {}, () => newOn);
  keys.rowHoverIn(reference);
  press("a");
  press("n");
  assert.deepEqual(graded, ["A"]);
  assert.equal(opened, 1);
  gradesOn = false;
  newOn = false;
  const ignored = press("b");
  press("n");
  assert.deepEqual(graded, ["A"]);
  assert.equal(opened, 1);
  // A switched-off key is left alone for the rest of the app.
  assert.equal(ignored.defaultPrevented, false);
  stopGrades();
  stopN();
  delete globalThis.document;
});

test("key N: one listener for several registrations, kept until the last is disposed", () => {
  const added = [];
  const removed = [];
  const handlers = new Set();
  globalThis.document = {
    activeElement: null,
    hasFocus: () => true,
    addEventListener: (type, fn) => {
      added.push(type);
      handlers.add(fn);
    },
    removeEventListener: (type, fn) => {
      removed.push(type);
      handlers.delete(fn);
    },
  };
  const press = () => {
    const event = { key: "n", defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {} };
    for (const fn of [...handlers]) fn(event);
  };
  const opened = [];
  const stopFirst = keys.installLauncherKey(() => opened.push("first"), () => {});
  const stopSecond = keys.installLauncherKey(() => opened.push("second"), () => {});
  // Two registrations, one listener on the document.
  assert.equal(handlers.size, 1);
  assert.equal(added.length, 1);
  press();
  assert.deepEqual(opened, ["first"]);
  // The first goes away (e.g. one host's contribution is disposed): key N still works.
  stopFirst();
  stopFirst();
  assert.equal(handlers.size, 1);
  assert.equal(removed.length, 0);
  press();
  assert.deepEqual(opened, ["first", "second"]);
  // The last goes away: the listener is removed, and a new registration adds one again.
  stopSecond();
  assert.equal(handlers.size, 0);
  assert.equal(removed.length, 1);
  const stopThird = keys.installLauncherKey(() => opened.push("third"), () => {});
  assert.equal(handlers.size, 1);
  press();
  assert.equal(opened.at(-1), "third");
  stopThird();
  assert.equal(handlers.size, 0);
  delete globalThis.document;
});

test.after(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
});
