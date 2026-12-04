// N7/N8: the note's state, "open" or "closed", shared by every chat and kept across app restarts in
// this app's local storage (one value per device). Open is the default.
import type { NoteMode } from "./notes-model";

export const MODE_STORAGE_KEY = "session-cockpit.notes.open";

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): StorageLike | null {
  try {
    const storage = (globalThis as { localStorage?: StorageLike }).localStorage;
    return storage ?? null;
  } catch {
    return null;
  }
}

export function createModeStore(storage: StorageLike | null = defaultStorage()) {
  let mode: NoteMode = "open";
  try {
    const saved = storage?.getItem(MODE_STORAGE_KEY);
    if (saved === "open" || saved === "closed") mode = saved;
  } catch {
    // unreadable storage: start open
  }
  const listeners = new Set<() => void>();
  return {
    get: (): NoteMode => mode,
    set(next: NoteMode): void {
      if (next === mode) return;
      mode = next;
      try {
        storage?.setItem(MODE_STORAGE_KEY, next);
      } catch {
        // kept for this run only
      }
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export type ModeStore = ReturnType<typeof createModeStore>;

// The app's one store.
export const noteMode = createModeStore();
