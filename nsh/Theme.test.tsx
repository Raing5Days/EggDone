import { expect, open, test, type App } from "nsh/test";
import { palettes, themeOptions } from "./themes";
import type { Palette } from "./themes";
import { createThemePreferences } from "./themePreferences";

const rgba = (value: string) => value.toLowerCase() + (value.length === 7 ? "ff" : "");
const background = (app: App) => app.viewStyle("theme-probe")?.backgroundColor;

function luminance(hex: string) {
  const channels = [1, 3, 5].map(start => {
    const value = parseInt(hex.slice(start, start + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}
function contrast(a: string, b: string) {
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

test("theme palettes meet AA text contrast across surfaces", () => {
  const pairs: [keyof Palette, keyof Palette][] = [
    ["foreground", "background"], ["card-foreground", "card"], ["primary-foreground", "primary"],
    ["primary-foreground", "eg-primary-hover"], ["primary-foreground", "eg-date-selected"],
    ["secondary-foreground", "secondary"], ["accent-foreground", "accent"],
    ["muted-foreground", "background"], ["muted-foreground", "card"], ["muted-foreground", "muted"],
    ["eg-placeholder", "eg-field"], ["eg-placeholder", "eg-editor"], ["eg-completed", "card"],
    ["eg-note-text", "eg-editor"], ["eg-code-ink", "eg-code-bg"], ["eg-link", "eg-editor"],
    ["destructive", "card"], ["destructive", "eg-danger-bg"], ["eg-danger-ink", "eg-danger-bg"],
    ["eg-accent-ink", "eg-pin"], ["eg-toast-ink", "eg-toast"], ["eg-toast-action", "eg-toast"],
  ];
  for (const option of themeOptions) {
    for (const mode of ["light", "dark"] as const) {
      const palette = palettes[option.id][mode];
      for (const [ink, surface] of pairs) {
        if (contrast(palette[ink], palette[surface]) < 4.5) {
          throw new Error(`${option.id} ${mode} ${ink}/${surface} contrast ${contrast(palette[ink], palette[surface]).toFixed(2)}`);
        }
      }
    }
  }
});

test("theme presets switch live, follow system and restore after restart", async () => {
  const app = await open("./fixtures/ThemeEntry.tsx", { colorScheme: "dark" });
  expect(background(app)).toBe(rgba(palettes.egg.light.background));
  for (const option of themeOptions) {
    await app.press(`theme-${option.id}`);
    expect(app.accessibility(`theme-${option.id}`)?.pressed).toBe("true");
    for (const mode of ["dark", "light"] as const) {
      await app.press(`mode-${mode}`);
      expect(background(app)).toBe(rgba(palettes[option.id][mode].background));
      expect(app.accessibility(`mode-${mode}`)?.pressed).toBe("true");
    }
  }
  await app.press("mode-system");
  expect(background(app)).toBe(rgba(palettes.mist.dark.background));
  await app.setColorScheme("light");
  expect(background(app)).toBe(rgba(palettes.mist.light.background));
  await app.setColorScheme("dark");
  expect(background(app)).toBe(rgba(palettes.mist.dark.background));
  await app.press("mode-light");
  await app.setColorScheme("light");
  await app.setColorScheme("dark");
  expect(background(app)).toBe(rgba(palettes.mist.light.background));
  await app.waitUntil(() => app.storage().themeId === "mist" && app.storage().colorScheme === "light");
  const storage = app.storage();
  app.dispose();
  const reopened = await open("./fixtures/ThemeEntry.tsx", { storage, colorScheme: "dark" });
  expect(background(reopened)).toBe(rgba(palettes.mist.light.background));
});

test("theme invalid preference fields fall back independently", async () => {
  const badTheme = await open("./fixtures/ThemeEntry.tsx", { storage: { themeId: "unknown", colorScheme: "dark" } });
  expect(background(badTheme)).toBe(rgba(palettes.egg.dark.background));
  const badMode = await open("./fixtures/ThemeEntry.tsx", { storage: { themeId: "moss", colorScheme: "unknown" } });
  expect(background(badMode)).toBe(rgba(palettes.moss.light.background));
});

test("theme slow reads do not overwrite newer independent choices", async () => {
  let releaseTheme: ((value: string) => void) | undefined;
  let releaseMode: ((value: string) => void) | undefined;
  const writes: Record<string, string> = {};
  let chosenTheme = "egg", chosenMode = "light";
  const preferences = createThemePreferences({
    read: key => new Promise<string>(resolve => { if (key === "themeId") releaseTheme = resolve; else releaseMode = resolve; }),
    write: async (key, value) => { writes[key] = value; },
    applyTheme: id => { chosenTheme = id; },
    applyMode: mode => { chosenMode = mode; },
    onError: () => {},
  });
  preferences.chooseTheme("mist");
  releaseTheme!("moss");
  releaseMode!("dark");
  await preferences.ready;
  await preferences.saved();
  expect(chosenTheme).toBe("mist");
  expect(chosenMode).toBe("dark");
  expect(writes).toEqual({ themeId: "mist", colorScheme: "dark" });
});

test("theme read failure preserves the other valid field", async () => {
  const app = await open("./fixtures/ThemeEntry.tsx", { modules: { nsh: {
    "Storage.getItem": (key: string) => {
      if (key === "themeId") throw new Error("read unavailable");
      return key === "colorScheme" ? "dark" : null;
    },
  } } });
  expect(background(app)).toBe(rgba(palettes.egg.dark.background));
  expect(app.texts()).toContain("无法读取部分外观偏好，已使用默认值");
});

test("theme rapid writes stay ordered and retry failed preferences", async () => {
  const writes: Record<string, string> = {};
  let fail = true, inFlight = 0, maxInFlight = 0, message = "";
  const preferences = createThemePreferences({
    read: async () => null,
    write: async (key, value) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        if (fail) throw new Error("write unavailable");
        await Promise.resolve();
        writes[key] = value;
      } finally { inFlight--; }
    },
    applyTheme: () => {}, applyMode: () => {},
    onError: value => { message = value; },
  });
  await preferences.ready;
  preferences.chooseTheme("moss");
  await preferences.saved();
  expect(message).toBe("外观偏好未保存，本次仍然生效");
  fail = false;
  preferences.chooseMode("dark");
  await preferences.saved();
  expect(writes).toEqual({ themeId: "moss", colorScheme: "dark" });
  preferences.chooseTheme("egg");
  preferences.chooseTheme("mist");
  preferences.chooseMode("system");
  await preferences.saved();
  expect(writes).toEqual({ themeId: "mist", colorScheme: "system" });
  expect(maxInFlight).toBe(1);
  expect(message).toBe("");
});
