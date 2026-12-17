"use strict";

const { auditRuntimePrefs } = ChromeUtils.importESModule(
  "resource:///modules/breeze/BreezePrefs.sys.mjs"
);

const MOCHITEST_HARNESS_PREF_OVERRIDES = new Set([
  "browser.tabs.unloadOnLowMemory",
  "dom.security.https_only_mode",
  "browser.contentblocking.category",
]);

add_task(async function test_breeze_phase0_chrome_and_leak_hygiene() {
  const defaultViolations = auditRuntimePrefs(Services.prefs.getDefaultBranch(""));
  Assert.deepEqual(
    defaultViolations,
    [],
    "Compiled breeze-prefs.js defaults must satisfy all Anti-Zen invariants"
  );

  const unexpectedViolations = auditRuntimePrefs(Services.prefs).filter(
    (v) => !MOCHITEST_HARNESS_PREF_OVERRIDES.has(v.key)
  );
  Assert.deepEqual(
    unexpectedViolations,
    [],
    "Runtime Anti-Zen prefs (outside mochitest harness overrides) must hold in browser chrome"
  );

  // Verify zero backdrop-filter on root chrome elements
  for (const id of ["navigator-toolbox", "vertical-tabs", "sidebar-main", "urlbar-background"]) {
    const el = document.getElementById(id);
    if (!el) {
      continue;
    }
    const cs = window.getComputedStyle(el);
    Assert.equal(
      cs.backdropFilter,
      "none",
      `Chrome element #${id} must never use backdrop-filter`
    );
  }

  // Verify zero ghost windows after open/close cycle
  const extraWin = await BrowserTestUtils.openNewBrowserWindow();
  await BrowserTestUtils.closeWindow(extraWin);
  Cu.forceGC();
  Cu.forceCC();
  const mgr = Cc["@mozilla.org/memory-reporter-manager;1"].getService(
    Ci.nsIMemoryReporterManager
  );
  Assert.equal(mgr.ghostWindows, 0, "Ghost window count must remain strictly 0");
});
