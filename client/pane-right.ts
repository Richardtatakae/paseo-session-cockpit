// Pages the add-on opens for the user (the `show` tool, pending pages) go into a pane RIGHT of the
// chat they belong to, so the chat stays visible. Pure apart from the timers; node tests run it.
// - Opening a page still needs `navigation.openBrowser` (only screens and panels get it). Paseo's
//   own browser panel `paseo/browser` takes only `{browserId}` and a plugin cannot create a browser,
//   so `workspaceLayout.open` cannot open a URL. openBrowser puts the new browser tab into the
//   focused pane (the chat's); this module then moves that tab with the 0.19 layout API.
// - Target: the pane this module used last in the workspace while it still exists, else a main pane
//   right of the chat that already shows a page, else a new split right of the chat (half its width).
//   Closing the right pane therefore makes the next page create it again.
// - Afterwards the chat's tab is shown and focused again, as before the page came.
// - 0.18 apps have no `workspaceLayout`: nothing happens here, the page stays where openBrowser put
//   it (the old behaviour). Any error in here leaves it there too; the page is open either way.
// The layout types copy the shape of @getpaseo/plugin 0.19.0 (dist/client/workspace-layout.d.ts) so
// this file builds against the installed 0.18.1 kit too.

export const BROWSER_PANEL = "paseo/browser";
export const AGENT_PANEL = "paseo/agent";
export const RIGHT_SIZE = 0.5;
export const WAIT_MS = 3000;

export type PanePlacement =
  | { type: "pane"; paneId: string }
  | { type: "split"; paneId: string; side: "right"; size: number };

export interface PaneTab {
  readonly id: string;
  readonly paneId: string | null;
  readonly panelId: string;
  readonly params: Readonly<Record<string, string | number>>;
}

export interface PaneInfo {
  readonly id: string;
  readonly kind: "main" | "explorer";
  readonly tabIds: readonly string[];
  readonly activeTabId: string | null;
}

export interface PaneState {
  readonly panes: readonly PaneInfo[];
  readonly tabs: readonly PaneTab[];
  readonly focusedPaneId: string | null;
  readonly focusedTabId: string | null;
}

export interface PaneLayout {
  get(): PaneState;
  move(tabId: string, placement: PanePlacement): { tabId: string; paneId: string | null };
  focus(tabId: string): void;
  subscribe(listener: (event: { type: string }) => void): () => void;
}

export interface PlaceTarget {
  workspaceId: string;
  agentId?: string;
}

export interface Placer {
  // Call right before openBrowser; call the returned function right after it. Never throws.
  prepare(target: PlaceTarget): (() => void) | null;
}

function mainPanes(state: PaneState): PaneInfo[] {
  return state.panes.filter((pane) => pane.kind === "main");
}

function isAgentTab(tab: PaneTab | undefined, agentId?: string): boolean {
  if (!tab || tab.panelId !== AGENT_PANEL) return false;
  return agentId ? tab.params.agentId === agentId : true;
}

// The pane of the chat the page belongs to: the pane holding that agent's chat; else the focused pane
// when it shows a chat; else the first pane showing a chat; else the focused or first main pane.
export function chatPaneOf(state: PaneState, agentId?: string): string | null {
  const byId = new Map(state.tabs.map((tab) => [tab.id, tab]));
  const main = mainPanes(state);
  if (agentId) {
    const tab = state.tabs.find((t) => isAgentTab(t, agentId));
    if (tab?.paneId && main.some((pane) => pane.id === tab.paneId)) return tab.paneId;
  }
  const showsChat = (pane: PaneInfo) => isAgentTab(pane.activeTabId ? byId.get(pane.activeTabId) : undefined);
  const focused = main.find((pane) => pane.id === state.focusedPaneId);
  if (focused && showsChat(focused)) return focused.id;
  const chat = main.find(showsChat);
  if (chat) return chat.id;
  return focused?.id ?? main[0]?.id ?? null;
}

// Where a new page goes. `remembered` is the pane this module put the last page of the workspace in.
export function rightTarget(state: PaneState, chatPaneId: string | null, remembered: string | null): PanePlacement | null {
  if (!chatPaneId) return null;
  const main = mainPanes(state);
  if (remembered && remembered !== chatPaneId && main.some((pane) => pane.id === remembered)) {
    return { type: "pane", paneId: remembered };
  }
  const chatIndex = main.findIndex((pane) => pane.id === chatPaneId);
  if (chatIndex < 0) return null;
  const byId = new Map(state.tabs.map((tab) => [tab.id, tab]));
  const withPage = main
    .slice(chatIndex + 1)
    .find((pane) => pane.tabIds.some((id) => byId.get(id)?.panelId === BROWSER_PANEL));
  if (withPage) return { type: "pane", paneId: withPage.id };
  return { type: "split", paneId: chatPaneId, side: "right", size: RIGHT_SIZE };
}

// The browser tab that openBrowser just added: one not in `before`. The last one if several.
export function newBrowserTab(before: ReadonlySet<string>, state: PaneState): PaneTab | null {
  const added = state.tabs.filter((tab) => tab.panelId === BROWSER_PANEL && !before.has(tab.id));
  return added[added.length - 1] ?? null;
}

export interface PlacerDeps {
  // The layout of a workspace, or null in apps without the 0.19 layout API.
  getLayout: (workspaceId: string) => PaneLayout | null;
  log?: (message: string) => void;
  waitMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createRightPanePlacer(deps: PlacerDeps) {
  const log = deps.log ?? (() => {});
  const waitMs = deps.waitMs ?? WAIT_MS;
  const setTimer = deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((timer: unknown) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  // Workspace id -> the pane the last page went into.
  const panes = new Map<string, string>();

  const place = (
    layout: PaneLayout,
    target: PlaceTarget,
    tab: PaneTab,
    state: PaneState,
    before: { chatPane: string | null; chatTab: string | null; focusedTab: string | null },
  ) => {
    const chatPane = before.chatPane && state.panes.some((p) => p.id === before.chatPane) ? before.chatPane : null;
    const placement = rightTarget(state, chatPane, panes.get(target.workspaceId) ?? null);
    if (!placement) {
      log("no chat pane found, the page stays where it opened");
      return;
    }
    let paneId: string | null = tab.paneId;
    if (placement.type !== "pane" || tab.paneId !== placement.paneId) paneId = layout.move(tab.id, placement).paneId;
    if (paneId) panes.set(target.workspaceId, paneId);

    // Show the chat again and give the focus back. A tab focused before that now sits in the
    // page pane would hide the new page, so then the chat gets the focus.
    const now = layout.get();
    const paneOf = (id: string) => now.tabs.find((t) => t.id === id)?.paneId ?? null;
    const exists = (id: string | null): id is string => Boolean(id && id !== tab.id && now.tabs.some((t) => t.id === id));
    const wanted = exists(before.focusedTab) && paneOf(before.focusedTab) !== paneId ? before.focusedTab : exists(before.chatTab) ? before.chatTab : null;
    if (exists(before.chatTab) && before.chatTab !== wanted) {
      const chatNow = now.panes.find((p) => p.id === paneOf(before.chatTab as string));
      if (chatNow && chatNow.activeTabId !== before.chatTab) layout.focus(before.chatTab);
    }
    if (wanted && layout.get().focusedTabId !== wanted) layout.focus(wanted);
    log("page placed " + (placement.type === "split" ? "in a new pane right of the chat" : "in the pane right of the chat"));
  };

  const placer: Placer & { paneFor(workspaceId: string): string | null } = {
    paneFor: (workspaceId) => panes.get(workspaceId) ?? null,
    prepare(target) {
      if (!target.workspaceId) return null;
      let layout: PaneLayout | null;
      let state: PaneState;
      try {
        layout = deps.getLayout(target.workspaceId);
        if (!layout) return null;
        state = layout.get();
      } catch (error) {
        log("layout not readable, page opens the old way: " + message(error));
        return null;
      }
      const ids = new Set(state.tabs.map((tab) => tab.id));
      const chatPane = chatPaneOf(state, target.agentId);
      const chatTab = state.panes.find((p) => p.id === chatPane)?.activeTabId ?? null;
      const before = { chatPane, chatTab, focusedTab: state.focusedTabId };
      const lay = layout;

      // True when the new tab was found (and placed or left alone after an error).
      const attempt = (): boolean => {
        try {
          const now = lay.get();
          const tab = newBrowserTab(ids, now);
          if (!tab) return false;
          place(lay, target, tab, now, before);
        } catch (error) {
          log("could not move the page right of the chat: " + message(error));
        }
        return true;
      };

      return () => {
        if (attempt()) return;
        // The app may add the tab a moment later (layout not loaded yet): watch for it briefly.
        let stop: (() => void) | null = null;
        let finished = false;
        const finish = () => {
          finished = true;
          stop?.();
          clearTimer(timer);
        };
        const timer = setTimer(() => {
          if (finished) return;
          finished = true;
          stop?.();
          log("the page's tab did not appear, it stays where it opened");
        }, waitMs);
        try {
          stop = lay.subscribe(() => {
            if (!finished && attempt()) finish();
          });
        } catch (error) {
          log("cannot watch the layout: " + message(error));
          finish();
        }
      };
    },
  };
  return placer;
}

export type RightPanePlacer = ReturnType<typeof createRightPanePlacer>;

// One placer for the whole client part, set when the add-on starts (both the batch screen and the
// `show` screen use it).
let current: RightPanePlacer | null = null;

export function currentPlacer(): RightPanePlacer | null {
  return current;
}

export interface LayoutClient {
  workspaceLayout?: unknown;
}

// 0.19 and later: the layout API exists. 0.18.x: null, the pages open the old way.
export function layoutGetter(client: LayoutClient): ((workspaceId: string) => PaneLayout | null) | null {
  if (typeof client.workspaceLayout !== "function") return null;
  const get = client.workspaceLayout as (workspaceId: string) => PaneLayout;
  return (workspaceId) => get.call(client, workspaceId);
}

export function installRightPane(client: LayoutClient, log?: (message: string) => void): () => void {
  const getLayout = layoutGetter(client);
  const placer = getLayout ? createRightPanePlacer({ getLayout, log }) : null;
  current = placer;
  log?.(placer ? "pages open right of the chat" : "no layout API, pages open in the focused pane");
  return () => {
    if (current === placer) current = null;
  };
}
