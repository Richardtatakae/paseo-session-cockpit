// Drawing pieces shared by the real Cockpit list and the preview on the settings page, so both
// look exactly the same for the same settings.
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { Pressable, Text, View } from "react-native";
import { useRpc, type PluginSidebarViewProps } from "@getpaseo/plugin/client";
import { getSettingsRpc, type Grade } from "../shared/contracts";
import type { Look } from "../shared/settings";
import type { Section } from "./band";
import { bandStyle, gradeColors, quietBandStyle, rowMetrics } from "./look";
import { FIRST_LOAD_WAIT_MS, settingsCache } from "./settings-store";

type Theme = PluginSidebarViewProps["theme"];

// Loads the settings when the view appears, then every minute, so a change made on another
// device shows up here too.
const POLL_MS = 60000;

export function useSettingsSync(): void {
  const get = useRpc(getSettingsRpc);
  useEffect(() => {
    let stopped = false;
    const load = () => {
      settingsCache.refresh(get).catch((error: unknown) => {
        if (!stopped) console.log("[session-cockpit] settings load failed: " + String(error));
      });
    };
    load();
    const wait = setTimeout(() => settingsCache.giveUpWaiting(), FIRST_LOAD_WAIT_MS);
    const poll = setInterval(load, POLL_MS);
    return () => {
      stopped = true;
      clearTimeout(wait);
      clearInterval(poll);
    };
  }, [get]);
}

// One shared clock, ticking every 30 seconds while anything shows a waiting time.
let now = Date.now();
const tickListeners = new Set<() => void>();
let ticker: ReturnType<typeof setInterval> | null = null;
function subscribeTick(listener: () => void) {
  tickListeners.add(listener);
  if (!ticker) {
    now = Date.now();
    ticker = setInterval(() => {
      now = Date.now();
      for (const fn of tickListeners) fn();
    }, 30000);
  }
  return () => {
    tickListeners.delete(listener);
    if (tickListeners.size === 0 && ticker) {
      clearInterval(ticker);
      ticker = null;
    }
  };
}
export function useNow(): number {
  return useSyncExternalStore(subscribeTick, () => now, () => now);
}

// A section's header band. With `onToggle` it folds and unfolds its section (F2) and shows an
// arrow; `alert` turns it red (F4, waiting warning).
export function SectionBand({
  look,
  section,
  label,
  count,
  theme,
  alert = false,
  folded = false,
  quiet = false,
  onToggle,
}: {
  look: Look;
  section: Section;
  label: string;
  count: number;
  theme: Theme;
  alert?: boolean;
  folded?: boolean;
  /** H1: inside a grade, a small muted label with a coloured dot instead of a filled bar. */
  quiet?: boolean;
  onToggle?: () => void;
}) {
  const colors = theme.colors;
  const style = useMemo(
    () => bandStyle(look, section, colors.surface0, colors.foreground, alert),
    [look, section, colors, alert],
  );
  const quietStyle = useMemo(
    () => (quiet ? quietBandStyle(look, section, colors.surface0, colors.foreground, colors.foregroundMuted, alert) : null),
    [quiet, look, section, colors, alert],
  );
  const text = (onToggle ? (folded ? "\u25B8 " : "\u25BE ") : "") + label + " · " + count;
  if (quietStyle && !onToggle) {
    return (
      <View style={quietStyle.band}>
        <View style={quietStyle.dot} />
        <Text accessibilityRole="header" numberOfLines={1} style={quietStyle.text}>
          {text}
        </Text>
      </View>
    );
  }
  if (!onToggle) {
    return (
      <View style={style.band}>
        <Text accessibilityRole="header" numberOfLines={1} style={style.text}>
          {text}
        </Text>
      </View>
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: !folded }}
      accessibilityLabel={(folded ? "Unfold " : "Fold ") + label}
      onPress={onToggle}
      style={style.band}
    >
      <Text numberOfLines={1} style={style.text}>
        {text}
      </Text>
    </Pressable>
  );
}

export function CountLine({ look, count, theme }: { look: Look; count: number; theme: Theme }) {
  if (!look.countLine) return null;
  const compact = look.spacing === "compact";
  return (
    <Text
      style={{
        color: theme.colors.foreground,
        fontSize: 12,
        lineHeight: 16,
        fontWeight: "600",
        paddingHorizontal: 12,
        paddingTop: compact ? 6 : 10,
        paddingBottom: 2,
      }}
    >
      {count + " waiting"}
    </Text>
  );
}

export type ReasonTone = "done" | "permission" | "error" | "info";

// The small grey line under a row's title: folder · computer · agent · waiting time · reason.
export function RowDetails({
  look,
  theme,
  folder,
  computer,
  agent,
  waitingText,
  reason,
  note = null,
}: {
  look: Look;
  theme: Theme;
  folder: string;
  computer: string;
  agent: string;
  waitingText: string | null;
  reason: { label: string; tone: ReasonTone } | null;
  /** O1: shown first and always, e.g. "Mac not connected". */
  note?: string | null;
}) {
  const colors = theme.colors;
  const metrics = rowMetrics(look);
  const muted = { color: colors.foregroundMuted, fontSize: metrics.detail.fontSize };
  const reasonColor =
    reason?.tone === "error"
      ? colors.statusDanger
      : reason?.tone === "permission"
        ? colors.statusWarning
        : reason?.tone === "info"
          ? colors.accent
          : colors.statusSuccess;
  const parts: string[] = [];
  if (note) parts.push(note);
  if (look.row.folder) parts.push(folder);
  if (look.row.computer && computer) parts.push(computer);
  if (look.row.agent && agent) parts.push(agent);
  if (look.row.waitingTime && waitingText) parts.push(waitingText);
  const showReason = look.row.reason && reason !== null;
  if (parts.length === 0 && !showReason) return null;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      {parts.length > 0 ? (
        <Text numberOfLines={1} style={{ ...muted, flexShrink: 1 }}>
          {parts.join(" · ")}
        </Text>
      ) : null}
      {showReason ? (
        <Text numberOfLines={1} style={{ color: reasonColor, fontSize: metrics.reason.fontSize }}>
          {reason.label}
        </Text>
      ) : null}
    </View>
  );
}

export function GradeBox({
  look,
  theme,
  value,
  selected,
  onPress,
  onHoverIn,
  onHoverOut,
}: {
  look: Look;
  theme: Theme;
  value: Grade;
  selected: boolean;
  onPress?: () => void;
  onHoverIn?: () => void;
  onHoverOut?: () => void;
}) {
  const colors = theme.colors;
  const style = useMemo(() => {
    const fill = gradeColors(look, value, colors.accent, colors.accentForeground);
    const size = look.rowText === "large" ? 20 : look.rowText === "small" ? 16 : 18;
    return {
      box: {
        width: size,
        height: size,
        borderRadius: 4,
        borderWidth: 1,
        borderColor: selected ? fill.background : colors.border,
        backgroundColor: selected ? fill.background : undefined,
        alignItems: "center" as const,
        justifyContent: "center" as const,
      },
      label: {
        fontSize: look.rowText === "large" ? 11 : 10,
        lineHeight: 12,
        fontWeight: "600" as const,
        color: selected ? fill.foreground : colors.foregroundMuted,
      },
    };
  }, [look, value, colors, selected]);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={selected ? "Clear grade " + value : "Grade " + value}
      accessibilityState={{ selected }}
      onPress={onPress}
      disabled={!onPress}
      onHoverIn={onHoverIn}
      onHoverOut={onHoverOut}
      hitSlop={3}
      style={style.box}
    >
      <Text style={style.label}>{value}</Text>
    </Pressable>
  );
}
