/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BreezeInit — Window lifecycle coordinator for Breeze chrome modules.
 *
 * Uses WeakSet/WeakMap tracking and AbortController cleanup so closing any window
 * leaves strictly zero retained references or ghost windows.
 */

import { attachThemeController, detachThemeController } from "resource:///modules/breeze/BreezeThemes.sys.mjs";
import {
  toggleSidebarFold,
  toggleSidebarVsTopStrip,
  toggleFloatingSidebar,
  splitCurrentTab,
  separateSplitView,
  toggleReaderMode,
} from "resource:///modules/breeze/BreezeLayout.sys.mjs";
import {
  attachShortcutsController,
  detachShortcutsController,
  stripTrackingParams,
} from "resource:///modules/breeze/BreezeShortcuts.sys.mjs";
import {
  attachTabSleepController,
  detachTabSleepController,
  toggleKeepAwakeForTab,
} from "resource:///modules/breeze/BreezeTabSleep.sys.mjs";
import {
  attachSpacesController,
  detachSpacesController,
  cycleSpace,
} from "resource:///modules/breeze/BreezeSpaces.sys.mjs";
import {
  attachShieldController,
  detachShieldController,
  toggleShieldForTab,
} from "resource:///modules/breeze/BreezeShield.sys.mjs";
import {
  registerCurtainActor,
  startElementPicker,
  toggleUnveilPanel,
  closeUnveilPanel,
} from "resource:///modules/breeze/BreezeCurtainParent.sys.mjs";
import {
  registerDuskActor,
  toggleDuskForTab,
} from "resource:///modules/breeze/BreezeDuskParent.sys.mjs";

export const BREEZE_PREFERENCES_URI = "chrome://breeze/content/breeze-preferences.xhtml";

const initializedWindows = new WeakSet();

function copyTextToClipboard(text) {
  if (!text || typeof Cc === "undefined" || typeof Ci === "undefined") return;
  const cb = Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper);
  cb.copyString(text);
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

function buildCommandHandlers() {
  return {
    "view.fold": (win) => toggleSidebarFold(win),
    "view.sidebar": (win) => toggleSidebarVsTopStrip(win),
    "view.floatingSidebar": () => toggleFloatingSidebar(),
    "tabs.split": (win) => splitCurrentTab(win),
    "tabs.separateSplit": (win) => separateSplitView(win),
    "view.reader": (win) => toggleReaderMode(win),
    "tabs.copyAddress": (win) => {
      copyTextToClipboard(win?.gBrowser?.currentURI?.spec);
    },
    "edit.copyCleanLink": (win) => {
      copyTextToClipboard(stripTrackingParams(win?.gBrowser?.currentURI?.spec));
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
    "tabs.keepAwake": (win) => toggleKeepAwakeForTab(win),
    "spaces.next": (win) => cycleSpace(win, 1),
    "spaces.previous": (win) => cycleSpace(win, -1),
    "spaces.nextAlt": (win) => cycleSpace(win, 1),
    "spaces.previousAlt": (win) => cycleSpace(win, -1),
    "view.dusk": (win) => {
      toggleDuskForTab(win);
    },
    "view.hide": (win) => startElementPicker(win),
    "view.unveil": (win) => toggleUnveilPanel(win),
    "privacy.toggleShield": (win) => toggleShieldForTab(win),
    "app.settings": (win) => openBreezePreferences(win),
  };
}

export function initBreezeWindow(win) {
  if (!win || initializedWindows.has(win)) return;
  initializedWindows.add(win);

  // Register singleton JSWindowActors once per parent process
  registerCurtainActor();
  registerDuskActor();

  // Apply theme tokens immediately to avoid first-paint flash
  attachThemeController(win);

  // Defer secondary controllers slightly via idleDispatch to keep window startup crisp
  const attachDeferred = () => {
    if (win.closed) return;
    attachSpacesController(win);
    attachTabSleepController(win);
    attachShieldController(win);
    attachShortcutsController(win, buildCommandHandlers());
  };

  if (typeof ChromeUtils !== "undefined" && typeof ChromeUtils.idleDispatch === "function") {
    ChromeUtils.idleDispatch(attachDeferred);
  } else {
    attachDeferred();
  }

  win.addEventListener(
    "unload",
    () => {
      closeUnveilPanel(win);
      detachShortcutsController(win);
      detachShieldController(win);
      detachTabSleepController(win);
      detachSpacesController(win);
      detachThemeController(win);
      initializedWindows.delete(win);
    },
    { once: true }
  );
}
