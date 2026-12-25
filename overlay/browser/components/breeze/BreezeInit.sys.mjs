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
  toggleCompactToolbar,
  cycleSidebarWidthPreset,
  toggleFloatingUrlBar,
  closeFloatingUrlBar,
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
    switchSpaceByIndex: `${MODULE_BASE}BreezeSpaces.sys.mjs`,
    attachTabSleepController: `${MODULE_BASE}BreezeTabSleep.sys.mjs`,
    detachTabSleepController: `${MODULE_BASE}BreezeTabSleep.sys.mjs`,
    toggleKeepAwakeForTab: `${MODULE_BASE}BreezeTabSleep.sys.mjs`,
    attachShieldController: `${MODULE_BASE}BreezeShield.sys.mjs`,
    detachShieldController: `${MODULE_BASE}BreezeShield.sys.mjs`,
    toggleShieldForTab: `${MODULE_BASE}BreezeShield.sys.mjs`,
    attachSidebarUrlBarController: `${MODULE_BASE}BreezeSidebarUrlBar.sys.mjs`,
    detachSidebarUrlBarController: `${MODULE_BASE}BreezeSidebarUrlBar.sys.mjs`,
    attachBangsUrlBarController: `${MODULE_BASE}BreezeBangs.sys.mjs`,
    detachBangsUrlBarController: `${MODULE_BASE}BreezeBangs.sys.mjs`,
    closeSiteCard: `${MODULE_BASE}BreezeSiteCard.sys.mjs`,
    showToast: `${MODULE_BASE}BreezeToast.sys.mjs`,
    clearToasts: `${MODULE_BASE}BreezeToast.sys.mjs`,
    registerAboutPages: `${MODULE_BASE}BreezeAbout.sys.mjs`,
    isAboutPageRegistered: `${MODULE_BASE}BreezeAbout.sys.mjs`,
    attachAppMenuEntry: `${MODULE_BASE}BreezeAbout.sys.mjs`,
    detachAppMenuEntry: `${MODULE_BASE}BreezeAbout.sys.mjs`,
    attachSettingsInterceptors: `${MODULE_BASE}BreezeAbout.sys.mjs`,
    detachSettingsInterceptors: `${MODULE_BASE}BreezeAbout.sys.mjs`,
    maybeOpenOnboarding: `${MODULE_BASE}BreezeOnboarding.sys.mjs`,
    registerLinkPeekActor: `${MODULE_BASE}BreezeLinkPeekParent.sys.mjs`,
    closeLinkPeek: `${MODULE_BASE}BreezeLinkPeekParent.sys.mjs`,
    checkForUpdates: `${MODULE_BASE}BreezeUpdater.sys.mjs`,
    showUpdateBanner: `${MODULE_BASE}BreezeUpdater.sys.mjs`,
    dismissUpdateBanner: `${MODULE_BASE}BreezeUpdater.sys.mjs`,
    registerCurtainActor: `${MODULE_BASE}BreezeCurtainParent.sys.mjs`,
    startElementPicker: `${MODULE_BASE}BreezeCurtainParent.sys.mjs`,
    toggleUnveilPanel: `${MODULE_BASE}BreezeCurtainParent.sys.mjs`,
    closeUnveilPanel: `${MODULE_BASE}BreezeCurtainParent.sys.mjs`,
    registerDuskActor: `${MODULE_BASE}BreezeDuskParent.sys.mjs`,
    toggleDuskForTab: `${MODULE_BASE}BreezeDuskParent.sys.mjs`,
    toggleCommandBar: `${MODULE_BASE}BreezeCommandBar.sys.mjs`,
    toggleUnifiedCommandModal: `${MODULE_BASE}BreezeCommandBar.sys.mjs`,
    registerBreezeUrlbarProvider: `${MODULE_BASE}BreezeCommandBar.sys.mjs`,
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

function notifyToast(win, message, tone = "info") {
  if (!win || !message || typeof lazy.showToast !== "function") return;
  try {
    lazy.showToast(win, message, { tone });
  } catch {
    // ignore if toast module unavailable in minimal unit harness
  }
}

function copyTextToClipboard(win, text, label = "Link copied") {
  if (!text || typeof Cc === "undefined" || typeof Ci === "undefined") return;
  try {
    const cb = Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper);
    cb.copyString(text);
    notifyToast(win, label, "success");
  } catch (err) {
    BreezeLogger.error("copyTextToClipboard failed:", err);
  }
}

export function isPopupOrChromelessWindow(win) {
  if (!win) return false;
  if (win.gBrowserInit?.isPopupWindow) return true;
  if (win.toolbar && win.toolbar.visible === false) return true;
  const root = win.document?.documentElement;
  if (!root) return false;
  if (
    root.hasAttribute?.("popup-window") ||
    root.hasAttribute?.("taskbartab") ||
    root.hasAttribute?.("web-extension-popup-window")
  ) {
    return true;
  }
  const chromeHidden = root.getAttribute?.("chromehidden") || "";
  if (chromeHidden && /\btoolbar\b/.test(chromeHidden)) {
    return true;
  }
  return false;
}

export function openBreezePreferences(win, section = "") {
  if (!win) return;
  let baseUri = BREEZE_PREFERENCES_URI;
  try {
    if (typeof lazy.isAboutPageRegistered === "function" && lazy.isAboutPageRegistered("breeze")) {
      baseUri = "about:breeze";
    }
  } catch {
    // fallback to chrome://breeze/content/breeze-preferences.xhtml
  }
  const cleanSection = typeof section === "string" ? section.trim().replace(/^#/, "") : "";
  const targetUri = cleanSection ? `${baseUri}#${cleanSection}` : baseUri;

  const tabs = win.gBrowser?.tabs;
  if (tabs) {
    for (const tab of tabs) {
      if (!tab || tab.closing) continue;
      const spec = tab.linkedBrowser?.currentURI?.spec || "";
      const specBase = spec.split("#", 1)[0];
      if (specBase === "about:breeze" || specBase === BREEZE_PREFERENCES_URI) {
        win.gBrowser.selectedTab = tab;
        if (cleanSection) {
          try {
            const cw = tab.linkedBrowser?.contentWindow;
            if (cw?.location) {
              cw.location.hash = `#${cleanSection}`;
            } else if (
              typeof tab.linkedBrowser?.loadURI === "function" &&
              typeof Services !== "undefined"
            ) {
              tab.linkedBrowser.loadURI(Services.io.newURI(targetUri), {
                triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
              });
            }
          } catch {
            // ignore hash update failure
          }
        }
        return;
      }
    }
  }

  if (typeof win.openTrustedLinkIn === "function") {
    win.openTrustedLinkIn(targetUri, "tab");
    return;
  }
  if (win.gBrowser && typeof win.gBrowser.addTrustedTab === "function") {
    const tab = win.gBrowser.addTrustedTab(targetUri);
    win.gBrowser.selectedTab = tab;
    return;
  }
  if (typeof win.switchToTabHavingURI === "function") {
    win.switchToTabHavingURI(targetUri, true);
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
    "view.floatingUrlBar": (win) => toggleFloatingUrlBar(win),
    "view.compactToolbar": (win) => {
      const enabled = toggleCompactToolbar(win);
      notifyToast(win, enabled ? "Compact toolbar enabled" : "Compact toolbar disabled", "info");
    },
    "view.sidebarWidth": (win) => {
      const next = cycleSidebarWidthPreset(win);
      notifyToast(win, `Sidebar width: ${String(next).toUpperCase()}`, "info");
    },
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
      if (tab.pinned) {
        win.gBrowser.unpinTab(tab);
        notifyToast(win, "Tab unpinned", "info");
      } else {
        win.gBrowser.pinTab(tab);
        notifyToast(win, "Tab pinned to Essentials", "info");
      }
    },
    "tabs.mute": (win) => {
      const tab = win?.gBrowser?.selectedTab;
      if (tab && typeof tab.toggleMuteAudio === "function") {
        const wasMuted = Boolean(tab.muted);
        tab.toggleMuteAudio();
        notifyToast(win, wasMuted ? "Tab unmuted" : "Tab muted", "info");
      }
    },
    "tabs.keepAwake": (win) => {
      const res = lazy.toggleKeepAwakeForTab(win);
      if (res?.host) {
        notifyToast(
          win,
          res.keptAwake ? `Keeping ${res.host} awake` : `${res.host} can sleep normally`,
          res.keptAwake ? "success" : "info"
        );
      }
    },
    "spaces.next": (win) => lazy.cycleSpace(win, 1),
    "spaces.previous": (win) => lazy.cycleSpace(win, -1),
    "spaces.nextAlt": (win) => lazy.cycleSpace(win, 1),
    "spaces.previousAlt": (win) => lazy.cycleSpace(win, -1),
    "spaces.jump1": (win) => lazy.switchSpaceByIndex(win, 1),
    "spaces.jump2": (win) => lazy.switchSpaceByIndex(win, 2),
    "spaces.jump3": (win) => lazy.switchSpaceByIndex(win, 3),
    "spaces.jump4": (win) => lazy.switchSpaceByIndex(win, 4),
    "spaces.jump5": (win) => lazy.switchSpaceByIndex(win, 5),
    "spaces.jump6": (win) => lazy.switchSpaceByIndex(win, 6),
    "spaces.jump7": (win) => lazy.switchSpaceByIndex(win, 7),
    "spaces.jump8": (win) => lazy.switchSpaceByIndex(win, 8),
    "spaces.jump9": (win) => lazy.switchSpaceByIndex(win, 9),
    "view.dusk": (win) => {
      Promise.resolve(lazy.toggleDuskForTab(win)).catch((err) =>
        BreezeLogger.error("toggleDuskForTab failed:", err)
      );
    },
    "view.hide": (win) => lazy.startElementPicker(win),
    "view.unveil": (win) => lazy.toggleUnveilPanel(win),
    "privacy.toggleShield": (win) => lazy.toggleShieldForTab(win),
    "app.passwords": (win) => openAboutLogins(win),
    "tabs.search": (win) => lazy.toggleUnifiedCommandModal(win),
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

  const isPopup = isPopupOrChromelessWindow(win);
  if (isPopup) {
    win.document?.documentElement?.setAttribute?.("breeze-popup-window", "true");
    win.addEventListener(
      "unload",
      () => {
        safeCall("detachThemeController", () => detachThemeController(win));
        initializedWindows.delete(win);
      },
      { once: true }
    );
    ensureContentStylesheetRegistered();
    safeCall("attachThemeController", () => attachThemeController(win));
    return;
  }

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
      safeCall("closeSiteCard", () => lazy.closeSiteCard(win));
      safeCall("closeLinkPeek", () => lazy.closeLinkPeek(win));
      safeCall("dismissUpdateBanner", () => lazy.dismissUpdateBanner(win));
      safeCall("closeFloatingUrlBar", () => closeFloatingUrlBar(win));
      safeCall("clearToasts", () => lazy.clearToasts(win));
      safeCall("closeUnveilPanel", () => lazy.closeUnveilPanel(win));
      safeCall("detachSettingsInterceptors", () => lazy.detachSettingsInterceptors(win));
      safeCall("detachAppMenuEntry", () => lazy.detachAppMenuEntry(win));
      safeCall("detachShortcutsController", () => detachShortcutsController(win));
      safeCall("detachBangsUrlBarController", () => lazy.detachBangsUrlBarController(win));
      safeCall("detachSidebarUrlBarController", () => lazy.detachSidebarUrlBarController(win));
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
  safeCall("registerAboutPages", () => lazy.registerAboutPages?.());
  safeCall("attachThemeController", () => attachThemeController(win));
  safeCall("attachLayoutController", () => attachLayoutController(win));

  // Defer secondary controllers until browser-delayed-startup-finished (or immediately if already finished)
  const attachDeferred = () => {
    if (unloaded || win.closed || deferredAttached) return;
    deferredAttached = true;
    safeCall("registerCurtainActor", () => lazy.registerCurtainActor(MODULE_BASE));
    safeCall("registerDuskActor", () => lazy.registerDuskActor(MODULE_BASE));
    safeCall("registerLinkPeekActor", () => lazy.registerLinkPeekActor(MODULE_BASE));
    safeCall("registerBreezeUrlbarProvider", () => lazy.registerBreezeUrlbarProvider());
    safeCall("attachSidebarUrlBarController", () => lazy.attachSidebarUrlBarController(win));
    safeCall("attachBangsUrlBarController", () => lazy.attachBangsUrlBarController(win));
    safeCall("attachSpacesController", () => lazy.attachSpacesController(win));
    safeCall("attachTabSleepController", () => lazy.attachTabSleepController(win));
    safeCall("attachShieldController", () => lazy.attachShieldController(win));
    safeCall("attachAppMenuEntry", () => lazy.attachAppMenuEntry(win, openBreezePreferences));
    safeCall("attachSettingsInterceptors", () =>
      lazy.attachSettingsInterceptors(win, openBreezePreferences)
    );
    safeCall("attachShortcutsController", () =>
      attachShortcutsController(win, buildCommandHandlers())
    );
    safeCall("maybeOpenOnboarding", () => lazy.maybeOpenOnboarding(win));
    safeCall("checkForUpdates", () => {
      if (typeof lazy.checkForUpdates !== "function") return;
      Promise.resolve(lazy.checkForUpdates())
        .then((res) => {
          if (!unloaded && !win.closed && res?.ok && res.updateAvailable && !res.dismissed) {
            lazy.showUpdateBanner?.(win, res);
          }
        })
        .catch(() => {});
    });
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
