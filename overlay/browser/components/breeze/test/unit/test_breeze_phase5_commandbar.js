/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { filterCommandEntries } = ChromeUtils.importESModule(
  "resource:///modules/breeze/BreezeCommandBar.sys.mjs"
);
const { detectShortcutConflicts, resolveEffectiveShortcuts } = ChromeUtils.importESModule(
  "resource:///modules/breeze/BreezeShortcuts.sys.mjs"
);

add_task(function test_phase5_command_bar_ranking_and_shortcuts() {
  Assert.deepEqual(
    detectShortcutConflicts({}),
    [],
    "Default shortcuts including Ctrl+K tabs.search must have zero conflicts"
  );
  const effective = resolveEffectiveShortcuts({});
  Assert.equal(effective.get("tabs.search")?.key, "k", "Ctrl+K maps to tabs.search");
  Assert.equal(effective.get("tabs.search")?.ctrl, true);

  const entries = [
    { id: "a", section: "Actions", title: "Toggle Dusk Darkening", subtitle: "Dark mode", keywords: "dusk" },
    { id: "b", section: "Spaces", title: "Switch to Space: Dusk Work", subtitle: "Container", keywords: "space" },
    { id: "c", section: "Tabs", title: "GitHub Dashboard", subtitle: "github.com · Work · Sleeping", keywords: "tab" },
    { id: "d", section: "Tabs", title: "Dusk", subtitle: "dusk.dev · Personal", keywords: "tab" },
  ];

  Assert.equal(filterCommandEntries("", entries, 2).length, 2, "Empty query honors limit");

  const duskHits = filterCommandEntries("dusk", entries, 10);
  Assert.equal(duskHits.length, 3, "All 3 entries mentioning dusk match");
  Assert.equal(duskHits[0].id, "d", "Exact title match ranks first");

  const sleepTabHits = filterCommandEntries("github sleeping", entries, 10);
  Assert.equal(sleepTabHits.length, 1);
  Assert.equal(sleepTabHits[0].id, "c", "Multi-token filtering matches title + subtitle");

  Assert.equal(filterCommandEntries("nonexistent-xyz", entries, 10).length, 0);
});
