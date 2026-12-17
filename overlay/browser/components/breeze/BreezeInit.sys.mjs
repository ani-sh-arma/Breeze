/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BreezeInit — Window lifecycle coordinator for Breeze chrome modules.
 *
 * Uses lazy getters for Phase 2/3 modules, derives its base URI dynamically so
 * both compiled builds (resource:///modules/breeze/) and harness runs
 * (resource://breeze-overlay/) resolve identically, and guarantees zero ghost windows.
 */

import { BreezeLogger } from "./BreezePrefs.sys.mjs";
import { attachThemeController, detachThemeController } from "./BreezeThemes.sys.mjs";
import {
  attachLayoutController,
  detachLayoutController,
  toggleSidebarFold,
  toggleSidebarVsTopStrip,
  toggleFloatingSidebar,
  toggleSidebarPosition,
  splitCurrentTab,
  separateSplitView,
  toggleReaderMode,
} from "./BreezeLayout.sys.mjs";
import {
  attachShortcutsController,
  detachShortcutsController,
  stripTrackingParams,
} from "./BreezeShortcuts.sys.mjs";

const MODULE_BASE = new URL("./", import.meta.url).href;
const BREEZE_CONTENT_CSS_URI = "chrome://breeze/content/breeze-content.css";
export const BREEZE_PREFERENCES_URI = "chrome://breeze/content/breeze-preferences.xhtml";

const lazy = {};
if (typeof ChromeUtils !== "undefined" && typeof ChromeUtils.defineESModuleGetters === "function") {
  ChromeUtils.defineESModuleGetters(lazy, {
    attachSpacesController: `${MODULE_BASE}BreezeSpaces.sys.mjs`,
    detachSpacesController: `${MODULE_BASE}BreezeSpaces.sys.mjs`,
    cycleSpace: `${MODULE_BASE}BreezeSpaces.sys.mjs`,
    attachTabSleepController: `${MODULE_BASE}BreezeTabSleep.sys.mjs`,
    detachTabSleepController: `${MODULE_BASE}BreezeTabSleep.sys.mjs`,
    toggleKeepAwakeForTab: `${MODULE_BASE}BreezeTabSleep.sys.mjs`,
    attachShieldController: `${MODULE_BASE}BreezeShield.sys.mjs`,
    detachShieldController: `${MODULE_BASE}BreezeShield.sys.mjs`,
    toggleShieldForTab: `${MODULE_BASE}BreezeShield.sys.mjs`,
    registerCurtainActor: `${MODULE_BASE}BreezeCurtainParent.sys.mjs`,
    startElementPicker: `${MODULE_BASE}BreezeCurtainParent.sys.mjs`,
    toggleUnveilPanel: `${MODULE_BASE}BreezeCurtainParent.sys.mjs`,
    closeUnveilPanel: `${MODULE_BASE}BreezeCurtainParent.sys.mjs`,
    registerDuskActor: `${MODULE_BASE}BreezeDuskParent.sys.mjs`,
    toggleDuskForTab: `${MODULE_BASE}BreezeDuskParent.sys.mjs`,
    toggleCommandBar: `${MODULE_BASE}BreezeCommandBar.sys.mjs`,
    closeCommandBar: `${MODULE_BASE}BreezeCommandBar.sys.mjs`,
  });
}

const initializedWindows = new WeakSet();
let contentSheetRegistered = false;

function ensureContentStylesheetRegistered() {
  if (contentSheetRegistered) return;
  if (typeof Cc === "undefined" || typeof Ci === "undefined" || typeof Services === "undefined") {
    return;
  }
  try {
    const uri = Services.io.newURI(BREEZE_CONTENT_CSS_URI);
    const sss = Cc["@mozilla.org/content/style-sheet-service;1"].getService(Ci.nsIStyleSheetService);
    if (!sss.sheetRegistered(uri, sss.USER_SHEET)) {
      sss.loadAndRegisterSheet(uri, sss.USER_SHEET);
    }
    contentSheetRegistered = true;
  } catch {
    // Expected if chrome://breeze/ is not registered in minimal unit environments
  }
}

function copyTextToClipboard(win, text) {
  if (!text || typeof Cc === "undefined" || typeof Ci === "undefined") return;
  try {
    const cb = Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper);
    cb.copyString(text);
    const anchor = win?.gURLBar?.textbox || win?.gURLBar;
    if (anchor && typeof win?.ConfirmationHint?.show === "function") {
      win.ConfirmationHint.show(anchor, "confirmation-hint-copy-url");
    }
  } catch (err) {
    BreezeLogger.error("copyTextToClipboard failed:", err);
  }
}

export function openBreezePreferences(win) {
  if (!win) return;
  if (typeof win.switchToTabHavingURI === "function") {
    win.switchToTabHavingURI(BREEZE_PREFERENCES_URI, true);
    return;
  }
  if (win.gBrowser && typeof win.gBrowser.addTrustedTab === "function") {
    const tab = win.gBrowser.addTrustedTab(BREEZE_PREFERENCES_URI);
    win.gBrowser.selectedTab = tab;
  }
}

function openAboutLogins(win) {
  if (!win) return;
  if (typeof win.switchToTabHavingURI === "function") {
    win.switchToTabHavingURI("about:logins", true);
    return;
  }
  if (win.gBrowser && typeof win.gBrowser.addTrustedTab === "function") {
    const tab = win.gBrowser.addTrustedTab("about:logins");
    win.gBrowser.selectedTab = tab;
  }
}

function buildCommandHandlers() {
  return {
    "view.fold": (win) => toggleSidebarFold(win),
    "view.sidebar": (win) => toggleSidebarVsTopStrip(win),
    "view.floatingSidebar": () => toggleFloatingSidebar(),
    "view.sidebarSide": (win) => toggleSidebarPosition(win),
    "tabs.split": (win) => splitCurrentTab(win),
    "tabs.separateSplit": (win) => separateSplitView(win),
    "view.reader": (win) => toggleReaderMode(win),
    "tabs.copyAddress": (win) => {
      copyTextToClipboard(win, win?.gBrowser?.currentURI?.spec);
    },
    "edit.copyCleanLink": (win) => {
      copyTextToClipboard(win, stripTrackingParams(win?.gBrowser?.currentURI?.spec));
    },
    "tabs.duplicate": (win) => {
      if (win?.gBrowser?.selectedTab && typeof win.gBrowser.duplicateTab === "function") {
        win.gBrowser.duplicateTab(win.gBrowser.selectedTab);
      }
    },
    "tabs.pin": (win) => {
      const tab = win?.gBrowser?.selectedTab;
      if (!tab) return;
      if (tab.pinned) win.gBrowser.unpinTab(tab);
      else win.gBrowser.pinTab(tab);
    },
    "tabs.mute": (win) => {
      const tab = win?.gBrowser?.selectedTab;
      if (tab && typeof tab.toggleMuteAudio === "function") {
        tab.toggleMuteAudio();
      }
    },
    "tabs.keepAwake": (win) => lazy.toggleKeepAwakeForTab(win),
    "spaces.next": (win) => lazy.cycleSpace(win, 1),
    "spaces.previous": (win) => lazy.cycleSpace(win, -1),
    "spaces.nextAlt": (win) => lazy.cycleSpace(win, 1),
    "spaces.previousAlt": (win) => lazy.cycleSpace(win, -1),
    "view.dusk": (win) => {
      Promise.resolve(lazy.toggleDuskForTab(win)).catch((err) =>
        BreezeLogger.error("toggleDuskForTab failed:", err)
      );
    },
    "view.hide": (win) => lazy.startElementPicker(win),
    "view.unveil": (win) => lazy.toggleUnveilPanel(win),
    "privacy.toggleShield": (win) => lazy.toggleShieldForTab(win),
    "app.passwords": (win) => openAboutLogins(win),
    "tabs.search": (win) => lazy.toggleCommandBar(win),
    "app.settings": (win) => openBreezePreferences(win),
  };
}

function safeCall(label, fn) {
  try {
    fn();
  } catch (err) {
    BreezeLogger.error(`${label} failed:`, err);
  }
}

export function initBreezeWindow(win) {
  if (!win || initializedWindows.has(win)) return;
  initializedWindows.add(win);

  let unloaded = false;
  let deferredAttached = false;
  let delayedStartupObserver = null;

  // Register unload cleanup FIRST so partial init failures or rapid close can never leak listeners
  win.addEventListener(
    "unload",
    () => {
      unloaded = true;
      if (delayedStartupObserver && typeof Services !== "undefined" && Services.obs?.removeObserver) {
        try {
          Services.obs.removeObserver(delayedStartupObserver, "browser-delayed-startup-finished");
        } catch {
          // ignore
        }
        delayedStartupObserver = null;
      }
      safeCall("closeCommandBar", () => lazy.closeCommandBar(win));
      safeCall("closeUnveilPanel", () => lazy.closeUnveilPanel(win));
      safeCall("detachShortcutsController", () => detachShortcutsController(win));
      safeCall("detachShieldController", () => lazy.detachShieldController(win));
      safeCall("detachTabSleepController", () => lazy.detachTabSleepController(win));
      safeCall("detachSpacesController", () => lazy.detachSpacesController(win));
      safeCall("detachLayoutController", () => detachLayoutController(win));
      safeCall("detachThemeController", () => detachThemeController(win));
      initializedWindows.delete(win);
    },
    { once: true }
  );

  // Immediate first-paint safe setup
  ensureContentStylesheetRegistered();
  safeCall("attachThemeController", () => attachThemeController(win));
  safeCall("attachLayoutController", () => attachLayoutController(win));

  // Defer secondary controllers until browser-delayed-startup-finished (or immediately if already finished)
  const attachDeferred = () => {
    if (unloaded || win.closed || deferredAttached) return;
    deferredAttached = true;
    safeCall("registerCurtainActor", () => lazy.registerCurtainActor(MODULE_BASE));
    safeCall("registerDuskActor", () => lazy.registerDuskActor(MODULE_BASE));
    safeCall("attachSpacesController", () => lazy.attachSpacesController(win));
    safeCall("attachTabSleepController", () => lazy.attachTabSleepController(win));
    safeCall("attachShieldController", () => lazy.attachShieldController(win));
    safeCall("attachShortcutsController", () =>
      attachShortcutsController(win, buildCommandHandlers())
    );
  };

  const scheduleDeferredAttach = () => {
    if (typeof ChromeUtils !== "undefined" && typeof ChromeUtils?.idleDispatch === "function") {
      ChromeUtils.idleDispatch(attachDeferred);
    } else {
      attachDeferred();
    }
  };

  if (
    win.gBrowserInit &&
    !win.gBrowserInit.delayedStartupFinished &&
    typeof Services !== "undefined" &&
    typeof Services.obs?.addObserver === "function"
  ) {
    delayedStartupObserver = {
      observe(subject) {
        if (subject !== win && subject?.wrappedJSObject !== win) return;
        if (delayedStartupObserver) {
          try {
            Services.obs.removeObserver(delayedStartupObserver, "browser-delayed-startup-finished");
          } catch {
            // ignore
          }
          delayedStartupObserver = null;
        }
        if (!unloaded && !win.closed) {
          scheduleDeferredAttach();
        }
      },
    };
    Services.obs.addObserver(delayedStartupObserver, "browser-delayed-startup-finished");
  } else {
    scheduleDeferredAttach();
  }
}
