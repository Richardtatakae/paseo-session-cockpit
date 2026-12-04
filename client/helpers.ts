// W1: a session that ended its turn while its background helpers (subagents) still run stays in
// Working, marked "helpers running", unless its last answer needs something from the user.
//
// Paseo knows which helpers run but does not hand that to add-ons, and the session's history shows
// only a helper's start, never its end. So this works from the history in two steps:
//
// 1. Gate, no model call. The last turn of the history decides whether helpers MAY still run:
//    - a turn that started with a real message from the user is open when it launched at least one
//      Agent/Task helper;
//    - a wake-up turn (a turn with no message from the user before it: a helper reported back) is
//      open when, counted back to the user's message that set the helpers off, more helpers were
//      launched than wake-up turns came back.
//    Without such a signal nothing happens: no model call, no write, the session behaves as before.
// 2. Verdict. One Claude Haiku call per turn end (server RPC, own limit of 20 an hour) on the last
//    HELPERS_TEXT_MAX characters of the turn's answer: ASK, WAIT or DONE. An answer that is empty or
//    ends with "?" is ASK without a call. Only an exact WAIT keeps Working; ASK, DONE, anything
//    unclear, a failure or a reached limit are "Waiting for you".
// 3. Hold (client/helper-holds.ts). Between the gate and the verdict, the session already shows in
//    Working: the app holds it there as soon as the gate is open and the answer asks no question,
//    for at most HELPERS_HOLD_MS. The stored verdict for the turn then decides.
//
// The verdict is stored per turn under HELPERS_KEY. Between apps (desktop, phone, Mac window) the
// claim works like the short names: a "pending" mark with a random id, a short wait, and only the
// app whose id is still there calls the model. Right before the final write the session is read
// again: if a new turn started meanwhile (the server's turn-start hook removes the mark), nothing is
// written. "Wait" ends with the next turn (status running: the watcher removes the mark, the server
// hook too), with a question or permission request (model.ts: needsUser always wins), or
// HELPERS_WAIT_MS after the turn end. Server and Mac sessions alike: the history is read through the
// session's own handle. If it cannot be read, nothing is written and the session waits as before.
//
// Session text is never logged; log lines carry the session id and the outcome only.
// Pure apart from the functions passed in, so node can test it.
import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import { HELPERS_TEXT_MAX, HELPERS_WAIT_MS, capTextEnd, type HelperState, type HelperVerdict } from "../shared/contracts";
import type { HelperHolds } from "./helper-holds";
import { helperMarkOf, needsUser, type HelperMark } from "./model";

// History entries read from the end (whole turns).
export const HELPERS_TAIL_LIMIT = 120;
// A wake-up turn looks back this far for the launches that set it off.
export const HELPERS_LOOKBACK_MS = 6 * 60 * 60 * 1000;
// How long an app waits after writing its claim before it checks it still holds it. With the hold
// (client/helper-holds.ts) this no longer delays the move to Working, only an ASK or DONE.
export const HELPERS_CLAIM_WAIT_MS = 1000;
// A moment after the turn end before the history is read, so the last answer is in it.
export const HELPERS_SETTLE_MS = 250;
// When the open turn shows no answer yet, the history is read once more after this pause.
export const HELPERS_RESETTLE_MS = 700;
// Tool names of Claude's helpers (Agent; Task in older Claude Code versions).
const HELPER_TOOLS = new Set(["Agent", "Task"]);

export interface HistoryEntry {
  item: { type: string; text?: unknown; name?: unknown; callId?: unknown; status?: unknown; detail?: unknown };
  turnId?: string;
  timestamp?: string;
}

type Kind = "user" | "wake";

interface Segment {
  kind: Kind;
  id: string | undefined;
  start: string;
  end: string;
  launches: number;
  answer: string[];
}

function textOf(entry: HistoryEntry): string {
  return typeof entry.item?.text === "string" ? entry.item.text : "";
}

// A message the user wrote (not a helper's report that some Claude versions put in as a message).
export function isRealUserMessage(entry: HistoryEntry): boolean {
  if (entry.item?.type !== "user_message") return false;
  const text = textOf(entry).trim();
  return text !== "" && !text.startsWith("<task-notification");
}

// The start of a helper: an Agent/Task tool call, or Paseo's helper card. Calls that failed or were
// cancelled started nothing.
export function launchId(entry: HistoryEntry): string | null {
  const item = entry.item;
  if (item?.type !== "tool_call") return null;
  if (item.status === "failed" || item.status === "canceled") return null;
  const detail = item.detail && typeof item.detail === "object" ? (item.detail as { type?: unknown }) : null;
  const named = typeof item.name === "string" && HELPER_TOOLS.has(item.name);
  if (!named && detail?.type !== "sub_agent") return null;
  return typeof item.callId === "string" && item.callId ? item.callId : "entry@" + (entry.timestamp ?? "");
}

// The history cut into turns: a real message from the user starts a "user" turn; a new turn id
// without one before it starts a "wake" turn.
function segments(entries: readonly HistoryEntry[]): Segment[] {
  const list: Segment[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const at = entry.timestamp ?? "";
    const type = entry.item?.type;
    let current = list[list.length - 1];
    if (type === "user_message") {
      const kind: Kind = isRealUserMessage(entry) ? "user" : "wake";
      current = { kind, id: entry.turnId, start: at, end: at, launches: 0, answer: [] };
      list.push(current);
      continue;
    }
    if (!current) {
      current = { kind: "wake", id: entry.turnId, start: at, end: at, launches: 0, answer: [] };
      list.push(current);
    } else if (entry.turnId && current.id === undefined) {
      current.id = entry.turnId;
    } else if (entry.turnId && current.id && entry.turnId !== current.id) {
      current = { kind: "wake", id: entry.turnId, start: at, end: at, launches: 0, answer: [] };
      list.push(current);
    }
    if (at) current.end = at;
    const launch = launchId(entry);
    if (launch && !seen.has(launch)) {
      seen.add(launch);
      current.launches += 1;
    }
    if (type === "assistant_message") {
      const text = textOf(entry).trim();
      if (text) current.answer.push(text);
    }
  }
  return list;
}

export interface HelperGate {
  open: boolean;
  // The last turn: its id (or "at:" + its start when the history has no turn ids) and its end.
  turn: string;
  at: string;
  wake: boolean;
  launched: number;
  reported: number;
  // The end of the last turn's answer, at most HELPERS_TEXT_MAX.
  answer: string;
}

// Step 1. Null for an empty history.
export function helperGate(entries: readonly HistoryEntry[]): HelperGate | null {
  const list = segments(Array.isArray(entries) ? entries : []);
  const last = list[list.length - 1];
  if (!last) return null;
  const turn = last.id ?? "at:" + last.start;
  const answer = capTextEnd(last.answer.join("\n"), HELPERS_TEXT_MAX);
  const base = { turn, at: last.end || last.start, wake: last.kind === "wake", answer };
  if (last.kind === "user") return { ...base, open: last.launches > 0, launched: last.launches, reported: 0 };
  const end = Date.parse(last.end);
  let launched = 0;
  let reported = 0;
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const segment = list[i];
    const start = Date.parse(segment.end || segment.start);
    if (Number.isFinite(end) && Number.isFinite(start) && end - start > HELPERS_LOOKBACK_MS) break;
    launched += segment.launches;
    if (segment.kind === "wake") reported += 1;
    // The user's message that set the helpers off ends the count. A message of theirs without a launch
    // after it (a question in between) does not: the helpers launched before it still run.
    if (segment.kind === "user" && launched > 0) break;
  }
  return { ...base, open: launched > reported, launched, reported };
}

// Without a model call: nothing to read, or the answer ends with a question.
export function quickVerdict(answer: string): HelperVerdict | null {
  const text = answer.trim();
  if (!text) return "ask";
  if (/[?？]\s*["'”’)\]*_`]*$/u.test(text)) return "ask";
  return null;
}

export function stateOf(verdict: HelperVerdict): HelperState {
  return verdict === "wait" ? "wait" : verdict === "done" ? "done" : "ask";
}

type Candidate = Pick<
  PluginAgentSnapshot,
  "ref" | "id" | "background" | "status" | "requiresAttention" | "attentionReason" | "metadata" | "lastActivityAt"
>;

export interface HelperWatchDeps {
  readTimeline(agent: Candidate, options: { direction: "tail"; limit: number }): Promise<{ entries: readonly HistoryEntry[]; error?: string | null }>;
  // The session as its host sees it now, or null.
  reread(agent: Candidate): Promise<Pick<PluginAgentSnapshot, "status" | "metadata"> | null>;
  setMark(agent: Candidate, mark: HelperMark | null): Promise<void>;
  judge(input: { answer: string; launched: number; reported: number }): Promise<{ ok: boolean; verdict?: HelperVerdict; error?: string }>;
  sleep(ms: number): Promise<void>;
  now(): number;
  // The app's holds (client/helper-holds.ts): Working at once while the check runs. Optional.
  holds?: Pick<HelperHolds, "set" | "drop">;
  nonce(): string;
  log?(message: string): void;
}

export type HelperOutcome =
  | { kind: "unreadable" }
  | { kind: "closed" }
  | { kind: "known" }
  | { kind: "lost" }
  | { kind: "marked"; state: HelperState };

function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 200);
}

export function createHelperWatch(deps: HelperWatchDeps) {
  const running = new Set<string>();
  // Sessions this app has looked at since it last saw them run. Forgotten when they run again.
  const checked = new Set<string>();
  // Sessions this app already removed a mark from while they ran.
  const cleared = new Set<string>();

  function recent(agent: Candidate): boolean {
    const activity = Date.parse(agent.lastActivityAt ?? "");
    return Number.isFinite(activity) && deps.now() - activity < HELPERS_WAIT_MS;
  }

  async function readHistory(agent: Candidate): Promise<readonly HistoryEntry[] | null> {
    let page: { entries: readonly HistoryEntry[]; error?: string | null } | null = null;
    try {
      page = await deps.readTimeline(agent, { direction: "tail", limit: HELPERS_TAIL_LIMIT });
    } catch {
      page = null;
    }
    if (!page || page.error || !Array.isArray(page.entries)) return null;
    return page.entries;
  }

  async function check(agent: Candidate): Promise<HelperOutcome> {
    const key = agent.ref.key;
    await deps.sleep(HELPERS_SETTLE_MS);
    let entries = await readHistory(agent);
    let gate = entries ? helperGate(entries) : null;
    // The turn's answer may not be in the history yet: one more read before it counts as empty.
    if (gate && gate.open && !gate.answer.trim()) {
      await deps.sleep(HELPERS_RESETTLE_MS);
      entries = await readHistory(agent);
      gate = entries ? helperGate(entries) : null;
    }
    if (!entries) {
      deps.log?.("helpers " + agent.id + ": history not readable, no check");
      return { kind: "unreadable" };
    }
    const mark = helperMarkOf(agent);
    if (!gate) return { kind: "closed" };
    const at = Date.parse(gate.at);
    const fresh = Number.isFinite(at) && deps.now() - at < HELPERS_WAIT_MS;
    if (mark && mark.turn === gate.turn) {
      // Another app is still asking the model for this turn: hold it in Working meanwhile.
      if (mark.state === "pending" && gate.open && fresh) deps.holds?.set(key, gate.turn, deps.now());
      return { kind: "known" };
    }
    if (!gate.open || !fresh) {
      // A mark left from an earlier turn (the new turn was not seen running) goes.
      if (mark) await deps.setMark(agent, null);
      return { kind: "closed" };
    }
    const base = { turn: gate.turn, at: new Date(at).toISOString() };
    const quick = quickVerdict(gate.answer);
    if (quick) {
      // The same result in every app: written without a claim, no model call.
      const state = stateOf(quick);
      await deps.setMark(agent, { ...base, state });
      return { kind: "marked", state };
    }

    // Helpers may still run and the answer asks no question: Working at once, until the verdict.
    deps.holds?.set(key, gate.turn, deps.now());

    const by = deps.nonce();
    await deps.setMark(agent, { ...base, state: "pending", by });
    await deps.sleep(HELPERS_CLAIM_WAIT_MS);
    const claimed = await deps.reread(agent);
    const claim = claimed ? helperMarkOf(claimed) : null;
    if (!claimed || claim?.by !== by || claim.turn !== gate.turn) {
      // Another app asks the model for this turn: the hold stays until its verdict arrives (or runs
      // out). A new turn or a vanished claim: no hold.
      const other = claimed && claimed.status === "idle" && claim?.turn === gate.turn && claim.state === "pending";
      if (!other) deps.holds?.drop(key);
      return { kind: "lost" };
    }

    const result = await deps
      .judge({ answer: gate.answer, launched: gate.launched, reported: gate.reported })
      .catch((error: unknown) => ({ ok: false, error: errorText(error) }) as { ok: boolean; verdict?: HelperVerdict; error?: string });
    const state: HelperState = result.ok && result.verdict ? stateOf(result.verdict) : "failed";
    // Anything but WAIT: Waiting at once, before the write lands.
    if (state !== "wait") deps.holds?.drop(key);

    // A new turn may have started meanwhile; its hook removed the claim. Then nothing is written.
    const before = await deps.reread(agent);
    const still = before ? helperMarkOf(before) : null;
    if (!before || before.status !== "idle" || still?.by !== by || still.turn !== gate.turn) {
      deps.holds?.drop(key);
      return { kind: "lost" };
    }
    const error = state === "failed" ? (result.error ?? "no verdict").slice(0, 200) : undefined;
    await deps.setMark(agent, { ...base, state, by, ...(error ? { error } : {}) });
    // WAIT is stored; the hold bridges the moment until the stored mark reaches the list.
    if (state === "wait") deps.holds?.set(key, gate.turn, deps.now());
    return { kind: "marked", state };
  }

  return {
    // Call with every Cockpit session on each change; cheap, no reads. "check" means: run
    // `consider` a moment later. A running session loses its mark here ("clear").
    observe(agent: Candidate): "check" | "clear" | null {
      const key = agent.ref.key;
      if (agent.background) return null;
      if (agent.status === "running" || agent.status === "initializing") {
        checked.delete(key);
        // Called while the list is drawn: no announcement (a running session shows no hold anyway).
        deps.holds?.drop(key, true);
        if (helperMarkOf(agent) && !cleared.has(key)) {
          cleared.add(key);
          return "clear";
        }
        return null;
      }
      if (!helperMarkOf(agent)) cleared.delete(key);
      if (agent.status !== "idle" || needsUser(agent)) return null;
      if (running.has(key) || checked.has(key) || !recent(agent)) return null;
      return "check";
    },
    // Looks at the last turn of an idle session once; never throws.
    async consider(agent: Candidate): Promise<HelperOutcome | null> {
      const key = agent.ref.key;
      if (running.has(key) || checked.has(key)) return null;
      if (agent.background || agent.status !== "idle" || needsUser(agent) || !recent(agent)) return null;
      running.add(key);
      checked.add(key);
      try {
        const outcome = await check(agent);
        if (outcome.kind === "marked") deps.log?.("helpers " + agent.id + ": " + outcome.state);
        return outcome;
      } catch (error) {
        // Safe default: no hold, the session waits.
        deps.holds?.drop(key);
        deps.log?.("helpers " + agent.id + " stopped: " + errorText(error));
        return { kind: "lost" };
      } finally {
        running.delete(key);
      }
    },
    // Removes the mark of a session seen running. Never throws.
    async clear(agent: Candidate): Promise<void> {
      try {
        await deps.setMark(agent, null);
      } catch (error) {
        cleared.delete(agent.ref.key);
        deps.log?.("helpers " + agent.id + ": mark not removed: " + errorText(error));
      }
    },
  };
}
