// K2: automatic category for new sessions. Folder rules need nothing stored (see
// shared/categories.ts). Only when no rule fits a new session does the app ask the server once
// which category fits its name (Claude Haiku, same safe call and shared hourly limit as short
// names) and store the answer on the session, so every device shows the same.
//
// Once per session, never for sessions created before CATEGORIES_AUTO_SINCE, never when the user
// has picked by hand. The stored value is the guard: a "pending" step is written first with a
// random id; only the app whose id is still there after a short wait goes on (desktop, phone and
// Mac may all be open). One retry after 10 minutes for a failed or stuck step, then never.
//
// Pure apart from the functions passed in, so node can test it.
import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import {
  CATEGORIES_MAX,
  categoryIdForName,
  categoryOf,
  generalOf,
  storedCategory,
  storedValue,
  type Category,
  type FolderOverrides,
  type StoredCategory,
} from "../shared/categories";
import { cleanTitle } from "../shared/contracts";
import { inCockpit } from "./model";
import { markerOf } from "./short-names";

export const CATEGORY_RETRY_AFTER_MS = 10 * 60 * 1000;
export const CATEGORY_MAX_ATTEMPTS = 2;
export const CATEGORY_CLAIM_WAIT_MS = 1500;

type Candidate = Pick<
  PluginAgentSnapshot,
  "ref" | "hostId" | "id" | "background" | "cwd" | "status" | "createdAt" | "title" | "metadata"
>;

// The name sent to the model: the session's name before a short automatic name replaced it (more
// to go on), else its current name.
export function nameForCategory(agent: Pick<PluginAgentSnapshot, "title" | "metadata">): string | null {
  const before = markerOf(agent)?.from;
  return cleanTitle(before || agent.title || "");
}

export type CategoryAutoStep = "start" | "retry" | null;

// K5: what the model may choose from: the categories in play (the list and the folder categories
// that have sessions), at most CATEGORIES_MAX, General always among them.
export function modelChoices(inPlay: readonly Category[]): Category[] {
  const general = generalOf(inPlay);
  return [...inPlay.filter((item) => item.id !== general.id).slice(0, CATEGORIES_MAX - 1), general];
}

export function categoryAutoStep(
  agent: Candidate,
  options: { since: string; now: number; list: readonly Category[]; folders?: FolderOverrides },
): CategoryAutoStep {
  if (!inCockpit(agent as PluginAgentSnapshot)) return null;
  const since = Date.parse(options.since);
  const created = Date.parse(agent.createdAt);
  if (!Number.isFinite(since) || !Number.isFinite(created) || created < since) return null;
  // First answer finished, as for short names: by then the session has its real name.
  if (agent.status !== "idle") return null;
  if (!nameForCategory(agent)) return null;
  const stored = storedCategory(agent.metadata);
  if (stored?.hand) return null;
  // A folder rule or a project-folder category (K5) decides: no model call.
  const source = categoryOf({ cwd: agent.cwd }, options.list, options.folders).source;
  if (source === "rule" || source === "folder") return null;
  if (!stored || stored.step === undefined) return stored?.model ? null : "start";
  if (stored.step !== "failed" && stored.step !== "pending") return null;
  if ((stored.attempts ?? 1) >= CATEGORY_MAX_ATTEMPTS) return null;
  const at = Date.parse(stored.at ?? "");
  if (!Number.isFinite(at) || options.now - at < CATEGORY_RETRY_AFTER_MS) return null;
  return "retry";
}

export interface CategoryAutoDeps {
  write(agent: Candidate, value: Record<string, unknown> | null): Promise<void>;
  // The session's metadata as its host sees it now, or null.
  reread(agent: Candidate): Promise<Record<string, unknown> | null>;
  pick(input: { name: string; categories: string[]; fallback: string }): Promise<{ ok: boolean; name?: string | null; error?: string }>;
  sleep(ms: number): Promise<void>;
  now(): number;
  nonce(): string;
  log?(message: string): void;
}

export type CategoryAutoOutcome =
  | { kind: "done"; id: string }
  | { kind: "failed"; error: string }
  | { kind: "hand" }
  | { kind: "lost" }
  | { kind: "busy" };

function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 200);
}

export function createCategorizer(deps: CategoryAutoDeps) {
  const running = new Set<string>();
  const handled = new Map<string, number>();

  async function attempt(agent: Candidate, list: readonly Category[]): Promise<CategoryAutoOutcome> {
    const name = nameForCategory(agent) ?? "";
    const previous = storedCategory(agent.metadata);
    const attempts = (previous?.attempts ?? 0) + 1;
    const by = deps.nonce();
    const stamp = () => new Date(deps.now()).toISOString();
    // Every write starts from the value as it is now, so a hand pick made meanwhile stays.
    const finish = async (base: StoredCategory | null, patch: StoredCategory) =>
      deps.write(agent, storedValue({ ...(base ?? {}), ...patch, by, at: stamp(), attempts }));

    await finish(previous, { step: "pending", error: undefined });
    await deps.sleep(CATEGORY_CLAIM_WAIT_MS);
    const claimed = storedCategory(await deps.reread(agent));
    if (!claimed || claimed.by !== by) return { kind: "lost" };
    if (claimed.hand) {
      await finish(claimed, { step: "done" });
      return { kind: "hand" };
    }

    type Answer = { ok: boolean; name?: string | null; error?: string };
    const answer: Answer = await deps
      .pick({ name, categories: list.map((item) => item.name), fallback: generalOf(list).name })
      .catch((error: unknown): Answer => ({ ok: false, error: errorText(error) }));
    const latest = storedCategory(await deps.reread(agent).catch(() => null)) ?? claimed;
    if (!answer.ok) {
      const error = answer.error ?? "no answer";
      await finish(latest, { step: "failed", error });
      return { kind: "failed", error };
    }
    const id = categoryIdForName(answer.name ?? null, list);
    await finish(latest, { step: "done", model: id, error: undefined });
    return { kind: "done", id };
  }

  return {
    // Call with the current snapshot and list; it decides itself whether anything is due.
    // `list` is what the model may choose from (see modelChoices).
    async consider(
      agent: Candidate,
      list: readonly Category[],
      since: string,
      folders: FolderOverrides = {},
    ): Promise<CategoryAutoOutcome | null> {
      if (!categoryAutoStep(agent, { since, now: deps.now(), list, folders })) return null;
      const key = agent.ref.key;
      if (running.has(key)) return { kind: "busy" };
      const last = handled.get(key);
      if (last !== undefined && deps.now() - last < CATEGORY_RETRY_AFTER_MS) return null;
      running.add(key);
      try {
        const outcome = await attempt(agent, list);
        if (outcome.kind !== "lost") deps.log?.("category " + agent.id + ": " + outcome.kind);
        return outcome;
      } catch (error) {
        deps.log?.("category " + agent.id + " stopped: " + errorText(error));
        return { kind: "failed", error: errorText(error) };
      } finally {
        running.delete(key);
        handled.set(key, deps.now());
      }
    },
    isRunning(key: string): boolean {
      return running.has(key);
    },
  };
}
