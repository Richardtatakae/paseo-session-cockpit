// Focus switch: hide C sessions, or everything but A, so the user sees only what matters now.
// Pure rules only; the remembered state is in focus-store.ts.
import type { Grade } from "../shared/contracts";

export type Focus = "all" | "hideC" | "aOnly";

export const FOCUS_OPTIONS: readonly (readonly [Focus, string])[] = [
  ["all", "All"],
  ["hideC", "Hide C"],
  ["aOnly", "A only"],
];

export function isFocus(value: unknown): value is Focus {
  return value === "all" || value === "hideC" || value === "aOnly";
}

// Is a session with this grade (null = ungraded) shown? "Hide C" keeps ungraded rows; "A only"
// hides them too.
export function focusShows(focus: Focus, grade: Grade | null): boolean {
  if (focus === "hideC") return grade !== "C";
  if (focus === "aOnly") return grade === "A";
  return true;
}

// How many of these grades the focus hides.
export function hiddenCount(focus: Focus, grades: readonly (Grade | null)[]): number {
  return grades.filter((grade) => !focusShows(focus, grade)).length;
}

export function focusLabel(focus: Focus): string {
  return FOCUS_OPTIONS.find(([value]) => value === focus)?.[1] ?? "All";
}

// The muted reminder line, e.g. "Focus: A only · 4 hidden". Null for "All".
export function focusLine(focus: Focus, hidden: number): string | null {
  return filterLine(focus, null, hidden);
}

// K3: the same line with a chosen category chip too, e.g. "Focus: A only · Client A · 4 hidden" or
// "Focus: Client A · 2 hidden". Null when neither filter is on.
export function filterLine(focus: Focus, category: string | null, hidden: number): string | null {
  const parts: string[] = [];
  if (focus !== "all") parts.push(focusLabel(focus));
  if (category) parts.push(category);
  if (parts.length === 0) return null;
  return "Focus: " + parts.join(" · ") + " · " + hidden + " hidden";
}
