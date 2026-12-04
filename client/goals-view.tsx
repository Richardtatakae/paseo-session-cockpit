// H4: the goals of the active grade in the "One grade at a time" layout, right under its heading.
// A number goal: "Outreaches  4 / 13" with − and +, the count also typeable; done at the target.
// A yes/no goal: a tick box and the title. × removes a goal. "+ Goal" opens a small form (title,
// Number or Yes/no, the target, the grade); Enter saves. Quiet like the status labels around it.
// Every change is computed from the latest settings and saved on the server for every device.
import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, Text, View, type TextInput as NativeTextInput } from "react-native";
import { useRpc, type PluginSidebarViewProps } from "@getpaseo/plugin/client";
import { TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { setSettingsRpc } from "../shared/contracts";
import {
  addGoal,
  GOAL_GRADES,
  GOAL_NUMBER_MAX,
  GOAL_TITLE_MAX,
  goalDone,
  goalsOf,
  removeGoal,
  setGoalCount,
  stepGoal,
  toggleGoal,
  type Goal,
  type GoalGrade,
  type GoalKind,
} from "../shared/goals";
import type { GradeGroup } from "./grade-groups";
import { settingsCache } from "./settings-store";

type Theme = PluginSidebarViewProps["theme"];

export const ADD_GOAL = "+ Goal";

// Saves a change to the goal list. `change` gets the latest list; null means "nothing to save".
function useGoalChange(): (change: (goals: Goal[]) => Goal[] | null) => void {
  const put = useRpc(setSettingsRpc);
  const toast = useToast();
  return useCallback(
    (change) => {
      const next = change(settingsCache.snapshot()?.goals ?? []);
      if (!next) return;
      void settingsCache.saveGoals(put, next).then((result) => {
        if (!result.ok) toast.show("Could not save the goal: " + (result.error ?? "not saved"), { variant: "error" });
      });
    },
    [put, toast],
  );
}

// The goals of `grade` and the "+ Goal" link. `grade` null or "none" (no grade, or an empty list):
// only the link; the form then starts on grade A.
export function GradeGoals({ theme, grade, goals }: { theme: Theme; grade: GradeGroup | null; goals: readonly Goal[] }) {
  const change = useGoalChange();
  const [adding, setAdding] = useState(false);
  const own = grade && grade !== "none" ? goalsOf(goals, grade) : [];
  const start: GoalGrade = grade && grade !== "none" ? grade : "A";
  return (
    <View style={{ paddingHorizontal: 12, paddingTop: 3, gap: 2 }}>
      {own.map((goal) => (
        <GoalLine key={goal.id} theme={theme} goal={goal} change={change} />
      ))}
      {adding ? (
        <GoalForm
          theme={theme}
          start={start}
          onSave={(input) => {
            let saved = false;
            change((list) => {
              const next = addGoal(list, input);
              saved = next !== null;
              return next;
            });
            if (saved) setAdding(false);
            return saved;
          }}
          onCancel={() => setAdding(false)}
        />
      ) : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Add a goal"
          onPress={() => setAdding(true)}
          style={{ alignSelf: "flex-start", paddingVertical: 1 }}
        >
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 15 }}>{ADD_GOAL}</Text>
        </Pressable>
      )}
    </View>
  );
}

function SmallButton({ theme, label, name, onPress }: { theme: Theme; label: string; name: string; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={name}
      onPress={onPress}
      hitSlop={3}
      style={{
        minWidth: 18,
        height: 18,
        borderRadius: 4,
        borderWidth: 1,
        borderColor: theme.colors.border,
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: 3,
      }}
    >
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 14 }}>{label}</Text>
    </Pressable>
  );
}

function GoalLine({ theme, goal, change }: { theme: Theme; goal: Goal; change: (fn: (goals: Goal[]) => Goal[] | null) => void }) {
  const colors = theme.colors;
  const done = goalDone(goal);
  const title = { flex: 1, minWidth: 0, color: done ? colors.foregroundMuted : colors.foreground, fontSize: 12, lineHeight: 16 };
  const remove = (
    <SmallButton theme={theme} label="×" name={"Remove goal " + goal.title} onPress={() => change((list) => removeGoal(list, goal.id))} />
  );
  if (goal.kind === "check") {
    return (
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: 20 }}>
        <Pressable
          accessibilityRole="checkbox"
          accessibilityState={{ checked: goal.done }}
          accessibilityLabel={goal.title}
          onPress={() => change((list) => toggleGoal(list, goal.id))}
          hitSlop={3}
          style={{
            width: 14,
            height: 14,
            borderRadius: 3,
            borderWidth: 1,
            borderColor: done ? colors.foregroundMuted : colors.border,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          {done ? <Text style={{ color: colors.foregroundMuted, fontSize: 10, lineHeight: 12 }}>✓</Text> : null}
        </Pressable>
        <Text numberOfLines={1} style={title}>
          {goal.title}
        </Text>
        {remove}
      </View>
    );
  }
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: 20 }}>
      <Text style={{ width: 14, color: colors.foregroundMuted, fontSize: 11, lineHeight: 16, textAlign: "center" }}>{done ? "✓" : "·"}</Text>
      <Text numberOfLines={1} style={title}>
        {goal.title}
      </Text>
      <SmallButton theme={theme} label="−" name={"One less for " + goal.title} onPress={() => change((list) => stepGoal(list, goal.id, -1))} />
      <CountField theme={theme} goal={goal} change={change} />
      <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 16 }}>{"/ " + goal.target}</Text>
      <SmallButton theme={theme} label="+" name={"One more for " + goal.title} onPress={() => change((list) => stepGoal(list, goal.id, 1))} />
      {remove}
    </View>
  );
}

// The count of a number goal, typeable. Saved on Enter or when the field is left; a value that is
// not a whole number goes back to the saved count.
function CountField({ theme, goal, change }: { theme: Theme; goal: Goal; change: (fn: (goals: Goal[]) => Goal[] | null) => void }) {
  const [draft, setDraft] = useState(String(goal.count));
  const editing = useRef(false);
  useEffect(() => {
    if (!editing.current) setDraft(String(goal.count));
  }, [goal.count]);
  const commit = () => {
    editing.current = false;
    if (draft.trim() === String(goal.count)) return;
    if (!/^\s*\d+\s*$/.test(draft)) {
      setDraft(String(goal.count));
      return;
    }
    change((list) => setGoalCount(list, goal.id, draft));
  };
  return (
    <TextInput
      value={draft}
      onChangeText={(next) => {
        editing.current = true;
        setDraft(next.replace(/[^\d]/g, ""));
      }}
      onSubmitEditing={commit}
      onBlur={commit}
      keyboardType="number-pad"
      maxLength={String(GOAL_NUMBER_MAX).length}
      selectTextOnFocus
      accessibilityLabel={"Count for " + goal.title}
      style={{
        width: 38,
        height: 20,
        paddingVertical: 0,
        paddingHorizontal: 3,
        borderWidth: 1,
        borderRadius: 4,
        borderColor: theme.colors.border,
        color: theme.colors.foreground,
        fontSize: 12,
        textAlign: "center",
      }}
    />
  );
}

function Chip({ theme, label, on, onPress }: { theme: Theme; label: string; on: boolean; onPress: () => void }) {
  const colors = theme.colors;
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ selected: on }}
      accessibilityLabel={label}
      onPress={onPress}
      style={{
        paddingHorizontal: 6,
        height: 20,
        borderRadius: 4,
        borderWidth: 1,
        borderColor: on ? colors.foregroundMuted : colors.border,
        justifyContent: "center",
      }}
    >
      <Text style={{ color: on ? colors.foreground : colors.foregroundMuted, fontSize: 11, lineHeight: 14 }}>{label}</Text>
    </Pressable>
  );
}

// The "+ Goal" form: title, Number or Yes/no, the target (Number only), the grade. Enter saves;
// Escape or × closes it. Returns to the link after a save.
function GoalForm({
  theme,
  start,
  onSave,
  onCancel,
}: {
  theme: Theme;
  start: GoalGrade;
  onSave: (input: { grade: GoalGrade; title: string; kind: GoalKind; target: string }) => boolean;
  onCancel: () => void;
}) {
  const colors = theme.colors;
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<GoalKind>("number");
  const [target, setTarget] = useState("");
  const [grade, setGrade] = useState<GoalGrade>(start);
  const targetField = useRef<NativeTextInput>(null);
  const save = () => onSave({ grade, title, kind, target });
  const escape = (event: { nativeEvent: { key: string }; preventDefault(): void; stopPropagation(): void }) => {
    if (event.nativeEvent.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    onCancel();
  };
  const field = {
    height: 22,
    paddingVertical: 0,
    paddingHorizontal: 5,
    borderWidth: 1,
    borderRadius: 4,
    borderColor: colors.border,
    color: colors.foreground,
    fontSize: 12,
  };
  return (
    <View style={{ gap: 4, paddingVertical: 3 }}>
      <TextInput
        value={title}
        onChangeText={setTitle}
        autoFocus
        placeholder="Goal, e.g. Outreaches"
        maxLength={GOAL_TITLE_MAX}
        accessibilityLabel="Goal title"
        onSubmitEditing={() => (kind === "number" && !target.trim() ? targetField.current?.focus() : save())}
        onKeyPress={escape}
        style={field}
      />
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
        <Chip theme={theme} label="Number" on={kind === "number"} onPress={() => setKind("number")} />
        <Chip theme={theme} label="Yes/no" on={kind === "check"} onPress={() => setKind("check")} />
        {kind === "number" ? (
          <TextInput
            ref={targetField}
            value={target}
            onChangeText={(next) => setTarget(next.replace(/[^\d]/g, ""))}
            placeholder="target"
            keyboardType="number-pad"
            maxLength={String(GOAL_NUMBER_MAX).length}
            accessibilityLabel="Target number"
            onSubmitEditing={save}
            onKeyPress={escape}
            style={{ ...field, width: 56 }}
          />
        ) : null}
        <Text style={{ color: colors.foregroundMuted, fontSize: 11, marginLeft: 4 }}>Grade</Text>
        {GOAL_GRADES.map((value) => (
          <Chip key={value} theme={theme} label={value} on={grade === value} onPress={() => setGrade(value)} />
        ))}
      </View>
      <View style={{ flexDirection: "row", gap: 6 }}>
        <SmallButton theme={theme} label="Add" name="Add goal" onPress={save} />
        <SmallButton theme={theme} label="×" name="Cancel" onPress={onCancel} />
      </View>
    </View>
  );
}
