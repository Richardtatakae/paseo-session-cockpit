import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Platform, Pressable, Text, View, type TextInput as NativeTextInput } from "react-native";
import {
  useAgent,
  useAgents,
  usePaseo,
  useHosts,
  useRpc,
  type AgentRef,
  type PluginSidebarViewProps,
} from "@getpaseo/plugin/client";
import { Icon, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import {
  CATEGORY_KEY,
  GRADE_KEY,
  HELPERS_KEY,
  PARK_KEY,
  SHORTNAME_KEY,
  TITLE_MAX,
  categoryPickRpc,
  cleanTitle,
  setSettingsRpc,
  folderName,
  helpersVerdictRpc,
  renameAgentRpc,
  shortTitleRpc,
  type Grade,
} from "../shared/contracts";
import { DEFAULT_BEHAVIOUR, type Look } from "../shared/settings";
import {
  CATEGORIES_AUTO_SINCE,
  CATEGORY_NAME_MAX,
  categoriesInPlay,
  categoryOf,
  defaultCategories,
  type Category,
  type FolderOverrides,
} from "../shared/categories";
import { pickOptions, pickPatch, type PickOption } from "./category-pick";
import { markerText } from "./easy-gate";
import { noteMode } from "./notes-mode";
import { noteCanToggle, toggleNote } from "./notes-toggle";
import { reportSidebarScreen, setEasyToast, usePendingMarker } from "./easy-store";
import { chipCounts, chipList, chipTakesDrop, effectiveChip, filterShows, nextChip, sectionOnScreen, type Chip } from "./category-chips";
import { categoryChipStore, useCategoryChip } from "./category-store";
import { createCategorizer, categoryAutoStep, modelChoices } from "./category-auto";
import { newFromRow } from "./category-edit";
import { foldStore, gradeFoldStore, overviewFoldStore, useFolded, useGradeFolded, useOverviewOpen } from "./fold-store";
import { FOCUS_OPTIONS, filterLine, focusShows, type Focus } from "./focus";
import {
  gradeBlocks,
  gradeDropAllowed,
  gradeFocus,
  groupOf,
  rowCount,
  sectionEntries,
  type GradeGroup,
  type OverviewItem,
  type SectionEntry,
} from "./grade-groups";
import { GradeFocusList, GradeList, OverviewLine } from "./grade-view";
import { GradeGoals } from "./goals-view";
import { openGoalGrades } from "../shared/goals";
import { focusStore, useFocus } from "./focus-store";
import { agentLabel, computerLabel, formatWaiting, helpersMarker, reasonMarker, rowMetrics, thisServerId, warningActive } from "./look";
import { CountLine, GradeBox, RowDetails, SectionBand, useNow, useSettingsSync } from "./look-parts";
import { SettingsModal } from "./settings-page";
import { settingsCache, useCockpitSettings } from "./settings-store";
import {
  canPark,
  compareWorking,
  gradeOf,
  helpersRunning,
  inCockpit,
  isParked,
  isWorking,
  matchesComputer,
  noteWaiting,
  noteWorking,
  parkValue,
  parkWhere,
  reasonOf,
  sectionOf,
  waitingComparator,
  waitingSince,
  type ListSection,
  type ParkWhere,
} from "./model";
import { installGradeKeys, rowClicked, rowGone, rowHoverIn, rowHoverOut } from "./keys";
import {
  attachBandDrop,
  attachChipDrop,
  attachRowDrag,
  attachRowHover,
  dropValue,
  draggedRow,
  isDragging,
  subscribeDragging,
  type DragFrom,
} from "./drag";
import { canClose, closeNeedsConfirm, closeSession } from "./close";
import { createParkWatcher } from "./park-watch";
import { setDomTitle } from "./dom-title";
import { LauncherModal, type StartedTarget } from "./launcher";
import { registerLauncher } from "./launcher-store";
import { computerKind, hasMac, renameRoute } from "./hosts";
import { renameOnMac } from "./mac-rename";
import { MAC_FETCH_TIMEOUT_MS, macFoldersUrl, macHeader } from "./mac-folders";
import { createShortNamer, markerOf, type ShortTitleRequest } from "./short-names";
import { createHelperWatch } from "./helpers";
import { helperHolds } from "./helper-holds";
import {
  OFFLINE_EMPTY_GRACE_MS,
  decodeRows,
  emptyLine,
  encodeRow,
  notConnectedNote,
  offlineHosts,
  offlineRowsFor,
  offlineStore,
  onlineHosts,
  rowsByHost,
  toCachedRow,
  useOfflineCache,
  type CachedRow,
} from "./offline-cache";

// The patch type the agent API takes (plain JSON values).
type MetadataPatch = Parameters<ReturnType<ReturnType<typeof usePaseo>["agents"]["ref"]>["setMetadata"]>[0];

const GRADES: readonly Grade[] = ["A", "B", "C"];
// The grade each visible row currently shows, so a key press can toggle it.
const shownGrades = new Map<string, Grade | null>();
// What key w would do on each visible row: park it, un-park it, or nothing.
const shownPark = new Map<string, DragFrom | null>();
// K7: how each visible row takes a category picked by dropping it on a chip.
const shownPick = new Map<string, (id: string) => void>();
const NO_FOLDERS: FolderOverrides = {};
const GRADE_RANK: Record<Grade, number> = { A: 0, B: 1, C: 2 };
const NO_ROWS: readonly CachedRow[] = [];

function useDragging(): boolean {
  return useSyncExternalStore(subscribeDragging, isDragging, isDragging);
}

const HELPER_TIP = "Waiting on its helper \u2014 back with its next answer";

// L9: park a waiting session in "Parked" (on), or put it in "Working" as waiting on its helper
// (on, where "working"), or send it back to "Waiting for you" (off).
type SetPark = (reference: AgentRef, on: boolean, where?: ParkWhere) => void;

function useSetPark(): SetPark {
  const paseo = usePaseo();
  const toast = useToast();
  return useCallback(
    (reference: AgentRef, on: boolean, where: ParkWhere = "parked") => {
      paseo.agents
        .ref(reference)
        .setMetadata({ [PARK_KEY]: on ? parkValue(where, new Date()) : null } as unknown as MetadataPatch)
        .catch((error: unknown) =>
          toast.show(
            (on ? (where === "working" ? "Could not move it to Working: " : "Could not park: ") : "Could not un-park: ") + (error instanceof Error ? error.message : String(error)),
            { variant: "error" },
          ),
        );
    },
    [paseo, toast],
  );
}

// Un-parks sessions while the view is open: after a run was seen, or at once on a permission
// request. Mainly for the Mac, where the server part's hooks do not run; harmless on the server.
const parkWatcher = createParkWatcher();
const unparkSent = new Set<string>();

function useParkWatch(): void {
  const paseo = usePaseo();
  useAgents({
    where: (agent) => {
      if (!inCockpit(agent)) return false;
      if (parkWatcher.observe(agent) !== "unpark") {
        if (!isParked(agent)) unparkSent.delete(agent.ref.key);
        return false;
      }
      const reference = agent.ref;
      if (unparkSent.has(reference.key)) return false;
      unparkSent.add(reference.key);
      // Not from inside the list filter: write a moment later.
      setTimeout(() => {
        paseo.agents
          .ref(reference)
          .setMetadata({ [PARK_KEY]: null })
          .catch((error: unknown) => {
            unparkSent.delete(reference.key);
            console.log(
              "[session-cockpit] un-park failed: " + (error instanceof Error ? error.message : String(error)),
            );
          });
      }, 0);
      return false;
    },
  });
}

// N2: short automatic names. The namer lives as long as the app (its memory stops repeats); the
// hook hands it the current API and calls, and offers it every session in the Cockpit list.
type ShortNameApi = {
  paseo: ReturnType<typeof usePaseo>;
  shortTitle: (input: ShortTitleRequest) => Promise<{ ok: boolean; title?: string; keep?: boolean; error?: string }>;
  rename: (input: { agentId: string; title: string }) => Promise<{ ok: boolean; title?: string; error?: string }>;
};
let shortNameApi: ShortNameApi | null = null;

function needApi(): ShortNameApi {
  if (!shortNameApi) throw new Error("Cockpit view not mounted");
  return shortNameApi;
}

const shortNamer = createShortNamer({
  setMarker: (agent, marker) =>
    needApi().paseo.agents.ref(agent.ref).setMetadata({ [SHORTNAME_KEY]: JSON.parse(JSON.stringify(marker)) }),
  reread: async (agent) => {
    const fetched = await needApi().paseo.agents.ref(agent.ref).refresh();
    if (!fetched) return null;
    return { title: fetched.agent.title ?? null, marker: markerOf({ metadata: fetched.agent.metadata ?? {} }) };
  },
  // N4: the session's history through its own handle (server and Mac alike). Read failures fall
  // back to the name inside the namer.
  readTimeline: (agent, options) =>
    needApi().paseo.agents.ref(agent.ref).timeline.refetch({ ...options, projection: "projected" }),
  shortTitle: (input) => needApi().shortTitle(input),
  rename: (route, agentId, title) =>
    route === "mac" ? renameOnMac(macFetch, agentId, title) : needApi().rename({ agentId, title }),
  reachable: (route) => (route === "mac" ? macReachable() : Promise.resolve(true)),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => Date.now(),
  nonce: () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36),
  log: (message) => console.log("[session-cockpit] " + message),
});

// Is the Mac add-on there? Only in the Paseo window on the Mac (127.0.0.1). Any answer counts;
// remembered for two minutes.
const MAC_REACH_MS = 120_000;
let macReach: { at: number; ok: boolean } | null = null;

async function macReachable(): Promise<boolean> {
  const url = macFoldersUrl();
  if (!macFetchGet || !url) return false;
  if (macReach && Date.now() - macReach.at < MAC_REACH_MS) return macReach.ok;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), MAC_FETCH_TIMEOUT_MS);
  let ok = false;
  try {
    const response = await macFetchGet(url, { headers: { [macHeader()]: "1" }, signal: controller.signal });
    ok = response.status > 0;
  } catch {
    ok = false;
  } finally {
    clearTimeout(timer);
  }
  macReach = { at: Date.now(), ok };
  return ok;
}

const macFetchGet =
  Platform.OS === "web" && typeof fetch === "function"
    ? (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => fetch(url, { method: "GET", ...init })
    : null;

// Re-offers the sessions once a minute too, so a due retry is not left waiting for a change.
const SHORT_NAME_TICK_MS = 60_000;

function useShortNames(): void {
  const paseo = usePaseo();
  const shortTitle = useRpc(shortTitleRpc);
  const rename = useRpc(renameAgentRpc);
  shortNameApi = { paseo, shortTitle, rename };
  const settings = useCockpitSettings();
  // Until the settings are known nothing is renamed.
  const enabled = settings?.behaviour.shortNames ?? false;
  const since = settings?.behaviour.shortNamesSince ?? "";
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick((n) => n + 1), SHORT_NAME_TICK_MS);
    return () => clearInterval(timer);
  }, []);
  useAgents({
    where: (agent) => {
      void tick;
      if (!shortNameApi || !shortNamer.wants(agent, { enabled, since })) return false;
      // Not from inside the list filter: start a moment later.
      setTimeout(() => void shortNamer.consider(agent, { enabled, since }), 0);
      return false;
    },
  });
}

// W1: "helpers running". The watcher lives as long as the app (its memory stops repeats); the hook
// hands it the current API and offers it every session in the Cockpit list. History reads and the
// model call go through the session's own handle and the server RPC, so Mac sessions work the same.
type HelperApi = {
  paseo: ReturnType<typeof usePaseo>;
  verdict: (input: { answer: string; launched: number; reported: number }) => Promise<{
    ok: boolean;
    verdict?: "wait" | "ask" | "done" | "unclear";
    error?: string;
  }>;
};
let helperApi: HelperApi | null = null;

function needHelperApi(): HelperApi {
  if (!helperApi) throw new Error("Cockpit view not mounted");
  return helperApi;
}

const helperWatch = createHelperWatch({
  readTimeline: (agent, options) =>
    needHelperApi().paseo.agents.ref(agent.ref).timeline.refetch({ ...options, wholeTurns: true, projection: "projected" }),
  reread: async (agent) => {
    const fetched = await needHelperApi().paseo.agents.ref(agent.ref).refresh();
    return fetched ? { status: fetched.agent.status, metadata: fetched.agent.metadata ?? {} } : null;
  },
  setMark: (agent, mark) =>
    needHelperApi().paseo.agents.ref(agent.ref).setMetadata({ [HELPERS_KEY]: mark === null ? null : JSON.parse(JSON.stringify(mark)) }),
  judge: (input) => needHelperApi().verdict(input),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => Date.now(),
  nonce: () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36),
  log: (message) => console.log("[session-cockpit] " + message),
  holds: helperHolds,
});

// How often the lists are looked at again while a session shows "helpers running", so it falls to
// "Waiting for you" once its time is up.
const HELPERS_TICK_MS = 30_000;

// Draws the list again whenever a hold starts, ends or runs out, so a session moves at once.
function useHelperHolds(): number {
  return useSyncExternalStore(helperHolds.subscribe, helperHolds.version, helperHolds.version);
}

function useHelperVerdicts(): void {
  const paseo = usePaseo();
  const verdict = useRpc(helpersVerdictRpc);
  helperApi = { paseo, verdict };
  useAgents({
    where: (agent) => {
      if (!inCockpit(agent)) return false;
      const step = helperWatch.observe(agent);
      // Not from inside the list filter: start a moment later.
      if (step === "check") setTimeout(() => void helperWatch.consider(agent), 0);
      else if (step === "clear") setTimeout(() => void helperWatch.clear(agent), 0);
      return false;
    },
  });
  const shown = useAgents({ where: (agent) => inCockpit(agent) && helpersRunning(agent) });
  const [, setTick] = useState(0);
  const any = shown.length > 0;
  useEffect(() => {
    if (!any) return;
    const timer = setInterval(() => setTick((n) => n + 1), HELPERS_TICK_MS);
    return () => clearInterval(timer);
  }, [any]);
}

// K2: automatic categories for new sessions that no folder rule covers. Like the short names, the
// categorizer lives as long as the app; the hook hands it the current API and offers it every
// session in the Cockpit list.
type CategoryApi = {
  paseo: ReturnType<typeof usePaseo>;
  pick: (input: { name: string; categories: string[]; fallback: string }) => Promise<{ ok: boolean; name?: string | null; error?: string }>;
};
let categoryApi: CategoryApi | null = null;

function needCategoryApi(): CategoryApi {
  if (!categoryApi) throw new Error("Cockpit view not mounted");
  return categoryApi;
}

const categorizer = createCategorizer({
  write: (agent, value) =>
    needCategoryApi().paseo.agents.ref(agent.ref).setMetadata({ [CATEGORY_KEY]: value === null ? null : JSON.parse(JSON.stringify(value)) }),
  reread: async (agent) => {
    const fetched = await needCategoryApi().paseo.agents.ref(agent.ref).refresh();
    return fetched ? (fetched.agent.metadata ?? {}) : null;
  },
  pick: (input) => needCategoryApi().pick(input),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => Date.now(),
  nonce: () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36),
  log: (message) => console.log("[session-cockpit] " + message),
});

// `choices`: what the model may pick from (K5: the list and the folder categories with sessions),
// null while the real list from the server is not known.
function useCategoryAuto(choices: readonly Category[] | null, folders: FolderOverrides): void {
  const paseo = usePaseo();
  const pick = useRpc(categoryPickRpc);
  categoryApi = { paseo, pick };
  const list = choices;
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick((n) => n + 1), SHORT_NAME_TICK_MS);
    return () => clearInterval(timer);
  }, []);
  useAgents({
    where: (agent) => {
      void tick;
      if (!list || !categoryApi || categorizer.isRunning(agent.ref.key)) return false;
      if (!categoryAutoStep(agent, { since: CATEGORIES_AUTO_SINCE, now: Date.now(), list, folders })) return false;
      // Not from inside the list filter: start a moment later.
      setTimeout(() => void categorizer.consider(agent, list, CATEGORIES_AUTO_SINCE, folders), 0);
      return false;
    },
  });
}

function useSetGrade() {
  const paseo = usePaseo();
  const toast = useToast();
  return useCallback(
    (reference: AgentRef, grade: Grade | null) => {
      shownGrades.set(reference.key, grade);
      paseo.agents
        .ref(reference)
        .setMetadata({ [GRADE_KEY]: grade ? { grade } : null })
        .catch((error: unknown) =>
          toast.show("Could not save the grade: " + (error instanceof Error ? error.message : String(error)), {
            variant: "error",
          }),
        );
    },
    [paseo, toast],
  );
}

// B3: tells easy output which agent this view shows as active (the Mac included) and lends it the
// toast for the switch's confirmation. Reports "not mounted" when the view goes away.
function useEasyReport(view: PluginSidebarViewProps) {
  const agent = view.active.agent;
  const workspace = view.active.workspace;
  const hostId = agent?.hostId ?? null;
  const agentId = agent?.id ?? null;
  const workspaceId = workspace && agent && workspace.hostId === agent.hostId ? workspace.id : null;
  useEffect(() => {
    reportSidebarScreen(hostId && agentId ? { hostId, agentId, workspaceId } : null);
  }, [hostId, agentId, workspaceId]);
  useEffect(() => () => reportSidebarScreen(undefined), []);
  const toast = useToast();
  useEffect(() => {
    setEasyToast((text, error) => toast.show(text, error ? { variant: "error" } : undefined));
    return () => setEasyToast(null);
  }, [toast]);
}

export function Cockpit(view: PluginSidebarViewProps) {
  useSettingsSync();
  useHelperHolds();
  useEasyReport(view);
  const settings = useCockpitSettings();
  // Without a second computer in local-config.json the filter is hidden and shows everything.
  const computers = hasMac() ? (settings?.behaviour.computers ?? DEFAULT_BEHAVIOUR.computers) : "both";
  const order = settings?.behaviour.waitingOrder ?? DEFAULT_BEHAVIOUR.waitingOrder;
  const showWorking = settings?.behaviour.showWorking ?? DEFAULT_BEHAVIOUR.showWorking;
  const focus = useFocus();
  // K3: the chosen category chip (null = All), reset to All when its category is gone.
  const savedList = useMemo(() => settings?.categories.list ?? defaultCategories(), [settings?.categories.list]);
  const folders = settings?.categories.folders ?? NO_FOLDERS;
  const hosts = useHosts();
  // O1: the rows of the online hosts as kept for a later drop, and the kept rows of the hosts that
  // are not online now (greyed out, read-only).
  const liveGroups = useAgents({
    where: (agent) => inCockpit(agent) && sectionOf(agent) !== null,
    groupBy: (agent) => {
      const section = sectionOf(agent) ?? "working";
      if (section === "waiting") noteWaiting(agent);
      return encodeRow(toCachedRow(agent, section, section === "waiting" ? waitingSince(agent) : null));
    },
  });
  const liveRows = useMemo(() => decodeRows(liveGroups.map((group) => String(group.key))), [liveGroups]);
  const onlineKey = onlineHosts(hosts).join("|");
  useEffect(() => {
    const online = onlineKey ? onlineKey.split("|") : [];
    const reported = rowsByHost(liveRows);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = () => {
      if (offlineStore.sync(online, reported, Date.now())) timer = setTimeout(run, OFFLINE_EMPTY_GRACE_MS);
    };
    run();
    return () => clearTimeout(timer);
  }, [onlineKey, liveRows]);
  const cache = useOfflineCache();
  const offline = offlineHosts(hosts);
  const liveKeys = useMemo(() => new Set(liveRows.map((row) => row.key)), [liveRows]);
  const keptRows = offline.flatMap((hostId) => (cache[hostId] ?? NO_ROWS).filter((row) => !liveKeys.has(row.key)));
  // K5: the list plus the project-folder categories that have sessions (any section, any computer).
  const everyCategory = useAgents({
    where: (agent) => inCockpit(agent),
    groupBy: (agent) => categoryOf(agent, savedList, folders).category.id,
  });
  const inPlayKey = [
    ...new Set([
      ...everyCategory.map((group) => String(group.key)),
      ...keptRows.map((row) => categoryOf(row, savedList, folders).category.id),
    ]),
  ]
    .sort()
    .join("|");
  const list = useMemo(
    () => categoriesInPlay(savedList, folders, inPlayKey ? inPlayKey.split("|") : []),
    [savedList, folders, inPlayKey],
  );
  const dragging = useDragging();
  const chip = effectiveChip(useCategoryChip(), list);
  const shows = (agent: Pick<CachedRow, "cwd" | "metadata">) =>
    filterShows(focus, chip, gradeOf(agent), categoryOf(agent, list, folders).category.id);
  const waiting = useAgents({
    where: (agent) => {
      if (!inCockpit(agent) || sectionOf(agent) !== "waiting") return false;
      noteWaiting(agent);
      return matchesComputer(agent, computers) && shows(agent);
    },
    orderBy: waitingComparator(order),
    groupBy: (agent) => groupOf(gradeOf(agent)),
  });
  const working = useAgents({
    where: (agent) => {
      if (!inCockpit(agent) || sectionOf(agent) !== "working") return false;
      if (isWorking(agent)) noteWorking(agent);
      return matchesComputer(agent, computers) && shows(agent);
    },
    orderBy: compareWorking,
    groupBy: (agent) => groupOf(gradeOf(agent)),
  });
  // Parked sessions (L9) have their own section at the bottom; their waiting time is kept until
  // they really run.
  const parked = useAgents({
    where: (agent) => {
      if (!inCockpit(agent) || sectionOf(agent) !== "parked") return false;
      if (isWorking(agent)) noteWorking(agent);
      return matchesComputer(agent, computers) && shows(agent);
    },
    orderBy: compareWorking,
    groupBy: (agent) => groupOf(gradeOf(agent)),
  });
  // The sessions the focus and the chip hide, from the sections on screen (for the reminder line).
  const hidden = useAgents({
    where: (agent) => {
      if ((focus === "all" && chip === null) || !inCockpit(agent) || !matchesComputer(agent, computers)) return false;
      if (!sectionOnScreen(sectionOf(agent), showWorking)) return false;
      return !shows(agent);
    },
  });
  // K3: sessions per category in the sections on screen, with the focus applied (not the chip).
  const byCategory = useAgents({
    where: (agent) =>
      inCockpit(agent) &&
      matchesComputer(agent, computers) &&
      sectionOnScreen(sectionOf(agent), showWorking) &&
      focusShows(focus, gradeOf(agent)),
    groupBy: (agent) => categoryOf(agent, list, folders).category.id,
  });
  // O1: the kept rows count like live ones in the chips, the hidden line and the sections.
  const keptOnScreen = keptRows.filter(
    (row) => matchesComputer(row, computers) && sectionOnScreen(row.section, showWorking),
  );
  const counts = chipCounts(byCategory);
  for (const row of keptOnScreen) {
    if (!focusShows(focus, gradeOf(row))) continue;
    const id = categoryOf(row, list, folders).category.id;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const keptHidden = focus === "all" && chip === null ? 0 : keptOnScreen.filter((row) => !shows(row)).length;
  const keptShows = (row: CachedRow) => matchesComputer(row, computers) && shows(row);
  const gradeRank = (row: CachedRow) => {
    const grade = gradeOf(row);
    return grade ? GRADE_RANK[grade] : 3;
  };
  const keptWaiting = offlineRowsFor(cache, offline, "waiting", order, keptShows, liveKeys, gradeRank);
  const keptWorking = offlineRowsFor(cache, offline, "working", order, keptShows, liveKeys, gradeRank);
  const keptParked = offlineRowsFor(cache, offline, "parked", order, keptShows, liveKeys, gradeRank);
  // The computers in the filter that are not connected, named in place of "Nothing ...".
  const notConnected = offline
    .filter((hostId) => matchesComputer({ hostId }, computers) && (computerKind(hostId) !== "other" || (cache[hostId]?.length ?? 0) > 0))
    .map((hostId) => notConnectedNote(hostId, thisServerId(), hosts));
  // Each section in grade groups (A, B, C, none) with a thin line between two neighbouring groups.
  const entriesOf = (live: typeof waiting, kept: readonly CachedRow[]) =>
    sectionEntries(live, kept, (reference) => reference.key, (row) => row.key, gradeOf);
  const waitingEntries = entriesOf(waiting, keptWaiting);
  const workingEntries = entriesOf(working, keptWorking);
  const parkedEntries = entriesOf(parked, keptParked);
  const waitingCount = rowCount(waitingEntries);
  const workingCount = rowCount(workingEntries);
  const parkedCount = rowCount(parkedEntries);
  // G2: the same rows by grade first, for the "By grade" layout. While a row is dragged, its own
  // grade shows every status label, so it can be dropped on one that is empty.
  const gradeFolded = useGradeFolded();
  const overviewOpen = useOverviewOpen();
  const byGrade = (settings?.behaviour.listLayout ?? DEFAULT_BEHAVIOUR.listLayout) === "grade";
  // H2: "One grade at a time" builds the same blocks (never folded) and shows only the active one.
  const oneGrade = (settings?.behaviour.listLayout ?? DEFAULT_BEHAVIOUR.listLayout) === "oneGrade";
  const carried = dragging ? draggedRow() : null;
  const blocks = byGrade || oneGrade
    ? gradeBlocks(
        [
          { section: "waiting" as const, live: waiting, kept: keptWaiting },
          ...(showWorking ? [{ section: "working" as const, live: working, kept: keptWorking }] : []),
          { section: "parked" as const, live: parked, kept: keptParked },
        ],
        (reference) => reference.key,
        (row) => row.key,
        gradeOf,
        {
          folded: oneGrade ? {} : gradeFolded,
          openIn: carried && carried.from !== "fixed" ? groupOf(shownGrades.get(carried.reference.key) ?? null) : null,
        },
      )
    : [];
  // H4: a grade with an open goal holds the screen like a waiting session.
  const goals = settings?.goals ?? [];
  const focused = oneGrade ? gradeFocus(blocks, openGoalGrades(goals)) : null;
  const chips = chipList(list, counts, chip, dragging);
  const chipName = chip === null ? null : list.find((item) => item.id === chip)?.name ?? null;
  useParkWatch();
  useHelperVerdicts();
  useShortNames();
  useCategoryAuto(settings && settingsCache.known() ? modelChoices(list) : null, folders);
  const setGrade = useSetGrade();
  const setPark = useSetPark();
  const folded = useFolded();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [launcherOpen, setLauncherOpen] = useState(false);
  const [opening, setOpening] = useState<StartedTarget | null>(null);
  useEffect(() => registerLauncher(() => setLauncherOpen(true)), []);
  const onStarted = useCallback((target: StartedTarget) => {
    setLauncherOpen(false);
    setOpening(target);
  }, []);
  const doneOpening = useCallback(() => setOpening(null), []);

  useEffect(
    () =>
      installGradeKeys(
        (reference, grade) => {
          const current = shownGrades.get(reference.key) ?? null;
          setGrade(reference, grade === null || grade === current ? null : grade);
        },
        (message) => console.log("[session-cockpit] " + message),
        () => settingsCache.snapshot()?.behaviour.gradeKeys ?? true,
        {
          enabled: () => settingsCache.snapshot()?.behaviour.parkKey ?? true,
          toggle: (reference) => {
            const action = shownPark.get(reference.key) ?? null;
            if (!action) return false;
            setPark(reference, action === "waiting");
            return true;
          },
        },
      ),
    [setGrade, setPark],
  );
  const onBandDrop = useCallback(
    (band: ListSection, reference: AgentRef, from: DragFrom) => {
      const value = dropValue(band, from, new Date());
      if (value === undefined) return;
      setPark(reference, value !== null, value?.where === "working" ? "working" : "parked");
    },
    [setPark],
  );
  const acceptsGradeRow = useCallback(
    (grade: GradeGroup, reference: AgentRef) => gradeDropAllowed(grade, shownGrades.get(reference.key) ?? null),
    [],
  );

  const styles = useMemo(
    () => ({
      empty: {
        color: view.theme.colors.foregroundMuted,
        fontSize: 11,
        paddingHorizontal: 12,
        paddingVertical: 4,
      },
    }),
    [view.theme],
  );

  const look = settings?.look ?? null;
  const behaviour = settings?.behaviour ?? null;
  const foldable = behaviour?.foldOnClick ?? true;
  const waitingFolded = foldable && folded.waiting;
  const workingFolded = foldable && folded.working;
  const parkedFolded = foldable && folded.parked;
  const computerOf = (reference: AgentRef) => computerLabel(reference.hostId, thisServerId(), hosts);
  return (
    <ScrollView>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginHorizontal: 12, marginTop: 10 }}>
        <NewSessionButton view={view} keyHint={behaviour?.newKey ?? true} onPress={() => setLauncherOpen(true)} />
        <SettingsButton view={view} onPress={() => setSettingsOpen(true)} />
        <NoteButton view={view} />
      </View>
      <FocusSwitch view={view} focus={focus} line={filterLine(focus, chipName, hidden.length + keptHidden)}>
        {settings ? <CategoryChips view={view} chips={chips} chip={chip} dragging={dragging} /> : null}
      </FocusSwitch>
      <LauncherModal open={launcherOpen} onOpenChange={setLauncherOpen} theme={view.theme} onStarted={onStarted} />
      <SettingsModal open={settingsOpen} onOpenChange={setSettingsOpen} theme={view.theme} />
      {opening ? (
        <OpenWhenListed key={opening.agentId} target={opening} view={view} onDone={doneOpening} />
      ) : null}
      {/* Until the settings are known (at most a moment on a fresh device) the list waits. */}
      {look && behaviour && focused ? (
        <>
          <CountLine look={look} count={waitingCount} theme={view.theme} />
          <GradeFocusList
            look={look}
            theme={view.theme}
            focus={focused}
            waitingAlert={warningActive(waitingCount, behaviour.waitingWarning)}
            renderEntry={(entry, section) =>
              entryView(entry, {
                view,
                look,
                waiting: section === "waiting",
                setGrade,
                setPark,
                categories: list,
                folders,
                hosts,
                computerOf,
              })
            }
            renderOverview={(item) => overviewView(item, view, look, setGrade)}
            overviewOpen={overviewOpen}
            onToggleOverview={overviewFoldStore.toggle}
            renderGoals={(grade) => <GradeGoals theme={view.theme} grade={grade} goals={goals} />}
            onDrop={onBandDrop}
            acceptsRow={acceptsGradeRow}
            empty={emptyLine(0, notConnected, "Nothing here.")}
            emptyStyle={styles.empty}
          />
        </>
      ) : look && behaviour && byGrade ? (
        <>
          <CountLine look={look} count={waitingCount} theme={view.theme} />
          <GradeList
            look={look}
            theme={view.theme}
            blocks={blocks}
            waitingAlert={warningActive(waitingCount, behaviour.waitingWarning)}
            foldable={foldable}
            onToggleGrade={gradeFoldStore.toggle}
            renderEntry={(entry, section) =>
              entryView(entry, {
                view,
                look,
                waiting: section === "waiting",
                setGrade,
                setPark,
                categories: list,
                folders,
                hosts,
                computerOf,
              })
            }
            onDrop={onBandDrop}
            acceptsRow={acceptsGradeRow}
            empty={emptyLine(0, notConnected, "Nothing here.")}
            emptyStyle={styles.empty}
          />
        </>
      ) : look && behaviour ? (
        <>
          <CountLine look={look} count={waitingCount} theme={view.theme} />
          <DropBand section="waiting" onDrop={onBandDrop}>
            <SectionBand
              look={look}
              section="waiting"
              label="Waiting"
              count={waitingCount}
              theme={view.theme}
              alert={warningActive(waitingCount, behaviour.waitingWarning)}
              folded={waitingFolded}
              onToggle={foldable ? () => foldStore.toggle("waiting") : undefined}
            />
            {!waitingFolded ? <EmptyLine style={styles.empty} text={emptyLine(waitingCount, notConnected, "Nothing waiting.")} /> : null}
            {(waitingFolded ? [] : waitingEntries).map((entry) =>
              entryView(entry, {
                view,
                look,
                waiting: true,
                setGrade,
                setPark,
                categories: list,
                folders,
                hosts,
                computerOf,
              }),
            )}
          </DropBand>
          {/* The whole Working section (band, empty line and rows) takes a dropped waiting row.
              With "Show Working" off the section is not there, so it takes nothing. */}
          {behaviour.showWorking ? (
            <DropBand section="working" onDrop={onBandDrop}>
              <SectionBand
                look={look}
                section="working"
                label="Working"
                count={workingCount}
                theme={view.theme}
                folded={workingFolded}
                onToggle={foldable ? () => foldStore.toggle("working") : undefined}
              />
              {!workingFolded ? <EmptyLine style={styles.empty} text={emptyLine(workingCount, notConnected, "Nothing running.")} /> : null}
              {(workingFolded ? [] : workingEntries).map((entry) =>
                entryView(entry, {
                  view,
                  look,
                  waiting: false,
                  setGrade,
                  setPark,
                  categories: list,
                  folders,
                  hosts,
                  computerOf,
                }),
              )}
            </DropBand>
          ) : null}
          {/* Always shown, also when empty (then only the band), so it stays a drop target. The
              whole section (band and rows) takes the drop, not only the band. */}
          <DropBand section="parked" onDrop={onBandDrop}>
            <SectionBand
              look={look}
              section="parked"
              label="Parked"
              count={parkedCount}
              theme={view.theme}
              folded={parkedFolded}
              onToggle={foldable ? () => foldStore.toggle("parked") : undefined}
            />
            {(parkedFolded ? [] : parkedEntries).map((entry) =>
              entryView(entry, {
                view,
                look,
                waiting: false,
                setGrade,
                setPark,
                categories: list,
                folders,
                hosts,
                computerOf,
              }),
            )}
          </DropBand>
        </>
      ) : null}
    </ScrollView>
  );
}

interface EntryContext {
  view: PluginSidebarViewProps;
  look: Look;
  waiting: boolean;
  setGrade: (reference: AgentRef, grade: Grade | null) => void;
  setPark: SetPark;
  categories: readonly Category[];
  folders: FolderOverrides;
  hosts: readonly { serverId: string; label: string; status: string }[];
  computerOf: (reference: AgentRef) => string;
}

// One entry of a section: a live row, a kept row of a computer that is not connected, or the thin
// line between two grade groups. All in one flat, keyed list, so a row keeps its place in the
// tree (and its hover, its drag) when a new grade moves it into another group.
function entryView(entry: SectionEntry<AgentRef, CachedRow>, context: EntryContext) {
  if (entry.kind === "line") return <GroupLine key={entry.key} theme={context.view.theme} />;
  if (entry.kind === "kept") {
    return (
      <OfflineRow
        key={entry.key}
        row={entry.item}
        view={context.view}
        look={context.look}
        hosts={context.hosts}
        waiting={context.waiting}
        categories={context.categories}
        folders={context.folders}
      />
    );
  }
  return (
    <AgentRow
      key={entry.key}
      reference={entry.item}
      view={context.view}
      look={context.look}
      computer={context.computerOf(entry.item)}
      waiting={context.waiting}
      setGrade={context.setGrade}
      setPark={context.setPark}
      categories={context.categories}
      folders={context.folders}
    />
  );
}

// H2: one line of the overview under "One grade at a time". H2b: not selectable (no open, no
// drag, no hover or click target for the keys); only its grade boxes act. A kept row of a computer
// that is not connected is only shown.
function overviewView(
  item: OverviewItem<AgentRef, CachedRow>,
  view: PluginSidebarViewProps,
  look: Look,
  setGrade: (reference: AgentRef, grade: Grade | null) => void,
) {
  const entry = item.entry;
  if (entry.kind === "line") return null;
  if (entry.kind === "kept") {
    return (
      <OverviewLine
        key={entry.key}
        look={look}
        theme={view.theme}
        title={entry.item.title ?? "Untitled agent"}
        status={item.status}
        grade={gradeOf(entry.item)}
      />
    );
  }
  return <OverviewAgentLine key={entry.key} reference={entry.item} status={item.status} view={view} look={look} setGrade={setGrade} />;
}

function OverviewAgentLine({
  reference,
  status,
  view,
  look,
  setGrade,
}: {
  reference: AgentRef;
  status: OverviewItem<AgentRef, CachedRow>["status"];
  view: PluginSidebarViewProps;
  look: Look;
  setGrade: (reference: AgentRef, grade: Grade | null) => void;
}) {
  const agent = useAgent(reference);
  const grade = agent ? gradeOf(agent) : null;
  // The same rule as the grade boxes on a row: a click sets the grade, a click on the set one clears
  // it. The list is grouped by grade, so the session moves at once.
  const onGrade = useCallback(
    (value: Grade) => setGrade(reference, grade === value ? null : value),
    [setGrade, reference, grade],
  );
  return <OverviewLine look={look} theme={view.theme} title={agent?.title ?? "Untitled agent"} status={status} grade={grade} onGrade={onGrade} />;
}

// The thin line between two grade groups: 1 px in the theme's muted border colour (so it follows
// light and dark), a few pixels of space. No label, no pointer events: it is not a row and not a
// drop target, so a drag passes over it to the section it sits in.
function GroupLine({ theme }: { theme: PluginSidebarViewProps["theme"] }) {
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      style={{ height: 1, marginVertical: 2, marginHorizontal: 12, backgroundColor: theme.colors.border }}
    />
  );
}

// A section (its band and its rows) that accepts a dragged row (L9). On web the View is the DOM
// element itself.
function DropBand({
  section,
  onDrop,
  children,
}: {
  section: ListSection;
  onDrop: (band: ListSection, reference: AgentRef, from: DragFrom) => void;
  children: ReactNode;
}) {
  const node = useRef<View>(null);
  useEffect(
    () => attachBandDrop(node.current, section, (reference, from) => onDrop(section, reference, from)),
    [section, onDrop],
  );
  return <View ref={node}>{children}</View>;
}

// The muted line under an empty section band: "Nothing waiting." or, when a computer is not
// connected, its name (O1).
function EmptyLine({ style, text }: { style: object; text: string | null }) {
  return text ? <Text style={style}>{text}</Text> : null;
}

// O1: a kept row of a computer that is not connected: greyed out and read-only. No ×, no park,
// no rename, no drag, no grade keys, no category list; a click does nothing. The note ("Mac not
// connected") leads its details line.
const OFFLINE_OPACITY = 0.5;

function OfflineRow({
  row,
  view,
  look,
  hosts,
  waiting,
  categories,
  folders,
}: {
  row: CachedRow;
  view: PluginSidebarViewProps;
  look: Look;
  hosts: readonly { serverId: string; label: string; status: string }[];
  waiting: boolean;
  categories: readonly Category[];
  folders: FolderOverrides;
}) {
  const colors = view.theme.colors;
  const metrics = rowMetrics(look);
  const note = notConnectedNote(row.hostId, thisServerId(), hosts);
  const title = row.title ?? "Untitled agent";
  const node = useRef<View>(null);
  useEffect(() => setDomTitle(node.current, note + " \u2014 last known state, read-only"), [note]);
  const grade = gradeOf(row);
  const category = categoryOf(row, categories, folders);
  const tagHeight = look.rowText === "large" ? 20 : look.rowText === "small" ? 16 : 18;
  const detailProps = {
    look,
    theme: view.theme,
    folder: folderName(row.cwd),
    // The note already names the computer.
    computer: "",
    agent: agentLabel(row.provider),
    reason: null,
    note,
  };
  return (
    <View
      ref={node}
      accessibilityLabel={title + ", " + note}
      style={{ flexDirection: "row", alignItems: "center", minHeight: metrics.minHeight, paddingRight: 8, opacity: OFFLINE_OPACITY }}
    >
      <View style={{ flex: 1, minWidth: 0, paddingLeft: 12, paddingRight: 6, paddingVertical: metrics.paddingVertical }}>
        <Text numberOfLines={1} style={{ color: colors.foreground, ...metrics.title }}>
          {title}
        </Text>
        {waiting && look.row.waitingTime && row.since !== null ? (
          <WaitingDetails {...detailProps} since={row.since} />
        ) : (
          <RowDetails {...detailProps} waitingText={null} />
        )}
      </View>
      <View
        style={{ maxWidth: 84, height: tagHeight, marginRight: 6, paddingHorizontal: 5, borderRadius: 4, borderWidth: 1, borderColor: colors.border, justifyContent: "center" }}
      >
        <Text numberOfLines={1} style={{ fontSize: look.rowText === "large" ? 11 : 10, lineHeight: 12, color: colors.foregroundMuted }}>
          {category.category.name}
        </Text>
      </View>
      <View style={{ flexDirection: "row", gap: 3 }}>
        {GRADES.map((value) => (
          <GradeBox key={value} value={value} selected={grade === value} look={look} theme={view.theme} />
        ))}
      </View>
      {/* Where the × sits on a live row, so the grade boxes line up. */}
      <View style={{ width: tagHeight, height: tagHeight, marginLeft: 4 }} />
    </View>
  );
}

// "+ New session" at the top of the view. Key N (if switched on) and the Command Center open
// the same dialog.
function NewSessionButton({
  view,
  keyHint,
  onPress,
}: {
  view: PluginSidebarViewProps;
  keyHint: boolean;
  onPress: () => void;
}) {
  const colors = view.theme.colors;
  const styles = useMemo(
    () => ({
      button: {
        flex: 1,
        paddingVertical: 7,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: colors.accent,
        alignItems: "center" as const,
      },
      text: { color: colors.accent, fontSize: 13, lineHeight: 18, fontWeight: "700" as const },
    }),
    [colors],
  );
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={keyHint ? "New session (key N)" : "New session"} onPress={onPress} style={styles.button}>
      <Text style={styles.text}>+ New session</Text>
    </Pressable>
  );
}

// The gear next to "+ New session": opens the Cockpit settings.
function SettingsButton({ view, onPress }: { view: PluginSidebarViewProps; onPress: () => void }) {
  const colors = view.theme.colors;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Cockpit settings"
      onPress={onPress}
      hitSlop={4}
      style={{
        width: 34,
        alignSelf: "stretch",
        borderRadius: 6,
        borderWidth: 1,
        borderColor: colors.border,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Icon name="Settings" size={16} color={colors.foregroundMuted} />
    </Pressable>
  );
}

// N8: "Note" right of the gear: shows the scratch note left of the chat on screen, or hides it.
// Filled while the note is open. Older apps (no layout API) open it in the file panel instead.
function NoteButton({ view }: { view: PluginSidebarViewProps }) {
  const colors = view.theme.colors;
  const mode = useSyncExternalStore(noteMode.subscribe, noteMode.get, noteMode.get);
  const open = noteCanToggle() && mode === "open";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={open ? "Note is open. Hide the note" : "Show the note for this chat"}
      accessibilityState={{ selected: open }}
      onPress={() => toggleNote((m) => console.log("[session-cockpit] notes: " + m))}
      hitSlop={4}
      style={{
        alignSelf: "stretch",
        flexDirection: "row",
        gap: 4,
        paddingHorizontal: 8,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: open ? colors.accent : colors.border,
        backgroundColor: open ? colors.accent : "transparent",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Icon name="StickyNote" size={14} color={open ? colors.accentForeground : colors.foregroundMuted} />
      <Text style={{ color: open ? colors.accentForeground : colors.foregroundMuted, fontSize: 12, lineHeight: 16 }}>Note</Text>
    </Pressable>
  );
}

// The focus switch under "+ New session": All / Hide C / A only. While a focus is on, the active
// part is filled and a muted line says how many sessions are hidden. The category chips (K3) sit
// between the switch and the line.
function FocusSwitch({
  view,
  focus,
  line,
  children,
}: {
  view: PluginSidebarViewProps;
  focus: Focus;
  line: string | null;
  children?: ReactNode;
}) {
  const colors = view.theme.colors;
  return (
    <View style={{ marginHorizontal: 12, marginTop: 8 }}>
      <View
        accessibilityRole="radiogroup"
        accessibilityLabel="Focus"
        style={{ flexDirection: "row", borderRadius: 6, borderWidth: 1, borderColor: focus === "all" ? colors.border : colors.accent, overflow: "hidden" }}
      >
        {FOCUS_OPTIONS.map(([value, text]) => {
          const selected = value === focus;
          const lit = selected && value !== "all";
          return (
            <Pressable
              key={value}
              accessibilityRole="radio"
              accessibilityState={{ selected }}
              accessibilityLabel={"Focus: " + text}
              onPress={() => focusStore.set(value)}
              style={{
                flex: 1,
                paddingVertical: 4,
                alignItems: "center",
                backgroundColor: lit ? colors.accent : selected ? colors.surface2 : undefined,
              }}
            >
              <Text
                style={{
                  fontSize: 12,
                  lineHeight: 16,
                  fontWeight: selected ? "700" : "500",
                  color: lit ? colors.accentForeground : selected ? colors.foreground : colors.foregroundMuted,
                }}
              >
                {text}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {children}
      {line ? (
        <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 15, paddingTop: 3 }}>{line}</Text>
      ) : null}
    </View>
  );
}

// K3: the chip row: All, then the categories with sessions, each with its count. One click picks a
// category, a second click (or All) shows everything. The chips wrap in a narrow sidebar. Hidden
// while there is nothing to choose between. K7: while a row is dragged, every category shows (also
// empty ones) and each takes the row as the user's own pick; "All" takes nothing.
function CategoryChips({
  view,
  chips,
  chip,
  dragging,
}: {
  view: PluginSidebarViewProps;
  chips: Chip[];
  chip: string | null;
  dragging: boolean;
}) {
  const colors = view.theme.colors;
  if (chips.length <= 1 && !dragging) return null;
  return (
    <View accessibilityLabel="Categories" style={{ flexDirection: "row", flexWrap: "wrap", gap: 4, paddingTop: 6 }}>
      {chips.map((item) => {
        const lit = item.selected && item.id !== null;
        const body = (
          <Pressable
            key={item.id ?? "all"}
            accessibilityRole="button"
            accessibilityState={{ selected: item.selected }}
            accessibilityLabel={"Category: " + item.label + ", " + item.count}
            onPress={() => categoryChipStore.set(nextChip(chip, item.id))}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              paddingHorizontal: 8,
              paddingVertical: 2,
              borderRadius: 999,
              borderWidth: 1,
              borderColor: lit ? colors.accent : dragging && item.id !== null ? colors.foregroundMuted : colors.border,
              borderStyle: dragging && item.id !== null && !lit ? "dashed" : "solid",
              backgroundColor: lit ? colors.accent : item.selected ? colors.surface2 : undefined,
            }}
          >
            <Text
              numberOfLines={1}
              style={{
                fontSize: 11,
                lineHeight: 15,
                fontWeight: item.selected ? "700" : "500",
                color: lit ? colors.accentForeground : item.selected ? colors.foreground : colors.foregroundMuted,
              }}
            >
              {item.label} {item.count}
            </Text>
          </Pressable>
        );
        return chipTakesDrop(item) ? (
          <ChipDrop key={item.id} id={item.id} color={colors.accent}>
            {body}
          </ChipDrop>
        ) : (
          body
        );
      })}
    </View>
  );
}

// K7: a chip that takes a dragged row (browser drag or the pointer fallback, as the sections do).
// The row's own pick function (shownPick) writes the category, so Mac rows work the same way.
function ChipDrop({ id, color, children }: { id: string; color: string; children: ReactNode }) {
  const node = useRef<View>(null);
  useEffect(
    () => attachChipDrop(node.current, color, (reference) => shownPick.get(reference.key)?.(id)),
    [id, color],
  );
  return (
    <View ref={node} style={{ borderRadius: 999 }}>
      {children}
    </View>
  );
}

// Opens a just-started agent once the app lists it, so navigation gets the app's own ref.
const OPEN_FALLBACK_MS = 5000;

function OpenWhenListed({
  target,
  view,
  onDone,
}: {
  target: StartedTarget;
  view: PluginSidebarViewProps;
  onDone: () => void;
}) {
  const refs = useAgents({ hosts: [target.serverId], where: (agent) => agent.id === target.agentId });
  const reference = refs[0];
  const opened = useRef(false);
  const navigation = view.navigation;
  useEffect(() => {
    if (!reference || opened.current) return;
    opened.current = true;
    navigation.openAgent(reference);
    onDone();
  }, [reference, navigation, onDone]);
  useEffect(() => {
    const timer = setTimeout(() => {
      if (opened.current) return;
      opened.current = true;
      navigation.openAgent({
        kind: "agent",
        key: JSON.stringify([target.serverId, target.agentId]),
        hostId: target.serverId,
        id: target.agentId,
      });
      onDone();
    }, OPEN_FALLBACK_MS);
    return () => clearTimeout(timer);
  }, [target, navigation, onDone]);
  return null;
}

// Two presses on the same row within this time rename instead of open.
const DOUBLE_PRESS_MS = 450;
// Opening the agent may move focus to its message field right after the first press. A blur
// this soon after the field appeared refocuses the field instead of cancelling.
const BLUR_GRACE_MS = 400;

function AgentRow({
  reference,
  view,
  look,
  computer,
  waiting,
  setGrade,
  setPark,
  categories,
  folders,
}: {
  reference: AgentRef;
  view: PluginSidebarViewProps;
  look: Look;
  computer: string;
  waiting: boolean;
  setGrade: (reference: AgentRef, grade: Grade | null) => void;
  setPark: SetPark;
  /** The categories in play (K5): the list and the folder categories with sessions. */
  categories: readonly Category[];
  folders: FolderOverrides;
}) {
  const agent = useAgent(reference);
  useHelperHolds();
  const grade = agent ? gradeOf(agent) : null;
  const parkWhereNow = agent ? parkWhere(agent) : null;
  // What dragging, the pill and key w do with this row: park it, send it back (a parked row, or a
  // row marked "helper" in Working), or nothing.
  const parkAction: DragFrom | null = !agent
    ? null
    : parkWhereNow === "working"
      ? "working"
      : parkWhereNow === "parked"
        ? "parked"
        : waiting && canPark(agent)
          ? "waiting"
          : null;
  const rowNode = useRef<View>(null);
  const paseo = usePaseo();
  // Close button: shown while the mouse is on the row; where there is no hover it stays dimmed.
  const [hovered, setHovered] = useState(false);
  const [hoverable, setHoverable] = useState(Platform.OS === "web");
  const [confirming, setConfirming] = useState(false);
  const [closing, setClosing] = useState(false);
  const [closeError, setCloseError] = useState<string | null>(null);
  // K4: the category list under the row, open or not. K6: its "+ New…" field, open or not.
  const [picking, setPicking] = useState(false);
  const [creating, setCreating] = useState(false);
  const putSettings = useRpc(setSettingsRpc);
  const rename = useRpc(renameAgentRpc);
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  // The new name until the agent's own title changes, so the list shows it at once.
  const [pending, setPending] = useState<{ title: string; previous: string | null } | null>(null);
  const lastPress = useRef(0);
  const editStarted = useRef(0);
  const editDone = useRef(false);
  const input = useRef<NativeTextInput>(null);
  const agentTitle = agent ? agent.title : null;
  useEffect(() => {
    if (pending && agentTitle !== pending.previous) setPending(null);
  }, [agentTitle, pending]);
  useEffect(() => {
    shownGrades.set(reference.key, grade);
    return () => {
      shownGrades.delete(reference.key);
    };
  }, [reference, grade]);
  useEffect(() => {
    shownPark.set(reference.key, parkAction);
    return () => {
      shownPark.delete(reference.key);
    };
  }, [reference, parkAction]);
  // Keys act only on rows on screen: a row that unmounts (e.g. its section folds) is forgotten.
  useEffect(() => () => rowGone(reference), [reference]);
  // K7: every row can be dragged onto a category chip; rows no section takes go as "fixed". Not
  // while a name is typed (rename, or a new category).
  const dragFrom: DragFrom | null = editing || creating ? null : parkAction ?? "fixed";
  useEffect(
    () => attachRowDrag(rowNode.current, reference, dragFrom),
    [reference, dragFrom],
  );
  useEffect(() => {
    const stop = attachRowHover(rowNode.current, setHovered);
    setHoverable(stop !== null);
    return stop ?? undefined;
  }, []);
  // Escape cancels "close anyway?" (web and the desktop app).
  useEffect(() => {
    if (!confirming || Platform.OS !== "web") return;
    const doc = (globalThis as { document?: { addEventListener?: Function; removeEventListener?: Function } }).document;
    if (!doc?.addEventListener || !doc.removeEventListener) return;
    const onKey = (event: any) => {
      if (event?.key !== "Escape") return;
      event.preventDefault?.();
      event.stopPropagation?.();
      setConfirming(false);
    };
    doc.addEventListener("keydown", onKey, true);
    return () => doc.removeEventListener?.("keydown", onKey, true);
  }, [confirming]);
  // Escape closes the category list too; with the "+ New…" field open it closes only the field.
  useEffect(() => {
    if (!picking || Platform.OS !== "web") return;
    const doc = (globalThis as { document?: { addEventListener?: Function; removeEventListener?: Function } }).document;
    if (!doc?.addEventListener || !doc.removeEventListener) return;
    const onKey = (event: any) => {
      if (event?.key !== "Escape") return;
      event.preventDefault?.();
      event.stopPropagation?.();
      if (creating) setCreating(false);
      else setPicking(false);
    };
    doc.addEventListener("keydown", onKey, true);
    return () => doc.removeEventListener?.("keydown", onKey, true);
  }, [picking, creating]);
  useEffect(() => {
    if (!picking) setCreating(false);
  }, [picking]);
  // K4: The user's own pick (or Automatic), stored on the session; works for Mac rows the same way.
  const pickCategory = useCallback(
    (id: string | null) => {
      setPicking(false);
      setCreating(false);
      if (!agent) return;
      paseo.agents
        .ref(reference)
        .setMetadata(pickPatch(agent, id) as unknown as MetadataPatch)
        .catch((error: unknown) =>
          toast.show("Could not save the category: " + (error instanceof Error ? error.message : String(error)), {
            variant: "error",
          }),
        );
    },
    [agent, paseo, reference, toast],
  );
  // K7: a drop on a chip picks like a click in the list.
  useEffect(() => {
    shownPick.set(reference.key, (id) => pickCategory(id));
    return () => {
      shownPick.delete(reference.key);
    };
  }, [reference, pickCategory]);
  // K6: "+ New…": an existing name is reused; a new one goes into the list (with the session's
  // project folder as its rule) and is saved first, then the session is put into it.
  const createCategory = useCallback(
    (raw: string) => {
      if (!agent) return;
      const saved = settingsCache.snapshot();
      if (!saved || !settingsCache.known()) {
        toast.show("The categories are still loading. Try again in a moment.", { variant: "error" });
        return;
      }
      const result = newFromRow(saved.categories.list, categories, raw, agent.cwd);
      if (result.kind === "ignore") return;
      if (result.kind === "error") {
        toast.show(result.error, { variant: "error" });
        return;
      }
      if (result.kind === "existing") {
        pickCategory(result.id);
        return;
      }
      setCreating(false);
      setPicking(false);
      void settingsCache.saveCategories(putSettings, { ...saved.categories, list: result.list }).then((done) => {
        if (done.ok) pickCategory(result.id);
        else toast.show("Could not add the category: " + done.error, { variant: "error" });
      });
    },
    [agent, categories, pickCategory, putSettings, toast],
  );
  useEffect(() => {
    if (!closeError) return;
    const timer = setTimeout(() => setCloseError(null), CLOSE_ERROR_MS);
    return () => clearTimeout(timer);
  }, [closeError]);
  // Archive, as closing the tab does. Checked again here: only a session in the Cockpit list.
  const doClose = useCallback(() => {
    setConfirming(false);
    if (closing || !canClose(agent)) return;
    setClosing(true);
    setCloseError(null);
    void closeSession(paseo, agent).then((result) => {
      setClosing(false);
      if (!result.ok && !result.refused) setCloseError("Could not close: " + result.error);
    });
  }, [agent, closing, paseo]);
  const pressClose = useCallback(() => {
    if (!canClose(agent)) return;
    if (closeNeedsConfirm(agent)) setConfirming(true);
    else doClose();
  }, [agent, doClose]);

  const open = useCallback(() => {
    const now = Date.now();
    if (now - lastPress.current < DOUBLE_PRESS_MS) {
      lastPress.current = 0;
      // The row under the mouse is no longer a key target while its name is edited.
      rowHoverOut(reference);
      editStarted.current = now;
      editDone.current = false;
      setDraft(pending?.title ?? agentTitle ?? "");
      setEditing(true);
      return;
    }
    lastPress.current = now;
    rowClicked(reference);
    view.navigation.openAgent(reference);
  }, [view.navigation, reference, pending, agentTitle]);

  // `raw` null cancels. Empty or unchanged input cancels too.
  const finishEdit = useCallback(
    (raw: string | null) => {
      if (editDone.current) return;
      editDone.current = true;
      setEditing(false);
      const next = raw === null ? null : cleanTitle(raw);
      const current = pending?.title ?? agentTitle;
      if (!next || next === current) return;
      setPending({ title: next, previous: agentTitle });
      // Mac rows: the Mac add-on renames through the Mac's CLI. Others: this server's rename call.
      const call: Promise<{ ok: boolean; error?: string }> =
        renameRoute(reference.hostId) === "mac"
          ? renameOnMac(macFetch, reference.id, next)
          : rename({ agentId: reference.id, title: next });
      call
        .then((result) => {
          if (!result.ok) throw new Error(result.error ?? "unknown error");
        })
        .catch((error: unknown) => {
          setPending(null);
          toast.show("Could not rename: " + (error instanceof Error ? error.message : String(error)), {
            variant: "error",
          });
        });
    },
    [pending, agentTitle, rename, reference, toast],
  );
  const onBlur = useCallback(() => {
    if (editDone.current) return;
    if (Date.now() - editStarted.current < BLUR_GRACE_MS) {
      setTimeout(() => input.current?.focus(), 0);
      return;
    }
    finishEdit(null);
  }, [finishEdit]);
  const hoverIn = useCallback(() => rowHoverIn(reference), [reference]);
  const hoverOut = useCallback(() => rowHoverOut(reference), [reference]);

  const colors = view.theme.colors;
  const active = view.active.agent?.key === reference.key;
  const marker = usePendingMarker(reference.hostId, reference.id);
  const newText = markerText(marker);
  const metrics = rowMetrics(look);
  const styles = useMemo(
    () => ({
      row: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        minHeight: metrics.minHeight,
        paddingRight: 8,
        backgroundColor: active ? colors.surface2 : undefined,
      },
      main: { flex: 1, minWidth: 0, paddingLeft: 12, paddingRight: 6, paddingVertical: metrics.paddingVertical },
      title: { color: colors.foreground, ...metrics.title },
      input: {
        color: colors.foreground,
        ...metrics.title,
        height: metrics.title.lineHeight + 2,
        paddingVertical: 0,
        paddingHorizontal: 4,
        borderWidth: 1,
        borderRadius: 3,
        borderColor: colors.accent,
        backgroundColor: colors.surface0,
      },
      grades: { flexDirection: "row" as const, gap: 3 },
    }),
    [colors, active, look.rowText, look.spacing],
  );
  if (!agent) return null;
  const reason = reasonOf(agent);
  const title = pending?.title ?? agent.title ?? "Untitled agent";
  const category = categoryOf(agent, categories, folders);
  const detailProps = {
    look,
    theme: view.theme,
    folder: folderName(agent.cwd),
    computer,
    agent: agentLabel(agent.provider),
    reason: waiting ? reasonMarker(reason) : helpersRunning(agent) ? helpersMarker() : null,
  };
  const details =
    waiting && look.row.waitingTime ? (
      <WaitingDetails {...detailProps} since={waitingSince(agent)} />
    ) : (
      <RowDetails {...detailProps} waitingText={null} />
    );
  return (
    <View ref={rowNode}>
    <View style={styles.row}>
      {editing ? (
        <View style={styles.main}>
          <TextInput
            ref={input}
            value={draft}
            onChangeText={setDraft}
            autoFocus
            selectTextOnFocus
            maxLength={TITLE_MAX}
            accessibilityLabel={"New name for " + title}
            onSubmitEditing={() => finishEdit(draft)}
            onKeyPress={(event) => {
              if (event.nativeEvent.key !== "Escape") return;
              event.preventDefault();
              event.stopPropagation();
              finishEdit(null);
            }}
            onBlur={onBlur}
            style={styles.input}
          />
          {details}
        </View>
      ) : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={"Open " + title}
          onPress={open}
          onHoverIn={hoverIn}
          onHoverOut={hoverOut}
          style={styles.main}
        >
          <Text numberOfLines={1} style={styles.title}>
            {title}
          </Text>
          {details}
        </Pressable>
      )}
      {newText ? (
        <Text
          numberOfLines={1}
          accessibilityLabel={newText.replace("new", "new page" + (marker && marker.count > 1 ? "s" : "")) + " waiting for this session"}
          style={{ color: colors.accent, fontSize: 10, fontWeight: "600", marginRight: 6 }}
        >
          {newText}
        </Text>
      ) : null}
      <CategoryTag
        look={look}
        theme={view.theme}
        name={category.category.name}
        hand={category.source === "hand"}
        open={picking}
        onPress={() => setPicking((value) => !value)}
        onHoverIn={hoverIn}
        onHoverOut={hoverOut}
      />
      {parkAction === "waiting" ? (
        <ParkButton
          look={look}
          theme={view.theme}
          onPress={() => setPark(reference, true)}
          onHoverIn={hoverIn}
          onHoverOut={hoverOut}
        />
      ) : parkAction === "parked" ? (
        <ParkPill
          parked
          look={look}
          theme={view.theme}
          onPress={() => setPark(reference, false)}
          onHoverIn={hoverIn}
          onHoverOut={hoverOut}
        />
      ) : parkAction === "working" ? (
        <HelperMarker look={look} theme={view.theme} />
      ) : null}
      <View style={styles.grades}>
        {GRADES.map((value) => (
          <GradeBox
            key={value}
            value={value}
            selected={grade === value}
            look={look}
            theme={view.theme}
            onPress={() => setGrade(reference, grade === value ? null : value)}
            onHoverIn={hoverIn}
            onHoverOut={hoverOut}
          />
        ))}
      </View>
      <CloseButton
        look={look}
        theme={view.theme}
        busy={closing}
        visibility={confirming || hovered ? "shown" : hoverable ? "hidden" : "dimmed"}
        onPress={pressClose}
        onHoverIn={hoverIn}
        onHoverOut={hoverOut}
      />
    </View>
    {picking ? (
      <CategoryPicker
        theme={view.theme}
        options={pickOptions(agent, categories, folders)}
        onPick={pickCategory}
        creating={creating}
        onStartNew={() => setCreating(true)}
        onCreate={createCategory}
      />
    ) : null}
    {confirming ? (
      <CloseConfirm theme={view.theme} onClose={doClose} onCancel={() => setConfirming(false)} />
    ) : null}
    {closeError ? (
      <Text numberOfLines={2} style={{ color: colors.statusDanger, fontSize: 11, paddingLeft: 12, paddingRight: 8, paddingBottom: 3 }}>
        {closeError}
      </Text>
    ) : null}
    </View>
  );
}

// The app's fetch, where a window can reach the Mac add-on on 127.0.0.1 (web and the desktop app).
const macFetch =
  Platform.OS === "web" && typeof fetch === "function"
    ? (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) =>
        fetch(url, init)
    : null;

// How long a failed close stays noted on the row.
const CLOSE_ERROR_MS = 8000;

// The small × at the end of a row: closes the session (archives it, like closing its tab).
function CloseButton({
  look,
  theme,
  busy,
  visibility,
  onPress,
  onHoverIn,
  onHoverOut,
}: {
  look: Look;
  theme: PluginSidebarViewProps["theme"];
  busy: boolean;
  visibility: "shown" | "hidden" | "dimmed";
  onPress: () => void;
  onHoverIn: () => void;
  onHoverOut: () => void;
}) {
  const colors = theme.colors;
  const size = look.rowText === "large" ? 20 : look.rowText === "small" ? 16 : 18;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Close session (like closing its tab)"
      onPress={onPress}
      onHoverIn={onHoverIn}
      onHoverOut={onHoverOut}
      disabled={busy}
      hitSlop={3}
      style={{
        width: size,
        height: size,
        marginLeft: 4,
        borderRadius: 4,
        alignItems: "center",
        justifyContent: "center",
        // Hidden, not removed: the grade boxes do not shift when the mouse comes onto the row.
        opacity: visibility === "shown" ? 1 : visibility === "dimmed" ? 0.45 : 0,
      }}
    >
      <Text style={{ color: colors.foregroundMuted, fontSize: size - 4, lineHeight: size - 2, fontWeight: "600" }}>
        {busy ? "\u2026" : "\u00D7"}
      </Text>
    </Pressable>
  );
}

// K4: the small category tag on a row, before the park and grade buttons. Not inside the row's
// open button, so a click never opens the session. Muted when the category came by itself, in
// the normal text colour when the user picked it.
function CategoryTag({
  look,
  theme,
  name,
  hand,
  open,
  onPress,
  onHoverIn,
  onHoverOut,
}: {
  look: Look;
  theme: PluginSidebarViewProps["theme"];
  name: string;
  hand: boolean;
  open: boolean;
  onPress: () => void;
  onHoverIn: () => void;
  onHoverOut: () => void;
}) {
  const colors = theme.colors;
  const height = look.rowText === "large" ? 20 : look.rowText === "small" ? 16 : 18;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: open }}
      accessibilityLabel={"Category: " + name + ". Change category"}
      onPress={onPress}
      onHoverIn={onHoverIn}
      onHoverOut={onHoverOut}
      hitSlop={3}
      style={{
        maxWidth: 84,
        height,
        marginRight: 6,
        paddingHorizontal: 5,
        borderRadius: 4,
        borderWidth: 1,
        borderColor: open ? colors.accent : colors.border,
        justifyContent: "center",
      }}
    >
      <Text
        numberOfLines={1}
        style={{ fontSize: look.rowText === "large" ? 11 : 10, lineHeight: 12, color: hand ? colors.foreground : colors.foregroundMuted }}
      >
        {name}
      </Text>
    </Pressable>
  );
}

// K4: the list under a row after a click on its tag: Automatic, then every category. One click
// picks and closes; Escape or a second click on the tag closes without a change. K6: "+ New…" at
// the end turns into a name field: Enter makes the category and puts the session into it, Escape
// closes the field. The grade and park keys ignore it while it has the focus (keys.ts skips typing
// targets).
function CategoryPicker({
  theme,
  options,
  onPick,
  creating,
  onStartNew,
  onCreate,
}: {
  theme: PluginSidebarViewProps["theme"];
  options: PickOption[];
  onPick: (id: string | null) => void;
  creating: boolean;
  onStartNew: () => void;
  onCreate: (name: string) => void;
}) {
  const colors = theme.colors;
  const [name, setName] = useState("");
  useEffect(() => {
    if (!creating) setName("");
  }, [creating]);
  const box = {
    paddingHorizontal: 6,
    height: 20,
    borderRadius: 4,
    borderWidth: 1,
    justifyContent: "center" as const,
  };
  return (
    <View
      accessibilityLabel="Pick a category"
      style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 4, paddingLeft: 12, paddingRight: 8, paddingBottom: 4 }}
    >
      {options.map((option) => (
        <Pressable
          key={option.id ?? "automatic"}
          accessibilityRole="button"
          accessibilityState={{ selected: option.selected }}
          accessibilityLabel={"Category: " + option.label}
          onPress={() => onPick(option.id)}
          style={{
            ...box,
            borderColor: option.selected ? colors.accent : colors.border,
            backgroundColor: option.selected ? colors.accent : undefined,
          }}
        >
          <Text
            numberOfLines={1}
            style={{
              fontSize: 11,
              fontWeight: option.selected ? "700" : "500",
              color: option.selected ? colors.accentForeground : colors.foreground,
            }}
          >
            {option.label}
          </Text>
        </Pressable>
      ))}
      {creating ? (
        <TextInput
          value={name}
          onChangeText={setName}
          autoFocus
          maxLength={CATEGORY_NAME_MAX}
          placeholder="Name, then Enter"
          placeholderTextColor={colors.foregroundMuted}
          accessibilityLabel="Name of the new category"
          onSubmitEditing={() => onCreate(name)}
          style={{
            color: colors.foreground,
            fontSize: 11,
            height: 20,
            width: 130,
            paddingVertical: 0,
            paddingHorizontal: 4,
            borderWidth: 1,
            borderRadius: 4,
            borderColor: colors.accent,
            backgroundColor: colors.surface0,
          }}
        />
      ) : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="New category"
          onPress={onStartNew}
          style={{ ...box, borderColor: colors.border, borderStyle: "dashed" }}
        >
          <Text numberOfLines={1} style={{ fontSize: 11, fontWeight: "500", color: colors.foregroundMuted }}>
            {"+ New\u2026"}
          </Text>
        </Pressable>
      )}
    </View>
  );
}

// Asked under a row before a session that is still working is closed. Escape cancels too.
function CloseConfirm({
  theme,
  onClose,
  onCancel,
}: {
  theme: PluginSidebarViewProps["theme"];
  onClose: () => void;
  onCancel: () => void;
}) {
  const colors = theme.colors;
  const button = {
    paddingHorizontal: 8,
    height: 20,
    borderRadius: 4,
    borderWidth: 1,
    alignItems: "center" as const,
    justifyContent: "center" as const,
  };
  return (
    <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6, paddingLeft: 12, paddingRight: 8, paddingBottom: 4 }}>
      <Text style={{ color: colors.foreground, fontSize: 11 }}>{"Still working \u2014 close anyway?"}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="Close anyway" onPress={onClose} style={{ ...button, borderColor: colors.statusDanger }}>
        <Text style={{ color: colors.statusDanger, fontSize: 11, fontWeight: "600" }}>Close</Text>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel="Cancel" onPress={onCancel} style={{ ...button, borderColor: colors.border }}>
        <Text style={{ color: colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>Cancel</Text>
      </Pressable>
    </View>
  );
}

// Row details with a waiting time that moves on by itself.
function WaitingDetails({ since, ...props }: Omit<Parameters<typeof RowDetails>[0], "waitingText"> & { since: number }) {
  const now = useNow();
  return <RowDetails {...props} waitingText={formatWaiting(now - since)} />;
}

// L9: the small "P" box (a parking sign) on a waiting row moves it to Parked. Same size as the
// grade boxes and the ×, so the row keeps its height. Tooltip and label name key w while it is on.
function ParkButton({
  look,
  theme,
  onPress,
  onHoverIn,
  onHoverOut,
}: {
  look: Look;
  theme: PluginSidebarViewProps["theme"];
  onPress: () => void;
  onHoverIn: () => void;
  onHoverOut: () => void;
}) {
  const colors = theme.colors;
  const keyOn = useCockpitSettings()?.behaviour.parkKey ?? true;
  const label = keyOn ? "Park (w)" : "Park";
  const node = useRef<View>(null);
  useEffect(() => setDomTitle(node.current, label), [label]);
  const size = look.rowText === "large" ? 20 : look.rowText === "small" ? 16 : 18;
  return (
    <Pressable
      ref={node}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      onHoverIn={onHoverIn}
      onHoverOut={onHoverOut}
      hitSlop={3}
      style={{
        width: size,
        height: size,
        marginRight: 6,
        borderRadius: 4,
        borderWidth: 1,
        borderColor: colors.border,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Text style={{ fontSize: look.rowText === "large" ? 11 : 10, lineHeight: 12, fontWeight: "700", color: colors.foregroundMuted }}>
        P
      </Text>
    </Pressable>
  );
}

// A row dragged into Working while its session waits on a helper: a small muted marker, no
// button (drag the row back to "Waiting for you", or press key w). It goes back by itself with
// the session's next answer.
function HelperMarker({ look, theme }: { look: Look; theme: PluginSidebarViewProps["theme"] }) {
  const colors = theme.colors;
  const node = useRef<View>(null);
  useEffect(() => setDomTitle(node.current, HELPER_TIP), []);
  return (
    <View
      ref={node}
      accessibilityLabel={HELPER_TIP}
      style={{
        marginRight: 6,
        paddingHorizontal: 5,
        height: look.rowText === "large" ? 20 : look.rowText === "small" ? 16 : 18,
        borderRadius: 9,
        borderWidth: 1,
        borderColor: colors.border,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Text style={{ fontSize: look.rowText === "large" ? 11 : 10, lineHeight: 12, color: colors.foregroundMuted }}>
        helper
      </Text>
    </View>
  );
}

// L9: "unpark" on a parked row is the marker and the way back to "Waiting for you" (no ×, so it
// is never mistaken for the close button).
function ParkPill({
  parked,
  look,
  theme,
  onPress,
  onHoverIn,
  onHoverOut,
}: {
  parked: boolean;
  look: Look;
  theme: PluginSidebarViewProps["theme"];
  onPress: () => void;
  onHoverIn: () => void;
  onHoverOut: () => void;
}) {
  const colors = theme.colors;
  const style = useMemo(
    () => ({
      pill: {
        marginRight: 6,
        paddingHorizontal: 5,
        height: look.rowText === "large" ? 20 : look.rowText === "small" ? 16 : 18,
        borderRadius: 9,
        borderWidth: 1,
        borderColor: parked ? colors.accent : colors.border,
        alignItems: "center" as const,
        justifyContent: "center" as const,
      },
      text: {
        fontSize: look.rowText === "large" ? 11 : 10,
        lineHeight: 12,
        fontWeight: "600" as const,
        color: parked ? colors.accent : colors.foregroundMuted,
      },
    }),
    [look.rowText, parked, colors],
  );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={parked ? "Parked. Un-park: back to Waiting" : "Park until the next answer"}
      onPress={onPress}
      onHoverIn={onHoverIn}
      onHoverOut={onHoverOut}
      hitSlop={3}
      style={style.pill}
    >
      <Text style={style.text}>{parked ? "unpark" : "park"}</Text>
    </Pressable>
  );
}
