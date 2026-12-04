// B2/B2b easy output: the converter (incl. escaping), in-memory page serving, the pending-page store,
// asset detection, the 5-line rule and the hook wiring. Bundled first with the esbuild that ships
// with the Paseo CLI (nothing installed). Run:
//   node tests/easy-output.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

import { cli, esbuild, sharedConfig, config, useTestConfig, TEST_CONFIG } from "./support.mjs";
const out = fs.mkdtempSync(path.join(os.tmpdir(), "rc-easy-"));
const entries = {
  page: "../shared/easy-page.ts",
  contracts: "../shared/contracts.ts",
  pending: "../server/pending-pages.ts",
  turn: "../server/turn-pages.ts",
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
const ep = await load("page");
const c = await load("contracts");
const pp = await load("pending");
const tp = await load("turn");
const core = await import("../server/show-core.ts");

// A small tree for detection and page serving.
const base = fs.mkdtempSync(path.join(os.tmpdir(), "rc-easy-root-"));
const root = path.join(base, "root");
const work = path.join(root, "work");
fs.mkdirSync(path.join(work, "out"), { recursive: true });
fs.mkdirSync(path.join(work, ".hidden"), { recursive: true });
fs.mkdirSync(path.join(base, "outside"), { recursive: true });
for (const name of ["out/page.html", "out/report.pdf", "out/chart.png", "notes.md", "other.md", "script.ts", ".hidden/x.html"]) {
  fs.writeFileSync(path.join(work, name), "x");
}
fs.writeFileSync(path.join(base, "outside", "far.html"), "x");
fs.symlinkSync(path.join(base, "outside", "far.html"), path.join(work, "link.html"));
const realRoot = fs.realpathSync(root);
const realWork = fs.realpathSync(work);
const resolve = (target, cwd) => core.resolveTarget(target, cwd, realRoot);

process.on("exit", () => {
  fs.rmSync(out, { recursive: true, force: true });
  fs.rmSync(base, { recursive: true, force: true });
});

// ---------- converter ----------

test("raw HTML and script tags in the answer are escaped, never passed through", () => {
  const text = 'Hallo <script>alert(1)</script> und <img src=x onerror="alert(2)">.\n\n<div onclick=alert(3)>x</div>';
  const html = ep.markdownToHtml(text);
  assert.doesNotMatch(html, /<script/i);
  assert.doesNotMatch(html, /<img/i);
  assert.doesNotMatch(html, /<div onclick/i);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  const page = ep.renderEasyPage("# T\n\n<script>x</script>\n\n```html\n<script>evil()</script>\n```\n`<script>`").html;
  assert.equal((page.match(/<script/gi) ?? []).length, 0);
});

test("javascript:, data: and relative links lose their link; http(s) links stay", () => {
  const html = ep.markdownToHtml(
    "[eins](javascript:alert(1)) [zwei](data:text/html,<b>x</b>) [drei](./local.html) [vier](JAVASCRIPT:alert(1)) <javascript:alert(1)>",
  );
  assert.doesNotMatch(html, /href/);
  assert.doesNotMatch(html, /javascript:alert\(1\)\)/);
  assert.match(html, /eins/);
  assert.match(html, /drei/);
  const ok = ep.markdownToHtml("[Seite](https://example.com/a?b=1&c=2) und http://localhost:3000/x.");
  assert.match(ok, /<a href="https:\/\/example\.com\/a\?b=1&amp;c=2" rel="noreferrer noopener">Seite<\/a>/);
  assert.match(ok, /<a href="http:\/\/localhost:3000\/x" [^>]*>http:\/\/localhost:3000\/x<\/a>\./);
  assert.equal(ep.safeHref("javascript:alert(1)"), null);
  assert.equal(ep.safeHref("  https://x.org "), "https://x.org/");
});

test("an attribute break-out through a link target is impossible", () => {
  const html = ep.markdownToHtml('[x](https://e.com/"onmouseover=alert(1)) [y](https://e.com/a\'b)');
  assert.doesNotMatch(html, /<a [^>]*"\s*onmouseover/i);
  for (const match of html.matchAll(/<a ([^>]*)>/g)) {
    assert.match(match[1], /^href="[^"<>]*" rel="noreferrer noopener"$/);
  }
});

test("placeholder characters in the input cannot forge rendered pieces", () => {
  const html = ep.markdownToHtml("`<b>` 0 1 text");
  assert.equal((html.match(/<code>/g) ?? []).length, 1);
  assert.doesNotMatch(html, /[]/);
});

test("headings, emphasis, inline code, lists, tables, quotes and code blocks", () => {
  const text = [
    "## Plan",
    "",
    "Das ist **fett**, das *kursiv*, das `code <x>` und ~~weg~~.",
    "",
    "- erstens",
    "- zweitens",
    "  - darunter",
    "- [x] erledigt",
    "",
    "3. drei",
    "4. vier",
    "",
    "| Name | Zahl |",
    "|:-----|-----:|",
    "| a | 1 |",
    "| b \\| c | 2 |",
    "",
    "> Zitat hier",
    "",
    "```js",
    "const a = 1 < 2;",
    "```",
    "",
    "---",
  ].join("\n");
  const html = ep.markdownToHtml(text);
  assert.match(html, /<h2>Plan<\/h2>/);
  assert.match(html, /<strong>fett<\/strong>/);
  assert.match(html, /<em>kursiv<\/em>/);
  assert.match(html, /<code>code &lt;x&gt;<\/code>/);
  assert.match(html, /<del>weg<\/del>/);
  assert.match(html, /<ul><li>erstens<\/li><li>zweitens<ul><li>darunter<\/li><\/ul><\/li><li>☑ erledigt<\/li><\/ul>/);
  assert.match(html, /<ol start="3"><li>drei<\/li><li>vier<\/li><\/ol>/);
  assert.match(html, /<th class="al-r">Zahl<\/th>/);
  assert.match(html, /<td>b \| c<\/td>/);
  assert.match(html, /<blockquote><p>Zitat hier<\/p><\/blockquote>/);
  assert.match(html, /<pre><code>const a = 1 &lt; 2;<\/code><\/pre>/);
  assert.match(html, /<hr>/);
});

test("a list may follow a paragraph line directly; snake_case stays as is", () => {
  const html = ep.markdownToHtml("Schritte:\n1. eins\n2. zwei\n\nfile_name_here und my_var");
  assert.match(html, /<p class="lead">Schritte:<\/p>\s*<ol><li>eins<\/li><li>zwei<\/li><\/ol>/);
  assert.match(html, /file_name_here und my_var/);
});

test("the first sentence is the lead; abbreviations and dates do not split it", () => {
  const html = ep.markdownToHtml("Es läuft, z.B. am 3. Dezember. Danach kommt der Rest.\n\nZweiter Absatz.");
  assert.match(html, /<p class="lead">Es läuft, z\.B\. am 3\. Dezember\.<\/p><p>Danach kommt der Rest\.<\/p>/);
  assert.equal((html.match(/class="lead"/g) ?? []).length, 1);
  const afterHeading = ep.markdownToHtml("# Titel\n\nErgebnis zuerst. Mehr.");
  assert.match(afterHeading, /<h1>Titel<\/h1>\s*<p class="lead">Ergebnis zuerst\.<\/p>/);
});

test("warnings, checkpoint lines and questions get a tinted box", () => {
  const html = ep.markdownToHtml("Ergebnis.\n\nAchtung: das löscht Daten.\n\nC3: verlässt den Rechner.\n\n> **Warnung** im Zitat\n\nPasst das?");
  assert.match(html, /<div class="box box-warn" role="note"><p>Achtung: das löscht Daten\.<\/p><\/div>/);
  assert.match(html, /<div class="box box-check" role="note"><p class="box-label">Checkpoint<\/p><p>C3:/);
  assert.match(html, /<div class="box box-warn" role="note"><p><strong>Warnung<\/strong> im Zitat<\/p><\/div>/);
  assert.match(html, /<div class="box box-question" role="note"><p class="box-label">Frage<\/p><p>Passt das\?<\/p><\/div>/);
});

test("the page: self-contained, readable width, light and dark, CSP, title, footer escaped", () => {
  const { html, title } = ep.renderEasyPage("## Kurzer Stand\n\nAlles erledigt.", { footer: "03.12.2026 · <Sitzung>" });
  assert.equal(title, "Kurzer Stand");
  assert.match(html, /^<!doctype html><html lang="de">/);
  assert.match(html, /max-width:46rem/);
  assert.match(html, /prefers-color-scheme:dark/);
  assert.match(html, /color-scheme:light dark/);
  assert.match(html, /Content-Security-Policy" content="default-src &#39;none&#39;/);
  assert.match(html, /<footer>03\.12\.2026 · &lt;Sitzung&gt;<\/footer>/);
  assert.doesNotMatch(html, /<script|<link|@import|url\(/i);
  assert.ok(ep.renderEasyPage("The result is ready. It is good and the rest is fine.").html.startsWith('<!doctype html><html lang="en">'));
  assert.equal(ep.pageTitle("Ergebnis: alles grün. Details folgen."), "Ergebnis: alles grün.");
  assert.equal(ep.pageTitle(""), "Antwort");
  assert.ok(Array.from(ep.pageTitle("x".repeat(300))).length <= 90);
});

test("stray markers in a huge answer stay fast", () => {
  const started = Date.now();
  ep.renderEasyPage(("**a _b *c ~~d `e [f](g " + "*_".repeat(50)).repeat(3000));
  assert.ok(Date.now() - started < 3000, "took " + (Date.now() - started) + " ms");
});

test("D3: lines are counted without the empty ones", () => {
  assert.equal(ep.contentLineCount("a\n\n  \nb\r\nc"), 3);
  assert.equal(ep.EASY_MIN_LINES, 5);
});

// ---------- metadata switch ----------

test("easy switch: own top-level key, nested form also read", () => {
  assert.equal(c.EASY_KEY, "session-cockpit.easy");
  assert.equal(c.isEasyOn({ "session-cockpit.easy": true }), true);
  assert.equal(c.isEasyOn({ "session-cockpit.easy": "true" }), false);
  assert.equal(c.isEasyOn({ "session-cockpit": { grade: "A", easy: true } }), true);
  assert.equal(c.isEasyOn({ "session-cockpit": { grade: "A" } }), false);
  assert.equal(c.isEasyOn(null), false);
});

// ---------- page serving ----------

test("pages are served from memory with a strict CSP; unknown, oversize and old ones are refused", async () => {
  const show = core.createShowCore({
    root,
    stateFile: path.join(base, "state", "show-state.json"),
    host: "127.0.0.1",
    port: 0,
    log: () => {},
  });
  const server = http.createServer(show.handle);
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const origin = "http://127.0.0.1:" + server.address().port;
  const local = (url) => origin + new URL(url).pathname;
  try {
    const url = show.registerPage("<!doctype html><p>Hallo</p>", "agent-1");
    assert.match(url, /^http:\/\/127\.0\.0\.1:0\/p\/[A-Za-z0-9_-]{24}$/);
    let res = await fetch(local(url));
    assert.equal(res.status, 200);
    assert.equal(await res.text(), "<!doctype html><p>Hallo</p>");
    const csp = res.headers.get("content-security-policy");
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /sandbox/);
    assert.doesNotMatch(csp, /script-src/);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.match(res.headers.get("content-type"), /^text\/html/);
    res = await fetch(local(url), { method: "HEAD" });
    assert.equal(res.status, 200);
    assert.equal((await fetch(origin + "/p/not-a-token")).status, 404);
    assert.equal((await fetch(origin + "/p/")).status, 404);
    assert.equal((await fetch(local(url) + "/extra")).status, 404);
    assert.equal((await fetch(local(url), { method: "POST" })).status, 405);
    assert.equal(show.registerPage("x".repeat(core.MAX_PAGE_BYTES + 1), "agent-1"), null);
    // Cap: the oldest page goes first.
    const first = show.registerPage("first", "a");
    for (let i = 0; i < core.MAX_PAGES; i += 1) show.registerPage("p" + i, "a");
    assert.equal((await fetch(local(first))).status, 404);
    // Expiry.
    const old = show.registerPage("old", "a");
    const realNow = Date.now;
    Date.now = () => realNow() + core.PAGE_TTL_MS + 1000;
    try {
      assert.equal((await fetch(local(old))).status, 404);
    } finally {
      Date.now = realNow;
    }
  } finally {
    await new Promise((done) => server.close(done));
  }
});

// ---------- pending-page store ----------

test("pending pages: one per agent and kind, list, done wakes the waiter, expiry and cap", async () => {
  let clock = Date.parse("2026-12-03T10:00:00Z");
  const events = [];
  const store = pp.createPendingPages({ ttlMs: 60_000, maxTotal: 3, log: () => {}, now: () => clock });
  const controller = new AbortController();
  store.subscribe(async (event) => void events.push(event), controller.signal);
  const input = (agentId, kind, url) => ({ agentId, workspaceId: null, kind, url, title: "t", extraCount: 2 });
  const a1 = store.publish(input("A", "asset", "u1"));
  assert.equal(a1.workspaceId, "");
  assert.equal(a1.createdAt, "2026-12-03T10:00:00.000Z");
  assert.ok(c.pendingPageSchema.safeParse(a1).success);
  const a2 = store.publish(input("A", "asset", "u2"));
  store.publish(input("A", "easy", "e1"));
  assert.deepEqual(store.list("A").map((r) => r.url), ["u2", "e1"]);
  assert.deepEqual(events.map((e) => e.type), ["added", "removed", "added", "added"]);
  assert.deepEqual(events[1].ids, [a1.id]);
  for (const event of events) assert.ok(c.pendingPagesSubscription.event.safeParse(event).success);

  const waiting = store.waitOpened(a2.id, 1000);
  assert.equal(store.done([a2.id, "unknown"], true), 1);
  assert.equal(await waiting, true);
  assert.equal(await store.waitOpened("gone", 10), false);
  const show = store.publish(input("B", "show", "s"));
  assert.equal(await store.waitOpened(show.id, 20), false);

  store.publish(input("C", "asset", "c"));
  store.publish(input("D", "asset", "d"));
  assert.equal(store.list().length, 3);
  clock += 61_000;
  assert.equal(store.list().length, 0);
  controller.abort();
  assert.equal(store.subscriberCount(), 0);
});

// ---------- detection ----------

const entry = (turnId, item) => ({ turnId, item });
const say = (turnId, text) => entry(turnId, { type: "assistant_message", text });
const wrote = (turnId, filePath, status = "completed", type = "write") =>
  entry(turnId, { type: "tool_call", status, detail: { type, filePath } });

test("the turn's text and files are read from its own entries only", () => {
  const content = tp.readTurnContent(
    [
      say("old", "alt"),
      entry("t1", { type: "user_message", text: "frage" }),
      say("t1", "eins"),
      wrote("t1", "a.html"),
      wrote("t1", "b.html", "failed"),
      wrote("t1", "c.png", "completed", "edit"),
      entry("t1", { type: "tool_call", status: "completed", detail: { type: "read", filePath: "r.html" } }),
      say("t1", "zwei"),
    ],
    "t1",
  );
  assert.deepEqual(content, { texts: ["eins", "zwei"], finalText: "zwei", files: ["a.html", "c.png"], startedAt: null });
});

test("assets: viewable kinds only, hidden and outside files never, last named wins", async () => {
  const content = {
    texts: [],
    finalText: "Fertig: der Bericht liegt in out/report.pdf, die Seite unter out/page.html.",
    files: ["out/report.pdf", "out/page.html", "out/chart.png", "script.ts", ".hidden/x.html", "link.html", "../../outside/far.html", "notes.md", "other.md"],
  };
  const choice = await tp.detectAssets(content, realWork, resolve, 6791);
  assert.equal(choice.winner.kind, "file");
  assert.equal(choice.winner.target, path.join(realWork, "out", "page.html"));
  assert.equal(choice.winner.title, "page.html");
  // page.html, report.pdf, chart.png; script.ts, hidden, symlink out, outside and unnamed .md left out.
  assert.equal(choice.extraCount, 2);

  const named = await tp.detectAssets({ ...content, finalText: "Siehe notes.md und die App auf http://localhost:5173/start." }, realWork, resolve, 6791);
  assert.equal(named.winner.kind, "url");
  assert.equal(named.winner.target, "http://localhost:5173/start");
  assert.equal(named.extraCount, 4);

  const md = await tp.detectAssets({ texts: [], finalText: "Notizen in notes.md stehen.", files: ["notes.md", "other.md"] }, realWork, resolve);
  assert.equal(md.winner.title, "notes.md");
  assert.equal(md.extraCount, 0);

  const unnamed = await tp.detectAssets({ texts: [], finalText: "Erledigt.", files: ["out/report.pdf", "out/chart.png"] }, realWork, resolve);
  assert.equal(unnamed.winner.title, "chart.png");
  assert.equal(unnamed.extraCount, 1);

  assert.equal(await tp.detectAssets({ texts: [], finalText: "Nichts.", files: ["script.ts", ".hidden/x.html"] }, realWork, resolve), null);
});

test("localhost URLs: own show links skipped, other hosts ignored, punctuation trimmed", () => {
  const found = tp.findLocalUrls(
    "Läuft auf http://127.0.0.1:3000/app). Link http://127.0.0.1:6791/f/abc/x.pdf, extern https://example.com, (http://localhost:8080/a_b).",
    6791,
  );
  assert.deepEqual(found.map((f) => f.url), ["http://127.0.0.1:3000/app", "http://localhost:8080/a_b"]);
  assert.equal(tp.lastNamedAt("mypage.html und page.html.", "page.html"), 16);
  assert.equal(tp.lastNamedAt("mypage.html", "page.html"), -1);
});

// ---------- the after-turn step ----------

function harness(entriesList, overrides = {}) {
  const calls = { reads: 0, published: [], logs: [], pages: [], registered: [] };
  const deps = {
    readTurn: async () => {
      const value = entriesList[Math.min(calls.reads, entriesList.length - 1)];
      calls.reads += 1;
      if (value instanceof Error) throw value;
      return value;
    },
    resolve,
    register: async (realpath) => {
      calls.registered.push(realpath);
      return "http://127.0.0.1:6791/f/tok/" + path.basename(realpath);
    },
    registerPage: (html) => {
      calls.pages.push(html);
      return "http://127.0.0.1:6791/p/page" + calls.pages.length;
    },
    publish: (record) => calls.published.push(record),
    log: (message) => calls.logs.push(message),
    sleep: async () => {},
    now: () => new Date("2026-12-03T12:00:00Z"),
    ownPort: 6791,
    ...overrides,
  };
  return { deps, calls };
}

const agent = (metadata, extra = {}) => ({ id: "agent-1", cwd: realWork, workspaceId: "ws-1", title: "Meine Sitzung", easy: c.isEasyOn(metadata), ...extra });
const SECRET = "GEHEIMER-SITZUNGSTEXT";

test("easy output off: no page, but the asset is still found", async () => {
  const { deps, calls } = harness([[say("t", "a\nb\nc\nd\ne\nf"), wrote("t", "out/page.html")]]);
  const result = await tp.handleTurnPages(deps, agent({}), "t");
  assert.deepEqual(result, { easy: "off", asset: "found" });
  assert.equal(calls.pages.length, 0);
  assert.deepEqual(calls.published, [
    { agentId: "agent-1", workspaceId: "ws-1", kind: "asset", url: "http://127.0.0.1:6791/f/tok/page.html", title: "page.html", extraCount: 0 },
  ]);
});

test("5-line rule: four lines stay chat only, five lines make a page from all of the turn's text", async () => {
  const short = harness([[say("t", "eins\nzwei"), say("t", "drei\n\nvier")]]);
  assert.deepEqual(await tp.handleTurnPages(short.deps, agent({ "session-cockpit.easy": true }), "t"), { easy: "short", asset: "none" });
  assert.equal(short.calls.pages.length, 0);
  assert.equal(short.calls.published.length, 0);

  const long = harness([[say("t", "Erster Teil " + SECRET + ".\nzwei"), wrote("t", "x.ts"), say("t", "drei\nvier\nfünf <script>")]]);
  const result = await tp.handleTurnPages(long.deps, agent({ "session-cockpit.easy": true }), "t");
  assert.deepEqual(result, { easy: "made", asset: "none" });
  assert.equal(long.calls.pages.length, 1);
  const page = long.calls.pages[0];
  assert.match(page, /Erster Teil/);
  assert.match(page, /fünf &lt;script&gt;/);
  assert.match(page, /<footer>03\.12\.2026, 13:00 · Meine Sitzung<\/footer>/);
  assert.equal(long.calls.published.length, 1);
  assert.equal(long.calls.published[0].kind, "easy");
  assert.equal(long.calls.published[0].url, "http://127.0.0.1:6791/p/page1");
  assert.equal(long.calls.published[0].extraCount, 0);
  for (const line of long.calls.logs) assert.doesNotMatch(line, new RegExp(SECRET));
  assert.deepEqual(long.calls.logs, ["easy page ready for agent agent-1 (5 lines)"]);
});

test("easy page plus asset in one turn give two records", async () => {
  const { deps, calls } = harness([[say("t", "1\n2\n3\n4\nSiehe out/report.pdf"), wrote("t", "out/report.pdf")]]);
  await tp.handleTurnPages(deps, agent({ "session-cockpit.easy": true }), "t");
  assert.deepEqual(calls.published.map((r) => r.kind), ["easy", "asset"]);
});

test("empty first read is retried once; failures log one line without session text", async () => {
  const retried = harness([[], [say("t", "http://localhost:3000")]]);
  assert.equal((await tp.handleTurnPages(retried.deps, agent({}), "t")).asset, "found");
  assert.equal(retried.calls.reads, 2);

  const failing = harness([new Error("socket closed")]);
  await tp.handleTurnPages(failing.deps, agent({ "session-cockpit.easy": true }), "t");
  assert.deepEqual(failing.calls.logs, ["turn read failed for agent agent-1: socket closed"]);

  const badPage = harness([[say("t", SECRET + "\n2\n3\n4\n5")]], {
    registerPage: () => {
      throw new Error("boom");
    },
  });
  await tp.handleTurnPages(badPage.deps, agent({ "session-cockpit.easy": true }), "t");
  assert.equal(badPage.calls.logs.length, 1);
  assert.doesNotMatch(badPage.calls.logs[0], new RegExp(SECRET));

  const noTurn = harness([[say("t", "x")]]);
  assert.deepEqual(await tp.handleTurnPages(noTurn.deps, agent({}), null), { easy: "off", asset: "none" });
  assert.equal(noTurn.calls.reads, 0);
});

// ---------- B2b: files made by shell commands ----------

const at = (turnId, item, timestamp) => ({ turnId, item, timestamp });
const NOW = new Date("2026-12-03T12:00:00Z").getTime();
const statOf = (times) => async (real) => {
  const key = path.relative(realRoot, real);
  if (!(key in times)) throw new Error("no stat");
  return { mtimeMs: times[key] };
};

test("shell-made files: named by path and changed during the turn are found; old, hidden, outside are not", async () => {
  const content = tp.readTurnContent(
    [
      at("t", { type: "assistant_message", text: "Los." }, "2026-12-03T11:50:00Z"),
      at("t", { type: "assistant_message", text: "Fertig: `" + realWork + "/out/report.pdf` und work/out/chart.png, alt: out/page.html, .hidden/x.html, link.html" }, "2026-12-03T11:59:00Z"),
      at("other", { type: "assistant_message", text: "x" }, "2026-12-03T10:00:00Z"),
    ],
    "t",
  );
  assert.equal(content.startedAt, Date.parse("2026-12-03T11:50:00Z"));
  const shell = {
    root: realRoot,
    now: NOW,
    stat: statOf({
      "work/out/report.pdf": NOW - 5 * 60 * 1000,
      "work/out/chart.png": NOW - 60 * 1000,
      "work/out/page.html": NOW - 60 * 60 * 1000,
      "work/.hidden/x.html": NOW,
    }),
  };
  const choice = await tp.detectAssets(content, realWork, resolve, 6791, shell);
  assert.equal(choice.winner.title, "chart.png");
  assert.equal(choice.extraCount, 1);

  // Without the shell check nothing is found (no write/edit entry).
  assert.equal(await tp.detectAssets(content, realWork, resolve, 6791), null);

  // Changed before the turn started (beyond the slack): ignored.
  const before = await tp.detectAssets(
    { ...content, finalText: "out/report.pdf" },
    realWork,
    resolve,
    6791,
    { ...shell, stat: statOf({ "work/out/report.pdf": content.startedAt - 10_000 }) },
  );
  assert.equal(before, null);
});

test("shell-made files: unknown turn start uses the last 15 minutes; a tool-call file keeps its place", async () => {
  const base = { texts: [], files: [], startedAt: null };
  const recent = { root: realRoot, now: NOW, stat: statOf({ "work/out/report.pdf": NOW - 10 * 60 * 1000 }) };
  const found = await tp.detectAssets({ ...base, finalText: "Siehe out/report.pdf." }, realWork, resolve, 6791, recent);
  assert.equal(found.winner.title, "report.pdf");
  const stale = { ...recent, stat: statOf({ "work/out/report.pdf": NOW - 20 * 60 * 1000 }) };
  assert.equal(await tp.detectAssets({ ...base, finalText: "Siehe out/report.pdf." }, realWork, resolve, 6791, stale), null);

  // Written by a tool and named: no stat needed, still one candidate.
  const both = await tp.detectAssets(
    { ...base, files: ["out/report.pdf"], finalText: "out/report.pdf, dann `out/chart.png`" },
    realWork,
    resolve,
    6791,
    { ...recent, stat: statOf({ "work/out/chart.png": NOW }) },
  );
  assert.equal(both.winner.title, "chart.png");
  assert.equal(both.extraCount, 1);

  // URLs and .md are not shell paths.
  assert.deepEqual(tp.findNamedPaths("https://x.de/a.html notes.md `my file.png` (b/c.svg)").map((p) => p.path), ["my file.png", "b/c.svg"]);
});

test("after-turn step finds a shell-made file through deps root and stat", async () => {
  const { deps, calls } = harness(
    [[at("t", { type: "assistant_message", text: "Erstellt mit pandoc: out/report.pdf" }, "2026-12-03T11:58:00Z")]],
    { root: realRoot, stat: statOf({ "work/out/report.pdf": NOW - 30_000 }) },
  );
  assert.deepEqual(await tp.handleTurnPages(deps, agent({}), "t"), { easy: "off", asset: "found" });
  assert.equal(calls.published[0].title, "report.pdf");
});

// ---------- B2b: start notice ----------

test("start notice: at most four lines, added once, root foreground agents only", async () => {
  const sn = await import("../server/start-notice.ts");
  assert.ok(sn.START_NOTICE.split("\n").length <= 4);
  assert.match(sn.START_NOTICE, /show/);
  const once = sn.withStartNotice(["eigene Zeile"]);
  assert.deepEqual(once, ["eigene Zeile", sn.START_NOTICE]);
  assert.deepEqual(sn.withStartNotice(once), once);
  assert.deepEqual(sn.withStartNotice(undefined), [sn.START_NOTICE]);
  const src = fs.readFileSync(new URL("../index.server.ts", import.meta.url), "utf8");
  const hook = src.slice(src.indexOf('server.addHook("agent.open.before"'));
  assert.match(hook, /const usersForeground =\s*isUnderRoot\(request\.cwd\) && !request\.background &&/);
  assert.match(hook, /usersForeground && \(await listening\) \? withStartNotice\(request\.appendSystemPrompt\)/);
  // An agent outside the root without our server is left alone.
  assert.match(hook, /if \(!ours\) return "appendSystemPrompt" in notice \? \{ \.\.\.request, \.\.\.notice \} : undefined;/);
  const turnSrc = fs.readFileSync(new URL("../server/turn-pages.ts", import.meta.url), "utf8");
  assert.deepEqual([...turnSrc.matchAll(/^import .* from "([^"]+)";$/gm)].map((m) => m[1]), ["node:path", "../shared/easy-page"]);
});

// ---------- wiring ----------

test("hook wiring: root filter unchanged, completed turns only, nothing opened from the server", () => {
  const src = fs.readFileSync(new URL("../index.server.ts", import.meta.url), "utf8");
  // The page server and the folder search stay inside the configured root (else the home).
  assert.match(src, /root: config\.fileRoot,/);
  assert.match(src, /if \(agent\.background \|\| !isUnderRoot\(agent\.cwd\)\) return false;/);
  const hook = src.slice(src.indexOf('server.addHook("agent.turn.after"'), src.indexOf('server.addHook("agent.permission.before"'));
  assert.ok(hook.indexOf('if (outcome.kind !== "completed" || !tracksWaiting(agent)) return;') < hook.indexOf("handleTurnPages("));
  assert.match(hook, /projection: "projected"/);
  assert.match(hook, /wholeTurns: true/);
  assert.doesNotMatch(hook, /pane\.show|setMetadata/);
  const turnSrc = fs.readFileSync(new URL("../server/turn-pages.ts", import.meta.url), "utf8");
  assert.doesNotMatch(turnSrc, /setMetadata|pane\.|claude|child_process|fetch\(/);
  // `show` goes through pending pages once an app listens for them.
  assert.match(src, /if \(pending\.subscriberCount\(\) > 0\) \{\s*const record = pending\.publish\(\{[\s\S]*?kind: "show"/);
});
