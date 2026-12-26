import { startRuntime } from "./runtime";
import { startShortcut } from "./Shortcut";
import { cleanup, mount, signal } from "nsh";
import { Window } from "nsh/desktop";
import { Panel } from "./Panel";
import { loadNotesWindowBounds, NotesWorkspaceWindow } from "./MemoWorkspace";
import { Todos } from "eggdone-native";
import { themeReady } from "./theme";

if (!Todos.isolated()) throw new Error("Run pnpm nsh:test to use an isolated database");

// Exercise the same panel without requiring a system tray in the headless host.
mount(() => {
  const ready = signal(false);
  void Promise.all([loadNotesWindowBounds(), themeReady]).then(() => ready.set(true));
  cleanup(startRuntime());
  // The headless host never resolves native shortcut requests.
  cleanup(startShortcut(() => {}, {
    register: async key => key !== "ctrl+alt+b",
    unregister: () => {},
  }));
  return (
    <>
      <Window id="main" open={ready()} defaultSize={{ width: 400, height: 560 }}>{Panel}</Window>
      <NotesWorkspaceWindow ready={ready} />
    </>
  );
});
