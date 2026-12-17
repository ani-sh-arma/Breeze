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
  "breeze.ui.compactToolbar",
  "breeze.ui.sidebarWidth",
  "breeze.ui.foldToRail",
  "breeze.ui.sidebarRail",
];
const layoutControllers = new WeakMap();
const floatingUrlBarStates = new WeakMap();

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
  return {
    verticalTabs: prefsBranch.getBoolPref("sidebar.verticalTabs", true),
    sidebarPositionStart: prefsBranch.getBoolPref("sidebar.position_start", true),
    sidebarVisibility: prefsBranch.getStringPref("sidebar.visibility", "always-show"),
    splitViewEnabled: prefsBranch.getBoolPref("browser.tabs.splitView.enabled", true),
    compactToolbar: prefsBranch.getBoolPref("breeze.ui.compactToolbar", false),
    sidebarWidth: normalizeSidebarWidthPreset(
      prefsBranch.getStringPref("breeze.ui.sidebarWidth", "m")
    ),
    foldToRail: prefsBranch.getBoolPref("breeze.ui.foldToRail", true),
    sidebarRail: prefsBranch.getBoolPref("breeze.ui.sidebarRail", false),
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

  const ctrlState = win?.SidebarController?._state;
  const sidebarRail =
    ctrlState && typeof ctrlState.launcherVisible === "boolean"
      ? Boolean(ctrlState.launcherVisible && !ctrlState.launcherExpanded)
      : prefsBranch.getBoolPref("breeze.ui.sidebarRail", false);
  root.setAttribute("breeze-sidebar-rail", sidebarRail ? "true" : "false");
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
      ctrl._state.launcherExpanded = nextExpanded;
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
  return true;
}

export function openFloatingUrlBar(win) {
  const doc = win?.document;
  const root = doc?.documentElement;
  if (!doc || !root) return false;

  if (floatingUrlBarStates.has(win)) {
    try {
      win.gURLBar?.focus?.();
      win.gURLBar?.select?.();
    } catch {
      // ignore
    }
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

  root.setAttribute("breeze-floating-urlbar", "true");
  floatingUrlBarStates.set(win, { ac, backdrop });

  win.addEventListener(
    "keydown",
    (ev) => {
      if (ev?.key === "Escape") {
        ev.preventDefault?.();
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

  const urlbarEl = doc.getElementById?.("urlbar");
  const inputField = win.gURLBar?.inputField;
  if (inputField && typeof inputField.addEventListener === "function") {
    inputField.addEventListener(
      "blur",
      (ev) => {
        const nextTarget = ev?.relatedTarget;
        if (
          nextTarget &&
          urlbarEl &&
          (nextTarget === urlbarEl ||
            urlbarEl.contains?.(nextTarget) ||
            nextTarget.closest?.("#urlbar") === urlbarEl)
        ) {
          return;
        }
        closeFloatingUrlBar(win);
      },
      { signal: ac.signal }
    );
  }

  win.addEventListener(
    "unload",
    () => {
      closeFloatingUrlBar(win);
    },
    { once: true, signal: ac.signal }
  );

  try {
    win.gURLBar?.focus?.();
    win.gURLBar?.select?.();
  } catch {
    // ignore
  }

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
  syncLayoutAttributes(win);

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
    ac.abort();
    closeFloatingUrlBar(win);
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

  win.addEventListener("unload", cleanup, { once: true, signal: ac.signal });
  layoutControllers.set(win, { ac, cleanup });
}

export function detachLayoutController(win) {
  layoutControllers.get(win)?.cleanup();
}
