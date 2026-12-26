import { pickingFile } from "./DataSettings";
import { appInfo, cleanup, computed, createMotion, effect, mount, signal, Text, untracked, View, type MotionSpec } from "nsh";
import { Application, Tray, Window } from "nsh/desktop";
import { cancelShortcutCapture, startShortcut } from "./Shortcut";
import icon from "./tray.png";
import { Panel } from "./Panel";
import { loadNotesWindowBounds, NotesWorkspaceWindow } from "./MemoWorkspace";
import { allTodos, clock, locateRequest, startRuntime } from "./runtime";
import {
  applyNativeWindowMode,
  autoHideOnBlur,
  loadBounds,
  loadWindowMode,
  minimumSize,
  panelBounds,
  saveBounds,
  trayAnchor,
  trayTodoId,
  windowLevelFor,
  windowMode,
  windowWorkspacesFor,
} from "./WindowSettings";
import { color, themeReady } from "./theme";

function localDate(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function about() {
  Window.open(() => (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 10, backgroundColor: color("background") }}>
      <Text style={{ fontSize: 22, fontWeight: 800, color: color("foreground") }}>EggDone · 蛋定 Todo</Text>
      <Text style={{ fontSize: 14, color: color("muted-foreground") }}>NSH 桌面版 {appInfo().version ?? ""}</Text>
      <Text style={{ fontSize: 13, color: color("muted-foreground") }}>轻量级托盘待办，支持离线使用</Text>
    </View>
  ), { id: "about", title: "关于 EggDone", defaultSize: { width: 320, height: 160 }, defaultPosition: "center", resizable: false });
}

// The panel slides a few pixels into place as it comes and goes. A fade would
// need a translucent layer over the whole panel, which the Windows renderer
// only ever allocates again: about 1MB leaked per play, measured over repeated
// show/hide cycles, so the motion stays on translation alone.
const enterMotion: MotionSpec = {
  keyframes: { translateY: [6, 0] },
  duration: 130,
  easing: [0.16, 1, 0.3, 1],
};
const exitMotion: MotionSpec = {
  keyframes: { translateY: [0, 4] },
  duration: 85,
  easing: [0.4, 0, 1, 1],
};

function ResizeHandles() {
  const edge = { position: "absolute", zIndex: 10 } as const;
  const corner = { ...edge, width: 12, height: 12 };
  return <>
    <View desktop={{ windowResize: "top" }} style={{ ...edge, top: 0, left: 12, right: 12, height: 5, cursor: "ns-resize" }} />
    <View desktop={{ windowResize: "bottom" }} style={{ ...edge, bottom: 0, left: 12, right: 12, height: 5, cursor: "ns-resize" }} />
    <View desktop={{ windowResize: "left" }} style={{ ...edge, left: 0, top: 12, bottom: 12, width: 5, cursor: "ew-resize" }} />
    <View desktop={{ windowResize: "right" }} style={{ ...edge, right: 0, top: 12, bottom: 12, width: 5, cursor: "ew-resize" }} />
    <View desktop={{ windowResize: "topLeft" }} style={{ ...corner, top: 0, left: 0, cursor: "nwse-resize" }} />
    <View desktop={{ windowResize: "topRight" }} style={{ ...corner, top: 0, right: 0, cursor: "nesw-resize" }} />
    <View desktop={{ windowResize: "bottomLeft" }} style={{ ...corner, bottom: 0, left: 0, cursor: "nesw-resize" }} />
    <View desktop={{ windowResize: "bottomRight" }} style={{ ...corner, bottom: 0, right: 0, cursor: "nwse-resize" }} />
  </>;
}

function App() {
  Application.setQuitMode("explicit");
  cleanup(startRuntime());
  const opened = signal(false);
  const ready = signal(false);
  void Promise.all([loadBounds(), loadNotesWindowBounds(), loadWindowMode(), themeReady]).then(() => ready.set(true));
  const initial = computed(panelBounds);
  const addRequest = signal(0);
  const todayRequest = signal(0);
  const today = computed(() => localDate(new Date(clock())));
  const motion = createMotion({ initial: { translateY: 6 } });
  let blurTimer: ReturnType<typeof setTimeout> | undefined;
  let hideToken = 0;
  let dismissing = false;
  const hide = () => {
    clearTimeout(blurTimer);
    cancelShortcutCapture();
    const panel = Window.get("main");
    if (!panel) return;
    if (dismissing) return;
    if (!panel.state()?.visible) {
      panel.hide();
      return;
    }
    dismissing = true;
    const token = ++hideToken;
    void motion.play(exitMotion).then(({ finished }) => {
      if (!finished || token !== hideToken) return;
      dismissing = false;
      Window.get("main")?.hide();
    });
  };
  const show = () => {
    clearTimeout(blurTimer);
    const panel = Window.get("main");
    if (!panel) {
      opened.set(true);
      void motion.play(enterMotion);
      return;
    }
    const animate = dismissing || !panel.state()?.visible;
    hideToken++;
    dismissing = false;
    const current = panel.state()?.bounds;
    const { origin, size } = panelBounds();
    if (origin !== "center" && (!current ||
        Math.abs(current.origin.x - origin.x) >= 1 || Math.abs(current.origin.y - origin.y) >= 1 ||
        Math.abs(current.size.width - size.width) >= 1 || Math.abs(current.size.height - size.height) >= 1)) {
      panel.setBounds({ origin, size });
    }
    panel.focus();
    if (animate) void motion.play(enterMotion);
  };
  const toggle = () => {
    const panel = Window.get("main");
    if (panel?.state()?.visible && !dismissing) hide();
    else show();
  };
  const showToday = (id: number | null) => {
    trayTodoId.set(id);
    todayRequest.update(n => n + 1);
    show();
  };
  cleanup(startShortcut(toggle));
  cleanup(Application.on("reopen", show));
  let lastAppliedMode: ReturnType<typeof windowMode> | undefined;
  effect(() => {
    const mode = windowMode();
    const panel = Window.get("main");
    if (!panel) {
      lastAppliedMode = undefined;
      return;
    }
    if (lastAppliedMode === mode) return;
    const previous = lastAppliedMode;
    lastAppliedMode = mode;
    panel.set({ level: windowLevelFor(mode), workspaces: windowWorkspacesFor(mode) });
    if (mode === "widget" || previous === "widget") applyNativeWindowMode(mode);
  });
  effect(() => {
    if (locateRequest()) untracked(show);
  });
  effect(() => {
    const date = today();
    const tasks = allTodos().filter(t => t.deleted_at == null && t.archived_at == null);
    const pending = tasks.filter(t => !t.completed);
    const due = pending.flatMap(todo => {
      const day = todo.due_at == null ? todo.due_date : localDate(new Date(todo.due_at));
      return day && day <= date ? [{ todo, day }] : [];
    }).sort((a, b) => Number(b.todo.pinned) - Number(a.todo.pinned) || a.day.localeCompare(b.day) ||
      a.todo.sort_order - b.todo.sort_order || a.todo.created_at - b.todo.created_at || a.todo.id - b.todo.id);
    Tray.set({
      icon, tooltip: `EggDone · 待办 ${pending.length}/${tasks.length} · 今天及逾期 ${due.length} 项`,
      onClick: ({ bounds }) => { trayAnchor.set(bounds); toggle(); },
      menu: [
        { label: "打开 / 隐藏", onSelect: toggle },
        { label: "新增任务", onSelect: () => { show(); addRequest.update(n => n + 1); } },
        { label: `今天及逾期（${due.length}）`, onSelect: () => showToday(null) },
        due.length > 0 && { type: "separator" },
        ...due.slice(0, 3).map(({ todo }, index) => {
          const title = Array.from(todo.title.trim().replace(/\s+/g, " "));
          const label = title.length > 30 ? title.slice(0, 29).join("") + "…" : title.join("");
          return { label: `${index + 1}. ${label}`, onSelect: () => showToday(todo.id) };
        }),
        { type: "separator" },
        { label: "关于 EggDone", onSelect: about },
        { label: "退出", onSelect: () => Application.quit() },
      ],
    });
  });
  cleanup(() => { clearTimeout(blurTimer); Tray.set(null); });
  return (
    <>
      <Window id="main" open={ready() && opened()} title="EggDone" kind="panel" frame="none"
        defaultSize={initial().size} defaultPosition={initial().origin}
        level={windowLevelFor(windowMode())} workspaces={windowWorkspacesFor(windowMode())} taskbar={false}
        movable resizable minSize={minimumSize} maximizable={false} onBoundsChange={({ bounds }) => saveBounds(bounds)}
        closeOnPress={false} onClosePress={hide}
        onOpenChange={({ open }) => opened.set(open)}
        onFocusChange={({ focused }) => {
          // A tray click can arrive just after blur. Let the click resolve visibility first.
          clearTimeout(blurTimer);
          if (focused) {
            if (dismissing) show();
            return;
          }
          const mode = windowMode();
          if (mode === "widget") {
            applyNativeWindowMode("widget");
            return;
          }
          if (autoHideOnBlur(mode) && !pickingFile()) blurTimer = setTimeout(() => {
            if (autoHideOnBlur(windowMode()) && !Window.get("main")?.state()?.focused) hide();
          }, 120);
        }}>
        {() => <View style={{ flex: 1, backgroundColor: color("background") }}>
          <View style={{ flex: 1, transform: motion.transform }}>
            <Panel addRequest={addRequest} todayRequest={todayRequest} />
            <ResizeHandles />
          </View>
        </View>}
      </Window>
      <NotesWorkspaceWindow ready={ready} />
    </>
  );
}

mount(App);
