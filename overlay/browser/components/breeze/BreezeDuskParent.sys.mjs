/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BreezeDuskParent — Per-Site Darkening Coordinator (Ctrl+Shift+D).
 *
 * Ports Breeze's legacy Dusk feature (src/main/dusk.ts) onto a lightweight Gecko JSWindowActor:
 *  - Prefers native page dark mode first (child skips sites already natively dark or declaring dark-only color-scheme).
 *  - Zero overhead on normal browsing when disabled and no per-site override exists.
 *  - Strict hostname validation in parent before persistence.
 */

export const DUSK_MODES = Object.freeze(["colours", "filter"]);

const DUSK_MAX_SITES = 256;

export function normalizeDuskHost(rawUrlOrHost) {
  if (!rawUrlOrHost || typeof rawUrlOrHost !== "string") return "";
  const trimmed = rawUrlOrHost.trim().toLowerCase();
  if (!trimmed) return "";

  let host = trimmed;
  if (trimmed.includes("://")) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
      host = parsed.hostname.toLowerCase();
    } catch {
      return "";
    }
  } else if (/^[a-z][a-z0-9+.-]*:(?!\d+(?:\/|$))/i.test(trimmed)) {
    return "";
  } else {
    host = trimmed.split("/")[0].split(":")[0];
  }

  host = host.replace(/^www\./, "");
  if (!host || host.length > 253 || /[\s\0\r\n/\\<>'"`@;{}]/.test(host)) return "";
  return host;
}

export function parseDuskSites(raw) {
  let obj = {};
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    obj = raw;
  } else if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        obj = parsed;
      }
    } catch {
      obj = {};
    }
  }
  const clean = {};
  let count = 0;
  for (const [rawHost, val] of Object.entries(obj)) {
    if (count >= DUSK_MAX_SITES) break;
    const host = normalizeDuskHost(rawHost);
    if (!host || typeof val !== "boolean") continue;
    clean[host] = val;
    count++;
  }
  return clean;
}

export function readDuskConfig(prefsBranch = typeof Services !== "undefined" ? Services.prefs : null) {
  if (!prefsBranch) {
    return { enabled: false, mode: "colours", sites: {} };
  }
  const rawMode = prefsBranch.getStringPref("breeze.dusk.mode", "colours");
  return {
    enabled: prefsBranch.getBoolPref("breeze.dusk.enabled", false),
    mode: DUSK_MODES.includes(rawMode) ? rawMode : "colours",
    sites: parseDuskSites(prefsBranch.getStringPref("breeze.dusk.sites", "{}")),
  };
}

export function saveDuskSites(sites, prefsBranch = typeof Services !== "undefined" ? Services.prefs : null) {
  const clean = parseDuskSites(sites);
  if (prefsBranch) {
    prefsBranch.setStringPref("breeze.dusk.sites", JSON.stringify(clean));
  }
  return clean;
}

export function setDuskSiteOverride(sites, rawUrlOrHost, enabledOrNull) {
  const host = normalizeDuskHost(rawUrlOrHost);
  const next = parseDuskSites(sites);
  if (!host) return { host: "", sites: next };
  if (enabledOrNull === null || enabledOrNull === undefined) {
    delete next[host];
  } else {
    next[host] = Boolean(enabledOrNull);
  }
  return { host, sites: next };
}

export function isDuskWantedForUrl(rawUrl, config, chromeIsDark = true) {
  const host = normalizeDuskHost(rawUrl);
  if (!host) return false;
  const sites = config?.sites || {};
  // Explicit per-site override (Ctrl+Shift+D) works even when global auto-Dusk is off
  if (Object.prototype.hasOwnProperty.call(sites, host)) {
    return Boolean(sites[host]);
  }
  if (!config?.enabled || !chromeIsDark) return false;
  return host !== "docs.google.com";
}

export function buildDuskCss(mode = "colours") {
  if (mode === "filter") {
    return (
      "html { filter: invert(0.92) hue-rotate(180deg) !important; background: #ffffff !important; }\n" +
      "img, video, picture, canvas, iframe { filter: invert(1) hue-rotate(180deg) !important; }\n" +
      "picture img, picture video { filter: none !important; }"
    );
  }
  return (
    "html { filter: invert(0.88) hue-rotate(180deg) contrast(0.92) brightness(0.96) !important; background: #fafafa !important; }\n" +
    "img, video, picture, canvas, iframe { filter: invert(1) hue-rotate(180deg) !important; }\n" +
    "picture img, picture video { filter: none !important; }"
  );
}

// ============================================================================
// Gecko JSWindowActorParent
// ============================================================================

const ActorParentBase =
  typeof JSWindowActorParent !== "undefined" ? JSWindowActorParent : class {};

export class BreezeDuskParent extends ActorParentBase {
  receiveMessage(message) {
    if (message.name !== "BreezeDusk:Query") return null;
    const rawUrl =
      this.manager?.documentURI?.spec ||
      this.browsingContext?.currentWindowGlobal?.documentURI?.spec ||
      this.browsingContext?.currentURI?.spec ||
      "";
    const config = readDuskConfig();
    const look =
      typeof Services !== "undefined"
        ? Services.prefs.getStringPref("breeze.theme.look", "dark")
        : "dark";
    const chromeIsDark = look !== "light";
    const want = isDuskWantedForUrl(rawUrl, config, chromeIsDark);
    return {
      enable: want,
      css: want ? buildDuskCss(config.mode) : "",
    };
  }
}

// ============================================================================
// Registration & Chrome Window Helpers
// ============================================================================

let duskActorRegistered = false;

export function registerDuskActor(moduleBaseUri = "resource:///modules/breeze/") {
  if (duskActorRegistered || typeof ChromeUtils === "undefined" || !ChromeUtils.registerWindowActor) {
    return false;
  }
  const base = moduleBaseUri.endsWith("/") ? moduleBaseUri : `${moduleBaseUri}/`;
  try {
    ChromeUtils.registerWindowActor("BreezeDusk", {
      parent: {
        esModuleURI: `${base}BreezeDuskParent.sys.mjs`,
      },
      child: {
        esModuleURI: `${base}BreezeDuskChild.sys.mjs`,
        events: {
          DOMContentLoaded: {},
        },
      },
      matches: ["http://*/*", "https://*/*"],
      allFrames: false,
      safeForUntrustedWebProcess: true,
    });
    duskActorRegistered = true;
    return true;
  } catch {
    duskActorRegistered = true;
    return false;
  }
}

export function unregisterDuskActor() {
  if (!duskActorRegistered || typeof ChromeUtils === "undefined" || !ChromeUtils.unregisterWindowActor) {
    return;
  }
  try {
    ChromeUtils.unregisterWindowActor("BreezeDusk");
  } catch {
    // ignore
  }
  duskActorRegistered = false;
}

export async function toggleDuskForTab(win, tab = win?.gBrowser?.selectedTab) {
  const browser = tab?.linkedBrowser;
  const rawUrl = browser?.currentURI?.spec || "";
  const host = normalizeDuskHost(rawUrl);
  if (!host) return { host: "", enabled: false, applied: false };

  const config = readDuskConfig();
  const chromeIsDark = win?.document?.documentElement?.getAttribute("breeze-look") !== "light";
  const currentlyWanted = isDuskWantedForUrl(rawUrl, config, chromeIsDark);
  const nextEnabled = !currentlyWanted;

  const updated = setDuskSiteOverride(config.sites, host, nextEnabled);
  saveDuskSites(updated.sites);

  let applied = false;
  const wgp = browser?.browsingContext?.currentWindowGlobal;
  if (wgp && typeof wgp.getActor === "function") {
    try {
      const actor = wgp.getActor("BreezeDusk");
      const res = await actor.sendQuery("BreezeDusk:Apply", {
        enable: nextEnabled,
        css: nextEnabled ? buildDuskCss(config.mode) : "",
      });
      applied = Boolean(res?.applied);
    } catch {
      // ignore if actor unavailable on internal page
    }
  }

  return { host, enabled: nextEnabled, applied };
}
