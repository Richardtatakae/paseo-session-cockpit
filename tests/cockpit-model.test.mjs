// Checks the cockpit's sorting and grouping rules with plain node.
// The model imports zod and the plugin SDK, so it is bundled first with the esbuild that
// ships with the Paseo CLI (nothing installed). Run:
//   node tests/cockpit-model.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

import { cli, esbuild, sharedConfig, config, useTestConfig, TEST_CONFIG } from "./support.mjs";
const out = fs.mkdtempSync(path.join(os.tmpdir(), "rc-model-"));
const file = path.join(out, "model.mjs");
await esbuild.build({
  plugins: [sharedConfig],
  entryPoints: [new URL("../client/model.ts", import.meta.url).pathname],
  bundle: true,
  format: "esm",
  platform: "node",
  outfile: file,
  nodePaths: [cli],
  logLevel: "silent",
});
const m = await import(pathToFileURL(file).href);

let n = 0;
function agent(over) {
  n += 1;
  const id = over.id ?? "a" + n;
  return {
    ref: { kind: "agent", key: "host:" + id, hostId: "host", id },
    id,
    background: false,
    cwd: "/srv/alex/work",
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

test("only non-background agents under the work root", () => {
  assert.equal(m.inCockpit(agent({})), true);
  assert.equal(m.inCockpit(agent({ cwd: "~/work/clients" })), true);
  assert.equal(m.inCockpit(agent({ cwd: "/srv/alex/work-other" })), false);
  assert.equal(m.inCockpit(agent({ cwd: "/srv/alex" })), false);
  assert.equal(m.inCockpit(agent({ background: true })), false);
});

test("waiting vs working", () => {
  assert.equal(m.isWaiting(agent({ status: "idle" })), true);
  assert.equal(m.isWaiting(agent({ status: "error" })), true);
  const permission = agent({ status: "running", requiresAttention: true, attentionReason: "permission" });
  assert.equal(m.isWaiting(permission), true);
  assert.equal(m.isWorking(permission), false);
  assert.equal(m.reasonOf(permission), "permission");
  assert.equal(m.isWorking(agent({ status: "running" })), true);
  assert.equal(m.isWorking(agent({ status: "initializing" })), true);
  // A session Paseo stopped after 60 idle minutes ("closed") waits like an idle one.
  assert.equal(m.isWaiting(agent({ status: "closed" })), true);
  assert.equal(m.isWorking(agent({ status: "closed" })), false);
  assert.equal(m.sectionOf(agent({ status: "closed", requiresAttention: false, attentionReason: null })), "waiting");
  assert.equal(m.reasonOf(agent({ status: "error" })), "error");
  assert.equal(m.reasonOf(agent({ status: "idle", requiresAttention: true, attentionReason: "finished" })), "done");
});

test("order: A, B, C, ungraded; within a grade the longest waiting first", () => {
  const since = (iso) => ({ "session-cockpit.waiting": { since: iso, reason: "finished" } });
  const g = (grade, iso) => ({ "session-cockpit": { grade }, ...since(iso) });
  const list = [
    agent({ id: "none-old", metadata: since("2026-11-28T08:00:00Z") }),
    agent({ id: "c", metadata: g("C", "2026-11-28T09:00:00Z") }),
    agent({ id: "a-new", metadata: g("A", "2026-11-28T11:00:00Z") }),
    agent({ id: "b", metadata: g("B", "2026-11-28T07:00:00Z") }),
    agent({ id: "a-old", metadata: g("A", "2026-11-28T06:00:00Z") }),
    agent({ id: "none-new", metadata: since("2026-11-28T12:00:00Z") }),
    agent({ id: "bad-grade", metadata: { "session-cockpit": { grade: "Z" }, ...since("2026-11-28T05:00:00Z") } }),
  ];
  const order = list.sort(m.compareWaiting).map((a) => a.id);
  assert.deepEqual(order, ["a-old", "a-new", "b", "c", "bad-grade", "none-old", "none-new"]);
});

test("metadata writes do not reorder: lastActivityAt is ignored when a waiting time exists", () => {
  const meta = (iso) => ({ "session-cockpit.waiting": { since: iso, reason: "finished" } });
  const older = agent({ id: "older", metadata: meta("2026-11-28T08:00:00Z"), lastActivityAt: "2026-11-28T23:00:00Z" });
  const newer = agent({ id: "newer", metadata: meta("2026-11-28T09:00:00Z"), lastActivityAt: "2026-11-28T09:00:00Z" });
  assert.deepEqual([newer, older].sort(m.compareWaiting).map((a) => a.id), ["older", "newer"]);
});

test("fallback: first time seen waiting, forgotten when seen working", () => {
  const x = agent({ id: "fallback", lastActivityAt: "2026-11-28T03:00:00Z" });
  m.noteWaiting(x);
  assert.equal(m.waitingSince(x), Date.parse("2026-11-28T03:00:00Z"));
  // A later grade click bumps lastActivityAt; the first-seen time stays.
  const bumped = { ...x, lastActivityAt: "2026-11-28T20:00:00Z" };
  m.noteWaiting(bumped);
  assert.equal(m.waitingSince(bumped), Date.parse("2026-11-28T03:00:00Z"));
  m.noteWorking(bumped);
  m.noteWaiting(bumped);
  assert.equal(m.waitingSince(bumped), Date.parse("2026-11-28T20:00:00Z"));
});

test("grade parsing", () => {
  assert.equal(m.gradeOf(agent({ metadata: { "session-cockpit": { grade: "B" } } })), "B");
  assert.equal(m.gradeOf(agent({ metadata: { "session-cockpit": "B" } })), null);
  assert.equal(m.gradeOf(agent({ metadata: {} })), null);
});

test.after(() => fs.rmSync(out, { recursive: true, force: true }));
