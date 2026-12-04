import { z } from "zod";
import { categoriesSchema, type Categories } from "./categories";
import { goalsSchema, type Goal } from "./goals";

// Cockpit settings, stored once on the server so every device shows the same list.
// `look` is how the list is drawn; `behaviour` is how the list and the launcher act;
// `categories` is the category list with its folder rules (K1); `goals` are the grade goals of
// the "One grade at a time" layout (H4).
// Every field falls back to its default on its own, so one bad value never resets the rest.

export const SETTINGS_VERSION = 1;

export const HEX_COLOR = /^#[0-9a-f]{6}$/;

// "auto" keeps today's theme-aware band colours (amber / blue / grey, tuned for light and dark).
export const bandColorSchema = z.union([z.literal("auto"), z.string().regex(HEX_COLOR)]);
// "theme" uses the theme's accent colour, the look of the grade boxes before settings existed.
export const gradeColorSchema = z.union([z.literal("theme"), z.string().regex(HEX_COLOR)]);

export const SIZES = ["small", "medium", "large"] as const;
export const SHAPES = ["square", "rounded", "pill"] as const;
export const SPACINGS = ["compact", "comfortable"] as const;
// G3: a status bar runs the full width of the list, or is only as wide as its text (a pill).
export const BAND_WIDTHS = ["full", "text"] as const;
export type BandWidth = (typeof BAND_WIDTHS)[number];
export type Size = (typeof SIZES)[number];
export type Shape = (typeof SHAPES)[number];
export type Spacing = (typeof SPACINGS)[number];

export const DEFAULT_GRADE_COLORS = { A: "#dc2626", B: "#f59e0b", C: "#6b7280" } as const;

export const DEFAULT_LOOK = {
  bandColor: { waiting: "auto", working: "auto", parked: "auto" },
  bandShape: "rounded",
  bandWidth: "full",
  bandText: "medium",
  rowText: "medium",
  spacing: "comfortable",
  gradeColor: { ...DEFAULT_GRADE_COLORS },
  row: { folder: true, computer: true, agent: true, waitingTime: true, reason: true },
  countLine: false,
} as const;

function lowerHex(value: unknown): unknown {
  return typeof value === "string" ? value.trim().toLowerCase() : value;
}

const bandColor = (fallback: string) => z.preprocess(lowerHex, bandColorSchema).catch(fallback);
const gradeColor = (fallback: string) => z.preprocess(lowerHex, gradeColorSchema).catch(fallback);
const flag = (fallback: boolean) => z.boolean().catch(fallback);

export const lookSchema = z.object({
  bandColor: z
    .object({
      waiting: bandColor(DEFAULT_LOOK.bandColor.waiting),
      working: bandColor(DEFAULT_LOOK.bandColor.working),
      // Parked section (added later): a stored file without it simply gets the default.
      parked: bandColor(DEFAULT_LOOK.bandColor.parked),
    })
    .catch(() => ({ ...DEFAULT_LOOK.bandColor })),
  bandShape: z.enum(SHAPES).catch(DEFAULT_LOOK.bandShape),
  // G3: "Status bars: Full width / Pills". Added later: older files get full width.
  bandWidth: z.enum(BAND_WIDTHS).catch(DEFAULT_LOOK.bandWidth),
  bandText: z.enum(SIZES).catch(DEFAULT_LOOK.bandText),
  rowText: z.enum(SIZES).catch(DEFAULT_LOOK.rowText),
  spacing: z.enum(SPACINGS).catch(DEFAULT_LOOK.spacing),
  gradeColor: z
    .object({
      A: gradeColor(DEFAULT_GRADE_COLORS.A),
      B: gradeColor(DEFAULT_GRADE_COLORS.B),
      C: gradeColor(DEFAULT_GRADE_COLORS.C),
    })
    .catch(() => ({ ...DEFAULT_GRADE_COLORS })),
  row: z
    .object({
      folder: flag(true),
      computer: flag(true),
      // Which agent runs the session (Claude, Codex, ...). Added later: older files get it on.
      agent: flag(true),
      waitingTime: flag(true),
      reason: flag(true),
    })
    .catch(() => ({ ...DEFAULT_LOOK.row })),
  // F7: a separate "N waiting" line above the bands. The band already shows the count.
  countLine: flag(DEFAULT_LOOK.countLine),
});
export type Look = z.infer<typeof lookSchema>;

// Behaviour settings F1–F6: how the list and the launcher act.
export const WAITING_ORDERS = ["grade", "longest", "newest"] as const;
export const COMPUTER_FILTERS = ["both", "server", "mac"] as const;
export const START_HOSTS = ["last", "server", "mac"] as const;
// G1: the list sorted by status first (Waiting / Working / Parked, today's view) or by grade
// first (A, B, C, No grade, each with its own status labels). H2: "oneGrade" shows only the
// highest grade with a waiting session, with a short overview of the others below.
export const LIST_LAYOUTS = ["status", "grade", "oneGrade"] as const;
export type ListLayout = (typeof LIST_LAYOUTS)[number];
export type WaitingOrder = (typeof WAITING_ORDERS)[number];
export type ComputerFilter = (typeof COMPUTER_FILTERS)[number];
export type StartHost = (typeof START_HOSTS)[number];

export const WARNING_MAX = 99;
export const FAVOURITES_MAX = 20;
export const FAVOURITE_LABEL_MAX = 60;
export const FAVOURITE_PATH_MAX = 500;

export interface Favourite {
  /** Absolute path on that computer. */
  path: string;
  /** Short name shown and matched in the launcher; empty means the folder's own name. */
  label: string;
}

export const DEFAULT_FAVOURITES: { server: readonly Favourite[]; mac: readonly Favourite[] } = {
  server: [],
  mac: [],
};

export const DEFAULT_BEHAVIOUR = {
  listLayout: "status",
  waitingOrder: "grade",
  showWorking: true,
  foldOnClick: true,
  computers: "both",
  gradeKeys: true,
  newKey: true,
  parkKey: true,
  waitingWarning: 5,
  startHost: "last",
  shortNames: true,
} as const;

// N3: short automatic names apply only to sessions created at or after this moment. The code
// default is the moment the feature was first deployed, so sessions that existed before keep
// their names. Switching the feature on stores "now" here.
export const SHORT_NAMES_DEFAULT_SINCE = "2026-11-29T01:15:00.000Z";

function isoTime(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 40) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

// A full path: starts with "/", no control characters, no "..", no trailing slash.
export function cleanFavouritePath(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let value = raw.trim().replace(/\/{2,}/g, "/");
  while (value.length > 1 && value.endsWith("/")) value = value.slice(0, -1);
  if (!value.startsWith("/") || value.length > FAVOURITE_PATH_MAX) return null;
  if (/[\u0000-\u001f\u007f]/.test(value)) return null;
  if (value.split("/").some((segment) => segment === ".." || segment === ".")) return null;
  return value;
}

function cleanLabel(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, FAVOURITE_LABEL_MAX);
}

// Keeps the good entries of a list in their order, drops bad ones and repeated paths.
export function cleanFavourites(raw: unknown): Favourite[] | null {
  if (!Array.isArray(raw)) return null;
  const seen = new Set<string>();
  const out: Favourite[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const path = cleanFavouritePath((item as Record<string, unknown>).path);
    if (!path || seen.has(path)) continue;
    seen.add(path);
    out.push({ path, label: cleanLabel((item as Record<string, unknown>).label) });
    if (out.length >= FAVOURITES_MAX) break;
  }
  return out;
}

const favouriteItem = z.object({ path: z.string(), label: z.string() });
const favouriteList = (fallback: readonly Favourite[]) =>
  z
    .preprocess((value) => cleanFavourites(value) ?? undefined, z.array(favouriteItem))
    .catch(() => fallback.map((item) => ({ ...item })));

export const behaviourSchema = z.object({
  // G1. Added later: older files get "status".
  listLayout: z.enum(LIST_LAYOUTS).catch(DEFAULT_BEHAVIOUR.listLayout),
  // F1
  waitingOrder: z.enum(WAITING_ORDERS).catch(DEFAULT_BEHAVIOUR.waitingOrder),
  // F2
  showWorking: flag(DEFAULT_BEHAVIOUR.showWorking),
  foldOnClick: flag(DEFAULT_BEHAVIOUR.foldOnClick),
  computers: z.enum(COMPUTER_FILTERS).catch(DEFAULT_BEHAVIOUR.computers),
  // F3
  gradeKeys: flag(DEFAULT_BEHAVIOUR.gradeKeys),
  newKey: flag(DEFAULT_BEHAVIOUR.newKey),
  // L9: key w parks / un-parks the row under the mouse.
  parkKey: flag(DEFAULT_BEHAVIOUR.parkKey),
  // F4: the Waiting band turns red above this many waiting sessions; 0 switches it off.
  waitingWarning: z.number().int().min(0).max(WARNING_MAX).catch(DEFAULT_BEHAVIOUR.waitingWarning),
  // F5
  favourites: z
    .object({
      server: favouriteList(DEFAULT_FAVOURITES.server),
      mac: favouriteList(DEFAULT_FAVOURITES.mac),
    })
    .catch(() => ({
      server: DEFAULT_FAVOURITES.server.map((item) => ({ ...item })),
      mac: DEFAULT_FAVOURITES.mac.map((item) => ({ ...item })),
    })),
  // F6
  startHost: z.enum(START_HOSTS).catch(DEFAULT_BEHAVIOUR.startHost),
  // N3: short automatic names for new sessions, and since when.
  shortNames: flag(DEFAULT_BEHAVIOUR.shortNames),
  shortNamesSince: z.preprocess(isoTime, z.string()).catch(SHORT_NAMES_DEFAULT_SINCE),
});
export type Behaviour = z.infer<typeof behaviourSchema>;

export const settingsSchema = z.object({
  version: z.number(),
  look: lookSchema,
  behaviour: behaviourSchema,
  categories: categoriesSchema,
  goals: goalsSchema,
});
export type CockpitSettings = z.infer<typeof settingsSchema>;

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

// Any input → a complete, valid settings object. Missing or bad parts take their defaults.
export function normalizeSettings(raw: unknown): CockpitSettings {
  const source = asObject(raw);
  return {
    version: SETTINGS_VERSION,
    look: lookSchema.parse(asObject(source.look)),
    behaviour: behaviourSchema.parse(asObject(source.behaviour)),
    categories: categoriesSchema.parse(asObject(source.categories)),
    goals: goalsSchema.parse(source.goals) as Goal[],
  };
}

export function defaultSettings(): CockpitSettings {
  return normalizeSettings({});
}

export function defaultLook(): Look {
  return defaultSettings().look;
}

export function defaultCategorySettings(): Categories {
  return defaultSettings().categories;
}

export function defaultBehaviour(): Behaviour {
  return defaultSettings().behaviour;
}

// N3: switching short names on stores "now" as the start, so sessions created while it was off
// (or before) are never renamed. Switching off keeps the start as it was.
export function switchShortNames(current: Behaviour, on: boolean, now: Date = new Date()): Behaviour {
  if (on === current.shortNames) return current;
  return on ? { ...current, shortNames: true, shortNamesSince: now.toISOString() } : { ...current, shortNames: false };
}

// "Reset behaviour to default": the defaults, with short names on. If they were on already the
// start stays; if they were off, the reset counts as switching them on (start = now).
export function resetBehaviour(current: Behaviour, now: Date = new Date()): Behaviour {
  const fresh = defaultBehaviour();
  return { ...fresh, shortNamesSince: current.shortNames ? current.shortNamesSince : now.toISOString() };
}

// A change sent by the app: each given section replaces the stored one field by field. The goal
// list is replaced as a whole.
export function mergeSettings(
  current: CockpitSettings,
  patch: { look?: unknown; behaviour?: unknown; categories?: unknown; goals?: unknown },
): CockpitSettings {
  return normalizeSettings({
    look: patch.look === undefined ? current.look : { ...current.look, ...asObject(patch.look) },
    behaviour:
      patch.behaviour === undefined ? current.behaviour : { ...current.behaviour, ...asObject(patch.behaviour) },
    categories:
      patch.categories === undefined ? current.categories : { ...current.categories, ...asObject(patch.categories) },
    goals: patch.goals === undefined ? current.goals : patch.goals,
  });
}
