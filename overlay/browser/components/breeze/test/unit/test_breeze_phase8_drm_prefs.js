"use strict";

add_task(async function test_breeze_phase8_drm_prefs_enabled() {
  Assert.equal(
    Services.prefs.getBoolPref("media.eme.enabled", true),
    true,
    "Breeze must not disable media.eme.enabled on Linux"
  );
  Assert.equal(
    Services.prefs.getBoolPref("media.gmp-provider.enabled", true),
    true,
    "Breeze must not disable media.gmp-provider.enabled on Linux"
  );
  if (
    Services.prefs.getPrefType("media.gmp-widevinecdm.enabled") !==
    Services.prefs.PREF_INVALID
  ) {
    Assert.equal(
      Services.prefs.getBoolPref("media.gmp-widevinecdm.enabled", true),
      true,
      "Breeze must not disable media.gmp-widevinecdm.enabled when defined"
    );
  }
});
