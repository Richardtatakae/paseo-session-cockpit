// Pure logic for the "New session" launcher: agents on offer, folder suggestions, typed paths,
// recent folders and the default host. No React, no Paseo runtime, so plain node can test it.

import { isUnderRoot, rootDir } from "../shared/contracts";
import { computerKind } from "./hosts";

// Agents the launcher offers. Claude is always offered. On the second computer every other provider
// that Mac's own snapshot reports as switched on and ready is offered too (see `launchAgents`
// and `macAgentChoices`); the shared server and any other computer only ever get Claude.
export interface LaunchAgent {
  id: string;
  label: string;
}

export const CLAUDE_AGENT: LaunchAgent = { id: "claude", label: "Claude" };

export const DEFAULT_AGENT = CLAUDE_AGENT.id;

// The agents on offer for a host. `macReady` is what the Mac's own snapshot listed as ready; it
// only counts on the Mac, so the shared server never offers anything but Claude.
export function launchAgents(
  hostId: string | null | undefined = null,
  macReady: readonly LaunchAgent[] = [],
): LaunchAgent[] {
  const extra = computerKind(hostId) === "mac" ? macReady.filter((agent) => agent.id !== CLAUDE_AGENT.id) : [];
  return [CLAUDE_AGENT, ...extra.map(({ id, label }) => ({ id, label }))];
}

// The agent the form starts on: the remembered one if it is on offer, else Claude.
export function pickAgent(offered: readonly { id: string }[], wanted: string | null | undefined): string {
  return wanted && offered.some((item) => item.id === wanted) ? wanted : DEFAULT_AGENT;
}

export const MAX_SUGGESTIONS = 12;
export const MAX_RECENTS = 10;

export interface FolderCandidate {
  /** Absolute path on the host. */
  path: string;
  /** What the list shows and what typing matches: relative to the root, or the full path. */
  label: string;
}

function trimSlashes(value: string): string {
  let out = value;
  while (out.length > 1 && out.endsWith("/")) out = out.slice(0, -1);
  return out;
}

export function rootLabel(root: string): string {
  const parts = trimSlashes(root).split("/");
  return parts[parts.length - 1] || root;
}

// The server's folder list as candidates. The root itself ("") is labelled with its own name.
export function folderCandidates(root: string, folders: readonly string[]): FolderCandidate[] {
  const base = trimSlashes(root);
  return folders.map((rel) => ({ path: rel ? base + "/" + rel : base, label: rel || rootLabel(base) }));
}

// The label of a path under the root, or the path itself.
export function labelFor(path: string, root: string | null): string {
  if (!root) return path;
  const base = trimSlashes(root);
  if (path === base) return rootLabel(base);
  if (path.startsWith(base + "/")) return path.slice(base.length + 1);
  return path;
}

function isSubsequence(needle: string, hay: string): boolean {
  let index = 0;
  for (const char of hay) {
    if (char === needle[index]) index += 1;
    if (index === needle.length) return true;
  }
  return needle.length === 0;
}

// Lower is better; null means no match. 0 name equals, 1 name starts with the whole word
// ("acme" in "acme-shop"), 2 name starts with, 3 a path segment starts with, 4 contains,
// 5 letters in order.
const SUBSTRING_TIER = 4;
function tokenTier(token: string, text: string): number | null {
  const segments = text.split("/");
  const name = segments[segments.length - 1] ?? "";
  if (name === token) return 0;
  if (name.startsWith(token)) return /[a-z0-9]/.test(name.charAt(token.length)) ? 2 : 1;
  if (segments.some((segment) => segment.startsWith(token))) return 3;
  if (text.includes(token)) return SUBSTRING_TIER;
  if (isSubsequence(token, text)) return 5;
  return null;
}

export function matchTier(query: string, candidate: FolderCandidate): number | null {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  if (q.startsWith("/")) {
    const path = candidate.path.toLowerCase();
    if (path === trimSlashes(q)) return 0;
    if (path.startsWith(q)) return 2;
    return path.includes(q) ? SUBSTRING_TIER : null;
  }
  const text = candidate.label.toLowerCase();
  let worst = 0;
  for (const token of q.split(/\s+/)) {
    const tier = tokenTier(token, text);
    if (tier === null) return null;
    worst = Math.max(worst, tier);
  }
  return worst;
}

// Suggestions for the folder field. Recent folders that match well come first, newest first;
// then the rest by match quality, fewer levels, shorter label, alphabet. Empty input lists the
// recent folders, then the list in its own order (shallow first).
export function suggestFolders(
  query: string,
  candidates: readonly FolderCandidate[],
  recents: readonly FolderCandidate[],
  max = MAX_SUGGESTIONS,
): FolderCandidate[] {
  return suggestWithFavourites(query, [], candidates, recents, max);
}

// A favourite as a candidate: its own label, else the folder's name.
export function favouriteCandidate(favourite: { path: string; label: string }): FolderCandidate {
  const name = trimSlashes(favourite.path).split("/").pop() || favourite.path;
  return { path: favourite.path, label: favourite.label || name };
}

// How well a favourite matches: by its label or by its full path, whichever is better.
export function favouriteTier(query: string, favourite: FolderCandidate): number | null {
  const byLabel = matchTier(query, favourite);
  const byPath = matchTier(query, { path: favourite.path, label: favourite.path });
  if (byLabel === null) return byPath;
  if (byPath === null) return byLabel;
  return Math.min(byLabel, byPath);
}

// F5: favourites are pinned above everything else, in their own order, when the field is empty
// or when they match well; then the rules of `suggestFolders`.
export function suggestWithFavourites(
  query: string,
  favourites: readonly FolderCandidate[],
  candidates: readonly FolderCandidate[],
  recents: readonly FolderCandidate[],
  max = MAX_SUGGESTIONS,
): FolderCandidate[] {
  const seen = new Set<string>();
  const all: { candidate: FolderCandidate; favourite: number; recent: number }[] = [];
  favourites.forEach((candidate, index) => {
    if (seen.has(candidate.path)) return;
    seen.add(candidate.path);
    all.push({ candidate, favourite: index, recent: -1 });
  });
  recents.forEach((candidate, index) => {
    if (seen.has(candidate.path)) return;
    seen.add(candidate.path);
    all.push({ candidate, favourite: -1, recent: index });
  });
  for (const candidate of candidates) {
    if (seen.has(candidate.path)) continue;
    seen.add(candidate.path);
    all.push({ candidate, favourite: -1, recent: -1 });
  }
  const q = query.trim();
  if (!q) return all.slice(0, max).map((entry) => entry.candidate);
  const scored = all
    .map((entry, order) => ({
      ...entry,
      order,
      tier: entry.favourite >= 0 ? favouriteTier(q, entry.candidate) : matchTier(q, entry.candidate),
    }))
    .filter((entry): entry is typeof entry & { tier: number } => entry.tier !== null);
  const strongFavourite = (entry: { favourite: number; tier: number }) =>
    entry.favourite >= 0 && entry.tier <= SUBSTRING_TIER;
  const strongRecent = (entry: { recent: number; tier: number }) => entry.recent >= 0 && entry.tier <= SUBSTRING_TIER;
  scored.sort((a, b) => {
    const fa = strongFavourite(a);
    const fb = strongFavourite(b);
    if (fa !== fb) return fa ? -1 : 1;
    if (fa && fb) return a.favourite - b.favourite;
    const ra = strongRecent(a);
    const rb = strongRecent(b);
    if (ra !== rb) return ra ? -1 : 1;
    if (ra && rb) return a.recent - b.recent;
    if (a.tier !== b.tier) return a.tier - b.tier;
    const da = a.candidate.label.split("/").length;
    const db = b.candidate.label.split("/").length;
    if (da !== db) return da - db;
    if (a.candidate.label.length !== b.candidate.label.length) return a.candidate.label.length - b.candidate.label.length;
    return a.candidate.label.localeCompare(b.candidate.label);
  });
  return scored.slice(0, max).map((entry) => entry.candidate);
}

// The folder every typed or picked path must stay inside. On this server that is the configured
// root (local-config.json), whether or not the folder list has loaded; the list only feeds
// suggestions. Without a root, and on other computers, there is none.
export function folderRootFor(hostId: string | null | undefined): string | null {
  return computerKind(hostId) === "server" ? rootDir() : null;
}

// Last check before a session starts: on this server the path must be a clean absolute path
// inside the root. Returns an error text, or null when the path may be used.
export function startPathError(hostId: string | null | undefined, cwd: string): string | null {
  if (computerKind(hostId) !== "server") return null;
  const clean = cwd.startsWith("/") && !cwd.split("/").includes("..") && isUnderRoot(cwd);
  return clean ? null : "On this computer only folders inside " + (rootDir() ?? "/") + " can be used.";
}

export type FolderInput = { ok: true; path: string } | { ok: false; error: string };

// A typed folder. With a root (the server), only folders inside it are accepted, and a relative
// path or the root's name counts from the root. Without one (a host with no folder search), only
// a full path starting with "/" is accepted.
export function resolveFolderInput(raw: string, root: string | null): FolderInput {
  const value = raw.trim();
  if (!value) return { ok: false, error: "Pick or type a folder first." };
  if (/[\u0000-\u001f]/.test(value)) return { ok: false, error: "The folder name has an invalid character." };
  if (value.startsWith("~")) return { ok: false, error: "Type the full path, starting with /." };
  const segments = value.split("/");
  if (segments.some((segment) => segment === "..")) return { ok: false, error: "A folder path may not contain \"..\"." };
  const clean = (path: string) =>
    trimSlashes(path.replace(/\/{2,}/g, "/").replace(/\/\.(?=\/|$)/g, ""));
  if (!root) {
    if (!value.startsWith("/")) return { ok: false, error: "Type the full path, starting with /." };
    return { ok: true, path: clean(value) };
  }
  const base = trimSlashes(root);
  let path: string;
  if (value.startsWith("/")) path = clean(value);
  else if (value === rootLabel(base) || value === ".") path = base;
  else path = clean(base + "/" + value);
  if (path !== base && !path.startsWith(base + "/")) {
    return { ok: false, error: "On this computer only folders inside " + base + " can be used." };
  }
  return { ok: true, path };
}

// Adds a folder to the front of a host's recent list, without duplicates.
export function pushRecent(recents: readonly string[], path: string, max = MAX_RECENTS): string[] {
  return [path, ...recents.filter((item) => item !== path)].slice(0, max);
}

export interface HostChoice {
  serverId: string;
  label: string;
  status: string;
}

// The host the form starts on: the last one used if it is online, else this plugin's own host,
// else the first online host, else whatever exists.
export function pickDefaultHost(
  hosts: readonly HostChoice[],
  lastHost: string | null,
  ownServerId: string | null,
): string | null {
  const online = (id: string | null) => hosts.some((host) => host.serverId === id && host.status === "online");
  if (lastHost && online(lastHost)) return lastHost;
  if (ownServerId && online(ownServerId)) return ownServerId;
  const first = hosts.find((host) => host.status === "online");
  if (first) return first.serverId;
  if (lastHost && hosts.some((host) => host.serverId === lastHost)) return lastHost;
  return hosts[0]?.serverId ?? null;
}

// F6: the host the form starts on. "server" and "mac" prefer that computer while it is online;
// otherwise, and for "last", the rules of `pickDefaultHost`.
export function pickStartHost(
  mode: "last" | "server" | "mac",
  hosts: readonly HostChoice[],
  lastHost: string | null,
  ownServerId: string | null,
  ids: { server: string | null; mac: string | null },
): string | null {
  if (mode !== "last") {
    const wanted = ids[mode];
    if (wanted && hosts.some((host) => host.serverId === wanted && host.status === "online")) return wanted;
  }
  return pickDefaultHost(hosts, lastHost, ownServerId);
}

interface SnapshotModel {
  id: string;
  isDefault?: boolean;
  isSelectable?: boolean;
}
interface SnapshotEntry {
  provider: string;
  status?: unknown;
  enabled?: boolean;
  label?: string;
  error?: string;
  models?: readonly SnapshotModel[];
}
export interface ProviderSnapshotLike {
  entries: readonly SnapshotEntry[];
  compactSnapshot?: { entries: readonly SnapshotEntry[] };
}

// The model the host marks as default for a provider; else its first selectable model.
export function defaultModelId(snapshot: ProviderSnapshotLike, provider: string): string | null {
  const lists = [snapshot.entries, snapshot.compactSnapshot?.entries ?? []];
  for (const entries of lists) {
    const entry = entries.find((item) => item.provider === provider);
    const models = (entry?.models ?? []).filter((model) => model.isSelectable !== false);
    const chosen = models.find((model) => model.isDefault) ?? models[0];
    if (chosen) return chosen.id;
  }
  return null;
}

// The per-host memory of the last agent, with this start added.
export function rememberAgent(
  memory: Readonly<Record<string, string>>,
  hostId: string,
  agent: string,
): Record<string, string> {
  return { ...memory, [hostId]: agent };
}

// True when the host lists the provider as switched on and working (or still loading, which the
// start waits out). Missing, disabled, errored or unavailable all count as not available.
export function providerAvailable(snapshot: ProviderSnapshotLike, provider: string): boolean {
  const lists = [snapshot.entries, snapshot.compactSnapshot?.entries ?? []];
  for (const entries of lists) {
    const entry = entries.find((item) => item.provider === provider);
    if (!entry) continue;
    if (entry.enabled === false) return false;
    return entry.status === undefined || entry.status === "ready" || entry.status === "loading";
  }
  return false;
}

// How to get a provider going again, for the few the Mac is known to need a sign-in for.
const SIGN_IN_COMMAND: Record<string, string> = { antigravity: "agy" };
const MAX_REASON = 60;

// One short reason why a provider that is switched on is not ready, taken from its own error.
function notReadyReason(entry: SnapshotEntry): string {
  const error = (entry.error ?? "").replace(/\s+/g, " ").trim();
  if (/auth|sign.?in|log.?in|credential/i.test(error)) {
    const command = SIGN_IN_COMMAND[entry.provider];
    return command ? "sign in first (run " + command + " in Terminal)" : "sign in first";
  }
  if (!error) return "not ready";
  const first = error.split(/[.\n]/)[0]!.trim() || error;
  const short = first.length > MAX_REASON ? first.slice(0, MAX_REASON - 1) + "\u2026" : first;
  return "not ready (" + short + ")";
}

// What the Mac's provider snapshot means for the picker: the providers to offer (besides Claude,
// in Paseo's order, with Paseo's label) and one grey hint line for those switched on but in
// error. Unavailable and disabled providers are neither offered nor mentioned.
export function macAgentChoices(snapshot: ProviderSnapshotLike): { ready: LaunchAgent[]; hint: string | null } {
  const entries = snapshot.entries.length > 0 ? snapshot.entries : (snapshot.compactSnapshot?.entries ?? []);
  const ready: LaunchAgent[] = [];
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (!entry.provider || entry.provider === CLAUDE_AGENT.id || seen.has(entry.provider)) continue;
    seen.add(entry.provider);
    if (entry.enabled === false) continue;
    const label = entry.label?.trim() || entry.provider;
    if (entry.status === undefined || entry.status === "ready" || entry.status === "loading") {
      ready.push({ id: entry.provider, label });
    } else if (entry.status === "error") {
      problems.push(label + ": " + notReadyReason(entry));
    }
  }
  return { ready, hint: problems.length > 0 ? problems.join(" \u00b7 ") : null };
}
