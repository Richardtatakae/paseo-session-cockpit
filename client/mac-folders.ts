// M2: the second computer's folder list for the launcher. When the Paseo window runs on that
// computer, the app can ask an optional helper add-on there directly (local-config.json
// `mac.helperUrl`, usually on 127.0.0.1), without Paseo's host routing. Without a helper URL all of
// this is off. Pure apart from the fetch passed in, so node tests can use it.
import { DEFAULT_HELPER_HEADER, localConfig, macHome } from "../shared/local-config";
import type { FolderCandidate } from "./launcher-model";

// A URL on the helper add-on, or null when none is configured.
export function macHelperUrl(path: string): string | null {
  const base = localConfig().mac?.helperUrl;
  return base ? base + path : null;
}

// The header the helper add-on requires on every request.
export function macHeader(): string {
  return localConfig().mac?.helperHeader ?? DEFAULT_HELPER_HEADER;
}

export function macFoldersUrl(): string | null {
  return macHelperUrl("/folders");
}

export const MAC_NO_HELPER = "no helper add-on is set up for this computer";
export const MAC_FETCH_TIMEOUT_MS = 3_000;
// "Refresh folder list" makes the Mac scan again, which takes several seconds there.
export const MAC_REFRESH_TIMEOUT_MS = 20_000;
export const MAC_CACHE_MS = 120_000;
const MAX_FOLDERS = 20_000;
const MAX_PATH = 1_000;

export interface MacPlace {
  path: string;
  label: string;
}

export interface MacFolderList {
  root: string;
  places: MacPlace[];
  folders: string[];
}

// Used when the answer names no places (and to label recents before the list has loaded).
export function defaultMacPlaces(): MacPlace[] {
  const home = macHome();
  if (!home) return [];
  return [
    { path: home, label: "~" },
    { path: home + "/Library/Mobile Documents/iCloud~md~obsidian/Documents", label: "Obsidian" },
    { path: home + "/Library/Mobile Documents/com~apple~CloudDocs", label: "iCloud" },
  ];
}

function cleanPath(value: unknown): string | null {
  if (typeof value !== "string" || !value.startsWith("/") || value.length > MAX_PATH) return null;
  if (/[\u0000-\u001f\u007f]/.test(value)) return null;
  if (value.split("/").some((segment) => segment === ".." || segment === ".")) return null;
  return value;
}

// Checks the add-on's answer; anything unexpected counts as no list.
export function parseMacList(raw: unknown): MacFolderList | null {
  if (!raw || typeof raw !== "object") return null;
  const data = raw as Record<string, unknown>;
  const root = cleanPath(data.root);
  if (!root || !Array.isArray(data.folders)) return null;
  const folders: string[] = [];
  for (const item of data.folders) {
    const path = cleanPath(item);
    if (path) folders.push(path);
    if (folders.length >= MAX_FOLDERS) break;
  }
  const places: MacPlace[] = [];
  if (Array.isArray(data.places)) {
    for (const item of data.places) {
      if (!item || typeof item !== "object") continue;
      const path = cleanPath((item as Record<string, unknown>).path);
      const label = (item as Record<string, unknown>).label;
      if (path && typeof label === "string" && /^[^\u0000-\u001f/]{1,40}$/.test(label)) places.push({ path, label });
    }
  }
  return { root, places: places.length > 0 ? places : defaultMacPlaces(), folders };
}

// What the launcher shows for a Mac path: the place's short name plus the rest, e.g.
// "~/projects/garden-club", "Obsidian/Notes Vault", "iCloud/Drafts". The deepest place wins.
export function macLabel(path: string, places: readonly MacPlace[] = defaultMacPlaces()): string {
  let best: MacPlace | null = null;
  for (const place of places) {
    if (path !== place.path && !path.startsWith(place.path + "/")) continue;
    if (!best || place.path.length > best.path.length) best = place;
  }
  if (!best) return path;
  return path === best.path ? best.label : best.label + path.slice(best.path.length);
}

export function macCandidates(list: MacFolderList): FolderCandidate[] {
  return list.folders.map((path) => ({ path, label: macLabel(path, list.places) }));
}

type FetchLike = (
  url: string,
  init: { headers: Record<string, string>; signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export interface MacFolderSourceOptions {
  fetch: FetchLike;
  now?: () => number;
  timeoutMs?: number;
  refreshTimeoutMs?: number;
  cacheMs?: number;
}

// Asks the Mac add-on with the required header and a short timeout; keeps the answer in memory
// for two minutes. A refresh skips the memory and asks the add-on to scan again.
export function createMacFolderSource(options: MacFolderSourceOptions) {
  const now = options.now ?? Date.now;
  const timeoutMs = options.timeoutMs ?? MAC_FETCH_TIMEOUT_MS;
  const refreshTimeoutMs = options.refreshTimeoutMs ?? MAC_REFRESH_TIMEOUT_MS;
  const cacheMs = options.cacheMs ?? MAC_CACHE_MS;
  let cached: { list: MacFolderList; at: number } | null = null;
  let running: Promise<MacFolderList> | null = null;

  async function ask(refresh: boolean): Promise<MacFolderList> {
    const url = macFoldersUrl();
    if (!url) throw new Error(MAC_NO_HELPER);
    const controller = new AbortController();
    const wait = refresh ? refreshTimeoutMs : timeoutMs;
    const timer = setTimeout(() => controller.abort(), wait);
    try {
      const response = await options.fetch(url + (refresh ? "?refresh=1" : ""), {
        headers: { [macHeader()]: "1" },
        signal: controller.signal,
      });
      if (!response.ok) throw new Error("answer " + response.status);
      const list = parseMacList(await response.json());
      if (!list) throw new Error("unexpected answer");
      cached = { list, at: now() };
      return list;
    } catch (error) {
      if (controller.signal.aborted) throw new Error("no answer within " + Math.round(wait / 1000) + " s");
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    /** The list still in memory, if any, for an instant first render. */
    peek(): MacFolderList | null {
      return cached && now() - cached.at < cacheMs ? cached.list : null;
    },
    get(refresh = false): Promise<MacFolderList> {
      if (!refresh && cached && now() - cached.at < cacheMs) return Promise.resolve(cached.list);
      if (running && !refresh) return running;
      const current = ask(refresh).finally(() => {
        if (running === current) running = null;
      });
      running = current;
      return current;
    },
  };
}
