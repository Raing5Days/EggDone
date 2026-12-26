import { color } from "./theme";
import { cleanup, Image, signal, Text, untracked, View } from "nsh";
import { Input, RichEditor, command, createRichEditor, link, markdown, starterKit, type RichNodeJSON } from "nsh/base";
import type { Memo, TodoGroup } from "./types";
import pin from "./pin.svg";
import trash from "./trash.svg";
import { Groups, type GroupCommand } from "./Groups";
import { fontScale } from "./Settings";
import { taskIcon } from "./TaskMenu";
import {
  dataUrl, fitImage, imageSize, parseMemoDocument, type ImageDimensions,
} from "./MemoContent";

const row = { flexDirection: "row", alignItems: "center", gap: 4 } as const;

type SaveStatus = "saved" | "saving" | "error";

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
  registerFlushBeforeClose?: (id: number, flush: () => boolean) => () => void;
}

export function MemoEditor(props: MemoEditorProps) {
  // Snapshot once without subscribing the editor's construction to row refreshes.
  const initial = untracked(props.memo);
  const id = initial.id;
  const parsed = parseMemoDocument(initial.content);
  const plugins = [starterKit(), markdown(), link()];
  const session = parsed.kind === "doc"
    ? createRichEditor({ doc: parsed.doc as unknown as RichNodeJSON, plugins })
    : parsed.text
      ? createRichEditor({ content: parsed.text, format: "markdown", plugins })
      : createRichEditor({ plugins });
  try {
    session.run(command("focus", { position: "end" }));
  } catch { /* an empty editor already has its caret at the end */ }

  const title = signal(initial.title);
  const groupUuid = signal<string | null>(initial.group_uuid);
  const pinnedState = signal(initial.pinned);
  const status = signal<SaveStatus>("saved");
  const notice = signal("");
  let removed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let savedContent = session.isEmpty ? "" : JSON.stringify(session.getJSON());
  let savedTitle = Array.from(initial.title.trim()).slice(0, 200).join("");

  function setSavedState(next: SaveStatus) {
    status.set(next);
  }

  function serializeContent() {
    return session.isEmpty ? "" : JSON.stringify(session.getJSON());
  }

  function flush(silent = false) {
    clearTimeout(timer);
    timer = undefined;
    if (removed) return false;
    const content = serializeContent();
    const value = Array.from(title().trim()).slice(0, 200).join("");
    // Compare with the last committed document, not just the onChange flag:
    // the final key or IME commit can land right before collapse/switch while
    // its JS change event is still in flight.
    if (content === savedContent && value === savedTitle) {
      if (!silent) setSavedState("saved");
      return true;
    }
    if (!silent) setSavedState("saving");
    let ok = false;
    try {
      ok = props.save(id, value, content);
    } catch {
      ok = false;
    }
    if (ok) {
      savedContent = content;
      savedTitle = value;
      if (!silent) {
        setSavedState("saved");
        notice.set("");
      }
    } else if (!silent) {
      setSavedState("error");
      notice.set("保存失败，请重试");
    }
    return ok;
  }

  let focusTimer: ReturnType<typeof setTimeout> | undefined;
  function cancelPendingFocus() {
    clearTimeout(focusTimer);
    focusTimer = undefined;
  }

  function schedule() {
    cancelPendingFocus();
    notice.set("");
    setSavedState("saving");
    clearTimeout(timer);
    timer = setTimeout(() => { timer = undefined; flush(); }, 600);
  }

  const unregisterFlush = props.registerFlushBeforeClose?.(id, () => flush());
  // Re-apply focus on the next tick after native mount so submitting memo-input
  // cannot leave focus stuck on the header input instead of the new RichEditor.
  focusTimer = setTimeout(() => {
    focusTimer = undefined;
    if (!removed) focusEditor();
  }, 0);
  cleanup(() => {
    unregisterFlush?.();
    cancelPendingFocus();
    clearTimeout(timer);
    if (!removed) flush(true);
    session.dispose();
  });

  const minEditorHeight = Math.max(124, Math.round(148 * fontScale()));
  const maxEditorHeight = Math.max(minEditorHeight + 70, Math.round(340 * fontScale()));
  const editorHeight = signal(minEditorHeight);
  const bodyFont = 14 * fontScale();
  const lineHeight = Math.round(21 * fontScale());

  function measureEditor(contentHeight: number) {
    const next = Math.min(maxEditorHeight, Math.max(minEditorHeight, Math.round(contentHeight + 20)));
    if (next !== editorHeight()) editorHeight.set(next);
  }

  function focusEditor() {
    try { session.focus(); } catch { /* view already gone */ }
  }

  function insertImageNode(bytes: Uint8Array, mime: string, name: string, size: ImageDimensions | null) {
    const dims = size ? fitImage(size.width, size.height) : fitImage(320, 240);
    const node = {
      type: "image",
      attrs: {
        src: dataUrl(mime, bytes),
        alt: name || "图片",
        title: name || "",
        width: dims.width,
        height: dims.height,
      },
    };
    const ok = session.insertContent([node] as unknown as RichNodeJSON[], "json");
    if (ok) {
      schedule();
      focusEditor();
    } else {
      notice.set("无法插入图片，请重试");
    }
    return ok;
  }

  function pasteFiles(paste: {
    files: { name: string; mime: string; data: Uint8Array }[];
    tooLarge: { name: string; mime: string; size: number }[];
  }) {
    notice.set("");
    let inserted = 0;
    for (const file of paste.files) {
      if (!file.mime || !file.mime.startsWith("image/")) continue;
      const size = imageSize(file.data, file.mime);
      if (insertImageNode(file.data, file.mime, file.name, size)) inserted++;
    }
    if (paste.tooLarge && paste.tooLarge.length > 0) {
      notice.set("图片过大（超过 4 MB），未插入");
    } else if (inserted === 0 && paste.files && paste.files.length > 0) {
      notice.set("只支持粘贴图片");
    }
  }

  function currentMemo(): Memo {
    return { ...initial, title: title().trim(), group_uuid: groupUuid(), pinned: pinnedState() };
  }

  function onRemove() {
    if (!flush()) return;
    removed = props.remove(currentMemo());
  }

  function onMove(uuid: string | null) {
    if (!flush()) return false;
    const ok = props.move(currentMemo(), uuid);
    if (ok) {
      groupUuid.set(uuid);
      focusEditor();
    }
    return ok;
  }

  function onPin() {
    if (!flush()) return false;
    const ok = props.pin(currentMemo());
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

  function statusLabel() {
    switch (status()) {
      case "saving": return "保存中…";
      case "error": return "保存失败";
      default: return "已保存";
    }
  }

  const pinned = () => pinnedState();

  return (
    <View style={{ gap: 7 }}>
      <View style={{ ...row, gap: 8 }}>
        <Input testID={`memo-title-${id}`} value={title()} placeholder="给笔记起个标题…"
          style={{ flex: 1, minWidth: 0, height: 30, color: color("foreground"), fontSize: 16 * fontScale(), fontWeight: 700, placeholderColor: color("eg-placeholder") }}
          onChange={e => { cancelPendingFocus(); title.set(Array.from(e.value).slice(0, 200).join("")); schedule(); }} />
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
          styles={{
            root: { flex: 1, minHeight: 0 },
            content: { paddingHorizontal: 11, paddingVertical: 9, color: color("foreground"), fontSize: bodyFont, lineHeight },
            caret: { backgroundColor: color("eg-focus") },
            selection: { backgroundColor: color("accent") },
            placeholder: { color: color("eg-placeholder") },
            nodes: {
              paragraph: { marginBottom: 5 },
              heading: { fontWeight: 700, fontSize: 17 * fontScale(), lineHeight: Math.round(24 * fontScale()), marginBottom: 5 },
              blockquote: { borderLeftWidth: 3, borderLeftColor: color("eg-quote-border"), paddingLeft: 9, color: color("eg-note-text"), marginBottom: 5 },
              codeBlock: { backgroundColor: color("eg-code-bg"), borderRadius: 7, padding: 9, fontSize: 13 * fontScale(), fontFamily: "Consolas, monospace" },
              bulletList: { paddingLeft: 18 },
              orderedList: { paddingLeft: 18 },
            },
            marks: {
              bold: { fontWeight: 700 },
              italic: { fontStyle: "italic" },
              underline: { textDecorationLine: "underline" },
              strike: { textDecorationLine: "line-through" },
              code: { fontFamily: "Consolas, monospace", backgroundColor: color("eg-code-bg"), color: color("eg-code-ink") },
              highlight: { backgroundColor: color("accent") },
              link: { color: color("eg-link"), textDecorationLine: "underline" },
            },
          }}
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
        <Text testID={`memo-status-${id}`} style={{ fontSize: 11 * fontScale(), color: status() === "error" ? color("destructive") : color("muted-foreground") }}>{statusLabel()}</Text>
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
