/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BreezeTabSleep — Native low-RAM Tab Sleep & Auto-Expiry Engine.
 *
 * Ports Breeze's legacy Tab Sleep features (sleepPace, lazyBackgroundTabs,
 * dimSleepingTabs, tabLifeHours, keepAwakeHosts) directly onto Firefox's native
 * `gBrowser.discardBrowser(tab, true)` primitive.
 *
 * Anti-Zen Guarantees:
 *  - Single shared 60-second timer (zero per-tab timers, zero < 5000ms polling).
 *  - WeakMap<Tab, number> activity tracking + WeakMap<ChromeWindow, Controller>
 *    so closed tabs/windows are immediately GC-eligible (zero ghost windows).
 *  - Never discards active, visible split-view, audible, Picture-in-Picture,
 *    WebRTC media-sharing, internal, or keepAwakeHosts tabs.
 */

export const SLEEP_PACE_MINUTES = Object.freeze({
  never: 0,
  sooner: 10,
  normal: 30,
  later: 120,
});

export const SLEEP_SWEEP_INTERVAL_MS = 60_000;

const INTERNAL_SCHEMES = new Set([
  "about:",
  "chrome:",
  "resource:",
  "moz-extension:",
  "view-source:",
]);

/**
 * Normalizes a hostname or URL to a lowercase bare hostname without leading `www.`.
 */
export function normalizeHost(hostOrUrl) {
  if (!hostOrUrl || typeof hostOrUrl !== "string") return "";
  const trimmed = hostOrUrl.trim().toLowerCase();
  if (!trimmed) return "";

  let host = trimmed;
  if (trimmed.includes("://")) {
    try {
      host = new URL(trimmed).hostname.toLowerCase();
    } catch {
      return "";
    }
  } else {
    // Strip path/port if someone passed "example.com:8080/foo"
    host = trimmed.split("/")[0].split(":")[0];
  }

  return host.replace(/^www\./, "");
}

/**
 * Parses `breeze.sleep.keepAwakeHosts` (either JSON array or comma/newline-separated list).
 */
export function parseKeepAwakeHosts(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return Array.from(
      new Set(
        raw
          .map((item) => {
            const s = String(item || "").trim().toLowerCase();
            if (!s) return "";
            if (s.startsWith("*.")) return "*." + normalizeHost(s.slice(2));
            return normalizeHost(s);
          })
          .filter(Boolean)
      )
    );
  }
  const str = String(raw).trim();
  if (!str) return [];
  if (str.startsWith("[")) {
    try {
      const parsed = JSON.parse(str);
      if (Array.isArray(parsed)) return parseKeepAwakeHosts(parsed);
    } catch {
      // fall through to delimiter parsing
    }
  }
  return parseKeepAwakeHosts(str.split(/[\s,;]+/));
}

export function serializeKeepAwakeHosts(hosts) {
  return parseKeepAwakeHosts(hosts).join(",");
}

/**
 * Returns true if `urlOrHost` matches any entry in `keepAwakeHosts`
 * (supports exact domains, subdomains of bare domains, and `*.domain.com` wildcards).
 */
export function isHostKeptAwake(urlOrHost, keepAwakeHosts = []) {
  const host = normalizeHost(urlOrHost);
  if (!host || !keepAwakeHosts || keepAwakeHosts.length === 0) return false;

  for (const rawPattern of keepAwakeHosts) {
    const pattern = String(rawPattern || "").trim().toLowerCase();
    if (!pattern) continue;
    if (pattern.startsWith("*.")) {
      const suffix = normalizeHost(pattern.slice(2));
      if (suffix && (host === suffix || host.endsWith("." + suffix))) {
        return true;
      }
    } else {
      const normalized = normalizeHost(pattern);
      if (normalized && (host === normalized || host.endsWith("." + normalized))) {
        return true;
      }
    }
  }
  return false;
}

export function isInternalUrl(url) {
  if (!url || typeof url !== "string") return true;
  const low = url.trim().toLowerCase();
  for (const scheme of INTERNAL_SCHEMES) {
    if (low.startsWith(scheme)) return true;
  }
  return false;
}

export function getSleepThresholdMs(pace = "normal") {
  const minutes = Object.prototype.hasOwnProperty.call(SLEEP_PACE_MINUTES, pace)
    ? SLEEP_PACE_MINUTES[pace]
    : SLEEP_PACE_MINUTES.normal;
  return minutes > 0 ? minutes * 60_000 : 0;
}

/**
 * Pure policy evaluation deciding whether a tab snapshot is eligible to be discarded.
 */
export function isTabEligibleForSleep(tabState, policy, nowMs = Date.now()) {
  const thresholdMs = getSleepThresholdMs(policy?.pace ?? "normal");
  if (thresholdMs <= 0) return { eligible: false, reason: "pace-never" };
  if (!tabState) return { eligible: false, reason: "missing-tab" };
  if (tabState.selected) return { eligible: false, reason: "active" };
  if (tabState.splitVisible) return { eligible: false, reason: "split-visible" };
  if (tabState.alreadyDiscarded) return { eligible: false, reason: "already-discarded" };
  if (tabState.audible) return { eligible: false, reason: "audible" };
  if (tabState.pictureInPicture) return { eligible: false, reason: "pip" };
  if (tabState.webrtcActive) return { eligible: false, reason: "webrtc" };
  if (tabState.pinned && policy?.protectPinned !== false) {
    return { eligible: false, reason: "pinned" };
  }
  if (isInternalUrl(tabState.url)) return { eligible: false, reason: "internal-url" };
  if (isHostKeptAwake(tabState.url, policy?.keepAwakeHosts)) {
    return { eligible: false, reason: "keep-awake-host" };
  }

  const lastActiveAt = Number.isFinite(tabState.lastActiveAt) ? tabState.lastActiveAt : nowMs;
  if (nowMs - lastActiveAt < thresholdMs) {
    return { eligible: false, reason: "recently-active" };
  }
  return { eligible: true, reason: "idle-threshold-exceeded" };
}

/**
 * Pure policy evaluation for legacy `tabLifeHours` auto-closing of stale unpinned tabs.
 */
export function isTabExpired(tabState, tabLifeHours, nowMs = Date.now()) {
  const hours = Number(tabLifeHours);
  if (!Number.isFinite(hours) || hours <= 0) return false;
  if (!tabState) return false;
  if (
    tabState.selected ||
    tabState.splitVisible ||
    tabState.pinned ||
    tabState.inGroup ||
    tabState.audible ||
    tabState.pictureInPicture ||
    tabState.webrtcActive ||
    isInternalUrl(tabState.url)
  ) {
    return false;
  }
  if (isHostKeptAwake(tabState.url, tabState.keepAwakeHosts)) return false;

  const lastActiveAt = Number.isFinite(tabState.lastActiveAt) ? tabState.lastActiveAt : nowMs;
  return nowMs - lastActiveAt >= hours * 3_600_000;
}

// ============================================================================
// Live Gecko Window Controller (WeakMap + Single Shared 60s Timer)
// ============================================================================

const tabLastActive = new WeakMap();
const windowControllers = new WeakMap();
const activeWindows = new Set(); // Cleaned strictly on window unload (holds WeakRefs)

let sharedTimer = null;

export function readSleepPolicy(prefsBranch = typeof Services !== "undefined" ? Services.prefs : null) {
  if (!prefsBranch) {
    return {
      pace: "normal",
      dimSleepingTabs: true,
      lazyBackgroundTabs: true,
      tabLifeHours: 0,
      keepAwakeHosts: [],
      protectPinned: true,
    };
  }
  return {
    pace: prefsBranch.getStringPref("breeze.sleep.pace", "normal"),
    dimSleepingTabs: prefsBranch.getBoolPref("breeze.sleep.dimSleepingTabs", true),
    lazyBackgroundTabs: prefsBranch.getBoolPref("breeze.sleep.lazyBackgroundTabs", true),
    tabLifeHours: prefsBranch.getIntPref("breeze.sleep.tabLifeHours", 0),
    keepAwakeHosts: parseKeepAwakeHosts(prefsBranch.getStringPref("breeze.sleep.keepAwakeHosts", "")),
    protectPinned: true,
  };
}

function snapshotTabState(win, tab, policy, nowMs) {
  const browser = tab?.linkedBrowser;
  const url = browser?.currentURI?.spec || tab?.getAttribute?.("breeze-url") || "";
  const alreadyDiscarded = !tab?.linkedPanel || tab?.hasAttribute?.("pending");
  const splitVisible = Boolean(
    tab?.splitview && win?.gBrowser?.selectedTab?.splitview === tab.splitview
  );
  const webrtcActive = Boolean(
    tab?.hasAttribute?.("sharing") || tab?.getAttribute?.("sharing")
  );
  const pictureInPicture = Boolean(tab?.hasAttribute?.("pictureinpicture"));
  const audible = Boolean(tab?.soundPlaying && !tab?.muted);
  const inGroup = Boolean(tab?.group);

  if (!tabLastActive.has(tab)) {
    tabLastActive.set(tab, nowMs);
  }

  return {
    selected: tab === win?.gBrowser?.selectedTab,
    splitVisible,
    alreadyDiscarded,
    audible,
    pictureInPicture,
    webrtcActive,
    pinned: Boolean(tab?.pinned),
    inGroup,
    url,
    lastActiveAt: tabLastActive.get(tab),
    keepAwakeHosts: policy.keepAwakeHosts,
  };
}

export function markTabActive(tab, nowMs = Date.now()) {
  if (!tab) return;
  tabLastActive.set(tab, nowMs);
  tab.removeAttribute?.("breeze-sleeping");
}

export function applySleepChromeAttrs(win, policy = readSleepPolicy()) {
  const root = win?.document?.documentElement;
  if (!root) return;
  root.setAttribute("breeze-dim-sleeping", policy.dimSleepingTabs ? "true" : "false");

  if (typeof Services !== "undefined") {
    try {
      Services.prefs.setBoolPref(
        "browser.sessionstore.restore_on_demand",
        Boolean(policy.lazyBackgroundTabs)
      );
      Services.prefs.setBoolPref(
        "browser.tabs.fadeOutUnloadedTabs",
        Boolean(policy.dimSleepingTabs)
      );
      Services.prefs.setBoolPref(
        "browser.tabs.fadeOutExplicitlyUnloadedTabs",
        Boolean(policy.dimSleepingTabs)
      );
    } catch {
      // ignore locked prefs
    }
  }
}

export function sleepTabNow(win, tab) {
  if (!win?.gBrowser || !tab || tab === win.gBrowser.selectedTab) return false;
  if (!tab.linkedPanel || tab.hasAttribute("pending")) return false;
  try {
    win.gBrowser.discardBrowser(tab, true);
    tab.setAttribute("breeze-sleeping", "true");
    return true;
  } catch {
    return false;
  }
}

export function toggleKeepAwakeForTab(win, tab = win?.gBrowser?.selectedTab) {
  if (!tab || typeof Services === "undefined") return { keptAwake: false, host: "" };
  const url = tab?.linkedBrowser?.currentURI?.spec || "";
  const host = normalizeHost(url);
  if (!host || isInternalUrl(url)) return { keptAwake: false, host: "" };

  const current = new Set(
    parseKeepAwakeHosts(Services.prefs.getStringPref("breeze.sleep.keepAwakeHosts", ""))
  );
  let keptAwake;
  if (current.has(host)) {
    current.delete(host);
    keptAwake = false;
  } else {
    current.add(host);
    keptAwake = true;
  }
  Services.prefs.setStringPref("breeze.sleep.keepAwakeHosts", serializeKeepAwakeHosts(Array.from(current)));
  if (keptAwake) {
    tab.setAttribute("breeze-keep-awake", "true");
  } else {
    tab.removeAttribute("breeze-keep-awake");
  }
  return { keptAwake, host };
}

/**
 * Sweeps all tabs in a ChromeWindow, discarding idle tabs and optionally closing expired ones.
 */
export function sweepWindowTabs(win, { nowMs = Date.now(), policy = readSleepPolicy() } = {}) {
  const result = { checked: 0, discarded: 0, expired: 0, skipped: {} };
  const tabs = win?.gBrowser?.tabs;
  if (!tabs) return result;

  // Iterate backward so removals (if tabLifeHours > 0) do not shift indices
  for (let i = tabs.length - 1; i >= 0; i--) {
    const tab = tabs[i];
    if (!tab) continue;
    result.checked++;

    const state = snapshotTabState(win, tab, policy, nowMs);
    if (isTabExpired(state, policy.tabLifeHours, nowMs)) {
      try {
        win.gBrowser.removeTab(tab);
        result.expired++;
        continue;
      } catch {
        // ignore if tab cannot be closed
      }
    }

    const decision = isTabEligibleForSleep(state, policy, nowMs);
    if (decision.eligible) {
      if (sleepTabNow(win, tab)) {
        result.discarded++;
      }
    } else {
      result.skipped[decision.reason] = (result.skipped[decision.reason] || 0) + 1;
    }
  }

  return result;
}

function runGlobalSweep() {
  const nowMs = Date.now();
  const policy = readSleepPolicy();
  for (const ref of Array.from(activeWindows)) {
    const win = ref.deref();
    if (!win || win.closed) {
      activeWindows.delete(ref);
      continue;
    }
    sweepWindowTabs(win, { nowMs, policy });
  }
  if (activeWindows.size === 0) {
    stopSharedTimer();
  }
}

function ensureSharedTimer() {
  if (sharedTimer) return;
  if (typeof Cc !== "undefined" && typeof Ci !== "undefined") {
    const timer = Cc["@mozilla.org/timer;1"].createInstance(Ci.nsITimer);
    timer.initWithCallback(
      { notify: runGlobalSweep },
      SLEEP_SWEEP_INTERVAL_MS,
      Ci.nsITimer.TYPE_REPEATING_SLACK
    );
    sharedTimer = {
      cancel: () => timer.cancel(),
    };
  } else {
    const id = setInterval(runGlobalSweep, SLEEP_SWEEP_INTERVAL_MS);
    sharedTimer = {
      cancel: () => clearInterval(id),
    };
  }
}

function stopSharedTimer() {
  if (!sharedTimer) return;
  try {
    sharedTimer.cancel();
  } catch {
    // ignore
  }
  sharedTimer = null;
}

export function attachTabSleepController(win) {
  if (!win || windowControllers.has(win)) return;

  const ac = new AbortController();
  const winRef = new WeakRef(win);
  activeWindows.add(winRef);
  ensureSharedTimer();

  const nowMs = Date.now();
  if (win.gBrowser?.tabs) {
    for (const tab of win.gBrowser.tabs) {
      tabLastActive.set(tab, nowMs);
    }
  }

  applySleepChromeAttrs(win);

  const onTabSelect = (ev) => {
    const tab = ev?.target || win.gBrowser?.selectedTab;
    markTabActive(tab, Date.now());
  };

  const onTabOpen = (ev) => {
    const tab = ev?.target;
    if (tab) {
      tabLastActive.set(tab, Date.now());
    }
  };

  const tabContainer = win.gBrowser?.tabContainer;
  if (tabContainer) {
    tabContainer.addEventListener("TabSelect", onTabSelect, { signal: ac.signal });
    tabContainer.addEventListener("TabOpen", onTabOpen, { signal: ac.signal });
  }

  const prefObserver = {
    observe() {
      applySleepChromeAttrs(win);
    },
  };

  if (typeof Services !== "undefined") {
    Services.prefs.addObserver("breeze.sleep.", prefObserver);
  }

  const cleanup = () => {
    ac.abort();
    activeWindows.delete(winRef);
    if (activeWindows.size === 0) {
      stopSharedTimer();
    }
    if (typeof Services !== "undefined") {
      try {
        Services.prefs.removeObserver("breeze.sleep.", prefObserver);
      } catch {
        // ignore
      }
    }
    windowControllers.delete(win);
  };

  win.addEventListener("unload", cleanup, { once: true, signal: ac.signal });
  windowControllers.set(win, { ac, cleanup, winRef });
}

export function detachTabSleepController(win) {
  windowControllers.get(win)?.cleanup();
}
