// Holds a view or screen back until the per-install config is known (client/config-store.ts), and
// mounts it afresh when the config changes, so every list filter reads the new values.
import type { ComponentType } from "react";
import { Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { useConfigVersion } from "./config-store";

export function withConfig<P extends { theme: PluginTheme }>(Inner: ComponentType<P>): ComponentType<P> {
  function ConfigGate(props: P) {
    const version = useConfigVersion();
    if (version === 0) {
      return (
        <View style={{ padding: 16 }}>
          <Text style={{ color: props.theme.colors.foregroundMuted, fontSize: 13 }}>Loading…</Text>
        </View>
      );
    }
    return <Inner key={version} {...props} />;
  }
  return ConfigGate;
}
