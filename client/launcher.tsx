import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Platform, Pressable, Text, View, type TextInput as NativeTextInput } from "react-native";
import {
  getPaseoClient,
  useHosts,
  useRpc,
  useSettings,
  type PluginHostProps,
  type PluginScreenProps,
} from "@getpaseo/plugin/client";
import { Modal, TextInput } from "@getpaseo/plugin/client/ui";
import { listFoldersRpc } from "../shared/contracts";
import { DEFAULT_BEHAVIOUR, defaultBehaviour } from "../shared/settings";
import { computerKind, macServerId, thisServerId } from "./hosts";
import {
  favouriteCandidate,
  folderCandidates,
  folderRootFor,
  labelFor,
  launchAgents,
  pickAgent,
  pickStartHost,
  macAgentChoices,
  type LaunchAgent,
  pushRecent,
  rememberAgent,
  resolveFolderInput,
  startPathError,
  suggestWithFavourites,
  type FolderCandidate,
  type HostChoice,
} from "./launcher-model";
import { launcherPrefs } from "./launcher-prefs";
import { createMacFolderSource, macCandidates, macLabel, type MacFolderList } from "./mac-folders";
import { startSession } from "./launcher-start";
import { useCockpitSettings } from "./settings-store";

type Theme = PluginHostProps["theme"];
type FolderList = { serverId: string | null; root: string; folders: string[] };

export interface StartedTarget {
  serverId: string;
  agentId: string;
}

// The last folder list, so the next open shows suggestions at once.
let cachedList: FolderList | null = null;
// M2: the Mac's own folder list, asked directly from the Paseo window on the Mac (desktop app and
// browser only). Kept two minutes in memory.
const macSource =
  Platform.OS === "web" && typeof fetch === "function"
    ? createMacFolderSource({ fetch: (url, init) => fetch(url, init) })
    : null;
// Focus attempts after opening: the modal or the Command Center may move focus as they settle.
const FOCUS_RETRIES_MS = [0, 120, 300];

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function keyInfo(event: { nativeEvent: unknown }) {
  const native = event.nativeEvent as { key?: string; shiftKey?: boolean; isComposing?: boolean };
  return { key: native.key ?? "", shift: Boolean(native.shiftKey), composing: Boolean(native.isComposing) };
}

export function LauncherForm({
  theme,
  onClose,
  onStarted,
}: {
  theme: Theme;
  /** Absent on the screen, which Paseo closes itself. */
  onClose?: () => void;
  onStarted(target: StartedTarget): void;
}) {
  const colors = theme.colors;
  const hosts = useHosts();
  const prefs = useSettings(launcherPrefs);
  const behaviour = useCockpitSettings()?.behaviour ?? null;
  const listFolders = useRpc(listFoldersRpc);

  const [list, setList] = useState<FolderList | null>(cachedList);
  const [listError, setListError] = useState<string | null>(null);
  const [macList, setMacList] = useState<MacFolderList | null>(() => macSource?.peek() ?? null);
  const [macError, setMacError] = useState<string | null>(null);
  const [hostId, setHostId] = useState<string | null>(null);
  const [agentPick, setAgentPick] = useState<string | null>(null);
  const [macChoices, setMacChoices] = useState<Record<string, { ready: LaunchAgent[]; hint: string | null }>>({});
  const [folderText, setFolderText] = useState("");
  const [picked, setPicked] = useState<FolderCandidate | null>(null);
  const [highlight, setHighlight] = useState(0);
  const [navigated, setNavigated] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const folderInput = useRef<NativeTextInput>(null);
  const messageInput = useRef<NativeTextInput>(null);
  const touched = useRef(false);

  const loadFolders = useCallback(
    (refresh: boolean) => {
      setListError(null);
      return listFolders(refresh ? { refresh: true } : {})
        .then((result) => {
          cachedList = result;
          setList(result);
        })
        .catch((failure: unknown) => setListError(errorText(failure)));
    },
    [listFolders],
  );
  useEffect(() => {
    void loadFolders(false);
  }, [loadFolders]);

  useEffect(() => {
    const timers = FOCUS_RETRIES_MS.map((delay) =>
      setTimeout(() => {
        if (!touched.current) folderInput.current?.focus();
      }, delay),
    );
    return () => timers.forEach(clearTimeout);
  }, []);

  const values =
    prefs.status === "ready"
      ? prefs.values
      : { lastHost: null, recents: {} as Record<string, string[]>, lastAgent: {} as Record<string, string> };
  const hostChoices: HostChoice[] = useMemo(
    () => hosts.map((host) => ({ serverId: host.serverId, label: host.label, status: host.status })),
    [hosts],
  );
  // The host the folder list belongs to. Without an id from the server, a single host is it.
  const searchHost = list ? (list.serverId ?? (hostChoices.length === 1 ? hostChoices[0]!.serverId : null)) : null;
  const chosenHost =
    hostId ??
    pickStartHost(behaviour?.startHost ?? DEFAULT_BEHAVIOUR.startHost, hostChoices, values.lastHost, searchHost, {
      server: thisServerId(),
      mac: macServerId(),
    });
  const chosen = hostChoices.find((host) => host.serverId === chosenHost) ?? null;
  // Other agents are asked for only on the Mac: its own provider list says which are ready.
  const askMacAgents = computerKind(chosenHost) === "mac" && chosen?.status === "online" ? chosenHost : null;
  useEffect(() => {
    if (!askMacAgents) return;
    let live = true;
    getPaseoClient(askMacAgents)
      .providers.snapshot({})
      .then((snapshot) => {
        if (live) setMacChoices((prev) => ({ ...prev, [askMacAgents]: macAgentChoices(snapshot) }));
      })
      .catch(() => {
        if (live) setMacChoices((prev) => ({ ...prev, [askMacAgents]: { ready: [], hint: null } }));
      });
    return () => {
      live = false;
    };
  }, [askMacAgents]);
  const agentHint = chosenHost ? (macChoices[chosenHost]?.hint ?? null) : null;
  const agents = useMemo(
    () => launchAgents(chosenHost, chosenHost ? (macChoices[chosenHost]?.ready ?? []) : []),
    [chosenHost, macChoices],
  );
  const agentId = pickAgent(agents, agentPick ?? (chosenHost ? values.lastAgent[chosenHost] : null));
  const searchable = Boolean(list && chosenHost && chosenHost === searchHost);
  // On this server the configured root holds, even while the list loads or has failed.
  const root = folderRootFor(chosenHost);
  // M2: on the Mac the suggestions come from the Mac itself; the server's checks stay untouched.
  const isMac = computerKind(chosenHost) === "mac";
  const macSearchable = isMac && macList !== null;
  const loadMacFolders = useCallback((refresh: boolean) => {
    if (!macSource) return Promise.resolve();
    setMacError(null);
    return macSource
      .get(refresh)
      .then((result) => setMacList(result))
      .catch((failure: unknown) => setMacError(errorText(failure)));
  }, []);
  useEffect(() => {
    if (isMac) void loadMacFolders(false);
  }, [isMac, loadMacFolders]);

  const candidates = useMemo(
    () =>
      macSearchable && macList
        ? macCandidates(macList)
        : searchable && list && !isMac
          ? folderCandidates(list.root, list.folders)
          : [],
    [macSearchable, macList, searchable, list, isMac],
  );
  const recentPaths = chosenHost ? values.recents[chosenHost] : undefined;
  const recents = useMemo(
    () =>
      (recentPaths ?? [])
        .filter((path) => !root || path === root || path.startsWith(root + "/"))
        .map((path) => ({ path, label: isMac ? macLabel(path, macList?.places) : labelFor(path, root) })),
    [recentPaths, root, isMac, macList],
  );
  // F5: the favourites of the chosen computer. On this server only those inside the root count.
  const kind = computerKind(chosenHost);
  const favouriteList = kind === "other" ? null : (behaviour ?? defaultBehaviour()).favourites[kind];
  const favourites = useMemo(
    () =>
      (favouriteList ?? [])
        .filter((item) => kind !== "server" || !root || item.path === root || item.path.startsWith(root + "/"))
        .map(favouriteCandidate),
    [favouriteList, kind, root],
  );
  const suggestions = useMemo(
    () => (picked ? [] : suggestWithFavourites(folderText, favourites, candidates, recents)),
    [picked, folderText, favourites, candidates, recents],
  );
  const active = Math.min(highlight, Math.max(suggestions.length - 1, 0));

  const focusMessage = useCallback(() => {
    setTimeout(() => messageInput.current?.focus(), 0);
  }, []);
  const focusFolder = useCallback(() => {
    setTimeout(() => folderInput.current?.focus(), 0);
  }, []);

  const pick = useCallback(
    (candidate: FolderCandidate) => {
      touched.current = true;
      setFolderText(candidate.label);
      setPicked(candidate);
      setError(null);
      focusMessage();
    },
    [focusMessage],
  );

  // Enter or Tab in the folder field.
  const submitFolder = useCallback(() => {
    if (picked) {
      focusMessage();
      return;
    }
    const typed = folderText.trim();
    if (typed.startsWith("/") && !navigated) {
      // A typed full path wins unless the list has exactly that folder.
      const resolved = resolveFolderInput(typed, root);
      const exact = resolved.ok ? suggestions.find((item) => item.path === resolved.path) : undefined;
      if (exact) return pick(exact);
      if (resolved.ok) return pick({ path: resolved.path, label: typed });
      setError(resolved.error);
      return;
    }
    const candidate = suggestions[active];
    if (candidate) return pick(candidate);
    const resolved = resolveFolderInput(typed, root);
    if (resolved.ok && (!root || typed.startsWith("/"))) return pick({ path: resolved.path, label: typed });
    setError(resolved.ok || (macSearchable && !typed.startsWith("/")) ? "No folder matches \"" + typed + "\"." : resolved.error);
  }, [picked, folderText, navigated, root, suggestions, active, pick, focusMessage, macSearchable]);

  const start = useCallback(async () => {
    if (busy) return;
    if (!chosenHost || !chosen) {
      setError("No computer is connected.");
      return;
    }
    if (chosen.status !== "online") {
      setError(chosen.label + " is not connected right now.");
      return;
    }
    let cwd = picked?.path ?? null;
    if (!cwd) {
      const typed = folderText.trim();
      const resolved = resolveFolderInput(typed, root);
      if (!resolved.ok) {
        setError(macSearchable && typed && !typed.startsWith("/") ? "Pick a folder from the list first (Enter or Tab)." : resolved.error);
        focusFolder();
        return;
      }
      const known =
        candidates.some((item) => item.path === resolved.path) ||
        recents.some((item) => item.path === resolved.path) ||
        favourites.some((item) => item.path === resolved.path);
      if (!known && !typed.startsWith("/")) {
        setError("Pick a folder from the list first (Enter or Tab).");
        focusFolder();
        return;
      }
      cwd = resolved.path;
    }
    const outside = startPathError(chosenHost, cwd);
    if (outside) {
      setError(outside);
      focusFolder();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const session = await startSession(getPaseoClient(chosenHost), { provider: agentId, cwd, prompt: message });
      if (prefs.status === "ready") {
        const recentsNext = { ...prefs.values.recents, [chosenHost]: pushRecent(prefs.values.recents[chosenHost] ?? [], cwd) };
        void prefs.save({ ...prefs.values, lastHost: chosenHost, recents: recentsNext, lastAgent: rememberAgent(prefs.values.lastAgent, chosenHost, agentId) }, prefs.revision);
      }
      onStarted({ serverId: chosenHost, agentId: session.agentId });
    } catch (failure) {
      setError("Could not start the session: " + errorText(failure));
      setBusy(false);
    }
  }, [busy, chosenHost, chosen, picked, folderText, root, candidates, recents, favourites, agentId, message, prefs, onStarted, focusFolder, macSearchable]);

  const styles = useMemo(
    () => ({
      form: { gap: 12 },
      label: { color: colors.foregroundMuted, fontSize: 11, fontWeight: "600" as const, marginBottom: 4 },
      row: { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: 6 },
      pill: (selected: boolean, disabled: boolean) => ({
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: selected ? colors.accent : colors.border,
        backgroundColor: selected ? colors.accent : undefined,
        opacity: disabled ? 0.5 : 1,
      }),
      pillText: (selected: boolean) => ({
        color: selected ? colors.accentForeground : colors.foreground,
        fontSize: 12,
        fontWeight: "600" as const,
      }),
      input: {
        color: colors.foreground,
        fontSize: 13,
        paddingHorizontal: 8,
        paddingVertical: 6,
        borderWidth: 1,
        borderRadius: 6,
        borderColor: colors.border,
        backgroundColor: colors.surface0,
      },
      message: { minHeight: 72, textAlignVertical: "top" as const },
      list: { borderWidth: 1, borderColor: colors.border, borderRadius: 6, marginTop: 4, overflow: "hidden" as const },
      item: (selected: boolean) => ({
        paddingHorizontal: 8,
        paddingVertical: 4,
        backgroundColor: selected ? colors.surface2 : undefined,
      }),
      itemText: { color: colors.foreground, fontSize: 12 },
      hint: { color: colors.foregroundMuted, fontSize: 11, marginTop: 4 },
      link: { color: colors.accent, fontSize: 11, marginTop: 4 },
      error: { color: colors.statusDanger, fontSize: 12 },
      buttons: { flexDirection: "row" as const, gap: 8, justifyContent: "flex-end" as const },
      button: (primary: boolean) => ({
        paddingHorizontal: 14,
        paddingVertical: 7,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: primary ? colors.accent : colors.border,
        backgroundColor: primary ? colors.accent : undefined,
        opacity: busy ? 0.6 : 1,
      }),
      buttonText: (primary: boolean) => ({
        color: primary ? colors.accentForeground : colors.foreground,
        fontSize: 13,
        fontWeight: "600" as const,
      }),
    }),
    [colors, busy],
  );

  const recentSet = useMemo(() => new Set(recents.map((item) => item.path)), [recents]);
  const favouriteSet = useMemo(() => new Set(favourites.map((item) => item.path)), [favourites]);
  let folderHint: string | null = null;
  if (chosen && isMac && macSource) {
    folderHint = macList
      ? null
      : macError
        ? "Mac folder list not reachable. Type the full path (starting with /) or pick a favourite or recent folder."
        : "Loading Mac folders…";
  } else if (chosen && !searchable) {
    folderHint = listError
      ? "Folder list unavailable (" + listError + "). Type the full path, starting with /."
      : !list
        ? "Loading folders…"
        : "No folder search on " + chosen.label + " yet: type the full path (starting with /) or pick a favourite or recent folder.";
  }

  return (
    <View style={styles.form}>
      <View>
        <Text style={styles.label}>WHERE</Text>
        <View style={styles.row}>
          {hostChoices.length === 0 ? <Text style={styles.hint}>No computer is connected.</Text> : null}
          {hostChoices.map((host) => {
            const selected = host.serverId === chosenHost;
            const offline = host.status !== "online";
            return (
              <Pressable
                key={host.serverId}
                accessibilityRole="button"
                accessibilityState={{ selected, disabled: offline }}
                accessibilityLabel={"Start on " + host.label}
                disabled={offline}
                onPress={() => {
                  setHostId(host.serverId);
                  setAgentPick(null);
                  setPicked(null);
                  setHighlight(0);
                  setNavigated(false);
                  setError(null);
                  focusFolder();
                }}
                style={styles.pill(selected, offline)}
              >
                <Text style={styles.pillText(selected)}>{host.label + (offline ? " (offline)" : "")}</Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      <View>
        <Text style={styles.label}>FOLDER</Text>
        <TextInput
          ref={folderInput}
          value={folderText}
          autoFocus
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
          placeholder={root ? "Type a few letters, e.g. client" : macSearchable ? "Type a few letters, e.g. notes" : "/full/path/to/folder"}
          placeholderTextColor={colors.foregroundMuted}
          accessibilityLabel="Folder"
          onChangeText={(text) => {
            touched.current = true;
            setFolderText(text);
            setPicked(null);
            setHighlight(0);
            setNavigated(false);
            setError(null);
          }}
          onSubmitEditing={Platform.OS === "web" ? undefined : submitFolder}
          onKeyPress={(event) => {
            const { key, shift, composing } = keyInfo(event);
            if (key === "Escape" && onClose) {
              event.preventDefault();
              onClose();
              return;
            }
            if (Platform.OS !== "web" || composing) return;
            if (key === "ArrowDown" || key === "ArrowUp") {
              event.preventDefault();
              if (suggestions.length === 0) return;
              setNavigated(true);
              setHighlight(key === "ArrowDown" ? Math.min(active + 1, suggestions.length - 1) : Math.max(active - 1, 0));
              return;
            }
            if (key === "Tab" && (shift || !folderText.trim())) return;
            if (key === "Enter" || key === "Tab") {
              event.preventDefault();
              submitFolder();
            }
          }}
          style={styles.input}
        />
        {suggestions.length > 0 ? (
          <View style={styles.list}>
            {suggestions.map((item, index) => (
              <Pressable
                key={item.path}
                accessibilityRole="button"
                accessibilityLabel={"Use folder " + item.label}
                focusable={false}
                onPress={() => pick(item)}
                onHoverIn={() => setHighlight(index)}
                style={styles.item(index === active)}
              >
                <Text numberOfLines={1} style={styles.itemText}>
                  {item.label +
                    (favouriteSet.has(item.path)
                      ? (item.label !== item.path ? "  · " + item.path : "") + "  · favourite"
                      : recentSet.has(item.path)
                        ? "  · recent"
                        : "")}
                </Text>
              </Pressable>
            ))}
          </View>
        ) : null}
        {folderHint ? <Text style={styles.hint}>{folderHint}</Text> : null}
        {(searchable && !isMac) || macSearchable ? (
          <Pressable
            accessibilityRole="button"
            focusable={false}
            onPress={() => void (isMac ? loadMacFolders(true) : loadFolders(true))}
          >
            <Text style={styles.link}>Refresh folder list</Text>
          </Pressable>
        ) : null}
      </View>

      <View>
        <Text style={styles.label}>AGENT</Text>
        {agents.length > 1 ? (
          <View style={styles.row}>
            {agents.map((agent) => (
              <Pressable
                key={agent.id}
                accessibilityRole="button"
                accessibilityState={{ selected: agent.id === agentId }}
                accessibilityLabel={"Start with " + agent.label}
                onPress={() => {
                  setAgentPick(agent.id);
                  setError(null);
                  focusMessage();
                }}
                style={styles.pill(agent.id === agentId, false)}
              >
                <Text style={styles.pillText(agent.id === agentId)}>{agent.label}</Text>
              </Pressable>
            ))}
          </View>
        ) : (
          <Text style={styles.itemText}>
            {(agents[0]?.label ?? "Claude") + " · default model of this computer"}
            {kind === "server" ? <Text style={styles.hint}>{"   Codex: Mac only"}</Text> : null}
          </Text>
        )}
        {agentHint ? <Text style={styles.hint}>{agentHint}</Text> : null}
      </View>

      <View>
        <Text style={styles.label}>FIRST MESSAGE (optional)</Text>
        <TextInput
          ref={messageInput}
          value={message}
          multiline
          placeholder="What should the session do? Enter starts, Shift+Enter adds a line."
          placeholderTextColor={colors.foregroundMuted}
          accessibilityLabel="First message"
          onChangeText={(text) => {
            touched.current = true;
            setMessage(text);
          }}
          onKeyPress={(event) => {
            const { key, shift, composing } = keyInfo(event);
            if (key === "Escape" && onClose) {
              event.preventDefault();
              onClose();
              return;
            }
            if (Platform.OS !== "web" || composing) return;
            if (key === "Enter" && !shift) {
              event.preventDefault();
              void start();
            }
          }}
          style={[styles.input, styles.message]}
        />
      </View>

      {error ? <Text style={styles.error}>{error}</Text> : null}

      <View style={styles.buttons}>
        {onClose ? (
          <Pressable accessibilityRole="button" onPress={onClose} style={styles.button(false)}>
            <Text style={styles.buttonText(false)}>Cancel</Text>
          </Pressable>
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Start session"
          disabled={busy}
          onPress={() => void start()}
          style={styles.button(true)}
        >
          <Text style={styles.buttonText(true)}>{busy ? "Starting…" : "Start session"}</Text>
        </Pressable>
      </View>
    </View>
  );
}

// The launcher as a dialog over the app, opened from the Cockpit sidebar view.
export function LauncherModal({
  open,
  onOpenChange,
  theme,
  onStarted,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  theme: Theme;
  onStarted(target: StartedTarget): void;
}) {
  const close = useCallback(() => onOpenChange(false), [onOpenChange]);
  return (
    <Modal title="New session" open={open} onOpenChange={onOpenChange}>
      <Modal.Content>
        {open ? <LauncherForm theme={theme} onClose={close} onStarted={onStarted} /> : null}
      </Modal.Content>
    </Modal>
  );
}

// The launcher as a screen, for the Command Center or key N while no Cockpit view is mounted.
export function NewSessionScreen({ theme, layout, navigation }: PluginScreenProps) {
  const [started, setStarted] = useState<StartedTarget | null>(null);
  const [round, setRound] = useState(0);
  const styles = useMemo(
    () => ({
      screen: { flex: 1, padding: layout.compact ? 16 : 24, backgroundColor: theme.colors.surface0 },
      inner: { maxWidth: 640, width: "100%" as const, alignSelf: "center" as const },
      text: { color: theme.colors.foreground, fontSize: 13 },
    }),
    [theme, layout.compact],
  );
  const onStarted = useCallback(
    (target: StartedTarget) => {
      if (navigation) navigation.openAgent({ agentId: target.agentId, serverId: target.serverId });
      else setStarted(target);
      setRound((value) => value + 1);
    },
    [navigation],
  );
  return (
    <View style={styles.screen}>
      <View style={styles.inner}>
        {started ? <Text style={styles.text}>{"Session started: " + started.agentId}</Text> : null}
        <LauncherForm key={round} theme={theme} onStarted={onStarted} />
      </View>
    </View>
  );
}
