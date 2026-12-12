/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const {
  normalizeShieldHost,
  parsePausedHosts,
  applyShieldGlobalConfig,
  setHostShieldPaused,
  getShieldStatusForUrl,
} = ChromeUtils.importESModule("resource:///modules/breeze/BreezeShield.sys.mjs");

const {
  BreezeCurtainParent,
  isSafeCurtainSelector,
  addVeilRule,
  removeVeilRule,
  buildCurtainCssForHost,
} = ChromeUtils.importESModule("resource:///modules/breeze/BreezeCurtainParent.sys.mjs");

const {
  isDuskWantedForUrl,
  setDuskSiteOverride,
  buildDuskCss,
} = ChromeUtils.importESModule("resource:///modules/breeze/BreezeDuskParent.sys.mjs");

const { detectShortcutConflicts } = ChromeUtils.importESModule(
  "resource:///modules/breeze/BreezeShortcuts.sys.mjs"
);

add_task(function test_shield_config_and_paused_hosts() {
  Assert.equal(normalizeShieldHost("https://www.Example.COM/page?a=1"), "example.com");
  Assert.equal(normalizeShieldHost("https://www.com"), "www.com");
  Assert.equal(normalizeShieldHost("http://[::1]:8080/test"), "[::1]");
  Assert.equal(normalizeShieldHost("about:preferences"), "");
  Assert.deepEqual(parsePausedHosts("www.a.com, b.com, a.com"), ["a.com", "b.com"]);

  applyShieldGlobalConfig({ enabled: true, stripClickIds: true, sendGpc: true, httpsOnly: true });
  setHostShieldPaused("https://news.example.org/story", true);
  const status = getShieldStatusForUrl("https://news.example.org/other");
  Assert.ok(status.paused, "Host should be paused");
  Assert.ok(!status.active, "Shield should be inactive on paused host");

  setHostShieldPaused("news.example.org", false);
  Assert.ok(getShieldStatusForUrl("https://news.example.org/").active, "Shield should resume cleanly");
  Services.prefs.clearUserPref("breeze.shield.pausedHosts");
});

add_task(function test_curtain_selector_sanitizer() {
  Assert.ok(isSafeCurtainSelector("#cookie-banner"), "Valid ID selector accepted");
  Assert.ok(isSafeCurtainSelector("div.promo > span:nth-of-type(2)"), "Valid descendant selector accepted");
  Assert.ok(isSafeCurtainSelector("body > div.annoying-banner"), "Child inside body accepted");

  const attackPayloads = [
    "",
    "*",
    "html",
    "body",
    ":root",
    "div, body",
    "html, .x",
    "body > *",
    "html *",
    "body:not(#x)",
    ":is(body)",
    "\\62 ody",
    "\\75 rl(https://evil.test)",
    "@media screen",
    "div([)]",
    'div[a="\\"][b=""]',
    "#x { background: url(https://evil.test/steal) }",
    "@import url('https://evil.test/x.css')",
    "div { expression(alert(1)) }",
    "div</style><script>alert(1)</script>",
    "div/*comment*/",
    "div[a=\"unclosed]",
    "a".repeat(300),
  ];
  for (const payload of attackPayloads) {
    Assert.ok(!isSafeCurtainSelector(payload), `Malicious/invalid selector rejected: ${payload.slice(0, 40)}`);
  }

  let store = {};
  const added = addVeilRule(store, "https://example.org/", {
    selector: "#annoying-banner",
    label: "Banner",
  });
  Assert.ok(added.added, "Safe veil rule added");
  store = added.store;
  const css = buildCurtainCssForHost(store, "https://example.org/articles");
  Assert.ok(css.includes("#annoying-banner { display: none !important; }"), "Curtain CSS generated");

  const removed = removeVeilRule(store, "example.org", "#annoying-banner");
  Assert.ok(removed.removed, "Veil rule removed");
  Assert.equal(buildCurtainCssForHost(removed.store, "example.org"), "", "Empty CSS after removal");

  // Unsolicited BreezeCurtain:Picked IPC without startElementPicker() must be rejected
  const actor = new BreezeCurtainParent();
  const rejected = actor.receiveMessage({
    name: "BreezeCurtain:Picked",
    data: { selector: "#ad", label: "Ad", note: "100x50" },
  });
  Assert.equal(rejected.ok, false);
  Assert.equal(rejected.reason, "picker-not-active");
});

add_task(function test_dusk_rules_and_shortcuts() {
  const cfg = { enabled: false, mode: "colours", sites: {} };
  Assert.ok(!isDuskWantedForUrl("https://example.org/", cfg, true), "Disabled by default");

  const override = setDuskSiteOverride(cfg.sites, "https://example.org/", true);
  Assert.ok(
    isDuskWantedForUrl("https://example.org/docs", { ...cfg, sites: override.sites }, true),
    "Explicit per-site Dusk override applies"
  );
  Assert.ok(
    !isDuskWantedForUrl("https://docs.google.com/document/d/1", { enabled: true, sites: {} }, true),
    "docs.google.com skipped by global auto-Dusk"
  );
  Assert.ok(buildDuskCss("colours").includes("invert("), "Colours Dusk CSS built");
  Assert.ok(buildDuskCss("filter").includes("invert(0.92)"), "Filter Dusk CSS built");

  Assert.equal(detectShortcutConflicts({}).length, 0, "Zero shortcut conflicts across all Phase 1-3 shortcuts");
});
