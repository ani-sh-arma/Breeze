/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const {
  attachSpacesController,
  createAndSwitchSpace,
  switchSpace,
  cycleSpace,
  deleteSpace,
  DEFAULT_SPACE_ID,
} = ChromeUtils.importESModule("resource:///modules/breeze/BreezeSpaces.sys.mjs");

const {
  attachTabSleepController,
  sweepWindowTabs,
  markTabActive,
} = ChromeUtils.importESModule("resource:///modules/breeze/BreezeTabSleep.sys.mjs");

add_task(async function test_breeze_phase2_spaces_and_tab_sleep() {
  attachSpacesController(window);
  attachTabSleepController(window);

  const initialTab = gBrowser.selectedTab;
  let workSpace = null;

  registerCleanupFunction(() => {
    try {
      switchSpace(window, DEFAULT_SPACE_ID);
    } catch {}
    if (workSpace) {
      try {
        deleteSpace(workSpace.id, window);
      } catch {}
    }
    for (const t of Array.from(gBrowser.tabs)) {
      if (t !== initialTab) {
        try {
          BrowserTestUtils.removeTab(t);
        } catch {}
      } else if (t.hidden) {
        gBrowser.showTab(t);
      }
    }
    Services.prefs.clearUserPref("breeze.spaces.list");
    Services.prefs.clearUserPref("breeze.sleep.keepAwakeHosts");
  });

  ok(document.getElementById("breeze-space-header"), "Space header mounted");
  ok(document.getElementById("breeze-space-dock"), "Space dock mounted");

  workSpace = createAndSwitchSpace(window, { name: "Work", colour: 1, icon: "briefcase" });
  ok(workSpace.userContextId > 0, "Isolated Work space gets its own Container userContextId");

  // Tabs opened in an active isolated Space inherit its Container
  const inheritedTab = BrowserTestUtils.addTab(gBrowser, "https://example.com/work-only");
  is(inheritedTab.userContextId, workSpace.userContextId, "New tab inherits active Space userContextId");
  BrowserTestUtils.removeTab(inheritedTab);

  const switchedBack = switchSpace(window, DEFAULT_SPACE_ID);
  is(switchedBack.id, DEFAULT_SPACE_ID, "Switched back to Personal space");

  const cycled = cycleSpace(window, 1);
  is(cycled.id, workSpace.id, "Cycling space advances to Work");

  const bgTab = BrowserTestUtils.addTab(gBrowser, "https://example.com/");
  await BrowserTestUtils.browserLoaded(bgTab.linkedBrowser, false, "https://example.com/");
  const busyDeadline = Date.now() + 2500;
  while (bgTab.hasAttribute("busy") && Date.now() < busyDeadline) {
    await new Promise((r) => setTimeout(r, 25));
  }
  isnot(bgTab, gBrowser.selectedTab, "Background tab must not be selected");
  ok(
    bgTab.linkedBrowser?.currentURI?.spec?.startsWith("https://example.com"),
    "Background tab must finish loading https://example.com before sleep check"
  );
  markTabActive(bgTab, Date.now() - 45 * 60_000);

  const sweep = sweepWindowTabs(window, {
    nowMs: Date.now(),
    policy: { pace: "normal", keepAwakeHosts: [], tabLifeHours: 0, protectPinned: true },
  });
  info(`Phase 2 sleep sweep result: ${JSON.stringify(sweep)}`);
  ok(sweep.discarded >= 1, "Idle background tab was discarded via gBrowser.discardBrowser");
  ok(!bgTab.linkedPanel || bgTab.hasAttribute("pending"), "Discarded tab has pending state");

  BrowserTestUtils.removeTab(bgTab);
  ok(deleteSpace(workSpace.id, window), "deleteSpace cleans container and restores Personal tabs");
  workSpace = null;
});
