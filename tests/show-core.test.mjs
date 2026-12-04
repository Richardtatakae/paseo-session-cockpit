// Plain-node tests for the `show` file server and MCP endpoint.
// Run: node tests/show-core.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const core = await import("../server/show-core.ts");

const base = fs.mkdtempSync(path.join(os.tmpdir(), "rc-test-"));
const root = path.join(base, "root");
const outside = path.join(base, "outside");
const stateFile = path.join(base, "state", "show-state.json");
fs.mkdirSync(path.join(root, "sub"), { recursive: true });
fs.mkdirSync(path.join(root, ".hidden"), { recursive: true });
fs.mkdirSync(path.join(root, "pages", "img"), { recursive: true });
fs.mkdirSync(outside, { recursive: true });
fs.writeFileSync(path.join(root, "page.html"), "<html><link rel=stylesheet href=sub/style.css></html>");
fs.writeFileSync(path.join(root, "sub", "style.css"), "body{}");
fs.writeFileSync(path.join(root, "pages", "deep.html"), "<img src=img/a.png>");
fs.writeFileSync(path.join(root, "pages", "img", "a.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
fs.writeFileSync(path.join(root, "image.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
fs.writeFileSync(path.join(root, "doc.pdf"), "%PDF-1.4\n");
fs.writeFileSync(path.join(root, "notes.md"), "# hi\n");
fs.writeFileSync(path.join(root, "data.json"), "{}");
fs.writeFileSync(path.join(root, "logo.svg"), "<svg/>");
fs.writeFileSync(path.join(root, "clip.mp4"), Buffer.alloc(1000, 7));
fs.writeFileSync(path.join(root, ".secret.txt"), "secret");
fs.writeFileSync(path.join(root, ".hidden", "x.txt"), "hidden");
fs.writeFileSync(path.join(outside, "outside.txt"), "outside");
fs.writeFileSync(path.join(root, "swap.txt"), "original");
fs.symlinkSync(path.join(outside, "outside.txt"), path.join(root, "escape.txt"));
fs.symlinkSync(outside, path.join(root, "escape-dir"));
fs.symlinkSync(path.join(root, "notes.md"), path.join(root, "alias.md"));
fs.symlinkSync(path.join(root, ".hidden", "x.txt"), path.join(root, "to-hidden.txt"));

const shown = [];
const options = {
  root,
  stateFile,
  host: "127.0.0.1",
  port: 0,
  log: () => {},
  onShow: async (target, caller) => {
    shown.push({ target, caller });
    return { text: "stub:" + target, isError: false };
  },
};
const show = core.createShowCore(options);
const server = http.createServer(show.handle);
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = "http://127.0.0.1:" + server.address().port;

function local(url) {
  // The core builds links with its configured port; the test server listens elsewhere.
  return origin + new URL(url).pathname;
}

function request(method, url, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

async function registered(target) {
  const resolved = await show.resolve(target, root);
  assert.equal(resolved.ok, true, "expected " + target + " to resolve: " + JSON.stringify(resolved));
  assert.equal(resolved.kind, "file");
  return local(await show.register(resolved.realpath, "agent-test"));
}

test("URLs pass through, other schemes are refused", async () => {
  const url = await show.resolve("https://example.com/a?b=1", root);
  assert.deepEqual(url, { ok: true, kind: "url", url: "https://example.com/a?b=1" });
  const localhost = await show.resolve("http://localhost:3000", root);
  assert.equal(localhost.ok, true);
  for (const bad of ["javascript:alert(1)", "file:///etc/passwd", "data:text/html,hi", ""]) {
    assert.equal((await show.resolve(bad, root)).ok, false, bad);
  }
});

test("allowed files: 200 with the right content type", async () => {
  const cases = [
    ["page.html", "text/html; charset=utf-8"],
    ["image.png", "image/png"],
    ["doc.pdf", "application/pdf"],
    ["notes.md", "text/plain; charset=utf-8"],
    ["data.json", "application/json; charset=utf-8"],
    ["logo.svg", "image/svg+xml"],
    ["clip.mp4", "video/mp4"],
  ];
  for (const [name, type] of cases) {
    const res = await request("GET", await registered(name));
    assert.equal(res.status, 200, name);
    assert.equal(res.headers["content-type"], type, name);
    assert.equal(res.headers["x-content-type-options"], "nosniff");
    assert.deepEqual(res.body, fs.readFileSync(path.join(root, name)), name);
  }
});

test("absolute paths, ./ prefix and an in-root symlink resolve", async () => {
  assert.equal((await show.resolve(path.join(root, "doc.pdf"), "/")).ok, true);
  assert.equal((await show.resolve("./doc.pdf", root)).ok, true);
  const alias = await show.resolve("alias.md", root);
  assert.equal(alias.ok, true);
  assert.equal(alias.realpath, path.join(root, "notes.md"));
});

test("HEAD returns headers only; other methods 405", async () => {
  const url = await registered("doc.pdf");
  const head = await request("HEAD", url);
  assert.equal(head.status, 200);
  assert.equal(head.body.length, 0);
  assert.equal(head.headers["content-length"], String(fs.statSync(path.join(root, "doc.pdf")).size));
  assert.equal((await request("POST", url, { body: "x" })).status, 405);
  assert.equal((await request("PUT", url, { body: "x" })).status, 405);
});

test("HTML loads relative assets from its own folder and below", async () => {
  const page = await registered("page.html");
  const asset = page.replace(/page\.html$/, "sub/style.css");
  const res = await request("GET", asset);
  assert.equal(res.status, 200);
  assert.equal(res.headers["content-type"], "text/css; charset=utf-8");
  const deep = await registered("pages/deep.html");
  assert.equal((await request("GET", deep.replace(/deep\.html$/, "img/a.png"))).status, 200);
  // Not above the page's own folder.
  assert.notEqual((await request("GET", deep.replace(/deep\.html$/, "..%2Fimage.png"))).status, 200);
  assert.notEqual((await request("GET", deep.replace(/deep\.html$/, "../image.png"))).status, 200);
});

test("refused at registration: dot paths, outside root, symlink escapes, non-files", async () => {
  const refused = [
    ".secret.txt",
    ".hidden/x.txt",
    "sub/../.secret.txt",
    "../outside/outside.txt",
    path.join(outside, "outside.txt"),
    "escape.txt",
    "escape-dir/outside.txt",
    "to-hidden.txt",
    "sub",
    "missing.txt",
    "/etc/passwd",
  ];
  for (const target of refused) {
    const result = await show.resolve(target, root);
    assert.equal(result.ok, false, target + " should be refused");
  }
});

test("refused at request time: dot segments, traversal, symlink escape, encoded slashes", async () => {
  const page = await registered("page.html");
  const prefix = page.slice(0, page.lastIndexOf("/") + 1);
  for (const rest of [
    ".secret.txt",
    ".hidden/x.txt",
    "..%2F..%2Foutside%2Foutside.txt",
    "%2E%2E/outside/outside.txt",
    "escape.txt",
    "escape-dir/outside.txt",
    "to-hidden.txt",
    "sub%2Fstyle.css",
    "sub%00.css",
  ]) {
    const res = await request("GET", prefix + rest);
    assert.ok(res.status === 403 || res.status === 404, rest + " gave " + res.status);
  }
});

test("unregistered tokens and other names on a non-HTML token are 404", async () => {
  assert.equal((await request("GET", origin + "/f/notatoken/page.html")).status, 404);
  assert.equal((await request("GET", origin + "/f/")).status, 404);
  assert.equal((await request("GET", origin + "/")).status, 404);
  const pdf = await registered("doc.pdf");
  assert.equal((await request("GET", pdf.replace(/doc\.pdf$/, "notes.md"))).status, 404);
});

test("a registered file swapped for an outside symlink is refused", async () => {
  const url = await registered("swap.txt");
  assert.equal((await request("GET", url)).status, 200);
  fs.rmSync(path.join(root, "swap.txt"));
  fs.symlinkSync(path.join(outside, "outside.txt"), path.join(root, "swap.txt"));
  assert.equal((await request("GET", url)).status, 403);
});

test("single byte range for video", async () => {
  const url = await registered("clip.mp4");
  const res = await request("GET", url, { headers: { Range: "bytes=10-19" } });
  assert.equal(res.status, 206);
  assert.equal(res.headers["content-range"], "bytes 10-19/1000");
  assert.equal(res.body.length, 10);
  assert.equal((await request("GET", url, { headers: { Range: "bytes=5000-" } })).status, 416);
});

test("state persists with private permissions and survives a restart", async () => {
  const url = await registered("notes.md");
  const mode = fs.statSync(stateFile).mode & 0o777;
  assert.equal(mode, 0o600);
  const again = core.createShowCore({ ...options });
  assert.equal(again.secret, show.secret);
  const other = http.createServer(again.handle);
  await new Promise((resolve) => other.listen(0, "127.0.0.1", resolve));
  const res = await request("GET", "http://127.0.0.1:" + other.address().port + new URL(url).pathname);
  other.close();
  assert.equal(res.status, 200);
});

test("MCP endpoint: auth, initialize, tools/list, tools/call", async () => {
  const caller = { agentId: "agent-1", workspaceId: "ws-1", cwd: root };
  const mcp = local(show.mcpUrl(caller)) + new URL(show.mcpUrl(caller)).search;
  const auth = { Authorization: "Bearer " + show.mcpToken(caller), "Content-Type": "application/json" };
  const rpc = (message, headers = auth) => request("POST", mcp, { headers, body: JSON.stringify(message) });

  assert.equal((await rpc({ jsonrpc: "2.0", id: 1, method: "ping" }, { "Content-Type": "application/json" })).status, 401);
  assert.equal((await rpc({ jsonrpc: "2.0", id: 1, method: "ping" }, { ...auth, Authorization: "Bearer nope" })).status, 401);
  const forged = local(show.mcpUrl({ ...caller, cwd: "/" })) + new URL(show.mcpUrl({ ...caller, cwd: "/" })).search;
  const forgedRes = await request("POST", forged, { headers: auth, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }) });
  assert.equal(forgedRes.status, 401, "token is bound to agent, workspace and cwd");
  assert.equal((await request("GET", mcp, { headers: auth })).status, 405);

  const init = JSON.parse((await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } })).body);
  assert.equal(init.result.protocolVersion, "2025-06-18");
  assert.ok(init.result.capabilities.tools);
  assert.equal((await rpc({ jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);

  const list = JSON.parse((await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" })).body);
  assert.equal(list.result.tools[0].name, "show");
  assert.equal(list.result.tools[0].description, core.SHOW_DESCRIPTION);

  const call = JSON.parse((await rpc({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "show", arguments: { target: "page.html" } } })).body);
  assert.equal(call.result.content[0].text, "stub:page.html");
  assert.deepEqual(shown.at(-1).caller, caller);

  const unknown = JSON.parse((await rpc({ jsonrpc: "2.0", id: 4, method: "nope" })).body);
  assert.equal(unknown.error.code, -32601);
});

test.after(() => {
  server.close();
  fs.rmSync(base, { recursive: true, force: true });
});
