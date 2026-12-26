import { color } from "./theme";
import { QuickHelp } from "./QuickAdd";
import { WindowSettings } from "./WindowSettings";
import { Startup } from "./Startup";
import { DataSettings } from "./DataSettings";
import { Scroll, signal, Storage, Text, View } from "nsh";
import { Shortcut } from "./Shortcut";
import { ThemeSettings } from "./ThemeSettings";
import { appVersion, checkingUpdate, checkUpdate, updateError, updateStatus } from "./updates";

type Filter = "all" | "active" | "done" | "today" | "notes";
const row = { flexDirection: "row", alignItems: "center", gap: 6 } as const;
const card = () => ({ padding: 12, gap: 10, borderRadius: 14, borderWidth: 1, borderColor: color("border"), backgroundColor: color("card") });
const button = { justifyContent: "center", alignItems: "center", height: 32, borderRadius: 8, cursor: "pointer" } as const;
const size = (n: number) => Math.round(n * fontScale());

export const fontScale = signal<number>(1);
const defaultFilter = signal<Filter | "last">("all");
const lastFilter = signal<Filter>("all");
const storageError = signal("");
const isFilter = (s: string | null): s is Filter => s === "all" || s === "active" || s === "done" || s === "today" || s === "notes";

function preference(key: string, apply: (value: string | null) => void) {
  let changed = false;
  const ready = Storage.getItem(key).then(value => {
    if (!changed) apply(value);
  }).catch(() => storageError.set("无法读取本机偏好，已使用默认值"));
  return { ready, write(value: string) {
    changed = true;
    void Storage.setItem(key, value).catch(() => storageError.set("本机偏好未保存，本次仍然生效"));
  } };
}
const scalePref = preference("fontScale", value => {
  if (value === "1.15" || value === "1.3") fontScale.set(Number(value));
});
const filterPref = preference("defaultFilter", value => {
  if (value === "last" || isFilter(value)) defaultFilter.set(value);
});
const lastPref = preference("lastFilter", value => { if (isFilter(value)) lastFilter.set(value); });
export const preferencesReady = Promise.all([scalePref.ready, filterPref.ready, lastPref.ready]);

export function initialFilter(): Filter {
  const mode = defaultFilter();
  return mode === "last" ? lastFilter() : mode;
}

export function rememberFilter(mode: Filter) {
  lastFilter.set(mode);
  lastPref.write(mode);
}

export function Settings(props: { onClose: () => void }) {
  function choice(id: string, label: string, selected: () => boolean, press: () => void) {
    return (
      <View testID={id} role="button" onPress={press} style={{ ...button, flex: 1, backgroundColor: selected() ? color("accent") : color("muted") }}
        hoverStyle={{ backgroundColor: color("eg-hover") }}>
        <Text style={{ color: selected() ? color("foreground") : color("muted-foreground"), fontSize: size(12), fontWeight: selected() ? 700 : 400 }}>{label}</Text>
      </View>
    );
  }

  return (
    <View testID="settings" style={{ flex: 1, backgroundColor: color("background") }}>
      <View desktop={{ windowDrag: true }} style={{ ...row, paddingHorizontal: 16, paddingVertical: 10, gap: 12 }}>
        <View testID="settings-back" role="button" onPress={props.onClose} style={{ ...button, paddingHorizontal: 12, backgroundColor: color("secondary") }}
          hoverStyle={{ backgroundColor: color("eg-button-hover") }}>
          <Text style={{ color: color("foreground"), fontSize: size(13) }}>‹ 返回</Text>
        </View>
        <Text style={{ color: color("foreground"), fontSize: size(18), fontWeight: 800 }}>设置</Text>
      </View>
      <Scroll testID="settings-scroll" style={{ flex: 1 }} contentStyle={{ paddingHorizontal: 16, paddingBottom: 20, gap: 12 }}>
        <ThemeSettings scale={fontScale} />
        <View style={card()}>
          <View style={row}>
            <Text style={{ flex: 1, color: color("foreground"), fontWeight: 700, fontSize: size(14) }}>应用更新</Text>
            <Text style={{ color: color("muted-foreground"), fontSize: size(12) }}>{appVersion() ? `v${appVersion()}` : "NSH 安全更新"}</Text>
          </View>
          <View style={row}>
            <View testID="sync-check-update" role="button" disabled={checkingUpdate()} onPress={() => { void checkUpdate(); }}
              style={{ ...button, flex: 1, opacity: checkingUpdate() ? 0.6 : 1, backgroundColor: color("primary") }}
              hoverStyle={{ backgroundColor: color("eg-primary-hover") }}>
              <Text style={{ fontSize: size(12), fontWeight: 700, color: color("primary-foreground") }}>{checkingUpdate() ? "正在检查…" : "检查更新"}</Text>
            </View>
          </View>
          {!!updateStatus() && (
            <View testID="update-status" style={{ paddingHorizontal: 10, paddingVertical: 7, borderRadius: 8, backgroundColor: color("muted") }}>
              <Text style={{ color: color("foreground"), fontSize: size(12) }}>{updateStatus()}</Text>
            </View>
          )}
          {!!updateError() && (
            <View style={{ paddingHorizontal: 10, paddingVertical: 7, borderRadius: 8, backgroundColor: color("eg-danger-bg") }}>
              <Text role="alert" style={{ color: color("destructive"), fontSize: size(12) }}>{updateError()}</Text>
            </View>
          )}
        </View>
        <View style={card()}>
          <Text style={{ color: color("foreground"), fontWeight: 700, fontSize: size(14) }}>字号</Text>
          <View style={row}>
            {([1, 1.15, 1.3] as const).map((scale, i) => choice(`font-${scale}`, ["标准", "较大", "大"][i], () => fontScale() === scale,
              () => { fontScale.set(scale); scalePref.write(String(scale)); }))}
          </View>
          <Text style={{ color: color("foreground"), fontWeight: 700, fontSize: size(14) }}>默认筛选</Text>
          <View style={row}>
            {(["all", "active", "today", "done", "last"] as const).map((mode, i) => choice(`default-${mode}`, ["全部", "待办", "今天", "已完成", "上次"][i],
              () => defaultFilter() === mode, () => { defaultFilter.set(mode); filterPref.write(mode); }))}
          </View>
          <Shortcut scale={fontScale} />
          {!!storageError() && <Text style={{ color: color("destructive"), fontSize: size(12) }}>{storageError()}</Text>}
        </View>
        <View style={card()}><WindowSettings scale={fontScale} /><Startup scale={fontScale} /></View>
        <DataSettings scale={fontScale} />
        <View style={card()}><QuickHelp /></View>
      </Scroll>
    </View>
  );
}
