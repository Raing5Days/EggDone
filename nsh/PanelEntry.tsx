import { startRuntime } from "./runtime";
import { startShortcut } from "./Shortcut";
import { cleanup, mount } from "nsh";
import { Window } from "nsh/desktop";
import { Panel } from "./Panel";
import { Todos } from "eggdone-native";

if (!Todos.isolated()) throw new Error("Run pnpm nsh:test to use an isolated database");

// Exercise the same panel without requiring a system tray in the headless host.
mount(() => {
  cleanup(startRuntime());
  // The headless host never resolves native shortcut requests.
  cleanup(startShortcut(() => {}, {
    register: async key => key !== "ctrl+alt+b",
    unregister: () => {},
  }));
  return <Window id="main" defaultSize={{ width: 400, height: 560 }}>{Panel}</Window>;
});
