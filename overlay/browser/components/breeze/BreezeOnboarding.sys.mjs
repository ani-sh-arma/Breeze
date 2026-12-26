/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BreezeOnboarding — Minimal first-run onboarding & native browser-import controller.
 *
 * Anti-Zen & Lifecycle Guarantees:
 *  - Opens at most once per session and only when not completed, not private,
 *    and not running in automation/headless mode.
 *  - Delegates browser import directly to Firefox 162's native MigrationUtils.
 */

export const ONBOARDING_COMPLETED_PREF = "breeze.onboarding.completed";
export const ONBOARDING_SUPPRESS_PREF = "breeze.onboarding.suppressAutoOpen";
export const WELCOME_ABOUT_URI = "about:breeze-welcome";
export const WELCOME_CHROME_URI = "chrome://breeze/content/breeze-welcome.xhtml";
export const UBLOCK_ORIGIN_AMO_URL =
  "https://addons.mozilla.org/firefox/addon/ublock-origin/";

const WELCOME_ABOUT_CONTRACT =
  "@mozilla.org/network/protocol/about;1?what=breeze-welcome";

const lazy = {};
if (
  typeof ChromeUtils !== "undefined" &&
  typeof ChromeUtils.defineESModuleGetters === "function"
) {
  ChromeUtils.defineESModuleGetters(lazy, {
    MigrationUtils: "moz-src:///browser/components/migration/MigrationUtils.sys.mjs",
    PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  });
}

let openedThisSession = false;

export function resetSessionFlagForTests() {
  openedThisSession = false;
}

export function isAutomationEnvironment({ isInAutomation, env, prefs } = {}) {
  const automationFlag =
    isInAutomation !== undefined
      ? Boolean(isInAutomation)
      : typeof Cu !== "undefined" && Boolean(Cu.isInAutomation);
  if (automationFlag) {
    return true;
  }

  const resolvedEnv = env ?? (typeof Services !== "undefined" ? Services.env : null);
  if (resolvedEnv) {
    try {
      if (typeof resolvedEnv.exists === "function" && resolvedEnv.exists("MOZ_HEADLESS")) {
        return true;
      }
      if (typeof resolvedEnv.get === "function" && Boolean(resolvedEnv.get("MOZ_HEADLESS"))) {
        return true;
      }
    } catch {
      // Ignore restricted environment lookups
    }
  }

  const resolvedPrefs = prefs ?? (typeof Services !== "undefined" ? Services.prefs : null);
  if (resolvedPrefs) {
    try {
      if (resolvedPrefs.getBoolPref(ONBOARDING_SUPPRESS_PREF, false)) {
        return true;
      }
    } catch {
      // Ignore pref lookup errors
    }
  }

  return false;
}

export function shouldShowOnboarding(
  win,
  { prefsBranch, ignoreAutomation = false, isPrivate } = {}
) {
  const prefs = prefsBranch ?? (typeof Services !== "undefined" ? Services.prefs : null);
  try {
    if (prefs?.getBoolPref(ONBOARDING_COMPLETED_PREF, false)) {
      return false;
    }
  } catch {
    // Ignore pref lookup errors
  }

  let winPrivate = isPrivate;
  if (winPrivate === undefined && win) {
    try {
      winPrivate = Boolean(lazy.PrivateBrowsingUtils?.isWindowPrivate?.(win));
    } catch {
      winPrivate = false;
    }
  }
  if (winPrivate) {
    return false;
  }

  if (!ignoreAutomation && isAutomationEnvironment({ prefs })) {
    return false;
  }

  return true;
}

export function markOnboardingCompleted(
  prefsBranch = typeof Services !== "undefined" ? Services.prefs : null
) {
  prefsBranch?.setBoolPref?.(ONBOARDING_COMPLETED_PREF, true);
}

export function resetOnboarding(
  prefsBranch = typeof Services !== "undefined" ? Services.prefs : null
) {
  if (!prefsBranch) return;
  try {
    if (typeof prefsBranch.clearUserPref === "function") {
      prefsBranch.clearUserPref(ONBOARDING_COMPLETED_PREF);
      return;
    }
  } catch {
    // Fallback below
  }
  prefsBranch.setBoolPref?.(ONBOARDING_COMPLETED_PREF, false);
}

function isWelcomeAboutRegistered() {
  if (typeof Components === "undefined") {
    return false;
  }
  try {
    return Boolean(Components.manager?.isContractIDRegistered?.(WELCOME_ABOUT_CONTRACT));
  } catch {
    return false;
  }
}

export function openOnboarding(win, { preferAbout = true } = {}) {
  if (!win) {
    return false;
  }

  const uri =
    preferAbout && isWelcomeAboutRegistered() ? WELCOME_ABOUT_URI : WELCOME_CHROME_URI;

  if (typeof win.switchToTabHavingURI === "function") {
    try {
      if (win.switchToTabHavingURI(uri, false) === true) {
        return true;
      }
    } catch {
      // Fall through to gBrowser.tabs scan / open
    }
  }

  const tabs = win.gBrowser?.tabs;
  if (tabs && typeof tabs[Symbol.iterator] === "function") {
    for (const tab of tabs) {
      if (tab?.linkedBrowser?.currentURI?.spec === uri) {
        try {
          win.gBrowser.selectedTab = tab;
          return true;
        } catch {
          break;
        }
      }
    }
  }

  if (win.gBrowser && typeof win.gBrowser.addTrustedTab === "function") {
    try {
      const tab = win.gBrowser.addTrustedTab(uri, { inBackground: false });
      if (tab) {
        win.gBrowser.selectedTab = tab;
      }
      return true;
    } catch {
      return false;
    }
  }

  if (typeof win.openTrustedLinkIn === "function") {
    try {
      win.openTrustedLinkIn(uri, "tab");
      return true;
    } catch {
      return false;
    }
  }

  if (typeof win.switchToTabHavingURI === "function") {
    try {
      win.switchToTabHavingURI(uri, true);
      return true;
    } catch {
      return false;
    }
  }

  return false;
}

export function maybeOpenOnboarding(win, opts = {}) {
  if (openedThisSession && !opts.forceSession) {
    return false;
  }
  if (!shouldShowOnboarding(win, opts)) {
    return false;
  }
  openedThisSession = true;
  return openOnboarding(win, opts);
}

export function launchBrowserImport(win) {
  try {
    const showWizard = lazy.MigrationUtils?.showMigrationWizard;
    if (typeof showWizard === "function") {
      showWizard.call(lazy.MigrationUtils, win, {
        tabModal: true,
        entrypoint: lazy.MigrationUtils.MIGRATION_ENTRYPOINTS?.UNKNOWN || "breeze-welcome",
      });
      return true;
    }
  } catch {
    // Migration wizard unavailable in minimal or headless contexts
  }
  return false;
}

export function applyOnboardingLayoutPreset(
  preset,
  prefsBranch = typeof Services !== "undefined" ? Services.prefs : null
) {
  const normalized =
    preset === "compact" ? "compact" : preset === "top" ? "top" : "vertical";
  if (!prefsBranch) {
    return normalized;
  }

  if (normalized === "top") {
    prefsBranch.setBoolPref("sidebar.verticalTabs", false);
    prefsBranch.setStringPref("sidebar.visibility", "hide-sidebar");
    prefsBranch.setBoolPref("breeze.ui.compactToolbar", false);
  } else if (normalized === "compact") {
    prefsBranch.setBoolPref("sidebar.verticalTabs", true);
    prefsBranch.setStringPref("sidebar.visibility", "always-show");
    prefsBranch.setBoolPref("breeze.ui.compactToolbar", true);
  } else {
    prefsBranch.setBoolPref("sidebar.verticalTabs", true);
    prefsBranch.setStringPref("sidebar.visibility", "always-show");
    prefsBranch.setBoolPref("breeze.ui.compactToolbar", false);
  }

  return normalized;
}
