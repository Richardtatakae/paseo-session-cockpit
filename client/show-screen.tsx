import { useEffect, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import { ExternalLink } from "@getpaseo/plugin/client/ui";
import { showAckRpc } from "../shared/contracts";
import { openOne, runBatch, takeBatch, type BatchResult } from "./open-batch";
import { currentPlacer } from "./pane-right";

type Outcome = { opened: true } | { opened: false; error: string };

// One open per request id, even if the screen mounts again.
const outcomes = new Map<string, Outcome>();
// B3: pending pages opened as a batch (easy page first), one run per batch id.
const batches = new Map<string, BatchResult[]>();

export function ShowScreen(props: PluginScreenProps) {
  return props.params.batch ? <BatchScreen {...props} /> : <SingleScreen {...props} />;
}

function BatchScreen({ params, navigation, theme, layout }: PluginScreenProps) {
  const batchId = params.batch ?? "";
  const [results, setResults] = useState<BatchResult[] | null>(() => batches.get(batchId) ?? null);

  useEffect(() => {
    if (!batchId || batches.has(batchId)) return;
    const batch = takeBatch(batchId);
    const done = batch ? runBatch(batch.items, navigation?.openBrowser, currentPlacer()) : [];
    batches.set(batchId, done);
    if (batches.size > 50) batches.delete(batches.keys().next().value as string);
    setResults(done);
    batch?.finish(done);
  }, [batchId, navigation]);

  const styles = useMemo(
    () => ({
      screen: { flex: 1, padding: layout.compact ? 16 : 24, gap: 10, backgroundColor: theme.colors.surface0 },
      text: { color: theme.colors.foreground, fontSize: 14 },
      muted: { color: theme.colors.foregroundMuted, fontSize: 12 },
    }),
    [theme, layout.compact],
  );

  const opened = results ? results.filter((r) => r.opened).length : 0;
  const failed = results ? results.find((r) => !r.opened) : undefined;
  const heading = !results
    ? "Opening in the pane..."
    : results.length === 0
      ? "These pages were already handled."
      : opened === results.length
        ? opened === 1
          ? "Opened in the right-hand pane."
          : "Opened " + opened + " pages in the right-hand pane."
        : "Could not open every page automatically.";

  return (
    <View style={styles.screen}>
      <Text style={styles.text}>{heading}</Text>
      {failed?.error ? <Text style={styles.muted}>{failed.error}</Text> : null}
    </View>
  );
}

function SingleScreen({ params, navigation, theme, layout }: PluginScreenProps) {
  const ack = useRpc(showAckRpc);
  const id = params.id ?? "";
  const url = params.url ?? "";
  const workspaceId = params.workspaceId ?? "";
  const agentId = params.agentId ?? "";
  const [outcome, setOutcome] = useState<Outcome | null>(() => outcomes.get(id) ?? null);

  useEffect(() => {
    if (!id || outcomes.has(id)) return;
    let result: Outcome;
    const openBrowser = navigation?.openBrowser;
    if (!openBrowser) {
      result = { opened: false, error: "This app has no built-in browser pane." };
    } else {
      try {
        openOne({ url, workspaceId, ...(agentId ? { agentId } : {}) }, openBrowser, currentPlacer());
        result = { opened: true };
      } catch (error) {
        result = { opened: false, error: error instanceof Error ? error.message : String(error) };
      }
    }
    outcomes.set(id, result);
    setOutcome(result);
    ack(result.opened ? { id, opened: true } : { id, opened: false, error: result.error }).catch(() => {});
  }, [id, url, workspaceId, agentId, navigation, ack]);

  const styles = useMemo(
    () => ({
      screen: { flex: 1, padding: layout.compact ? 16 : 24, gap: 10, backgroundColor: theme.colors.surface0 },
      text: { color: theme.colors.foreground, fontSize: 14 },
      muted: { color: theme.colors.foregroundMuted, fontSize: 12 },
    }),
    [theme, layout.compact],
  );

  const heading = !outcome
    ? "Opening in the pane..."
    : outcome.opened
      ? "Opened in the right-hand pane."
      : "Could not open the pane automatically.";

  return (
    <View style={styles.screen}>
      <Text style={styles.text}>{heading}</Text>
      {outcome && !outcome.opened ? <Text style={styles.muted}>{outcome.error}</Text> : null}
      {url ? (
        <ExternalLink href={url} accessibilityLabel={"Open " + url}>
          {url}
        </ExternalLink>
      ) : null}
    </View>
  );
}
