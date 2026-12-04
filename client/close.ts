import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import type { AgentRef } from "@getpaseo/plugin/client";
import { inCockpit } from "./model";

// The × on a row closes the session the same way closing its tab in Paseo does: the agent is
// archived (kept, not deleted; a running turn is stopped). Paseo's own tab close asks first only
// for a running agent; here a starting one asks too.
//
// This server is shared: only an agent that is in the Cockpit list right now may be closed.

export interface CloseApi {
  agents: { ref(reference: AgentRef): { archive(): Promise<unknown> } };
}

type Closable = Pick<PluginAgentSnapshot, "ref" | "status" | "background" | "cwd" | "hostId">;

export function canClose(agent: Closable | null | undefined): agent is Closable {
  return Boolean(agent) && inCockpit(agent as PluginAgentSnapshot);
}

// Only a session that is still working asks "close anyway?"; waiting, idle and parked sessions
// that are not running close at once.
export function closeNeedsConfirm(agent: Pick<PluginAgentSnapshot, "status"> | null | undefined): boolean {
  return agent?.status === "running" || agent?.status === "initializing";
}

export type CloseResult = { ok: true } | { ok: false; refused: true } | { ok: false; refused: false; error: string };

// `agent` must be the current snapshot. Never throws. The archive goes to the agent's own host
// (the handle from `agents.ref(ref)` is routed by `ref.hostId`), so Mac rows work too.
export async function closeSession(api: CloseApi, agent: Closable | null | undefined): Promise<CloseResult> {
  if (!canClose(agent)) return { ok: false, refused: true };
  try {
    await api.agents.ref(agent.ref).archive();
    return { ok: true };
  } catch (error) {
    return { ok: false, refused: false, error: error instanceof Error ? error.message : String(error) };
  }
}
