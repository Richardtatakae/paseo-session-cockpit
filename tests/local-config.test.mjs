// Checks the per-install config: the defaults without local-config.json (every agent counts, no
// second computer, keys under "session-cockpit"), the file lookup on the server and the metadata
// key prefix. Run: node tests/local-config.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { cli, esbuild, sharedConfig, config, useTestConfig, TEST_CONFIG } from "./support.mjs";

const out = fs.mkdtempSync(path.join(os.tmpdir(), "sc-local-config-"));
test.after(() => fs.rmSync(out, { recursive: true, force: true }));
const entries = {
  file: "../server/local-config-file.ts",
  contracts: "../shared/contracts.ts",
  hosts: "../client/hosts.ts",
  model: "../client/model.ts",
  store: "../client/config-store.ts",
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
  plugins: [sharedConfig, stubs],
  entryPoints: Object.fromEntries(Object.entries(entries).map(([name, rel]) => [name, new URL(rel, import.meta.url).pathname])),
  bundle: true,
  format: "esm",
  platform: "node",
  outdir: out,
  outExtension: { ".js": ".mjs" },
  nodePaths: [cli],
  logLevel: "silent",
});
const load = (name) => import(pathToFileURL(path.join(out, name + ".mjs")).href);
const f = await load("file");
const c = await load("contracts");
const h = await load("hosts");
const m = await load("model");
const cs = await load("store");

function agent(over) {
  return { id: "a1", hostId: "host_server_1", background: false, cwd: "/srv/alex/work", status: "idle", metadata: {}, ...over };
}

function fakeEnv(files, env = {}) {
  return {
    env,
    home: "/srv/alex",
    exists: (file) => Object.prototype.hasOwnProperty.call(files, file),
    read: (file) => {
      if (!Object.prototype.hasOwnProperty.call(files, file)) throw new Error("ENOENT");
      return files[file];
    },
  };
}

test("without a config: every agent of every computer counts, no second computer, default keys", () => {
  config.setLocalConfig({});
  try {
    assert.equal(c.isUnderRoot("/anywhere/at/all"), true);
    assert.equal(c.isUnderRoot(null), false, "an agent without a folder never counts");
    assert.equal(h.hasMac(), false);
    assert.equal(h.computerKind("host_server_1"), "other");
    assert.equal(m.inCockpit(agent({ hostId: "any", cwd: "/tmp/x" })), true);
    assert.equal(m.inCockpit(agent({ background: true })), false);
    assert.equal(c.GRADE_KEY, "session-cockpit");
    assert.equal(c.EASY_KEY, "session-cockpit.easy");
    assert.equal(c.folderLabel("/tmp/x"), "/tmp/x");
  } finally {
    useTestConfig();
  }
});

test("with a root: only agents under it count on this computer; the second computer counts fully", () => {
  assert.equal(c.isUnderRoot("/srv/alex/work/clients"), true);
  assert.equal(c.isUnderRoot("/srv/alex/work-old"), false);
  assert.equal(m.inCockpit(agent({ cwd: "/srv/sam/x" })), false);
  assert.equal(m.inCockpit(agent({ hostId: TEST_CONFIG.mac.serverId, cwd: "/anything" })), true);
  assert.equal(h.computerKind(TEST_CONFIG.serverId), "server");
  assert.equal(h.computerKind(TEST_CONFIG.mac.serverId), "mac");
  assert.equal(c.folderLabel("/srv/alex/work/clients/client-a"), "clients/client-a");
});

test("metadata prefix: every key follows it; a bad prefix falls back to the default", () => {
  config.setLocalConfig({ ...TEST_CONFIG, metadataPrefix: "old-name" });
  try {
    assert.equal(c.GRADE_KEY, "old-name");
    assert.equal(c.PARK_KEY, "old-name.parked");
    assert.equal(c.CATEGORY_KEY, "old-name.category");
    config.setLocalConfig({ metadataPrefix: "bad prefix!" });
    assert.equal(c.GRADE_KEY, "session-cockpit");
  } finally {
    useTestConfig();
  }
});

test("bad values fall back field by field", () => {
  const n = config.normalizeLocalConfig({ root: "relative", mac: { serverId: "x y", home: "/m" }, home: "/srv/alex/../etc" });
  assert.deepEqual(n, { root: null, home: null, serverId: null, metadataPrefix: "session-cockpit", mac: null });
  assert.equal(config.normalizeLocalConfig({ root: "/" }).root, null, "the whole disk means no root");
  const mac = config.normalizeLocalConfig({ mac: { serverId: "host_m", home: "/m/", helperUrl: "ftp://x" } }).mac;
  assert.deepEqual(mac, { serverId: "host_m", home: "/m", helperUrl: null, helperHeader: "X-Session-Cockpit" });
});

test("server: no file gives the defaults, state in the Paseo home", () => {
  const s = f.loadServerConfig(fakeEnv({}, { PATH: "" }));
  assert.equal(s.file, null);
  assert.equal(s.client.root, null);
  assert.equal(s.client.home, "/srv/alex");
  assert.equal(s.stateDir, "/srv/alex/.paseo/session-cockpit");
  assert.equal(s.notesDir, "/srv/alex/.paseo/session-cockpit/session-notes");
  assert.equal(s.fileRoot, "/srv/alex");
  assert.equal(s.settingsLink, false);
  assert.equal(s.claudeBin, "claude");
  assert.equal(s.paseoBin, "paseo");
});

test("server: lookup order env, plugin folder, data folder; first existing file wins", () => {
  const paseoConfig = JSON.stringify({ plugins: { "session-cockpit": { path: "/opt/plugin" }, other: { path: "/opt/other" } } });
  const files = {
    "/srv/alex/.paseo/config.json": paseoConfig,
    "/opt/plugin/local-config.json": JSON.stringify({ root: "~/work", stateDir: "~/state", settingsLink: true }),
    "/srv/alex/.paseo/session-cockpit/local-config.json": JSON.stringify({ root: "/data" }),
    "/etc/sc.json": JSON.stringify({ root: "/env" }),
  };
  assert.deepEqual(f.configCandidates(fakeEnv(files)), ["/opt/plugin/local-config.json", "/srv/alex/.paseo/session-cockpit/local-config.json"]);
  const s = f.loadServerConfig(fakeEnv(files));
  assert.equal(s.file, "/opt/plugin/local-config.json");
  assert.equal(s.client.root, "/srv/alex/work");
  assert.equal(s.stateDir, "/srv/alex/state");
  assert.equal(s.notesDir, "/srv/alex/work/session-notes");
  assert.equal(s.settingsLink, true);
  assert.equal(s.settingsLinkLog, "/srv/alex/state/settings-links.log");
  assert.equal(f.loadServerConfig(fakeEnv(files, { SESSION_COCKPIT_CONFIG: "/etc/sc.json" })).client.root, "/env");
  // Installed under another id: found through its manifest.
  const renamed = {
    "/srv/alex/.paseo/config.json": JSON.stringify({ plugins: { cockpit2: { path: "/opt/p2" } } }),
    "/opt/p2/paseo-plugin.json": JSON.stringify({ id: "session-cockpit" }),
    "/opt/p2/local-config.json": JSON.stringify({ root: "/p2" }),
  };
  assert.equal(f.loadServerConfig(fakeEnv(renamed)).client.root, "/p2");
});

test("server: a broken file is reported and ignored; the settings link needs a root", () => {
  const broken = f.loadServerConfig(fakeEnv({ "/srv/alex/.paseo/session-cockpit/local-config.json": "{nope" }));
  assert.equal(broken.error, "not a JSON object");
  assert.equal(broken.client.root, null);
  const noRoot = f.loadServerConfig(fakeEnv({ "/srv/alex/.paseo/session-cockpit/local-config.json": '{"settingsLink":true}' }));
  assert.equal(noRoot.settingsLink, false);
  assert.equal(noRoot.settingsLinkLog, null);
});

test("server: programs from the config, else found on PATH", () => {
  const env = fakeEnv({ "/usr/bin/claude": "" }, { PATH: "/usr/bin" });
  assert.equal(f.findBin("claude", undefined, env), "/usr/bin/claude");
  assert.equal(f.findBin("claude", "~/bin/claude", env), "/srv/alex/bin/claude");
  assert.equal(f.findBin("paseo", undefined, env), "paseo");
});

test("app: the config arrives once, is kept on the device and runs what waited for it", async () => {
  const saved = new Map();
  const storage = { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v) };
  const store = cs.createConfigStore(storage);
  assert.equal(store.ready(), false);
  const ran = [];
  store.whenReady(() => (ran.push("installed"), () => ran.push("removed")));
  const stop = store.load(async () => ({ ...TEST_CONFIG, root: "/srv/alex/other" }), () => {});
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(store.ready(), true);
  assert.deepEqual(ran, ["installed"]);
  assert.equal(c.rootDir(), "/srv/alex/other");
  assert.ok(saved.get(cs.CONFIG_STORAGE_KEY).includes("/srv/alex/other"));
  stop();
  // The next start has it at once.
  const next = cs.createConfigStore(storage);
  assert.equal(next.ready(), true);
  useTestConfig();
});
