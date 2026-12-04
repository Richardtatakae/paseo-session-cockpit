// K1: edits on the category list from the settings page. Pure, so node can test it. Each edit
// returns the new list or an error in plain words; the list is then saved as a whole.
import {
  CATEGORIES_MAX,
  GENERAL_ID,
  RULES_MAX,
  categoryById,
  cleanCategoryName,
  cleanRule,
  newCategoryId,
  ruleCategory,
  type Category,
  type FolderOverrides,
} from "../shared/categories";
import { CONTAINER_FOLDERS, folderDisplayName, normalCwd, projectFolderOf } from "../shared/folder-categories";
import { baseDir, expandHome, homeDir, macHome } from "../shared/local-config";

export type Edit = { ok: true; list: Category[] } | { ok: false; error: string };

function nameTaken(list: readonly Category[], name: string, except?: string): boolean {
  const lower = name.toLowerCase();
  return list.some((item) => item.id !== except && item.name.toLowerCase() === lower);
}

export function addCategory(list: readonly Category[], raw: string, random?: () => string): Edit {
  const name = cleanCategoryName(raw);
  if (!name) return { ok: false, error: "Type a name first." };
  if (nameTaken(list, name)) return { ok: false, error: "There is already a category with that name." };
  if (list.length >= CATEGORIES_MAX) return { ok: false, error: "At most " + CATEGORIES_MAX + " categories." };
  const id = newCategoryId(name, list.map((item) => item.id), random);
  const category: Category = { id, name, rules: [] };
  // New categories go above General, which stays the last fallback.
  const at = list.findIndex((item) => item.id === GENERAL_ID);
  const next = [...list];
  next.splice(at < 0 ? next.length : at, 0, category);
  return { ok: true, list: next };
}

// Renaming keeps the id, so the sessions picked into it stay there.
export function renameCategory(list: readonly Category[], id: string, raw: string): Edit {
  const name = cleanCategoryName(raw);
  if (!name) return { ok: false, error: "A category needs a name." };
  if (!list.some((item) => item.id === id)) return { ok: false, error: "That category is gone." };
  if (nameTaken(list, name, id)) return { ok: false, error: "There is already a category with that name." };
  return { ok: true, list: list.map((item) => (item.id === id ? { ...item, name } : item)) };
}

// Its sessions fall back to the folder rules or General (the stored picks simply stop counting).
export function deleteCategory(list: readonly Category[], id: string): Edit {
  if (id === GENERAL_ID) return { ok: false, error: "General is the fallback and cannot be deleted." };
  return { ok: true, list: list.filter((item) => item.id !== id) };
}

// A typed folder rule: a path relative to the root ("clients/client-a"), or a full path; "~/" means
// the home of the second computer when there is one, else this computer's home.
export function ruleInput(raw: string): { ok: true; rule: string } | { ok: false; error: string } {
  const value = raw.trim();
  if (!value) return { ok: false, error: "Type a folder first." };
  const expanded = expandHome(value, macHome() ?? homeDir());
  const rule = cleanRule(expanded);
  if (!rule) return { ok: false, error: "That folder is not valid. Use e.g. clients/client-a or a full path." };
  return { ok: true, rule };
}

export function addRule(list: readonly Category[], id: string, raw: string): Edit {
  if (id === GENERAL_ID) return { ok: false, error: "General needs no folders: it takes everything else." };
  const category = list.find((item) => item.id === id);
  if (!category) return { ok: false, error: "That category is gone." };
  const parsed = ruleInput(raw);
  if (!parsed.ok) return parsed;
  if (category.rules.includes(parsed.rule)) return { ok: false, error: "That folder is already there." };
  if (category.rules.length >= RULES_MAX) return { ok: false, error: "At most " + RULES_MAX + " folders per category." };
  return { ok: true, list: list.map((item) => (item.id === id ? { ...item, rules: [...item.rules, parsed.rule] } : item)) };
}

export function removeRule(list: readonly Category[], id: string, rule: string): Edit {
  return {
    ok: true,
    list: list.map((item) => (item.id === id ? { ...item, rules: item.rules.filter((other) => other !== rule) } : item)),
  };
}

// ---- K5: project-folder categories in the settings ----

export type FolderEdit = { ok: true; folders: FolderOverrides } | { ok: false; error: string };

function withOverride(folders: FolderOverrides, id: string, patch: { name?: string | null; off?: boolean }): FolderOverrides {
  const entry = { ...(folders[id] ?? {}) };
  if (patch.name !== undefined) {
    if (patch.name === null) delete entry.name;
    else entry.name = patch.name;
  }
  if (patch.off !== undefined) {
    if (patch.off) entry.off = true;
    else delete entry.off;
  }
  const next = { ...folders };
  if (entry.name || entry.off) next[id] = entry;
  else delete next[id];
  return next;
}

// Another name for a folder category. Empty, or its own folder name, goes back to the folder name.
// A name of a category in the list joins that category; a name another folder category already
// shows is refused (`others`: the names shown by the other folder categories).
export function renameFolderCategory(folders: FolderOverrides, id: string, raw: string, others: readonly string[] = []): FolderEdit {
  const name = cleanCategoryName(raw);
  if (!name || name === folderDisplayName(id)) return { ok: true, folders: withOverride(folders, id, { name: null }) };
  if (others.some((other) => other.toLowerCase() === name.toLowerCase()))
    return { ok: false, error: "Another folder category already has that name." };
  return { ok: true, folders: withOverride(folders, id, { name }) };
}

// Off: its sessions fall through to Haiku's pick (new sessions) or General.
export function switchFolderCategory(folders: FolderOverrides, id: string, on: boolean): FolderOverrides {
  return withOverride(folders, id, { off: !on });
}

export function resetFolderCategory(folders: FolderOverrides, id: string): FolderOverrides {
  const next = { ...folders };
  delete next[id];
  return next;
}

// The project-folder category a session's folder stands for when no folder rule of the list takes
// it (on or off), else null. Counted per id for the settings.
export function folderCandidate(cwd: string | null | undefined, list: readonly Category[]): string | null {
  if (ruleCategory(cwd, list)) return null;
  return projectFolderOf(cwd)?.id ?? null;
}

export interface FolderItem {
  id: string;
  /** The name made from the folder. */
  folderName: string;
  /** The name shown (the user's, else the folder name). */
  name: string;
  off: boolean;
  count: number;
  /** Set when the name is one of the list, so the folder's sessions go to that category. */
  joins: string | null;
  changed: boolean;
}

// The folder categories in the settings: every one with sessions now, and every one the user
// changed (also without sessions, so it can be switched back on). Sorted by folder name.
export function folderItems(list: readonly Category[], folders: FolderOverrides, counts: ReadonlyMap<string, number>): FolderItem[] {
  const ids = new Set<string>([...counts.keys(), ...Object.keys(folders)]);
  const items: FolderItem[] = [];
  for (const id of ids) {
    const override = folders[id];
    const folderName = folderDisplayName(id);
    const name = override?.name ?? folderName;
    const shown = override?.off ? null : categoryById(id, list, folders);
    items.push({
      id,
      folderName,
      name,
      off: Boolean(override?.off),
      count: counts.get(id) ?? 0,
      joins: shown && shown.id !== id ? shown.name : null,
      changed: Boolean(override),
    });
  }
  return items.sort((a, b) => a.folderName.localeCompare(b.folderName));
}

// ---- K6: "+ New…" in a row's category list ----

// The folder rule a category made from a row gets: the session's project folder (K5), else its
// own folder. None for the root folder itself, a bare container folder (clients/, projects/), the
// second computer's home, folders elsewhere, and folders a rule of the list already takes.
export function rowRule(cwd: string | null | undefined, list: readonly Category[]): string | null {
  const path = normalCwd(cwd);
  if (!path || ruleCategory(path, list)) return null;
  const folder = projectFolderOf(path);
  if (folder) return folder.rule;
  const base = baseDir();
  if (base && path.startsWith(base + "/")) {
    const relative = path.slice(base.length + 1);
    if (CONTAINER_FOLDERS.includes(relative)) return null;
    return cleanRule(relative);
  }
  const mac = macHome();
  if (mac && path.startsWith(mac + "/")) return cleanRule(path);
  return null;
}

export type RowNew =
  | { kind: "ignore" }
  | { kind: "error"; error: string }
  | { kind: "existing"; id: string }
  | { kind: "new"; id: string; list: Category[] };

// Typed name → the category the session goes into. An existing name (case ignored), in the list or
// among the folder categories in play, is reused; otherwise a new category goes into the list
// (above General), with the session's folder as its rule (see rowRule).
export function newFromRow(
  list: readonly Category[],
  inPlay: readonly Category[],
  raw: string,
  cwd: string | null | undefined,
  random?: () => string,
): RowNew {
  const name = cleanCategoryName(raw);
  if (!name) return { kind: "ignore" };
  const lower = name.toLowerCase();
  const found = list.find((item) => item.name.toLowerCase() === lower) ?? inPlay.find((item) => item.name.toLowerCase() === lower);
  if (found) return { kind: "existing", id: found.id };
  const added = addCategory(list, name, random);
  if (!added.ok) return { kind: "error", error: added.error };
  const category = added.list.find((item) => !list.some((other) => other.id === item.id));
  if (!category) return { kind: "error", error: "Could not add the category." };
  const rule = rowRule(cwd, list);
  const next = rule ? added.list.map((item) => (item.id === category.id ? { ...item, rules: [rule] } : item)) : added.list;
  return { kind: "new", id: category.id, list: next };
}
