// H4: goals per grade for the "One grade at a time" layout. A grade with an unfinished goal stays
// the shown grade, even when nothing in it waits and even when it has no sessions; the next grade
// only comes up when all its goals are done. A goal counts towards a number ("Outreaches 4 / 13",
// done at 13) or is a simple yes/no. Kept with the Cockpit settings on the server, so every device
// shows the same. No daily reset: a goal stays until it is removed.
import { z } from "zod";

export const GOAL_GRADES = ["A", "B", "C"] as const;
export type GoalGrade = (typeof GOAL_GRADES)[number];
export const GOAL_KINDS = ["number", "check"] as const;
export type GoalKind = (typeof GOAL_KINDS)[number];

export const GOALS_MAX = 30;
export const GOAL_TITLE_MAX = 80;
export const GOAL_NUMBER_MAX = 99999;
const GOAL_ID_MAX = 40;

export interface Goal {
  id: string;
  grade: GoalGrade;
  title: string;
  kind: GoalKind;
  /** Number goals: the number to reach (at least 1). */
  target: number;
  /** Number goals: how many so far. */
  count: number;
  /** Yes/no goals: ticked. */
  done: boolean;
}

// Line breaks and control characters become spaces, runs of spaces collapse, trimmed and cut.
// Null when nothing is left.
export function cleanGoalTitle(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const flat = raw
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const cut = Array.from(flat).slice(0, GOAL_TITLE_MAX).join("").trim();
  return cut || null;
}

// A whole number between `min` and GOAL_NUMBER_MAX; anything else gives null.
export function goalNumber(raw: unknown, min: number): number | null {
  const value = typeof raw === "string" ? (/^\s*\d+\s*$/.test(raw) ? Number(raw) : NaN) : raw;
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const whole = Math.floor(value);
  return Math.min(GOAL_NUMBER_MAX, Math.max(min, whole));
}

const goalSchema = z.object({
  id: z.string().min(1).max(GOAL_ID_MAX),
  grade: z.enum(GOAL_GRADES),
  title: z.preprocess((value) => cleanGoalTitle(value), z.string()),
  kind: z.enum(GOAL_KINDS),
  target: z.preprocess((value) => goalNumber(value, 1) ?? 1, z.number()),
  count: z.preprocess((value) => goalNumber(value, 0) ?? 0, z.number()),
  done: z.boolean().catch(false),
});

// Any input → a valid goal list. A bad goal is dropped on its own, the others stay; ids repeat
// only once; at most GOALS_MAX.
export const goalsSchema = z.preprocess((raw) => {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const goals: Goal[] = [];
  for (const item of raw) {
    const parsed = goalSchema.safeParse(item);
    if (!parsed.success || seen.has(parsed.data.id)) continue;
    seen.add(parsed.data.id);
    goals.push(parsed.data);
    if (goals.length === GOALS_MAX) break;
  }
  return goals;
}, z.array(goalSchema));

export function goalDone(goal: Goal): boolean {
  return goal.kind === "number" ? goal.count >= goal.target : goal.done;
}

// The grades that have at least one goal not done yet.
export function openGoalGrades(goals: readonly Goal[]): Set<GoalGrade> {
  return new Set(goals.filter((goal) => !goalDone(goal)).map((goal) => goal.grade));
}

export function goalsOf(goals: readonly Goal[], grade: string): Goal[] {
  return goals.filter((goal) => goal.grade === grade);
}

// ---------- changes; each returns a new list (the caller saves it) ----------

export function newGoalId(now: number = Date.now(), random: number = Math.random()): string {
  return "g" + now.toString(36) + Math.floor(random * 1e6).toString(36);
}

// The "+ Goal" form. Null when the title is empty or (for a number goal) the target is not a
// whole number of at least 1; the list is full → null too.
export function addGoal(
  goals: readonly Goal[],
  input: { grade: GoalGrade; title: string; kind: GoalKind; target?: string | number },
  id: string = newGoalId(),
): Goal[] | null {
  if (goals.length >= GOALS_MAX) return null;
  const title = cleanGoalTitle(input.title);
  if (!title) return null;
  const target = input.kind === "number" ? goalNumber(input.target ?? "", 1) : 1;
  if (target === null) return null;
  return [...goals, { id, grade: input.grade, title, kind: input.kind, target, count: 0, done: false }];
}

export function removeGoal(goals: readonly Goal[], id: string): Goal[] {
  return goals.filter((goal) => goal.id !== id);
}

// − and + (step -1 / +1) on a number goal; never below 0.
export function stepGoal(goals: readonly Goal[], id: string, step: number): Goal[] {
  return goals.map((goal) =>
    goal.id === id && goal.kind === "number"
      ? { ...goal, count: Math.min(GOAL_NUMBER_MAX, Math.max(0, goal.count + step)) }
      : goal,
  );
}

// The typed count. Not a whole number → no change.
export function setGoalCount(goals: readonly Goal[], id: string, raw: string): Goal[] {
  const count = goalNumber(raw, 0);
  if (count === null) return [...goals];
  return goals.map((goal) => (goal.id === id && goal.kind === "number" ? { ...goal, count } : goal));
}

// The tick box of a yes/no goal.
export function toggleGoal(goals: readonly Goal[], id: string): Goal[] {
  return goals.map((goal) => (goal.id === id && goal.kind === "check" ? { ...goal, done: !goal.done } : goal));
}
