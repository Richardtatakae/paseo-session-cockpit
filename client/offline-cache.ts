// O1: the last known sessions of a computer that is not connected. The app hands the plugin only
// the sessions of hosts that are "online"; a short drop of the server or the Mac would empty its
// part of the list. This keeps, per host, the rows as they were last seen while it was online, on
// this device only (web storage where the app has it, else for as long as the app runs), like the
// focus switch. Only the fields a row needs are kept. While the host is not online its rows show
// greyed out and read-only; once it is online again, what it reports replaces them, so a session
// archived meanwhile leaves the list then.
import { useSyncExternalStore } from "react";
import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import { CATEGORY_KEY, GRADE_KEY, PARK_KEY } from "../shared/contracts";
import type { WaitingOrder } from "../shared/settings";
import { computerLabel } from "./look";
import type { ListSection } from "./model";

const OFFLINE_KEY = "session-cockpit.offline-sessions";
// At most this many rows per host are kept.
export const OFFLINE_MAX_ROWS = 200;
// An online host that suddenly reports no session at all is believed only after this long: the
// app may drop a host's sessions a moment before its status says it is gone.
export const OFFLINE_EMPTY_GRACE_MS = 5000;

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export interface CachedRow {
  key: string;
  hostId: string;
  id: string;
  title: string | null;
  cwd: string;
  provider: string;
  section: ListSection;
  /** Waiting since (ms), for rows in "Waiting for you"; else null. */
  since: number | null;
  createdAt: string;
  /** Only the Cockpit's own keys a row reads: grade, park, category. */
  metadata: Record<string, Json>;
}

export type OfflineCache = Readonly<Record<string, readonly CachedRow[]>>;

// Read when needed: the keys follow the configured prefix.
const keptKeys = () => [GRADE_KEY, PARK_KEY, CATEGORY_KEY] as const;
const SECTIONS: readonly ListSection[] = ["waiting", "working", "parked"];

// The row as kept, from the app's snapshot of the session.
export function toCachedRow(agent: PluginAgentSnapshot, section: ListSection, since: number | null): CachedRow {
  const metadata: Record<string, Json> = {};
  for (const key of keptKeys()) {
    const value = agent.metadata[key];
    if (value !== undefined && value !== null) metadata[key] = value as Json;
  }
  return {
    key: agent.ref.key,
    hostId: agent.hostId,
    id: agent.id,
    title: agent.title ?? null,
    cwd: agent.cwd,
    provider: agent.provider,
    section,
    since: section === "waiting" && since !== null && Number.isFinite(since) ? since : null,
    createdAt: agent.createdAt,
    metadata,
  };
}

// A row read back from storage, or null when it is not one.
export function readRow(value: unknown): CachedRow | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const text = (name: string) => typeof row[name] === "string";
  if (!text("key") || !text("hostId") || !text("id") || !text("cwd") || !text("provider") || !text("createdAt")) return null;
  if (!SECTIONS.includes(row.section as ListSection)) return null;
  if (row.title !== null && typeof row.title !== "string") return null;
  if (row.since !== null && typeof row.since !== "number") return null;
  const metadata = row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata) ? (row.metadata as Record<string, Json>) : {};
  const kept: Record<string, Json> = {};
  for (const key of keptKeys()) if (metadata[key] !== undefined && metadata[key] !== null) kept[key] = metadata[key];
  return {
    key: row.key as string,
    hostId: row.hostId as string,
    id: row.id as string,
    title: (row.title as string | null) ?? null,
    cwd: row.cwd as string,
    provider: row.provider as string,
    section: row.section as ListSection,
    since: (row.since as number | null) ?? null,
    createdAt: row.createdAt as string,
    metadata: kept,
  };
}

// The rows travel through the app's list query as text (the query's group keys), so the list
// changes exactly when a row does.
export function encodeRow(row: CachedRow): string {
  return JSON.stringify(row);
}

export function decodeRows(keys: readonly string[]): CachedRow[] {
  const rows: CachedRow[] = [];
  for (const key of keys) {
    try {
      const row = readRow(JSON.parse(key));
      if (row) rows.push(row);
    } catch {
      // Not a row.
    }
  }
  return rows;
}

export function rowsByHost(rows: readonly CachedRow[]): Map<string, CachedRow[]> {
  const out = new Map<string, CachedRow[]>();
  for (const row of rows) {
    const list = out.get(row.hostId) ?? [];
    list.push(row);
    out.set(row.hostId, list);
  }
  return out;
}

function sameRows(a: readonly CachedRow[] | undefined, b: readonly CachedRow[]): boolean {
  if (!a || a.length !== b.length) return false;
  return a.every((row, index) => encodeRow(row) === encodeRow(b[index]!));
}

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

export function createOfflineStore(storage: Storage | null = webStorage()) {
  let cache: OfflineCache = {};
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(OFFLINE_KEY) ?? "null");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const next: Record<string, CachedRow[]> = {};
      for (const [hostId, list] of Object.entries(parsed as Record<string, unknown>)) {
        if (!Array.isArray(list)) continue;
        const rows = list.map(readRow).filter((row): row is CachedRow => row !== null && row.hostId === hostId);
        if (rows.length > 0) next[hostId] = rows.slice(0, OFFLINE_MAX_ROWS);
      }
      cache = next;
    }
  } catch {
    // Start with nothing kept.
  }
  // Since when an online host has reported no session while rows of it were kept.
  const emptySince = new Map<string, number>();
  const listeners = new Set<() => void>();
  function save() {
    try {
      storage?.setItem(OFFLINE_KEY, JSON.stringify(cache));
    } catch {
      // The memory copy still works.
    }
    for (const listener of listeners) listener();
  }
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot(): OfflineCache {
      return cache;
    },
    // Takes what the online hosts report now. Hosts not online keep their rows. Returns true
    // while an empty report waits out its grace time (call again after OFFLINE_EMPTY_GRACE_MS).
    sync(online: readonly string[], reported: ReadonlyMap<string, readonly CachedRow[]>, now: number): boolean {
      let pending = false;
      let changed = false;
      const next: Record<string, readonly CachedRow[]> = { ...cache };
      for (const hostId of [...emptySince.keys()]) if (!online.includes(hostId)) emptySince.delete(hostId);
      for (const hostId of online) {
        const rows = (reported.get(hostId) ?? []).slice(0, OFFLINE_MAX_ROWS);
        const kept = cache[hostId];
        if (rows.length === 0 && kept && kept.length > 0) {
          const since = emptySince.get(hostId) ?? now;
          emptySince.set(hostId, since);
          if (now - since < OFFLINE_EMPTY_GRACE_MS) {
            pending = true;
            continue;
          }
        } else {
          emptySince.delete(hostId);
        }
        if (rows.length === 0) {
          if (kept) {
            delete next[hostId];
            changed = true;
          }
          emptySince.delete(hostId);
          continue;
        }
        if (sameRows(kept, rows)) continue;
        next[hostId] = rows;
        changed = true;
      }
      if (changed) {
        cache = next;
        save();
      }
      return pending;
    },
  };
}

export const offlineStore = createOfflineStore();

export function useOfflineCache(): OfflineCache {
  return useSyncExternalStore(offlineStore.subscribe, offlineStore.snapshot, offlineStore.snapshot);
}

export interface HostStatus {
  serverId: string;
  label: string;
  status: string;
}

export function onlineHosts(hosts: readonly HostStatus[]): string[] {
  return hosts.filter((host) => host.status === "online").map((host) => host.serverId);
}

// Hosts the app knows but that are not online right now. A host this device does not know at
// all (no Mac on the phone, for example) is not "offline".
export function offlineHosts(hosts: readonly HostStatus[]): string[] {
  return hosts.filter((host) => host.status !== "online").map((host) => host.serverId);
}

// "Server not connected", "Mac not connected".
export function notConnectedNote(hostId: string, serverId: string | null, hosts: readonly HostStatus[]): string {
  return computerLabel(hostId, serverId, hosts) + " not connected";
}

// The kept rows of the hosts that are not online, for one section, in its order. A row the live
// list has too (a moment where the two disagree) is left to the live list.
export function offlineRowsFor(
  cache: OfflineCache,
  offline: readonly string[],
  section: ListSection,
  order: WaitingOrder,
  shows: (row: CachedRow) => boolean,
  live: ReadonlySet<string> = new Set(),
  gradeRank: (row: CachedRow) => number = () => 3,
): CachedRow[] {
  const rows: CachedRow[] = [];
  for (const hostId of offline) {
    for (const row of cache[hostId] ?? []) {
      if (row.section !== section || live.has(row.key) || !shows(row)) continue;
      rows.push(row);
    }
  }
  const byKey = (a: CachedRow, b: CachedRow) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  const sinceOf = (row: CachedRow) => row.since ?? 0;
  if (section === "waiting") {
    if (order === "longest") rows.sort((a, b) => sinceOf(a) - sinceOf(b) || byKey(a, b));
    else if (order === "newest") rows.sort((a, b) => sinceOf(b) - sinceOf(a) || byKey(a, b));
    else rows.sort((a, b) => gradeRank(a) - gradeRank(b) || sinceOf(a) - sinceOf(b) || byKey(a, b));
  } else {
    rows.sort((a, b) => {
      const diff = Date.parse(a.createdAt) - Date.parse(b.createdAt);
      return (Number.isFinite(diff) && diff !== 0 ? diff : 0) || byKey(a, b);
    });
  }
  return rows;
}

// The line under a section band when the section has no row. A computer that is merely not
// connected is no proof that nothing waits there, so it is named instead of "Nothing ...".
export function emptyLine(rows: number, notConnected: readonly string[], nothing: string): string | null {
  if (rows > 0) return null;
  if (notConnected.length > 0) return notConnected.join(", ") + ".";
  return nothing;
}
