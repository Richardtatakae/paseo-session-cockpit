import { baseDir, expandHome, macHome } from "./local-config";

// K5: every project folder is a category by itself, derived from the session's folder on the fly
// and never written to a session. Which folder counts:
// - this computer: the first folder under the root (or the home folder when no root is set), e.g.
//   "garden-club"; inside the container folders clients/ and projects/ the next level down
//   ("clients/foo"). A session directly in clients/ or projects/, or in the root itself, has none.
// - the second computer (local-config.json `mac`): ~/projects/<name> only. Everything else there
//   has none.
// Folders starting with "." or "_" (".claude", "_memory") never count.
//
// The id comes from the folder's name ("folder-garden-club"), so a rename in the settings keeps
// its sessions, and the same project folder on the server and the Mac is one category. The
// display name is made from that id ("Garden Club"), so every device and every session shows the
// same name without anything stored.

// The projects folder on the second computer, or null when there is none.
export function macProjects(): string | null {
  const home = macHome();
  return home ? home + "/projects" : null;
}
export const FOLDER_ID_PREFIX = "folder-";
export const CONTAINER_FOLDERS: readonly string[] = ["clients", "projects"];
// Ids are at most 40 characters (see shared/categories.ts).
const SLUG_MAX = 40 - FOLDER_ID_PREFIX.length;

export interface ProjectFolder {
  /** Category id, e.g. "folder-garden-club". */
  id: string;
  /** Display name, e.g. "Garden Club". */
  name: string;
  /** The folder as a folder rule: relative to the root on the server, absolute on the Mac. */
  rule: string;
}

export function normalCwd(cwd: string | null | undefined): string | null {
  if (typeof cwd !== "string") return null;
  let value = cwd.trim().replace(/\/{2,}/g, "/");
  value = expandHome(value);
  while (value.length > 1 && value.endsWith("/")) value = value.slice(0, -1);
  return value.startsWith("/") ? value : null;
}

export function hiddenFolder(name: string): boolean {
  return name.startsWith(".") || name.startsWith("_");
}

// A short stable number for names that leave no letters or digits.
function hash(text: string): string {
  let value = 0x811c9dc5;
  for (const char of text) {
    value ^= char.codePointAt(0) ?? 0;
    value = Math.imul(value, 0x01000193) >>> 0;
  }
  return value.toString(36);
}

// "Garden_Club" → "garden-club", "Übungen" → "uebungen".
export function folderSlug(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, SLUG_MAX)
    .replace(/-+$/g, "");
  return slug || "x" + hash(name);
}

export function folderCategoryId(name: string): string {
  return FOLDER_ID_PREFIX + folderSlug(name);
}

export function isFolderCategoryId(id: unknown): id is string {
  return typeof id === "string" && id.startsWith(FOLDER_ID_PREFIX) && id.length > FOLDER_ID_PREFIX.length;
}

// "folder-garden-club" → "Garden Club". Each word gets a capital first letter.
export function folderDisplayName(id: string): string {
  const slug = id.startsWith(FOLDER_ID_PREFIX) ? id.slice(FOLDER_ID_PREFIX.length) : id;
  return slug
    .split("-")
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

// The project folder a session runs in, or null.
export function projectFolderOf(cwd: string | null | undefined): ProjectFolder | null {
  const path = normalCwd(cwd);
  if (!path) return null;
  let name: string;
  let rule: string;
  const base = baseDir();
  const projects = macProjects();
  if (base && path.startsWith(base + "/")) {
    const parts = path.slice(base.length + 1).split("/");
    if (CONTAINER_FOLDERS.includes(parts[0])) {
      if (parts.length < 2 || !parts[1]) return null;
      name = parts[1];
      rule = parts[0] + "/" + parts[1];
    } else {
      name = parts[0];
      rule = parts[0];
    }
  } else if (projects && path.startsWith(projects + "/")) {
    name = path.slice(projects.length + 1).split("/")[0];
    rule = projects + "/" + name;
  } else {
    return null;
  }
  if (!name || hiddenFolder(name)) return null;
  const id = folderCategoryId(name);
  return { id, name: folderDisplayName(id), rule };
}
