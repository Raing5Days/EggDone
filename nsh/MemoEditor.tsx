import { cleanup, Image, Picker, signal, Text, View } from "nsh";
import { Input, RichEditor, command, createRichEditor, link, markdown, starterKit, toggleList, toggleMark, toggleNode, toggleWrap, undo, type RichCommand, type RichNodeJSON } from "nsh/base";
import type { Memo, TodoGroup } from "../src/lib/types";
import { Todos } from "eggdone-native";
import pin from "./pin.svg";
import trash from "./trash.svg";
import { Groups, type GroupCommand } from "./Groups";
import { pickingFile } from "./DataSettings";
import { fontScale } from "./Settings";
import { taskIcon } from "./TaskMenu";
import {
  dataUrl, fitImage, hostOf, imageSize, normalizeWebUrl, parseMemoDocument, type ImageDimensions,
} from "./MemoContent";

const ink = "#392F21";
const muted = "#796F60";
const row = { flexDirection: "row", alignItems: "center", gap: 4 } as const;
const action = { alignItems: "center", justifyContent: "center", height: 28, borderRadius: 8, paddingHorizontal: 7, cursor: "pointer" } as const;
const toolBase = { flex: 1, alignItems: "center", justifyContent: "center", height: 30, borderRadius: 7, cursor: "pointer" } as const;

type SaveStatus = "saved" | "saving" | "error";

export interface MemoEditorProps {
  memo: () => Memo;
  groups: () => TodoGroup[];
  dispatchGroup: (command: GroupCommand) => boolean;
  narrow: () => boolean;
  save: (id: number, title: string, content: string) => boolean;
  move: (memo: Memo, groupUuid: string | null) => boolean;
  pin: (memo: Memo) => boolean;
  remove: (memo: Memo) => void;
  collapse: () => void;
}

export function MemoEditor(props: MemoEditorProps) {
  const initial = props.memo();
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
  const webOpen = signal(false);
  const webUrl = signal("");
  const webBusy = signal(false);
  const webError = signal("");
  const selectionTick = signal(0);  let dirty = false;
  let removed = false;
  let picking = false;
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
      dirty = false;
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
      dirty = false;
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

  function schedule() {
    dirty = true;
    notice.set("");
    setSavedState("saving");
    clearTimeout(timer);
    timer = setTimeout(() => { timer = undefined; flush(); }, 600);
  }

  cleanup(() => {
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

  function run(command: RichCommand) {
    try {
      const applied = session.run(command);
      selectionTick.update(n => n + 1);
      if (applied) schedule();
      focusEditor();
      return applied;
    } catch {
      notice.set("这个格式暂时无法应用");
      return false;
    }
  }

  function runFormat(command: RichCommand) {
    clearNotice();
    run(command);
  }

  function clearNotice() {
    if (notice() !== "") notice.set("");
  }

  function active(name: string, attrs?: Record<string, unknown>) {
    try {
      selectionTick();
      return session.isActive(name, attrs);
    } catch {
      return false;
    }
  }

  function formatTool(testId: string, glyph: string, label: string, command: RichCommand, isActive: () => boolean) {
    return (
      <View testID={testId} role="button" accessibilityLabel={label} accessibilityState={{ pressed: isActive() }}
        onPress={() => runFormat(command)}
        style={{ ...toolBase, backgroundColor: isActive() ? "#FFE08F" : "transparent" }}
        hoverStyle={{ backgroundColor: "#FFF0C9" }}>
        <Text style={{ fontSize: 12 * fontScale(), color: isActive() ? ink : "#615546", fontWeight: isActive() ? 700 : 500, numberOfLines: 1 }}>{glyph}</Text>
      </View>
    );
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

  async function pickImage() {
    if (picking) return;
    picking = true;
    pickingFile.set(true);
    clearNotice();
    try {
      const picked = await Picker.pickImages({ multiple: false, maxDimension: 480, format: "compatible" });
      if (!picked || picked.length === 0) return;
      const image = picked[0];
      const bytes = await image.file.bytes();
      const mime = image.file.type || "image/png";
      const reported = image.size && image.size.width > 0 && image.size.height > 0
        ? { width: image.size.width, height: image.size.height }
        : null;
      const size = reported ?? imageSize(bytes, mime);
      insertImageNode(bytes, mime, image.file.name, size);
    } catch {
      notice.set("无法读取图片，请重试");
    } finally {
      pickingFile.set(false);
      picking = false;
      focusEditor();
    }
  }

  function pasteFiles(paste: {
    files: { name: string; mime: string; data: Uint8Array }[];
    tooLarge: { name: string; mime: string; size: number }[];
  }) {
    clearNotice();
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

  function toggleWeb() {
    const open = !webOpen();
    webOpen.set(open);
    webError.set("");
    if (!open) focusEditor();
  }

  function webErrorMessage(error: unknown) {
    const raw = error instanceof Error ? error.message : typeof error === "string" ? error : "";
    const cleaned = raw.replace(/^Error:\s*/i, "")
      .replace(/^.*?(?:Todos\.preview|eggdone-native)[^:]*:\s*/i, "")
      .replace(/^TypeError:\s*/i, "")
      .trim();
    return cleaned || "网页解析失败，请检查链接或网络";
  }

  async function parseWeb() {
    if (webBusy()) return;
    const normalized = normalizeWebUrl(webUrl());
    if (!normalized) {
      webError.set("请输入 http 或 https 开头的网页链接");
      return;
    }
    webBusy.set(true);
    webError.set("");
    try {
      const raw = await Todos.preview(normalized);
      let page: { title?: unknown; description?: unknown; url?: unknown };
      try {
        page = JSON.parse(raw) as typeof page;
      } catch {
        throw new Error("网页解析结果格式有误");
      }
      const finalUrl = normalizeWebUrl(typeof page.url === "string" ? page.url : normalized) ?? normalized;
      const pageTitle = typeof page.title === "string" ? page.title.trim() : "";
      const pageDescription = typeof page.description === "string" ? page.description.trim() : "";
      const label = pageTitle || hostOf(finalUrl) || finalUrl;
      const nodes = [
        {
          type: "blockquote",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: label, marks: [{ type: "link", attrs: { href: finalUrl } }] }],
            },
            ...(pageDescription
              ? [{ type: "paragraph", content: [{ type: "text", text: pageDescription }] }]
              : []),
          ],
        },
        { type: "paragraph" },
      ];
      const ok = session.insertContent(nodes as unknown as RichNodeJSON[], "json");
      if (!ok) {
        webError.set("无法把网页内容插入笔记，请重试");
        return;
      }
      webUrl.set("");
      webOpen.set(false);
      webError.set("");
      schedule();
      focusEditor();
    } catch (error) {
      webError.set(webErrorMessage(error));
    } finally {
      webBusy.set(false);
    }
  }

  function currentMemo(): Memo {
    return { ...initial, title: title().trim(), group_uuid: groupUuid(), pinned: pinnedState() };
  }

  function onRemove() {
    clearTimeout(timer);
    flush();
    removed = true;
    props.remove(currentMemo());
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
          style={{ flex: 1, minWidth: 0, height: 30, color: ink, fontSize: 16 * fontScale(), fontWeight: 700, placeholderColor: "#9B907D" }}
          onChange={e => { title.set(Array.from(e.value).slice(0, 200).join("")); schedule(); }} />
        <View testID={`memo-collapse-${id}`} role="button" accessibilityLabel="收起笔记"
          style={{ height: 26, minWidth: 44, paddingHorizontal: 10, borderRadius: 13, alignItems: "center", justifyContent: "center", cursor: "pointer", backgroundColor: "#F6EEDD" }}
          hoverStyle={{ backgroundColor: "#FFE8B2" }} onPress={collapse}>
          <Text style={{ fontSize: 11 * fontScale(), color: muted, fontWeight: 600 }}>收起</Text>
        </View>
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 2, padding: 3, borderRadius: 10, backgroundColor: "#F7F1E2" }}>
        {formatTool("memo-bold", "粗", "粗体", toggleMark("bold"), () => active("bold"))}
        {formatTool("memo-italic", "斜", "斜体", toggleMark("italic"), () => active("italic"))}
        {formatTool("memo-heading", "标", "标题", toggleNode("heading", "paragraph", { level: 2 }), () => active("heading", { level: 2 }))}
        {formatTool("memo-bullet", "•", "列表", toggleList("bulletList", "listItem"), () => active("bulletList"))}
        {formatTool("memo-ordered", "1.", "编号", toggleList("orderedList", "listItem"), () => active("orderedList"))}
        {formatTool("memo-quote", "引", "引用", toggleWrap("blockquote"), () => active("blockquote"))}
        {formatTool("memo-code", "码", "代码", toggleNode("codeBlock", "paragraph"), () => active("codeBlock"))}
        <View style={{ width: 1, height: 15, marginHorizontal: 1, backgroundColor: "#E5D7BB" }} />
        <View testID="memo-undo" role="button" accessibilityLabel="撤销"
          onPress={() => { clearNotice(); run(undo()); }}
          style={toolBase} hoverStyle={{ backgroundColor: "#FFF0C9" }}>
          <Text style={{ fontSize: 12 * fontScale(), color: muted, numberOfLines: 1 }}>撤</Text>
        </View>
        <View testID="memo-image" role="button" accessibilityLabel="插入图片"
          onPress={pickImage}
          style={toolBase} hoverStyle={{ backgroundColor: "#FFF0C9" }}>
          <Text style={{ fontSize: 12 * fontScale(), color: "#615546", numberOfLines: 1 }}>图</Text>
        </View>
        <View testID="memo-web" role="button" accessibilityLabel="解析网页"
          onPress={toggleWeb}
          style={{ ...toolBase, backgroundColor: webOpen() ? "#FFE08F" : "transparent" }} hoverStyle={{ backgroundColor: "#FFF0C9" }}>
          <Text style={{ fontSize: 12 * fontScale(), color: ink, fontWeight: webOpen() ? 700 : 500, numberOfLines: 1 }}>网</Text>
        </View>
      </View>
      {webOpen() && (
        <View style={{ ...row, gap: 4, backgroundColor: "#F7F1E2", borderRadius: 9, paddingHorizontal: 6, paddingVertical: 4 }}>
          <Input testID="memo-web-url" autoFocus value={webUrl()} placeholder="粘贴网页链接，解析标题和摘要"
            style={{ flex: 1, minWidth: 0, height: 30, color: ink, fontSize: 12 * fontScale(), placeholderColor: "#968B79" }}
            onChange={e => { webUrl.set(e.value); webError.set(""); }} onSubmit={parseWeb} />
          <View testID="memo-web-go" role="button" accessibilityLabel="解析网页链接"
            accessibilityState={{ disabled: webBusy() }} onPress={parseWeb}
            style={{ ...action, height: 28, paddingHorizontal: 9, backgroundColor: "#FFCA42", opacity: webBusy() ? 0.5 : 1 }}>
            <Text style={{ fontSize: 12 * fontScale(), color: ink, fontWeight: 700 }}>{webBusy() ? "解析中…" : "解析"}</Text>
          </View>
          <View testID="memo-web-cancel" role="button" accessibilityLabel="取消网页解析"
            onPress={() => { webOpen.set(false); webError.set(""); focusEditor(); }}
            style={{ ...action, height: 28, paddingHorizontal: 6 }}>
            <Text style={{ fontSize: 12 * fontScale(), color: muted }}>取消</Text>
          </View>
        </View>
      )}
      {webError() !== "" && (
        <Text testID="memo-web-error" role="alert" style={{ fontSize: 11 * fontScale(), color: "#AD392B" }}>{webError()}</Text>
      )}
      <View style={{ height: editorHeight(), borderWidth: 1, borderColor: "#E8DECC", borderRadius: 11, backgroundColor: "#FFFEFA", overflow: "hidden" }}>
        <RichEditor editor={session} testID={`memo-editor-${id}`} autoFocus
          placeholder="写点笔记…支持 Markdown 快捷键，粘贴图片或网址"
          pasteMaxSize={4 * 1024 * 1024}
          accessibilityLabel="笔记内容"
          styles={{
            root: { flex: 1, minHeight: 0 },
            content: { paddingHorizontal: 11, paddingVertical: 9, color: ink, fontSize: bodyFont, lineHeight },
            caret: { backgroundColor: "#E2A316" },
            selection: { backgroundColor: "#FFE9A8" },
            placeholder: { color: "#A39782" },
            nodes: {
              paragraph: { marginBottom: 5 },
              heading: { fontWeight: 700, fontSize: 17 * fontScale(), lineHeight: Math.round(24 * fontScale()), marginBottom: 5 },
              blockquote: { borderLeftWidth: 3, borderLeftColor: "#E6C66E", paddingLeft: 9, color: "#695F51", marginBottom: 5 },
              codeBlock: { backgroundColor: "#F5F0E4", borderRadius: 7, padding: 9, fontSize: 13 * fontScale(), fontFamily: "Consolas, monospace" },
              bulletList: { paddingLeft: 18 },
              orderedList: { paddingLeft: 18 },
            },
            marks: {
              bold: { fontWeight: 700 },
              italic: { fontStyle: "italic" },
              underline: { textDecorationLine: "underline" },
              strike: { textDecorationLine: "line-through" },
              code: { fontFamily: "Consolas, monospace", backgroundColor: "#F3EBDD", color: "#8A4517" },
              highlight: { backgroundColor: "#FFE9A8" },
              link: { color: "#1B6CB5", textDecorationLine: "underline" },
            },
          }}
          onContentSizeChange={e => {
            measureEditor(e.contentSize.height);
          }}
          onChange={() => { selectionTick.update(n => n + 1); schedule(); }}
          onSelectionChange={() => { selectionTick.update(n => n + 1); }}
          onPasteFiles={({ paste }) => pasteFiles(paste)} />
      </View>
      {notice() !== "" && (
        <Text testID={`memo-notice-${id}`} role="alert" style={{ fontSize: 11 * fontScale(), color: "#AD392B" }}>{notice()}</Text>
      )}
      <View style={{ ...row, gap: 5, paddingTop: 1 }}>
        <Groups compact={() => props.narrow() || fontScale() > 1.15} groups={props.groups}
          selected={() => groupUuid()} taskId={id} dispatch={props.dispatchGroup}
          onSelect={uuid => onMove(uuid)} />
        <View style={{ flex: 1 }} />
        <Text testID={`memo-status-${id}`} style={{ fontSize: 11 * fontScale(), color: status() === "error" ? "#AD392B" : muted }}>{statusLabel()}</Text>
        <View testID={`memo-pin-${id}`} role="button" accessibilityLabel={pinned() ? "取消置顶" : "置顶笔记"}
          accessibilityState={{ pressed: pinned() }} style={{ ...taskIcon, backgroundColor: pinned() ? "#FFE395" : "transparent" }}
          hoverStyle={{ backgroundColor: "#FFE8A0" }} onPress={onPin}>
          <Image src={pin} style={{ width: 17, height: 17, tintColor: pinned() ? "#805100" : muted }} />
        </View>
        <View testID={`memo-delete-${id}`} role="button" accessibilityLabel="删除笔记"
          style={taskIcon} hoverStyle={{ backgroundColor: "#FFE9E2" }} onPress={onRemove}>
          <Image src={trash} style={{ width: 17, height: 17, tintColor: "#B55946" }} />
        </View>
      </View>
    </View>
  );
}
