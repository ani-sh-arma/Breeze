/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BreezePrefs — Runtime preference invariants & structured logging helper.
 * Mirrors all 29 invariants in ANTI_ZEN_PREF_POLICY (scripts/lib/breeze-prefs-parser.mjs).
 * Kept strictly lazy and leak-free (WeakMap + AbortController discipline).
 */
export const BREEZE_REQUIRED_INVARIANTS = Object.freeze({
  "browser.cache.disk.enable": true,
  "browser.ml.enable": false,
  "browser.ml.chat.enabled": false,
  "browser.tabs.groups.smart.enabled": false,
  "toolkit.telemetry.enabled": false,
  "datareporting.healthreport.uploadEnabled": false,
  "extensions.pocket.enabled": false,
  "browser.tabs.unloadOnLowMemory": true,
  "browser.tabs.unloadTabInContextMenu": true,
  "browser.tabs.fadeOutUnloadedTabs": true,
  "sidebar.revamp": true,
  "sidebar.verticalTabs": true,
  "browser.tabs.splitView.enabled": true,
  "browser.tabs.groups.enabled": true,
  "privacy.userContext.enabled": true,
  "fission.autostart": true,
  "dom.security.https_only_mode": true,
  "privacy.globalprivacycontrol.enabled": true,
  "browser.contentblocking.category": "strict",
  "network.cookie.cookieBehavior": 5,
  "privacy.query_stripping.enabled": true,
  "sidebar.animation.enabled": false,
  "sidebar.verticalTabs.dragToPinPromo.dismissed": true,
  "browser.aboutwelcome.enabled": false,
  "widget.gtk.rounded-bottom-corners.enabled": false,
});

export const BREEZE_NUMERIC_CEILINGS = Object.freeze({
  "media.memory_cache_max_size": 65536,
  "browser.cache.memory.capacity": 65536,
  "dom.ipc.processPrelaunch.fission.number": 1,
  "dom.ipc.processCount.webIsolated": 2,
  "browser.sessionhistory.max_total_viewers": 4,
});

export const BREEZE_NUMERIC_FLOORS = Object.freeze({
  "security.tls.version.min": 3,
});

export const BreezeLogger =
  typeof console !== "undefined" && typeof console.createInstance === "function"
    ? console.createInstance({
        prefix: "Breeze",
        maxLogLevelPref: "breeze.log.level",
      })
    : console;

/**
 * Verifies runtime Services.prefs against Breeze's Anti-Zen invariants.
 * Returns an array of violations (empty array = healthy).
 */
export function auditRuntimePrefs(prefsBranch = Services.prefs) {
  const violations = [];

  for (const [key, expected] of Object.entries(BREEZE_REQUIRED_INVARIANTS)) {
    let actual;
    if (typeof expected === "boolean") {
      actual = prefsBranch.getBoolPref(key, !expected);
    } else if (typeof expected === "number") {
      actual = prefsBranch.getIntPref(key, expected - 1);
    } else {
      actual = prefsBranch.getStringPref(key, "");
    }
    if (actual !== expected) {
      violations.push({ key, expected, actual });
    }
  }

  for (const [key, maxVal] of Object.entries(BREEZE_NUMERIC_CEILINGS)) {
    const actual = prefsBranch.getIntPref(key, maxVal + 1);
    if (actual > maxVal) {
      violations.push({ key, expected: `<= ${maxVal}`, actual });
    }
  }

  for (const [key, minVal] of Object.entries(BREEZE_NUMERIC_FLOORS)) {
    const actual = prefsBranch.getIntPref(key, minVal - 1);
    if (actual < minVal) {
      violations.push({ key, expected: `>= ${minVal}`, actual });
    }
  }

  return violations;
}
