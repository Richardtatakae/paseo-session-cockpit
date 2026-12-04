// K4: the category tag on a row and the list it opens. Pure, so node can test it. Picking writes
// The user's own pick next to whatever the model picked (see withHandPick), so "Automatic" goes
// back to the folder rule or the model's pick without asking the model again.
import {
  CATEGORY_KEY,
  categoryOf,
  storedCategory,
  withHandPick,
  type Category,
  type FolderOverrides,
  type SessionCategory,
} from "../shared/categories";

type Agent = { cwd?: string | null; metadata?: Record<string, unknown> | null };

export interface PickOption {
  /** Null is "Automatic". */
  id: string | null;
  label: string;
  selected: boolean;
}

// What the session would get without a hand pick.
export function automaticCategory(agent: Agent, list: readonly Category[], folders: FolderOverrides = {}): SessionCategory {
  const stored = storedCategory(agent.metadata);
  if (!stored?.hand) return categoryOf(agent, list, folders);
  const rest = withHandPick(stored, null);
  return categoryOf({ cwd: agent.cwd, metadata: { [CATEGORY_KEY]: rest } }, list, folders);
}

// "Automatic (Client A)", then every category in `list` (the categories in play, K5: the list plus
// the folder categories that have sessions). The current choice is marked: the user's pick, or
// Automatic when there is none (or the picked category was deleted).
export function pickOptions(agent: Agent, list: readonly Category[], folders: FolderOverrides = {}): PickOption[] {
  const current = categoryOf(agent, list, folders);
  const hand = current.source === "hand" ? current.category.id : null;
  return [
    { id: null, label: "Automatic (" + automaticCategory(agent, list, folders).category.name + ")", selected: hand === null },
    ...list.map((item) => ({ id: item.id, label: item.name, selected: item.id === hand })),
  ];
}

// The metadata patch for a pick (only the category key, so grade, park and short name stay).
export function pickPatch(agent: Agent, id: string | null): Record<string, Record<string, unknown> | null> {
  return { [CATEGORY_KEY]: withHandPick(storedCategory(agent.metadata), id) };
}
