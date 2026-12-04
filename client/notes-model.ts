// N2/N6: the note panel's logic without React, so node tests can run it.
// - Placement: the 0.19 workspace layout API, when the app has it, puts the panel in a new pane LEFT
//   of the chat (start size 0.2) and the "Note" button closes it again. Older apps (0.18.x) have no
//   such API: the button opens the panel in the file panel ("explorer"), and the file panel's own
//   button hides it. Feature detection only, so the same code runs on both.
// - Which chat is on screen: the layout's focused tab (0.19) or the focused composer (0.18).
// - The editor: saves about 1 s after typing stops, reloads a note changed elsewhere while the user
//   is not typing, never drops typed text.
// The layout types below copy the shape of @getpaseo/plugin 0.19.0 (dist/client/workspace-layout.d.ts)
// so this file builds against the installed 0.18.1 kit too.
import { NOTES_PANEL_ID, NOTES_PANEL_QUALIFIED, type NoteVersion } from "../shared/notes";

export const AGENT_PANEL = "paseo/agent";
export const SPLIT_SIZE = 0.2;
export const SAVE_DELAY_MS = 1000;
export const TYPING_QUIET_MS = 2000;
export const POLL_MS = 3000;
export const RETRY_MS = 5000;

export type LayoutPlacement =
  | { type: "focused" }
  | { type: "pane"; paneId: string }
  | { type: "beside" }
  | { type: "split"; paneId: string; side: "left" | "right" | "top" | "bottom"; size?: number }
  | { type: "explorer" };

export interface LayoutTab {
  readonly id: string;
  readonly paneId: string | null;
  readonly panelId: string;
  readonly params: Readonly<Record<string, string | number>>;
}

export interface LayoutPane {
  readonly id: string;
  readonly kind: "main" | "explorer";
  readonly tabIds: readonly string[];
  readonly activeTabId: string | null;
}

export interface LayoutState {
  readonly panes: readonly LayoutPane[];
  readonly tabs: readonly LayoutTab[];
  readonly focusedPaneId: string | null;
  readonly focusedTabId: string | null;
}

export interface WorkspaceLayoutLike {
  open(
    target: { panelId: string; params?: Readonly<Record<string, string | number>> },
    options?: { placement?: LayoutPlacement; intent?: "reveal" | "background" | "new" },
  ): { tabId: string; paneId: string | null };
  close(tabId: string): void;
  closePane(paneId: string): void;
  get(): LayoutState;
  subscribe(listener: (event: { type: string }) => void): () => void;
}

// What the panel needs from the plugin client, typed loosely enough for both kit versions.
export interface PlacementClient {
  workspaceLayout?: unknown;
  openPanel?: unknown;
}

export type Placement = "split-left" | "explorer";

// 0.19 and later: the layout API exists. 0.18.x: the file panel.
export function choosePlacement(client: PlacementClient): Placement {
  return typeof client.workspaceLayout === "function" ? "split-left" : "explorer";
}

export function layoutOf(client: PlacementClient, workspaceId: string): WorkspaceLayoutLike | null {
  if (typeof client.workspaceLayout !== "function") return null;
  return (client.workspaceLayout as (id: string) => WorkspaceLayoutLike)(workspaceId);
}

export function isNoteTab(tab: LayoutTab): boolean {
  return tab.panelId === NOTES_PANEL_QUALIFIED || tab.panelId === NOTES_PANEL_ID;
}

function agentOf(tab: LayoutTab | undefined): string | null {
  if (!tab || tab.panelId !== AGENT_PANEL) return null;
  const id = tab.params.agentId;
  return typeof id === "string" && id ? id : null;
}

// The chat on screen in this workspace: the focused tab when it is a chat; otherwise (the note
// itself has the focus) the chat shown in the pane right of the note, then `last` if still open,
// then the active chat of any main pane.
export function chatOnScreen(state: LayoutState, last: string | null): string | null {
  const byId = new Map(state.tabs.map((tab) => [tab.id, tab]));
  const focused = agentOf(state.focusedTabId ? byId.get(state.focusedTabId) : undefined);
  if (focused) return focused;
  const main = state.panes.filter((pane) => pane.kind === "main");
  const noteTab = state.tabs.find(isNoteTab);
  const noteIndex = noteTab ? main.findIndex((pane) => pane.id === noteTab.paneId) : -1;
  if (noteIndex >= 0) {
    const right = main[noteIndex + 1];
    const beside = agentOf(right?.activeTabId ? byId.get(right.activeTabId) : undefined);
    if (beside) return beside;
  }
  if (last && state.tabs.some((tab) => agentOf(tab) === last)) {
    const shown = main.some((pane) => agentOf(pane.activeTabId ? byId.get(pane.activeTabId) : undefined) === last);
    if (shown) return last;
  }
  for (const pane of main) {
    const active = agentOf(pane.activeTabId ? byId.get(pane.activeTabId) : undefined);
    if (active) return active;
  }
  return last;
}

// The pane the note opens left of: the pane holding `agentId`'s chat, else the focused main pane.
export function chatPane(state: LayoutState, agentId: string | null): string | null {
  const tab = agentId ? state.tabs.find((t) => agentOf(t) === agentId) : undefined;
  if (tab?.paneId) return tab.paneId;
  const focused = state.panes.find((pane) => pane.id === state.focusedPaneId && pane.kind === "main");
  if (focused) return focused.id;
  return state.panes.find((pane) => pane.kind === "main")?.id ?? null;
}

// N8: the note is open or closed, one state for every chat (notes-mode.ts). Open = a pane left of
// the chat on screen at SPLIT_SIZE; closed = no note pane at all.
export type NoteMode = "open" | "closed";

export type NotePlan =
  | { kind: "none"; reason: string }
  | { kind: "open"; paneId: string }
  | { kind: "close"; tabId: string; paneId: string | null; ownPane: boolean }
  // The note tab was open and is gone without us: The user closed it by hand. The state turns closed.
  | { kind: "closed-by-hand" };

export interface PlanInput {
  state: LayoutState;
  agentId: string;
  mode: NoteMode;
  // The note tab was seen open in this workspace since it was last opened or closed by us.
  seen: boolean;
}

// What to do for the workspace on screen. Phones (no panes, tabs without a pane) get nothing.
export function planNote(input: PlanInput): NotePlan {
  const { state, agentId, mode, seen } = input;
  const chat = state.tabs.find((tab) => agentOf(tab) === agentId);
  if (!chat) return { kind: "none", reason: "chat not in this layout" };
  if (!chat.paneId || state.panes.length === 0) return { kind: "none", reason: "no panes (phone)" };
  const note = state.tabs.find(isNoteTab);
  if (mode === "closed") {
    if (!note) return { kind: "none", reason: "closed" };
    const pane = note.paneId ? state.panes.find((p) => p.id === note.paneId) : undefined;
    const ownPane = Boolean(pane && pane.kind === "main" && pane.tabIds.length === 1);
    return { kind: "close", tabId: note.id, paneId: note.paneId, ownPane };
  }
  if (note) return { kind: "none", reason: "open" };
  if (seen) return { kind: "closed-by-hand" };
  return { kind: "open", paneId: chat.paneId };
}

// Carries out an open or close without taking the focus. Returns true when it worked.
export function applyPlan(layout: WorkspaceLayoutLike, plan: NotePlan, log: (m: string) => void = () => {}): boolean {
  try {
    if (plan.kind === "open") {
      layout.open(
        { panelId: NOTES_PANEL_ID },
        { placement: { type: "split", paneId: plan.paneId, side: "left", size: SPLIT_SIZE }, intent: "background" },
      );
      return true;
    }
    if (plan.kind === "close") {
      // Only the tab: closePane asks "This will close 1 tab(s)" first, close() of a clean tab does not.
      layout.close(plan.tabId);
      return true;
    }
    return false;
  } catch (error) {
    log("could not " + plan.kind + " the note: " + (error instanceof Error ? error.message : String(error)));
    return false;
  }
}

// ---------------------------------------------------------------------------------------------
// The editor for one panel. One note at a time; `show(agentId)` switches (saving first).

export interface NoteApi {
  load(agentId: string): Promise<{ ok: boolean; path: string; text: string; revision: string; error?: string }>;
  save(agentId: string, text: string, baseRevision: string): Promise<{ ok: boolean; revision: string; conflict: boolean; error?: string }>;
  history(agentId: string): Promise<{ versions: NoteVersion[] }>;
  restore(agentId: string, versionId: string, currentText: string): Promise<{ ok: boolean; text: string; revision: string; error?: string }>;
}

export type NoteStatus = "empty" | "loading" | "saved" | "unsaved" | "saving" | "error";

export interface NoteView {
  agentId: string | null;
  path: string;
  text: string;
  status: NoteStatus;
  // One sentence for the user, e.g. after a conflict or a restore; null when nothing to say.
  message: string | null;
  versions: NoteVersion[] | null;
}

export interface EditorDeps {
  api: NoteApi;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
  log?: (message: string) => void;
}

export const CONFLICT_MESSAGE =
  "This note was changed elsewhere while you typed. Your text is saved; the other version is under Earlier versions.";
export const RELOADED_MESSAGE = "This note was changed elsewhere and has been reloaded.";

export function createNoteEditor(deps: EditorDeps) {
  const now = deps.now ?? (() => Date.now());
  const setTimer = deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((timer: unknown) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  const log = deps.log ?? (() => {});
  const listeners = new Set<() => void>();

  let view: NoteView = { agentId: null, path: "", text: "", status: "empty", message: null, versions: null };
  let base = "";
  let dirty = false;
  let typedAt = 0;
  let saveTimer: unknown = null;
  let saving: Promise<void> | null = null;
  let loadSeq = 0;
  let disposed = false;

  const emit = (patch: Partial<NoteView>) => {
    view = { ...view, ...patch };
    for (const listener of listeners) listener();
  };

  const cancelTimer = () => {
    if (saveTimer !== null) clearTimer(saveTimer);
    saveTimer = null;
  };

  const schedule = (ms: number) => {
    cancelTimer();
    saveTimer = setTimer(() => {
      saveTimer = null;
      void saveNow();
    }, ms);
  };

  async function saveNow(): Promise<void> {
    if (saving) {
      await saving;
      if (dirty) return saveNow();
      return;
    }
    const agentId = view.agentId;
    if (!agentId || !dirty) return;
    cancelTimer();
    const text = view.text;
    emit({ status: "saving" });
    saving = (async () => {
      try {
        const result = await deps.api.save(agentId, text, base);
        if (view.agentId !== agentId) return;
        if (!result.ok) {
          emit({ status: "error", message: "Not saved yet: " + (result.error ?? "unknown error") + ". Trying again." });
          if (!disposed) schedule(RETRY_MS);
          return;
        }
        base = result.revision;
        if (view.text === text) dirty = false;
        emit({
          status: dirty ? "unsaved" : "saved",
          message: result.conflict ? CONFLICT_MESSAGE : view.message === CONFLICT_MESSAGE ? CONFLICT_MESSAGE : null,
          versions: result.conflict ? null : view.versions,
        });
        if (dirty && !disposed) schedule(SAVE_DELAY_MS);
      } catch (error) {
        if (view.agentId !== agentId) return;
        log("note save failed: " + (error instanceof Error ? error.message : String(error)));
        emit({ status: "error", message: "Not saved yet (no connection). Trying again." });
        if (!disposed) schedule(RETRY_MS);
      }
    })();
    try {
      await saving;
    } finally {
      saving = null;
    }
  }

  async function load(agentId: string, quiet: boolean): Promise<void> {
    const seq = ++loadSeq;
    if (!quiet) emit({ status: "loading", message: null, versions: null });
    try {
      const result = await deps.api.load(agentId);
      if (seq !== loadSeq || view.agentId !== agentId) return;
      if (!result.ok) {
        if (!quiet) emit({ status: "error", message: "Could not read the note: " + (result.error ?? "unknown error") });
        return;
      }
      if (quiet) {
        // A poll: replace only when the disk changed and the user has nothing unsaved and is not typing.
        if (result.revision === base) return;
        if (dirty || saving || now() - typedAt < TYPING_QUIET_MS) return;
        base = result.revision;
        emit({ text: result.text, path: result.path, status: "saved", message: RELOADED_MESSAGE, versions: null });
        return;
      }
      base = result.revision;
      dirty = false;
      emit({ text: result.text, path: result.path, status: "saved", message: null });
    } catch (error) {
      if (seq !== loadSeq || view.agentId !== agentId) return;
      if (!quiet) emit({ status: "error", message: "Could not read the note (no connection)." });
    }
  }

  return {
    get: () => view,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    // Shows this chat's note. Saves the previous one first if it has unsaved text.
    async show(agentId: string | null): Promise<void> {
      if (agentId === view.agentId) return;
      if (dirty) await saveNow();
      cancelTimer();
      dirty = false;
      base = "";
      emit({ agentId, path: "", text: "", status: agentId ? "loading" : "empty", message: null, versions: null });
      if (agentId) await load(agentId, false);
    },

    type(text: string): void {
      if (!view.agentId) return;
      typedAt = now();
      dirty = true;
      emit({ text, status: "unsaved", message: view.message === RELOADED_MESSAGE ? null : view.message });
      schedule(SAVE_DELAY_MS);
    },

    // Called every few seconds and when the window comes back.
    async poll(): Promise<void> {
      if (view.agentId && view.status !== "loading") await load(view.agentId, true);
    },

    flush: () => saveNow(),

    async loadVersions(): Promise<void> {
      const agentId = view.agentId;
      if (!agentId) return;
      try {
        const result = await deps.api.history(agentId);
        if (view.agentId === agentId) emit({ versions: result.versions });
      } catch {
        if (view.agentId === agentId) emit({ message: "Could not list earlier versions." });
      }
    },

    hideVersions: () => emit({ versions: null }),

    // Brings back an earlier version; the server keeps the text on screen as a version first.
    async restore(versionId: string): Promise<boolean> {
      const agentId = view.agentId;
      if (!agentId) return false;
      if (saving) await saving;
      cancelTimer();
      let result: Awaited<ReturnType<NoteApi["restore"]>>;
      try {
        result = await deps.api.restore(agentId, versionId, view.text);
      } catch {
        if (dirty) schedule(SAVE_DELAY_MS);
        emit({ message: "Could not restore (no connection)." });
        return false;
      }
      if (view.agentId !== agentId) return false;
      if (!result.ok) {
        if (dirty) schedule(SAVE_DELAY_MS);
        emit({ message: "Could not restore: " + (result.error ?? "unknown error") });
        return false;
      }
      base = result.revision;
      dirty = false;
      emit({ text: result.text, status: "saved", versions: null, message: "Earlier version restored. The text before it is under Earlier versions." });
      return true;
    },

    dispose(): Promise<void> {
      disposed = true;
      const done = dirty ? saveNow() : Promise.resolve();
      cancelTimer();
      return done;
    },
  };
}

export type NoteEditor = ReturnType<typeof createNoteEditor>;

export function statusLabel(status: NoteStatus): string {
  switch (status) {
    case "saved":
      return "saved";
    case "saving":
    case "unsaved":
      return "saving…";
    case "loading":
      return "loading…";
    case "error":
      return "not saved";
    default:
      return "";
  }
}
