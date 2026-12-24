/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { initBreezeWindow, BREEZE_PREFERENCES_URI } = ChromeUtils.importESModule(
  "resource:///modules/breeze/BreezeInit.sys.mjs"
);
const {
  registerLinkPeekActor,
  openLinkPeek,
  closeLinkPeek,
  isLinkPeekOpen,
  openInSplitView,
} = ChromeUtils.importESModule("resource:///modules/breeze/BreezeLinkPeekParent.sys.mjs");
const {
  archiveTabRecord,
  loadArchivedTabs,
  restoreArchivedTab,
  clearArchivedTabs,
} = ChromeUtils.importESModule("resource:///modules/breeze/BreezeTabArchive.sys.mjs");
const { BREEZE_FTL_RESOURCE, formatBreezeString } = ChromeUtils.importESModule(
  "resource:///modules/breeze/BreezeL10n.sys.mjs"
);
const { showUpdateBanner, dismissUpdateBanner } = ChromeUtils.importESModule(
  "resource:///modules/breeze/BreezeUpdater.sys.mjs"
);
const { separateSplitView } = ChromeUtils.importESModule(
  "resource:///modules/breeze/BreezeLayout.sys.mjs"
);

add_task(async function test_phase8_peek_archive_l10n_and_updater() {
  const initialTabs = new Set(Array.from(gBrowser.tabs));
  initBreezeWindow(window);
  registerLinkPeekActor();
  await new Promise((r) => ChromeUtils.idleDispatch(() => setTimeout(r, 50)));

  registerCleanupFunction(() => {
    closeLinkPeek(window);
    dismissUpdateBanner(window);
    separateSplitView(window);
    clearArchivedTabs();
    for (const p of [
      "breeze.ui.linkPeek",
      "breeze.ui.altClickSplit",
      "breeze.sleep.archivedTabs",
      "breeze.updates.dismissedVersion",
    ]) {
      Services.prefs.clearUserPref(p);
    }
    for (const t of Array.from(gBrowser.tabs)) {
      if (!initialTabs.has(t) && !t.closing && gBrowser.tabs.length > 1) {
        BrowserTestUtils.removeTab(t);
      }
    }
  });

  // 1. Fluent branding/breeze.ftl loads inside real Gecko Localization
  const l10n = new Localization([BREEZE_FTL_RESOURCE], true);
  const peekTitle = l10n.formatValueSync("breeze-peek-title");
  ok(peekTitle && peekTitle.length > 0, "branding/breeze.ftl resolves breeze-peek-title");
  is(
    formatBreezeString("breeze-update-available", { version: "v9.9.9" }),
    "Breeze v9.9.9 is available",
    "formatBreezeString substitutes Fluent arguments cleanly"
  );

  // 2. Link Peek modal with real XUL <browser> + ARIA aria-modal + safe teardown
  ok(!openLinkPeek(window, "javascript:alert(1)"), "Link Peek rejects javascript: URLs");
  ok(openLinkPeek(window, "https://example.com/"), "Link Peek opens valid https URL");
  ok(isLinkPeekOpen(window), "isLinkPeekOpen returns true");
  const peekCard = document.getElementById("breeze-peek-card");
  ok(peekCard, "Peek card DOM mounted");
  is(peekCard.getAttribute("aria-modal"), "true", "Peek card sets aria-modal=true");
  const peekBrowser = document.getElementById("breeze-peek-browser");
  ok(peekBrowser, "Peek remote content browser mounted");
  closeLinkPeek(window);
  ok(!isLinkPeekOpen(window), "Link Peek closed cleanly");
  ok(!document.getElementById("breeze-peek-backdrop"), "Peek backdrop removed");

  // 3. Alt+Click Split View helper opens validated URL safely
  const baseTab = await BrowserTestUtils.openNewForegroundTab(gBrowser, "https://example.com/");
  const splitRes = openInSplitView(window, "https://example.org/");
  ok(splitRes.ok, "openInSplitView succeeded");
  separateSplitView(window);
  for (const t of Array.from(gBrowser.tabs)) {
    if (!initialTabs.has(t) && !t.closing && gBrowser.tabs.length > 1) {
      BrowserTestUtils.removeTab(t);
    }
  }
  void baseTab;

  // 4. Tab Archive persistence, Settings UI rendering & Restore
  clearArchivedTabs();
  const arch = archiveTabRecord({
    url: "https://example.com/archived-article",
    title: "Archived Article",
  });
  ok(arch.archived, "archiveTabRecord archived valid https entry");
  is(loadArchivedTabs().length, 1, "loadArchivedTabs returns archived entry");

  const settingsTab = BrowserTestUtils.addTab(gBrowser, BREEZE_PREFERENCES_URI);
  gBrowser.selectedTab = settingsTab;
  await BrowserTestUtils.browserLoaded(settingsTab.linkedBrowser);
  const archiveRows = await SpecialPowers.spawn(settingsTab.linkedBrowser, [], async () => {
    content.document.querySelector('.rail-item[data-category="sleep"]')?.click();
    await new content.Promise((r) => content.setTimeout(r, 40));
    return content.document.querySelectorAll("#breeze-tab-archive-list .list-row").length;
  });
  is(archiveRows, 1, "Breeze Settings Sleep section renders archived tab row");
  BrowserTestUtils.removeTab(settingsTab);

  const restored = restoreArchivedTab(window, 0);
  ok(restored.restored, "restoreArchivedTab restored entry");
  is(loadArchivedTabs().length, 0, "Restored entry removed from archive");
  if (restored.tab && !restored.tab.closing && gBrowser.tabs.length > 1) {
    BrowserTestUtils.removeTab(restored.tab);
  }

  // 5. Update Banner lifecycle (solid surface, zero blur, clean dismiss)
  ok(
    showUpdateBanner(window, {
      updateAvailable: true,
      latestVersion: "v2.0.0",
      releaseUrl: "https://github.com/ani-sh-arma/Breeze/releases/tag/v2.0.0",
    }),
    "Update banner opened"
  );
  ok(document.getElementById("breeze-update-banner"), "Update banner mounted");
  dismissUpdateBanner(window);
  ok(!document.getElementById("breeze-update-banner"), "Update banner removed");
});
