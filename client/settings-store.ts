// The app's copy of the Cockpit settings. The server holds the truth; this keeps the last known
// value in memory and, where the app has web storage, across restarts, so the list never shows
// the defaults first and then jumps. Until anything is known the list waits briefly.
import { useSyncExternalStore } from "react";
import type { Categories } from "../shared/categories";
import type { Goal } from "../shared/goals";
import { normalizeSettings, type Behaviour, type CockpitSettings, type Look } from "../shared/settings";

const CACHE_KEY = "session-cockpit.settings";
// How long the list waits for the server when nothing is cached, before it uses the defaults.
export const FIRST_LOAD_WAIT_MS = 1500;

export type Invoke<I, O> = (input: I) => Promise<O>;
export type GetSettings = Invoke<Record<string, never>, CockpitSettings>;
export type SetSettings = Invoke<
  { look?: unknown; behaviour?: unknown; categories?: unknown; goals?: unknown },
  { ok: boolean; settings: CockpitSettings; error?: string }
>;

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

export function createSettingsCache(storage: Storage | null = webStorage()) {
  let current: CockpitSettings | null = null;
  let fallbackReady = false;
  let saveCount = 0;
  let pending = 0;
  let lastSaved: CockpitSettings | null = null;
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of listeners) listener();
  };

  try {
    const text = storage?.getItem(CACHE_KEY);
    if (text) current = normalizeSettings(JSON.parse(text));
  } catch {
    current = null;
  }

  function set(next: CockpitSettings) {
    const text = JSON.stringify(next);
    // An unchanged answer (the minute poll) changes nothing and redraws nothing.
    if (current && JSON.stringify(current) === text) return;
    current = next;
    try {
      storage?.setItem(CACHE_KEY, text);
    } catch {
      // The memory copy still works.
    }
    emit();
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    // Null while nothing is known and the first-load wait is not over.
    snapshot(): CockpitSettings | null {
      return current ?? (fallbackReady ? defaultsOnce() : null);
    },
    known(): boolean {
      return current !== null;
    },
    giveUpWaiting() {
      if (fallbackReady) return;
      fallbackReady = true;
      emit();
    },
    set,
    async refresh(get: GetSettings): Promise<void> {
      const started = saveCount;
      const fetched = normalizeSettings(await get({}));
      // A save sent meanwhile is newer than this answer.
      if (pending === 0 && saveCount === started) set(fetched);
    },
    // Shows the change at once, then saves. Only the answer to the latest save is applied, so
    // quick changes never flicker back. If that save fails, the last saved state returns.
    async save(
      put: SetSettings,
      patch: { look?: Look; behaviour?: Behaviour; categories?: Categories; goals?: Goal[] },
    ): Promise<{ ok: boolean; error?: string }> {
      const base = current ?? normalizeSettings({});
      if (pending === 0) lastSaved = base;
      const mine = ++saveCount;
      pending++;
      set(normalizeSettings({ ...base, ...patch }));
      try {
        const result = await put(patch);
        if (result.ok) lastSaved = normalizeSettings(result.settings);
        if (mine === saveCount) set(result.ok ? normalizeSettings(result.settings) : lastSaved ?? base);
        return result.ok ? { ok: true } : { ok: false, error: result.error ?? "not saved" };
      } catch (error) {
        if (mine === saveCount) set(lastSaved ?? base);
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      } finally {
        pending--;
      }
    },
    // H4: the whole goal list, after a change made with the helpers in shared/goals.ts.
    saveGoals(put: SetSettings, goals: Goal[]) {
      return this.save(put, { goals });
    },
    saveLook(put: SetSettings, look: Look) {
      return this.save(put, { look });
    },
    saveBehaviour(put: SetSettings, behaviour: Behaviour) {
      return this.save(put, { behaviour });
    },
    saveCategories(put: SetSettings, categories: Categories) {
      return this.save(put, { categories });
    },
  };
}

let defaults: CockpitSettings | null = null;
function defaultsOnce(): CockpitSettings {
  return (defaults ??= normalizeSettings({}));
}

export type SettingsCache = ReturnType<typeof createSettingsCache>;

export const settingsCache = createSettingsCache();

export function useCockpitSettings(): CockpitSettings | null {
  return useSyncExternalStore(settingsCache.subscribe, settingsCache.snapshot, settingsCache.snapshot);
}
