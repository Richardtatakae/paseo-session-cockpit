// The behaviour settings (F1–F6), in the groups of the settings page (H3): "List layout" (layout,
// order, sections, computers), "Keyboard keys", "New sessions" (computer, favourite folders, short
// names), "Waiting warning", and the behaviour reset.
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { PluginSidebarViewProps } from "@getpaseo/plugin/client";
import { TextInput } from "@getpaseo/plugin/client/ui";
import {
  FAVOURITES_MAX,
  FAVOURITE_LABEL_MAX,
  WARNING_MAX,
  resetBehaviour,
  switchShortNames,
  type Behaviour,
  type ComputerFilter,
  type Favourite,
  type ListLayout,
  type StartHost,
  type WaitingOrder,
} from "../shared/settings";
import { hasMac } from "./hosts";
import { Choice, Toggle } from "./controls";
import { favouriteInput } from "./favourites";

type Theme = PluginSidebarViewProps["theme"];

interface PartProps {
  theme: Theme;
  behaviour: Behaviour;
  onChange: (next: Behaviour) => void;
}

function styles(theme: Theme) {
  const colors = theme.colors;
  const text = { color: colors.foreground };
  return {
    colors,
    text,
    heading: { ...text, fontSize: 13, fontWeight: "700" as const, marginTop: 14, marginBottom: 6 },
    label: { color: colors.foregroundMuted, fontSize: 12, marginTop: 8, marginBottom: 4 },
  };
}

// Group "List layout". The List layout choice comes first; its options are a plain list,
// so a further layout is one more line there.
export function LayoutBehaviour({ theme, behaviour, onChange }: PartProps) {
  const { colors, heading, label } = styles(theme);
  const set = (patch: Partial<Behaviour>) => onChange({ ...behaviour, ...patch });

  return (
    <View>
      <Text style={heading}>List layout</Text>
      <Choice<ListLayout>
        theme={theme}
        value={behaviour.listLayout}
        options={[
          ["status", "By status"],
          ["grade", "By grade"],
          ["oneGrade", "One grade at a time"],
        ]}
        onChange={(value) => set({ listLayout: value })}
      />
      <Text style={{ color: colors.foregroundMuted, fontSize: 12, marginTop: 4 }}>
        By grade: headings A, B, C and No grade, each with its own Waiting, Working and Parked.
      </Text>

      <Text style={heading}>Order of waiting sessions</Text>
      <Choice<WaitingOrder>
        theme={theme}
        value={behaviour.waitingOrder}
        options={[
          ["grade", "Grade, then longest waiting"],
          ["longest", "Longest waiting only"],
          ["newest", "Newest first"],
        ]}
        onChange={(value) => set({ waitingOrder: value })}
      />

      <Text style={heading}>Sections</Text>
      <Toggle theme={theme} label='Show the "Working" section' value={behaviour.showWorking} onChange={(on) => set({ showWorking: on })} />
      <Toggle theme={theme} label="Fold a section by clicking its band" value={behaviour.foldOnClick} onChange={(on) => set({ foldOnClick: on })} />
      {hasMac() ? (
        <>
          <Text style={label}>Show sessions from</Text>
          <Choice<ComputerFilter>
            theme={theme}
            value={behaviour.computers}
            options={[
              ["both", "Both computers"],
              ["server", "Server only"],
              ["mac", "Mac only"],
            ]}
            onChange={(value) => set({ computers: value })}
          />
        </>
      ) : null}
    </View>
  );
}

// Group "Keyboard keys".
export function KeySettings({ theme, behaviour, onChange }: PartProps) {
  const { heading } = styles(theme);
  const set = (patch: Partial<Behaviour>) => onChange({ ...behaviour, ...patch });
  return (
    <View>
      <Text style={heading}>Keys</Text>
      <Toggle theme={theme} label="Grade keys a / b / c / 0" value={behaviour.gradeKeys} onChange={(on) => set({ gradeKeys: on })} />
      <Toggle theme={theme} label='"n" opens a new session' value={behaviour.newKey} onChange={(on) => set({ newKey: on })} />
      <Toggle theme={theme} label='"w" parks a session (and back)' value={behaviour.parkKey} onChange={(on) => set({ parkKey: on })} />
    </View>
  );
}

// Group "Waiting warning".
export function WarningSettings({ theme, behaviour, onChange }: PartProps) {
  return (
    <View style={{ marginTop: 14 }}>
      <WarningField theme={theme} value={behaviour.waitingWarning} onChange={(value) => onChange({ ...behaviour, waitingWarning: value })} />
    </View>
  );
}

// Group "New sessions": the computer they start on, favourite folders, short automatic names.
export function NewSessionSettings({ theme, behaviour, onChange }: PartProps) {
  const { colors, heading, label } = styles(theme);
  const set = (patch: Partial<Behaviour>) => onChange({ ...behaviour, ...patch });
  const mac = hasMac();

  return (
    <View>
      {mac ? (
        <>
          <Text style={heading}>Computer for new sessions</Text>
          <Choice<StartHost>
            theme={theme}
            value={behaviour.startHost}
            options={[
              ["last", "Last used"],
              ["server", "Always server"],
              ["mac", "Always Mac"],
            ]}
            onChange={(value) => set({ startHost: value })}
          />
        </>
      ) : null}

      <Text style={heading}>Favourite folders</Text>
      <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
        Shown first in the folder search of "New session"{mac ? ", for the computer they belong to" : ""}.
      </Text>
      {mac ? <Text style={label}>Server</Text> : null}
      <FavouriteEditor
        theme={theme}
        kind="server"
        list={behaviour.favourites.server}
        onChange={(server) => set({ favourites: { ...behaviour.favourites, server } })}
      />
      {mac ? (
        <>
          <Text style={label}>Mac</Text>
          <FavouriteEditor
            theme={theme}
            kind="mac"
            list={behaviour.favourites.mac}
            onChange={(mac) => set({ favourites: { ...behaviour.favourites, mac } })}
          />
        </>
      ) : null}

      <Text style={heading}>Session names</Text>
      <Toggle
        theme={theme}
        label="Short automatic names"
        value={behaviour.shortNames}
        onChange={(on) => onChange(switchShortNames(behaviour, on))}
      />
      <Text style={{ color: colors.foregroundMuted, fontSize: 12, marginTop: 4 }}>
        After its first answer, a new session gets a name of 1 to 3 words (made by Claude Haiku from its
        current name). Once per session; sessions from before switching on keep their names.
        {mac ? " Mac sessions only while the Cockpit is open in Paseo on the Mac." : ""}
      </Text>
    </View>
  );
}

// In group "Reset".
export function BehaviourReset({ theme, behaviour, onChange }: PartProps) {
  return <SmallButton theme={theme} label="Reset behaviour to default" onPress={() => onChange(resetBehaviour(behaviour))} />;
}

function WarningField({ theme, value, onChange }: { theme: Theme; value: number; onChange: (value: number) => void }) {
  const colors = theme.colors;
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const digits = draft.trim();
  const parsed = /^\d{1,2}$/.test(digits) ? Number(digits) : null;
  const invalid = digits.length > 0 && (parsed === null || parsed > WARNING_MAX);
  return (
    <View style={{ gap: 4 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Text style={{ color: colors.foreground, fontSize: 13 }}>Band turns red above</Text>
        <TextInput
          value={draft}
          onChangeText={(next) => {
            setDraft(next);
            const clean = next.trim();
            if (/^\d{1,2}$/.test(clean) && Number(clean) !== value) onChange(Number(clean));
          }}
          keyboardType="number-pad"
          maxLength={2}
          accessibilityLabel="Waiting warning threshold"
          style={{
            width: 48,
            color: colors.foreground,
            fontSize: 13,
            paddingVertical: 4,
            paddingHorizontal: 6,
            borderWidth: 1,
            borderRadius: 4,
            borderColor: invalid ? colors.statusDanger : colors.border,
            backgroundColor: colors.surface0,
            textAlign: "center",
          }}
        />
        <Text style={{ color: colors.foreground, fontSize: 13 }}>waiting</Text>
      </View>
      <Text style={{ color: invalid ? colors.statusDanger : colors.foregroundMuted, fontSize: 11 }}>
        {invalid ? "Use a number from 0 to " + WARNING_MAX + "." : value === 0 ? "0 = off: the band never turns red." : "0 switches the warning off."}
      </Text>
    </View>
  );
}

function FavouriteEditor({
  theme,
  kind,
  list,
  onChange,
}: {
  theme: Theme;
  kind: "server" | "mac";
  list: readonly Favourite[];
  onChange: (next: Favourite[]) => void;
}) {
  const colors = theme.colors;
  const [path, setPath] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const input = {
    color: colors.foreground,
    fontSize: 12,
    paddingVertical: 4,
    paddingHorizontal: 6,
    borderWidth: 1,
    borderRadius: 4,
    borderColor: colors.border,
    backgroundColor: colors.surface0,
  };
  const add = () => {
    const result = favouriteInput(path, kind);
    if (!result.ok) return setError(result.error);
    if (list.some((item) => item.path === result.path)) return setError("That folder is already a favourite.");
    if (list.length >= FAVOURITES_MAX) return setError("At most " + FAVOURITES_MAX + " favourites per computer.");
    onChange([...list, { path: result.path, label: name.trim().slice(0, FAVOURITE_LABEL_MAX) }]);
    setPath("");
    setName("");
    setError(null);
  };
  return (
    <View style={{ gap: 6 }}>
      {list.length === 0 ? <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>No favourites.</Text> : null}
      {list.map((item) => (
        <View key={item.path} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 13 }}>
              {item.label || item.path.split("/").pop() || item.path}
            </Text>
            <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 11 }}>
              {item.path}
            </Text>
          </View>
          <SmallButton
            theme={theme}
            label="Remove"
            onPress={() => onChange(list.filter((other) => other.path !== item.path))}
          />
        </View>
      ))}
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
        <TextInput
          value={path}
          onChangeText={(next) => {
            setPath(next);
            setError(null);
          }}
          placeholder={kind === "server" ? "Folder, e.g. clients/client-a" : "Folder, e.g. ~/Documents/notes"}
          placeholderTextColor={colors.foregroundMuted}
          autoCapitalize="none"
          autoCorrect={false}
          accessibilityLabel={"New favourite folder on the " + (kind === "server" ? "server" : "Mac")}
          onSubmitEditing={add}
          style={{ ...input, flexGrow: 1, minWidth: 200 }}
        />
        <TextInput
          value={name}
          onChangeText={setName}
          placeholder="Name (optional)"
          placeholderTextColor={colors.foregroundMuted}
          maxLength={FAVOURITE_LABEL_MAX}
          accessibilityLabel="Name of the new favourite"
          onSubmitEditing={add}
          style={{ ...input, width: 130 }}
        />
        <SmallButton theme={theme} label="Add" onPress={add} />
      </View>
      {error ? <Text style={{ color: colors.statusDanger, fontSize: 11 }}>{error}</Text> : null}
    </View>
  );
}

function SmallButton({ theme, label, onPress, top = 0 }: { theme: Theme; label: string; onPress: () => void; top?: number }) {
  const colors = theme.colors;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={{
        marginTop: top,
        alignSelf: "flex-start",
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: colors.border,
      }}
    >
      <Text style={{ color: colors.foreground, fontSize: 12, fontWeight: "600" }}>{label}</Text>
    </Pressable>
  );
}
