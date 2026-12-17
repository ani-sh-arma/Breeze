/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { initBreezeWindow } = ChromeUtils.importESModule(
  "resource:///modules/breeze/BreezeInit.sys.mjs"
);
const {
  ABOUT_BREEZE_URI,
  ABOUT_WELCOME_URI,
  isAboutPageRegistered,
  registerAboutPages,
} = ChromeUtils.importESModule("resource:///modules/breeze/BreezeAbout.sys.mjs");
const {
  toggleCompactToolbar,
  setSidebarWidthPreset,
  openFloatingUrlBar,
  closeFloatingUrlBar,
  isFloatingUrlBarOpen,
} = ChromeUtils.importESModule("resource:///modules/breeze/BreezeLayout.sys.mjs");
const { attachShieldController } = ChromeUtils.importESModule(
  "resource:///modules/breeze/BreezeShield.sys.mjs"
);
const { isSiteCardOpen, closeSiteCard } = ChromeUtils.importESModule(
  "resource:///modules/breeze/BreezeSiteCard.sys.mjs"
);
const { showToast, dismissToast } = ChromeUtils.importESModule(
  "resource:///modules/breeze/BreezeToast.sys.mjs"
);
const {
  attachSpacesController,
  createAndSwitchSpace,
  deleteSpace,
  loadSpaces,
  saveSpaces,
  switchSpaceByIndex,
  moveTabToSpace,
  getTabSpaceId,
  DEFAULT_SPACE_ID,
} = ChromeUtils.importESModule("resource:///modules/breeze/BreezeSpaces.sys.mjs");

async function waitForCondition(predicate, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return Boolean(predicate());
}

add_task(async function test_phase7_about_pages_layout_sitecard_and_spaces() {
  const initialTabs = new Set(Array.from(gBrowser.tabs));
  const origSpaces = loadSpaces();
  registerAboutPages();
  initBreezeWindow(window);
  attachShieldController(window);
  attachSpacesController(window);
  await new Promise((r) => ChromeUtils.idleDispatch(() => setTimeout(r, 50)));

  let createdSpaceId = null;

  registerCleanupFunction(() => {
    closeSiteCard(window);
    closeFloatingUrlBar(window);
    dismissToast(window);
    if (createdSpaceId) {
      deleteSpace(createdSpaceId, window);
    }
    saveSpaces(origSpaces);
    for (const p of [
      "breeze.ui.compactToolbar",
      "breeze.ui.sidebarWidth",
      "breeze.ui.foldToRail",
      "breeze.ui.sidebarRail",
      "breeze.ui.essentialsGrid",
      "breeze.ui.showToasts",
      "breeze.onboarding.completed",
      "breeze.theme.id",
      "breeze.theme.look",
    ]) {
      Services.prefs.clearUserPref(p);
    }
    for (const t of Array.from(gBrowser.tabs)) {
      if (!initialTabs.has(t) && !t.closing && gBrowser.tabs.length > 1) {
        BrowserTestUtils.removeTab(t);
      }
    }
  });

  // 1. about:breeze & about:breeze-welcome registration & flags
  ok(isAboutPageRegistered("breeze"), "about:breeze must be registered");
  ok(isAboutPageRegistered("breeze-welcome"), "about:breeze-welcome must be registered");
  const aboutMod = Cc["@mozilla.org/network/protocol/about;1?what=breeze"].getService(
    Ci.nsIAboutModule
  );
  const flags = aboutMod.getURIFlags(Services.io.newURI(ABOUT_BREEZE_URI));
  ok(flags & Ci.nsIAboutModule.ALLOW_SCRIPT, "about:breeze must allow script");
  ok(
    !(flags & Ci.nsIAboutModule.URI_SAFE_FOR_UNTRUSTED_CONTENT),
    "about:breeze must NEVER be URI_SAFE_FOR_UNTRUSTED_CONTENT"
  );

  // 2. Load about:breeze-welcome and verify strict CSP & layout cards
  const welcomeTab = BrowserTestUtils.addTab(gBrowser, ABOUT_WELCOME_URI);
  gBrowser.selectedTab = welcomeTab;
  await BrowserTestUtils.browserLoaded(welcomeTab.linkedBrowser);
  const welcomeInfo = await SpecialPowers.spawn(welcomeTab.linkedBrowser, [], () => {
    const doc = content.document;
    const csp = doc.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content || "";
    return {
      hasStrictCsp:
        csp.includes("object-src 'none'") &&
        csp.includes("base-uri 'none'") &&
        csp.includes("form-action 'none'"),
      themeCount: doc.querySelectorAll("[data-theme-id]").length,
      layoutCount: doc.querySelectorAll("[data-layout-preset]").length,
      hasFinishBtn: Boolean(doc.getElementById("welcome-finish-btn")),
      hasImportBtn: Boolean(doc.getElementById("welcome-import-btn")),
      inlineScripts: Array.from(doc.querySelectorAll("script")).filter(
        (s) => !s.src && s.textContent.trim().length > 0
      ).length,
    };
  });
  ok(welcomeInfo.hasStrictCsp, "Welcome page must declare strict CSP");
  is(welcomeInfo.themeCount, 5, "Welcome page must render 5 theme cards");
  is(welcomeInfo.layoutCount, 3, "Welcome page must render 3 layout preset cards");
  ok(welcomeInfo.hasFinishBtn, "Welcome page must render Start Browsing button");
  ok(welcomeInfo.hasImportBtn, "Welcome page must render Import button");
  is(welcomeInfo.inlineScripts, 0, "Welcome page must have zero inline scripts");
  BrowserTestUtils.removeTab(welcomeTab);

  // 2b. Load about:breeze directly and verify Settings renders (absolute chrome:// CSS/JS)
  const aboutBreezeTab = BrowserTestUtils.addTab(gBrowser, ABOUT_BREEZE_URI);
  gBrowser.selectedTab = aboutBreezeTab;
  await BrowserTestUtils.browserLoaded(aboutBreezeTab.linkedBrowser);
  const aboutBreezeThemes = await SpecialPowers.spawn(aboutBreezeTab.linkedBrowser, [], () => {
    return content.document.querySelectorAll(".theme-card").length;
  });
  is(aboutBreezeThemes, 5, "about:breeze must render all 5 Breeze theme cards");
  BrowserTestUtils.removeTab(aboutBreezeTab);

  // 3. Compact toolbar, sidebar width presets & floating URL bar
  is(toggleCompactToolbar(window), true, "Compact toolbar enabled");
  is(document.documentElement.getAttribute("breeze-compact-toolbar"), "true");
  setSidebarWidthPreset("l", window);
  is(document.documentElement.getAttribute("breeze-sidebar-width"), "l");
  setSidebarWidthPreset("m", window);
  is(toggleCompactToolbar(window), false, "Compact toolbar disabled");

  ok(openFloatingUrlBar(window), "Floating URL bar opened");
  ok(isFloatingUrlBarOpen(window), "isFloatingUrlBarOpen returns true");
  is(document.documentElement.getAttribute("breeze-floating-urlbar"), "true");
  closeFloatingUrlBar(window);
  ok(!isFloatingUrlBarOpen(window), "Floating URL bar closed");

  // 4. Unified Site Card & Toasts on an HTTPS page
  const pageTab = await BrowserTestUtils.openNewForegroundTab(gBrowser, "https://example.com/");
  const shieldBtn = document.getElementById("breeze-shield-indicator");
  ok(shieldBtn, "Shield button mounted");
  shieldBtn.click();
  ok(
    await waitForCondition(() => isSiteCardOpen(window) && document.getElementById("breeze-site-card")),
    "Clicking Shield button opens unified #breeze-site-card"
  );
  ok(document.getElementById("breeze-site-card-shield-btn"), "Site card has Shield button");
  ok(document.getElementById("breeze-site-card-dusk-btn"), "Site card has Dusk button");
  ok(document.getElementById("breeze-site-card-curtain-hide-btn"), "Site card has Curtain Hide button");
  ok(document.getElementById("breeze-site-card-awake-btn"), "Site card has Keep Awake button");
  closeSiteCard(window);
  ok(!isSiteCardOpen(window), "Site card closed");

  ok(showToast(window, "Phase 7 verified", { tone: "success", durationMs: 5000 }), "Toast shown");
  ok(document.getElementById("breeze-toast-container"), "Toast container mounted");
  dismissToast(window);
  ok(!document.getElementById("breeze-toast-container"), "Toast container removed");

  // 5. Essentials attribute, direct Space index jump & moveTabToSpace
  is(document.documentElement.getAttribute("breeze-essentials-grid"), "true");
  const workSpace = createAndSwitchSpace(window, { name: "Work P7", sharesSignIns: true });
  createdSpaceId = workSpace.id;
  switchSpaceByIndex(window, 1);
  const movedRes = moveTabToSpace(window, pageTab, createdSpaceId);
  ok(movedRes.moved, "moveTabToSpace moved tab to Work P7");
  is(getTabSpaceId(window, pageTab), createdSpaceId, "Tab space attribute updated");
  switchSpaceByIndex(window, 1);
  moveTabToSpace(window, pageTab, DEFAULT_SPACE_ID);
  BrowserTestUtils.removeTab(pageTab);
});
