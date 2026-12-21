import { mount, signal, Text, View } from "nsh";
import { ThemeSettings } from "../ThemeSettings";
import { color, themeReady } from "../theme";

mount(() => {
  const ready = signal(false);
  void themeReady.then(() => ready.set(true));
  return (
    <View testID="theme-probe" style={{ flex: 1, backgroundColor: color("background") }}>
      <Text>{ready() ? "外观已恢复" : "等待外观恢复"}</Text>
      <ThemeSettings scale={() => 1} />
    </View>
  );
});
