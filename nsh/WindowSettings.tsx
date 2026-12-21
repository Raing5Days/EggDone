import { color } from "./theme";
import { signal, Storage, Text, View, type Bounds } from "nsh";
import { displays, Window } from "nsh/desktop";

export const trayTodoId = signal<number | null>(null);
export const minimumSize = { width: 360, height: 420 };
const defaultSize = { width: 400, height: 560 };
const storageKey = "panelBounds";
const warning = signal("");
const storedBounds = signal<Bounds | null>(null);
export const trayAnchor = signal<Bounds | null>(null);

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
  return (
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
  );
}
