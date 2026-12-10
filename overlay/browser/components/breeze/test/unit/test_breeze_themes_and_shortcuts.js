"use strict";

const {
  BREEZE_THEME_IDS,
  resolveThemeTokens,
  buildThemeCssProperties,
} = ChromeUtils.importESModule("resource:///modules/breeze/BreezeThemes.sys.mjs");
const {
  BREEZE_PHASE1_SHORTCUTS,
  parseShortcutCombo,
  detectShortcutConflicts,
  resolveEffectiveShortcuts,
} = ChromeUtils.importESModule("resource:///modules/breeze/BreezeShortcuts.sys.mjs");

add_task(async function test_breeze_themes_complete_and_clean() {
  Assert.equal(BREEZE_THEME_IDS.length, 5, "Expected all 5 Breeze themes");
  for (const id of BREEZE_THEME_IDS) {
    for (const look of ["light", "dark"]) {
      const resolved = resolveThemeTokens(id, look);
      const props = buildThemeCssProperties(resolved);
      Assert.equal(resolved.id, id);
      Assert.equal(resolved.look, look);
      Assert.ok(props["--breeze-frame"], `${id}/${look} must set --breeze-frame`);
      Assert.ok(props["--toolbar-bgcolor"], `${id}/${look} must map --toolbar-bgcolor`);
      Assert.ok(props["--sidebar-background-color"], `${id}/${look} must map --sidebar-background-color`);
    }
  }
});

add_task(async function test_breeze_shortcuts_no_default_conflicts() {
  Assert.ok(BREEZE_PHASE1_SHORTCUTS.length >= 8);
  Assert.deepEqual(detectShortcutConflicts({}), [], "Default Phase 1 shortcuts must have zero conflicts");

  const parsed = parseShortcutCombo("Ctrl+Alt+S");
  Assert.equal(parsed.ctrl, true);
  Assert.equal(parsed.alt, true);
  Assert.equal(parsed.shift, false);
  Assert.equal(parsed.key, "s");

  const unbound = resolveEffectiveShortcuts({ "view.fold": null });
  Assert.equal(unbound.has("view.fold"), false, "null override must unbind shortcut");

  const conflicts = detectShortcutConflicts({ "view.fold": "Ctrl+Alt+S" });
  Assert.equal(conflicts.length, 1, "Duplicate override must be reported as a conflict");
});
