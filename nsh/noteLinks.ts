type Part = { text: string; href?: string };

function webAddress(raw: string) {
  if (!/^https?:\/\/[^/?#\\]/i.test(raw) || /[\s\x00-\x1f\x7f\\<>"`\u200b-\u200f\u202a-\u202e\u2066-\u2069]/.test(raw)) return;
  if (/^https?:\/\/[^/?#]*@/i.test(raw)) return;
  try {
    const url = new URL(raw);
    if (!url.hostname || url.username || url.password) return;
    return url;
  } catch {
    return;
  }
}

// Consume the entire destination, including invalid text. Never rescan a broken
// Markdown link as a shorter clickable URL. A newline starts a fresh paragraph.
export function markdownEnd(source: string, start: number) {
  let depth = 1;
  for (let i = start; i < source.length; i++) {
    if (source[i] === "\n" || source[i] === "\r") return i;
    if (source[i] === "(") depth++;
    if (source[i] === ")" && --depth === 0) return i;
  }
  return source.length;
}

function bareEnd(source: string, start: number) {
  const stack: { close: string; index: number }[] = [];
  const pairs: Record<string, string> = { "(": ")", "[": "]", "【": "】" };
  let i = start;
  for (; i < source.length; i++) {
    const c = source[i];
    if (/[\s<>"`，。；！？、：“”‘’《》…（）]/.test(c)) break;
    if ((c === "," || c === ";") && /^https?:\/\//i.test(source.slice(i + 1))) break;
    if (c === "[" && /^\[[^\[\]\r\n]*\]\(/.test(source.slice(i))) break;
    if (pairs[c]) stack.push({ close: pairs[c], index: i });
    else if (/[)\]】]/.test(c)) {
      if (stack.at(-1)?.close !== c) break;
      stack.pop();
    }
  }
  i = stack[0]?.index ?? i;
  while (i > start && /[.,;:!?']/.test(source[i - 1])) i--;
  return i;
}

export function noteParts(source: string): Part[] {
  const parts: Part[] = [];
  const token = /\[([^\[\]\r\n]*)\]\(|https?:\/\//gi;
  let offset = 0;
  for (let match; (match = token.exec(source));) {
    const markdown = match[1] !== undefined;
    if (!markdown && /[\w+:@-]/.test(source[match.index - 1] ?? "")) continue;
    const start = markdown ? token.lastIndex : match.index;
    const end = markdown ? markdownEnd(source, start) : bareEnd(source, start);
    token.lastIndex = end;
    if (markdown) {
      if (source[end] !== ")") continue;
      token.lastIndex++;
    }
    const raw = source.slice(start, end);
    const url = webAddress(raw);
    if (!url) continue;
    if (offset < match.index) parts.push({ text: source.slice(offset, match.index) });
    const label = match[1]?.trim();
    // Show the destination when a URL-shaped label claims another address.
    const misleading = label && /^(?:https?:\/\/|www\.)/i.test(label) && webAddress(label)?.href !== url.href;
    parts.push({ text: misleading ? `${label} → ${url.host}` : label || raw, href: url.href });
    offset = token.lastIndex;
  }
  if (offset < source.length) parts.push({ text: source.slice(offset) });
  return parts;
}
