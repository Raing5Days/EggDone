import { cleanup, Image, Picker, signal, Text, View } from "nsh";
import { Input, RichEditor, createRichEditor, link, markdown, starterKit, toggleList, toggleMark, toggleNode, toggleWrap, undo, type RichCommand, type RichNodeJSON } from "nsh/base";
import type { Memo, TodoGroup } from "../src/lib/types";
import { Todos } from "eggdone-native";
import pin from "./pin.svg";
import trash from "./trash.svg";
import { Groups, type GroupCommand } from "./Groups";
import { fontScale } from "./Settings";
import { taskIcon } from "./TaskMenu";
import {
  dataUrl, fitImage, hostOf, imageSize, normalizeWebUrl, parseMemoDocument, type ImageDimensions,
} from "./MemoContent";

const ink = "#392F21";
const muted = "#796F60";
const line = "#EDE5D6";
const row = { flexDirection: "row", alignItems: "center", gap: 4 } as const;
const action = { alignItems: "center", justifyContent: "center", height: 28, borderRadius: 8, paddingHorizontal: 7, cursor: "pointer" } as const;
const toolBase = { alignItems: "center", justifyContent: "center", height: 28, minWidth: 32, borderRadius: 8, paddingHorizontal: 6, cursor: "pointer" } as const;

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

  const title = signal(initial.title);
  const status = signal<SaveStatus>("saved");
  const notice = signal("");
  const webOpen = signal(false);
  const webUrl = signal("");
  const webBusy = signal(false);
  const webError = signal("");
  const selectionTick = signal(0);
  let dirty = false;
  let removed = false;
  let picking = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function setSavedState(next: SaveStatus) {
    status.set(next);
  }

  function flush() {
    clearTimeout(timer);
    timer = undefined;
    if (!dirty) return true;
    if (removed) return false;
    const content = session.isEmpty ? "" : JSON.stringify(session.getJSON());
    const value = Array.from(title().trim()).slice(0, 200).join("");
    setSavedState("saving");
    let ok = false;
    try {
      ok = props.save(id, value, content);
    } catch {
      ok = false;
    }
    if (ok) {
      dirty = false;
      setSavedState("saved");
      notice.set("");
    } else {
      setSavedState("error");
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
    if (!removed) flush();
    session.dispose();
  });

  const editorHeight = Math.max(170, Math.round(230 * fontScale()));
  const bodyFont = 14 * fontScale();
  const lineHeight = Math.round(21 * fontScale());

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

  function formatTool(testId: string, label: string, command: RichCommand, isActive: () => boolean) {
    return (
      <View testID={testId} role="button" accessibilityLabel={label} accessibilityState={{ pressed: isActive() }}
        onPress={() => runFormat(command)}
        style={{ ...toolBase, backgroundColor: isActive() ? "#FFE9A8" : "#F8F5EE" }}
        hoverStyle={{ backgroundColor: "#FFEDBD" }}>
        <Text style={{ fontSize: 12 * fontScale(), color: ink, fontWeight: isActive() ? 700 : 500 }}>{label}</Text>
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
      picking = false;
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
    webOpen.set(!webOpen());
    webError.set("");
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

  function onRemove() {
    clearTimeout(timer);
    flush();
    removed = true;
    props.remove(props.memo());
  }

  function onMove(uuid: string | null) {
    flush();
    return props.move(props.memo(), uuid);
  }

  function onPin() {
    flush();
    return props.pin(props.memo());
  }

  function collapse() {
    flush();
    props.collapse();
  }

  function statusLabel() {
    switch (status()) {
      case "saving": return "保存中…";
      case "error": return "保存失败";
      default: return "已保存";
    }
  }

  const pinned = () => props.memo().pinned;

  return (
    <View style={{ gap: 6 }}>
      <View style={{ ...row, gap: 6 }}>
        <Input testID={`memo-title-${id}`} value={title()} placeholder="笔记标题（可选）"
          style={{ flex: 1, minWidth: 0, height: 34, color: ink, fontSize: 15 * fontScale(), fontWeight: 700, placeholderColor: "#968B79" }}
          onChange={e => { title.set(Array.from(e.value).slice(0, 200).join("")); schedule(); }} />
        <View testID={`memo-collapse-${id}`} role="button" accessibilityLabel="收起笔记"
          style={{ ...action, paddingHorizontal: 9, backgroundColor: "#FFF2CF" }} hoverStyle={{ backgroundColor: "#FFE6A0" }}
          onPress={collapse}>
          <Text style={{ fontSize: 12 * fontScale(), color: ink }}>收起</Text>
        </View>
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
        {formatTool("memo-bold", "粗体", toggleMark("bold"), () => active("bold"))}
        {formatTool("memo-italic", "斜体", toggleMark("italic"), () => active("italic"))}
        {formatTool("memo-heading", "标题", toggleNode("heading", "paragraph", { level: 2 }), () => active("heading", { level: 2 }))}
        {formatTool("memo-bullet", "列表", toggleList("bulletList", "listItem"), () => active("bulletList"))}
        {formatTool("memo-ordered", "编号", toggleList("orderedList", "listItem"), () => active("orderedList"))}
        {formatTool("memo-quote", "引用", toggleWrap("blockquote"), () => active("blockquote"))}
        {formatTool("memo-code", "代码", toggleNode("codeBlock", "paragraph"), () => active("codeBlock"))}
        <View testID="memo-undo" role="button" accessibilityLabel="撤销"
          onPress={() => { clearNotice(); run(undo()); }}
          style={{ ...toolBase, backgroundColor: "#F8F5EE" }} hoverStyle={{ backgroundColor: "#FFEDBD" }}>
          <Text style={{ fontSize: 12 * fontScale(), color: muted }}>撤销</Text>
        </View>
        <View testID="memo-image" role="button" accessibilityLabel="插入图片"
          onPress={pickImage}
          style={{ ...toolBase, backgroundColor: "#FFF2CF" }} hoverStyle={{ backgroundColor: "#FFE6A0" }}>
          <Text style={{ fontSize: 12 * fontScale(), color: ink }}>图片</Text>
        </View>
        <View testID="memo-web" role="button" accessibilityLabel="解析网页"
          onPress={toggleWeb}
          style={{ ...toolBase, backgroundColor: webOpen() ? "#FFE9A8" : "#FFF2CF" }} hoverStyle={{ backgroundColor: "#FFE6A0" }}>
          <Text style={{ fontSize: 12 * fontScale(), color: ink }}>网页</Text>
        </View>
      </View>
      {webOpen() && (
        <View style={{ ...row, gap: 4, backgroundColor: "#F8F5EE", borderRadius: 8, paddingHorizontal: 6 }}>
          <Input testID="memo-web-url" autoFocus value={webUrl()} placeholder="粘贴网页链接，解析标题和摘要"
            style={{ flex: 1, minWidth: 0, height: 32, color: ink, fontSize: 12 * fontScale(), placeholderColor: "#968B79" }}
            onChange={e => { webUrl.set(e.value); webError.set(""); }} onSubmit={parseWeb} />
          <View testID="memo-web-go" role="button" accessibilityLabel="解析网页链接"
            accessibilityState={{ disabled: webBusy() }} onPress={parseWeb}
            style={{ ...action, paddingHorizontal: 8, backgroundColor: "#FFCA42", opacity: webBusy() ? 0.5 : 1 }}>
            <Text style={{ fontSize: 12 * fontScale(), color: ink, fontWeight: 700 }}>{webBusy() ? "解析中…" : "解析"}</Text>
          </View>
          <View testID="memo-web-cancel" role="button" accessibilityLabel="取消网页解析"
            onPress={() => { webOpen.set(false); webError.set(""); }}
            style={{ ...action, paddingHorizontal: 5 }}>
            <Text style={{ fontSize: 12 * fontScale(), color: muted }}>取消</Text>
          </View>
        </View>
      )}
      {webError() !== "" && (
        <Text testID="memo-web-error" role="alert" style={{ fontSize: 11 * fontScale(), color: "#AD392B" }}>{webError()}</Text>
      )}
      <View style={{ height: editorHeight, borderWidth: 1, borderColor: line, borderRadius: 10, backgroundColor: "#FFFDF8", overflow: "hidden" }}>
        <RichEditor editor={session} testID={`memo-editor-${id}`} autoFocus
          placeholder="写点笔记…支持 Markdown 快捷键，粘贴图片或网址"
          pasteMaxSize={4 * 1024 * 1024}
          accessibilityLabel="笔记内容"
          styles={{
            root: { flex: 1, minHeight: 0 },
            content: { paddingHorizontal: 10, paddingVertical: 8, color: ink, fontSize: bodyFont, lineHeight },
            caret: { backgroundColor: "#E2A316" },
            selection: { backgroundColor: "#FFE9A8" },
            placeholder: { color: "#968B79" },
            nodes: {
              paragraph: { marginBottom: 4 },
              heading: { fontWeight: 700, fontSize: 17 * fontScale(), lineHeight: Math.round(24 * fontScale()), marginBottom: 4 },
              blockquote: { borderLeftWidth: 3, borderLeftColor: "#E6C66E", paddingLeft: 8, color: "#695F51", marginBottom: 4 },
              codeBlock: { backgroundColor: "#F5F0E4", borderRadius: 6, padding: 8, fontSize: 13 * fontScale(), fontFamily: "Consolas, monospace" },
              bulletList: { paddingLeft: 18 },
              orderedList: { paddingLeft: 18 },
            },
            marks: {
              link: { color: "#1B6CB5", textDecorationLine: "underline" },
            },
          }}
          onChange={() => { selectionTick.update(n => n + 1); schedule(); }}
          onSelectionChange={() => { selectionTick.update(n => n + 1); }}
          onPasteFiles={({ paste }) => pasteFiles(paste)} />
      </View>
      {notice() !== "" && (
        <Text testID={`memo-notice-${id}`} role="alert" style={{ fontSize: 11 * fontScale(), color: "#AD392B" }}>{notice()}</Text>
      )}
      <View style={{ ...row, gap: 4 }}>
        <Groups compact={() => props.narrow() || fontScale() > 1.15} groups={props.groups}
          selected={() => props.memo().group_uuid} taskId={id} dispatch={props.dispatchGroup}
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
