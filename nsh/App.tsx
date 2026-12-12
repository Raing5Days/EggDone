import { pickingFile } from "./DataSettings";
import { appInfo, cleanup, computed, effect, mount, signal, Text, untracked, View } from "nsh";
import { Application, Tray, Window } from "nsh/desktop";
import { cancelShortcutCapture, startShortcut } from "./Shortcut";
import icon from "./tray.png";
import { Panel } from "./Panel";
import { allTodos, clock, locateRequest, startRuntime } from "./runtime";
import { loadBounds, minimumSize, panelBounds, saveBounds, trayAnchor, trayTodoId } from "./WindowSettings";

function localDate(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function about() {
  Window.open(() => (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 10, backgroundColor: "#FFFBF2" }}>
      <Text style={{ fontSize: 22, fontWeight: 800, color: "#392F21" }}>EggDone · 蛋定 Todo</Text>
      <Text style={{ fontSize: 14, color: "#796F60" }}>NSH 桌面版 {appInfo().version ?? ""}</Text>
      <Text style={{ fontSize: 13, color: "#796F60" }}>轻量级托盘待办，支持离线使用</Text>
    </View>
  ), { id: "about", title: "关于 EggDone", defaultSize: { width: 320, height: 160 }, defaultPosition: "center", resizable: false });
}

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
  void loadBounds().then(() => ready.set(true));
  const initial = computed(panelBounds);
  const addRequest = signal(0);
  const todayRequest = signal(0);
  const today = computed(() => localDate(new Date(clock())));
  let blurTimer: ReturnType<typeof setTimeout> | undefined;
  const hide = () => {
    clearTimeout(blurTimer);
    cancelShortcutCapture();
    Window.get("main")?.hide();
  };
  const show = () => {
    clearTimeout(blurTimer);
    const panel = Window.get("main");
    if (!panel) {
      opened.set(true);
      return;
    }
    const { origin, size } = panelBounds();
    if (origin !== "center") panel.setBounds({ origin, size });
    panel.focus();
  };
  const toggle = () => Window.get("main")?.state()?.visible ? hide() : show();
  const showToday = (id: number | null) => {
    trayTodoId.set(id);
    todayRequest.update(n => n + 1);
    show();
  };
  cleanup(startShortcut(toggle));
  cleanup(Application.on("reopen", show));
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
    <Window id="main" open={ready() && opened()} title="EggDone" kind="panel" frame="none"
      defaultSize={initial().size} defaultPosition={initial().origin} level="floating" taskbar={false}
      movable resizable minSize={minimumSize} maximizable={false} onBoundsChange={({ bounds }) => saveBounds(bounds)}
      closeOnPress={false} onClosePress={hide}
      onOpenChange={({ open }) => opened.set(open)}
      onFocusChange={({ focused }) => {
        // A tray click can arrive just after blur. Let the click resolve visibility first.
        clearTimeout(blurTimer);
        if (!focused && !pickingFile()) blurTimer = setTimeout(() => {
          if (!Window.get("main")?.state()?.focused) hide();
        }, 180);
      }}>
      {() => <View style={{ flex: 1 }}>
        <Panel addRequest={addRequest} todayRequest={todayRequest} />
        <ResizeHandles />
      </View>}
    </Window>
  );
}

mount(App);
