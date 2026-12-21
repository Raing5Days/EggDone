import type { Theme } from "nsh";
import type { ThemeId } from "./types";

export const themeOptions = [
  { id: "egg", label: "蛋黄" },
  { id: "moss", label: "苔绿" },
  { id: "mist", label: "雾蓝" },
] as const;

export const eggLight = {
  background: "#FFFBF2", foreground: "#392F21", card: "#FFFFFF", "card-foreground": "#392F21",
  popover: "#FFFCF2F5", "popover-foreground": "#392F21", border: "#EDE5D6", input: "#BEB29E",
  primary: "#FFCA42", "primary-foreground": "#392F21", secondary: "#FFF2CF", "secondary-foreground": "#392F21",
  muted: "#F8F5EE", "muted-foreground": "#796F60", accent: "#FFE9A8", "accent-foreground": "#392F21",
  destructive: "#AD392B", ring: "#AF7500",
  "eg-placeholder": "#796F60", "eg-hover": "#FFEDBD", "eg-primary-hover": "#FFBD23",
  "eg-accent-ink": "#704800", "eg-egg-border": "#EFDFB6", "eg-button-hover": "#FFE6A0", "eg-focus": "#E2A316",
  "eg-subtle": "#FFF0C2", "eg-subtle-hover": "#FFF4D6", "eg-danger-bg": "#FFEAE2", "eg-danger-ink": "#993D27",
  "eg-danger-hover": "#FFE9E2", "eg-danger-icon": "#B55946", "eg-control-border": "#EADCC1", "eg-field-border": "#EACB78",
  "eg-icon": "#8A7A62", "eg-pin-hover": "#FFE8A0", "eg-editor-toolbar": "#F6EEDD", "eg-editor-hover": "#FFE8B2",
  "eg-selected-border": "#E0CD9E", "eg-pin-line": "#ECE0C8", "eg-date-selected": "#E9AB21", "eg-disabled": "#B6AE9F",
  "eg-popup": "#FFFCF2DE",
  "eg-field": "#FFFDF8", "eg-popup-border": "#E9DCC3", "eg-shadow": "#50360624",
  "eg-drag-shadow": "#50360626", "eg-drag-border": "#DF9713", "eg-drag-target-border": "#E7C466",
  "eg-drag-target": "#FFEA9A33", "eg-drag-marker": "#C47B00", "eg-selected": "#FFF0BF",
  "eg-pinned": "#FFF6D9", "eg-pinned-border": "#F2D587", "eg-pinned-expanded": "#FFF9EA",
  "eg-pin": "#FFE395", "eg-progress": "#F3EAD5", "eg-completed": "#796F60",
  "eg-switch-off": "#DCD6CA", "eg-thumb": "#FFFFFF", "eg-note-text": "#695F51",
  "eg-editor": "#FFFEFA", "eg-editor-border": "#E8DECC", "eg-quote-border": "#B58A20",
  "eg-code-bg": "#F5F0E4", "eg-code-ink": "#8A4517", "eg-link": "#1B6CB5",
  "eg-toast": "#392F21", "eg-toast-ink": "#FFFFFF", "eg-toast-action": "#FFCA42",
  "eg-group-yellow": "#FFCA42", "eg-group-green": "#79C39C", "eg-group-blue": "#72AEE7",
  "eg-group-peach": "#EF9979", "eg-group-lavender": "#B19ADD", "eg-group-gray": "#A3A6AB",
};
export type ThemeColor = keyof typeof eggLight;
export type Palette = Record<ThemeColor, string>;

declare module "nsh" {
  interface Tokens extends Palette {}
}

const eggDark: Palette = {
  ...eggLight,
  background: "#211E19", foreground: "#F3EBDB", card: "#2C2821", "card-foreground": "#F3EBDB",
  popover: "#332D24F5", "popover-foreground": "#F3EBDB", border: "#51483A", input: "#9A8B73",
  primary: "#EFC15A", "primary-foreground": "#30230B", secondary: "#3D3322", "secondary-foreground": "#F3EBDB",
  muted: "#332E26", "muted-foreground": "#C0B5A3", accent: "#594620", "accent-foreground": "#F3EBDB",
  destructive: "#FFAA99", ring: "#EFC15A",
  "eg-placeholder": "#B9AE9B", "eg-hover": "#4C3E27", "eg-primary-hover": "#F8CF76",
  "eg-accent-ink": "#F2CB78", "eg-egg-border": "#79613A", "eg-button-hover": "#5A4727", "eg-focus": "#EFC15A",
  "eg-subtle": "#403520", "eg-subtle-hover": "#383126", "eg-danger-bg": "#4D2B27", "eg-danger-ink": "#FFB4A4",
  "eg-danger-hover": "#60332D", "eg-danger-icon": "#F0A08B", "eg-control-border": "#665944", "eg-field-border": "#877044",
  "eg-icon": "#B9AE9B", "eg-pin-hover": "#6A542B", "eg-editor-toolbar": "#3B3328", "eg-editor-hover": "#554124",
  "eg-selected-border": "#79613A", "eg-pin-line": "#514632", "eg-date-selected": "#EFC15A", "eg-disabled": "#8C806C",
  "eg-popup": "#332D24DE",
  "eg-field": "#26231E", "eg-popup-border": "#665944", "eg-shadow": "#08060470",
  "eg-drag-shadow": "#08060470", "eg-drag-border": "#EFC15A", "eg-drag-target-border": "#CBA75D",
  "eg-drag-target": "#EFC15A26", "eg-drag-marker": "#F3C563", "eg-selected": "#514124",
  "eg-pinned": "#3A3121", "eg-pinned-border": "#79613A", "eg-pinned-expanded": "#352E23",
  "eg-pin": "#594620", "eg-progress": "#4C4232", "eg-completed": "#B4A895",
  "eg-switch-off": "#655B4A", "eg-thumb": "#FFFBF2", "eg-note-text": "#D0C5B2",
  "eg-editor": "#26231E", "eg-editor-border": "#5C503D", "eg-quote-border": "#CBA75D",
  "eg-code-bg": "#383126", "eg-code-ink": "#F0BA8B", "eg-link": "#90C8FF",
  "eg-toast": "#E9DFC9", "eg-toast-ink": "#302719", "eg-toast-action": "#684600",
  "eg-group-yellow": "#EFC15A", "eg-group-green": "#88CEA6", "eg-group-blue": "#8DBFF0",
  "eg-group-peach": "#F0AB90", "eg-group-lavender": "#C2ADEB", "eg-group-gray": "#B1B5BC",
};

const mossLight: Palette = {
  ...eggLight,
  background: "#F4F8F1", foreground: "#253728", card: "#FFFFFF", "card-foreground": "#253728",
  popover: "#F6FAF3F5", "popover-foreground": "#253728", border: "#D9E4D6", input: "#A0B49B",
  primary: "#A5CF8D", "primary-foreground": "#20321C", secondary: "#E4EFDC", "secondary-foreground": "#253728",
  muted: "#EDF2E9", "muted-foreground": "#5C7059", accent: "#D3E8C5", "accent-foreground": "#253728",
  ring: "#4C773A", "eg-placeholder": "#5C7059", "eg-hover": "#DCECCE", "eg-primary-hover": "#94C777",
  "eg-accent-ink": "#3E642E", "eg-subtle-hover": "#EDF5E6", "eg-control-border": "#CBDCC4",
  "eg-field-border": "#ABC59C", "eg-field": "#F9FCF7", "eg-popup-border": "#C4D6BB",
  "eg-shadow": "#21371A24", "eg-drag-shadow": "#21371A26", "eg-drag-border": "#628A4C",
  "eg-drag-target-border": "#8AAF73", "eg-drag-target": "#A5CF8D33", "eg-drag-marker": "#4B7435",
  "eg-selected": "#D9EACD", "eg-pinned": "#EDF5E6", "eg-pinned-border": "#BFD5AF",
  "eg-pinned-expanded": "#F4F9F0", "eg-pin": "#CFE3C0", "eg-progress": "#DCE7D5",
  "eg-completed": "#5C7059", "eg-switch-off": "#CBD6C5", "eg-note-text": "#4E634B",
  "eg-editor": "#FCFEFA", "eg-editor-border": "#D2DFCA", "eg-quote-border": "#789B60",
  "eg-code-bg": "#EBF2E5", "eg-toast": "#253728", "eg-toast-action": "#C2E5AC",
  "eg-egg-border": "#C4D6BB", "eg-button-hover": "#D3E8C5", "eg-focus": "#4C773A",
  "eg-subtle": "#E4EFDC", "eg-icon": "#5C7059", "eg-pin-hover": "#BCD9A7",
  "eg-editor-toolbar": "#E7EFDF", "eg-editor-hover": "#D3E8C5", "eg-selected-border": "#A2BF90",
  "eg-pin-line": "#D9E4D6", "eg-date-selected": "#A5CF8D", "eg-disabled": "#9BAA95", "eg-popup": "#F6FAF3DE",
  "eg-code-ink": "#3E642E",
};
const mossDark: Palette = {
  ...eggDark,
  background: "#1B231C", foreground: "#E6F0DF", card: "#263028", "card-foreground": "#E6F0DF",
  popover: "#2C382DF5", "popover-foreground": "#E6F0DF", border: "#445847", input: "#879D85",
  primary: "#A6D18E", "primary-foreground": "#20321C", secondary: "#30432E", "secondary-foreground": "#E6F0DF",
  muted: "#2D382E", "muted-foreground": "#B0C3AA", accent: "#3E5835", "accent-foreground": "#E6F0DF",
  ring: "#A6D18E", "eg-placeholder": "#B0C3AA", "eg-hover": "#3A5035", "eg-primary-hover": "#BDE5A7",
  "eg-accent-ink": "#BDE2A7", "eg-subtle-hover": "#303E30", "eg-control-border": "#536B50",
  "eg-field-border": "#688961", "eg-field": "#212A22", "eg-popup-border": "#536B50",
  "eg-drag-border": "#A6D18E", "eg-drag-target-border": "#8FB875", "eg-drag-target": "#A6D18E26",
  "eg-drag-marker": "#BDE2A7", "eg-selected": "#3A5032", "eg-pinned": "#2C3C29",
  "eg-pinned-border": "#5F8052", "eg-pinned-expanded": "#293628", "eg-pin": "#3E5835",
  "eg-progress": "#3E503B", "eg-completed": "#A6BAA0", "eg-switch-off": "#52694E",
  "eg-note-text": "#C4D6BA", "eg-editor": "#212A22", "eg-editor-border": "#4D6648",
  "eg-quote-border": "#8FB875", "eg-code-bg": "#303E30", "eg-toast": "#DFEDD5",
  "eg-toast-ink": "#253728", "eg-toast-action": "#3E642E",
  "eg-egg-border": "#5F8052", "eg-button-hover": "#3E5835", "eg-focus": "#A6D18E",
  "eg-subtle": "#30432E", "eg-icon": "#B0C3AA", "eg-pin-hover": "#4E6A41",
  "eg-editor-toolbar": "#30402F", "eg-editor-hover": "#3E5835", "eg-selected-border": "#5F8052",
  "eg-pin-line": "#445847", "eg-date-selected": "#A6D18E", "eg-disabled": "#7C9075", "eg-popup": "#2C382DDE",
  "eg-code-ink": "#BDE2A7",
};
const mistLight: Palette = {
  ...eggLight,
  background: "#F2F7FB", foreground: "#27394C", card: "#FFFFFF", "card-foreground": "#27394C",
  popover: "#F5F9FDF5", "popover-foreground": "#27394C", border: "#D8E3EE", input: "#9DB2C8",
  primary: "#A4CAED", "primary-foreground": "#20384F", secondary: "#E0EDF8", "secondary-foreground": "#27394C",
  muted: "#EAF0F6", "muted-foreground": "#566A80", accent: "#CCE1F4", "accent-foreground": "#27394C",
  ring: "#456F98", "eg-placeholder": "#566A80", "eg-hover": "#D5E7F6", "eg-primary-hover": "#91BDE5",
  "eg-accent-ink": "#3C6387", "eg-subtle-hover": "#EBF3FA", "eg-control-border": "#C7D8E9",
  "eg-field-border": "#ADC6DF", "eg-field": "#F9FCFE", "eg-popup-border": "#C3D5E7",
  "eg-shadow": "#1D385324", "eg-drag-shadow": "#1D385326", "eg-drag-border": "#5D86B0",
  "eg-drag-target-border": "#86ADD1", "eg-drag-target": "#A4CAED33", "eg-drag-marker": "#416C98",
  "eg-selected": "#D4E6F5", "eg-pinned": "#EAF3FC", "eg-pinned-border": "#BFD7ED",
  "eg-pinned-expanded": "#F2F7FD", "eg-pin": "#CCE1F4", "eg-progress": "#DAE6F1",
  "eg-completed": "#566A80", "eg-switch-off": "#C7D4E1", "eg-note-text": "#52677E",
  "eg-editor": "#FBFDFF", "eg-editor-border": "#CDDDEB", "eg-quote-border": "#7C9FBF",
  "eg-code-bg": "#EAF1F8", "eg-toast": "#27394C", "eg-toast-action": "#BDDEFC",
  "eg-egg-border": "#C3D5E7", "eg-button-hover": "#CCE1F4", "eg-focus": "#456F98",
  "eg-subtle": "#E0EDF8", "eg-icon": "#566A80", "eg-pin-hover": "#B5D4F0",
  "eg-editor-toolbar": "#E3EDF6", "eg-editor-hover": "#CCE1F4", "eg-selected-border": "#9FBDD9",
  "eg-pin-line": "#D8E3EE", "eg-date-selected": "#A4CAED", "eg-disabled": "#9BAAB9", "eg-popup": "#F5F9FDDE",
  "eg-code-ink": "#3C6387",
};
const mistDark: Palette = {
  ...eggDark,
  background: "#1B222B", foreground: "#E3EDF7", card: "#262F3B", "card-foreground": "#E3EDF7",
  popover: "#2D3845F5", "popover-foreground": "#E3EDF7", border: "#45586D", input: "#879FB8",
  primary: "#9FC7ED", "primary-foreground": "#20384F", secondary: "#2E4055", "secondary-foreground": "#E3EDF7",
  muted: "#2D3846", "muted-foreground": "#AFBED0", accent: "#3A526D", "accent-foreground": "#E3EDF7",
  ring: "#9FC7ED", "eg-placeholder": "#AFBED0", "eg-hover": "#354C65", "eg-primary-hover": "#B8DAFA",
  "eg-accent-ink": "#B2D4F4", "eg-subtle-hover": "#303F50", "eg-control-border": "#526C88",
  "eg-field-border": "#6789AB", "eg-field": "#212B37", "eg-popup-border": "#526C88",
  "eg-drag-border": "#9FC7ED", "eg-drag-target-border": "#85ADD5", "eg-drag-target": "#9FC7ED26",
  "eg-drag-marker": "#B2D4F4", "eg-selected": "#364D66", "eg-pinned": "#2B3B50",
  "eg-pinned-border": "#5C7DA0", "eg-pinned-expanded": "#29374A", "eg-pin": "#3A526D",
  "eg-progress": "#3C5068", "eg-completed": "#A7B8CD", "eg-switch-off": "#506783",
  "eg-note-text": "#C3D2E4", "eg-editor": "#212B37", "eg-editor-border": "#4D6884",
  "eg-quote-border": "#85ADD5", "eg-code-bg": "#303F50", "eg-toast": "#DDE9F5",
  "eg-toast-ink": "#27394C", "eg-toast-action": "#3C6387",
  "eg-egg-border": "#5C7DA0", "eg-button-hover": "#3A526D", "eg-focus": "#9FC7ED",
  "eg-subtle": "#2E4055", "eg-icon": "#AFBED0", "eg-pin-hover": "#476585",
  "eg-editor-toolbar": "#2F4054", "eg-editor-hover": "#3A526D", "eg-selected-border": "#5C7DA0",
  "eg-pin-line": "#45586D", "eg-date-selected": "#9FC7ED", "eg-disabled": "#778FA9", "eg-popup": "#2D3845DE",
  "eg-code-ink": "#B2D4F4",
};

export const palettes: Record<ThemeId, { light: Palette; dark: Palette }> = {
  egg: { light: eggLight, dark: eggDark }, moss: { light: mossLight, dark: mossDark }, mist: { light: mistLight, dark: mistDark },
};
export function themeFor(id: ThemeId): Theme {
  return { cssVars: palettes[id] };
}
