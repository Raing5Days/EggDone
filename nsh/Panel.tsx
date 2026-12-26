import { color } from "./theme";
import { TaskNote } from "./TaskNote";
import { batch, cleanup, keymap, computed, effect, Image, LayoutAnimation, lifecycle, List, signal, Text, untracked, View, type InputRef, type ViewRef } from "nsh";
import { currentWindow } from "nsh/desktop";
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
import { dispatchMemo } from "./memoSession";
import { memoWorkspaceOpen, openMemoWorkspace } from "./MemoWorkspace";
import { Settings, fontScale, initialFilter, preferencesReady, rememberFilter } from "./Settings";
import { allTodos as todos, allGroups as groups, allMemos as memos, clock, locateRequest, runtimeError, refreshTasks } from "./runtime";
import { trayTodoId } from "./WindowSettings";
import { Batch } from "./Batch";
import { quickPreview } from "./QuickAdd";
import { DRAG_LEAVE_GRACE_MS, DRAG_RELEASE_GRACE_MS, DRAG_WATCHDOG_MS, dragReducer, type DragSession } from "./dragSession";

type Filter = "all" | "active" | "done" | "today" | "notes";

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

const row = { flexDirection: "row", alignItems: "center" } as const;
const center = { alignItems: "center", justifyContent: "center" } as const;
const action = { ...center, height: 30, borderRadius: 8, paddingHorizontal: 7, cursor: "pointer" } as const;
const field = () => ({ flex: 1, minWidth: 0, height: 34, color: color("foreground"), placeholderColor: color("eg-placeholder") });

function Egg() {
  return (
    <View style={{ ...center, width: 40, height: 36, backgroundColor: color("card"), borderWidth: 1,
      borderColor: color("eg-egg-border"), borderRadius: 18, borderTopLeftRadius: 25, borderBottomRightRadius: 24 }}>
      <View style={{ ...center, width: 24, height: 24, borderRadius: 12, backgroundColor: color("primary") }}>
        <Text style={{ fontSize: 16 * fontScale(), fontWeight: 800, color: color("primary-foreground") }}>✓</Text>
      </View>
    </View>
  );
}

// Keep one drag ghost in the list container instead of using NSH's anchored dragPreview overlay.
// Windows renders that overlay in a separate popup HWND; moving the HWND and presenting its
// swapchain are not atomic, which can flash an old frame while the pointer crosses rows.
// The container stays stable while the virtualized List recycles cells, so only the ghost's
// absolute position changes during a drag.
function DragGhost(props: { title: () => string; priority: () => number; top: () => number }) {
  return (
    <>
      <View testID="drag-preview-shadow" style={{ position: "absolute", left: 18, top: props.top() - 42, width: 168, height: 34,
        borderRadius: 10, backgroundColor: color("eg-drag-shadow"), zIndex: 20, pointerEvents: "none" }} />
      <View testID="drag-preview" style={{ position: "absolute", left: 18, top: props.top() - 44, width: 168, height: 34,
        backgroundColor: color("card"), borderWidth: 1, borderColor: color("eg-drag-border"), borderRadius: 10,
        paddingHorizontal: 10, justifyContent: "center", zIndex: 21, pointerEvents: "none" }}>
        <Text style={{ fontSize: 13 * fontScale(), color: color("foreground"), numberOfLines: 1 }}>{`${props.priority() ? "! " : ""}${props.title()}`}</Text>
      </View>
    </>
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
  let memoCloseGuard: { id: number; flush: () => boolean } | undefined;
  function registerMemoFlush(id: number, flush: () => boolean) {
    const guard = { id, flush };
    memoCloseGuard = guard;
    return () => { if (memoCloseGuard === guard) memoCloseGuard = undefined; };
  }
  function flushMemo() {
    return !memoCloseGuard || memoCloseGuard.flush();
  }
  function expandMemo(id: number | null) {
    if (id !== null && memoWorkspaceOpen()) {
      openMemoWorkspace(id);
      return true;
    }
    if (expandedMemo() === id) return true;
    if (!flushMemo()) return false;
    expandedMemo.set(id);
    return true;
  }
  function popoutMemo(id: number) {
    if (!flushMemo()) return;
    expandedMemo.set(null);
    openMemoWorkspace(id);
  }
  function openWorkspaceFromTab() {
    const active = expandedMemo();
    if (!flushMemo()) return;
    expandedMemo.set(null);
    openMemoWorkspace(active ?? undefined);
  }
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
  const panelWindow = currentWindow();
  const dragSource = signal<number | null>(null);
  const dragMarkerRow = signal<number | null>(null);
  const dragMarkerAfter = signal(false);
  const dragGhostTop = signal(0);
  const dragGhostTitle = signal("");
  const dragGhostPriority = signal(0);
  const dragActive = computed(() => dragSource() !== null);
  let dragScrollOffset = 0;
  const rowHeights = new Map<number, number>();
  const estimatedRowHeight = 54;
  let dragSession: DragSession | null = null;
  let dragSourceValue: number | null = null;
  let dragMarkerRowValue: number | null = null;
  let dragMarkerAfterValue = false;
  let dragGhostTopValue = 0;
  let dragGhostTitleValue = "";
  let dragGhostPriorityValue = 0;
  let dragLeaveTimer: ReturnType<typeof setTimeout> | undefined;
  let dragReleaseTimer: ReturnType<typeof setTimeout> | undefined;
  let dragFocusTimer: ReturnType<typeof setTimeout> | undefined;
  let dragWatchdogTimer: ReturnType<typeof setTimeout> | undefined;
  let dragOverRowId: number | null = null;
  let dragLeaveGeneration = 0;
  const checked = (t: Todo) => selection()?.includes(t.id) ?? t.completed;
  const label = (t: Todo) => { clock(); return dueLabel(t); };
  function toggle(t: Todo) {
    const ids = selection();
    if (ids) selection.set(ids.includes(t.id) ? ids.filter(id => id !== t.id) : [...ids, t.id]);
    else dispatch({ op: "toggle", id: t.id, completed: !t.completed });
  }

  // Native drag-over fires for every pointer frame. Keep one ghost mounted in the stable list
  // container for the whole session and only move its absolute top; changing target rows must not
  // destroy and recreate the ghost component on every crossing.
  function applyDrag(next: DragSession | null, ghostTop = next ? dragGhostTopValue : 0) {
    dragSession = next;
    const source = next?.id ?? null;
    const marker = next?.marker ?? null;
    const row = marker?.id ?? null;
    const after = marker?.after ?? false;
    const changed = dragSourceValue !== source || dragMarkerRowValue !== row || dragMarkerAfterValue !== after
      || dragGhostTopValue !== ghostTop;
    if (!changed) return;
    // The marker and ghost coordinate land in one commit, so crossing into another row cannot
    // briefly draw mixed feedback. The title and priority are snapshotted only when a drag starts.
    batch(() => {
      if (dragSourceValue !== source) {
        const sourceTodo = source === null ? undefined : visible().find(todo => todo.id === source);
        dragSourceValue = source;
        dragSource.set(source);
        dragGhostTitleValue = sourceTodo?.title ?? "";
        dragGhostPriorityValue = sourceTodo?.priority ?? 0;
        dragGhostTitle.set(dragGhostTitleValue);
        dragGhostPriority.set(dragGhostPriorityValue);
      }
      if (dragMarkerRowValue !== row) { dragMarkerRowValue = row; dragMarkerRow.set(row); }
      if (dragMarkerAfterValue !== after) { dragMarkerAfterValue = after; dragMarkerAfter.set(after); }
      if (dragGhostTopValue !== ghostTop) { dragGhostTopValue = ghostTop; dragGhostTop.set(ghostTop); }
    });
  }

  function clearDragTimers() {
    clearTimeout(dragLeaveTimer); dragLeaveTimer = undefined;
    clearTimeout(dragReleaseTimer); dragReleaseTimer = undefined;
    clearTimeout(dragFocusTimer); dragFocusTimer = undefined;
    clearTimeout(dragWatchdogTimer); dragWatchdogTimer = undefined;
    dragLeaveGeneration++;
  }

  // Every drag exit funnels through here: drop, leave grace, pointer release fallback, window
  // blur, Escape and the watchdog all end in the same terminal state. The order commit and the
  // visual teardown stay in one batch, and ordering writes happen only on a real move.
  function finishDrag(commit: boolean) {
    clearDragTimers();
    dragOverRowId = null;
    const active = dragSession;
    if (!active) {
      applyDrag(null, 0);
      return;
    }
    const result = dragReducer(active, commit ? { type: "commit", taskIds: todos().map(t => t.id) } : { type: "cancel" });
    const order = result.order;
    if (!order) {
      applyDrag(result.session);
      return;
    }
    try {
      LayoutAnimation.configureNext(LayoutAnimation.create(200, "easeOut"));
    } catch {
      // The reorder must still commit even if the optional animation cannot be configured.
    }
    batch(() => {
      applyDrag(null);
      try {
        dispatch({ op: "reorder", ids: order });
      } catch {
        error.set("无法读取数据，请重试");
      }
    });
  }

  // The native drag reports a leave whenever the view under the pointer is replaced or moves.
  // Keep the drag for a moment, but only the currently hovered row may arm the exit. This
  // ignores a stale leave from the previous row when the pointer has already crossed over.
  function dragLeave(rowId: number) {
    if (!dragSession || dragOverRowId !== rowId) return;
    clearTimeout(dragLeaveTimer);
    const generation = ++dragLeaveGeneration;
    dragLeaveTimer = setTimeout(() => {
      dragLeaveTimer = undefined;
      if (generation !== dragLeaveGeneration || dragOverRowId !== rowId || !dragSession) return;
      finishDrag(false);
    }, DRAG_LEAVE_GRACE_MS);
  }

  // A release means the drag already ended. Wait briefly for a native drop that may follow
  // the release; if none comes, cancel instead of leaving the source row faded and the marker behind.
  function dragPointerReleased() {
    if (!dragSession || dragReleaseTimer !== undefined) return;
    dragReleaseTimer = setTimeout(() => { dragReleaseTimer = undefined; finishDrag(false); }, DRAG_RELEASE_GRACE_MS);
  }

  // A drag only reorders inside the dragged task's pinned/completed group. The peers are fixed
  // when the drag starts so list re-renders mid-drag cannot change the pool being reordered.
  const canDropDrag = (value: unknown) => typeof value === "number" && visible().some(t => t.id === value);

  function dragOverRow(value: unknown, rowId: number, y: number, height: number) {
    if (typeof value !== "number" || !canDropDrag(value)) return;
    const previous = dragSession;
    const result = dragReducer(previous, { type: "over", value, rowId, y, height, visible: () => visible() });
    // Do not let an invalid native payload cancel the current leave/release fallback or move
    // the active-row guard. Only an accepted drag session represents a real over event.
    if (!result.session) return;
    clearTimeout(dragLeaveTimer);
    dragLeaveTimer = undefined;
    dragLeaveGeneration++;
    clearTimeout(dragReleaseTimer);
    dragReleaseTimer = undefined;
    dragOverRowId = rowId;
    // NSH recycles list cells, so onLayout.origin.y is cell-local (usually zero), not content-
    // global. Reconstruct the pointer's list-content y from row order and measured heights, then
    // subtract the current scroll offset for the fixed overlay outside the recycled cells.
    const current = visible();
    const targetIndex = current.findIndex(todo => todo.id === rowId);
    if (targetIndex >= 0) {
      const topOf = (index: number) => current.slice(0, index).reduce((top, todo) => top + (rowHeights.get(todo.id) ?? estimatedRowHeight), 0);
      applyDrag(result.session, Math.round(topOf(targetIndex) - dragScrollOffset + y));
    } else {
      applyDrag(result.session);
    }
    if (result.started) {
      clearTimeout(dragWatchdogTimer);
      dragWatchdogTimer = setTimeout(() => { dragWatchdogTimer = undefined; finishDrag(false); }, DRAG_WATCHDOG_MS);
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
    return true;
  }

  const memoDispatch = dispatchMemo;

  const reload = () => refreshTasks();
  // A window losing focus or the app leaving active cancels any live drag. Scheduling the
  // cancel outside the reactive run keeps the graph clean, and a quick refocus before the
  // grace clears the pending cancel. This is the path that catches a drop released outside
  // the window, where no drop or leave event arrives.
  effect(() => {
    if (dragSource() === null) return;
    const focused = panelWindow?.state()?.focused ?? false;
    if (focused && lifecycle() === "active") {
      clearTimeout(dragFocusTimer);
      dragFocusTimer = undefined;
      return;
    }
    if (dragFocusTimer === undefined) {
      dragFocusTimer = setTimeout(() => { dragFocusTimer = undefined; finishDrag(false); }, DRAG_RELEASE_GRACE_MS);
    }
  });
  effect(() => {
    const group = selected();
    if (group && group !== "all" && !byUuid().has(group)) selected.set("all");
  });

  function setFilter(mode: Filter) {
    const previous = filter();
    if (mode !== "notes" && !expandMemo(null)) return false;
    filterTouched = true;
    filter.set(mode);
    rememberFilter(mode);
    if (mode === "notes" && previous !== "notes") selection.set(null);
    return true;
  }

  function selectGroup(uuid: string | null) {
    if (!flushMemo()) return false;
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
  let settingsButton: ViewRef | undefined;
  function closeSettings() {
    page.set("tasks");
    settingsButton?.focus();
  }

  effect(() => {
    if (!props.addRequest?.() || untracked(protectDraft) || !untracked(() => expandMemo(null))) return;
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

  function setQuery(value: string) {
    if (!flushMemo()) return false;
    query.set(value);
    const id = expandedMemo();
    if (id !== null && !visibleMemos().some(memo => memo.id === id)) expandedMemo.set(null);
    return true;
  }

  const headerCount = computed(() =>
    `待办 ${todos().length - done()}   ·   已完成 ${done()}${memos().length > 0 ? `   ·   笔记 ${memos().length}` : ""}`);

  function highlight(id: number | null) {
    cursor.set(id);
    const index = visible().findIndex(t => t.id === id);
    if (index >= 0) setTimeout(() => scroll?.(index), 0);
  }
  function reveal(id: number | null, mode: Filter) {
    if (!expandMemo(null)) return;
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
  cleanup(() => { clearTimeout(undoTimer); clearDragTimers(); });

  function addMemo() {
    if (!flushMemo()) return;
    const title = Array.from(memoDraft().trim()).slice(0, 200).join("");
    const result = memoDispatch({ op: "memo_add", title, content: "", group_uuid: groupFor(selected())?.uuid ?? null });
    if (!result) return;
    memoDraft.set("");
    query.set("");
    searching.set(false);
    literal.set(false);
    let newest: Memo | null = null;
    for (const item of result) if (!newest || item.id > newest.id) newest = item;
    if (memoWorkspaceOpen()) {
      expandedMemo.set(null);
      if (newest) openMemoWorkspace(newest.id);
    } else {
      expandedMemo.set(newest ? newest.id : null);
    }
  }

  function saveMemo(id: number, title: string, content: string) {
    return memoDispatch({ op: "memo_update", id, title, content }) !== null;
  }

  function editingMemo() {
    const id = expandedMemo();
    return id === null ? undefined : memos().find(memo => memo.id === id);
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
    if (memoDispatch({ op: "memo_delete", id: memo.id }) === null) return false;
    clearTimeout(undoTimer);
    deleted.set({ kind: "memo", memo, title: memo.title.trim() || "未命名笔记" });
    undoTimer = setTimeout(() => deleted.set(null), 5000);
    if (expandedMemo() === memo.id) expandedMemo.set(null);
    return true;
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
        style={{ ...action, paddingHorizontal: narrow() && fontScale() > 1 ? 4 : 7, backgroundColor: filter() === mode ? color("accent") : "transparent" }}
        hoverStyle={{ backgroundColor: color("eg-hover") }}>
        <Text style={{ fontSize: 13 * fontScale(), color: filter() === mode ? color("foreground") : color("muted-foreground"), fontWeight: filter() === mode ? 700 : 400 }}>{label}</Text>
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: color("background") }}
      onMouseUp={e => { if (e.button === "left") dragPointerReleased(); }}>
      <View testID="main-content" accessibilityElementsHidden={page() === "settings"}
        importantForAccessibility={page() === "settings" ? "no-hide-descendants" : "auto"}
        style={{ flex: 1, padding: 14, gap: 8, visibility: page() === "settings" ? "hidden" : "visible" }}>
          <View testID="todo-panel" onLayout={e => narrow.set(e.bounds.size.width < 350)} style={{ flex: 1, gap: 8 }}>
            <View desktop={{ windowDrag: true }} style={{ ...row, gap: 8 }}>
              <Egg />
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={{ color: color("foreground"), fontSize: 19 * fontScale(), fontWeight: 800 }}>EggDone</Text>
                <Text testID="todo-count" style={{ color: color("muted-foreground"), fontSize: 12 * fontScale() }}>{headerCount()}</Text>
              </View>
              <View testID="search-toggle" role="button" onPress={() => { if (setQuery("")) searching.set(!searching()); }}
                style={{ ...action, ...row, gap: 7, paddingHorizontal: 10, backgroundColor: color("secondary") }} hoverStyle={{ backgroundColor: color("eg-button-hover") }}>
                <View style={{ width: 11, height: 11, borderWidth: 1.5, borderRadius: 6, borderColor: color("foreground") }}>
                  <View style={{ position: "absolute", width: 6, height: 1.5, right: -5, bottom: -2, backgroundColor: color("foreground"), transform: [{ rotate: "45deg" }] }} />
                </View>
                <Text style={{ fontSize: 12 * fontScale(), color: color("foreground") }}>{searching() ? "收起" : "搜索"}</Text>
              </View>
              <View testID="settings-open" ref={node => { settingsButton = node; }} role="button" onPress={() => page.set("settings")}
                style={{ ...action, backgroundColor: color("secondary") }} hoverStyle={{ backgroundColor: color("eg-button-hover") }}>
                <Text style={{ color: color("foreground"), fontSize: 12 * fontScale() }}>设置</Text>
              </View>
            </View>
            <View testID="progress-bar" style={{ height: 4, borderRadius: 2, backgroundColor: color("eg-progress") }}>
              <View style={{ height: 4, borderRadius: 2, backgroundColor: color("primary"), width: `${100 * done() / Math.max(1, todos().length)}%` }} />
            </View>
            {filter() === "notes" ? (
              <View style={{ ...row, gap: 5, padding: 5, paddingLeft: 12, borderWidth: 1, borderColor: color("eg-field-border"), borderRadius: 13, backgroundColor: color("card") }}
                focusWithinStyle={{ borderColor: color("eg-focus") }}>
                <Input testID="memo-input" style={{ ...field(), fontSize: 14 * fontScale() }} placeholder="新建笔记标题…" value={memoDraft()}
                  submitBehavior="submit" onSubmit={addMemo} onChange={e => memoDraft.set(e.value)} />
                <View testID="memo-add" role="button" onPress={addMemo}
                  style={{ ...action, backgroundColor: color("primary"), height: 34, paddingHorizontal: 13 }} hoverStyle={{ backgroundColor: color("eg-primary-hover") }}>
                  <Text style={{ color: color("primary-foreground"), fontWeight: 700, fontSize: 13 * fontScale() }}>＋ 新建</Text>
                </View>
              </View>
            ) : (
            <View style={{ ...row, gap: 5, padding: 5, paddingLeft: 12, borderWidth: 1, borderColor: color("eg-field-border"), borderRadius: 13, backgroundColor: color("card") }}
              focusWithinStyle={{ borderColor: color("eg-focus") }}>
              {editing() === null ? (
                <Input testID="todo-input" ref={node => { input = node; }} style={{ ...field(), fontSize: 14 * fontScale() }} placeholder="添加一条待办…" value={draft()}
                  onChange={e => { draft.set(e.value); if (!e.value) literal.set(false); }} submitBehavior="submit" onSubmit={add} />
              ) : (
                <Input testID="edit-input" style={{ ...field(), fontSize: 14 * fontScale() }} placeholder="修改任务标题" autoFocus selectTextOnFocus value={editTitle()}
                  onChange={e => editTitle.set(e.value)} onSubmit={save} />
              )}
              {editing() !== null && (
                <View testID="edit-cancel" role="button" style={action} onPress={() => { editing.set(null); error.set(""); }}>
                  <Text style={{ fontSize: 13 * fontScale(), color: color("muted-foreground") }}>取消</Text>
                </View>
              )}
              <View testID={editing() === null ? "todo-add" : "edit-save"} role="button"
                onPress={() => editing() === null ? add() : save()}
                style={{ ...action, backgroundColor: color("primary"), height: 34, paddingHorizontal: 13 }} hoverStyle={{ backgroundColor: color("eg-primary-hover") }}>
                <Text style={{ color: color("primary-foreground"), fontWeight: 700, fontSize: 13 * fontScale() }}>{editing() === null ? "＋ 添加" : "保存"}</Text>
              </View>
            </View>
            )}
            {filter() !== "notes" && editing() === null && (literal() || preview()) && (
              <View style={{ ...row, paddingLeft: 8, backgroundColor: color("secondary"), borderRadius: 8 }}>
                <Text testID="quick-preview" style={{ flex: 1, fontSize: 12, color: !literal() && preview()?.error ? color("destructive") : color("foreground"), numberOfLines: 3 }}>{literal() ? "按原文添加" : preview()?.label}</Text>
                <View testID="quick-literal" style={action} onPress={() => literal.set(!literal())}><Text style={{ color: color("muted-foreground"), fontSize: 12 }}>{literal() ? "恢复解析" : "用原文"}</Text></View>
              </View>
            )}
            {filter() !== "notes" && editing() !== null && (
              <View style={{ borderRadius: 12, backgroundColor: color("card"), borderWidth: 1, borderColor: color("border"), paddingHorizontal: 10, paddingVertical: 6, gap: 4 }}
                focusWithinStyle={{ borderColor: color("eg-focus") }}>
                <Input testID="edit-note" accessibilityLabel="任务备注" multiline submitBehavior="newline"
                  style={{ height: 84, color: color("foreground"), placeholderColor: color("eg-placeholder"), fontSize: 14 * fontScale(), lineHeight: 20 * fontScale(), textAlignVertical: "top" }}
                  placeholder="添加备注，支持网址和 [文字](链接)" value={note()} onChange={e => note.set(e.value)} />
                <View style={{ ...row, gap: 4, borderTopWidth: 1, borderColor: color("border"), paddingTop: 4 }}>
                  <Text style={{ flex: 1, fontSize: 11, color: color("muted-foreground") }}>Enter 换行</Text>
                  <Text style={{ fontSize: 11, color: noteLength() > 1000 ? color("destructive") : color("muted-foreground") }}>{`${noteLength()}/1000`}</Text>
                  <View testID="edit-important" style={{ ...action, backgroundColor: important() ? color("primary") : color("secondary") }} onPress={() => important.set(!important())}><Text style={{ color: color("foreground"), fontSize: 12 * fontScale() }}>{important() ? "已标重要" : "重要"}</Text></View>
                  {!!original?.repeat_series_uuid && <View role="button" style={{ ...action, backgroundColor: color("secondary") }} onPress={() => future.set(!future())}><Text style={{ color: color("foreground"), fontSize: 12 * fontScale() }}>{future() ? "本次及以后" : "仅本次"}</Text></View>}
                </View>
              </View>
            )}
            {searching() && (
              <View style={{ ...row, backgroundColor: color("card"), borderWidth: 1, borderColor: color("border"), borderRadius: 10, paddingHorizontal: 10 }}>
                <Input testID="search-input" autoFocus style={{ ...field(), fontSize: 14 * fontScale() }}
                  placeholder={filter() === "notes" ? "搜索笔记标题或正文" : "搜索任务标题或备注"} value={query()} onChange={e => setQuery(e.value)} />
                <View role="button" testID="search-clear" style={action} onPress={() => setQuery("")}>
                  <Text style={{ fontSize: 12 * fontScale(), color: color("muted-foreground") }}>清空</Text>
                </View>
              </View>
            )}
            <Groups groups={groups} selected={selected} dispatch={dispatchGroup}
              onSelect={selectGroup} />
            <View style={{ ...row, gap: 3 }}>
              {selection() ? (
                <View style={{ ...row, gap: 6 }}>
                  <View testID="batch-cancel-selection" role="button" style={{ ...action, backgroundColor: color("accent") }} onPress={() => selection.set(null)}><Text style={{ color: color("foreground"), fontSize: 13 }}>取消</Text></View>
                  <Text style={{ color: color("foreground"), fontSize: 13 }}>批量选择</Text>
                </View>
              ) : <View style={row}>{tab("all", "全部")}{tab("active", "待办")}{tab("today", "今天")}{tab("done", "已完成")}{tab("notes", "笔记")}</View>}
              <View style={{ flex: 1 }} />
              <Text testID="result-count" style={{ fontSize: 12 * fontScale(), color: color("muted-foreground") }}>{selection() ? `已选 ${selection()?.length}` : filter() === "notes" ? `${visibleMemos().length} 篇` : `${visible().length} 项`}</Text>
              {filter() === "notes" ? (
                <View testID="memo-workspace-open" role="button" accessibilityLabel="打开独立笔记窗口" onPress={openWorkspaceFromTab}
                  style={{ ...action, height: 26, paddingHorizontal: 8, backgroundColor: color("secondary") }}
                  hoverStyle={{ backgroundColor: color("eg-button-hover") }}>
                  <Text style={{ fontSize: 12 * fontScale(), color: color("foreground") }}>独立窗口</Text>
                </View>
              ) : (
                <Batch visible={visible} groups={groups} selection={selection} setSelection={ids => { if (ids && protectDraft()) return; selection.set(ids); if (ids) editing.set(null); }} dispatch={dispatch} totalDone={done} />
              )}
            </View>
            {filter() === "notes" ? (
              <Memos memos={visibleMemos} groups={groups} dispatchGroup={dispatchGroup} expanded={expandedMemo}
                setExpanded={expandMemo} popout={popoutMemo} registerFlushBeforeClose={registerMemoFlush} editingMemo={editingMemo} narrow={narrow} save={saveMemo} move={moveMemo} pin={pinMemo} remove={removeMemo}
                empty={() => (
                  <View testID="memo-empty" style={{ flex: 1, ...center, gap: 10, paddingBottom: 32 }}>
                    <Egg />
                    <Text style={{ color: color("foreground"), fontWeight: 600, fontSize: 15 * fontScale() }}>{error() ? "暂时无法显示笔记" : query().trim() ? "没有匹配的笔记" : selected() !== "all" ? "该分组暂无笔记" : "从第一篇笔记开始"}</Text>
                    <Text style={{ color: color("muted-foreground"), fontSize: 12 * fontScale() }}>{query().trim() ? "试试其他关键词或筛选条件" : "在上方新建笔记，支持 Markdown、图片和网页"}</Text>
                  </View>
                )} />
            ) : (
              <View style={{ flex: 1, minHeight: 0, position: "relative", cursor: dragActive() ? "grabbing" : undefined }}>
                <List ref={node => { scroll = index => node.scrollToIndex({ index, viewPosition: 0.5 }); }} testID="todo-list" each={visible()} keyExtractor={t => String(t.id)} estimatedItemSize={54}
                  onScroll={e => { dragScrollOffset = e.offset.y; }}
                  style={{ flex: 1, minHeight: 0 }} contentStyle={{ gap: 0 }}>
                  {item => (
                    <View style={{ paddingVertical: 3, position: "relative" }} canDrop={canDropDrag} onDragLeave={() => dragLeave(item().id)} onDrop={dropDrag}
                      onLayout={e => rowHeights.set(item().id, e.bounds.size.height)}
                      onDragOver={e => dragOverRow(e.value, item().id, e.y, e.height)}>
                      <View testID={`todo-${item().id}`} style={{ minHeight: 48, paddingHorizontal: 6, paddingVertical: 5,
                        pointerEvents: dragActive() ? "none" : "auto",
                        borderWidth: 1, borderColor: dragSource() === item().id ? color("eg-drag-border") : cursor() === item().id ? color("eg-drag-border") : item().pinned ? color("eg-pinned-border") : color("border"),
                        borderRadius: 12, opacity: dragSource() === item().id ? 0.45 : 1,
                        backgroundColor: selection() ? checked(item()) ? color("eg-selected") : color("card") : item().pinned ? color("eg-pinned") : color("card") }}>
                        <View style={row}>
                          <View testID={`drag-${item().id}`} accessibilityLabel={`拖动排序 ${item().title}`} accessibilityDescription="按住拖动调整任务顺序"
                            dragValue={selection() ? undefined : item().id}
                            style={{ width: 22, height: 36, borderRadius: 8, ...center,
                              cursor: selection() ? "default" : dragSource() === item().id ? "grabbing" : "grab", opacity: selection() ? 0.35 : 1 }}
                            hoverStyle={{ backgroundColor: dragActive() ? "transparent" : color("eg-subtle") }} pressedStyle={{ backgroundColor: dragActive() ? "transparent" : color("accent") }}>
                            <Image src={grip} style={{ width: 16, height: 16, tintColor: color("eg-icon") }} />
                          </View>
                          <View testID={`toggle-${item().id}`} role="checkbox" accessibilityLabel={item().title} accessibilityState={{ checked: checked(item()) }}
                            style={{ ...action, width: 32 }} hoverStyle={{ backgroundColor: color("eg-subtle") }}
                            onPress={() => toggle(item())}>
                            <View style={{ ...center, width: 18, height: 18, borderRadius: 6, borderWidth: 1.5,
                              borderColor: checked(item()) ? color("primary") : color("input"), backgroundColor: checked(item()) ? color("primary") : color("card") }}>
                              {checked(item()) && <Text style={{ fontSize: 12 * fontScale(), fontWeight: 800, color: color("primary-foreground") }}>✓</Text>}
                            </View>
                          </View>
                          <View testID={`edit-${item().id}`} role="button" accessibilityLabel={`编辑 ${item().title}`}
                            style={{ flex: 1, minWidth: 0, paddingHorizontal: 5, paddingVertical: 7, cursor: "pointer", borderRadius: 6 }}
                            hoverStyle={{ backgroundColor: color("eg-subtle-hover") }} onPress={() => edit(item())}>
                            <Text style={{ fontSize: 14 * fontScale(), numberOfLines: 2, color: item().completed ? color("eg-completed") : color("foreground"),
                              textDecorationLine: item().completed ? "line-through" : "none" }}>{`${item().priority ? "! " : ""}${item().title}`}</Text>
                            {!!label(item()) && <Text testID={`due-label-${item().id}`} style={{ fontSize: 11 * fontScale(), color: isOverdue(item()) ? color("destructive") : color("muted-foreground"), numberOfLines: 2 }}>{label(item())}</Text>}
                          </View>
                          {selection() ? <Text style={{ color: color("muted-foreground"), fontSize: 12 }}>{item().completed ? "已完成" : "待办"}</Text> : (
                          <View style={row}>
                          <Groups compact={() => narrow() || fontScale() > 1.15} groups={groups} selected={() => item().group_uuid} taskId={item().id}
                            dispatch={dispatchGroup} onSelect={uuid => dispatch({ op: "move", id: item().id, group_uuid: uuid })} />
                          <DuePicker todo={item} save={(due_at, options) => dispatch({ op: "schedule", id: item().id, due_at, ...options })} />
                          <View testID={`pin-${item().id}`} role="button" accessibilityLabel={item().pinned ? "取消置顶" : "置顶"}
                            accessibilityState={{ pressed: item().pinned }} style={{ ...taskIcon, backgroundColor: item().pinned ? color("eg-pin") : "transparent" }}
                            hoverStyle={{ backgroundColor: color("eg-pin-hover") }} onPress={() => dispatch({ op: "pin", id: item().id, pinned: !item().pinned })}>
                            <Image src={pin} style={{ width: 17, height: 17, tintColor: item().pinned ? color("eg-accent-ink") : color("muted-foreground") }} />
                          </View>
                          <DeleteTask todo={item} remove={remove} />
                          </View>)}
                        </View>
                        {!!item().note && <TaskNote id={item().id} source={item().note ?? ""} selecting={!!selection()} edit={() => edit(item())} />}
                      </View>
                      {dragMarkerRow() === item().id && (
                        <>
                          <View testID="drag-target" style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0,
                            borderRadius: 12, borderWidth: 1, borderColor: color("eg-drag-target-border"), backgroundColor: color("eg-drag-target"), pointerEvents: "none" }} />
                          <View testID="drag-marker" style={{ position: "absolute", left: 10, right: 10, height: 4, borderRadius: 2, backgroundColor: color("eg-drag-marker"), pointerEvents: "none",
                            top: dragMarkerAfter() ? undefined : -1, bottom: dragMarkerAfter() ? -1 : undefined }} />
                        </>
                      )}
                    </View>
                  )}
                </List>
                {dragSource() !== null && (
                  <DragGhost title={dragGhostTitle} priority={dragGhostPriority} top={dragGhostTop} />
                )}
                {visible().length === 0 && (
                  <View testID="todo-empty" style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, ...center, gap: 10, paddingBottom: 32, backgroundColor: color("background") }}>
                    <Egg />
                    <Text style={{ color: color("foreground"), fontWeight: 600, fontSize: 15 * fontScale() }}>{error() ? "暂时无法显示任务" : query().trim() ? "没有匹配的任务" : filter() === "today" ? "今天和逾期的待办已清空" : filter() === "done" ? "还没有完成的任务" : selected() !== "all" ? "该分组暂无任务" : todos().length ? "待办已清空" : "从第一条待办开始"}</Text>
                    <Text style={{ color: color("muted-foreground"), fontSize: 12 * fontScale() }}>{query().trim() ? "试试其他关键词或筛选条件" : "在上方输入任务，按回车添加"}</Text>
                  </View>
                )}
              </View>
            )}
            {deleted() !== null && (
              <View style={{ ...row, backgroundColor: color("eg-toast"), paddingHorizontal: 12, paddingVertical: 5, borderRadius: 10 }}>
                <Text style={{ flex: 1, numberOfLines: 1, fontSize: 13 * fontScale(), color: color("eg-toast-ink") }}>{`已删除「${deleted()?.title}」`}</Text>
                <View role="button" testID="undo-delete" style={action} onPress={undo}>
                  <Text style={{ color: color("eg-toast-action"), fontWeight: 700, fontSize: 13 * fontScale() }}>撤销</Text>
                </View>
                <View role="button" testID="undo-dismiss" accessibilityLabel="关闭" style={action} onPress={() => deleted.set(null)}>
                  <Text style={{ color: color("eg-toast-ink"), fontSize: 16 * fontScale() }}>×</Text>
                </View>
              </View>
            )}
          </View>
          {error() !== "" && (
            <View style={{ ...row, backgroundColor: color("eg-danger-bg"), borderRadius: 10, paddingHorizontal: 10, paddingVertical: 4 }}>
              <Text testID="todo-error" style={{ flex: 1, numberOfLines: 2, fontSize: 12 * fontScale(), color: color("eg-danger-ink") }}>{error()}</Text>
              <View testID="todo-reload" role="button" style={action} onPress={reload}>
                <Text style={{ color: color("foreground"), fontSize: 12 * fontScale() }}>重新加载</Text>
              </View>
            </View>
          )}
        </View>
      {page() === "settings" && (
        <View style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: color("background") }}>
          <Settings onClose={closeSettings} />
        </View>
      )}
    </View>
  );
}
