import { color } from "./theme";
import { signal, Text, View } from "nsh";
import { Todos } from "eggdone-native";

type Status = { supported: boolean; enabled: boolean; stale?: boolean };

export function Startup(props: { scale: () => number }) {
  const state = signal<Status>({ supported: false, enabled: false });
  const error = signal("");
  const size = (n: number) => Math.round(n * props.scale());
  const available = () => state().supported || state().enabled;

  function update(enabled?: boolean) {
    const request = enabled === undefined ? { op: "startup" } : { op: "setStartup", enabled };
    try {
      const result: Status | { error: string } = JSON.parse(Todos.desktop(JSON.stringify(request)));
      if ("error" in result) return error.set(result.error);
      state.set(result);
      error.set("");
    } catch {
      error.set("无法访问登录启动设置");
    }
  }
  update();

  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Text style={{ flex: 1, fontSize: size(13), color: color("foreground") }}>登录时启动</Text>
        <View testID="startup-toggle" role="button" accessibilityLabel="登录时启动"
          onPress={() => { if (available()) update(!state().enabled); else if (error()) update(); }}
          style={{ borderRadius: 8, paddingHorizontal: 12, height: 32, justifyContent: "center",
            cursor: available() || error() ? "pointer" : "default", backgroundColor: state().enabled ? color("primary") : color("secondary") }}>
          <Text style={{ fontSize: size(12), fontWeight: 700, color: state().enabled ? color("primary-foreground") : color("foreground") }}>
            {state().enabled ? "已开启" : state().supported ? "已关闭" : error() ? "重试" : "不可用"}
          </Text>
        </View>
      </View>
      <Text style={{ color: error() ? color("destructive") : color("muted-foreground"), fontSize: size(12) }}>
        {error() || (state().stale ? "启动路径已变化，请关闭旧设置后重新开启。" : state().supported
          ? "登录 Windows 后在托盘运行，面板隐藏时也能接收提醒。" : "需要 Windows 独立应用或带本地包的启动方式。")}
      </Text>
    </View>
  );
}
