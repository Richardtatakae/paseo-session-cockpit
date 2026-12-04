// N2: what the note panel and the runtime share: the plugin client, the user's sessions on this
// server (agentId -> workspaceId) and which of them has the focused composer.
import type { PluginClientContext, PluginComposer } from "@getpaseo/plugin/client";
import { isUnderRoot } from "../shared/contracts";
import { thisServerId } from "./hosts";

export interface AgentLike {
  id?: string;
  cwd?: string | null;
  workspaceId?: string | null;
  background?: boolean;
  archivedAt?: string | null;
  hostId?: string;
}

// The user's foreground sessions on this server: agentId -> workspaceId.
export const agents = new Map<string, string>();
let current: PluginClientContext | null = null;
let lastComposer: PluginComposer | null = null;
let lastFocused: string | null = null;

export function setNoteClient(client: PluginClientContext | null): void {
  current = client;
  lastComposer = null;
  lastFocused = null;
}

export function forgetFocus(): void {
  lastComposer = null;
}

export function noteClient(): PluginClientContext | null {
  return current;
}

// The agent whose composer has the focus, among the user's sessions here (null when none or unknown).
export function focusedAgent(workspaceId?: string): string | null {
  const client = current;
  if (!client || typeof client.composers !== "function") return null;
  const focused = client.composers({ focused: true })[0] ?? null;
  if (!focused || focused.context !== "agent") return null;
  if (focused !== lastComposer) {
    lastComposer = focused;
    lastFocused = null;
    for (const agentId of agents.keys()) {
      if (client.composers({ agentId })[0] === focused) {
        lastFocused = agentId;
        break;
      }
    }
  }
  if (lastFocused && workspaceId && agents.get(lastFocused) !== workspaceId) return null;
  return lastFocused;
}

export function noteTarget(agent: AgentLike | null | undefined): { agentId: string; workspaceId: string } | null {
  if (!agent || typeof agent.id !== "string" || !agent.id) return null;
  if (agent.hostId && agent.hostId !== thisServerId()) return null;
  if (!isUnderRoot(agent.cwd ?? null) || agent.background || agent.archivedAt) return null;
  const workspaceId = typeof agent.workspaceId === "string" ? agent.workspaceId.trim() : "";
  return workspaceId ? { agentId: agent.id, workspaceId } : null;
}

