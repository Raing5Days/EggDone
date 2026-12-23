import { markdownEnd } from "./noteLinks";

export interface MemoRichNode {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: unknown[];
  content?: MemoRichNode[];
}

export type MemoDocument =
  | { kind: "doc"; doc: MemoRichNode }
  | { kind: "markdown"; text: string };

export function parseMemoDocument(content: string | null | undefined): MemoDocument {
  const raw = content ?? "";
  const trimmed = raw.trim();
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as Partial<MemoRichNode> | null;
      if (parsed && parsed.type === "doc" && Array.isArray(parsed.content)) {
        return { kind: "doc", doc: parsed as MemoRichNode };
      }
    } catch {
      // Not JSON: an ordinary Markdown note.
    }
  }
  return { kind: "markdown", text: raw };
}

const WHITESPACE = /\s+/g;

function collapse(text: string) {
  return text.replace(WHITESPACE, " ").trim();
}

function richText(node: MemoRichNode | null | undefined): string {
  if (!node || typeof node !== "object") return "";
  if (node.type === "text") return typeof node.text === "string" ? node.text : "";
  if (node.type === "image") return "[图片]";
  if (node.type === "hardBreak") return " ";
  const children = Array.isArray(node.content) ? node.content : [];
  if (node.type === "paragraph" || node.type === "heading" || node.type === "codeBlock") {
    return children.map(richText).join("");
  }
  return children.map(richText).filter(part => part.trim() !== "").join(" ");
}

export function memoPreview(content: string | null | undefined): string {
  const parsed = parseMemoDocument(content);
  if (parsed.kind === "doc") return collapse(richText(parsed.doc));
  let text = parsed.text;
  if (!text.trim()) return "";
  text = text.replace(/```[^\n]*\n?([\s\S]*?)```/g, " $1 ");
  const token = /!?\[([^\]\r\n]*)\]\(/g;
  let preview = "", offset = 0;
  for (let match; (match = token.exec(text));) {
    const end = markdownEnd(text, token.lastIndex);
    token.lastIndex = end;
    if (text[end] !== ")") continue;
    preview += text.slice(offset, match.index) + (match[0].startsWith("!") ? "[图片]" : match[1]);
    offset = token.lastIndex = end + 1;
  }
  text = preview + text.slice(offset);
  text = text.replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, "");
  text = text.replace(/<\/?(?:a|b|br|div|em|i|img|li|ol|p|span|strong|ul)(?:\s[^<>]*)?\s*\/?>/gi, " ");
  text = text.replace(/(^|\s)(_+)(\S(?:[\s\S]*?\S)?)\2(?=\s|[.,!?;:]|$)/g, "$1$3");
  text = text.replace(/[*~`#]/g, "");
  return collapse(text);
}

export interface ImageDimensions {
  width: number;
  height: number;
}

function uint16BE(bytes: Uint8Array, offset: number) {
  return (bytes[offset] << 8) | bytes[offset + 1];
}

function uint16LE(bytes: Uint8Array, offset: number) {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function uint32BE(bytes: Uint8Array, offset: number) {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

function int32LE(bytes: Uint8Array, offset: number) {
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24));
}

function ascii(bytes: Uint8Array, offset: number, length: number) {
  let text = "";
  for (let i = 0; i < length; i++) text += String.fromCharCode(bytes[offset + i] ?? 0);
  return text;
}

export function imageSize(bytes: Uint8Array, mime = ""): ImageDimensions | null {
  const length = bytes.length;
  if (length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
    const width = uint32BE(bytes, 16), height = uint32BE(bytes, 20);
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (length >= 10 && (ascii(bytes, 0, 6) === "GIF87a" || ascii(bytes, 0, 6) === "GIF89a")) {
    const width = uint16LE(bytes, 6), height = uint16LE(bytes, 8);
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2;
    while (i + 9 < length) {
      if (bytes[i] !== 0xff) { i++; continue; }
      let marker = bytes[i + 1];
      while (marker === 0xff && i + 2 < length) { i++; marker = bytes[i + 1]; }
      i += 2;
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) continue;
      if (i + 2 > length) break;
      const segment = uint16BE(bytes, i);
      if (segment < 2) break;
      const isFrame = (marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf);
      if (isFrame) {
        if (i + 7 >= length) break;
        const height = uint16BE(bytes, i + 3), width = uint16BE(bytes, i + 5);
        return width > 0 && height > 0 ? { width, height } : null;
      }
      if (marker === 0xda) break;
      i += segment;
    }
    return null;
  }
  if (length >= 16 && ascii(bytes, 0, 2) === "BM") {
    const header = bytes[14] | (bytes[15] << 8);
    if (header === 12 && length >= 22) {
      const width = uint16LE(bytes, 18), height = uint16LE(bytes, 20);
      return width > 0 && height > 0 ? { width, height } : null;
    }
    if (length >= 26) {
      const width = int32LE(bytes, 18);
      const height = int32LE(bytes, 22);
      const w = Math.abs(width), h = Math.abs(height);
      return w > 0 && h > 0 ? { width: w, height: h } : null;
    }
    return null;
  }
  if (length >= 30 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP") {
    const chunk = ascii(bytes, 12, 4);
    if (chunk === "VP8X" && length >= 30) {
      const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      return width > 0 && height > 0 ? { width, height } : null;
    }
    if (chunk === "VP8 " && length >= 30 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      const width = uint16LE(bytes, 26) & 0x3fff, height = uint16LE(bytes, 28) & 0x3fff;
      return width > 0 && height > 0 ? { width, height } : null;
    }
    if (chunk === "VP8L" && length >= 25 && bytes[20] === 0x2f) {
      const bits = (bytes[21] | (bytes[22] << 8) | (bytes[23] << 16) | (bytes[24] << 24)) >>> 0;
      const width = 1 + (bits & 0x3fff), height = 1 + ((bits >>> 14) & 0x3fff);
      return width > 0 && height > 0 ? { width, height } : null;
    }
    return null;
  }
  if (mime) return null;
  return null;
}

export function fitImage(width: number, height: number, maxWidth = 320, maxHeight = 420): ImageDimensions {
  const w = Number.isFinite(width) && width > 0 ? width : maxWidth;
  const h = Number.isFinite(height) && height > 0 ? height : maxHeight;
  const scale = Math.min(1, maxWidth / w, maxHeight / h);
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

export function dataUrl(mime: string, bytes: Uint8Array): string {
  const type = /^image\/[a-zA-Z0-9.+-]+$/.test(mime) ? mime : "image/png";
  return `data:${type};base64,${Buffer.from(bytes).toString("base64")}`;
}

export function normalizeWebUrl(raw: string | null | undefined): string | null {
  let value = (raw ?? "").trim();
  if (!value || /\s/.test(value)) return null;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value)) value = `https://${value}`;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || !url.hostname) return null;
  return url.toString();
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
