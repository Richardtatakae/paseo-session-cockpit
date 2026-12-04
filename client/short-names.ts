// N2: short automatic names. When a new session in the Cockpit list has finished its first
// answer, the app asks the server for a label of 1 to 3 words (Claude Haiku) and renames the
// session through the usual path for its computer (server rows: the server's rename call with its
// root check; Mac rows: the Mac add-on on 127.0.0.1, so only in the Paseo window on the Mac).
//
// N4 (better short names): the label is made from what the session is about. After the claim the
// app reads the session's history through its own handle (server and Mac alike) and sends the
// first message and the start of the first answer. If the history cannot be read, the app falls
// back to the session's current name, as before (a name of 3 words or fewer is then left alone).
// Once the session has clearly moved on (UPDATE_AFTER_MESSAGES new messages from the user and at
// least UPDATE_AFTER_MS since the first name, checked after an answer has finished), there is one
// update: the model gets the first message, the latest exchange and the current name and may say
// the name still fits. Never more than that one update. Only sessions created at or after
// NAMES_V2_SINCE take part; older ones keep their names and get no update.
//
// A marker under its own metadata key is written before anything else and is the guard: a session
// that carries it is never named again (one retry after 10 minutes for a failed or stuck attempt,
// then never). Within one app an in-memory set stops overlapping runs; between apps (desktop,
// phone, Mac) the marker carries a random id and only the app whose id is still there after a short
// wait goes on. A name changed by hand is never overwritten: the title is read again right before
// each rename and must still be the one the automatic step left.
//
// Session text is never logged; log lines carry the session id and the outcome only.
// Pure apart from the functions passed in, so node can test it.
import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import { SHORTNAME_KEY, SHORT_MESSAGE_MAX, capText, cleanTitle } from "../shared/contracts";
import { computerKind, renameRoute, type RenameRoute } from "./hosts";
import { inCockpit } from "./model";
import { firstExchange, latestExchange, userMessagesAfter, type TimelineEntryLike } from "./session-text";

export const SHORT_NAME_WORDS = 3;
export const RETRY_AFTER_MS = 10 * 60 * 1000;
export const MAX_ATTEMPTS = 2;
// How long an app waits after writing its marker before it checks it still holds it.
export const CLAIM_WAIT_MS = 1500;
// N4: start of the history-based names (the build time). Sessions created earlier are not touched.
export const NAMES_V2_SINCE = "2026-12-01T20:21:00.000Z";
export const NAMES_REV = 2;
// N4: the one update comes once at least this many new messages from the user have been answered
// since the first name, and at least this long after it.
export const UPDATE_AFTER_MESSAGES = 3;
export const UPDATE_AFTER_MS = 20 * 60 * 1000;
// Timeline pages read: from the start for the first exchange, from the end for the latest one.
export const FIRST_READ_LIMIT = 40;
export const TAIL_READ_LIMIT = 80;

export type MarkerState = "pending" | "done" | "failed" | "skipped";
export type UpdateState = "pending" | "done" | "kept" | "failed" | "skipped";

export interface UpdateMarker {
  state: UpdateState;
  at: string;
  to?: string;
  by?: string;
  error?: string;
}

export interface ShortNameMarker {
  state: MarkerState;
  at: string;
  from: string;
  to?: string;
  attempts: number;
  by?: string;
  error?: string;
  // N4: 2 for names made from the history; absent on older markers (never updated).
  rev?: number;
  // N4: the one update; its presence means "never again".
  update?: UpdateMarker;
}

type Candidate = Pick<
  PluginAgentSnapshot,
  "ref" | "hostId" | "id" | "background" | "cwd" | "status" | "createdAt" | "title" | "metadata"
> &
  Partial<Pick<PluginAgentSnapshot, "lastActivityAt" | "updatedAt">>;

export function wordCount(title: string): number {
  return title.trim().split(/\s+/).filter(Boolean).length;
}

function updateOf(value: unknown): UpdateMarker | undefined {
  if (value === undefined || value === null) return undefined;
  // Anything there that is not readable counts as a finished update.
  if (typeof value !== "object" || Array.isArray(value)) return { state: "done", at: "" };
  const record = value as Record<string, unknown>;
  const state = record.state;
  return {
    state: state === "pending" || state === "kept" || state === "failed" || state === "skipped" ? state : "done",
    at: typeof record.at === "string" ? record.at : "",
    ...(typeof record.to === "string" ? { to: record.to } : {}),
    ...(typeof record.by === "string" ? { by: record.by } : {}),
    ...(typeof record.error === "string" ? { error: record.error } : {}),
  };
}

// The marker on a session, or null when there is none. Anything stored under the key that is
// not a readable marker still counts as "there" (state "done"), so it is never named again.
export function markerOf(agent: Pick<PluginAgentSnapshot, "metadata">): ShortNameMarker | null {
  const value = agent.metadata[SHORTNAME_KEY];
  if (value === undefined || value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) return { state: "done", at: "", from: "", attempts: MAX_ATTEMPTS };
  const record = value as Record<string, unknown>;
  const state = record.state;
  const attempts = typeof record.attempts === "number" && Number.isFinite(record.attempts) ? record.attempts : 1;
  const update = updateOf(record.update);
  return {
    state: state === "pending" || state === "failed" || state === "skipped" ? state : "done",
    at: typeof record.at === "string" ? record.at : "",
    from: typeof record.from === "string" ? record.from : "",
    ...(typeof record.to === "string" ? { to: record.to } : {}),
    attempts,
    ...(typeof record.by === "string" ? { by: record.by } : {}),
    ...(typeof record.error === "string" ? { error: record.error } : {}),
    ...(typeof record.rev === "number" ? { rev: record.rev } : {}),
    ...(update ? { update } : {}),
  };
}

// The later of the setting's start and the start of the history-based names.
function startOf(since: string): number {
  const fromSetting = Date.parse(since);
  if (!Number.isFinite(fromSetting)) return NaN;
  return Math.max(fromSetting, Date.parse(NAMES_V2_SINCE));
}

// Shared checks: switched on, in the Cockpit list, a known computer, new enough, answer finished.
function eligible(agent: Candidate, options: { enabled: boolean; since: string }): boolean {
  if (!options.enabled) return false;
  if (!inCockpit(agent as PluginAgentSnapshot)) return false;
  // Only the two computers the rename paths know. Others would be refused anyway.
  const kind = computerKind(agent.hostId);
  if (kind !== "server" && kind !== "mac") return false;
  const since = startOf(options.since);
  const created = Date.parse(agent.createdAt);
  if (!Number.isFinite(since) || !Number.isFinite(created) || created < since) return false;
  // An answer finished: the session is idle (not starting, not running, not failed).
  if (agent.status !== "idle") return false;
  return Boolean(agent.title && cleanTitle(agent.title));
}

export type ShortNameStep = "start" | "retry" | null;

// What to do with a session now. `since` is the setting's start (ISO time); sessions created
// before it, or before NAMES_V2_SINCE, are never touched.
export function shortNameStep(
  agent: Candidate,
  options: { enabled: boolean; since: string; now: number },
): ShortNameStep {
  if (!eligible(agent, options)) return null;
  const marker = markerOf(agent);
  if (!marker) return "start";
  if (marker.state !== "failed" && marker.state !== "pending") return null;
  if (marker.attempts >= MAX_ATTEMPTS) return null;
  const at = Date.parse(marker.at);
  if (!Number.isFinite(at) || options.now - at < RETRY_AFTER_MS) return null;
  return "retry";
}

// N4: whether the one update may be due (cheap, from the list only; the history read decides).
// Only after a history-based first name that is still on the session, never after an update, and
// only once the latest activity is UPDATE_AFTER_MS after the first name.
export function updateStep(agent: Candidate, options: { enabled: boolean; since: string; now: number }): boolean {
  if (!eligible(agent, options)) return false;
  const marker = markerOf(agent);
  if (!marker || marker.rev !== NAMES_REV || marker.state !== "done" || !marker.to || marker.update) return false;
  // Renamed by hand since: never updated.
  if (cleanTitle(agent.title ?? "") !== marker.to) return false;
  const named = Date.parse(marker.at);
  const activity = Date.parse(agent.lastActivityAt ?? agent.updatedAt ?? "");
  if (!Number.isFinite(named) || !Number.isFinite(activity)) return false;
  return activity - named >= UPDATE_AFTER_MS && options.now - named >= UPDATE_AFTER_MS;
}

export interface ShortTitleRequest {
  first: string;
  answer?: string;
  latest?: string;
  latestAnswer?: string;
  current?: string;
}

export interface ShortNameDeps {
  setMarker(agent: Candidate, marker: ShortNameMarker): Promise<void>;
  // The session as its host sees it now (title and marker), or null.
  reread(agent: Candidate): Promise<{ title: string | null; marker: ShortNameMarker | null } | null>;
  // N4: one page of the session's history through its own handle.
  readTimeline(
    agent: Candidate,
    options: { direction: "after" | "tail"; limit: number },
  ): Promise<{ entries: readonly TimelineEntryLike[]; error?: string | null }>;
  shortTitle(input: ShortTitleRequest): Promise<{ ok: boolean; title?: string; keep?: boolean; error?: string }>;
  rename(route: RenameRoute, agentId: string, title: string): Promise<{ ok: boolean; title?: string; error?: string }>;
  // Whether this app can rename on that computer at all (the Mac only from the Paseo window on
  // the Mac). Asked before anything is written, so another device never uses up the attempts.
  reachable(route: RenameRoute): Promise<boolean>;
  sleep(ms: number): Promise<void>;
  now(): number;
  nonce(): string;
  log?(message: string): void;
}

export type ShortNameOutcome =
  | { kind: "done"; to: string }
  | { kind: "kept" }
  | { kind: "skipped"; reason: string }
  | { kind: "failed"; error: string }
  | { kind: "waiting" }
  | { kind: "lost" }
  | { kind: "unreachable" }
  | { kind: "busy" };

function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 200);
}

// Runs one attempt for one session. Never throws.
export function createShortNamer(deps: ShortNameDeps) {
  const running = new Set<string>();
  // Sessions this app already handled, with the time. The list may still show the old snapshot
  // for a moment after a write; this stops a second run until a retry would be due anyway.
  const handled = new Map<string, number>();
  // N4: for the update, the activity time last looked at; the history is read again only after
  // new activity.
  const lookedAt = new Map<string, string>();
  const stamp = () => new Date(deps.now()).toISOString();

  // A history page, or null when it cannot be read.
  async function read(agent: Candidate, direction: "after" | "tail"): Promise<readonly TimelineEntryLike[] | null> {
    try {
      const page = await deps.readTimeline(agent, {
        direction,
        limit: direction === "after" ? FIRST_READ_LIMIT : TAIL_READ_LIMIT,
      });
      if (!page || page.error || !Array.isArray(page.entries)) return null;
      return page.entries;
    } catch {
      return null;
    }
  }

  type Answer = { ok: boolean; title?: string; keep?: boolean; error?: string };

  async function attempt(agent: Candidate, step: "start" | "retry"): Promise<ShortNameOutcome> {
    const from = cleanTitle(agent.title ?? "") ?? "";
    const previous = markerOf(agent);
    const attempts = (previous?.attempts ?? 0) + 1;
    const mark = (marker: Omit<ShortNameMarker, "at" | "attempts" | "rev">) =>
      deps.setMarker(agent, { ...marker, at: stamp(), attempts, rev: NAMES_REV });

    // A retry for a session renamed by hand since the first attempt leaves it alone.
    if (step === "retry" && previous?.from && previous.from !== from) {
      await mark({ state: "skipped", from, error: "renamed by hand" });
      return { kind: "skipped", reason: "renamed by hand" };
    }

    if (!(await deps.reachable(renameRoute(agent.hostId)).catch(() => false))) return { kind: "unreachable" };

    const by = deps.nonce();
    await mark({ state: "pending", from, by });
    await deps.sleep(CLAIM_WAIT_MS);
    const claimed = await deps.reread(agent);
    if (!claimed || claimed.marker?.by !== by) return { kind: "lost" };

    // What the session is about, from its history; else its current name, as before.
    const page = await read(agent, "after");
    const exchange = page ? firstExchange(page) : null;
    let request: ShortTitleRequest;
    if (exchange) {
      request = exchange.answer ? { first: exchange.first, answer: exchange.answer } : { first: exchange.first };
    } else {
      deps.log?.("short name " + agent.id + ": history not readable, using the name");
      if (wordCount(from) <= SHORT_NAME_WORDS) {
        await mark({ state: "skipped", from, by, error: "already short" });
        return { kind: "skipped", reason: "already short" };
      }
      request = { first: capText(from, SHORT_MESSAGE_MAX) };
    }

    const made: Answer = await deps.shortTitle(request).catch((error: unknown): Answer => ({ ok: false, error: errorText(error) }));
    const label = made.ok && made.title ? cleanTitle(made.title) : null;
    if (!label) {
      const error = made.error ?? "no label";
      await mark({ state: "failed", from, by, error });
      return { kind: "failed", error };
    }
    if (label === from) {
      await mark({ state: "done", from, to: label, by });
      return { kind: "done", to: label };
    }
    // Renamed by hand while the label was being made: keep the user's name.
    const before = await deps.reread(agent);
    const titleNow = before?.title ? cleanTitle(before.title) : null;
    if (titleNow !== from) {
      await mark({ state: "skipped", from, by, error: "renamed by hand" });
      return { kind: "skipped", reason: "renamed by hand" };
    }
    const renamed: Answer = await deps
      .rename(renameRoute(agent.hostId), agent.id, label)
      .catch((error: unknown): Answer => ({ ok: false, error: errorText(error) }));
    if (!renamed.ok) {
      const error = renamed.error ?? "rename failed";
      await mark({ state: "failed", from, by, error });
      return { kind: "failed", error };
    }
    await mark({ state: "done", from, to: label, by });
    return { kind: "done", to: label };
  }

  // N4: the one update. Whatever happens after the claim (renamed, kept, failed, renamed by hand)
  // is written as the update's state and ends it for good.
  async function update(agent: Candidate): Promise<ShortNameOutcome> {
    const marker = markerOf(agent);
    if (!marker?.to) return { kind: "skipped", reason: "no automatic name" };
    const current = marker.to;
    const finish = (next: Omit<UpdateMarker, "at">) => deps.setMarker(agent, { ...marker, update: { ...next, at: stamp() } });

    if (!(await deps.reachable(renameRoute(agent.hostId)).catch(() => false))) return { kind: "unreachable" };

    const tail = await read(agent, "tail");
    if (!tail) {
      deps.log?.("short name " + agent.id + ": history not readable, no update");
      await finish({ state: "skipped", error: "history not readable" });
      return { kind: "skipped", reason: "history not readable" };
    }
    const latest = latestExchange(tail);
    if (!latest || userMessagesAfter(tail, Date.parse(marker.at)) < UPDATE_AFTER_MESSAGES) return { kind: "waiting" };

    const by = deps.nonce();
    await finish({ state: "pending", by });
    await deps.sleep(CLAIM_WAIT_MS);
    const claimed = await deps.reread(agent);
    if (!claimed || claimed.marker?.update?.by !== by) return { kind: "lost" };

    const page = await read(agent, "after");
    const first = (page ? firstExchange(page)?.first : null) || capText(marker.from || current, SHORT_MESSAGE_MAX);
    const request: ShortTitleRequest = { first, latest: latest.latest, current };
    if (latest.latestAnswer) request.latestAnswer = latest.latestAnswer;

    const made: Answer = await deps.shortTitle(request).catch((error: unknown): Answer => ({ ok: false, error: errorText(error) }));
    if (!made.ok) {
      const error = made.error ?? "no label";
      await finish({ state: "failed", by, error });
      return { kind: "failed", error };
    }
    const label = made.keep ? null : made.title ? cleanTitle(made.title) : null;
    if (made.keep || (label && label.toLowerCase() === current.toLowerCase())) {
      await finish({ state: "kept", by });
      return { kind: "kept" };
    }
    if (!label) {
      await finish({ state: "failed", by, error: "no label" });
      return { kind: "failed", error: "no label" };
    }
    // Only over the name the automatic step left; read again right before renaming.
    const before = await deps.reread(agent);
    const titleNow = before?.title ? cleanTitle(before.title) : null;
    if (titleNow !== current) {
      await finish({ state: "skipped", by, error: "renamed by hand" });
      return { kind: "skipped", reason: "renamed by hand" };
    }
    const renamed: Answer = await deps
      .rename(renameRoute(agent.hostId), agent.id, label)
      .catch((error: unknown): Answer => ({ ok: false, error: errorText(error) }));
    if (!renamed.ok) {
      const error = renamed.error ?? "rename failed";
      await finish({ state: "failed", by, error });
      return { kind: "failed", error };
    }
    await finish({ state: "done", to: label, by });
    return { kind: "done", to: label };
  }

  function activityOf(agent: Candidate): string {
    return agent.lastActivityAt ?? agent.updatedAt ?? "";
  }

  // What this app would do with the session now, memory included.
  function due(agent: Candidate, options: { enabled: boolean; since: string }): "start" | "retry" | "update" | null {
    const now = deps.now();
    const key = agent.ref.key;
    const last = handled.get(key);
    if (last !== undefined && now - last < RETRY_AFTER_MS) return null;
    const step = shortNameStep(agent, { ...options, now });
    if (step) return step;
    if (!updateStep(agent, { ...options, now })) return null;
    // This activity was looked at already: wait for the next answer.
    if (lookedAt.get(key) === activityOf(agent)) return null;
    return "update";
  }

  return {
    // Call with the current snapshot; it decides itself whether anything is due.
    async consider(agent: Candidate, options: { enabled: boolean; since: string }): Promise<ShortNameOutcome | null> {
      const key = agent.ref.key;
      if (running.has(key)) return due(agent, options) ? { kind: "busy" } : null;
      const step = due(agent, options);
      if (!step) return null;
      running.add(key);
      let outcome: ShortNameOutcome | null = null;
      try {
        outcome = step === "update" ? await update(agent) : await attempt(agent, step);
        if (outcome.kind !== "lost" && outcome.kind !== "unreachable" && outcome.kind !== "waiting")
          deps.log?.("short name " + agent.id + (step === "update" ? " update: " : ": ") + outcome.kind);
        return outcome;
      } catch (error) {
        deps.log?.("short name " + agent.id + " stopped: " + errorText(error));
        return { kind: "failed", error: errorText(error) };
      } finally {
        running.delete(key);
        if (step === "update") {
          lookedAt.set(key, activityOf(agent));
          if (outcome?.kind !== "waiting" && outcome?.kind !== "unreachable") handled.set(key, deps.now());
        } else {
          handled.set(key, deps.now());
        }
      }
    },
    // Whether the list should offer the session now (cheap; no reads).
    wants(agent: Candidate, options: { enabled: boolean; since: string }): boolean {
      if (running.has(agent.ref.key)) return false;
      return due(agent, options) !== null;
    },
    isRunning(key: string): boolean {
      return running.has(key);
    },
  };
}
