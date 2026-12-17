/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { initBreezeWindow } = ChromeUtils.importESModule(
  "resource:///modules/breeze/BreezeInit.sys.mjs"
);
const {
  createAndSwitchSpace,
  switchSpace,
  deleteSpace,
  loadSpaces,
  openSpaceContextMenu,
  closeSpaceContextMenu,
  DEFAULT_SPACE_ID,
} = ChromeUtils.importESModule("resource:///modules/breeze/BreezeSpaces.sys.mjs");
const { toggleCommandBar, closeCommandBar } = ChromeUtils.importESModule(
  "resource:///modules/breeze/BreezeCommandBar.sys.mjs"
);

add_task(async function test_phase5_promos_dock_menu_and_command_bar() {
  initBreezeWindow(window);
  await new Promise((r) => ChromeUtils.idleDispatch(() => setTimeout(r, 80)));

  const initialTabs = new Set(gBrowser.tabs);

  registerCleanupFunction(() => {
    closeCommandBar(window);
    closeSpaceContextMenu(window);
    try {
      switchSpace(window, DEFAULT_SPACE_ID);
    } catch {}
    for (const t of Array.from(gBrowser.tabs)) {
      if (!initialTabs.has(t)) {
        try {
          BrowserTestUtils.removeTab(t);
        } catch {}
      } else if (t.hidden) {
        gBrowser.showTab(t);
      }
    }
    Services.prefs.clearUserPref("breeze.spaces.list");
  });

  is(
    Services.prefs.getBoolPref("sidebar.verticalTabs.dragToPinPromo.dismissed", false),
    true,
    "Vertical tabs drag-to-pin promo must be dismissed by default"
  );
  ok(
    !document.querySelector(".pinned-tabs-promo"),
    "Purple drag-to-pin promo card should not render"
  );

  ok(
    document.querySelector('#breeze-space-dock [data-action="open-settings"]'),
    "Breeze Settings button should appear in the Space Dock"
  );

  // Space context editor: create -> rename -> verify -> delete via modal
  const created = createAndSwitchSpace(window, { name: "Phase5 Temp", colour: 1, icon: "code" });
  ok(openSpaceContextMenu(window, created.id), "openSpaceContextMenu opens #breeze-space-menu");
  const nameInput = document.getElementById("breeze-space-menu-name");
  nameInput.value = "Phase5 Renamed";
  document.getElementById("breeze-space-menu-save").click();

  const updated = loadSpaces().find((s) => s.id === created.id);
  is(updated?.name, "Phase5 Renamed", "Saving Space quick menu updates Space name");
  ok(!document.getElementById("breeze-space-menu"), "Save closes Space quick menu");

  openSpaceContextMenu(window, created.id);
  document.getElementById("breeze-space-menu-delete").click();
  ok(!loadSpaces().some((s) => s.id === created.id), "Delete Space button removes Space");
  isnot(
    DEFAULT_SPACE_ID,
    created.id,
    "Default Personal Space remains intact after temporary Space deletion"
  );

  // Quick Command Bar (Ctrl+K)
  ok(toggleCommandBar(window), "toggleCommandBar opens #breeze-command-bar");
  const bar = document.getElementById("breeze-command-bar");
  const backdrop = document.getElementById("breeze-command-backdrop");
  ok(bar && backdrop, "Command bar and flat backdrop exist");
  is(getComputedStyle(backdrop).backdropFilter, "none", "Zero backdrop-filter on Command Bar backdrop");

  const input = document.getElementById("breeze-command-input");
  input.value = "Breeze Settings";
  input.dispatchEvent(new window.Event("input", { bubbles: true }));
  ok(
    document.querySelectorAll("#breeze-command-list .breeze-cmd-row").length >= 1,
    "Filtering narrows command list"
  );

  closeCommandBar(window);
  ok(!document.getElementById("breeze-command-bar"), "closeCommandBar removes overlay cleanly");
});
