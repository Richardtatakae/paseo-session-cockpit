// The focus switch (All / Hide C / A only), kept on this device only, like the fold state (web
// storage where the app has it, else for as long as the app runs). Default "All".
import { useSyncExternalStore } from "react";
import { isFocus, type Focus } from "./focus";

const FOCUS_KEY = "session-cockpit.focus";

interface Storage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function webStorage(): Storage | null {
  try {
    const storage = (globalThis as { localStorage?: Storage }).localStorage;
    return storage && typeof storage.getItem === "function" ? storage : null;
  } catch {
    return null;
  }
}

export function createFocusStore(storage: Storage | null = webStorage()) {
  let focus: Focus = "all";
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(FOCUS_KEY) ?? "null");
    if (isFocus(parsed)) focus = parsed;
  } catch {
    // Start with everything shown.
  }
  const listeners = new Set<() => void>();
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot(): Focus {
      return focus;
    },
    set(next: Focus) {
      if (next === focus || !isFocus(next)) return;
      focus = next;
      try {
        storage?.setItem(FOCUS_KEY, JSON.stringify(focus));
      } catch {
        // The memory copy still works.
      }
      for (const listener of listeners) listener();
    },
  };
}

export const focusStore = createFocusStore();

export function useFocus(): Focus {
  return useSyncExternalStore(focusStore.subscribe, focusStore.snapshot, focusStore.snapshot);
}
