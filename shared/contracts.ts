import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import { CATEGORIES_MAX, CATEGORY_NAME_MAX } from "./categories";
import { settingsSchema } from "./settings";
import { localConfig, rootDir, expandHome } from "./local-config";
import { EASY_KEY, GRADE_KEY } from "./keys";

// Agent metadata keys (shared/keys.ts). The grade and the waiting time live under separate keys so
// a grade click in the app and a server-side waiting write never overwrite each other. The park,
// question, helpers, short-name, easy and category marks each have their own top-level key too,
// because a metadata write replaces a whole top-level value.
export {
  CATEGORY_KEY,
  EASY_KEY,
  GRADE_KEY,
  HELPERS_KEY,
  PARK_KEY,
  QUESTION_KEY,
  SHORTNAME_KEY,
  WAITING_KEY,
} from "./keys";
export { localConfig, rootDir } from "./local-config";

// W1: only a "wait" verdict keeps an idle session in Working, and only for HELPERS_WAIT_MS after
// the turn end. See client/helpers.ts.
export const HELPERS_WAIT_MS = 60 * 60 * 1000;
// The end of the last answer the model reads, in UTF-16 units.
export const HELPERS_TEXT_MAX = 1000;
export const HELPER_STATES = ["pending", "wait", "ask", "done", "failed"] as const;
export type HelperState = (typeof HELPER_STATES)[number];

// B2 easy output: the per-session switch is EASY_KEY holding `true` (on) or removed with `null`
// (off). A nested `{ easy: true }` inside the grade object under GRADE_KEY is also read, but the
// app writes only EASY_KEY.
export function isEasyOn(metadata: Readonly<Record<string, unknown>> | null | undefined): boolean {
  if (!metadata || typeof metadata !== "object") return false;
  if (metadata[EASY_KEY] === true) return true;
  const nested = metadata[GRADE_KEY];
  return Boolean(nested && typeof nested === "object" && (nested as { easy?: unknown }).easy === true);
}

export const gradeSchema = z.enum(["A", "B", "C"]);
export type Grade = z.infer<typeof gradeSchema>;

// The server asks every connected app to put a URL into the user's right-hand pane.
export const showOpenSubscription = defineSubscription({
  name: "show.open",
  input: z.object({}),
  event: z.object({
    id: z.string(),
    url: z.string(),
    workspaceId: z.string(),
    agentId: z.string(),
  }),
});

// The app reports back whether it could open the pane.
export const showAckRpc = defineRpc({
  name: "show.ack",
  input: z.object({ id: z.string(), opened: z.boolean(), error: z.string().optional() }),
  output: z.object({ ok: z.boolean() }),
});

// B2: pages waiting to be opened for an agent ("pending pages"). The server never opens these
// itself; the app opens one only while that agent is the one on screen (the user: never disturb
// from another session) and then reports it with `pages.done`.
//
// - kind "easy": the easy-output page of the agent's last long answer (agent has EASY_KEY on).
// - kind "asset": a viewable file the turn created/edited, or a localhost URL its final text named;
//   the last one named wins, `extraCount` counts the other candidates of that turn.
// - kind "show": the agent called the `show` tool (only while an app is subscribed to
//   `pages.pending`; with no such app the server falls back to the old `show.open` path).
//
// The server keeps at most one record per agent and kind: a newer one replaces the older (the app
// sees "removed" for the old id, then "added"). Records expire after PENDING_TTL_MS. `url` is an
// http(s) link, for easy pages and files on 127.0.0.1:6791 under an unguessable token.
export const PENDING_KINDS = ["easy", "asset", "show"] as const;
export type PendingKind = (typeof PENDING_KINDS)[number];
export const PENDING_TTL_MS = 24 * 60 * 60 * 1000;

export const pendingPageSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  // "" when the agent had no workspace id.
  workspaceId: z.string(),
  kind: z.enum(PENDING_KINDS),
  url: z.string(),
  // Plain text: the file name, the URL's host and path, or the easy page's first heading/sentence.
  title: z.string(),
  extraCount: z.number().int().min(0),
  // ISO time.
  createdAt: z.string(),
});
export type PendingPage = z.infer<typeof pendingPageSchema>;

// Live changes only. The current list comes from `pages.list` (call it once the subscription is
// ready, and again after a reconnect).
export const pendingPagesSubscription = defineSubscription({
  name: "pages.pending",
  input: z.object({}),
  event: z.discriminatedUnion("type", [
    z.object({ type: z.literal("added"), record: pendingPageSchema }),
    z.object({ type: z.literal("removed"), ids: z.array(z.string()) }),
  ]),
});

// All live records, oldest first; only one agent's when `agentId` is given.
export const listPendingPagesRpc = defineRpc({
  name: "pages.list",
  input: z.object({ agentId: z.string().max(200).optional() }),
  output: z.object({ records: z.array(pendingPageSchema) }),
});

// The app opened (`opened: true`) or dismissed (`opened: false`) these records. They are removed
// for every app ("removed" event). For kind "show", `opened: true` within a few seconds tells the
// agent "shown"; otherwise the agent hears that the page waits for the user.
export const donePendingPagesRpc = defineRpc({
  name: "pages.done",
  input: z.object({ ids: z.array(z.string().max(100)).max(100), opened: z.boolean(), error: z.string().max(500).optional() }),
  output: z.object({ ok: z.boolean(), removed: z.number().int() }),
});

// The sidebar asks the server to rename an agent. The plugin client API has no rename call.
export const renameAgentRpc = defineRpc({
  name: "agent.rename",
  input: z.object({ agentId: z.string().max(200), title: z.string().max(2000) }),
  output: z.object({ ok: z.boolean(), title: z.string().optional(), error: z.string().optional() }),
});

// N1: the app asks the server for a short label (1 to 3 words) for a session. It only makes
// text; it never touches an agent.
// N4 (better short names): the app sends what the session is about, read from its history: the
// first message and the start of the first answer. For the one later update it also sends the
// latest message, the start of the latest answer and the current name; the answer may then be
// `keep` (the name still fits). `text` is the old input (the session name), still accepted from
// apps that have not loaded the new add-on yet. Each part has its own cap.
export const SHORT_TEXT_MAX = 200;
export const SHORT_MESSAGE_MAX = 600;
export const SHORT_ANSWER_MAX = 400;
export const shortTitleRpc = defineRpc({
  name: "agent.short-title",
  input: z.object({
    text: z.string().min(1).max(SHORT_TEXT_MAX).optional(),
    first: z.string().min(1).max(SHORT_MESSAGE_MAX).optional(),
    answer: z.string().max(SHORT_ANSWER_MAX).optional(),
    latest: z.string().min(1).max(SHORT_MESSAGE_MAX).optional(),
    latestAnswer: z.string().max(SHORT_ANSWER_MAX).optional(),
    current: z.string().min(1).max(SHORT_TEXT_MAX).optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    title: z.string().optional(),
    keep: z.boolean().optional(),
    error: z.string().optional(),
  }),
});

// N4: session text for the model: line breaks and control characters become spaces, runs of
// spaces collapse, then it is cut to at most `max` UTF-16 units (the unit the contract counts)
// without splitting a character. Empty string when nothing is left.
export function capText(raw: string, max: number): string {
  const flat = String(raw ?? "")
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (flat.length <= max) return flat;
  let out = "";
  for (const char of flat) {
    if (out.length + char.length > max) break;
    out += char;
  }
  return out.trim();
}

// K2: the app asks the server which category fits a session name (Claude Haiku, through the same
// safe call and limits as short names). Only the name and the category names are sent; the answer
// is one of the given names, or null when the model's answer was not exactly one of them.
export const categoryPickRpc = defineRpc({
  name: "agent.category",
  input: z.object({
    name: z.string().min(1).max(SHORT_TEXT_MAX),
    categories: z.array(z.string().min(1).max(CATEGORY_NAME_MAX)).min(1).max(CATEGORIES_MAX),
    fallback: z.string().min(1).max(CATEGORY_NAME_MAX),
  }),
  output: z.object({ ok: z.boolean(), name: z.string().nullable().optional(), error: z.string().optional() }),
});

// W1: is a session whose helpers may still run waiting for the user? The app sends the end of the
// last answer (at most HELPERS_TEXT_MAX) and the helper counts it read from the history; the server
// asks Claude Haiku (own limit, see server/helpers-verdict.ts). "wait" only for an exact WAIT;
// "unclear" for any other answer. A failure or a reached limit is ok: false. The app treats
// everything but "wait" as "Waiting for you".
export const HELPER_VERDICTS = ["wait", "ask", "done", "unclear"] as const;
export type HelperVerdict = (typeof HELPER_VERDICTS)[number];
export const helpersVerdictRpc = defineRpc({
  name: "agent.helpers-verdict",
  input: z.object({
    answer: z.string().min(1).max(HELPERS_TEXT_MAX),
    launched: z.number().int().min(0).max(1000),
    reported: z.number().int().min(0).max(1000),
  }),
  output: z.object({ ok: z.boolean(), verdict: z.enum(HELPER_VERDICTS).optional(), error: z.string().optional() }),
});

// The end of a text for the model: like capText, but keeps the last `max` UTF-16 units (questions
// stand at the end of an answer) without splitting a character.
export function capTextEnd(raw: string, max: number): string {
  const flat = String(raw ?? "")
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (flat.length <= max) return flat;
  const chars = Array.from(flat);
  let out = "";
  for (let i = chars.length - 1; i >= 0; i -= 1) {
    if (out.length + chars[i].length > max) break;
    out = chars[i] + out;
  }
  return out.trim();
}

// The launcher asks the server for the folders under the root. Paths are relative to the root;
// the root itself is "". `serverId` names this host, so the app knows where the list applies.
export const listFoldersRpc = defineRpc({
  name: "folders.list",
  input: z.object({ refresh: z.boolean().optional() }),
  output: z.object({
    serverId: z.string().nullable(),
    root: z.string(),
    folders: z.array(z.string()),
    truncated: z.boolean(),
    scannedAt: z.string(),
  }),
});

// Cockpit settings live in one file on the server. `get` always answers with a complete,
// valid object; `set` merges the given sections, validates, saves and returns the result.
export const getSettingsRpc = defineRpc({
  name: "settings.get",
  input: z.object({}),
  output: settingsSchema,
});

export const setSettingsRpc = defineRpc({
  name: "settings.set",
  input: z.object({
    look: z.unknown().optional(),
    behaviour: z.unknown().optional(),
    categories: z.unknown().optional(),
    goals: z.unknown().optional(),
  }),
  output: z.object({ ok: z.boolean(), settings: settingsSchema, error: z.string().optional() }),
});

export const TITLE_MAX = 200;

// Line breaks and control characters become spaces, runs of spaces collapse, the result is
// trimmed and cut to TITLE_MAX characters. Null when nothing is left.
export function cleanTitle(raw: string): string | null {
  const flat = raw
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const cut = Array.from(flat).slice(0, TITLE_MAX).join("").trim();
  return cut ? cut : null;
}

// Agent ids are UUIDs; never let one start with "-", so it cannot pass as a CLI option.
export function isAgentId(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value);
}

// Whether an agent folder counts on the computer the server part runs on: inside the configured
// root (local-config.json), or any folder when no root is set.
export function isUnderRoot(cwd: string | null | undefined): boolean {
  if (!cwd) return false;
  const root = rootDir();
  if (!root) return true;
  let value = expandHome(cwd);
  while (value.length > 1 && value.endsWith("/")) value = value.slice(0, -1);
  return value === root || value.startsWith(root + "/");
}

// What a Cockpit row shows as its folder: only the folder's own name (the last part of the
// path), e.g. "client-b", "Notes Vault", "work" for the root. A home folder is "~".
export function folderName(cwd: string): string {
  let value = (cwd ?? "").trim();
  while (value.length > 1 && value.endsWith("/")) value = value.slice(0, -1);
  const { home, mac } = localConfig();
  if (value === "~" || value === home || value === mac?.home || /^\/(home|Users)\/[^/]+$/.test(value)) return "~";
  if (value === "/") return "/";
  const last = value.slice(value.lastIndexOf("/") + 1);
  return last || value;
}

// A folder relative to the root ("clients/client-a"); the root itself by its own name. Without a
// root, the full path.
export function folderLabel(cwd: string): string {
  let value = expandHome(cwd);
  while (value.length > 1 && value.endsWith("/")) value = value.slice(0, -1);
  const root = rootDir();
  if (!root) return value;
  if (value === root) return root.slice(root.lastIndexOf("/") + 1) || root;
  if (value.startsWith(root + "/")) return value.slice(root.length + 1);
  return value;
}

// The per-install settings the app needs (shared/local-config.ts). Read once at start and cached.
export const getConfigRpc = defineRpc({
  name: "config.get",
  input: z.object({}),
  output: z.object({
    root: z.string().nullable(),
    home: z.string().nullable(),
    serverId: z.string().nullable(),
    metadataPrefix: z.string(),
    mac: z
      .object({
        serverId: z.string(),
        home: z.string(),
        helperUrl: z.string().nullable(),
        helperHeader: z.string(),
      })
      .nullable(),
  }),
});
