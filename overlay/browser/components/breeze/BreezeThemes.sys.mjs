/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BreezeThemes — Solid-surface, zero-blur theme engine porting Breeze's 5 palettes
 * (github, ocean-slate, tokyo-night, nord, rose-pine) onto Firefox 162 native chrome tokens.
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
      accent: "#0969da",
      accentSoft: "rgba(9, 105, 218, 0.14)",
      safe: "#1a7f37",
      unsafe: "#9a6700",
      danger: "#cf222e",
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
      accent: "#2f81f7",
      accentSoft: "rgba(47, 129, 247, 0.18)",
      safe: "#3fb950",
      unsafe: "#d29922",
      danger: "#f85149",
      newTabGradient:
        "radial-gradient(ellipse 80% 55% at 50% 0%, rgba(47, 129, 247, 0.12), transparent 72%)",
    }),
  }),
  "ocean-slate": Object.freeze({
    id: "ocean-slate",
    name: "Ocean Slate",
    light: Object.freeze({
      ground: "#ffffff",
      ink: "#151923",
      muted: "#647084",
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
      accent: "#2563eb",
      accentSoft: "rgba(37, 99, 235, 0.14)",
      safe: "#15803d",
      unsafe: "#b45309",
      danger: "#dc2626",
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
      accent: "#60a5fa",
      accentSoft: "rgba(96, 165, 250, 0.18)",
      safe: "#4ade80",
      unsafe: "#facc15",
      danger: "#f87171",
      newTabGradient:
        "radial-gradient(ellipse 85% 60% at 50% 0%, rgba(96, 165, 250, 0.18), rgba(59, 130, 246, 0.06) 52%, transparent 76%)",
    }),
  }),
  "tokyo-night": Object.freeze({
    id: "tokyo-night",
    name: "Tokyo Night",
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
      accent: "#3d59a1",
      accentSoft: "rgba(61, 89, 161, 0.15)",
      safe: "#387068",
      unsafe: "#8f5e15",
      danger: "#c64343",
      newTabGradient:
        "radial-gradient(ellipse 80% 55% at 50% 0%, rgba(122, 162, 247, 0.16), rgba(187, 154, 247, 0.08) 55%, transparent 78%)",
    }),
    dark: Object.freeze({
      ground: "#1a1b26",
      ink: "#c0caf5",
      muted: "#787c99",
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
      accent: "#7aa2f7",
      accentSoft: "rgba(122, 162, 247, 0.18)",
      safe: "#9ece6a",
      unsafe: "#e0af68",
      danger: "#f7768e",
      newTabGradient:
        "radial-gradient(ellipse 82% 58% at 50% 0%, rgba(122, 162, 247, 0.16), rgba(187, 154, 247, 0.08) 52%, transparent 76%)",
    }),
  }),
  nord: Object.freeze({
    id: "nord",
    name: "Nord",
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
      accent: "#5e81ac",
      accentSoft: "rgba(94, 129, 172, 0.16)",
      safe: "#4f8f5b",
      unsafe: "#b47435",
      danger: "#bf616a",
      newTabGradient:
        "radial-gradient(ellipse 80% 55% at 50% 0%, rgba(136, 192, 208, 0.22), transparent 72%)",
    }),
    dark: Object.freeze({
      ground: "#3b4252",
      ink: "#eceff4",
      muted: "#a5b1c2",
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
      accent: "#88c0d0",
      accentSoft: "rgba(136, 192, 208, 0.20)",
      safe: "#a3be8c",
      unsafe: "#ebcb8b",
      danger: "#bf616a",
      newTabGradient:
        "radial-gradient(ellipse 80% 55% at 50% 0%, rgba(136, 192, 208, 0.18), transparent 72%)",
    }),
  }),
  "rose-pine": Object.freeze({
    id: "rose-pine",
    name: "Rosé Pine",
    light: Object.freeze({
      ground: "#faf4ed",
      ink: "#575279",
      muted: "#797593",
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
      accent: "#d7827e",
      accentSoft: "rgba(215, 130, 126, 0.16)",
      safe: "#286983",
      unsafe: "#ea9d34",
      danger: "#b4637a",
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
      accent: "#ebbcba",
      accentSoft: "rgba(235, 188, 186, 0.20)",
      safe: "#9ccfd8",
      unsafe: "#f6c177",
      danger: "#eb6f92",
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
    "--breeze-accent": t.accent,
    "--breeze-accent-soft": t.accentSoft,
    "--breeze-safe": t.safe,
    "--breeze-unsafe": t.unsafe,
    "--breeze-danger": t.danger,
    "--breeze-newtab-gradient": t.newTabGradient,

    // Map directly onto Firefox 162 native chrome tokens
    "--lwt-accent-color": t.frame,
    "--lwt-text-color": t.ink,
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
    "--tabpanel-background-color": t.ground,
    "--chrome-content-separator-color": t.hairline,
    "--tab-selected-bgcolor": t.tabActiveBg,
    "--tab-selected-textcolor": t.ink,
    "--tab-hover-background-color": t.hover,
    "--focus-outline-color": t.accent,
  };
}

const windowControllers = new WeakMap();

export function applyThemeToWindow(win, { themeId, look, reduceAnimations } = {}) {
  const root = win?.document?.documentElement;
  if (!root) return null;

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

  const systemDark =
    typeof win.matchMedia === "function"
      ? win.matchMedia("(prefers-color-scheme: dark)").matches
      : true;

  const resolved = resolveThemeTokens(prefTheme, prefLook, systemDark);
  const props = buildThemeCssProperties(resolved);

  root.setAttribute("breeze-theme", resolved.id);
  root.setAttribute("breeze-look", resolved.look);
  root.setAttribute("breeze-reduce-animations", prefReduce ? "true" : "false");
  root.style.colorScheme = resolved.look;

  for (const [prop, val] of Object.entries(props)) {
    root.style.setProperty(prop, val);
  }

  // Keep about:newtab / about:reader / content prefers-color-scheme synced with Breeze look
  if (typeof Services !== "undefined") {
    const targetOverride =
      prefLook === "dark" ? 0 : prefLook === "light" ? 1 : 2;
    try {
      if (
        Services.prefs.getIntPref("layout.css.prefers-color-scheme.content-override", 2) !==
        targetOverride
      ) {
        Services.prefs.setIntPref(
          "layout.css.prefers-color-scheme.content-override",
          targetOverride,
        );
      }
    } catch {
      // ignore read-only or locked pref environments
    }
  }

  return resolved;
}

export function attachThemeController(win) {
  if (!win || windowControllers.has(win)) return;

  const ac = new AbortController();
  const apply = () => applyThemeToWindow(win);
  apply();

  const prefObserver = {
    observe() {
      apply();
    },
  };

  if (typeof Services !== "undefined") {
    Services.prefs.addObserver("breeze.theme.", prefObserver);
    Services.prefs.addObserver("breeze.ui.reduceAnimations", prefObserver);
  }

  const mql =
    typeof win.matchMedia === "function"
      ? win.matchMedia("(prefers-color-scheme: dark)")
      : null;
  if (mql) {
    mql.addEventListener("change", apply, { signal: ac.signal });
  }

  const cleanup = () => {
    ac.abort();
    if (typeof Services !== "undefined") {
      try {
        Services.prefs.removeObserver("breeze.theme.", prefObserver);
        Services.prefs.removeObserver("breeze.ui.reduceAnimations", prefObserver);
      } catch {
        // ignore if already removed
      }
    }
    windowControllers.delete(win);
  };

  win.addEventListener("unload", cleanup, { once: true, signal: ac.signal });
  windowControllers.set(win, { ac, cleanup, apply });
}

export function detachThemeController(win) {
  windowControllers.get(win)?.cleanup();
}
