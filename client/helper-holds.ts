// W1, fast path: "helpers running" shown by this app at once, before the stored verdict arrives.
//
// The stored verdict (client/helpers.ts) needs a history read, a claim between apps, a model call
// and a metadata round trip: several seconds in which the session would sit in "Waiting". A hold
// covers that gap. It is set the moment the history gate shows more helpers launched than reported
// and the answer does not end with a question, and it keeps the session in Working:
//
// - until a stored verdict for the same turn says otherwise (ASK, DONE, failed: Waiting at once;
//   WAIT: the stored mark keeps it in Working from then on),
// - until the session runs again (the watcher drops the hold),
// - and never longer than HELPERS_HOLD_MS after it was set: no verdict by then means Waiting.
//
// Questions and permission requests win over a hold as over the stored mark (model.ts). Holds live
// in this app's memory only; nothing is written. The store tells its listeners about every change
// and once more when a hold runs out, so the list can draw itself again.

// How long a hold lasts without a stored verdict for its turn.
export const HELPERS_HOLD_MS = 15_000;

export interface HelperHold {
  turn: string;
  until: number;
}

type Timer = ReturnType<typeof setTimeout>;

export interface HelperHolds {
  // Holds `key` (a session) in Working for its turn `turn` until `now + HELPERS_HOLD_MS`.
  set(key: string, turn: string, now: number): void;
  // `quiet`: no change is announced (for a session that runs again, where a hold shows nothing).
  drop(key: string, quiet?: boolean): void;
  // The hold of `key`, or null when there is none or it ran out at `now`.
  get(key: string, now: number): HelperHold | null;
  subscribe(listener: () => void): () => void;
  version(): number;
  // Tests only: forget every hold.
  clearAll(): void;
}

export function createHelperHolds(
  timers: { set(run: () => void, ms: number): Timer; clear(timer: Timer): void } = {
    set: (run, ms) => {
      const timer = setTimeout(run, ms);
      // Never keeps a process (a test run) alive.
      (timer as { unref?: () => void }).unref?.();
      return timer;
    },
    clear: (timer) => clearTimeout(timer),
  },
): HelperHolds {
  const holds = new Map<string, HelperHold & { timer: Timer | null }>();
  const listeners = new Set<() => void>();
  let version = 0;

  function changed() {
    version += 1;
    for (const listener of [...listeners]) listener();
  }

  function remove(key: string): boolean {
    const hold = holds.get(key);
    if (!hold) return false;
    if (hold.timer !== null) timers.clear(hold.timer);
    holds.delete(key);
    return true;
  }

  return {
    set(key, turn, now) {
      remove(key);
      const until = now + HELPERS_HOLD_MS;
      const entry: HelperHold & { timer: Timer | null } = { turn, until, timer: null };
      // One more change when it runs out, so the session falls to Waiting on screen.
      entry.timer = timers.set(() => {
        if (holds.get(key) !== entry) return;
        holds.delete(key);
        changed();
      }, HELPERS_HOLD_MS + 50);
      holds.set(key, entry);
      changed();
    },
    drop(key, quiet = false) {
      if (remove(key) && !quiet) changed();
    },
    get(key, now) {
      const hold = holds.get(key);
      if (!hold || now >= hold.until) return null;
      return { turn: hold.turn, until: hold.until };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    version: () => version,
    clearAll() {
      const any = holds.size > 0;
      for (const key of [...holds.keys()]) remove(key);
      if (any) changed();
    },
  };
}

// The one store of the app, read by model.ts (sectionOf) and filled by the watcher.
export const helperHolds = createHelperHolds();
