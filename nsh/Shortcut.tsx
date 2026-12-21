import { color } from "./theme";
import { cleanup, signal, Storage, Text, View, type ViewRef } from "nsh";
import { GlobalShortcut } from "nsh/desktop";
import { Switch } from "nsh/base";

const defaultKey = "ctrl+shift+e";
const storageKey = "panelShortcut";
const modifiers = ["ctrl", "shift", "alt"];
const display = (key: string) => key.split("+").map(k => k.charAt(0).toUpperCase() + k.slice(1)).join(" + ");
const saved = signal(defaultKey);
const enabledKey = "panelShortcutEnabled";
const enabled = signal(true);
const busy = signal(false);
const message = signal("");
let bindings: Pick<typeof GlobalShortcut, "register" | "unregister"> = GlobalShortcut;
let active = "";
let captureActive: ((key: string | null) => void) | undefined;

export function cancelShortcutCapture() {
  captureActive?.(null);
}
let toggle: (() => void) | undefined;

function normalize(text: string) {
  const parts = text.toLowerCase().split("+").map(p => p.trim());
  const key = parts.pop() ?? "";
  if (!/^(?:[a-z0-9]|f(?:[1-9]|1[0-2]))$/.test(key) || !parts.length ||
      parts.some(p => !modifiers.includes(p)) || new Set(parts).size !== parts.length) return "";
  return [...modifiers.filter(m => parts.includes(m)), key].join("+");
}

async function register(key: string, persist: boolean) {
  const handler = toggle;
  if (!handler) return false;
  const changed = key !== active;
  if (changed && !await bindings.register(key, () => {
    if (active !== key) return;
    if (captureActive) captureActive(key);
    else handler();
  })) {
    message.set(`${display(key)} 已被占用或系统不支持，请换一个组合`);
    return false;
  }
  try {
    if (persist) await Storage.setItem(storageKey, key);
    if (!enabled()) await Storage.setItem(enabledKey, "true");
    if (toggle !== handler) return false;
    if (changed && active) bindings.unregister(active);
    active = key;
    enabled.set(true);
    saved.set(key);
    message.set(persist ? `已启用 ${display(key)}` : "");
    return true;
  } finally {
    if (changed && active !== key) bindings.unregister(key);
  }
}

export function startShortcut(handler: () => void, shortcuts: typeof bindings = GlobalShortcut) {
  bindings = shortcuts;
  toggle = handler;
  busy.set(true);
  void Promise.all([Storage.getItem(storageKey), Storage.getItem(enabledKey)]).then(async ([value, flag]) => {
    if (toggle !== handler) return;
    const key = normalize(value ?? "") || defaultKey;
    saved.set(key);
    enabled.set(flag !== "false");
    message.set("");
    if (enabled()) await register(key, false);
  }).catch(() => message.set("快捷键未启用，请重新应用")).finally(() => busy.set(false));
  return () => {
    toggle = undefined;
    if (active) bindings.unregister(active);
    active = "";
  };
}

export function Shortcut(props: { scale: () => number }) {
  const draft = signal<string | null>(null);
  const recording = signal(false);
  let field: ViewRef | undefined;
  function stop() {
    if (captureActive) message.set("");
    captureActive = undefined;
    recording.set(false);
  }
  cleanup(stop);
  function accept(key: string) {
    if (!key) {
      message.set("请按住 Ctrl、Shift 或 Alt，再按字母、数字或 F1–F12");
      return;
    }
    stop();
    draft.set(key);
    message.set(/^(shift\+[a-z0-9]|ctrl\+[acfvxzy])$/.test(key)
      ? "此组合会占用常用输入或编辑键，建议重新录入"
      : "点击应用保存，或再次点击重新录入");
  }
  function begin() {
    if (busy()) return;
    field?.focus();
    message.set("");
    recording.set(true);
    // Windows routes the registered chord to the global handler first.
    captureActive = key => key ? accept(key) : stop();
  }
  async function apply(text: string) {
    if (busy()) return;
    stop();
    const key = normalize(text);
    if (!key) return;
    busy.set(true);
    try {
      if (!enabled()) {
        await Storage.setItem(storageKey, key);
        saved.set(key);
        draft.set(null);
        message.set("快捷键已保存，开启开关后生效");
      } else if (await register(key, true)) draft.set(null);
    } catch {
      message.set("无法启用或保存快捷键，请重试");
    } finally {
      busy.set(false);
    }
  }
  async function changeEnabled(checked: boolean) {
    if (busy() || checked === enabled()) return;
    stop();
    busy.set(true);
    try {
      if (checked) {
        await register(saved(), false);
      } else {
        await Storage.setItem(enabledKey, "false");
        if (active) bindings.unregister(active);
        active = "";
        enabled.set(false);
        message.set("");
      }
    } catch {
      message.set("快捷键开关设置失败，请重试");
    } finally {
      busy.set(false);
    }
  }
  return (
    <View style={{ gap: 7 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <Text style={{ fontSize: 14 * props.scale(), fontWeight: 700, color: color("foreground") }}>显示 / 隐藏面板快捷键</Text>
        <Switch testID="shortcut-enabled" accessibilityLabel="启用全局快捷键" checked={enabled()} disabled={busy()}
          onChange={({ checked }) => changeEnabled(checked)} style={{ cursor: "pointer" }}
          trackStyle={{ width: 38, height: 22, padding: 3, borderRadius: 11, backgroundColor: enabled() ? color("primary") : color("eg-switch-off") }}
          thumbStyle={{ width: 16, height: 16, borderRadius: 8, backgroundColor: color("eg-thumb"), marginLeft: enabled() ? 16 : 0 }} />
      </View>
      <View style={{ flexDirection: "row", gap: 6, alignItems: "center" }}>
        <View testID="shortcut-input" role="button" accessibilityLabel="录入全局快捷键" focusable
          ref={node => { field = node; }} onPress={begin} onBlur={stop}
          captureKeys={recording() ? "all" : "none"}
          onKeyDown={({ key, code, modifiers: m, repeat }) => {
            if (!recording() || repeat) return;
            if (key === "Escape" || key === "Tab") return stop();
            if (["Control", "Shift", "Alt", "Meta"].includes(key)) return;
            const main = /^(Key[A-Z]|Digit[0-9])$/.test(code) ? code.slice(-1) : key;
            const chord = [m.control && "ctrl", m.shift && "shift", m.alt && "alt", main].filter(Boolean).join("+");
            accept(m.platform || m.altGraph ? "" : normalize(chord));
          }}
          style={{ flex: 1, minWidth: 0, height: 34, justifyContent: "center", alignItems: "center", cursor: "pointer",
            borderRadius: 8, borderWidth: 1, borderColor: recording() ? color("ring") : color("eg-control-border"), backgroundColor: recording() ? color("secondary") : color("eg-field") }}>
          <Text style={{ fontSize: 13 * props.scale(), color: color("foreground"), fontWeight: 600 }}>{recording() ? "请按组合键…" : display(draft() ?? saved())}</Text>
        </View>
        <View role="button" testID="shortcut-reset" onPress={() => apply(defaultKey)} style={{ padding: 8, borderRadius: 8, backgroundColor: color("secondary"), cursor: "pointer" }}>
          <Text style={{ color: color("foreground"), fontSize: 12 * props.scale() }}>恢复默认</Text>
        </View>
        <View role="button" testID="shortcut-apply" onPress={() => apply(draft() ?? saved())} style={{ padding: 8, borderRadius: 8, backgroundColor: color("primary"), cursor: "pointer" }}>
          <Text style={{ color: color("primary-foreground"), fontSize: 12 * props.scale() }}>应用</Text>
        </View>
      </View>
      <Text style={{ fontSize: 12 * props.scale(), color: color("muted-foreground") }}>{busy() ? "正在注册快捷键…" : message() || (recording() ? "按 Esc 取消录入" : enabled() ? "点击快捷键后直接按下新的组合键" : "全局快捷键已关闭")}</Text>
    </View>
  );
}
