/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const {
  attachSpacesController,
  detachSpacesController,
  createAndSwitchSpace,
  switchSpace,
  cycleSpace,
  DEFAULT_SPACE_ID,
} = ChromeUtils.importESModule("resource:///modules/breeze/BreezeSpaces.sys.mjs");

const {
  attachTabSleepController,
  detachTabSleepController,
  sweepWindowTabs,
  markTabActive,
} = ChromeUtils.importESModule("resource:///modules/breeze/BreezeTabSleep.sys.mjs");

add_task(async function test_breeze_phase2_spaces_and_tab_sleep() {
  attachSpacesController(window);
  attachTabSleepController(window);

  ok(document.getElementById("breeze-space-header"), "Space header mounted");
  ok(document.getElementById("breeze-space-dock"), "Space dock mounted");

  const workSpace = createAndSwitchSpace(window, { name: "Work", colour: 1, icon: "briefcase" });
  ok(workSpace.userContextId > 0, "Isolated Work space gets its own Container userContextId");

  const switchedBack = switchSpace(window, DEFAULT_SPACE_ID);
  is(switchedBack.id, DEFAULT_SPACE_ID, "Switched back to Personal space");

  const cycled = cycleSpace(window, 1);
  is(cycled.id, workSpace.id, "Cycling space advances to Work");

  const bgTab = BrowserTestUtils.addTab(gBrowser, "https://example.com/");
  await BrowserTestUtils.browserLoaded(bgTab.linkedBrowser);
  markTabActive(bgTab, Date.now() - 45 * 60_000);

  const sweep = sweepWindowTabs(window, {
    nowMs: Date.now(),
    policy: { pace: "normal", keepAwakeHosts: [], tabLifeHours: 0, protectPinned: true },
  });
  ok(sweep.discarded >= 1, "Idle background tab was discarded via gBrowser.discardBrowser");
  ok(!bgTab.linkedPanel || bgTab.hasAttribute("pending"), "Discarded tab has pending state");

  BrowserTestUtils.removeTab(bgTab);
  detachTabSleepController(window);
  detachSpacesController(window);
});
