import fs from "node:fs";
import path from "node:path";

// Claude Code reads project settings only from the folder a session starts in. A session
// started in a subfolder without its own .claude/settings.json would miss the
// settings of the root folder. This links <root>/.claude/settings.json into such
// a folder. It never overwrites or deletes anything and never touches git metadata.

export type SettingsLinkResult =
  | { status: "created"; link: string }
  | { status: "exists"; link: string }
  | { status: "skipped"; reason: string };

export interface SettingsLinkOptions {
  root: string;
  provider: string;
  cwd: string | null | undefined;
  /** Called with the path of every link that was created. */
  onCreated?: (link: string) => void;
}

const SETTINGS_SOURCE_PARTS = [".claude", "settings.json"];

function lstatOrNull(target: string): fs.Stats | null {
  try {
    return fs.lstatSync(target);
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return null;
    throw error;
  }
}

export function ensureSettingsLink(options: SettingsLinkOptions): SettingsLinkResult {
  const { root, provider, cwd } = options;
  if (provider !== "claude") return { status: "skipped", reason: "provider is not claude" };
  if (!cwd) return { status: "skipped", reason: "no cwd" };

  let realRoot: string;
  let realCwd: string;
  try {
    realRoot = fs.realpathSync(root);
    realCwd = fs.realpathSync(cwd);
  } catch {
    return { status: "skipped", reason: "cwd or root does not exist" };
  }
  if (!path.isAbsolute(realCwd) || !realCwd.startsWith(realRoot + path.sep)) {
    return { status: "skipped", reason: "cwd is not strictly below the root" };
  }
  const segments = realCwd.slice(realRoot.length + 1).split(path.sep);
  if (segments.some((segment) => segment === "" || segment.startsWith("."))) {
    return { status: "skipped", reason: "cwd has a hidden folder segment" };
  }
  try {
    if (!fs.statSync(realCwd).isDirectory()) return { status: "skipped", reason: "cwd is not a folder" };
  } catch {
    return { status: "skipped", reason: "cwd is not readable" };
  }

  const claudeDir = path.join(realCwd, ".claude");
  const link = path.join(claudeDir, "settings.json");
  const dirStat = lstatOrNull(claudeDir);
  if (dirStat) {
    // A .claude that is a link or a plain file is not ours to write into.
    if (!dirStat.isDirectory()) return { status: "skipped", reason: ".claude is not a plain folder" };
    if (lstatOrNull(link)) return { status: "exists", link };
  }

  const target = path.join(realRoot, ...SETTINGS_SOURCE_PARTS);
  if (!fs.existsSync(target)) return { status: "skipped", reason: "source settings file is missing" };

  if (!dirStat) fs.mkdirSync(claudeDir);
  try {
    fs.symlinkSync(target, link);
  } catch (error) {
    // Lost a race with something else creating the file: leave it alone.
    if ((error as { code?: string }).code === "EEXIST") return { status: "exists", link };
    throw error;
  }
  options.onCreated?.(link);
  return { status: "created", link };
}
