import { signal, untracked } from "nsh";
import { Todos } from "eggdone-native";
import type { Todo, TodoGroup } from "../src/lib/types";
import { busy, changed, settings, startSync } from "./sync";

export const allTodos = signal<Todo[]>([]);
export const allGroups = signal<TodoGroup[]>([]);
export const locateRequest = signal<{ id: number } | null>(null);
export const clock = signal(Date.now());
export const runtimeError = signal("");

export function refreshTasks(notify = false) {
  const groups = JSON.parse(Todos.dispatch('{"op":"groups"}'));
  const tasks = JSON.parse(Todos.dispatch('{"op":"list"}'));
  if (!Array.isArray(tasks) || !Array.isArray(groups)) {
    runtimeError.set(tasks.error || groups.error || "读取任务失败");
    return;
  }
  runtimeError.set("");
  const different = JSON.stringify(allTodos()) !== JSON.stringify(tasks) || JSON.stringify(allGroups()) !== JSON.stringify(groups);
  if (different) {
    allGroups.set(groups);
    allTodos.set(tasks);
  }
  if (notify && different) changed();
}

export function startRuntime() {
  let version = JSON.parse(Todos.dispatch('{"op":"watch"}')).version;
  untracked(() => refreshTasks());
  const stopSync = startSync(() => refreshTasks());
  function collect(op: "tick" | "actions") {
    const result = JSON.parse(Todos.desktop(JSON.stringify({ op })));
    if (result.changed) { refreshTasks(); changed(); }
    if (result.locate) refreshTasks();
    if (result.locate) locateRequest.set({ id: result.locate });
    if (result.error) runtimeError.set(result.error);
  }
  function tick() {
    clock.set(Date.now());
    collect("tick");
  }
  const first = setTimeout(tick, 0);
  const reminders = setInterval(tick, 15000);
  const watcher = setInterval(() => {
    collect("actions");
    const state = JSON.parse(Todos.dispatch('{"op":"watch"}'));
    if (state.version !== version) {
      version = state.version;
      refreshTasks();
    }
    if (state.sync && settings()?.enabled && settings()?.credentialsConfigured && !busy()) {
      Todos.dispatch('{"op":"ack_sync"}');
      changed();
    }
  }, 1500);
  return () => {
    clearTimeout(first);
    clearInterval(watcher);
    clearInterval(reminders);
    stopSync();
  };
}
