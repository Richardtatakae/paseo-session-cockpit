// Checks the Cockpit settings: defaults, fallback of bad values, the atomic save and load on
// the server, the app's cache, the black/white text pick, and the band and row styles.
// Bundled first with the esbuild that ships with the Paseo CLI (nothing installed). Run:
//   node tests/settings.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

import { cli, esbuild, sharedConfig, config, useTestConfig, TEST_CONFIG } from "./support.mjs";
const temps = [];
const out = fs.mkdtempSync(path.join(os.tmpdir(), "rc-settings-"));
temps.push(out);
const entries = {
  settings: "../shared/settings.ts",
  store: "../server/settings-store.ts",
  look: "../client/look.ts",
  cache: "../client/settings-store.ts",
  band: "../client/band.ts",
};
// React is not installed here; the cache only needs it for its hook, which these tests skip.
const reactStub = {
  name: "react-stub",
  setup(build) {
    build.onResolve({ filter: /^react$/ }, () => ({ path: "react", namespace: "stub" }));
    build.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
      contents: "export function useSyncExternalStore() { return null; }",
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
  plugins: [sharedConfig, reactStub],
  logLevel: "silent",
});
const load = (name) => import(pathToFileURL(path.join(out, name + ".mjs")).href);
const s = await load("settings");
const st = await load("store");
const l = await load("look");
const c = await load("cache");
const b = await load("band");

const scratch = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rc-settings-file-"));
  temps.push(dir);
  return dir;
};

test("defaults keep today's look apart from the planned changes", () => {
  const d = s.defaultSettings();
  assert.equal(d.version, 1);
  // Behaviour defaults (F1–F6) are checked in behaviour.test.mjs.
  assert.deepEqual(d.behaviour, s.defaultBehaviour());
  assert.deepEqual(d.look, {
    bandColor: { waiting: "auto", working: "auto", parked: "auto" },
    bandShape: "rounded",
    bandWidth: "full",
    bandText: "medium",
    rowText: "medium",
    spacing: "comfortable",
    gradeColor: { A: "#dc2626", B: "#f59e0b", C: "#6b7280" },
    row: { folder: true, computer: true, agent: true, waitingTime: true, reason: true },
    countLine: false,
  });
  // A fresh object each time, so changing one never changes the defaults.
  d.look.row.folder = false;
  assert.equal(s.defaultSettings().look.row.folder, true);
});

test("bad values fall back one by one, unknown keys are dropped", () => {
  const n = s.normalizeSettings({
    version: 7,
    extra: 1,
    look: {
      bandColor: { waiting: "#ABCDEF", working: "red" },
      bandShape: "circle",
      bandText: "large",
      rowText: 3,
      spacing: "compact",
      gradeColor: { A: "theme", B: "#12345", C: " #00FF00 " },
      row: { folder: false, computer: "yes" },
      countLine: true,
      sneaky: "x",
    },
    behaviour: { nope: true },
  });
  assert.equal(n.version, 1);
  assert.equal("extra" in n, false);
  assert.deepEqual(n.look.bandColor, { waiting: "#abcdef", working: "auto", parked: "auto" });
  assert.equal(n.look.bandShape, "rounded");
  assert.equal(n.look.bandText, "large");
  assert.equal(n.look.rowText, "medium");
  assert.equal(n.look.spacing, "compact");
  assert.deepEqual(n.look.gradeColor, { A: "theme", B: "#f59e0b", C: "#00ff00" });
  assert.deepEqual(n.look.row, { folder: false, computer: true, agent: true, waitingTime: true, reason: true });
  assert.equal(n.look.countLine, true);
  assert.equal("sneaky" in n.look, false);
  assert.deepEqual(n.behaviour, s.defaultBehaviour());
  for (const junk of [null, undefined, 42, "x", [], { look: "x" }, { look: [] }])
    assert.deepEqual(s.normalizeSettings(junk), s.defaultSettings());
  assert.deepEqual(s.normalizeSettings({ look: { row: null, bandColor: 5 } }).look, s.defaultLook());
});

test("merge replaces the given section field by field and keeps the rest", () => {
  const start = s.normalizeSettings({ look: { bandShape: "pill", spacing: "compact" } });
  const next = s.mergeSettings(start, { look: { bandShape: "square", bandText: "huge" } });
  assert.equal(next.look.bandShape, "square");
  assert.equal(next.look.spacing, "compact");
  assert.equal(next.look.bandText, "medium");
  assert.deepEqual(s.mergeSettings(start, {}), start);
});

test("store: missing file gives defaults, save is atomic and private, load reads it back", async () => {
  const dir = scratch();
  const file = path.join(dir, "state", "cockpit-settings.json");
  const logs = [];
  const store = st.createSettingsStore({ file, log: (m) => logs.push(m) });
  assert.deepEqual(await store.load(), s.defaultSettings());
  assert.equal(fs.existsSync(file), false);

  const saved = await store.update({ look: { bandShape: "pill", bandColor: { waiting: "#112233", working: "auto" } } });
  assert.equal(saved.look.bandShape, "pill");
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), saved);
  // No temp file is left beside it.
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["cockpit-settings.json"]);

  const again = st.createSettingsStore({ file });
  assert.deepEqual(await again.load(), saved);

  // Saves one after another: both changes survive.
  await Promise.all([again.update({ look: { ...saved.look, spacing: "compact" } }), again.update({ look: { rowText: "large" } })]);
  const both = await again.load();
  assert.equal(both.look.spacing, "compact");
  assert.equal(both.look.rowText, "large");
  assert.equal(both.look.bandShape, "pill");
  assert.deepEqual(logs, []);
});

test("store: a broken file gives defaults on load, but a save refuses and leaves it unchanged", async () => {
  const dir = scratch();
  const file = path.join(dir, "cockpit-settings.json");
  const broken = "{ not json";
  fs.writeFileSync(file, broken);
  const logs = [];
  const store = st.createSettingsStore({ file, log: (m) => logs.push(m) });
  assert.deepEqual(await store.load(), s.defaultSettings());
  assert.equal(logs.length, 1);
  await assert.rejects(store.update({ look: { countLine: true } }), /not valid JSON/);
  assert.equal(fs.readFileSync(file, "utf8"), broken);
  // No temp file was left beside it.
  assert.deepEqual(fs.readdirSync(dir), ["cockpit-settings.json"]);
  // Once the file is fixed by hand, saving works again.
  fs.writeFileSync(file, "{}");
  assert.equal((await store.update({ look: { countLine: true } })).look.countLine, true);
});

test("store: a file that exists but cannot be read is not overwritten", async () => {
  const dir = scratch();
  // A directory where the file should be: reading fails with EISDIR, not ENOENT.
  const file = path.join(dir, "cockpit-settings.json");
  fs.mkdirSync(file);
  const logs = [];
  const store = st.createSettingsStore({ file, log: (m) => logs.push(m) });
  assert.deepEqual(await store.load(), s.defaultSettings());
  assert.equal(logs.length, 1);
  await assert.rejects(store.update({ look: { countLine: true } }), /could not be read/);
  assert.equal(fs.statSync(file).isDirectory(), true);
});

test("store: a failed save leaves the old file alone and no temp file", async () => {
  const dir = scratch();
  const file = path.join(dir, "cockpit-settings.json");
  const store = st.createSettingsStore({ file });
  await store.update({ look: { bandShape: "square" } });
  fs.chmodSync(dir, 0o500);
  try {
    await assert.rejects(store.update({ look: { bandShape: "pill" } }));
  } finally {
    fs.chmodSync(dir, 0o700);
  }
  assert.equal((await store.load()).look.bandShape, "square");
  assert.deepEqual(fs.readdirSync(dir), ["cockpit-settings.json"]);
  // The queue goes on after a failure.
  assert.equal((await store.update({ look: { bandShape: "pill" } })).look.bandShape, "pill");
});

function memoryStorage(initial) {
  const map = new Map(initial ? Object.entries(initial) : []);
  return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), map };
}

test("app cache: waits, remembers across restarts, and applies only the latest save", async () => {
  const storage = memoryStorage();
  const cache = c.createSettingsCache(storage);
  assert.equal(cache.snapshot(), null);
  cache.giveUpWaiting();
  assert.deepEqual(cache.snapshot(), s.defaultSettings());

  const server = s.normalizeSettings({ look: { bandShape: "square" } });
  await cache.refresh(async () => server);
  assert.equal(cache.snapshot().look.bandShape, "square");

  // A restart starts from the stored copy, not from the defaults.
  const restarted = c.createSettingsCache(storage);
  assert.equal(restarted.snapshot().look.bandShape, "square");

  // Two quick saves: the first answer arrives while the second is out; no flicker back.
  const answers = [];
  const put = (input) =>
    new Promise((resolve) => answers.push(() => resolve({ ok: true, settings: s.normalizeSettings({ look: input.look }) })));
  const seen = [];
  restarted.subscribe(() => seen.push(restarted.snapshot().look.bandShape));
  const first = restarted.saveLook(put, { ...restarted.snapshot().look, bandShape: "rounded" });
  const second = restarted.saveLook(put, { ...restarted.snapshot().look, bandShape: "pill" });
  answers[0]();
  await first;
  answers[1]();
  await second;
  assert.deepEqual(seen, ["rounded", "pill"]);

  // A failed save returns to the last saved state.
  const failing = await restarted.saveLook(async () => {
    throw new Error("offline");
  }, { ...restarted.snapshot().look, bandShape: "square" });
  assert.deepEqual(failing, { ok: false, error: "offline" });
  assert.equal(restarted.snapshot().look.bandShape, "pill");
});

test("black or white text, whichever reads better", () => {
  assert.equal(l.pickTextColor("#ffffff"), "#000000");
  assert.equal(l.pickTextColor("#000000"), "#ffffff");
  assert.equal(l.pickTextColor("#f59e0b"), "#000000");
  assert.equal(l.pickTextColor("#1e3a8a"), "#ffffff");
  assert.equal(l.pickTextColor("#3b82f6"), "#000000");
  assert.equal(l.pickTextColor("#dc2626"), "#ffffff");
  assert.equal(l.pickTextColor("#6b7280"), "#ffffff");
  // The pick always reaches at least 4.5:1 for these swatches.
  for (const color of ["#f59e0b", "#f97316", "#ef4444", "#ec4899", "#8b5cf6", "#3b82f6", "#14b8a6", "#22c55e", "#dc2626", "#111827"])
    assert.ok(b.contrast(color, l.pickTextColor(color)) >= 4.5, color);
});

test("band style for each shape, size and spacing", () => {
  const look = s.defaultLook();
  const light = ["#ffffff", "#111111"];
  const dark = ["#111111", "#eeeeee"];
  const shapes = { square: [0, 0], rounded: [6, 8], pill: [999, 8] };
  for (const [shape, [radius, inset]] of Object.entries(shapes)) {
    const style = l.bandStyle({ ...look, bandShape: shape }, "waiting", ...light);
    assert.equal(style.band.borderRadius, radius, shape);
    assert.equal(style.band.marginHorizontal, inset, shape);
  }
  const sizes = { small: 12, medium: 14, large: 16 };
  for (const [size, fontSize] of Object.entries(sizes))
    assert.equal(l.bandStyle({ ...look, bandText: size }, "working", ...light).text.fontSize, fontSize);
  assert.equal(l.bandStyle(look, "waiting", ...light).band.paddingVertical, 7);
  assert.equal(l.bandStyle({ ...look, spacing: "compact" }, "waiting", ...light).band.paddingVertical, 4);

  // "auto" keeps today's colours for light and dark; an own colour gets black or white text.
  assert.equal(l.bandStyle(look, "waiting", ...light).band.backgroundColor, "#f59e0b");
  assert.equal(l.bandStyle(look, "waiting", ...dark).band.backgroundColor, "#d97706");
  assert.equal(l.bandStyle(look, "working", ...light).text.color, "#1e3a8a");
  const own = l.bandStyle({ ...look, bandColor: { waiting: "#1e3a8a", working: "auto" } }, "waiting", ...light);
  assert.deepEqual([own.band.backgroundColor, own.text.color], ["#1e3a8a", "#ffffff"]);
});

test("row metrics, grade colours, waiting time and computer name", () => {
  const look = s.defaultLook();
  // Medium + comfortable is the row as it was before settings.
  assert.deepEqual(l.rowMetrics(look), {
    minHeight: 28,
    paddingVertical: 4,
    title: { fontSize: 12, lineHeight: 16 },
    detail: { fontSize: 11 },
    reason: { fontSize: 10 },
  });
  assert.equal(l.rowMetrics({ ...look, rowText: "large" }).title.fontSize, 14);
  assert.equal(l.rowMetrics({ ...look, rowText: "small", spacing: "compact" }).minHeight, 22);

  assert.deepEqual(l.gradeColors(look, "A", "#0000ff", "#fff"), { background: "#dc2626", foreground: "#ffffff" });
  assert.deepEqual(l.gradeColors(look, "B", "#0000ff", "#fff"), { background: "#f59e0b", foreground: "#000000" });
  const theme = { ...look, gradeColor: { ...look.gradeColor, C: "theme" } };
  assert.deepEqual(l.gradeColors(theme, "C", "#0000ff", "#fff"), { background: "#0000ff", foreground: "#fff" });

  assert.equal(l.formatWaiting(20000), "< 1 min");
  assert.equal(l.formatWaiting(-5), "< 1 min");
  assert.equal(l.formatWaiting(12 * 60000 + 59000), "12 min");
  assert.equal(l.formatWaiting(3 * 3600000), "3 h");
  assert.equal(l.formatWaiting(50 * 3600000), "2 d");

  const hosts = [
    { serverId: "host_a", label: "server-1" },
    { serverId: "host_m", label: "Alexs-MacBook-Pro" },
    { serverId: "host_x", label: "box" },
  ];
  assert.equal(l.computerLabel("host_a", "host_a", hosts), "Server");
  assert.equal(l.computerLabel("host_m", "host_a", hosts), "Mac");
  assert.equal(l.computerLabel("host_x", "host_a", hosts), "box");
  assert.equal(l.computerLabel("host_gone", "host_a", hosts), "Other computer");
});

test("agent on each row: short names, own switch, default on, older files, reset", () => {
  assert.equal(l.agentLabel("claude"), "Claude");
  assert.equal(l.agentLabel("codex"), "Codex");
  assert.equal(l.agentLabel("opencode"), "OpenCode");
  assert.equal(l.agentLabel("antigravity"), "Antigravity");
  assert.equal(l.agentLabel("gemini"), "Gemini");
  assert.equal(l.agentLabel("claude/claude-opus-5-5"), "Claude");
  assert.equal(l.agentLabel(""), "");
  assert.equal(l.agentLabel(null), "");
  assert.equal(s.defaultLook().row.agent, true);
  // A file saved before the switch existed keeps its row choices and gets the agent on.
  const old = s.normalizeSettings({ look: { row: { folder: false, computer: true, waitingTime: false, reason: true } } });
  assert.deepEqual(old.look.row, { folder: false, computer: true, agent: true, waitingTime: false, reason: true });
  const off = s.mergeSettings(old, { look: { row: { ...old.look.row, agent: false } } });
  assert.equal(off.look.row.agent, false);
  assert.equal(s.mergeSettings(off, { look: s.defaultLook() }).look.row.agent, true);
});

test("reason marker: none for a finished session, permission and error stay", () => {
  assert.equal(l.reasonMarker("done"), null);
  assert.deepEqual(l.reasonMarker("permission"), { label: "needs permission", tone: "permission" });
  assert.deepEqual(l.reasonMarker("error"), { label: "error", tone: "error" });
  assert.equal(s.defaultLook().row.reason, true);
});

test.after(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
});

test("Parked band colour: grey by default, own colour, reset, older files", () => {
  const look = s.defaultLook();
  assert.equal(look.bandColor.parked, "auto");
  const light = ["#ffffff", "#111111"];
  const dark = ["#111111", "#eeeeee"];
  const lightBand = l.bandStyle(look, "parked", ...light);
  const darkBand = l.bandStyle(look, "parked", ...dark);
  assert.deepEqual([lightBand.band.backgroundColor, lightBand.text.color], ["#e5e7eb", "#374151"]);
  assert.deepEqual([darkBand.band.backgroundColor, darkBand.text.color], ["#374151", "#e5e7eb"]);
  for (const band of [lightBand, darkBand]) assert.ok(b.contrast(band.band.backgroundColor, band.text.color) >= 4.5);
  // An own colour, lower-cased; a bad one falls back to grey on its own.
  const own = s.normalizeSettings({ look: { bandColor: { waiting: "auto", working: "auto", parked: "#22C55E" } } });
  assert.equal(own.look.bandColor.parked, "#22c55e");
  assert.equal(s.normalizeSettings({ look: { bandColor: { parked: "grey" } } }).look.bandColor.parked, "auto");
  // A file saved before the Parked section existed keeps its colours and gets grey for Parked.
  const old = s.normalizeSettings({ look: { bandColor: { waiting: "#112233", working: "#445566" } } });
  assert.deepEqual(old.look.bandColor, { waiting: "#112233", working: "#445566", parked: "auto" });
  // "Reset look to default" saves defaultLook(), which brings Parked back to grey too.
  const changed = s.mergeSettings(own, { look: { bandShape: "pill" } });
  assert.equal(changed.look.bandColor.parked, "#22c55e");
  const reset = s.mergeSettings(changed, { look: s.defaultLook() });
  assert.deepEqual(reset.look, s.defaultLook());
  assert.equal(reset.look.bandColor.parked, "auto");
});
