/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const {
  RELEASES_API_URL,
  RELEASES_PAGE_URL,
  ALLOWED_RELEASE_URL_PREFIX,
  UPDATE_CHECK_ENABLED_PREF,
  UPDATE_LAST_CHECK_PREF,
  UPDATE_DISMISSED_TAG_PREF,
  UPDATE_CHECK_INTERVAL_SEC,
  parseSemver,
  compareSemver,
  isNewerVersion,
  sanitizeReleaseUrl,
  parseReleasePayload,
  shouldCheckForUpdates,
  checkForUpdates,
  showUpdateBanner,
  dismissUpdateBanner,
} = ChromeUtils.importESModule("resource:///modules/breeze/BreezeUpdater.sys.mjs");

function makeMockPrefs(initial = {}) {
  const bools = new Map(Object.entries(initial.bools || {}));
  const ints = new Map(Object.entries(initial.ints || {}));
  const strings = new Map(Object.entries(initial.strings || {}));
  return {
    getBoolPref: (k, d = false) => (bools.has(k) ? bools.get(k) : d),
    setBoolPref: (k, v) => bools.set(k, Boolean(v)),
    getIntPref: (k, d = 0) => (ints.has(k) ? ints.get(k) : d),
    setIntPref: (k, v) => ints.set(k, Math.floor(Number(v))),
    getStringPref: (k, d = "") => (strings.has(k) ? strings.get(k) : d),
    setStringPref: (k, v) => strings.set(k, String(v)),
    _bools: bools,
    _ints: ints,
    _strings: strings,
  };
}

function makeMockElement(tagName = "div", id = "") {
  const attrs = new Map();
  const children = [];
  const listeners = new Map();

  const el = {
    tagName,
    get id() {
      return attrs.get("id") || "";
    },
    set id(v) {
      if (v) attrs.set("id", String(v));
      else attrs.delete("id");
    },
    className: "",
    type: "",
    textContent: "",
    parentNode: null,
    children,
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    appendChild(child) {
      child.parentNode = el;
      children.push(child);
      return child;
    },
    remove() {
      if (!el.parentNode) return;
      const idx = el.parentNode.children.indexOf(el);
      if (idx >= 0) el.parentNode.children.splice(idx, 1);
      el.parentNode = null;
    },
    addEventListener(type, fn, opts = {}) {
      if (opts?.signal?.aborted) return;
      if (!listeners.has(type)) listeners.set(type, new Set());
      const entry = { fn, once: Boolean(opts?.once) };
      listeners.get(type).add(entry);
      if (opts?.signal) {
        opts.signal.addEventListener(
          "abort",
          () => listeners.get(type)?.delete(entry),
          { once: true }
        );
      }
    },
    dispatchEvent(ev) {
      const set = listeners.get(ev.type);
      if (!set) return;
      for (const entry of Array.from(set)) {
        if (entry.once) set.delete(entry);
        entry.fn(ev);
      }
    },
    _listenerCount(type) {
      return listeners.get(type)?.size || 0;
    },
  };
  if (id) el.id = id;
  return el;
}

function findById(node, targetId) {
  if (node.id === targetId) return node;
  for (const child of node.children) {
    const hit = findById(child, targetId);
    if (hit) return hit;
  }
  return null;
}

function makeMockWindow({ useAddWebTab = false } = {}) {
  const root = makeMockElement("html");
  const winTarget = makeMockElement("window");
  const openedLinks = [];

  const win = {
    closed: false,
    document: {
      documentElement: root,
      createElement: (tag) => makeMockElement(tag),
      createElementNS: (_ns, tag) => makeMockElement(tag),
      getElementById: (id) => findById(root, id),
    },
    addEventListener: (type, fn, opts) => winTarget.addEventListener(type, fn, opts),
    dispatchUnload: () => {
      winTarget.dispatchEvent({ type: "unload", target: win });
      win.closed = true;
    },
    _openedLinks: openedLinks,
    _winTarget: winTarget,
  };

  if (useAddWebTab) {
    win.gBrowser = {
      selectedTab: null,
      addWebTab(url, opts) {
        openedLinks.push({ url, opts, via: "addWebTab" });
        return { url };
      },
    };
  } else {
    win.openTrustedLinkIn = (url, where) => {
      openedLinks.push({ url, where, via: "openTrustedLinkIn" });
    };
  }

  return win;
}

add_task(function test_constants_and_semver() {
  Assert.equal(
    RELEASES_API_URL,
    "https://api.github.com/repos/ani-sh-arma/Breeze/releases/latest"
  );
  Assert.equal(
    RELEASES_PAGE_URL,
    "https://github.com/ani-sh-arma/Breeze/releases/latest"
  );
  Assert.equal(
    ALLOWED_RELEASE_URL_PREFIX,
    "https://github.com/ani-sh-arma/Breeze/"
  );
  Assert.equal(UPDATE_CHECK_ENABLED_PREF, "breeze.updates.checkEnabled");
  Assert.equal(UPDATE_LAST_CHECK_PREF, "breeze.updates.lastCheckSec");
  Assert.equal(UPDATE_DISMISSED_TAG_PREF, "breeze.updates.dismissedVersion");
  Assert.equal(UPDATE_CHECK_INTERVAL_SEC, 86400);

  Assert.deepEqual(parseSemver("v1.2.3"), {
    major: 1,
    minor: 2,
    patch: 3,
    prerelease: null,
  });
  Assert.deepEqual(parseSemver("2.0.1-beta.4"), {
    major: 2,
    minor: 0,
    patch: 1,
    prerelease: "beta.4",
  });
  Assert.equal(parseSemver("not-a-version"), null);
  Assert.equal(parseSemver(""), null);
  Assert.equal(parseSemver(null), null);

  Assert.equal(compareSemver("1.2.3", "1.2.3"), 0);
  Assert.equal(compareSemver("v1.2.4", "1.2.3"), 1);
  Assert.equal(compareSemver("1.2.3", "1.10.0"), -1);
  Assert.equal(compareSemver("1.0.0", "1.0.0-rc.1"), 1, "Release > prerelease");
  Assert.equal(compareSemver("1.0.0-alpha.2", "1.0.0-alpha.10"), -1);
  Assert.equal(compareSemver("1.0.0-beta.1", "1.0.0-alpha.9"), 1);

  Assert.equal(isNewerVersion("v1.1.0", "1.0.0"), true);
  Assert.equal(isNewerVersion("1.0.0", "1.0.0"), false);
  Assert.equal(isNewerVersion("0.9.9", "1.0.0"), false);
  Assert.equal(isNewerVersion("1.0.0-rc.1", "1.0.0"), false);
  Assert.equal(isNewerVersion("1.0.0", "1.0.0-rc.1"), true);
  Assert.equal(isNewerVersion("invalid", "1.0.0"), false);
  Assert.equal(isNewerVersion("1.0.0", "invalid"), false);
});

add_task(function test_sanitize_release_url_and_payload() {
  Assert.equal(
    sanitizeReleaseUrl("https://github.com/ani-sh-arma/Breeze/releases/tag/v1.2.0"),
    "https://github.com/ani-sh-arma/Breeze/releases/tag/v1.2.0"
  );
  Assert.equal(
    sanitizeReleaseUrl("https://evil.example/Breeze/releases/latest"),
    RELEASES_PAGE_URL,
    "External origin falls back"
  );
  Assert.equal(
    sanitizeReleaseUrl("javascript:alert(1)"),
    RELEASES_PAGE_URL,
    "javascript: URI rejected"
  );
  Assert.equal(
    sanitizeReleaseUrl("http://github.com/ani-sh-arma/Breeze/releases/tag/v1.2.0"),
    RELEASES_PAGE_URL,
    "Non-HTTPS URL rejected"
  );
  Assert.equal(
    sanitizeReleaseUrl("https://github.com/ani-sh-arma/Breeze/../other-repo/releases"),
    RELEASES_PAGE_URL,
    "Path traversal outside Breeze repo rejected"
  );
  Assert.equal(sanitizeReleaseUrl(""), RELEASES_PAGE_URL);

  const parsed = parseReleasePayload(
    {
      tag_name: "v1.2.0",
      name: "Breeze 1.2.0",
      html_url: "https://evil.example/phish",
    },
    "1.0.0"
  );
  Assert.deepEqual(parsed, {
    ok: true,
    updateAvailable: true,
    currentVersion: "1.0.0",
    latestVersion: "1.2.0",
    releaseUrl: RELEASES_PAGE_URL,
    releaseName: "Breeze 1.2.0",
  });

  const upToDate = parseReleasePayload(
    {
      tag_name: "v1.0.0",
      name: "Breeze 1.0.0",
      html_url: "https://github.com/ani-sh-arma/Breeze/releases/tag/v1.0.0",
    },
    "1.0.0"
  );
  Assert.equal(upToDate.ok, true);
  Assert.equal(upToDate.updateAvailable, false);
});

add_task(function test_should_check_for_updates() {
  const now = 1800000000;
  const prefs = makeMockPrefs();

  // In xpcshell automation, returns false unless ignoreAutomation or force is set
  Assert.equal(
    shouldCheckForUpdates({ prefsBranch: prefs, nowSec: now }),
    false,
    "Skipped automatically in test automation"
  );
  Assert.equal(
    shouldCheckForUpdates({ prefsBranch: prefs, nowSec: now, ignoreAutomation: true }),
    true,
    "Allowed when ignoreAutomation=true and never checked before"
  );

  // Disabled via pref
  prefs.setBoolPref(UPDATE_CHECK_ENABLED_PREF, false);
  Assert.equal(
    shouldCheckForUpdates({ prefsBranch: prefs, nowSec: now, ignoreAutomation: true }),
    false,
    "Disabled pref blocks check"
  );
  Assert.equal(
    shouldCheckForUpdates({ prefsBranch: prefs, nowSec: now, force: true }),
    true,
    "force=true overrides disabled pref and automation"
  );

  // Cooldown
  prefs.setBoolPref(UPDATE_CHECK_ENABLED_PREF, true);
  prefs.setIntPref(UPDATE_LAST_CHECK_PREF, now - 3600);
  Assert.equal(
    shouldCheckForUpdates({ prefsBranch: prefs, nowSec: now, ignoreAutomation: true }),
    false,
    "Cooldown within 24h blocks check"
  );
  prefs.setIntPref(UPDATE_LAST_CHECK_PREF, now - UPDATE_CHECK_INTERVAL_SEC);
  Assert.equal(
    shouldCheckForUpdates({ prefsBranch: prefs, nowSec: now, ignoreAutomation: true }),
    true,
    "Check allowed once 24h interval elapsed"
  );
});

add_task(async function test_check_for_updates_with_mock_fetch() {
  const now = 1800000000;
  const prefs = makeMockPrefs();
  const seenCalls = [];

  const mockFetchNew = async (url, init) => {
    seenCalls.push({ url, init });
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          tag_name: "v1.3.0",
          name: "Breeze 1.3.0",
          html_url: "https://github.com/ani-sh-arma/Breeze/releases/tag/v1.3.0",
        };
      },
    };
  };

  // New version
  const resNew = await checkForUpdates({
    fetchImpl: mockFetchNew,
    currentVersion: "1.0.0",
    prefsBranch: prefs,
    nowSec: now,
    ignoreAutomation: true,
  });
  Assert.equal(seenCalls.length, 1);
  Assert.equal(seenCalls[0].url, RELEASES_API_URL);
  Assert.equal(seenCalls[0].init.headers.Accept, "application/vnd.github+json");
  Assert.equal(seenCalls[0].init.cache, "no-store");
  Assert.equal(resNew.ok, true);
  Assert.equal(resNew.updateAvailable, true);
  Assert.equal(resNew.latestVersion, "1.3.0");
  Assert.equal(resNew.dismissed, undefined);
  Assert.equal(prefs.getIntPref(UPDATE_LAST_CHECK_PREF, 0), now);

  // Immediately re-checking hits cooldown and skips fetch
  const resSkipped = await checkForUpdates({
    fetchImpl: mockFetchNew,
    currentVersion: "1.0.0",
    prefsBranch: prefs,
    nowSec: now + 60,
    ignoreAutomation: true,
  });
  Assert.deepEqual(resSkipped, { ok: true, skipped: true, updateAvailable: false });
  Assert.equal(seenCalls.length, 1, "Skipped check did not call fetch");

  // Dismissed version
  prefs.setStringPref(UPDATE_DISMISSED_TAG_PREF, "1.3.0");
  const resDismissed = await checkForUpdates({
    fetchImpl: mockFetchNew,
    currentVersion: "1.0.0",
    prefsBranch: prefs,
    nowSec: now + UPDATE_CHECK_INTERVAL_SEC + 10,
    ignoreAutomation: true,
  });
  Assert.equal(resDismissed.ok, true);
  Assert.equal(resDismissed.updateAvailable, true);
  Assert.equal(resDismissed.dismissed, true);

  // force=true bypasses dismissed flag
  const resForced = await checkForUpdates({
    fetchImpl: mockFetchNew,
    currentVersion: "1.0.0",
    prefsBranch: prefs,
    nowSec: now + UPDATE_CHECK_INTERVAL_SEC + 20,
    force: true,
  });
  Assert.equal(resForced.ok, true);
  Assert.equal(resForced.updateAvailable, true);
  Assert.equal(resForced.dismissed, undefined);

  // Up-to-date
  const resSame = await checkForUpdates({
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      async json() {
        return {
          tag_name: "v1.3.0",
          name: "Breeze 1.3.0",
          html_url: "https://github.com/ani-sh-arma/Breeze/releases/tag/v1.3.0",
        };
      },
    }),
    currentVersion: "1.3.0",
    prefsBranch: prefs,
    nowSec: now + UPDATE_CHECK_INTERVAL_SEC * 2,
    force: true,
  });
  Assert.equal(resSame.ok, true);
  Assert.equal(resSame.updateAvailable, false);

  // Network failure
  const resNetErr = await checkForUpdates({
    fetchImpl: async () => {
      throw new Error("offline");
    },
    currentVersion: "1.0.0",
    prefsBranch: prefs,
    nowSec: now + UPDATE_CHECK_INTERVAL_SEC * 3,
    force: true,
  });
  Assert.equal(resNetErr.ok, false);
  Assert.equal(resNetErr.updateAvailable, false);
  Assert.equal(resNetErr.error, "offline");
});

add_task(function test_update_banner_dom_actions_and_cleanup() {
  const prefs = makeMockPrefs();
  const win = makeMockWindow();

  Assert.equal(showUpdateBanner(win, { updateAvailable: false }, { prefsBranch: prefs }), false);
  Assert.equal(
    showUpdateBanner(
      win,
      {
        updateAvailable: true,
        latestVersion: "1.4.0",
        releaseUrl: "https://evil.example/fake",
      },
      { prefsBranch: prefs }
    ),
    true
  );

  const banner = win.document.getElementById("breeze-update-banner");
  Assert.ok(banner, "Banner created");
  Assert.equal(banner.className, "breeze-update-banner");
  Assert.equal(banner.getAttribute("role"), "status");
  Assert.equal(banner.getAttribute("aria-live"), "polite");
  Assert.equal(banner.children[0].textContent, "Breeze 1.4.0 is available");

  // Download sanitizes URL and opens via openTrustedLinkIn
  const downloadBtn = win.document.getElementById("breeze-update-download-btn");
  Assert.ok(downloadBtn);
  downloadBtn.dispatchEvent({ type: "click" });
  Assert.equal(win._openedLinks.length, 1);
  Assert.equal(win._openedLinks[0].url, RELEASES_PAGE_URL);
  Assert.equal(win._openedLinks[0].via, "openTrustedLinkIn");
  Assert.equal(win.document.getElementById("breeze-update-banner"), null);
  Assert.equal(win._winTarget._listenerCount("unload"), 0, "unload listener cleaned on dismiss");

  // Dismiss persists dismissed tag
  Assert.equal(
    showUpdateBanner(
      win,
      {
        updateAvailable: true,
        latestVersion: "1.5.0",
        releaseUrl: "https://github.com/ani-sh-arma/Breeze/releases/tag/v1.5.0",
      },
      { prefsBranch: prefs }
    ),
    true
  );
  const dismissBtn = win.document.getElementById("breeze-update-dismiss-btn");
  Assert.ok(dismissBtn);
  dismissBtn.dispatchEvent({ type: "click" });
  Assert.equal(prefs.getStringPref(UPDATE_DISMISSED_TAG_PREF, ""), "1.5.0");
  Assert.equal(win.document.getElementById("breeze-update-banner"), null);

  // gBrowser.addWebTab fallback + unload cleanup
  const winFallback = makeMockWindow({ useAddWebTab: true });
  Assert.equal(
    showUpdateBanner(
      winFallback,
      {
        updateAvailable: true,
        latestVersion: "1.6.0",
        releaseUrl: "https://github.com/ani-sh-arma/Breeze/releases/tag/v1.6.0",
      },
      { prefsBranch: prefs }
    ),
    true
  );
  winFallback.document.getElementById("breeze-update-download-btn").dispatchEvent({ type: "click" });
  Assert.equal(winFallback._openedLinks.length, 1);
  Assert.equal(winFallback._openedLinks[0].via, "addWebTab");
  Assert.equal(
    winFallback._openedLinks[0].url,
    "https://github.com/ani-sh-arma/Breeze/releases/tag/v1.6.0"
  );

  // Unload removes active banner cleanly
  Assert.equal(
    showUpdateBanner(
      winFallback,
      {
        updateAvailable: true,
        latestVersion: "1.7.0",
        releaseUrl: "https://github.com/ani-sh-arma/Breeze/releases/tag/v1.7.0",
      },
      { prefsBranch: prefs }
    ),
    true
  );
  winFallback.dispatchUnload();
  Assert.equal(winFallback.document.getElementById("breeze-update-banner"), null);
  dismissUpdateBanner(winFallback);
});
