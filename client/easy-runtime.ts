// B3: wires easy output into the running app. Called once from `contribute`.
// - Pending pages of this server (`pages.pending` + `pages.list`) and of the Mac (its add-on, polled
//   every 3 s while the window is shown, desktop app only) go to the controller (`easy-output.ts`).
//   Mac pages only feed the rows' "new" markers: the Mac add-on's own client part opens them,
//   reports them done and owns the Mac switch (B3b).
// - Which agent is on screen: the focused composer (`client.composers({ focused: true })`, kept by
//   Paseo at the app root, so it works with the sidebar collapsed) and the Cockpit view's active
//   agent when the view is mounted. Paseo has no change event for the focus, so a short timer reads
//   it, and only while some page waits.
// - This server's pages open through the "show" screen (only screens and panels get
//   `navigation.openBrowser`; Paseo's browser panel cannot be opened with a URL), then `pages.done`.
//   In 0.19 apps the page then moves into the pane right of its chat (`pane-right.ts`, installed
//   here for the batch screen and the `show` screen alike); 0.18 apps keep the old placement.
// - The switch: `/easy-output [on|off]` and a pill per the user session on this server.
import { Platform } from "react-native";
import type {
  PluginAgentCommandContext,
  PluginButtonRegistration,
  PluginClientContext,
  PluginSubscriptionHandle,
} from "@getpaseo/plugin/client";
import { donePendingPagesRpc, isUnderRoot, listPendingPagesRpc, pendingPagesSubscription } from "../shared/contracts";
import { OTHER_AGENT } from "./easy-gate";
import { createEasyController } from "./easy-output";
import { connectSidebar, easyToast, setMarkers } from "./easy-store";
import {
  EASY_COMMAND,
  EASY_NOT_HERE,
  EASY_PILL_ID,
  EASY_USAGE,
  easyConfirmation,
  easyPatch,
  parseEasyArgs,
  pillLook,
  pillTarget,
  planPills,
  type PillTarget,
  type SwitchAgent,
} from "./easy-switch";
import { thisServerId } from "./hosts";
import { fetchMacPages, macPollDelay, type MacFetch } from "./mac-pages";
import { queueBatch, type BatchItem } from "./open-batch";
import { installRightPane } from "./pane-right";

const FOCUS_TICK_MS = 400;
const RELIST_MS = 60_000;
const PILL_RELIST_MS = 60_000;

function log(message: string): void {
  console.log("[session-cockpit] easy output: " + message);
}

function hasDesktopBrowser(): boolean {
  if (Platform.OS !== "web") return false;
  return Boolean((globalThis as { paseoDesktop?: unknown }).paseoDesktop);
}

function windowShown(): boolean {
  const doc = (globalThis as { document?: { visibilityState?: string } }).document;
  return !doc || doc.visibilityState !== "hidden";
}

function windowFetch(): MacFetch | null {
  if (Platform.OS !== "web") return null;
  const fetchFn = (globalThis as { fetch?: unknown }).fetch;
  return typeof fetchFn === "function" ? (fetchFn.bind(globalThis) as MacFetch) : null;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function installEasyOutput(client: PluginClientContext): () => void {
  let disposed = false;
  const removeRightPane = installRightPane(client as { workspaceLayout?: unknown }, log);
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const later = (fn: () => void, ms: number) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (!disposed) fn();
    }, ms);
    timers.add(timer);
    return timer;
  };

  // The server agent whose composer has the focus. PluginComposer carries no agent id, so the id
  // is found by identity: Paseo hands out one composer object per agent.
  const focusedServer = (candidates: readonly string[]): string | null | undefined => {
    if (typeof client.composers !== "function") return undefined;
    const focused = client.composers({ focused: true })[0];
    if (!focused) return null;
    if (focused.context !== "agent") return null;
    for (const agentId of candidates) if (client.composers({ agentId })[0] === focused) return agentId;
    return OTHER_AGENT;
  };

  const openPages = (items: BatchItem[]) => {
    const { batchId, done } = queueBatch(items);
    client.openScreen({ screenId: "show", params: { batch: batchId } });
    return done;
  };

  const controller = createEasyController({
    canOpen: hasDesktopBrowser,
    focusedServer,
    openPages,
    doneServer: (ids, opened, error) =>
      client.rpc(donePendingPagesRpc, error ? { ids, opened, error } : { ids, opened }),
    log,
  });
  const stopMarkers = controller.subscribe(() => setMarkers(controller.markers()));
  const stopSidebar = connectSidebar((screen) => controller.setSidebar(screen));

  // --- server pages -------------------------------------------------------------------------
  let handle: PluginSubscriptionHandle | null = null;
  let delay = 2_000;
  let listing = false;
  const relist = () => {
    if (disposed || listing) return;
    listing = true;
    client
      .rpc(listPendingPagesRpc, {})
      .then((result) => {
        if (!disposed) controller.serverSnapshot(result.records);
      })
      .catch((error: unknown) => log("could not list pending pages: " + message(error)))
      .finally(() => {
        listing = false;
      });
  };
  const connect = () => {
    if (disposed) return;
    handle = client.subscribe(
      pendingPagesSubscription,
      {},
      (event) => {
        delay = 2_000;
        controller.serverEvent(event);
      },
      {
        onClosed: () => {
          handle = null;
          if (disposed) return;
          later(connect, delay);
          delay = Math.min(delay * 2, 30_000);
        },
      },
    );
    handle.ready
      .then(() => {
        delay = 2_000;
        relist();
      })
      .catch(() => {});
  };
  connect();
  const relistLoop = () => {
    relist();
    later(relistLoop, RELIST_MS);
  };
  later(relistLoop, RELIST_MS);

  // --- focus timer ----------------------------------------------------------------------------
  const focusLoop = () => {
    if (hasDesktopBrowser() && windowShown() && controller.hasWork()) controller.tick();
    later(focusLoop, FOCUS_TICK_MS);
  };
  if (hasDesktopBrowser()) later(focusLoop, FOCUS_TICK_MS);

  // --- Mac pages --------------------------------------------------------------------------------
  let macFailures = 0;
  let macTimer: ReturnType<typeof setTimeout> | null = null;
  const pollMac = () => {
    macTimer = null;
    if (disposed) return;
    if (!windowShown()) {
      macTimer = later(pollMac, macPollDelay(0));
      return;
    }
    fetchMacPages(windowFetch())
      .then((records) => {
        if (disposed) return;
        macFailures = records === null ? macFailures + 1 : 0;
        controller.macSnapshot(records);
      })
      .catch(() => {
        macFailures += 1;
      })
      .finally(() => {
        if (!disposed) macTimer = later(pollMac, macPollDelay(macFailures));
      });
  };
  if (hasDesktopBrowser() && windowFetch()) macTimer = later(pollMac, 500);

  // Back in view: list again at once instead of waiting for the timers.
  const doc = (globalThis as {
    document?: { addEventListener?: (t: string, f: () => void) => void; removeEventListener?: (t: string, f: () => void) => void; visibilityState?: string };
  }).document;
  const onVisible = () => {
    if (disposed || doc?.visibilityState !== "visible") return;
    relist();
    if (macTimer && hasDesktopBrowser()) {
      clearTimeout(macTimer);
      timers.delete(macTimer);
      macFailures = Math.min(macFailures, 2);
      pollMac();
    }
  };
  doc?.addEventListener?.("visibilitychange", onVisible);

  // --- switch: pills ------------------------------------------------------------------------------
  const pills = new Map<string, { target: PillTarget; registration: PluginButtonRegistration }>();
  const pillState = () => new Map([...pills].map(([id, pill]) => [id, pill.target]));

  const writeEasy = (agentId: string, on: boolean): Promise<void> =>
    client.paseo.agents.ref(agentId).setMetadata(easyPatch(on));

  const showPill = (target: PillTarget) => {
    const pill = pills.get(target.agentId);
    if (!pill) return;
    pill.target = target;
    const look = pillLook(target.on);
    pill.registration.update({ label: look.label, title: look.title, icon: look.icon });
  };

  const toggle = (agentId: string) => {
    const pill = pills.get(agentId);
    if (!pill) return;
    const next = !pill.target.on;
    showPill({ ...pill.target, on: next });
    writeEasy(agentId, next)
      .then(() => {
        easyToast(easyConfirmation(next));
      })
      .catch((error: unknown) => {
        const current = pills.get(agentId);
        if (current) showPill({ ...current.target, on: !next });
        const text = "Could not switch easy output: " + message(error);
        if (!easyToast(text, true)) log(text);
      });
  };

  const addPill = (target: PillTarget) => {
    const look = pillLook(target.on);
    try {
      const registration = client.addComposerPill({
        id: EASY_PILL_ID,
        workspaceId: target.workspaceId,
        agentId: target.agentId,
        button: {
          title: look.title,
          label: look.label,
          icon: look.icon,
          behavior: { kind: "action", onPress: () => toggle(target.agentId) },
        },
      });
      pills.set(target.agentId, { target, registration });
    } catch (error) {
      log("could not add the switch pill: " + message(error));
    }
  };

  const applyPills = (wanted: PillTarget[], full: boolean) => {
    if (disposed) return;
    const plan = planPills(pillState(), wanted, full);
    for (const agentId of plan.remove) {
      pills.get(agentId)?.registration.remove();
      pills.delete(agentId);
    }
    for (const target of plan.add) addPill(target);
    for (const target of plan.update) showPill(target);
  };

  const listPills = async () => {
    const wanted: PillTarget[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 20; page += 1) {
      const result = await client.paseo.agents.list({
        filter: { includeArchived: false },
        page: { limit: 200, ...(cursor ? { cursor } : {}) },
      });
      for (const entry of result.entries) {
        const target = pillTarget((entry as { agent?: SwitchAgent }).agent ?? null);
        if (target) wanted.push(target);
      }
      if (!result.pageInfo?.hasMore || !result.pageInfo.nextCursor) break;
      cursor = result.pageInfo.nextCursor;
    }
    applyPills(wanted, true);
  };
  const pillLoop = () => {
    listPills().catch((error: unknown) => log("could not list sessions for the switch: " + message(error)));
    later(pillLoop, PILL_RELIST_MS);
  };
  pillLoop();

  let stopAgents: (() => void) | null = null;
  try {
    stopAgents = client.paseo.agents.subscribe((update) => {
      if (disposed) return;
      const change = update as { kind?: string; agent?: SwitchAgent; agentId?: string };
      if (change.kind === "remove" && change.agentId) {
        pills.get(change.agentId)?.registration.remove();
        pills.delete(change.agentId);
        return;
      }
      if (change.kind !== "upsert" || !change.agent) return;
      const target = pillTarget(change.agent);
      if (target) applyPills([target], false);
      else if (pills.has(change.agent.id)) {
        pills.get(change.agent.id)?.registration.remove();
        pills.delete(change.agent.id);
      }
    });
  } catch (error) {
    log("no live session updates for the switch: " + message(error));
  }

  // --- switch: slash command ----------------------------------------------------------------------
  const removeCommand = client.addSlashCommand({
    name: EASY_COMMAND,
    description: "Easy output for this session: on or off",
    argumentHint: "[on|off]",
    context: "agent",
    onSubmit: async (context: PluginAgentCommandContext & { args: string }) => {
      const on = parseEasyArgs(context.args);
      if (on === null) throw new Error(EASY_USAGE);
      const agent = context.agent;
      // Every session on this server shows the command; only sessions under the root may use it. Paseo shows it
      // only in this server's composers; a Mac session is the Mac add-on's business.
      if (agent.hostId !== thisServerId() || !isUnderRoot(agent.cwd)) throw new Error(EASY_NOT_HERE);
      await writeEasy(agent.id, on);
      const pill = pills.get(agent.id);
      if (pill) showPill({ ...pill.target, on });
      easyToast(easyConfirmation(on));
      log((on ? "on" : "off") + " for agent " + agent.id.slice(0, 8));
    },
  });

  return () => {
    disposed = true;
    removeRightPane();
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
    doc?.removeEventListener?.("visibilitychange", onVisible);
    handle?.();
    stopAgents?.();
    removeCommand();
    for (const pill of pills.values()) pill.registration.remove();
    pills.clear();
    stopSidebar();
    stopMarkers();
    setMarkers(new Map());
  };
}
