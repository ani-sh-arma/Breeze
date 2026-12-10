/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BreezeLayout — Thin layout controller delegating directly to Firefox 162's
 * native Vertical Tabs, collapsible/expand-on-hover Sidebar, Split View, and Reader Mode.
 */

export function getLayoutState(prefsBranch = Services.prefs) {
  return {
    verticalTabs: prefsBranch.getBoolPref("sidebar.verticalTabs", true),
    sidebarPositionStart: prefsBranch.getBoolPref("sidebar.position_start", true),
    sidebarVisibility: prefsBranch.getStringPref("sidebar.visibility", "always-show"),
    splitViewEnabled: prefsBranch.getBoolPref("browser.tabs.splitView.enabled", true),
  };
}

/**
 * Ctrl+Alt+S: Switch between vertical sidebar tabs and horizontal top tab strip.
 * When switching to top strip, also hides Firefox's 38px sidebar launcher rail so the
 * content viewport cleanly reclaims 100% of window width.
 */
export function toggleSidebarVsTopStrip(win, prefsBranch = Services.prefs) {
  const current = prefsBranch.getBoolPref("sidebar.verticalTabs", true);
  const next = !current;
  prefsBranch.setBoolPref("sidebar.verticalTabs", next);
  prefsBranch.setStringPref("sidebar.visibility", next ? "always-show" : "hide-sidebar");
  if (win?.document?.documentElement) {
    win.document.documentElement.setAttribute("breeze-tabs-layout", next ? "vertical" : "top");
  }
  return next;
}

/**
 * Ctrl+B: Fold / unfold sidebar cleanly using native sidebar visibility & SidebarController.
 */
export function toggleSidebarFold(win, prefsBranch = Services.prefs) {
  const vis = prefsBranch.getStringPref("sidebar.visibility", "always-show");
  const next = vis === "hide-sidebar" ? "always-show" : "hide-sidebar";
  prefsBranch.setStringPref("sidebar.visibility", next);
  if (win?.SidebarController && typeof win.SidebarController.toggleRevampSidebar === "function") {
    try {
      win.SidebarController.toggleRevampSidebar();
    } catch {
      // Pref update remains authoritative
    }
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
  return next;
}

/**
 * Ctrl+Alt+N: Trigger native Firefox 162 Split View on the active tab.
 */
export function splitCurrentTab(win) {
  if (!win?.gBrowser) return false;
  const cmd = win.document?.getElementById("Browser:AddTabSplitView");
  if (cmd && typeof cmd.doCommand === "function") {
    cmd.doCommand();
    return true;
  }
  if (typeof win.gBrowser.addTabSplitView === "function") {
    const active = win.gBrowser.selectedTab;
    const companion = win.gBrowser.addTrustedTab("about:newtab", { inBackground: false });
    win.gBrowser.addTabSplitView([active, companion]);
    return true;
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
