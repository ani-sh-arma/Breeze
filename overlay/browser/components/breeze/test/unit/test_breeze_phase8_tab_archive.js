/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const {
  TAB_ARCHIVE_PREF,
  MAX_ARCHIVED_TABS,
  MAX_TITLE_LEN,
  MAX_URL_LEN,
  normalizeArchivedEntry,
  parseArchivedTabs,
  loadArchivedTabs,
  saveArchivedTabs,
  archiveTabRecord,
  archiveExpiredTab,
  restoreArchivedTab,
  removeArchivedTab,
  clearArchivedTabs,
} = ChromeUtils.importESModule(
  "resource:///modules/breeze/BreezeTabArchive.sys.mjs"
);

const { sweepWindowTabs } = ChromeUtils.importESModule(
  "resource:///modules/breeze/BreezeTabSleep.sys.mjs"
);

function makeMemoryPrefs(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getStringPref(key, fallback = "") {
      return store.has(key) ? String(store.get(key)) : fallback;
    },
    setStringPref(key, val) {
      store.set(key, String(val));
    },
    clearUserPref(key) {
      store.delete(key);
    },
  };
}

function makeMockTab(url, { label = "", spaceId = "", pinned = false } = {}) {
  const attrs = new Map();
  if (spaceId) attrs.set("breeze-space-id", spaceId);
  return {
    label,
    pinned,
    closing: false,
    linkedPanel: "panel-1",
    linkedBrowser: {
      currentURI: { spec: url },
      hasBeforeUnload: false,
    },
    soundPlaying: false,
    muted: false,
    group: null,
    splitview: null,
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    setAttribute: (k, v) => attrs.set(k, String(v)),
    hasAttribute: (k) => attrs.has(k),
    removeAttribute: (k) => attrs.delete(k),
  };
}

registerCleanupFunction(() => {
  Services.prefs.clearUserPref(TAB_ARCHIVE_PREF);
});

add_task(function test_archive_constants_and_normalize() {
  Assert.equal(TAB_ARCHIVE_PREF, "breeze.sleep.archivedTabs");
  Assert.equal(MAX_ARCHIVED_TABS, 50);
  Assert.equal(MAX_TITLE_LEN, 120);
  Assert.equal(MAX_URL_LEN, 2048);

  const valid = normalizeArchivedEntry({
    url: "https://www.Example.COM/article?id=1",
    title: "  " + "A".repeat(150) + "  ",
    spaceId: "  work-space  ",
    archivedAt: 1_700_000_000_500.9,
  });
  Assert.ok(valid, "Valid https URL accepted");
  Assert.equal(valid.url, "https://www.example.com/article?id=1");
  Assert.equal(valid.host, "example.com");
  Assert.equal(valid.title.length, MAX_TITLE_LEN);
  Assert.equal(valid.spaceId, "work-space");
  Assert.equal(valid.archivedAt, 1_700_000_000_500);

  const fallbackTitle = normalizeArchivedEntry({
    url: "http://www.com/path",
    title: "   ",
    spaceId: "s".repeat(100),
    archivedAt: -5,
  });
  Assert.ok(fallbackTitle, "http URL accepted");
  Assert.equal(fallbackTitle.host, "www.com");
  Assert.equal(fallbackTitle.title, "www.com");
  Assert.equal(fallbackTitle.spaceId.length, 64);
  Assert.ok(Number.isInteger(fallbackTitle.archivedAt) && fallbackTitle.archivedAt > 0);

  for (const badUrl of [
    "",
    "   ",
    "about:preferences",
    "chrome://browser/content/browser.xhtml",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "data:text/html,<h1>hi</h1>",
    "not a url",
    "https://example.com/bad\npath",
    "https://example.com/bad\u0000path",
    "https://example.com/bad\u007fpath",
    "https://example.com/" + "a".repeat(MAX_URL_LEN),
  ]) {
    Assert.equal(
      normalizeArchivedEntry({ url: badUrl, title: "Bad" }),
      null,
      `Rejected invalid URL: ${JSON.stringify(badUrl.slice(0, 40))}`
    );
  }
});

add_task(function test_dedup_sort_and_max_cap() {
  const prefs = makeMemoryPrefs();

  const parsedBad = parseArchivedTabs("{not-json");
  Assert.deepEqual(parsedBad, []);

  const parsed = parseArchivedTabs([
    { url: "https://a.example/1", title: "Old A", archivedAt: 1000 },
    { url: "https://b.example/2", title: "B", archivedAt: 3000 },
    { url: "https://a.example/1", title: "New A", archivedAt: 5000 },
    { url: "javascript:void(0)", title: "Ignored", archivedAt: 9999 },
  ]);
  Assert.equal(parsed.length, 2);
  Assert.equal(parsed[0].url, "https://a.example/1");
  Assert.equal(parsed[0].title, "New A");
  Assert.equal(parsed[1].url, "https://b.example/2");

  // Push 60 distinct entries and ensure MAX_ARCHIVED_TABS cap holds
  for (let i = 1; i <= 60; i++) {
    const res = archiveTabRecord(
      {
        url: `https://example.com/page-${i}`,
        title: `Page ${i}`,
        spaceId: "default",
        archivedAt: 10_000 + i,
      },
      { prefsBranch: prefs }
    );
    Assert.equal(res.archived, true);
  }
  const loaded = loadArchivedTabs(prefs);
  Assert.equal(loaded.length, MAX_ARCHIVED_TABS);
  Assert.equal(loaded[0].url, "https://example.com/page-60");
  Assert.equal(loaded[MAX_ARCHIVED_TABS - 1].url, "https://example.com/page-11");

  // Equal timestamp re-archive prefers the newly prepended record
  const tieRes = archiveTabRecord(
    {
      url: "https://example.com/page-60",
      title: "Updated Page 60",
      spaceId: "work",
      archivedAt: 10_060,
    },
    { prefsBranch: prefs }
  );
  Assert.equal(tieRes.archived, true);
  Assert.equal(loadArchivedTabs(prefs)[0].title, "Updated Page 60");
  Assert.equal(loadArchivedTabs(prefs)[0].spaceId, "work");
});

add_task(function test_private_browsing_and_invalid_record_refusal() {
  const prefs = makeMemoryPrefs();

  const privRes = archiveTabRecord(
    { url: "https://secret.example/login", title: "Secret", archivedAt: 1234 },
    { prefsBranch: prefs, isPrivate: true }
  );
  Assert.equal(privRes.archived, false);
  Assert.equal(privRes.reason, "private");
  Assert.equal(loadArchivedTabs(prefs).length, 0);

  const badRes = archiveTabRecord(
    { url: "about:config", title: "Config", archivedAt: 1234 },
    { prefsBranch: prefs }
  );
  Assert.equal(badRes.archived, false);
  Assert.equal(badRes.reason, "invalid-url");
  Assert.equal(loadArchivedTabs(prefs).length, 0);

  const tab = makeMockTab("https://example.org/doc", { label: "Doc", spaceId: "research" });
  const privateWin = {
    isChromeWindow: true,
    docShell: {
      QueryInterface: () => ({ usePrivateBrowsing: true }),
    },
  };
  const privateTabRes = archiveExpiredTab(privateWin, tab, { prefsBranch: prefs, nowMs: 42_000 });
  Assert.equal(privateTabRes.archived, false);
  Assert.equal(privateTabRes.reason, "private");
  Assert.equal(loadArchivedTabs(prefs).length, 0);

  const directRes = archiveExpiredTab({}, tab, { prefsBranch: prefs, nowMs: 42_000 });
  Assert.equal(directRes.archived, true);
  Assert.equal(directRes.entry.title, "Doc");
  Assert.equal(directRes.entry.spaceId, "research");
  Assert.equal(directRes.entry.archivedAt, 42_000);
});

add_task(function test_sweep_archives_expired_tab() {
  Services.prefs.clearUserPref(TAB_ARCHIVE_PREF);

  const activeTab = makeMockTab("https://active.example/", { label: "Active", spaceId: "default" });
  const staleTab = makeMockTab("https://stale.example/read", { label: "Stale Read", spaceId: "default" });
  const removedTabs = [];
  const win = {
    gBrowser: {
      tabs: [activeTab, staleTab],
      selectedTab: activeTab,
      discardBrowser: () => false,
      removeTab(tab) {
        removedTabs.push(tab);
        const idx = win.gBrowser.tabs.indexOf(tab);
        if (idx >= 0) win.gBrowser.tabs.splice(idx, 1);
      },
    },
  };

  const t0 = 1_700_000_000_000;
  const policy = {
    pace: "never",
    dimSleepingTabs: true,
    lazyBackgroundTabs: true,
    tabLifeHours: 2,
    keepAwakeHosts: [],
    protectPinned: true,
  };

  const initial = sweepWindowTabs(win, { nowMs: t0, policy });
  Assert.equal(initial.expired, 0);
  Assert.equal(initial.archived, 0);

  const afterExpiry = sweepWindowTabs(win, { nowMs: t0 + 3 * 3_600_000, policy });
  Assert.equal(afterExpiry.checked, 2);
  Assert.equal(afterExpiry.expired, 1);
  Assert.equal(afterExpiry.archived, 1);
  Assert.equal(removedTabs.length, 1);
  Assert.equal(removedTabs[0], staleTab);

  const archived = loadArchivedTabs();
  Assert.equal(archived.length, 1);
  Assert.equal(archived[0].url, "https://stale.example/read");
  Assert.equal(archived[0].title, "Stale Read");
  Assert.equal(archived[0].spaceId, "default");
});

add_task(function test_restore_remove_and_clear() {
  const prefs = makeMemoryPrefs();
  saveArchivedTabs(
    [
      { url: "https://one.example/", title: "One", spaceId: "work", archivedAt: 3000 },
      { url: "https://two.example/", title: "Two", spaceId: "personal", archivedAt: 2000 },
      { url: "https://three.example/", title: "Three", spaceId: "", archivedAt: 1000 },
    ],
    prefs
  );

  const opened = [];
  const win = {
    gBrowser: {
      selectedTab: null,
      addWebTab(url, opts) {
        const tab = makeMockTab(url);
        opened.push({ method: "addWebTab", url, opts, tab });
        return tab;
      },
    },
  };

  // Restore by index (0 -> One)
  const resIdx = restoreArchivedTab(win, 0, { prefsBranch: prefs });
  Assert.equal(resIdx.restored, true);
  Assert.equal(resIdx.entry.url, "https://one.example/");
  Assert.equal(opened.length, 1);
  Assert.equal(opened[0].opts.triggeringPrincipal.isNullPrincipal, true, "Must use NullPrincipal");
  Assert.equal(opened[0].opts.triggeringPrincipal.isSystemPrincipal, false, "Must never use SystemPrincipal");
  Assert.equal(resIdx.tab.getAttribute("breeze-space-id"), "work");
  Assert.equal(win.gBrowser.selectedTab, resIdx.tab);
  Assert.equal(loadArchivedTabs(prefs).length, 2);

  // Restore by exact URL using addTab fallback
  const fallbackWin = {
    gBrowser: {
      selectedTab: null,
      addTab(url, opts) {
        const tab = makeMockTab(url);
        opened.push({ method: "addTab", url, opts, tab });
        return tab;
      },
    },
  };
  const resUrl = restoreArchivedTab(fallbackWin, "https://two.example/", { prefsBranch: prefs });
  Assert.equal(resUrl.restored, true);
  Assert.equal(opened[1].method, "addTab");
  Assert.equal(opened[1].opts.triggeringPrincipal.isNullPrincipal, true);
  Assert.equal(resUrl.tab.getAttribute("breeze-space-id"), "personal");
  Assert.equal(fallbackWin.gBrowser.selectedTab, resUrl.tab);
  Assert.equal(loadArchivedTabs(prefs).length, 1);

  // Missing index / URL / gBrowser
  Assert.equal(restoreArchivedTab(win, 99, { prefsBranch: prefs }).restored, false);
  Assert.equal(restoreArchivedTab(win, "https://missing.example/", { prefsBranch: prefs }).restored, false);
  Assert.equal(restoreArchivedTab(null, 0, { prefsBranch: prefs }).restored, false);

  // removeArchivedTab & clearArchivedTabs
  Assert.equal(removeArchivedTab("https://missing.example/", prefs).removed, false);
  const removed = removeArchivedTab(0, prefs);
  Assert.equal(removed.removed, true);
  Assert.equal(removed.entry.url, "https://three.example/");
  Assert.equal(removed.count, 0);

  saveArchivedTabs([{ url: "https://keep.example/", title: "Keep", archivedAt: 500 }], prefs);
  Assert.equal(loadArchivedTabs(prefs).length, 1);
  clearArchivedTabs(prefs);
  Assert.equal(loadArchivedTabs(prefs).length, 0);
});
