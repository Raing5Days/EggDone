import { expect, open, test } from "nsh/test";

function pendingPrompt() {
  let finish = () => {};
  let fail = (_error: Error) => {};
  let calls = 0;
  return {
    prompt() {
      calls++;
      return new Promise<void>((resolve, reject) => { finish = resolve; fail = reject; });
    },
    calls: () => calls,
    finish: () => finish(),
    fail: () => fail(new Error("Update service unavailable")),
  };
}

test("update check blocks repeated presses across settings remounts and allows retry", async () => {
  const prompt = pendingPrompt();
  const app = await open("./PanelEntry.tsx", {
    platform: "windows",
    modules: { "nsh/updater": { promptForUpdate: prompt.prompt } },
  });
  await app.press("settings-open");
  const first = app.press("sync-check-update");
  await app.waitUntil(() => prompt.calls() === 1);
  expect(app.enabled("sync-check-update")).toBe(false);
  expect(app.texts()).toContain("正在检查…");
  await expect(app.press("sync-check-update")).rejects.toMatchObject({ code: "ERR_NSH_TEST_DISABLED" });
  const back = app.press("settings-back");
  await app.waitUntil(() => !app.shows("settings"));
  const reopen = app.press("settings-open");
  await app.waitUntil(() => app.shows("sync-check-update"));
  expect(app.enabled("sync-check-update")).toBe(false);
  expect(prompt.calls()).toBe(1);
  prompt.finish();
  await Promise.all([first, back, reopen]);
  await app.waitUntil(() => app.enabled("sync-check-update"));
  expect(app.texts()).toContain("检查更新");
  const retry = app.press("sync-check-update");
  await app.waitUntil(() => prompt.calls() === 2);
  prompt.finish();
  await retry;
  await app.waitUntil(() => app.enabled("sync-check-update"));
});

test("update check releases its state after an unexpected rejection", async () => {
  const prompt = pendingPrompt();
  const app = await open("./PanelEntry.tsx", {
    platform: "windows",
    modules: { "nsh/updater": { promptForUpdate: prompt.prompt } },
  });
  await app.press("settings-open");
  const first = app.press("sync-check-update");
  await app.waitUntil(() => prompt.calls() === 1);
  prompt.fail();
  await first;
  await app.waitFor("无法检查更新，请稍后重试");
  await app.waitUntil(() => app.enabled("sync-check-update"));
  const retry = app.press("sync-check-update");
  await app.waitUntil(() => prompt.calls() === 2);
  expect(app.texts()).not.toContain("无法检查更新，请稍后重试");
  prompt.finish();
  await retry;
  await app.waitUntil(() => app.enabled("sync-check-update"));
});

test("update check focuses an existing native updater without another request", async () => {
  let checks = 0;
  const app = await open("./PanelEntry.tsx", {
    platform: "windows",
    modules: {
      "nsh/updater": { promptForUpdate: () => { checks++; } },
      "eggdone-native": { "Todos.desktop": JSON.stringify({ open: true }) },
    },
  });
  await app.press("settings-open");
  await app.press("sync-check-update");
  expect(checks).toBe(0);
  await app.waitUntil(() => app.enabled("sync-check-update"));
});
