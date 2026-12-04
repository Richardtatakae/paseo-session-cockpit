// N2/N6/N7/N8: the note panel. Shows the note of the chat on screen and follows when the user switches
// chats in this workspace. One flat surface: the text fills the pane (empty note = empty area, no
// placeholder), one quiet line on top with the "saved" mark and × (closes the note; the "Note" button
// in the Cockpit view opens it again), "Earlier versions" as a text link. The logic lives in
// notes-model.ts, the shared state in notes-mode.ts.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import type { PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { loadNoteRpc, noteHistoryRpc, restoreNoteRpc, saveNoteRpc, type NoteVersion } from "../shared/notes";
import { POLL_MS, chatOnScreen, createNoteEditor, layoutOf, statusLabel, type NoteApi, type NoteEditor } from "./notes-model";
import { noteMode } from "./notes-mode";
import { noteCanToggle } from "./notes-toggle";
import { focusedAgent, noteClient } from "./notes-store";

const FOCUS_POLL_MS = 700;

function rpcApi(): NoteApi {
  const call = () => {
    const client = noteClient();
    if (!client) throw new Error("the add-on is not running");
    return client;
  };
  return {
    load: (agentId) => call().rpc(loadNoteRpc, { agentId }),
    save: (agentId, text, baseRevision) => call().rpc(saveNoteRpc, { agentId, text, baseRevision }),
    history: (agentId) => call().rpc(noteHistoryRpc, { agentId }),
    restore: (agentId, versionId, currentText) => call().rpc(restoreNoteRpc, { agentId, versionId, currentText }),
  };
}

// The chat on screen in this workspace: the layout (0.19 app) or the focused composer (0.18 app).
function useChatOnScreen(workspaceId: string, initial: string | null): string | null {
  const [agentId, setAgentId] = useState<string | null>(initial);
  const last = useRef<string | null>(initial);
  useEffect(() => {
    const client = noteClient();
    const layout = client ? layoutOf(client, workspaceId) : null;
    const pick = (next: string | null) => {
      if (next && next !== last.current) {
        last.current = next;
        setAgentId(next);
      }
    };
    if (layout) {
      const read = () => {
        try {
          pick(chatOnScreen(layout.get(), last.current));
        } catch {
          // workspace not loaded yet
        }
      };
      read();
      return layout.subscribe(read);
    }
    const read = () => pick(focusedAgent(workspaceId));
    read();
    const timer = setInterval(read, FOCUS_POLL_MS);
    return () => clearInterval(timer);
  }, [workspaceId]);
  return agentId;
}

function when(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return pad(date.getDate()) + "." + pad(date.getMonth() + 1) + ". " + pad(date.getHours()) + ":" + pad(date.getMinutes());
}

export function NotePanel({ workspaceId, params, theme }: PluginWorkspacePanelProps) {
  const fromParams = typeof (params as { agentId?: unknown }).agentId === "string" ? (params as { agentId: string }).agentId : null;
  const agentId = useChatOnScreen(workspaceId, fromParams);
  const canClose = noteCanToggle();
  const editorRef = useRef<NoteEditor | null>(null);
  if (!editorRef.current) editorRef.current = createNoteEditor({ api: rpcApi(), log: (m) => console.log("[session-cockpit] notes: " + m) });
  const editor = editorRef.current;
  const view = useSyncExternalStore(editor.subscribe, editor.get, editor.get);

  useEffect(() => {
    void editor.show(agentId);
  }, [editor, agentId]);

  useEffect(() => {
    const timer = setInterval(() => void editor.poll(), POLL_MS);
    const doc = (globalThis as { document?: { addEventListener?: Function; removeEventListener?: Function; visibilityState?: string } }).document;
    const onVisible = () => {
      if (doc?.visibilityState !== "hidden") void editor.poll();
      else void editor.flush();
    };
    doc?.addEventListener?.("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      doc?.removeEventListener?.("visibilitychange", onVisible);
      void editor.flush();
    };
  }, [editor]);

  // One surface: the pane's own background everywhere, no borders, boxes or rules inside.
  const styles = useMemo(
    () => ({
      panel: { flex: 1, backgroundColor: theme.colors.surface0 },
      bar: {
        flexDirection: "row" as const,
        justifyContent: "space-between" as const,
        alignItems: "center" as const,
        paddingHorizontal: 14,
        paddingTop: 8,
        minHeight: 28,
      },
      mark: { color: view.status === "error" ? theme.colors.statusDanger : theme.colors.foregroundMuted, fontSize: 11 },
      close: { color: theme.colors.foregroundMuted, fontSize: 18, lineHeight: 20, paddingHorizontal: 4 },
      input: {
        flex: 1,
        color: theme.colors.foreground,
        backgroundColor: "transparent",
        borderWidth: 0,
        paddingHorizontal: 14,
        paddingVertical: 8,
        fontSize: 15,
        lineHeight: 22,
        textAlignVertical: "top" as const,
        outlineStyle: "none",
      },
      foot: { paddingHorizontal: 14, paddingBottom: 10, gap: 6 },
      message: { color: theme.colors.statusWarning, fontSize: 12 },
      link: { color: theme.colors.foregroundMuted, fontSize: 12, textDecorationLine: "underline" as const },
      version: { paddingVertical: 5 },
      versionText: { color: theme.colors.foreground, fontSize: 12 },
      muted: { color: theme.colors.foregroundMuted, fontSize: 11 },
    }),
    [theme, view.status],
  );

  const bar = (
    <View style={styles.bar}>
      <Text style={styles.mark}>{agentId ? statusLabel(view.status) : ""}</Text>
      {canClose ? (
        <Pressable accessibilityRole="button" accessibilityLabel="Close the note" hitSlop={8} onPress={() => noteMode.set("closed")}>
          <Text style={styles.close}>×</Text>
        </Pressable>
      ) : null}
    </View>
  );

  if (!agentId) {
    return (
      <View style={styles.panel}>
        {bar}
        <View style={styles.foot}>
          <Text style={styles.muted}>Open one of your chats; its note shows here.</Text>
        </View>
      </View>
    );
  }

  const versions: NoteVersion[] | null = view.versions;
  return (
    <View style={styles.panel}>
      {bar}
      <TextInput
        style={styles.input as never}
        multiline
        value={view.text}
        editable={view.status !== "loading"}
        onChangeText={(text: string) => editor.type(text)}
        onBlur={() => void editor.flush()}
        accessibilityLabel="Scratch note for this chat"
      />
      <View style={styles.foot}>
        {view.message ? <Text style={styles.message}>{view.message}</Text> : null}
        <Pressable accessibilityRole="button" onPress={() => (versions ? editor.hideVersions() : void editor.loadVersions())}>
          <Text style={styles.link}>{versions ? "Hide earlier versions" : "Earlier versions"}</Text>
        </Pressable>
        {versions ? (
          <ScrollView style={{ maxHeight: 220 }}>
            {versions.length === 0 ? <Text style={styles.muted}>No earlier versions yet.</Text> : null}
            {versions.map((version) => (
              <Pressable
                key={version.id}
                style={styles.version}
                accessibilityRole="button"
                accessibilityLabel={"Restore the version from " + when(version.at)}
                onPress={() => void editor.restore(version.id)}
              >
                <Text style={styles.versionText}>
                  {when(version.at)} · {version.chars} characters · restore
                </Text>
                {version.preview ? (
                  <Text style={styles.muted} numberOfLines={1}>
                    {version.preview}
                  </Text>
                ) : null}
              </Pressable>
            ))}
          </ScrollView>
        ) : null}
      </View>
    </View>
  );
}
