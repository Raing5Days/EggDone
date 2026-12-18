import { expect, open, test } from "nsh/test";
import { noteParts } from "./noteLinks";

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
  await reopened.drag("edit-2", { y: 55 });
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

test("settings expose only available preferences and reject unconfirmed HTTP", async () => {
  const app = await open("./PanelEntry.tsx", { platform: "windows" });
  await app.press("settings-open");
  expect(app.texts()).toContain("字号");
  expect(app.texts()).toContain("默认筛选");
  expect(app.texts()).toContain("今天");
  expect(/专注|便签|附件|四象限/.test(app.texts().join(""))).toBe(false);
  expect(app.texts()).toContain("显示 / 隐藏面板快捷键");
  await app.waitUntil(() => !app.texts().includes("正在注册快捷键…"));
  expect(app.texts()).toContain("Ctrl + Shift + E");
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
  await app.waitUntil(() => app.texts().includes("请先填写并保存同步配置"));
  await app.scroll("settings-scroll", 140);
  await app.type("sync-bucket", "eggdone-test");
  await app.scroll("settings-scroll", 600);
  await app.press("sync-save");
  await app.waitFor("同步配置已保存");
  await app.scroll("settings-scroll", -600);
  await app.type("sync-endpoint", "http://127.0.0.1:9000");
  await app.scroll("settings-scroll", 600);
  await app.press("sync-save");
  expect(app.texts().join("").includes("请确认允许 HTTP")).toBe(true);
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
