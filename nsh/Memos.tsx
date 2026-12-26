import { color } from "./theme";
import { cleanup, computed, effect, Image, List, Text, untracked, View, type JSX } from "nsh";
import type { Memo, TodoGroup } from "./types";
import pin from "./pin.svg";
import trash from "./trash.svg";
import { Groups, type GroupCommand } from "./Groups";
import { MemoEditor } from "./MemoEditor";
import { memoPreview } from "./MemoContent";
import { fontScale } from "./Settings";
import { taskIcon } from "./TaskMenu";

const row = { flexDirection: "row", alignItems: "center" } as const;

export interface MemosProps {
  memos: () => Memo[];
  groups: () => TodoGroup[];
  dispatchGroup: (command: GroupCommand) => boolean;
  expanded: () => number | null;
  setExpanded: (id: number | null) => void;
  narrow: () => boolean;
  save: (id: number, title: string, content: string) => boolean;
  move: (memo: Memo, groupUuid: string | null) => boolean;
  pin: (memo: Memo) => boolean;
  remove: (memo: Memo) => boolean;
  empty: () => JSX.Element;
  registerFlushBeforeClose?: (id: number, flush: () => boolean) => () => void;
  editingMemo?: () => Memo | undefined;
  popout?: (id: number) => void;
}

function MemoRow(props: MemosProps & { item: () => Memo }) {
  // Derive expanded state reactively so recycled list cells never keep a stale row ID,
  // while same-row autosave updates keep the boolean unchanged and avoid remounting MemoEditor.
  const isExpanded = computed(() => props.expanded() === props.item().id);
  function titleOf(memo: Memo) {
    return memo.title.trim() || "未命名笔记";
  }

  return (
    <View testID={`memo-${props.item().id}`}
      style={{ paddingHorizontal: isExpanded() ? 10 : 7, paddingVertical: isExpanded() ? 10 : 6,
        minHeight: isExpanded() ? undefined : 50, gap: 5, borderWidth: 1,
        borderColor: isExpanded() ? color("eg-selected-border") : props.item().pinned ? color("eg-pinned-border") : color("border"),
        borderRadius: isExpanded() ? 14 : 12,
        backgroundColor: props.item().pinned ? (isExpanded() ? color("eg-pinned-expanded") : color("eg-pinned")) : color("card") }}>
      {isExpanded() ? (
        <MemoEditor memo={props.item} groups={props.groups} dispatchGroup={props.dispatchGroup} narrow={props.narrow}
          save={props.save} move={props.move} pin={props.pin} remove={props.remove}
          collapse={() => props.setExpanded(null)}
          popout={props.popout ? () => props.popout!(props.item().id) : undefined}
          registerFlushBeforeClose={props.registerFlushBeforeClose} />
      ) : (
        <View style={{ ...row, gap: 4 }}>
          <View style={{ width: 3, alignSelf: "stretch", marginVertical: 3, borderRadius: 2, backgroundColor: props.item().pinned ? color("eg-focus") : color("eg-pin-line") }} />
          <View testID={`memo-open-${props.item().id}`} role="button" accessibilityLabel={`打开笔记 ${titleOf(props.item())}`}
            onPress={() => props.setExpanded(props.item().id)}
            style={{ flex: 1, minWidth: 0, paddingHorizontal: 5, paddingVertical: 4, borderRadius: 7, cursor: "pointer" }}
            hoverStyle={{ backgroundColor: color("eg-subtle-hover") }}>
            <Text style={{ fontSize: 14 * fontScale(), fontWeight: 700, color: color("foreground"), numberOfLines: 1 }}>{titleOf(props.item())}</Text>
            <Text testID={`memo-preview-${props.item().id}`}
              style={{ fontSize: 12 * fontScale(), lineHeight: Math.round(17 * fontScale()), color: color("muted-foreground"), numberOfLines: 2 }}>
              {memoPreview(props.item().content) || "暂无内容，点击编辑"}
            </Text>
          </View>
          <Groups compact={() => props.narrow() || fontScale() > 1.15} groups={props.groups}
            selected={() => props.item().group_uuid} taskId={props.item().id} dispatch={props.dispatchGroup}
            onSelect={uuid => props.move(props.item(), uuid)} />
          <View testID={`memo-pin-${props.item().id}`} role="button" accessibilityLabel={props.item().pinned ? "取消置顶" : "置顶笔记"}
            accessibilityState={{ pressed: props.item().pinned }}
            style={{ ...taskIcon, backgroundColor: props.item().pinned ? color("eg-pin") : "transparent" }}
            hoverStyle={{ backgroundColor: color("eg-pin-hover") }} onPress={() => props.pin(props.item())}>
            <Image src={pin} style={{ width: 17, height: 17, tintColor: props.item().pinned ? color("eg-accent-ink") : color("muted-foreground") }} />
          </View>
          <View testID={`memo-delete-${props.item().id}`} role="button" accessibilityLabel="删除笔记"
            style={taskIcon} hoverStyle={{ backgroundColor: color("eg-danger-hover") }} onPress={() => props.remove(props.item())}>
            <Image src={trash} style={{ width: 17, height: 17, tintColor: color("eg-danger-icon") }} />
          </View>
        </View>
      )}
    </View>
  );
}

export function Memos(props: MemosProps) {
  // Keep the active row available until its close guard succeeds, including
  // external deletion/filter changes. Every other row follows the live list.
  let editingSnapshot: Memo | undefined;
  const rows = computed(() => {
    const items = props.memos();
    const id = props.expanded();
    const editing = id === null ? undefined : props.editingMemo?.();
    if (editing || editingSnapshot?.id !== id) editingSnapshot = editing;
    return id !== null && editingSnapshot?.id === id && !items.some(item => item.id === id)
      ? [editingSnapshot, ...items]
      : items;
  });
  // Keep the List mounted across saves so the editor retains its selection and undo stack.
  const empty = computed(() => rows().length === 0);
  let scrollTo: ((index: number) => void) | undefined;
  effect(() => {
    const id = props.expanded();
    if (id === null) return;
    const index = untracked(rows).findIndex(m => m.id === id);
    if (index < 0) return;
    const timer = setTimeout(() => scrollTo?.(index), 0);
    cleanup(() => clearTimeout(timer));
  });

  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      {empty() ? props.empty() : (
        <List ref={node => { scrollTo = index => node.scrollToIndex({ index, viewPosition: 0 }); }}
          testID="memo-list" each={rows()} keyExtractor={m => String(m.id)} estimatedItemSize={64}
          style={{ flex: 1, minHeight: 0 }} contentStyle={{ gap: 6 }}>
          {item => <MemoRow {...props} item={item} />}
        </List>
      )}
    </View>
  );
}
