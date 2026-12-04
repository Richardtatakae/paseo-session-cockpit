// Checks the settings link with temp folders and plain node. Run:
//   node tests/settings-link.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

import { cli, esbuild, sharedConfig, config, useTestConfig, TEST_CONFIG } from "./support.mjs";
const out = fs.mkdtempSync(path.join(os.tmpdir(), "rc-link-"));
const temps = [out];
await esbuild.build({
  plugins: [sharedConfig],
  entryPoints: { link: new URL("../server/settings-link.ts", import.meta.url).pathname },
  bundle: true, format: "esm", platform: "node", outdir: out,
  outExtension: { ".js": ".mjs" }, logLevel: "silent",
});
const { ensureSettingsLink } = await import(pathToFileURL(path.join(out, "link.mjs")).href);

function fixture() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rc-root-")));
  temps.push(base);
  const root = path.join(base, "work");
  fs.mkdirSync(path.join(root, ".claude"), { recursive: true });
  fs.writeFileSync(path.join(root, ".claude", "settings.json"), "{}");
  fs.mkdirSync(path.join(root, "a", "b"), { recursive: true });
  fs.mkdirSync(path.join(root, ".tools", "x"), { recursive: true });
  fs.mkdirSync(path.join(root, "a", ".hid", "c"), { recursive: true });
  fs.mkdirSync(path.join(base, "outside"));
  return { base, root };
}
const run = (root, cwd, extra = {}) => {
  const created = [];
  const r = ensureSettingsLink({ root, provider: "claude", cwd, onCreated: (l) => created.push(l), ...extra });
  return { r, created };
};

test("creates dir and link when missing", () => {
  const { root } = fixture();
  const cwd = path.join(root, "a", "b");
  const { r, created } = run(root, cwd);
  assert.equal(r.status, "created");
  const link = path.join(cwd, ".claude", "settings.json");
  assert.deepEqual(created, [link]);
  assert.ok(fs.lstatSync(link).isSymbolicLink());
  assert.equal(fs.readlinkSync(link), path.join(root, ".claude", "settings.json"));
});

test("creates link in an existing .claude without settings", () => {
  const { root } = fixture();
  const cwd = path.join(root, "a");
  fs.mkdirSync(path.join(cwd, ".claude"));
  fs.writeFileSync(path.join(cwd, ".claude", "other.json"), "x");
  assert.equal(run(root, cwd).r.status, "created");
  assert.equal(fs.readFileSync(path.join(cwd, ".claude", "other.json"), "utf8"), "x");
});

test("leaves an existing file untouched", () => {
  const { root } = fixture();
  const cwd = path.join(root, "a");
  fs.mkdirSync(path.join(cwd, ".claude"));
  fs.writeFileSync(path.join(cwd, ".claude", "settings.json"), "mine");
  const { r, created } = run(root, cwd);
  assert.equal(r.status, "exists");
  assert.equal(created.length, 0);
  assert.equal(fs.readFileSync(path.join(cwd, ".claude", "settings.json"), "utf8"), "mine");
});

test("leaves an existing link and a broken link untouched", () => {
  const { root, base } = fixture();
  const good = path.join(root, "a");
  fs.mkdirSync(path.join(good, ".claude"));
  fs.symlinkSync(path.join(root, ".claude", "settings.json"), path.join(good, ".claude", "settings.json"));
  assert.equal(run(root, good).r.status, "exists");
  const broken = path.join(root, "a", "b");
  fs.mkdirSync(path.join(broken, ".claude"));
  const gone = path.join(base, "gone.json");
  fs.symlinkSync(gone, path.join(broken, ".claude", "settings.json"));
  assert.equal(run(root, broken).r.status, "exists");
  assert.equal(fs.readlinkSync(path.join(broken, ".claude", "settings.json")), gone);
  assert.equal(fs.existsSync(gone), false);
});

test("refuses dot segments", () => {
  const { root } = fixture();
  for (const cwd of [path.join(root, ".tools", "x"), path.join(root, ".tools"), path.join(root, "a", ".hid", "c")]) {
    assert.equal(run(root, cwd).r.status, "skipped", cwd);
    assert.equal(fs.existsSync(path.join(cwd, ".claude")), false);
  }
});

test("refuses the root itself, outside folders and sibling prefixes", () => {
  const { root, base } = fixture();
  assert.equal(run(root, root).r.status, "skipped");
  assert.equal(run(root, path.join(base, "outside")).r.status, "skipped");
  fs.mkdirSync(path.join(base, "work-evil"));
  assert.equal(run(root, path.join(base, "work-evil")).r.status, "skipped");
  assert.equal(fs.existsSync(path.join(base, "outside", ".claude")), false);
});

test("refuses a link that leads outside the root", () => {
  const { root, base } = fixture();
  fs.symlinkSync(path.join(base, "outside"), path.join(root, "esc"));
  assert.equal(run(root, path.join(root, "esc")).r.status, "skipped");
  assert.equal(fs.existsSync(path.join(base, "outside", ".claude")), false);
});

test("skips other providers, missing cwd, and a .claude that is a link", () => {
  const { root, base } = fixture();
  assert.equal(run(root, path.join(root, "a"), { provider: "codex" }).r.status, "skipped");
  assert.equal(run(root, path.join(root, "nope")).r.status, "skipped");
  assert.equal(run(root, null).r.status, "skipped");
  const cwd = path.join(root, "a", "b");
  fs.symlinkSync(path.join(base, "outside"), path.join(cwd, ".claude"));
  assert.equal(run(root, cwd).r.status, "skipped");
  assert.deepEqual(fs.readdirSync(path.join(base, "outside")), []);
});

test.after(() => { for (const d of temps) fs.rmSync(d, { recursive: true, force: true }); });
