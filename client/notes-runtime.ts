// N2/N6/N7/N8: wires the note panel into the running app. Called once from `contribute`.
// - Registers the panel (a workspace panel, allowed in the main area and the file panel).
// - No header button. App with the 0.19 workspace layout API: while the shared state is "open"
//   (notes-mode.ts), the note sits left of the chat on screen (the user's sessions on this server),
//   opened in the background without taking the focus; "closed" = no note pane. Switched by the
//   "Note" button in the Cockpit view, the × in the note, and the command "Note: show or hide"
//   (notes-toggle.ts). Closing the tab by hand = closed. Phones get nothing (no panes).
// - Older app (0.18.x): no automatic pane; button and command open it in the file panel.
// - Which chat is on screen: the focused composer, matched by identity among the user's sessions.
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { NOTES_PANEL_ID } from "../shared/notes";
import { createNoteKeeper } from "./notes-keeper";
import { choosePlacement, layoutOf, type Placement } from "./notes-model";
import { noteMode } from "./notes-mode";
import { NotePanel } from "./notes-panel";
import { toggleNote } from "./notes-toggle";
import { agents, focusedAgent, forgetFocus, noteClient, noteTarget, setNoteClient, type AgentLike } from "./notes-store";

const KEEP_TICK_MS = 700;
const RELIST_MS = 60_000;

function log(message: string): void {
  console.log("[session-cockpit] notes: " + message);
}

export function installNotes(client: PluginClientContext): () => void {
  setNoteClient(client);
  let disposed = false;
  const placement: Placement = choosePlacement(client);
  log("placement " + placement);
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const later = (fn: () => void, ms: number) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (!disposed) fn();
    }, ms);
    timers.add(timer);
  };

  const removePanel = client.addWorkspacePanel({
    id: NOTES_PANEL_ID,
    title: "Note",
    icon: "StickyNote",
    locations: ["workspace", "explorer"],
    Component: NotePanel,
  });

  const onScreen = () => {
    const agentId = focusedAgent();
    const workspaceId = agentId ? agents.get(agentId) : undefined;
    return agentId && workspaceId ? { agentId, workspaceId } : null;
  };

  // --- keep the note open or closed next to the chat (0.19 apps) ---------------------------------
  let stopMode: (() => void) | null = null;
  if (placement === "split-left") {
    const keeper = createNoteKeeper({ focused: onScreen, layout: (id) => layoutOf(client, id), mode: noteMode, log });
    const safeTick = () => {
      try {
        keeper.tick();
      } catch (error) {
        log("keep: " + (error instanceof Error ? error.message : String(error)));
      }
    };
    const loop = () => {
      safeTick();
      later(loop, KEEP_TICK_MS);
    };
    loop();
    stopMode = noteMode.subscribe(() => {
      if (!disposed) safeTick();
    });
  }

  // --- command: the same switch as the Cockpit button ---------------------------------------------
  let removeCommand: () => void = () => {};
  try {
    removeCommand = client.addCommandCenterItem({
      id: "note",
      title: "Note: show or hide",
      icon: "StickyNote",
      keywords: ["note", "notiz", "scratch"],
      context: "global",
      onSelect: () => {
        toggleNote(log);
      },
    });
  } catch (error) {
    log("no note command: " + (error instanceof Error ? error.message : String(error)));
  }

  // --- the user's sessions on this server ----------------------------------------------------------
  const listAgents = async () => {
    const found = new Map<string, string>();
    let cursor: string | undefined;
    for (let page = 0; page < 20; page += 1) {
      const result = await client.paseo.agents.list({
        filter: { includeArchived: false },
        page: { limit: 200, ...(cursor ? { cursor } : {}) },
      });
      for (const entry of result.entries) {
        const target = noteTarget((entry as { agent?: AgentLike }).agent ?? null);
        if (target) found.set(target.agentId, target.workspaceId);
      }
      if (!result.pageInfo?.hasMore || !result.pageInfo.nextCursor) break;
      cursor = result.pageInfo.nextCursor;
    }
    agents.clear();
    for (const [agentId, workspaceId] of found) agents.set(agentId, workspaceId);
    forgetFocus();
  };
  const listLoop = () => {
    listAgents().catch((error: unknown) => log("could not list sessions: " + (error instanceof Error ? error.message : String(error))));
    later(listLoop, RELIST_MS);
  };
  listLoop();

  let stopAgents: (() => void) | null = null;
  try {
    stopAgents = client.paseo.agents.subscribe((update: unknown) => {
      if (disposed) return;
      const change = update as { kind?: string; agent?: AgentLike; agentId?: string };
      if (change.kind === "remove" && change.agentId) agents.delete(change.agentId);
      else if (change.kind === "upsert" && change.agent?.id) {
        const target = noteTarget(change.agent);
        if (target) agents.set(target.agentId, target.workspaceId);
        else agents.delete(change.agent.id);
      } else return;
      forgetFocus();
    });
  } catch (error) {
    log("no live session updates: " + (error instanceof Error ? error.message : String(error)));
  }

  return () => {
    disposed = true;
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
    stopMode?.();
    stopAgents?.();
    removeCommand();
    removePanel();
    agents.clear();
    if (noteClient() === client) setNoteClient(null);
  };
}
