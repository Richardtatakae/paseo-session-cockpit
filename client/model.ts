import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import {
  GRADE_KEY,
  HELPERS_KEY,
  HELPERS_WAIT_MS,
  HELPER_STATES,
  PARK_KEY,
  QUESTION_KEY,
  WAITING_KEY,
  gradeSchema,
  isUnderRoot,
  type Grade,
  type HelperState,
} from "../shared/contracts";
import type { ComputerFilter, WaitingOrder } from "../shared/settings";
import { computerKind } from "./hosts";
import { helperHolds, type HelperHolds } from "./helper-holds";

export { helperHolds };

export type Reason = "done" | "permission" | "question" | "error";

// The app's agent list already leaves out archived agents. On the second computer (local-config.json
// "mac") every agent counts. Anywhere else only agents under the root count (every agent when no root
// is set), so other people's sessions on a shared server stay out.
export function inCockpit(agent: PluginAgentSnapshot): boolean {
  if (agent.background) return false;
  if (computerKind(agent.hostId) === "mac") return true;
  return isUnderRoot(agent.cwd);
}

// F2: which computers the list shows. "server" means every host except the Mac.
export function matchesComputer(agent: { hostId: string }, filter: ComputerFilter): boolean {
  if (filter === "both") return true;
  const mac = computerKind(agent.hostId) === "mac";
  return filter === "mac" ? mac : !mac;
}

export function isWaiting(agent: PluginAgentSnapshot): boolean {
  if (hasOpenQuestion(agent)) return true;
  if (
    agent.requiresAttention &&
    (agent.attentionReason === "finished" ||
      agent.attentionReason === "permission" ||
      agent.attentionReason === "error")
  )
    return true;
  // "closed" is a session Paseo stopped after it sat idle for 60 minutes (not archived: the app
  // never hands over archived ones). It stays where it was, so it counts like "idle".
  return agent.status === "idle" || agent.status === "error" || agent.status === "closed";
}

export function isWorking(agent: PluginAgentSnapshot): boolean {
  return !isWaiting(agent) && (agent.status === "running" || agent.status === "initializing");
}

// L9: parking. A parked session sits in its own "Parked" section until its next answer, a
// permission request or a question.
type Snapshot = Pick<PluginAgentSnapshot, "status" | "requiresAttention" | "attentionReason" | "metadata"> & {
  ref?: { key: string };
};

export function isParked(agent: Pick<PluginAgentSnapshot, "metadata">): boolean {
  const value = agent.metadata[PARK_KEY];
  return value !== undefined && value !== null;
}

// The park time as text, so a fresh park can be told apart from an older one. Null when not
// parked; "?" for a parked value without a readable time (still parked, still un-parkable).
export function parkedAt(agent: Pick<PluginAgentSnapshot, "metadata">): string | null {
  if (!isParked(agent)) return null;
  const value = agent.metadata[PARK_KEY];
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const at = (value as Record<string, unknown>).at;
    if (typeof at === "string" && at) return at;
  }
  return "?";
}

// Where a parked session was put: "working" (dragged into Working, for example while a helper
// of the session runs) or "parked". A value without a readable `where` is "parked" (old data).
// Null when not parked.
export type ParkWhere = "parked" | "working";

export interface ParkValue {
  at: string;
  where?: "working";
}

export function parkWhere(agent: Pick<PluginAgentSnapshot, "metadata">): ParkWhere | null {
  if (!isParked(agent)) return null;
  const value = agent.metadata[PARK_KEY];
  if (value && typeof value === "object" && !Array.isArray(value)) {
    if ((value as Record<string, unknown>).where === "working") return "working";
  }
  return "parked";
}

// The value written under PARK_KEY. Parked keeps the old shape `{ at }`.
export function parkValue(where: ParkWhere, now: Date): ParkValue {
  const at = now.toISOString();
  return where === "working" ? { at, where: "working" } : { at };
}

export function needsPermission(agent: Pick<PluginAgentSnapshot, "requiresAttention" | "attentionReason">): boolean {
  return agent.requiresAttention && agent.attentionReason === "permission";
}

// Q1: the session asks the user a question (Claude's multiple-choice question, a Codex or OpenCode
// question form). Paseo keeps such a session "running" without attention, so only the server
// part's mark shows it ({ ids, since } under QUESTION_KEY, removed once answered).
export function hasOpenQuestion(agent: Pick<PluginAgentSnapshot, "metadata">): boolean {
  const value = agent.metadata[QUESTION_KEY];
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const ids = (value as Record<string, unknown>).ids;
  return Array.isArray(ids) && ids.some((id) => typeof id === "string" && id !== "");
}

// Waits for the user whatever else is true: a permission request or an open question.
export function needsUser(
  agent: Pick<PluginAgentSnapshot, "requiresAttention" | "attentionReason" | "metadata">,
): boolean {
  return needsPermission(agent) || hasOpenQuestion(agent);
}

// W1: the helpers mark of the last turn end ({ turn, at, state, by?, error? } under HELPERS_KEY),
// or null. Anything unreadable is null (and so changes nothing).
export interface HelperMark {
  turn: string;
  at: string;
  state: HelperState;
  by?: string;
  error?: string;
}

export function helperMarkOf(agent: Pick<PluginAgentSnapshot, "metadata">): HelperMark | null {
  const value = agent.metadata[HELPERS_KEY];
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const state = record.state;
  if (typeof record.turn !== "string" || typeof record.at !== "string") return null;
  if (typeof state !== "string" || !(HELPER_STATES as readonly string[]).includes(state)) return null;
  return {
    turn: record.turn,
    at: record.at,
    state: state as HelperState,
    ...(typeof record.by === "string" ? { by: record.by } : {}),
    ...(typeof record.error === "string" ? { error: record.error } : {}),
  };
}

// W1: the session ended its turn while its background helpers still run, and its last answer
// needs nothing from the user (the model said exactly WAIT for this turn). It then stays in Working,
// marked "helpers running", for at most HELPERS_WAIT_MS after the turn end. A permission request or
// a question always wins; a new turn removes the mark (server hook, and the app's watcher).
//
// Fast path: while this app's check of the turn runs, a hold (client/helper-holds.ts) keeps the
// session in Working at once, for at most HELPERS_HOLD_MS. A stored verdict for the held turn
// (anything but "pending") decides instead, so ASK, DONE and a failure move it to Waiting at once.
export function helpersRunning(
  agent: Pick<PluginAgentSnapshot, "status" | "requiresAttention" | "attentionReason" | "metadata"> & {
    ref?: { key: string };
  },
  now: number = Date.now(),
  holds: Pick<HelperHolds, "get"> = helperHolds,
): boolean {
  if (agent.status !== "idle" || needsUser(agent)) return false;
  const mark = helperMarkOf(agent);
  const hold = agent.ref ? holds.get(agent.ref.key, now) : null;
  if (hold && !(mark && mark.turn === hold.turn && mark.state !== "pending")) return true;
  if (!mark || mark.state !== "wait") return false;
  const at = Date.parse(mark.at);
  if (!Number.isFinite(at)) return false;
  // A turn end far in the future (a wrong clock) does not count either.
  return now - at < HELPERS_WAIT_MS && at - now < 5 * 60 * 1000;
}

export type ListSection = "waiting" | "working" | "parked";

// Which section a session belongs in. A parked session is "parked" (or "working", when it was
// put there by hand) unless it asks for a permission or a question: that always needs the user,
// so it goes back to "waiting" at once. W1: a session whose helpers still run (and that needs
// nothing from the user) is "working" too.
export function sectionOf(agent: Snapshot, now: number = Date.now()): ListSection | null {
  if (isParked(agent) && !needsUser(agent))
    return parkWhere(agent) === "working" ? "working" : "parked";
  if (helpersRunning(agent, now)) return "working";
  if (isWaiting(agent as PluginAgentSnapshot)) return "waiting";
  if (isWorking(agent as PluginAgentSnapshot)) return "working";
  return null;
}

// Only a waiting session that is not asking for a permission or a question can be parked.
export function canPark(agent: Snapshot): boolean {
  return !isParked(agent) && !needsUser(agent) && sectionOf(agent) === "waiting";
}

export function reasonOf(agent: PluginAgentSnapshot): Reason {
  if (agent.requiresAttention && agent.attentionReason === "permission") return "permission";
  if (hasOpenQuestion(agent)) return "question";
  if (agent.status === "error" || (agent.requiresAttention && agent.attentionReason === "error"))
    return "error";
  return "done";
}

export function gradeOf(agent: Pick<PluginAgentSnapshot, "metadata">): Grade | null {
  const value = agent.metadata[GRADE_KEY];
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const parsed = gradeSchema.safeParse((value as Record<string, unknown>).grade);
  return parsed.success ? parsed.data : null;
}

// Client-side fallback for agents without a server-written waiting time: the first moment
// this app saw the agent waiting. Forgotten as soon as the agent is seen working again.
const firstSeenWaiting = new Map<string, number>();

export function noteWaiting(agent: PluginAgentSnapshot): void {
  if (firstSeenWaiting.has(agent.ref.key)) return;
  const last = Date.parse(agent.lastActivityAt);
  firstSeenWaiting.set(agent.ref.key, Number.isFinite(last) ? last : Date.now());
}

export function noteWorking(agent: PluginAgentSnapshot): void {
  firstSeenWaiting.delete(agent.ref.key);
}

export function waitingSince(agent: PluginAgentSnapshot): number {
  const value = agent.metadata[WAITING_KEY];
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const since = Date.parse(String((value as Record<string, unknown>).since ?? ""));
    if (Number.isFinite(since)) return since;
  }
  return firstSeenWaiting.get(agent.ref.key) ?? Date.now();
}

const GRADE_RANK: Record<Grade, number> = { A: 0, B: 1, C: 2 };

export function compareWaiting(a: PluginAgentSnapshot, b: PluginAgentSnapshot): number {
  const ga = gradeOf(a);
  const gb = gradeOf(b);
  const ra = ga ? GRADE_RANK[ga] : 3;
  const rb = gb ? GRADE_RANK[gb] : 3;
  if (ra !== rb) return ra - rb;
  // Longest waiting first: the earliest timestamp comes first.
  const diff = waitingSince(a) - waitingSince(b);
  if (diff !== 0) return diff;
  return a.ref.key < b.ref.key ? -1 : a.ref.key > b.ref.key ? 1 : 0;
}

function byKey(a: PluginAgentSnapshot, b: PluginAgentSnapshot): number {
  return a.ref.key < b.ref.key ? -1 : a.ref.key > b.ref.key ? 1 : 0;
}

// Longest waiting first, grades ignored.
export function compareLongestWaiting(a: PluginAgentSnapshot, b: PluginAgentSnapshot): number {
  return waitingSince(a) - waitingSince(b) || byKey(a, b);
}

// The session that started waiting last comes first, grades ignored.
export function compareNewestWaiting(a: PluginAgentSnapshot, b: PluginAgentSnapshot): number {
  return waitingSince(b) - waitingSince(a) || byKey(a, b);
}

// F1: the order of the Waiting section.
export function waitingComparator(order: WaitingOrder): (a: PluginAgentSnapshot, b: PluginAgentSnapshot) => number {
  if (order === "longest") return compareLongestWaiting;
  if (order === "newest") return compareNewestWaiting;
  return compareWaiting;
}

export function compareWorking(a: PluginAgentSnapshot, b: PluginAgentSnapshot): number {
  const diff = Date.parse(a.createdAt) - Date.parse(b.createdAt);
  if (diff !== 0 && Number.isFinite(diff)) return diff;
  return a.ref.key < b.ref.key ? -1 : a.ref.key > b.ref.key ? 1 : 0;
}
