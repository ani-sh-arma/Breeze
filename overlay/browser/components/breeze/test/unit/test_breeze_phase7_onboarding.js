/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const {
  ONBOARDING_COMPLETED_PREF,
  ONBOARDING_SUPPRESS_PREF,
  WELCOME_ABOUT_URI,
  WELCOME_CHROME_URI,
  UBLOCK_ORIGIN_AMO_URL,
  isAutomationEnvironment,
  shouldShowOnboarding,
  markOnboardingCompleted,
  resetOnboarding,
  openOnboarding,
  maybeOpenOnboarding,
  applyOnboardingLayoutPreset,
  resetSessionFlagForTests,
} = ChromeUtils.importESModule(
  "resource:///modules/breeze/BreezeOnboarding.sys.mjs"
);

function makeMemoryPrefs(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getBoolPref(key, fallback = false) {
      return store.has(key) ? Boolean(store.get(key)) : fallback;
    },
    setBoolPref(key, val) {
      store.set(key, Boolean(val));
    },
    getStringPref(key, fallback = "") {
      return store.has(key) ? String(store.get(key)) : fallback;
    },
    setStringPref(key, val) {
      store.set(key, String(val));
    },
    clearUserPref(key) {
      store.delete(key);
    },
  };
}

registerCleanupFunction(() => {
  resetSessionFlagForTests();
  for (const pref of [
    ONBOARDING_COMPLETED_PREF,
    ONBOARDING_SUPPRESS_PREF,
    "sidebar.verticalTabs",
    "sidebar.visibility",
    "breeze.ui.compactToolbar",
  ]) {
    Services.prefs.clearUserPref(pref);
  }
});

add_task(function test_onboarding_constants_and_automation_detection() {
  Assert.equal(ONBOARDING_COMPLETED_PREF, "breeze.onboarding.completed");
  Assert.equal(ONBOARDING_SUPPRESS_PREF, "breeze.onboarding.suppressAutoOpen");
  Assert.equal(WELCOME_ABOUT_URI, "about:breeze-welcome");
  Assert.equal(WELCOME_CHROME_URI, "chrome://breeze/content/breeze-welcome.xhtml");
  Assert.ok(UBLOCK_ORIGIN_AMO_URL.startsWith("https://addons.mozilla.org/"));

  const cleanEnv = { exists: () => false, get: () => "" };
  const cleanPrefs = makeMemoryPrefs();

  Assert.equal(
    isAutomationEnvironment({ isInAutomation: false, env: cleanEnv, prefs: cleanPrefs }),
    false,
    "Non-automation environment returns false"
  );
  Assert.equal(
    isAutomationEnvironment({ isInAutomation: true, env: cleanEnv, prefs: cleanPrefs }),
    true,
    "Cu.isInAutomation flag triggers automation suppression"
  );
  Assert.equal(
    isAutomationEnvironment({
      isInAutomation: false,
      env: { exists: (k) => k === "MOZ_HEADLESS", get: () => "" },
      prefs: cleanPrefs,
    }),
    true,
    "MOZ_HEADLESS env.exists triggers automation suppression"
  );
  Assert.equal(
    isAutomationEnvironment({
      isInAutomation: false,
      env: { exists: () => false, get: (k) => (k === "MOZ_HEADLESS" ? "1" : "") },
      prefs: cleanPrefs,
    }),
    true,
    "MOZ_HEADLESS env.get triggers automation suppression"
  );
  Assert.equal(
    isAutomationEnvironment({
      isInAutomation: false,
      env: cleanEnv,
      prefs: makeMemoryPrefs({ [ONBOARDING_SUPPRESS_PREF]: true }),
    }),
    true,
    "suppressAutoOpen pref triggers automation suppression"
  );
});

add_task(function test_should_show_and_completion_lifecycle() {
  const prefs = makeMemoryPrefs();
  const mockWin = {};

  Assert.equal(
    shouldShowOnboarding(mockWin, {
      prefsBranch: prefs,
      ignoreAutomation: false,
      isPrivate: false,
    }),
    !isAutomationEnvironment({ prefs }),
    "Respects runtime automation environment when ignoreAutomation is false"
  );

  Assert.equal(
    shouldShowOnboarding(mockWin, {
      prefsBranch: prefs,
      ignoreAutomation: true,
      isPrivate: false,
    }),
    true,
    "Shows onboarding when incomplete, non-private, and automation ignored"
  );

  Assert.equal(
    shouldShowOnboarding(mockWin, {
      prefsBranch: prefs,
      ignoreAutomation: true,
      isPrivate: true,
    }),
    false,
    "Suppresses onboarding in private windows"
  );

  markOnboardingCompleted(prefs);
  Assert.equal(prefs.getBoolPref(ONBOARDING_COMPLETED_PREF, false), true);
  Assert.equal(
    shouldShowOnboarding(mockWin, {
      prefsBranch: prefs,
      ignoreAutomation: true,
      isPrivate: false,
    }),
    false,
    "Suppresses onboarding once marked completed"
  );

  resetOnboarding(prefs);
  Assert.equal(prefs.getBoolPref(ONBOARDING_COMPLETED_PREF, false), false);
  Assert.equal(
    shouldShowOnboarding(mockWin, {
      prefsBranch: prefs,
      ignoreAutomation: true,
      isPrivate: false,
    }),
    true,
    "Shows onboarding again after resetOnboarding"
  );
});

add_task(function test_apply_onboarding_layout_preset() {
  const prefs = makeMemoryPrefs();

  Assert.equal(applyOnboardingLayoutPreset("vertical", prefs), "vertical");
  Assert.equal(prefs.getBoolPref("sidebar.verticalTabs", false), true);
  Assert.equal(prefs.getStringPref("sidebar.visibility", ""), "always-show");
  Assert.equal(prefs.getBoolPref("breeze.ui.compactToolbar", true), false);

  Assert.equal(applyOnboardingLayoutPreset("compact", prefs), "compact");
  Assert.equal(prefs.getBoolPref("sidebar.verticalTabs", false), true);
  Assert.equal(prefs.getStringPref("sidebar.visibility", ""), "always-show");
  Assert.equal(prefs.getBoolPref("breeze.ui.compactToolbar", false), true);

  Assert.equal(applyOnboardingLayoutPreset("top", prefs), "top");
  Assert.equal(prefs.getBoolPref("sidebar.verticalTabs", true), false);
  Assert.equal(prefs.getStringPref("sidebar.visibility", ""), "hide-sidebar");
  Assert.equal(prefs.getBoolPref("breeze.ui.compactToolbar", true), false);

  Assert.equal(applyOnboardingLayoutPreset("unknown-preset", prefs), "vertical");
  Assert.equal(prefs.getBoolPref("sidebar.verticalTabs", false), true);
  Assert.equal(prefs.getStringPref("sidebar.visibility", ""), "always-show");
  Assert.equal(prefs.getBoolPref("breeze.ui.compactToolbar", true), false);
});

add_task(function test_maybe_open_onboarding_session_guard() {
  resetSessionFlagForTests();
  const prefs = makeMemoryPrefs();
  const openedUris = [];

  const mockWin = {
    switchToTabHavingURI(uri, openNew) {
      openedUris.push({ uri, openNew });
      return true;
    },
  };

  Assert.equal(
    maybeOpenOnboarding(mockWin, {
      prefsBranch: prefs,
      ignoreAutomation: true,
      isPrivate: false,
      preferAbout: false,
    }),
    true,
    "First call in session opens onboarding"
  );
  Assert.equal(openedUris.length, 1);
  Assert.equal(openedUris[0].uri, WELCOME_CHROME_URI);
  Assert.equal(openedUris[0].openNew, true);

  Assert.equal(
    maybeOpenOnboarding(mockWin, {
      prefsBranch: prefs,
      ignoreAutomation: true,
      isPrivate: false,
      preferAbout: false,
    }),
    false,
    "Second call in same session is suppressed"
  );
  Assert.equal(openedUris.length, 1);

  Assert.equal(
    maybeOpenOnboarding(mockWin, {
      prefsBranch: prefs,
      ignoreAutomation: true,
      isPrivate: false,
      preferAbout: false,
      forceSession: true,
    }),
    true,
    "forceSession overrides session guard"
  );
  Assert.equal(openedUris.length, 2);

  resetSessionFlagForTests();
  Assert.equal(
    maybeOpenOnboarding(mockWin, {
      prefsBranch: prefs,
      ignoreAutomation: true,
      isPrivate: false,
      preferAbout: false,
    }),
    true,
    "resetSessionFlagForTests clears session guard"
  );
  Assert.equal(openedUris.length, 3);

  // Fallback path via gBrowser.addTrustedTab
  const trustedTabs = [];
  const fallbackWin = {
    gBrowser: {
      selectedTab: null,
      addTrustedTab(uri) {
        const tab = { uri };
        trustedTabs.push(tab);
        return tab;
      },
    },
  };
  Assert.equal(openOnboarding(fallbackWin, { preferAbout: false }), true);
  Assert.equal(trustedTabs.length, 1);
  Assert.equal(fallbackWin.gBrowser.selectedTab, trustedTabs[0]);
});
