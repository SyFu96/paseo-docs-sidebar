import type { PluginTheme } from "@getpaseo/plugin";
import { Pressable, Text } from "react-native";

/** One row of a lightweight web context menu. */
export function ContextMenuItem({
  theme,
  label,
  onPress,
}: {
  theme: PluginTheme;
  label: string;
  onPress(): void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => ({
        paddingHorizontal: 10,
        paddingVertical: 8,
        backgroundColor: pressed ? theme.colors.surface2 : "transparent",
      })}
    >
      <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>{label}</Text>
    </Pressable>
  );
}
