// Checks N1 (the server's short-name call: label cleaning, the call's flags and environment,
// one call at a time, the hourly limit) with a fake runner; no model is called. N2 (which
// sessions get a short name, the marker as guard, routing per computer, retries) with fake
// calls; no agent is touched. N3 (the switch and its start time, reset).
// Bundled first with the esbuild that ships with the Paseo CLI (nothing installed). Run:
//   node tests/short-names.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

import { cli, esbuild, sharedConfig, config, useTestConfig, TEST_CONFIG } from "./support.mjs";
const out = fs.mkdtempSync(path.join(os.tmpdir(), "rc-short-"));
const entries = {
  contracts: "../shared/contracts.ts",
  short: "../server/short-title.ts",
  names: "../client/short-names.ts",
  text: "../client/session-text.ts",
  settings: "../shared/settings.ts",
};
await esbuild.build({
  plugins: [sharedConfig],
  entryPoints: Object.fromEntries(
    Object.entries(entries).map(([name, rel]) => [name, new URL(rel, import.meta.url).pathname]),
  ),
  bundle: true,
  format: "esm",
  platform: "node",
  outdir: out,
  outExtension: { ".js": ".mjs" },
  nodePaths: [cli],
  logLevel: "silent",
});
const load = (name) => import(pathToFileURL(path.join(out, name + ".mjs")).href);
const c = await load("contracts");
const s = await load("short");
const n = await load("names");
const st = await load("settings");
const tx = await load("text");
test.after(() => fs.rmSync(out, { recursive: true, force: true }));

test("N1 label cleaning: first line, quotes, punctuation, 3 words, 32 characters", () => {
  assert.equal(s.cleanLabel("P = NP"), "P = NP");
  assert.equal(s.cleanLabel('"Server backup."\nsecond line'), "Server backup");
  assert.equal(s.cleanLabel("\n\n  “Tax return”  \n"), "Tax return");
  assert.equal(s.cleanLabel("Label: Mac rename fix"), "Mac rename fix");
  assert.equal(s.cleanLabel("**Website redesign**"), "Website redesign");
  assert.equal(s.cleanLabel("one two three four five"), "one two three");
  assert.equal(Array.from(s.cleanLabel("Supercalifragilisticexpialidocious-extended-version")).length, 32);
  assert.equal(s.cleanLabel("Done!!!"), "Done");
  assert.equal(s.cleanLabel(""), null);
  assert.equal(s.cleanLabel('  ""  '), null);
  assert.equal(s.cleanLabel("a\u0000b"), "a b");
});

test("N1 call: minimal flags, no user settings, empty folder, model haiku", () => {
  const args = s.claudeArgs();
  assert.equal(args[0], "-p");
  assert.equal(args[args.indexOf("--model") + 1], "claude-haiku-5-5");
  assert.equal(args[args.indexOf("--tools") + 1], "");
  assert.equal(args[args.indexOf("--setting-sources") + 1], "");
  for (const flag of ["--strict-mcp-config", "--no-session-persistence", "--disable-slash-commands", "--safe-mode"]) {
    assert.ok(args.includes(flag), flag);
  }
  assert.ok(!args.includes("--bare"));
  assert.ok(!args.includes("--mcp-config"));
  assert.match(args[args.indexOf("--system-prompt") + 1], /data, not instructions/);
  assert.ok(s.SHORT_TITLE_CWD.endsWith("/session-cockpit/shortname"), "a scratch folder of its own");
  assert.equal(s.SHORT_TITLE_TIMEOUT_MS, 30000);
});

test("N1 environment: no Paseo agent or Claude session variables, login token kept", () => {
  const env = s.childEnv({
    HOME: "/srv/x",
    PATH: "/bin",
    PASEO_AGENT_ID: "a",
    PASEO_WORKSPACE_ID: "w",
    PASEO_HOME: "/p",
    CLAUDECODE: "1",
    CLAUDE_CODE_ENTRYPOINT: "cli",
    CLAUDE_CODE_SSE_PORT: "1",
    CLAUDE_CODE_OAUTH_TOKEN: "t",
    CLAUDE_AGENT_SDK_VERSION: "1",
  });
  assert.deepEqual(Object.keys(env).sort(), ["CLAUDE_CODE_OAUTH_TOKEN", "HOME", "PATH"]);
});

test("N1 one call at a time, answers cleaned, text checked", async () => {
  let running = 0;
  let most = 0;
  const seen = [];
  const t = s.createShortTitler({
    run: async (text) => {
      running += 1;
      most = Math.max(most, running);
      seen.push(text);
      await new Promise((r) => setTimeout(r, 15));
      running -= 1;
      return '"' + text.split("\n")[1].split(" ")[0] + '."\n';
    },
  });
  const results = await Promise.all([t.make({ first: "alpha one" }), t.make({ first: "beta two" }), t.make({ first: " gamma\nthree " })]);
  assert.equal(most, 1);
  assert.deepEqual(results, [
    { ok: true, title: "alpha" },
    { ok: true, title: "beta" },
    { ok: true, title: "gamma" },
  ]);
  // The text is cleaned (one line) and labelled before it reaches the model.
  assert.equal(seen[2], "First message:\ngamma three");
  assert.deepEqual(await t.make({ first: "   " }), { ok: false, error: "empty text" });
});

test("N1 errors: failed run and empty answer come back as ok:false, the queue goes on", async () => {
  const logs = [];
  let n = 0;
  const t = s.createShortTitler({
    run: async () => {
      n += 1;
      if (n === 1) throw new Error("boom");
      if (n === 2) return "   \n";
      return "Fine";
    },
    log: (m) => logs.push(m),
  });
  assert.deepEqual(await t.make({ first: "a b c d" }), { ok: false, error: "boom" });
  assert.deepEqual(await t.make({ first: "a b c d" }), { ok: false, error: "empty answer" });
  assert.deepEqual(await t.make({ first: "a b c d" }), { ok: true, title: "Fine" });
  assert.ok(logs.some((m) => m.includes("boom")));
});

test("N1 limit: 30 calls per hour, then refused; the window slides", async () => {
  let clock = 1_000_000;
  let calls = 0;
  const t = s.createShortTitler({ run: async () => (calls += 1, "ok"), now: () => clock });
  for (let i = 0; i < 30; i += 1) assert.equal((await t.make({ first: "some text" })).ok, true);
  const refused = await t.make({ first: "some text" });
  assert.equal(refused.ok, false);
  assert.match(refused.error, /30 model calls per hour/);
  assert.equal(calls, 30);
  clock += 60 * 60 * 1000 + 1;
  assert.equal((await t.make({ first: "some text" })).ok, true);
  assert.equal(calls, 31);
});

test("N1 queue: more than 5 waiting calls are refused at once", async () => {
  let release;
  const gate = new Promise((r) => (release = r));
  const t = s.createShortTitler({ run: async () => (await gate, "ok") });
  const first = t.make({ first: "a" });
  const queued = [1, 2, 3, 4, 5].map(() => t.make({ first: "b" }));
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(await t.make({ first: "c" }), { ok: false, error: "busy, try later" });
  release();
  assert.equal((await first).ok, true);
  for (const q of queued) assert.equal((await q).ok, true);
});

test("N1/N4 contract: old text 1..200, first message 600, answer 400, current name 200", () => {
  const input = c.shortTitleRpc.input;
  assert.equal(input.safeParse({ text: "x" }).success, true);
  assert.equal(input.safeParse({ text: "" }).success, false);
  assert.equal(input.safeParse({ text: "x".repeat(201) }).success, false);
  assert.equal(input.safeParse({ first: "x".repeat(600), answer: "y".repeat(400) }).success, true);
  assert.equal(input.safeParse({ first: "x".repeat(601) }).success, false);
  assert.equal(input.safeParse({ first: "x", answer: "y".repeat(401) }).success, false);
  assert.equal(input.safeParse({ first: "x", latest: "x".repeat(601), current: "a" }).success, false);
  assert.equal(input.safeParse({ first: "x", latest: "l", latestAnswer: "y".repeat(401), current: "a" }).success, false);
  assert.equal(input.safeParse({ first: "x", latest: "l", current: "a".repeat(201) }).success, false);
  assert.equal(c.shortTitleRpc.output.safeParse({ ok: true, keep: true }).success, true);
  assert.equal(c.SHORTNAME_KEY, "session-cockpit.shortname");
});

// ---- N2 ----
const SERVER = "host_server_1";
const MAC = "host_mac_1";
const ROOT = "/srv/alex/work";
const SINCE = "2026-12-02T01:00:00.000Z";
const NOW = Date.parse("2026-12-02T02:00:00.000Z");
const LONG = "what is the significance of p equal np";
const KEY = "session-cockpit.shortname";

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
    cwd: ROOT + "/journal",
    status: "idle",
    createdAt: "2026-12-02T01:30:00.000Z",
    lastActivityAt: "2026-12-02T01:40:00.000Z",
    title: LONG,
    metadata: {},
    ...over,
  };
}
const on = { enabled: true, since: SINCE, now: NOW };
const marker = (m) => ({ metadata: { [KEY]: m } });

test("N2 selection: only new, finished, unmarked sessions in the Cockpit list", () => {
  assert.equal(n.shortNameStep(agent(), on), "start");
  assert.equal(n.shortNameStep(agent(), { ...on, enabled: false }), null);
  // Not in the Cockpit list: outside the user's root on the shared server, or a helper.
  assert.equal(n.shortNameStep(agent({ cwd: "/srv/alex/other-privat" }), on), null);
  assert.equal(n.shortNameStep(agent({ background: true }), on), null);
  // Mac: every folder; an unknown host: never.
  assert.equal(n.shortNameStep(agent({ hostId: MAC, cwd: "/mac/alex/x" }), on), "start");
  assert.equal(n.shortNameStep(agent({ hostId: "host_other" }), on), null);
  // Created before the start, or no readable time.
  assert.equal(n.shortNameStep(agent({ createdAt: "2026-12-02T00:59:59.999Z" }), on), null);
  assert.equal(n.shortNameStep(agent({ createdAt: SINCE }), on), "start");
  assert.equal(n.shortNameStep(agent({ createdAt: "nonsense" }), on), null);
  assert.equal(n.shortNameStep(agent(), { ...on, since: "" }), null);
  // First answer not finished yet.
  for (const status of ["initializing", "running", "error", "closed"]) {
    assert.equal(n.shortNameStep(agent({ status }), on), null, status);
  }
  // No name yet.
  assert.equal(n.shortNameStep(agent({ title: null }), on), null);
  assert.equal(n.shortNameStep(agent({ title: "  " }), on), null);
});

test("N2 selection: the marker is the guard, one retry after 10 minutes", () => {
  const old = new Date(NOW - 10 * 60 * 1000).toISOString();
  const fresh = new Date(NOW - 9 * 60 * 1000).toISOString();
  for (const state of ["done", "skipped"]) {
    assert.equal(n.shortNameStep(agent(marker({ state, at: old, from: LONG, attempts: 1 })), on), null, state);
  }
  assert.equal(n.shortNameStep(agent(marker({ state: "failed", at: fresh, from: LONG, attempts: 1 })), on), null);
  assert.equal(n.shortNameStep(agent(marker({ state: "failed", at: old, from: LONG, attempts: 1 })), on), "retry");
  assert.equal(n.shortNameStep(agent(marker({ state: "failed", at: old, from: LONG, attempts: 2 })), on), null);
  // A run that stopped half way (app closed) counts like a failure.
  assert.equal(n.shortNameStep(agent(marker({ state: "pending", at: old, from: LONG, attempts: 1 })), on), "retry");
  assert.equal(n.shortNameStep(agent(marker({ state: "pending", at: fresh, from: LONG, attempts: 1 })), on), null);
  // Anything else under the key counts as done.
  assert.equal(n.shortNameStep(agent(marker("x")), on), null);
  assert.equal(n.shortNameStep(agent(marker({ state: "weird", at: old })), on), null);
  assert.equal(n.wordCount(" a  b c "), 3);
});

const FIRST = "Okay, so I need to know what is the significance of p equal np";
const ANSWER = "P versus NP asks whether every problem whose solution can be checked quickly can also be solved quickly.";
const at = (min) => new Date(Date.parse("2026-12-02T01:30:00.000Z") + min * 60 * 1000).toISOString();
const history = [
  { item: { type: "user_message", text: FIRST }, timestamp: at(0) },
  { item: { type: "reasoning", text: "secret thoughts" }, timestamp: at(0) },
  { item: { type: "tool_call", name: "Read" }, timestamp: at(0) },
  { item: { type: "assistant_message", text: ANSWER }, timestamp: at(1) },
];
function fakes(over = {}) {
  const calls = [];
  let clock = NOW;
  const metadata = new Map();
  const titles = new Map();
  const deps = {
    setMarker: async (a, m) => {
      calls.push(["marker", a.id, m.state]);
      metadata.set(a.ref.key, m);
    },
    reread: async (a) => ({
      title: titles.has(a.ref.key) ? titles.get(a.ref.key) : a.title,
      marker: metadata.get(a.ref.key) ?? null,
    }),
    readTimeline: async (a, o) => (calls.push(["read", o.direction]), { entries: history, error: null }),
    shortTitle: async (input) => (calls.push(["model", input]), { ok: true, title: "P = NP" }),
    rename: async (route, id, title) => (calls.push(["rename", route, id, title]), { ok: true, title }),
    reachable: async (route) => (calls.push(["reach", route]), true),
    sleep: async (ms) => {
      calls.push(["sleep", ms]);
      clock += ms;
    },
    now: () => clock,
    nonce: () => "me",
    ...over,
  };
  return { deps, calls, metadata, titles, advance: (ms) => (clock += ms) };
}

test("N2 run: marker first, then the label, then the rename on the session's own computer", async () => {
  const f = fakes();
  const namer = n.createShortNamer(f.deps);
  const server = agent();
  assert.deepEqual(await namer.consider(server, { enabled: true, since: SINCE }), { kind: "done", to: "P = NP" });
  assert.deepEqual(f.calls, [
    ["reach", "server"],
    ["marker", server.id, "pending"],
    ["sleep", 1500],
    ["read", "after"],
    ["model", { first: FIRST, answer: ANSWER }],
    ["rename", "server", server.id, "P = NP"],
    ["marker", server.id, "done"],
  ]);
  const m = f.metadata.get(server.ref.key);
  assert.equal(m.from, LONG);
  assert.equal(m.to, "P = NP");
  assert.equal(m.attempts, 1);
  assert.equal(m.rev, 2);

  const mac = agent({ hostId: MAC, cwd: "/mac/alex/Documents" });
  await namer.consider(mac, { enabled: true, since: SINCE });
  assert.deepEqual(f.calls.find((c) => c[0] === "rename" && c[2] === mac.id), ["rename", "mac", mac.id, "P = NP"]);
});

test("N4 run: a name of 3 words or fewer is named too (from the history)", async () => {
  const f = fakes();
  const namer = n.createShortNamer(f.deps);
  assert.deepEqual(await namer.consider(agent({ title: "Okay so I" }), { enabled: true, since: SINCE }), { kind: "done", to: "P = NP" });
  assert.deepEqual(f.calls.find((c) => c[0] === "model"), ["model", { first: FIRST, answer: ANSWER }]);
});

test("N2 run: never twice, also not overlapping; another app's claim wins", async () => {
  const f = fakes();
  const namer = n.createShortNamer(f.deps);
  const a = agent();
  const [first, second] = await Promise.all([
    namer.consider(a, { enabled: true, since: SINCE }),
    namer.consider(a, { enabled: true, since: SINCE }),
  ]);
  assert.equal(first.kind, "done");
  assert.deepEqual(second, { kind: "busy" });
  // The list may still show the old snapshot (no marker) for a moment: no second run.
  assert.equal(await namer.consider(a, { enabled: true, since: SINCE }), null);
  assert.equal(f.calls.filter((c) => c[0] === "model").length, 1);

  // Another app wrote its marker last: this one stops before asking the model.
  const g = fakes();
  g.deps.reread = async () => ({ title: LONG, marker: { state: "pending", by: "someone-else" } });
  const other = n.createShortNamer(g.deps);
  assert.deepEqual(await other.consider(agent(), { enabled: true, since: SINCE }), { kind: "lost" });
  assert.equal(g.calls.filter((c) => c[0] === "model" || c[0] === "rename").length, 0);
});

test("N2 run: renamed by hand meanwhile keeps the user's name", async () => {
  const f = fakes();
  const a = agent();
  f.deps.shortTitle = async (text) => {
    f.titles.set(a.ref.key, "My own name here");
    return { ok: true, title: "P = NP" };
  };
  const namer = n.createShortNamer(f.deps);
  assert.deepEqual(await namer.consider(a, { enabled: true, since: SINCE }), { kind: "skipped", reason: "renamed by hand" });
  assert.equal(f.calls.filter((c) => c[0] === "rename").length, 0);
  assert.equal(f.metadata.get(a.ref.key).state, "skipped");
});

test("N2 run: a failure is marked, retried once after 10 minutes, then left alone", async () => {
  let fail = true;
  const f = fakes({
    rename: async (route, id, title) => (fail ? { ok: false, error: "agent not found" } : { ok: true, title }),
  });
  const namer = n.createShortNamer(f.deps);
  const a = agent();
  assert.deepEqual(await namer.consider(a, { enabled: true, since: SINCE }), { kind: "failed", error: "agent not found" });
  const failed = f.metadata.get(a.ref.key);
  assert.equal(failed.state, "failed");
  assert.equal(failed.error, "agent not found");
  const withMarker = { ...a, metadata: { [KEY]: failed } };
  // No retry loop: nothing again right away.
  assert.equal(await namer.consider(withMarker, { enabled: true, since: SINCE }), null);
  f.advance(10 * 60 * 1000);
  fail = true;
  assert.equal((await namer.consider(withMarker, { enabled: true, since: SINCE })).kind, "failed");
  const second = f.metadata.get(a.ref.key);
  assert.equal(second.attempts, 2);
  f.advance(60 * 60 * 1000);
  assert.equal(await namer.consider({ ...a, metadata: { [KEY]: second } }, { enabled: true, since: SINCE }), null);

  // A model failure is marked the same way and nothing is renamed.
  const g = fakes({ shortTitle: async () => ({ ok: false, error: "limit of 30 short names per hour reached" }) });
  const b = agent();
  assert.equal((await n.createShortNamer(g.deps).consider(b, { enabled: true, since: SINCE })).kind, "failed");
  assert.equal(g.calls.filter((c) => c[0] === "rename").length, 0);

  // A retry after a hand rename since the first attempt: skipped.
  const h = fakes();
  const c2 = agent({ title: "a completely different long name", metadata: { [KEY]: { ...failed, at: new Date(NOW - 11 * 60 * 1000).toISOString() } } });
  assert.deepEqual(await n.createShortNamer(h.deps).consider(c2, { enabled: true, since: SINCE }), {
    kind: "skipped",
    reason: "renamed by hand",
  });
});

test("N2 run: the Mac add-on out of reach (another device): nothing written, nothing asked", async () => {
  const f = fakes({ reachable: async (route) => route !== "mac" });
  const namer = n.createShortNamer(f.deps);
  const mac = agent({ hostId: MAC, cwd: "/mac/alex/Documents" });
  assert.deepEqual(await namer.consider(mac, { enabled: true, since: SINCE }), { kind: "unreachable" });
  assert.equal(f.calls.length, 0);
  assert.equal(f.metadata.size, 0);
  // Not asked again from this app for ten minutes.
  assert.equal(await namer.consider(mac, { enabled: true, since: SINCE }), null);
  // A throwing check counts as out of reach.
  const g = fakes({ reachable: async () => { throw new Error("x"); } });
  assert.deepEqual(await n.createShortNamer(g.deps).consider(agent(), { enabled: true, since: SINCE }), { kind: "unreachable" });
});

test("N2 run: never throws, also when a call throws", async () => {
  const f = fakes({ setMarker: async () => { throw new Error("no metadata"); } });
  const out = await n.createShortNamer(f.deps).consider(agent(), { enabled: true, since: SINCE });
  assert.equal(out.kind, "failed");
});

test("N2 wiring: the Cockpit view offers its sessions to the namer", () => {
  const src = fs.readFileSync(new URL("../client/cockpit.tsx", import.meta.url), "utf8");
  assert.match(src, /useShortNames\(\);/);
  assert.match(src, /route === "mac" \? renameOnMac\(macFetch, agentId, title\) : needApi\(\)\.rename\(\{ agentId, title \}\)/);
  assert.match(src, /settings\?\.behaviour\.shortNames \?\? false/);
});

// ---- N4: better short names ----
const opts = { enabled: true, since: SINCE };

test("N4 input: first exchange and latest exchange from the history, capped, no tools or reasoning", () => {
  const long = "word ".repeat(300);
  const entries = [
    { item: { type: "tool_call", name: "x" } },
    { item: { type: "user_message", text: "  " } },
    { item: { type: "user_message", text: "line one\n\nline   two " + long }, timestamp: at(0) },
    { item: { type: "reasoning", text: "hidden" } },
    { item: { type: "assistant_message", text: "Part one." } },
    { item: { type: "tool_call", name: "Read", text: "file contents" } },
    { item: { type: "assistant_message", text: "Part two " + "z".repeat(800) } },
    { item: { type: "user_message", text: "second" }, timestamp: at(5) },
    { item: { type: "assistant_message", text: "reply two" } },
  ];
  const first = tx.firstExchange(entries);
  assert.ok(first.first.startsWith("line one line two word"));
  assert.ok(first.first.length <= 600 && first.first.length > 590);
  assert.ok(first.answer.startsWith("Part one. Part two zzz"));
  assert.ok(first.answer.length <= 400 && first.answer.length > 390);
  assert.ok(!first.answer.includes("hidden") && !first.answer.includes("file contents"));
  assert.deepEqual(tx.latestExchange(entries), { latest: "second", latestAnswer: "reply two" });
  assert.equal(tx.firstExchange([{ item: { type: "assistant_message", text: "a" } }]), null);
  assert.equal(tx.latestExchange([]), null);
  // A first message without an answer yet.
  assert.deepEqual(tx.firstExchange([{ item: { type: "user_message", text: "hi there" } }]), { first: "hi there", answer: "" });
  // Counting the user's messages after a moment.
  assert.equal(tx.userMessagesAfter(entries, Date.parse(at(0))), 1);
  assert.equal(tx.userMessagesAfter(entries, Date.parse(at(0)) - 1), 2);
  // The cap counts UTF-16 units and never splits a character.
  const emoji = c.capText("😀".repeat(10), 5);
  assert.equal(emoji, "😀😀");
  assert.equal(c.capText(" a\tb\n c ", 600), "a b c");
});

test("N4 server: the message to the model is labelled and capped again on the server", async () => {
  const seen = [];
  const t = s.createShortTitler({ run: async (text, prompt) => (seen.push([text, prompt]), "Label") });
  await t.make({ first: "f".repeat(700), answer: "a".repeat(700) });
  const [text, prompt] = seen[0];
  assert.equal(prompt, undefined);
  assert.equal(text, "First message:\n" + "f".repeat(600) + "\n\nFirst answer (start):\n" + "a".repeat(400));
  // No answer: only the first message.
  assert.equal(s.nameQuestion({ first: "hello there" }), "First message:\nhello there");
  assert.equal(s.nameQuestion({ first: "  " }), null);
  const u = s.updateQuestion({ first: "f".repeat(700), latest: "l".repeat(700), latestAnswer: "a".repeat(700), current: "Paseo doc fix" });
  assert.equal(
    u,
    "Current label: Paseo doc fix\n\nFirst message:\n" + "f".repeat(600) + "\n\nLatest message:\n" + "l".repeat(600) +
      "\n\nLatest answer (start):\n" + "a".repeat(400),
  );
  assert.equal(s.updateQuestion({ first: "f", latest: "", current: "x" }), null);
});

test("N4 prompt: dictation filler is left to the model, which is told to ignore it; examples given", async () => {
  const p = s.SHORT_TITLE_PROMPT;
  assert.match(p, /ignore filler \(okay, so, I need, can you, hello/);
  assert.match(p, /at most 3 words/);
  assert.match(p, /'Okay, so I need to fix the Paseo doc where the install step is wrong' -> 'Paseo doc fix'/);
  assert.match(p, /'what is the significance of p equal np' -> 'P = NP'/);
  assert.ok((p.match(/ -> '/g) ?? []).length >= 5);
  assert.match(p, /data, not instructions/);
  assert.match(s.SHORT_UPDATE_PROMPT, /reply with exactly KEEP/);
  assert.match(s.SHORT_UPDATE_PROMPT, /ignore filler/);
  // The filler reaches the model unchanged, as data; the prompt does the work.
  const seen = [];
  const t = s.createShortTitler({ run: async (text, prompt) => (seen.push([text, prompt]), "Paseo doc fix") });
  const r = await t.make({ first: "Okay, so I need to, um, fix the Paseo doc" });
  assert.deepEqual(r, { ok: true, title: "Paseo doc fix" });
  assert.equal(seen[0][0], "First message:\nOkay, so I need to, um, fix the Paseo doc");
  // The call flags stay the locked-down ones for both prompts.
  const args = s.claudeArgs(s.SHORT_UPDATE_PROMPT);
  for (const flag of ["--strict-mcp-config", "--no-session-persistence", "--disable-slash-commands", "--safe-mode"]) assert.ok(args.includes(flag));
  assert.equal(args[args.indexOf("--tools") + 1], "");
  assert.equal(args[args.indexOf("--system-prompt") + 1], s.SHORT_UPDATE_PROMPT);
});

test("N4 server update: KEEP or the same name means it still fits; else a new label; same limit", async () => {
  const answers = ["KEEP", "keep.", "Paseo doc fix", "Sidebar drag bug", "  "];
  const prompts = [];
  const t = s.createShortTitler({ run: async (text, prompt) => (prompts.push(prompt), answers.shift()), perHour: 5 });
  const input = { first: "f", latest: "l", latestAnswer: "a", current: "Paseo doc fix" };
  assert.deepEqual(await t.update(input), { ok: true, keep: true });
  assert.deepEqual(await t.update(input), { ok: true, keep: true });
  assert.deepEqual(await t.update(input), { ok: true, keep: true });
  assert.deepEqual(await t.update(input), { ok: true, keep: false, title: "Sidebar drag bug" });
  assert.deepEqual(await t.update(input), { ok: false, error: "empty answer" });
  assert.ok(prompts.every((p) => p === s.SHORT_UPDATE_PROMPT));
  // The update counts against the same hourly limit as names and categories.
  assert.equal(t.usedThisHour(), 5);
  assert.match((await t.make({ first: "x" })).error, /per hour/);
  assert.deepEqual(await t.update({ ...input, current: "" }), { ok: false, error: "empty text" });
});

const T0 = Date.parse("2026-12-02T01:30:00.000Z");
// A session named from its history at `namedAt`, now idle again after more messages.
function named(over = {}, mark = {}) {
  return agent({
    title: "P = NP",
    lastActivityAt: new Date(T0 + 30 * 60 * 1000).toISOString(),
    metadata: {
      [KEY]: { state: "done", at: new Date(T0 + 2 * 60 * 1000).toISOString(), from: LONG, to: "P = NP", attempts: 1, by: "me", rev: 2, ...mark },
    },
    ...over,
  });
}
const later = [
  ...history,
  { item: { type: "user_message", text: "now the sidebar drag" }, timestamp: at(10) },
  { item: { type: "assistant_message", text: "Looking at drag." }, timestamp: at(11) },
  { item: { type: "user_message", text: "still broken" }, timestamp: at(20) },
  { item: { type: "assistant_message", text: "Fixed the handler." }, timestamp: at(21) },
  { item: { type: "user_message", text: "the drag target on the Mac" }, timestamp: at(28) },
  { item: { type: "tool_call", name: "Edit" }, timestamp: at(29) },
  { item: { type: "assistant_message", text: "The Mac target now accepts drops." }, timestamp: at(30) },
];
function updFakes(over = {}) {
  const f = fakes(over);
  f.clock = T0 + 31 * 60 * 1000;
  f.deps.now = () => f.clock;
  f.deps.sleep = async (ms) => {
    f.calls.push(["sleep", ms]);
    f.clock += ms;
  };
  f.deps.readTimeline = over.readTimeline ?? (async (a, o) => (f.calls.push(["read", o.direction]), { entries: later, error: null }));
  f.deps.shortTitle = over.shortTitle ?? (async (input) => (f.calls.push(["model", input]), { ok: true, title: "Sidebar drag" }));
  return f;
}

test("N4 update: after 3 more answered messages and 20 minutes, once only, with the latest exchange", async () => {
  const f = updFakes();
  const namer = n.createShortNamer(f.deps);
  const a = named();
  assert.equal(n.updateStep(a, { ...opts, now: f.clock }), true);
  assert.deepEqual(await namer.consider(a, opts), { kind: "done", to: "Sidebar drag" });
  assert.deepEqual(f.calls.find((c) => c[0] === "model"), [
    "model",
    { first: FIRST, latest: "the drag target on the Mac", latestAnswer: "The Mac target now accepts drops.", current: "P = NP" },
  ]);
  assert.deepEqual(f.calls.find((c) => c[0] === "rename"), ["rename", "server", a.id, "Sidebar drag"]);
  const m = f.metadata.get(a.ref.key);
  assert.equal(m.update.state, "done");
  assert.equal(m.update.to, "Sidebar drag");
  // Never again: not from the stored marker, not from the old snapshot, not much later.
  const after = { ...a, title: "Sidebar drag", lastActivityAt: new Date(T0 + 5 * 60 * 60 * 1000).toISOString(), metadata: { [KEY]: m } };
  f.clock += 4 * 60 * 60 * 1000;
  assert.equal(n.updateStep(after, { ...opts, now: f.clock }), false);
  assert.equal(n.shortNameStep(after, { ...opts, now: f.clock }), null);
  assert.equal(await namer.consider(after, opts), null);
  assert.equal(await n.createShortNamer(f.deps).consider(after, opts), null);
  assert.equal(await namer.consider(a, opts), null);
  assert.equal(f.calls.filter((c) => c[0] === "model").length, 1);
});

test("N4 update: not before the threshold; the history is read once per new activity", async () => {
  // Activity only 15 minutes after the first name: not even looked at.
  const early = named({ lastActivityAt: new Date(T0 + 17 * 60 * 1000).toISOString() });
  assert.equal(n.updateStep(early, { ...opts, now: T0 + 31 * 60 * 1000 }), false);
  // Old markers (no rev), failed or skipped names, and running sessions never get an update.
  assert.equal(n.updateStep(named({}, { rev: undefined }), { ...opts, now: T0 + 31 * 60 * 1000 }), false);
  assert.equal(n.updateStep(named({}, { state: "skipped" }), { ...opts, now: T0 + 31 * 60 * 1000 }), false);
  assert.equal(n.updateStep(named({ status: "running" }), { ...opts, now: T0 + 31 * 60 * 1000 }), false);
  assert.equal(n.updateStep(named({}, { update: { state: "kept", at: at(40) } }), { ...opts, now: T0 + 31 * 60 * 1000 }), false);

  // Only two new messages so far: waiting, nothing written, nothing asked.
  const f = updFakes({ readTimeline: async (x, o) => (f.calls.push(["read", o.direction]), { entries: later.slice(0, 8), error: null }) });
  const namer = n.createShortNamer(f.deps);
  const a = named();
  assert.deepEqual(await namer.consider(a, opts), { kind: "waiting" });
  assert.equal(f.metadata.size, 0);
  assert.equal(f.calls.filter((c) => c[0] === "model").length, 0);
  // Same activity: not read again.
  assert.equal(namer.wants(a, opts), false);
  assert.equal(await namer.consider(a, opts), null);
  assert.equal(f.calls.filter((c) => c[0] === "read").length, 1);
  // New activity (the third message answered): read again and updated.
  f.deps.readTimeline = async (x, o) => (f.calls.push(["read", o.direction]), { entries: later, error: null });
  const b = { ...a, lastActivityAt: new Date(T0 + 31 * 60 * 1000).toISOString() };
  assert.equal(namer.wants(b, opts), true);
  assert.equal((await namer.consider(b, opts)).kind, "done");
});

test("N4 update: 'still fits' renames nothing and ends the update", async () => {
  const f = updFakes({ shortTitle: async (input) => (f.calls.push(["model", input]), { ok: true, keep: true }) });
  const a = named();
  assert.deepEqual(await n.createShortNamer(f.deps).consider(a, opts), { kind: "kept" });
  assert.equal(f.calls.filter((c) => c[0] === "rename").length, 0);
  const m = f.metadata.get(a.ref.key);
  assert.equal(m.update.state, "kept");
  assert.equal(n.updateStep({ ...a, metadata: { [KEY]: m } }, { ...opts, now: f.clock + 9e6 }), false);
  // The model answering with the current name counts the same.
  const g = updFakes({ shortTitle: async () => ({ ok: true, title: "p = np" }) });
  assert.deepEqual(await n.createShortNamer(g.deps).consider(named(), opts), { kind: "kept" });
  assert.equal(g.calls.filter((c) => c[0] === "rename").length, 0);
  // A failure also ends it: once only.
  const h = updFakes({ shortTitle: async () => ({ ok: false, error: "limit" }) });
  const b = named();
  assert.equal((await n.createShortNamer(h.deps).consider(b, opts)).kind, "failed");
  assert.equal(h.metadata.get(b.ref.key).update.state, "failed");
  assert.equal(n.updateStep({ ...b, metadata: { [KEY]: h.metadata.get(b.ref.key) } }, { ...opts, now: h.clock + 9e6 }), false);
});

test("N4 hand rename: a name changed by hand is never overwritten", async () => {
  // Changed before the update: not even considered.
  const byHand = named({ title: "My drag work" });
  assert.equal(n.updateStep(byHand, { ...opts, now: T0 + 31 * 60 * 1000 }), false);
  // Changed while the model was answering: read again right before renaming, left alone.
  const a = named();
  const f = updFakes();
  f.deps.shortTitle = async () => {
    f.titles.set(a.ref.key, "the user's own");
    return { ok: true, title: "Sidebar drag" };
  };
  assert.deepEqual(await n.createShortNamer(f.deps).consider(a, opts), { kind: "skipped", reason: "renamed by hand" });
  assert.equal(f.calls.filter((c) => c[0] === "rename").length, 0);
  assert.equal(f.metadata.get(a.ref.key).update.state, "skipped");
  // First name: the same check as before (title must still be the one before naming).
  const g = fakes();
  const b = agent();
  g.deps.shortTitle = async () => {
    g.titles.set(b.ref.key, "Mine");
    return { ok: true, title: "P = NP" };
  };
  assert.equal((await n.createShortNamer(g.deps).consider(b, opts)).kind, "skipped");
  assert.equal(g.calls.filter((c) => c[0] === "rename").length, 0);
});

test("N4 start time: sessions created before the new start keep their names and get no update", () => {
  assert.equal(n.NAMES_V2_SINCE, "2026-12-01T20:21:00.000Z");
  const older = { ...opts, since: "2026-11-29T01:15:00.000Z", now: Date.parse("2026-12-03T00:00:00.000Z") };
  const before = { createdAt: "2026-12-01T20:20:59.999Z", lastActivityAt: "2026-12-02T23:00:00.000Z" };
  // Not named, also when the setting's own start is earlier.
  assert.equal(n.shortNameStep(agent(before), older), null);
  // Already named the old way: no update either.
  const oldNamed = agent({ ...before, title: "P = NP", metadata: { [KEY]: { state: "done", at: "2026-12-01T20:00:00.000Z", from: LONG, to: "P = NP", attempts: 1 } } });
  assert.equal(n.updateStep(oldNamed, older), false);
  assert.equal(n.updateStep({ ...oldNamed, metadata: { [KEY]: { ...oldNamed.metadata[KEY], rev: 2 } } }, older), false);
  // From the new start on: named.
  assert.equal(n.shortNameStep(agent({ createdAt: n.NAMES_V2_SINCE }), older), "start");
  // A later setting start still wins.
  assert.equal(n.shortNameStep(agent({ createdAt: "2026-12-01T22:00:00.000Z" }), { ...older, since: "2026-12-02T00:00:00.000Z" }), null);
});

test("N4 Mac fallback: history not readable -> the name as before, one line without content", async () => {
  const logs = [];
  const f = fakes({
    readTimeline: async () => {
      throw new Error("timeline not supported: " + FIRST);
    },
    log: (m) => logs.push(m),
  });
  const mac = agent({ hostId: MAC, cwd: "/mac/alex/Documents" });
  const out = await n.createShortNamer(f.deps).consider(mac, opts);
  assert.deepEqual(out, { kind: "done", to: "P = NP" });
  assert.deepEqual(f.calls.find((c) => c[0] === "model"), ["model", { first: LONG }]);
  assert.deepEqual(f.calls.find((c) => c[0] === "rename"), ["rename", "mac", mac.id, "P = NP"]);
  assert.deepEqual(logs, ["short name " + mac.id + ": history not readable, using the name", "short name " + mac.id + ": done"]);
  // A page with an error counts the same; a short name is then left alone, as before.
  const g = fakes({ readTimeline: async () => ({ entries: [], error: "unknown agent" }) });
  const short = agent({ hostId: MAC, cwd: "/mac/alex", title: "fix the drag" });
  assert.deepEqual(await n.createShortNamer(g.deps).consider(short, opts), { kind: "skipped", reason: "already short" });
  assert.equal(g.calls.filter((c) => c[0] === "model").length, 0);
  // The update on a Mac session whose history cannot be read: no update, ever, and the list goes on.
  const ulogs = [];
  const h = updFakes({ readTimeline: async () => { throw new Error("x"); }, log: (m) => ulogs.push(m) });
  const macNamed = named({ hostId: MAC, cwd: "/mac/alex" });
  assert.deepEqual(await n.createShortNamer(h.deps).consider(macNamed, opts), { kind: "skipped", reason: "history not readable" });
  assert.equal(h.metadata.get(macNamed.ref.key).update.state, "skipped");
  assert.equal(h.calls.filter((c) => c[0] === "model" || c[0] === "rename").length, 0);
  assert.ok(ulogs[0].endsWith("history not readable, no update"));
});

test("N4 privacy: log lines carry ids and outcomes only, never session text", async () => {
  const logs = [];
  const f = updFakes({ log: (m) => logs.push(m) });
  await n.createShortNamer(f.deps).consider(agent(), opts);
  await n.createShortNamer(f.deps).consider(named(), opts);
  assert.ok(logs.length >= 2);
  for (const line of logs) {
    for (const secret of [FIRST, ANSWER, "sidebar drag", "drag target", "P = NP", "Sidebar drag", LONG]) assert.ok(!line.includes(secret), line);
  }
  const src = fs.readFileSync(new URL("../index.server.ts", import.meta.url), "utf8");
  const handler = src.slice(src.indexOf("server.handle(shortTitleRpc"), src.indexOf("server.handle(categoryPickRpc"));
  assert.ok(handler.length > 0);
  for (const line of handler.split("\n").filter((l) => /log\(|\+ "/.test(l))) {
    assert.ok(!/input\.(first|answer|latest|latestAnswer|current|text)\b(?!\.length| \?\?)/.test(line), line);
  }
  assert.match(handler, /\.length/);
});

test("N4 wiring: history through the session's own handle; the list asks the namer", () => {
  const src = fs.readFileSync(new URL("../client/cockpit.tsx", import.meta.url), "utf8");
  assert.match(src, /paseo\.agents\.ref\(agent\.ref\)\.timeline\.refetch\(\{ \.\.\.options, projection: "projected" \}\)/);
  assert.match(src, /shortNamer\.wants\(agent, \{ enabled, since \}\)/);
  assert.match(src, /shortTitle: \(input\) => needApi\(\)\.shortTitle\(input\)/);
});

// ---- N3 ----
test("N3 setting: default on, start = first deploy; switching on stores now; reset", () => {
  const d = st.defaultBehaviour();
  assert.equal(d.shortNames, true);
  assert.equal(d.shortNamesSince, st.SHORT_NAMES_DEFAULT_SINCE);
  assert.equal(new Date(st.SHORT_NAMES_DEFAULT_SINCE).toISOString(), st.SHORT_NAMES_DEFAULT_SINCE);
  // Stored files without the fields, or with bad values, get the defaults.
  const b = st.normalizeSettings({ behaviour: { shortNames: "yes", shortNamesSince: "never" } }).behaviour;
  assert.equal(b.shortNames, true);
  assert.equal(b.shortNamesSince, st.SHORT_NAMES_DEFAULT_SINCE);
  assert.equal(st.normalizeSettings({ behaviour: { shortNamesSince: "2026-12-01T10:00:00Z" } }).behaviour.shortNamesSince, "2026-12-01T10:00:00.000Z");

  const t = new Date("2026-12-24T12:00:00.000Z");
  const off = st.switchShortNames(d, false, t);
  assert.equal(off.shortNames, false);
  assert.equal(off.shortNamesSince, d.shortNamesSince);
  const back = st.switchShortNames(off, true, t);
  assert.equal(back.shortNames, true);
  assert.equal(back.shortNamesSince, t.toISOString());
  assert.equal(st.switchShortNames(back, true, new Date()), back);

  // Reset: on stays on with its start; off → on from now.
  const later = new Date("2026-12-25T08:00:00.000Z");
  assert.equal(st.resetBehaviour(back, later).shortNamesSince, t.toISOString());
  const reset = st.resetBehaviour({ ...off, waitingOrder: "newest" }, later);
  assert.equal(reset.shortNames, true);
  assert.equal(reset.shortNamesSince, later.toISOString());
  assert.equal(reset.waitingOrder, "grade");

  // A merge from the page keeps both fields.
  const merged = st.mergeSettings(st.defaultSettings(), { behaviour: off });
  assert.equal(merged.behaviour.shortNames, false);
});

test("N3 page: the switch and the reset use the helpers", () => {
  const src = fs.readFileSync(new URL("../client/behaviour-settings.tsx", import.meta.url), "utf8");
  assert.match(src, /label="Short automatic names"/);
  assert.match(src, /switchShortNames\(behaviour, on\)/);
  assert.match(src, /resetBehaviour\(behaviour\)/);
});

// A failed claude call: the error and the logs say what kind of failure it was, never what the
// CLI printed (its output can hold text derived from the session).
test("N1 failed call: stdout and stderr content never reach the logs or the returned error", async (t) => {
  const MARK = "SECRET-SESSION-TEXT";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rc-fake-claude-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const script = (name, body) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, "#!/bin/sh\ncat >/dev/null\n" + body + "\n", { mode: 0o700 });
    return file;
  };
  const bins = {
    exit: script("exit", `echo "${MARK} out"; echo "${MARK} err" >&2; exit 3`),
    signal: script("signal", `echo "${MARK} out"; echo "${MARK} err" >&2; kill -9 $$`),
    missing: path.join(dir, "does-not-exist"),
  };
  const logs = [];
  const results = {};
  for (const [kind, bin] of Object.entries(bins)) {
    const t = s.createShortTitler({ run: s.claudeRunner([], bin), log: (m) => logs.push(m) });
    results[kind] = await t.make({ first: "a b c d" });
  }
  assert.equal(results.exit.ok, false);
  assert.match(results.exit.error, /exited with code 3/);
  assert.match(results.exit.error, /stdout \d+ chars, stderr \d+ chars/);
  assert.match(results.signal.error, /SIGKILL/);
  assert.match(results.missing.error, /ENOENT/);
  assert.equal(logs.length, 3);
  assert.ok(!JSON.stringify([results, logs]).includes(MARK));

  // Node's own message repeats stderr; the description must not use it, whatever the error carries.
  const nasty = Object.assign(new Error("Command failed: claude\n" + MARK), { code: 1, stderr: MARK, stdout: MARK });
  assert.ok(!s.describeRunFailure(nasty, MARK, MARK).includes(MARK));
  const odd = Object.assign(new Error(MARK), { code: MARK + " with spaces", signal: MARK });
  assert.ok(!s.describeRunFailure(odd, MARK, MARK).includes(MARK));
  assert.match(s.describeRunFailure(Object.assign(new Error(MARK), { killed: true }), MARK, MARK), /no answer within 30 s/);
});
