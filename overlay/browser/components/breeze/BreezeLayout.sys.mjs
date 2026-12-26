/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BreezeLayout — Thin layout controller delegating directly to Firefox 162's
 * native Vertical Tabs, collapsible/expand-on-hover Sidebar, Split View, and Reader Mode.
 */

const LAST_VISIBILITY_PREF = "breeze.sidebar.lastVisibility";
const SIDEBAR_WIDTH_ORDER = ["s", "m", "l"];
const LAYOUT_OBSERVED_PREFS = [
  "sidebar.verticalTabs",
  "sidebar.position_start",
  "sidebar.visibility",
  "breeze.ui.compactToolbar",
  "breeze.ui.sidebarWidth",
  "breeze.ui.foldToRail",
  "breeze.ui.sidebarRail",
  "breeze.ui.sidebarUrlBar",
];
const BLOCKING_OVERLAY_IDS = [
  "breeze-space-menu",
  "breeze-site-card",
  "breeze-unveil-panel",
  "breeze-command-backdrop",
];
const HOVER_EDGE_ID = "breeze-sidebar-hover-edge";
const SIDEBAR_HIDE_HYSTERESIS_PX = 20;
const layoutControllers = new WeakMap();
const floatingUrlBarStates = new WeakMap();
const NEWTAB_SEARCH_HIDE_CSS =
  '@-moz-document url("about:newtab"), url("about:home") { .search-wrapper .search-inner-wrapper { visibility: hidden !important; pointer-events: none !important; } }';
let floatingUrlBarOpenCount = 0;
let newtabSearchHideSheetUri = null;

function getStyleSheetService() {
  if (typeof Cc === "undefined" || typeof Ci === "undefined") return null;
  try {
    return Cc["@mozilla.org/content/style-sheet-service;1"].getService(
      Ci.nsIStyleSheetService
    );
  } catch {
    return null;
  }
}

function registerNewtabSearchHideSheet() {
  const sss = getStyleSheetService();
  if (!sss || typeof Services === "undefined" || !Services.io) return;
  try {
    if (!newtabSearchHideSheetUri) {
      const spec = `data:text/css;charset=utf-8,${encodeURIComponent(
        NEWTAB_SEARCH_HIDE_CSS
      )}`;
      newtabSearchHideSheetUri = Services.io.newURI(spec);
    }
    if (!sss.sheetRegistered(newtabSearchHideSheetUri, sss.USER_SHEET)) {
      sss.loadAndRegisterSheet(newtabSearchHideSheetUri, sss.USER_SHEET);
    }
  } catch {
    // Ignore in restricted / mock environments
  }
}

function unregisterNewtabSearchHideSheet() {
  const sss = getStyleSheetService();
  if (!sss || !newtabSearchHideSheetUri) return;
  try {
    if (sss.sheetRegistered(newtabSearchHideSheetUri, sss.USER_SHEET)) {
      sss.unregisterSheet(newtabSearchHideSheetUri, sss.USER_SHEET);
    }
  } catch {
    // ignore
  }
  newtabSearchHideSheetUri = null;
}

const timerLazy = {};
if (typeof ChromeUtils !== "undefined" && typeof ChromeUtils.defineESModuleGetters === "function") {
  ChromeUtils.defineESModuleGetters(timerLazy, {
    setTimeout: "resource://gre/modules/Timer.sys.mjs",
    clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  });
}

function getTimerFns(win) {
  if (typeof win?.setTimeout === "function" && typeof win?.clearTimeout === "function") {
    return {
      schedule: (fn, ms) => win.setTimeout(fn, ms),
      cancel: (id) => win.clearTimeout(id),
    };
  }
  if (
    typeof globalThis.setTimeout === "function" &&
    typeof globalThis.clearTimeout === "function"
  ) {
    return {
      schedule: (fn, ms) => globalThis.setTimeout(fn, ms),
      cancel: (id) => globalThis.clearTimeout(id),
    };
  }
  return {
    schedule: (fn, ms) => timerLazy.setTimeout(fn, ms),
    cancel: (id) => timerLazy.clearTimeout(id),
  };
}

function clearSidebarHideTimer(win) {
  const ctrl = win && layoutControllers.get(win);
  if (ctrl?.hideTimer != null) {
    try {
      ctrl.cancelHideTimer?.(ctrl.hideTimer);
    } catch {
      // ignore
    }
    ctrl.hideTimer = null;
    ctrl.cancelHideTimer = null;
  }
}

function clearSidebarRevealTimer(win) {
  const ctrl = win && layoutControllers.get(win);
  if (ctrl?.revealTimer != null) {
    try {
      ctrl.cancelRevealTimer?.(ctrl.revealTimer);
    } catch {
      // ignore
    }
    ctrl.revealTimer = null;
    ctrl.cancelRevealTimer = null;
  }
}

function isFullscreenWindow(win) {
  const root = win?.document?.documentElement;
  return Boolean(
    win?.fullScreen ||
      root?.hasAttribute?.("inFullscreen") ||
      root?.hasAttribute?.("inDOMFullscreen")
  );
}

function isPopupElementOpen(el) {
  if (!el) return false;
  if (el.state === "open" || el.state === "showing") return true;
  if (el.getAttribute?.("panelopen") === "true" || el.hasAttribute?.("panelopen")) {
    return true;
  }
  if (el.getAttribute?.("state") === "open") return true;
  return false;
}

function hasAnyOpenPopup(doc, selector = "menupopup, panel") {
  if (!doc) return false;
  if (typeof doc.querySelectorAll === "function") {
    try {
      for (const el of doc.querySelectorAll(selector)) {
        if (isPopupElementOpen(el)) return true;
      }
    } catch {
      // ignore
    }
  }
  return false;
}

function setSidebarLauncherExpanded(win, expanded) {
  const ctrl = win?.SidebarController;
  const doc = win?.document;
  const val = Boolean(expanded);
  try {
    if (ctrl?._state) {
      if (ctrl._state.launcherExpanded !== val) {
        ctrl._state.launcherExpanded = val;
      }
    }
    const sidebarMain = doc?.querySelector?.("sidebar-main");
    if (sidebarMain) {
      if ("expanded" in sidebarMain && sidebarMain.expanded !== val) {
        sidebarMain.expanded = val;
      }
      sidebarMain.toggleAttribute?.("expanded", val);
      if (val && sidebarMain.buttonsWrapper?.style) {
        sidebarMain.buttonsWrapper.style.height = "";
      }
    }
    const tabContainer = win?.gBrowser?.tabContainer || doc?.getElementById?.("tabbrowser-tabs");
    tabContainer?.toggleAttribute?.("expanded", val);
    ctrl?.sidebarContainer?.toggleAttribute?.("sidebar-launcher-expanded", val);
    doc?.getElementById?.("sidebar-main")?.toggleAttribute?.("sidebar-launcher-expanded", val);
    doc?.getElementById?.("tabbrowser-tabbox")?.toggleAttribute?.("sidebar-launcher-expanded", val);
  } catch {
    // ignore
  }
}

function hasBlockingFloatingOverlay(doc, state) {
  if (!doc) return false;
  if (state?.dragging) {
    return true;
  }
  if (doc.documentElement?.getAttribute?.("breeze-floating-urlbar") === "true") {
    return true;
  }
  if (typeof doc.getElementById === "function") {
    for (const id of BLOCKING_OVERLAY_IDS) {
      if (doc.getElementById(id)) {
        return true;
      }
    }
  }
  if (hasAnyOpenPopup(doc, "menupopup, panel")) {
    return true;
  }
  return false;
}

function isNodeInsideUrlbar(node, urlbarEl) {
  if (!node || !urlbarEl) return false;
  let cur = node;
  while (cur) {
    if (cur === urlbarEl) return true;
    if (typeof urlbarEl.contains === "function" && urlbarEl.contains(cur)) {
      return true;
    }
    if (cur.closest?.("#urlbar") === urlbarEl) {
      return true;
    }
    const rootNode = typeof cur.getRootNode === "function" ? cur.getRootNode() : null;
    const next = rootNode && rootNode !== cur && rootNode.host ? rootNode.host : cur.parentNode || null;
    if (!next || next === cur) break;
    cur = next;
  }
  return false;
}

function clearFloatingTimer(state, timerKey, cancelKey) {
  if (state?.[timerKey] != null) {
    try {
      state[cancelKey]?.(state[timerKey]);
    } catch {
      // ignore
    }
    state[timerKey] = null;
    state[cancelKey] = null;
  }
}

export const SIDEBAR_HOVER_EDGE_PX = 4;
export const SIDEBAR_REVEAL_DELAY_MS = 60;
export const SIDEBAR_HIDE_DELAY_MS = 180;

export const SIDEBAR_WIDTH_PRESETS = Object.freeze({
  s: 190,
  m: 240,
  l: 300,
});

export function normalizeSidebarWidthPreset(raw) {
  if (typeof raw !== "string") return "m";
  const key = raw.trim().toLowerCase();
  return Object.hasOwn(SIDEBAR_WIDTH_PRESETS, key) ? key : "m";
}

export function getLayoutState(prefsBranch = Services.prefs) {
  const verticalTabs = prefsBranch.getBoolPref("sidebar.verticalTabs", true);
  const sidebarVisibility = prefsBranch.getStringPref("sidebar.visibility", "always-show");
  const compactToolbar = prefsBranch.getBoolPref("breeze.ui.compactToolbar", false);
  return {
    verticalTabs,
    sidebarPositionStart: prefsBranch.getBoolPref("sidebar.position_start", true),
    sidebarVisibility,
    splitViewEnabled: prefsBranch.getBoolPref("browser.tabs.splitView.enabled", true),
    compactToolbar,
    sidebarWidth: normalizeSidebarWidthPreset(
      prefsBranch.getStringPref("breeze.ui.sidebarWidth", "m")
    ),
    foldToRail: prefsBranch.getBoolPref("breeze.ui.foldToRail", true),
    sidebarRail: prefsBranch.getBoolPref("breeze.ui.sidebarRail", false),
    sidebarUrlBar: prefsBranch.getBoolPref("breeze.ui.sidebarUrlBar", true),
    floatingSidebar: Boolean(
      verticalTabs && (compactToolbar || sidebarVisibility === "expand-on-hover")
    ),
  };
}

export function syncLayoutAttributes(win, prefsBranch = Services.prefs) {
  const root = win?.document?.documentElement;
  if (!root) return;
  const vertical = prefsBranch.getBoolPref("sidebar.verticalTabs", true);
  root.setAttribute("breeze-tabs-layout", vertical ? "vertical" : "top");
  root.setAttribute(
    "breeze-sidebar-side",
    prefsBranch.getBoolPref("sidebar.position_start", true) ? "start" : "end"
  );

  const compactToolbar = prefsBranch.getBoolPref("breeze.ui.compactToolbar", false);
  root.setAttribute("breeze-compact-toolbar", compactToolbar ? "true" : "false");

  const widthPreset = normalizeSidebarWidthPreset(
    prefsBranch.getStringPref("breeze.ui.sidebarWidth", "m")
  );
  root.setAttribute("breeze-sidebar-width", widthPreset);
  root.style?.setProperty?.(
    "--breeze-sidebar-width",
    `${SIDEBAR_WIDTH_PRESETS[widthPreset]}px`
  );

  const sidebarVisibility = prefsBranch.getStringPref("sidebar.visibility", "always-show");
  const sidebarUrlBar = vertical && prefsBranch.getBoolPref("breeze.ui.sidebarUrlBar", true);
  root.setAttribute("breeze-sidebar-urlbar", sidebarUrlBar ? "true" : "false");

  const floatingSidebar = Boolean(
    vertical && (compactToolbar || sidebarVisibility === "expand-on-hover")
  );
  root.setAttribute("breeze-floating-sidebar", floatingSidebar ? "true" : "false");

  if (!floatingSidebar) {
    clearSidebarRevealTimer(win);
    clearSidebarHideTimer(win);
    root.removeAttribute("breeze-sidebar-revealed");
  } else {
    try {
      const ctrl = win?.SidebarController;
      if (typeof ctrl?.toggleExpandOnHover === "function") {
        ctrl.toggleExpandOnHover(false);
      }
      setSidebarLauncherExpanded(win, true);
    } catch {
      // ignore
    }
  }

  const ctrlState = win?.SidebarController?._state;
  const sidebarRail =
    ctrlState && typeof ctrlState.launcherVisible === "boolean"
      ? Boolean(ctrlState.launcherVisible && !ctrlState.launcherExpanded)
      : prefsBranch.getBoolPref("breeze.ui.sidebarRail", false);
  root.setAttribute("breeze-sidebar-rail", sidebarRail ? "true" : "false");
}

/**
 * Check whether the floating zero-strip sidebar is currently revealed.
 */
export function isFloatingSidebarRevealed(win) {
  return win?.document?.documentElement?.getAttribute?.("breeze-sidebar-revealed") === "true";
}

/**
 * Reveal the floating sidebar immediately and ensure it renders expanded (not an icon strip).
 */
export function revealFloatingSidebar(win) {
  const doc = win?.document;
  const root = doc?.documentElement;
  if (!win || !root || isFullscreenWindow(win)) return false;
  clearSidebarRevealTimer(win);
  clearSidebarHideTimer(win);
  root.setAttribute("breeze-sidebar-revealed", "true");
  try {
    win?.SidebarController?.toggleExpandOnHover?.(false);
  } catch {
    // ignore
  }
  setSidebarLauncherExpanded(win, true);
  return true;
}

export function scheduleRevealFloatingSidebar(win, { immediate = false } = {}) {
  const doc = win?.document;
  const root = doc?.documentElement;
  if (!win || !root || isFullscreenWindow(win)) return false;
  if (isFloatingSidebarRevealed(win)) {
    clearSidebarHideTimer(win);
    return true;
  }
  if (immediate || SIDEBAR_REVEAL_DELAY_MS <= 0) {
    return revealFloatingSidebar(win);
  }
  const ctrl = layoutControllers.get(win);
  if (ctrl?.revealTimer != null) return true;
  const { schedule, cancel } = getTimerFns(win);
  const timerId = schedule(() => {
    if (ctrl) {
      ctrl.revealTimer = null;
      ctrl.cancelRevealTimer = null;
    }
    if (win?.document?.documentElement?.getAttribute?.("breeze-floating-sidebar") === "true") {
      revealFloatingSidebar(win);
    }
  }, SIDEBAR_REVEAL_DELAY_MS);
  if (ctrl) {
    ctrl.revealTimer = timerId;
    ctrl.cancelRevealTimer = cancel;
  }
  return true;
}

/**
 * Hide the floating sidebar either immediately or after SIDEBAR_HIDE_DELAY_MS.
 */
export function hideFloatingSidebar(win, { immediate = false } = {}) {
  const doc = win?.document;
  const root = doc?.documentElement;
  if (!win || !root) return false;
  clearSidebarRevealTimer(win);
  const ctrl = layoutControllers.get(win);
  if (!immediate && hasBlockingFloatingOverlay(doc, ctrl)) {
    return false;
  }
  if (!immediate && ctrl?.hideTimer != null) {
    return true;
  }
  clearSidebarHideTimer(win);
  if (immediate) {
    root.removeAttribute("breeze-sidebar-revealed");
    return true;
  }
  const { schedule, cancel } = getTimerFns(win);
  const timerId = schedule(() => {
    if (ctrl) {
      ctrl.hideTimer = null;
      ctrl.cancelHideTimer = null;
    }
    if (hasBlockingFloatingOverlay(win?.document, ctrl)) {
      return;
    }
    try {
      win?.document?.documentElement?.removeAttribute("breeze-sidebar-revealed");
    } catch {
      // ignore
    }
  }, SIDEBAR_HIDE_DELAY_MS);
  if (ctrl) {
    ctrl.hideTimer = timerId;
    ctrl.cancelHideTimer = cancel;
  }
  return true;
}

/**
 * Toggle embedded sidebar URL bar trigger mode on/off.
 */
export function toggleSidebarUrlBar(win, prefsBranch = Services.prefs) {
  const next = !prefsBranch.getBoolPref("breeze.ui.sidebarUrlBar", true);
  prefsBranch.setBoolPref("breeze.ui.sidebarUrlBar", next);
  syncLayoutAttributes(win, prefsBranch);
  return next;
}

/**
 * Toggle auto-hiding top toolbar (Zen compact mode) on/off.
 */
export function toggleCompactToolbar(win, prefsBranch = Services.prefs) {
  const next = !prefsBranch.getBoolPref("breeze.ui.compactToolbar", false);
  prefsBranch.setBoolPref("breeze.ui.compactToolbar", next);
  syncLayoutAttributes(win, prefsBranch);
  return next;
}

/**
 * Toggle sidebar pin state reliably across Compact Zen Mode and expand-on-hover.
 * Returns true if the sidebar is now pinned open (docked), false if floating.
 */
export function toggleSidebarPin(win, prefsBranch = Services.prefs) {
  const { floatingSidebar } = getLayoutState(prefsBranch);
  if (floatingSidebar) {
    prefsBranch.setBoolPref("breeze.ui.compactToolbar", false);
    prefsBranch.setStringPref("sidebar.visibility", "always-show");
    syncLayoutAttributes(win, prefsBranch);
    return true;
  }
  prefsBranch.setBoolPref("breeze.ui.compactToolbar", true);
  syncLayoutAttributes(win, prefsBranch);
  return false;
}

/**
 * Set sidebar width preset ("s" | "m" | "l").
 */
export function setSidebarWidthPreset(preset, win, prefsBranch = Services.prefs) {
  const normalized = normalizeSidebarWidthPreset(preset);
  prefsBranch.setStringPref("breeze.ui.sidebarWidth", normalized);
  syncLayoutAttributes(win, prefsBranch);
  return normalized;
}

/**
 * Cycle sidebar width preset: s -> m -> l -> s.
 */
export function cycleSidebarWidthPreset(win, prefsBranch = Services.prefs) {
  const current = normalizeSidebarWidthPreset(
    prefsBranch.getStringPref("breeze.ui.sidebarWidth", "m")
  );
  const idx = SIDEBAR_WIDTH_ORDER.indexOf(current);
  const next = SIDEBAR_WIDTH_ORDER[(idx + 1) % SIDEBAR_WIDTH_ORDER.length];
  return setSidebarWidthPreset(next, win, prefsBranch);
}

/**
 * Ctrl+Alt+S: Switch between vertical sidebar tabs and horizontal top tab strip.
 * Preserves "expand-on-hover" across top-strip round-trips instead of clobbering it.
 */
export function toggleSidebarVsTopStrip(win, prefsBranch = Services.prefs) {
  const current = prefsBranch.getBoolPref("sidebar.verticalTabs", true);
  const next = !current;
  if (!next) {
    const curVis = prefsBranch.getStringPref("sidebar.visibility", "always-show");
    if (curVis === "always-show" || curVis === "expand-on-hover") {
      prefsBranch.setStringPref(LAST_VISIBILITY_PREF, curVis);
    }
    prefsBranch.setBoolPref("sidebar.verticalTabs", false);
    prefsBranch.setStringPref("sidebar.visibility", "hide-sidebar");
  } else {
    const restoreVis = prefsBranch.getStringPref(LAST_VISIBILITY_PREF, "always-show");
    const safeVis = restoreVis === "expand-on-hover" ? "expand-on-hover" : "always-show";
    prefsBranch.setBoolPref("sidebar.verticalTabs", true);
    prefsBranch.setStringPref("sidebar.visibility", safeVis);
  }
  syncLayoutAttributes(win, prefsBranch);
  return next;
}

/**
 * Ctrl+B: Fold / unfold sidebar cleanly using Firefox's native SidebarController
 * while preserving expand-on-hover mode.
 */
export function toggleSidebarFold(win, prefsBranch = Services.prefs) {
  if (!prefsBranch.getBoolPref("sidebar.verticalTabs", true)) {
    return prefsBranch.getStringPref("sidebar.visibility", "hide-sidebar");
  }
  const vis = prefsBranch.getStringPref("sidebar.visibility", "always-show");
  if (prefsBranch.getBoolPref("breeze.ui.foldToRail", true) && vis === "always-show") {
    let railActive;
    const ctrl = win?.SidebarController;
    if (ctrl?._state) {
      const nextExpanded = !ctrl._state.launcherExpanded;
      setSidebarLauncherExpanded(win, nextExpanded);
      railActive = !nextExpanded;
      try {
        ctrl.updateToolbarButton?.();
      } catch {
        // Pref update remains authoritative
      }
    } else {
      railActive = !prefsBranch.getBoolPref("breeze.ui.sidebarRail", false);
    }
    prefsBranch.setBoolPref("breeze.ui.sidebarRail", railActive);
    syncLayoutAttributes(win, prefsBranch);
    return railActive ? "rail" : "always-show";
  }

  if (vis !== "hide-sidebar") {
    prefsBranch.setStringPref(LAST_VISIBILITY_PREF, vis);
    prefsBranch.setStringPref("sidebar.visibility", "hide-sidebar");
    try {
      if (win?.SidebarController?._state?.launcherVisible && typeof win.SidebarController.handleToolbarButtonClick === "function") {
        win.SidebarController.handleToolbarButtonClick();
      }
    } catch {
      // Pref update remains authoritative
    }
    return "hide-sidebar";
  }

  const restoreVis = prefsBranch.getStringPref(LAST_VISIBILITY_PREF, "always-show");
  const next = restoreVis === "expand-on-hover" ? "expand-on-hover" : "always-show";
  prefsBranch.setStringPref("sidebar.visibility", next);
  try {
    if (win?.SidebarController && typeof win.SidebarController.handleToolbarButtonClick === "function") {
      if (!win.SidebarController._state?.launcherVisible) {
        win.SidebarController.handleToolbarButtonClick();
      }
    }
  } catch {
    // Pref update remains authoritative
  }
  return next;
}

/**
 * Ctrl+Shift+E: Toggle floating auto-hide sidebar (expand-on-hover <-> always-show).
 */
export function toggleFloatingSidebar(prefsBranch = Services.prefs) {
  const vis = prefsBranch.getStringPref("sidebar.visibility", "always-show");
  const next = vis === "expand-on-hover" ? "always-show" : "expand-on-hover";
  prefsBranch.setStringPref("sidebar.visibility", next);
  prefsBranch.setStringPref(LAST_VISIBILITY_PREF, next);
  return next;
}

/**
 * Flip sidebar between left (position_start = true) and right (position_start = false).
 */
export function toggleSidebarPosition(win, prefsBranch = Services.prefs) {
  const current = prefsBranch.getBoolPref("sidebar.position_start", true);
  const next = !current;
  prefsBranch.setBoolPref("sidebar.position_start", next);
  if (win?.SidebarController && typeof win.SidebarController.setPosition === "function") {
    try {
      win.SidebarController.setPosition();
    } catch {
      // Pref update remains authoritative
    }
  }
  syncLayoutAttributes(win, prefsBranch);
  return next;
}

/**
 * Ctrl+Alt+N: Trigger native Firefox 162 Split View on the active tab.
 */
export function splitCurrentTab(win, prefsBranch = Services.prefs) {
  if (!win?.gBrowser) return false;
  if (!prefsBranch.getBoolPref("browser.tabs.splitView.enabled", true)) {
    return false;
  }
  const active = win.gBrowser.selectedTab;
  if (active?.splitview) {
    return false;
  }
  const cmd = win.document?.getElementById("Browser:AddTabSplitView");
  if (cmd && typeof cmd.doCommand === "function") {
    cmd.doCommand();
    return true;
  }
  if (typeof win.gBrowser.addTabSplitView === "function" && active) {
    const companion = win.gBrowser.addTrustedTab("about:newtab", { inBackground: false });
    try {
      win.gBrowser.addTabSplitView([active, companion]);
      return true;
    } catch {
      try {
        win.gBrowser.removeTab(companion);
      } catch {
        // ignore
      }
      return false;
    }
  }
  return false;
}

/**
 * Separate active native Split View back into independent tabs.
 */
export function separateSplitView(win) {
  const cmd = win?.document?.getElementById("Browser:SeparateTabSplitView");
  if (cmd && typeof cmd.doCommand === "function") {
    cmd.doCommand();
    return true;
  }
  return false;
}

/**
 * Alt+R: Toggle native Firefox Reader Mode on the current tab.
 */
export function toggleReaderMode(win) {
  const cmd = win?.document?.getElementById("View:ReaderView");
  if (cmd && typeof cmd.doCommand === "function") {
    cmd.doCommand();
    return true;
  }
  const btn = win?.document?.getElementById("reader-mode-button");
  if (btn && !btn.hidden) {
    btn.click();
    return true;
  }
  return false;
}

/**
 * Alt+E: Floating native #urlbar overlay (zero custom URL bar re-implementation).
 */
export function isFloatingUrlBarOpen(win) {
  return Boolean(win && floatingUrlBarStates.has(win));
}

export function closeFloatingUrlBar(win) {
  if (!win) return false;
  const state = floatingUrlBarStates.get(win);
  if (!state) return false;
  floatingUrlBarStates.delete(win);
  if (state.countedNewtabSheet) {
    state.countedNewtabSheet = false;
    floatingUrlBarOpenCount = Math.max(0, floatingUrlBarOpenCount - 1);
    if (floatingUrlBarOpenCount === 0) {
      unregisterNewtabSearchHideSheet();
    }
  }
  clearFloatingTimer(state, "enterCloseTimer", "cancelEnterCloseTimer");
  clearFloatingTimer(state, "blurCloseTimer", "cancelBlurCloseTimer");
  clearFloatingTimer(state, "rowPickCloseTimer", "cancelRowPickCloseTimer");
  state.pointerDownInsideUrlbar = false;
  try {
    state.ac.abort();
  } catch {
    // ignore
  }
  try {
    win.document?.documentElement?.removeAttribute("breeze-floating-urlbar");
  } catch {
    // ignore
  }
  try {
    state.backdrop?.remove?.();
  } catch {
    // ignore
  }
  try {
    win.gURLBar?.view?.close?.();
  } catch {
    // ignore
  }
  try {
    win.gURLBar?.blur?.();
  } catch {
    // ignore
  }
  return true;
}

export function openFloatingUrlBar(win, options = {}) {
  const {
    skipSelect = false,
    skipQuery = false,
    preserveValue = false,
    initialValue = null,
  } = options || {};
  const doc = win?.document;
  const root = doc?.documentElement;
  if (!doc || !root) return false;

  // Never stack two competing modals: dismiss standalone command bar and other Breeze popovers
  try {
    doc.getElementById?.("breeze-command-backdrop")?.remove?.();
  } catch {
    // ignore
  }
  try {
    if (typeof win.dispatchEvent === "function" && typeof win.CustomEvent === "function") {
      win.dispatchEvent(
        new win.CustomEvent("breeze:overlay-opening", { detail: { overlay: "floating-urlbar" } })
      );
    }
  } catch {
    // ignore
  }

  const focusUrlbar = () => {
    try {
      if (typeof initialValue === "string" && win.gURLBar) {
        win.gURLBar.value = initialValue;
      }
      if (preserveValue && typeof win.gURLBar?.inputField?.focus === "function") {
        win.gURLBar.inputField.focus();
      } else {
        win.gURLBar?.focus?.();
      }
      if (typeof initialValue === "string" && win.gURLBar?.inputField) {
        const len = initialValue.length;
        win.gURLBar.inputField.setSelectionRange?.(len, len);
      } else if (!skipSelect) {
        win.gURLBar?.select?.();
      }
    } catch {
      // ignore
    }
    if (!skipQuery) {
      try {
        const queryOpts = { allowAutofill: false };
        if (typeof initialValue === "string") {
          queryOpts.searchString = initialValue;
        }
        win.gURLBar?.startQuery?.(queryOpts);
      } catch {
        // ignore
      }
    }
  };

  if (floatingUrlBarStates.has(win)) {
    const existing = floatingUrlBarStates.get(win);
    clearFloatingTimer(existing, "blurCloseTimer", "cancelBlurCloseTimer");
    focusUrlbar();
    return true;
  }

  try {
    doc.getElementById?.("breeze-floating-urlbar-backdrop")?.remove?.();
  } catch {
    // ignore
  }

  const ac = new AbortController();
  const backdrop =
    typeof doc.createElementNS === "function"
      ? doc.createElementNS("http://www.w3.org/1999/xhtml", "div")
      : doc.createElement("div");
  backdrop.id = "breeze-floating-urlbar-backdrop";
  backdrop.className = "breeze-floating-urlbar-backdrop";

  const toolbox = doc.getElementById?.("navigator-toolbox");
  if (toolbox?.parentNode && typeof toolbox.parentNode.insertBefore === "function") {
    toolbox.parentNode.insertBefore(backdrop, toolbox);
  } else {
    root.appendChild?.(backdrop);
  }

  const state = {
    ac,
    backdrop,
    countedNewtabSheet: true,
    pointerDownInsideUrlbar: false,
    enterCloseTimer: null,
    cancelEnterCloseTimer: null,
    blurCloseTimer: null,
    cancelBlurCloseTimer: null,
    rowPickCloseTimer: null,
    cancelRowPickCloseTimer: null,
  };
  root.setAttribute("breeze-floating-urlbar", "true");
  floatingUrlBarStates.set(win, state);
  floatingUrlBarOpenCount++;
  registerNewtabSearchHideSheet();

  const urlbarEl = doc.getElementById?.("urlbar");

  if (typeof win.addEventListener === "function") {
    win.addEventListener(
      "breeze:overlay-opening",
      (ev) => {
        if (ev?.detail?.overlay !== "floating-urlbar") {
          closeFloatingUrlBar(win);
        }
      },
      { signal: ac.signal }
    );
  }

  if (typeof doc.addEventListener === "function") {
    doc.addEventListener(
      "pointerdown",
      (ev) => {
        const path = typeof ev?.composedPath === "function" ? ev.composedPath() : null;
        const inside =
          Boolean(Array.isArray(path) && urlbarEl && path.includes(urlbarEl)) ||
          isNodeInsideUrlbar(ev?.target, urlbarEl);
        state.pointerDownInsideUrlbar = inside;
      },
      { capture: true, signal: ac.signal }
    );
    doc.addEventListener(
      "pointercancel",
      () => {
        state.pointerDownInsideUrlbar = false;
      },
      { capture: true, signal: ac.signal }
    );
    doc.addEventListener(
      "pointerup",
      (ev) => {
        state.pointerDownInsideUrlbar = false;
        const target = ev?.target;
        const rowEl = target?.closest?.(".urlbarView-row");
        const isMenuBtn = Boolean(
          target?.closest?.(".urlbarView-button-menu, .urlbarView-button")
        );
        if (rowEl && !isMenuBtn) {
          clearFloatingTimer(state, "rowPickCloseTimer", "cancelRowPickCloseTimer");
          const { schedule, cancel } = getTimerFns(win);
          state.cancelRowPickCloseTimer = cancel;
          state.rowPickCloseTimer = schedule(() => {
            state.rowPickCloseTimer = null;
            state.cancelRowPickCloseTimer = null;
            if (
              isFloatingUrlBarOpen(win) &&
              !win.gURLBar?.view?.isOpen &&
              !win.gURLBar?.view?.isResultMenuOpen?.()
            ) {
              closeFloatingUrlBar(win);
            }
          }, 80);
        }
      },
      { capture: true, signal: ac.signal }
    );
  }

  win.gBrowser?.tabContainer?.addEventListener?.(
    "TabSelect",
    () => {
      closeFloatingUrlBar(win);
    },
    { signal: ac.signal }
  );

  const isUrlbarPopupOpen = () => {
    if (win.gURLBar?.view?.isResultMenuOpen?.()) return true;
    return hasAnyOpenPopup(
      doc,
      ".searchmode-switcher-panel, #identity-popup, #protections-popup, #permission-popup, #trustpanel-popup, #editBookmarkPanel, menupopup"
    );
  };

  win.addEventListener(
    "keydown",
    (ev) => {
      if (ev?.key === "Escape") {
        if (ev.isComposing) return;
        if (isUrlbarPopupOpen()) return;
        ev.preventDefault?.();
        ev.stopPropagation?.();
        closeFloatingUrlBar(win);
      }
    },
    { capture: true, signal: ac.signal }
  );

  backdrop.addEventListener(
    "mousedown",
    (ev) => {
      ev?.preventDefault?.();
      closeFloatingUrlBar(win);
    },
    { signal: ac.signal }
  );

  const inputField = win.gURLBar?.inputField;
  if (inputField && typeof inputField.addEventListener === "function") {
    inputField.addEventListener(
      "focus",
      () => {
        clearFloatingTimer(state, "blurCloseTimer", "cancelBlurCloseTimer");
      },
      { signal: ac.signal }
    );
    inputField.addEventListener(
      "blur",
      (ev) => {
        const nextTarget = ev?.relatedTarget;
        if (nextTarget && isNodeInsideUrlbar(nextTarget, urlbarEl)) {
          return;
        }
        clearFloatingTimer(state, "blurCloseTimer", "cancelBlurCloseTimer");
        const { schedule, cancel } = getTimerFns(win);
        state.cancelBlurCloseTimer = cancel;
        state.blurCloseTimer = schedule(() => {
          state.blurCloseTimer = null;
          state.cancelBlurCloseTimer = null;
          if (
            state.pointerDownInsideUrlbar ||
            isUrlbarPopupOpen() ||
            isNodeInsideUrlbar(doc.activeElement, urlbarEl)
          ) {
            return;
          }
          closeFloatingUrlBar(win);
        }, 60);
      },
      { signal: ac.signal }
    );
    inputField.addEventListener(
      "keydown",
      (ev) => {
        if (ev?.key === "Enter") {
          if (ev.isComposing) return;
          const prevSearchMode = win.gURLBar?.searchMode || null;
          clearFloatingTimer(state, "enterCloseTimer", "cancelEnterCloseTimer");
          const { schedule, cancel } = getTimerFns(win);
          state.cancelEnterCloseTimer = cancel;
          state.enterCloseTimer = schedule(() => {
            state.enterCloseTimer = null;
            state.cancelEnterCloseTimer = null;
            const curSearchMode = win.gURLBar?.searchMode || null;
            if (curSearchMode && curSearchMode !== prevSearchMode) {
              return;
            }
            closeFloatingUrlBar(win);
          }, 40);
        }
      },
      { capture: true, signal: ac.signal }
    );
  }

  win.addEventListener(
    "unload",
    () => {
      closeFloatingUrlBar(win);
    },
    { once: true, signal: ac.signal }
  );

  focusUrlbar();

  return true;
}

export function toggleFloatingUrlBar(win) {
  if (isFloatingUrlBarOpen(win)) {
    closeFloatingUrlBar(win);
    return false;
  }
  return openFloatingUrlBar(win);
}

export function attachLayoutController(win) {
  if (!win || layoutControllers.has(win)) return;
  const ac = new AbortController();
  const doc = win.document;
  const root = doc?.documentElement;
  let edge = null;
  let lastPointerMoveTs = -Infinity;
  const nowMs = () =>
    typeof performance !== "undefined" && typeof performance.now === "function"
      ? performance.now()
      : Date.now();

  const controller = {
    ac,
    cleanup: null,
    edge: null,
    dragging: false,
    revealTimer: null,
    cancelRevealTimer: null,
    hideTimer: null,
    cancelHideTimer: null,
    urlbarObj: null,
    origSetHiddenFocus: null,
    wrappedSetHiddenFocus: null,
    origHandoff: null,
    wrappedHandoff: null,
  };

  const isUrlbarHiddenByLayout = () =>
    root?.getAttribute?.("breeze-sidebar-urlbar") === "true" ||
    (root?.getAttribute?.("breeze-tabs-layout") === "vertical" &&
      root?.getAttribute?.("breeze-compact-toolbar") === "true");

  syncLayoutAttributes(win);

  if (doc && root) {
    try {
      doc.getElementById?.(HOVER_EDGE_ID)?.remove?.();
    } catch {
      // ignore
    }

    edge =
      typeof doc.createElementNS === "function"
        ? doc.createElementNS("http://www.w3.org/1999/xhtml", "div")
        : doc.createElement?.("div");
    if (edge) {
      edge.id = HOVER_EDGE_ID;
      edge.className = HOVER_EDGE_ID;
      edge.setAttribute?.("aria-hidden", "true");
      root.appendChild?.(edge);

      const onEdgeEnter = () => {
        if (root.getAttribute("breeze-floating-sidebar") === "true" && !isFullscreenWindow(win)) {
          scheduleRevealFloatingSidebar(win);
        }
      };
      const onEdgeLeave = () => {
        if (!isFloatingSidebarRevealed(win)) {
          clearSidebarRevealTimer(win);
        }
      };
      const onEdgeDrag = () => {
        if (root.getAttribute("breeze-floating-sidebar") === "true" && !isFullscreenWindow(win)) {
          revealFloatingSidebar(win);
        }
      };
      edge.addEventListener?.("pointerenter", onEdgeEnter, { signal: ac.signal });
      edge.addEventListener?.("mouseenter", onEdgeEnter, { signal: ac.signal });
      edge.addEventListener?.("pointerleave", onEdgeLeave, { signal: ac.signal });
      edge.addEventListener?.("mouseleave", onEdgeLeave, { signal: ac.signal });
      edge.addEventListener?.("dragenter", onEdgeDrag, { signal: ac.signal });
      edge.addEventListener?.("dragover", onEdgeDrag, { signal: ac.signal });
    }
    controller.edge = edge;

    const handlePointerMove = (ev) => {
      if (root.getAttribute("breeze-floating-sidebar") !== "true") return;
      if (isFullscreenWindow(win)) return;
      const x = ev?.clientX;
      if (typeof x !== "number" || !Number.isFinite(x)) return;

      const side = root.getAttribute("breeze-sidebar-side") === "end" ? "end" : "start";
      const winWidth = win.innerWidth || root.clientWidth || 1280;
      const sbEl = doc.getElementById?.("sidebar-container");
      const measuredWidth = sbEl?.getBoundingClientRect?.().width;
      const sbWidth =
        typeof measuredWidth === "number" && measuredWidth > 100
          ? measuredWidth
          : SIDEBAR_WIDTH_PRESETS[
              normalizeSidebarWidthPreset(root.getAttribute("breeze-sidebar-width") || "m")
            ];

      if (side === "start") {
        if (x <= SIDEBAR_HOVER_EDGE_PX) {
          scheduleRevealFloatingSidebar(win);
        } else {
          clearSidebarRevealTimer(win);
          if (isFloatingSidebarRevealed(win)) {
            if (x <= sbWidth + SIDEBAR_HIDE_HYSTERESIS_PX) {
              clearSidebarHideTimer(win);
            } else {
              hideFloatingSidebar(win);
            }
          }
        }
      } else if (x >= winWidth - SIDEBAR_HOVER_EDGE_PX) {
        scheduleRevealFloatingSidebar(win);
      } else {
        clearSidebarRevealTimer(win);
        if (isFloatingSidebarRevealed(win)) {
          if (x >= winWidth - sbWidth - SIDEBAR_HIDE_HYSTERESIS_PX) {
            clearSidebarHideTimer(win);
          } else {
            hideFloatingSidebar(win);
          }
        }
      }
    };

    const onPointerMove = (ev) => {
      lastPointerMoveTs = nowMs();
      handlePointerMove(ev);
    };

    const onMouseMove = (ev) => {
      if (nowMs() - lastPointerMoveTs < 20) return;
      handlePointerMove(ev);
    };

    win.addEventListener("pointermove", onPointerMove, { capture: true, signal: ac.signal });
    win.addEventListener("mousemove", onMouseMove, { capture: true, signal: ac.signal });

    const onFullscreenChange = () => {
      if (isFullscreenWindow(win)) {
        hideFloatingSidebar(win, { immediate: true });
        closeFloatingUrlBar(win);
      }
    };
    win.addEventListener("fullscreen", onFullscreenChange, { signal: ac.signal });
    win.addEventListener("MozDOMFullscreen:Entered", onFullscreenChange, { signal: ac.signal });

    const onWindowBlurOrLeave = () => {
      clearSidebarRevealTimer(win);
      if (root.getAttribute("breeze-floating-sidebar") === "true" && isFloatingSidebarRevealed(win)) {
        hideFloatingSidebar(win);
      }
    };
    win.addEventListener("blur", onWindowBlurOrLeave, { signal: ac.signal });
    root.addEventListener?.("mouseleave", onWindowBlurOrLeave, { signal: ac.signal });
    doc.addEventListener?.(
      "popuphidden",
      () => {
        if (
          root.getAttribute("breeze-floating-sidebar") === "true" &&
          isFloatingSidebarRevealed(win) &&
          !hasBlockingFloatingOverlay(doc, controller)
        ) {
          const sbEl = doc.getElementById?.("sidebar-container");
          if (!sbEl?.matches?.(":hover")) {
            hideFloatingSidebar(win);
          }
        }
      },
      { signal: ac.signal }
    );

    const onDragStart = () => {
      controller.dragging = true;
      clearSidebarHideTimer(win);
    };
    const onDragEnd = () => {
      controller.dragging = false;
    };
    win.addEventListener("dragstart", onDragStart, { capture: true, signal: ac.signal });
    win.addEventListener("dragend", onDragEnd, { capture: true, signal: ac.signal });
    win.addEventListener("drop", onDragEnd, { capture: true, signal: ac.signal });

    const sidebarContainer = doc.getElementById?.("sidebar-container");
    if (sidebarContainer && typeof sidebarContainer.addEventListener === "function") {
      const onSidebarStay = () => {
        if (
          root.getAttribute("breeze-floating-sidebar") === "true" &&
          isFloatingSidebarRevealed(win)
        ) {
          clearSidebarHideTimer(win);
        }
      };
      sidebarContainer.addEventListener("mouseenter", onSidebarStay, { signal: ac.signal });
      sidebarContainer.addEventListener("focusin", onSidebarStay, { signal: ac.signal });
      sidebarContainer.addEventListener(
        "mouseleave",
        () => {
          if (root.getAttribute("breeze-floating-sidebar") === "true") {
            hideFloatingSidebar(win);
          }
        },
        { signal: ac.signal }
      );
    }

    const onAccelL = (ev) => {
      if (
        (ev?.ctrlKey || ev?.metaKey) &&
        !ev?.altKey &&
        !ev?.shiftKey &&
        typeof ev?.key === "string" &&
        ev.key.toLowerCase() === "l"
      ) {
        if (isUrlbarHiddenByLayout()) {
          ev.preventDefault?.();
          ev.stopPropagation?.();
          openFloatingUrlBar(win);
        }
      }
    };
    win.addEventListener("keydown", onAccelL, { capture: true, signal: ac.signal });

    // Wrap gURLBar.setHiddenFocus / gURLBar.handoff so about:newtab search handoff
    // makes #urlbar visible & focusable BEFORE focusing (never trapped in hidden input).
    const urlbarObj = win.gURLBar;
    if (urlbarObj) {
      controller.urlbarObj = urlbarObj;
      if (typeof urlbarObj.setHiddenFocus === "function") {
        const origSetHiddenFocus = urlbarObj.setHiddenFocus;
        const wrappedSetHiddenFocus = function breezeWrappedSetHiddenFocus(...args) {
          if (isUrlbarHiddenByLayout()) {
            openFloatingUrlBar(win, { skipSelect: true, skipQuery: true, preserveValue: true });
            try {
              this?.removeHiddenFocus?.();
            } catch {
              // ignore
            }
            try {
              if (typeof this?.inputField?.focus === "function") {
                this.inputField.focus();
              } else {
                this?.focus?.();
              }
            } catch {
              // ignore
            }
            return undefined;
          }
          return origSetHiddenFocus.apply(this, args);
        };
        controller.origSetHiddenFocus = origSetHiddenFocus;
        controller.wrappedSetHiddenFocus = wrappedSetHiddenFocus;
        urlbarObj.setHiddenFocus = wrappedSetHiddenFocus;
      }

      if (typeof urlbarObj.handoff === "function") {
        const origHandoff = urlbarObj.handoff;
        const wrappedHandoff = function breezeWrappedHandoff(...args) {
          if (isUrlbarHiddenByLayout()) {
            openFloatingUrlBar(win, { skipSelect: true, skipQuery: true, preserveValue: true });
          }
          return origHandoff.apply(this, args);
        };
        controller.origHandoff = origHandoff;
        controller.wrappedHandoff = wrappedHandoff;
        urlbarObj.handoff = wrappedHandoff;
      }

      const inputField = urlbarObj.inputField;
      if (inputField && typeof inputField.addEventListener === "function") {
        inputField.addEventListener(
          "focus",
          () => {
            if (isUrlbarHiddenByLayout() && !isFloatingUrlBarOpen(win)) {
              openFloatingUrlBar(win, { skipSelect: true, skipQuery: true, preserveValue: true });
            }
          },
          { signal: ac.signal }
        );
      }
    }
  }

  const prefObserver = {
    observe() {
      syncLayoutAttributes(win);
    },
  };

  if (typeof Services !== "undefined") {
    for (const pref of LAYOUT_OBSERVED_PREFS) {
      Services.prefs.addObserver(pref, prefObserver);
    }
  }

  const cleanup = () => {
    if (!layoutControllers.has(win)) return;
    controller.dragging = false;
    clearSidebarRevealTimer(win);
    clearSidebarHideTimer(win);
    ac.abort();
    closeFloatingUrlBar(win);
    if (controller.urlbarObj) {
      try {
        if (
          controller.origSetHiddenFocus &&
          controller.urlbarObj.setHiddenFocus === controller.wrappedSetHiddenFocus
        ) {
          controller.urlbarObj.setHiddenFocus = controller.origSetHiddenFocus;
        }
        if (
          controller.origHandoff &&
          controller.urlbarObj.handoff === controller.wrappedHandoff
        ) {
          controller.urlbarObj.handoff = controller.origHandoff;
        }
      } catch {
        // ignore
      }
      controller.urlbarObj = null;
      controller.origSetHiddenFocus = null;
      controller.wrappedSetHiddenFocus = null;
      controller.origHandoff = null;
      controller.wrappedHandoff = null;
    }
    try {
      edge?.remove?.();
      doc?.getElementById?.(HOVER_EDGE_ID)?.remove?.();
    } catch {
      // ignore
    }
    try {
      root?.removeAttribute?.("breeze-compact-toolbar");
      root?.removeAttribute?.("breeze-sidebar-width");
      root?.removeAttribute?.("breeze-sidebar-side");
      root?.removeAttribute?.("breeze-tabs-layout");
      root?.removeAttribute?.("breeze-sidebar-rail");
      root?.removeAttribute?.("breeze-sidebar-urlbar");
      root?.removeAttribute?.("breeze-floating-sidebar");
      root?.removeAttribute?.("breeze-sidebar-revealed");
    } catch {
      // ignore
    }
    if (typeof Services !== "undefined") {
      for (const pref of LAYOUT_OBSERVED_PREFS) {
        try {
          Services.prefs.removeObserver(pref, prefObserver);
        } catch {
          // ignore
        }
      }
    }
    layoutControllers.delete(win);
  };

  controller.cleanup = cleanup;
  win.addEventListener("unload", cleanup, { once: true, signal: ac.signal });
  layoutControllers.set(win, controller);
}

export function detachLayoutController(win) {
  layoutControllers.get(win)?.cleanup();
}
