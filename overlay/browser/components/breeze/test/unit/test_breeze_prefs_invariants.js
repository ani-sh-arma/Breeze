"use strict";

const { auditRuntimePrefs, BREEZE_REQUIRED_INVARIANTS } =
  ChromeUtils.importESModule("resource:///modules/breeze/BreezePrefs.sys.mjs");

add_task(async function test_breeze_anti_zen_pref_invariants() {
  const violations = auditRuntimePrefs(Services.prefs);
  Assert.deepEqual(
    violations,
    [],
    `All Breeze Anti-Zen runtime prefs must match invariants (${Object.keys(BREEZE_REQUIRED_INVARIANTS).length} checked)`
  );
});
