/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BreezeLayout — Thin layout controller delegating directly to Firefox 162's
 * native Vertical Tabs, collapsible/expand-on-hover Sidebar, Split View, and Reader Mode.
 */

const LAST_VISIBILITY_PREF = "breeze.sidebar.lastVisibility";
const layoutControllers = new WeakMap();

export function getLayoutState(prefsBranch = Services.prefs) {
  return {
    verticalTabs: prefsBranch.getBoolPref("sidebar.verticalTabs", true),
    sidebarPositionStart: prefsBranch.getBoolPref("sidebar.position_start", true),
    sidebarVisibility: prefsBranch.getStringPref("sidebar.visibility", "always-show"),
    splitViewEnabled: prefsBranch.getBoolPref("browser.tabs.splitView.enabled", true),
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
    Services.prefs.addObserver("sidebar.verticalTabs", prefObserver);
    Services.prefs.addObserver("sidebar.position_start", prefObserver);
  }

  const cleanup = () => {
    if (!layoutControllers.has(win)) return;
    ac.abort();
    if (typeof Services !== "undefined") {
      try {
        Services.prefs.removeObserver("sidebar.verticalTabs", prefObserver);
        Services.prefs.removeObserver("sidebar.position_start", prefObserver);
      } catch {
        // ignore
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
