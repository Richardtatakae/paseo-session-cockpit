// N7/N8: keeps the note pane next to the chat on screen in the shared state (open / closed).
// Open: the note sits left of the chat in every workspace that comes on screen. Closed: no note
// pane anywhere (closed where it is still open when that workspace comes on screen). A note tab
// The user closes by hand turns the state to closed; it does not come back by itself.
// Pure logic over the layout handle, so it runs in tests without the app.
import { RETRY_MS, applyPlan, isNoteTab, planNote, type WorkspaceLayoutLike } from "./notes-model";
import type { ModeStore } from "./notes-mode";

export interface KeeperDeps {
  // The chat on screen and its workspace, or null.
  focused(): { agentId: string; workspaceId: string } | null;
  layout(workspaceId: string): WorkspaceLayoutLike | null;
  mode: ModeStore;
  now?: () => number;
  log?: (message: string) => void;
}

// Called on every tick and on every change of the shared state.
export function createNoteKeeper(deps: KeeperDeps) {
  // Workspaces where the note tab is known to be open (seen, or opened by us).
  const seen = new Set<string>();
  const failedUntil = new Map<string, number>();
  // Workspaces where the note was closed once in the current closed period. Never asked again there:
  // a close the app turns into a question (or that the user cancels) must not repeat every tick.
  // value: the note's own pane, to remove once if the app leaves it empty; null when done/none.
  const closing = new Map<string, string | null>();
  const now = deps.now ?? (() => Date.now());
  const say = deps.log ?? (() => {});

  function tick(): void {
    const on = deps.focused();
    if (!on) return;
    const { agentId, workspaceId } = on;
    if ((failedUntil.get(workspaceId) ?? 0) > now()) return;
    const layout = deps.layout(workspaceId);
    if (!layout) return;
    let state;
    try {
      state = layout.get();
    } catch {
      return; // workspace not loaded yet
    }
    const mode = deps.mode.get();
    if (mode === "open") closing.clear();
    // Only an open state counts a note as seen: a note left over while closed must not later read as
    // "closed by hand" and flip the button straight back to closed.
    if (mode === "closed") seen.delete(workspaceId);
    else if (state.tabs.some(isNoteTab)) seen.add(workspaceId);
    if (mode === "closed" && closing.has(workspaceId)) {
      const emptyPane = closing.get(workspaceId);
      if (emptyPane && state.panes.some((p) => p.id === emptyPane && p.tabIds.length === 0)) {
        closing.set(workspaceId, null);
        try {
          layout.closePane(emptyPane);
        } catch (error) {
          say("could not remove the empty note pane: " + (error instanceof Error ? error.message : String(error)));
        }
      }
      return;
    }
    const plan = planNote({ state, agentId, mode, seen: seen.has(workspaceId) });
    if (plan.kind === "none") return;
    if (plan.kind === "closed-by-hand") {
      say("note closed by hand, state closed");
      seen.delete(workspaceId);
      deps.mode.set("closed");
      return;
    }
    if (plan.kind === "close") closing.set(workspaceId, plan.ownPane ? plan.paneId : null);
    if (applyPlan(layout, plan, say)) {
      if (plan.kind === "open") seen.add(workspaceId);
      else seen.delete(workspaceId);
      failedUntil.delete(workspaceId);
    } else {
      closing.delete(workspaceId);
      failedUntil.set(workspaceId, now() + RETRY_MS);
    }
  }

  return { tick, seen };
}
