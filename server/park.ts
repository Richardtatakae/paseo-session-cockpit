import { HELPERS_KEY, PARK_KEY, QUESTION_KEY, WAITING_KEY, isUnderRoot } from "../shared/contracts";

// L9, server side: un-park a parked session when its turn ends or it asks for a permission, and
// stamp the waiting time. This server is shared, so it writes only to an agent that is tracked
// (inside the root) or already carries the park key inside the root, in ONE patch per
// hook, and it never throws: a failed write is logged and the hook goes on.

export interface ParkPaseo {
  agents: { ref(id: string): { setMetadata(patch: Record<string, unknown>): Promise<void> } };
}

export interface HookAgent {
  id: string;
  cwd?: string | null;
  background?: boolean;
  metadata?: Readonly<Record<string, unknown>> | null;
}

function hasKey(metadata: Readonly<Record<string, unknown>> | null | undefined, key: string): boolean {
  if (!metadata || typeof metadata !== "object") return false;
  if (!Object.prototype.hasOwnProperty.call(metadata, key)) return false;
  return metadata[key] !== null && metadata[key] !== undefined;
}

export function hasParkKey(metadata: Readonly<Record<string, unknown>> | null | undefined): boolean {
  if (!metadata || typeof metadata !== "object") return false;
  if (!Object.prototype.hasOwnProperty.call(metadata, PARK_KEY)) return false;
  return metadata[PARK_KEY] !== null && metadata[PARK_KEY] !== undefined;
}

// Un-park only what is the user's: a foreground agent inside the root that carries the park key.
export function canUnpark(agent: HookAgent): boolean {
  return !agent.background && isUnderRoot(agent.cwd) && hasParkKey(agent.metadata);
}

// One setMetadata call: the waiting stamp when the agent is tracked (`waiting` not null), plus
// the park key removed when the agent can be un-parked (unless `unpark` is false), plus the
// question mark change (`question`, from createQuestionTracker), plus the removal of the helpers
// mark (`clearHelpers`, W1: a new turn or a closed session ends "helpers running"; only for agents
// inside the root that carry the mark). The helpers mark is never touched at a turn end, so
// the un-park there cannot undo a "wait" the app writes for that turn. Nothing to write means no call.
// Resolves true when something was written, false when there was nothing to do or the write failed.
export async function writeHookMetadata(
  paseo: ParkPaseo,
  agent: HookAgent,
  options: {
    why: string;
    waiting: { since: string; reason: string } | null;
    unpark?: boolean;
    question?: Record<string, unknown>;
    clearHelpers?: boolean;
  },
  log: (message: string) => void,
): Promise<boolean> {
  try {
    const patch: Record<string, unknown> = {};
    if (options.waiting) patch[WAITING_KEY] = options.waiting;
    const unpark = options.unpark !== false && canUnpark(agent);
    if (unpark) patch[PARK_KEY] = null;
    const question = options.question && Object.prototype.hasOwnProperty.call(options.question, QUESTION_KEY);
    if (question) patch[QUESTION_KEY] = options.question![QUESTION_KEY];
    const helpers = options.clearHelpers === true && canMarkQuestion(agent) && hasKey(agent.metadata, HELPERS_KEY);
    if (helpers) patch[HELPERS_KEY] = null;
    if (Object.keys(patch).length === 0) return false;
    await paseo.agents.ref(agent.id).setMetadata(patch);
    if (unpark) log("un-parked agent " + agent.id + " (" + options.why + ")");
    if (question)
      log((patch[QUESTION_KEY] === null ? "question mark cleared" : "question mark set") + " for agent " + agent.id + " (" + options.why + ")");
    if (helpers) log("helpers mark cleared for agent " + agent.id + " (" + options.why + ")");
    return true;
  } catch (error) {
    log("metadata write failed for agent " + agent.id + ": " + (error instanceof Error ? error.message : String(error)));
    return false;
  }
}

// Q1: a session asking the user a question (Claude's AskUserQuestion, a Codex or OpenCode question
// form: a permission request of kind "question"). Paseo 0.18.1 keeps such a session "running" and
// never sets its attention fields for it, so the app cannot see the question. The server part
// marks it under QUESTION_KEY while at least one question is open, and removes the mark when the
// last one is answered (or cancelled), when a new turn starts, or when the session is closed.
// Like un-parking, only for foreground agents inside the root.
export interface QuestionValue {
  ids: string[];
  since: string;
}

export type QuestionChange =
  | { asked: string; at: string }
  | { answered: string }
  | { reset: true };

export function readQuestion(metadata: Readonly<Record<string, unknown>> | null | undefined): QuestionValue | null {
  if (!metadata || typeof metadata !== "object") return null;
  const value = metadata[QUESTION_KEY];
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const ids = Array.isArray(record.ids) ? record.ids.filter((id): id is string => typeof id === "string" && id !== "") : [];
  if (ids.length === 0) return null;
  return { ids, since: typeof record.since === "string" ? record.since : "" };
}

// A permission request that is really a question to the user. Claude (AskUserQuestion), Codex
// (request_user_input and its async form), OpenCode, OMP and Pi send kind "question". Cursor and the
// other ACP agents send every request as "tool" or "mode", so their choices are not told apart.
export function isQuestionRequest(request: { kind?: unknown } | null | undefined): boolean {
  return request?.kind === "question";
}

export function canMarkQuestion(agent: HookAgent): boolean {
  return !agent.background && isUnderRoot(agent.cwd);
}

// Keeps the open question ids per agent in memory (an empty list once all are answered), because
// the metadata in a hook payload can be older than the last write. An agent this daemon has not
// seen yet (for example after a restart) starts from its stored mark.
export function createQuestionTracker() {
  const open = new Map<string, string[]>();
  const since = new Map<string, string>();
  return {
    // The QUESTION_KEY part of the next metadata write: {} for nothing to write.
    patch(agent: HookAgent, change: QuestionChange): Record<string, unknown> {
      if (!canMarkQuestion(agent)) return {};
      if (!open.has(agent.id)) {
        const stored = readQuestion(agent.metadata);
        open.set(agent.id, stored ? stored.ids : []);
        if (stored?.since) since.set(agent.id, stored.since);
      }
      const ids = open.get(agent.id)!;
      if ("asked" in change) {
        const next = [...ids.filter((id) => id !== change.asked), change.asked];
        if (ids.length === 0 || !since.has(agent.id)) since.set(agent.id, change.at);
        open.set(agent.id, next);
        return { [QUESTION_KEY]: { ids: next, since: since.get(agent.id)! } };
      }
      const next = "answered" in change ? ids.filter((id) => id !== change.answered) : [];
      if (next.length === ids.length) {
        // A reset also clears a stored mark this daemon no longer counts (a failed earlier write).
        return "reset" in change && readQuestion(agent.metadata) ? { [QUESTION_KEY]: null } : {};
      }
      open.set(agent.id, next);
      if (next.length > 0) return { [QUESTION_KEY]: { ids: next, since: since.get(agent.id) ?? "" } };
      since.delete(agent.id);
      return { [QUESTION_KEY]: null };
    },
    // Agents with at least one open question.
    openCount(): number {
      let count = 0;
      for (const ids of open.values()) if (ids.length > 0) count += 1;
      return count;
    },
  };
}
