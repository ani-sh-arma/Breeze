/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BreezeDuskParent — Per-Site Darkening Coordinator (Ctrl+Shift+D).
 *
 * Ports Breeze's legacy Dusk feature (src/main/dusk.ts) onto a lightweight Gecko JSWindowActor:
 *  - Prefers native page dark mode first (child inspects modern CSS colors, transparent wrappers & color-scheme).
 *  - Zero overhead on normal browsing when disabled and no per-site override exists.
 *  - Consistent resolved light/dark look check + live pref broadcast across all open tabs + LRU site cap.
 */

import { normalizeHttpHost } from "./BreezeHostUtils.sys.mjs";

export const DUSK_MODES = Object.freeze(["colours", "filter"]);

const DUSK_MAX_SITES = 256;

export function normalizeDuskHost(rawUrlOrHost) {
  return normalizeHttpHost(rawUrlOrHost, { stripWww: true });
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
  const entries = Object.entries(obj);
  const start = Math.max(0, entries.length - DUSK_MAX_SITES);
  for (let i = start; i < entries.length; i++) {
    const [rawHost, val] = entries[i];
    const host = normalizeDuskHost(rawHost);
    if (!host || typeof val !== "boolean") continue;
    clean[host] = val;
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
    // Refresh insertion order for LRU eviction at DUSK_MAX_SITES
    delete next[host];
    next[host] = Boolean(enabledOrNull);
    const keys = Object.keys(next);
    while (keys.length > DUSK_MAX_SITES) {
      const oldest = keys.shift();
      delete next[oldest];
    }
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
      "html { min-height: 100vh !important; filter: invert(0.92) hue-rotate(180deg) !important; background-color: #ffffff !important; }\n" +
      "body { min-height: 100vh !important; }\n" +
      "html:has(:fullscreen) { filter: none !important; }\n" +
      "img, video, picture, canvas, iframe { filter: invert(1) hue-rotate(180deg) !important; }\n" +
      "picture img, picture video, :fullscreen { filter: none !important; }"
    );
  }
  return (
    "html { min-height: 100vh !important; filter: invert(0.88) hue-rotate(180deg) contrast(0.92) brightness(0.96) !important; background-color: #fafafa !important; }\n" +
    "body { min-height: 100vh !important; }\n" +
    "html:has(:fullscreen) { filter: none !important; }\n" +
    "img, video, picture, canvas, iframe { filter: invert(1) hue-rotate(180deg) !important; }\n" +
    "picture img, picture video, :fullscreen { filter: none !important; }"
  );
}

function isWindowChromeDark(win) {
  const attr = win?.document?.documentElement?.getAttribute?.("breeze-look");
  if (attr === "light") return false;
  if (attr === "dark") return true;
  if (typeof Services !== "undefined") {
    const look = Services.prefs.getStringPref("breeze.theme.look", "dark");
    if (look === "light") return false;
    if (look === "dark") return true;
  }
  if (typeof win?.matchMedia === "function") {
    return win.matchMedia("(prefers-color-scheme: dark)").matches;
  }
  return true;
}

// ============================================================================
// Gecko JSWindowActorParent
// ============================================================================

const ActorParentBase =
  typeof JSWindowActorParent !== "undefined" ? JSWindowActorParent : class {};

function safeActorManager(actor) {
  try {
    return actor.manager || null;
  } catch {
    return null;
  }
}

function safeActorBrowsingContext(actor) {
  try {
    return actor.browsingContext || null;
  } catch {
    return null;
  }
}

export class BreezeDuskParent extends ActorParentBase {
  receiveMessage(message) {
    if (message.name !== "BreezeDusk:Query") return null;
    const manager = safeActorManager(this);
    const bc = safeActorBrowsingContext(this);
    const rawUrl =
      manager?.documentURI?.spec ||
      bc?.currentWindowGlobal?.documentURI?.spec ||
      bc?.currentURI?.spec ||
      "";
    const config = readDuskConfig();
    const topWin = bc?.topChromeWindow || null;
    const chromeIsDark = isWindowChromeDark(topWin);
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
let duskPrefObserver = null;
let duskShutdownObserver = null;

export function broadcastDuskToOpenTabs() {
  if (typeof Services === "undefined" || !Services.wm?.getEnumerator) return 0;
  const config = readDuskConfig();
  let updated = 0;

  const enumWins = Services.wm.getEnumerator("navigator:browser");
  while (enumWins.hasMoreElements()) {
    const win = enumWins.getNext();
    const chromeIsDark = isWindowChromeDark(win);
    for (const tab of win?.gBrowser?.tabs || []) {
      const browser = tab?.linkedBrowser;
      const rawUrl = browser?.currentURI?.spec || "";
      if (!normalizeDuskHost(rawUrl)) continue;
      const wgp = browser?.browsingContext?.currentWindowGlobal;
      if (!wgp || typeof wgp.getActor !== "function") continue;
      const want = isDuskWantedForUrl(rawUrl, config, chromeIsDark);
      try {
        const actor = wgp.getActor("BreezeDusk");
        actor
          .sendQuery("BreezeDusk:Apply", {
            enable: want,
            css: want ? buildDuskCss(config.mode) : "",
          })
          .catch(() => {});
        updated++;
      } catch {
        // ignore discarded/internal browsers
      }
    }
  }
  return updated;
}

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
          pageshow: {},
        },
      },
      matches: ["http://*/*", "https://*/*"],
      allFrames: false,
      safeForUntrustedWebProcess: true,
    });
    duskActorRegistered = true;

    if (typeof Services !== "undefined" && !duskPrefObserver) {
      duskPrefObserver = {
        observe() {
          broadcastDuskToOpenTabs();
        },
      };
      Services.prefs.addObserver("breeze.dusk.", duskPrefObserver);
      Services.prefs.addObserver("breeze.theme.look", duskPrefObserver);
      duskShutdownObserver = {
        observe(_s, topic) {
          if (topic === "quit-application") {
            unregisterDuskActor();
          }
        },
      };
      Services.obs?.addObserver(duskShutdownObserver, "quit-application");
    }
    return true;
  } catch {
    duskActorRegistered = true;
    return false;
  }
}

export function unregisterDuskActor() {
  if (typeof Services !== "undefined") {
    if (duskPrefObserver) {
      try {
        Services.prefs.removeObserver("breeze.dusk.", duskPrefObserver);
        Services.prefs.removeObserver("breeze.theme.look", duskPrefObserver);
      } catch {}
      duskPrefObserver = null;
    }
    if (duskShutdownObserver) {
      try {
        Services.obs?.removeObserver(duskShutdownObserver, "quit-application");
      } catch {}
      duskShutdownObserver = null;
    }
  }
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
  const chromeIsDark = isWindowChromeDark(win);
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
