// Checks O1: the last known sessions of a computer that is not connected stay on screen, greyed
// out with a note, read-only, and leave only once the computer is online again without them; the
// kept rows survive a remount (web storage). Bundled first with the esbuild that ships with the
// Paseo CLI (nothing installed). Run:
//   node tests/offline-cache.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

import { cli, esbuild, sharedConfig, config, useTestConfig, TEST_CONFIG } from "./support.mjs";
const out = fs.mkdtempSync(path.join(os.tmpdir(), "rc-offline-"));
test.after(() => fs.rmSync(out, { recursive: true, force: true }));
const entries = {
  offline: "../client/offline-cache.ts",
  model: "../client/model.ts",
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
const o = await load("offline");
const m = await load("model");

const SERVER = "host_server_1";
const MAC = "host_mac_1";
const ROOT = "/srv/alex/work";

function agent(hostId, id, extra = {}) {
  return {
    ref: { kind: "agent", key: JSON.stringify([hostId, id]), hostId, id },
    hostId,
    id,
    workspace: null,
    parentAgent: null,
    workspaceId: "w",
    provider: "claude/opus",
    status: "idle",
    backgroundWork: { count: 0 },
    background: false,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
    lastActivityAt: "2026-12-01T10:00:00.000Z",
    title: "Session " + id,
    cwd: hostId === MAC ? "/mac/alex/x" : ROOT + "/clients",
    model: null,
    currentModeId: null,
    thinkingOptionId: null,
    requiresAttention: false,
    attentionReason: null,
    parentAgentId: null,
    labels: {},
    metadata: {},
    ...extra,
  };
}

function row(hostId, id, extra = {}) {
  const a = agent(hostId, id, extra);
  return o.toCachedRow(a, m.sectionOf(a), m.sectionOf(a) === "waiting" ? Date.parse(a.lastActivityAt) : null);
}

function memory(initial = null) {
  const data = new Map(initial === null ? [] : [["session-cockpit.offline-sessions", initial]]);
  return {
    data,
    io: { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) },
  };
}

const byHost = (...rows) => o.rowsByHost(rows);
const keysOf = (rows) => rows.map((r) => r.id);
const always = () => true;

test("a kept row holds only what a row needs, and survives the query's text form", () => {
  const a = agent(SERVER, "a1", {
    metadata: {
      "session-cockpit": { grade: "A" },
      "session-cockpit.parked": { at: "2026-12-01T11:00:00.000Z" },
      "session-cockpit.category": { hand: "client-a" },
      "session-cockpit.shortname": { big: "x".repeat(500) },
      other: "dropped",
    },
    labels: { big: "dropped" },
  });
  const kept = o.toCachedRow(a, "parked", 123);
  assert.deepEqual(Object.keys(kept).sort(), ["createdAt", "cwd", "hostId", "id", "key", "metadata", "provider", "section", "since", "title"]);
  assert.deepEqual(Object.keys(kept.metadata).sort(), ["session-cockpit", "session-cockpit.category", "session-cockpit.parked"]);
  assert.equal(kept.since, null, "only a waiting row keeps a waiting time");
  assert.equal(o.toCachedRow(a, "waiting", 123).since, 123);
  assert.deepEqual(o.decodeRows([o.encodeRow(kept), "not json", '{"key":1}']), [kept]);
  // The model functions read a kept row like a live one.
  assert.equal(m.gradeOf(kept), "A");
  assert.equal(m.parkWhere(kept), "parked");
});

test("offline: the last known rows of a host are kept when it goes away", () => {
  const store = o.createOfflineStore(memory().io);
  store.sync([SERVER, MAC], byHost(row(SERVER, "s1"), row(MAC, "m1"), row(MAC, "m2")), 0);
  assert.deepEqual(keysOf(store.snapshot()[MAC]), ["m1", "m2"]);
  // The Mac drops: the app reports only the server now. The Mac's rows stay.
  store.sync([SERVER], byHost(row(SERVER, "s1")), 1000);
  assert.deepEqual(keysOf(store.snapshot()[MAC]), ["m1", "m2"]);
  const hosts = [
    { serverId: SERVER, label: "Server", status: "online" },
    { serverId: MAC, label: "the user's Mac", status: "connecting" },
  ];
  assert.deepEqual(o.offlineHosts(hosts), [MAC]);
  assert.deepEqual(o.onlineHosts(hosts), [SERVER]);
  const shown = o.offlineRowsFor(store.snapshot(), o.offlineHosts(hosts), "waiting", "grade", always);
  assert.deepEqual(keysOf(shown), ["m1", "m2"]);
  // Every status other than "online" counts as not connected; unknown hosts are not "offline".
  for (const status of ["idle", "connecting", "offline", "error"])
    assert.deepEqual(o.offlineHosts([{ serverId: MAC, label: "", status }]), [MAC]);
  assert.deepEqual(o.offlineHosts([{ serverId: SERVER, label: "", status: "online" }]), []);
});

test("offline rows: by section, filtered, live duplicates left out, in the section's order", () => {
  const rows = [
    row(MAC, "late", { lastActivityAt: "2026-12-01T12:00:00.000Z" }),
    row(MAC, "early", { lastActivityAt: "2026-12-01T09:00:00.000Z" }),
    row(MAC, "graded", { lastActivityAt: "2026-12-01T13:00:00.000Z", metadata: { "session-cockpit": { grade: "A" } } }),
    row(MAC, "run", { status: "running" }),
    row(MAC, "park", { metadata: { "session-cockpit.parked": { at: "x" } } }),
  ];
  const cache = { [MAC]: rows };
  const rank = (r) => ({ A: 0, B: 1, C: 2 })[m.gradeOf(r)] ?? 3;
  assert.deepEqual(keysOf(o.offlineRowsFor(cache, [MAC], "waiting", "grade", always, new Set(), rank)), ["graded", "early", "late"]);
  assert.deepEqual(keysOf(o.offlineRowsFor(cache, [MAC], "waiting", "longest", always)), ["early", "late", "graded"]);
  assert.deepEqual(keysOf(o.offlineRowsFor(cache, [MAC], "waiting", "newest", always)), ["graded", "late", "early"]);
  assert.deepEqual(keysOf(o.offlineRowsFor(cache, [MAC], "working", "grade", always)), ["run"]);
  assert.deepEqual(keysOf(o.offlineRowsFor(cache, [MAC], "parked", "grade", always)), ["park"]);
  assert.deepEqual(keysOf(o.offlineRowsFor(cache, [MAC], "waiting", "longest", (r) => r.id !== "late")), ["early", "graded"]);
  const live = new Set([rows[0].key]);
  assert.deepEqual(keysOf(o.offlineRowsFor(cache, [MAC], "waiting", "longest", always, live)), ["early", "graded"]);
  assert.deepEqual(o.offlineRowsFor(cache, [], "waiting", "longest", always), [], "an online host shows no kept rows");
});

test("greyed with a note: the note names the computer, and replaces the empty line", () => {
  const hosts = [{ serverId: MAC, label: "the user's Mac", status: "offline" }];
  assert.equal(o.notConnectedNote(MAC, SERVER, hosts), "Mac not connected");
  assert.equal(o.notConnectedNote(SERVER, SERVER, hosts), "Server not connected");
  // "Nothing waiting." only when no computer in the filter is merely not connected.
  assert.equal(o.emptyLine(0, [], "Nothing waiting."), "Nothing waiting.");
  assert.equal(o.emptyLine(0, ["Mac not connected"], "Nothing waiting."), "Mac not connected.");
  assert.equal(o.emptyLine(0, ["Server not connected", "Mac not connected"], "Nothing running."), "Server not connected, Mac not connected.");
  assert.equal(o.emptyLine(2, ["Mac not connected"], "Nothing waiting."), null);
  // Wiring: kept rows are drawn half transparent, with the note first in the details line.
  const src = fs.readFileSync(new URL("../client/cockpit.tsx", import.meta.url), "utf8");
  const parts = fs.readFileSync(new URL("../client/look-parts.tsx", import.meta.url), "utf8");
  assert.ok(src.includes("const OFFLINE_OPACITY = 0.5;"));
  assert.ok(/opacity: OFFLINE_OPACITY/.test(src));
  assert.ok(/note,\n  \};/.test(src), "the note goes into the row's details");
  assert.ok(parts.includes("if (note) parts.push(note);\n  if (look.row.folder)"), "note leads the details line");
  assert.equal((src.match(/emptyLine\((waiting|working)Count, notConnected, "Nothing (waiting|running)\."\)/g) ?? []).length, 2);
  assert.ok(!src.includes(">Nothing waiting.</Text>") && !src.includes(">Nothing running.</Text>"));
});

test("read-only: a kept row has no close, park, rename, drag, keys or category list", () => {
  const src = fs.readFileSync(new URL("../client/cockpit.tsx", import.meta.url), "utf8");
  const start = src.indexOf("function OfflineRow(");
  const end = src.indexOf("\n}\n", start);
  assert.ok(start > 0 && end > start);
  const body = src.slice(start, end);
  for (const banned of [
    "onPress",
    "CloseButton",
    "ParkButton",
    "ParkPill",
    "CategoryTag",
    "CategoryPicker",
    "TextInput",
    "Pressable",
    "attachRowDrag",
    "attachRowHover",
    "shownGrades",
    "shownPark",
    "shownPick",
    "rowHoverIn",
    "rowClicked",
    "openAgent",
    "setMetadata",
    "usePaseo",
    "useRpc",
  ])
    assert.ok(!body.includes(banned), "kept row must not use " + banned);
  assert.ok(body.includes("<GradeBox key={value} value={value} selected={grade === value} look={look} theme={view.theme} />"));
  // A grade box without a press handler is disabled.
  const parts = fs.readFileSync(new URL("../client/look-parts.tsx", import.meta.url), "utf8");
  assert.ok(parts.includes("disabled={!onPress}"));
  // Kept rows are drawn inside their grade group, after the live rows of it, with their own keys
  // ("kept:" + key, made in grade-groups.ts); all three sections draw them through entryView.
  assert.equal((src.match(/<OfflineRow\n\s+key=\{entry\.key\}/g) ?? []).length, 1);
  // Three sections, plus the "By grade" layout (G2) and "One grade at a time" (H2).
  assert.equal((src.match(/entryView\(entry, \{/g) ?? []).length, 5);
});

test("back online: what the host reports replaces its kept rows, so archived ones leave", () => {
  const store = o.createOfflineStore(memory().io);
  store.sync([MAC], byHost(row(MAC, "m1"), row(MAC, "m2")), 0);
  // Offline for a while: kept.
  store.sync([], new Map(), 1000);
  assert.deepEqual(keysOf(store.snapshot()[MAC]), ["m1", "m2"]);
  // Online again, m2 was archived meanwhile: m2 leaves, m1 is updated.
  store.sync([MAC], byHost(row(MAC, "m1", { status: "running" })), 2000);
  assert.deepEqual(keysOf(store.snapshot()[MAC]), ["m1"]);
  assert.equal(store.snapshot()[MAC][0].section, "working");
  // Unchanged rows do not write again.
  let writes = 0;
  const counted = memory();
  const io = { getItem: counted.io.getItem, setItem: (k, v) => { writes += 1; counted.io.setItem(k, v); } };
  const quiet = o.createOfflineStore(io);
  quiet.sync([MAC], byHost(row(MAC, "m1")), 0);
  quiet.sync([MAC], byHost(row(MAC, "m1")), 10);
  assert.equal(writes, 1);
});

test("back online with no session at all: believed only after the grace time", () => {
  const store = o.createOfflineStore(memory().io);
  store.sync([MAC], byHost(row(MAC, "m1")), 0);
  // The app may drop a host's sessions a moment before its status changes.
  assert.equal(store.sync([MAC], new Map(), 1000), true, "waiting out the grace time");
  assert.deepEqual(keysOf(store.snapshot()[MAC]), ["m1"]);
  // The status catches up: offline, the row stays, the pending empty report is forgotten.
  assert.equal(store.sync([], new Map(), 1500), false);
  assert.equal(store.sync([MAC], new Map(), 2000), true, "a new grace time starts");
  assert.deepEqual(keysOf(store.snapshot()[MAC]), ["m1"]);
  // Still online and still empty after the grace time: the user closed them all.
  assert.equal(store.sync([MAC], new Map(), 2000 + o.OFFLINE_EMPTY_GRACE_MS), false);
  assert.equal(store.snapshot()[MAC], undefined);
  // A report with rows again ends a pending grace time at once.
  store.sync([MAC], byHost(row(MAC, "m1")), 9000);
  store.sync([MAC], new Map(), 9100);
  store.sync([MAC], byHost(row(MAC, "m3")), 9200);
  assert.deepEqual(keysOf(store.snapshot()[MAC]), ["m3"]);
});

test("remount: the kept rows come back from web storage, bad entries dropped", () => {
  const disk = memory();
  const first = o.createOfflineStore(disk.io);
  first.sync([SERVER, MAC], byHost(row(SERVER, "s1"), row(MAC, "m1")), 0);
  first.sync([SERVER], byHost(row(SERVER, "s1")), 10);
  // A new view (or a reload of the plugin) reads the same storage.
  const second = o.createOfflineStore(disk.io);
  assert.deepEqual(second.snapshot(), first.snapshot());
  assert.deepEqual(keysOf(second.snapshot()[MAC]), ["m1"]);
  const shown = o.offlineRowsFor(second.snapshot(), [MAC], "waiting", "grade", always);
  assert.deepEqual(keysOf(shown), ["m1"]);
  // Broken or foreign data never breaks the view.
  assert.deepEqual(o.createOfflineStore(memory("{broken").io).snapshot(), {});
  assert.deepEqual(o.createOfflineStore(memory("[1,2]").io).snapshot(), {});
  const mixed = JSON.stringify({ [MAC]: [row(MAC, "ok"), { key: 1 }, { ...row(MAC, "bad"), section: "closed" }, row(SERVER, "wronghost")], x: "nope" });
  assert.deepEqual(keysOf(o.createOfflineStore(memory(mixed).io).snapshot()[MAC]), ["ok"]);
  assert.deepEqual(o.createOfflineStore(null).snapshot(), {});
  const full = o.createOfflineStore({ getItem: () => null, setItem: () => { throw new Error("full"); } });
  full.sync([MAC], byHost(row(MAC, "m1")), 0);
  assert.deepEqual(keysOf(full.snapshot()[MAC]), ["m1"], "memory copy works when storage is full");
  // Small: at most OFFLINE_MAX_ROWS per host.
  const many = Array.from({ length: o.OFFLINE_MAX_ROWS + 5 }, (_, i) => row(MAC, "n" + i));
  const capped = o.createOfflineStore(memory().io);
  capped.sync([MAC], byHost(...many), 0);
  assert.equal(capped.snapshot()[MAC].length, o.OFFLINE_MAX_ROWS);
});

test("wiring: online hosts feed the cache, offline hosts' rows count and show", () => {
  const src = fs.readFileSync(new URL("../client/cockpit.tsx", import.meta.url), "utf8");
  assert.ok(src.includes("offlineStore.sync(online, reported, Date.now())"));
  assert.ok(src.includes("const offline = offlineHosts(hosts);"));
  assert.ok(src.includes("const onlineKey = onlineHosts(hosts).join(\"|\");"));
  assert.ok(/where: \(agent\) => inCockpit\(agent\) && sectionOf\(agent\) !== null,\n    groupBy: \(agent\) => \{/.test(src));
  for (const section of ["Waiting", "Working", "Parked"]) {
    assert.ok(src.includes(`const kept${section} = offlineRowsFor(cache, offline, "${section.toLowerCase()}"`));
  }
  // Counts are the rows drawn (live and kept), taken from the grade-group entries.
  assert.ok(src.includes("const waitingCount = rowCount(waitingEntries);"));
  assert.ok(src.includes("count={waitingCount}") && src.includes("count={workingCount}") && src.includes("count={parkedCount}"));
  assert.ok(src.includes("hidden.length + keptHidden"));
  assert.ok(src.includes("const chips = chipList(list, counts, chip, dragging);"));
});

test("a closed session (stopped after 60 idle minutes) is kept as a waiting row", () => {
  const closed = agent(SERVER, "closed1", { status: "closed" });
  const section = m.sectionOf(closed);
  assert.equal(section, "waiting");
  const row = o.toCachedRow(closed, section, 1000);
  assert.equal(row.section, "waiting");
  assert.equal(row.since, 1000);
});
