// K3: the chosen category chip, kept on this device only, like the focus switch (web storage where
// the app has it, else for as long as the app runs). Null means "All", the default.
import { useSyncExternalStore } from "react";
import { isCategoryId } from "../shared/categories";

const CHIP_KEY = "session-cockpit.category-chip";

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

export function createCategoryChipStore(storage: Storage | null = webStorage()) {
  let chip: string | null = null;
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(CHIP_KEY) ?? "null");
    if (isCategoryId(parsed)) chip = parsed;
  } catch {
    // Start with All.
  }
  const listeners = new Set<() => void>();
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot(): string | null {
      return chip;
    },
    set(next: string | null) {
      if (next !== null && !isCategoryId(next)) return;
      if (next === chip) return;
      chip = next;
      try {
        storage?.setItem(CHIP_KEY, JSON.stringify(chip));
      } catch {
        // The memory copy still works.
      }
      for (const listener of listeners) listener();
    },
  };
}

export const categoryChipStore = createCategoryChipStore();

export function useCategoryChip(): string | null {
  return useSyncExternalStore(categoryChipStore.subscribe, categoryChipStore.snapshot, categoryChipStore.snapshot);
}
