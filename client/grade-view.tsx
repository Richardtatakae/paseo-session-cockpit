// G2: the "By grade" layout of the Cockpit list. Headings A, B, C, No grade (top to bottom); under
// each the status labels Waiting, Working, Parked with that grade's rows. Empty labels and
// empty grades are left out (gradeBlocks). A heading folds its grade on click. A row dropped on a
// status label changes its status only, and only within its own grade. The rows themselves are
// drawn by the caller (cockpit.tsx), so they keep every feature of the "By status" layout.
// H1: the grade headings are the strong, lightly tinted bands; the status labels inside are quiet.
// H2: the "One grade at a time" layout (GradeFocusList): only the active grade in full, the other
// sessions as short lines underneath.
import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import type { AgentRef, PluginSidebarViewProps } from "@getpaseo/plugin/client";
import type { Grade } from "../shared/contracts";
import type { Look } from "../shared/settings";
import { attachBandDrop, type DragFrom } from "./drag";
import {
  GRADE_LABELS,
  overviewCount,
  type GradeBlock,
  type GradeFocus,
  type GradeGroup,
  type OverviewItem,
  type SectionEntry,
  type StatusName,
} from "./grade-groups";
import { gradeColors, gradeHeadingStyle, statusDot } from "./look";
import { GradeBox, SectionBand } from "./look-parts";

type Theme = PluginSidebarViewProps["theme"];

export const STATUS_LABELS: Readonly<Record<StatusName, string>> = {
  waiting: "Waiting",
  working: "Working",
  parked: "Parked",
};

// The status word on an overview line.
export const OVERVIEW_WORDS: Readonly<Record<StatusName, string>> = {
  waiting: "waiting",
  working: "working",
  parked: "parked",
};

// What the "One grade at a time" layout says when no session waits in any grade.
export const NOTHING_WAITING = "Nothing is waiting";

// H2b: the header line of the folded overview under the active grade.
export const OTHER_GRADES = "Other grades";

// The grade boxes on an overview line, as on a normal row.
const OVERVIEW_GRADES: readonly Grade[] = ["A", "B", "C"];

// A grade heading: a band lightly tinted with the grade's colour, the grade in a filled badge (as
// on the grade boxes) and the number of its rows. With `onToggle` it folds and unfolds its grade
// and shows an arrow.
export function GradeHeading({
  look,
  theme,
  grade,
  count,
  folded = false,
  first = false,
  onToggle,
}: {
  look: Look;
  theme: Theme;
  grade: GradeGroup;
  count: number;
  folded?: boolean;
  first?: boolean;
  onToggle?: () => void;
}) {
  const colors = theme.colors;
  const style = useMemo(() => {
    const heading = gradeHeadingStyle(look, grade, colors, first);
    const { fontSize, lineHeight } = heading;
    return {
      box: heading.box,
      arrow: { color: heading.arrow, fontSize, lineHeight },
      badge: heading.badge
        ? {
            minWidth: fontSize + 8,
            height: fontSize + 6,
            borderRadius: 5,
            paddingHorizontal: 5,
            backgroundColor: heading.badge.background,
            alignItems: "center" as const,
            justifyContent: "center" as const,
          }
        : null,
      badgeText: { color: heading.badge?.foreground ?? heading.label, fontSize, lineHeight, fontWeight: "800" as const },
      label: { color: heading.label, fontSize, lineHeight, fontWeight: "800" as const },
      count: { color: heading.count, fontSize: fontSize - 2, lineHeight, fontWeight: "600" as const },
    };
  }, [look, grade, colors, first]);
  const label = GRADE_LABELS[grade];
  const content = (
    <>
      {onToggle ? <Text style={style.arrow}>{folded ? "▸" : "▾"}</Text> : null}
      {style.badge ? (
        <View style={style.badge}>
          <Text style={style.badgeText}>{label}</Text>
        </View>
      ) : (
        <Text style={style.label}>{label}</Text>
      )}
      <Text style={style.count}>{"· " + count}</Text>
    </>
  );
  const name = grade === "none" ? label : "Grade " + label;
  if (!onToggle) {
    return (
      <View accessibilityRole="header" accessibilityLabel={name + ", " + count} style={style.box}>
        {content}
      </View>
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: !folded }}
      accessibilityLabel={(folded ? "Unfold " : "Fold ") + name}
      onPress={onToggle}
      style={style.box}
    >
      {content}
    </Pressable>
  );
}

// A status label with its rows, taking a dropped row of its own grade.
function GradeDrop({
  grade,
  section,
  onDrop,
  acceptsRow,
  children,
}: {
  grade: GradeGroup;
  section: StatusName;
  onDrop: (band: StatusName, reference: AgentRef, from: DragFrom) => void;
  acceptsRow: (grade: GradeGroup, reference: AgentRef) => boolean;
  children: ReactNode;
}) {
  const node = useRef<View>(null);
  useEffect(
    () =>
      attachBandDrop(
        node.current,
        section,
        (reference, from) => onDrop(section, reference, from),
        (reference) => acceptsRow(grade, reference),
      ),
    [grade, section, onDrop, acceptsRow],
  );
  return <View ref={node}>{children}</View>;
}

// The status labels of one grade with their rows; each label is a drop target for its own grade.
function GradeParts<Live, Kept>({
  look,
  theme,
  block,
  waitingAlert,
  renderEntry,
  onDrop,
  acceptsRow,
}: {
  look: Look;
  theme: Theme;
  block: GradeBlock<Live, Kept>;
  waitingAlert: boolean;
  renderEntry: (entry: SectionEntry<Live, Kept>, section: StatusName) => ReactNode;
  onDrop: (band: StatusName, reference: AgentRef, from: DragFrom) => void;
  acceptsRow: (grade: GradeGroup, reference: AgentRef) => boolean;
}) {
  return (
    <>
      {block.parts.map((part) => (
        <GradeDrop key={part.section} grade={block.grade} section={part.section} onDrop={onDrop} acceptsRow={acceptsRow}>
          <SectionBand
            look={look}
            section={part.section}
            label={STATUS_LABELS[part.section]}
            count={part.rows.length}
            theme={theme}
            alert={part.section === "waiting" && waitingAlert}
            quiet
          />
          {part.rows.map((entry) => renderEntry(entry, part.section))}
        </GradeDrop>
      ))}
    </>
  );
}

export function GradeList<Live, Kept>({
  look,
  theme,
  blocks,
  waitingAlert,
  foldable,
  onToggleGrade,
  renderEntry,
  onDrop,
  acceptsRow,
  empty,
  emptyStyle,
}: {
  look: Look;
  theme: Theme;
  blocks: readonly GradeBlock<Live, Kept>[];
  /** F4: the waiting warning is on; every Waiting label turns red. */
  waitingAlert: boolean;
  foldable: boolean;
  onToggleGrade: (grade: GradeGroup) => void;
  renderEntry: (entry: SectionEntry<Live, Kept>, section: StatusName) => ReactNode;
  onDrop: (band: StatusName, reference: AgentRef, from: DragFrom) => void;
  acceptsRow: (grade: GradeGroup, reference: AgentRef) => boolean;
  /** Shown when no grade has a row: "Nothing here." or the computers that are not connected. */
  empty: string | null;
  emptyStyle: object;
}) {
  if (blocks.length === 0) return empty ? <Text style={emptyStyle}>{empty}</Text> : null;
  return (
    <>
      {blocks.map((block, index) => {
        const folded = foldable && block.folded;
        return (
          <View key={block.grade}>
            <GradeHeading
              look={look}
              theme={theme}
              grade={block.grade}
              count={block.count}
              folded={folded}
              first={index === 0}
              onToggle={foldable ? () => onToggleGrade(block.grade) : undefined}
            />
            {folded ? null : (
              <GradeParts
                look={look}
                theme={theme}
                block={block}
                waitingAlert={waitingAlert}
                renderEntry={renderEntry}
                onDrop={onDrop}
                acceptsRow={acceptsRow}
              />
            )}
          </View>
        );
      })}
    </>
  );
}

// H2: "One grade at a time". The active grade in full (heading, Waiting, Working, Parked, with the
// real rows), then a muted overview of every other grade: one short line per session.
export function GradeFocusList<Live, Kept>({
  look,
  theme,
  focus,
  waitingAlert,
  renderEntry,
  renderOverview,
  overviewOpen,
  onToggleOverview,
  renderGoals,
  onDrop,
  acceptsRow,
  empty,
  emptyStyle,
}: {
  look: Look;
  theme: Theme;
  focus: GradeFocus<Live, Kept>;
  waitingAlert: boolean;
  renderEntry: (entry: SectionEntry<Live, Kept>, section: StatusName) => ReactNode;
  /** One overview line; the caller knows the session's name and how to change its grade. */
  renderOverview: (item: OverviewItem<Live, Kept>) => ReactNode;
  /** H2b: the overview is folded to one line until opened; the choice is remembered. */
  overviewOpen: boolean;
  onToggleOverview: () => void;
  /** H4: the goals of the active grade and the "+ Goal" link, right under its heading. */
  renderGoals: (grade: GradeGroup | null) => ReactNode;
  onDrop: (band: StatusName, reference: AgentRef, from: DragFrom) => void;
  acceptsRow: (grade: GradeGroup, reference: AgentRef) => boolean;
  empty: string | null;
  emptyStyle: object;
}) {
  const colors = theme.colors;
  const { active } = focus;
  if (!active) {
    return (
      <>
        {empty ? <Text style={emptyStyle}>{empty}</Text> : null}
        {renderGoals(null)}
      </>
    );
  }
  return (
    <>
      {focus.nothingWaiting ? (
        <Text
          style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 16, paddingHorizontal: 12, paddingTop: 10 }}
        >
          {NOTHING_WAITING}
        </Text>
      ) : null}
      <View>
        <GradeHeading look={look} theme={theme} grade={active.grade} count={active.count} first />
        {renderGoals(active.grade)}
        <GradeParts
          look={look}
          theme={theme}
          block={active}
          waitingAlert={waitingAlert}
          renderEntry={renderEntry}
          onDrop={onDrop}
          acceptsRow={acceptsRow}
        />
      </View>
      {focus.overview.length > 0 ? (
        <View
          accessibilityLabel="Other grades"
          style={{ marginTop: 14, marginHorizontal: 8, paddingTop: 4, borderTopWidth: 1, borderColor: colors.border }}
        >
          <OverviewToggle theme={theme} count={overviewCount(focus)} open={overviewOpen} onToggle={onToggleOverview} />
          {overviewOpen
            ? focus.overview.map((group) => (
                <View key={group.grade} style={{ marginTop: 4 }}>
                  <OverviewHeading look={look} theme={theme} grade={group.grade} count={group.items.length} />
                  {group.items.map((item) => renderOverview(item))}
                </View>
              ))
            : null}
        </View>
      ) : null}
    </>
  );
}

// H2b: the one line that folds the overview away (the start) and opens it again.
function OverviewToggle({ theme, count, open, onToggle }: { theme: Theme; count: number; open: boolean; onToggle: () => void }) {
  const colors = theme.colors;
  const text = { color: colors.foregroundMuted, fontSize: 12, lineHeight: 16, fontWeight: "600" as const };
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: open }}
      accessibilityLabel={(open ? "Fold " : "Unfold ") + OTHER_GRADES + ", " + count}
      onPress={onToggle}
      style={{ flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 4, paddingVertical: 3 }}
    >
      <Text style={text}>{open ? "▾" : "▸"}</Text>
      <Text style={text}>{OTHER_GRADES + " · " + count}</Text>
    </Pressable>
  );
}

// The small heading of one grade in the overview: a little badge in the grade's colour and the
// number of its sessions, all muted.
function OverviewHeading({ look, theme, grade, count }: { look: Look; theme: Theme; grade: GradeGroup; count: number }) {
  const colors = theme.colors;
  const fill = grade === "none" ? null : gradeColors(look, grade, colors.accent, colors.accentForeground);
  const label = GRADE_LABELS[grade];
  const text = { fontSize: 11, lineHeight: 15, fontWeight: "700" as const };
  return (
    <View
      accessibilityRole="header"
      accessibilityLabel={(grade === "none" ? label : "Grade " + label) + ", " + count}
      style={{ flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 4, paddingVertical: 2 }}
    >
      {fill ? (
        <View style={{ minWidth: 15, height: 15, borderRadius: 3, paddingHorizontal: 3, backgroundColor: fill.background, alignItems: "center", justifyContent: "center", opacity: 0.85 }}>
          <Text style={{ ...text, color: fill.foreground }}>{label}</Text>
        </View>
      ) : (
        <Text style={{ ...text, color: colors.foregroundMuted }}>{label}</Text>
      )}
      <Text style={{ ...text, fontWeight: "600", color: colors.foregroundMuted }}>{"· " + count}</Text>
    </View>
  );
}

// One overview line: a coloured dot, the session's short name, its status word, and the same grade
// boxes a normal row has. Muted. H2b: the line itself cannot be selected: it is a plain View, not
// a button, so a click does nothing, it never becomes the target of the grade or park keys, and it
// cannot be dragged. Only the grade boxes act: with `onGrade` a click on one sets (or clears) the
// grade, and the session moves to that grade at once. Without it (a computer that is not
// connected) the boxes only show the grade and the line is dimmed.
export function OverviewLine({
  look,
  theme,
  title,
  status,
  grade,
  onGrade,
}: {
  look: Look;
  theme: Theme;
  title: string;
  status: StatusName;
  grade: Grade | null;
  onGrade?: (value: Grade) => void;
}) {
  const colors = theme.colors;
  const dot = statusDot(status, colors.surface0, colors.foreground);
  return (
    <View
      accessibilityLabel={title + ", " + OVERVIEW_WORDS[status]}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingLeft: 10,
        paddingRight: 6,
        paddingVertical: 2,
        ...(onGrade ? {} : { opacity: 0.6 }),
      }}
    >
      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: dot }} />
      <Text numberOfLines={1} selectable={false} style={{ flex: 1, minWidth: 0, color: colors.foregroundMuted, fontSize: 11, lineHeight: 15 }}>
        {title}
      </Text>
      <Text numberOfLines={1} selectable={false} style={{ color: colors.foregroundMuted, fontSize: 10, lineHeight: 15, opacity: 0.8 }}>
        {OVERVIEW_WORDS[status]}
      </Text>
      <View style={{ flexDirection: "row", gap: 3 }}>
        {OVERVIEW_GRADES.map((value) => (
          <GradeBox
            key={value}
            look={look}
            theme={theme}
            value={value}
            selected={grade === value}
            onPress={onGrade ? () => onGrade(value) : undefined}
          />
        ))}
      </View>
    </View>
  );
}
