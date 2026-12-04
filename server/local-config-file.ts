// Reads the optional local-config.json (see README.md and local-config.example.json). Paseo hands
// a plugin no folder of its own at run time, so the file is looked for in this order:
//   1. the path in the environment variable SESSION_COCKPIT_CONFIG,
//   2. local-config.json in the folder Paseo runs this add-on from (from Paseo's config.json),
//   3. local-config.json in the add-on's data folder (<Paseo home>/session-cockpit), which a
//      `paseo plugin update` does not replace.
// The first file that exists wins. A missing file is normal; a broken one is logged and ignored.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { cleanAbsolutePath, normalizeLocalConfig, type LocalConfig } from "../shared/local-config";

export const PLUGIN_ID = "session-cockpit";
export const CONFIG_FILE_NAME = "local-config.json";
export const CONFIG_ENV = "SESSION_COCKPIT_CONFIG";

export interface ServerConfig {
  /** What the app gets (root, metadata prefix, second computer). `home` and `serverId` are filled in. */
  client: LocalConfig;
  /** Where the add-on keeps its files (settings, `show` links, the short-name scratch folder). */
  stateDir: string;
  /** One Markdown note per chat. */
  notesDir: string;
  /** The folder `show` files and the folder search must stay inside: the root, else the home. */
  fileRoot: string;
  /** Link <root>/.claude/settings.json into new Claude sessions below the root that have none. */
  settingsLink: boolean;
  /** One line per created link, or null for none. */
  settingsLinkLog: string | null;
  claudeBin: string;
  paseoBin: string;
  /** The file that was read, or null. */
  file: string | null;
  /** Why the file was ignored, or null. */
  error: string | null;
}

export interface ConfigEnv {
  env: Record<string, string | undefined>;
  home: string;
  exists(file: string): boolean;
  read(file: string): string;
}

export function nodeConfigEnv(): ConfigEnv {
  return {
    env: process.env,
    home: os.homedir(),
    exists: (file) => {
      try {
        return fs.statSync(file).isFile();
      } catch {
        return false;
      }
    },
    read: (file) => fs.readFileSync(file, "utf8"),
  };
}

export function paseoHome(env: ConfigEnv): string {
  return env.env.PASEO_HOME || path.join(env.home, ".paseo");
}

export function defaultStateDir(env: ConfigEnv): string {
  return path.join(paseoHome(env), PLUGIN_ID);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// The folders Paseo runs this add-on from: the entry with this id first, then any other entry
// whose paseo-plugin.json carries this id (installed under another runtime id).
export function pluginFolders(env: ConfigEnv): string[] {
  const configFile = path.join(paseoHome(env), "config.json");
  if (!env.exists(configFile)) return [];
  let plugins: unknown;
  try {
    plugins = (parseJson(env.read(configFile)) as { plugins?: unknown } | null)?.plugins;
  } catch {
    return [];
  }
  if (!plugins || typeof plugins !== "object") return [];
  const own: string[] = [];
  const others: string[] = [];
  for (const [id, entry] of Object.entries(plugins as Record<string, unknown>)) {
    const folder = cleanAbsolutePath((entry as { path?: unknown } | null)?.path);
    if (!folder) continue;
    if (id === PLUGIN_ID) {
      own.push(folder);
      continue;
    }
    const manifest = path.join(folder, "paseo-plugin.json");
    try {
      if (env.exists(manifest) && (parseJson(env.read(manifest)) as { id?: unknown } | null)?.id === PLUGIN_ID) {
        others.push(folder);
      }
    } catch {
      // Not readable: not ours.
    }
  }
  return [...own, ...others];
}

export function configCandidates(env: ConfigEnv): string[] {
  const list: string[] = [];
  const fromEnv = env.env[CONFIG_ENV];
  if (fromEnv && path.isAbsolute(fromEnv)) list.push(fromEnv);
  for (const folder of pluginFolders(env)) list.push(path.join(folder, CONFIG_FILE_NAME));
  list.push(path.join(defaultStateDir(env), CONFIG_FILE_NAME));
  return list;
}

function expandPath(value: unknown, home: string): string | null {
  if (typeof value !== "string") return null;
  const expanded = value === "~" ? home : value.startsWith("~/") ? path.join(home, value.slice(2)) : value;
  return cleanAbsolutePath(expanded);
}

// A program: the configured absolute path, else the first match on PATH or in a few usual places,
// else the bare name (left to the system).
export function findBin(name: string, configured: unknown, env: ConfigEnv): string {
  const explicit = expandPath(configured, env.home);
  if (explicit) return explicit;
  const dirs = [
    ...(env.env.PATH ?? "").split(path.delimiter).filter((dir) => path.isAbsolute(dir)),
    path.join(env.home, ".local", "bin"),
    path.join(env.home, ".npm-global", "bin"),
    path.join(env.home, ".claude", "local"),
    "/usr/local/bin",
    "/opt/homebrew/bin",
  ];
  for (const dir of dirs) {
    const candidate = path.join(dir, name);
    if (env.exists(candidate)) return candidate;
  }
  return name;
}

export function loadServerConfig(env: ConfigEnv = nodeConfigEnv()): ServerConfig {
  let raw: Record<string, unknown> = {};
  let file: string | null = null;
  let error: string | null = null;
  for (const candidate of configCandidates(env)) {
    if (!env.exists(candidate)) continue;
    file = candidate;
    let parsed: unknown = null;
    try {
      parsed = parseJson(env.read(candidate));
    } catch (failure) {
      error = failure instanceof Error ? failure.message : String(failure);
    }
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) raw = parsed as Record<string, unknown>;
    else error ??= "not a JSON object";
    break;
  }
  const root = expandPath(raw.root, env.home);
  const client = normalizeLocalConfig({ root, metadataPrefix: raw.metadataPrefix, mac: raw.mac, home: env.home });
  const stateDir = expandPath(raw.stateDir, env.home) ?? defaultStateDir(env);
  const settingsLink = raw.settingsLink === true && client.root !== null;
  return {
    client,
    stateDir,
    notesDir: client.root ? path.join(client.root, "session-notes") : path.join(stateDir, "session-notes"),
    fileRoot: client.root ?? env.home,
    settingsLink,
    settingsLinkLog: settingsLink
      ? (expandPath(raw.settingsLinkLog, env.home) ?? path.join(stateDir, "settings-links.log"))
      : null,
    claudeBin: findBin("claude", raw.claudeBin, env),
    paseoBin: findBin("paseo", raw.paseoBin, env),
    file,
    error,
  };
}
