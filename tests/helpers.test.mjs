// Checks W1 "helpers running": a session that ended its turn while its background helpers still
// run stays in Working, marked "helpers running", unless its last answer needs something from
// the user. The gate reads the history only; the verdict (Claude Haiku) is faked here, except in the
// failed-call test, which runs the real runner against a fake `claude` that prints marked text.
// Bundled first with the esbuild that ships with the Paseo CLI (nothing installed). Run:
//   node tests/helpers.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

import { cli, esbuild, sharedConfig, config, useTestConfig, TEST_CONFIG } from "./support.mjs";
const out = fs.mkdtempSync(path.join(os.tmpdir(), "rc-helpers-"));
const entries = {
  contracts: "../shared/contracts.ts",
  model: "../client/model.ts",
  helpers: "../client/helpers.ts",
  holds: "../client/helper-holds.ts",
  look: "../client/look.ts",
  park: "../server/park.ts",
  verdict: "../server/helpers-verdict.ts",
  short: "../server/short-title.ts",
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
const h = await load("helpers");
const hold = await load("holds");
const look = await load("look");
const park = await load("park");
const v = await load("verdict");
const s = await load("short");

const H = c.HELPERS_KEY;
const ROOT = "/srv/alex/work";
const T0 = Date.parse("2026-12-03T10:00:00.000Z");
const iso = (ms) => new Date(ms).toISOString();
const MIN = 60 * 1000;
const SECRET = "SECRET-SESSION-TEXT";

// History entries, as Paseo's projected timeline gives them.
let seq = 0;
const at = (minute) => iso(T0 + minute * MIN + seq++);
const user = (text, turnId, minute = 0) => ({ item: { type: "user_message", text }, turnId, timestamp: at(minute) });
const say = (text, turnId, minute = 0) => ({ item: { type: "assistant_message", text }, turnId, timestamp: at(minute) });
const launch = (callId, turnId, minute = 0, over = {}) => ({
  item: { type: "tool_call", callId, name: "Agent", status: "completed", error: null, detail: { type: "sub_agent" }, ...over },
  turnId,
  timestamp: at(minute),
});
const tool = (callId, name, turnId, minute = 0) => ({
  item: { type: "tool_call", callId, name, status: "completed", error: null, detail: { type: "unknown" } },
  turnId,
  timestamp: at(minute),
});

function agent(over = {}) {
  return {
    ref: { key: "server:a1" },
    id: "a1",
    hostId: "server",
    background: false,
    cwd: ROOT + "/projects",
    status: "idle",
    requiresAttention: true,
    attentionReason: "finished",
    lastActivityAt: iso(T0 + 2 * MIN),
    metadata: {},
    ...over,
  };
}

const waitMark = (minute = 2, turn = "t1") => ({ turn, at: iso(T0 + minute * MIN), state: "wait", by: "x" });

// A fake world for the watcher: one session, its history and its metadata; every call recorded.
// The watcher fills the model's own hold store (as in the app); each world starts without holds.
function world(over = {}) {
  m.helperHolds.clearAll();
  const state = {
    agent: agent(over.agent),
    entries: over.entries ?? [user("Please start three helpers", "t1"), launch("c1", "t1"), say("Three helpers are running; I will report back.", "t1", 2)],
    now: over.now ?? T0 + 3 * MIN,
    calls: [],
    writes: [],
    logs: [],
    reads: 0,
  };
  let n = 0;
  const deps = {
    readTimeline: over.readTimeline ?? (async () => {
      state.reads += 1;
      return { entries: state.entries, error: null };
    }),
    reread: async () => ({ status: state.agent.status, metadata: state.agent.metadata }),
    setMark: async (_agent, mark) => {
      state.writes.push(mark);
      const next = { ...state.agent.metadata };
      if (mark === null) delete next[H];
      else next[H] = JSON.parse(JSON.stringify(mark));
      state.agent = { ...state.agent, metadata: next };
      if (over.afterWrite) over.afterWrite(state, mark);
    },
    judge: over.judge ?? (async (input) => {
      state.calls.push(input);
      return { ok: true, verdict: over.verdict ?? "wait" };
    }),
    sleep: async () => {},
    now: () => state.now,
    nonce: () => "n" + ++n,
    log: (line) => state.logs.push(line),
    holds: m.helperHolds,
  };
  const watch = h.createHelperWatch(deps);
  return { state, watch, deps };
}

// ---------------------------------------------------------------- gate

test("gate: a launch since the user's last message opens it", () => {
  const gate = h.helperGate([user("old", "t0"), say("ok", "t0"), user("Run the checks in the background", "t1"), launch("c1", "t1"), launch("c2", "t1"), say("Two helpers started.", "t1", 1)]);
  assert.equal(gate.open, true);
  assert.equal(gate.turn, "t1");
  assert.equal(gate.wake, false);
  assert.equal(gate.launched, 2);
  assert.equal(gate.reported, 0);
  assert.equal(gate.answer, "Two helpers started.");
  // The Task name of older Claude versions and Paseo's helper card alone count too; the same call
  // seen twice counts once; a failed or cancelled call started nothing.
  assert.equal(h.helperGate([user("go", "t1"), tool("c1", "Task", "t1"), say("ok", "t1")]).launched, 1);
  assert.equal(
    h.helperGate([user("go", "t1"), launch("c1", "t1", 0, { name: "something" }), launch("c1", "t1"), say("ok", "t1")]).launched,
    1,
  );
  assert.equal(h.helperGate([user("go", "t1"), launch("c1", "t1", 0, { status: "failed", error: "x" }), say("ok", "t1")]).open, false);
  assert.equal(h.helperGate([user("go", "t1"), launch("c1", "t1", 0, { status: "canceled" }), say("ok", "t1")]).open, false);
});

test("gate: a wake-up turn with helpers launched earlier in the same job opens it", () => {
  const base = [user("Start three helpers", "t1"), launch("a", "t1"), launch("b", "t1"), launch("c", "t1"), say("Started.", "t1", 1)];
  const one = h.helperGate([...base, say("Helper 1 of 3 is done.", "w1", 10)]);
  assert.equal(one.open, true);
  assert.equal(one.wake, true);
  assert.equal(one.turn, "w1");
  assert.equal(one.launched, 3);
  assert.equal(one.reported, 1);
  assert.equal(one.answer, "Helper 1 of 3 is done.");
  // A question of the user's in between (no launch) does not end the job.
  const between = h.helperGate([...base, user("How far are they?", "t2", 5), say("Still running.", "t2", 5), say("One is back.", "w1", 10)]);
  assert.equal(between.open, true);
  assert.equal(between.launched, 3);
  // As many wake-ups as launches: all reported, closed.
  const all = h.helperGate([...base, say("1 back", "w1", 5), say("2 back", "w2", 6), say("3 back, all done", "w3", 7)]);
  assert.equal(all.open, false);
  assert.equal(all.reported, 3);
  // A helper report put in as a message counts as a wake-up, not as the user.
  const note = h.helperGate([user("Start one", "t1"), launch("a", "t1"), say("Started.", "t1"), user("<task-notification>done</task-notification>", "w1", 3), say("It is back.", "w1", 3)]);
  assert.equal(note.wake, true);
  assert.equal(note.open, false);
  // Launches older than the look-back do not count.
  const old = h.helperGate([user("Start one", "t1"), launch("a", "t1"), say("Started.", "t1"), say("Something else.", "w1", 7 * 60)]);
  assert.equal(old.open, false);
});

test("gate: no helpers means closed; the watcher then makes no call and writes nothing", async () => {
  const plain = [user("What is 2+2?", "t1"), tool("r1", "Read", "t1"), say("4.", "t1", 1)];
  assert.equal(h.helperGate(plain).open, false);
  assert.equal(h.helperGate([user("A wake-up without launches", "t1"), say("ok", "t1"), say("A shell finished.", "w1", 1)]).open, false);
  assert.equal(h.helperGate([]), null);
  const w = world({ entries: plain });
  assert.equal(w.watch.observe(w.state.agent), "check");
  const outcome = await w.watch.consider(w.state.agent);
  assert.deepEqual(outcome, { kind: "closed" });
  assert.equal(w.state.calls.length, 0);
  assert.equal(w.state.writes.length, 0);
  assert.equal(m.sectionOf(w.state.agent, w.state.now), "waiting");
  // Looked at once per idle period: no second read until it ran again.
  assert.equal(w.watch.observe(w.state.agent), null);
  assert.equal(await w.watch.consider(w.state.agent), null);
  assert.equal(w.state.reads, 1);
  w.watch.observe({ ...w.state.agent, status: "running" });
  assert.equal(w.watch.observe(w.state.agent), "check");
});

// ---------------------------------------------------------------- verdict

test("verdict parsing: only an exact WAIT is wait", () => {
  assert.equal(v.parseVerdict("WAIT"), "wait");
  assert.equal(v.parseVerdict("  WAIT\n"), "wait");
  for (const raw of ["Wait", "wait", "WAIT.", "WAIT because helpers run", "WAITING", "\"WAIT\"", "WAIT\nDONE", "", "ASK or WAIT"])
    assert.equal(v.parseVerdict(raw), raw === "ASK or WAIT" ? "unclear" : "unclear", JSON.stringify(raw));
  assert.equal(v.parseVerdict("ASK"), "ask");
  assert.equal(v.parseVerdict("DONE\n"), "done");
  // The app maps everything but wait to Waiting.
  assert.equal(h.stateOf("wait"), "wait");
  assert.equal(h.stateOf("ask"), "ask");
  assert.equal(h.stateOf("done"), "done");
  assert.equal(h.stateOf("unclear"), "ask");
});

test("verdict: WAIT keeps Working with the marker; ASK, DONE and unclear go to Waiting", async () => {
  for (const verdict of ["wait", "ask", "done", "unclear"]) {
    const w = world({ verdict });
    const outcome = await w.watch.consider(w.state.agent);
    assert.equal(outcome.kind, "marked", verdict);
    assert.equal(w.state.calls.length, 1, verdict);
    assert.deepEqual(w.state.calls[0], { answer: "Three helpers are running; I will report back.", launched: 1, reported: 0 });
    // Claim first, then the verdict, both for this turn.
    assert.equal(w.state.writes[0].state, "pending");
    const mark = m.helperMarkOf(w.state.agent);
    assert.equal(mark.turn, "t1");
    assert.equal(mark.at, w.state.entries[2].timestamp);
    assert.equal(mark.state, verdict === "wait" ? "wait" : verdict === "done" ? "done" : "ask");
    const section = m.sectionOf(w.state.agent, w.state.now);
    assert.equal(section, verdict === "wait" ? "working" : "waiting", verdict);
    assert.equal(m.helpersRunning(w.state.agent, w.state.now), verdict === "wait");
  }
  assert.deepEqual(look.helpersMarker(), { label: "helpers running", tone: "info" });
  // The model message: counts plus only the end of the answer.
  const long = "x".repeat(3000) + " Shall I go on?";
  const text = v.verdictQuestion({ answer: long, launched: 3, reported: 1 });
  assert.match(text, /^Helpers started: 3, reported back: 1\n\nEnd of the last answer:\n/);
  assert.ok(text.endsWith("Shall I go on?"));
  assert.ok(text.length < c.HELPERS_TEXT_MAX + 80);
  assert.equal(c.capTextEnd("ab\ncd", 3), "cd");
  assert.equal(c.capTextEnd("a😀", 2), "😀");
});

test("verdict: an answer ending in a question or an empty answer is ASK without a call", async () => {
  assert.equal(h.quickVerdict("Helpers run. Shall I also deploy?"), "ask");
  assert.equal(h.quickVerdict("Which one do you want? **"), "ask");
  assert.equal(h.quickVerdict(""), "ask");
  assert.equal(h.quickVerdict("Three helpers run."), null);
  const w = world({ entries: [user("go", "t1"), launch("c1", "t1"), say("Helpers run. Do you want the long version?", "t1")] });
  const outcome = await w.watch.consider(w.state.agent);
  assert.deepEqual(outcome, { kind: "marked", state: "ask" });
  assert.equal(w.state.calls.length, 0);
  assert.equal(m.sectionOf(w.state.agent, w.state.now), "waiting");
});

// ---------------------------------------------------------------- safe default

test("safe default: a failed call, a refused call or a reached limit mean Waiting", async () => {
  for (const judge of [
    async () => ({ ok: false, error: "limit of 20 helper checks per hour reached" }),
    async () => ({ ok: false, error: "busy, try later" }),
    async () => {
      throw new Error("rpc gone");
    },
    async () => ({ ok: true }),
  ]) {
    const w = world({ judge });
    const outcome = await w.watch.consider(w.state.agent);
    assert.deepEqual(outcome, { kind: "marked", state: "failed" });
    assert.equal(m.helperMarkOf(w.state.agent).state, "failed");
    assert.equal(m.sectionOf(w.state.agent, w.state.now), "waiting");
  }
});

test("own limit: 20 an hour, apart from names and categories; queue and failures", async () => {
  let now = T0;
  let runs = 0;
  const judge = v.createHelperJudge({ run: async () => (runs++, "WAIT"), now: () => now });
  for (let i = 0; i < 20; i += 1) assert.deepEqual(await judge.judge({ answer: "a", launched: 1, reported: 0 }), { ok: true, verdict: "wait" });
  const refused = await judge.judge({ answer: "a", launched: 1, reported: 0 });
  assert.equal(refused.ok, false);
  assert.match(refused.error, /limit of 20 helper checks per hour/);
  assert.equal(runs, 20);
  now += 60 * MIN + 1;
  assert.equal((await judge.judge({ answer: "a", launched: 1, reported: 0 })).ok, true);
  // A short-name titler at its own limit does not touch this one, and the other way round.
  const titler = s.createShortTitler({ run: async () => "Label", perHour: 1 });
  await titler.make({ first: "one two three four" });
  assert.equal((await titler.make({ first: "one two three four" })).ok, false);
  const fresh = v.createHelperJudge({ run: async () => "DONE" });
  assert.deepEqual(await fresh.judge({ answer: "a", launched: 1, reported: 0 }), { ok: true, verdict: "done" });
  assert.equal(titler.usedThisHour(), 1);
  // Empty text: no call. A failing runner: ok false.
  assert.deepEqual(await fresh.judge({ answer: "  ", launched: 1, reported: 0 }), { ok: false, error: "empty text" });
  const broken = v.createHelperJudge({ run: async () => { throw new Error("claude exited with code 1"); } });
  assert.deepEqual(await broken.judge({ answer: "a", launched: 1, reported: 0 }), { ok: false, error: "claude exited with code 1" });
  // One at a time, at most 5 waiting.
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const slow = v.createHelperJudge({ run: async () => (await gate, "ASK") });
  const pending = [];
  for (let i = 0; i < 6; i += 1) pending.push(slow.judge({ answer: "a", launched: 1, reported: 0 }));
  assert.deepEqual(await slow.judge({ answer: "a", launched: 1, reported: 0 }), { ok: false, error: "busy, try later" });
  release();
  for (const result of await Promise.all(pending)) assert.deepEqual(result, { ok: true, verdict: "ask" });
  assert.equal(v.HELPERS_PER_HOUR, 20);
  assert.equal(s.SHORT_TITLE_PER_HOUR, 30);
});

// ---------------------------------------------------------------- the end of wait

test("60 minutes after the turn end the session falls to Waiting", () => {
  const a = agent({ metadata: { [H]: waitMark(2) } });
  const end = T0 + 2 * MIN;
  assert.equal(m.sectionOf(a, end + 59 * MIN), "working");
  assert.equal(m.helpersRunning(a, end + 60 * MIN - 1), true);
  assert.equal(m.helpersRunning(a, end + 60 * MIN), false);
  assert.equal(m.sectionOf(a, end + 60 * MIN), "waiting");
  // A turn end far in the future (wrong clock) or an unreadable time never holds it.
  assert.equal(m.helpersRunning(agent({ metadata: { [H]: { ...waitMark(), at: iso(end + 30 * MIN) } } }), end), false);
  assert.equal(m.helpersRunning(agent({ metadata: { [H]: { ...waitMark(), at: "soon" } } }), end), false);
  // Only an idle session: running is Working anyway, error and closed wait.
  for (const status of ["running", "error", "closed"]) assert.equal(m.helpersRunning(agent({ status, metadata: { [H]: waitMark() } }), end), false);
  // A turn that ended over an hour ago gets no check at all.
  const w = world({ now: T0 + 2 * MIN + 61 * MIN, agent: { lastActivityAt: iso(T0 + 2 * MIN + 61 * MIN) } });
  return w.watch.consider(w.state.agent).then((outcome) => {
    assert.deepEqual(outcome, { kind: "closed" });
    assert.equal(w.state.calls.length, 0);
  });
});

test("the next turn ends wait: the watcher removes the mark of a running session, and a stale mark is replaced", async () => {
  const w = world();
  await w.watch.consider(w.state.agent);
  assert.equal(m.helperMarkOf(w.state.agent).state, "wait");
  // A new message from the user: the session runs. The mark goes (once per app).
  const runningAgent = { ...w.state.agent, status: "running" };
  assert.equal(w.watch.observe(runningAgent), "clear");
  assert.equal(w.watch.observe(runningAgent), null);
  await w.watch.clear(runningAgent);
  assert.equal(m.helperMarkOf(w.state.agent), null);
  // Not seen running (app closed): at the next idle the history shows another turn. Its gate is
  // closed, so the old mark is removed and nothing is called.
  const x = world({ agent: { metadata: { [H]: waitMark(2, "t0") } }, entries: [user("Thanks, that's all", "t2"), say("Fine.", "t2", 2)] });
  assert.equal(m.sectionOf(x.state.agent, x.state.now), "working");
  assert.deepEqual(await x.watch.consider(x.state.agent), { kind: "closed" });
  assert.deepEqual(x.state.writes, [null]);
  assert.equal(m.sectionOf(x.state.agent, x.state.now), "waiting");
  // A mark already for this turn: nothing to do.
  const y = world({ agent: { metadata: { [H]: waitMark(2, "t1") } } });
  assert.deepEqual(await y.watch.consider(y.state.agent), { kind: "known" });
  assert.equal(y.state.calls.length + y.state.writes.length, 0);
});

// ---------------------------------------------------------------- the user first

test("a question or a permission request always wins over wait", async () => {
  const question = { [c.QUESTION_KEY]: { ids: ["q1"], since: iso(T0) } };
  const asking = agent({ metadata: { [H]: waitMark(), ...question } });
  assert.equal(m.helpersRunning(asking, T0 + 3 * MIN), false);
  assert.equal(m.sectionOf(asking, T0 + 3 * MIN), "waiting");
  assert.equal(m.reasonOf(asking), "question");
  const permission = agent({ attentionReason: "permission", metadata: { [H]: waitMark() } });
  assert.equal(m.sectionOf(permission, T0 + 3 * MIN), "waiting");
  assert.equal(m.reasonOf(permission), "permission");
  // Also over a hand-made "helper in Working" mark, as before.
  const parked = agent({ metadata: { [H]: waitMark(), [c.PARK_KEY]: { at: iso(T0), where: "working" }, ...question } });
  assert.equal(m.sectionOf(parked, T0 + 3 * MIN), "waiting");
  // The watcher does not start while the user is asked something.
  const w = world({ agent: { metadata: question } });
  assert.equal(w.watch.observe(w.state.agent), null);
  assert.equal(await w.watch.consider(w.state.agent), null);
  assert.equal(w.state.reads, 0);
});

// ---------------------------------------------------------------- parking and the race

test("parking: Parked and the hand-made Working mark behave as before", () => {
  const now = T0 + 3 * MIN;
  const parkedOnly = agent({ metadata: { [c.PARK_KEY]: { at: iso(T0) } } });
  assert.equal(m.sectionOf(parkedOnly, now), "parked");
  const handWorking = agent({ metadata: { [c.PARK_KEY]: { at: iso(T0), where: "working" } } });
  assert.equal(m.sectionOf(handWorking, now), "working");
  // Parked by the user stays parked even while helpers run.
  assert.equal(m.sectionOf(agent({ metadata: { [c.PARK_KEY]: { at: iso(T0) }, [H]: waitMark() } }), now), "parked");
  // No mark: as before.
  assert.equal(m.sectionOf(agent(), now), "waiting");
  assert.equal(m.sectionOf(agent({ status: "running", requiresAttention: false, attentionReason: null }), now), "working");
});

test("un-park race: the turn-end un-park never removes wait, whichever write lands first", async () => {
  const meta = { [c.PARK_KEY]: { at: iso(T0), where: "working" } };
  const writes = [];
  const paseo = { agents: { ref: () => ({ setMetadata: async (patch) => { writes.push(patch); Object.assign(meta, patch); for (const k of Object.keys(meta)) if (meta[k] === null) delete meta[k]; } }) } };
  const hookAgent = (metadata) => ({ id: "a1", cwd: ROOT + "/projects", background: false, metadata });
  const turnEnd = (metadata) =>
    park.writeHookMetadata(paseo, hookAgent(metadata), { why: "turn ended", waiting: { since: iso(T0), reason: "finished" } }, () => {});

  // 1. The app's wait lands first, the hook's un-park after (with the older or the newer payload).
  meta[H] = waitMark();
  await turnEnd({ ...meta });
  assert.equal(writes.at(-1)[c.PARK_KEY], null);
  assert.ok(!(H in writes.at(-1)));
  assert.equal(m.sectionOf(agent({ metadata: { ...meta } }), T0 + 3 * MIN), "working");
  assert.equal(m.helpersRunning(agent({ metadata: { ...meta } }), T0 + 3 * MIN), true);

  // 2. The hook's un-park first, then the app's verdict: the same end state.
  delete meta[H];
  meta[c.PARK_KEY] = { at: iso(T0), where: "working" };
  await turnEnd({ ...meta });
  const w = world({ agent: { metadata: { ...meta } } });
  await w.watch.consider(w.state.agent);
  assert.equal(m.sectionOf(w.state.agent, w.state.now), "working");

  // 3. The turn-start hook removes the mark (also a pending claim); the end hook never does.
  const started = [];
  const paseo2 = { agents: { ref: () => ({ setMetadata: async (patch) => void started.push(patch) }) } };
  await park.writeHookMetadata(paseo2, hookAgent({ [H]: waitMark() }), { why: "turn started", waiting: null, unpark: false, clearHelpers: true }, () => {});
  assert.deepEqual(started, [{ [H]: null }]);
  await park.writeHookMetadata(paseo2, hookAgent({}), { why: "turn started", waiting: null, unpark: false, clearHelpers: true }, () => {});
  assert.equal(started.length, 1);
  // Not for Sam's or Kim's agents, not for background helpers.
  await park.writeHookMetadata(paseo2, { ...hookAgent({ [H]: waitMark() }), cwd: "/srv/alex/other-privat" }, { why: "x", waiting: null, unpark: false, clearHelpers: true }, () => {});
  await park.writeHookMetadata(paseo2, { ...hookAgent({ [H]: waitMark() }), background: true }, { why: "x", waiting: null, unpark: false, clearHelpers: true }, () => {});
  assert.equal(started.length, 1);

  // 4. A new turn starts while the model is asked: the hook removed the claim, nothing is written.
  const r = world({
    judge: async (input) => {
      r.state.calls.push(input);
      const next = { ...r.state.agent.metadata };
      delete next[H];
      r.state.agent = { ...r.state.agent, status: "running", metadata: next };
      return { ok: true, verdict: "wait" };
    },
  });
  assert.deepEqual(await r.watch.consider(r.state.agent), { kind: "lost" });
  assert.equal(r.state.writes.length, 1);
  assert.equal(m.helperMarkOf(r.state.agent), null);
  // 5. Two apps: only the one whose claim is still there calls the model.
  const two = world({ afterWrite: (state, mark) => { if (mark?.state === "pending") state.agent.metadata[H] = { ...mark, by: "other-app" }; } });
  assert.deepEqual(await two.watch.consider(two.state.agent), { kind: "lost" });
  assert.equal(two.state.calls.length, 0);
});

test("server entry: turn start and close clear the mark, the turn end does not, the RPC is wired", () => {
  const source = fs.readFileSync(new URL("../index.server.ts", import.meta.url), "utf8");
  const body = (hook) => {
    const start = source.indexOf('server.addHook("' + hook + '"');
    assert.ok(start > 0, hook);
    return source.slice(start, source.indexOf("\n  });", start));
  };
  assert.match(body("agent.turn.before"), /clearHelpers: true/);
  assert.match(body("agent.close.after"), /clearHelpers: true/);
  assert.doesNotMatch(body("agent.turn.after"), /clearHelpers|HELPERS_KEY/);
  assert.match(source, /server\.handle\(helpersVerdictRpc,/);
  assert.match(source, /createHelperJudge\(\{ run: claudeRunner\(\), log \}\)/);
  // The handler logs lengths and the outcome, never the answer itself.
  const handler = source.slice(source.indexOf("server.handle(helpersVerdictRpc"), source.indexOf("// Claude Code reads project settings"));
  assert.doesNotMatch(handler, /log\([^)]*\+ answer[^.]/);
  assert.match(handler, /answer\.length/);
  // The app wires the watcher and the marker.
  const app = fs.readFileSync(new URL("../client/cockpit.tsx", import.meta.url), "utf8");
  assert.match(app, /useHelperVerdicts\(\);/);
  assert.match(app, /helpersRunning\(agent\) \? helpersMarker\(\) : null/);
  assert.match(app, /timeline\.refetch\(\{ \.\.\.options, wholeTurns: true, projection: "projected" \}\)/);
});

// ---------------------------------------------------------------- Mac

test("Mac sessions: the same path; an unreadable history falls back to today's behaviour", async () => {
  const mac = { ref: { key: "mac-host:m1" }, id: "m1", hostId: "mac-host", cwd: "/mac/sam/x" };
  const ok = world({ agent: mac });
  assert.deepEqual(await ok.watch.consider(ok.state.agent), { kind: "marked", state: "wait" });
  assert.equal(m.sectionOf(ok.state.agent, ok.state.now), "working");
  for (const readTimeline of [
    async () => { throw new Error("host not connected"); },
    async () => ({ entries: [], error: "unknown agent" }),
    async () => null,
  ]) {
    const w = world({ agent: mac, readTimeline });
    assert.deepEqual(await w.watch.consider(w.state.agent), { kind: "unreadable" });
    assert.equal(w.state.calls.length, 0);
    assert.equal(w.state.writes.length, 0);
    assert.equal(m.sectionOf(w.state.agent, w.state.now), "waiting");
    assert.deepEqual(w.state.logs, ["helpers m1: history not readable, no check"]);
  }
  // Background helpers are never looked at.
  const bg = world({ agent: { background: true } });
  assert.equal(bg.watch.observe(bg.state.agent), null);
  assert.equal(await bg.watch.consider(bg.state.agent), null);
});

// ---------------------------------------------------------------- no session text

test("no session text in logs or stored errors", async (t) => {
  // The app's watcher: answer text never in its log lines or the mark.
  const w = world({ entries: [user(SECRET + " ask", "t1"), launch("c1", "t1"), say(SECRET + " helpers run", "t1", 2)] });
  await w.watch.consider(w.state.agent);
  const x = world({ entries: [user(SECRET, "t1"), launch("c1", "t1"), say(SECRET, "t1", 2)], judge: async () => ({ ok: false, error: "limit of 20 helper checks per hour reached" }) });
  await x.watch.consider(x.state.agent);
  assert.ok(w.state.logs.length > 0 && x.state.logs.length > 0);
  assert.ok(!JSON.stringify([w.state.logs, x.state.logs, w.state.writes, x.state.writes]).includes(SECRET));

  // The server's judge with the real runner and a fake `claude` that prints the text it was given.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rc-fake-claude-helpers-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const script = (name, body) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, "#!/bin/sh\ncat >/dev/null\n" + body + "\n", { mode: 0o700 });
    return file;
  };
  const bins = {
    exit: script("exit", `echo "${SECRET} out"; echo "${SECRET} err" >&2; exit 3`),
    chatty: script("chatty", `echo "${SECRET} WAIT"`),
    missing: path.join(dir, "does-not-exist"),
  };
  const logs = [];
  const results = {};
  for (const [kind, bin] of Object.entries(bins)) {
    const judge = v.createHelperJudge({ run: s.claudeRunner([], bin), log: (line) => logs.push(line) });
    results[kind] = await judge.judge({ answer: SECRET + " answer", launched: 2, reported: 0 });
  }
  assert.equal(results.exit.ok, false);
  assert.match(results.exit.error, /exited with code 3/);
  assert.deepEqual(results.chatty, { ok: true, verdict: "unclear" });
  assert.match(results.missing.error, /ENOENT/);
  assert.equal(logs.length, 2);
  assert.ok(!JSON.stringify([results, logs]).includes(SECRET));

  // The server's hook log lines name the agent only.
  const hookLogs = [];
  const paseo = { agents: { ref: () => ({ setMetadata: async () => {} }) } };
  await park.writeHookMetadata(paseo, { id: "a1", cwd: ROOT, metadata: { [H]: { turn: SECRET, at: iso(T0), state: "wait" } } }, { why: "turn started", waiting: null, unpark: false, clearHelpers: true }, (line) => hookLogs.push(line));
  assert.deepEqual(hookLogs, ["helpers mark cleared for agent a1 (turn started)"]);
});

// ---------------------------------------------------------------- fast path: the hold

// A judge that answers only when told to, so the state during the model call can be looked at.
function slowJudge() {
  let answer;
  const asked = [];
  const judge = (input) => {
    asked.push(input);
    return new Promise((resolve) => (answer = resolve));
  };
  return { judge, asked, answer: (result) => answer(result) };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("hold: Working at once while the model is asked, before any verdict is stored", async () => {
  const slow = slowJudge();
  const w = world({ judge: slow.judge });
  // Turn just ended, nothing stored: Waiting, as before.
  assert.equal(m.sectionOf(w.state.agent, w.state.now), "waiting");
  const running = w.watch.consider(w.state.agent);
  await settle();
  assert.equal(slow.asked.length, 1);
  // Only the claim is stored, yet the session already shows in Working, marked "helpers running".
  assert.equal(m.helperMarkOf(w.state.agent).state, "pending");
  assert.equal(m.sectionOf(w.state.agent, w.state.now), "working");
  assert.equal(m.helpersRunning(w.state.agent, w.state.now), true);
  slow.answer({ ok: true, verdict: "wait" });
  assert.deepEqual(await running, { kind: "marked", state: "wait" });
  assert.equal(m.sectionOf(w.state.agent, w.state.now), "working");
  // Without a ref (an offline row) no hold applies; the stored WAIT does.
  const { ref, ...noRef } = w.state.agent;
  assert.equal(m.sectionOf(noRef, w.state.now), "working");
});

test("hold: ASK, DONE, unclear and failures move it to Waiting at once, even before the write lands", async () => {
  for (const result of [{ ok: true, verdict: "ask" }, { ok: true, verdict: "done" }, { ok: true, verdict: "unclear" }, { ok: false, error: "limit of 20 helper checks per hour reached" }]) {
    const slow = slowJudge();
    let atWrite = null;
    const w = world({
      judge: slow.judge,
      afterWrite: (state, mark) => {
        if (mark && mark.state !== "pending") atWrite = m.helperHolds.get("server:a1", state.now);
      },
    });
    const running = w.watch.consider(w.state.agent);
    await settle();
    assert.equal(m.sectionOf(w.state.agent, w.state.now), "working");
    slow.answer(result);
    const outcome = await running;
    assert.equal(outcome.kind, "marked");
    assert.equal(atWrite, null, JSON.stringify(result));
    assert.equal(m.sectionOf(w.state.agent, w.state.now), "waiting", JSON.stringify(result));
  }
});

test("hold: bounded; no verdict within HELPERS_HOLD_MS means Waiting", async () => {
  assert.equal(hold.HELPERS_HOLD_MS, 15_000);
  const slow = slowJudge();
  const w = world({ judge: slow.judge });
  void w.watch.consider(w.state.agent);
  await settle();
  const start = w.state.now;
  assert.equal(m.sectionOf(w.state.agent, start + hold.HELPERS_HOLD_MS - 1), "working");
  assert.equal(m.sectionOf(w.state.agent, start + hold.HELPERS_HOLD_MS), "waiting");
});

test("hold: questions, permission requests, a '?' answer, a closed gate and an old turn never hold", async () => {
  const slow = slowJudge();
  const w = world({ judge: slow.judge });
  void w.watch.consider(w.state.agent);
  await settle();
  const now = w.state.now;
  const question = { [c.QUESTION_KEY]: { ids: ["q1"], since: iso(T0) } };
  assert.equal(m.sectionOf({ ...w.state.agent, metadata: { ...w.state.agent.metadata, ...question } }, now), "waiting");
  assert.equal(m.sectionOf({ ...w.state.agent, attentionReason: "permission" }, now), "waiting");
  // Parked by the user stays parked.
  assert.equal(m.sectionOf({ ...w.state.agent, metadata: { [c.PARK_KEY]: { at: iso(T0) } } }, now), "parked");
  // An answer ending in a question: ASK, no hold, no call.
  const q = world({ entries: [user("go", "t1"), launch("c1", "t1"), say("Helpers run. Shall I deploy too?", "t1", 2)] });
  await q.watch.consider(q.state.agent);
  assert.equal(m.helperHolds.get("server:a1", q.state.now), null);
  assert.equal(m.sectionOf(q.state.agent, q.state.now), "waiting");
  // No helpers: nothing held.
  const plain = world({ entries: [user("What is 2+2?", "t1"), say("4.", "t1", 1)] });
  await plain.watch.consider(plain.state.agent);
  assert.equal(m.helperHolds.get("server:a1", plain.state.now), null);
  // Over an hour after the turn end: no check, no hold.
  const old = world({ now: T0 + 2 * MIN + 61 * MIN, agent: { lastActivityAt: iso(T0 + 2 * MIN + 61 * MIN) } });
  await old.watch.consider(old.state.agent);
  assert.equal(m.helperHolds.get("server:a1", old.state.now), null);
});

test("hold: a new turn drops it; a failed read or an error holds nothing", async () => {
  const slow = slowJudge();
  const w = world({ judge: slow.judge });
  void w.watch.consider(w.state.agent);
  await settle();
  let told = 0;
  const stop = m.helperHolds.subscribe(() => (told += 1));
  // Seen running (inside the list filter): the hold goes without an announcement.
  w.watch.observe({ ...w.state.agent, status: "running" });
  stop();
  assert.equal(told, 0);
  assert.equal(m.helperHolds.get("server:a1", w.state.now), null);
  assert.equal(m.sectionOf({ ...w.state.agent, status: "idle", metadata: {} }, w.state.now), "waiting");
  const unreadable = world({ readTimeline: async () => ({ entries: [], error: "unknown agent" }) });
  await unreadable.watch.consider(unreadable.state.agent);
  assert.equal(m.helperHolds.get("server:a1", unreadable.state.now), null);
  const broken = world({ judge: async () => ({ ok: true, verdict: "wait" }), afterWrite: (_s, mark) => { if (mark?.state === "wait") throw new Error("write refused"); } });
  assert.deepEqual(await broken.watch.consider(broken.state.agent), { kind: "lost" });
  assert.equal(m.helperHolds.get("server:a1", broken.state.now), null);
});

test("hold: two apps; the one that lost the claim holds until the other app's verdict arrives", async () => {
  // This app's claim is overwritten by another app's pending claim for the same turn.
  const w = world({ afterWrite: (state, mark) => { if (mark?.state === "pending") state.agent.metadata[H] = { ...mark, by: "other-app" }; } });
  assert.deepEqual(await w.watch.consider(w.state.agent), { kind: "lost" });
  assert.equal(w.state.calls.length, 0);
  assert.equal(m.sectionOf(w.state.agent, w.state.now), "working");
  // The other app stores DONE for this turn: Waiting at once. WAIT: Working, by the stored mark.
  const base = m.helperMarkOf(w.state.agent);
  assert.equal(m.sectionOf({ ...w.state.agent, metadata: { [H]: { ...base, state: "done" } } }, w.state.now), "waiting");
  assert.equal(m.sectionOf({ ...w.state.agent, metadata: { [H]: { ...base, state: "failed" } } }, w.state.now), "waiting");
  assert.equal(m.sectionOf({ ...w.state.agent, metadata: { [H]: { ...base, state: "wait" } } }, w.state.now), "working");
  // A mark of an earlier turn does not end the hold of this one.
  assert.equal(m.sectionOf({ ...w.state.agent, metadata: { [H]: { ...base, turn: "t0", state: "ask" } } }, w.state.now), "working");
  // A slower app that finds the other app's claim already stored holds as well, without a call.
  const late = world({ agent: { metadata: { [H]: { turn: "t1", at: iso(T0 + 2 * MIN), state: "pending", by: "other-app" } } } });
  assert.deepEqual(await late.watch.consider(late.state.agent), { kind: "known" });
  assert.equal(late.state.calls.length + late.state.writes.length, 0);
  assert.equal(m.sectionOf(late.state.agent, late.state.now), "working");
  // A finished verdict already stored: no hold.
  const done = world({ agent: { metadata: { [H]: { turn: "t1", at: iso(T0 + 2 * MIN), state: "ask", by: "other-app" } } } });
  assert.deepEqual(await done.watch.consider(done.state.agent), { kind: "known" });
  assert.equal(m.sectionOf(done.state.agent, done.state.now), "waiting");
  // A new turn started while this app waited for its claim: no hold.
  const moved = world({ afterWrite: (state, mark) => { if (mark?.state === "pending") state.agent = { ...state.agent, status: "running", metadata: {} }; } });
  assert.deepEqual(await moved.watch.consider(moved.state.agent), { kind: "lost" });
  assert.equal(m.helperHolds.get("server:a1", moved.state.now), null);
});

test("shorter waits: settle 250 ms, claim 1 s; an open turn without an answer yet is read once more", async () => {
  assert.equal(h.HELPERS_SETTLE_MS, 250);
  assert.equal(h.HELPERS_CLAIM_WAIT_MS, 1000);
  const slept = [];
  let reads = 0;
  const first = [user("go", "t1"), launch("c1", "t1")];
  const second = [...first, say("Two helpers are running; I will report back.", "t1", 2)];
  const w = world({ readTimeline: async () => ({ entries: ++reads === 1 ? first : second, error: null }) });
  w.deps.sleep = async (ms) => void slept.push(ms);
  const watch = h.createHelperWatch(w.deps);
  assert.deepEqual(await watch.consider(w.state.agent), { kind: "marked", state: "wait" });
  assert.equal(reads, 2);
  assert.deepEqual(slept, [h.HELPERS_SETTLE_MS, h.HELPERS_RESETTLE_MS, h.HELPERS_CLAIM_WAIT_MS]);
  assert.equal(w.state.calls[0].answer, "Two helpers are running; I will report back.");
  // With the answer there at once: one read, no extra pause.
  const x = world();
  const pauses = [];
  x.deps.sleep = async (ms) => void pauses.push(ms);
  await h.createHelperWatch(x.deps).consider(x.state.agent);
  assert.equal(x.state.reads, 1);
  assert.deepEqual(pauses, [h.HELPERS_SETTLE_MS, h.HELPERS_CLAIM_WAIT_MS]);
});

test("hold store: announces set, drop and the run-out; quiet drop and stale timers announce nothing", () => {
  const timers = [];
  const store = hold.createHelperHolds({ set: (run, ms) => (timers.push({ run, ms }), timers.length), clear: () => {} });
  let told = 0;
  store.subscribe(() => (told += 1));
  store.set("k", "t1", 1000);
  assert.equal(told, 1);
  assert.deepEqual(store.get("k", 1000 + hold.HELPERS_HOLD_MS - 1), { turn: "t1", until: 1000 + hold.HELPERS_HOLD_MS });
  assert.equal(store.get("k", 1000 + hold.HELPERS_HOLD_MS), null);
  assert.ok(timers[0].ms >= hold.HELPERS_HOLD_MS);
  timers[0].run();
  assert.equal(told, 2);
  assert.equal(store.get("k", 1000), null);
  // A newer hold of the same session is not ended by the older timer.
  store.set("k", "t1", 2000);
  store.set("k", "t2", 3000);
  timers[1].run();
  assert.equal(store.get("k", 3000).turn, "t2");
  const before = told;
  store.drop("k", true);
  store.drop("k");
  assert.equal(told, before);
  store.set("k", "t3", 4000);
  store.drop("k");
  assert.equal(told, before + 2);
  assert.ok(store.version() >= told);
});

test("app wiring: the watcher fills the holds and the list and rows redraw on every change", () => {
  const app = fs.readFileSync(new URL("../client/cockpit.tsx", import.meta.url), "utf8");
  assert.match(app, /holds: helperHolds,/);
  assert.match(app, /useSyncExternalStore\(helperHolds\.subscribe, helperHolds\.version, helperHolds\.version\)/);
  const cockpit = app.slice(app.indexOf("export function Cockpit("), app.indexOf("export function Cockpit(") + 200);
  assert.match(cockpit, /useHelperHolds\(\);/);
  const row = app.slice(app.indexOf("function AgentRow("), app.indexOf("const grade = agent ? gradeOf(agent)", app.indexOf("function AgentRow(")));
  assert.match(row, /useHelperHolds\(\);/);
});

test.after(() => {
  m.helperHolds.clearAll();
  fs.rmSync(out, { recursive: true, force: true });
});
