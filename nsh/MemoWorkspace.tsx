import { color } from "./theme";
import { cleanup, computed, effect, Image, List, platform, signal, Storage, Text, untracked, View, type Bounds } from "nsh";
import { currentWindow, displays, Window } from "nsh/desktop";
import { Input, RichEditor } from "nsh/base";
import { Todos } from "eggdone-native";
import type { Memo, Todo, TodoGroup } from "./types";
import pin from "./pin.svg";
import trash from "./trash.svg";
import { Groups, type GroupCommand } from "./Groups";
import { memoPreview } from "./MemoContent";
import { fontScale } from "./Settings";
import { taskIcon } from "./TaskMenu";
import { allGroups, allMemos, allTodos, runtimeError } from "./runtime";
import { createMemoSession, dispatchMemo, memoEditorStyles } from "./memoSession";

export const notesMinimumSize = { width: 640, height: 480 };
const defaultNotesSize = { width: 880, height: 640 };
const boundsStorageKey = "notesWindowBounds";

export const memoWorkspaceOpen = signal(false);
export const memoWorkspaceId = signal<number | null>(null);

const storedNotesBounds = signal<Bounds | null>(null);

let workspaceCloseGuard: { id: number; flush: () => boolean } | undefined;

function registerWorkspaceFlush(id: number, flush: () => boolean) {
  const guard = { id, flush };
  workspaceCloseGuard = guard;
  return () => { if (workspaceCloseGuard === guard) workspaceCloseGuard = undefined; };
}

export function flushWorkspaceMemo() {
  return !workspaceCloseGuard || workspaceCloseGuard.flush();
}

function sortedMemos(items: Memo[]) {
  return [...items].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.created_at - a.created_at || b.id - a.id);
}

function overlap(a: Bounds, b: Bounds) {
  const width = Math.min(a.origin.x + a.size.width, b.origin.x + b.size.width) - Math.max(a.origin.x, b.origin.x);
  const height = Math.min(a.origin.y + a.size.height, b.origin.y + b.size.height) - Math.max(a.origin.y, b.origin.y);
  return Math.max(0, width) * Math.max(0, height);
}

export async function loadNotesWindowBounds() {
  try {
    const raw = await Storage.getItem(boundsStorageKey);
    if (!raw) return;
    const bounds: Bounds = JSON.parse(raw);
    const { origin: { x, y }, size: { width, height } } = bounds;
    if ([x, y, width, height].every(Number.isFinite) && width > 0 && height > 0) {
      storedNotesBounds.set(bounds);
    }
  } catch {
    // Ignore invalid saved bounds and fall back to the centered default layout.
  }
}

export function notesWindowBounds() {
  const saved = storedNotesBounds();
  const screens = displays();
  let screen = screens.find(s => s.primary) ?? screens[0];
  if (!screen) return { origin: "center" as const, size: saved?.size ?? defaultNotesSize };
  if (saved) {
    for (const candidate of screens) {
      if (overlap(saved, candidate.bounds) > overlap(saved, screen.bounds)) screen = candidate;
    }
  }
  const { origin, size } = screen.visibleBounds;
  const desired = saved?.size ?? defaultNotesSize;
  const width = Math.min(size.width, Math.max(notesMinimumSize.width, desired.width));
  const height = Math.min(size.height, Math.max(notesMinimumSize.height, desired.height));
  if (!saved) return { origin: "center" as const, size: { width, height } };
  const right = origin.x + size.width - width;
  const bottom = origin.y + size.height - height;
  return {
    origin: {
      x: Math.max(origin.x, Math.min(right, saved.origin.x)),
      y: Math.max(origin.y, Math.min(bottom, saved.origin.y)),
    },
    size: { width, height },
  };
}

export function saveNotesWindowBounds(bounds: Bounds) {
  const state = Window.get("notes-workspace")?.state();
  if (!state || state.minimized || state.mode !== "normal" || bounds.size.width <= 0 || bounds.size.height <= 0) return;
  const previous = storedNotesBounds();
  if (previous && Math.abs(previous.origin.x - bounds.origin.x) < 1 &&
      Math.abs(previous.origin.y - bounds.origin.y) < 1 &&
      Math.abs(previous.size.width - bounds.size.width) < 1 &&
      Math.abs(previous.size.height - bounds.size.height) < 1) return;
  storedNotesBounds.set(bounds);
  void Storage.setItem(boundsStorageKey, JSON.stringify(bounds)).catch(() => {});
}

export function openMemoWorkspace(id?: number | null): boolean {
  const current = untracked(memoWorkspaceId);
  const wasOpen = untracked(memoWorkspaceOpen);
  if (wasOpen && id !== undefined && id !== current && !flushWorkspaceMemo()) {
    Window.get("notes-workspace")?.focus();
    return false;
  }
  const list = sortedMemos(untracked(allMemos));
  let target: number | null;
  if (id !== undefined) {
    target = id;
  } else if (current !== null && list.some(m => m.id === current)) {
    target = current;
  } else {
    target = list[0]?.id ?? null;
  }
  memoWorkspaceId.set(target);
  memoWorkspaceOpen.set(true);
  Window.get("notes-workspace")?.focus();
  return true;
}

export function closeMemoWorkspace(): boolean {
  if (!flushWorkspaceMemo()) return false;
  memoWorkspaceOpen.set(false);
  return true;
}

const row = { flexDirection: "row", alignItems: "center" } as const;
const center = { alignItems: "center", justifyContent: "center" } as const;

function WorkspaceEditor(props: {
  memoId: number;
  sidebarOpen: () => boolean;
  toggleSidebar: () => void;
  titleBarHeight: () => number;
  titleBarLeft: () => number;
  titleBarRight: () => number;
  groups: () => TodoGroup[];
  dispatchGroup: (command: GroupCommand) => boolean;
  save: (id: number, title: string, content: string) => boolean;
  move: (memo: Memo, groupUuid: string | null) => boolean;
  pin: (memo: Memo) => boolean;
  remove: (memo: Memo) => boolean;
}) {
  const initial = untracked(() => allMemos().find(m => m.id === props.memoId));
  if (!initial) return null;

  const editor = createMemoSession({
    initial,
    save: props.save,
    registerFlushBeforeClose: registerWorkspaceFlush,
    focusOnMount: true,
  });
  const { id, session, title, groupUuid, pinnedState, status, notice, flush, schedule, focusEditor, pasteFiles } = editor;

  function onRemove() {
    if (!flush()) return;
    if (props.remove(editor.currentMemo())) editor.markRemoved();
  }

  function onMove(uuid: string | null) {
    if (!flush()) return false;
    const ok = props.move(editor.currentMemo(), uuid);
    if (ok) {
      groupUuid.set(uuid);
      focusEditor();
    }
    return ok;
  }

  function onPin() {
    if (!flush()) return false;
    const ok = props.pin(editor.currentMemo());
    if (ok) {
      pinnedState.update(value => !value);
      focusEditor();
    }
    return ok;
  }

  const pinned = () => pinnedState();

  return (
    <View style={{ flex: 1, minWidth: 0, minHeight: 0, backgroundColor: color("background") }}>
      <View desktop={{ windowDrag: true }} style={{ ...row, height: Math.max(46, props.titleBarHeight()), paddingLeft: 14 + (props.sidebarOpen() ? 0 : props.titleBarLeft()), paddingRight: 14 + props.titleBarRight(), gap: 8, borderBottomWidth: 1, borderColor: color("border"), backgroundColor: color("card") }}>
        <View testID="ws-sidebar-toggle" role="button" accessibilityLabel={props.sidebarOpen() ? "收起笔记列表" : "展开笔记列表"}
          style={{ ...center, height: 28, paddingHorizontal: 10, borderRadius: 8, cursor: "pointer", backgroundColor: color("secondary") }}
          hoverStyle={{ backgroundColor: color("eg-button-hover") }} onPress={props.toggleSidebar}>
          <Text style={{ fontSize: 12 * fontScale(), color: color("foreground"), fontWeight: 600 }}>
            {props.sidebarOpen() ? "收起列表" : "展开列表"}
          </Text>
        </View>
        <Groups compact={() => false} groups={props.groups} selected={() => groupUuid()} taskId={id}
          dispatch={props.dispatchGroup} onSelect={uuid => onMove(uuid)} />
        <View style={{ flex: 1 }} />
        <Text testID={`ws-memo-status-${id}`} style={{ fontSize: 12 * fontScale(), color: status() === "error" ? color("destructive") : color("muted-foreground") }}>
          {editor.statusLabel()}
        </Text>
        <View testID={`ws-memo-pin-${id}`} role="button" accessibilityLabel={pinned() ? "取消置顶" : "置顶笔记"}
          accessibilityState={{ pressed: pinned() }}
          style={{ ...taskIcon, backgroundColor: pinned() ? color("eg-pin") : "transparent" }}
          hoverStyle={{ backgroundColor: color("eg-pin-hover") }} onPress={onPin}>
          <Image src={pin} style={{ width: 17, height: 17, tintColor: pinned() ? color("eg-accent-ink") : color("muted-foreground") }} />
        </View>
        <View testID={`ws-memo-delete-${id}`} role="button" accessibilityLabel="删除笔记"
          style={taskIcon} hoverStyle={{ backgroundColor: color("eg-danger-hover") }} onPress={onRemove}>
          <Image src={trash} style={{ width: 17, height: 17, tintColor: color("eg-danger-icon") }} />
        </View>
      </View>
      <View style={{ flex: 1, minHeight: 0, alignItems: "center", paddingHorizontal: 24, paddingTop: 18, paddingBottom: 16 }}>
        <View style={{ flex: 1, width: "100%", maxWidth: 760, minHeight: 0, gap: 10 }}>
          <Input testID={`ws-memo-title-${id}`} value={title()} placeholder="给笔记起个标题…"
            style={{ height: 40, color: color("foreground"), fontSize: 22 * fontScale(), fontWeight: 800, placeholderColor: color("eg-placeholder") }}
            onChange={e => editor.setTitle(e.value)} />
          {notice() !== "" && (
            <Text testID={`ws-memo-notice-${id}`} role="alert" style={{ fontSize: 12 * fontScale(), color: color("destructive") }}>{notice()}</Text>
          )}
          <View style={{ flex: 1, minHeight: 0, borderWidth: 1, borderColor: color("eg-editor-border"), borderRadius: 12, backgroundColor: color("eg-editor"), overflow: "hidden" }}>
            <RichEditor editor={session} testID={`ws-memo-editor-${id}`} autoFocus
              placeholder="开始写作…支持 Markdown 快捷键、粘贴图片或网址"
              pasteMaxSize={4 * 1024 * 1024}
              accessibilityLabel="独立窗口笔记内容"
              styles={memoEditorStyles({
                paddingHorizontal: 18,
                paddingVertical: 14,
                bodyFontSize: 15 * fontScale(),
                lineHeight: Math.round(24 * fontScale()),
                headingFontSize: 20 * fontScale(),
                headingLineHeight: Math.round(28 * fontScale()),
              })}
              onChange={schedule}
              onPasteFiles={({ paste }) => pasteFiles(paste)} />
          </View>
        </View>
      </View>
    </View>
  );
}

function MemoWorkspaceBody() {
  const win = currentWindow();
  const barHeight = () => win?.titleBar().height ?? 46;
  const barLeft = () => win?.titleBar().left ?? 0;
  const barRight = () => win?.titleBar().right ?? 0;
  const sidebarOpen = signal(true);
  const selectedGroup = signal<string | null>("all");
  const searchQuery = signal("");
  const deleted = signal<{ memo: Memo; title: string } | null>(null);
  let undoTimer: ReturnType<typeof setTimeout> | undefined;
  cleanup(() => clearTimeout(undoTimer));

  const byUuid = computed(() => new Map(allGroups().map(g => [g.uuid, g])));
  const groupFor = (uuid: string | null) => uuid ? byUuid().get(uuid) : undefined;

  effect(() => {
    const group = selectedGroup();
    if (group && group !== "all" && !byUuid().has(group)) selectedGroup.set("all");
  });

  const filteredMemos = computed(() => {
    const keyword = searchQuery().trim().toLowerCase();
    const uuid = selectedGroup();
    return sortedMemos(allMemos().filter(m => {
      const group = groupFor(m.group_uuid);
      if (!(uuid === "all" || (group?.uuid ?? null) === uuid)) return false;
      if (!keyword) return true;
      return `${m.title} ${memoPreview(m.content)}`.toLowerCase().includes(keyword);
    }));
  });

  // If the active memo disappears (e.g. deleted from the main panel), fall back cleanly.
  effect(() => {
    const id = memoWorkspaceId();
    const list = allMemos();
    if (id !== null && !list.some(m => m.id === id)) {
      const next = untracked(filteredMemos)[0] ?? sortedMemos(list)[0];
      memoWorkspaceId.set(next ? next.id : null);
    }
  });

  function dispatchGroup(command: GroupCommand) {
    try {
      const result: TodoGroup[] | { error: string } = JSON.parse(Todos.dispatch(JSON.stringify(command)));
      if (!Array.isArray(result)) {
        runtimeError.set(result.error || "操作失败，请重试");
        return false;
      }
      runtimeError.set("");
      allGroups.set(result);
      const uuid = selectedGroup();
      if (uuid && uuid !== "all" && !result.some(g => g.uuid === uuid)) selectedGroup.set("all");
      if (command.op === "delete_group") {
        const tasks: unknown = JSON.parse(Todos.dispatch('{"op":"list"}'));
        if (Array.isArray(tasks)) {
          allTodos.set((tasks as Todo[]).filter(t => t.deleted_at == null && t.archived_at == null));
        }
        dispatchMemo({ op: "memos" });
      }
      return true;
    } catch {
      runtimeError.set("无法读取数据，请重试");
      return false;
    }
  }

  function saveMemo(id: number, title: string, content: string) {
    return dispatchMemo({ op: "memo_update", id, title, content }) !== null;
  }

  function moveMemo(memo: Memo, groupUuid: string | null) {
    return dispatchMemo({ op: "memo_move", id: memo.id, group_uuid: groupUuid }) !== null;
  }

  function pinMemo(memo: Memo) {
    return dispatchMemo({ op: "memo_pin", id: memo.id, pinned: !memo.pinned }) !== null;
  }

  function selectMemo(id: number) {
    if (memoWorkspaceId() === id) return;
    if (!flushWorkspaceMemo()) return;
    memoWorkspaceId.set(id);
  }

  function addMemo() {
    if (!flushWorkspaceMemo()) return;
    const groupUuid = groupFor(selectedGroup())?.uuid ?? null;
    const result = dispatchMemo({ op: "memo_add", title: "", content: "", group_uuid: groupUuid });
    if (!result) return;
    searchQuery.set("");
    let newest: Memo | null = null;
    for (const item of result) if (!newest || item.id > newest.id) newest = item;
    if (newest) memoWorkspaceId.set(newest.id);
  }

  function removeMemo(memo: Memo) {
    if (dispatchMemo({ op: "memo_delete", id: memo.id }) === null) return false;
    clearTimeout(undoTimer);
    deleted.set({ memo, title: memo.title.trim() || "未命名笔记" });
    undoTimer = setTimeout(() => deleted.set(null), 5000);
    const remaining = filteredMemos().filter(m => m.id !== memo.id);
    memoWorkspaceId.set(remaining[0]?.id ?? sortedMemos(allMemos())[0]?.id ?? null);
    return true;
  }

  function undoDelete() {
    const pending = deleted();
    if (!pending) return;
    if (dispatchMemo({ op: "memo_restore", id: pending.memo.id }) !== null) {
      deleted.set(null);
      memoWorkspaceId.set(pending.memo.id);
    }
  }

  function titleOf(memo: Memo) {
    return memo.title.trim() || "未命名笔记";
  }

  function groupChip(uuid: string | null, label: string, testID: string) {
    const active = () => selectedGroup() === uuid;
    return (
      <View testID={testID} role="button"
        onPress={() => { if (flushWorkspaceMemo()) selectedGroup.set(uuid); }}
        style={{ height: 24, paddingHorizontal: 8, borderRadius: 12, ...center, cursor: "pointer",
          backgroundColor: active() ? color("accent") : color("secondary") }}
        hoverStyle={{ backgroundColor: color("eg-hover") }}>
        <Text style={{ fontSize: 11 * fontScale(), fontWeight: active() ? 700 : 400, color: active() ? color("foreground") : color("muted-foreground") }}>
          {label}
        </Text>
      </View>
    );
  }

  return (
    <View testID="memo-workspace" style={{ flex: 1, flexDirection: "row", backgroundColor: color("background") }}>
      {sidebarOpen() && (
        <View testID="ws-sidebar" style={{ width: 236, borderRightWidth: 1, borderColor: color("border"), backgroundColor: color("card"), padding: 10, paddingTop: 0, gap: 8 }}>
          <View desktop={{ windowDrag: true }} style={{ ...row, height: Math.max(46, barHeight()), paddingLeft: barLeft(), gap: 6 }}>
            <Text style={{ flex: 1, fontSize: 15 * fontScale(), fontWeight: 800, color: color("foreground") }}>
              {`笔记 (${filteredMemos().length})`}
            </Text>
            <View testID="ws-memo-add" role="button" accessibilityLabel="新建笔记" onPress={addMemo}
              style={{ ...center, height: 28, paddingHorizontal: 10, borderRadius: 8, cursor: "pointer", backgroundColor: color("primary") }}
              hoverStyle={{ backgroundColor: color("eg-primary-hover") }}>
              <Text style={{ fontSize: 12 * fontScale(), fontWeight: 700, color: color("primary-foreground") }}>＋ 新建</Text>
            </View>
          </View>
          <View style={{ ...row, height: 32, paddingHorizontal: 8, borderRadius: 9, borderWidth: 1, borderColor: color("border"), backgroundColor: color("eg-field") }}
            focusWithinStyle={{ borderColor: color("eg-focus") }}>
            <Input testID="ws-memo-search" value={searchQuery()} placeholder="搜索笔记…"
              style={{ flex: 1, minWidth: 0, height: 30, fontSize: 13 * fontScale(), color: color("foreground"), placeholderColor: color("eg-placeholder") }}
              onChange={e => searchQuery.set(e.value)} />
            {searchQuery() !== "" && (
              <View testID="ws-memo-search-clear" role="button" onPress={() => searchQuery.set("")}
                style={{ ...center, paddingHorizontal: 4, height: 24, cursor: "pointer" }}>
                <Text style={{ fontSize: 11 * fontScale(), color: color("muted-foreground") }}>清空</Text>
              </View>
            )}
          </View>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
            {groupChip("all", "全部", "ws-group-all")}
            {groupChip(null, "未分组", "ws-group-none")}
            {allGroups().map(g => groupChip(g.uuid, g.name, `ws-group-${g.uuid}`))}
          </View>
          <View style={{ flex: 1, minHeight: 0 }}>
            {filteredMemos().length === 0 ? (
              <View style={{ flex: 1, ...center, paddingHorizontal: 12, gap: 6 }}>
                <Text style={{ fontSize: 13 * fontScale(), color: color("muted-foreground") }}>
                  {searchQuery().trim() ? "没有匹配的笔记" : "暂无笔记"}
                </Text>
              </View>
            ) : (
              <List testID="ws-memo-list" each={filteredMemos()} keyExtractor={m => String(m.id)} estimatedItemSize={56}
                style={{ flex: 1, minHeight: 0 }} contentStyle={{ gap: 5 }}>
                {item => {
                  const active = computed(() => memoWorkspaceId() === item().id);
                  return (
                    <View testID={`ws-memo-item-${item().id}`} role="button" accessibilityLabel={`切换笔记 ${titleOf(item())}`}
                      accessibilityState={{ selected: active() }}
                      onPress={() => selectMemo(item().id)}
                      style={{ paddingHorizontal: 8, paddingVertical: 7, borderRadius: 10, borderWidth: 1, cursor: "pointer",
                        borderColor: active() ? color("eg-selected-border") : item().pinned ? color("eg-pinned-border") : "transparent",
                        backgroundColor: active() ? color("accent") : item().pinned ? color("eg-pinned") : "transparent",
                        gap: 2 }}
                      hoverStyle={{ backgroundColor: active() ? color("accent") : color("eg-subtle-hover") }}>
                      <View style={{ ...row, gap: 4 }}>
                        {item().pinned && (
                          <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: color("eg-focus") }} />
                        )}
                        <Text style={{ flex: 1, fontSize: 13 * fontScale(), fontWeight: 700, color: color("foreground"), numberOfLines: 1 }}>
                          {titleOf(item())}
                        </Text>
                      </View>
                      <Text style={{ fontSize: 11 * fontScale(), color: color("muted-foreground"), numberOfLines: 1 }}>
                        {memoPreview(item().content) || "暂无内容"}
                      </Text>
                    </View>
                  );
                }}
              </List>
            )}
          </View>
        </View>
      )}
      <View style={{ flex: 1, minWidth: 0, minHeight: 0, position: "relative" }}>
        {(() => {
          const id = memoWorkspaceId();
          if (id === null) {
            return (
              <View style={{ flex: 1, minHeight: 0, backgroundColor: color("background") }}>
                <View desktop={{ windowDrag: true }} style={{ ...row, height: Math.max(46, barHeight()), paddingLeft: 14 + (sidebarOpen() ? 0 : barLeft()), paddingRight: 14 + barRight(), borderBottomWidth: 1, borderColor: color("border"), backgroundColor: color("card") }}>
                  <View testID="ws-sidebar-toggle" role="button" accessibilityLabel={sidebarOpen() ? "收起笔记列表" : "展开笔记列表"}
                    style={{ ...center, height: 28, paddingHorizontal: 10, borderRadius: 8, cursor: "pointer", backgroundColor: color("secondary") }}
                    hoverStyle={{ backgroundColor: color("eg-button-hover") }} onPress={() => sidebarOpen.update(v => !v)}>
                    <Text style={{ fontSize: 12 * fontScale(), color: color("foreground"), fontWeight: 600 }}>
                      {sidebarOpen() ? "收起列表" : "展开列表"}
                    </Text>
                  </View>
                </View>
                <View testID="ws-memo-empty" style={{ flex: 1, ...center, gap: 12 }}>
                  <Text style={{ fontSize: 16 * fontScale(), fontWeight: 700, color: color("foreground") }}>从第一篇笔记开始</Text>
                  <Text style={{ fontSize: 13 * fontScale(), color: color("muted-foreground") }}>在独立窗口中专注编辑长文档，所有修改与主面板实时同步</Text>
                  <View testID="ws-memo-empty-add" role="button" onPress={addMemo}
                    style={{ ...center, height: 34, paddingHorizontal: 16, borderRadius: 10, cursor: "pointer", backgroundColor: color("primary") }}
                    hoverStyle={{ backgroundColor: color("eg-primary-hover") }}>
                    <Text style={{ fontSize: 13 * fontScale(), fontWeight: 700, color: color("primary-foreground") }}>＋ 新建笔记</Text>
                  </View>
                </View>
              </View>
            );
          }
          return (
            <WorkspaceEditor memoId={id}
              sidebarOpen={sidebarOpen}
              toggleSidebar={() => sidebarOpen.update(v => !v)}
              titleBarHeight={barHeight}
              titleBarLeft={barLeft}
              titleBarRight={barRight}
              groups={allGroups}
              dispatchGroup={dispatchGroup}
              save={saveMemo}
              move={moveMemo}
              pin={pinMemo}
              remove={removeMemo} />
          );
        })()}
        {deleted() !== null && (
          <View style={{ position: "absolute", left: 24, right: 24, bottom: 16, ...row, backgroundColor: color("eg-toast"), paddingHorizontal: 12, paddingVertical: 6, borderRadius: 10 }}>
            <Text style={{ flex: 1, numberOfLines: 1, fontSize: 13 * fontScale(), color: color("eg-toast-ink") }}>
              {`已删除「${deleted()?.title}」`}
            </Text>
            <View role="button" testID="ws-undo-delete" style={{ ...center, height: 28, paddingHorizontal: 8, cursor: "pointer" }} onPress={undoDelete}>
              <Text style={{ color: color("eg-toast-action"), fontWeight: 700, fontSize: 13 * fontScale() }}>撤销</Text>
            </View>
            <View role="button" testID="ws-undo-dismiss" accessibilityLabel="关闭" style={{ ...center, height: 28, paddingHorizontal: 6, cursor: "pointer" }} onPress={() => deleted.set(null)}>
              <Text style={{ color: color("eg-toast-ink"), fontSize: 16 * fontScale() }}>×</Text>
            </View>
          </View>
        )}
      </View>
    </View>
  );
}

export function NotesWorkspaceWindow(props: { ready: () => boolean }) {
  const initial = computed(notesWindowBounds);
  const title = computed(() => {
    const id = memoWorkspaceId();
    if (id === null) return "EggDone 笔记";
    const memo = allMemos().find(m => m.id === id);
    const name = memo?.title.trim();
    return name ? `${name} — EggDone 笔记` : "未命名笔记 — EggDone 笔记";
  });

  let iconApplied = false;
  let iconTimer: ReturnType<typeof setTimeout> | undefined;
  function applyNativeIcon(attempt = 0) {
    if (platform.os !== "windows" || !untracked(memoWorkspaceOpen)) return;
    try {
      const result = JSON.parse(Todos.desktop(JSON.stringify({ op: "setWindowIcon", title: untracked(title) }))) as { applied?: boolean };
      if (result.applied) {
        iconApplied = true;
        return;
      }
    } catch { /* ignore in isolated/test environments */ }
    const delays = [60, 180, 400];
    if (attempt < delays.length) {
      clearTimeout(iconTimer);
      iconTimer = setTimeout(() => { iconTimer = undefined; applyNativeIcon(attempt + 1); }, delays[attempt]);
    }
  }

  let syncingBounds = false;
  let wasOpen = false;
  cleanup(() => clearTimeout(iconTimer));
  effect(() => {
    const isOpen = props.ready() && memoWorkspaceOpen();
    if (!isOpen) {
      wasOpen = false;
      iconApplied = false;
      clearTimeout(iconTimer);
      iconTimer = undefined;
      return;
    }
    if (wasOpen) return;
    wasOpen = true;
    const win = Window.get("notes-workspace");
    if (win) {
      const { origin, size } = untracked(notesWindowBounds);
      const current = win.state()?.bounds;
      if (origin !== "center" && (!current ||
          Math.abs(current.origin.x - origin.x) >= 1 || Math.abs(current.origin.y - origin.y) >= 1 ||
          Math.abs(current.size.width - size.width) >= 1 || Math.abs(current.size.height - size.height) >= 1)) {
        syncingBounds = true;
        try {
          win.setBounds({ origin, size });
        } finally {
          syncingBounds = false;
        }
      }
    }
    applyNativeIcon(0);
  });

  return (
    <Window id="notes-workspace"
      open={props.ready() && memoWorkspaceOpen()}
      title={title()}
      kind="normal"
      frame="default"
      titleBar={{ style: "hidden", height: 46, controls: "system" }}
      defaultSize={initial().size}
      defaultPosition={initial().origin}
      minSize={notesMinimumSize}
      resizable
      movable
      minimizable
      maximizable
      closable
      level="normal"
      taskbar={true}
      closeOnPress={false}
      onClosePress={() => { closeMemoWorkspace(); }}
      onOpenChange={({ open }) => { if (!open) memoWorkspaceOpen.set(false); }}
      onFocusChange={({ focused }) => { if (focused && !iconApplied) applyNativeIcon(0); }}
      onBoundsChange={({ bounds }) => { if (!syncingBounds) saveNotesWindowBounds(bounds); }}>
      {() => <MemoWorkspaceBody />}
    </Window>
  );
}
