// The Cockpit settings page: a dialog opened by the gear at the top of the Cockpit view.
// H3: the settings sit in foldable groups, most important first (SETTINGS_GROUPS); every group
// starts folded and this device remembers which ones were opened. Each change is saved on the
// server straight away and the real list follows.
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { useRpc, type PluginSidebarViewProps } from "@getpaseo/plugin/client";
import { Modal, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { setSettingsRpc } from "../shared/contracts";
import type { Categories } from "../shared/categories";
import {
  HEX_COLOR,
  defaultBehaviour,
  defaultCategorySettings,
  defaultLook,
  type Behaviour,
  type BandWidth,
  type Look,
  type Shape,
  type Size,
  type Spacing,
} from "../shared/settings";
import { bandColors } from "./look";
import { BehaviourReset, KeySettings, LayoutBehaviour, NewSessionSettings, WarningSettings } from "./behaviour-settings";
import { CategorySettings } from "./category-settings";
import { Choice, SettingsGroup, Toggle } from "./controls";
import { SETTINGS_GROUPS, settingsOpenStore, useOpenGroups, type SettingsGroupId } from "./settings-groups";
import { settingsCache, useCockpitSettings } from "./settings-store";

type Theme = PluginSidebarViewProps["theme"];

const BAND_SWATCHES = ["#f59e0b", "#f97316", "#ef4444", "#ec4899", "#8b5cf6", "#3b82f6", "#14b8a6", "#22c55e"];
const GRADE_SWATCHES = ["#dc2626", "#f59e0b", "#22c55e", "#3b82f6", "#8b5cf6", "#ec4899", "#6b7280", "#111827"];

export function SettingsModal({
  open,
  onOpenChange,
  theme,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  theme: Theme;
}) {
  return (
    <Modal title="Cockpit settings" open={open} onOpenChange={onOpenChange}>
      <Modal.Content scrollable={false} contentContainerStyle={{ padding: 16, gap: 12 }}>
        {open ? <SettingsBody theme={theme} /> : null}
      </Modal.Content>
    </Modal>
  );
}

function SettingsBody({ theme }: { theme: Theme }) {
  const settings = useCockpitSettings();
  const look = settings?.look ?? defaultLook();
  const behaviour = settings?.behaviour ?? defaultBehaviour();
  const categories = settings?.categories ?? defaultCategorySettings();
  const openGroups = useOpenGroups();
  const put = useRpc(setSettingsRpc);
  const toast = useToast();
  const report = useCallback(
    (result: { ok: boolean; error?: string }) => {
      if (!result.ok) toast.show("Could not save the settings: " + result.error, { variant: "error" });
    },
    [toast],
  );
  const change = useCallback((next: Look) => void settingsCache.saveLook(put, next).then(report), [put, report]);
  const changeBehaviour = useCallback(
    (next: Behaviour) => void settingsCache.saveBehaviour(put, next).then(report),
    [put, report],
  );
  const changeCategories = useCallback(
    (next: Categories) => void settingsCache.saveCategories(put, next).then(report),
    [put, report],
  );
  const colors = theme.colors;
  const text = { color: colors.foreground };
  const heading = { ...text, fontSize: 13, fontWeight: "700" as const, marginTop: 14, marginBottom: 6 };
  const label = { color: colors.foregroundMuted, fontSize: 12, marginTop: 8, marginBottom: 4 };
  const behaviourProps = { theme, behaviour, onChange: changeBehaviour };

  // What each group holds. Only an open group draws its settings.
  const content = (id: SettingsGroupId): ReactNode => {
    switch (id) {
      case "layout":
        return <LayoutBehaviour {...behaviourProps} />;
      case "keys":
        return <KeySettings {...behaviourProps} />;
      case "sessions":
        return <NewSessionSettings {...behaviourProps} />;
      case "categories":
        return <CategorySettings theme={theme} categories={categories} onChange={changeCategories} />;
      case "warning":
        return <WarningSettings {...behaviourProps} />;
      case "rows":
        return (
          <View>
            <Text style={heading}>What a row shows</Text>
            <Toggle theme={theme} label="Folder" value={look.row.folder} onChange={(on) => change({ ...look, row: { ...look.row, folder: on } })} />
            <Toggle theme={theme} label="Computer (Server / Mac)" value={look.row.computer} onChange={(on) => change({ ...look, row: { ...look.row, computer: on } })} />
            <Toggle theme={theme} label="Agent (Claude / Codex / OpenCode)" value={look.row.agent} onChange={(on) => change({ ...look, row: { ...look.row, agent: on } })} />
            <Toggle theme={theme} label='Waiting time ("12 min")' value={look.row.waitingTime} onChange={(on) => change({ ...look, row: { ...look.row, waitingTime: on } })} />
            <Toggle theme={theme} label='Reason ("needs permission", "error")' value={look.row.reason} onChange={(on) => change({ ...look, row: { ...look.row, reason: on } })} />

            <Text style={heading}>Above the bands</Text>
            <Toggle theme={theme} label='Separate "N waiting" line' value={look.countLine} onChange={(on) => change({ ...look, countLine: on })} />
          </View>
        );
      case "look":
        return (
          <View>
            <Text style={heading}>Band shape</Text>
            <Choice<Shape>
              theme={theme}
              value={look.bandShape}
              options={[
                ["square", "Square"],
                ["rounded", "Rounded"],
                ["pill", "Pill"],
              ]}
              onChange={(value) => change({ ...look, bandShape: value })}
            />

            <Text style={heading}>Status bars</Text>
            <Choice<BandWidth>
              theme={theme}
              value={look.bandWidth}
              options={[
                ["full", "Full width"],
                ["text", "Pills"],
              ]}
              onChange={(value) => change({ ...look, bandWidth: value })}
            />

            <Text style={heading}>Text size</Text>
            <Text style={label}>Bands</Text>
            <Choice<Size> theme={theme} value={look.bandText} options={SIZE_OPTIONS} onChange={(value) => change({ ...look, bandText: value })} />
            <Text style={label}>Rows</Text>
            <Choice<Size> theme={theme} value={look.rowText} options={SIZE_OPTIONS} onChange={(value) => change({ ...look, rowText: value })} />

            <Text style={heading}>Spacing</Text>
            <Choice<Spacing>
              theme={theme}
              value={look.spacing}
              options={[
                ["compact", "Compact"],
                ["comfortable", "Comfortable"],
              ]}
              onChange={(value) => change({ ...look, spacing: value })}
            />
          </View>
        );
      case "colours":
        return (
          <View>
            <Text style={heading}>Band colours</Text>
            {(["waiting", "working", "parked"] as const).map((section) => (
              <View key={section}>
                <Text style={label}>{SECTION_NAMES[section]}</Text>
                <ColorPicker
                  theme={theme}
                  value={look.bandColor[section]}
                  swatches={BAND_SWATCHES}
                  standard={{
                    value: "auto",
                    label: "Standard",
                    color: bandColors({ ...look, bandColor: { ...look.bandColor, [section]: "auto" } }, section, colors.surface0, colors.foreground).background,
                  }}
                  onChange={(value) => change({ ...look, bandColor: { ...look.bandColor, [section]: value } })}
                />
              </View>
            ))}

            <Text style={heading}>Grade colours</Text>
            {(["A", "B", "C"] as const).map((grade) => (
              <View key={grade}>
                <Text style={label}>{"Grade " + grade}</Text>
                <ColorPicker
                  theme={theme}
                  value={look.gradeColor[grade]}
                  swatches={GRADE_SWATCHES}
                  standard={{ value: "theme", label: "Theme colour", color: colors.accent }}
                  onChange={(value) => change({ ...look, gradeColor: { ...look.gradeColor, [grade]: value } })}
                />
              </View>
            ))}
          </View>
        );
      case "reset":
        return (
          <View style={{ gap: 10, marginTop: 14 }}>
            <BehaviourReset {...behaviourProps} />
            <Pressable
              accessibilityRole="button"
              onPress={() => change(defaultLook())}
              style={{
                alignSelf: "flex-start",
                paddingHorizontal: 10,
                paddingVertical: 5,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: colors.border,
              }}
            >
              <Text style={{ ...text, fontSize: 12, fontWeight: "600" }}>Reset look to default</Text>
            </Pressable>
            <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>Categories are not reset.</Text>
          </View>
        );
    }
  };

  return (
    <ScrollView style={{ maxHeight: 600 }} contentContainerStyle={{ gap: 8, paddingBottom: 12 }}>
      {SETTINGS_GROUPS.map((group) => (
        <SettingsGroup
          key={group.id}
          theme={theme}
          title={group.title}
          summary={group.summary}
          open={openGroups[group.id]}
          onToggle={() => settingsOpenStore.toggle(group.id)}
        >
          {openGroups[group.id] ? content(group.id) : null}
        </SettingsGroup>
      ))}
    </ScrollView>
  );
}

const SECTION_NAMES = { waiting: "Waiting", working: "Working", parked: "Parked" } as const;

const SIZE_OPTIONS: readonly (readonly [Size, string])[] = [
  ["small", "Small"],
  ["medium", "Medium"],
  ["large", "Large"],
];

// Swatches, a "Standard"/"Theme colour" choice, and a field for an own colour code (#rrggbb).
function ColorPicker({
  theme,
  value,
  swatches,
  standard,
  onChange,
}: {
  theme: Theme;
  value: string;
  swatches: readonly string[];
  standard: { value: string; label: string; color: string };
  onChange: (value: string) => void;
}) {
  const colors = theme.colors;
  const isCode = value !== standard.value;
  const [draft, setDraft] = useState(isCode ? value : "");
  useEffect(() => {
    setDraft(value !== standard.value ? value : "");
  }, [value, standard.value]);
  const cleaned = draft.trim().toLowerCase();
  const withHash = cleaned.startsWith("#") ? cleaned : "#" + cleaned;
  const invalid = cleaned.length > 0 && !HEX_COLOR.test(withHash);
  const ring = (selected: boolean) => ({
    borderWidth: 2,
    borderColor: selected ? colors.foreground : "transparent",
    borderRadius: 999,
    padding: 2,
  });
  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 4 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={standard.label}
          accessibilityState={{ selected: !isCode }}
          onPress={() => onChange(standard.value)}
          style={{ ...ring(!isCode), flexDirection: "row", alignItems: "center", gap: 6, paddingRight: 8 }}
        >
          <View style={{ width: 18, height: 18, borderRadius: 9, backgroundColor: standard.color }} />
          <Text style={{ color: colors.foreground, fontSize: 12 }}>{standard.label}</Text>
        </Pressable>
        {swatches.map((swatch) => (
          <Pressable
            key={swatch}
            accessibilityRole="button"
            accessibilityLabel={"Colour " + swatch}
            accessibilityState={{ selected: value === swatch }}
            onPress={() => onChange(swatch)}
            style={ring(value === swatch)}
          >
            <View style={{ width: 18, height: 18, borderRadius: 9, backgroundColor: swatch }} />
          </Pressable>
        ))}
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <TextInput
          value={draft}
          onChangeText={(next) => {
            setDraft(next);
            const code = next.trim().toLowerCase();
            const full = code.startsWith("#") ? code : "#" + code;
            if (HEX_COLOR.test(full) && full !== value) onChange(full);
          }}
          placeholder="Own colour, e.g. #3366ff"
          autoCapitalize="none"
          autoCorrect={false}
          maxLength={7}
          accessibilityLabel="Own colour code"
          style={{
            width: 170,
            color: colors.foreground,
            fontSize: 12,
            paddingVertical: 4,
            paddingHorizontal: 6,
            borderWidth: 1,
            borderRadius: 4,
            borderColor: invalid ? colors.statusDanger : colors.border,
            backgroundColor: colors.surface0,
          }}
        />
        {invalid ? (
          <Text style={{ color: colors.statusDanger, fontSize: 11 }}>Use # and six digits 0–9 or a–f</Text>
        ) : null}
      </View>
    </View>
  );
}
