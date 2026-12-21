import type { ThemeId, ThemeMode } from "./types";

type ThemePreferences = {
  read: (key: string) => Promise<string | null>;
  write: (key: string, value: string) => Promise<void>;
  applyTheme: (id: ThemeId) => void;
  applyMode: (mode: ThemeMode) => void;
  onError: (message: string) => void;
};

const isThemeId = (value: string | null): value is ThemeId => value === "egg" || value === "moss" || value === "mist";
const isThemeMode = (value: string | null): value is ThemeMode => value === "light" || value === "dark" || value === "system";

export function createThemePreferences(options: ThemePreferences) {
  let theme: ThemeId = "egg";
  let mode: ThemeMode = "light";
  let themeChanged = false;
  let modeChanged = false;
  let writeSerial = Promise.resolve();
  let pendingWrites = 0;
  let writeFailed = false;

  async function read(key: string) {
    try {
      return await options.read(key);
    } catch {
      options.onError("无法读取部分外观偏好，已使用默认值");
      return null;
    }
  }
  const ready = Promise.all([read("themeId"), read("colorScheme")]).then(([id, savedMode]) => {
    if (!themeChanged && isThemeId(id)) options.applyTheme(theme = id);
    if (!modeChanged && isThemeMode(savedMode)) options.applyMode(mode = savedMode);
  });

  function persist() {
    if (pendingWrites++ === 0) writeFailed = false;
    writeSerial = writeSerial.then(async () => {
      await ready;
      // Retry both fields so a successful choice also repairs an earlier failed write.
      const entries = [["themeId", theme], ["colorScheme", mode]] as const;
      let failed = false;
      for (const [key, value] of entries) {
        try {
          await options.write(key, value);
        } catch {
          failed = true;
        }
      }
      writeFailed = failed;
      if (--pendingWrites === 0) options.onError(writeFailed ? "外观偏好未保存，本次仍然生效" : "");
    });
  }

  return {
    ready,
    saved: () => writeSerial,
    chooseTheme(id: ThemeId) {
      themeChanged = true;
      options.applyTheme(theme = id);
      persist();
    },
    chooseMode(value: ThemeMode) {
      modeChanged = true;
      options.applyMode(mode = value);
      persist();
    },
  };
}
