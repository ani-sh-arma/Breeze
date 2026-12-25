/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BreezeTabArchive — Recoverable local archive for tabs expired by `tabLifeHours`.
 *
 * Privacy & Security Guarantees:
 *  - Strictly rejects Private Browsing windows/browsers (never persisted to prefs).
 *  - Strictly allows only http:/https: URLs without control characters, capped in length.
 *  - Restores tabs exclusively with a NullPrincipal (never System Principal).
 */

import { normalizeHttpHost } from "./BreezeHostUtils.sys.mjs";

export const TAB_ARCHIVE_PREF = "breeze.sleep.archivedTabs";
export const MAX_ARCHIVED_TABS = 50;
export const MAX_TITLE_LEN = 120;
export const MAX_URL_LEN = 2048;

const MAX_SPACE_ID_LEN = 64;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const CONTROL_CHAR_GLOBAL_RE = /[\u0000-\u001f\u007f]+/g;

const MODULE_BASE = new URL("./", import.meta.url).href;
const lazy = {};
if (
  typeof ChromeUtils !== "undefined" &&
  typeof ChromeUtils.defineESModuleGetters === "function"
) {
  ChromeUtils.defineESModuleGetters(lazy, {
    PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
    loadSpaces: `${MODULE_BASE}BreezeSpaces.sys.mjs`,
    setTabSpaceId: `${MODULE_BASE}BreezeSpaces.sys.mjs`,
    switchSpace: `${MODULE_BASE}BreezeSpaces.sys.mjs`,
  });
}

function defaultPrefsBranch() {
  return typeof Services !== "undefined" ? Services.prefs : null;
}

function findEntryIndex(list, indexOrUrl) {
  if (typeof indexOrUrl === "number" && Number.isInteger(indexOrUrl)) {
    return indexOrUrl >= 0 && indexOrUrl < list.length ? indexOrUrl : -1;
  }
  if (typeof indexOrUrl === "string") {
    return list.findIndex((item) => item.url === indexOrUrl);
  }
  return -1;
}

/**
 * Validates and normalizes an archived tab record.
 * Returns null for non-HTTP(S) schemes, control characters, oversized or malformed URLs.
 */
export function normalizeArchivedEntry(raw) {
  if (!raw || typeof raw !== "object") return null;
  if (typeof raw.url !== "string") return null;

  const trimmedUrl = raw.url.trim();
  if (
    !trimmedUrl ||
    trimmedUrl.length > MAX_URL_LEN ||
    CONTROL_CHAR_RE.test(trimmedUrl)
  ) {
    return null;
  }

  let parsed;
  try {
    parsed = new URL(trimmedUrl);
  } catch {
    return null;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }

  const url = parsed.href;
  if (!url || url.length > MAX_URL_LEN || CONTROL_CHAR_RE.test(url)) {
    return null;
  }

  const parsedHostname = parsed.hostname.toLowerCase();
  if (!parsedHostname) return null;

  const host =
    normalizeHttpHost(parsedHostname, { stripWww: true }) ||
    parsedHostname.replace(/^www\./, "");

  const rawTitle =
    typeof raw.title === "string"
      ? raw.title.replace(CONTROL_CHAR_GLOBAL_RE, " ").trim()
      : "";
  const title = (rawTitle || parsedHostname).slice(0, MAX_TITLE_LEN);

  const spaceId =
    typeof raw.spaceId === "string"
      ? raw.spaceId.replace(CONTROL_CHAR_GLOBAL_RE, "").trim().slice(0, MAX_SPACE_ID_LEN)
      : "";

  const rawTs = Number(raw.archivedAt);
  const archivedAt =
    Number.isFinite(rawTs) && rawTs > 0 ? Math.trunc(rawTs) : Date.now();

  return { url, title, host, spaceId, archivedAt };
}

/**
 * Parses a JSON string or array into a normalized, deduplicated, newest-first archive list
 * capped at MAX_ARCHIVED_TABS.
 */
export function parseArchivedTabs(raw) {
  let items;
  if (Array.isArray(raw)) {
    items = raw;
  } else if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    try {
      const parsed = JSON.parse(trimmed);
      if (!Array.isArray(parsed)) return [];
      items = parsed;
    } catch {
      return [];
    }
  } else {
    return [];
  }

  const byUrl = new Map();
  for (const item of items) {
    const entry = normalizeArchivedEntry(item);
    if (!entry) continue;
    const existing = byUrl.get(entry.url);
    if (!existing || entry.archivedAt > existing.archivedAt) {
      byUrl.set(entry.url, entry);
    }
  }

  return Array.from(byUrl.values())
    .sort((a, b) => b.archivedAt - a.archivedAt)
    .slice(0, MAX_ARCHIVED_TABS);
}

export function loadArchivedTabs(prefsBranch = defaultPrefsBranch()) {
  if (!prefsBranch) return [];
  try {
    const raw = prefsBranch.getStringPref(TAB_ARCHIVE_PREF, "[]");
    return parseArchivedTabs(raw);
  } catch {
    return [];
  }
}

export function saveArchivedTabs(list, prefsBranch = defaultPrefsBranch()) {
  const clean = parseArchivedTabs(list);
  if (!prefsBranch) return clean;
  try {
    prefsBranch.setStringPref(TAB_ARCHIVE_PREF, JSON.stringify(clean));
  } catch {
    // ignore locked prefs
  }
  return clean;
}

/**
 * Persists a single normalized tab record at the front of the archive.
 * Refuses Private Browsing records unconditionally.
 */
export function archiveTabRecord(
  entry,
  { prefsBranch = defaultPrefsBranch(), isPrivate = false } = {}
) {
  if (isPrivate) {
    return { archived: false, reason: "private" };
  }
  const clean = normalizeArchivedEntry(entry);
  if (!clean) {
    return { archived: false, reason: "invalid-url" };
  }
  const existing = loadArchivedTabs(prefsBranch);
  const updated = parseArchivedTabs([clean, ...existing]);
  saveArchivedTabs(updated, prefsBranch);
  return { archived: true, entry: clean, count: updated.length };
}

function isPrivateContext(win, tab) {
  const pbu = lazy.PrivateBrowsingUtils;
  if (!pbu) return false;
  try {
    if (pbu.permanentPrivateBrowsing) return true;
  } catch {
    return true;
  }
  if (win?.docShell) {
    try {
      if (pbu.isWindowPrivate(win)) return true;
    } catch {
      return true;
    }
  }
  const browser = tab?.linkedBrowser;
  if (browser && (browser.documentGlobal || browser.contentWindow)) {
    try {
      if (pbu.isBrowserPrivate(browser)) return true;
    } catch {
      return true;
    }
  }
  return false;
}

/**
 * Archives a tab that is about to be closed due to `tabLifeHours` expiry.
 */
export function archiveExpiredTab(
  win,
  tab,
  { prefsBranch = defaultPrefsBranch(), nowMs = Date.now() } = {}
) {
  if (isPrivateContext(win, tab)) {
    return archiveTabRecord(null, { prefsBranch, isPrivate: true });
  }

  const url = tab?.linkedBrowser?.currentURI?.spec || "";
  const title = tab?.label || "";
  const spaceId = tab?.getAttribute?.("breeze-space-id") || "";
  return archiveTabRecord(
    { url, title, spaceId, archivedAt: nowMs },
    { prefsBranch, isPrivate: false }
  );
}

/**
 * Restores an archived tab by index or exact URL using a NullPrincipal,
 * removing it from the archive only after tab creation succeeds.
 */
export function restoreArchivedTab(
  win,
  indexOrUrl,
  { prefsBranch = defaultPrefsBranch() } = {}
) {
  if (!win?.gBrowser) {
    return { restored: false, entry: null };
  }
  const list = loadArchivedTabs(prefsBranch);
  const idx = findEntryIndex(list, indexOrUrl);
  if (idx < 0) {
    return { restored: false, entry: null };
  }

  const triggeringPrincipal =
    typeof Services !== "undefined" &&
    typeof Services.scriptSecurityManager?.createNullPrincipal === "function"
      ? Services.scriptSecurityManager.createNullPrincipal({})
      : null;
  if (!triggeringPrincipal) {
    return { restored: false, entry: null };
  }

  const entry = list[idx];
  const openOpts = { triggeringPrincipal, inBackground: false };

  // Preserve Space container isolation (userContextId) when restoring an archived tab
  let resolvedSpaceId = "";
  if (entry.spaceId) {
    try {
      const spaces = lazy.loadSpaces?.() || [];
      const matched = spaces.find((s) => s.id === entry.spaceId);
      if (matched) {
        resolvedSpaceId = matched.id;
        if (!matched.sharesSignIns && typeof matched.userContextId === "number" && matched.userContextId > 0) {
          openOpts.userContextId = matched.userContextId;
        }
      }
    } catch {
      resolvedSpaceId = entry.spaceId;
    }
  }

  let tab = null;
  if (typeof win.gBrowser.addWebTab === "function") {
    tab = win.gBrowser.addWebTab(entry.url, openOpts);
  } else if (typeof win.gBrowser.addTab === "function") {
    tab = win.gBrowser.addTab(entry.url, openOpts);
  } else {
    return { restored: false, entry: null };
  }

  if (!tab) {
    return { restored: false, entry: null };
  }

  list.splice(idx, 1);
  saveArchivedTabs(list, prefsBranch);

  const finalSpaceId = resolvedSpaceId || entry.spaceId;
  if (finalSpaceId) {
    if (typeof lazy.setTabSpaceId === "function") {
      try {
        lazy.setTabSpaceId(win, tab, finalSpaceId);
      } catch {
        tab.setAttribute?.("breeze-space-id", finalSpaceId);
      }
    } else if (typeof tab.setAttribute === "function") {
      tab.setAttribute("breeze-space-id", finalSpaceId);
    }
  }
  win.gBrowser.selectedTab = tab;
  if (resolvedSpaceId && typeof lazy.switchSpace === "function") {
    try {
      lazy.switchSpace(win, resolvedSpaceId, { preserveSelectedTab: true });
    } catch {
      // ignore
    }
  }
  return { restored: true, entry, tab };
}

export function removeArchivedTab(
  indexOrUrl,
  prefsBranch = defaultPrefsBranch()
) {
  const list = loadArchivedTabs(prefsBranch);
  const idx = findEntryIndex(list, indexOrUrl);
  if (idx < 0) {
    return { removed: false, entry: null, count: list.length };
  }
  const [entry] = list.splice(idx, 1);
  const saved = saveArchivedTabs(list, prefsBranch);
  return { removed: true, entry, count: saved.length };
}

export function clearArchivedTabs(prefsBranch = defaultPrefsBranch()) {
  saveArchivedTabs([], prefsBranch);
  return { cleared: true };
}
