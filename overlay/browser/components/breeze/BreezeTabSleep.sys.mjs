/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BreezeTabSleep — Native low-RAM Tab Sleep & Auto-Expiry Engine.
 *
 * Ports Breeze's legacy Tab Sleep features (sleepPace, lazyBackgroundTabs,
 * dimSleepingTabs, tabLifeHours, keepAwakeHosts) directly onto Firefox 162's native
 * `gBrowser.discardBrowser(tab, { forceDiscard: false, renderDiscarded: true })`.
 *
 * Anti-Zen Guarantees:
 *  - Single shared 60-second timer (paused automatically when pace === "never" && tabLifeHours <= 0,
 *    and guaranteed cancelled on quit-application / last window unload).
 *  - WeakMap<Tab, number> activity tracking + WeakMap<ChromeWindow, Controller> (zero ghost windows).
 *  - Never discards active, visible split-view, audible, Picture-in-Picture,
 *    WebRTC, busy/loading, beforeunload, internal, or keepAwakeHosts tabs.
 */

import { normalizeHttpHost } from "./BreezeHostUtils.sys.mjs";
import { archiveExpiredTab } from "./BreezeTabArchive.sys.mjs";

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
  "blob:",
  "data:",
  "file:",
  "devtools:",
]);

/**
 * Normalizes a hostname or URL to a lowercase bare hostname without leading `www.`.
 */
export function normalizeHost(hostOrUrl) {
  return normalizeHttpHost(hostOrUrl, { stripWww: true });
}

/**
 * Parses `breeze.sleep.keepAwakeHosts` (either JSON array or comma/newline-separated list).
 * Rejects empty wildcard patterns such as "*.".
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
            if (s.startsWith("*.")) {
              const sub = normalizeHost(s.slice(2));
              return sub ? `*.${sub}` : "";
            }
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
 * Returns true if `urlOrHost` matches any entry in `keepAwakeHosts`.
 * Exact entries ("google.com") match only that exact host; wildcards ("*.slack.com") match apex & subdomains.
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
      if (normalized && host === normalized) {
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
  if (tabState.busy) return { eligible: false, reason: "loading" };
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
    tabState.hasBeforeUnload ||
    tabState.lastInSpace ||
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
const activeWindows = new Set(); // Holds WeakRefs cleaned on window unload

let sharedTimer = null;
let shutdownObserver = null;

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

function isSleepTimerNeeded(policy = readSleepPolicy()) {
  return getSleepThresholdMs(policy.pace) > 0 || Number(policy.tabLifeHours) > 0;
}

function snapshotTabState(win, tab, policy, nowMs, spaceTabCounts = null) {
  const browser = tab?.linkedBrowser;
  const url = browser?.currentURI?.spec || tab?.getAttribute?.("breeze-url") || "";
  const alreadyDiscarded = !tab?.linkedPanel || tab?.hasAttribute?.("pending");
  const selected = tab === win?.gBrowser?.selectedTab;
  const splitVisible = Boolean(
    tab?.splitview && win?.gBrowser?.selectedTab?.splitview === tab.splitview
  );
  const webrtcActive = Boolean(
    tab?.hasAttribute?.("sharing") || tab?.getAttribute?.("sharing")
  );
  const pictureInPicture = Boolean(tab?.hasAttribute?.("pictureinpicture"));
  const audible = Boolean(tab?.soundPlaying || tab?.muted);
  const busy = Boolean(tab?.hasAttribute?.("busy"));
  const inGroup = Boolean(tab?.group);
  const hasBeforeUnload = Boolean(browser?.hasBeforeUnload);

  if (selected || splitVisible || audible || pictureInPicture || webrtcActive || busy || !tabLastActive.has(tab)) {
    tabLastActive.set(tab, nowMs);
  }

  let lastInSpace = false;
  if (spaceTabCounts) {
    const sid = tab.getAttribute?.("breeze-space-id") || "__default";
    lastInSpace = (spaceTabCounts.get(sid) || 0) <= 1;
  }

  return {
    selected,
    splitVisible,
    alreadyDiscarded,
    busy,
    audible,
    pictureInPicture,
    webrtcActive,
    hasBeforeUnload,
    lastInSpace,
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

function setBoolPrefIfChanged(key, desired) {
  if (typeof Services === "undefined") return;
  try {
    if (Services.prefs.getBoolPref(key, !desired) !== Boolean(desired)) {
      Services.prefs.setBoolPref(key, Boolean(desired));
    }
  } catch {
    // ignore locked prefs
  }
}

export function syncWindowKeepAwakeBadges(win, keepAwakeHosts = readSleepPolicy().keepAwakeHosts) {
  const tabs = win?.gBrowser?.tabs;
  if (!tabs) return;
  for (const tab of tabs) {
    const url = tab?.linkedBrowser?.currentURI?.spec || "";
    if (!isInternalUrl(url) && isHostKeptAwake(url, keepAwakeHosts)) {
      tab.setAttribute("breeze-keep-awake", "true");
    } else {
      tab.removeAttribute("breeze-keep-awake");
    }
  }
}

function syncAllWindowsKeepAwakeBadges(keepAwakeHosts) {
  for (const ref of Array.from(activeWindows)) {
    const w = ref.deref();
    if (!w || w.closed) {
      activeWindows.delete(ref);
      continue;
    }
    syncWindowKeepAwakeBadges(w, keepAwakeHosts);
  }
}

export function applySleepChromeAttrs(win, policy = readSleepPolicy(), { syncGlobalPrefs = true } = {}) {
  const root = win?.document?.documentElement;
  if (!root) return;
  root.setAttribute("breeze-dim-sleeping", policy.dimSleepingTabs ? "true" : "false");
  syncWindowKeepAwakeBadges(win, policy.keepAwakeHosts);

  if (syncGlobalPrefs) {
    setBoolPrefIfChanged("browser.sessionstore.restore_on_demand", Boolean(policy.lazyBackgroundTabs));
    setBoolPrefIfChanged("browser.tabs.fadeOutUnloadedTabs", Boolean(policy.dimSleepingTabs));
    setBoolPrefIfChanged("browser.tabs.fadeOutExplicitlyUnloadedTabs", Boolean(policy.dimSleepingTabs));
  }

  if (activeWindows.size > 0) {
    if (isSleepTimerNeeded(policy)) {
      ensureSharedTimer();
    } else {
      stopSharedTimer();
    }
  }
}

export function sleepTabNow(win, tab) {
  if (!win?.gBrowser || !tab || tab === win.gBrowser.selectedTab) return false;
  if (!tab.linkedPanel || tab.hasAttribute("pending")) return false;
  try {
    // Flush session state cleanly before discarding (prevents form/scroll loss on wake)
    if (typeof win.gBrowser.prepareDiscardBrowser === "function") {
      try {
        const prep = win.gBrowser.prepareDiscardBrowser(tab);
        if (prep && typeof prep.catch === "function") {
          prep.catch(() => {});
        }
      } catch {
        // ignore if unsupported in mock env
      }
    }
    const discarded = win.gBrowser.discardBrowser(tab, {
      forceDiscard: false,
      renderDiscarded: true,
    });
    if (discarded === false) return false;
    if (!tab.linkedPanel || tab.hasAttribute("pending")) {
      tab.setAttribute("breeze-sleeping", "true");
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function isWindowPrivateSafe(win) {
  if (!win) return false;
  try {
    if (
      typeof ChromeUtils !== "undefined" &&
      typeof ChromeUtils.importESModule === "function"
    ) {
      const { PrivateBrowsingUtils } = ChromeUtils.importESModule(
        "resource://gre/modules/PrivateBrowsingUtils.sys.mjs"
      );
      return Boolean(PrivateBrowsingUtils?.isWindowPrivate?.(win));
    }
  } catch {
    // ignore in minimal mock env
  }
  return Boolean(win.document?.documentElement?.getAttribute?.("privatebrowsingmode") === "temporary");
}

export function toggleKeepAwakeForTab(win, tab = win?.gBrowser?.selectedTab) {
  if (!tab || typeof Services === "undefined") return { keptAwake: false, host: "" };
  // Never persist hostnames from Private Browsing windows to plaintext prefs.js
  if (isWindowPrivateSafe(win)) {
    return { keptAwake: false, host: "", privateBlocked: true };
  }
  const url = tab?.linkedBrowser?.currentURI?.spec || "";
  const host = normalizeHost(url);
  if (!host || isInternalUrl(url)) return { keptAwake: false, host: "" };

  const currentList = parseKeepAwakeHosts(
    Services.prefs.getStringPref("breeze.sleep.keepAwakeHosts", "")
  );
  const nextSet = new Set(currentList);
  let keptAwake;

  if (nextSet.has(host)) {
    nextSet.delete(host);
    keptAwake = false;
  } else {
    // If covered by a wildcard rule (e.g. *.slack.com), preserve the wildcard rule rather than nuking it
    const matchingWildcards = currentList.filter((pattern) => {
      if (!pattern.startsWith("*.")) return false;
      const suffix = normalizeHost(pattern.slice(2));
      return suffix && (host === suffix || host.endsWith("." + suffix));
    });
    if (matchingWildcards.length > 0) {
      return { keptAwake: true, host, coveredByWildcard: matchingWildcards[0] };
    }
    nextSet.add(host);
    keptAwake = true;
  }

  const nextArr = Array.from(nextSet);
  Services.prefs.setStringPref("breeze.sleep.keepAwakeHosts", serializeKeepAwakeHosts(nextArr));
  syncAllWindowsKeepAwakeBadges(nextArr);
  syncWindowKeepAwakeBadges(win, nextArr);
  return { keptAwake, host };
}

/**
 * Sweeps all tabs in a ChromeWindow, discarding idle tabs and safely closing expired ones.
 */
export function sweepWindowTabs(win, { nowMs = Date.now(), policy = readSleepPolicy() } = {}) {
  const result = { checked: 0, discarded: 0, expired: 0, archived: 0, skipped: {} };
  if (isWindowPrivateSafe(win)) return result;
  const tabs = win?.gBrowser?.tabs;
  if (!tabs) return result;

  const spaceTabCounts = new Map();
  for (const t of tabs) {
    if (!t || t.closing) continue;
    const sid = t.getAttribute?.("breeze-space-id") || "__default";
    spaceTabCounts.set(sid, (spaceTabCounts.get(sid) || 0) + 1);
  }

  // Iterate backward so removals (if tabLifeHours > 0) do not shift indices
  for (let i = tabs.length - 1; i >= 0; i--) {
    const tab = tabs[i];
    if (!tab || tab.closing) continue;
    result.checked++;

    const state = snapshotTabState(win, tab, policy, nowMs, spaceTabCounts);
    if (isTabExpired(state, policy.tabLifeHours, nowMs)) {
      try {
        let archived = false;
        try {
          archived = Boolean(archiveExpiredTab(win, tab, { nowMs })?.archived);
        } catch {
          // ignore archive failure
        }
        win.gBrowser.removeTab(tab, { animate: false });
        result.archived = (result.archived || 0) + (archived ? 1 : 0);
        const sid = tab.getAttribute?.("breeze-space-id") || "__default";
        spaceTabCounts.set(sid, Math.max(0, (spaceTabCounts.get(sid) || 1) - 1));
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
  if (!isSleepTimerNeeded(policy)) {
    stopSharedTimer();
    return;
  }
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
  if (sharedTimer || !isSleepTimerNeeded()) return;
  if (typeof Services !== "undefined" && Services.obs && !shutdownObserver) {
    shutdownObserver = {
      observe(_s, topic) {
        if (topic === "quit-application") {
          stopSharedTimer();
        }
      },
    };
    try {
      Services.obs.addObserver(shutdownObserver, "quit-application");
    } catch {
      shutdownObserver = null;
    }
  }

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
  if (sharedTimer) {
    try {
      sharedTimer.cancel();
    } catch {
      // ignore
    }
    sharedTimer = null;
  }
  if (shutdownObserver && typeof Services !== "undefined" && Services.obs) {
    try {
      Services.obs.removeObserver(shutdownObserver, "quit-application");
    } catch {
      // ignore
    }
    shutdownObserver = null;
  }
}

export function attachTabSleepController(win) {
  if (!win || windowControllers.has(win)) return;

  const ac = new AbortController();
  const winRef = new WeakRef(win);
  activeWindows.add(winRef);

  const nowMs = Date.now();
  if (win.gBrowser?.tabs) {
    for (const tab of win.gBrowser.tabs) {
      tabLastActive.set(tab, nowMs);
    }
  }

  applySleepChromeAttrs(win);

  const onTabSelect = (ev) => {
    const now = Date.now();
    if (ev?.detail?.previousTab) {
      markTabActive(ev.detail.previousTab, now);
    }
    const tab = ev?.target || win.gBrowser?.selectedTab;
    markTabActive(tab, now);
  };

  const onTabOpen = (ev) => {
    const tab = ev?.target;
    if (tab) {
      tabLastActive.set(tab, Date.now());
      syncWindowKeepAwakeBadges(win);
    }
  };

  const onTabWake = (ev) => {
    const tab = ev?.target;
    if (tab) {
      markTabActive(tab, Date.now());
    }
  };

  const tabContainer = win.gBrowser?.tabContainer;
  if (tabContainer) {
    tabContainer.addEventListener("TabSelect", onTabSelect, { signal: ac.signal });
    tabContainer.addEventListener("TabOpen", onTabOpen, { signal: ac.signal });
    tabContainer.addEventListener("TabBrowserInserted", onTabWake, { signal: ac.signal });
  }

  let progressListener = null;
  if (win.gBrowser && typeof win.gBrowser.addTabsProgressListener === "function" && typeof Ci !== "undefined") {
    progressListener = {
      onLocationChange(aBrowser, aWebProgress) {
        if (aWebProgress && !aWebProgress.isTopLevel) return;
        const tab = win.gBrowser?.getTabForBrowser?.(aBrowser);
        if (!tab) return;
        const policy = readSleepPolicy();
        const url = aBrowser?.currentURI?.spec || "";
        if (!isInternalUrl(url) && isHostKeptAwake(url, policy.keepAwakeHosts)) {
          tab.setAttribute("breeze-keep-awake", "true");
        } else {
          tab.removeAttribute("breeze-keep-awake");
        }
      },
      QueryInterface:
        typeof ChromeUtils !== "undefined"
          ? ChromeUtils.generateQI(["nsIWebProgressListener", "nsISupportsWeakReference"])
          : undefined,
    };
    try {
      win.gBrowser.addTabsProgressListener(progressListener);
    } catch {
      progressListener = null;
    }
  }

  const prefObserver = {
    observe(_s, _t, data) {
      const syncGlobals =
        data === "breeze.sleep.lazyBackgroundTabs" || data === "breeze.sleep.dimSleepingTabs";
      applySleepChromeAttrs(win, readSleepPolicy(), { syncGlobalPrefs: syncGlobals });
    },
  };

  if (typeof Services !== "undefined") {
    Services.prefs.addObserver("breeze.sleep.", prefObserver);
  }

  const cleanup = () => {
    if (!windowControllers.has(win)) return;
    ac.abort();
    activeWindows.delete(winRef);
    if (activeWindows.size === 0) {
      stopSharedTimer();
    }
    if (progressListener && win.gBrowser?.removeTabsProgressListener) {
      try {
        win.gBrowser.removeTabsProgressListener(progressListener);
      } catch {
        // ignore
      }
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
