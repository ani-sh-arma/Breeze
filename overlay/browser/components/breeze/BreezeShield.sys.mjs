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
 *
 * Security & Anti-Zen Guarantees:
 *  - ZERO `innerHTML` / `outerHTML` (SVG shield icon built via safe DOM APIs).
 *  - WeakMap window state + AbortController teardown (0 ghost windows).
 */

const SVG_NS = "http://www.w3.org/2000/svg";

export function normalizeShieldHost(rawUrlOrHost) {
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
    // Reject non-HTTP(S) schemes without `://` such as about:, data:, javascript:, mailto:
    return "";
  } else {
    host = trimmed.split("/")[0].split(":")[0];
  }

  host = host.replace(/^www\./, "");
  if (!host || /[\s\0\r\n/\\<>'"`]/.test(host)) return "";
  return host;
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
    prefsBranch.setBoolPref("breeze.shield.enabled", patch.enabled);
    prefsBranch.setBoolPref("privacy.trackingprotection.enabled", patch.enabled);
    prefsBranch.setBoolPref("privacy.trackingprotection.socialtracking.enabled", patch.enabled);
    prefsBranch.setStringPref(
      "browser.contentblocking.category",
      patch.enabled ? "strict" : "standard"
    );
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

  const current = new Set(readShieldConfig(prefsBranch).pausedHosts);
  if (paused) current.add(host);
  else current.delete(host);

  if (prefsBranch) {
    prefsBranch.setStringPref("breeze.shield.pausedHosts", serializePausedHosts(Array.from(current)));
  }

  let nativeAllowListUpdated = false;
  const cbal = win?.ContentBlockingAllowList || globalThis.ContentBlockingAllowList || null;
  if (cbal && browser) {
    try {
      if (typeof cbal.canHandle === "function" ? cbal.canHandle(browser) : true) {
        if (paused) cbal.add(browser);
        else cbal.remove(browser);
        nativeAllowListUpdated = true;
      }
    } catch {
      // ignore internal/about URIs
    }
  } else if (typeof Services !== "undefined" && Services.perms && Services.io && Services.scriptSecurityManager) {
    try {
      const uri = Services.io.newURI(`https://${host}/`);
      const principal = Services.scriptSecurityManager.createContentPrincipal(uri, {});
      if (paused) {
        Services.perms.addFromPrincipal(principal, "trackingprotection", Services.perms.ALLOW_ACTION);
      } else {
        Services.perms.removeFromPrincipal(principal, "trackingprotection");
      }
      nativeAllowListUpdated = true;
    } catch {
      // ignore
    }
  }

  return { host, paused: Boolean(paused), nativeAllowListUpdated };
}

export function getShieldStatusForUrl(
  url,
  prefsBranch = typeof Services !== "undefined" ? Services.prefs : null
) {
  const config = readShieldConfig(prefsBranch);
  const host = normalizeShieldHost(url);
  if (!host) {
    return { applicable: false, host: "", active: config.enabled, paused: false, config };
  }
  const paused = config.pausedHosts.includes(host);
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

  const nextPaused = !isHostShieldPaused(host);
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
  const url = win.gBrowser?.selectedBrowser?.currentURI?.spec || "";
  const status = getShieldStatusForUrl(url);

  btn.setAttribute("data-shield-state", !status.applicable ? "internal" : status.active ? "active" : "paused");
  btn.setAttribute("data-shield-host", status.host);
  btn.setAttribute(
    "title",
    !status.applicable
      ? "Breeze Shield (Active)"
      : status.active
        ? `Breeze Shield Active on ${status.host} — Click to pause`
        : `Breeze Shield Paused on ${status.host} — Click to resume`
  );
  btn.setAttribute(
    "aria-label",
    status.active ? "Breeze Shield Active" : "Breeze Shield Paused"
  );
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
    btn = doc.createElement("button");
    btn.id = "breeze-shield-indicator";
    btn.type = "button";
    btn.className = "breeze-shield-btn";
    btn.appendChild(buildShieldSvg(doc));
    container.prepend(btn);
  }

  btn.addEventListener(
    "click",
    (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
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
    onLocationChange() {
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
