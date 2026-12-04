// Per-install settings that are not the same for everyone: which folder counts, a second computer,
// the metadata key prefix. The server part reads them from the optional local-config.json and hands
// the app the part below through the RPC `config.get` (see shared/contracts.ts). Without that file
// every value keeps its default: every agent of every connected computer counts, there is no second
// computer, and the keys start with "session-cockpit".
//
// One copy per process (the app and the daemon each have their own). Read through the getters when
// needed; never copy a value at load time.
import { DEFAULT_KEY_PREFIX, applyKeyPrefix, isKeyPrefix } from "./keys";

export interface MacConfig {
  /** Paseo server id of a second computer (usually your own laptop). Every agent there counts. */
  serverId: string;
  /** Its home folder, for "~/" in typed paths, favourites and category rules. */
  home: string;
  /** Base URL of an optional helper add-on on that computer (folder list, rename, pages), or null. */
  helperUrl: string | null;
  /** Header the helper add-on requires on every request. */
  helperHeader: string;
}

export interface LocalConfig {
  /** Only agents whose folder is this folder or below count on this computer. Null: all of them. */
  root: string | null;
  /** Home folder of the computer the server part runs on (filled in by the server). */
  home: string | null;
  /** Paseo server id of that computer (filled in by the server). */
  serverId: string | null;
  /** Prefix of every agent metadata key the Cockpit writes. */
  metadataPrefix: string;
  mac: MacConfig | null;
}

export const DEFAULT_HELPER_HEADER = "X-Session-Cockpit";

export const DEFAULT_LOCAL_CONFIG: LocalConfig = Object.freeze({
  root: null,
  home: null,
  serverId: null,
  metadataPrefix: DEFAULT_KEY_PREFIX,
  mac: null,
});

const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const HEADER_PATTERN = /^[A-Za-z0-9-]{1,64}$/;

// A clean absolute path without "." or ".." parts and without a trailing slash, or null.
export function cleanAbsolutePath(value: unknown): string | null {
  if (typeof value !== "string" || !value.startsWith("/") || value.length > 1000) return null;
  if (/[\u0000-\u001f\u007f]/.test(value)) return null;
  let path = value;
  while (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
  if (path.split("/").some((part) => part === "." || part === "..")) return null;
  return path;
}

function cleanUrl(value: unknown): string | null {
  if (typeof value !== "string" || !/^https?:\/\/[^\s/]+$/i.test(value.replace(/\/+$/, ""))) return null;
  return value.replace(/\/+$/, "");
}

function cleanMac(value: unknown): MacConfig | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const home = cleanAbsolutePath(raw.home);
  if (typeof raw.serverId !== "string" || !ID_PATTERN.test(raw.serverId) || !home) return null;
  return {
    serverId: raw.serverId,
    home,
    helperUrl: cleanUrl(raw.helperUrl),
    helperHeader:
      typeof raw.helperHeader === "string" && HEADER_PATTERN.test(raw.helperHeader) ? raw.helperHeader : DEFAULT_HELPER_HEADER,
  };
}

// Anything unexpected falls back to the default, field by field.
export function normalizeLocalConfig(value: unknown): LocalConfig {
  const raw = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const root = cleanAbsolutePath(raw.root);
  return {
    root: root === "/" ? null : root,
    home: cleanAbsolutePath(raw.home),
    serverId: typeof raw.serverId === "string" && ID_PATTERN.test(raw.serverId) ? raw.serverId : null,
    metadataPrefix: isKeyPrefix(raw.metadataPrefix) ? raw.metadataPrefix : DEFAULT_KEY_PREFIX,
    mac: cleanMac(raw.mac),
  };
}

let current: LocalConfig = DEFAULT_LOCAL_CONFIG;

export function localConfig(): LocalConfig {
  return current;
}

// Replaces the whole config (missing fields take their defaults) and re-keys the metadata keys.
export function setLocalConfig(value: unknown): LocalConfig {
  current = Object.freeze(normalizeLocalConfig(value));
  applyKeyPrefix(current.metadataPrefix);
  return current;
}

export function rootDir(): string | null {
  return current.root;
}

// The folder that relative folder rules and project folders count from: the root, else the home.
export function baseDir(): string | null {
  return current.root ?? current.home;
}

export function homeDir(): string | null {
  return current.home;
}

export function macHome(): string | null {
  return current.mac?.home ?? null;
}

// "~" and "~/x" on this computer, with its home; unchanged when the home is unknown.
export function expandHome(value: string, home: string | null = current.home): string {
  if (!home) return value;
  if (value === "~") return home;
  return value.startsWith("~/") ? home + value.slice(1) : value;
}
