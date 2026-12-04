import crypto from "node:crypto";

export interface PaneEvent {
  id: string;
  url: string;
  workspaceId: string;
  agentId: string;
}

type Push = (event: PaneEvent) => Promise<void>;

interface Pending {
  expected: number;
  refused: number;
  finish: (opened: boolean) => void;
}

// Fans a "show this URL" request out to every connected app and waits briefly for one of
// them to confirm it opened the pane.
export function createPane(options: { ackTimeoutMs: number; log: (message: string) => void }) {
  const subscribers = new Set<Push>();
  const pending = new Map<string, Pending>();

  function subscribe(push: Push, signal: AbortSignal): void {
    subscribers.add(push);
    signal.addEventListener("abort", () => subscribers.delete(push), { once: true });
  }

  function show(url: string, workspaceId: string, agentId: string): Promise<boolean> {
    if (!workspaceId || subscribers.size === 0) return Promise.resolve(false);
    const id = crypto.randomUUID();
    const targets = Array.from(subscribers);
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => finish(false), options.ackTimeoutMs);
      function finish(opened: boolean) {
        clearTimeout(timer);
        if (pending.delete(id)) resolve(opened);
      }
      pending.set(id, { expected: targets.length, refused: 0, finish });
      for (const push of targets) {
        push({ id, url, workspaceId, agentId }).catch((error: unknown) => {
          options.log("push failed: " + (error instanceof Error ? error.message : String(error)));
          ack(id, false);
        });
      }
    });
  }

  function ack(id: string, opened: boolean): boolean {
    const entry = pending.get(id);
    if (!entry) return false;
    if (opened) {
      entry.finish(true);
      return true;
    }
    entry.refused += 1;
    if (entry.refused >= entry.expected) entry.finish(false);
    return true;
  }

  function close(): void {
    for (const entry of Array.from(pending.values())) entry.finish(false);
    subscribers.clear();
  }

  return { subscribe, show, ack, close, subscriberCount: () => subscribers.size };
}
