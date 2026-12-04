import { Platform } from "react-native";
import type { PluginClientContext, PluginSubscriptionHandle } from "@getpaseo/plugin/client";
import { Cockpit } from "./client/cockpit";
import { withConfig } from "./client/config-gate";
import { configStore, loadConfig } from "./client/config-store";
import { installEasyOutput } from "./client/easy-runtime";
import { installLauncherKey } from "./client/keys";
import { NewSessionScreen } from "./client/launcher";
import { installNotes } from "./client/notes-runtime";
import { openLauncher } from "./client/launcher-store";
import { settingsCache } from "./client/settings-store";
import { ShowScreen } from "./client/show-screen";
import { showAckRpc, showOpenSubscription } from "./shared/contracts";

function hasDesktopBrowser(): boolean {
  if (Platform.OS !== "web") return false;
  return Boolean((globalThis as { paseoDesktop?: unknown }).paseoDesktop);
}

const CockpitView = withConfig(Cockpit);
const NewSessionView = withConfig(NewSessionScreen);

function log(message: string) {
  console.log("[session-cockpit] " + message);
}

export default function contribute(client: PluginClientContext) {
  // Per-install config (root, second computer, key prefix) from the server part; see
  // client/config-store.ts. Views wait for it; the runtimes below start once it is known.
  const stopConfig = loadConfig(client, log);
  const removeView = client.addSidebarView({
    id: "cockpit",
    title: "Cockpit",
    description: "Your agents: waiting for you, then working.",
    Component: CockpitView,
  });
  const removeScreen = client.addScreen({ id: "show", title: "Show", Component: ShowScreen });

  // "New session": the Cockpit view's dialog when that view is mounted, else the screen.
  const removeLauncherScreen = client.addScreen({ id: "new-session", title: "New session", Component: NewSessionView });
  const openNewSession = () => {
    if (!openLauncher()) client.openScreen({ screenId: "new-session" });
  };
  const removeLauncherCommand = client.addCommandCenterItem({
    id: "new-session",
    title: "New session",
    icon: "Plus",
    keywords: ["new", "session", "neu", "sitzung"],
    context: "global",
    onSelect: () => openNewSession(),
  });
  const removeLauncherKey = installLauncherKey(
    openNewSession,
    log,
    () => settingsCache.snapshot()?.behaviour.newKey ?? true,
  );

  // Listen for `show` requests from agents. Only the desktop app has the browser pane; other
  // apps answer at once so the agent gets the plain link without waiting.
  let disposed = false;
  let handle: PluginSubscriptionHandle | null = null;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let delay = 2000;
  const connect = () => {
    if (disposed) return;
    handle = client.subscribe(
      showOpenSubscription,
      {},
      (event) => {
        delay = 2000;
        if (!hasDesktopBrowser()) {
          client
            .rpc(showAckRpc, { id: event.id, opened: false, error: "no browser pane in this app" })
            .catch(() => {});
          return;
        }
        client.openScreen({
          screenId: "show",
          params: { id: event.id, url: event.url, workspaceId: event.workspaceId, agentId: event.agentId },
        });
      },
      {
        onClosed: () => {
          handle = null;
          if (disposed) return;
          retry = setTimeout(connect, delay);
          delay = Math.min(delay * 2, 30000);
        },
      },
    );
    handle.ready.then(() => (delay = 2000)).catch(() => {});
  };
  connect();

  // B3: pending pages (open only in the session on screen), the "new" markers and the switch.
  const removeEasyOutput = configStore.whenReady(() => installEasyOutput(client));

  // N2/N6: one scratch note per chat, in a pane left of the chat (0.19 app) or the file panel (0.18).
  const removeNotes = configStore.whenReady(() => installNotes(client));

  return () => {
    disposed = true;
    stopConfig();
    removeNotes();
    removeEasyOutput();
    if (retry) clearTimeout(retry);
    handle?.();
    removeLauncherKey();
    removeLauncherCommand();
    removeLauncherScreen();
    removeScreen();
    removeView();
  };
}
