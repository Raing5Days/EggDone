import { signal } from "nsh";
import { checkForUpdate, promptForUpdate, shellInfo } from "nsh/updater";
import { Todos } from "eggdone-native";

// Keep the operation alive when the settings page unmounts.
export const checkingUpdate = signal(false);
export const updateStatus = signal("");
export const updateError = signal("");

export function appVersion(): string | null {
  try {
    return typeof shellInfo === "function" ? (shellInfo()?.version ?? null) : null;
  } catch {
    return null;
  }
}

export async function checkUpdate() {
  if (checkingUpdate()) return;
  checkingUpdate.set(true);
  updateError.set("");
  updateStatus.set("");
  try {
    // NSH resolves its prompt promise before the download window closes.
    const window = JSON.parse(Todos.desktop(JSON.stringify({ op: "focusUpdate" }))) as { open?: boolean };
    if (window.open) return;
    const available = await checkForUpdate({ locale: "zh-CN" });
    if (!available) {
      const version = appVersion();
      updateStatus.set(version ? `当前已是最新版本（v${version}）` : "当前已是最新版本");
      return;
    }
    updateStatus.set(`发现新版本 v${available.version}，已打开更新窗口`);
    await promptForUpdate({ quiet: false, locale: "zh-CN" });
  } catch {
    updateError.set("无法检查更新，请稍后重试");
  } finally {
    checkingUpdate.set(false);
  }
}
