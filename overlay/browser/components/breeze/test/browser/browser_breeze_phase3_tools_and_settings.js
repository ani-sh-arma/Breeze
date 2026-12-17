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
const { BREEZE_PREFERENCES_URI, initBreezeWindow } = ChromeUtils.importESModule(
  "resource:///modules/breeze/BreezeInit.sys.mjs"
);
const { loadSpaces, saveSpaces } = ChromeUtils.importESModule(
  "resource:///modules/breeze/BreezeSpaces.sys.mjs"
);

add_task(async function test_phase3_shield_curtain_dusk_and_settings() {
  const hadShieldAlready = Boolean(document.getElementById("breeze-shield-indicator"));
  const origSpaces = loadSpaces();
  registerCurtainActor();
  registerDuskActor();
  attachShieldController(window);

  registerCleanupFunction(() => {
    closeUnveilPanel(window);
    saveSpaces(origSpaces);
    if (!hadShieldAlready) {
      detachShieldController(window);
    }
    for (const p of [
      "breeze.shield.pausedHosts",
      "breeze.curtain.rules",
      "breeze.dusk.enabled",
      "breeze.dusk.sites",
      "breeze.shortcuts.overrides",
      "breeze.theme.id",
      "breeze.theme.look",
    ]) {
      Services.prefs.clearUserPref(p);
    }
  });

  ok(
    document.getElementById("breeze-shield-indicator"),
    "Breeze Shield indicator button should be mounted"
  );

  // Open Breeze native settings and verify strict CSP, live rendering & Phase 6 rule forms
  const settingsTab = BrowserTestUtils.addTab(gBrowser, BREEZE_PREFERENCES_URI);
  gBrowser.selectedTab = settingsTab;
  await BrowserTestUtils.browserLoaded(settingsTab.linkedBrowser);

  const settingsInfo = await SpecialPowers.spawn(settingsTab.linkedBrowser, [], async () => {
    const doc = content.document;
    const metaCsp = doc.querySelector('meta[http-equiv="Content-Security-Policy"]');
    const csp = metaCsp?.content || "";
    const themeCards = doc.querySelectorAll(".theme-card").length;
    const inlineScripts = Array.from(doc.querySelectorAll("script")).filter(
      (s) => !s.src && s.textContent.trim().length > 0
    ).length;

    // Exercise Space reordering UI
    doc.querySelector('.rail-item[data-category="spaces"]')?.click();
    await new content.Promise((r) => content.setTimeout(r, 40));
    doc.getElementById("space-name-input").value = "Reorder Temp";
    doc.querySelector('#breeze-add-space-form button[type="submit"]').click();
    await new content.Promise((r) => content.setTimeout(r, 40));
    const upButtonsCount = doc.querySelectorAll('button[data-action="move-space-up"]').length;

    // Exercise Dusk & Curtain forms
    doc.querySelector('.rail-item[data-category="tools"]')?.click();
    await new content.Promise((r) => content.setTimeout(r, 40));
    doc.getElementById("dusk-host-input").value = "example.org";
    doc.querySelector('#breeze-add-dusk-site-form button[type="submit"]').click();
    await new content.Promise((r) => content.setTimeout(r, 40));
    const duskRuleVisible = Boolean(
      doc.querySelector('#breeze-dusk-sites-list .list-row[data-dusk-host="example.org"]')
    );

    doc.getElementById("curtain-host-input").value = "example.org";
    doc.getElementById("curtain-selector-input").value = "div { url(https://bad) }";
    doc.querySelector('#breeze-add-curtain-rule-form button[type="submit"]').click();
    await new content.Promise((r) => content.setTimeout(r, 30));
    const rejectedUnsafe = !doc.getElementById("curtain-form-error").hidden;

    doc.getElementById("curtain-selector-input").value = ".annoying-banner";
    doc.querySelector('#breeze-add-curtain-rule-form button[type="submit"]').click();
    await new content.Promise((r) => content.setTimeout(r, 40));
    const curtainRuleVisible = Boolean(
      doc.querySelector('#breeze-curtain-rules-list .rule-item[data-selector=".annoying-banner"]')
    );

    return {
      hasStrictCsp:
        csp.includes("object-src 'none'") &&
        csp.includes("base-uri 'none'") &&
        csp.includes("form-action 'none'"),
      themeCards,
      inlineScripts,
      upButtonsCount,
      duskRuleVisible,
      rejectedUnsafe,
      curtainRuleVisible,
    };
  });
  ok(settingsInfo.hasStrictCsp, "Breeze Settings must declare strict CSP");
  is(settingsInfo.themeCards, 5, "Breeze Settings must render all 5 palettes");
  is(settingsInfo.inlineScripts, 0, "Breeze Settings must have zero inline scripts");
  ok(settingsInfo.upButtonsCount >= 2, "Spaces Settings renders Up reorder buttons");
  ok(settingsInfo.duskRuleVisible, "Dusk form adds host override in Tools view");
  ok(settingsInfo.rejectedUnsafe, "Curtain form rejects unsafe selector");
  ok(settingsInfo.curtainRuleVisible, "Curtain form adds safe selector in Tools view");
  saveSpaces(origSpaces);
  Services.prefs.clearUserPref("breeze.dusk.sites");
  Services.prefs.clearUserPref("breeze.curtain.rules");
  BrowserTestUtils.removeTab(settingsTab);

  initBreezeWindow(window);
  await new Promise((r) => ChromeUtils.idleDispatch(() => setTimeout(r, 80)));

  // Open an HTTPS fixture page to test Shield, Curtain (computed display:none via USER_SHEET), and Dusk
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, "https://example.com/");

  const shieldRes = toggleShieldForTab(window, tab);
  ok(shieldRes.paused, "Shield toggled to paused for example.com");
  const shieldRes2 = toggleShieldForTab(window, tab);
  ok(!shieldRes2.paused, "Shield toggled back to active for example.com");

  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    let target = content.document.getElementById("breeze-curtain-target");
    if (!target) {
      target = content.document.createElement("h1");
      target.id = "breeze-curtain-target";
      target.textContent = "Hello";
      content.document.body.appendChild(target);
    }
  });

  const hideRes = hideSelectorOnCurrentSite(window, "#breeze-curtain-target", "Headline");
  ok(hideRes.ok, "Curtain hid #breeze-curtain-target selector cleanly");
  await new Promise((r) => setTimeout(r, 100));
  const h1Display = await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    const h1 = content.document.getElementById("breeze-curtain-target");
    return h1 ? content.getComputedStyle(h1).display : "";
  });
  is(h1Display, "none", "Curtain USER_SHEET must hide #breeze-curtain-target via computed style");

  ok(toggleUnveilPanel(window), "Unveil panel opened");
  ok(document.getElementById("breeze-unveil-panel"), "Unveil panel DOM exists");
  closeUnveilPanel(window);
  clearCurrentSiteVeils(window);

  const duskOn = await toggleDuskForTab(window, tab);
  ok(duskOn.enabled, "Dusk toggled on for example.com");
  const duskOff = await toggleDuskForTab(window, tab);
  ok(!duskOff.enabled, "Dusk toggled off for example.com");

  BrowserTestUtils.removeTab(tab);
});
