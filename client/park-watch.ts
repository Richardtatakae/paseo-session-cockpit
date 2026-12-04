import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import { needsUser, parkedAt } from "./model";

// L9, app side. The server part un-parks its own sessions when a turn ends or a permission is
// asked. The Mac runs no server part of this add-on, so for Mac sessions the open Cockpit view
// does it: it un-parks a parked session once it has seen it run and stop again, and at once when
// it asks for a permission or a question (no question mark reaches Mac sessions today). Limit:
// if the view is closed during the whole turn, the session stays parked until it is un-parked by
// hand.

type Watched = Pick<PluginAgentSnapshot, "status" | "requiresAttention" | "attentionReason" | "metadata"> & {
  ref: { key: string };
};

export type ParkAction = "unpark" | null;

export function createParkWatcher() {
  // Per session: the park it belongs to and whether a run was seen since.
  const seen = new Map<string, { at: string; ran: boolean }>();
  return {
    observe(agent: Watched): ParkAction {
      const key = agent.ref.key;
      const at = parkedAt(agent);
      if (at === null) {
        seen.delete(key);
        return null;
      }
      if (needsUser(agent)) return "unpark";
      let entry = seen.get(key);
      if (!entry || entry.at !== at) {
        entry = { at, ran: false };
        seen.set(key, entry);
      }
      if (agent.status === "running" || agent.status === "initializing") {
        entry.ran = true;
        return null;
      }
      return entry.ran ? "unpark" : null;
    },
    size(): number {
      return seen.size;
    },
  };
}
