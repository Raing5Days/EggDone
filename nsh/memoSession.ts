import { color } from "./theme";
import { cleanup, signal } from "nsh";
import { command, createRichEditor, link, markdown, starterKit, type RichEditorStyles, type RichNodeJSON } from "nsh/base";
import { Todos } from "eggdone-native";
import type { Memo } from "./types";
import { fontScale } from "./Settings";
import { allMemos, runtimeError } from "./runtime";
import {
  dataUrl, fitImage, imageSize, parseMemoDocument, type ImageDimensions,
} from "./MemoContent";

export type MemoSaveStatus = "saved" | "saving" | "error";

export type MemoCommand =
  | { op: "memos" }
  | { op: "memo_add"; title: string; content: string; group_uuid: string | null }
  | { op: "memo_update"; id: number; title: string; content: string }
  | { op: "memo_delete"; id: number }
  | { op: "memo_restore"; id: number }
  | { op: "memo_move"; id: number; group_uuid: string | null }
  | { op: "memo_pin"; id: number; pinned: boolean };

export function dispatchMemo(command: MemoCommand): Memo[] | null {
  try {
    const parsed: unknown = JSON.parse(Todos.dispatch(JSON.stringify(command)));
    if (Array.isArray(parsed)) {
      runtimeError.set("");
      allMemos.set(parsed as Memo[]);
      return parsed as Memo[];
    }
    const message = parsed && typeof parsed === "object" && "error" in parsed
      ? String((parsed as { error?: unknown }).error ?? "")
      : "";
    runtimeError.set(message || "操作失败，请重试");
  } catch {
    runtimeError.set("无法读取数据，请重试");
  }
  return null;
}

export interface MemoSessionOptions {
  initial: Memo;
  save: (id: number, title: string, content: string) => boolean;
  registerFlushBeforeClose?: (id: number, flush: () => boolean) => () => void;
  focusOnMount?: boolean;
}

export function createMemoSession(options: MemoSessionOptions) {
  const { initial, save, registerFlushBeforeClose, focusOnMount = true } = options;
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
  const status = signal<MemoSaveStatus>("saved");
  const notice = signal("");
  let removed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let savedContent = session.isEmpty ? "" : JSON.stringify(session.getJSON());
  let savedTitle = Array.from(initial.title.trim()).slice(0, 200).join("");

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
      if (!silent) status.set("saved");
      return true;
    }
    if (!silent) status.set("saving");
    let ok = false;
    try {
      ok = save(id, value, content);
    } catch {
      ok = false;
    }
    if (ok) {
      savedContent = content;
      savedTitle = value;
      if (!silent) {
        status.set("saved");
        notice.set("");
      }
    } else if (!silent) {
      status.set("error");
      notice.set("保存失败，请重试");
    }
    return ok;
  }

  let focusTimer: ReturnType<typeof setTimeout> | undefined;
  function cancelPendingFocus() {
    clearTimeout(focusTimer);
    focusTimer = undefined;
  }

  function focusEditor() {
    try { session.focus(); } catch { /* view already gone */ }
  }

  function schedule() {
    cancelPendingFocus();
    notice.set("");
    status.set("saving");
    clearTimeout(timer);
    timer = setTimeout(() => { timer = undefined; flush(); }, 600);
  }

  const unregisterFlush = registerFlushBeforeClose?.(id, () => flush());
  if (focusOnMount) {
    // Re-apply focus on the next tick after native mount so submitting memo-input
    // cannot leave focus stuck on the header input instead of the new RichEditor.
    focusTimer = setTimeout(() => {
      focusTimer = undefined;
      if (!removed) focusEditor();
    }, 0);
  }

  cleanup(() => {
    unregisterFlush?.();
    cancelPendingFocus();
    clearTimeout(timer);
    if (!removed) flush(true);
    session.dispose();
  });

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

  function setTitle(raw: string) {
    cancelPendingFocus();
    title.set(Array.from(raw).slice(0, 200).join(""));
    schedule();
  }

  function markRemoved() {
    removed = true;
  }

  function statusLabel() {
    switch (status()) {
      case "saving": return "保存中…";
      case "error": return "保存失败";
      default: return "已保存";
    }
  }

  return {
    id,
    session,
    title,
    groupUuid,
    pinnedState,
    status,
    notice,
    flush,
    schedule,
    cancelPendingFocus,
    focusEditor,
    pasteFiles,
    currentMemo,
    setTitle,
    markRemoved,
    statusLabel,
  };
}

export function memoEditorStyles(options: {
  paddingHorizontal?: number;
  paddingVertical?: number;
  bodyFontSize?: number;
  lineHeight?: number;
  headingFontSize?: number;
  headingLineHeight?: number;
} = {}): RichEditorStyles {
  const scale = fontScale();
  const bodyFont = options.bodyFontSize ?? (14 * scale);
  const lineHeight = options.lineHeight ?? Math.round(21 * scale);
  const headingFont = options.headingFontSize ?? (17 * scale);
  const headingLineHeight = options.headingLineHeight ?? Math.round(24 * scale);
  return {
    root: { flex: 1, minHeight: 0 },
    content: {
      paddingHorizontal: options.paddingHorizontal ?? 11,
      paddingVertical: options.paddingVertical ?? 9,
      color: color("foreground"),
      fontSize: bodyFont,
      lineHeight,
    },
    caret: { backgroundColor: color("eg-focus") },
    selection: { backgroundColor: color("accent") },
    placeholder: { color: color("eg-placeholder") },
    nodes: {
      paragraph: { marginBottom: 5 },
      heading: { fontWeight: 700, fontSize: headingFont, lineHeight: headingLineHeight, marginBottom: 5 },
      blockquote: { borderLeftWidth: 3, borderLeftColor: color("eg-quote-border"), paddingLeft: 9, color: color("eg-note-text"), marginBottom: 5 },
      codeBlock: { backgroundColor: color("eg-code-bg"), borderRadius: 7, padding: 9, fontSize: 13 * scale, fontFamily: "Consolas, monospace" },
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
  };
}
