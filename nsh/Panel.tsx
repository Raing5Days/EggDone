import { TaskNote } from "./TaskNote";
import { batch, cleanup, keymap, computed, effect, Image, LayoutAnimation, List, signal, Text, untracked, View, type InputRef } from "nsh";
import { DuePicker, dueLabel, isOverdue } from "./DuePicker";
import grip from "./grip.svg";
import pin from "./pin.svg";
import { DeleteTask, openMenus, taskIcon } from "./TaskMenu";
import { Input } from "nsh/base";
import { Todos } from "eggdone-native";
import type { Memo, Todo, TodoGroup } from "./types";
import { Groups, type GroupCommand } from "./Groups";
import { Memos } from "./Memos";
import { memoPreview } from "./MemoContent";
import { Settings, fontScale, initialFilter, preferencesReady, rememberFilter } from "./Settings";
import { allTodos as todos, allGroups as groups, allMemos as memos, clock, locateRequest, runtimeError, refreshTasks } from "./runtime";
import { trayTodoId } from "./WindowSettings";
import { Batch } from "./Batch";
import { quickPreview } from "./QuickAdd";
import { watchFocus, changed } from "./sync";

type Filter = "all" | "active" | "done" | "today" | "notes";
type DragState = { id: number; peers: number[]; target: number; marker: { id: number; after: boolean } | null };
type MemoCommand =
  | { op: "memos" }
  | { op: "memo_add"; title: string; content: string; group_uuid: string | null }
  | { op: "memo_update"; id: number; title: string; content: string }
  | { op: "memo_delete"; id: number }
  | { op: "memo_restore"; id: number }
  | { op: "memo_move"; id: number; group_uuid: string | null }
  | { op: "memo_pin"; id: number; pinned: boolean };

export type Command =
  | { op: "archive_completed" | "clear_completed" }
  | { op: "reorder"; ids: number[] }
  | { op: "details"; id: number; title: string; note: string | null; priority: number; scope: string; expected_updated_at: number }
  | { op: "schedule"; id: number; due_at: number | null; reminder_at: number | null; repeat_rule: string | null; scope: string }
  | { op: "list" }
  | { op: "add" | "quick"; title: string; group_uuid: string | null }
  | { op: "move"; id: number; group_uuid: string | null }
  | { op: "delete" | "restore"; scope?: string; id: number }
  | { op: "toggle"; id: number; completed: boolean }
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

// A compact pill floating above-right of the pointer, not a copy of the whole row: NSH keeps
// anchored overlays inside the panel (a panel-wide copy would be pinned to its edge instead of
// following the pointer), and a pill aligned with the grabbed row would cover the handle and
// title of the row underneath. Lift it above the pointer so the target row's handle and title
// stay visible. The props belong to the row itself, so changing the insertion marker mid-drag
// never re-lays out the preview.
function DragPreview(props: { title: () => string; priority: () => number }) {
  return (
    <View testID="drag-preview" style={{ width: 160, height: 32,
      translate: [18, -44] as [number, number], rotate: "-2deg",
      backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: "#DF9713", borderRadius: 9, boxShadow: "0 5px 14px #50360633",
      paddingHorizontal: 9, justifyContent: "center" }}>
      <Text style={{ fontSize: 13 * fontScale(), color: "#392F21", numberOfLines: 1 }}>{`${props.priority() ? "! " : ""}${props.title()}`}</Text>
    </View>
  );
}

export function Panel(props: { addRequest?: () => number; todayRequest?: () => number } = {}) {

  const draft = signal("");
  const editing = signal<number | null>(null);
  const editTitle = signal("");
  const filter = signal<Filter>("all");
  let filterTouched = false;
  void preferencesReady.then(() => {
    if (!filterTouched) filter.set(initialFilter());
  });
  const page = signal<"tasks" | "settings">("tasks");

  const selected = signal<string | null>("all");
  const byUuid = computed(() => new Map(groups().map(g => [g.uuid, g])));
  const groupFor = (uuid: string | null) => uuid ? byUuid().get(uuid) : undefined;
  const searching = signal(false);
  const query = signal("");
  const deleted = signal<{ kind: "todo"; todo: Todo; title: string } | { kind: "memo"; memo: Memo; title: string } | null>(null);
  const memoDraft = signal("");
  const expandedMemo = signal<number | null>(null);
  const error = runtimeError;
  const preview = quickPreview(draft, groups);
  const literal = signal(false);
  const selection = signal<number[] | null>(null);
  const cursor = signal<number | null>(null);
  const note = signal("");
  const noteLength = computed(() => {
    const raw = note(), trimmed = raw.trim();
    return Array.from(trimmed && /[\r\n]/.test(raw) ? raw : trimmed).length;
  });
  const important = signal(false);
  const future = signal(false);
  const narrow = signal(false);
  let original: Todo | undefined;
  let scroll: ((index: number) => void) | undefined;
  const drag = signal<DragState | null>(null);
  let dragLeaveTimer: ReturnType<typeof setTimeout> | undefined;
  const checked = (t: Todo) => selection()?.includes(t.id) ?? t.completed;
  const label = (t: Todo) => { clock(); return dueLabel(t); };
  function toggle(t: Todo) {
    const ids = selection();
    if (ids) selection.set(ids.includes(t.id) ? ids.filter(id => id !== t.id) : [...ids, t.id]);
    else dispatch({ op: "toggle", id: t.id, completed: !t.completed });
  }

  // A drag only reorders inside the dragged task's pinned/completed group. The peers are fixed
  // when the drag starts so list re-renders mid-drag cannot change the pool being reordered.
  const canDropDrag = (value: unknown) => typeof value === "number" && visible().some(t => t.id === value);

  function beginDrag(id: number): DragState | null {
    const todo = todos().find(t => t.id === id);
    if (!todo) return null;
    const list = visible();
    if (!list.some(t => t.id === id)) return null;
    const peers = list.filter(t => t.pinned === todo.pinned && t.completed === todo.completed).map(t => t.id);
    return { id, peers, target: peers.indexOf(id), marker: null };
  }

  // The one atomic exit for every drag (drop, leave or cancel). It derives the final order
  // from the session, then clears the drag visuals and commits that order in the same batch,
  // so the panel can never keep showing a drag that is neither active nor reflected in the
  // list. Without a commit, the same teardown simply restores the pre-drag state.
  function finishDrag(commit: boolean) {
    clearTimeout(dragLeaveTimer);
    dragLeaveTimer = undefined;
    const state = drag();
    let ids: number[] | null = null;
    if (commit && state) {
      const rest = state.peers.filter(id => id !== state.id);
      rest.splice(Math.max(0, Math.min(rest.length, state.target)), 0, state.id);
      if (!rest.every((id, index) => id === state.peers[index])) {
        const slots = new Set(state.peers);
        let next = 0;
        ids = todos().map(t => slots.has(t.id) ? rest[next++] : t.id);
      }
    }
    if (!ids) {
      drag.set(null);
      return;
    }
    const order = ids;
    LayoutAnimation.configureNext(LayoutAnimation.create(180, "easeInEaseOut"));
    batch(() => {
      drag.set(null);
      dispatch({ op: "reorder", ids: order });
    });
  }

  // The native drag reports a leave whenever the view under the pointer is replaced or moves.
  // Keep the drag for a moment; any following drag-over cancels the pending exit.
  function dragLeave() {
    clearTimeout(dragLeaveTimer);
    dragLeaveTimer = setTimeout(() => finishDrag(false), 80);
  }

  function dragOverRow(value: unknown, rowId: number, y: number, height: number) {
    clearTimeout(dragLeaveTimer);
    dragLeaveTimer = undefined;
    if (typeof value !== "number") return;
    let state = drag();
    if (!state || state.id !== value) {
      const started = beginDrag(value);
      if (!started) return;
      state = started;
      drag.set(state);
    }
    const peers = state.peers;
    if (rowId === state.id) {
      const home = peers.indexOf(state.id);
      if (state.marker || state.target !== home) drag.set({ ...state, target: home, marker: null });
      return;
    }
    const rest = peers.filter(id => id !== state.id);
    if (peers.includes(rowId)) {
      const index = rest.indexOf(rowId);
      // A row's handle sits just above its geometric middle. Put the before/after boundary a
      // little lower so hovering the handle always means "before this row", whichever side the
      // pointer enters from, and add a narrow dead band so a resting pointer does not flip the
      // line between the two edges of one row.
      const mid = height / 2 + 6;
      const after = state.marker?.id === rowId
        ? state.marker.after ? y >= mid - 3 : y >= mid + 3
        : y >= mid;
      const target = after ? index + 1 : index;
      if (target !== state.target || state.marker?.id !== rowId || state.marker?.after !== after) {
        drag.set({ ...state, target, marker: { id: rowId, after } });
      }
      return;
    }
    const list = visible();
    const row = list.findIndex(t => t.id === rowId);
    const first = list.findIndex(t => t.id === peers[0]);
    const last = list.findIndex(t => t.id === peers[peers.length - 1]);
    if (row < 0 || first < 0 || last < 0) return;
    if (row < first) {
      if (state.target !== 0 || state.marker?.id !== peers[0] || state.marker?.after !== false) {
        drag.set({ ...state, target: 0, marker: { id: peers[0], after: false } });
      }
    } else if (row > last) {
      const lastId = peers[peers.length - 1];
      if (state.target !== rest.length || state.marker?.id !== lastId || state.marker?.after !== true) {
        drag.set({ ...state, target: rest.length, marker: { id: lastId, after: true } });
      }
    }
  }

  function dropDrag() {
    finishDrag(true);
  }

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
    if (command.op === "delete_group") {
      dispatch({ op: "list" });
      memoDispatch({ op: "memos" });
    }
    if (command.op !== "groups") changed();
    return true;
  }

  function memoDispatch(command: MemoCommand): Memo[] | null {
    try {
      const parsed: unknown = JSON.parse(Todos.dispatch(JSON.stringify(command)));
      if (Array.isArray(parsed)) {
        error.set("");
        memos.set(parsed as Memo[]);
        if (command.op !== "memos") changed();
        return parsed as Memo[];
      }
      const message = parsed && typeof parsed === "object" && "error" in parsed ? String((parsed as { error?: unknown }).error ?? "") : "";
      error.set(message || "操作失败，请重试");
    } catch {
      error.set("无法读取数据，请重试");
    }
    return null;
  }

  const reload = () => refreshTasks();
  watchFocus();
  effect(() => {
    const group = selected();
    if (group && group !== "all" && !byUuid().has(group)) selected.set("all");
  });

  function setFilter(mode: Filter) {
    const previous = filter();
    filterTouched = true;
    filter.set(mode);
    rememberFilter(mode);
    if (mode === "notes" && previous !== "notes") selection.set(null);
    if (mode !== "notes") expandedMemo.set(null);
  }

  function selectGroup(uuid: string | null) {
    selected.set(uuid);
    if (filter() === "notes" && expandedMemo() != null) {
      const editingMemo = memos().find(m => m.id === expandedMemo());
      if (editingMemo && uuid !== "all" && (groupFor(editingMemo.group_uuid)?.uuid ?? null) !== uuid) {
        expandedMemo.set(null);
      }
    }
    return true;
  }

  const done = computed(() => todos().filter(t => t.completed).length);
  let input: InputRef | undefined;

  effect(() => {
    if (!props.addRequest?.() || untracked(protectDraft)) return;
    page.set("tasks");
    editing.set(null);
    selection.set(null);
    expandedMemo.set(null);
    searching.set(false);
    query.set("");
    setFilter("all");
    const timer = setTimeout(() => input?.focus(), 0);
    return () => clearTimeout(timer);
  });
  const visible = computed(() => {
    const now = new Date(clock());
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const today = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,"0")}-${String(now.getDate()).padStart(2,"0")}`;
    const keyword = query().trim().toLowerCase();
    const mode = filter();
    const uuid = selected();
    if (mode === "notes") return [];
    return todos().filter(t => (uuid === "all" || (groupFor(t.group_uuid)?.uuid ?? null) === uuid) &&
      (mode === "today" ? !t.completed && (t.due_at != null ? t.due_at < tomorrow.getTime() : !!t.due_date && t.due_date <= today)
        : mode === "all" || t.completed === (mode === "done")) &&
      `${t.title} ${t.note ?? ""}`.toLowerCase().includes(keyword))
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || Number(a.completed) - Number(b.completed));
  });

  const visibleMemos = computed(() => {
    const keyword = query().trim().toLowerCase();
    const uuid = selected();
    return memos().filter(m => {
      const group = groupFor(m.group_uuid);
      if (!(uuid === "all" || (group?.uuid ?? null) === uuid)) return false;
      if (!keyword) return true;
      return `${m.title} ${memoPreview(m.content)}`.toLowerCase().includes(keyword);
    }).sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.created_at - a.created_at || b.id - a.id);
  });

  const headerCount = computed(() =>
    `待办 ${todos().length - done()}   ·   已完成 ${done()}${memos().length > 0 ? `   ·   笔记 ${memos().length}` : ""}`);

  function highlight(id: number | null) {
    cursor.set(id);
    const index = visible().findIndex(t => t.id === id);
    if (index >= 0) setTimeout(() => scroll?.(index), 0);
  }
  function reveal(id: number | null, mode: Filter) {
    page.set("tasks");
    query.set("");
    searching.set(false);
    selected.set("all");
    selection.set(null);
    expandedMemo.set(null);
    setFilter(mode);
    highlight(id);
  }
  effect(() => {
    if (props.todayRequest?.()) untracked(() => reveal(trayTodoId(), "today"));
  });
  effect(() => {
    const request = locateRequest();
    if (request) untracked(() => reveal(request.id, "all"));
  });
  effect(() => {
    const ids = selection();
    if (!ids) return;
    const shown = new Set(visible().map(t => t.id));
    if (ids.some(id => !shown.has(id))) selection.set(ids.filter(id => shown.has(id)));
  });
  const current = () => visible().find(t => t.id === cursor());
  function navigate(step: number) {
    const rows = visible();
    const i = rows.findIndex(t => t.id === cursor());
    if (rows.length) highlight(rows[Math.max(0, Math.min(rows.length - 1, i + step))].id);
  }
  effect(() => {
    if (page() !== "tasks" || openMenus() > 0) return;
    if (filter() !== "notes") {
      cleanup(keymap.bind({ up: () => navigate(-1), down: () => navigate(1),
        space: () => { const t = current(); if (t) toggle(t); },
        enter: () => { const t = current(); if (t) edit(t); },
      }, { when: "notEditing", overFocused: "pointer" }));
    }
    cleanup(keymap.bind("mod+f", () => searching.set(true)));
  });

  function add() {
    const title = draft().trim();
    const parsed = literal() ? null : preview();
    if (parsed?.error) return;
    if (title && dispatch({ op: parsed ? "quick" : "add", title, group_uuid: groupFor(selected())?.uuid ?? null })) {
      filterTouched = true;
      draft.set("");
      literal.set(false);
      if (parsed?.group && selected() !== "all") selected.set(parsed.group);
      if (filter() === "done" || filter() === "today") setFilter("all");
      query.set("");
      searching.set(false);
    }
  }

  function protectDraft() {
    if (editing() == null || !original) return false;
    if (editTitle() === original.title && note() === (original.note ?? "") && important() === !!original.priority) return false;
    error.set("请先保存或取消当前编辑");
    return true;
  }
  function edit(t: Todo) {
    if (selection()) return toggle(t);
    if (editing() === t.id || protectDraft()) return;
    original = t;
    editTitle.set(t.title);
    note.set(t.note ?? "");
    important.set(!!t.priority);
    future.set(false);
    editing.set(t.id);
  }
  function save() {
    const id = editing(), title = editTitle().trim(), scope = future() ? "future" : "single";
    if (id == null || !original || !title) return;
    if (dispatch({ op: "details", id, title, scope, note: note() || null, priority: Number(important()),
      expected_updated_at: original.updated_at })) editing.set(null);
  }

  let undoTimer: ReturnType<typeof setTimeout> | undefined;
  cleanup(() => { clearTimeout(undoTimer); clearTimeout(dragLeaveTimer); });

  function addMemo() {
    const title = Array.from(memoDraft().trim()).slice(0, 200).join("");
    const result = memoDispatch({ op: "memo_add", title, content: "", group_uuid: groupFor(selected())?.uuid ?? null });
    if (!result) return;
    memoDraft.set("");
    query.set("");
    searching.set(false);
    literal.set(false);
    let newest: Memo | null = null;
    for (const item of result) if (!newest || item.id > newest.id) newest = item;
    expandedMemo.set(newest ? newest.id : null);
  }

  function saveMemo(id: number, title: string, content: string) {
    return memoDispatch({ op: "memo_update", id, title, content }) !== null;
  }

  function moveMemo(memo: Memo, groupUuid: string | null) {
    const ok = memoDispatch({ op: "memo_move", id: memo.id, group_uuid: groupUuid }) !== null;
    if (ok && expandedMemo() === memo.id) {
      const current = selected();
      if (current !== "all" && (groupFor(groupUuid)?.uuid ?? null) !== current) expandedMemo.set(null);
    }
    return ok;
  }

  function pinMemo(memo: Memo) {
    return memoDispatch({ op: "memo_pin", id: memo.id, pinned: !memo.pinned }) !== null;
  }

  function removeMemo(memo: Memo) {
    if (memoDispatch({ op: "memo_delete", id: memo.id }) !== null) {
      clearTimeout(undoTimer);
      deleted.set({ kind: "memo", memo, title: memo.title.trim() || "未命名笔记" });
      undoTimer = setTimeout(() => deleted.set(null), 5000);
      if (expandedMemo() === memo.id) expandedMemo.set(null);
    }
  }

  function remove(todo: Todo, scope?: string) {
    if (dispatch({ op: "delete", id: todo.id, scope })) {
      clearTimeout(undoTimer);
      deleted.set(scope === "series" ? null : { kind: "todo", todo, title: todo.title });
      undoTimer = setTimeout(() => deleted.set(null), 5000);
      if (editing() === todo.id) editing.set(null);
    }
  }

  function undo() {
    const pending = deleted();
    if (!pending) return;
    if (pending.kind === "todo") {
      if (dispatch({ op: "restore", id: pending.todo.id })) deleted.set(null);
    } else if (memoDispatch({ op: "memo_restore", id: pending.memo.id }) !== null) {
      deleted.set(null);
    }
  }

  function tab(mode: Filter, label: string) {
    return (
      <View testID={`filter-${mode}`} role="button" onPress={() => setFilter(mode)}
        style={{ ...action, paddingHorizontal: narrow() && fontScale() > 1 ? 4 : 7, backgroundColor: filter() === mode ? "#FFE9A8" : "transparent" }}
        hoverStyle={{ backgroundColor: "#FFEDBD" }}>
        <Text style={{ fontSize: 13 * fontScale(), color: filter() === mode ? ink : muted, fontWeight: filter() === mode ? 700 : 400 }}>{label}</Text>
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: "#FFFBF2" }}>
      {page() === "settings" ? <Settings onClose={() => page.set("tasks")} /> : (
        <View style={{ flex: 1, padding: 14, gap: 8 }}>
          <View testID="todo-panel" onLayout={e => narrow.set(e.bounds.size.width < 350)} style={{ flex: 1, gap: 8 }}>
            <View desktop={{ windowDrag: true }} style={{ ...row, gap: 8 }}>
              <Egg />
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={{ color: ink, fontSize: 19 * fontScale(), fontWeight: 800 }}>EggDone</Text>
                <Text testID="todo-count" style={{ color: muted, fontSize: 12 * fontScale() }}>{headerCount()}</Text>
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
            <View testID="progress-bar" style={{ height: 4, borderRadius: 2, backgroundColor: "#F3EAD5" }}>
              <View style={{ height: 4, borderRadius: 2, backgroundColor: yolk, width: `${100 * done() / Math.max(1, todos().length)}%` }} />
            </View>
            {filter() === "notes" ? (
              <View style={{ ...row, gap: 5, padding: 5, paddingLeft: 12, borderWidth: 1, borderColor: "#EACB78", borderRadius: 13, backgroundColor: "#FFFFFF" }}
                focusWithinStyle={{ borderColor: "#E2A316" }}>
                <Input testID="memo-input" style={{ ...field, fontSize: 14 * fontScale() }} placeholder="新建笔记标题…" value={memoDraft()}
                  submitBehavior="submit" onSubmit={addMemo} onChange={e => memoDraft.set(e.value)} />
                <View testID="memo-add" role="button" onPress={addMemo}
                  style={{ ...action, backgroundColor: yolk, height: 34, paddingHorizontal: 13 }} hoverStyle={{ backgroundColor: "#FFBD23" }}>
                  <Text style={{ color: ink, fontWeight: 700, fontSize: 13 * fontScale() }}>＋ 新建</Text>
                </View>
              </View>
            ) : (
            <View style={{ ...row, gap: 5, padding: 5, paddingLeft: 12, borderWidth: 1, borderColor: "#EACB78", borderRadius: 13, backgroundColor: "#FFFFFF" }}
              focusWithinStyle={{ borderColor: "#E2A316" }}>
              {editing() === null ? (
                <Input testID="todo-input" ref={node => { input = node; }} style={{ ...field, fontSize: 14 * fontScale() }} placeholder="添加一条待办…" value={draft()}
                  onChange={e => { draft.set(e.value); if (!e.value) literal.set(false); }} submitBehavior="submit" onSubmit={add} />
              ) : (
                <Input testID="edit-input" style={{ ...field, fontSize: 14 * fontScale() }} placeholder="修改任务标题" autoFocus selectTextOnFocus value={editTitle()}
                  onChange={e => editTitle.set(e.value)} onSubmit={save} />
              )}
              {editing() !== null && (
                <View testID="edit-cancel" role="button" style={action} onPress={() => { editing.set(null); error.set(""); }}>
                  <Text style={{ fontSize: 13 * fontScale(), color: muted }}>取消</Text>
                </View>
              )}
              <View testID={editing() === null ? "todo-add" : "edit-save"} role="button"
                onPress={() => editing() === null ? add() : save()}
                style={{ ...action, backgroundColor: yolk, height: 34, paddingHorizontal: 13 }} hoverStyle={{ backgroundColor: "#FFBD23" }}>
                <Text style={{ color: ink, fontWeight: 700, fontSize: 13 * fontScale() }}>{editing() === null ? "＋ 添加" : "保存"}</Text>
              </View>
            </View>
            )}
            {filter() !== "notes" && editing() === null && (literal() || preview()) && (
              <View style={{ ...row, paddingLeft: 8, backgroundColor: "#FFF2CF", borderRadius: 8 }}>
                <Text testID="quick-preview" style={{ flex: 1, fontSize: 12, color: !literal() && preview()?.error ? "#AD392B" : ink, numberOfLines: 3 }}>{literal() ? "按原文添加" : preview()?.label}</Text>
                <View testID="quick-literal" style={action} onPress={() => literal.set(!literal())}><Text style={{ color: muted, fontSize: 12 }}>{literal() ? "恢复解析" : "用原文"}</Text></View>
              </View>
            )}
            {filter() !== "notes" && editing() !== null && (
              <View style={{ borderRadius: 12, backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: line, paddingHorizontal: 10, paddingVertical: 6, gap: 4 }}
                focusWithinStyle={{ borderColor: "#E2A316" }}>
                <Input testID="edit-note" accessibilityLabel="任务备注" multiline submitBehavior="newline"
                  style={{ height: 84, color: ink, placeholderColor: "#968B79", fontSize: 14 * fontScale(), lineHeight: 20 * fontScale(), textAlignVertical: "top" }}
                  placeholder="添加备注，支持网址和 [文字](链接)" value={note()} onChange={e => note.set(e.value)} />
                <View style={{ ...row, gap: 4, borderTopWidth: 1, borderColor: line, paddingTop: 4 }}>
                  <Text style={{ flex: 1, fontSize: 11, color: muted }}>Enter 换行</Text>
                  <Text style={{ fontSize: 11, color: noteLength() > 1000 ? "#AD392B" : muted }}>{`${noteLength()}/1000`}</Text>
                  <View testID="edit-important" style={{ ...action, backgroundColor: important() ? yolk : "#FFF2CF" }} onPress={() => important.set(!important())}><Text style={{ color: ink, fontSize: 12 * fontScale() }}>{important() ? "已标重要" : "重要"}</Text></View>
                  {!!original?.repeat_series_uuid && <View role="button" style={{ ...action, backgroundColor: "#FFF2CF" }} onPress={() => future.set(!future())}><Text style={{ color: ink, fontSize: 12 * fontScale() }}>{future() ? "本次及以后" : "仅本次"}</Text></View>}
                </View>
              </View>
            )}
            {searching() && (
              <View style={{ ...row, backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: line, borderRadius: 10, paddingHorizontal: 10 }}>
                <Input testID="search-input" autoFocus style={{ ...field, fontSize: 14 * fontScale() }}
                  placeholder={filter() === "notes" ? "搜索笔记标题或正文" : "搜索任务标题或备注"} value={query()} onChange={e => query.set(e.value)} />
                <View role="button" testID="search-clear" style={action} onPress={() => query.set("")}>
                  <Text style={{ fontSize: 12 * fontScale(), color: muted }}>清空</Text>
                </View>
              </View>
            )}
            <Groups groups={groups} selected={selected} dispatch={dispatchGroup}
              onSelect={selectGroup} />
            <View style={{ ...row, gap: 3 }}>
              {selection() ? (
                <View style={{ ...row, gap: 6 }}>
                  <View testID="batch-cancel-selection" role="button" style={{ ...action, backgroundColor: "#FFE9A8" }} onPress={() => selection.set(null)}><Text style={{ color: ink, fontSize: 13 }}>取消</Text></View>
                  <Text style={{ color: ink, fontSize: 13 }}>批量选择</Text>
                </View>
              ) : <View style={row}>{tab("all", "全部")}{tab("active", "待办")}{tab("today", "今天")}{tab("done", "已完成")}{tab("notes", "笔记")}</View>}
              <View style={{ flex: 1 }} />
              <Text testID="result-count" style={{ fontSize: 12 * fontScale(), color: muted }}>{selection() ? `已选 ${selection()?.length}` : filter() === "notes" ? `${visibleMemos().length} 篇` : `${visible().length} 项`}</Text>
              {filter() !== "notes" && <Batch visible={visible} groups={groups} selection={selection} setSelection={ids => { if (ids && protectDraft()) return; selection.set(ids); if (ids) editing.set(null); }} dispatch={dispatch} totalDone={done} />}
            </View>
            {filter() === "notes" ? (
              <Memos memos={visibleMemos} groups={groups} dispatchGroup={dispatchGroup} expanded={expandedMemo}
                setExpanded={id => expandedMemo.set(id)} narrow={narrow} save={saveMemo} move={moveMemo} pin={pinMemo} remove={removeMemo}
                empty={() => (
                  <View testID="memo-empty" style={{ flex: 1, ...center, gap: 10, paddingBottom: 32 }}>
                    <Egg />
                    <Text style={{ color: ink, fontWeight: 600, fontSize: 15 * fontScale() }}>{error() ? "暂时无法显示笔记" : query().trim() ? "没有匹配的笔记" : selected() !== "all" ? "该分组暂无笔记" : "从第一篇笔记开始"}</Text>
                    <Text style={{ color: muted, fontSize: 12 * fontScale() }}>{query().trim() ? "试试其他关键词或筛选条件" : "在上方新建笔记，支持 Markdown、图片和网页"}</Text>
                  </View>
                )} />
            ) : visible().length === 0 ? (
              <View testID="todo-empty" style={{ flex: 1, ...center, gap: 10, paddingBottom: 32 }}>
                <Egg />
                <Text style={{ color: ink, fontWeight: 600, fontSize: 15 * fontScale() }}>{error() ? "暂时无法显示任务" : query().trim() ? "没有匹配的任务" : filter() === "today" ? "今天和逾期的待办已清空" : filter() === "done" ? "还没有完成的任务" : selected() !== "all" ? "该分组暂无任务" : todos().length ? "待办已清空" : "从第一条待办开始"}</Text>
                <Text style={{ color: muted, fontSize: 12 * fontScale() }}>{query().trim() ? "试试其他关键词或筛选条件" : "在上方输入任务，按回车添加"}</Text>
              </View>
            ) : (
              <List ref={node => { scroll = index => node.scrollToIndex({ index, viewPosition: 0.5 }); }} testID="todo-list" each={visible()} keyExtractor={t => String(t.id)} estimatedItemSize={54}
                style={{ flex: 1, minHeight: 0 }} contentStyle={{ gap: 0 }}>
                {item => (
                  <View style={{ paddingVertical: 3, position: "relative" }} canDrop={canDropDrag} onDragLeave={dragLeave} onDrop={dropDrag}
                    onDragOver={e => dragOverRow(e.value, item().id, e.y, e.height)}>
                    <View testID={`todo-${item().id}`} style={{ minHeight: 48, paddingHorizontal: 6, paddingVertical: 5,
                      pointerEvents: drag() ? "none" : "auto",
                      borderWidth: 1, borderColor: drag()?.id === item().id ? "#DF9713" : cursor() === item().id ? "#DF9713" : item().pinned ? "#F2D587" : line,
                      borderRadius: 12, opacity: drag()?.id === item().id ? 0.45 : 1,
                      backgroundColor: selection() ? checked(item()) ? "#FFF0BF" : "#FFFFFF" : item().pinned ? "#FFF6D9" : "#FFFFFF" }}>
                      <View style={row}>
                        <View testID={`drag-${item().id}`} accessibilityLabel={`拖动排序 ${item().title}`}
                          dragValue={selection() ? undefined : item().id}
                          dragPreview={selection() ? undefined : <DragPreview title={() => item().title} priority={() => item().priority} />}
                          style={{ width: 18, height: 32, borderRadius: 7, ...center, cursor: selection() ? "default" : "grab", opacity: selection() ? 0.35 : 1 }}
                          hoverStyle={{ backgroundColor: drag() ? "transparent" : "#FFF0C2" }} pressedStyle={{ backgroundColor: drag() ? "transparent" : "#FFE9A8" }}>
                          <Image src={grip} style={{ width: 16, height: 16, tintColor: "#A79880" }} />
                        </View>
                        <View testID={`toggle-${item().id}`} role="checkbox" accessibilityLabel={item().title} accessibilityState={{ checked: checked(item()) }}
                          style={{ ...action, width: 32 }} hoverStyle={{ backgroundColor: "#FFF0C2" }}
                          onPress={() => toggle(item())}>
                          <View style={{ ...center, width: 18, height: 18, borderRadius: 6, borderWidth: 1.5,
                            borderColor: checked(item()) ? yolk : "#BEB29E", backgroundColor: checked(item()) ? yolk : "#FFFFFF" }}>
                            {checked(item()) && <Text style={{ fontSize: 12 * fontScale(), fontWeight: 800, color: ink }}>✓</Text>}
                          </View>
                        </View>
                        <View testID={`edit-${item().id}`} role="button" accessibilityLabel={`编辑 ${item().title}`}
                          style={{ flex: 1, minWidth: 0, paddingHorizontal: 5, paddingVertical: 7, cursor: "pointer", borderRadius: 6 }}
                          hoverStyle={{ backgroundColor: "#FFF4D6" }} onPress={() => edit(item())}>
                          <Text style={{ fontSize: 14 * fontScale(), numberOfLines: 2, color: item().completed ? "#90887B" : ink,
                            textDecorationLine: item().completed ? "line-through" : "none" }}>{`${item().priority ? "! " : ""}${item().title}`}</Text>
                          {!!label(item()) && <Text testID={`due-label-${item().id}`} style={{ fontSize: 11 * fontScale(), color: isOverdue(item()) ? "#AD392B" : muted, numberOfLines: 2 }}>{label(item())}</Text>}
                        </View>
                        {selection() ? <Text style={{ color: muted, fontSize: 12 }}>{item().completed ? "已完成" : "待办"}</Text> : (
                        <View style={row}>
                        <Groups compact={() => narrow() || fontScale() > 1.15} groups={groups} selected={() => item().group_uuid} taskId={item().id}
                          dispatch={dispatchGroup} onSelect={uuid => dispatch({ op: "move", id: item().id, group_uuid: uuid })} />
                        <DuePicker todo={item} save={(due_at, options) => dispatch({ op: "schedule", id: item().id, due_at, ...options })} />
                        <View testID={`pin-${item().id}`} role="button" accessibilityLabel={item().pinned ? "取消置顶" : "置顶"}
                          accessibilityState={{ pressed: item().pinned }} style={{ ...taskIcon, backgroundColor: item().pinned ? "#FFE395" : "transparent" }}
                          hoverStyle={{ backgroundColor: "#FFE8A0" }} onPress={() => dispatch({ op: "pin", id: item().id, pinned: !item().pinned })}>
                          <Image src={pin} style={{ width: 17, height: 17, tintColor: item().pinned ? "#805100" : muted }} />
                        </View>
                        <DeleteTask todo={item} remove={remove} />
                        </View>)}
                      </View>
                      {!!item().note && <TaskNote id={item().id} source={item().note ?? ""} selecting={!!selection()} edit={() => edit(item())} />}
                    </View>
                    {drag()?.marker?.id === item().id && (
                      <View testID="drag-marker" style={{ position: "absolute", left: 12, right: 12, height: 3, borderRadius: 2, backgroundColor: "#E2A316", pointerEvents: "none",
                        top: drag()?.marker?.after ? undefined : 0, bottom: drag()?.marker?.after ? 0 : undefined }} />
                    )}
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
