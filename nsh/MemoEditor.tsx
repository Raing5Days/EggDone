import { color } from "./theme";
import { Image, signal, Text, untracked, View } from "nsh";
import { Input, RichEditor } from "nsh/base";
import type { Memo, TodoGroup } from "./types";
import pin from "./pin.svg";
import trash from "./trash.svg";
import { Groups, type GroupCommand } from "./Groups";
import { fontScale } from "./Settings";
import { taskIcon } from "./TaskMenu";
import { createMemoSession, memoEditorStyles } from "./memoSession";

const row = { flexDirection: "row", alignItems: "center", gap: 4 } as const;

export interface MemoEditorProps {
  memo: () => Memo;
  groups: () => TodoGroup[];
  dispatchGroup: (command: GroupCommand) => boolean;
  narrow: () => boolean;
  save: (id: number, title: string, content: string) => boolean;
  move: (memo: Memo, groupUuid: string | null) => boolean;
  pin: (memo: Memo) => boolean;
  remove: (memo: Memo) => boolean;
  collapse: () => void;
  popout?: () => void;
  registerFlushBeforeClose?: (id: number, flush: () => boolean) => () => void;
}

export function MemoEditor(props: MemoEditorProps) {
  // Snapshot once without subscribing the editor's construction to row refreshes.
  const initial = untracked(props.memo);
  const editor = createMemoSession({
    initial,
    save: props.save,
    registerFlushBeforeClose: props.registerFlushBeforeClose,
    focusOnMount: true,
  });
  const { id, session, title, groupUuid, pinnedState, status, notice, flush, schedule, focusEditor, pasteFiles } = editor;

  const minEditorHeight = Math.max(124, Math.round(148 * fontScale()));
  const maxEditorHeight = Math.max(minEditorHeight + 70, Math.round(340 * fontScale()));
  const editorHeight = signal(minEditorHeight);

  function measureEditor(contentHeight: number) {
    const next = Math.min(maxEditorHeight, Math.max(minEditorHeight, Math.round(contentHeight + 20)));
    if (next !== editorHeight()) editorHeight.set(next);
  }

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

  function collapse() {
    if (!flush()) return;
    props.collapse();
  }

  function popout() {
    if (!flush()) return;
    props.popout?.();
  }

  const pinned = () => pinnedState();

  return (
    <View style={{ gap: 7 }}>
      <View style={{ ...row, gap: 6 }}>
        <Input testID={`memo-title-${id}`} value={title()} placeholder="给笔记起个标题…"
          style={{ flex: 1, minWidth: 0, height: 30, color: color("foreground"), fontSize: 16 * fontScale(), fontWeight: 700, placeholderColor: color("eg-placeholder") }}
          onChange={e => editor.setTitle(e.value)} />
        {props.popout && (
          <View testID={`memo-popout-${id}`} role="button" accessibilityLabel="在独立窗口打开笔记"
            style={{ height: 26, paddingHorizontal: 9, borderRadius: 13, alignItems: "center", justifyContent: "center", cursor: "pointer", backgroundColor: color("secondary") }}
            hoverStyle={{ backgroundColor: color("eg-button-hover") }} onPress={popout}>
            <Text style={{ fontSize: 11 * fontScale(), color: color("foreground"), fontWeight: 600 }}>超展开</Text>
          </View>
        )}
        <View testID={`memo-collapse-${id}`} role="button" accessibilityLabel="收起笔记"
          style={{ height: 26, minWidth: 44, paddingHorizontal: 10, borderRadius: 13, alignItems: "center", justifyContent: "center", cursor: "pointer", backgroundColor: color("eg-editor-toolbar") }}
          hoverStyle={{ backgroundColor: color("eg-editor-hover") }} onPress={collapse}>
          <Text style={{ fontSize: 11 * fontScale(), color: color("muted-foreground"), fontWeight: 600 }}>收起</Text>
        </View>
      </View>
      <View style={{ height: editorHeight(), borderWidth: 1, borderColor: color("eg-editor-border"), borderRadius: 11, backgroundColor: color("eg-editor"), overflow: "hidden" }}>
        <RichEditor editor={session} testID={`memo-editor-${id}`} autoFocus
          placeholder="写点笔记…支持 Markdown 快捷键，粘贴图片或网址"
          pasteMaxSize={4 * 1024 * 1024}
          accessibilityLabel="笔记内容"
          styles={memoEditorStyles()}
          onContentSizeChange={e => {
            measureEditor(e.contentSize.height);
          }}
          onChange={schedule}
          onPasteFiles={({ paste }) => pasteFiles(paste)} />
      </View>
      {notice() !== "" && (
        <Text testID={`memo-notice-${id}`} role="alert" style={{ fontSize: 11 * fontScale(), color: color("destructive") }}>{notice()}</Text>
      )}
      <View style={{ ...row, gap: 5, paddingTop: 1 }}>
        <Groups compact={() => props.narrow() || fontScale() > 1.15} groups={props.groups}
          selected={() => groupUuid()} taskId={id} dispatch={props.dispatchGroup}
          onSelect={uuid => onMove(uuid)} />
        <View style={{ flex: 1 }} />
        <Text testID={`memo-status-${id}`} style={{ fontSize: 11 * fontScale(), color: status() === "error" ? color("destructive") : color("muted-foreground") }}>{editor.statusLabel()}</Text>
        <View testID={`memo-pin-${id}`} role="button" accessibilityLabel={pinned() ? "取消置顶" : "置顶笔记"}
          accessibilityState={{ pressed: pinned() }} style={{ ...taskIcon, backgroundColor: pinned() ? color("eg-pin") : "transparent" }}
          hoverStyle={{ backgroundColor: color("eg-pin-hover") }} onPress={onPin}>
          <Image src={pin} style={{ width: 17, height: 17, tintColor: pinned() ? color("eg-accent-ink") : color("muted-foreground") }} />
        </View>
        <View testID={`memo-delete-${id}`} role="button" accessibilityLabel="删除笔记"
          style={taskIcon} hoverStyle={{ backgroundColor: color("eg-danger-hover") }} onPress={onRemove}>
          <Image src={trash} style={{ width: 17, height: 17, tintColor: color("eg-danger-icon") }} />
        </View>
      </View>
    </View>
  );
}
