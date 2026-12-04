// F2: which sections are folded, kept on this device only (web storage where the app has it,
// else for as long as the app runs).
import { useSyncExternalStore } from "react";
import type { Section } from "./band";
import type { GradeGroup } from "./grade-groups";

const FOLD_KEY = "session-cockpit.folded";

export type Folded = Readonly<Record<Section, boolean>>;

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

export function createFoldStore(storage: Storage | null = webStorage()) {
  let folded: Folded = { waiting: false, working: false, parked: false };
  try {
    const parsed = JSON.parse(storage?.getItem(FOLD_KEY) ?? "null") as Record<string, unknown> | null;
    if (parsed && typeof parsed === "object")
      folded = { waiting: parsed.waiting === true, working: parsed.working === true, parked: parsed.parked === true };
  } catch {
    // Start unfolded.
  }
  const listeners = new Set<() => void>();
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot(): Folded {
      return folded;
    },
    toggle(section: Section) {
      folded = { ...folded, [section]: !folded[section] };
      try {
        storage?.setItem(FOLD_KEY, JSON.stringify(folded));
      } catch {
        // The memory copy still works.
      }
      for (const listener of listeners) listener();
    },
  };
}

export const foldStore = createFoldStore();

export function useFolded(): Folded {
  return useSyncExternalStore(foldStore.subscribe, foldStore.snapshot, foldStore.snapshot);
}

// G2: which grade headings are folded in the "By grade" layout, kept the same way. Separate from
// the sections above, so folding a grade never folds a section of the other layout.
const GRADE_FOLD_KEY = "session-cockpit.folded-grades";

export type GradeFolded = Readonly<Record<GradeGroup, boolean>>;

export function createGradeFoldStore(storage: Storage | null = webStorage()) {
  let folded: GradeFolded = { A: false, B: false, C: false, none: false };
  try {
    const parsed = JSON.parse(storage?.getItem(GRADE_FOLD_KEY) ?? "null") as Record<string, unknown> | null;
    if (parsed && typeof parsed === "object")
      folded = { A: parsed.A === true, B: parsed.B === true, C: parsed.C === true, none: parsed.none === true };
  } catch {
    // Start unfolded.
  }
  const listeners = new Set<() => void>();
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot(): GradeFolded {
      return folded;
    },
    toggle(grade: GradeGroup) {
      folded = { ...folded, [grade]: !folded[grade] };
      try {
        storage?.setItem(GRADE_FOLD_KEY, JSON.stringify(folded));
      } catch {
        // The memory copy still works.
      }
      for (const listener of listeners) listener();
    },
  };
}

export const gradeFoldStore = createGradeFoldStore();

export function useGradeFolded(): GradeFolded {
  return useSyncExternalStore(gradeFoldStore.subscribe, gradeFoldStore.snapshot, gradeFoldStore.snapshot);
}

// H2b: whether the overview of the other grades under "One grade at a time" is open. It starts
// folded; The user's choice is kept the same way as the folds above.
const OVERVIEW_OPEN_KEY = "session-cockpit.overview-open";

export function createOverviewFoldStore(storage: Storage | null = webStorage()) {
  let open = false;
  try {
    open = JSON.parse(storage?.getItem(OVERVIEW_OPEN_KEY) ?? "false") === true;
  } catch {
    // Start folded.
  }
  const listeners = new Set<() => void>();
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot(): boolean {
      return open;
    },
    toggle() {
      open = !open;
      try {
        storage?.setItem(OVERVIEW_OPEN_KEY, JSON.stringify(open));
      } catch {
        // The memory copy still works.
      }
      for (const listener of listeners) listener();
    },
  };
}

export const overviewFoldStore = createOverviewFoldStore();

export function useOverviewOpen(): boolean {
  return useSyncExternalStore(overviewFoldStore.subscribe, overviewFoldStore.snapshot, overviewFoldStore.snapshot);
}
