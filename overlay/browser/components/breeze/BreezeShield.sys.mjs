/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BreezeShield — Native Gecko Privacy Shield & Per-Site Allowlist Controller.
 *
 * Wraps Firefox's C++/Rust networking privacy primitives (zero JS request-interception overhead):
 *  - Enhanced Tracking Protection Strict (`browser.contentblocking.category = "strict"`)
 *  - Tracking & Social Tracking Protection (`privacy.trackingprotection.*`)
 *  - Query Parameter Stripping (`privacy.query_stripping.enabled`)
 *  - W3C Global Privacy Control (`privacy.globalprivacycontrol.enabled`)
 *  - HTTPS-Only Mode (`dom.security.https_only_mode`)
 *  - Per-site pause/resume via `ContentBlockingAllowList` + `breeze.shield.pausedHosts`
 *    (with Private Browsing ephemerality — never writes PB hostnames to disk!).
 *
 * Security & Anti-Zen Guarantees:
 *  - ZERO `innerHTML` / `outerHTML` (SVG shield icon built via safe XHTML DOM APIs).
 *  - WeakMap window state + AbortController teardown (0 ghost windows).
 */

import { normalizeHttpHost } from "./BreezeHostUtils.sys.mjs";

const XHTML_NS = "http://www.w3.org/1999/xhtml";
const SVG_NS = "http://www.w3.org/2000/svg";
const MODULE_BASE = new URL("./", import.meta.url).href;

const lazy = {};
if (typeof ChromeUtils !== "undefined" && typeof ChromeUtils.defineESModuleGetters === "function") {
  ChromeUtils.defineESModuleGetters(lazy, {
    ContentBlockingAllowList: "moz-src:///toolkit/components/antitracking/ContentBlockingAllowList.sys.mjs",
    PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
    toggleSiteCard: `${MODULE_BASE}BreezeSiteCard.sys.mjs`,
  });
}

function getAllowListService(win = null) {
  if (win?.ContentBlockingAllowList) return win.ContentBlockingAllowList;
  if (globalThis.ContentBlockingAllowList) return globalThis.ContentBlockingAllowList;
  try {
    return lazy.ContentBlockingAllowList || null;
  } catch {
    return null;
  }
}

function isBrowserPrivate(win, browser) {
  try {
    if (browser && lazy.PrivateBrowsingUtils?.isBrowserPrivate?.(browser)) return true;
    if (win && lazy.PrivateBrowsingUtils?.isWindowPrivate?.(win)) return true;
  } catch {
    // ignore
  }
  return false;
}

export function normalizeShieldHost(rawUrlOrHost) {
  return normalizeHttpHost(rawUrlOrHost, { stripWww: true });
}

export function parsePausedHosts(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return Array.from(new Set(raw.map(normalizeShieldHost).filter(Boolean))).sort();
  }
  const str = String(raw).trim();
  if (!str) return [];
  if (str.startsWith("[")) {
    try {
      const parsed = JSON.parse(str);
      if (Array.isArray(parsed)) return parsePausedHosts(parsed);
    } catch {
      // fall through
    }
  }
  return parsePausedHosts(str.split(/[\s,;]+/));
}

export function serializePausedHosts(hosts) {
  return parsePausedHosts(hosts).join(",");
}

export function readShieldConfig(prefsBranch = typeof Services !== "undefined" ? Services.prefs : null) {
  if (!prefsBranch) {
    return {
      enabled: true,
      stripClickIds: true,
      sendGpc: true,
      httpsOnly: true,
      pausedHosts: [],
    };
  }
  return {
    enabled: prefsBranch.getBoolPref("breeze.shield.enabled", true),
    stripClickIds: prefsBranch.getBoolPref("privacy.query_stripping.enabled", true),
    sendGpc: prefsBranch.getBoolPref("privacy.globalprivacycontrol.enabled", true),
    httpsOnly: prefsBranch.getBoolPref("dom.security.https_only_mode", true),
    pausedHosts: parsePausedHosts(prefsBranch.getStringPref("breeze.shield.pausedHosts", "")),
  };
}

export function applyShieldGlobalConfig(
  patch = {},
  prefsBranch = typeof Services !== "undefined" ? Services.prefs : null
) {
  if (!prefsBranch) return readShieldConfig(null);
  if (typeof patch.enabled === "boolean") {
    const prevStrip = prefsBranch.getBoolPref("privacy.query_stripping.enabled", true);
    prefsBranch.setStringPref(
      "browser.contentblocking.category",
      patch.enabled ? "strict" : "standard"
    );
    prefsBranch.setBoolPref("breeze.shield.enabled", patch.enabled);
    prefsBranch.setBoolPref("privacy.trackingprotection.enabled", patch.enabled);
    prefsBranch.setBoolPref("privacy.trackingprotection.socialtracking.enabled", patch.enabled);
    if (typeof patch.stripClickIds !== "boolean") {
      // Preserve explicit query stripping choice if category toggle reset it
      prefsBranch.setBoolPref("privacy.query_stripping.enabled", prevStrip);
      prefsBranch.setBoolPref("privacy.query_stripping.enabled.pbmode", prevStrip);
    }
  }
  if (typeof patch.stripClickIds === "boolean") {
    prefsBranch.setBoolPref("privacy.query_stripping.enabled", patch.stripClickIds);
    prefsBranch.setBoolPref("privacy.query_stripping.enabled.pbmode", patch.stripClickIds);
  }
  if (typeof patch.sendGpc === "boolean") {
    prefsBranch.setBoolPref("privacy.globalprivacycontrol.enabled", patch.sendGpc);
  }
  if (typeof patch.httpsOnly === "boolean") {
    prefsBranch.setBoolPref("dom.security.https_only_mode", patch.httpsOnly);
  }
  return readShieldConfig(prefsBranch);
}

export function isHostShieldPaused(
  urlOrHost,
  prefsBranch = typeof Services !== "undefined" ? Services.prefs : null
) {
  const host = normalizeShieldHost(urlOrHost);
  if (!host) return false;
  const paused = readShieldConfig(prefsBranch).pausedHosts;
  return paused.includes(host);
}

function removeTrackingPermissionsForHost(host) {
  if (typeof Services === "undefined" || !Services.perms) return false;
  let removedAny = false;
  try {
    const candidates = new Set([host, `www.${host}`]);
    for (const perm of Services.perms.getAllWithTypePrefix("trackingprotection")) {
      const pHost = normalizeHttpHost(perm?.principal?.host || "", { stripWww: false });
      const pBare = normalizeHttpHost(pHost, { stripWww: true });
      if (candidates.has(pHost) || pBare === host) {
        Services.perms.removePermission(perm);
        removedAny = true;
      }
    }
  } catch {
    // Fallback to principal removal
  }
  if (!removedAny && Services.io && Services.scriptSecurityManager) {
    try {
      for (const h of [host, `www.${host}`]) {
        const uri = Services.io.newURI(`https://${h}/`);
        const principal = Services.scriptSecurityManager.createContentPrincipal(uri, {});
        Services.perms.removeFromPrincipal(principal, "trackingprotection");
      }
      removedAny = true;
    } catch {
      // ignore
    }
  }
  return removedAny;
}

export function setHostShieldPaused(
  urlOrHost,
  paused,
  {
    win = null,
    browser = null,
    prefsBranch = typeof Services !== "undefined" ? Services.prefs : null,
  } = {}
) {
  const host = normalizeShieldHost(urlOrHost);
  if (!host) return { host: "", paused: false, nativeAllowListUpdated: false };

  const pb = isBrowserPrivate(win, browser);
  // NEVER write Private Browsing hostnames to prefs on disk!
  if (!pb && prefsBranch) {
    const current = new Set(readShieldConfig(prefsBranch).pausedHosts);
    if (paused) current.add(host);
    else current.delete(host);
    prefsBranch.setStringPref("breeze.shield.pausedHosts", serializePausedHosts(Array.from(current)));
  }

  let nativeAllowListUpdated = false;
  const cbal = getAllowListService(win);
  if (cbal && browser) {
    try {
      if (typeof cbal.canHandle === "function" ? cbal.canHandle(browser) : true) {
        if (paused) cbal.add(browser);
        else {
          cbal.remove(browser);
          removeTrackingPermissionsForHost(host);
        }
        nativeAllowListUpdated = true;
      }
    } catch {
      // ignore internal/about URIs
    }
  } else if (typeof Services !== "undefined" && Services.perms && Services.io && Services.scriptSecurityManager) {
    try {
      if (paused) {
        const uri = Services.io.newURI(`https://${host}/`);
        const principal = Services.scriptSecurityManager.createContentPrincipal(uri, {});
        Services.perms.addFromPrincipal(principal, "trackingprotection", Services.perms.ALLOW_ACTION);
        nativeAllowListUpdated = true;
      } else {
        nativeAllowListUpdated = removeTrackingPermissionsForHost(host);
      }
    } catch {
      // ignore
    }
  }

  return { host, paused: Boolean(paused), nativeAllowListUpdated };
}

export function getShieldStatusForUrl(
  url,
  prefsBranch = typeof Services !== "undefined" ? Services.prefs : null,
  browser = null,
  win = null
) {
  const config = readShieldConfig(prefsBranch);
  const host = normalizeShieldHost(url);
  if (!host) {
    return { applicable: false, host: "", active: config.enabled, paused: false, config };
  }

  let nativePaused = false;
  const cbal = browser ? getAllowListService(win) : null;
  if (cbal && browser) {
    try {
      if (typeof cbal.canHandle === "function" ? cbal.canHandle(browser) : true) {
        nativePaused = Boolean(cbal.includes(browser));
      }
    } catch {
      nativePaused = false;
    }
  }

  const prefPaused = !isBrowserPrivate(win, browser) && config.pausedHosts.includes(host);
  const paused = nativePaused || prefPaused;
  return {
    applicable: true,
    host,
    active: config.enabled && !paused,
    paused,
    config,
  };
}

export function toggleShieldForTab(win, tab = win?.gBrowser?.selectedTab) {
  if (!win || !tab) return { host: "", paused: false, active: true };
  const browser = tab.linkedBrowser;
  const url = browser?.currentURI?.spec || "";
  const host = normalizeShieldHost(url);
  if (!host) return { host: "", paused: false, active: true };

  const currentStatus = getShieldStatusForUrl(url, undefined, browser, win);
  if (!currentStatus.config.enabled) {
    // Re-enabling or toggling site exception when global Shield is off should still be clear
    updateShieldIndicator(win);
    return {
      host,
      paused: currentStatus.paused,
      nativeAllowListUpdated: false,
      active: false,
    };
  }

  const nextPaused = !currentStatus.paused;
  const res = setHostShieldPaused(host, nextPaused, { win, browser });
  updateShieldIndicator(win);
  return {
    ...res,
    active: readShieldConfig().enabled && !res.paused,
  };
}

// ============================================================================
// Sleek Minimalist Toolbar Shield Pill (Safe DOM + WeakMap + AbortController)
// ============================================================================

const shieldControllers = new WeakMap();

function buildShieldSvg(doc) {
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "13");
  svg.setAttribute("height", "13");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("breeze-shield-svg");

  const path = doc.createElementNS(SVG_NS, "path");
  path.setAttribute("d", "M8 2.2L13 4.2v3.7c0 3.1-2.1 5.1-5 6.1-2.9-1-5-3-5-6.1V4.2L8 2.2z");
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "1.45");
  path.setAttribute("stroke-linejoin", "round");
  svg.appendChild(path);

  return svg;
}

export function updateShieldIndicator(win) {
  const btn = win?.document?.getElementById("breeze-shield-indicator");
  if (!btn) return;
  const browser = win.gBrowser?.selectedBrowser || null;
  const url = browser?.currentURI?.spec || "";
  const status = getShieldStatusForUrl(url, undefined, browser, win);

  let stateAttr;
  let titleText;
  let ariaText;
  if (!status.applicable) {
    stateAttr = "internal";
    titleText = status.config.enabled
      ? "Breeze Site Controls — Shield Active"
      : "Breeze Site Controls — Shield Off";
    ariaText = status.config.enabled ? "Breeze Shield (Active)" : "Breeze Shield (Off)";
  } else if (!status.config.enabled) {
    stateAttr = "disabled";
    titleText = "Breeze Site Controls — Shield is Off (Enable in Breeze Settings)";
    ariaText = "Breeze Shield Off";
  } else if (status.paused) {
    stateAttr = "paused";
    titleText = `Breeze Site Controls — Shield Paused on ${status.host}`;
    ariaText = "Breeze Shield Paused";
  } else {
    stateAttr = "active";
    titleText = `Breeze Site Controls — Shield Active on ${status.host}`;
    ariaText = "Breeze Shield Active";
  }

  btn.setAttribute("data-shield-state", stateAttr);
  btn.setAttribute("data-shield-host", status.host);
  btn.setAttribute("title", titleText);
  btn.setAttribute("aria-label", ariaText);
}

export function attachShieldController(win) {
  if (!win || shieldControllers.has(win)) return;
  const doc = win.document;
  const container =
    doc.getElementById("page-action-buttons") ||
    doc.getElementById("urlbar-input-container");
  if (!container) return;

  const ac = new AbortController();

  let btn = doc.getElementById("breeze-shield-indicator");
  if (!btn) {
    btn =
      typeof doc.createElementNS === "function"
        ? doc.createElementNS(XHTML_NS, "button")
        : doc.createElement("button");
    btn.id = "breeze-shield-indicator";
    btn.type = "button";
    btn.className = "breeze-shield-btn";
    btn.appendChild(buildShieldSvg(doc));
    container.prepend(btn);
  }
  btn.setAttribute("aria-haspopup", "dialog");
  btn.setAttribute("aria-expanded", "false");

  btn.addEventListener(
    "click",
    (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      try {
        if (typeof lazy.toggleSiteCard === "function") {
          lazy.toggleSiteCard(win);
          return;
        }
      } catch {
        // Fall back to direct Shield toggle when SiteCard module is unavailable
      }
      toggleShieldForTab(win);
    },
    { signal: ac.signal }
  );

  const tabContainer = win.gBrowser?.tabContainer;
  if (tabContainer) {
    tabContainer.addEventListener("TabSelect", () => updateShieldIndicator(win), {
      signal: ac.signal,
    });
  }

  const progressListener = {
    onLocationChange(aWebProgress) {
      if (aWebProgress && !aWebProgress.isTopLevel) return;
      updateShieldIndicator(win);
    },
  };
  if (win.gBrowser && typeof win.gBrowser.addProgressListener === "function") {
    try {
      win.gBrowser.addProgressListener(progressListener);
    } catch {
      // ignore if unsupported in mock env
    }
  }

  const prefObserver = {
    observe() {
      updateShieldIndicator(win);
    },
  };
  if (typeof Services !== "undefined") {
    Services.prefs.addObserver("breeze.shield.", prefObserver);
  }

  updateShieldIndicator(win);

  const cleanup = () => {
    if (!shieldControllers.has(win)) return;
    ac.abort();
    if (win.gBrowser && typeof win.gBrowser.removeProgressListener === "function") {
      try {
        win.gBrowser.removeProgressListener(progressListener);
      } catch {
        // ignore
      }
    }
    if (typeof Services !== "undefined") {
      try {
        Services.prefs.removeObserver("breeze.shield.", prefObserver);
      } catch {
        // ignore
      }
    }
    doc.getElementById("breeze-shield-indicator")?.remove();
    shieldControllers.delete(win);
  };

  win.addEventListener("unload", cleanup, { once: true, signal: ac.signal });
  shieldControllers.set(win, { ac, cleanup });
}

export function detachShieldController(win) {
  shieldControllers.get(win)?.cleanup();
}
