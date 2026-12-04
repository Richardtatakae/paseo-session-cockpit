// H3: the settings page as a short list of foldable groups, grouped by what the settings are about,
// most important first. Every group starts folded, the first one too; which ones are open is kept
// on this device only (web storage where the app has it, else for as long as the app runs). Folding
// only hides a group: the settings inside keep their values.
import { useSyncExternalStore } from "react";

export const SETTINGS_GROUPS = [
  { id: "layout", title: "List layout", summary: "Layout, order, sections, which computers" },
  { id: "keys", title: "Keyboard keys", summary: "Grade keys, new session, park" },
  { id: "sessions", title: "New sessions", summary: "Computer, favourite folders, short names" },
  { id: "categories", title: "Categories", summary: "Your categories and project folders" },
  { id: "warning", title: "Waiting warning", summary: "When the Waiting band turns red" },
  { id: "rows", title: "What the list shows", summary: "Folder, computer, agent, waiting time, reason" },
  { id: "look", title: "Look", summary: "Band shape, status bars, text size, spacing" },
  { id: "colours", title: "Colours", summary: "Band colours, grade colours" },
  { id: "reset", title: "Reset", summary: "Behaviour or look back to default" },
] as const;

export type SettingsGroupId = (typeof SETTINGS_GROUPS)[number]["id"];
export type OpenGroups = Readonly<Record<SettingsGroupId, boolean>>;

const OPEN_KEY = "session-cockpit.settings-open";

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

function allFolded(): Record<SettingsGroupId, boolean> {
  return Object.fromEntries(SETTINGS_GROUPS.map((group) => [group.id, false])) as Record<SettingsGroupId, boolean>;
}

export function createSettingsOpenStore(storage: Storage | null = webStorage()) {
  let open: OpenGroups = allFolded();
  try {
    const parsed = JSON.parse(storage?.getItem(OPEN_KEY) ?? "null") as Record<string, unknown> | null;
    if (parsed && typeof parsed === "object") {
      const next = allFolded();
      for (const group of SETTINGS_GROUPS) next[group.id] = parsed[group.id] === true;
      open = next;
    }
  } catch {
    // Start folded.
  }
  const listeners = new Set<() => void>();
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot(): OpenGroups {
      return open;
    },
    toggle(id: SettingsGroupId) {
      open = { ...open, [id]: !open[id] };
      try {
        storage?.setItem(OPEN_KEY, JSON.stringify(open));
      } catch {
        // The memory copy still works.
      }
      for (const listener of listeners) listener();
    },
  };
}

export const settingsOpenStore = createSettingsOpenStore();

export function useOpenGroups(): OpenGroups {
  return useSyncExternalStore(settingsOpenStore.subscribe, settingsOpenStore.snapshot, settingsOpenStore.snapshot);
}
