// N8: "Note" on and off, for the button in the Cockpit view and the command. Apps with the layout
// API (0.19): switches the shared state; the keeper opens or closes the pane. Older apps (0.18):
// opens the note of the chat on screen in the file panel (closing is the file panel's own button).
import { NOTES_PANEL_ID } from "../shared/notes";
import { choosePlacement } from "./notes-model";
import { noteMode } from "./notes-mode";
import { agents, focusedAgent, noteClient } from "./notes-store";

// True when the app can show open/closed (0.19 layout API).
export function noteCanToggle(): boolean {
  const client = noteClient();
  return Boolean(client && choosePlacement(client) === "split-left");
}

export function toggleNote(log: (message: string) => void = () => {}): "open" | "closed" | "explorer" | null {
  const client = noteClient();
  if (!client) return null;
  if (choosePlacement(client) === "split-left") {
    const next = noteMode.get() === "open" ? "closed" : "open";
    noteMode.set(next);
    return next;
  }
  const agentId = focusedAgent();
  const workspaceId = agentId ? agents.get(agentId) : undefined;
  if (!agentId || !workspaceId) return null;
  try {
    (client as unknown as { openPanel(id: string, options: Record<string, unknown>): void }).openPanel(NOTES_PANEL_ID, {
      workspaceId,
      agentId,
      location: "explorer",
    });
    return "explorer";
  } catch (error) {
    log("could not open the note: " + (error instanceof Error ? error.message : String(error)));
    return null;
  }
}
