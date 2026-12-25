/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BreezeThemes — Solid-surface, zero-blur theme engine porting Breeze's 5 palettes
 * (github, ocean-slate, tokyo-night, nord, rose-pine) onto Firefox 162 native chrome
 * and dynamic content stylesheets (about:newtab, about:home, about:reader).
 *
 * Anti-Zen Guarantees:
 *  - Pure solid/clean alpha-flat surfaces (zero backdrop-filter, zero Mica).
 *  - WeakMap window registry + AbortController cleanup (zero ghost windows).
 */

export const DEFAULT_THEME_ID = "github";

export const BREEZE_THEMES = Object.freeze({
  github: Object.freeze({
    id: "github",
    name: "GitHub",
    description: "Clean Primer canvas, deep slate sidebar, and GitHub blue accents",
    preview: Object.freeze({
      dark: Object.freeze(["#010409", "#0d1117", "#2f81f7"]),
      light: Object.freeze(["#f6f8fa", "#ffffff", "#0969da"]),
    }),
    light: Object.freeze({
      ground: "#ffffff",
      ink: "#1f2328",
      muted: "#656d76",
      faint: "#afb8c1",
      hairline: "#d0d7de",
      wash: "rgba(175, 184, 193, 0.20)",
      hover: "rgba(175, 184, 193, 0.14)",
      tile: "#f6f8fa",
      frame: "#f6f8fa",
      sidebarBg: "#f6f8fa",
      urlBg: "#ffffff",
      cardBg: "#ffffff",
      cardBorder: "#d0d7de",
      tabActiveBg: "#ffffff",
      stageBorder: "#d0d7de",
      stageShadow: "0 2px 8px rgba(31, 35, 40, 0.06), 0 1px 2px rgba(31, 35, 40, 0.04)",
      floatShadow: "0 8px 24px rgba(31, 35, 40, 0.14), 0 1px 3px rgba(31, 35, 40, 0.08)",
      accent: "#0969da",
      accentInk: "#ffffff",
      accentSoft: "rgba(9, 105, 218, 0.14)",
      safe: "#1a7f37",
      unsafe: "#9a6700",
      danger: "#cf222e",
      toastBg: "#ffffff",
      toastBorder: "#d0d7de",
      toastShadow: "0 8px 24px rgba(31, 35, 40, 0.14), 0 2px 6px rgba(31, 35, 40, 0.06)",
      newTabGradient:
        "radial-gradient(ellipse 80% 55% at 50% 0%, rgba(9, 105, 218, 0.09), transparent 70%)",
    }),
    dark: Object.freeze({
      ground: "#0d1117",
      ink: "#e6edf3",
      muted: "#8b949e",
      faint: "#30363d",
      hairline: "#21262d",
      wash: "rgba(177, 186, 196, 0.12)",
      hover: "rgba(177, 186, 196, 0.08)",
      tile: "#161b22",
      frame: "#010409",
      sidebarBg: "#090d13",
      urlBg: "#161b22",
      cardBg: "#161b22",
      cardBorder: "#30363d",
      tabActiveBg: "#21262d",
      stageBorder: "#30363d",
      stageShadow: "0 4px 16px rgba(1, 4, 9, 0.45)",
      floatShadow: "0 10px 28px rgba(1, 4, 9, 0.62), 0 1px 4px rgba(1, 4, 9, 0.36)",
      accent: "#2f81f7",
      accentInk: "#0d1117",
      accentSoft: "rgba(47, 129, 247, 0.18)",
      safe: "#3fb950",
      unsafe: "#d29922",
      danger: "#f85149",
      toastBg: "#161b22",
      toastBorder: "#30363d",
      toastShadow: "0 10px 28px rgba(1, 4, 9, 0.6), 0 2px 8px rgba(1, 4, 9, 0.35)",
      newTabGradient:
        "radial-gradient(ellipse 80% 55% at 50% 0%, rgba(47, 129, 247, 0.12), transparent 72%)",
    }),
  }),
  "ocean-slate": Object.freeze({
    id: "ocean-slate",
    name: "Ocean Slate",
    description: "Built around the signature azure new-tab gradient and deep cool slate",
    preview: Object.freeze({
      dark: Object.freeze(["#12141a", "#1e212a", "#60a5fa"]),
      light: Object.freeze(["#eaf0f9", "#ffffff", "#3b82f6"]),
    }),
    light: Object.freeze({
      ground: "#ffffff",
      ink: "#151923",
      muted: "#4b5563",
      faint: "#cbd5e1",
      hairline: "rgba(15, 23, 42, 0.09)",
      wash: "rgba(59, 130, 246, 0.10)",
      hover: "rgba(15, 23, 42, 0.05)",
      tile: "#f1f5f9",
      frame: "#e8eef7",
      sidebarBg: "#edf2f9",
      urlBg: "#ffffff",
      cardBg: "#ffffff",
      cardBorder: "rgba(15, 23, 42, 0.09)",
      tabActiveBg: "#ffffff",
      stageBorder: "rgba(15, 23, 42, 0.11)",
      stageShadow: "0 3px 12px rgba(15, 23, 42, 0.07), 0 1px 2px rgba(15, 23, 42, 0.04)",
      floatShadow: "0 10px 26px rgba(15, 23, 42, 0.14), 0 1px 4px rgba(15, 23, 42, 0.08)",
      accent: "#2563eb",
      accentInk: "#ffffff",
      accentSoft: "rgba(37, 99, 235, 0.14)",
      safe: "#15803d",
      unsafe: "#b45309",
      danger: "#dc2626",
      toastBg: "#ffffff",
      toastBorder: "rgba(15, 23, 42, 0.12)",
      toastShadow: "0 10px 26px rgba(15, 23, 42, 0.14), 0 2px 6px rgba(15, 23, 42, 0.06)",
      newTabGradient:
        "radial-gradient(ellipse 85% 60% at 50% 0%, rgba(59, 130, 246, 0.15), rgba(147, 197, 253, 0.05) 55%, transparent 78%)",
    }),
    dark: Object.freeze({
      ground: "#1e212a",
      ink: "#eef1f7",
      muted: "#959eb0",
      faint: "#3d4354",
      hairline: "rgba(255, 255, 255, 0.09)",
      wash: "rgba(96, 165, 250, 0.14)",
      hover: "rgba(255, 255, 255, 0.068)",
      tile: "#262a36",
      frame: "#0b0c10",
      sidebarBg: "#12141a",
      urlBg: "#1e212a",
      cardBg: "#252934",
      cardBorder: "rgba(255, 255, 255, 0.11)",
      tabActiveBg: "#2a2f3d",
      stageBorder: "rgba(255, 255, 255, 0.13)",
      stageShadow: "0 4px 16px rgba(0, 0, 0, 0.34)",
      floatShadow: "0 10px 26px rgba(0, 0, 0, 0.48), 0 1px 4px rgba(0, 0, 0, 0.28)",
      accent: "#60a5fa",
      accentInk: "#0b0c10",
      accentSoft: "rgba(96, 165, 250, 0.18)",
      safe: "#4ade80",
      unsafe: "#facc15",
      danger: "#f87171",
      toastBg: "#191c24",
      toastBorder: "rgba(96, 165, 250, 0.25)",
      toastShadow: "0 10px 28px rgba(0, 0, 0, 0.48), 0 2px 8px rgba(0, 0, 0, 0.30)",
      newTabGradient:
        "radial-gradient(ellipse 85% 60% at 50% 0%, rgba(96, 165, 250, 0.18), rgba(59, 130, 246, 0.06) 52%, transparent 76%)",
    }),
  }),
  "tokyo-night": Object.freeze({
    id: "tokyo-night",
    name: "Tokyo Night",
    description: "Deep twilight indigo paired with electric violet-blue accents",
    preview: Object.freeze({
      dark: Object.freeze(["#16161e", "#1a1b26", "#7aa2f7"]),
      light: Object.freeze(["#e6e9f2", "#f8f9fc", "#3d59a1"]),
    }),
    light: Object.freeze({
      ground: "#f8f9fc",
      ink: "#24283b",
      muted: "#565f89",
      faint: "#c0caf5",
      hairline: "rgba(36, 40, 59, 0.10)",
      wash: "rgba(61, 89, 161, 0.10)",
      hover: "rgba(36, 40, 59, 0.05)",
      tile: "#eef1f8",
      frame: "#e1e5f0",
      sidebarBg: "#e8ebf5",
      urlBg: "#ffffff",
      cardBg: "#ffffff",
      cardBorder: "rgba(36, 40, 59, 0.10)",
      tabActiveBg: "#ffffff",
      stageBorder: "rgba(36, 40, 59, 0.12)",
      stageShadow: "0 3px 12px rgba(36, 40, 59, 0.08)",
      floatShadow: "0 10px 26px rgba(36, 40, 59, 0.16), 0 1px 4px rgba(36, 40, 59, 0.08)",
      accent: "#3d59a1",
      accentInk: "#ffffff",
      accentSoft: "rgba(61, 89, 161, 0.15)",
      safe: "#387068",
      unsafe: "#8f5e15",
      danger: "#c64343",
      toastBg: "#ffffff",
      toastBorder: "rgba(61, 89, 161, 0.24)",
      toastShadow: "0 10px 26px rgba(36, 40, 59, 0.16)",
      newTabGradient:
        "radial-gradient(ellipse 80% 55% at 50% 0%, rgba(122, 162, 247, 0.16), rgba(187, 154, 247, 0.08) 55%, transparent 78%)",
    }),
    dark: Object.freeze({
      ground: "#1a1b26",
      ink: "#c0caf5",
      muted: "#9aa5ce",
      faint: "#3b4261",
      hairline: "#292e42",
      wash: "rgba(122, 162, 247, 0.14)",
      hover: "rgba(192, 202, 245, 0.065)",
      tile: "#24283b",
      frame: "#13141c",
      sidebarBg: "#16161e",
      urlBg: "#24283b",
      cardBg: "#24283b",
      cardBorder: "#292e42",
      tabActiveBg: "#292e42",
      stageBorder: "#2f3549",
      stageShadow: "0 4px 16px rgba(10, 11, 18, 0.44)",
      floatShadow: "0 10px 28px rgba(10, 11, 18, 0.56), 0 1px 4px rgba(10, 11, 18, 0.30)",
      accent: "#7aa2f7",
      accentInk: "#13141c",
      accentSoft: "rgba(122, 162, 247, 0.18)",
      safe: "#9ece6a",
      unsafe: "#e0af68",
      danger: "#f7768e",
      toastBg: "#1f2335",
      toastBorder: "#3b4261",
      toastShadow: "0 10px 28px rgba(10, 11, 18, 0.56)",
      newTabGradient:
        "radial-gradient(ellipse 82% 58% at 50% 0%, rgba(122, 162, 247, 0.16), rgba(187, 154, 247, 0.08) 52%, transparent 76%)",
    }),
  }),
  nord: Object.freeze({
    id: "nord",
    name: "Nord",
    description: "Arctic slate-blue palette with crisp glacial cyan highlights",
    preview: Object.freeze({
      dark: Object.freeze(["#2e3440", "#3b4252", "#88c0d0"]),
      light: Object.freeze(["#e5e9f0", "#eceff4", "#5e81ac"]),
    }),
    light: Object.freeze({
      ground: "#eceff4",
      ink: "#2e3440",
      muted: "#4c566a",
      faint: "#c8d0e0",
      hairline: "rgba(46, 52, 64, 0.11)",
      wash: "rgba(94, 129, 172, 0.12)",
      hover: "rgba(46, 52, 64, 0.06)",
      tile: "#e5e9f0",
      frame: "#d8dee9",
      sidebarBg: "#e5e9f0",
      urlBg: "#f4f6fa",
      cardBg: "#f4f6fa",
      cardBorder: "rgba(46, 52, 64, 0.10)",
      tabActiveBg: "#ffffff",
      stageBorder: "rgba(46, 52, 64, 0.12)",
      stageShadow: "0 3px 10px rgba(46, 52, 64, 0.08)",
      floatShadow: "0 8px 24px rgba(46, 52, 64, 0.15)",
      accent: "#3b5f8a",
      accentInk: "#ffffff",
      accentSoft: "rgba(59, 95, 138, 0.16)",
      safe: "#2e6f40",
      unsafe: "#8f5614",
      danger: "#b03a48",
      toastBg: "#f7f9fc",
      toastBorder: "#c8d0e0",
      toastShadow: "0 8px 24px rgba(46, 52, 64, 0.15)",
      newTabGradient:
        "radial-gradient(ellipse 80% 55% at 50% 0%, rgba(136, 192, 208, 0.22), transparent 72%)",
    }),
    dark: Object.freeze({
      ground: "#3b4252",
      ink: "#eceff4",
      muted: "#c0cad8",
      faint: "#4c566a",
      hairline: "#434c5e",
      wash: "rgba(136, 192, 208, 0.14)",
      hover: "rgba(236, 239, 244, 0.065)",
      tile: "#434c5e",
      frame: "#242933",
      sidebarBg: "#2e3440",
      urlBg: "#3b4252",
      cardBg: "#434c5e",
      cardBorder: "#4c566a",
      tabActiveBg: "#4c566a",
      stageBorder: "#4c566a",
      stageShadow: "0 4px 14px rgba(24, 28, 36, 0.36)",
      floatShadow: "0 10px 26px rgba(24, 28, 36, 0.48)",
      accent: "#88c0d0",
      accentInk: "#242933",
      accentSoft: "rgba(136, 192, 208, 0.20)",
      safe: "#a3be8c",
      unsafe: "#ebcb8b",
      danger: "#f28b94",
      toastBg: "#2e3440",
      toastBorder: "#4c566a",
      toastShadow: "0 10px 26px rgba(24, 28, 36, 0.48)",
      newTabGradient:
        "radial-gradient(ellipse 80% 55% at 50% 0%, rgba(136, 192, 208, 0.18), transparent 72%)",
    }),
  }),
  "rose-pine": Object.freeze({
    id: "rose-pine",
    name: "Rosé Pine",
    description: "Warm nocturnal plum surfaces with muted rose and iris highlights",
    preview: Object.freeze({
      dark: Object.freeze(["#191724", "#1f1d2e", "#ebbcba"]),
      light: Object.freeze(["#f2e9e1", "#faf4ed", "#d7827e"]),
    }),
    light: Object.freeze({
      ground: "#faf4ed",
      ink: "#575279",
      muted: "#5f5b7a",
      faint: "#dfdad9",
      hairline: "rgba(87, 82, 121, 0.12)",
      wash: "rgba(215, 130, 126, 0.14)",
      hover: "rgba(87, 82, 121, 0.055)",
      tile: "#f2e9e1",
      frame: "#ebe1d7",
      sidebarBg: "#f2e9e1",
      urlBg: "#fffaf3",
      cardBg: "#fffaf3",
      cardBorder: "rgba(87, 82, 121, 0.12)",
      tabActiveBg: "#fffaf3",
      stageBorder: "rgba(87, 82, 121, 0.14)",
      stageShadow: "0 3px 12px rgba(87, 82, 121, 0.08)",
      floatShadow: "0 10px 24px rgba(87, 82, 121, 0.16)",
      accent: "#b5494b",
      accentInk: "#ffffff",
      accentSoft: "rgba(181, 73, 75, 0.15)",
      safe: "#286983",
      unsafe: "#9a5d00",
      danger: "#9e3b5a",
      toastBg: "#fffaf3",
      toastBorder: "rgba(87, 82, 121, 0.16)",
      toastShadow: "0 10px 24px rgba(87, 82, 121, 0.16)",
      newTabGradient:
        "radial-gradient(ellipse 80% 55% at 50% 0%, rgba(215, 130, 126, 0.16), rgba(144, 122, 169, 0.06) 55%, transparent 78%)",
    }),
    dark: Object.freeze({
      ground: "#1f1d2e",
      ink: "#e0def4",
      muted: "#908caa",
      faint: "#403d52",
      hairline: "#2a273f",
      wash: "rgba(235, 188, 186, 0.14)",
      hover: "rgba(224, 222, 244, 0.065)",
      tile: "#26233a",
      frame: "#13111d",
      sidebarBg: "#191724",
      urlBg: "#26233a",
      cardBg: "#26233a",
      cardBorder: "#393552",
      tabActiveBg: "#2a273f",
      stageBorder: "#393552",
      stageShadow: "0 4px 16px rgba(10, 8, 18, 0.42)",
      floatShadow: "0 10px 26px rgba(10, 8, 18, 0.54)",
      accent: "#ebbcba",
      accentInk: "#191724",
      accentSoft: "rgba(235, 188, 186, 0.20)",
      safe: "#9ccfd8",
      unsafe: "#f6c177",
      danger: "#eb6f92",
      toastBg: "#26233a",
      toastBorder: "#403d52",
      toastShadow: "0 10px 26px rgba(10, 8, 18, 0.54)",
      newTabGradient:
        "radial-gradient(ellipse 82% 58% at 50% 0%, rgba(235, 188, 186, 0.14), rgba(196, 167, 231, 0.08) 52%, transparent 76%)",
    }),
  }),
});

export const BREEZE_THEME_IDS = Object.freeze(Object.keys(BREEZE_THEMES));

/**
 * Resolves a theme definition and effective look ('light' | 'dark').
 */
export function resolveThemeTokens(themeId = DEFAULT_THEME_ID, look = "dark", systemPrefersDark = true) {
  const def = BREEZE_THEMES[themeId] || BREEZE_THEMES[DEFAULT_THEME_ID];
  const effectiveLook = look === "light" ? "light" : look === "dark" ? "dark" : systemPrefersDark ? "dark" : "light";
  return {
    id: def.id,
    name: def.name,
    description: def.description,
    look: effectiveLook,
    tokens: def[effectiveLook],
  };
}

/**
 * Converts a resolved Breeze theme into CSS custom property key/value pairs
 * mapped cleanly onto both Breeze variables and Firefox 162 native chrome tokens.
 */
export function buildThemeCssProperties(resolved) {
  const t = resolved.tokens;
  return {
    "--breeze-ground": t.ground,
    "--breeze-ink": t.ink,
    "--breeze-muted": t.muted,
    "--breeze-faint": t.faint,
    "--breeze-hairline": t.hairline,
    "--breeze-wash": t.wash,
    "--breeze-hover": t.hover,
    "--breeze-tile": t.tile,
    "--breeze-frame": t.frame,
    "--breeze-sidebar-bg": t.sidebarBg,
    "--breeze-url-bg": t.urlBg,
    "--breeze-card-bg": t.cardBg,
    "--breeze-card-border": t.cardBorder,
    "--breeze-tab-active-bg": t.tabActiveBg,
    "--breeze-stage-border": t.stageBorder,
    "--breeze-stage-shadow": t.stageShadow,
    "--breeze-float-shadow": t.floatShadow,
    "--breeze-accent": t.accent,
    "--breeze-accent-ink": t.accentInk || "#ffffff",
    "--breeze-accent-soft": t.accentSoft,
    "--breeze-safe": t.safe,
    "--breeze-unsafe": t.unsafe,
    "--breeze-danger": t.danger,
    "--breeze-toast-bg": t.toastBg,
    "--breeze-toast-border": t.toastBorder,
    "--breeze-toast-shadow": t.toastShadow,
    "--breeze-newtab-gradient": t.newTabGradient,

    // Map directly onto Firefox 162 native chrome tokens
    "--lwt-accent-color": t.frame,
    "--lwt-text-color": t.ink,
    "--lwt-sidebar-background-color": t.sidebarBg,
    "--lwt-sidebar-text-color": t.ink,
    "--toolbox-textcolor": t.ink,
    "--tab-textcolor": t.muted,
    "--toolbar-bgcolor": t.frame,
    "--toolbar-color": t.ink,
    "--toolbarbutton-icon-fill": t.ink,
    "--toolbarbutton-hover-background": t.hover,
    "--toolbarbutton-active-background": t.wash,
    "--sidebar-background-color": t.sidebarBg,
    "--sidebar-text-color": t.ink,
    "--sidebar-border-color": t.hairline,
    "--toolbar-field-background-color": t.urlBg,
    "--toolbar-field-color": t.ink,
    "--toolbar-field-border-color": t.hairline,
    "--toolbar-field-focus-background-color": t.ground,
    "--toolbar-field-focus-color": t.ink,
    "--toolbar-field-focus-border-color": t.accent,
    "--arrowpanel-background": t.cardBg,
    "--arrowpanel-color": t.ink,
    "--arrowpanel-border-color": t.cardBorder,
    "--panel-background-color": t.cardBg,
    "--panel-color": t.ink,
    "--panel-border-color": t.cardBorder,
    "--tabpanel-background-color": t.ground,
    "--chrome-content-separator-color": t.hairline,
    "--tab-selected-bgcolor": t.tabActiveBg,
    "--tab-selected-textcolor": t.ink,
    "--tab-hover-background-color": t.hover,
    "--focus-outline-color": t.accent,
  };
}

let activeDynamicContentSheetUri = null;
let activeControllerCount = 0;

function getStyleSheetService() {
  if (typeof Cc === "undefined" || typeof Ci === "undefined") return null;
  try {
    return Cc["@mozilla.org/content/style-sheet-service;1"].getService(Ci.nsIStyleSheetService);
  } catch {
    return null;
  }
}

function buildContentThemeSheetCss(resolved) {
  const t = resolved.tokens;
  return [
    '@-moz-document url("about:newtab"), url("about:home"), url-prefix("about:reader") {',
    "  :root {",
    `    color-scheme: ${resolved.look};`,
    `    --breeze-ground: ${t.ground};`,
    `    --breeze-tile: ${t.tile};`,
    `    --breeze-ink: ${t.ink};`,
    `    --breeze-muted: ${t.muted};`,
    `    --breeze-card-border: ${t.cardBorder};`,
    `    --breeze-accent: ${t.accent};`,
    `    --breeze-sidebar-bg: ${t.sidebarBg};`,
    `    --breeze-hairline: ${t.hairline};`,
    `    --breeze-newtab-gradient: ${t.newTabGradient};`,
    "  }",
    "}",
  ].join("\n");
}

function syncDynamicContentThemeSheet(resolved) {
  const sss = getStyleSheetService();
  if (!sss || typeof Services === "undefined") return;
  try {
    const css = buildContentThemeSheetCss(resolved);
    const nextSpec = `data:text/css;charset=utf-8,${encodeURIComponent(css)}`;
    if (activeDynamicContentSheetUri && activeDynamicContentSheetUri.spec === nextSpec) {
      return;
    }
    if (activeDynamicContentSheetUri && sss.sheetRegistered(activeDynamicContentSheetUri, sss.USER_SHEET)) {
      sss.unregisterSheet(activeDynamicContentSheetUri, sss.USER_SHEET);
    }
    const nextUri = Services.io.newURI(nextSpec);
    sss.loadAndRegisterSheet(nextUri, sss.USER_SHEET);
    activeDynamicContentSheetUri = nextUri;
  } catch {
    // Ignore in restricted / mock environments
  }
}

function unregisterDynamicContentThemeSheet() {
  const sss = getStyleSheetService();
  if (!sss || !activeDynamicContentSheetUri) return;
  try {
    if (sss.sheetRegistered(activeDynamicContentSheetUri, sss.USER_SHEET)) {
      sss.unregisterSheet(activeDynamicContentSheetUri, sss.USER_SHEET);
    }
  } catch {
    // ignore
  }
  activeDynamicContentSheetUri = null;
}

const windowControllers = new WeakMap();

export function applyThemeToWindow(win, { themeId, look, reduceAnimations, roomyTabs } = {}) {
  const root = win?.document?.documentElement;
  if (!root) return null;

  const hasExplicitLook = look !== undefined && look !== null;
  const prefTheme =
    themeId ??
    (typeof Services !== "undefined"
      ? Services.prefs.getStringPref("breeze.theme.id", DEFAULT_THEME_ID)
      : DEFAULT_THEME_ID);
  const prefLook =
    look ??
    (typeof Services !== "undefined"
      ? Services.prefs.getStringPref("breeze.theme.look", "dark")
      : "dark");
  const prefReduce =
    reduceAnimations ??
    (typeof Services !== "undefined"
      ? Services.prefs.getBoolPref("breeze.ui.reduceAnimations", false)
      : false);
  const prefRoomy =
    roomyTabs ??
    (typeof Services !== "undefined"
      ? Services.prefs.getBoolPref("breeze.ui.roomyTabs", false)
      : false);

  const systemDark =
    typeof win.matchMedia === "function"
      ? win.matchMedia("(prefers-color-scheme: dark)").matches
      : true;

  const resolved = resolveThemeTokens(prefTheme, prefLook, systemDark);
  const props = buildThemeCssProperties(resolved);

  root.setAttribute("breeze-theme", resolved.id);
  root.setAttribute("breeze-look", resolved.look);
  root.setAttribute("breeze-reduce-animations", prefReduce ? "true" : "false");
  root.setAttribute("breeze-roomy-tabs", prefRoomy ? "true" : "false");
  root.style.colorScheme = resolved.look;

  for (const [prop, val] of Object.entries(props)) {
    root.style.setProperty(prop, val);
  }

  // Only sync global Firefox content color-scheme pref when driven by persisted prefs (not temporary previews)
  if (!hasExplicitLook && typeof Services !== "undefined") {
    const targetOverride =
      prefLook === "dark" ? 0 : prefLook === "light" ? 1 : 2;
    try {
      if (
        Services.prefs.getIntPref("layout.css.prefers-color-scheme.content-override", 2) !==
        targetOverride
      ) {
        Services.prefs.setIntPref(
          "layout.css.prefers-color-scheme.content-override",
          targetOverride
        );
      }
    } catch {
      // ignore read-only or locked pref environments
    }
  }

  syncDynamicContentThemeSheet(resolved);
  return resolved;
}

export function attachThemeController(win) {
  if (!win || windowControllers.has(win)) return;

  const ac = new AbortController();
  let reapplying = false;
  const apply = () => {
    if (reapplying || win.closed) return;
    reapplying = true;
    try {
      applyThemeToWindow(win);
    } finally {
      reapplying = false;
    }
  };
  apply();
  activeControllerCount++;

  const prefObserver = {
    observe() {
      apply();
    },
  };

  const lwtObserver = {
    observe(_subject, topic) {
      if (topic === "lightweight-theme-styling-update") {
        // Re-assert Breeze chrome tokens after Firefox LightweightThemeConsumer runs
        if (typeof win.queueMicrotask === "function") {
          win.queueMicrotask(apply);
        } else {
          apply();
        }
      }
    },
  };

  if (typeof Services !== "undefined") {
    Services.prefs.addObserver("breeze.theme.", prefObserver);
    Services.prefs.addObserver("breeze.ui.", prefObserver);
    Services.obs?.addObserver(lwtObserver, "lightweight-theme-styling-update");
  }

  const mql =
    typeof win.matchMedia === "function"
      ? win.matchMedia("(prefers-color-scheme: dark)")
      : null;
  if (mql) {
    mql.addEventListener("change", apply, { signal: ac.signal });
  }

  const cleanup = () => {
    if (!windowControllers.has(win)) return;
    ac.abort();
    if (typeof Services !== "undefined") {
      try {
        Services.prefs.removeObserver("breeze.theme.", prefObserver);
        Services.prefs.removeObserver("breeze.ui.", prefObserver);
        Services.obs?.removeObserver(lwtObserver, "lightweight-theme-styling-update");
      } catch {
        // ignore if already removed
      }
    }
    windowControllers.delete(win);
    activeControllerCount = Math.max(0, activeControllerCount - 1);
    if (activeControllerCount === 0) {
      unregisterDynamicContentThemeSheet();
    }
  };

  win.addEventListener("unload", cleanup, { once: true, signal: ac.signal });
  windowControllers.set(win, { ac, cleanup, apply });
}

export function detachThemeController(win) {
  windowControllers.get(win)?.cleanup();
}
