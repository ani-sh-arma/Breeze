/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BreezeL10n — Lightweight Fluent (.ftl) localization helper with canonical
 * English fallback strings so Breeze chrome modules stay localized in Firefox
 * and testable in minimal xpcshell/Node environments without bundle registration.
 *
 * Security Guarantees:
 *  - Pure `textContent` / `setAttribute` DOM updates (zero `innerHTML`).
 */

export const BREEZE_FTL_RESOURCE = "branding/breeze.ftl";

export const BREEZE_FALLBACK_STRINGS = Object.freeze({
  // Command Bar
  "breeze-cmd-title": "Quick Command Bar",
  "breeze-cmd-placeholder": "Jump to open tab, Space, or Breeze action…",
  "breeze-cmd-empty": "No matching tabs, Spaces, or Breeze actions.",
  "breeze-cmd-esc": "Esc",

  // Site Card
  "breeze-sitecard-title": "Site Controls",
  "breeze-sitecard-internal": "Internal Page",
  "breeze-sitecard-close": "Close",
  "breeze-sitecard-shield": "Privacy Shield",
  "breeze-sitecard-dusk": "Dusk Darkening",
  "breeze-sitecard-curtain": "Element Curtain",
  "breeze-sitecard-awake": "Keep Awake",
  "breeze-sitecard-permissions": "Permissions",
  "breeze-sitecard-settings": "Breeze Settings",
  "breeze-sitecard-hide": "Hide",
  "breeze-sitecard-unveil": "Unveil",
  "breeze-sitecard-manage": "Manage",

  // Curtain Unveil Panel
  "breeze-unveil-title": "Hidden Elements on This Site",
  "breeze-unveil-title-host": "Hidden on { $host }",
  "breeze-unveil-close": "Close",
  "breeze-unveil-empty": "No hidden elements on this site. Press Ctrl+Shift+H to zap clutter.",
  "breeze-unveil-empty-internal": "Open an http/https page to hide elements.",
  "breeze-unveil-restore": "Restore",
  "breeze-unveil-clear-all": "Restore All",

  // Space Editor
  "breeze-space-edit-title": "Edit Space",
  "breeze-space-save": "Save",
  "breeze-space-delete": "Delete",
  "breeze-space-new": "New Space",

  // Link Peek
  "breeze-peek-title": "Link Peek",
  "breeze-peek-open-tab": "Open in New Tab",
  "breeze-peek-open-split": "Open in Split View",
  "breeze-peek-close": "Close",

  // Tab Archive
  "breeze-archive-heading": "Recently Closed Tabs",
  "breeze-archive-empty": "No archived tabs yet.",
  "breeze-archive-restore": "Restore",
  "breeze-archive-clear": "Clear Archive",

  // Updater
  "breeze-update-available": "Breeze { $version } is available",
  "breeze-update-download": "Download",
  "breeze-update-dismiss": "Dismiss",
  "breeze-update-check": "Check for Updates",

  // Welcome Onboarding
  "breeze-welcome-title": "Welcome to Breeze",
  "breeze-welcome-subtitle": "A calm, fast, privacy-first browser.",
  "breeze-welcome-start": "Get Started",
  "breeze-welcome-skip": "Skip",
  "breeze-welcome-import": "Import Data",
});

let cachedL10n = null;
let l10nInitAttempted = false;

function getL10n() {
  if (l10nInitAttempted) {
    return cachedL10n;
  }
  l10nInitAttempted = true;
  if (typeof Localization === "function") {
    try {
      cachedL10n = new Localization([BREEZE_FTL_RESOURCE], true);
    } catch {
      cachedL10n = null;
    }
  }
  return cachedL10n;
}

function substituteParams(template, args) {
  if (!args || typeof args !== "object") {
    return template;
  }
  return template.replace(/\{\s*\$([A-Za-z0-9_-]+)\s*\}/g, (match, key) => {
    if (
      Object.prototype.hasOwnProperty.call(args, key) &&
      args[key] !== undefined &&
      args[key] !== null
    ) {
      return String(args[key]);
    }
    return match;
  });
}

/**
 * Formats a Breeze Fluent string by ID, preferring the active Fluent
 * `Localization` instance (or `l10nOverride`), then `BREEZE_FALLBACK_STRINGS`
 * with `{ $param }` substitution, then the raw `id`.
 */
export function formatBreezeString(id, args = {}, l10nOverride = null) {
  if (typeof id !== "string" || !id) {
    return "";
  }
  const safeArgs = args && typeof args === "object" ? args : {};
  const l10n = l10nOverride || getL10n();
  if (l10n && typeof l10n.formatValueSync === "function") {
    try {
      const value = l10n.formatValueSync(id, safeArgs);
      if (typeof value === "string" && value.length > 0) {
        return value;
      }
    } catch {
      // fall through to canonical English fallback
    }
  }
  if (Object.prototype.hasOwnProperty.call(BREEZE_FALLBACK_STRINGS, id)) {
    return substituteParams(BREEZE_FALLBACK_STRINGS[id], safeArgs);
  }
  return id;
}

/**
 * Sets `data-l10n-id` and safe `textContent` on an element for a Breeze Fluent ID.
 */
export function setBreezeL10nText(el, id, args = {}) {
  if (!el || typeof id !== "string" || !id) {
    return "";
  }
  el.setAttribute?.("data-l10n-id", id);
  const text = formatBreezeString(id, args);
  el.textContent = text;
  return text;
}
