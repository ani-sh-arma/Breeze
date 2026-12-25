/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Breeze Native Settings Controller (chrome://breeze/content/breeze-preferences.xhtml)
 *
 * Security & Anti-Zen Guarantees:
 *  - ZERO innerHTML / outerHTML — all DOM elements constructed with safe DOM APIs.
 *  - Zero polling; updates reactively on user actions and pref notifications.
 *  - Per-render AbortControllers (`navAc`, `sectionAc`) prevent detached DOM listener retention.
 */

const SVG_NS = "http://www.w3.org/2000/svg";

function importBreezeModule(filename) {
  const bases = ["resource:///modules/breeze/", "resource://breeze-overlay/"];
  for (const base of bases) {
    try {
      return ChromeUtils.importESModule(`${base}${filename}`);
    } catch {
      // try fallback mapping
    }
  }
  throw new Error(`Unable to load Breeze module: ${filename}`);
}

const ThemesMod = importBreezeModule("BreezeThemes.sys.mjs");
const LayoutMod = importBreezeModule("BreezeLayout.sys.mjs");
const SpacesMod = importBreezeModule("BreezeSpaces.sys.mjs");
const SleepMod = importBreezeModule("BreezeTabSleep.sys.mjs");
const ShieldMod = importBreezeModule("BreezeShield.sys.mjs");
const CurtainMod = importBreezeModule("BreezeCurtainParent.sys.mjs");
const DuskMod = importBreezeModule("BreezeDuskParent.sys.mjs");
const ShortcutsMod = importBreezeModule("BreezeShortcuts.sys.mjs");
const OnboardingMod = importBreezeModule("BreezeOnboarding.sys.mjs");
const ArchiveMod = importBreezeModule("BreezeTabArchive.sys.mjs");
const UpdaterMod = importBreezeModule("BreezeUpdater.sys.mjs");
const BangsMod = importBreezeModule("BreezeBangs.sys.mjs");

function importOptionalModule(specifier) {
  try {
    return ChromeUtils.importESModule(specifier);
  } catch {
    return null;
  }
}

const CATEGORIES = [
  {
    id: "appearance",
    label: "Appearance",
    title: "Appearance & Layout",
    subtitle: "Solid-surface palettes, crisp geometry, and zero-blur WebRender chrome.",
    icon: ["M8 2.2a5.8 5.8 0 1 0 5.8 5.8A4.2 4.2 0 0 1 8 2.2z"],
  },
  {
    id: "general",
    label: "General & Search",
    title: "General & Search",
    subtitle: "Startup, default search engine, downloads, zoom, DRM playback, browser tools, and updates.",
    icon: ["M8 5.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6z", "M8 1.8v1.6", "M8 12.6v1.6", "M1.8 8h1.6", "M12.6 8h1.6", "M3.6 3.6l1.1 1.1", "M11.3 11.3l1.1 1.1", "M12.4 3.6l-1.1 1.1", "M4.7 11.3l-1.1 1.1"],
  },
  {
    id: "spaces",
    label: "Spaces",
    title: "Spaces & Containers",
    subtitle: "Organize tabs into isolated Firefox Container workspaces.",
    icon: ["M2.5 3.5h4.5v4.5H2.5z", "M9 3.5h4.5v4.5H9z", "M2.5 10h4.5v4.5H2.5z", "M9 10h4.5v4.5H9z"],
  },
  {
    id: "sleep",
    label: "Tab Sleep",
    title: "Tab Sleep & Memory",
    subtitle: "Reclaim RAM from inactive tabs natively via Gecko tab discarding.",
    icon: ["M11.5 9.8A4.8 4.8 0 1 1 6.2 4.5a3.7 3.7 0 0 0 5.3 5.3z"],
  },
  {
    id: "shield",
    label: "Privacy Shield",
    title: "Breeze Shield & Privacy",
    subtitle: "Native Enhanced Tracking Protection Strict, Total Cookie Protection, GPC, and HTTPS-Only.",
    icon: ["M8 2.2L13 4.2v3.7c0 3.1-2.1 5.1-5 6.1-2.9-1-5-3-5-6.1V4.2L8 2.2z"],
  },
  {
    id: "tools",
    label: "Dusk & Curtain",
    title: "Dusk Darkener & Element Curtain",
    subtitle: "Per-site smart darkening and persisted CSS element zaps.",
    icon: ["M2.5 8h11", "M8 2.5v11", "M4.5 4.5l7 7"],
  },
  {
    id: "bangs",
    label: "Bangs",
    title: "Search !Bangs",
    subtitle: `Jump directly to ${BangsMod.BREEZE_BANGS.length} built-in search destinations from the URL bar and Command Bar.`,
    icon: ["M7 2.5v7.5", "M7 12.6h.01", "M10.5 3.5l3 9", "M10 9.2h4"],
  },
  {
    id: "shortcuts",
    label: "Shortcuts",
    title: "Keyboard Shortcuts",
    subtitle: "Customizable zero-conflict ergonomics across navigation, Spaces, Shield, Dusk, and Curtain.",
    icon: ["M2.2 4.5h11.6v7H2.2z", "M4.5 7h1", "M7.5 7h1", "M10.5 7h1", "M5.5 9.5h5"],
  },
];

const HASH_ALIASES = Object.freeze({
  appearance: "appearance",
  general: "general",
  search: "general",
  spaces: "spaces",
  sleep: "sleep",
  shield: "shield",
  privacy: "shield",
  tools: "tools",
  dusk: "tools",
  curtain: "tools",
  bangs: "bangs",
  shortcuts: "shortcuts",
});

function resolveCategoryFromHash(hash) {
  const key = String(hash || "").replace(/^#/, "").trim().toLowerCase();
  return HASH_ALIASES[key] || null;
}

function getSafeBoolPref(name, fallback = false) {
  try {
    return Services.prefs.getBoolPref(name, fallback);
  } catch {
    return fallback;
  }
}

function getSafeIntPref(name, fallback = 0) {
  try {
    return Services.prefs.getIntPref(name, fallback);
  } catch {
    return fallback;
  }
}

function getSafeStringPref(name, fallback = "") {
  try {
    return Services.prefs.getStringPref(name, fallback);
  } catch {
    return fallback;
  }
}

function getDownloadDirPrefPath() {
  try {
    const file = Services.prefs.getComplexValue("browser.download.dir", Ci.nsIFile);
    if (file?.path) return file.path;
  } catch {
    // fallback to string pref if not stored as nsIFile
  }
  return getSafeStringPref("browser.download.dir", "");
}

function setDownloadDirPref(nsFile) {
  Services.prefs.setIntPref("browser.download.folderList", 2);
  try {
    Services.prefs.setComplexValue("browser.download.dir", Ci.nsIFile, nsFile);
  } catch {
    Services.prefs.setStringPref("browser.download.dir", nsFile.path);
  }
}

function openInternalPage(uri) {
  const topWin = getTopChromeWin();
  try {
    if (topWin?.openTrustedLinkIn) {
      topWin.openTrustedLinkIn(uri, "tab");
      return true;
    }
    if (topWin?.gBrowser?.addTrustedTab) {
      const tab = topWin.gBrowser.addTrustedTab(uri);
      topWin.gBrowser.selectedTab = tab;
      return true;
    }
    window.open(uri, "_blank");
    return true;
  } catch {
    return false;
  }
}

function extractDomain(urlStr) {
  try {
    return new URL(urlStr).hostname.replace(/^www\./, "");
  } catch {
    return urlStr || "";
  }
}

async function getGlobalZoomValue(topWin) {
  try {
    if (topWin?.ZoomUI?.getGlobalValue) {
      const val = await topWin.ZoomUI.getGlobalValue();
      if (Number.isFinite(val)) return val;
    }
  } catch {
    // try content pref service fallback
  }
  try {
    const cps2 = Cc["@mozilla.org/content-pref/service;1"].getService(Ci.nsIContentPrefService2);
    const loadCtx = Cu.createLoadContext();
    const prefName = topWin?.FullZoom?.name || "browser.content.full-zoom";
    return await new Promise((resolve) => {
      let value = 1;
      cps2.getGlobal(prefName, loadCtx, {
        handleResult(pref) {
          if (pref && Number.isFinite(Number(pref.value))) {
            value = Number(pref.value);
          }
        },
        handleError() {
          resolve(1);
        },
        handleCompletion() {
          resolve(value);
        },
      });
    });
  } catch {
    return 1;
  }
}

async function setGlobalZoomValue(topWin, zoomVal) {
  const cps2 = Cc["@mozilla.org/content-pref/service;1"].getService(Ci.nsIContentPrefService2);
  const loadCtx = Cu.createLoadContext();
  const prefName = topWin?.FullZoom?.name || "browser.content.full-zoom";
  return new Promise((resolve, reject) => {
    cps2.setGlobal(prefName, zoomVal, loadCtx, {
      handleCompletion: () => resolve(true),
      handleError: () => reject(new Error("Unable to update global zoom")),
    });
  });
}

let activeCategory = "appearance";
let capturingCommandId = null;
let statusTimer = null;
const pageAc = new AbortController();
let navAc = new AbortController();
let sectionAc = new AbortController();

function getTopChromeWin() {
  try {
    return window.browsingContext?.topChromeWindow || null;
  } catch {
    return null;
  }
}

function flashSaved(msg = "Saved") {
  const pill = document.getElementById("settings-status-pill");
  if (!pill) return;
  pill.textContent = msg;
  pill.classList.add("visible");
  if (statusTimer) clearTimeout(statusTimer);
  statusTimer = setTimeout(() => pill.classList.remove("visible"), 1400);
}

function el(tag, attrs = {}, text = null) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined) continue;
    if (k === "class") node.className = v;
    else if (k === "checked") node.checked = Boolean(v);
    else if (k === "disabled") node.disabled = Boolean(v);
    else node.setAttribute(k, String(v));
  }
  if (text !== null) node.textContent = text;
  return node;
}

function buildSvg(paths) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "15");
  svg.setAttribute("height", "15");
  svg.setAttribute("aria-hidden", "true");
  for (const d of paths) {
    const p = document.createElementNS(SVG_NS, "path");
    p.setAttribute("d", d);
    p.setAttribute("fill", "none");
    p.setAttribute("stroke", "currentColor");
    p.setAttribute("stroke-width", "1.45");
    p.setAttribute("stroke-linecap", "round");
    p.setAttribute("stroke-linejoin", "round");
    svg.appendChild(p);
  }
  return svg;
}

function syncSettingsTheme() {
  const themeId = Services.prefs.getStringPref("breeze.theme.id", ThemesMod.DEFAULT_THEME_ID);
  const look = Services.prefs.getStringPref("breeze.theme.look", "dark");
  const systemDark = window.matchMedia?.("(prefers-color-scheme: dark)")?.matches ?? true;
  const resolved = ThemesMod.resolveThemeTokens(themeId, look, systemDark);
  const props = ThemesMod.buildThemeCssProperties(resolved);
  const root = document.documentElement;
  root.setAttribute("breeze-theme", resolved.id);
  root.setAttribute("breeze-look", resolved.look);
  root.setAttribute(
    "breeze-reduce-animations",
    Services.prefs.getBoolPref("breeze.ui.reduceAnimations", false) ? "true" : "false"
  );
  for (const [key, val] of Object.entries(props)) {
    root.style.setProperty(key, val);
  }
}

function buildToggleRow(title, desc, checked, onChange, testId = null) {
  const row = el("div", { class: "setting-row" });
  const copy = el("div", { class: "setting-copy" });
  copy.appendChild(el("span", { class: "setting-label" }, title));
  copy.appendChild(el("span", { class: "setting-desc" }, desc));

  const toggle = el("input", {
    type: "checkbox",
    class: "switch",
    checked,
    "aria-label": title,
    ...(testId ? { id: testId } : {}),
  });
  toggle.addEventListener(
    "change",
    () => {
      onChange(toggle.checked);
      flashSaved();
    },
    { signal: sectionAc.signal }
  );

  row.appendChild(copy);
  row.appendChild(toggle);
  return row;
}

function buildSegmentedRow(title, desc, options, activeVal, onSelect) {
  const row = el("div", { class: "setting-row" });
  const copy = el("div", { class: "setting-copy" });
  copy.appendChild(el("span", { class: "setting-label" }, title));
  copy.appendChild(el("span", { class: "setting-desc" }, desc));

  const seg = el("div", { class: "segmented", role: "radiogroup", "aria-label": title });
  for (const opt of options) {
    const btn = el(
      "button",
      {
        type: "button",
        class: opt.value === activeVal ? "seg-btn active" : "seg-btn",
        "data-value": opt.value,
      },
      opt.label
    );
    btn.addEventListener(
      "click",
      () => {
        onSelect(opt.value);
        flashSaved();
        renderActiveSection();
      },
      { signal: sectionAc.signal }
    );
    seg.appendChild(btn);
  }
  row.appendChild(copy);
  row.appendChild(seg);
  return row;
}

function formatKeyEventAsCombo(ev) {
  const raw = String(ev.key || "");
  if (["Control", "Shift", "Alt", "Meta", "Super"].includes(raw)) return null;
  let keyPart = "";
  const isFn = /^F([1-9]|1[0-9]|2[0-4])$/i.test(raw);
  if (isFn) {
    keyPart = raw.toUpperCase();
  } else if (raw === "ArrowLeft") keyPart = "Left";
  else if (raw === "ArrowRight") keyPart = "Right";
  else if (raw === "ArrowUp") keyPart = "Up";
  else if (raw === "ArrowDown") keyPart = "Down";
  else if (raw === "PageUp") keyPart = "PageUp";
  else if (raw === "PageDown") keyPart = "PageDown";
  else if (raw === "Delete") keyPart = "Delete";
  else if (raw.length === 1) {
    keyPart = raw === " " ? "Space" : raw.toUpperCase();
  } else if (ev.code?.startsWith("Key") && ev.code.length === 4) {
    keyPart = ev.code.slice(3).toUpperCase();
  } else if (ev.code?.startsWith("Digit") && ev.code.length === 6) {
    keyPart = ev.code.slice(5);
  }
  if (!keyPart) return null;

  const mods = [];
  if (ev.ctrlKey) mods.push("Ctrl");
  if (ev.altKey) mods.push("Alt");
  if (ev.shiftKey) mods.push("Shift");
  if (ev.metaKey) mods.push("Super");
  if (mods.length === 0 && !isFn) return null;
  const candidate = [...mods, keyPart].join("+");
  const parsed = ShortcutsMod.parseShortcutCombo(candidate);
  return parsed ? ShortcutsMod.formatShortcutCombo(parsed) : null;
}

/* ==========================================================================
 * Section Builders
 * ========================================================================== */

function buildAppearanceSection() {
  const wrap = el("div", { class: "settings-sections" });

  // Theme swatches card
  const paletteCard = el("section", { class: "settings-card" });
  paletteCard.appendChild(el("h3", { class: "card-heading" }, "Colour Palette"));

  const currentTheme = Services.prefs.getStringPref("breeze.theme.id", ThemesMod.DEFAULT_THEME_ID);
  const currentLook = Services.prefs.getStringPref("breeze.theme.look", "dark");
  const systemDark = window.matchMedia?.("(prefers-color-scheme: dark)")?.matches ?? true;
  const effectiveLook = currentLook === "light" ? "light" : currentLook === "dark" ? "dark" : systemDark ? "dark" : "light";

  const grid = el("div", { class: "theme-grid", id: "breeze-theme-grid" });
  for (const themeId of ThemesMod.BREEZE_THEME_IDS) {
    const def = ThemesMod.BREEZE_THEMES[themeId];
    const tok = def[effectiveLook];
    const card = el("button", {
      type: "button",
      class: themeId === currentTheme ? "theme-card active" : "theme-card",
      "data-theme-id": themeId,
    });

    const preview = el("div", { class: "theme-preview" });
    const rail = el("div", { class: "theme-preview-rail" });
    rail.style.backgroundColor = tok.sidebarBg;
    const stage = el("div", { class: "theme-preview-stage" });
    stage.style.backgroundColor = tok.ground;
    const dot = el("div", { class: "theme-preview-dot" });
    dot.style.backgroundColor = tok.accent;
    stage.appendChild(dot);
    preview.appendChild(rail);
    preview.appendChild(stage);

    card.appendChild(preview);
    card.appendChild(el("span", { class: "theme-card-name" }, def.name));

    card.addEventListener(
      "click",
      () => {
        Services.prefs.setStringPref("breeze.theme.id", themeId);
        syncSettingsTheme();
        flashSaved(`${def.name} applied`);
        renderActiveSection();
      },
      { signal: sectionAc.signal }
    );
    grid.appendChild(card);
  }
  paletteCard.appendChild(grid);

  paletteCard.appendChild(
    buildSegmentedRow(
      "Look",
      "Syncs chrome and web prefers-color-scheme with zero white new-tab flash.",
      [
        { value: "dark", label: "Dark" },
        { value: "light", label: "Light" },
        { value: "system", label: "System" },
      ],
      currentLook,
      (val) => {
        Services.prefs.setStringPref("breeze.theme.look", val);
        const override = val === "dark" ? 0 : val === "light" ? 1 : 2;
        Services.prefs.setIntPref("layout.css.prefers-color-scheme.content-override", override);
        syncSettingsTheme();
      }
    )
  );
  wrap.appendChild(paletteCard);

  // Layout card
  const layoutCard = el("section", { class: "settings-card" });
  layoutCard.appendChild(el("h3", { class: "card-heading" }, "Chrome & Geometry"));

  layoutCard.appendChild(
    buildToggleRow(
      "Vertical Tab Sidebar",
      "Use native Firefox vertical tabs in the left sidebar (Ctrl+Alt+S).",
      Services.prefs.getBoolPref("sidebar.verticalTabs", true),
      (checked) => {
        const cur = Services.prefs.getBoolPref("sidebar.verticalTabs", true);
        if (checked !== cur) {
          LayoutMod.toggleSidebarVsTopStrip(getTopChromeWin());
        }
      },
      "pref-vertical-tabs"
    )
  );

  layoutCard.appendChild(
    buildSegmentedRow(
      "Sidebar Position",
      "Place the vertical tab sidebar on the left or right edge of the browser window.",
      [
        { value: "left", label: "Left" },
        { value: "right", label: "Right" },
      ],
      getSafeBoolPref("sidebar.position_start", true) ? "left" : "right",
      (val) => {
        Services.prefs.setBoolPref("sidebar.position_start", val === "left");
      }
    )
  );

  layoutCard.appendChild(
    buildToggleRow(
      "Floating Auto-Hide Sidebar",
      "Expand sidebar smoothly on pointer hover (Ctrl+Shift+E).",
      Services.prefs.getStringPref("sidebar.visibility", "always-show") === "expand-on-hover",
      (checked) => {
        const next = checked ? "expand-on-hover" : "always-show";
        Services.prefs.setStringPref("sidebar.visibility", next);
        Services.prefs.setStringPref("breeze.sidebar.lastVisibility", next);
      },
      "pref-floating-sidebar"
    )
  );

  layoutCard.appendChild(
    buildToggleRow(
      "Roomy Tab Spacing",
      "Increase tab row padding slightly for relaxed scanning.",
      Services.prefs.getBoolPref("breeze.ui.roomyTabs", false),
      (checked) => {
        Services.prefs.setBoolPref("breeze.ui.roomyTabs", checked);
      },
      "pref-roomy-tabs"
    )
  );

  layoutCard.appendChild(
    buildToggleRow(
      "Sidebar URL Bar (Single Toolbar)",
      "Embed navigation buttons and the URL pill inside the vertical sidebar, opening a centered floating bar on click.",
      Services.prefs.getBoolPref("breeze.ui.sidebarUrlBar", true),
      (checked) => {
        Services.prefs.setBoolPref("breeze.ui.sidebarUrlBar", checked);
        LayoutMod.syncLayoutAttributes(getTopChromeWin());
      },
      "pref-sidebar-urlbar"
    )
  );

  layoutCard.appendChild(
    buildToggleRow(
      "Compact Zen Mode (Zero-Strip Floating)",
      "Hide the sidebar completely offscreen until you hover the window edge (0px idle strip, Ctrl+Alt+T).",
      Services.prefs.getBoolPref("breeze.ui.compactToolbar", false),
      (checked) => {
        Services.prefs.setBoolPref("breeze.ui.compactToolbar", checked);
        LayoutMod.syncLayoutAttributes(getTopChromeWin());
      },
      "pref-compact-toolbar"
    )
  );

  layoutCard.appendChild(
    buildSegmentedRow(
      "Sidebar Width",
      "Fixed width preset for the expanded vertical sidebar.",
      [
        { value: "s", label: "S (190px)" },
        { value: "m", label: "M (240px)" },
        { value: "l", label: "L (300px)" },
      ],
      LayoutMod.normalizeSidebarWidthPreset(Services.prefs.getStringPref("breeze.ui.sidebarWidth", "m")),
      (val) => {
        LayoutMod.setSidebarWidthPreset(val, getTopChromeWin());
      }
    )
  );

  layoutCard.appendChild(
    buildToggleRow(
      "Fold Sidebar to Icon Rail",
      "Collapse the expanded sidebar into a slim icon rail instead of hiding it completely.",
      Services.prefs.getBoolPref("breeze.ui.foldToRail", true),
      (checked) => {
        Services.prefs.setBoolPref("breeze.ui.foldToRail", checked);
      },
      "pref-fold-to-rail"
    )
  );

  layoutCard.appendChild(
    buildToggleRow(
      "Essentials Icon Grid",
      "Display pinned vertical tabs as a compact icon tile grid across all Spaces.",
      Services.prefs.getBoolPref("breeze.ui.essentialsGrid", true),
      (checked) => {
        Services.prefs.setBoolPref("breeze.ui.essentialsGrid", checked);
      },
      "pref-essentials-grid"
    )
  );

  layoutCard.appendChild(
    buildToggleRow(
      "Action Toast Confirmations",
      "Show brief non-animated notifications for Shield, Dusk, Keep Awake, and tab actions.",
      Services.prefs.getBoolPref("breeze.ui.showToasts", true),
      (checked) => {
        Services.prefs.setBoolPref("breeze.ui.showToasts", checked);
      },
      "pref-show-toasts"
    )
  );

  layoutCard.appendChild(
    buildToggleRow(
      "Reduce Animations",
      "Disable all chrome transitions immediately for crisp zero-latency interaction.",
      Services.prefs.getBoolPref("breeze.ui.reduceAnimations", false),
      (checked) => {
        Services.prefs.setBoolPref("breeze.ui.reduceAnimations", checked);
        syncSettingsTheme();
      },
      "pref-reduce-animations"
    )
  );

  layoutCard.appendChild(
    buildToggleRow(
      "Link Peek (Shift+Click)",
      "Preview http/https links in a crisp solid-surface modal before opening a tab.",
      Services.prefs.getBoolPref("breeze.ui.linkPeek", true),
      (checked) => {
        Services.prefs.setBoolPref("breeze.ui.linkPeek", checked);
      },
      "pref-link-peek"
    )
  );

  layoutCard.appendChild(
    buildToggleRow(
      "Alt+Click Split View",
      "Open Alt+Clicked links directly beside the current tab in native Split View.",
      Services.prefs.getBoolPref("breeze.ui.altClickSplit", true),
      (checked) => {
        Services.prefs.setBoolPref("breeze.ui.altClickSplit", checked);
      },
      "pref-alt-click-split"
    )
  );

  wrap.appendChild(layoutCard);
  return wrap;
}

function buildGeneralSection() {
  const wrap = el("div", { class: "settings-sections" });
  const renderSignal = sectionAc.signal;
  const topWin = getTopChromeWin();

  // 1. Startup & Session
  const startupCard = el("section", { class: "settings-card" });
  startupCard.appendChild(el("h3", { class: "card-heading" }, "Startup & Session"));

  const startupRow = el("div", { class: "setting-row" });
  const startupCopy = el("div", { class: "setting-copy" });
  startupCopy.appendChild(el("span", { class: "setting-label" }, "When Breeze starts"));
  startupCopy.appendChild(el("span", { class: "setting-desc" }, "Choose what loads when you launch a new browsing session."));
  const startupSelect = el("select", {
    class: "select-input select-input-wide",
    id: "pref-startup-page",
    "aria-label": "When Breeze starts",
  });
  const startupOptions = [
    { value: "3", label: "Restore previous session" },
    { value: "1", label: "Home / New Tab" },
    { value: "0", label: "Blank page" },
  ];
  for (const opt of startupOptions) {
    startupSelect.appendChild(el("option", { value: opt.value }, opt.label));
  }
  const curStartup = String(getSafeIntPref("browser.startup.page", 3));
  startupSelect.value = startupOptions.some((o) => o.value === curStartup) ? curStartup : "3";
  startupSelect.addEventListener(
    "change",
    () => {
      const next = Number.parseInt(startupSelect.value, 10);
      Services.prefs.setIntPref("browser.startup.page", Number.isNaN(next) ? 1 : next);
      flashSaved();
    },
    { signal: renderSignal }
  );
  startupRow.appendChild(startupCopy);
  startupRow.appendChild(startupSelect);
  startupCard.appendChild(startupRow);

  const homeRow = el("div", { class: "setting-row" });
  const homeCopy = el("div", { class: "setting-copy" });
  homeCopy.appendChild(el("span", { class: "setting-label" }, "Homepage URL"));
  homeCopy.appendChild(el("span", { class: "setting-desc" }, "Used for Home / New Tab startup and the Home button."));
  const homeControls = el("form", { class: "setting-action-group", id: "breeze-homepage-form" });
  const homeInput = el("input", {
    type: "text",
    class: "text-input text-input-wide",
    id: "pref-homepage-input",
    value: getSafeStringPref("browser.startup.homepage", "about:home"),
    placeholder: "about:home",
    "aria-label": "Homepage URL",
  });
  const homeSaveBtn = el("button", { type: "submit", class: "btn-primary", id: "pref-homepage-save" }, "Save");
  const homeResetBtn = el("button", { type: "button", class: "btn-subtle", id: "pref-homepage-reset" }, "Reset");
  const homeErr = el("div", { class: "form-error-note", id: "pref-homepage-error", role: "alert" });
  homeErr.hidden = true;

  homeControls.addEventListener(
    "submit",
    (ev) => {
      ev.preventDefault();
      const raw = homeInput.value.trim();
      if (!raw) {
        homeErr.textContent = "Homepage cannot be empty.";
        homeErr.hidden = false;
        return;
      }
      const allowedAbout = new Set(["about:home", "about:newtab", "about:blank", "about:breeze"]);
      let validated = "";
      if (allowedAbout.has(raw.toLowerCase())) {
        validated = raw.toLowerCase();
      } else {
        const candidate = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw) ? raw : `https://${raw}`;
        try {
          const parsed = new URL(candidate);
          if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            throw new Error("unsupported");
          }
          if (!parsed.hostname || /\s/.test(raw)) {
            throw new Error("invalid host");
          }
          validated = parsed.href;
        } catch {
          homeErr.textContent = "Enter a valid http(s) URL or about:home / about:newtab / about:blank.";
          homeErr.hidden = false;
          return;
        }
      }
      homeErr.hidden = true;
      homeErr.textContent = "";
      homeInput.value = validated;
      Services.prefs.setStringPref("browser.startup.homepage", validated);
      flashSaved("Homepage saved");
    },
    { signal: renderSignal }
  );
  homeResetBtn.addEventListener(
    "click",
    () => {
      homeErr.hidden = true;
      homeErr.textContent = "";
      homeInput.value = "about:home";
      Services.prefs.setStringPref("browser.startup.homepage", "about:home");
      flashSaved("Homepage reset");
    },
    { signal: renderSignal }
  );
  homeControls.appendChild(homeInput);
  homeControls.appendChild(homeSaveBtn);
  homeControls.appendChild(homeResetBtn);
  homeRow.appendChild(homeCopy);
  homeRow.appendChild(homeControls);
  startupCard.appendChild(homeRow);
  startupCard.appendChild(homeErr);

  startupCard.appendChild(
    buildToggleRow(
      "Confirm before closing multiple tabs",
      "Warn before closing a window with more than one open tab.",
      getSafeBoolPref("browser.tabs.warnOnClose", false),
      (checked) => Services.prefs.setBoolPref("browser.tabs.warnOnClose", checked),
      "pref-warn-on-close"
    )
  );

  startupCard.appendChild(
    buildToggleRow(
      "Confirm before quitting",
      "Warn when exiting Breeze with Ctrl+Q or the Quit menu.",
      getSafeBoolPref("browser.sessionstore.warnOnQuit", false),
      (checked) => {
        try {
          Services.prefs.setBoolPref("browser.sessionstore.warnOnQuit", checked);
        } catch {
          // ignore if pref absent
        }
        try {
          Services.prefs.setBoolPref("browser.warnOnQuitShortcut", checked);
        } catch {
          // ignore if pref absent
        }
      },
      "pref-warn-on-quit"
    )
  );
  wrap.appendChild(startupCard);

  // 2. Default Search Engine
  const searchCard = el("section", { class: "settings-card" });
  searchCard.appendChild(el("h3", { class: "card-heading" }, "Default Search Engine"));

  const searchRow = el("div", { class: "setting-row" });
  const searchCopy = el("div", { class: "setting-copy" });
  searchCopy.appendChild(el("span", { class: "setting-label" }, "Search Engine"));
  const searchDesc = el(
    "span",
    { class: "setting-desc", id: "breeze-search-status-desc" },
    "Loading installed search engines…"
  );
  searchCopy.appendChild(searchDesc);

  const searchSelect = el("select", {
    class: "select-input select-input-wide",
    id: "breeze-default-search-select",
    "aria-label": "Default Search Engine",
    disabled: true,
  });
  searchSelect.appendChild(el("option", { value: "" }, "Loading…"));

  let loadedEngines = [];
  const searchMod = importOptionalModule("moz-src:///toolkit/components/search/SearchService.sys.mjs");
  const SearchService = searchMod?.SearchService || null;

  if (!SearchService) {
    searchSelect.replaceChildren(el("option", { value: "" }, "Unavailable"));
    searchDesc.textContent = "SearchService is unavailable in this environment.";
  } else {
    (async () => {
      try {
        await SearchService.init();
        const engines =
          typeof SearchService.getVisibleEngines === "function"
            ? await SearchService.getVisibleEngines()
            : await SearchService.getEngines();
        const defaultEngine = await SearchService.getDefault();
        if (renderSignal.aborted) return;

        loadedEngines = Array.isArray(engines) ? engines : [];
        searchSelect.replaceChildren();
        for (let i = 0; i < loadedEngines.length; i++) {
          const eng = loadedEngines[i];
          const val = eng.id || eng.name || String(i);
          searchSelect.appendChild(el("option", { value: val }, eng.name || val));
        }
        if (defaultEngine) {
          searchSelect.value = defaultEngine.id || defaultEngine.name || "";
        }
        searchSelect.disabled = loadedEngines.length === 0;
        searchDesc.textContent =
          loadedEngines.length > 0
            ? "Used when searching from the URL bar and new tabs."
            : "No search engines found.";
      } catch {
        if (renderSignal.aborted) return;
        searchSelect.replaceChildren(el("option", { value: "" }, "Unavailable"));
        searchDesc.textContent = "Could not load search engines.";
      }
    })();

    searchSelect.addEventListener(
      "change",
      async () => {
        const pickedVal = searchSelect.value;
        const selectedEngine = loadedEngines.find((eng, i) => (eng.id || eng.name || String(i)) === pickedVal);
        if (!selectedEngine) return;
        try {
          await SearchService.setDefault(selectedEngine, SearchService.CHANGE_REASON?.USER ?? 0);
          if (renderSignal.aborted) return;
          searchDesc.textContent = `Default search engine set to ${selectedEngine.name}.`;
          flashSaved(`${selectedEngine.name} set as default`);
        } catch {
          if (renderSignal.aborted) return;
          searchDesc.textContent = "Failed to update default search engine.";
        }
      },
      { signal: renderSignal }
    );
  }
  searchRow.appendChild(searchCopy);
  searchRow.appendChild(searchSelect);
  searchCard.appendChild(searchRow);

  searchCard.appendChild(
    buildToggleRow(
      "Show search suggestions in URL bar",
      "Display live suggestions from your default search engine while typing.",
      getSafeBoolPref("browser.urlbar.suggest.searches", true),
      (checked) => Services.prefs.setBoolPref("browser.urlbar.suggest.searches", checked),
      "pref-urlbar-suggest-searches"
    )
  );

  searchCard.appendChild(
    buildToggleRow(
      "Show bookmarks in URL bar",
      "Include saved bookmarks in address bar matches.",
      getSafeBoolPref("browser.urlbar.suggest.bookmark", true),
      (checked) => Services.prefs.setBoolPref("browser.urlbar.suggest.bookmark", checked),
      "pref-urlbar-suggest-bookmark"
    )
  );

  searchCard.appendChild(
    buildToggleRow(
      "Show history in URL bar",
      "Include visited pages in address bar matches.",
      getSafeBoolPref("browser.urlbar.suggest.history", true),
      (checked) => Services.prefs.setBoolPref("browser.urlbar.suggest.history", checked),
      "pref-urlbar-suggest-history"
    )
  );
  wrap.appendChild(searchCard);

  // 3. Downloads
  const downloadsCard = el("section", { class: "settings-card" });
  downloadsCard.appendChild(el("h3", { class: "card-heading" }, "Downloads"));

  downloadsCard.appendChild(
    buildToggleRow(
      "Always ask where to save files",
      "Prompt for a destination folder before saving each download.",
      !getSafeBoolPref("browser.download.useDownloadDir", true),
      (checked) => Services.prefs.setBoolPref("browser.download.useDownloadDir", !checked),
      "pref-download-always-ask"
    )
  );

  const dirRow = el("div", { class: "setting-row" });
  const dirCopy = el("div", { class: "setting-copy" });
  dirCopy.appendChild(el("span", { class: "setting-label" }, "Save files to"));
  const folderList = getSafeIntPref("browser.download.folderList", 1);
  const customDir = getDownloadDirPrefPath();
  const dirPathEl = el(
    "span",
    { class: "path-pill", id: "breeze-download-dir-path" },
    folderList === 2 && customDir ? customDir : "System Downloads folder"
  );
  dirCopy.appendChild(dirPathEl);

  if (folderList !== 2) {
    const downloadsMod = importOptionalModule("resource://gre/modules/Downloads.sys.mjs");
    if (downloadsMod?.Downloads?.getPreferredDownloadsDirectory) {
      downloadsMod.Downloads.getPreferredDownloadsDirectory()
        .then((dir) => {
          if (!renderSignal.aborted && dir) {
            dirPathEl.textContent = dir;
          }
        })
        .catch(() => {
          // keep fallback label
        });
    }
  }

  const chooseDirBtn = el(
    "button",
    { type: "button", class: "btn-subtle", id: "breeze-choose-download-dir-btn" },
    "Choose Folder…"
  );
  chooseDirBtn.addEventListener(
    "click",
    () => {
      try {
        const fp = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
        fp.init(window.browsingContext, "Select Downloads Folder", Ci.nsIFilePicker.modeGetFolder);
        fp.open((result) => {
          if (renderSignal.aborted) return;
          if (result === Ci.nsIFilePicker.returnOK && fp.file) {
            setDownloadDirPref(fp.file);
            dirPathEl.textContent = fp.file.path;
            flashSaved("Download folder updated");
          }
        });
      } catch {
        flashSaved("Folder picker unavailable");
      }
    },
    { signal: renderSignal }
  );
  dirRow.appendChild(dirCopy);
  dirRow.appendChild(chooseDirBtn);
  downloadsCard.appendChild(dirRow);
  wrap.appendChild(downloadsCard);

  // 4. Default Page Zoom & Media Playback (DRM)
  const mediaCard = el("section", { class: "settings-card" });
  mediaCard.appendChild(el("h3", { class: "card-heading" }, "Default Page Zoom & Media Playback (DRM)"));

  const zoomRow = el("div", { class: "setting-row" });
  const zoomCopy = el("div", { class: "setting-copy" });
  zoomCopy.appendChild(el("span", { class: "setting-label" }, "Default Zoom Level"));
  const zoomDesc = el(
    "span",
    { class: "setting-desc", id: "pref-default-zoom-desc" },
    "Applied across websites that do not have a custom zoom override."
  );
  zoomCopy.appendChild(zoomDesc);

  const zoomSelect = el("select", {
    class: "select-input",
    id: "pref-default-zoom-select",
    "aria-label": "Default Zoom Level",
  });
  const zoomPresets = [
    { value: "0.75", label: "75%" },
    { value: "0.9", label: "90%" },
    { value: "1", label: "100%" },
    { value: "1.1", label: "110%" },
    { value: "1.25", label: "125%" },
    { value: "1.5", label: "150%" },
  ];
  for (const z of zoomPresets) {
    zoomSelect.appendChild(el("option", { value: z.value }, z.label));
  }
  zoomSelect.value = "1";

  getGlobalZoomValue(topWin).then((val) => {
    if (renderSignal.aborted) return;
    const rounded = String(Number(val.toFixed(2)));
    const match = zoomPresets.find((p) => Math.abs(Number(p.value) - val) < 0.015);
    if (match) {
      zoomSelect.value = match.value;
    } else {
      const pct = `${Math.round(val * 100)}% (Custom)`;
      zoomSelect.appendChild(el("option", { value: rounded }, pct));
      zoomSelect.value = rounded;
    }
  });

  zoomSelect.addEventListener(
    "change",
    async () => {
      const nextZoom = Number.parseFloat(zoomSelect.value);
      if (!Number.isFinite(nextZoom)) return;
      try {
        await setGlobalZoomValue(topWin, nextZoom);
        if (renderSignal.aborted) return;
        zoomDesc.textContent = `Default zoom set to ${Math.round(nextZoom * 100)}%.`;
        flashSaved(`Zoom ${Math.round(nextZoom * 100)}%`);
      } catch {
        if (renderSignal.aborted) return;
        zoomDesc.textContent = "Global zoom preference unavailable in this context.";
      }
    },
    { signal: renderSignal }
  );
  zoomRow.appendChild(zoomCopy);
  zoomRow.appendChild(zoomSelect);
  mediaCard.appendChild(zoomRow);

  mediaCard.appendChild(
    buildToggleRow(
      "Zoom each site independently",
      "Remember separate zoom levels per website instead of sharing one level globally.",
      getSafeBoolPref("browser.zoom.siteSpecific", true),
      (checked) => Services.prefs.setBoolPref("browser.zoom.siteSpecific", checked),
      "pref-zoom-site-specific"
    )
  );

  mediaCard.appendChild(
    buildToggleRow(
      "Play DRM-controlled content (Widevine)",
      "Allow encrypted streaming playback (Netflix, Spotify, Disney+, Prime Video) via Widevine CDM.",
      getSafeBoolPref("media.eme.enabled", true) && getSafeBoolPref("media.gmp-widevinecdm.enabled", true),
      (checked) => {
        Services.prefs.setBoolPref("media.eme.enabled", checked);
        Services.prefs.setBoolPref("media.gmp-widevinecdm.enabled", checked);
      },
      "pref-drm-enabled"
    )
  );
  wrap.appendChild(mediaCard);

  // 5. Browser Data, Tools & Import
  const toolsCard = el("section", { class: "settings-card" });
  toolsCard.appendChild(el("h3", { class: "card-heading" }, "Browser Data, Tools & Import"));

  const toolsGrid = el("div", { class: "tools-grid", id: "breeze-tools-grid" });
  const toolLaunchers = [
    {
      id: "tool-import-browser",
      title: "Import from Another Browser…",
      desc: "Bookmarks, history, and passwords.",
      icon: ["M8 2.5v7.5", "M5 7l3 3 3-3", "M2.5 12.5h11"],
      onClick: () => {
        const mod = importOptionalModule("moz-src:///browser/components/migration/MigrationUtils.sys.mjs");
        if (mod?.MigrationUtils?.showMigrationWizard) {
          mod.MigrationUtils.showMigrationWizard(topWin, {
            tabModal: true,
            entrypoint: mod.MigrationUtils.MIGRATION_ENTRYPOINTS?.UNKNOWN || "breeze-settings",
          });
        } else {
          flashSaved("Import wizard unavailable");
        }
      },
    },
    {
      id: "tool-logins",
      title: "Passwords & Logins",
      desc: "Saved credentials and autofill.",
      icon: ["M4.5 7.5V5.5a3.5 3.5 0 0 1 7 0v2", "M3 7.5h10v6H3z"],
      onClick: () => openInternalPage("about:logins"),
    },
    {
      id: "tool-addons",
      title: "Extensions & Themes",
      desc: "Manage MV2/MV3 browser add-ons.",
      icon: ["M2.5 2.5h4.5v4.5H2.5z", "M9 9h4.5v4.5H9z", "M9 2.5h4.5v4.5H9z", "M2.5 9h4.5v4.5H2.5z"],
      onClick: () => openInternalPage("about:addons"),
    },
    {
      id: "tool-downloads",
      title: "Downloads",
      desc: "View recent and saved files.",
      icon: ["M8 2.5v8", "M5 7.5l3 3 3-3", "M2.5 13h11"],
      onClick: () => openInternalPage("about:downloads"),
    },
    {
      id: "tool-bookmarks",
      title: "Bookmarks Library",
      desc: "Organize folders and tags.",
      icon: ["M4 2.5h8v11L8 10.5 4 13.5z"],
      onClick: () => {
        try {
          if (topWin?.PlacesCommandHook?.showPlacesOrganizer) {
            topWin.PlacesCommandHook.showPlacesOrganizer("AllBookmarks");
          } else {
            openInternalPage("chrome://browser/content/places/places.xhtml");
          }
        } catch {
          flashSaved("Bookmarks library unavailable");
        }
      },
    },
    {
      id: "tool-history",
      title: "History",
      desc: "Browse recently visited pages.",
      icon: ["M8 3a5 5 0 1 0 5 5", "M8 5v3l2.2 1.4"],
      onClick: () => {
        try {
          if (topWin?.PlacesCommandHook?.showPlacesOrganizer) {
            topWin.PlacesCommandHook.showPlacesOrganizer("History");
          } else {
            openInternalPage("chrome://browser/content/places/places.xhtml");
          }
        } catch {
          flashSaved("History library unavailable");
        }
      },
    },
    {
      id: "tool-welcome",
      title: "Open Welcome Tour",
      desc: "Re-run initial setup & presets.",
      icon: ["M2.5 8l5.5-4.5L13.5 8", "M4 7.5v6h8v-6"],
      onClick: () => {
        try {
          OnboardingMod.openOnboarding(topWin);
        } catch {
          openInternalPage("about:breeze-welcome");
        }
      },
    },
  ];

  for (const tool of toolLaunchers) {
    const btn = el("button", { type: "button", class: "tool-tile", id: tool.id });
    const head = el("span", { class: "tool-tile-head" });
    const iconSpan = el("span", { class: "tool-tile-icon" });
    iconSpan.appendChild(buildSvg(tool.icon));
    head.appendChild(iconSpan);
    head.appendChild(el("span", {}, tool.title));
    btn.appendChild(head);
    btn.appendChild(el("span", { class: "tool-tile-desc" }, tool.desc));
    btn.addEventListener("click", tool.onClick, { signal: renderSignal });
    toolsGrid.appendChild(btn);
  }
  toolsCard.appendChild(toolsGrid);
  wrap.appendChild(toolsCard);

  // 6. Software Updates
  const updatesCard = el("section", { class: "settings-card" });
  updatesCard.appendChild(el("h3", { class: "card-heading" }, "Software Updates"));

  updatesCard.appendChild(
    buildToggleRow(
      "Check for Breeze Updates",
      "Periodically check GitHub Releases (once per 24 hours, zero telemetry) for new Breeze builds.",
      Services.prefs.getBoolPref("breeze.updates.checkEnabled", true),
      (checked) => {
        Services.prefs.setBoolPref("breeze.updates.checkEnabled", checked);
      },
      "pref-updates-check"
    )
  );

  const updateRow = el("div", { class: "setting-row" });
  const updateCopy = el("div", { class: "setting-copy" });
  updateCopy.appendChild(el("span", { class: "setting-label" }, "Manual Update Check"));
  const updateDesc = el(
    "span",
    { class: "setting-desc", id: "pref-update-status-desc" },
    "Check GitHub Releases manually for newer Ubuntu .deb / AppImage releases."
  );
  updateCopy.appendChild(updateDesc);
  const updateBtn = el(
    "button",
    { type: "button", class: "btn-subtle", id: "pref-check-updates-btn" },
    "Check for Updates"
  );
  updateBtn.addEventListener(
    "click",
    async () => {
      updateBtn.disabled = true;
      updateDesc.textContent = "Checking GitHub Releases…";
      try {
        const res = await UpdaterMod.checkForUpdates({ force: true, ignoreAutomation: true });
        if (renderSignal.aborted) return;
        if (!res.ok) {
          updateDesc.textContent = `Update check unavailable (${res.error || "offline"}).`;
        } else if (res.updateAvailable) {
          updateDesc.textContent = `Update available: ${res.latestVersion}`;
          UpdaterMod.showUpdateBanner(getTopChromeWin(), res);
        } else {
          updateDesc.textContent = `Breeze is up to date (${res.currentVersion || "current"}).`;
        }
      } catch {
        if (!renderSignal.aborted) {
          updateDesc.textContent = "Update check failed.";
        }
      } finally {
        if (!renderSignal.aborted) {
          updateBtn.disabled = false;
        }
      }
    },
    { signal: renderSignal }
  );
  updateRow.appendChild(updateCopy);
  updateRow.appendChild(updateBtn);
  updatesCard.appendChild(updateRow);

  const reopenWelcomeRow = el("div", { class: "setting-row" });
  const reopenCopy = el("div", { class: "setting-copy" });
  reopenCopy.appendChild(el("span", { class: "setting-label" }, "First-Run Setup"));
  reopenCopy.appendChild(
    el("span", { class: "setting-desc" }, "Re-open the welcome screen to pick a preset or import browser data.")
  );
  const reopenBtn = el(
    "button",
    { type: "button", class: "btn-subtle", id: "pref-reopen-welcome-btn" },
    "Open Welcome Screen"
  );
  reopenBtn.addEventListener(
    "click",
    () => OnboardingMod.openOnboarding(getTopChromeWin()),
    { signal: renderSignal }
  );
  reopenWelcomeRow.appendChild(reopenCopy);
  reopenWelcomeRow.appendChild(reopenBtn);
  updatesCard.appendChild(reopenWelcomeRow);
  wrap.appendChild(updatesCard);

  // Power-user & full native Firefox Settings links
  const advancedRow = el("div", { class: "advanced-link-row" });
  const fxPrefsBtn = el(
    "button",
    { type: "button", class: "btn-link-subtle", id: "open-about-preferences-btn" },
    "All Browser Settings (about:preferences)"
  );
  fxPrefsBtn.addEventListener("click", () => openInternalPage("about:preferences"), {
    signal: renderSignal,
  });
  const configBtn = el(
    "button",
    { type: "button", class: "btn-link-subtle", id: "open-about-config-btn" },
    "Advanced Configuration (about:config)"
  );
  configBtn.addEventListener("click", () => openInternalPage("about:config"), { signal: renderSignal });
  advancedRow.appendChild(fxPrefsBtn);
  advancedRow.appendChild(configBtn);
  wrap.appendChild(advancedRow);

  return wrap;
}

function buildSpacesSection() {
  const wrap = el("div", { class: "settings-sections" });

  const optCard = el("section", { class: "settings-card" });
  optCard.appendChild(el("h3", { class: "card-heading" }, "Workspace Behaviour"));
  optCard.appendChild(
    buildToggleRow(
      "Enable Breeze Spaces",
      "Group tabs into isolated Firefox Container workspaces with sidebar dock.",
      Services.prefs.getBoolPref("breeze.spaces.enabled", true),
      (checked) => Services.prefs.setBoolPref("breeze.spaces.enabled", checked),
      "pref-spaces-enabled"
    )
  );
  optCard.appendChild(
    buildToggleRow(
      "Space Accent Stripe",
      "Display a subtle 2px solid accent stripe along the sidebar edge for the active Space.",
      Services.prefs.getBoolPref("breeze.spaces.differentiator", true),
      (checked) => Services.prefs.setBoolPref("breeze.spaces.differentiator", checked)
    )
  );
  wrap.appendChild(optCard);

  const listCard = el("section", { class: "settings-card" });
  listCard.appendChild(el("h3", { class: "card-heading" }, "Your Spaces"));

  const spaces = SpacesMod.loadSpaces();
  const listEl = el("div", { class: "item-list", id: "breeze-spaces-list" });
  spaces.forEach((sp, idx) => {
    const row = el("div", { class: "list-row", "data-space-id": sp.id });
    const left = el("div", { class: "list-row-left" });
    const dot = el("span", { class: "space-dot-swatch" });
    dot.style.backgroundColor = SpacesMod.getSpaceAccentHex(sp);
    left.appendChild(dot);
    left.appendChild(el("strong", {}, sp.name));
    left.appendChild(
      el(
        "span",
        { class: "badge-muted" },
        sp.id === SpacesMod.DEFAULT_SPACE_ID
          ? "Default"
          : sp.sharesSignIns
            ? "Shared Sign-ins"
            : "Isolated Container"
      )
    );
    row.appendChild(left);

    const actions = el("div", { class: "space-actions" });
    const upBtn = el(
      "button",
      {
        type: "button",
        class: "btn-mini btn-icon-mini",
        "data-action": "move-space-up",
        "aria-label": `Move ${sp.name} up`,
        disabled: idx === 0,
      },
      "↑"
    );
    upBtn.addEventListener(
      "click",
      () => {
        if (SpacesMod.reorderSpace(sp.id, -1, getTopChromeWin())) {
          flashSaved("Space order updated");
          renderActiveSection();
        }
      },
      { signal: sectionAc.signal }
    );
    actions.appendChild(upBtn);

    const downBtn = el(
      "button",
      {
        type: "button",
        class: "btn-mini btn-icon-mini",
        "data-action": "move-space-down",
        "aria-label": `Move ${sp.name} down`,
        disabled: idx === spaces.length - 1,
      },
      "↓"
    );
    downBtn.addEventListener(
      "click",
      () => {
        if (SpacesMod.reorderSpace(sp.id, 1, getTopChromeWin())) {
          flashSaved("Space order updated");
          renderActiveSection();
        }
      },
      { signal: sectionAc.signal }
    );
    actions.appendChild(downBtn);

    if (sp.id !== SpacesMod.DEFAULT_SPACE_ID) {
      const renameBtn = el("button", { type: "button", class: "btn-mini" }, "Rename");
      renameBtn.addEventListener(
        "click",
        () => {
          const input = el("input", {
            type: "text",
            class: "text-input",
            value: sp.name,
            maxlength: "40",
            "aria-label": `Rename ${sp.name}`,
          });
          const saveBtn = el("button", { type: "button", class: "btn-mini" }, "Save");
          const commitRename = () => {
            const nextName = input.value.trim();
            if (nextName) {
              SpacesMod.updateSpace(getTopChromeWin(), sp.id, { name: nextName });
              flashSaved(`Renamed to ${nextName}`);
            }
            renderActiveSection();
          };
          saveBtn.addEventListener("click", commitRename, { signal: sectionAc.signal });
          input.addEventListener(
            "keydown",
            (ev) => {
              if (ev.key === "Enter") {
                ev.preventDefault();
                commitRename();
              } else if (ev.key === "Escape") {
                renderActiveSection();
              }
            },
            { signal: sectionAc.signal }
          );
          left.replaceChildren(dot, input);
          actions.replaceChildren(saveBtn);
          input.focus();
          input.select();
        },
        { signal: sectionAc.signal }
      );
      actions.appendChild(renameBtn);

      const delBtn = el("button", { type: "button", class: "btn-danger" }, "Delete");
      delBtn.addEventListener(
        "click",
        () => {
          if (SpacesMod.deleteSpace(sp.id, getTopChromeWin())) {
            flashSaved(`Removed ${sp.name}`);
            renderActiveSection();
          }
        },
        { signal: sectionAc.signal }
      );
      actions.appendChild(delBtn);
    }
    row.appendChild(actions);
    listEl.appendChild(row);
  });
  listCard.appendChild(listEl);

  const form = el("form", { class: "inline-form", id: "breeze-add-space-form" });
  const nameInput = el("input", {
    type: "text",
    class: "text-input",
    id: "space-name-input",
    placeholder: "New Space name (e.g. Work)",
    maxlength: "40",
  });
  const colourSelect = el("select", { class: "select-input", id: "space-colour-select", "aria-label": "Space colour" });
  const colourNames = ["Slate", "Ocean Blue", "Emerald", "Amber", "Coral", "Iris"];
  colourNames.forEach((label, idx) => {
    colourSelect.appendChild(el("option", { value: String(idx) }, label));
  });
  colourSelect.value = "1";

  const sharedLabel = el("label", { class: "inline-check" });
  const sharedCheck = el("input", { type: "checkbox", id: "space-shared-check" });
  sharedLabel.appendChild(sharedCheck);
  sharedLabel.appendChild(el("span", {}, "Share sign-ins"));

  const addBtn = el("button", { type: "submit", class: "btn-primary" }, "Add Space");
  form.appendChild(nameInput);
  form.appendChild(colourSelect);
  form.appendChild(sharedLabel);
  form.appendChild(addBtn);
  form.addEventListener(
    "submit",
    (ev) => {
      ev.preventDefault();
      const name = nameInput.value.trim();
      if (!name) return;
      const parsed = Number.parseInt(colourSelect.value, 10);
      const colour = Number.isNaN(parsed) ? 1 : parsed;
      const sharesSignIns = Boolean(sharedCheck.checked);
      const res = SpacesMod.createSpaceRecord(SpacesMod.loadSpaces(), {
        name,
        colour,
        sharesSignIns,
      });
      SpacesMod.saveSpaces(res.list);
      flashSaved(`Created ${res.space.name}`);
      renderActiveSection();
    },
    { signal: sectionAc.signal }
  );
  listCard.appendChild(form);
  wrap.appendChild(listCard);
  return wrap;
}

function buildSleepSection() {
  const wrap = el("div", { class: "settings-sections" });
  const card = el("section", { class: "settings-card" });
  card.appendChild(el("h3", { class: "card-heading" }, "Memory Saver"));

  const pace = Services.prefs.getStringPref("breeze.sleep.pace", "normal");
  card.appendChild(
    buildSegmentedRow(
      "Sleep Pace",
      "Discard inactive background tabs to free RAM while keeping audio, PiP, and Split View awake.",
      [
        { value: "never", label: "Never" },
        { value: "sooner", label: "10 min" },
        { value: "normal", label: "30 min" },
        { value: "later", label: "2 hours" },
      ],
      pace,
      (val) => Services.prefs.setStringPref("breeze.sleep.pace", val)
    )
  );

  card.appendChild(
    buildToggleRow(
      "Dim Sleeping Tabs",
      "Softly fade unloaded tabs in the sidebar for clear RAM status.",
      Services.prefs.getBoolPref("breeze.sleep.dimSleepingTabs", true),
      (checked) => {
        Services.prefs.setBoolPref("breeze.sleep.dimSleepingTabs", checked);
        Services.prefs.setBoolPref("browser.tabs.fadeOutUnloadedTabs", checked);
        Services.prefs.setBoolPref("browser.tabs.fadeOutExplicitlyUnloadedTabs", checked);
      }
    )
  );

  card.appendChild(
    buildToggleRow(
      "Lazy Background Tabs",
      "Keep restored session tabs unloaded until you focus them.",
      Services.prefs.getBoolPref("breeze.sleep.lazyBackgroundTabs", true),
      (checked) => {
        Services.prefs.setBoolPref("breeze.sleep.lazyBackgroundTabs", checked);
        Services.prefs.setBoolPref("browser.sessionstore.restore_on_demand", checked);
      }
    )
  );

  const lifeRow = el("div", { class: "setting-row" });
  const lifeCopy = el("div", { class: "setting-copy" });
  lifeCopy.appendChild(el("span", { class: "setting-label" }, "Auto-Close Ancient Tabs"));
  lifeCopy.appendChild(
    el("span", { class: "setting-desc" }, "Optionally close unpinned tabs untouched for hours (0 = Off).")
  );
  const lifeSelect = el("select", { class: "select-input", "aria-label": "Tab auto-close hours" });
  const presetOpts = [
    { value: "0", label: "Never" },
    { value: "12", label: "12 hours" },
    { value: "24", label: "24 hours" },
    { value: "72", label: "3 days" },
    { value: "168", label: "7 days" },
    { value: "720", label: "30 days" },
  ];
  const curLifeStr = String(Services.prefs.getIntPref("breeze.sleep.tabLifeHours", 0));
  if (!presetOpts.some((o) => o.value === curLifeStr)) {
    presetOpts.push({ value: curLifeStr, label: `${curLifeStr} hours (Custom)` });
  }
  for (const opt of presetOpts) {
    lifeSelect.appendChild(el("option", { value: opt.value }, opt.label));
  }
  lifeSelect.value = curLifeStr;
  lifeSelect.addEventListener(
    "change",
    () => {
      const parsed = Number.parseInt(lifeSelect.value, 10);
      Services.prefs.setIntPref("breeze.sleep.tabLifeHours", Number.isNaN(parsed) ? 0 : parsed);
      flashSaved();
    },
    { signal: sectionAc.signal }
  );
  lifeRow.appendChild(lifeCopy);
  lifeRow.appendChild(lifeSelect);
  card.appendChild(lifeRow);
  wrap.appendChild(card);

  // Keep Awake Hosts card
  const hostCard = el("section", { class: "settings-card" });
  hostCard.appendChild(el("h3", { class: "card-heading" }, "Keep Awake Sites (Alt+K)"));
  const hosts = SleepMod.parseKeepAwakeHosts(
    Services.prefs.getStringPref("breeze.sleep.keepAwakeHosts", "")
  );
  const chips = el("div", { class: "chip-list" });
  if (hosts.length === 0) {
    chips.appendChild(el("span", { class: "empty-note" }, "No sites exempted from tab sleep."));
  } else {
    for (const host of hosts) {
      const chip = el("span", { class: "chip" }, host);
      const rm = el("button", { type: "button", class: "chip-remove", "aria-label": `Remove ${host}` }, "×");
      rm.addEventListener(
        "click",
        () => {
          const next = hosts.filter((h) => h !== host);
          Services.prefs.setStringPref("breeze.sleep.keepAwakeHosts", SleepMod.serializeKeepAwakeHosts(next));
          flashSaved();
          renderActiveSection();
        },
        { signal: sectionAc.signal }
      );
      chip.appendChild(rm);
      chips.appendChild(chip);
    }
  }
  hostCard.appendChild(chips);

  const form = el("form", { class: "inline-form" });
  const input = el("input", {
    type: "text",
    class: "text-input",
    placeholder: "e.g. music.youtube.com or *.local",
  });
  form.appendChild(input);
  form.appendChild(el("button", { type: "submit", class: "btn-primary" }, "Keep Awake"));
  form.addEventListener(
    "submit",
    (ev) => {
      ev.preventDefault();
      const parsedEntry = SleepMod.parseKeepAwakeHosts(input.value);
      if (parsedEntry.length === 0) {
        return;
      }
      const added = SleepMod.parseKeepAwakeHosts([...hosts, ...parsedEntry]);
      Services.prefs.setStringPref("breeze.sleep.keepAwakeHosts", SleepMod.serializeKeepAwakeHosts(added));
      flashSaved();
      renderActiveSection();
    },
    { signal: sectionAc.signal }
  );
  hostCard.appendChild(form);
  wrap.appendChild(hostCard);

  // Recoverable Tab Archive card (tabLifeHours auto-closed tabs)
  const archiveCard = el("section", { class: "settings-card", id: "breeze-tab-archive-card" });
  archiveCard.appendChild(el("h3", { class: "card-heading" }, "Archived Tabs (Auto-Closed)"));
  const archived = ArchiveMod.loadArchivedTabs();
  const archiveList = el("div", { class: "item-list", id: "breeze-tab-archive-list" });
  if (archived.length === 0) {
    archiveList.appendChild(
      el("span", { class: "empty-note" }, "No archived tabs yet. Tabs expired by Auto-Close appear here.")
    );
  } else {
    archived.forEach((entry, idx) => {
      const row = el("div", { class: "list-row", "data-archive-url": entry.url });
      const left = el("div", { class: "list-row-left" });
      left.appendChild(el("span", { class: "setting-label" }, entry.title || entry.host));
      left.appendChild(el("span", { class: "badge-muted" }, entry.host));
      row.appendChild(left);

      const actions = el("div", { class: "space-actions" });
      const restoreBtn = el(
        "button",
        { type: "button", class: "btn-mini", "data-action": "restore-archived" },
        "Restore"
      );
      restoreBtn.addEventListener(
        "click",
        () => {
          const liveIdx = ArchiveMod.loadArchivedTabs().findIndex((x) => x.url === entry.url);
          if (liveIdx < 0) {
            renderActiveSection();
            return;
          }
          const res = ArchiveMod.restoreArchivedTab(getTopChromeWin(), liveIdx);
          if (res.restored) {
            flashSaved("Tab restored");
            renderActiveSection();
          }
        },
        { signal: sectionAc.signal }
      );
      const rmBtn = el(
        "button",
        { type: "button", class: "btn-mini", "aria-label": `Remove ${entry.host}` },
        "×"
      );
      rmBtn.addEventListener(
        "click",
        () => {
          const liveIdx = ArchiveMod.loadArchivedTabs().findIndex((x) => x.url === entry.url);
          if (liveIdx >= 0) {
            ArchiveMod.removeArchivedTab(liveIdx);
            flashSaved("Removed from archive");
          }
          renderActiveSection();
        },
        { signal: sectionAc.signal }
      );
      actions.appendChild(restoreBtn);
      actions.appendChild(rmBtn);
      row.appendChild(actions);
      archiveList.appendChild(row);
    });
  }
  archiveCard.appendChild(archiveList);

  if (archived.length > 0) {
    const clearArchiveBtn = el(
      "button",
      { type: "button", class: "btn-danger", id: "breeze-clear-archive-btn" },
      "Clear Archive"
    );
    clearArchiveBtn.addEventListener(
      "click",
      () => {
        ArchiveMod.clearArchivedTabs();
        flashSaved("Tab archive cleared");
        renderActiveSection();
      },
      { signal: sectionAc.signal }
    );
    archiveCard.appendChild(clearArchiveBtn);
  }
  wrap.appendChild(archiveCard);
  return wrap;
}

function buildShieldSection() {
  const wrap = el("div", { class: "settings-sections" });
  const cfg = ShieldMod.readShieldConfig();

  const card = el("section", { class: "settings-card" });
  card.appendChild(el("h3", { class: "card-heading" }, "Native Gecko Privacy Protection"));

  card.appendChild(
    buildToggleRow(
      "Breeze Shield (ETP Strict)",
      "Block third-party trackers, fingerprinters, cryptominers, and social trackers in Gecko's native C++/Rust network stack.",
      cfg.enabled,
      (checked) => ShieldMod.applyShieldGlobalConfig({ enabled: checked }),
      "pref-shield-enabled"
    )
  );
  card.appendChild(
    buildToggleRow(
      "Strip Tracking Query Parameters",
      "Automatically remove fbclid, gclid, utm_*, and similar click IDs during navigation.",
      cfg.stripClickIds,
      (checked) => ShieldMod.applyShieldGlobalConfig({ stripClickIds: checked })
    )
  );
  card.appendChild(
    buildToggleRow(
      "Send Global Privacy Control (GPC)",
      "Signal websites not to sell or share your personal data.",
      cfg.sendGpc,
      (checked) => ShieldMod.applyShieldGlobalConfig({ sendGpc: checked })
    )
  );
  card.appendChild(
    buildToggleRow(
      "HTTPS-Only Mode",
      "Automatically upgrade all connections to encrypted HTTPS.",
      cfg.httpsOnly,
      (checked) => ShieldMod.applyShieldGlobalConfig({ httpsOnly: checked })
    )
  );

  const cookieRow = el("div", { class: "setting-row" });
  const cookieCopy = el("div", { class: "setting-copy" });
  cookieCopy.appendChild(el("span", { class: "setting-label" }, "Cookie Protection"));
  cookieCopy.appendChild(
    el("span", { class: "setting-desc" }, "Isolate cross-site cookies using Gecko's native Total Cookie Protection (dFPI).")
  );
  const cookieSelect = el("select", {
    class: "select-input select-input-wide",
    id: "pref-cookie-behavior",
    "aria-label": "Cookie Protection",
  });
  const cookieOptions = [
    { value: "5", label: "Total Cookie Protection (Recommended)" },
    { value: "4", label: "Block cross-site trackers" },
    { value: "1", label: "Block all cross-site cookies" },
  ];
  for (const opt of cookieOptions) {
    cookieSelect.appendChild(el("option", { value: opt.value }, opt.label));
  }
  const curCookie = String(getSafeIntPref("network.cookie.cookieBehavior", 5));
  if (!cookieOptions.some((o) => o.value === curCookie)) {
    cookieSelect.appendChild(el("option", { value: curCookie }, `Custom (${curCookie})`));
  }
  cookieSelect.value = curCookie;
  cookieSelect.addEventListener(
    "change",
    () => {
      const next = Number.parseInt(cookieSelect.value, 10);
      if (!Number.isNaN(next)) {
        Services.prefs.setIntPref("network.cookie.cookieBehavior", next);
        flashSaved("Cookie protection updated");
      }
    },
    { signal: sectionAc.signal }
  );
  cookieRow.appendChild(cookieCopy);
  cookieRow.appendChild(cookieSelect);
  card.appendChild(cookieRow);

  const clearRow = el("div", { class: "setting-row" });
  const clearCopy = el("div", { class: "setting-copy" });
  clearCopy.appendChild(el("span", { class: "setting-label" }, "Browsing Data"));
  clearCopy.appendChild(
    el("span", { class: "setting-desc" }, "Clear history, cookies, site data, and cache via Gecko's native dialog.")
  );
  const clearBtn = el(
    "button",
    { type: "button", class: "btn-subtle", id: "pref-clear-data-btn" },
    "Clear Browsing Data…"
  );
  clearBtn.addEventListener(
    "click",
    async () => {
      try {
        const mod = importOptionalModule("resource:///modules/Sanitizer.sys.mjs");
        if (mod?.Sanitizer?.showUI) {
          await mod.Sanitizer.showUI(getTopChromeWin());
        } else {
          flashSaved("Clear data dialog unavailable");
        }
      } catch {
        flashSaved("Clear data dialog unavailable");
      }
    },
    { signal: sectionAc.signal }
  );
  clearRow.appendChild(clearCopy);
  clearRow.appendChild(clearBtn);
  card.appendChild(clearRow);
  wrap.appendChild(card);

  const pausedCard = el("section", { class: "settings-card" });
  pausedCard.appendChild(el("h3", { class: "card-heading" }, "Paused Sites"));
  const chips = el("div", { class: "chip-list" });
  if (cfg.pausedHosts.length === 0) {
    chips.appendChild(el("span", { class: "empty-note" }, "Shield is active on all websites."));
  } else {
    for (const host of cfg.pausedHosts) {
      const chip = el("span", { class: "chip" }, host);
      const rm = el("button", { type: "button", class: "chip-remove", "aria-label": `Resume Shield on ${host}` }, "×");
      rm.addEventListener(
        "click",
        () => {
          ShieldMod.setHostShieldPaused(host, false, { win: getTopChromeWin() });
          flashSaved(`Resumed on ${host}`);
          renderActiveSection();
        },
        { signal: sectionAc.signal }
      );
      chip.appendChild(rm);
      chips.appendChild(chip);
    }
  }
  pausedCard.appendChild(chips);
  wrap.appendChild(pausedCard);
  return wrap;
}

function buildToolsSection() {
  const wrap = el("div", { class: "settings-sections" });
  const dusk = DuskMod.readDuskConfig();

  const duskCard = el("section", { class: "settings-card" });
  duskCard.appendChild(el("h3", { class: "card-heading" }, "Dusk — Smart Page Darkener (Ctrl+Shift+D)"));

  duskCard.appendChild(
    buildToggleRow(
      "Auto-Darken Light Websites",
      "Automatically darken bright pages when Breeze is in Dark look; skips sites that are already natively dark.",
      dusk.enabled,
      (checked) => Services.prefs.setBoolPref("breeze.dusk.enabled", checked),
      "pref-dusk-enabled"
    )
  );

  duskCard.appendChild(
    buildSegmentedRow(
      "Darkening Style",
      "Choose soft low-glare contrast or classic high-contrast filter.",
      [
        { value: "colours", label: "Soft Colours" },
        { value: "filter", label: "Classic Filter" },
      ],
      dusk.mode,
      (val) => Services.prefs.setStringPref("breeze.dusk.mode", val)
    )
  );

  const duskEntries = Object.entries(dusk.sites);
  const duskList = el("div", { class: "item-list", id: "breeze-dusk-sites-list" });
  if (duskEntries.length === 0) {
    duskList.appendChild(el("span", { class: "empty-note" }, "No per-site Dusk overrides saved yet."));
  } else {
    for (const [host, state] of duskEntries) {
      const row = el("div", { class: "list-row", "data-dusk-host": host });
      const left = el("div", { class: "list-row-left" });
      left.appendChild(el("strong", {}, host));
      left.appendChild(el("span", { class: "badge-muted" }, state ? "Always Darken" : "Never Darken"));
      row.appendChild(left);

      const actions = el("div", { class: "space-actions" });
      const toggleBtn = el(
        "button",
        { type: "button", class: "btn-mini", "data-action": "toggle-dusk-site" },
        state ? "Set Off" : "Set On"
      );
      toggleBtn.addEventListener(
        "click",
        () => {
          const updated = DuskMod.setDuskSiteOverride(DuskMod.readDuskConfig().sites, host, !state);
          DuskMod.saveDuskSites(updated.sites);
          DuskMod.broadcastDuskToOpenTabs();
          flashSaved(`${host} ${!state ? "darkened" : "excluded"}`);
          renderActiveSection();
        },
        { signal: sectionAc.signal }
      );
      actions.appendChild(toggleBtn);

      const rm = el(
        "button",
        { type: "button", class: "btn-mini", "data-action": "remove-dusk-site", "aria-label": `Clear Dusk override for ${host}` },
        "Remove"
      );
      rm.addEventListener(
        "click",
        () => {
          const updated = DuskMod.setDuskSiteOverride(DuskMod.readDuskConfig().sites, host, null);
          DuskMod.saveDuskSites(updated.sites);
          DuskMod.broadcastDuskToOpenTabs();
          flashSaved(`Cleared ${host}`);
          renderActiveSection();
        },
        { signal: sectionAc.signal }
      );
      actions.appendChild(rm);
      row.appendChild(actions);
      duskList.appendChild(row);
    }
  }
  duskCard.appendChild(duskList);

  const duskForm = el("form", { class: "inline-form", id: "breeze-add-dusk-site-form" });
  const duskHostInput = el("input", {
    type: "text",
    class: "text-input",
    id: "dusk-host-input",
    placeholder: "e.g. docs.example.com",
    "aria-label": "Dusk website host",
  });
  const duskStateSelect = el("select", {
    class: "select-input",
    id: "dusk-state-select",
    "aria-label": "Dusk override state",
  });
  duskStateSelect.appendChild(el("option", { value: "true" }, "Always Darken (On)"));
  duskStateSelect.appendChild(el("option", { value: "false" }, "Never Darken (Off)"));
  duskForm.appendChild(duskHostInput);
  duskForm.appendChild(duskStateSelect);
  duskForm.appendChild(el("button", { type: "submit", class: "btn-primary" }, "Save Rule"));

  const duskErrEl = el("div", { class: "form-error-note", id: "dusk-form-error", role: "alert" });
  duskErrEl.hidden = true;

  duskForm.addEventListener(
    "submit",
    (ev) => {
      ev.preventDefault();
      const normalizedHost = DuskMod.normalizeDuskHost(duskHostInput.value);
      if (!normalizedHost) {
        duskErrEl.textContent = "Enter a valid http/https hostname.";
        duskErrEl.hidden = false;
        return;
      }
      duskErrEl.hidden = true;
      duskErrEl.textContent = "";
      const desiredState = duskStateSelect.value !== "false";
      const updated = DuskMod.setDuskSiteOverride(DuskMod.readDuskConfig().sites, normalizedHost, desiredState);
      DuskMod.saveDuskSites(updated.sites);
      DuskMod.broadcastDuskToOpenTabs();
      flashSaved("Dusk rule saved");
      renderActiveSection();
    },
    { signal: sectionAc.signal }
  );
  duskCard.appendChild(duskForm);
  duskCard.appendChild(duskErrEl);
  wrap.appendChild(duskCard);

  // Element Curtain rules card
  const curtainCard = el("section", { class: "settings-card" });
  curtainCard.appendChild(el("h3", { class: "card-heading" }, "Element Curtain — Hidden Elements (Ctrl+Shift+H / U)"));
  const store = CurtainMod.loadCurtainStore();
  const hosts = Object.keys(store);
  const listEl = el("div", { class: "item-list", id: "breeze-curtain-rules-list" });
  if (hosts.length === 0) {
    listEl.appendChild(
      el("span", { class: "empty-note" }, "No hidden elements saved. Press Ctrl+Shift+H on any website to zap clutter.")
    );
  } else {
    for (const host of hosts) {
      const rules = store[host];
      const group = el("div", { class: "rule-group", "data-curtain-host": host });
      const groupHead = el("div", { class: "rule-group-head" });
      const left = el("div", { class: "list-row-left" });
      left.appendChild(el("strong", {}, host));
      left.appendChild(el("span", { class: "badge-muted" }, `${rules.length} hidden`));
      groupHead.appendChild(left);

      const clearBtn = el(
        "button",
        { type: "button", class: "btn-danger", "data-action": "clear-curtain-host" },
        "Restore All"
      );
      clearBtn.addEventListener(
        "click",
        () => {
          CurtainMod.clearVeilsForHost(host, getTopChromeWin());
          flashSaved(`Restored ${host}`);
          renderActiveSection();
        },
        { signal: sectionAc.signal }
      );
      groupHead.appendChild(clearBtn);
      group.appendChild(groupHead);

      const itemsWrap = el("div", { class: "rule-items" });
      for (const rule of rules) {
        const itemRow = el("div", { class: "rule-item", "data-selector": rule.selector });
        const meta = el("div", { class: "rule-item-meta" });
        meta.appendChild(el("span", { class: "setting-label" }, rule.label || "Element"));
        meta.appendChild(el("code", { class: "rule-selector-code" }, rule.selector));

        const rmBtn = el(
          "button",
          {
            type: "button",
            class: "btn-mini",
            "data-action": "remove-curtain-rule",
            "aria-label": `Remove ${rule.selector} on ${host}`,
          },
          "Remove"
        );
        rmBtn.addEventListener(
          "click",
          () => {
            CurtainMod.unhideSelectorForHost(host, rule.selector, getTopChromeWin());
            flashSaved(`Removed rule on ${host}`);
            renderActiveSection();
          },
          { signal: sectionAc.signal }
        );
        itemRow.appendChild(meta);
        itemRow.appendChild(rmBtn);
        itemsWrap.appendChild(itemRow);
      }
      group.appendChild(itemsWrap);
      listEl.appendChild(group);
    }
  }
  curtainCard.appendChild(listEl);

  const curtainForm = el("form", { class: "inline-form", id: "breeze-add-curtain-rule-form" });
  const curtainHostInput = el("input", {
    type: "text",
    class: "text-input",
    id: "curtain-host-input",
    placeholder: "Site (e.g. example.com)",
    "aria-label": "Curtain website host",
  });
  const curtainSelectorInput = el("input", {
    type: "text",
    class: "text-input",
    id: "curtain-selector-input",
    placeholder: "CSS selector (e.g. #cookie-banner)",
    maxlength: "256",
    "aria-label": "Curtain CSS selector",
  });
  const curtainLabelInput = el("input", {
    type: "text",
    class: "text-input",
    id: "curtain-label-input",
    placeholder: "Label (optional)",
    maxlength: "48",
    "aria-label": "Curtain rule label",
  });
  curtainForm.appendChild(curtainHostInput);
  curtainForm.appendChild(curtainSelectorInput);
  curtainForm.appendChild(curtainLabelInput);
  curtainForm.appendChild(el("button", { type: "submit", class: "btn-primary" }, "Hide Selector"));

  const curtainErrEl = el("div", { class: "form-error-note", id: "curtain-form-error", role: "alert" });
  curtainErrEl.hidden = true;

  curtainForm.addEventListener(
    "submit",
    (ev) => {
      ev.preventDefault();
      const res = CurtainMod.addVeilRule(CurtainMod.loadCurtainStore(), curtainHostInput.value, {
        selector: curtainSelectorInput.value,
        label: curtainLabelInput.value,
      });
      if (!res.added) {
        const messages = {
          "invalid-host": "Enter a valid http/https hostname (e.g. example.com).",
          "unsafe-selector": "Unsafe or invalid CSS selector rejected (no @rules, url(), braces, or root selectors).",
          duplicate: "That selector is already hidden on this site.",
          "host-limit": "Maximum rules per site reached.",
          "store-limit": "Maximum stored sites reached.",
        };
        curtainErrEl.textContent = messages[res.reason] || "Unable to add Curtain rule.";
        curtainErrEl.hidden = false;
        return;
      }
      curtainErrEl.hidden = true;
      curtainErrEl.textContent = "";
      const saved = CurtainMod.saveCurtainStore(res.store);
      CurtainMod.broadcastCurtainCssForHost(res.host, saved);
      flashSaved("Curtain rule saved");
      renderActiveSection();
    },
    { signal: sectionAc.signal }
  );
  curtainCard.appendChild(curtainForm);
  curtainCard.appendChild(curtainErrEl);
  wrap.appendChild(curtainCard);
  return wrap;
}

function buildBangsSection() {
  const wrap = el("div", { class: "settings-sections" });

  const toggleCard = el("section", { class: "settings-card" });
  toggleCard.appendChild(el("h3", { class: "card-heading" }, "!Bang Shortcuts"));
  toggleCard.appendChild(
    buildToggleRow(
      "Enable !Bang shortcuts in URL bar & Command Bar",
      `Type triggers like !yt lofi, !gh breeze, or !mdn grid to search directly across ${BangsMod.BREEZE_BANGS.length} built-in engines.`,
      Services.prefs.getBoolPref("breeze.bangs.enabled", true),
      (checked) => {
        Services.prefs.setBoolPref("breeze.bangs.enabled", checked);
      },
      "pref-bangs-enabled"
    )
  );
  wrap.appendChild(toggleCard);

  const listCard = el("section", { class: "settings-card" });
  listCard.appendChild(el("h3", { class: "card-heading" }, `Built-In Registry (${BangsMod.BREEZE_BANGS.length})`));

  const toolbar = el("div", { class: "bangs-toolbar" });
  const filterInput = el("input", {
    type: "search",
    class: "text-input bangs-search-input",
    id: "breeze-bangs-search",
    placeholder: "Filter by trigger (!yt), name, category, or domain…",
    "aria-label": "Filter bang shortcuts",
  });
  const countBadge = el(
    "span",
    { class: "badge-muted", id: "breeze-bangs-count" },
    `${BangsMod.BREEZE_BANGS.length} of ${BangsMod.BREEZE_BANGS.length} shortcuts`
  );
  toolbar.appendChild(filterInput);
  toolbar.appendChild(countBadge);
  listCard.appendChild(toolbar);

  const tableWrap = el("div", { class: "bangs-table-wrap" });
  const table = el("table", { class: "bangs-table", id: "breeze-bangs-table" });
  const thead = el("thead");
  const headRow = el("tr");
  for (const col of ["Trigger", "Name", "Category", "Domain"]) {
    headRow.appendChild(el("th", {}, col));
  }
  thead.appendChild(headRow);
  const tbody = el("tbody", { id: "breeze-bangs-tbody" });

  const renderRows = (queryText) => {
    const q = String(queryText || "").trim().replace(/^!/, "").toLowerCase();
    const matches = BangsMod.BREEZE_BANGS.filter((b) => {
      if (!q) return true;
      const domain = extractDomain(b.homeUrl).toLowerCase();
      return (
        b.tag.toLowerCase().includes(q) ||
        b.aliases.some((a) => a.toLowerCase().includes(q)) ||
        b.name.toLowerCase().includes(q) ||
        b.category.toLowerCase().includes(q) ||
        domain.includes(q)
      );
    });

    tbody.replaceChildren();
    countBadge.textContent = `${matches.length} of ${BangsMod.BREEZE_BANGS.length} shortcuts`;

    if (matches.length === 0) {
      const emptyTr = el("tr");
      const emptyTd = el("td", { colspan: "4", class: "empty-note" }, "No !bang shortcuts match your filter.");
      emptyTr.appendChild(emptyTd);
      tbody.appendChild(emptyTr);
      return;
    }

    for (const bang of matches) {
      const tr = el("tr", { "data-bang-tag": bang.tag });
      const triggerTd = el("td");
      triggerTd.appendChild(el("kbd", { class: "keycap" }, `!${bang.tag}`));
      if (bang.aliases.length > 0) {
        triggerTd.appendChild(
          el("span", { class: "bangs-alias-note" }, bang.aliases.map((a) => `!${a}`).join(", "))
        );
      }
      tr.appendChild(triggerTd);
      tr.appendChild(el("td", {}, bang.name));
      const catTd = el("td");
      catTd.appendChild(el("span", { class: "badge-muted" }, bang.category));
      tr.appendChild(catTd);
      tr.appendChild(el("td", { class: "bangs-domain-cell" }, extractDomain(bang.homeUrl)));
      tbody.appendChild(tr);
    }
  };

  renderRows("");
  filterInput.addEventListener("input", () => renderRows(filterInput.value), { signal: sectionAc.signal });

  table.appendChild(thead);
  table.appendChild(tbody);
  tableWrap.appendChild(table);
  listCard.appendChild(tableWrap);
  wrap.appendChild(listCard);
  return wrap;
}

function buildShortcutsSection() {
  const wrap = el("div", { class: "settings-sections" });
  const card = el("section", { class: "settings-card" });
  card.appendChild(el("h3", { class: "card-heading" }, "Active Breeze Shortcuts"));

  const overrides = ShortcutsMod.loadShortcutOverrides();
  const effective = ShortcutsMod.resolveEffectiveShortcuts(overrides);
  const conflicts = ShortcutsMod.detectShortcutConflicts(overrides);

  if (conflicts.length > 0) {
    const banner = el(
      "div",
      { class: "conflict-banner", id: "breeze-shortcut-conflicts", role: "alert" },
      `Shortcut conflict detected on ${conflicts[0].combo} (${conflicts[0].commands.join(" vs ")}).`
    );
    card.appendChild(banner);
  }

  const saveOverrides = (nextOverrides, msg) => {
    Services.prefs.setStringPref("breeze.shortcuts.overrides", JSON.stringify(nextOverrides));
    capturingCommandId = null;
    flashSaved(msg);
    renderActiveSection();
  };

  if (capturingCommandId) {
    const onCaptureKey = (ev) => {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      if (ev.key === "Escape") {
        capturingCommandId = null;
        renderActiveSection();
        return;
      }
      const combo = formatKeyEventAsCombo(ev);
      if (!combo) return;
      const next = { ...overrides, [capturingCommandId]: combo };
      saveOverrides(next, `Bound to ${combo}`);
    };
    window.addEventListener("keydown", onCaptureKey, { capture: true, signal: sectionAc.signal });
  }

  const table = el("table", { class: "shortcut-table" });
  const tbody = el("tbody");

  for (const cmd of ShortcutsMod.BREEZE_SHORTCUTS) {
    const tr = el("tr", { "data-command-id": cmd.id });
    tr.appendChild(el("td", {}, cmd.title));
    const parsed = effective.get(cmd.id);
    const comboText = parsed ? ShortcutsMod.formatShortcutCombo(parsed) : "Unassigned";
    const keyTd = el("td");
    const controls = el("div", { class: "shortcut-controls" });
    controls.appendChild(el("kbd", { class: "keycap" }, comboText));

    const isRecording = capturingCommandId === cmd.id;
    const rebindBtn = el(
      "button",
      {
        type: "button",
        class: isRecording ? "btn-mini recording" : "btn-mini",
        "data-action": "rebind-shortcut",
      },
      isRecording ? "Press keys…" : "Rebind"
    );
    rebindBtn.addEventListener(
      "click",
      () => {
        capturingCommandId = isRecording ? null : cmd.id;
        renderActiveSection();
      },
      { signal: sectionAc.signal }
    );
    controls.appendChild(rebindBtn);

    const clearBtn = el(
      "button",
      { type: "button", class: "btn-mini", "data-action": "clear-shortcut" },
      "Clear"
    );
    clearBtn.addEventListener(
      "click",
      () => {
        const next = { ...overrides, [cmd.id]: null };
        saveOverrides(next, `Cleared ${cmd.title}`);
      },
      { signal: sectionAc.signal }
    );
    controls.appendChild(clearBtn);

    if (Object.prototype.hasOwnProperty.call(overrides, cmd.id)) {
      const resetBtn = el(
        "button",
        { type: "button", class: "btn-mini", "data-action": "reset-shortcut" },
        "Reset"
      );
      resetBtn.addEventListener(
        "click",
        () => {
          const next = { ...overrides };
          delete next[cmd.id];
          saveOverrides(next, `Reset ${cmd.title}`);
        },
        { signal: sectionAc.signal }
      );
      controls.appendChild(resetBtn);
    }

    keyTd.appendChild(controls);
    tr.appendChild(keyTd);
    tbody.appendChild(tr);
  }

  table.appendChild(tbody);
  card.appendChild(table);
  wrap.appendChild(card);
  return wrap;
}

function renderNav() {
  const nav = document.getElementById("settings-nav");
  if (!nav) return;
  navAc.abort();
  navAc = new AbortController();
  nav.replaceChildren();

  for (const cat of CATEGORIES) {
    const btn = el("button", {
      type: "button",
      class: cat.id === activeCategory ? "rail-item active" : "rail-item",
      "data-category": cat.id,
    });
    const iconSpan = el("span", { class: "rail-item-icon" });
    iconSpan.appendChild(buildSvg(cat.icon));
    btn.appendChild(iconSpan);
    btn.appendChild(el("span", {}, cat.label));
    btn.addEventListener(
      "click",
      () => {
        capturingCommandId = null;
        activeCategory = cat.id;
        try {
          window.history.replaceState(null, "", `#${cat.id}`);
        } catch {
          // ignore history errors in restricted frames
        }
        renderNav();
        renderActiveSection();
      },
      { signal: navAc.signal }
    );
    nav.appendChild(btn);
  }
}

function renderActiveSection() {
  const cat = CATEGORIES.find((c) => c.id === activeCategory) || CATEGORIES[0];
  const titleEl = document.getElementById("section-title");
  const subEl = document.getElementById("section-subtitle");
  const hostEl = document.getElementById("settings-sections");
  if (!hostEl) return;

  if (titleEl) titleEl.textContent = cat.title;
  if (subEl) subEl.textContent = cat.subtitle;

  sectionAc.abort();
  sectionAc = new AbortController();
  hostEl.replaceChildren();

  let content = null;
  switch (cat.id) {
    case "appearance":
      content = buildAppearanceSection();
      break;
    case "general":
      content = buildGeneralSection();
      break;
    case "spaces":
      content = buildSpacesSection();
      break;
    case "sleep":
      content = buildSleepSection();
      break;
    case "shield":
      content = buildShieldSection();
      break;
    case "tools":
      content = buildToolsSection();
      break;
    case "bangs":
      content = buildBangsSection();
      break;
    case "shortcuts":
      content = buildShortcutsSection();
      break;
    default:
      content = buildAppearanceSection();
  }
  hostEl.appendChild(content);
}

function initSettingsPage() {
  const initialHashCategory = resolveCategoryFromHash(window.location.hash);
  if (initialHashCategory) {
    activeCategory = initialHashCategory;
  }

  syncSettingsTheme();
  renderNav();
  renderActiveSection();

  const railFxPrefsBtn = document.getElementById("open-firefox-prefs-rail-btn");
  if (railFxPrefsBtn) {
    railFxPrefsBtn.addEventListener("click", () => openInternalPage("about:preferences"), {
      signal: pageAc.signal,
    });
  }

  window.addEventListener(
    "hashchange",
    () => {
      const nextCategory = resolveCategoryFromHash(window.location.hash) || "appearance";
      if (nextCategory !== activeCategory) {
        capturingCommandId = null;
        activeCategory = nextCategory;
        renderNav();
        renderActiveSection();
      }
    },
    { signal: pageAc.signal }
  );

  // Only re-render structural list sections on external pref updates — never destroy
  // DOM/focus/scroll while the user is actively interacting with inputs or toggles.
  const STRUCTURAL_PREFS = new Set([
    "breeze.spaces.list",
    "breeze.sleep.keepAwakeHosts",
    "breeze.sleep.archivedTabs",
    "breeze.curtain.rules",
    "breeze.dusk.overrides",
    "breeze.shortcuts.overrides",
  ]);
  let rendering = false;
  const prefObserver = {
    observe(_s, _t, data) {
      syncSettingsTheme();
      if (rendering || capturingCommandId) return;
      if (!data || !STRUCTURAL_PREFS.has(data)) return;
      const activeEl = document.activeElement;
      const tag = activeEl?.tagName?.toLowerCase?.() || "";
      if (tag === "input" || tag === "textarea" || tag === "select") {
        return;
      }
      rendering = true;
      try {
        renderActiveSection();
      } finally {
        rendering = false;
      }
    },
  };
  Services.prefs.addObserver("breeze.", prefObserver);

  window.addEventListener(
    "unload",
    () => {
      pageAc.abort();
      navAc.abort();
      sectionAc.abort();
      if (statusTimer) {
        clearTimeout(statusTimer);
        statusTimer = null;
      }
      try {
        Services.prefs.removeObserver("breeze.", prefObserver);
      } catch {
        // ignore
      }
    },
    { once: true }
  );
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initSettingsPage, { once: true });
} else {
  initSettingsPage();
}
