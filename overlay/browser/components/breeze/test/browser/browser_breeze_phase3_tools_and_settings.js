/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { attachShieldController, detachShieldController, toggleShieldForTab } =
  ChromeUtils.importESModule("resource:///modules/breeze/BreezeShield.sys.mjs");
const {
  registerCurtainActor,
  hideSelectorOnCurrentSite,
  clearCurrentSiteVeils,
  toggleUnveilPanel,
  closeUnveilPanel,
} = ChromeUtils.importESModule("resource:///modules/breeze/BreezeCurtainParent.sys.mjs");
const { registerDuskActor, toggleDuskForTab } = ChromeUtils.importESModule(
  "resource:///modules/breeze/BreezeDuskParent.sys.mjs"
);
const { BREEZE_PREFERENCES_URI } = ChromeUtils.importESModule(
  "resource:///modules/breeze/BreezeInit.sys.mjs"
);

add_task(async function test_phase3_shield_curtain_dusk_and_settings() {
  registerCurtainActor();
  registerDuskActor();
  attachShieldController(window);

  ok(
    document.getElementById("breeze-shield-indicator"),
    "Breeze Shield indicator button should be mounted"
  );

  // Open Breeze native settings and verify strict CSP & live rendering
  const settingsTab = BrowserTestUtils.addTab(gBrowser, BREEZE_PREFERENCES_URI);
  gBrowser.selectedTab = settingsTab;
  await BrowserTestUtils.browserLoaded(settingsTab.linkedBrowser);

  const settingsInfo = await SpecialPowers.spawn(settingsTab.linkedBrowser, [], () => {
    const metaCsp = document.querySelector('meta[http-equiv="Content-Security-Policy"]');
    const themeCards = document.querySelectorAll(".theme-card").length;
    const inlineScripts = Array.from(document.querySelectorAll("script")).filter(
      (s) => !s.src && s.textContent.trim().length > 0
    ).length;
    return {
      hasCsp: Boolean(metaCsp && metaCsp.content.includes("object-src 'none'")),
      themeCards,
      inlineScripts,
    };
  });
  ok(settingsInfo.hasCsp, "Breeze Settings must declare strict CSP");
  is(settingsInfo.themeCards, 5, "Breeze Settings must render all 5 palettes");
  is(settingsInfo.inlineScripts, 0, "Breeze Settings must have zero inline scripts");
  BrowserTestUtils.removeTab(settingsTab);

  // Open an HTTP fixture page to test Shield, Curtain, and Dusk
  const tab = BrowserTestUtils.addTab(gBrowser, "https://example.com/");
  gBrowser.selectedTab = tab;
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser);

  const shieldRes = toggleShieldForTab(window, tab);
  ok(shieldRes.paused, "Shield toggled to paused for example.com");
  const shieldRes2 = toggleShieldForTab(window, tab);
  ok(!shieldRes2.paused, "Shield toggled back to active for example.com");

  const hideRes = hideSelectorOnCurrentSite(window, "h1", "Headline");
  ok(hideRes.ok, "Curtain hid h1 selector cleanly");
  ok(toggleUnveilPanel(window), "Unveil panel opened");
  ok(document.getElementById("breeze-unveil-panel"), "Unveil panel DOM exists");
  closeUnveilPanel(window);
  clearCurrentSiteVeils(window);

  const duskOn = await toggleDuskForTab(window, tab);
  ok(duskOn.enabled, "Dusk toggled on for example.com");
  const duskOff = await toggleDuskForTab(window, tab);
  ok(!duskOff.enabled, "Dusk toggled off for example.com");

  BrowserTestUtils.removeTab(tab);
  detachShieldController(window);
});
