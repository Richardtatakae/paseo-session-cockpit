// B2: pages waiting for the user ("pending pages"), one record per agent and kind. The server only
// records them; the app decides when to open (only while that agent is on screen). Contract:
// `pendingPagesSubscription`, `listPendingPagesRpc`, `donePendingPagesRpc` in shared/contracts.ts.
import crypto from "node:crypto";
import type { PendingKind, PendingPage } from "../shared/contracts";

export type PendingEvent = { type: "added"; record: PendingPage } | { type: "removed"; ids: string[] };
type Push = (event: PendingEvent) => Promise<void>;

export interface PendingInput {
  agentId: string;
  workspaceId: string | null;
  kind: PendingKind;
  url: string;
  title: string;
  extraCount: number;
}

export interface PendingPagesOptions {
  ttlMs: number;
  maxTotal: number;
  log: (message: string) => void;
  now?: () => number;
}

export function createPendingPages(options: PendingPagesOptions) {
  const now = options.now ?? (() => Date.now());
  const records = new Map<string, PendingPage>();
  const subscribers = new Set<Push>();
  const waiters = new Map<string, (opened: boolean) => void>();

  function emit(event: PendingEvent): void {
    for (const push of Array.from(subscribers)) {
      push(event).catch((error: unknown) => {
        options.log("pending push failed: " + (error instanceof Error ? error.message : String(error)));
      });
    }
  }

  function drop(ids: string[], opened: boolean): number {
    const gone = ids.filter((id) => records.delete(id));
    for (const id of ids) {
      const wake = waiters.get(id);
      if (wake) wake(opened && gone.includes(id));
    }
    if (gone.length) emit({ type: "removed", ids: gone });
    return gone.length;
  }

  function prune(): void {
    const limit = now() - options.ttlMs;
    const old = Array.from(records.values())
      .filter((record) => Date.parse(record.createdAt) < limit)
      .map((record) => record.id);
    if (old.length) drop(old, false);
  }

  function publish(input: PendingInput): PendingPage {
    prune();
    const replaced = Array.from(records.values())
      .filter((record) => record.agentId === input.agentId && record.kind === input.kind)
      .map((record) => record.id);
    if (replaced.length) drop(replaced, false);
    const record: PendingPage = {
      id: crypto.randomUUID(),
      agentId: input.agentId,
      workspaceId: input.workspaceId ?? "",
      kind: input.kind,
      url: input.url,
      title: input.title,
      extraCount: Math.max(0, Math.floor(input.extraCount)),
      createdAt: new Date(now()).toISOString(),
    };
    records.set(record.id, record);
    if (records.size > options.maxTotal) {
      const oldest = Array.from(records.keys()).slice(0, records.size - options.maxTotal);
      drop(oldest, false);
    }
    emit({ type: "added", record });
    return record;
  }

  function list(agentId?: string): PendingPage[] {
    prune();
    const all = Array.from(records.values());
    return agentId ? all.filter((record) => record.agentId === agentId) : all;
  }

  function done(ids: readonly string[], opened: boolean): number {
    return drop(Array.from(new Set(ids)), opened);
  }

  // Resolves true when an app reports this record opened within `ms`, false otherwise.
  function waitOpened(id: string, ms: number): Promise<boolean> {
    if (!records.has(id)) return Promise.resolve(false);
    return new Promise((resolve) => {
      const timer = setTimeout(() => finish(false), ms);
      function finish(opened: boolean) {
        clearTimeout(timer);
        if (waiters.get(id) === finish) waiters.delete(id);
        resolve(opened);
      }
      waiters.set(id, finish);
    });
  }

  function subscribe(push: Push, signal: AbortSignal): void {
    if (signal.aborted) return;
    subscribers.add(push);
    signal.addEventListener("abort", () => subscribers.delete(push), { once: true });
  }

  function close(): void {
    for (const wake of Array.from(waiters.values())) wake(false);
    subscribers.clear();
    records.clear();
  }

  return { publish, list, done, waitOpened, subscribe, close, subscriberCount: () => subscribers.size };
}

export type PendingPages = ReturnType<typeof createPendingPages>;
