import { cleanup, computed, effect, Image, List, signal, Text, untracked, View, type InputRef } from "nsh";
import { DuePicker, dueLabel } from "./DuePicker";
import pin from "./pin.svg";
import trash from "./trash.svg";
import { Input } from "nsh/base";
import { Todos } from "eggdone-native";
import type { Todo, TodoGroup } from "../src/lib/types";
import { Groups, type GroupCommand } from "./Groups";
import { Settings, fontScale, initialFilter, preferencesReady, rememberFilter } from "./Settings";
import { startSync, changed } from "./sync";

type Filter = "all" | "active" | "done";
type Command =
  | { op: "list" }
  | { op: "add"; title: string; group_uuid: string | null }
  | { op: "move"; id: number; group_uuid: string | null }
  | { op: "edit"; id: number; title: string }
  | { op: "delete" | "restore"; id: number }
  | { op: "toggle"; id: number; completed: boolean }
  | { op: "due"; id: number; due_at: number | null }
  | { op: "pin"; id: number; pinned: boolean };

const ink = "#392F21";
const muted = "#796F60";
const yolk = "#FFCA42";
const line = "#EDE5D6";
const row = { flexDirection: "row", alignItems: "center" } as const;
const center = { alignItems: "center", justifyContent: "center" } as const;
const action = { ...center, height: 30, borderRadius: 8, paddingHorizontal: 7, cursor: "pointer" } as const;
const field = { flex: 1, minWidth: 0, height: 34, color: ink, placeholderColor: "#968B79" };

function Egg() {
  return (
    <View style={{ ...center, width: 40, height: 36, backgroundColor: "#FFFFFF", borderWidth: 1,
      borderColor: "#EFDFB6", borderRadius: 18, borderTopLeftRadius: 25, borderBottomRightRadius: 24 }}>
      <View style={{ ...center, width: 24, height: 24, borderRadius: 12, backgroundColor: yolk }}>
        <Text style={{ fontSize: 16 * fontScale(), fontWeight: 800, color: "#704800" }}>✓</Text>
      </View>
    </View>
  );
}

export function Panel(props: { addRequest?: () => number; onCount?: (remaining: number) => void } = {}) {
  const todos = signal<Todo[]>([]);
  const draft = signal("");
  const editing = signal<number | null>(null);
  const editTitle = signal("");
  const filter = signal<Filter>("all");
  let filterTouched = false;
  void preferencesReady.then(() => {
    if (!filterTouched) filter.set(initialFilter());
  });
  const page = signal<"tasks" | "settings">("tasks");
  const groups = signal<TodoGroup[]>([]);
  const selected = signal<string | null>("all");
  const byUuid = computed(() => new Map(groups().map(g => [g.uuid, g])));
  const groupFor = (uuid: string | null) => uuid ? byUuid().get(uuid) : undefined;
  const searching = signal(false);
  const query = signal("");
  const deleted = signal<Todo | null>(null);
  const error = signal("");

  function request<T>(command: Command | GroupCommand): T[] | null {
    try {
      const result: T[] | { error: string } = JSON.parse(Todos.dispatch(JSON.stringify(command)));
      if (Array.isArray(result)) {
        error.set("");
        return result;
      }
      error.set(result.error || "操作失败，请重试");
    } catch {
      error.set("无法读取数据，请重试");
    }
    return null;
  }

  function dispatch(command: Command) {
    const result = request<Todo>(command);
    if (!result) return false;
    todos.set(result.filter(t => t.deleted_at == null && t.archived_at == null));
    if (command.op !== "list") changed();
    return true;
  }

  function dispatchGroup(command: GroupCommand) {
    const result = request<TodoGroup>(command);
    if (!result) return false;
    groups.set(result);
    const uuid = selected();
    if (uuid && uuid !== "all" && !result.some(g => g.uuid === uuid)) selected.set("all");
    if (command.op === "delete_group") dispatch({ op: "list" });
    if (command.op !== "groups") changed();
    return true;
  }

  function reload() {
    if (dispatchGroup({ op: "groups" })) dispatch({ op: "list" });
  }
  // Reading the selection while mounting must not cause the window to remount the panel.
  untracked(reload);
  cleanup(startSync(reload));

  function setFilter(mode: Filter) {
    filterTouched = true;
    filter.set(mode);
    rememberFilter(mode);
  }

  const done = computed(() => todos().filter(t => t.completed).length);
  let input: InputRef | undefined;
  effect(() => props.onCount?.(todos().length - done()));
  effect(() => {
    if (!props.addRequest?.()) return;
    page.set("tasks");
    editing.set(null);
    searching.set(false);
    query.set("");
    setFilter("all");
    const timer = setTimeout(() => input?.focus(), 0);
    return () => clearTimeout(timer);
  });
  const visible = computed(() => {
    const keyword = query().trim().toLowerCase();
    const mode = filter();
    const uuid = selected();
    return todos().filter(t => (uuid === "all" || (groupFor(t.group_uuid)?.uuid ?? null) === uuid) &&
      (mode === "all" || t.completed === (mode === "done")) &&
      t.title.toLowerCase().includes(keyword))
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || Number(a.completed) - Number(b.completed));
  });

  function add() {
    const title = draft().trim();
    if (title && dispatch({ op: "add", title, group_uuid: groupFor(selected())?.uuid ?? null })) {
      filterTouched = true;
      draft.set("");
      if (filter() === "done") setFilter("all");
      query.set("");
      searching.set(false);
    }
  }

  function save() {
    const id = editing();
    const title = editTitle().trim();
    if (id !== null && title && dispatch({ op: "edit", id, title })) editing.set(null);
  }

  let undoTimer: ReturnType<typeof setTimeout> | undefined;
  cleanup(() => clearTimeout(undoTimer));

  function remove(todo: Todo) {
    if (dispatch({ op: "delete", id: todo.id })) {
      clearTimeout(undoTimer);
      deleted.set(todo);
      undoTimer = setTimeout(() => deleted.set(null), 5000);
      if (editing() === todo.id) editing.set(null);
    }
  }

  function undo() {
    const todo = deleted();
    if (todo && dispatch({ op: "restore", id: todo.id })) deleted.set(null);
  }

  function tab(mode: Filter, label: string) {
    return (
      <View testID={`filter-${mode}`} role="button" onPress={() => setFilter(mode)}
        style={{ ...action, paddingHorizontal: 12, backgroundColor: filter() === mode ? "#FFE9A8" : "transparent" }}
        hoverStyle={{ backgroundColor: "#FFEDBD" }}>
        <Text style={{ fontSize: 13 * fontScale(), color: filter() === mode ? ink : muted, fontWeight: filter() === mode ? 700 : 400 }}>{label}</Text>
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: "#FFFBF2" }}>
      {page() === "settings" ? <Settings onClose={() => page.set("tasks")} /> : (
        <View style={{ flex: 1, padding: 14, gap: 8 }}>
          <View testID="todo-panel" style={{ flex: 1, gap: 8 }}>
            <View style={{ ...row, gap: 10 }}>
              <Egg />
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={{ color: ink, fontSize: 19 * fontScale(), fontWeight: 800 }}>EggDone</Text>
                <Text testID="todo-count" style={{ color: muted, fontSize: 12 * fontScale() }}>{`待办 ${todos().length - done()}   ·   已完成 ${done()}`}</Text>
              </View>
              <View testID="search-toggle" role="button" onPress={() => { searching.set(!searching()); query.set(""); }}
                style={{ ...action, ...row, gap: 7, paddingHorizontal: 10, backgroundColor: "#FFF2CF" }} hoverStyle={{ backgroundColor: "#FFE6A0" }}>
                <View style={{ width: 11, height: 11, borderWidth: 1.5, borderRadius: 6, borderColor: ink }}>
                  <View style={{ position: "absolute", width: 6, height: 1.5, right: -5, bottom: -2, backgroundColor: ink, transform: [{ rotate: "45deg" }] }} />
                </View>
                <Text style={{ fontSize: 12 * fontScale(), color: ink }}>{searching() ? "收起" : "搜索"}</Text>
              </View>
              <View testID="settings-open" role="button" onPress={() => page.set("settings")}
                style={{ ...action, backgroundColor: "#FFF2CF" }} hoverStyle={{ backgroundColor: "#FFE6A0" }}>
                <Text style={{ color: ink, fontSize: 12 * fontScale() }}>设置</Text>
              </View>
            </View>
            <View style={{ height: 4, borderRadius: 2, backgroundColor: "#F3EAD5" }}>
              <View style={{ height: 4, borderRadius: 2, backgroundColor: yolk, width: `${100 * done() / Math.max(1, todos().length)}%` }} />
            </View>
            <View style={{ ...row, gap: 5, padding: 5, paddingLeft: 12, borderWidth: 1, borderColor: "#EACB78", borderRadius: 13, backgroundColor: "#FFFFFF" }}
              focusWithinStyle={{ borderColor: "#E2A316" }}>
              {editing() === null ? (
                <Input testID="todo-input" ref={node => { input = node; }} style={{ ...field, fontSize: 14 * fontScale() }} placeholder="添加一条待办…" value={draft()}
                  onChange={e => draft.set(e.value)} submitBehavior="submit" onSubmit={add} />
              ) : (
                <Input testID="edit-input" style={{ ...field, fontSize: 14 * fontScale() }} placeholder="修改任务标题" autoFocus selectTextOnFocus value={editTitle()}
                  onChange={e => editTitle.set(e.value)} onSubmit={save} />
              )}
              {editing() !== null && (
                <View testID="edit-cancel" role="button" style={action} onPress={() => editing.set(null)}>
                  <Text style={{ fontSize: 13 * fontScale(), color: muted }}>取消</Text>
                </View>
              )}
              <View testID={editing() === null ? "todo-add" : "edit-save"} role="button"
                onPress={() => editing() === null ? add() : save()}
                style={{ ...action, backgroundColor: yolk, height: 34, paddingHorizontal: 13 }} hoverStyle={{ backgroundColor: "#FFBD23" }}>
                <Text style={{ color: ink, fontWeight: 700, fontSize: 13 * fontScale() }}>{editing() === null ? "＋ 添加" : "保存"}</Text>
              </View>
            </View>
            {searching() && (
              <View style={{ ...row, backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: line, borderRadius: 10, paddingHorizontal: 10 }}>
                <Input testID="search-input" autoFocus style={{ ...field, fontSize: 14 * fontScale() }} placeholder="搜索任务标题" value={query()} onChange={e => query.set(e.value)} />
                <View role="button" testID="search-clear" style={action} onPress={() => query.set("")}>
                  <Text style={{ fontSize: 12 * fontScale(), color: muted }}>清空</Text>
                </View>
              </View>
            )}
            <Groups groups={groups} selected={selected} dispatch={dispatchGroup}
              onSelect={uuid => { selected.set(uuid); return true; }} />
            <View style={{ ...row, gap: 3 }}>
              {tab("all", "全部")}{tab("active", "待办")}{tab("done", "已完成")}
              <View style={{ flex: 1 }} />
              <Text testID="result-count" style={{ fontSize: 12 * fontScale(), color: muted }}>{`${visible().length} 项`}</Text>
            </View>
            {visible().length === 0 ? (
              <View testID="todo-empty" style={{ flex: 1, ...center, gap: 10, paddingBottom: 32 }}>
                <Egg />
                <Text style={{ color: ink, fontWeight: 600, fontSize: 15 * fontScale() }}>{error() ? "暂时无法显示任务" : query().trim() ? "没有匹配的任务" : filter() === "done" ? "还没有完成的任务" : selected() !== "all" ? "该分组暂无任务" : todos().length ? "待办已清空" : "从第一条待办开始"}</Text>
                <Text style={{ color: muted, fontSize: 12 * fontScale() }}>{query().trim() ? "试试其他关键词或筛选条件" : "在上方输入任务，按回车添加"}</Text>
              </View>
            ) : (
              <List testID="todo-list" each={visible()} keyExtractor={t => String(t.id)} estimatedItemSize={54}
                style={{ flex: 1, minHeight: 0 }} contentStyle={{ gap: 6 }}>
                {item => (
                  <View testID={`todo-${item().id}`} style={{ ...row, minHeight: 48, paddingHorizontal: 6, paddingVertical: 5,
                    borderWidth: 1, borderColor: item().pinned ? "#F2D587" : line, borderRadius: 12, backgroundColor: item().pinned ? "#FFF6D9" : "#FFFFFF" }}>
                    <View testID={`toggle-${item().id}`} role="checkbox" accessibilityLabel={item().title} accessibilityState={{ checked: item().completed }}
                      style={{ ...action, width: 32 }} hoverStyle={{ backgroundColor: "#FFF0C2" }}
                      onPress={() => dispatch({ op: "toggle", id: item().id, completed: !item().completed })}>
                      <View style={{ ...center, width: 18, height: 18, borderRadius: 6, borderWidth: 1.5,
                        borderColor: item().completed ? yolk : "#BEB29E", backgroundColor: item().completed ? yolk : "#FFFFFF" }}>
                        {item().completed && <Text style={{ fontSize: 12 * fontScale(), fontWeight: 800, color: ink }}>✓</Text>}
                      </View>
                    </View>
                    <View testID={`edit-${item().id}`} role="button" accessibilityLabel={`编辑 ${item().title}`}
                      style={{ flex: 1, minWidth: 0, paddingHorizontal: 5, paddingVertical: 7, cursor: "pointer", borderRadius: 6 }}
                      hoverStyle={{ backgroundColor: "#FFF4D6" }} onPress={() => { editTitle.set(item().title); editing.set(item().id); }}>
                      <Text style={{ fontSize: 14 * fontScale(), numberOfLines: 2, color: item().completed ? "#90887B" : ink,
                        textDecorationLine: item().completed ? "line-through" : "none" }}>{item().title}</Text>
                      {!!dueLabel(item()) && <Text testID={`due-label-${item().id}`} style={{ fontSize: 11 * fontScale(), color: muted, numberOfLines: 1 }}>{dueLabel(item())}</Text>}
                    </View>
                    <Groups groups={groups} selected={() => item().group_uuid} taskId={item().id}
                      dispatch={dispatchGroup} onSelect={uuid => dispatch({ op: "move", id: item().id, group_uuid: uuid })} />
                    <DuePicker todo={item} save={due_at => dispatch({ op: "due", id: item().id, due_at })} />
                    <View testID={`pin-${item().id}`} role="button" accessibilityLabel={item().pinned ? "取消置顶" : "置顶"}
                      accessibilityState={{ pressed: item().pinned }} style={{ ...action, width: 29, backgroundColor: item().pinned ? "#FFE395" : "transparent" }}
                      hoverStyle={{ backgroundColor: "#FFE8A0" }} onPress={() => dispatch({ op: "pin", id: item().id, pinned: !item().pinned })}>
                      <Image src={pin} style={{ width: 17, height: 17, tintColor: item().pinned ? "#805100" : muted }} />
                    </View>
                    <View testID={`delete-${item().id}`} role="button" accessibilityLabel="删除" style={{ ...action, width: 29 }}
                      hoverStyle={{ backgroundColor: "#FFE9E2" }} onPress={() => remove(item())}>
                      <Image src={trash} style={{ width: 17, height: 17, tintColor: "#B55946" }} />
                    </View>
                  </View>
                )}
              </List>
            )}
            {deleted() !== null && (
              <View style={{ ...row, backgroundColor: ink, paddingHorizontal: 12, paddingVertical: 5, borderRadius: 10 }}>
                <Text style={{ flex: 1, numberOfLines: 1, fontSize: 13 * fontScale(), color: "#FFFFFF" }}>{`已删除「${deleted()?.title}」`}</Text>
                <View role="button" testID="undo-delete" style={action} onPress={undo}>
                  <Text style={{ color: yolk, fontWeight: 700, fontSize: 13 * fontScale() }}>撤销</Text>
                </View>
                <View role="button" testID="undo-dismiss" accessibilityLabel="关闭" style={action} onPress={() => deleted.set(null)}>
                  <Text style={{ color: "#FFFFFF", fontSize: 16 * fontScale() }}>×</Text>
                </View>
              </View>
            )}
          </View>
          {error() !== "" && (
            <View style={{ ...row, backgroundColor: "#FFEAE2", borderRadius: 10, paddingHorizontal: 10, paddingVertical: 4 }}>
              <Text testID="todo-error" style={{ flex: 1, numberOfLines: 2, fontSize: 12 * fontScale(), color: "#993D27" }}>{error()}</Text>
              <View testID="todo-reload" role="button" style={action} onPress={reload}>
                <Text style={{ color: ink, fontSize: 12 * fontScale() }}>重新加载</Text>
              </View>
            </View>
          )}
        </View>
      )}
    </View>
  );
}
