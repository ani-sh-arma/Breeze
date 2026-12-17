/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { showToast, dismissToast, clearToasts } = ChromeUtils.importESModule(
  "resource:///modules/breeze/BreezeToast.sys.mjs"
);

const {
  INSPECTED_PERMISSIONS,
  getSitePermissionsSummary,
  isSiteCardOpen,
  closeSiteCard,
  openSiteCard,
  toggleSiteCard,
} = ChromeUtils.importESModule("resource:///modules/breeze/BreezeSiteCard.sys.mjs");

function makeMockElement(tagName = "div", id = "") {
  const attrs = new Map();
  const classes = new Set();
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
    set className(v) {
      classes.clear();
      for (const c of String(v || "").split(/\s+/).filter(Boolean)) {
        classes.add(c);
      }
    },
    get className() {
      return Array.from(classes).join(" ");
    },
    classList: {
      add: (...cs) => cs.forEach((c) => classes.add(c)),
      remove: (...cs) => cs.forEach((c) => classes.delete(c)),
      contains: (c) => classes.has(c),
    },
    parentNode: null,
    children,
    get firstChild() {
      return children[0] || null;
    },
    textContent: "",
    type: "",
    disabled: false,
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    hasAttribute: (k) => attrs.has(k),
    removeAttribute: (k) => attrs.delete(k),
    appendChild(child) {
      if (child.parentNode && child.parentNode !== el) {
        child.remove();
      }
      child.parentNode = el;
      children.push(child);
      return child;
    },
    replaceChildren(...next) {
      for (const c of children) {
        c.parentNode = null;
      }
      children.length = 0;
      for (const n of next) {
        el.appendChild(n);
      }
    },
    remove() {
      if (!el.parentNode) return;
      const idx = el.parentNode.children.indexOf(el);
      if (idx >= 0) {
        el.parentNode.children.splice(idx, 1);
      }
      el.parentNode = null;
    },
    contains(target) {
      let cur = target;
      while (cur) {
        if (cur === el) return true;
        cur = cur.parentNode || null;
      }
      return false;
    },
    addEventListener(type, fn, opts = {}) {
      if (opts?.signal?.aborted) return;
      if (!listeners.has(type)) {
        listeners.set(type, new Set());
      }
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

function findByAttr(node, attrName, attrVal) {
  if (node.getAttribute?.(attrName) === attrVal) return node;
  for (const child of node.children) {
    const hit = findByAttr(child, attrName, attrVal);
    if (hit) return hit;
  }
  return null;
}

function makeMockWindow(url = "https://example.com/articles/1") {
  const root = makeMockElement("html");
  root.setAttribute("breeze-look", "dark");

  const indicator = makeMockElement("button", "breeze-shield-indicator");
  indicator.setAttribute("aria-haspopup", "dialog");
  indicator.setAttribute("aria-expanded", "false");
  root.appendChild(indicator);

  const tabContainer = makeMockElement("tabs", "tabbrowser-tabs");
  const winTarget = makeMockElement("window");
  const selectedBrowser = {
    currentURI: { spec: url },
    focus() {},
  };
  const selectedTab = makeMockElement("tab");
  selectedTab.linkedBrowser = selectedBrowser;

  let nextTimerId = 1;
  const timers = new Map();
  const openedUris = [];
  const pageInfoCalls = [];

  const win = {
    closed: false,
    document: {
      documentElement: root,
      createElement: (tag) => makeMockElement(tag),
      createElementNS: (_ns, tag) => makeMockElement(tag),
      getElementById: (id) => findById(root, id),
    },
    gBrowser: {
      tabs: [selectedTab],
      selectedTab,
      selectedBrowser,
      tabContainer,
      addTrustedTab: (uri) => {
        openedUris.push(uri);
        return { linkedBrowser: { currentURI: { spec: uri } } };
      },
    },
    BrowserCommands: {
      pageInfo: (doc, initialTab) => pageInfoCalls.push({ doc, initialTab }),
    },
    switchToTabHavingURI: (uri, openNew) => openedUris.push({ uri, openNew }),
    setTimeout: (fn, ms) => {
      const id = nextTimerId++;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimeout: (id) => {
      timers.delete(id);
    },
    addEventListener: (type, fn, opts) => winTarget.addEventListener(type, fn, opts),
    dispatchWinEvent: (ev) => winTarget.dispatchEvent(ev),
    dispatchUnload: () => {
      winTarget.dispatchEvent({ type: "unload", target: win });
      win.closed = true;
    },
    _timers: timers,
    _openedUris: openedUris,
    _pageInfoCalls: pageInfoCalls,
  };
  return win;
}

add_task(function test_breeze_toast_lifecycle_and_prefs() {
  const win = makeMockWindow();

  Assert.equal(showToast(win, "   "), false, "Empty toast message rejected");
  Assert.equal(showToast(null, "Hello"), false, "Missing window rejected");

  Services.prefs.setBoolPref("breeze.ui.showToasts", false);
  Assert.equal(showToast(win, "Suppressed"), false, "Disabled showToasts suppresses toast");
  Assert.equal(win.document.getElementById("breeze-toast-container"), null);

  Services.prefs.setBoolPref("breeze.ui.showToasts", true);
  Assert.equal(
    showToast(win, "Shield paused on example.com", { tone: "bogus", durationMs: 100 }),
    true,
    "Toast displayed"
  );

  const container = win.document.getElementById("breeze-toast-container");
  const pill = win.document.getElementById("breeze-toast-pill");
  Assert.ok(container, "Toast container created");
  Assert.equal(container.getAttribute("role"), "status");
  Assert.equal(container.getAttribute("aria-live"), "polite");
  Assert.ok(pill, "Toast pill created");
  Assert.equal(pill.textContent, "Shield paused on example.com");
  Assert.equal(pill.getAttribute("data-tone"), "info", "Unknown tone normalizes to info");
  Assert.equal(win._timers.size, 1, "Single timer scheduled");
  const firstTimer = Array.from(win._timers.values())[0];
  Assert.equal(firstTimer.ms, 800, "Duration clamped to minimum 800ms");

  Assert.equal(
    showToast(win, "Dusk enabled", { tone: "success", durationMs: 99999 }),
    true,
    "Second toast replaces first"
  );
  Assert.equal(win._timers.size, 1, "Previous timer cleared and replaced");
  Assert.equal(Array.from(win._timers.values())[0].ms, 8000, "Duration clamped to maximum 8000ms");
  Assert.equal(pill.textContent, "Dusk enabled");
  Assert.equal(pill.getAttribute("data-tone"), "success");

  // Simulate timer firing
  const timerEntry = Array.from(win._timers.values())[0];
  win._timers.clear();
  timerEntry.fn();
  Assert.equal(win.document.getElementById("breeze-toast-container"), null, "Toast dismissed on timeout");

  // Clear via clearToasts / unload
  Assert.equal(showToast(win, "Keep awake", { tone: "warn" }), true);
  Assert.equal(win.document.getElementById("breeze-toast-pill")?.getAttribute("data-tone"), "warn");
  clearToasts(win);
  Assert.equal(win.document.getElementById("breeze-toast-container"), null, "clearToasts removes container");
  Assert.equal(win._timers.size, 0, "clearToasts cancels active timer");

  Assert.equal(showToast(win, "Before unload"), true);
  win.dispatchUnload();
  Assert.equal(win.document.getElementById("breeze-toast-container"), null, "unload removes toast");
  Assert.equal(win._timers.size, 0, "unload cancels toast timer");

  dismissToast(win);
  Services.prefs.clearUserPref("breeze.ui.showToasts");
});

add_task(function test_site_permissions_summary() {
  Assert.equal(INSPECTED_PERMISSIONS.length, 5, "Five inspected permission types defined");

  const mockPerms = {
    ALLOW_ACTION: 1,
    DENY_ACTION: 2,
    UNKNOWN_ACTION: 0,
    testExactPermissionFromPrincipal(_principal, type) {
      if (type === "camera") return 1;
      if (type === "desktop-notification") return 2;
      return 0;
    },
  };
  const mockSsm = {
    createContentPrincipal: (uri) => ({ uri }),
  };
  const mockIo = {
    newURI: (spec) => ({ spec }),
  };

  Assert.deepEqual(
    getSitePermissionsSummary("about:preferences", mockPerms, mockSsm, mockIo),
    [],
    "Internal about: URLs return empty permissions"
  );
  Assert.deepEqual(
    getSitePermissionsSummary("chrome://browser/content/browser.xhtml", mockPerms, mockSsm, mockIo),
    [],
    "chrome: URLs return empty permissions"
  );
  Assert.deepEqual(
    getSitePermissionsSummary("not a url", mockPerms, mockSsm, mockIo),
    [],
    "Malformed URLs return empty permissions"
  );

  const summary = getSitePermissionsSummary("https://example.com/meet", mockPerms, mockSsm, mockIo);
  Assert.deepEqual(summary, [
    { type: "camera", label: "Camera", state: "Allowed" },
    { type: "desktop-notification", label: "Notifications", state: "Blocked" },
  ]);
});

add_task(function test_site_card_open_toggle_actions_and_cleanup() {
  Services.prefs.clearUserPref("breeze.shield.pausedHosts");
  Services.prefs.clearUserPref("breeze.sleep.keepAwakeHosts");
  Services.prefs.clearUserPref("breeze.curtain.rules");

  const win = makeMockWindow("https://www.Example.COM/page");
  Assert.equal(isSiteCardOpen(win), false);

  Assert.equal(toggleSiteCard(win), true, "toggleSiteCard opens card");
  Assert.equal(isSiteCardOpen(win), true);
  Assert.equal(
    win.document.getElementById("breeze-shield-indicator").getAttribute("aria-expanded"),
    "true"
  );

  const card = win.document.getElementById("breeze-site-card");
  Assert.ok(card, "Site card element attached");
  Assert.equal(card.getAttribute("role"), "dialog");
  Assert.ok(
    findByAttr(card, "data-control", "shield"),
    "Shield control row rendered"
  );
  Assert.ok(
    findByAttr(card, "data-control", "dusk"),
    "Dusk control row rendered"
  );
  Assert.ok(
    findByAttr(card, "data-control", "curtain"),
    "Curtain control row rendered"
  );
  Assert.ok(
    findByAttr(card, "data-control", "keep-awake"),
    "Keep Awake control row rendered"
  );
  Assert.ok(
    findByAttr(card, "data-control", "permissions"),
    "Permissions control row rendered"
  );

  // Clicking Shield button pauses shield and triggers toast
  const shieldBtn = win.document.getElementById("breeze-site-card-shield-btn");
  Assert.ok(shieldBtn && !shieldBtn.disabled);
  shieldBtn.dispatchEvent({ type: "click" });
  Assert.ok(
    Services.prefs.getStringPref("breeze.shield.pausedHosts", "").includes("example.com"),
    "Shield button paused example.com"
  );
  Assert.ok(
    win.document.getElementById("breeze-toast-pill")?.textContent.includes("Shield paused"),
    "Shield toggle displayed toast"
  );

  // Clicking Keep Awake button keeps site awake and triggers toast
  const awakeBtn = win.document.getElementById("breeze-site-card-awake-btn");
  Assert.ok(awakeBtn && !awakeBtn.disabled);
  awakeBtn.dispatchEvent({ type: "click" });
  Assert.ok(
    Services.prefs.getStringPref("breeze.sleep.keepAwakeHosts", "").includes("example.com"),
    "Keep Awake button added example.com"
  );
  Assert.ok(
    win.document.getElementById("breeze-toast-pill")?.textContent.includes("kept awake"),
    "Keep Awake toggle displayed toast"
  );

  // Clicking inside card or indicator does NOT close
  const liveShieldBtn = win.document.getElementById("breeze-site-card-shield-btn");
  win.dispatchWinEvent({ type: "mousedown", target: liveShieldBtn });
  Assert.equal(isSiteCardOpen(win), true, "Inside mousedown keeps card open");
  win.dispatchWinEvent({
    type: "mousedown",
    target: win.document.getElementById("breeze-shield-indicator"),
  });
  Assert.equal(isSiteCardOpen(win), true, "Indicator mousedown keeps card open");

  // Outside mousedown closes
  win.dispatchWinEvent({ type: "mousedown", target: win.document.documentElement });
  Assert.equal(isSiteCardOpen(win), false, "Outside mousedown closes card");
  Assert.equal(
    win.document.getElementById("breeze-shield-indicator").getAttribute("aria-expanded"),
    "false"
  );

  // Escape closes
  Assert.equal(openSiteCard(win), true);
  win.dispatchWinEvent({ type: "keydown", key: "Escape", preventDefault() {}, stopPropagation() {} });
  Assert.equal(isSiteCardOpen(win), false, "Escape closes card");

  // TabSelect closes
  Assert.equal(openSiteCard(win), true);
  win.gBrowser.tabContainer.dispatchEvent({ type: "TabSelect" });
  Assert.equal(isSiteCardOpen(win), false, "TabSelect closes card");

  // Permissions Manage closes & opens pageInfo permTab
  Assert.equal(openSiteCard(win), true);
  win.document.getElementById("breeze-site-card-perms-btn").dispatchEvent({ type: "click" });
  Assert.equal(isSiteCardOpen(win), false, "Manage permissions closes card");
  Assert.equal(win._pageInfoCalls.length, 1);
  Assert.equal(win._pageInfoCalls[0].initialTab, "permTab");

  // Breeze Settings button closes & opens settings URI
  Assert.equal(openSiteCard(win), true);
  win.document.getElementById("breeze-site-card-settings-btn").dispatchEvent({ type: "click" });
  Assert.equal(isSiteCardOpen(win), false, "Breeze Settings button closes card");
  Assert.equal(win._openedUris.length, 1);

  // Internal page disables site-specific controls
  const internalWin = makeMockWindow("about:config");
  Assert.equal(openSiteCard(internalWin), true);
  Assert.equal(internalWin.document.getElementById("breeze-site-card-shield-btn").disabled, true);
  Assert.equal(internalWin.document.getElementById("breeze-site-card-dusk-btn").disabled, true);
  Assert.equal(internalWin.document.getElementById("breeze-site-card-curtain-hide-btn").disabled, true);
  Assert.equal(internalWin.document.getElementById("breeze-site-card-awake-btn").disabled, true);

  internalWin.dispatchUnload();
  Assert.equal(isSiteCardOpen(internalWin), false, "Unload closes site card");

  dismissToast(win);
  closeSiteCard(win);
  Services.prefs.clearUserPref("breeze.shield.pausedHosts");
  Services.prefs.clearUserPref("breeze.sleep.keepAwakeHosts");
  Services.prefs.clearUserPref("breeze.curtain.rules");
});
