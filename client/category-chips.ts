// K3: the chip row under the focus switch. Pure rules only; the remembered chip is in
// category-store.ts. `null` stands for "All".
import type { Category } from "../shared/categories";
import type { Grade } from "../shared/contracts";
import { focusShows, type Focus } from "./focus";
import type { ListSection } from "./model";

export interface Chip {
  id: string | null;
  label: string;
  count: number;
  selected: boolean;
}

// The chosen chip, if its category still exists; else All.
export function effectiveChip(selected: string | null, list: readonly Category[]): string | null {
  return selected !== null && list.some((item) => item.id === selected) ? selected : null;
}

// Is a session of this category shown under the chosen chip?
export function chipShows(chip: string | null, categoryId: string): boolean {
  return chip === null || chip === categoryId;
}

// One click picks a category; a second click on it, or a click on All, shows everything.
export function nextChip(current: string | null, clicked: string | null): string | null {
  if (clicked === null || clicked === current) return null;
  return clicked;
}

// All (with the total), then the categories in list order that have sessions, each with its count.
// The chosen one stays even when its count drops to 0. K7: while a row is dragged (`all`), every
// category shows, also empty ones, so the row can be dropped on any of them.
export function chipList(
  list: readonly Category[],
  counts: ReadonlyMap<string, number>,
  chip: string | null,
  all = false,
): Chip[] {
  let total = 0;
  for (const value of counts.values()) total += value;
  const chips: Chip[] = [{ id: null, label: "All", count: total, selected: chip === null }];
  for (const category of list) {
    const count = counts.get(category.id) ?? 0;
    if (all || count > 0 || category.id === chip) chips.push({ id: category.id, label: category.name, count, selected: category.id === chip });
  }
  return chips;
}

// Both filters together: the focus switch (by grade) and the chosen chip (by category).
export function filterShows(focus: Focus, chip: string | null, grade: Grade | null, categoryId: string): boolean {
  return focusShows(focus, grade) && chipShows(chip, categoryId);
}

// Sections on screen: Waiting and Parked always, Working only when it is switched on.
export function sectionOnScreen(section: ListSection | null, showWorking: boolean): boolean {
  return section !== null && (section !== "working" || showWorking);
}

// Counts per category id from the query's groups.
export function chipCounts(groups: readonly { key: string; items: readonly unknown[] }[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const group of groups) counts.set(group.key, (counts.get(group.key) ?? 0) + group.items.length);
  return counts;
}

// K7: a chip takes a dropped row when it stands for a category ("All" does not).
export function chipTakesDrop(chip: Pick<Chip, "id">): chip is Chip & { id: string } {
  return chip.id !== null;
}
