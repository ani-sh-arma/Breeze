"use strict";

const { BREEZE_THEME_IDS, applyThemeToWindow } = ChromeUtils.importESModule(
  "resource:///modules/breeze/BreezeThemes.sys.mjs"
);
const {
  toggleSidebarVsTopStrip,
  toggleFloatingSidebar,
  toggleSidebarPosition,
} = ChromeUtils.importESModule("resource:///modules/breeze/BreezeLayout.sys.mjs");

add_task(async function test_breeze_phase1_themes_and_layout_modes() {
  for (const id of BREEZE_THEME_IDS) {
    for (const look of ["dark", "light"]) {
      const resolved = applyThemeToWindow(window, { themeId: id, look });
      Assert.equal(document.documentElement.getAttribute("breeze-theme"), id);
      Assert.equal(document.documentElement.getAttribute("breeze-look"), look);
      Assert.equal(
        document.documentElement.style.getPropertyValue("--breeze-frame"),
        resolved.tokens.frame
      );
    }
  }

  // Test layout toggles and restore defaults
  const afterTop = toggleSidebarVsTopStrip(window);
  Assert.equal(afterTop, false, "Ctrl+Alt+S should switch vertical tabs -> top strip");
  const afterBack = toggleSidebarVsTopStrip(window);
  Assert.equal(afterBack, true, "Second toggle should restore vertical tabs");

  const floatVis = toggleFloatingSidebar();
  Assert.equal(floatVis, "expand-on-hover");
  Assert.equal(toggleFloatingSidebar(), "always-show");

  const posRight = toggleSidebarPosition(window);
  Assert.equal(posRight, false);
  Assert.equal(toggleSidebarPosition(window), true);
});
