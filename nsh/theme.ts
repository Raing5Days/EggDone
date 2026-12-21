import { setColorScheme, setTheme, signal, Storage, token } from "nsh";
import type { ThemeId, ThemeMode } from "./types";
import { themeFor, type ThemeColor } from "./themes";
import { createThemePreferences } from "./themePreferences";

export const activeTheme = signal<ThemeId>("egg");
export const selectedMode = signal<ThemeMode>("light");
export const themeError = signal("");

// Install the complete default palette before any component asks for a token.
setTheme(themeFor("egg"));
setColorScheme("light");
const preferences = createThemePreferences({
  read: key => Storage.getItem(key),
  write: (key, value) => Storage.setItem(key, value),
  applyTheme: id => {
    setTheme(themeFor(id));
    activeTheme.set(id);
  },
  applyMode: mode => {
    setColorScheme(mode);
    selectedMode.set(mode);
  },
  onError: message => themeError.set(message),
});

export const themeReady = preferences.ready;
export const chooseTheme = preferences.chooseTheme;
export const chooseMode = preferences.chooseMode;

export function color(name: ThemeColor): string {
  return token(name);
}
