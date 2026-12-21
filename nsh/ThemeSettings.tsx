import { computed, Text, View, type Accessor } from "nsh";
import { activeTheme, chooseMode, chooseTheme, color, selectedMode, themeError } from "./theme";
import { themeOptions } from "./themes";
import type { ThemeMode } from "./types";

const modes: { id: ThemeMode; label: string }[] = [
  { id: "light", label: "浅色" },
  { id: "dark", label: "深色" },
  { id: "system", label: "跟随系统" },
];

const button = { justifyContent: "center", alignItems: "center", height: 32, borderRadius: 8, cursor: "pointer" } as const;

export function ThemeSettings(props: { scale: Accessor<number> }) {
  const size = (n: number) => Math.round(n * props.scale());
  const row = { flexDirection: "row", alignItems: "center", gap: 6 } as const;
  const selectedLabel = computed(() => themeOptions.find(option => option.id === activeTheme())?.label ?? "蛋黄");
  return (
    <View style={{ padding: 12, gap: 10, borderRadius: 14, borderWidth: 1, borderColor: color("border"), backgroundColor: color("card") }}>
      <View style={row}>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{ color: color("foreground"), fontWeight: 700, fontSize: size(14) }}>主题</Text>
          <Text style={{ color: color("muted-foreground"), fontSize: size(12) }}>{`${selectedLabel()} · ${selectedMode() === "system" ? "跟随系统" : selectedMode() === "dark" ? "深色" : "浅色"}`}</Text>
        </View>
        <View style={{ width: 16, height: 16, borderRadius: 8, backgroundColor: color("primary"), borderWidth: 1, borderColor: color("ring") }} />
      </View>
      <View style={row}>
        {themeOptions.map(option => (
          <View testID={`theme-${option.id}`} role="button" accessibilityState={{ pressed: activeTheme() === option.id }}
            focusVisibleStyle={{ outlineWidth: 2, outlineColor: color("ring") }} onPress={() => chooseTheme(option.id)}
            style={{ ...button, flex: 1, backgroundColor: activeTheme() === option.id ? color("accent") : color("muted") }}
            hoverStyle={{ backgroundColor: color("eg-hover") }}>
            <Text style={{ color: activeTheme() === option.id ? color("accent-foreground") : color("muted-foreground"), fontSize: size(12), fontWeight: activeTheme() === option.id ? 700 : 400 }}>{option.label}</Text>
          </View>
        ))}
      </View>
      <Text style={{ color: color("foreground"), fontWeight: 700, fontSize: size(14) }}>明暗模式</Text>
      <View style={row}>
        {modes.map(mode => (
          <View testID={`mode-${mode.id}`} role="button" accessibilityState={{ pressed: selectedMode() === mode.id }}
            focusVisibleStyle={{ outlineWidth: 2, outlineColor: color("ring") }} onPress={() => chooseMode(mode.id)}
            style={{ ...button, flex: 1, backgroundColor: selectedMode() === mode.id ? color("accent") : color("muted") }}
            hoverStyle={{ backgroundColor: color("eg-hover") }}>
            <Text style={{ color: selectedMode() === mode.id ? color("accent-foreground") : color("muted-foreground"), fontSize: size(12), fontWeight: selectedMode() === mode.id ? 700 : 400 }}>{mode.label}</Text>
          </View>
        ))}
      </View>
      {!!themeError() && <Text style={{ color: color("destructive"), fontSize: size(12) }}>{themeError()}</Text>}
    </View>
  );
}
