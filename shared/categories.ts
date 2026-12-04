import { z } from "zod";
import { baseDir } from "./local-config";
import { folderDisplayName, isFolderCategoryId, normalCwd, projectFolderOf } from "./folder-categories";

// K1–K4: session categories. A category has a stable id (so renaming keeps its sessions), a name
// and folder rules. "General" is the fallback; it always exists and cannot be deleted.
//
// Folder rules are computed on the fly and never written to a session, so old sessions are sorted
// without any writes and a changed rule takes effect at once. Only two things are stored on a
// session (metadata key CATEGORY_KEY): the user's own pick ("hand") and the model's pick ("model").
//
// Order for a session: hand pick, then the best matching folder rule, then the project-folder
// category (K5, shared/folder-categories.ts), then the model pick, then General. A pick whose
// category was deleted (or whose folder category is switched off) counts as no pick.

// Metadata key on a session (shared/keys.ts). Its own top-level key, because a metadata write
// replaces a whole top-level value; grade, park and short name must survive.
import { CATEGORY_KEY } from "./keys";
export { CATEGORY_KEY };

export const GENERAL_ID = "general";
export const GENERAL_NAME = "General";
export const CATEGORIES_MAX = 30;
export const CATEGORY_NAME_MAX = 40;
export const RULES_MAX = 20;
export const RULE_MAX = 500;
const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;

// K2: the model picks a category only for sessions created at or after this moment (the moment the
// feature was deployed). Older sessions get folder rules or General, never a model call.
export const CATEGORIES_AUTO_SINCE = "2026-11-29T12:30:00.000Z";

export interface Category {
  id: string;
  name: string;
  /** Folder rules: relative to the root on the server ("clients/client-a"), or absolute ("/path/on/the/mac/..."). */
  rules: string[];
}

// A new install starts with General only. Project folders become categories by themselves (K5,
// shared/folder-categories.ts); more can be added in the settings.
export const DEFAULT_CATEGORIES: readonly Category[] = [{ id: GENERAL_ID, name: GENERAL_NAME, rules: [] }];

export function defaultCategories(): Category[] {
  return DEFAULT_CATEGORIES.map((item) => ({ ...item, rules: [...item.rules] }));
}

export function isCategoryId(value: unknown): value is string {
  return typeof value === "string" && ID_PATTERN.test(value);
}

// One line, single spaces, at most 40 characters. Null when nothing is left.
export function cleanCategoryName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const value = Array.from(raw.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ").replace(/\s+/g, " ").trim())
    .slice(0, CATEGORY_NAME_MAX)
    .join("")
    .trim();
  return value || null;
}

// A folder rule: an absolute path ("/path/on/the/mac/...") or a path relative to the root
// ("clients/client-a"). No "." or ".." parts, no control characters, no trailing slash.
export function cleanRule(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let value = raw.trim().replace(/\/{2,}/g, "/");
  while (value.startsWith("./")) value = value.slice(2);
  while (value.length > 1 && value.endsWith("/")) value = value.slice(0, -1);
  if (!value || value === "/" || value === "." || value.length > RULE_MAX) return null;
  if (value.startsWith("~")) return null;
  if (/[\u0000-\u001f\u007f]/.test(value)) return null;
  const parts = (value.startsWith("/") ? value.slice(1) : value).split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) return null;
  return value;
}

function cleanRules(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    const rule = cleanRule(item);
    if (rule && !out.includes(rule)) out.push(rule);
    if (out.length >= RULES_MAX) break;
  }
  return out;
}

// Keeps the good categories in their order. Drops bad ids, repeated ids and repeated names (names
// must differ, case ignored, so the model's answer is never ambiguous). General is always there,
// without rules; if it is missing it is added at the end. Null when the input is not a list.
export function cleanCategories(raw: unknown): Category[] | null {
  if (!Array.isArray(raw)) return null;
  const records = raw.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && !Array.isArray(item));
  const generalRecord = records.find((item) => item.id === GENERAL_ID);
  const general: Category = { id: GENERAL_ID, name: cleanCategoryName(generalRecord?.name) ?? GENERAL_NAME, rules: [] };
  const names = new Set<string>([general.name.toLowerCase()]);
  const ids = new Set<string>([GENERAL_ID]);
  const out: Category[] = [];
  let placed = false;
  for (const item of records) {
    if (item.id === GENERAL_ID) {
      if (!placed) out.push(general);
      placed = true;
      continue;
    }
    if (out.length - (placed ? 1 : 0) >= CATEGORIES_MAX - 1) continue;
    if (!isCategoryId(item.id) || ids.has(item.id)) continue;
    const name = cleanCategoryName(item.name);
    if (!name || names.has(name.toLowerCase())) continue;
    ids.add(item.id);
    names.add(name.toLowerCase());
    out.push({ id: item.id, name, rules: cleanRules(item.rules) });
  }
  if (!placed) out.push(general);
  return out;
}

// K5: the user's changes to the project-folder categories, by id: another name, or switched off.
// Only these are stored; the folder categories themselves are derived from the sessions.
export interface FolderOverride {
  name?: string;
  off?: boolean;
}
export type FolderOverrides = Record<string, FolderOverride>;
export const FOLDER_OVERRIDES_MAX = 100;

// Keeps good entries (folder ids, a clean name, off as true); drops the rest and empty ones.
export function cleanFolderOverrides(raw: unknown): FolderOverrides {
  const out: FolderOverrides = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  let count = 0;
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= FOLDER_OVERRIDES_MAX) break;
    if (!isFolderCategoryId(id) || !isCategoryId(id) || !value || typeof value !== "object") continue;
    const record = value as Record<string, unknown>;
    const entry: FolderOverride = {};
    const name = cleanCategoryName(record.name);
    if (name) entry.name = name;
    if (record.off === true) entry.off = true;
    if (!entry.name && !entry.off) continue;
    out[id] = entry;
    count += 1;
  }
  return out;
}

const categoryItem = z.object({ id: z.string(), name: z.string(), rules: z.array(z.string()) });
const folderOverrideItem = z.object({ name: z.string().optional(), off: z.boolean().optional() });

export const categoriesSchema = z.object({
  list: z
    .preprocess((value) => cleanCategories(value) ?? undefined, z.array(categoryItem))
    .catch(() => defaultCategories()),
  // K5. Added later: a stored file without it simply has no changes.
  folders: z.preprocess(cleanFolderOverrides, z.record(z.string(), folderOverrideItem)).catch(() => ({})),
});
export type Categories = z.infer<typeof categoriesSchema>;

// ---- Folder rules ----

const normalPath = normalCwd;

// The absolute path a rule stands for: relative rules count from the root (or the home folder when
// no root is set) of the computer the server part runs on.
export function ruleTarget(rule: string): string {
  if (rule.startsWith("/")) return rule;
  const base = baseDir();
  return base ? base + "/" + rule : "/" + rule;
}

// Whole path parts only: "clients/client-a" matches clients/client-a and clients/client-a/x, never
// clients/client-a-old.
export function ruleMatches(rule: string, cwd: string | null | undefined): boolean {
  const path = normalPath(cwd);
  if (!path) return false;
  const target = ruleTarget(rule);
  return path === target || path.startsWith(target + "/");
}

// The category whose rule fits the folder best (the longest, i.e. most specific, rule; on a tie
// the category higher in the list). Null when no rule fits.
export function ruleCategory(cwd: string | null | undefined, list: readonly Category[]): Category | null {
  let best: Category | null = null;
  let bestLength = -1;
  for (const category of list) {
    for (const rule of category.rules) {
      if (!ruleMatches(rule, cwd)) continue;
      const length = ruleTarget(rule).length;
      if (length > bestLength) {
        best = category;
        bestLength = length;
      }
    }
  }
  return best;
}

// ---- What is stored on a session ----

export type CategoryStep = "pending" | "done" | "failed";

export interface StoredCategory {
  /** the user's own pick (K4). */
  hand?: string;
  /** The model's pick (K2). */
  model?: string;
  /** The model step: started (pending), finished (done) or failed. Its presence means "asked". */
  step?: CategoryStep;
  /** Random id of the app running the model step. */
  by?: string;
  at?: string;
  attempts?: number;
  error?: string;
}

// The stored value, or null when there is none. Anything stored that is not readable still counts
// as "the model was asked" (step done), so a broken value never triggers a model call.
export function storedCategory(metadata: Record<string, unknown> | null | undefined): StoredCategory | null {
  const value = metadata?.[CATEGORY_KEY];
  if (value === undefined || value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) return { step: "done" };
  const record = value as Record<string, unknown>;
  const out: StoredCategory = {};
  if (isCategoryId(record.hand)) out.hand = record.hand;
  if (isCategoryId(record.model)) out.model = record.model;
  if (record.step === "pending" || record.step === "failed" || record.step === "done") out.step = record.step;
  else if (record.step !== undefined) out.step = "done";
  if (typeof record.by === "string") out.by = record.by;
  if (typeof record.at === "string") out.at = record.at;
  if (typeof record.attempts === "number" && Number.isFinite(record.attempts)) out.attempts = record.attempts;
  if (typeof record.error === "string") out.error = record.error;
  return out;
}

// A plain JSON copy for writing; empty fields left out. Null when nothing is left.
export function storedValue(value: StoredCategory): Record<string, unknown> | null {
  const out: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value)) if (field !== undefined) out[key] = field;
  return Object.keys(out).length ? out : null;
}

// K4: the user picks a category by hand (id), or "Automatic" (null) clears that pick. The model's
// pick and step are kept, so "Automatic" never causes a second model call.
export function withHandPick(current: StoredCategory | null, id: string | null): Record<string, unknown> | null {
  const next: StoredCategory = { ...(current ?? {}) };
  if (id === null) delete next.hand;
  else next.hand = id;
  return storedValue(next);
}

export type CategorySource = "hand" | "rule" | "folder" | "model" | "general";

export interface SessionCategory {
  category: Category;
  source: CategorySource;
}

export function generalOf(list: readonly Category[]): Category {
  return list.find((item) => item.id === GENERAL_ID) ?? { id: GENERAL_ID, name: GENERAL_NAME, rules: [] };
}

// K5: a project-folder category by id, with the user's name if one was given. Null when the id is not
// a folder id or the folder category is switched off.
export function folderCategory(id: string | null | undefined, folders: FolderOverrides = {}): Category | null {
  if (!isFolderCategoryId(id) || !isCategoryId(id)) return null;
  const override = folders[id];
  if (override?.off) return null;
  return { id, name: override?.name ?? folderDisplayName(id), rules: [] };
}

// The category for a stored or derived id: one from the list, else a folder category. A folder
// category named like one in the list (case ignored) is that list category, so a name is never
// shown twice.
export function categoryById(
  id: string | null | undefined,
  list: readonly Category[],
  folders: FolderOverrides = {},
): Category | null {
  if (!id) return null;
  const listed = list.find((item) => item.id === id);
  if (listed) return listed;
  const folder = folderCategory(id, folders);
  if (!folder) return null;
  const lower = folder.name.toLowerCase();
  return list.find((item) => item.name.toLowerCase() === lower) ?? folder;
}

// A session's category: hand pick, then folder rule, then project-folder category, then model
// pick, then General.
export function categoryOf(
  agent: { cwd?: string | null; metadata?: Record<string, unknown> | null },
  list: readonly Category[],
  folders: FolderOverrides = {},
): SessionCategory {
  const stored = storedCategory(agent.metadata);
  const hand = categoryById(stored?.hand, list, folders);
  if (hand) return { category: hand, source: "hand" };
  const rule = ruleCategory(agent.cwd, list);
  if (rule) return { category: rule, source: "rule" };
  const folder = categoryById(projectFolderOf(agent.cwd)?.id, list, folders);
  if (folder) return { category: folder, source: "folder" };
  const model = categoryById(stored?.model, list, folders);
  if (model) return { category: model, source: "model" };
  return { category: generalOf(list), source: "general" };
}

// K5: the categories to choose from right now: the list (General last), with the folder
// categories that currently have sessions put in before General, by name. Names stay unique.
export function categoriesInPlay(
  list: readonly Category[],
  folders: FolderOverrides,
  sessionCategoryIds: Iterable<string>,
): Category[] {
  const names = new Set(list.map((item) => item.name.toLowerCase()));
  const extra: Category[] = [];
  const seen = new Set<string>();
  for (const id of sessionCategoryIds) {
    if (seen.has(id) || list.some((item) => item.id === id)) continue;
    seen.add(id);
    const folder = folderCategory(id, folders);
    if (!folder || names.has(folder.name.toLowerCase())) continue;
    names.add(folder.name.toLowerCase());
    extra.push(folder);
  }
  extra.sort((a, b) => a.name.localeCompare(b.name));
  const general = generalOf(list);
  return [...list.filter((item) => item.id !== general.id), ...extra, general];
}

// K2: the model's answer → one of the listed names, or null. Only an exact name counts (case and
// surrounding spaces ignored); anything else means General.
export function matchCategoryAnswer(answer: unknown, names: readonly string[]): string | null {
  if (typeof answer !== "string") return null;
  const value = answer.trim().toLowerCase();
  if (!value) return null;
  return names.find((name) => name.trim().toLowerCase() === value) ?? null;
}

// The id for a matched name (from the server) in the current list; General when nothing matched.
export function categoryIdForName(name: string | null | undefined, list: readonly Category[]): string {
  if (name) {
    const found = list.find((item) => item.name.toLowerCase() === name.trim().toLowerCase());
    if (found) return found.id;
  }
  return generalOf(list).id;
}

// A new id for a category added on the settings page.
export function newCategoryId(name: string, taken: readonly string[], random: () => string = () => Math.random().toString(36).slice(2, 8)): string {
  const slug = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);
  // Folder ids (K5) are derived from folders; a list category never takes one.
  const base = !slug || !ID_PATTERN.test(slug) ? "category" : isFolderCategoryId(slug) ? "c-" + slug.slice(0, 22) : slug;
  if (!taken.includes(base) && base !== GENERAL_ID) return base;
  for (let i = 0; i < 20; i += 1) {
    const id = (base + "-" + random()).slice(0, 40).replace(/-+$/g, "");
    if (ID_PATTERN.test(id) && !taken.includes(id)) return id;
  }
  return "c-" + Date.now().toString(36);
}
