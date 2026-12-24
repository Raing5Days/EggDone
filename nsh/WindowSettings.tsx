import { color } from "./theme";
import { platform, signal, Storage, Text, View, type Bounds } from "nsh";
import { displays, Window, type WindowLevel, type Workspaces } from "nsh/desktop";
import { Todos } from "eggdone-native";

export type WindowDisplayMode = "popup" | "pinned" | "widget";

export const trayTodoId = signal<number | null>(null);
export const minimumSize = { width: 360, height: 420 };
const defaultSize = { width: 400, height: 560 };
const storageKey = "panelBounds";
const modeStorageKey = "windowMode";
const warning = signal("");
const modeWarning = signal("");
const storedBounds = signal<Bounds | null>(null);
export const windowMode = signal<WindowDisplayMode>("popup");
export const trayAnchor = signal<Bounds | null>(null);
let modeTouched = false;

function isWindowDisplayMode(value: string | null): value is WindowDisplayMode {
  return value === "popup" || value === "pinned" || value === "widget";
}

export function supportsWidgetMode(os: string = platform.os) {
  return os === "windows" || os === "macos";
}

export function windowLevelFor(mode: WindowDisplayMode, os: string = platform.os): WindowLevel {
  return mode === "widget" && supportsWidgetMode(os) ? "desktopIcon" : "floating";
}

export function windowWorkspacesFor(mode: WindowDisplayMode, os: string = platform.os): Workspaces {
  return mode === "widget" && supportsWidgetMode(os) ? "all" : "current";
}

export function autoHideOnBlur(mode: WindowDisplayMode) {
  return mode === "popup";
}

export async function loadWindowMode() {
  try {
    const raw = await Storage.getItem(modeStorageKey);
    if (modeTouched || !raw) return;
    if (!isWindowDisplayMode(raw)) {
      modeWarning.set("窗口模式配置无效，已恢复为托盘弹窗");
      windowMode.set("popup");
      return;
    }
    if (raw === "widget" && !supportsWidgetMode()) {
      modeWarning.set("当前平台不支持桌面小组件，已回退为托盘弹窗");
      windowMode.set("popup");
      return;
    }
    windowMode.set(raw);
    modeWarning.set("");
  } catch {
    if (!modeTouched) modeWarning.set("无法读取窗口模式，已使用默认托盘弹窗");
  }
}

export function setWindowDisplayMode(mode: WindowDisplayMode) {
  const next: WindowDisplayMode = mode === "widget" && !supportsWidgetMode() ? "popup" : mode;
  modeTouched = true;
  modeWarning.set(mode === "widget" && next !== "widget" ? "当前平台不支持桌面小组件，已回退为托盘弹窗" : "");
  windowMode.set(next);
  void Storage.setItem(modeStorageKey, next)
    .catch(() => modeWarning.set("窗口模式保存失败，重启后可能丢失"));
  return next;
}

type NativeWindowModeResult = {
  supported?: boolean;
  widgetSupported?: boolean;
  applied?: boolean;
  reason?: string | null;
  error?: string;
};

export function applyNativeWindowMode(mode: WindowDisplayMode) {
  if (platform.os !== "windows") return;
  try {
    const result = JSON.parse(Todos.desktop(JSON.stringify({ op: "setWindowMode", mode }))) as NativeWindowModeResult;
    if (result.error) {
      if (mode === "widget") modeWarning.set(result.error);
      return;
    }
    if (mode === "widget" && result.supported && result.widgetSupported === false) {
      modeWarning.set(result.reason || "当前环境未检测到桌面图标层，桌面小组件模式可能受限");
    }
  } catch {
    if (mode === "widget") modeWarning.set("无法应用 Windows 桌面小组件层级");
  }
}

function modeDescription(mode: WindowDisplayMode) {
  if (mode === "pinned") {
    return "始终保持在普通应用窗口之上，失焦时不自动隐藏，直到关闭该模式或手动隐藏面板。";
  }
  if (mode === "widget") {
    return platform.os === "windows"
      ? "位于普通应用窗口后方、桌面图标上方，Win+D 显示桌面时仍可见，切换其他应用后可被覆盖。"
      : "保持在桌面图标层附近，失焦时不自动隐藏；跨桌面行为取决于当前操作系统。";
  }
  return "失焦或关闭时自动隐藏，适合通过托盘图标或快捷键快速呼出。";
}

export async function loadBounds() {
  try {
    const raw = await Storage.getItem(storageKey);
    if (!raw) return;
    const bounds: Bounds = JSON.parse(raw);
    const { origin: { x, y }, size: { width, height } } = bounds;
    if ([x, y, width, height].every(Number.isFinite) && width > 0 && height > 0) storedBounds.set(bounds);
  } catch {
    warning.set("无法读取窗口位置，已使用默认布局");
  }
}

function overlap(a: Bounds, b: Bounds) {
  const width = Math.min(a.origin.x + a.size.width, b.origin.x + b.size.width) - Math.max(a.origin.x, b.origin.x);
  const height = Math.min(a.origin.y + a.size.height, b.origin.y + b.size.height) - Math.max(a.origin.y, b.origin.y);
  return Math.max(0, width) * Math.max(0, height);
}

export function panelBounds() {
  const saved = storedBounds();
  const tray = trayAnchor();
  const screens = displays();
  const target = saved ?? tray;
  let screen = screens.find(s => s.primary) ?? screens[0];
  if (!screen) return { origin: "center" as const, size: saved?.size ?? defaultSize };
  if (target) {
    for (const candidate of screens) {
      if (overlap(target, candidate.bounds) > overlap(target, screen.bounds)) screen = candidate;
    }
  }
  const { origin, size } = screen.visibleBounds;
  const desired = saved?.size ?? defaultSize;
  const width = Math.min(size.width, Math.max(minimumSize.width, desired.width));
  const height = Math.min(size.height, Math.max(minimumSize.height, desired.height));
  const right = origin.x + size.width - width;
  const bottom = origin.y + size.height - height;
  const x = saved?.origin.x ?? (tray ? tray.origin.x + (tray.size.width - width) / 2 : right - 8);
  const y = saved?.origin.y ?? (tray && tray.origin.y < origin.y + size.height / 2
    ? tray.origin.y + tray.size.height + 8 : bottom - 8);
  return {
    origin: { x: Math.max(origin.x, Math.min(right, x)), y: Math.max(origin.y, Math.min(bottom, y)) },
    size: { width, height },
  };
}

export function saveBounds(bounds: Bounds) {
  const state = Window.get("main")?.state();
  if (!state || state.minimized || state.mode !== "normal" || bounds.size.width <= 0 || bounds.size.height <= 0) return;
  // A programmatic move after reset can also emit a settled bounds event.
  // Keep the default layout anchored to the tray until the user moves it.
  const previous = storedBounds() ?? panelBounds();
  if (previous.origin !== "center" && Math.abs(previous.origin.x - bounds.origin.x) < 1 &&
      Math.abs(previous.origin.y - bounds.origin.y) < 1 && Math.abs(previous.size.width - bounds.size.width) < 1 &&
      Math.abs(previous.size.height - bounds.size.height) < 1) return;
  storedBounds.set(bounds);
  void Storage.setItem(storageKey, JSON.stringify(bounds)).then(() => warning.set(""))
    .catch(() => warning.set("窗口位置保存失败，重启后可能丢失"));
}

function resetBounds() {
  storedBounds.set(null);
  const { origin, size } = panelBounds();
  const panel = Window.get("main");
  panel?.setMode("normal");
  if (origin === "center") {
    panel?.setBounds({ size });
    panel?.center();
  } else panel?.setBounds({ origin, size });
  void Storage.removeItem(storageKey).then(() => warning.set(""))
    .catch(() => warning.set("无法清除已保存的窗口位置"));
}

export function WindowSettings(props: { scale: () => number }) {
  const modeOptions: { id: WindowDisplayMode; label: string }[] = supportsWidgetMode()
    ? [
        { id: "popup", label: "托盘弹窗" },
        { id: "pinned", label: "窗口置顶" },
        { id: "widget", label: "桌面小组件" },
      ]
    : [
        { id: "popup", label: "托盘弹窗" },
        { id: "pinned", label: "窗口置顶" },
      ];
  return (
    <View style={{ gap: 10 }}>
      <View style={{ gap: 6 }}>
        <Text style={{ fontSize: 14 * props.scale(), fontWeight: 700, color: color("foreground") }}>窗口显示模式</Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          {modeOptions.map(option => {
            const active = () => windowMode() === option.id;
            return (
              <View testID={`window-mode-${option.id}`} role="button" accessibilityState={{ selected: active() }}
                onPress={() => setWindowDisplayMode(option.id)}
                style={{ flex: 1, height: 32, borderRadius: 8, alignItems: "center", justifyContent: "center",
                  backgroundColor: active() ? color("accent") : color("muted"), cursor: "pointer" }}
                hoverStyle={{ backgroundColor: color("eg-hover") }}>
                <Text style={{ fontSize: 12 * props.scale(), fontWeight: active() ? 700 : 400,
                  color: active() ? color("foreground") : color("muted-foreground") }}>{option.label}</Text>
              </View>
            );
          })}
        </View>
        <Text testID="window-mode-hint" style={{ fontSize: 12 * props.scale(), color: modeWarning() ? color("destructive") : color("muted-foreground") }}>
          {modeWarning() || (supportsWidgetMode() ? modeDescription(windowMode()) : `${modeDescription(windowMode())} 当前平台暂不支持桌面小组件模式。`)}
        </Text>
      </View>
      <View style={{ gap: 6 }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <Text style={{ fontSize: 14 * props.scale(), fontWeight: 700, color: color("foreground") }}>窗口位置与大小</Text>
          <View role="button" testID="window-reset" onPress={resetBounds}
            style={{ padding: 8, borderRadius: 8, backgroundColor: color("secondary"), cursor: "pointer" }}>
            <Text style={{ color: color("foreground"), fontSize: 12 * props.scale() }}>恢复默认布局</Text>
          </View>
        </View>
        <Text style={{ fontSize: 12 * props.scale(), color: color("muted-foreground") }}>{warning() || "拖动标题移动窗口，拖动边缘调整大小。布局自动保存。"}</Text>
      </View>
    </View>
  );
}
