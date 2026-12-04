// B3: which pending pages may open now. Pure, so node tests cover the rule the user set: "when I'm
// in another session, I don't want to be disturbed by any other session." A page opens only while
// its own agent (same computer, same agent id) is the one on screen; everything else waits and shows
// as "new" on its Cockpit row. The Cockpit opens only this server's pages; Mac pages are counted
// for the markers and opened by the Mac add-on's own client part (B3b).
import type { PendingKind, PendingPage } from "../shared/contracts";
import { thisServerId } from "./hosts";

// A pending record plus the computer it belongs to: records from this server's add-on carry
// this server's id, records from the second computer's helper add-on carry that computer's id.
export type HostedPage = PendingPage & { hostId: string };

// The agent the user is looking at. `null`: no agent (another screen, a browser tab, no window).
export type ScreenAgent = { hostId: string; agentId: string; workspaceId?: string | null } | null;

// What the two sources report.
// - `sidebar`: the Cockpit view's `active.agent` (both computers). `undefined` while the view is not
//   mounted (sidebar collapsed or another view chosen).
// - `focusedServer`: the agent of this server whose composer has the focus, read through
//   `client.composers({ focused: true })`, which Paseo keeps up to date at the app root even with the
//   sidebar collapsed. Paseo hands a plugin only its own host's composers, so a Mac agent reads as
//   `null` here. `OTHER_AGENT` = some server agent that has no pending page (id not looked up).
//   `undefined` when the call is not available.
export const OTHER_AGENT = "\u0000other";

export interface ScreenSources {
  sidebar: ScreenAgent | undefined;
  focusedServer: string | null | undefined;
}

function sameAgent(a: ScreenAgent | undefined, hostId: string, agentId: string): boolean {
  return Boolean(a && a.hostId === hostId && a.agentId === agentId);
}

// The agent on screen, or null. When both sources speak and disagree, nothing counts as on screen:
// a page that waits a moment longer is better than one that lands in the wrong session.
export function screenAgent(sources: ScreenSources): ScreenAgent {
  const { sidebar, focusedServer } = sources;
  if (typeof focusedServer === "string") {
    const server = thisServerId() ?? "";
    if (sidebar === undefined) return { hostId: server, agentId: focusedServer };
    return sameAgent(sidebar, server, focusedServer) ? sidebar : null;
  }
  // No server agent has the focus (null), so none of this server's pages may open.
  if (focusedServer === null) return null;
  return sidebar ?? null;
}

const KIND_RANK: Record<PendingKind, number> = { easy: 0, asset: 1, show: 2 };

// Easy page first, then the asset, then a `show` page; within a kind the older first.
export function openOrder(a: HostedPage, b: HostedPage): number {
  const byKind = KIND_RANK[a.kind] - KIND_RANK[b.kind];
  if (byKind !== 0) return byKind;
  return a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0;
}

export interface GateState {
  // Only the desktop app has the browser pane (`navigation.openBrowser`).
  canOpen: boolean;
  // A batch is being opened right now.
  busy: boolean;
  // Ids this app already tried to open (opened or failed); never tried twice.
  attempted: ReadonlySet<string>;
}

// The records to open now, in opening order. Empty unless the desktop app shows exactly this
// record's agent on this record's computer.
export function pickToOpen(records: readonly HostedPage[], screen: ScreenAgent, state: GateState): HostedPage[] {
  if (!state.canOpen || state.busy || !screen) return [];
  return records
    .filter((record) => record.hostId === screen.hostId && record.agentId === screen.agentId && !state.attempted.has(record.id))
    .sort(openOrder);
}

export type Marker = { count: number; extra: number };

export function markerKey(hostId: string, agentId: string): string {
  return hostId + "\u0000" + agentId;
}

// The "new" marker per agent: how many pages wait for it and how many other candidates the asset
// detection counted (`extraCount`). Records this app already handled are left out.
export function markers(records: readonly HostedPage[], attempted: ReadonlySet<string>): Map<string, Marker> {
  const out = new Map<string, Marker>();
  for (const record of records) {
    if (attempted.has(record.id)) continue;
    const key = markerKey(record.hostId, record.agentId);
    const current = out.get(key) ?? { count: 0, extra: 0 };
    out.set(key, { count: current.count + 1, extra: current.extra + record.extraCount });
  }
  return out;
}

// The row's text: "1 new", "2 new", "1 new +2".
export function markerText(marker: Marker | null | undefined): string | null {
  if (!marker || marker.count <= 0) return null;
  return marker.count + " new" + (marker.extra > 0 ? " +" + marker.extra : "");
}
