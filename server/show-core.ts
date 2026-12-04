// Self-contained core of the `show` tool: file checks, the token registry, the local file
// server and a small MCP endpoint. Imports only Node built-ins so tests can load this file
// with plain `node` (type stripping) outside the plugin runtime.
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";

export interface ShowItem {
  realpath: string;
  name: string;
  html: boolean;
  baseDir: string;
  createdAt: string;
  agentId: string;
}

export interface ShowState {
  secret: string;
  items: Record<string, ShowItem>;
}

export interface ShowCaller {
  agentId: string;
  workspaceId: string;
  cwd: string;
}

export interface ShowCoreOptions {
  root: string;
  stateFile: string;
  host: string;
  port: number;
  log: (message: string) => void;
  // Called for an MCP `show` tool call after the caller's token was verified.
  onShow?: (target: string, caller: ShowCaller) => Promise<{ text: string; isError: boolean }>;
}

export type Resolved =
  | { ok: true; kind: "url"; url: string }
  | { ok: true; kind: "file"; realpath: string }
  | { ok: false; error: string };

export const MAX_ITEMS = 500;
// B2: easy-output pages live in memory only (never on disk), under their own unguessable tokens.
export const MAX_PAGES = 40;
export const MAX_PAGE_BYTES = 2 * 1024 * 1024;
export const PAGE_TTL_MS = 24 * 60 * 60 * 1000;
// No script, nothing loaded from anywhere; only the page's own inline CSS. `sandbox` gives the page
// an opaque origin on top.
export const PAGE_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; sandbox allow-popups allow-popups-to-escape-sandbox";
export const SHOW_DESCRIPTION =
  "Use show to put anything the user needs to judge (web page, running app on localhost, PDF, image, HTML) into their right-hand pane.";

const CONTENT_TYPES: Record<string, string> = {
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mp4": "video/mp4",
  // Assets an HTML page commonly loads from its own folder.
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".csv": "text/plain; charset=utf-8",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".webm": "video/webm",
};

export function contentType(file: string): string {
  return CONTENT_TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";
}

function isHtml(file: string): boolean {
  const ext = path.extname(file).toLowerCase();
  return ext === ".html" || ext === ".htm";
}

// True when any segment starts with "." (hidden names and ".."). A lone "." segment in raw
// input means "this directory" and is allowed there only; resolved paths never contain it.
export function hasDotSegment(value: string, allowSingleDot: boolean): boolean {
  for (const segment of value.split(/[\\/]+/)) {
    if (segment === "") continue;
    if (allowSingleDot && segment === ".") continue;
    if (segment.startsWith(".")) return true;
  }
  return false;
}

export function isInside(child: string, parent: string): boolean {
  return child === parent || child.startsWith(parent.endsWith("/") ? parent : parent + "/");
}

// Checks an absolute path at registration and again at every request: inside the root
// before and after realpath, no dot segments in either form, an existing regular file.
export async function checkFile(
  absolute: string,
  realRoot: string,
  realBase?: string,
): Promise<{ ok: true; realpath: string } | { ok: false; status: number; error: string }> {
  if (absolute.includes("\0")) return { ok: false, status: 403, error: "invalid path" };
  const normal = path.resolve(absolute);
  if (hasDotSegment(normal, false))
    return { ok: false, status: 403, error: "path segments starting with '.' are not allowed" };
  if (!isInside(normal, realRoot))
    return { ok: false, status: 403, error: "path is outside " + realRoot };
  let real: string;
  try {
    real = await fsp.realpath(normal);
  } catch {
    return { ok: false, status: 404, error: "file not found" };
  }
  if (hasDotSegment(real, false))
    return { ok: false, status: 403, error: "real path has a segment starting with '.'" };
  if (!isInside(real, realRoot))
    return { ok: false, status: 403, error: "real path is outside " + realRoot };
  if (realBase && !isInside(real, realBase))
    return { ok: false, status: 403, error: "asset is outside the page's folder" };
  let stat: fs.Stats;
  try {
    stat = await fsp.stat(real);
  } catch {
    return { ok: false, status: 404, error: "file not found" };
  }
  if (!stat.isFile()) return { ok: false, status: 403, error: "not a regular file" };
  return { ok: true, realpath: real };
}

export async function resolveTarget(target: string, cwd: string, realRoot: string): Promise<Resolved> {
  const raw = (target ?? "").trim();
  if (!raw) return { ok: false, error: "target is empty" };
  if (/^https?:\/\//i.test(raw)) {
    try {
      const url = new URL(raw);
      if (url.protocol !== "http:" && url.protocol !== "https:")
        return { ok: false, error: "only http and https URLs are allowed" };
      return { ok: true, kind: "url", url: url.toString() };
    } catch {
      return { ok: false, error: "not a valid URL" };
    }
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw))
    return { ok: false, error: "only http(s) URLs or file paths are allowed" };
  let input = raw;
  if (input === "~" || input.startsWith("~/")) input = path.join(os.homedir(), input.slice(1));
  if (hasDotSegment(input, true))
    return { ok: false, error: "path segments starting with '.' are not allowed" };
  const absolute = path.isAbsolute(input) ? path.resolve(input) : path.resolve(cwd, input);
  const checked = await checkFile(absolute, realRoot);
  if (!checked.ok) return { ok: false, error: checked.error };
  return { ok: true, kind: "file", realpath: checked.realpath };
}

export function signCaller(secret: string, caller: ShowCaller): string {
  return crypto
    .createHmac("sha256", secret)
    .update(caller.agentId + "\n" + caller.workspaceId + "\n" + caller.cwd)
    .digest("base64url");
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

export interface ShowCore {
  readonly realRoot: string;
  readonly baseUrl: string;
  readonly secret: string;
  mcpUrl(caller: ShowCaller): string;
  mcpToken(caller: ShowCaller): string;
  resolve(target: string, cwd: string): Promise<Resolved>;
  register(realpath: string, agentId: string): Promise<string>;
  // Keeps an HTML page in memory and returns its link; null when the page is too large.
  registerPage(html: string, agentId: string): string | null;
  listen(): Promise<void>;
  close(): Promise<void>;
  handle(req: http.IncomingMessage, res: http.ServerResponse): void;
}

function loadState(file: string): ShowState {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<ShowState>;
    if (typeof parsed.secret === "string" && parsed.secret.length >= 32) {
      const items = parsed.items && typeof parsed.items === "object" ? parsed.items : {};
      return { secret: parsed.secret, items: items as Record<string, ShowItem> };
    }
  } catch {
    // Missing or unreadable state starts fresh.
  }
  return { secret: crypto.randomBytes(32).toString("base64url"), items: {} };
}

function saveState(file: string, state: ShowState): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + ".tmp-" + process.pid;
  fs.writeFileSync(temp, JSON.stringify(state, null, 2), { mode: 0o600 });
  fs.renameSync(temp, file);
}

export function createShowCore(options: ShowCoreOptions): ShowCore {
  // A root that does not exist (yet) must not stop the add-on; nothing inside it can be shown then.
  let realRoot: string;
  try {
    realRoot = fs.realpathSync(options.root);
  } catch {
    realRoot = path.resolve(options.root);
  }
  const state = loadState(options.stateFile);
  saveState(options.stateFile, state);
  const baseUrl = "http://" + options.host + ":" + options.port;
  let server: http.Server | null = null;
  const pages = new Map<string, { body: Buffer; agentId: string; createdAt: number }>();

  function prunePages(): void {
    const limit = Date.now() - PAGE_TTL_MS;
    for (const [token, page] of pages) if (page.createdAt < limit) pages.delete(token);
    while (pages.size > MAX_PAGES) pages.delete(pages.keys().next().value as string);
  }

  function registerPage(html: string, agentId: string): string | null {
    const body = Buffer.from(String(html), "utf8");
    if (body.length > MAX_PAGE_BYTES) return null;
    const token = crypto.randomBytes(18).toString("base64url");
    pages.set(token, { body, agentId, createdAt: Date.now() });
    prunePages();
    return baseUrl + "/p/" + token;
  }

  function servePage(req: http.IncomingMessage, res: http.ServerResponse, token: string) {
    prunePages();
    const page = pages.get(token);
    if (!page) return plain(res, 404, "not found");
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": PAGE_CSP,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "Content-Length": String(page.body.length),
    });
    if (req.method === "HEAD") return res.end();
    res.end(page.body);
  }

  function caller(agentId: string, workspaceId: string, cwd: string): ShowCaller {
    return { agentId, workspaceId, cwd };
  }

  async function register(realpath: string, agentId: string): Promise<string> {
    for (const [token, item] of Object.entries(state.items)) {
      if (item.realpath === realpath) return baseUrl + "/f/" + token + "/" + encodeURIComponent(item.name);
    }
    const token = crypto.randomBytes(18).toString("base64url");
    const name = path.basename(realpath);
    state.items[token] = {
      realpath,
      name,
      html: isHtml(realpath),
      baseDir: path.dirname(realpath),
      createdAt: new Date().toISOString(),
      agentId,
    };
    const tokens = Object.keys(state.items);
    if (tokens.length > MAX_ITEMS) {
      tokens
        .sort((a, b) => state.items[a].createdAt.localeCompare(state.items[b].createdAt))
        .slice(0, tokens.length - MAX_ITEMS)
        .forEach((old) => delete state.items[old]);
    }
    saveState(options.stateFile, state);
    return baseUrl + "/f/" + token + "/" + encodeURIComponent(name);
  }

  function plain(res: http.ServerResponse, status: number, text: string, extra?: Record<string, string>) {
    res.writeHead(status, {
      "Content-Type": "text/plain; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
      ...extra,
    });
    res.end(text + "\n");
  }

  async function serveFile(req: http.IncomingMessage, res: http.ServerResponse, segments: string[]) {
    const [token, ...rest] = segments;
    const item = token ? state.items[token] : undefined;
    if (!item) return plain(res, 404, "not found");
    let names: string[];
    try {
      names = rest.map((part) => decodeURIComponent(part));
    } catch {
      return plain(res, 403, "invalid path");
    }
    if (names.length === 0) return plain(res, 404, "not found");
    for (const name of names) {
      if (name === "" || name.startsWith(".") || /[\\/\0]/.test(name)) return plain(res, 403, "forbidden");
    }
    let checked: Awaited<ReturnType<typeof checkFile>>;
    if (names.length === 1 && names[0] === item.name) {
      checked = await checkFile(item.realpath, realRoot);
      if (checked.ok && checked.realpath !== item.realpath) checked = { ok: false, status: 403, error: "file changed" };
    } else if (item.html) {
      checked = await checkFile(path.join(item.baseDir, ...names), realRoot, item.baseDir);
    } else {
      return plain(res, 404, "not found");
    }
    if (!checked.ok) return plain(res, checked.status, checked.status === 404 ? "not found" : "forbidden");
    const file = checked.realpath;
    const stat = await fsp.stat(file);
    const headers: Record<string, string> = {
      "Content-Type": contentType(file),
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "Accept-Ranges": "bytes",
    };
    let start = 0;
    let end = stat.size - 1;
    let status = 200;
    const range = req.headers.range;
    if (typeof range === "string" && stat.size > 0) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
      if (!match || (match[1] === "" && match[2] === "")) {
        return plain(res, 416, "range not satisfiable", { "Content-Range": "bytes */" + stat.size });
      }
      if (match[1] === "") {
        start = Math.max(0, stat.size - Number(match[2]));
      } else {
        start = Number(match[1]);
        if (match[2] !== "") end = Math.min(end, Number(match[2]));
      }
      if (start > end || start >= stat.size) {
        return plain(res, 416, "range not satisfiable", { "Content-Range": "bytes */" + stat.size });
      }
      status = 206;
      headers["Content-Range"] = "bytes " + start + "-" + end + "/" + stat.size;
    }
    headers["Content-Length"] = String(stat.size === 0 ? 0 : end - start + 1);
    res.writeHead(status, headers);
    if (req.method === "HEAD" || stat.size === 0) return res.end();
    const stream = fs.createReadStream(file, { start, end });
    stream.on("error", () => res.destroy());
    stream.pipe(res);
  }

  function readBody(req: http.IncomingMessage, limit: number): Promise<string> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let size = 0;
      req.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > limit) {
          reject(new Error("body too large"));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
      req.on("error", reject);
    });
  }

  const SUPPORTED_PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

  async function mcpMessage(message: unknown, who: ShowCaller): Promise<unknown | null> {
    if (!message || typeof message !== "object") {
      return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request" } };
    }
    const { id, method, params } = message as { id?: unknown; method?: unknown; params?: any };
    const isRequest = id !== undefined && id !== null;
    if (typeof method !== "string") {
      // A response from the client to something we never asked; nothing to answer.
      return null;
    }
    if (!isRequest) return null;
    const reply = (result: unknown) => ({ jsonrpc: "2.0", id, result });
    const fail = (code: number, text: string) => ({ jsonrpc: "2.0", id, error: { code, message: text } });
    switch (method) {
      case "initialize": {
        const asked = typeof params?.protocolVersion === "string" ? params.protocolVersion : "";
        return reply({
          protocolVersion: SUPPORTED_PROTOCOLS.includes(asked) ? asked : SUPPORTED_PROTOCOLS[1],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "session-cockpit", version: "0.1.0" },
          instructions: SHOW_DESCRIPTION,
        });
      }
      case "ping":
        return reply({});
      case "tools/list":
        return reply({
          tools: [
            {
              name: "show",
              description: SHOW_DESCRIPTION,
              inputSchema: {
                type: "object",
                properties: {
                  target: {
                    type: "string",
                    description:
                      "An http(s) URL (for example http://localhost:3000) or a file path, absolute or relative to your working directory. Files must be inside " +
                      realRoot +
                      " and no path segment may start with '.'.",
                  },
                },
                required: ["target"],
                additionalProperties: false,
              },
            },
          ],
        });
      case "tools/call": {
        if (params?.name !== "show") return fail(-32602, "Unknown tool: " + String(params?.name));
        const target = params?.arguments?.target;
        if (typeof target !== "string") {
          return reply({ content: [{ type: "text", text: "show needs a string `target`." }], isError: true });
        }
        if (!options.onShow) {
          return reply({ content: [{ type: "text", text: "show is not available." }], isError: true });
        }
        try {
          const result = await options.onShow(target, who);
          return reply({ content: [{ type: "text", text: result.text }], isError: result.isError });
        } catch (error) {
          const text = error instanceof Error ? error.message : String(error);
          return reply({ content: [{ type: "text", text: "show failed: " + text }], isError: true });
        }
      }
      default:
        return fail(-32601, "Method not found: " + method);
    }
  }

  async function serveMcp(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
    if (req.method !== "POST") return plain(res, 405, "method not allowed", { Allow: "POST" });
    const who = caller(
      url.searchParams.get("agent") ?? "",
      url.searchParams.get("ws") ?? "",
      url.searchParams.get("cwd") ?? "",
    );
    const auth = req.headers.authorization ?? "";
    const given = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    if (!who.agentId || !given || !safeEqual(given, signCaller(state.secret, who))) {
      return plain(res, 401, "unauthorized");
    }
    let body: unknown;
    try {
      body = JSON.parse(await readBody(req, 256 * 1024));
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }));
    }
    let out: unknown;
    if (Array.isArray(body)) {
      const replies = (await Promise.all(body.map((m) => mcpMessage(m, who)))).filter((r) => r !== null);
      out = replies.length ? replies : null;
    } else {
      out = await mcpMessage(body, who);
    }
    if (out === null) {
      res.writeHead(202);
      return res.end();
    }
    res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify(out));
  }

  function handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const run = async () => {
      if (url.pathname === "/mcp") return serveMcp(req, res, url);
      if (req.method !== "GET" && req.method !== "HEAD") {
        return plain(res, 405, "method not allowed", { Allow: "GET, HEAD" });
      }
      if (url.pathname === "/health") return plain(res, 200, "ok");
      const parts = url.pathname.split("/").slice(1);
      if (parts[0] === "f" && parts.length >= 3) return serveFile(req, res, parts.slice(1));
      if (parts[0] === "p" && parts.length === 2 && parts[1]) return servePage(req, res, parts[1]);
      return plain(res, 404, "not found");
    };
    run().catch((error) => {
      options.log("request failed: " + (error instanceof Error ? error.message : String(error)));
      if (!res.headersSent) plain(res, 500, "error");
      else res.destroy();
    });
  }

  return {
    realRoot,
    baseUrl,
    secret: state.secret,
    mcpUrl: (who) =>
      baseUrl +
      "/mcp?agent=" +
      encodeURIComponent(who.agentId) +
      "&ws=" +
      encodeURIComponent(who.workspaceId) +
      "&cwd=" +
      encodeURIComponent(who.cwd),
    mcpToken: (who) => signCaller(state.secret, who),
    resolve: (target, cwd) => resolveTarget(target, cwd, realRoot),
    register,
    registerPage,
    handle,
    listen: () =>
      new Promise((resolve, reject) => {
        const created = http.createServer(handle);
        created.keepAliveTimeout = 5000;
        created.once("error", reject);
        created.listen(options.port, options.host, () => {
          created.off("error", reject);
          created.on("error", (error) => options.log("server error: " + error.message));
          server = created;
          resolve();
        });
      }),
    close: () =>
      new Promise((resolve) => {
        const current = server;
        server = null;
        if (!current) return resolve();
        current.close(() => resolve());
        current.closeAllConnections();
      }),
  };
}
