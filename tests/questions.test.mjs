// Checks Q1 "questions count as waiting": a session asking the user a question (Claude's
// multiple-choice AskUserQuestion, a Codex or OpenCode question form) sits in "Waiting for you"
// with the reason "has a question", beats Parked and "helper in Working", is un-parked by the
// server, and goes back to normal once answered. Paseo 0.18.1 never sets the attention fields for
// a pending request, so the server part marks it under QUESTION_KEY.
// Bundled first with the esbuild that ships with the Paseo CLI (nothing installed). Run:
//   node tests/questions.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

import { cli, paseoModules, esbuild, sharedConfig, config, useTestConfig, TEST_CONFIG } from "./support.mjs";
const out = fs.mkdtempSync(path.join(os.tmpdir(), "rc-questions-"));
const entries = {
  contracts: "../shared/contracts.ts",
  model: "../client/model.ts",
  watch: "../client/park-watch.ts",
  look: "../client/look.ts",
  park: "../server/park.ts",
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
const c = await load("contracts");
const m = await load("model");
const w = await load("watch");
const look = await load("look");
const park = await load("park");

const Q = c.QUESTION_KEY;
const KEY = c.PARK_KEY;
const WAITING = c.WAITING_KEY;
const ROOT = c.rootDir();

// A session as the app sees it while Claude waits on AskUserQuestion: still "running", no
// attention (Paseo 0.18.1), only the server's mark.
function agent(over = {}) {
  return {
    ref: { kind: "agent", key: over.key ?? "k1", hostId: "host_server_1", id: "a1" },
    status: "running",
    requiresAttention: false,
    attentionReason: null,
    lastActivityAt: "2026-12-03T10:00:00.000Z",
    createdAt: "2026-12-03T09:00:00.000Z",
    metadata: {},
    ...over,
  };
}
const asking = (extra = {}) => ({ [Q]: { ids: ["permission-1"], since: "2026-12-03T10:00:00.000Z" }, ...extra });
const parkedMeta = (extra = {}) => ({ [KEY]: { at: "2026-12-03T09:30:00.000Z" }, ...extra });
const helperMeta = (extra = {}) => ({ [KEY]: { at: "2026-12-03T09:30:00.000Z", where: "working" }, ...extra });

test("the question key has its own top-level name", () => {
  assert.equal(Q, "session-cockpit.question");
  for (const other of [KEY, WAITING, c.GRADE_KEY]) assert.notEqual(Q, other);
});

test("a pending question puts a running session into Waiting, with the reason 'has a question'", () => {
  // Before: a running session without the mark is in Working (the reported fault).
  assert.equal(m.sectionOf(agent()), "working");
  const a = agent({ metadata: asking() });
  assert.equal(m.hasOpenQuestion(a), true);
  assert.equal(m.isWaiting(a), true);
  assert.equal(m.isWorking(a), false);
  assert.equal(m.sectionOf(a), "waiting");
  assert.equal(m.reasonOf(a), "question");
  assert.deepEqual(look.reasonMarker(m.reasonOf(a)), { label: "has a question", tone: "permission" });
  // Starting up while a stored question is open, and an idle one: Waiting too.
  assert.equal(m.sectionOf(agent({ status: "initializing", metadata: asking() })), "waiting");
  assert.equal(m.reasonOf(agent({ status: "idle", metadata: asking() })), "question");
  // A permission request keeps its own reason first.
  assert.equal(m.reasonOf(agent({ requiresAttention: true, attentionReason: "permission", metadata: asking() })), "permission");
  // A question cannot be parked away, like a permission request.
  assert.equal(m.canPark(a), false);
  assert.equal(m.needsUser(a), true);
  // Marks without an open id count as no question.
  for (const value of [null, {}, { ids: [] }, { ids: [""] }, { ids: "permission-1" }, ["permission-1"], "x"]) {
    assert.equal(m.hasOpenQuestion(agent({ metadata: { [Q]: value } })), false, JSON.stringify(value));
    assert.equal(m.sectionOf(agent({ metadata: { [Q]: value } })), "working", JSON.stringify(value));
  }
});

test("a question beats Parked and a manual 'helper in Working'", () => {
  assert.equal(m.sectionOf(agent({ metadata: parkedMeta() })), "parked");
  assert.equal(m.sectionOf(agent({ metadata: helperMeta() })), "working");
  assert.equal(m.sectionOf(agent({ metadata: parkedMeta(asking()) })), "waiting");
  assert.equal(m.sectionOf(agent({ metadata: helperMeta(asking()) })), "waiting");
  assert.equal(m.reasonOf(agent({ metadata: helperMeta(asking()) })), "question");
  // Same precedence as a permission request.
  assert.equal(m.sectionOf(agent({ requiresAttention: true, attentionReason: "permission", metadata: helperMeta() })), "waiting");
  // The app-side watcher (Mac sessions) also un-parks at once on a question.
  assert.equal(w.createParkWatcher().observe(agent({ key: "q", metadata: parkedMeta(asking()) })), "unpark");
  assert.equal(w.createParkWatcher().observe(agent({ key: "q", metadata: helperMeta(asking()) })), "unpark");
  assert.equal(w.createParkWatcher().observe(agent({ key: "q", metadata: parkedMeta() })), null);
});

test("after the answer the session goes back to normal", () => {
  // The server writes null once the last question is answered.
  const answered = agent({ metadata: { [Q]: null } });
  assert.equal(m.sectionOf(answered), "working");
  assert.equal(m.reasonOf(answered), "done");
  assert.equal(m.sectionOf(agent({ status: "idle", requiresAttention: true, attentionReason: "finished", metadata: { [Q]: null } })), "waiting");
  assert.equal(m.reasonOf(agent({ status: "idle", requiresAttention: true, attentionReason: "finished", metadata: { [Q]: null } })), "done");
  // Still parked or "helper" (a park made after the question): back where it was put.
  assert.equal(m.sectionOf(agent({ metadata: parkedMeta({ [Q]: null }) })), "parked");
  assert.equal(m.sectionOf(agent({ metadata: helperMeta({ [Q]: null }) })), "working");
  // An idle, answered session can be parked again.
  assert.equal(m.canPark(agent({ status: "idle", requiresAttention: true, attentionReason: "finished", metadata: { [Q]: null } })), true);
});

function fakePaseo({ fail = false } = {}) {
  const writes = [];
  return {
    writes,
    agents: {
      ref(id) {
        return {
          async setMetadata(patch) {
            if (fail) throw new Error("daemon said no");
            writes.push({ id, patch });
          },
        };
      },
    },
  };
}
const hookAgent = (over = {}) => ({ id: "a", cwd: ROOT + "/clients", background: false, metadata: {}, ...over });
const AT = "2026-12-03T10:00:00.000Z";

test("server: a question is marked and un-parks; the answer clears the mark without un-parking", async () => {
  const paseo = fakePaseo();
  const logs = [];
  const log = (line) => logs.push(line);
  const questions = park.createQuestionTracker();
  // Asked while parked: ONE write with the waiting stamp, the park key removed and the mark set.
  const parked = hookAgent({ id: "p", metadata: parkedMeta() });
  const waiting = { since: AT, reason: "question" };
  assert.equal(
    await park.writeHookMetadata(
      paseo,
      parked,
      { why: "question asked", waiting, question: questions.patch(parked, { asked: "permission-1", at: AT }) },
      log,
    ),
    true,
  );
  assert.deepEqual(paseo.writes, [
    { id: "p", patch: { [WAITING]: waiting, [KEY]: null, [Q]: { ids: ["permission-1"], since: AT } } },
  ]);
  assert.match(logs.join("\n"), /un-parked agent p \(question asked\)/);
  assert.match(logs.join("\n"), /question mark set for agent p/);
  assert.equal(questions.openCount(), 1);
  // Answered (the user parked it again meanwhile): mark cleared, park key left alone.
  paseo.writes.length = 0;
  const again = hookAgent({ id: "p", metadata: parkedMeta(asking()) });
  assert.equal(
    await park.writeHookMetadata(
      paseo,
      again,
      { why: "question answered", waiting: null, unpark: false, question: questions.patch(again, { answered: "permission-1" }) },
      log,
    ),
    true,
  );
  assert.deepEqual(paseo.writes, [{ id: "p", patch: { [Q]: null } }]);
  assert.match(logs.at(-1), /question mark cleared for agent p \(question answered\)/);
  assert.equal(questions.openCount(), 0);
  // A tool permission answered: no mark to clear, no write at all.
  paseo.writes.length = 0;
  const plain = hookAgent({ id: "p" });
  assert.equal(
    await park.writeHookMetadata(
      paseo,
      plain,
      { why: "question answered", waiting: null, unpark: false, question: questions.patch(plain, { answered: "permission-9" }) },
      log,
    ),
    false,
  );
  assert.equal(paseo.writes.length, 0);
  // Logs carry ids only, never the question text.
  assert.doesNotMatch(logs.join("\n"), /\?/);
});

test("server: several questions, stale payloads, resets, restart and foreign agents", () => {
  const questions = park.createQuestionTracker();
  const a = hookAgent();
  assert.deepEqual(questions.patch(a, { asked: "q1", at: AT }), { [Q]: { ids: ["q1"], since: AT } });
  assert.deepEqual(questions.patch(a, { asked: "q2", at: "later" }), { [Q]: { ids: ["q1", "q2"], since: AT } });
  // The hook payload's metadata may still be older; memory counts.
  assert.deepEqual(questions.patch(hookAgent(), { answered: "q1" }), { [Q]: { ids: ["q2"], since: AT } });
  assert.deepEqual(questions.patch(hookAgent(), { answered: "q2" }), { [Q]: null });
  // A next question after all were answered starts a new time, even if the payload is stale.
  const stale = hookAgent({ metadata: { [Q]: { ids: ["q2"], since: AT } } });
  assert.deepEqual(questions.patch(stale, { asked: "q3", at: "t3" }), { [Q]: { ids: ["q3"], since: "t3" } });
  // A new turn or a closed session clears what is open.
  assert.deepEqual(questions.patch(hookAgent(), { reset: true }), { [Q]: null });
  assert.deepEqual(questions.patch(hookAgent(), { reset: true }), {});
  // ...and a stored mark this daemon no longer counts (an earlier failed write).
  assert.deepEqual(questions.patch(hookAgent({ metadata: { [Q]: { ids: ["old"], since: AT } } }), { reset: true }), { [Q]: null });
  // After a daemon restart the stored mark is the start.
  const fresh = park.createQuestionTracker();
  const stored = hookAgent({ id: "b", metadata: { [Q]: { ids: ["q7"], since: AT } } });
  assert.deepEqual(fresh.patch(stored, { answered: "other" }), {});
  assert.deepEqual(fresh.patch(stored, { answered: "q7" }), { [Q]: null });
  // Sam's / Kim's agents, other roots, no cwd and helpers: never marked.
  for (const other of [
    hookAgent({ cwd: "/srv/sam/x" }),
    hookAgent({ cwd: ROOT + "-other/x" }),
    hookAgent({ cwd: null }),
    hookAgent({ background: true }),
  ]) {
    const t = park.createQuestionTracker();
    assert.deepEqual(t.patch(other, { asked: "q", at: AT }), {});
    assert.deepEqual(t.patch({ ...other, metadata: asking() }, { reset: true }), {});
  }
});

test("server: a failed write is logged, never thrown", async () => {
  const logs = [];
  const questions = park.createQuestionTracker();
  const a = hookAgent();
  const ok = await park.writeHookMetadata(
    fakePaseo({ fail: true }),
    a,
    { why: "question asked", waiting: null, question: questions.patch(a, { asked: "q1", at: AT }) },
    (l) => logs.push(l),
  );
  assert.equal(ok, false);
  assert.match(logs.at(-1), /metadata write failed for agent a: daemon said no/);
});

// Requests in the shape each provider sends them in Paseo 0.18.1 (server/agent/providers/...).
test("providers: which requests count as a question", () => {
  const claude = { id: "permission-x", provider: "claude", name: "AskUserQuestion", kind: "question", input: { questions: [] } };
  const claudePlan = { id: "permission-y", provider: "claude", name: "ExitPlanMode", kind: "plan" };
  const claudeTool = { id: "permission-z", provider: "claude", name: "Bash", kind: "tool" };
  const codex = { id: "permission-i", provider: "codex", name: "request_user_input", kind: "question" };
  const codexAsync = { id: "permission-j", provider: "codex", name: "request_user_input_async", kind: "question" };
  const opencode = { id: "que_1", provider: "opencode", name: "question", kind: "question" };
  const cursor = { id: "uuid", provider: "cursor", name: "other", kind: "tool", actions: [{ id: "a" }, { id: "b" }] };
  for (const request of [claude, codex, codexAsync, opencode]) assert.equal(park.isQuestionRequest(request), true, request.provider);
  for (const request of [claudePlan, claudeTool, cursor, null, undefined, {}]) assert.equal(park.isQuestionRequest(request), false);
});

// Canary for a Paseo update: the provider code these rules rest on. Skipped when the files moved.
test("providers: Paseo 0.18.1 still sends questions as kind 'question'", (t) => {
  const base = (paseoModules ?? cli) + "/@getpaseo/server/dist/server/server/agent";
  const read = (rel) => {
    try {
      return fs.readFileSync(path.join(base, rel), "utf8");
    } catch {
      return null;
    }
  };
  const claude = read("providers/claude/agent.js");
  const codex = read("providers/codex-app-server-agent.js");
  const opencode = read("providers/opencode-agent.js");
  const acp = read("providers/acp-agent.js");
  const manager = read("agent-manager.js");
  if (!claude || !codex || !opencode || !acp || !manager) return t.skip("Paseo source not found");
  assert.match(claude, /toolName === "AskUserQuestion" && Array\.isArray\(input\.questions\)\) \{\s*return "question";/);
  assert.match(codex, /name: "request_user_input",\s*kind: "question",/);
  assert.match(opencode, /name: "question",\s*kind: "question",/);
  // ACP (Cursor and others): only "mode" or "tool".
  assert.match(acp, /const kind = snapshot\.kind === "switch_mode" \? "mode" : "tool";/);
  // A pending request never becomes attention on the agent; it only broadcasts.
  assert.doesNotMatch(manager, /attentionReason: "permission"/);
});

test("server entry wires the question mark into the hooks, one write each", () => {
  const source = fs.readFileSync(new URL("../index.server.ts", import.meta.url), "utf8");
  for (const hook of ["agent.permission.before", "agent.permission.after", "agent.turn.before", "agent.close.after"]) {
    const start = source.indexOf('server.addHook("' + hook + '"');
    assert.ok(start > 0, hook);
    const body = source.slice(start, source.indexOf("\n  });", start));
    assert.equal(body.split("writeHookMetadata(").length - 1, 1, hook);
    assert.match(body, /questions\.patch\(agent, \{ (asked|answered|reset)/, hook);
    assert.doesNotMatch(body, /setMetadata/, hook);
    // Only the request hook un-parks.
    if (hook !== "agent.permission.before") assert.match(body, /unpark: false/, hook);
  }
  assert.match(source, /isQuestionRequest\(request\)/);
});

test.after(() => {
  fs.rmSync(out, { recursive: true, force: true });
});
