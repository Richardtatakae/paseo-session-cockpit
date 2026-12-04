// Small controls shared by the parts of the settings page: pill choices, on/off switches and the
// foldable groups.
import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import type { PluginSidebarViewProps } from "@getpaseo/plugin/client";

type Theme = PluginSidebarViewProps["theme"];

export function Choice<Value extends string>({
  theme,
  value,
  options,
  onChange,
}: {
  theme: Theme;
  value: Value;
  options: readonly (readonly [Value, string])[];
  onChange: (value: Value) => void;
}) {
  const colors = theme.colors;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      {options.map(([option, text]) => {
        const selected = option === value;
        return (
          <Pressable
            key={option}
            accessibilityRole="button"
            accessibilityState={{ selected }}
            onPress={() => onChange(option)}
            style={{
              paddingHorizontal: 12,
              paddingVertical: 5,
              borderRadius: 999,
              borderWidth: 1,
              borderColor: selected ? colors.accent : colors.border,
              backgroundColor: selected ? colors.accent : undefined,
            }}
          >
            <Text style={{ fontSize: 12, fontWeight: "600", color: selected ? colors.accentForeground : colors.foreground }}>
              {text}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function Toggle({
  theme,
  label,
  value,
  onChange,
}: {
  theme: Theme;
  label: string;
  value: boolean;
  onChange: (value: boolean) => void;
}) {
  const colors = theme.colors;
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityState={{ checked: value }}
      accessibilityLabel={label}
      onPress={() => onChange(!value)}
      style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 5 }}
    >
      <View
        style={{
          width: 30,
          height: 18,
          borderRadius: 9,
          padding: 2,
          backgroundColor: value ? colors.accent : colors.surface2,
          borderWidth: 1,
          borderColor: value ? colors.accent : colors.border,
          alignItems: value ? "flex-end" : "flex-start",
        }}
      >
        <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: value ? colors.accentForeground : colors.foregroundMuted }} />
      </View>
      <Text style={{ color: colors.foreground, fontSize: 13, flexShrink: 1 }}>{label}</Text>
    </Pressable>
  );
}

// H3: one foldable group of the settings page. The header shows ▸ (folded) or ▾ (open) and the
// title; while folded, a one-line summary of what is inside.
export function SettingsGroup({
  theme,
  title,
  summary,
  open,
  onToggle,
  children,
}: {
  theme: Theme;
  title: string;
  summary: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const colors = theme.colors;
  return (
    <View style={{ borderWidth: 1, borderColor: colors.border, borderRadius: 8, backgroundColor: colors.surface0 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={(open ? "Fold " : "Open ") + title}
        onPress={onToggle}
        style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, paddingHorizontal: 12, paddingVertical: 10 }}
      >
        <Text style={{ color: colors.foregroundMuted, fontSize: 14, width: 14 }}>{open ? "▾" : "▸"}</Text>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ color: colors.foreground, fontSize: 14, fontWeight: "700" }}>{title}</Text>
          {open ? null : (
            <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 12, marginTop: 2 }}>
              {summary}
            </Text>
          )}
        </View>
      </Pressable>
      {open ? <View style={{ paddingHorizontal: 12, paddingBottom: 12, marginTop: -8 }}>{children}</View> : null}
    </View>
  );
}
