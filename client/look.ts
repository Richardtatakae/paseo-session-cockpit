// Turns the look settings into concrete styles. Pure functions, so they can be tested in node.
import type { Look, Size, Spacing } from "../shared/settings";
import { contrast, isDarkTheme, mixColors, sectionBand, type Band, type Section } from "./band";
import { macServerId, thisServerId } from "./hosts";

export { thisServerId };

// Black or white, whichever reads better on the given background.
export function pickTextColor(background: string): "#000000" | "#ffffff" {
  return contrast(background, "#000000") >= contrast(background, "#ffffff") ? "#000000" : "#ffffff";
}

// F4: the colour of the Waiting band while more sessions wait than the warning allows.
export const WARNING_RED = "#dc2626";

// True when the warning is on (threshold above 0) and more than `threshold` sessions wait.
export function warningActive(count: number, threshold: number): boolean {
  return threshold > 0 && count > threshold;
}

export function bandColors(
  look: Look,
  section: Section,
  surface: string,
  foreground: string,
  alert = false,
): Band {
  if (alert) return { background: WARNING_RED, foreground: pickTextColor(WARNING_RED) };
  const chosen = look.bandColor[section];
  if (chosen === "auto") return sectionBand(section, surface, foreground);
  return { background: chosen, foreground: pickTextColor(chosen) };
}

const BAND_TEXT: Record<Size, { fontSize: number; lineHeight: number }> = {
  small: { fontSize: 12, lineHeight: 16 },
  medium: { fontSize: 14, lineHeight: 18 },
  large: { fontSize: 16, lineHeight: 22 },
};

const BAND_SPACE: Record<Spacing, { paddingVertical: number; marginTop: number; marginBottom: number }> = {
  compact: { paddingVertical: 4, marginTop: 6, marginBottom: 1 },
  comfortable: { paddingVertical: 7, marginTop: 10, marginBottom: 2 },
};

export interface BandStyle {
  band: {
    backgroundColor: string;
    paddingHorizontal: number;
    paddingVertical: number;
    marginTop: number;
    marginBottom: number;
    marginHorizontal: number;
    borderRadius: number;
    alignSelf: "stretch" | "flex-start";
  };
  text: { color: string; fontSize: number; lineHeight: number; fontWeight: "700" };
}

// Square bands run edge to edge; rounded and pill bands sit inset so their corners show.
// G3: with "Status bars: Pills" (bandWidth "text") a band ends right after its text.
export function bandStyle(
  look: Look,
  section: Section,
  surface: string,
  foreground: string,
  alert = false,
): BandStyle {
  const colors = bandColors(look, section, surface, foreground, alert);
  const text = BAND_TEXT[look.bandText];
  const space = BAND_SPACE[look.spacing];
  const radius = look.bandShape === "square" ? 0 : look.bandShape === "rounded" ? 6 : 999;
  const inset = look.bandShape === "square" ? 0 : 8;
  return {
    band: {
      backgroundColor: colors.background,
      paddingHorizontal: look.bandShape === "pill" ? 14 : look.bandShape === "rounded" ? 10 : 12,
      ...space,
      marginHorizontal: inset,
      borderRadius: radius,
      alignSelf: look.bandWidth === "text" ? "flex-start" : "stretch",
    },
    text: { color: colors.foreground, ...text, fontWeight: "700" },
  };
}

const ROW_TEXT: Record<Size, { title: number; titleLine: number; detail: number; reason: number }> = {
  small: { title: 11, titleLine: 14, detail: 10, reason: 9 },
  medium: { title: 12, titleLine: 16, detail: 11, reason: 10 },
  large: { title: 14, titleLine: 18, detail: 12, reason: 11 },
};

export interface RowMetrics {
  minHeight: number;
  paddingVertical: number;
  title: { fontSize: number; lineHeight: number };
  detail: { fontSize: number };
  reason: { fontSize: number };
}

export function rowMetrics(look: Look): RowMetrics {
  const text = ROW_TEXT[look.rowText];
  const compact = look.spacing === "compact";
  return {
    minHeight: compact ? 22 : 28,
    paddingVertical: compact ? 2 : 4,
    title: { fontSize: text.title, lineHeight: text.titleLine },
    detail: { fontSize: text.detail },
    reason: { fontSize: text.reason },
  };
}

// Fill and text colour of a selected grade box.
export function gradeColors(
  look: Look,
  grade: "A" | "B" | "C",
  accent: string,
  accentForeground: string,
): { background: string; foreground: string } {
  const chosen = look.gradeColor[grade];
  if (chosen === "theme") return { background: accent, foreground: accentForeground };
  return { background: chosen, foreground: pickTextColor(chosen) };
}

// ---------- H1: the grade layouts ----------

interface ThemeColors {
  surface0: string;
  foreground: string;
  foregroundMuted: string;
  accent: string;
  accentForeground: string;
}

// How strongly a grade's colour tints its heading: enough to tell A, B and C apart at a glance,
// light enough that the theme's own text stays readable on it.
export const HEADING_TINT = { light: 0.16, dark: 0.2 } as const;
// "No grade" gets a grey tint from the theme's muted text colour.
export const NO_GRADE_TINT = { light: 0.1, dark: 0.16 } as const;
const HEADING_SIZE: Record<Size, number> = { small: 14, medium: 16, large: 18 };

export interface GradeHeadingStyle {
  box: {
    flexDirection: "row";
    alignItems: "center";
    gap: number;
    paddingHorizontal: number;
    paddingVertical: number;
    marginHorizontal: number;
    marginTop: number;
    marginBottom: number;
    borderRadius: number;
    backgroundColor?: string;
  };
  badge: { background: string; foreground: string } | null;
  fontSize: number;
  lineHeight: number;
  label: string;
  count: string;
  arrow: string;
}

// A grade heading in "By grade" and "One grade at a time": a full-width band lightly tinted with
// the grade's colour (the one its grade boxes use), the letter in a filled badge, larger and bolder
// than the status labels under it. The text keeps the theme's colours, so it reads in light and dark.
export function gradeHeadingStyle(
  look: Look,
  grade: "A" | "B" | "C" | "none",
  colors: ThemeColors,
  first: boolean,
): GradeHeadingStyle {
  const dark = isDarkTheme(colors.surface0, colors.foreground);
  const mode = dark ? "dark" : "light";
  const badge = grade === "none" ? null : gradeColors(look, grade, colors.accent, colors.accentForeground);
  const tint =
    grade === "none"
      ? mixColors(colors.foregroundMuted, colors.surface0, NO_GRADE_TINT[mode])
      : mixColors(badge!.background, colors.surface0, HEADING_TINT[mode]);
  const compact = look.spacing === "compact";
  const fontSize = HEADING_SIZE[look.bandText];
  return {
    box: {
      flexDirection: "row",
      alignItems: "center",
      gap: 7,
      paddingHorizontal: 8,
      paddingVertical: compact ? 3 : 5,
      marginHorizontal: 6,
      marginTop: first ? (compact ? 6 : 8) : compact ? 8 : 14,
      marginBottom: compact ? 1 : 2,
      borderRadius: 6,
      ...(tint ? { backgroundColor: tint } : {}),
    },
    badge,
    fontSize,
    lineHeight: fontSize + 4,
    label: colors.foreground,
    count: colors.foregroundMuted,
    arrow: colors.foregroundMuted,
  };
}

// The small dot before a quiet status label.
const STATUS_DOTS: Record<"light" | "dark", Record<Section, string>> = {
  light: { waiting: "#f59e0b", working: "#3b82f6", parked: "#9ca3af" },
  dark: { waiting: "#f59e0b", working: "#60a5fa", parked: "#6b7280" },
};
// The waiting warning on a quiet label: a red dot and a red word, no red bar.
const ALERT_TEXT = { light: "#b91c1c", dark: "#f87171" } as const;
const QUIET_TEXT: Record<Size, number> = { small: 11, medium: 12, large: 13 };

export interface QuietBandStyle {
  band: {
    flexDirection: "row";
    alignItems: "center";
    alignSelf: "stretch";
    gap: number;
    paddingHorizontal: number;
    paddingTop: number;
    paddingBottom: number;
  };
  dot: { width: number; height: number; borderRadius: number; backgroundColor: string };
  text: { color: string; fontSize: number; lineHeight: number; fontWeight: "600" };
}

// H1: a status label inside a grade (Waiting, Working, Parked): no fill, small muted text with a
// coloured dot, so the grade heading above it is what the eye finds first.
export function quietBandStyle(
  look: Look,
  section: Section,
  surface: string,
  foreground: string,
  muted: string,
  alert = false,
): QuietBandStyle {
  const mode = isDarkTheme(surface, foreground) ? "dark" : "light";
  const fontSize = QUIET_TEXT[look.bandText];
  const compact = look.spacing === "compact";
  return {
    band: {
      flexDirection: "row",
      alignItems: "center",
      alignSelf: "stretch",
      gap: 6,
      paddingHorizontal: 14,
      paddingTop: compact ? 3 : 6,
      paddingBottom: 1,
    },
    dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: alert ? WARNING_RED : STATUS_DOTS[mode][section] },
    text: { color: alert ? ALERT_TEXT[mode] : muted, fontSize, lineHeight: fontSize + 4, fontWeight: "600" },
  };
}

// H2: the colour of a session's dot in the overview under "One grade at a time".
export function statusDot(section: Section, surface: string, foreground: string): string {
  return STATUS_DOTS[isDarkTheme(surface, foreground) ? "dark" : "light"][section];
}

// "< 1 min", "12 min", "3 h", "2 d".
export function formatWaiting(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60000);
  if (minutes < 1) return "< 1 min";
  if (minutes < 60) return minutes + " min";
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return hours + " h";
  return Math.floor(hours / 24) + " d";
}

// The reason marker on a waiting row. A session that simply finished shows none; only a
// permission request, an open question or an error is marked.
export function reasonMarker(
  reason: "done" | "permission" | "question" | "error",
): { label: string; tone: "permission" | "error" } | null {
  if (reason === "permission") return { label: "needs permission", tone: "permission" };
  if (reason === "question") return { label: "has a question", tone: "permission" };
  if (reason === "error") return { label: "error", tone: "error" };
  return null;
}

// W1: the marker on a Working row whose session ended its turn while its helpers still run.
export const HELPERS_LABEL = "helpers running";

export function helpersMarker(): { label: string; tone: "info" } {
  return { label: HELPERS_LABEL, tone: "info" };
}

// The agent of a session as a short name: Paseo's provider id, e.g. "claude" → "Claude".
// Unknown ids are shown with a capital first letter.
const AGENT_LABELS: Record<string, string> = {
  claude: "Claude",
  codex: "Codex",
  opencode: "OpenCode",
  antigravity: "Antigravity",
};

export function agentLabel(provider: string | null | undefined): string {
  const id = String(provider ?? "").trim().split("/")[0] ?? "";
  if (!id) return "";
  const known = AGENT_LABELS[id.toLowerCase()];
  if (known) return known;
  return id.charAt(0).toUpperCase() + id.slice(1);
}

// "Server" for this server, "Mac" for the second computer or a host whose name says so, else the
// host's own name.
export function computerLabel(
  hostId: string,
  serverId: string | null,
  hosts: readonly { serverId: string; label: string }[],
): string {
  if (hostId === serverId) return "Server";
  if (hostId === macServerId()) return "Mac";
  const label = hosts.find((host) => host.serverId === hostId)?.label ?? "";
  if (/mac/i.test(label)) return "Mac";
  return label || "Other computer";
}
