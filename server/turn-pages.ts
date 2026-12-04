// B2: what happens after a turn of one of the user's agents (`agent.turn.after`):
//   (a) easy output: when the agent has EASY_KEY on, all assistant text of the turn becomes a page
//       (only when it has at least EASY_MIN_LINES non-empty lines, D3);
//   (b) asset detection, always: viewable files the turn wrote or edited, viewable files a shell
//       command made that the final text names by path (B2b: changed during the turn), and
//       localhost URLs the final text names. The last one named wins; the rest are counted.
// Both end as pending-page records; nothing is opened here. No model call. Failures log one short
// line without session text and never throw. Imports only node and easy-page, so the Mac add-on
// can copy this file with easy-page.ts.
import path from "node:path";
import { EASY_MIN_LINES, contentLineCount, renderEasyPage } from "../shared/easy-page";

export type PendingKind = "easy" | "asset" | "show";

export const ASSET_EXTENSIONS = new Set([".html", ".htm", ".pdf", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"]);
// Markdown counts only when the final text names the file.
const NAMED_ONLY_EXTENSIONS = new Set([".md"]);
export const TURN_RETRY_MS = 300;
// B2b: a file named in the final text counts as made by this turn when it changed after the turn
// started (a little slack for clocks), or within this window when the start is unknown.
export const SHELL_WINDOW_MS = 15 * 60 * 1000;
export const SHELL_SLACK_MS = 2000;
const SHELL_MAX_PATHS = 50;
const SHELL_EXT = /\.(?:html?|pdf|png|jpe?g|gif|webp|svg)$/i;

export interface TurnEntryLike {
  item: { type: string; text?: unknown; detail?: unknown; status?: unknown };
  turnId?: string;
  timestamp?: string;
}

export interface TurnContent {
  // Every assistant message of the turn, in order.
  texts: string[];
  // The last assistant message.
  finalText: string;
  // filePath of every completed write/edit tool call, in order (may repeat).
  files: string[];
  // Time (ms) of the turn's earliest entry, null when no entry has a readable time.
  startedAt?: number | null;
}

export function readTurnContent(entries: readonly TurnEntryLike[], turnId: string): TurnContent {
  const texts: string[] = [];
  const files: string[] = [];
  let startedAt: number | null = null;
  for (const entry of entries) {
    if (!entry || entry.turnId !== turnId || !entry.item) continue;
    const time = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : NaN;
    if (Number.isFinite(time) && (startedAt === null || time < startedAt)) startedAt = time;
    const item = entry.item;
    if (item.type === "assistant_message" && typeof item.text === "string" && item.text.trim() !== "") {
      texts.push(item.text);
    } else if (item.type === "tool_call" && item.status === "completed") {
      const detail = item.detail as { type?: unknown; filePath?: unknown } | undefined;
      if (detail && (detail.type === "write" || detail.type === "edit") && typeof detail.filePath === "string" && detail.filePath) {
        files.push(detail.filePath);
      }
    }
  }
  return { texts, finalText: texts.length ? texts[texts.length - 1] : "", files, startedAt };
}

export interface NamedPath {
  path: string;
  at: number;
}

// Paths of viewable files (HTML, PDF, images) written in the text: inside backticks (spaces
// allowed) or bare. URLs are not paths. In order of position; repeats kept.
export function findNamedPaths(text: string): NamedPath[] {
  const found: NamedPath[] = [];
  const spans: Array<[number, number]> = [];
  for (const match of text.matchAll(/`([^`\n]{1,500})`/g)) {
    const start = match.index ?? 0;
    spans.push([start, start + match[0].length]);
    const value = match[1].trim();
    if (SHELL_EXT.test(value) && !value.includes("://")) found.push({ path: value, at: start + 1 });
  }
  const bare = /(^|[\s(\[<"'*])((?:[^\s`'"()\[\]<>*|]*\/)?[^\s`'"()\[\]<>*|\/]+\.(?:html?|pdf|png|jpe?g|gif|webp|svg))(?=$|[\s`'"()\[\]<>*|.,;:!?])/gi;
  for (const match of text.matchAll(bare)) {
    const value = match[2];
    const start = (match.index ?? 0) + match[1].length;
    if (value.includes("://") || spans.some(([a, b]) => start > a && start < b)) continue;
    found.push({ path: value, at: start });
  }
  return found.sort((a, b) => a.at - b.at);
}

export interface ShellCheck {
  // The root real path, for root-relative paths.
  root: string;
  stat(realpath: string): Promise<{ mtimeMs: number }>;
  now: number;
}

// Last position in `text` where `name` stands as a whole name (not part of a longer word or path),
// -1 when it does not occur.
export function lastNamedAt(text: string, name: string): number {
  if (!name || name.length < 3) return -1;
  let from = text.length;
  while (from >= 0) {
    const at = text.lastIndexOf(name, from);
    if (at < 0) return -1;
    const before = at > 0 ? text[at - 1] : "";
    const after = text.slice(at + name.length, at + name.length + 2);
    const okBefore = !/[A-Za-z0-9_.\-]/.test(before);
    const okAfter = !/^[A-Za-z0-9_\-]/.test(after) && !/^\.[A-Za-z0-9]/.test(after);
    if (okBefore && okAfter) return at;
    from = at - 1;
  }
  return -1;
}

export interface LocalUrl {
  url: string;
  at: number;
}

// http(s) links to localhost or 127.0.0.1 in the text, in order. `skipPort` (the show server's own
// port) is left out: those links come from `show` already.
export function findLocalUrls(text: string, skipPort?: number): LocalUrl[] {
  const found: LocalUrl[] = [];
  const pattern = /\bhttps?:\/\/(?:localhost|127\.0\.0\.1)(?::\d{1,5})?(?:[/?#][^\s<>"'`\]\[]*)?/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text))) {
    let raw = match[0];
    for (;;) {
      const last = raw.slice(-1);
      if (/[.,;:!?*_]/.test(last)) raw = raw.slice(0, -1);
      else if (last === ")" && (raw.match(/\(/g) ?? []).length < (raw.match(/\)/g) ?? []).length) raw = raw.slice(0, -1);
      else break;
    }
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      continue;
    }
    const port = url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
    if (skipPort !== undefined && port === skipPort) continue;
    found.push({ url: url.toString(), at: match.index });
  }
  return found;
}

export type Resolved =
  | { ok: true; kind: "url"; url: string }
  | { ok: true; kind: "file"; realpath: string }
  | { ok: false; error: string };

export interface AssetCandidate {
  kind: "file" | "url";
  // Real path for a file, the URL for a link.
  target: string;
  title: string;
  namedAt: number;
  seq: number;
}

export interface AssetChoice {
  winner: AssetCandidate;
  extraCount: number;
}

function urlTitle(value: string): string {
  try {
    const url = new URL(value);
    return url.host + (url.pathname === "/" ? "" : url.pathname);
  } catch {
    return value;
  }
}

// The files go through the same checks as `show` (`resolve`: inside the root, no segment starting
// with ".", a regular file, before and after resolving links).
export async function detectAssets(
  content: TurnContent,
  cwd: string,
  resolve: (target: string, cwd: string) => Promise<Resolved>,
  skipPort?: number,
  shell?: ShellCheck,
): Promise<AssetChoice | null> {
  const text = content.finalText;
  const byTarget = new Map<string, AssetCandidate>();
  let seq = 0;
  for (const filePath of content.files) {
    seq += 1;
    const ext = path.extname(filePath).toLowerCase();
    if (!ASSET_EXTENSIONS.has(ext) && !NAMED_ONLY_EXTENSIONS.has(ext)) continue;
    const resolved = await resolve(filePath, cwd);
    if (!resolved.ok || resolved.kind !== "file") continue;
    const real = resolved.realpath;
    const names = new Set([filePath, real, path.basename(real)]);
    const relative = path.relative(cwd, real);
    if (relative && !relative.startsWith("..")) names.add(relative);
    let namedAt = -1;
    for (const name of names) namedAt = Math.max(namedAt, lastNamedAt(text, name));
    if (NAMED_ONLY_EXTENSIONS.has(ext) && namedAt < 0) continue;
    byTarget.set(real, { kind: "file", target: real, title: path.basename(real), namedAt, seq });
  }
  if (shell) {
    // B2b: files a shell command made (no write/edit entry), named by path in the final text and
    // changed during the turn. Same file checks as `show`; relative paths from the session folder,
    // then from the root.
    const since = (content.startedAt ?? shell.now - SHELL_WINDOW_MS) - SHELL_SLACK_MS;
    const seen = new Set<string>();
    const shellFound = new Map<string, AssetCandidate>();
    for (const named of findNamedPaths(text)) {
      if (seen.size >= SHELL_MAX_PATHS && !seen.has(named.path)) continue;
      seen.add(named.path);
      let resolved = await resolve(named.path, cwd);
      const absolute = named.path.startsWith("/") || named.path.startsWith("~/");
      if (!resolved.ok && !absolute) resolved = await resolve(named.path, shell.root);
      if (!resolved.ok || resolved.kind !== "file") continue;
      const real = resolved.realpath;
      if (byTarget.has(real)) continue;
      const known = shellFound.get(real);
      if (known) {
        known.namedAt = Math.max(known.namedAt, named.at);
        continue;
      }
      let mtime: number;
      try {
        mtime = (await shell.stat(real)).mtimeMs;
      } catch {
        continue;
      }
      if (!(mtime >= since && mtime <= shell.now + SHELL_SLACK_MS)) continue;
      seq += 1;
      shellFound.set(real, { kind: "file", target: real, title: path.basename(real), namedAt: named.at, seq });
    }
    for (const [real, candidate] of shellFound) byTarget.set(real, candidate);
  }
  for (const link of findLocalUrls(text, skipPort)) {
    seq += 1;
    byTarget.set(link.url, { kind: "url", target: link.url, title: urlTitle(link.url), namedAt: link.at, seq });
  }
  const all = Array.from(byTarget.values());
  if (all.length === 0) return null;
  const rank = (c: AssetCandidate): [number, number, number] => [c.namedAt >= 0 ? 1 : 0, c.namedAt, c.seq];
  let winner = all[0];
  for (const candidate of all.slice(1)) {
    const a = rank(candidate);
    const b = rank(winner);
    if (a[0] > b[0] || (a[0] === b[0] && (a[1] > b[1] || (a[1] === b[1] && a[2] > b[2])))) winner = candidate;
  }
  return { winner, extraCount: all.length - 1 };
}

export interface TurnAgent {
  id: string;
  cwd: string;
  workspaceId: string | null;
  title: string | null;
  // The easy-output switch, read by the caller (`isEasyOn` in shared/contracts.ts).
  easy: boolean;
}

export interface TurnPagesDeps {
  readTurn(agentId: string): Promise<readonly TurnEntryLike[]>;
  resolve(target: string, cwd: string): Promise<Resolved>;
  register(realpath: string, agentId: string): Promise<string>;
  registerPage(html: string, agentId: string): string | null;
  publish(record: { agentId: string; workspaceId: string | null; kind: PendingKind; url: string; title: string; extraCount: number }): void;
  log(message: string): void;
  sleep(ms: number): Promise<void>;
  now(): Date;
  // The show server's own port; its links in the text are not assets.
  ownPort?: number;
  // B2b: both given = files made by shell commands are detected too.
  root?: string;
  stat?(realpath: string): Promise<{ mtimeMs: number }>;
}

function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.length > 160 ? text.slice(0, 157) + "..." : text;
}

export function footerText(when: Date, title: string | null): string {
  let time: string;
  try {
    time = when.toLocaleString("de-AT", {
      timeZone: "Europe/Vienna",
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    time = when.toISOString();
  }
  const name = (title ?? "").replace(/\s+/g, " ").trim();
  return name ? time + " · " + name : time;
}

export interface TurnPagesResult {
  easy: "made" | "short" | "off" | "failed";
  asset: "found" | "none" | "failed";
}

// Called for a finished turn of one of the user's agents (the caller filters by root and outcome).
export async function handleTurnPages(deps: TurnPagesDeps, agent: TurnAgent, turnId: string | null): Promise<TurnPagesResult> {
  const result: TurnPagesResult = { easy: agent.easy ? "failed" : "off", asset: "failed" };
  if (!turnId) {
    result.asset = "none";
    if (result.easy === "failed") deps.log("easy output skipped for agent " + agent.id + ": turn has no id");
    return result;
  }
  let content: TurnContent;
  try {
    content = readTurnContent(await deps.readTurn(agent.id), turnId);
    if (content.texts.length === 0 && content.files.length === 0) {
      await deps.sleep(TURN_RETRY_MS);
      content = readTurnContent(await deps.readTurn(agent.id), turnId);
    }
  } catch (error) {
    deps.log("turn read failed for agent " + agent.id + ": " + errorText(error));
    return result;
  }

  if (result.easy !== "off") {
    try {
      const joined = content.texts.join("\n\n");
      const lines = contentLineCount(joined);
      if (lines < EASY_MIN_LINES) {
        result.easy = "short";
      } else {
        const page = renderEasyPage(joined, { footer: footerText(deps.now(), agent.title) });
        const url = deps.registerPage(page.html, agent.id);
        if (!url) {
          deps.log("easy page too large for agent " + agent.id);
        } else {
          deps.publish({ agentId: agent.id, workspaceId: agent.workspaceId, kind: "easy", url, title: page.title, extraCount: 0 });
          result.easy = "made";
          deps.log("easy page ready for agent " + agent.id + " (" + lines + " lines)");
        }
      }
    } catch (error) {
      deps.log("easy page failed for agent " + agent.id + ": " + errorText(error));
    }
  }

  try {
    const shell = deps.root && deps.stat ? { root: deps.root, stat: deps.stat, now: deps.now().getTime() } : undefined;
    const choice = await detectAssets(content, agent.cwd, deps.resolve, deps.ownPort, shell);
    if (!choice) {
      result.asset = "none";
    } else {
      const url = choice.winner.kind === "file" ? await deps.register(choice.winner.target, agent.id) : choice.winner.target;
      deps.publish({
        agentId: agent.id,
        workspaceId: agent.workspaceId,
        kind: "asset",
        url,
        title: choice.winner.title,
        extraCount: choice.extraCount,
      });
      result.asset = "found";
      deps.log("asset ready for agent " + agent.id + " (" + choice.winner.kind + ", +" + choice.extraCount + ")");
    }
  } catch (error) {
    deps.log("asset detection failed for agent " + agent.id + ": " + errorText(error));
  }
  return result;
}
