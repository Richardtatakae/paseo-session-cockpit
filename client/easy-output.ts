// B3: the app side of easy output. Keeps the pending pages of both computers (this server through
// the `pages.pending` subscription, the Mac through its add-on), knows which agent is on screen and
// opens this server's pages only while their agent is on screen (`easy-gate.ts`). Mac pages are
// only counted for the rows' "new" markers: the Mac add-on's own client part opens them and reports
// them done (B3b). Everything that touches Paseo or the network comes in as `deps`, so node tests
// drive it with fakes.
import type { PendingPage } from "../shared/contracts";
import {
  markers,
  pickToOpen,
  screenAgent,
  type HostedPage,
  type Marker,
  type ScreenAgent,
} from "./easy-gate";
import { macServerId, thisServerId } from "./hosts";
import type { BatchItem, BatchResult } from "./open-batch";

export interface EasyDeps {
  // The desktop app with its browser pane.
  canOpen(): boolean;
  // The server agent whose composer has the focus: one of `candidates`, OTHER_AGENT, null (none),
  // undefined (cannot tell).
  focusedServer(candidates: readonly string[]): string | null | undefined;
  openPages(items: BatchItem[]): Promise<BatchResult[]>;
  doneServer(ids: string[], opened: boolean, error?: string): Promise<unknown>;
  log(message: string): void;
}

export type PendingEvent = { type: "added"; record: PendingPage } | { type: "removed"; ids: string[] };

const ATTEMPTED_MAX = 2_000;
const NO_MARKERS: ReadonlyMap<string, Marker> = new Map();

export function createEasyController(deps: EasyDeps) {
  let server = new Map<string, HostedPage>();
  let mac = new Map<string, HostedPage>();
  let sidebar: ScreenAgent | undefined = undefined;
  const attempted = new Set<string>();
  let busy = false;
  let snapshot: ReadonlyMap<string, Marker> = NO_MARKERS;
  const listeners = new Set<() => void>();

  const all = (): HostedPage[] => [...server.values(), ...mac.values()];

  function publish(): void {
    snapshot = markers(all(), attempted);
    for (const listener of listeners) listener();
  }

  function remember(id: string): void {
    attempted.add(id);
    if (attempted.size <= ATTEMPTED_MAX) return;
    const oldest = attempted.values().next().value;
    if (oldest !== undefined) attempted.delete(oldest);
  }

  function focused(): string | null | undefined {
    const candidates = [...new Set([...server.values()].filter((r) => !attempted.has(r.id)).map((r) => r.agentId))];
    try {
      return deps.focusedServer(candidates);
    } catch {
      return undefined;
    }
  }

  function currentScreen(): ScreenAgent {
    return screenAgent({ sidebar, focusedServer: focused() });
  }

  function finish(picks: HostedPage[], results: BatchResult[]): void {
    const byId = new Map(results.map((result) => [result.id, result]));
    const groups = new Map<boolean, { ids: string[]; error?: string }>();
    for (const page of picks) {
      const result = byId.get(page.id) ?? { id: page.id, opened: false, error: "no result" };
      const group = groups.get(result.opened) ?? { ids: [] };
      group.ids.push(page.id);
      if (!result.opened && result.error && !group.error) group.error = result.error;
      groups.set(result.opened, group);
      server.delete(page.id);
    }
    for (const [opened, group] of groups) {
      const call = deps.doneServer(group.ids, opened, opened ? undefined : (group.error ?? "").slice(0, 500));
      Promise.resolve(call).catch(() => {});
    }
    const opened = results.filter((r) => r.opened).length;
    const agent = picks[0]?.agentId.slice(0, 8) ?? "?";
    deps.log(
      opened === picks.length
        ? "opened " + opened + " pending page(s) for agent " + agent
        : "opened " + opened + " of " + picks.length + " pending page(s) for agent " + agent + ": " + (results.find((r) => !r.opened)?.error ?? "unknown error").slice(0, 160),
    );
  }

  function evaluate(): void {
    if (busy || !deps.canOpen()) return;
    // Only this server's pages; the Mac add-on opens its own.
    const records = [...server.values()];
    if (records.length === 0) return;
    const screen = currentScreen();
    const picks = pickToOpen(records, screen, { canOpen: true, busy, attempted });
    if (picks.length === 0 || !screen) return;
    busy = true;
    for (const page of picks) remember(page.id);
    publish();
    const items: BatchItem[] = picks.map((page) => ({
      id: page.id,
      url: page.url,
      workspaceId: page.workspaceId || screen.workspaceId || "",
      ...(page.agentId ? { agentId: page.agentId } : {}),
    }));
    let results: Promise<BatchResult[]>;
    try {
      results = deps.openPages(items);
    } catch (error) {
      results = Promise.reject(error);
    }
    results
      .catch((error: unknown) =>
        items.map((item) => ({ id: item.id, opened: false, error: error instanceof Error ? error.message : String(error) })),
      )
      .then((list) => finish(picks, list))
      .finally(() => {
        busy = false;
        publish();
        evaluate();
      });
  }

  return {
    // Live changes from `pages.pending`.
    serverEvent(event: PendingEvent): void {
      if (event.type === "added") server.set(event.record.id, { ...event.record, hostId: thisServerId() ?? "" });
      else for (const id of event.ids) server.delete(id);
      publish();
      evaluate();
    },
    // The full list from `pages.list` (after the subscription is ready, after a reconnect, now and then).
    serverSnapshot(records: readonly PendingPage[]): void {
      server = new Map(records.map((record) => [record.id, { ...record, hostId: thisServerId() ?? "" }]));
      publish();
      evaluate();
    },
    // The Mac add-on's list, for the markers only; null = not reachable, its records are dropped.
    macSnapshot(records: readonly PendingPage[] | null): void {
      const next = new Map((records ?? []).map((record) => [record.id, { ...record, hostId: macServerId() ?? "" }]));
      const same = next.size === mac.size && [...next.keys()].every((id) => mac.has(id));
      mac = next;
      if (!same) publish();
    },
    // The Cockpit view's `active.agent`; undefined when the view is not mounted.
    setSidebar(screen: ScreenAgent | undefined): void {
      const before = sidebar;
      sidebar = screen;
      const same =
        before === screen ||
        (before && screen && before.hostId === screen.hostId && before.agentId === screen.agentId && before.workspaceId === screen.workspaceId);
      if (!same) evaluate();
    },
    // Called on a short timer while server pages wait: the focused composer has no change event.
    tick(): void {
      evaluate();
    },
    // Some server page waits that this app has not tried yet (the short focus timer runs only then).
    hasWork(): boolean {
      for (const record of server.values()) if (!attempted.has(record.id)) return true;
      return false;
    },
    markers(): ReadonlyMap<string, Marker> {
      return snapshot;
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    records(): HostedPage[] {
      return all();
    },
  };
}

export type EasyController = ReturnType<typeof createEasyController>;
