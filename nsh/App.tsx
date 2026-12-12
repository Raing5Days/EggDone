import { cleanup, effect, mount, signal } from "nsh";
import { Application, displays, Tray, Window, type TrayClickEvent } from "nsh/desktop";
import { cancelShortcutCapture, startShortcut } from "./Shortcut";
import icon from "./tray.png";
import { Panel } from "./Panel";

const size = { width: 400, height: 560 };

function position(bounds: TrayClickEvent["bounds"]) {
  const screens = displays();
  const target = bounds && screens.find(({ bounds: { origin, size } }) =>
    bounds.origin.x >= origin.x && bounds.origin.x < origin.x + size.width &&
    bounds.origin.y >= origin.y && bounds.origin.y < origin.y + size.height);
  const display = target || screens.find(screen => screen.primary) || screens[0];
  if (!display) return "center" as const;
  const { origin, size: area } = display.visibleBounds;
  const right = origin.x + area.width - size.width - 8;
  const bottom = origin.y + area.height - size.height - 8;
  const x = bounds ? bounds.origin.x + (bounds.size.width - size.width) / 2 : right;
  const y = bounds && bounds.origin.y < origin.y + area.height / 2
    ? bounds.origin.y + bounds.size.height + 8 : bottom;
  return { x: Math.max(origin.x, Math.min(right, x)), y: Math.max(origin.y, Math.min(bottom, y)) };
}

function App() {
  const opened = signal(false);
  const anchor = signal<TrayClickEvent["bounds"]>(null);
  const addRequest = signal(0);
  const remaining = signal<number | null>(null);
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
    const origin = position(anchor());
    if (origin !== "center") panel.setBounds({ origin });
    panel.focus();
  };
  const toggle = () => Window.get("main")?.state()?.visible ? hide() : show();
  Application.setQuitMode("explicit");
  cleanup(startShortcut(toggle));
  cleanup(Application.on("reopen", show));
  effect(() => Tray.set({
    icon, tooltip: remaining() === null ? "EggDone · 蛋定 Todo" : `EggDone · ${remaining()} 项待办`,
    onClick: ({ bounds }) => { anchor.set(bounds); toggle(); },
    menu: [
      { label: "打开 / 隐藏", onSelect: toggle },
      { label: "新增任务", onSelect: () => { show(); addRequest.update(n => n + 1); } },
      { type: "separator" },
      { label: "退出", onSelect: () => Application.quit() },
    ],
  }));
  cleanup(() => { clearTimeout(blurTimer); Tray.set(null); });
  return (
    <Window id="main" open={opened()} title="EggDone" kind="panel" frame="none"
      defaultSize={size} defaultPosition={position(anchor())} level="floating" taskbar={false}
      resizable={false} closeOnPress={false} onClosePress={hide}
      onOpenChange={({ open }) => opened.set(open)}
      onFocusChange={({ focused }) => {
        // A tray click can arrive just after blur. Let the click resolve visibility first.
        clearTimeout(blurTimer);
        if (!focused) blurTimer = setTimeout(() => {
          if (!Window.get("main")?.state()?.focused) hide();
        }, 180);
      }}>
      {() => <Panel addRequest={addRequest} onCount={remaining.set} />}
    </Window>
  );
}

mount(App);
