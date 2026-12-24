import { signal, untracked } from "nsh";
import { Todos } from "eggdone-native";
import type { Memo, Todo, TodoGroup } from "./types";
import { busy, changed, settings, startSync } from "./sync";

export const allTodos = signal<Todo[]>([]);
export const allGroups = signal<TodoGroup[]>([]);
export const allMemos = signal<Memo[]>([]);
export const locateRequest = signal<{ id: number } | null>(null);
export const clock = signal(Date.now());
export const runtimeError = signal("");

function sameTodos(previous: Todo[], next: Todo[]) {
  if (previous.length !== next.length) return false;
  for (let i = 0; i < previous.length; i++) {
    const a = previous[i], b = next[i];
    if (a.id !== b.id || a.uuid !== b.uuid || a.title !== b.title || a.note !== b.note ||
      a.group_uuid !== b.group_uuid || a.completed !== b.completed || a.pinned !== b.pinned ||
      a.priority !== b.priority || a.sort_order !== b.sort_order || a.created_at !== b.created_at ||
      a.updated_at !== b.updated_at || a.completed_at !== b.completed_at || a.deleted_at !== b.deleted_at ||
      a.archived_at !== b.archived_at || a.due_date !== b.due_date || a.due_at !== b.due_at ||
      a.reminder_at !== b.reminder_at || a.repeat_rule !== b.repeat_rule ||
      a.repeat_next_due_date !== b.repeat_next_due_date || a.repeat_series_uuid !== b.repeat_series_uuid) {
      return false;
    }
  }
  return true;
}

function sameGroups(previous: TodoGroup[], next: TodoGroup[]) {
  if (previous.length !== next.length) return false;
  for (let i = 0; i < previous.length; i++) {
    const a = previous[i], b = next[i];
    if (a.id !== b.id || a.uuid !== b.uuid || a.name !== b.name || a.color !== b.color ||
      a.sort_order !== b.sort_order || a.created_at !== b.created_at || a.updated_at !== b.updated_at ||
      a.deleted_at !== b.deleted_at) {
      return false;
    }
  }
  return true;
}

function sameMemos(previous: Memo[], next: Memo[]) {
  if (previous.length !== next.length) return false;
  for (let i = 0; i < previous.length; i++) {
    const a = previous[i], b = next[i];
    if (a.id !== b.id || a.uuid !== b.uuid || a.title !== b.title || a.group_uuid !== b.group_uuid ||
      a.pinned !== b.pinned || a.created_at !== b.created_at || a.updated_at !== b.updated_at ||
      a.deleted_at !== b.deleted_at || a.content !== b.content) return false;
  }
  return true;
}

export function refreshTasks(notify = false) {
  const groups = JSON.parse(Todos.dispatch('{"op":"groups"}'));
  const tasks = JSON.parse(Todos.dispatch('{"op":"list"}'));
  const memos = JSON.parse(Todos.dispatch('{"op":"memos"}'));
  if (!Array.isArray(tasks) || !Array.isArray(groups) || !Array.isArray(memos)) {
    runtimeError.set(tasks.error || groups.error || memos.error || "读取任务失败");
    return;
  }
  runtimeError.set("");
  const todosChanged = !sameTodos(allTodos(), tasks);
  const groupsChanged = !sameGroups(allGroups(), groups);
  if (groupsChanged) allGroups.set(groups);
  if (todosChanged) allTodos.set(tasks);
  if (!sameMemos(allMemos(), memos)) allMemos.set(memos);
  if (notify && (todosChanged || groupsChanged)) changed();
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
