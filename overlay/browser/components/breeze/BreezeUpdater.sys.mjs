/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BreezeUpdater — Privacy-first release update checker & solid-surface banner.
 *
 * Anti-Zen, Privacy & Security Guarantees:
 *  - ZERO telemetry, zero identifiers, zero persistent polling (`setInterval` never used).
 *  - Checks GitHub Releases API at most once every 24h (configurable/disableable via pref).
 *  - Skips automatically in automation/headless runs unless forced or explicitly ignored.
 *  - Strict release URL validation: allows ONLY `https://github.com/ani-sh-arma/Breeze/`.
 *  - ZERO `innerHTML` / `outerHTML` (safe XHTML DOM APIs + `textContent` only).
 *  - ZERO animations on update banner; solid crisp surface.
 *  - WeakMap per-window state + AbortController `unload` cleanup (0 ghost windows).
 */

const XHTML_NS = "http://www.w3.org/1999/xhtml";

export const RELEASES_API_URL =
  "https://api.github.com/repos/ani-sh-arma/Breeze/releases/latest";
export const RELEASES_PAGE_URL =
  "https://github.com/ani-sh-arma/Breeze/releases/latest";
export const ALLOWED_RELEASE_URL_PREFIX =
  "https://github.com/ani-sh-arma/Breeze/";

export const UPDATE_CHECK_ENABLED_PREF = "breeze.updates.checkEnabled";
export const UPDATE_LAST_CHECK_PREF = "breeze.updates.lastCheckSec";
export const UPDATE_DISMISSED_TAG_PREF = "breeze.updates.dismissedVersion";
export const UPDATE_CHECK_INTERVAL_SEC = 86400;

const SEMVER_RE =
  /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const NUMERIC_ID_RE = /^\d+$/;

const bannerStates = new WeakMap();

function createHtmlEl(doc, tag) {
  return typeof doc.createElementNS === "function"
    ? doc.createElementNS(XHTML_NS, tag)
    : doc.createElement(tag);
}

function resolvePrefsBranch(explicitBranch) {
  if (explicitBranch !== undefined) {
    return explicitBranch;
  }
  return typeof Services !== "undefined" ? Services.prefs : null;
}

function normalizeTag(raw) {
  if (typeof raw !== "string") {
    return "";
  }
  return raw.trim().replace(/^v/i, "");
}

function isAutomationOrHeadless() {
  try {
    if (typeof Cu !== "undefined" && Boolean(Cu?.isInAutomation)) {
      return true;
    }
  } catch {
    // ignore
  }
  try {
    if (
      typeof Services !== "undefined" &&
      Services.env?.exists?.("MOZ_HEADLESS")
    ) {
      return true;
    }
  } catch {
    // ignore
  }
  return false;
}

function readIntPref(prefs, name, fallback = 0) {
  if (!prefs || typeof prefs.getIntPref !== "function") {
    return fallback;
  }
  try {
    return prefs.getIntPref(name, fallback);
  } catch {
    return fallback;
  }
}

function writeIntPref(prefs, name, value) {
  if (!prefs || typeof prefs.setIntPref !== "function") {
    return;
  }
  try {
    const safeVal = Math.max(0, Math.min(2147483647, Math.floor(Number(value))));
    prefs.setIntPref(name, safeVal);
  } catch {
    // ignore
  }
}

function readBoolPref(prefs, name, fallback = true) {
  if (!prefs || typeof prefs.getBoolPref !== "function") {
    return fallback;
  }
  try {
    return Boolean(prefs.getBoolPref(name, fallback));
  } catch {
    return fallback;
  }
}

function readStringPref(prefs, name, fallback = "") {
  if (!prefs || typeof prefs.getStringPref !== "function") {
    return fallback;
  }
  try {
    return prefs.getStringPref(name, fallback);
  } catch {
    return fallback;
  }
}

function writeStringPref(prefs, name, value) {
  if (!prefs || typeof prefs.setStringPref !== "function") {
    return;
  }
  try {
    prefs.setStringPref(name, String(value));
  } catch {
    // ignore
  }
}

/**
 * Parses a semantic version string (with optional leading `v` and optional prerelease).
 * Returns `{ major, minor, patch, prerelease }` or `null`.
 */
export function parseSemver(raw) {
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  const match = SEMVER_RE.exec(trimmed);
  if (!match) {
    return null;
  }
  const major = Number.parseInt(match[1], 10);
  const minor = Number.parseInt(match[2], 10);
  const patch = Number.parseInt(match[3], 10);
  if (
    !Number.isSafeInteger(major) ||
    !Number.isSafeInteger(minor) ||
    !Number.isSafeInteger(patch)
  ) {
    return null;
  }
  return {
    major,
    minor,
    patch,
    prerelease: match[4] || null,
  };
}

function coerceSemver(value) {
  if (
    value &&
    typeof value === "object" &&
    Number.isInteger(value.major) &&
    Number.isInteger(value.minor) &&
    Number.isInteger(value.patch)
  ) {
    return value;
  }
  return parseSemver(value);
}

function comparePrerelease(aPre, bPre) {
  if (!aPre && !bPre) {
    return 0;
  }
  // Release > prerelease on equal major.minor.patch
  if (!aPre) {
    return 1;
  }
  if (!bPre) {
    return -1;
  }
  const aParts = String(aPre).split(".");
  const bParts = String(bPre).split(".");
  const len = Math.max(aParts.length, bParts.length);
  for (let i = 0; i < len; i++) {
    if (i >= aParts.length) {
      return -1;
    }
    if (i >= bParts.length) {
      return 1;
    }
    const ap = aParts[i];
    const bp = bParts[i];
    if (ap === bp) {
      continue;
    }
    const aNum = NUMERIC_ID_RE.test(ap);
    const bNum = NUMERIC_ID_RE.test(bp);
    if (aNum && bNum) {
      const an = Number.parseInt(ap, 10);
      const bn = Number.parseInt(bp, 10);
      return an < bn ? -1 : 1;
    }
    if (aNum) {
      return -1;
    }
    if (bNum) {
      return 1;
    }
    return ap < bp ? -1 : 1;
  }
  return 0;
}

/**
 * Compares two semver strings or parsed semver objects.
 * Returns `-1`, `0`, or `1` (release > prerelease on equal major.minor.patch).
 */
export function compareSemver(a, b) {
  const pa = coerceSemver(a);
  const pb = coerceSemver(b);
  if (!pa || !pb) {
    return 0;
  }
  if (pa.major !== pb.major) {
    return pa.major < pb.major ? -1 : 1;
  }
  if (pa.minor !== pb.minor) {
    return pa.minor < pb.minor ? -1 : 1;
  }
  if (pa.patch !== pb.patch) {
    return pa.patch < pb.patch ? -1 : 1;
  }
  return comparePrerelease(pa.prerelease, pb.prerelease);
}

/**
 * Returns `true` iff both versions parse cleanly and `latest > current`.
 */
export function isNewerVersion(latest, current) {
  const pLatest = parseSemver(latest);
  const pCurrent = parseSemver(current);
  if (!pLatest || !pCurrent) {
    return false;
  }
  return compareSemver(pLatest, pCurrent) > 0;
}

/**
 * Allows ONLY `https://github.com/ani-sh-arma/Breeze/...` URLs.
 * Falls back to `RELEASES_PAGE_URL` for anything invalid or external.
 */
export function sanitizeReleaseUrl(rawUrl) {
  if (typeof rawUrl !== "string") {
    return RELEASES_PAGE_URL;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return RELEASES_PAGE_URL;
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return RELEASES_PAGE_URL;
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    !parsed.href.startsWith(ALLOWED_RELEASE_URL_PREFIX)
  ) {
    return RELEASES_PAGE_URL;
  }
  return parsed.href;
}

/**
 * Extracts and validates a GitHub Releases API JSON payload against `currentVersion`.
 */
export function parseReleasePayload(payload, currentVersion) {
  const safeCurrent =
    typeof currentVersion === "string" ? currentVersion.trim() : "";
  if (!payload || typeof payload !== "object") {
    return {
      ok: true,
      updateAvailable: false,
      currentVersion: safeCurrent,
      latestVersion: "",
      releaseUrl: RELEASES_PAGE_URL,
      releaseName: "",
    };
  }
  const rawTag =
    typeof payload.tag_name === "string" ? payload.tag_name.trim() : "";
  const latestVersion = normalizeTag(rawTag);
  const releaseName =
    typeof payload.name === "string" ? payload.name.trim() : "";
  const releaseUrl = sanitizeReleaseUrl(payload.html_url);
  const updateAvailable = isNewerVersion(rawTag, safeCurrent);

  return {
    ok: true,
    updateAvailable,
    currentVersion: safeCurrent,
    latestVersion,
    releaseUrl,
    releaseName,
  };
}

/**
 * Determines whether an update check should run given prefs, automation state, and cooldown.
 */
export function shouldCheckForUpdates({
  prefsBranch,
  nowSec = Math.floor(Date.now() / 1000),
  force = false,
  ignoreAutomation = false,
} = {}) {
  const prefs = resolvePrefsBranch(prefsBranch);
  if (!force && !readBoolPref(prefs, UPDATE_CHECK_ENABLED_PREF, true)) {
    return false;
  }
  if (!ignoreAutomation && !force && isAutomationOrHeadless()) {
    return false;
  }
  if (!force) {
    const lastCheckSec = readIntPref(prefs, UPDATE_LAST_CHECK_PREF, 0);
    if (lastCheckSec > 0 && nowSec - lastCheckSec < UPDATE_CHECK_INTERVAL_SEC) {
      return false;
    }
  }
  return true;
}

export const BREEZE_APP_VERSION = "0.1.0";
export const BREEZE_APP_VERSION_PREF = "breeze.app.version";

export function getBreezeCurrentVersion(prefsBranch) {
  const prefs = resolvePrefsBranch(prefsBranch);
  const prefVer = readStringPref(prefs, BREEZE_APP_VERSION_PREF, "").trim();
  return prefVer || BREEZE_APP_VERSION;
}
export async function checkForUpdates({
  fetchImpl = globalThis.fetch,
  currentVersion,
  prefsBranch,
  nowSec = Math.floor(Date.now() / 1000),
  force = false,
  ignoreAutomation = false,
} = {}) {
  if (
    !shouldCheckForUpdates({ prefsBranch, nowSec, force, ignoreAutomation })
  ) {
    return { ok: true, skipped: true, updateAvailable: false };
  }

  const prefs = resolvePrefsBranch(prefsBranch);
  const effectiveCurrent =
    currentVersion !== undefined
      ? currentVersion
      : getBreezeCurrentVersion(prefs);

  if (typeof fetchImpl !== "function") {
    return {
      ok: false,
      updateAvailable: false,
      error: "fetch implementation unavailable",
    };
  }

  try {
    const response = await fetchImpl(RELEASES_API_URL, {
      method: "GET",
      headers: { Accept: "application/vnd.github+json" },
      cache: "no-store",
    });

    if (!response || !response.ok) {
      const status = response ? response.status : "no-response";
      writeIntPref(prefs, UPDATE_LAST_CHECK_PREF, nowSec);
      return {
        ok: false,
        updateAvailable: false,
        error: `HTTP ${status}`,
      };
    }

    const payload = await response.json();
    writeIntPref(prefs, UPDATE_LAST_CHECK_PREF, nowSec);

    const parsed = parseReleasePayload(payload, effectiveCurrent);
    if (parsed.updateAvailable && !force) {
      const dismissed = readStringPref(prefs, UPDATE_DISMISSED_TAG_PREF, "");
      if (
        dismissed &&
        normalizeTag(dismissed) === normalizeTag(parsed.latestVersion)
      ) {
        return { ...parsed, dismissed: true };
      }
    }
    return parsed;
  } catch (err) {
    writeIntPref(prefs, UPDATE_LAST_CHECK_PREF, nowSec);
    return {
      ok: false,
      updateAvailable: false,
      error: String(err?.message || err),
    };
  }
}

/**
 * Removes any active update banner and detaches all window listeners cleanly.
 */
export function dismissUpdateBanner(win) {
  if (!win) {
    return;
  }
  const state = bannerStates.get(win);
  if (state) {
    state.ac.abort();
    bannerStates.delete(win);
  }
  try {
    win?.document?.getElementById("breeze-update-banner")?.remove();
  } catch {
    // ignore
  }
}

function openReleaseTab(win, releaseUrl) {
  if (typeof win.openTrustedLinkIn === "function") {
    win.openTrustedLinkIn(releaseUrl, "tab");
    return;
  }
  if (typeof win.gBrowser?.addWebTab === "function") {
    const opts = {};
    if (typeof Services !== "undefined" && Services.scriptSecurityManager) {
      opts.triggeringPrincipal =
        Services.scriptSecurityManager.createNullPrincipal({});
    }
    const tab = win.gBrowser.addWebTab(releaseUrl, opts);
    if (tab) {
      win.gBrowser.selectedTab = tab;
    }
  }
}

/**
 * Displays a solid-surface, non-animated update notification banner in chrome.
 */
export function showUpdateBanner(win, info, { prefsBranch } = {}) {
  const doc = win?.document;
  if (!doc?.documentElement || win?.closed) {
    return false;
  }
  if (!info || !info.updateAvailable || !info.latestVersion) {
    return false;
  }

  dismissUpdateBanner(win);

  const prefs = resolvePrefsBranch(prefsBranch);
  const safeUrl = sanitizeReleaseUrl(info.releaseUrl);
  const safeVersion = normalizeTag(String(info.latestVersion));
  if (!safeVersion) {
    return false;
  }

  const ac = new AbortController();

  const banner = createHtmlEl(doc, "div");
  banner.id = "breeze-update-banner";
  banner.className = "breeze-update-banner";
  banner.setAttribute("role", "status");
  banner.setAttribute("aria-live", "polite");

  const label = createHtmlEl(doc, "span");
  label.className = "breeze-update-banner-text";
  label.textContent = `Breeze ${safeVersion} is available`;

  const downloadBtn = createHtmlEl(doc, "button");
  downloadBtn.id = "breeze-update-download-btn";
  downloadBtn.type = "button";
  downloadBtn.className = "breeze-update-btn breeze-update-download-btn";
  downloadBtn.textContent = "Download";
  downloadBtn.addEventListener(
    "click",
    () => {
      openReleaseTab(win, safeUrl);
      dismissUpdateBanner(win);
    },
    { signal: ac.signal }
  );

  const dismissBtn = createHtmlEl(doc, "button");
  dismissBtn.id = "breeze-update-dismiss-btn";
  dismissBtn.type = "button";
  dismissBtn.className = "breeze-update-btn breeze-update-dismiss-btn";
  dismissBtn.textContent = "Dismiss";
  dismissBtn.addEventListener(
    "click",
    () => {
      writeStringPref(prefs, UPDATE_DISMISSED_TAG_PREF, safeVersion);
      dismissUpdateBanner(win);
    },
    { signal: ac.signal }
  );

  banner.appendChild(label);
  banner.appendChild(downloadBtn);
  banner.appendChild(dismissBtn);
  doc.documentElement.appendChild(banner);

  win.addEventListener("unload", () => dismissUpdateBanner(win), {
    once: true,
    signal: ac.signal,
  });

  bannerStates.set(win, { ac });
  return true;
}
