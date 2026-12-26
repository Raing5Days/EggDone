import { expect, open, test, type App } from "nsh/test";
import { noteParts } from "./noteLinks";
import { dataUrl, fitImage, hostOf, imageSize, memoPreview, normalizeWebUrl, parseMemoDocument } from "./MemoContent";
import { DRAG_WATCHDOG_MS } from "./dragSession";
import { palettes } from "./themes";
import { autoHideOnBlur, supportsWidgetMode, windowLevelFor, windowWorkspacesFor } from "./WindowSettings";
import { Todos } from "eggdone-native";
import type { Memo } from "./types";

function memoCommand(command: object): Memo[] {
  if (!Todos.isolated()) throw new Error("Note tests require the isolated wrapper database");
  const result: unknown = JSON.parse(Todos.dispatch(JSON.stringify(command)));
  if (!Array.isArray(result)) throw new Error(JSON.stringify(result));
  return result as Memo[];
}

function memoId(title: string) {
  const memo = memoCommand({ op: "memos" }).find(item => item.title === title);
  if (!memo) throw new Error(`Missing note ${title}`);
  return memo.id;
}

const rgba = (value: string) => value.toLowerCase() + (value.length === 7 ? "ff" : "");

function todoIdFor(app: App, title: string): number {
  for (let id = 1; id < 200; id++) {
    const node = app.accessibility(`todo-${id}`);
    if (node && node.name.includes(title)) return id;
  }
  throw new Error(`task ${title} is not on screen`);
}

test("start hidden, reopen, hide on close and reopen again", async () => {
  const bounds = { origin: { x: 42, y: 64 }, size: { width: 448, height: 528 } };
  const app = await open("./App.tsx", { platform: "windows", width: 1024, height: 768,
    storage: { panelBounds: JSON.stringify(bounds) } });
  expect(app.windowIds().length).toBe(0);
  await app.reopen();
  expect(app.window("main").state()?.visible).toBe(true);
  expect(app.window("main").state()?.bounds.origin.x).toBe(bounds.origin.x);
  expect(app.window("main").state()?.bounds.size.width).toBe(bounds.size.width);
  await app.window("main").pressClose();
  expect(app.window("main").state()?.visible).toBe(false);
  await app.reopen();
  expect(app.window("main").state()?.visible).toBe(true);
  expect(app.window("main").state()?.bounds.origin.y).toBe(bounds.origin.y);
  expect(app.window("main").state()?.bounds.size.height).toBe(bounds.size.height);
});

test("create, complete, reopen, delete and restore a task", async () => {
  const app = await open("./PanelEntry.tsx", { platform: "windows" });
  await app.type("todo-input", "Buy tea");
  await app.press("todo-add");
  expect(app.texts()).toContain("Buy tea");
  await app.press("pin-1");
  expect(app.texts().includes("取消置顶")).toBe(false);
  await app.press("due-1");
  expect(app.texts()).toContain("一");
  await app.press("due-next");
  await app.press("due-prev");
  await app.press("due-tab-reminder");
  await app.press("due-reminder-due");
  await app.press("due-tab-repeat");
  await app.press("due-repeat-daily");
  await app.press("due-repeat-none");
  await app.press("due-tab-date");
  await app.press("due-tomorrow");
  await app.clear("due-hour");
  await app.type("due-hour", "25");
  await app.press("due-save");
  expect(app.texts()).toContain("时 0–23，分 0–59");
  await app.clear("due-hour");
  await app.type("due-hour", "09");
  await app.clear("due-minute");
  await app.type("due-minute", "35");
  const month = app.texts().find(text => /^\d{4}年\d+月$/.test(text))!;
  const [year, number] = month.split(/[年月]/);
  const date = `${year}-${number.padStart(2, "0")}-15`;
  await app.press(`due-day-${date}`);
  await app.press("due-save");
  await app.waitFor("due-label-1");
  expect(app.texts().some(t => t.endsWith("09:35"))).toBe(true);
  await app.press("search-toggle");
  await app.type("search-input", "coffee");
  expect(app.texts()).toContain("没有匹配的任务");
  await app.press("search-toggle");
  await app.press("toggle-1");
  expect(app.texts()).toContain("待办 0   ·   已完成 1");
  await app.press("filter-active");
  expect(app.texts()).toContain("0 项");
  await app.press("filter-all");
  await app.press("toggle-1");
  await app.press("edit-1");
  await app.clear("edit-input");
  await app.type("edit-input", "Buy green tea");
  await app.press("edit-save");
  expect(app.texts()).toContain("Buy green tea");
  await app.press("delete-1");
  expect(app.texts()).toContain("待办 0   ·   已完成 0");
  await app.press("undo-delete");
  expect(app.texts()).toContain("Buy green tea");
  app.dispose();
  const reopened = await open("./PanelEntry.tsx", { platform: "windows" });
  expect(reopened.texts()).toContain("Buy green tea");
  await reopened.waitFor("due-label-1");
  expect(reopened.texts().some(t => t.endsWith("09:35"))).toBe(true);
  await reopened.press("due-1");
  await reopened.press("due-clear");
  await reopened.press("groups-open");
  expect(reopened.texts()).toContain("Buy green tea");
  await reopened.press("search-toggle");
  expect(reopened.texts().includes("＋ 新建")).toBe(false);
  await reopened.press("groups-open");
  await reopened.type("group-input", "Work");
  await reopened.press("group-create");
  await reopened.press("group-more-1");
  await reopened.press("group-rename-1");
  await reopened.clear("group-input");
  await reopened.type("group-input", "Office");
  await reopened.press("group-save");
  await reopened.press("group-color-1");
  await reopened.press("group-color-blue");
  await reopened.press("group-select-1");
  expect(reopened.texts()).toContain("Office");
  expect(reopened.texts()).toContain("0 项");
  await reopened.press("groups-open");
  await reopened.press("group-select-all");
  await reopened.press("move-1");
  expect(reopened.texts()).toContain("移动到分组");
  expect(reopened.texts()).toContain("Buy green tea");
  await reopened.press("group-select-1");
  await reopened.press("groups-open");
  await reopened.press("group-select-1");
  expect(reopened.texts()).toContain("Buy green tea");
  await reopened.press("groups-open");
  await reopened.press("group-more-1");
  await reopened.press("group-delete-1");
  await reopened.press("group-confirm-delete");
  await reopened.press("group-select-ungrouped");
  expect(reopened.texts()).toContain("Buy green tea");
  await reopened.press("pin-1");
  await reopened.type("todo-input", "Another task");
  await reopened.press("todo-add");
  const first = () => reopened.texts().indexOf("Another task") < reopened.texts().indexOf("Buy green tea");
  expect(first()).toBe(true);
  await reopened.drag("drag-2", { y: 70 });
  await reopened.waitUntil(() => !first());
  await reopened.press("batch-open");
  await reopened.press("batch-select");
  await reopened.press("toggle-2");
  await reopened.press("batch-open");
  await reopened.press("batch-complete");
  await reopened.press("batch-open");
  await reopened.press("batch-archive");
  await reopened.press("batch-confirm");
  await reopened.waitFor("1 项");
});

test("settings expose only available preferences", async () => {
  const app = await open("./PanelEntry.tsx", { platform: "windows" });
  await app.press("settings-open");
  expect(app.texts()).toContain("应用更新");
  expect(app.texts()).toContain("检查更新");
  expect(app.texts()).toContain("字号");
  expect(app.texts()).toContain("默认筛选");
  expect(app.texts()).toContain("今天");
  expect(/专注|便签|附件|四象限|云同步|AWS S3|MinIO/.test(app.texts().join(""))).toBe(false);
  expect(app.texts()).toContain("显示 / 隐藏面板快捷键");
  await app.waitUntil(() => !app.texts().includes("正在注册快捷键…"));
  expect(app.texts()).toContain("Ctrl + Shift + E");
  expect(app.texts()).toContain("命令行　eggdone-cli schema（供脚本调用）");
  expect(app.texts()).toContain("MCP　eggdone-cli mcp --stdio（供 AI 客户端调用）");
  expect(app.texts()).toContain("HTTP　eggdone-cli http（供本机第三方自动化使用）");
  await app.press("shortcut-input");
  expect(app.texts()).toContain("请按组合键…");
  // Headless keyboard.press runs keymap commands only. The Windows driver
  // sends actual key transitions and does not support holding modifiers.
  let nativeKeys = false;
  try {
    await app.keyboard.down("shift");
    await app.keyboard.up("shift");
  } catch (error) {
    if ((error as { code?: string }).code !== "ERR_NSH_TEST_UNSUPPORTED") throw error;
    nativeKeys = true;
  }
  if (nativeKeys) {
    await app.keyboard.press("e");
    expect(app.texts()).toContain("请按住 Ctrl、Shift 或 Alt，再按字母、数字或 F1–F12");
    await app.keyboard.press("escape");
    expect(app.texts()).toContain("Ctrl + Shift + E");
    await app.press("shortcut-input");
    await app.keyboard.press("ctrl+shift+alt+j");
    expect(app.texts()).toContain("Ctrl + Shift + Alt + J");
    await app.press("shortcut-apply");
    await app.waitFor("已启用 Ctrl + Shift + Alt + J");
    expect(app.storage().panelShortcut).toBe("ctrl+shift+alt+j");
    await app.press("shortcut-input");
    await app.keyboard.press("ctrl+alt+b");
    await app.press("shortcut-apply");
    await app.waitFor("Ctrl + Alt + B 已被占用或系统不支持，请换一个组合");
    expect(app.storage().panelShortcut).toBe("ctrl+shift+alt+j");
  }
  await app.press("shortcut-reset");
  await app.waitFor("已启用 Ctrl + Shift + E");
  expect(app.storage().panelShortcut).toBe("ctrl+shift+e");
  await app.press("font-1.15");
  await app.press("font-1");
  await app.press("default-active");
  await app.press("default-all");
  await app.press("settings-back");
  await app.waitFor("todo-input");
});

test("quick preview, literal input, task details and batch selection", async () => {
  const app = await open("./PanelEntry.tsx", { platform: "windows" });
  await app.type("todo-input", "今天 15:30 项目进展和下一阶段的回归测试计划");
  await app.waitFor("quick-preview");
  await app.press("todo-add");
  await app.press("filter-today");
  await app.waitFor("项目进展和下一阶段的回归测试计划");
  await app.press("batch-open");
  await app.press("batch-select");
  await app.press("batch-open");
  await app.press("batch-select-all");
  await app.press("batch-open");
  await app.waitFor("batch-complete");
  await app.press("batch-exit");
  await app.press("filter-all");
  await app.type("todo-input", "明天 10:30 开会");
  await app.press("quick-literal");
  await app.press("todo-add");
  expect(app.texts()).toContain("明天 10:30 开会");
  await app.press("filter-today");
  await app.keyboard.press("down");
  await app.keyboard.press("enter");
  await app.waitFor("edit-note");
  await app.type("edit-note", "核对实验记录");
  await app.press("edit-important");
  await app.press("edit-save");
  await app.waitFor("核对实验记录");
});

test("local exchange exports, previews and confirms JSON", async () => {
  const app = await open("./PanelEntry.tsx", { platform: "windows" });
  const now = Date.now();
  const payload = JSON.stringify({ format_version: 1, exported_at: now, todos: [], groups: [{
    uuid: "ab5c4693-a836-4560-ba8d-3d9b710fa035", name: "Imported", color: "blue", sort_order: 1024,
    created_at: now, updated_at: now, deleted_at: null,
  }] });
  app.onPick(() => [{ name: "groups.json", data: new TextEncoder().encode(payload) }]);
  await app.press("settings-open");
  await app.scroll("settings-scroll", 1100);
  await app.press("data-export");
  await app.waitUntil(() => app.texts().some(t => t.endsWith(".json")));
  await app.press("data-backup");
  await app.waitUntil(() => app.texts().some(t => t.endsWith(".sqlite3")));
  await app.press("data-import");
  await app.waitFor("data-confirm");
  await app.press("data-confirm");
  await app.waitFor("已合并任务和分组");
  await app.press("data-import");
  await app.waitFor("预览完成，任务和分组均无变更");
});

test("note links handle punctuation, parentheses and unsafe destinations", () => {
  const source = "见[说明](https://example.org/a_(b))，另见（http://example.org/文档?q=1&b=2#top）。";
  const parts = noteParts(source);
  expect(parts.map(p => p.text).join("")).toBe("见说明，另见（http://example.org/文档?q=1&b=2#top）。");
  expect(parts.filter(p => p.href).map(p => p.href).join(" ")).toBe(
    "https://example.org/a_(b) http://example.org/%E6%96%87%E6%A1%A3?q=1&b=2#top");
  expect(noteParts("(https://example.org/a(b)).")[1].href).toBe("https://example.org/a(b)");
  const adjacent = noteParts("https://a.org/p,https://b.org/q;https://c.org/r[读](https://d.org)（说明）");
  expect(adjacent.map(p => p.href || p.text).join("|")).toBe("https://a.org/p|,|https://b.org/q|;|https://c.org/r|https://d.org/|（说明）");
  expect(noteParts("详见https://a.org/?next=https://b.org（说明）")[1].href).toBe("https://a.org/?next=https://b.org");
  expect(noteParts("[文档](https://a.org/p（2）)")[0].href).toBe("https://a.org/p%EF%BC%882%EF%BC%89");
  expect(noteParts("[https://a.org](https://b.org)")[0].text).toBe("https://a.org → b.org");
  for (const raw of ["[坏](https://a.org/p q)", "[坏](https://a.org", "[坏](https://a.org/\tq)",
    "abchttps://a.org", "custom:https://a.org", "https://a\u200b.org"]) {
    expect(noteParts(raw).some(p => p.href)).toBe(false);
  }
  for (const bad of ["javascript:alert(1)", "file:///C:/a", "data:text/plain,test", "https://", "https://a@b.com", "https://a\\b", "https://a:99999"]) {
    const raw = `[不打开](${bad})`;
    expect(noteParts(raw).some(p => p.href)).toBe(false);
    expect(noteParts(raw)[0].text).toBe(raw);
  }
});

test("multiline note keeps raw text and opens only the pressed web link", async () => {
  const app = await open("./PanelEntry.tsx", { platform: "windows" });
  await app.type("todo-input", "检查备注链接");
  await app.press("todo-add");
  await app.press("label:编辑 检查备注链接");
  const first = "[阅读说明](https://example.org/doc_(1))";
  const second = "另见 http://example.org/page，完成。";
  await app.type("edit-note", first);
  await app.keyboard.press("enter");
  await app.type("edit-note", second);
  const raw = `${first}\n${second}`;
  expect(app.value("edit-note")).toBe(raw);
  await app.press("edit-save");
  await app.waitFor("阅读说明");
  expect(app.openedUrls().length).toBe(0);
  await app.press("阅读说明");
  expect(app.openedUrls()[0]).toBe("https://example.org/doc_(1)");
  await app.failOpenUrls("http://example.org/*");
  await app.press("text:http://example.org/page");
  expect(app.openedUrls()[1]).toBe("http://example.org/page");
  await app.waitFor("无法打开链接，请检查默认浏览器");
  await app.waitFor("todo-input");
  await app.press("label:编辑 检查备注链接");
  expect(app.value("edit-note")).toBe(raw);
  await app.clear("edit-note");
  await app.type("edit-note", "长".repeat(1001));
  await app.press("edit-save");
  await app.waitFor("todo-error");
  await app.press("label:编辑 检查备注链接");
  expect(app.value("edit-note")?.length).toBe(1001);
  await app.press("edit-cancel");
  await app.type("todo-input", "保留草稿");
  await app.press("todo-add");
  await app.press("label:编辑 检查备注链接");
  expect(app.value("edit-note")).toBe(raw);
  await app.clear("edit-note");
  await app.press("label:编辑 保留草稿");
  await app.waitFor("请先保存或取消当前编辑");
  await app.press("edit-save");
  const reopened = await open("./PanelEntry.tsx", { platform: "windows" });
  await reopened.press("label:编辑 检查备注链接");
  expect(reopened.value("edit-note")).toBe("");
});

test("group grid keeps controls outside the scrolled list at large font size", async () => {
  const app = await open("./PanelEntry.tsx", { platform: "windows", width: 360, height: 420, storage: { fontScale: "1.3" } });
  await app.press("groups-open");
  const names = ["模型Loop 调优", "HUST", "OBF"];
  for (const name of ["滚动测试", ...names]) {
    await app.type("group-input", name);
    await app.press("group-create");
  }
  // Groups are laid out as a two-column grid: a row shares y, x orders its cells.
  const all = app.layout("group-select-all")!, ungrouped = app.layout("group-select-ungrouped")!;
  expect(Math.abs(all.y - ungrouped.y)).toBeLessThan(1);
  expect(all.x < ungrouped.x).toBe(true);
  const moreBox = (name: string) => app.layout(`label:管理分组 ${name}`)!;
  const earlier = (a: string, b: string) => {
    const boxA = moreBox(a), boxB = moreBox(b);
    const ya = Math.round(boxA.y), yb = Math.round(boxB.y);
    return ya < yb || (ya === yb && boxA.x < boxB.x);
  };
  const cells = ["滚动测试", ...names].map(moreBox);
  expect([...new Set(cells.map(c => Math.round(c.x)))].length).toBe(2);
  expect([...new Set(cells.map(c => Math.round(c.y)))].length <= 3).toBe(true);
  for (let i = 1; i < names.length + 1; i++) {
    expect(earlier(["滚动测试", ...names][i - 1], ["滚动测试", ...names][i])).toBe(true);
  }
  await app.scroll("group-list", 900);
  for (const name of names) {
    const more = `label:管理分组 ${name}`;
    const hit = app.layout(more)!, bounds = app.layout("group-list")!;
    expect(hit.hidden || hit.clipped).toBe(false);
    expect(hit.y >= bounds.y && hit.y + hit.height <= bounds.y + bounds.height).toBe(true);
    expect(hit.x >= bounds.x && hit.x + hit.width <= bounds.x + bounds.width).toBe(true);
    await app.press(more, { position: { x: 2, y: 2 } });
    await app.waitFor(`管理 · ${name}`);
    await app.press(more, { position: { x: 21, y: 29 } });
    await app.waitFor("group-select-all");
    await app.press(more);
    await app.waitFor(`管理 · ${name}`);
    const toolbar = app.layout("group-management")!;
    const list = app.layout("group-list")!;
    // A clipped child can still respond to a test-ID press.
    expect(toolbar.height > 0 && toolbar.y >= 0 && toolbar.y + toolbar.height <= list.y).toBe(true);
    expect(toolbar.clipped || toolbar.hidden).toBe(false);
    for (const label of ["改名", "颜色", "上移", "下移", "删除"]) {
      const control = app.layout(`id:group-management >> text:${label}`)!;
      expect(control.clipped || control.hidden).toBe(false);
      expect(control.x >= toolbar.x && control.x + control.width <= toolbar.x + toolbar.width).toBe(true);
    }
    expect(app.layout(more)!.width).toBe(24);
    await app.press("id:group-management >> text:改名");
    expect(app.value("group-input")).toBe(name);
    await app.press("group-cancel");
  }
  await app.press("id:group-management >> text:颜色");
  await app.press("group-color-blue");
  expect(app.viewStyle("group-dot-OBF")!.backgroundColor).toBe("#72aee7ff");
  const last = () => earlier("HUST", "OBF");
  expect(last()).toBe(true);
  await app.press("id:group-management >> text:上移");
  await app.waitFor("管理 · OBF");
  expect(last()).toBe(false);
  await app.press("id:group-management >> text:下移");
  expect(last()).toBe(true);
  await app.press("id:group-management >> text:删除");
  await app.waitFor("删除 · OBF");
  await app.press("group-cancel-delete");
  await app.press("group-done");
  await app.waitFor("group-select-all");
  expect(app.texts()).toContain("OBF");
  // More than three rows scroll: the last row's controls stay inside the list after scrolling.
  for (const name of ["额外一", "额外二", "额外三", "额外四"]) {
    await app.type("group-input", name);
    await app.press("group-create");
  }
  const cut = app.layout("label:管理分组 额外四")!, top = app.layout("group-list")!;
  expect(cut.hidden || cut.clipped || cut.y + cut.height > top.y + top.height).toBe(true);
  await app.scroll("group-list", 900);
  const bottom = app.layout("label:管理分组 额外四")!, list = app.layout("group-list")!;
  expect(bottom.hidden || bottom.clipped).toBe(false);
  expect(bottom.y >= list.y && bottom.y + bottom.height <= list.y + list.height).toBe(true);
  await app.press("label:管理分组 额外四", { position: { x: 2, y: 2 } });
  await app.waitFor("管理 · 额外四");
  const toolbar = app.layout("group-management")!, after = app.layout("group-list")!;
  expect(toolbar.height > 0 && toolbar.y >= 0 && toolbar.y + toolbar.height <= after.y).toBe(true);
  expect(toolbar.clipped || toolbar.hidden).toBe(false);
  await app.press("group-done");
});

test("memo content helpers parse rich documents, image headers and web links", () => {
  const png = new Uint8Array(24);
  png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  png[16] = 0; png[17] = 0; png[18] = 0x02; png[19] = 0x80;
  png[20] = 0; png[21] = 0; png[22] = 0x01; png[23] = 0xe0;
  expect(imageSize(png, "image/png")).toEqual({ width: 640, height: 480 });
  expect(imageSize(Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x0a, 0x00, 0x14, 0x00]), "image/gif")).toEqual({ width: 10, height: 20 });
  const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x10, 0x00, 0x20, 0x03, 0x01, 0x11, 0x00]);
  expect(imageSize(jpeg, "image/jpeg")).toEqual({ width: 32, height: 16 });
  expect(imageSize(Uint8Array.from([1, 2, 3]), "image/png")).toBe(null);
  expect(fitImage(1000, 600, 320, 420)).toEqual({ width: 320, height: 192 });
  expect(fitImage(100, 600, 320, 420)).toEqual({ width: 70, height: 420 });
  expect(fitImage(100, 50, 320, 420)).toEqual({ width: 100, height: 50 });
  expect(dataUrl("image/png", Uint8Array.from([1, 2, 3]))).toBe("data:image/png;base64,AQID");
  expect(dataUrl("text/plain", Uint8Array.from([1, 2, 3]))).toBe("data:image/png;base64,AQID");
  expect(normalizeWebUrl("example.com/path?x=1#top")).toBe("https://example.com/path?x=1#top");
  expect(normalizeWebUrl("HTTP://Example.com/a")).toBe("http://example.com/a");
  expect(normalizeWebUrl("javascript:alert(1)")).toBe(null);
  expect(normalizeWebUrl("ftp://example.com/a")).toBe(null);
  expect(normalizeWebUrl("hello world")).toBe(null);
  expect(hostOf("https://example.com:8443/a")).toBe("example.com:8443");
  const doc = JSON.stringify({ type: "doc", content: [
    { type: "paragraph", content: [{ type: "text", text: "重点", marks: [{ type: "bold" }] }, { type: "image", attrs: { src: "data:image/png;base64,AAAA" } }] },
    { type: "paragraph", content: [{ type: "text", text: "第二段" }] },
  ] });
  expect(parseMemoDocument(doc).kind).toBe("doc");
  expect(parseMemoDocument("# 普通文本").kind).toBe("markdown");
  expect(memoPreview(doc)).toBe("重点[图片] 第二段");
  expect(memoPreview("# 标题\n\n- 列表 [链接](https://example.com)\n![图](data:image/png;base64,AAA)\n**粗体**")).toBe("标题 列表 链接 [图片] 粗体");
  expect(memoPreview("")).toBe("");
});

test("notes create, edit, group, pin, search, delete and restore", async () => {
  const app = await open("./PanelEntry.tsx", { platform: "windows", width: 400, height: 760 });
  expect(app.layout("progress-bar")).not.toBeNull();
  await app.press("filter-notes");
  expect(app.layout("progress-bar")).not.toBeNull();
  expect(app.texts()).toContain("从第一篇笔记开始");
  expect(app.texts()).toContain("0 篇");
  await app.press("groups-open");
  await app.type("group-input", "笔记测试组");
  await app.press("group-create");
  await app.press("text:笔记测试组");
  expect(app.texts()).toContain("该分组暂无笔记");
  await app.type("memo-input", "周报");
  await app.press("memo-add");
  await app.waitFor("memo-title-1");
  expect(app.value("memo-title-1")).toBe("周报");
  expect(app.texts().some(t => t.includes("笔记 1"))).toBe(true);
  expect(app.texts()).toContain("1 篇");
  const removedTools = ["memo-bold", "memo-italic", "memo-heading", "memo-bullet", "memo-ordered", "memo-quote", "memo-code", "memo-undo", "memo-image", "memo-web"];
  expect(removedTools.every(id => app.layout(id) == null)).toBe(true);
  const editorBox = app.layout("memo-editor-1")!;
  expect(editorBox.height > 100 && editorBox.height < 200).toBe(true);
  await app.type("memo-editor-1", "# 标题\n正文**加粗**");
  expect(app.texts()).toContain("标题");
  expect(app.spanStyle("memo-editor-1 >> text:加粗").fontWeight).toBe(700);
  await app.type("memo-editor-1", " abcd");
  await app.waitFor("已保存");
  await app.press("memo-collapse-1");
  await app.waitFor("memo-open-1");
  expect(app.texts().join("\n")).toContain("正文加粗");
  expect(app.texts().join("\n")).not.toContain("**");
  await app.press("memo-open-1");
  await app.waitFor("memo-editor-1");
  await app.keyboard.press("q");
  const reopenedTexts = app.texts();
  const lastLine = reopenedTexts.findIndex(t => t.includes("正文加粗"));
  expect(lastLine >= 0 && reopenedTexts.slice(lastLine, lastLine + 2).join("").includes("abcdq")).toBe(true);
  await app.type("memo-editor-1", " 未等保存");
  await app.press("memo-collapse-1");
  await app.waitFor("memo-open-1");
  const shown = app.texts().join("\n");
  expect(shown).toContain("未等保存");
  await app.press("memo-open-1");
  await app.waitFor("memo-editor-1");
  await app.type("memo-editor-1", " 切换保存");
  await app.press("filter-all");
  await app.press("filter-notes");
  await app.waitFor("memo-open-1");
  expect(app.texts().join("\n")).toContain("切换保存");
  await app.press("search-toggle");
  await app.type("search-input", "切换保存");
  expect(app.texts()).toContain("1 篇");
  await app.type("search-input", "不存在");
  expect(app.texts()).toContain("没有匹配的笔记");
  await app.press("search-toggle");
  await app.press("memo-pin-1");
  await app.press("memo-delete-1");
  expect(app.texts()).toContain("已删除「周报」");
  expect(app.texts()).toContain("0 篇");
  await app.press("undo-delete");
  await app.waitFor("memo-open-1");
  expect(app.texts()).toContain("1 篇");
  app.dispose();
  const reopened = await open("./PanelEntry.tsx", { platform: "windows" });
  await reopened.press("filter-notes");
  expect(reopened.texts()).toContain("周报");
  await reopened.press("groups-open");
  await reopened.press("text:笔记测试组 >> nth=1");
  expect(reopened.texts()).toContain("周报");
  await reopened.press("move-1");
  await reopened.waitFor("group-select-ungrouped");
  await reopened.press("group-select-ungrouped");
  expect(reopened.texts()).toContain("该分组暂无笔记");
  await reopened.press("groups-open");
  await reopened.press("group-select-all");
  await reopened.waitFor("memo-open-1");
  expect(reopened.texts()).toContain("周报");
});

test("expanded notes keep unrelated rows live through deletion and search", async () => {
  const app = await open("./PanelEntry.tsx", { platform: "windows", width: 400, height: 760, clock: {} });
  await app.press("filter-notes");
  await app.type("memo-input", "ACT-4 first");
  await app.press("memo-add");
  const first = memoId("ACT-4 first");
  await app.waitFor(`memo-editor-${first}`);
  await app.press(`memo-collapse-${first}`);
  await app.type("memo-input", "ACT-4 second");
  await app.press("memo-add");
  const second = memoId("ACT-4 second");
  await app.waitFor(`memo-editor-${second}`);
  await app.type(`memo-title-${second}`, " keep session");
  await app.type(`memo-editor-${second}`, "draft X");
  await app.keyboard.press("shift+left");
  await app.wait(200);
  expect(app.texts()).toContain("保存中…");
  await app.press(`memo-pin-${first}`);
  expect(app.accessibility(`memo-pin-${first}`)?.pressed).toBe("true");
  await app.press(`memo-delete-${first}`);
  expect(app.layout(`memo-open-${first}`)).toBeNull();
  expect(app.layout(`memo-editor-${second}`)).not.toBeNull();
  await app.type(`memo-editor-${second}`, "continued");
  await app.wait(700);
  expect(app.texts()).toContain("已保存");
  expect(app.texts().join("|")).toContain("draft continued");
  await app.press("search-toggle");
  await app.type("search-input", "second");
  expect(app.layout(`memo-editor-${second}`)).not.toBeNull();
  await app.press("search-clear");
  await app.type("search-input", "no matching note");
  expect(app.texts()).toContain("没有匹配的笔记");
  expect(app.layout(`memo-editor-${second}`)).toBeNull();
  expect(app.value("search-input")).toBe("no matching note");
});

test("a failed note save prevents tab changes and keeps the editor mounted", async () => {
  const title = "ACT-4 save failure";
  memoCommand({ op: "memo_add", title, content: "", group_uuid: null });
  const id = memoId(title);
  const app = await open("./PanelEntry.tsx", { platform: "windows", width: 400, height: 760 });
  await app.press("filter-notes");
  await app.press(`memo-open-${id}`);
  await app.type(`memo-title-${id}`, " unsaved draft");
  memoCommand({ op: "memo_delete", id });
  await app.press("filter-all");
  expect(app.layout(`memo-editor-${id}`)).not.toBeNull();
  expect(app.texts()).toContain("保存失败，请重试");
  expect(app.texts()).toContain("笔记");
  expect(app.value(`memo-title-${id}`)).toContain("unsaved draft");
});

test("note autosave keeps the editor session and pending local UI", async () => {
  const app = await open("./PanelEntry.tsx", { platform: "windows", width: 400, height: 760 });
  await app.press("filter-notes");
  // Earlier tests in this file share the SQLite file and leave one note behind.
  if (app.layout("memo-open-1") != null) {
    await app.press("memo-delete-1");
    await app.waitFor("undo-delete");
  }
  await app.type("memo-input", "自动保存");
  await app.press("memo-add");
  await app.waitFor("label:收起笔记");
  await app.type("label:笔记内容", "第一段");
  await app.waitFor("已保存");

  await app.type("label:笔记内容", " 继续输入");
  await app.waitFor("已保存");
  expect(app.texts().join("|")).toContain("第一段 继续输入");
  await app.type("label:笔记内容", " 最后");
  await app.press("label:收起笔记");
  await app.waitUntil(() => app.layout("label:收起笔记") == null);
  expect(app.texts().join("|")).toContain("第一段 继续输入 最后");

  app.dispose();
  const reopened = await open("./PanelEntry.tsx", { platform: "windows" });
  await reopened.press("filter-notes");
  expect(reopened.texts().join("|")).toContain("第一段 继续输入 最后");
});

test("newly created note after pinned expanded note stays immediately editable", async () => {
  const app = await open("./PanelEntry.tsx", { platform: "windows", width: 400, height: 760 });
  await app.press("filter-notes");
  await app.type("memo-input", "Pinned memo");
  await app.press("memo-add");
  const pinnedId = memoId("Pinned memo");
  await app.waitFor(`memo-editor-${pinnedId}`);
  await app.press(`memo-pin-${pinnedId}`);
  await app.type("memo-input", "Fresh memo");
  await app.press("memo-add");
  const freshId = memoId("Fresh memo");
  await app.waitFor(`memo-editor-${freshId}`);
  await app.type(`memo-editor-${freshId}`, "即时可编辑");
  await app.waitFor("已保存");
  expect(app.texts().join("|")).toContain("即时可编辑");
  await app.press(`memo-collapse-${freshId}`);
  await app.waitFor(`memo-open-${freshId}`);
  expect(app.texts().join("|")).toContain("即时可编辑");
});

test("drag handle reorders tasks with a preview, insertion marker and persistence", async () => {
  const app = await open("./PanelEntry.tsx", { platform: "windows" });
  await app.type("todo-input", "DragAlpha");
  await app.press("todo-add");
  await app.type("todo-input", "DragBeta");
  await app.press("todo-add");
  await app.type("todo-input", "DragGamma");
  await app.press("todo-add");
  expect(app.texts().indexOf("DragGamma")).toBeLessThan(app.texts().indexOf("DragBeta"));
  expect(app.texts().indexOf("DragBeta")).toBeLessThan(app.texts().indexOf("DragAlpha"));
  const alpha = todoIdFor(app, "DragAlpha"), beta = todoIdFor(app, "DragBeta"), gamma = todoIdFor(app, "DragGamma");
  expect(app.count(`drag-${alpha}`)).toBe(1);
  expect(app.count(`drag-${beta}`)).toBe(1);
  expect(app.count(`drag-${gamma}`)).toBe(1);

  await app.dragAndHold(`drag-${gamma}`, { y: 70 });
  await app.waitUntil(() => app.layout("drag-marker") !== null);
  expect(app.texts().filter(title => title === "DragGamma").length).toBe(2);
  expect(app.viewStyle(`todo-${gamma}`)!.effectiveOpacity).toBeLessThan(0.9);
  const marker = app.layout("drag-marker")!, betaBox = app.layout(`todo-${beta}`)!;
  expect(Math.round(marker.y)).toBe(Math.round(betaBox.y + betaBox.height));
  await app.drop();
  await app.waitUntil(() => app.layout("drag-marker") === null);
  await app.waitUntil(() => app.texts().indexOf("DragBeta") < app.texts().indexOf("DragGamma"));
  expect(app.texts().indexOf("DragGamma")).toBeLessThan(app.texts().indexOf("DragAlpha"));
  expect(app.viewStyle(`todo-${gamma}`)!.effectiveOpacity).toBe(1);

  app.dispose();
  const reopened = await open("./PanelEntry.tsx", { platform: "windows" });
  expect(reopened.texts().indexOf("DragBeta")).toBeLessThan(reopened.texts().indexOf("DragGamma"));
  expect(reopened.texts().indexOf("DragGamma")).toBeLessThan(reopened.texts().indexOf("DragAlpha"));
});

test("dropping on a row's handle inserts before it from either direction", async () => {
  const app = await open("./PanelEntry.tsx", { platform: "windows" });
  for (const title of ["HandleAlpha", "HandleBeta", "HandleGamma"]) {
    await app.type("todo-input", title);
    await app.press("todo-add");
  }
  const alpha = todoIdFor(app, "HandleAlpha"), beta = todoIdFor(app, "HandleBeta"), gamma = todoIdFor(app, "HandleGamma");

  // From the row below: the line should sit above Gamma, not snap to its bottom half.
  await app.dragAndHold(`drag-${alpha}`, `drag-${gamma}`);
  await app.waitUntil(() => app.layout("drag-marker") !== null);
  expect(app.layout("drag-marker")!.y).toBeLessThan(app.layout(`todo-${gamma}`)!.y);
  await app.drop();
  await app.waitUntil(() => app.layout("drag-marker") === null);
  await app.waitUntil(() => app.texts().indexOf("HandleAlpha") < app.texts().indexOf("HandleGamma"));
  expect(app.texts().indexOf("HandleGamma")).toBeLessThan(app.texts().indexOf("HandleBeta"));

  // From the row above: same rule when approaching Beta's handle downwards.
  await app.dragAndHold(`drag-${alpha}`, `drag-${beta}`);
  await app.waitUntil(() => app.layout("drag-marker") !== null);
  expect(app.layout("drag-marker")!.y).toBeLessThan(app.layout(`todo-${beta}`)!.y);
  await app.drop();
  await app.waitUntil(() => app.layout("drag-marker") === null);
  await app.waitUntil(() => app.texts().indexOf("HandleAlpha") < app.texts().indexOf("HandleBeta"));
  expect(app.texts().indexOf("HandleGamma")).toBeLessThan(app.texts().indexOf("HandleAlpha"));
  app.dispose();
});

test("dropping over a target row's own controls still reorders atomically", async () => {
  const app = await open("./PanelEntry.tsx", { platform: "windows" });
  for (const title of ["CtrlAlpha", "CtrlBeta", "CtrlGamma"]) {
    await app.type("todo-input", title);
    await app.press("todo-add");
  }
  const alpha = todoIdFor(app, "CtrlAlpha"), beta = todoIdFor(app, "CtrlBeta"), gamma = todoIdFor(app, "CtrlGamma");

  // Onto the pin button: the whole row must still take the drop, before Gamma.
  await app.dragAndHold(`drag-${alpha}`, `pin-${gamma}`);
  await app.waitUntil(() => app.layout("drag-marker") !== null);
  expect(app.layout("drag-marker")!.y).toBeLessThan(app.layout(`todo-${gamma}`)!.y);
  await app.drop();
  await app.waitUntil(() => app.layout("drag-marker") === null);
  await app.waitUntil(() => app.texts().indexOf("CtrlAlpha") < app.texts().indexOf("CtrlGamma"));
  expect(app.texts().indexOf("CtrlGamma")).toBeLessThan(app.texts().indexOf("CtrlBeta"));
  expect(app.viewStyle(`todo-${alpha}`)!.effectiveOpacity).toBe(1);

  // Onto the title button: same outcome, and the previous drag is fully settled first.
  await app.dragAndHold(`drag-${beta}`, `edit-${gamma}`);
  await app.waitUntil(() => app.layout("drag-marker") !== null);
  expect(app.layout("drag-marker")!.y).toBeLessThan(app.layout(`todo-${gamma}`)!.y);
  await app.drop();
  await app.waitUntil(() => app.layout("drag-marker") === null);
  await app.waitUntil(() => app.texts().indexOf("CtrlBeta") < app.texts().indexOf("CtrlGamma"));
  expect(app.texts().indexOf("CtrlAlpha")).toBeLessThan(app.texts().indexOf("CtrlBeta"));
  expect(app.viewStyle(`todo-${beta}`)!.effectiveOpacity).toBe(1);
  app.dispose();
});

test("escape cancels a held drag and keeps the original order", async () => {
  const app = await open("./PanelEntry.tsx", { platform: "windows" });
  await app.type("todo-input", "DragFirst");
  await app.press("todo-add");
  await app.type("todo-input", "DragSecond");
  await app.press("todo-add");
  expect(app.texts().indexOf("DragSecond")).toBeLessThan(app.texts().indexOf("DragFirst"));
  const second = todoIdFor(app, "DragSecond");
  await app.dragAndHold(`drag-${second}`, { y: 70 });
  await app.waitUntil(() => app.layout("drag-marker") !== null);
  await app.keyboard.press("escape");
  await app.waitUntil(() => app.layout("drag-marker") === null);
  await app.waitUntil(() => app.viewStyle(`todo-${second}`)!.effectiveOpacity === 1);
  expect(app.texts().indexOf("DragSecond")).toBeLessThan(app.texts().indexOf("DragFirst"));
});

test("drag stays inside its pinned group", async () => {
  const app = await open("./PanelEntry.tsx", { platform: "windows" });
  await app.type("todo-input", "DragPinned");
  await app.press("todo-add");
  await app.type("todo-input", "DragActive");
  await app.press("todo-add");
  expect(app.texts().indexOf("DragActive")).toBeLessThan(app.texts().indexOf("DragPinned"));
  const pinned = todoIdFor(app, "DragPinned"), active = todoIdFor(app, "DragActive");
  await app.press(`pin-${pinned}`);
  expect(app.texts().indexOf("DragPinned")).toBeLessThan(app.texts().indexOf("DragActive"));
  await app.drag(`drag-${active}`, { y: -70 });
  await app.wait(250);
  expect(app.texts().indexOf("DragPinned")).toBeLessThan(app.texts().indexOf("DragActive"));
});

test("reordering a scrolled list keeps its scroll offset and mounted cells", async () => {
  const app = await open("./PanelEntry.tsx", { platform: "windows", width: 400, height: 360 });
  const entries: { id: number; title: string }[] = [];
  for (let i = 0; i < 18; i++) {
    const title = `ScrollTask${String(i).padStart(2, "0")}`;
    await app.type("todo-input", title);
    await app.press("todo-add");
    entries.push({ id: todoIdFor(app, title), title });
  }
  await app.scroll("todo-list", 420);
  await app.wait(50);
  const list = app.layout("todo-list")!;
  const mounted = () => entries
    .map(entry => ({ id: entry.id, box: app.layout(`todo-${entry.id}`) }))
    .filter((row): row is { id: number; box: NonNullable<ReturnType<App["layout"]>> } => row.box !== null)
    .sort((a, b) => a.box.y - b.box.y);
  const before = mounted();
  expect(before.length > 3).toBe(true);
  const inside = before.filter(row => row.box.y >= list.y && row.box.y + row.box.height <= list.y + list.height);
  expect(inside.length >= 2).toBe(true);
  const source = inside[0], target = inside[1];
  const sourceIndex = before.findIndex(row => row.id === source.id);
  const anchorAbove = before[sourceIndex - 1], anchorBelow = before[before.indexOf(target) + 1];
  // The list is scrolled down: the newest row is not at the viewport top and the visible
  // row starts below the top of the list content.
  expect(source.box.y > list.y).toBe(true);
  expect(before[0].id).not.toBe(entries[17].id);
  const sourceHandle = app.layout(`drag-${source.id}`)!;
  const targetCard = app.layout(`todo-${target.id}`)!;
  const by = {
    x: Math.round(targetCard.x + targetCard.width / 2 - (sourceHandle.x + sourceHandle.width / 2)),
    y: Math.round(targetCard.y + 40 - (sourceHandle.y + sourceHandle.height / 2)),
  };
  const workBefore = app.workCounts();

  // Swap two rows inside the viewport. Rows outside the moved span (above and below) must
  // keep their pixel positions, proving the list kept its scroll offset instead of remounting.
  await app.dragAndHold(`drag-${source.id}`, by);
  await app.waitUntil(() => app.layout("drag-marker") !== null);
  expect(app.layout("drag-marker")!.y).toBeGreaterThan(targetCard.y + targetCard.height / 2);
  await app.drop();
  await app.waitUntil(() => app.layout("drag-marker") === null);
  await app.waitUntil(() => {
    const box = app.layout(`todo-${source.id}`);
    return box !== null && Math.abs(box.y - target.box.y) <= 1;
  });
  expect(Math.abs(app.layout(`todo-${target.id}`)!.y - source.box.y) <= 1).toBe(true);
  expect(Math.abs(app.layout(`todo-${anchorAbove.id}`)!.y - anchorAbove.box.y) <= 1).toBe(true);
  expect(Math.abs(app.layout(`todo-${anchorBelow.id}`)!.y - anchorBelow.box.y) <= 1).toBe(true);
  const newest = app.layout(`todo-${entries[17].id}`);
  expect(newest === null || newest.y < list.y - 10).toBe(true);
  // A remount sends every cell through mount again; a stable reorder only recycles a few rows.
  expect(app.workCounts().mountItems - workBefore.mountItems).toBeLessThan(400);
  app.dispose();
});

test("losing window focus or app activity cancels a drag without committing", async () => {
  const app = await open("./PanelEntry.tsx", { platform: "windows" });
  for (const title of ["BlurAlpha", "BlurBeta", "BlurGamma"]) {
    await app.type("todo-input", title);
    await app.press("todo-add");
  }
  const alpha = todoIdFor(app, "BlurAlpha"), beta = todoIdFor(app, "BlurBeta"), gamma = todoIdFor(app, "BlurGamma");
  const order = () => ["BlurGamma", "BlurBeta", "BlurAlpha"].map(title => app.texts().indexOf(title));
  const before = order();
  await app.dragAndHold(`drag-${alpha}`, `todo-${beta}`);
  await app.waitUntil(() => app.layout("drag-marker") !== null);
  expect(app.viewStyle(`todo-${alpha}`)!.effectiveOpacity).toBeLessThan(0.9);
  await app.setLifecycle("inactive");
  await app.waitUntil(() => app.layout("drag-marker") === null);
  await app.waitUntil(() => app.viewStyle(`todo-${alpha}`)!.effectiveOpacity === 1);
  expect(app.viewStyle(`todo-${alpha}`)!.borderColors![0]).toBe("#ede5d6ff");
  expect(app.viewStyle(`todo-${alpha}`)!.backgroundColor).toBe("#ffffffff");
  expect(order()).toEqual(before);
  await app.setLifecycle("active");
  await app.drop();
  await app.wait(150);
  expect(app.layout("drag-marker")).toBe(null);
  expect(order()).toEqual(before);
  expect(app.viewStyle(`todo-${alpha}`)!.effectiveOpacity).toBe(1);
  app.dispose();
});

test("leave grace and watchdog timeout clear stale drag visuals without writing", async () => {
  const app = await open("./PanelEntry.tsx", { platform: "windows", width: 400, height: 560, clock: {} });
  for (const title of ["WaitGamma", "WaitBeta", "WaitAlpha"]) {
    await app.type("todo-input", title);
    await app.press("todo-add");
  }
  const alpha = todoIdFor(app, "WaitAlpha"), beta = todoIdFor(app, "WaitBeta"), gamma = todoIdFor(app, "WaitGamma");
  const order = () => ["WaitGamma", "WaitBeta", "WaitAlpha"].map(title => app.texts().indexOf(title));
  const before = order();

  // The pointer crosses rows then leaves the drop area while still held: only DragLeave is
  // delivered, and its grace timer must cancel the drag.
  await app.dragAndHold(`drag-${alpha}`, { y: -220 });
  await app.wait(100);
  expect(app.layout("drag-marker")).toBe(null);
  expect(app.viewStyle(`todo-${alpha}`)!.effectiveOpacity).toBe(1);
  expect(order()).toEqual(before);
  await app.drop();
  await app.wait(50);
  expect(order()).toEqual(before);

  // A drag whose drop never arrives must still settle after the bounded watchdog.
  await app.dragAndHold(`drag-${gamma}`, `todo-${beta}`);
  await app.waitUntil(() => app.layout("drag-marker") !== null);
  await app.wait(DRAG_WATCHDOG_MS + 1);
  await app.waitUntil(() => app.layout("drag-marker") === null);
  expect(app.viewStyle(`todo-${gamma}`)!.effectiveOpacity).toBe(1);
  expect(app.viewStyle(`todo-${gamma}`)!.borderColors![0]).toBe("#ede5d6ff");
  expect(order()).toEqual(before);
  await app.drop();
  await app.wait(50);
  expect(order()).toEqual(before);
  app.dispose();
});

test("dropping at the source position has no insertion feedback or reorder write", async () => {
  const app = await open("./PanelEntry.tsx", { platform: "windows" });
  await app.type("todo-input", "HomeFirst");
  await app.press("todo-add");
  await app.type("todo-input", "HomeSecond");
  await app.press("todo-add");
  expect(app.texts().indexOf("HomeSecond")).toBeLessThan(app.texts().indexOf("HomeFirst"));
  const first = todoIdFor(app, "HomeFirst"), second = todoIdFor(app, "HomeSecond");
  const source = app.layout(`todo-${second}`)!;
  const sourceHandle = app.layout(`drag-${second}`)!;
  await app.dragAndHold(`drag-${second}`, { y: source.y - sourceHandle.y });
  await app.waitUntil(() => app.viewStyle(`todo-${second}`)!.effectiveOpacity < 0.9);
  await app.wait(80);
  expect(app.layout("drag-marker")).toBe(null);
  expect(app.count("drag-target")).toBe(0);
  const workBefore = app.workCounts();
  await app.drop();
  await app.waitUntil(() => app.layout("drag-marker") === null);
  await app.wait(100);
  expect(app.count("drag-target")).toBe(0);
  expect(app.viewStyle(`todo-${second}`)!.effectiveOpacity).toBe(1);
  expect(app.texts().indexOf("HomeSecond")).toBeLessThan(app.texts().indexOf("HomeFirst"));
  const delta = app.workCounts();
  expect(delta.ops - workBefore.ops).toBeLessThan(120);
  expect(delta.commits - workBefore.commits).toBeLessThan(3);
  app.dispose();
});

test("drag pipeline work stays bounded across pointer frames and drop", async () => {
  const app = await open("./PanelEntry.tsx", { platform: "windows", width: 400, height: 700 });
  // Earlier tests share the database and leave tasks behind; filter to a fresh group so the
  // measured list size stays deterministic across full-suite and single-test runs.
  await app.press("groups-open");
  await app.type("group-input", "性能隔离组");
  await app.press("group-create");
  await app.press("text:性能隔离组");
  const entries: { id: number; title: string }[] = [];
  for (let i = 0; i < 14; i++) {
    const title = `PerfLoop${String(i).padStart(2, "0")}`;
    await app.type("todo-input", title);
    await app.press("todo-add");
    entries.push({ id: todoIdFor(app, title), title });
  }
  // One row with a long wrapped note exercises measured, taller rows during the drag.
  const noted = entries[11];
  await app.press(`edit-${noted.id}`);
  await app.type("edit-note", "备注".repeat(60));
  await app.press("edit-save");
  await app.waitFor(`todo-${noted.id}`);
  const list = app.layout("todo-list")!;
  const mounted = entries
    .map(entry => ({ ...entry, box: app.layout(`todo-${entry.id}`) }))
    .filter((row): row is { id: number; title: string; box: NonNullable<ReturnType<App["layout"]>> } =>
      row.box !== null && row.box.y >= list.y && row.box.y + row.box.height <= list.y + list.height)
    .sort((a, b) => a.box.y - b.box.y);
  expect(mounted.length >= 2).toBe(true);
  const source = mounted[0];
  const handle = app.layout(`drag-${source.id}`)!;
  expect(handle.y + handle.height / 2 + 240 < list.y + list.height).toBe(true);

  const base = app.workCounts();
  await app.dragAndHold(`drag-${source.id}`, { y: 240 });
  await app.waitUntil(() => app.layout("drag-marker") !== null);
  const over = app.workCounts();
  const overDelta = {
    ops: over.ops - base.ops, commits: over.commits - base.commits,
    mountItems: over.mountItems - base.mountItems, layouts: over.layouts - base.layouts,
  };
  // Pointer frames only move visuals; the task order stays untouched until the drop.
  expect(app.layout(`todo-${source.id}`)!.y).toBe(source.box.y);
  const beforeDrop = app.workCounts();
  await app.drop();
  await app.waitUntil(() => app.layout("drag-marker") === null);
  await app.wait(240);
  const settled = app.workCounts();
  const dropDelta = {
    ops: settled.ops - beforeDrop.ops, commits: settled.commits - beforeDrop.commits,
    mountItems: settled.mountItems - beforeDrop.mountItems, layouts: settled.layouts - beforeDrop.layouts,
  };
  // The database is shared with earlier tests, so one reorder write updates every task in the
  // store even though only this group is on screen. Keep budgets bounded for that full store.
  expect(overDelta.ops).toBeLessThan(240);
  expect(overDelta.commits).toBeLessThan(90);
  expect(overDelta.mountItems).toBeLessThan(240);
  expect(overDelta.layouts).toBeLessThan(140);
  expect(dropDelta.ops).toBeLessThan(600);
  expect(dropDelta.commits).toBeLessThanOrEqual(4);
  expect(dropDelta.mountItems).toBeLessThan(140);
  expect(app.layout(`todo-${source.id}`)!.y).toBeGreaterThan(source.box.y);
  expect(app.count("drag-target")).toBe(0);
  app.dispose();
});

test("drag affordance and target feedback stay clear at narrow large-font layout", async () => {
  const app = await open("./PanelEntry.tsx", { platform: "windows", width: 360, height: 520, storage: { fontScale: "1.3" } });
  for (const title of ["VisualAlpha", "VisualBeta"]) {
    await app.type("todo-input", title);
    await app.press("todo-add");
  }
  const alpha = todoIdFor(app, "VisualAlpha"), beta = todoIdFor(app, "VisualBeta");
  const handle = app.layout(`drag-${alpha}`)!;
  expect(handle.width).toBe(22);
  expect(handle.height).toBe(36);
  expect(handle.hidden || handle.clipped).toBe(false);
  expect(app.accessibility(`drag-${alpha}`)!.description).toBe("按住拖动调整任务顺序");
  expect(app.count("drag-preview")).toBe(0);
  expect(app.count("drag-target")).toBe(0);
  expect(app.count("drag-marker")).toBe(0);

  await app.dragAndHold(`drag-${alpha}`, `todo-${beta}`);
  await app.waitUntil(() => app.layout("drag-marker") !== null);
  const preview = app.layout("drag-preview")!;
  expect(preview.width).toBe(168);
  expect(preview.height).toBe(34);
  expect(preview.hidden || preview.clipped).toBe(false);
  expect(app.texts().filter(text => text === "VisualAlpha").length).toBe(2);
  expect(app.viewStyle("drag-preview")!.boxShadow).toBeUndefined();
  const shadow = app.layout("drag-preview-shadow")!;
  expect(shadow.width).toBe(168);
  expect(shadow.height).toBe(34);
  expect(shadow.y).toBe(preview.y + 2);
  expect(app.viewStyle("drag-preview-shadow")!.backgroundColor).toBe("#50360626");
  expect(app.viewStyle("drag-preview")!.borderColors![0]).toBe("#df9713ff");
  expect(app.count("drag-target")).toBe(1);
  expect(app.viewStyle("drag-target")!.borderColors![0]).toBe("#e7c466ff");
  expect(app.viewStyle("drag-target")!.backgroundColor).toBe("#ffea9a33");
  const marker = app.layout("drag-marker")!, targetCard = app.layout(`todo-${beta}`)!;
  expect(marker.height).toBe(4);
  expect(marker.y).toBeLessThan(targetCard.y);
  expect(app.viewStyle("drag-marker")!.backgroundColor).toBe("#c47b00ff");
  expect(app.viewStyle(`todo-${alpha}`)!.effectiveOpacity).toBeLessThan(0.9);
  expect(app.viewStyle(`todo-${alpha}`)!.borderColors![0]).toBe("#df9713ff");
  expect(app.viewStyle(`todo-${beta}`)!.effectiveOpacity).toBe(1);

  await app.drop();
  await app.waitUntil(() => app.layout("drag-marker") === null);
  await app.waitUntil(() => app.texts().indexOf("VisualAlpha") < app.texts().indexOf("VisualBeta"));
  expect(app.count("drag-marker")).toBe(0);
  expect(app.count("drag-target")).toBe(0);
  expect(app.count("drag-preview")).toBe(0);
  expect(app.texts().filter(text => text === "VisualAlpha").length).toBe(1);
  expect(app.viewStyle(`todo-${alpha}`)!.effectiveOpacity).toBe(1);
  expect(app.viewStyle(`todo-${alpha}`)!.borderColors![0]).toBe("#ede5d6ff");
  expect(app.viewStyle(`todo-${beta}`)!.effectiveOpacity).toBe(1);
  app.dispose();
});

test("drag preview keeps tracking the pointer across the panel bottom edge", async () => {
  const app = await open("./PanelEntry.tsx", { platform: "windows", width: 400, height: 420 });
  await app.press("groups-open");
  await app.type("group-input", "预览边缘组");
  await app.press("group-create");
  await app.press("text:预览边缘组");
  for (const title of ["PreviewEdgeA", "PreviewEdgeB", "PreviewEdgeC", "PreviewEdgeD"]) {
    await app.type("todo-input", title);
    await app.press("todo-add");
  }
  const id = todoIdFor(app, "PreviewEdgeA");
  const box = app.layout(`todo-${id}`)!, handle = app.layout(`drag-${id}`)!;
  const order = () => ["PreviewEdgeA", "PreviewEdgeB", "PreviewEdgeC", "PreviewEdgeD"]
    .map(title => app.texts().indexOf(title));
  const before = order();
  const center = handle.y + handle.height / 2;
  // NSH flips an overlay from below to above the pointer once less than its own height
  // remains below it. Cross that boundary while staying inside the source row: the preview
  // must move by the pointer delta instead of jumping by its height.
  const threshold = 420 - 34;
  const y1 = threshold - 1, y2 = threshold + 1;
  expect(y1 >= box.y && y2 <= box.y + box.height).toBe(true);
  expect(Math.abs(y1 - center) > 4 && Math.abs(y2 - center) > 4).toBe(true);

  await app.dragAndHold(`drag-${id}`, { y: y1 - center });
  await app.wait(40);
  const first = app.layout("drag-preview")!;
  expect(first.hidden || first.clipped).toBe(false);
  await app.drop();
  await app.waitUntil(() => app.layout("drag-preview") === null);
  await app.wait(80);

  await app.dragAndHold(`drag-${id}`, { y: y2 - center });
  await app.wait(40);
  const second = app.layout("drag-preview")!;
  expect(second.hidden || second.clipped).toBe(false);
  expect(Math.abs((second.y - first.y) - (y2 - y1))).toBeLessThanOrEqual(1);
  await app.drop();
  await app.waitUntil(() => app.layout("drag-preview") === null);
  expect(order()).toEqual(before);
  app.dispose();
});

test("theme settings preserve task drafts, scroll and isolate the hidden panel", async () => {
  const app = await open("./PanelEntry.tsx", { platform: "windows", width: 400, height: 760 });
  for (let index = 0; index < 22; index++) {
    await app.type("todo-input", `theme row ${index}`);
    await app.press("todo-add");
  }
  await app.type("todo-input", "未提交的草稿");
  await app.scroll("todo-list", 350);
  let before: { testID: string; y: number } | undefined;
  for (let id = 1; id < 100; id++) {
    const testID = `todo-${id}`;
    const box = app.layout(testID);
    if (box && !box.clipped && box.y > 0) { before = { testID, y: box.y }; break; }
  }
  expect(before != null).toBe(true);
  if (!before) throw new Error("expected a visible task after scrolling");
  await app.press("settings-open");
  expect(app.accessibility("todo-add")).toBeNull();
  expect(app.shows("todo-input")).toBe(false);
  await expect(app.press("todo-add")).rejects.toThrow();
  await app.keyboard.press("enter");
  await app.press("theme-moss");
  await app.press("mode-dark");
  await app.press("settings-back");
  expect(app.value("todo-input")).toBe("未提交的草稿");
  expect(app.layout(before.testID)?.y).toBe(before.y);
  const edit = before.testID.replace("todo-", "edit-");
  await app.press(edit);
  await app.clear("edit-input");
  await app.type("edit-input", "尚未保存的修改");
  await app.press("settings-open");
  await app.press("theme-mist");
  await app.press("settings-back");
  expect(app.value("edit-input")).toBe("尚未保存的修改");
});

test("theme changes keep memo selection, undo and autosave session", async () => {
  const app = await open("./PanelEntry.tsx", { platform: "windows", width: 400, height: 760, clock: {} });
  await app.press("filter-notes");
  await app.type("memo-input", "主题回归笔记");
  await app.press("memo-add");
  await app.waitFor("label:笔记内容");
  await app.type("label:笔记内容", "第一段 abcd");
  await app.keyboard.press("shift+left");
  await app.keyboard.press("shift+left");
  await app.press("settings-open");
  await app.press("theme-mist");
  await app.press("mode-dark");
  await app.wait(700);
  await app.press("settings-back");
  // Typing replaces the selection retained by the original editor session.
  await app.type("label:笔记内容", "X");
  expect(app.texts().join("|")).toContain("第一段 abX");
  expect(app.spanStyle("text:第一段 abX").color).toBe(rgba(palettes.mist.dark.foreground));
  await app.keyboard.press("mod+z");
  expect(app.texts().join("|")).toContain("第一段 abcd");
  await app.type("label:笔记内容", "Y");
  await app.wait(700);
  await app.type("label:笔记内容", " 继续输入");
  await app.wait(700);
  expect(app.texts().join("|")).toContain("第一段 abY 继续输入");
  await app.press("label:收起笔记");
  expect(app.texts().join("|")).toContain("第一段 abY 继续输入");
});

test("window display mode helpers map levels, workspaces and blur behavior", () => {
  expect(windowLevelFor("popup", "windows")).toBe("floating");
  expect(windowLevelFor("pinned", "windows")).toBe("floating");
  expect(windowLevelFor("widget", "windows")).toBe("desktopIcon");
  expect(windowLevelFor("widget", "web")).toBe("floating");
  expect(windowWorkspacesFor("popup", "windows")).toBe("current");
  expect(windowWorkspacesFor("pinned", "windows")).toBe("current");
  expect(windowWorkspacesFor("widget", "windows")).toBe("all");
  expect(windowWorkspacesFor("widget", "linux")).toBe("current");
  expect(autoHideOnBlur("popup")).toBe(true);
  expect(autoHideOnBlur("pinned")).toBe(false);
  expect(autoHideOnBlur("widget")).toBe(false);
  expect(supportsWidgetMode("windows")).toBe(true);
  expect(supportsWidgetMode("macos")).toBe(true);
  expect(supportsWidgetMode("linux")).toBe(false);
  expect(supportsWidgetMode("web")).toBe(false);
});

test("window display mode persists and preserves bounds and task draft", async () => {
  const bounds = { origin: { x: 48, y: 72 }, size: { width: 420, height: 540 } };
  const app = await open("./App.tsx", {
    platform: "windows",
    width: 1024,
    height: 768,
    storage: { panelBounds: JSON.stringify(bounds), windowMode: "pinned" },
  });
  await app.reopen();
  const initialBounds = app.window("main").state()?.bounds;
  await app.type("todo-input", "切换模式保留草稿");
  await app.press("settings-open");
  expect(app.accessibility("window-mode-pinned")?.selected).toBe(true);
  expect(app.texts().join("|")).toContain("普通应用窗口之上");

  await app.press("window-mode-widget");
  expect(app.accessibility("window-mode-widget")?.selected).toBe(true);
  expect(app.texts().join("|")).toContain("Win+D");
  expect(app.window("main").state()?.bounds).toEqual(initialBounds);
  expect(app.storage().windowMode).toBe("widget");

  await app.press("window-mode-popup");
  expect(app.accessibility("window-mode-popup")?.selected).toBe(true);
  expect(app.texts().join("|")).toContain("失焦");
  expect(app.window("main").state()?.bounds).toEqual(initialBounds);
  expect(app.storage().windowMode).toBe("popup");

  await app.press("settings-back");
  expect(app.value("todo-input")).toBe("切换模式保留草稿");
  app.dispose();

  const reopened = await open("./App.tsx", {
    platform: "windows",
    width: 1024,
    height: 768,
    storage: { panelBounds: JSON.stringify(bounds), windowMode: "widget" },
  });
  await reopened.reopen();
  await reopened.press("settings-open");
  expect(reopened.accessibility("window-mode-widget")?.selected).toBe(true);
  reopened.dispose();

  const invalid = await open("./App.tsx", {
    platform: "windows",
    width: 1024,
    height: 768,
    storage: { panelBounds: JSON.stringify(bounds), windowMode: "broken" },
  });
  await invalid.reopen();
  await invalid.press("settings-open");
  expect(invalid.accessibility("window-mode-popup")?.selected).toBe(true);
  expect(invalid.texts().join("|")).toContain("无效");
});

test("unsupported platform hides desktop widget window mode", async () => {
  const app = await open("./PanelEntry.tsx", { platform: "web", width: 420, height: 760 });
  await app.press("settings-open");
  expect(app.accessibility("window-mode-widget")).toBeNull();
  expect(app.accessibility("window-mode-pinned")).not.toBeNull();
  expect(app.texts().join("|")).toContain("暂不支持桌面小组件");
});

test("notes workspace pop-out, edit, sidebar toggle, mutex and close-flush", async () => {
  const app = await open("./PanelEntry.tsx", { platform: "windows", width: 1024, height: 768, clock: {} });
  await app.press("filter-notes");
  await app.type("memo-input", "超展开工作区测试");
  await app.press("memo-add");
  const firstId = memoId("超展开工作区测试");
  await app.waitFor(`memo-editor-${firstId}`);
  await app.type("label:笔记内容", "内联草稿");

  // Pop out before the 600ms debounce finishes: inline draft must flush and collapse.
  await app.press(`memo-popout-${firstId}`);
  await app.waitFor(`ws-memo-editor-${firstId}`);
  expect(app.windowIds()).toContain("notes-workspace");
  expect(app.window("notes-workspace").state()?.visible).toBe(true);
  expect(app.count(`memo-editor-${firstId}`)).toBe(0);
  expect(memoPreview(memoCommand({ op: "memos" }).find(m => m.id === firstId)?.content)).toContain("内联草稿");

  // Continue editing in the workspace window and create a second note from the sidebar.
  await app.type("label:独立窗口笔记内容", " 独立窗口续写");
  await app.press("ws-memo-add");
  await app.waitUntil(() => memoPreview(memoCommand({ op: "memos" }).find(m => m.id === firstId)?.content).includes("独立窗口续写"));
  const allAfterAdd = memoCommand({ op: "memos" });
  const secondId = allAfterAdd.reduce((max, item) => Math.max(max, item.id), 0);
  expect(secondId).toBeGreaterThan(firstId);
  await app.waitFor(`ws-memo-title-${secondId}`);
  await app.type(`ws-memo-title-${secondId}`, "独立窗口新建笔记");
  await app.type("label:独立窗口笔记内容", "第二篇内容");

  // Toggle sidebar visibility.
  expect(app.shows("ws-sidebar")).toBe(true);
  await app.press("ws-sidebar-toggle");
  expect(app.shows("ws-sidebar")).toBe(false);
  await app.press("ws-sidebar-toggle");
  expect(app.shows("ws-sidebar")).toBe(true);

  // Single-editor mutex: clicking a memo in the main panel switches the workspace instead of opening an inline editor.
  await app.press(`memo-open-${firstId}`);
  await app.waitFor(`ws-memo-editor-${firstId}`);
  expect(app.count(`memo-editor-${firstId}`)).toBe(0);
  expect(memoCommand({ op: "memos" }).find(m => m.id === secondId)?.title).toBe("独立窗口新建笔记");

  // Close-flush protection: closing immediately after typing persists unsaved content.
  await app.type("label:独立窗口笔记内容", " 关闭前落盘");
  await app.window("notes-workspace").pressClose();
  expect(app.windowIds()).not.toContain("notes-workspace");
  expect(memoPreview(memoCommand({ op: "memos" }).find(m => m.id === firstId)?.content)).toContain("关闭前落盘");
  app.dispose();
});

test("notes workspace restores saved bounds from storage and opens from notes tab", async () => {
  const wsBounds = { origin: { x: 80, y: 60 }, size: { width: 820, height: 600 } };
  const app = await open("./App.tsx", {
    platform: "windows",
    width: 1280,
    height: 800,
    storage: { notesWindowBounds: JSON.stringify(wsBounds) },
  });
  expect(app.windowIds().length).toBe(0);
  await app.reopen();
  await app.press("filter-notes");
  await app.press("memo-workspace-open");
  await app.waitFor("memo-workspace");
  expect(app.windowIds()).toContain("notes-workspace");
  expect(app.window("notes-workspace").state()?.bounds).toEqual(wsBounds);
  await app.window("notes-workspace").pressClose();
  expect(app.windowIds()).not.toContain("notes-workspace");
  app.dispose();
});
