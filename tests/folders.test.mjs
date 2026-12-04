// Checks the launcher's folder walker and its cache with temp folders and plain node. Run:
//   node tests/folders.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

import { cli, esbuild, sharedConfig, config, useTestConfig, TEST_CONFIG } from "./support.mjs";
const out = fs.mkdtempSync(path.join(os.tmpdir(), "rc-folders-"));
const temps = [out];
await esbuild.build({
  plugins: [sharedConfig],
  entryPoints: { folders: new URL("../server/folders.ts", import.meta.url).pathname },
  bundle: true, format: "esm", platform: "node", outdir: out,
  outExtension: { ".js": ".mjs" }, logLevel: "silent",
});
const { walkFolders, createFolderCache } = await import(pathToFileURL(path.join(out, "folders.mjs")).href);

function fixture() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rc-walk-")));
  temps.push(base);
  const root = path.join(base, "work");
  const dirs = [
    "clients/client-b/roadmap",
    "clients/client-b-tools",
    "clients/client-a",
    "a/b/c/d/e/f",
    ".claude/skills",
    "x/.hidden/y",
    "proj/node_modules/pkg",
    "proj/.git/objects",
    "proj/__pycache__",
    "proj/venv/lib",
    "proj/.venv/lib",
    "proj/dist",
    "proj/build",
    "proj/src",
  ];
  for (const dir of dirs) fs.mkdirSync(path.join(root, dir), { recursive: true });
  fs.writeFileSync(path.join(root, "clients", "notes.md"), "x");
  fs.mkdirSync(path.join(base, "outside", "secret"), { recursive: true });
  fs.symlinkSync(path.join(base, "outside"), path.join(root, "escape"));
  fs.symlinkSync(path.join(root, "clients"), path.join(root, "loop"));
  return { base, root };
}

test("root comes first as the empty path, then shallow folders", async () => {
  const { root } = fixture();
  const { folders, truncated } = await walkFolders(root);
  assert.equal(truncated, false);
  assert.equal(folders[0], "");
  assert.deepEqual(folders.slice(1, 5), ["a", "clients", "proj", "x"]);
  assert.ok(folders.includes("clients/client-b/roadmap"));
  assert.ok(folders.includes("proj/src"));
});

test("hidden names and build/tool folders are skipped, files are not listed", async () => {
  const { root } = fixture();
  const { folders } = await walkFolders(root);
  for (const bad of [".claude", ".claude/skills", "x/.hidden", "x/.hidden/y", "proj/node_modules",
    "proj/.git", "proj/__pycache__", "proj/venv", "proj/.venv", "proj/dist", "proj/build", "clients/notes.md"]) {
    assert.ok(!folders.includes(bad), bad + " should be skipped");
  }
  assert.ok(!folders.some((f) => f.includes("node_modules") || f.split("/").some((s) => s.startsWith("."))));
});

test("depth stops at four levels below the root", async () => {
  const { root } = fixture();
  const { folders } = await walkFolders(root);
  assert.ok(folders.includes("a/b/c/d"));
  assert.ok(!folders.includes("a/b/c/d/e"));
  const shallow = await walkFolders(root, { maxDepth: 1 });
  assert.deepEqual(shallow.folders, ["", "a", "clients", "proj", "x"]);
});

test("symbolic links are not followed, so nothing outside the root appears", async () => {
  const { root } = fixture();
  const { folders } = await walkFolders(root);
  assert.ok(!folders.some((f) => f === "escape" || f.startsWith("escape/")));
  assert.ok(!folders.some((f) => f === "loop" || f.startsWith("loop/")));
  assert.ok(!folders.some((f) => f.includes("secret")));
});

test("the limit cuts the list and says so", async () => {
  const { root } = fixture();
  const { folders, truncated } = await walkFolders(root, { limit: 3 });
  assert.equal(truncated, true);
  assert.deepEqual(folders, ["", "a", "clients"]);
});

test("a missing root is an error", async () => {
  await assert.rejects(walkFolders(path.join(os.tmpdir(), "rc-does-not-exist-" + Date.now())));
});

test("the cache scans once, again after two minutes, and on refresh after five seconds", async () => {
  let clock = 1_000_000;
  let scans = 0;
  const cache = createFolderCache({
    root: "/r",
    walk: async () => {
      scans += 1;
      return { folders: ["", "n" + scans], truncated: false };
    },
    now: () => clock,
  });
  const [first, second] = await Promise.all([cache.get(), cache.get()]);
  assert.equal(scans, 1, "parallel requests share one scan");
  assert.deepEqual(first.folders, ["", "n1"]);
  assert.equal(second, first);
  clock += 60_000;
  assert.equal((await cache.get()).folders[1], "n1");
  clock += 3_000;
  assert.equal((await cache.get(true)).folders[1], "n2", "refresh rescans once 5 s have passed");
  assert.equal((await cache.get(true)).folders[1], "n2", "refresh within 5 s keeps the list");
  clock += 121_000;
  assert.equal((await cache.get()).folders[1], "n3");
  assert.equal(scans, 3);
});

test("a failed scan does not poison the cache", async () => {
  let fail = true;
  const cache = createFolderCache({
    root: "/r",
    walk: async () => {
      if (fail) throw new Error("boom");
      return { folders: [""], truncated: false };
    },
  });
  await assert.rejects(cache.get(), /boom/);
  fail = false;
  assert.deepEqual((await cache.get()).folders, [""]);
});

test.after(() => { for (const d of temps) fs.rmSync(d, { recursive: true, force: true }); });
