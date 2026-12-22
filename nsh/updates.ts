import { signal } from "nsh";
import { promptForUpdate } from "nsh/updater";
import { Todos } from "eggdone-native";

// Keep the operation alive when the settings page unmounts.
export const checkingUpdate = signal(false);
export const updateError = signal("");

export async function checkUpdate() {
  if (checkingUpdate()) return;
  checkingUpdate.set(true);
  updateError.set("");
  try {
    // NSH resolves its prompt promise before the download window closes.
    const window = JSON.parse(Todos.desktop(JSON.stringify({ op: "focusUpdate" }))) as { open?: boolean };
    if (!window.open) await promptForUpdate({ quiet: false, locale: "zh-CN" });
  } catch {
    updateError.set("无法检查更新，请稍后重试");
  } finally {
    checkingUpdate.set(false);
  }
}
