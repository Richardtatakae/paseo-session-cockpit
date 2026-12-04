// Grade groups: inside each section the rows sit in fixed groups, A first, then B, then C, then
// the sessions without a grade. A thin line separates two neighbouring groups that both have a
// visible row; there is no line above the first group, none below the last, and no label. Pure
// rules only; cockpit.tsx draws what these return. The focus switch, the category chip and the
// computer filter have already run before anything here: groups and lines come from the rows
// that are on screen.
import type { Grade } from "../shared/contracts";

export type GradeGroup = Grade | "none";

// The fixed order of the groups.
export const GRADE_GROUPS: readonly GradeGroup[] = ["A", "B", "C", "none"];

export function groupOf(grade: Grade | null): GradeGroup {
  return grade ?? "none";
}

// One entry of a section, in the order it is drawn: a row (live or kept) or a thin line.
export type SectionEntry<Live, Kept> =
  | { kind: "live"; key: string; item: Live }
  | { kind: "kept"; key: string; item: Kept }
  | { kind: "line"; key: string };

// `live` are the query's groups (key = group name, items in the section's own order); `kept` are
// the rows of computers that are not connected, in the section's own order. Inside a group the
// live rows come first, then the kept rows, each in the order they came in. Groups with no row
// are left out, so a line only ever stands between two groups that have something to show.
// A group key that is not a known group counts as "none".
export function sectionEntries<Live, Kept>(
  live: readonly { key: string; items: readonly Live[] }[],
  kept: readonly Kept[],
  liveKey: (item: Live) => string,
  keptKey: (item: Kept) => string,
  keptGrade: (item: Kept) => Grade | null,
): SectionEntry<Live, Kept>[] {
  const known = (key: string): GradeGroup => (GRADE_GROUPS.includes(key as GradeGroup) ? (key as GradeGroup) : "none");
  const entries: SectionEntry<Live, Kept>[] = [];
  for (const group of GRADE_GROUPS) {
    const rows: SectionEntry<Live, Kept>[] = [];
    for (const part of live) {
      if (known(part.key) !== group) continue;
      for (const item of part.items) rows.push({ kind: "live", key: liveKey(item), item });
    }
    for (const item of kept) {
      if (groupOf(keptGrade(item)) === group) rows.push({ kind: "kept", key: "kept:" + keptKey(item), item });
    }
    if (rows.length === 0) continue;
    if (entries.length > 0) entries.push({ kind: "line", key: "line:" + group });
    entries.push(...rows);
  }
  return entries;
}

// How many rows a section shows (lines do not count).
export function rowCount(entries: readonly { kind: string }[]): number {
  return entries.filter((entry) => entry.kind !== "line").length;
}

// The keys of the rows, top to bottom, as they are drawn. Anything that walks the list by
// keyboard has to use this order, not the order the query returns.
export function visibleKeys(entries: readonly { kind: string; key: string }[]): string[] {
  return entries.filter((entry) => entry.kind !== "line").map((entry) => entry.key);
}

// ---------- G2: the "By grade" layout ----------

// What the grade headings say.
export const GRADE_LABELS: Readonly<Record<GradeGroup, string>> = { A: "A", B: "B", C: "C", none: "No grade" };

export type StatusName = "waiting" | "working" | "parked";

// One status label under a grade heading, with the rows of that grade in that status.
export interface StatusPart<Live, Kept> {
  section: StatusName;
  rows: SectionEntry<Live, Kept>[];
}

// One grade heading with its status labels. `count` is every row of the grade, also while folded.
export interface GradeBlock<Live, Kept> {
  grade: GradeGroup;
  count: number;
  folded: boolean;
  parts: StatusPart<Live, Kept>[];
}

// The list by grade: A, B, C, No grade; under each, the sections in the order given (Waiting for
// you, Working, Parked; the caller leaves Working out when it is switched off). `live` and `kept`
// are the same inputs as for sectionEntries, already filtered by focus, chip and computer.
// A grade with no row is left out; a status label with no row is left out, except in the grade
// named by `openIn` (the grade of the row being dragged), so it can be dropped on any label of
// its own grade.
export function gradeBlocks<Live, Kept>(
  sections: readonly {
    section: StatusName;
    live: readonly { key: string; items: readonly Live[] }[];
    kept: readonly Kept[];
  }[],
  liveKey: (item: Live) => string,
  keptKey: (item: Kept) => string,
  keptGrade: (item: Kept) => Grade | null,
  options: { folded?: Partial<Record<GradeGroup, boolean>>; openIn?: GradeGroup | null } = {},
): GradeBlock<Live, Kept>[] {
  const known = (key: string): GradeGroup => (GRADE_GROUPS.includes(key as GradeGroup) ? (key as GradeGroup) : "none");
  const blocks: GradeBlock<Live, Kept>[] = [];
  for (const grade of GRADE_GROUPS) {
    const parts: StatusPart<Live, Kept>[] = [];
    let count = 0;
    for (const { section, live, kept } of sections) {
      const rows: SectionEntry<Live, Kept>[] = [];
      for (const part of live) {
        if (known(part.key) !== grade) continue;
        for (const item of part.items) rows.push({ kind: "live", key: liveKey(item), item });
      }
      for (const item of kept) {
        if (groupOf(keptGrade(item)) === grade) rows.push({ kind: "kept", key: "kept:" + keptKey(item), item });
      }
      count += rows.length;
      if (rows.length > 0 || options.openIn === grade) parts.push({ section, rows });
    }
    if (count === 0) continue;
    blocks.push({ grade, count, folded: options.folded?.[grade] === true, parts });
  }
  return blocks;
}

// The keys of the rows, top to bottom, as the "By grade" layout draws them (folded grades show
// none).
export function gradeVisibleKeys(blocks: readonly GradeBlock<unknown, unknown>[]): string[] {
  return blocks.flatMap((block) => (block.folded ? [] : block.parts.flatMap((part) => part.rows.map((row) => row.key))));
}

// A dragged row may only be dropped on a status label of its own grade: a drop changes the status,
// never the grade (that stays with the grade boxes on the row).
export function gradeDropAllowed(target: GradeGroup, rowGrade: Grade | null): boolean {
  return groupOf(rowGrade) === target;
}

// ---------- H2: the "One grade at a time" layout ----------

// One short line in the overview under the active grade.
export interface OverviewItem<Live, Kept> {
  status: StatusName;
  entry: SectionEntry<Live, Kept>;
}

// The sessions of one other grade in the overview, waiting first, then working, then parked.
export interface OverviewGroup<Live, Kept> {
  grade: GradeGroup;
  items: OverviewItem<Live, Kept>[];
}

export interface GradeFocus<Live, Kept> {
  /** The grade shown in full: the highest grade with a waiting session, else the highest grade
   *  with any session. Null when no grade has a session. */
  active: GradeBlock<Live, Kept> | null;
  /** No session waits in any grade (the chip and the focus switch applied). */
  nothingWaiting: boolean;
  /** Every other grade with sessions, A → B → C → No grade. */
  overview: OverviewGroup<Live, Kept>[];
}

function waitingIn(block: GradeBlock<unknown, unknown>): number {
  return block.parts.find((part) => part.section === "waiting")?.rows.length ?? 0;
}

// The grade "One grade at a time" shows: the first grade, A → B → C → No grade, that has a session
// in Waiting or (H4) a goal not done yet. When neither exists anywhere: the first grade that has
// any session. Null when empty. It is worked out fresh from the list on every change, so a higher
// grade whose session starts waiting again takes over at once, and a grade whose sessions all work
// or are parked (and whose goals are all done) hands over to the next one.
export function activeGrade(
  blocks: readonly GradeBlock<unknown, unknown>[],
  goalGrades: ReadonlySet<GradeGroup> = new Set(),
): GradeGroup | null {
  for (const grade of GRADE_GROUPS) {
    const block = blocks.find((item) => item.grade === grade);
    if (goalGrades.has(grade) || (block && waitingIn(block) > 0)) return grade;
  }
  return blocks[0]?.grade ?? null;
}

// Splits the "By grade" blocks (made without folds) into the active grade, drawn in full and never
// folded, and the short overview of all other grades. The category chip, the focus switch and the
// computer filter have already run on the blocks, so they narrow both parts. A grade held by an
// open goal (H4) is active even with no session: then it comes as an empty block.
export function gradeFocus<Live, Kept>(
  blocks: readonly GradeBlock<Live, Kept>[],
  goalGrades: ReadonlySet<GradeGroup> = new Set(),
): GradeFocus<Live, Kept> {
  const grade = activeGrade(blocks, goalGrades);
  const found = blocks.find((block) => block.grade === grade);
  const active = found ? { ...found, folded: false } : grade ? { grade, count: 0, folded: false, parts: [] } : null;
  const overview: OverviewGroup<Live, Kept>[] = [];
  for (const block of blocks) {
    if (block.grade === grade) continue;
    const items: OverviewItem<Live, Kept>[] = [];
    for (const part of block.parts) {
      for (const entry of part.rows) if (entry.kind !== "line") items.push({ status: part.section, entry });
    }
    if (items.length > 0) overview.push({ grade: block.grade, items });
  }
  return { active, nothingWaiting: blocks.every((block) => waitingIn(block) === 0), overview };
}

// H2b: how many sessions the folded overview line counts.
export function overviewCount(focus: Pick<GradeFocus<unknown, unknown>, "overview">): number {
  return focus.overview.reduce((sum, group) => sum + group.items.length, 0);
}
