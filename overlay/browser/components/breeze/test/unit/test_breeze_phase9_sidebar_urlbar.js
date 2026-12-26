/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const {
  formatSidebarUrlLabel,
  updateSidebarUrlBar,
  attachSidebarUrlBarController,
  detachSidebarUrlBarController,
} = ChromeUtils.importESModule("resource:///modules/breeze/BreezeSidebarUrlBar.sys.mjs");

const TEST_PREFS = [
  "breeze.ui.compactToolbar",
  "breeze.shield.enabled",
  "breeze.shield.pausedHosts",
];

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
    prepend(...nodes) {
      for (let i = nodes.length - 1; i >= 0; i--) {
        const node = nodes[i];
        if (node.parentNode && node.parentNode !== el) {
          node.remove();
        }
        node.parentNode = el;
        children.unshift(node);
      }
    },
    insertBefore(newNode, refNode) {
      if (newNode.parentNode && newNode.parentNode !== el) {
        newNode.remove();
      }
      newNode.parentNode = el;
      const idx = refNode ? children.indexOf(refNode) : -1;
      if (idx >= 0) {
        children.splice(idx, 0, newNode);
      } else {
        children.push(newNode);
      }
      return newNode;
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
    querySelector(selector) {
      if (selector.startsWith(".")) {
        const cls = selector.slice(1);
        for (const child of children) {
          if (child.classList.contains(cls)) return child;
          const hit = child.querySelector?.(selector);
          if (hit) return hit;
        }
        return null;
      }
      if (selector.startsWith("#")) {
        return findById(el, selector.slice(1));
      }
      return null;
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
    listenerCount(type) {
      if (type) return listeners.get(type)?.size || 0;
      let total = 0;
      for (const set of listeners.values()) {
        total += set.size;
      }
      return total;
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

function makeMockWindow(url = "https://www.github.com/ani-sh-arma/Breeze") {
  const root = makeMockElement("html");
  const sidebarContainer = makeMockElement("vbox", "sidebar-container");
  const spaceHeader = makeMockElement("div", "breeze-space-header");
  sidebarContainer.appendChild(spaceHeader);
  root.appendChild(sidebarContainer);

  const toolbox = makeMockElement("toolbox", "navigator-toolbox");
  const urlbar = makeMockElement("hbox", "urlbar");
  const urlbarInput = makeMockElement("input", "urlbar-input");
  urlbar.appendChild(urlbarInput);
  toolbox.appendChild(urlbar);
  root.appendChild(toolbox);

  const tabContainer = makeMockElement("tabs", "tabbrowser-tabs");
  const winTarget = makeMockElement("window");
  const selectedBrowser = {
    currentURI: { spec: url },
    contentTitle: "",
  };
  const selectedTab = makeMockElement("tab");
  selectedTab.linkedBrowser = selectedBrowser;
  selectedTab.label = "";

  const progressListeners = new Set();
  const cmdCalls = [];
  const winCalls = [];
  let focusCalls = 0;
  let selectCalls = 0;

  const STATE_NORMAL = 3;
  const STATE_MAXIMIZED = 1;

  const win = {
    closed: false,
    STATE_MAXIMIZED,
    windowState: STATE_NORMAL,
    minimize: () => winCalls.push("minimize"),
    maximize: () => {
      winCalls.push("maximize");
      win.windowState = STATE_MAXIMIZED;
    },
    restore: () => {
      winCalls.push("restore");
      win.windowState = STATE_NORMAL;
    },
    close: () => winCalls.push("close"),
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
      get currentURI() {
        return selectedBrowser.currentURI;
      },
      tabContainer,
      canGoBack: false,
      canGoForward: false,
      addProgressListener: (listener) => progressListeners.add(listener),
      removeProgressListener: (listener) => progressListeners.delete(listener),
      goBack: () => cmdCalls.push("gBrowser.goBack"),
      goForward: () => cmdCalls.push("gBrowser.goForward"),
      reload: () => cmdCalls.push("gBrowser.reload"),
    },
    gURLBar: {
      inputField: urlbarInput,
      focus: () => {
        focusCalls++;
      },
      select: () => {
        selectCalls++;
      },
    },
    BrowserCommands: {
      back: () => cmdCalls.push("BrowserCommands.back"),
      forward: () => cmdCalls.push("BrowserCommands.forward"),
      reload: () => cmdCalls.push("BrowserCommands.reload"),
      tryToCloseWindow: () => winCalls.push("tryToCloseWindow"),
    },
    addEventListener: (type, fn, opts) => winTarget.addEventListener(type, fn, opts),
    dispatchWinEvent: (ev) => winTarget.dispatchEvent(ev),
    dispatchUnload: () => {
      winTarget.dispatchEvent({ type: "unload", target: win });
      win.closed = true;
    },
    _sidebarContainer: sidebarContainer,
    _spaceHeader: spaceHeader,
    _tabContainer: tabContainer,
    _winTarget: winTarget,
    _progressListeners: progressListeners,
    _cmdCalls: cmdCalls,
    _winCalls: winCalls,
    get _focusCalls() {
      return focusCalls;
    },
    get _selectCalls() {
      return selectCalls;
    },
  };
  return win;
}

function resetTestPrefs() {
  for (const pref of TEST_PREFS) {
    Services.prefs.clearUserPref(pref);
  }
}

function clickEl(el) {
  el.dispatchEvent({
    type: "click",
    preventDefault() {},
    stopPropagation() {},
  });
}

add_task(async function test_format_sidebar_url_label() {
  for (const emptySpec of [
    "",
    "   ",
    "about:newtab",
    "about:home",
    "about:blank",
    "about:privatebrowsing",
  ]) {
    const res = formatSidebarUrlLabel(emptySpec);
    equal(res.label, "Search or enter address");
    equal(res.isPlaceholder, true);
    equal(res.isSecure, false);
    equal(res.host, "");
    equal(res.fullUrl, "");
  }

  const settings = formatSidebarUrlLabel("about:breeze");
  equal(settings.label, "Breeze Settings");
  equal(settings.isPlaceholder, false);
  equal(settings.isSecure, true);
  equal(settings.host, "about:breeze");
  equal(settings.fullUrl, "about:breeze");

  const settingsFallback = formatSidebarUrlLabel(
    "chrome://breeze/content/breeze-preferences.xhtml"
  );
  equal(settingsFallback.label, "Breeze Settings");
  equal(settingsFallback.isSecure, true);
  equal(settingsFallback.host, "about:breeze");

  const welcome = formatSidebarUrlLabel("about:breeze-welcome");
  equal(welcome.label, "Welcome to Breeze");
  equal(welcome.isPlaceholder, false);
  equal(welcome.isSecure, true);
  equal(welcome.host, "about:breeze-welcome");

  const welcomeFallback = formatSidebarUrlLabel(
    "chrome://breeze/content/breeze-welcome.xhtml"
  );
  equal(welcomeFallback.label, "Welcome to Breeze");
  equal(welcomeFallback.isSecure, true);
  equal(welcomeFallback.host, "about:breeze-welcome");

  const gh = formatSidebarUrlLabel("https://www.github.com/ani-sh-arma/Breeze");
  equal(gh.label, "github.com");
  equal(gh.isPlaceholder, false);
  equal(gh.isSecure, true);
  equal(gh.host, "github.com");
  equal(gh.fullUrl, "https://www.github.com/ani-sh-arma/Breeze");

  // Two-label www.com must NOT strip www.
  const wwwCom = formatSidebarUrlLabel("https://www.com/");
  equal(wwwCom.label, "www.com");
  equal(wwwCom.host, "www.com");
  equal(wwwCom.isSecure, true);

  const httpUrl = formatSidebarUrlLabel("http://example.org/path");
  equal(httpUrl.label, "example.org");
  equal(httpUrl.host, "example.org");
  equal(httpUrl.pathHint, "/path");
  equal(httpUrl.isSecure, false);
  equal(httpUrl.isInsecure, true);
  equal(httpUrl.isPlaceholder, false);
  equal(httpUrl.fullUrl, "http://example.org/path");

  // Non-default port preserved (critical for local web dev!)
  const localDev = formatSidebarUrlLabel("http://localhost:3000/dashboard");
  equal(localDev.label, "localhost:3000");
  equal(localDev.host, "localhost:3000");
  equal(localDev.pathHint, "/dashboard");
  equal(localDev.isInsecure, false);

  const malformed = formatSidebarUrlLabel("://not-a-valid-url");
  equal(malformed.label, "://not-a-valid-url");
  equal(malformed.isPlaceholder, false);
  equal(malformed.isSecure, false);
  equal(malformed.host, "");
  equal(malformed.fullUrl, "://not-a-valid-url");

  const aboutConfig = formatSidebarUrlLabel("about:config", "Advanced Preferences");
  equal(aboutConfig.label, "Advanced Preferences");
  equal(aboutConfig.isPlaceholder, false);
  equal(aboutConfig.isSecure, false);
});

add_task(async function test_attach_update_click_and_detach() {
  resetTestPrefs();
  Services.prefs.setBoolPref("breeze.shield.enabled", true);
  Services.prefs.setStringPref("breeze.shield.pausedHosts", "");
  Services.prefs.setBoolPref("breeze.ui.compactToolbar", false);

  const win = makeMockWindow("https://www.github.com/ani-sh-arma/Breeze");
  attachSidebarUrlBarController(win);

  // Prepended as the very first child of #sidebar-container (above #breeze-space-header)
  const bar = win.document.getElementById("breeze-sidebar-urlbar");
  ok(Boolean(bar), "Sidebar URL bar should be mounted");
  equal(
    win._sidebarContainer.children[0],
    bar,
    "Sidebar URL bar should be prepended above #breeze-space-header"
  );
  equal(win._sidebarContainer.children[1], win._spaceHeader);

  // Sidebar URL bar no longer renders inline window controls row
  equal(
    bar.querySelector(".breeze-sb-window-row"),
    null,
    "Sidebar URL bar should not contain .breeze-sb-window-row"
  );
  equal(
    win.document.getElementById("breeze-sb-win-min"),
    null,
    "Sidebar URL bar should not contain #breeze-sb-win-min"
  );
  equal(
    win.document.getElementById("breeze-sb-win-max"),
    null,
    "Sidebar URL bar should not contain #breeze-sb-win-max"
  );
  equal(
    win.document.getElementById("breeze-sb-win-close"),
    null,
    "Sidebar URL bar should not contain #breeze-sb-win-close"
  );

  // Zen-style top hover window bar mounts directly on documentElement
  const topBar = win.document.getElementById("breeze-top-window-bar");
  ok(Boolean(topBar), "Top hover window bar should be mounted");
  equal(
    topBar.parentNode,
    win.document.documentElement,
    "Top hover window bar should mount directly on documentElement"
  );

  const topTitle = win.document.getElementById("breeze-top-bar-title");
  ok(Boolean(topTitle), "Top hover window bar title should exist");
  equal(topTitle.textContent, "Breeze", "Empty tab title falls back to Breeze");

  // Title syncs from active tab contentTitle / label
  win.gBrowser.selectedBrowser.contentTitle = "Breeze Browser Repo";
  updateSidebarUrlBar(win);
  equal(topTitle.textContent, "Breeze Browser Repo");

  win.gBrowser.selectedBrowser.contentTitle = "   ";
  win.gBrowser.selectedTab.label = "Tab Fallback Label";
  updateSidebarUrlBar(win);
  equal(topTitle.textContent, "Tab Fallback Label");

  // Top bar window controls wire minimize, maximize/restore, and tryToCloseWindow
  const topMinBtn = win.document.getElementById("breeze-top-win-min");
  const topMaxBtn = win.document.getElementById("breeze-top-win-max");
  const topCloseBtn = win.document.getElementById("breeze-top-win-close");
  ok(Boolean(topMinBtn), "Top minimize button mounted");
  ok(Boolean(topMaxBtn), "Top maximize button mounted");
  ok(Boolean(topCloseBtn), "Top close button mounted");

  clickEl(topMinBtn);
  clickEl(topMaxBtn);
  clickEl(topMaxBtn);
  clickEl(topCloseBtn);
  deepEqual(win._winCalls, [
    "minimize",
    "maximize",
    "restore",
    "tryToCloseWindow",
  ]);

  // Fallback to win.close() when BrowserCommands.tryToCloseWindow is absent
  const savedTryClose = win.BrowserCommands.tryToCloseWindow;
  delete win.BrowserCommands.tryToCloseWindow;
  clickEl(topCloseBtn);
  equal(win._winCalls[win._winCalls.length - 1], "close");
  win.BrowserCommands.tryToCloseWindow = savedTryClose;

  // Initial URL pill sync
  const label = win.document.getElementById("breeze-sidebar-url-label");
  const trigger = win.document.getElementById("breeze-sidebar-url-trigger");
  equal(label.textContent, "github.com");
  equal(trigger.getAttribute("data-placeholder"), "false");
  equal(trigger.getAttribute("data-secure"), "true");

  // Back/Forward disabled states sync
  const backBtn = win.document.getElementById("breeze-sb-back");
  const fwdBtn = win.document.getElementById("breeze-sb-forward");
  equal(backBtn.disabled, true);
  equal(fwdBtn.disabled, true);

  win.gBrowser.canGoBack = true;
  win.gBrowser.canGoForward = false;
  updateSidebarUrlBar(win);
  equal(backBtn.disabled, false);
  equal(fwdBtn.disabled, true);

  // Shield state sync (active -> paused -> disabled -> internal)
  const shieldBtn = win.document.getElementById("breeze-sb-shield");
  equal(shieldBtn.getAttribute("data-shield-state"), "active");

  Services.prefs.setStringPref("breeze.shield.pausedHosts", "github.com");
  equal(shieldBtn.getAttribute("data-shield-state"), "paused");

  Services.prefs.setBoolPref("breeze.shield.enabled", false);
  equal(shieldBtn.getAttribute("data-shield-state"), "disabled");

  win.gBrowser.selectedBrowser.currentURI = { spec: "about:newtab" };
  win._tabContainer.dispatchEvent({ type: "TabSelect" });
  equal(label.textContent, "Search or enter address");
  equal(trigger.getAttribute("data-placeholder"), "true");
  equal(trigger.getAttribute("data-secure"), "false");
  equal(shieldBtn.getAttribute("data-shield-state"), "internal");

  // Pin toggle reflects docked state (aria-pressed="true" when pinned/docked, "false" in compact floating mode)
  const pinBtn = win.document.getElementById("breeze-sb-pin");
  equal(pinBtn.getAttribute("aria-pressed"), "true");
  Services.prefs.setBoolPref("breeze.ui.compactToolbar", true);
  equal(pinBtn.getAttribute("aria-pressed"), "false");

  // Zen extensions & page action controls mounted cleanly
  ok(Boolean(win.document.getElementById("breeze-sb-extensions")), "Extensions button mounted");
  ok(Boolean(win.document.getElementById("breeze-sb-bookmark")), "Bookmark star mounted");
  ok(Boolean(win.document.getElementById("breeze-sb-reader")), "Reader mode button mounted");
  ok(Boolean(win.document.getElementById("breeze-sb-zoom")), "Zoom pill mounted");
  ok(Boolean(win.document.getElementById("breeze-sb-ext-strip")), "Extensions strip mounted");

  // Clicking nav buttons dispatches BrowserCommands once (no double call)
  clickEl(backBtn);
  clickEl(fwdBtn);
  clickEl(win.document.getElementById("breeze-sb-reload"));
  deepEqual(win._cmdCalls, [
    "BrowserCommands.back",
    "BrowserCommands.forward",
    "BrowserCommands.reload",
  ]);

  // Clicking #breeze-sidebar-url-trigger opens the floating URL bar modal
  clickEl(trigger);
  equal(win.document.documentElement.getAttribute("breeze-floating-urlbar"), "true");
  equal(win._focusCalls, 1);
  equal(win._selectCalls, 1);

  // Dismiss floating URL bar so only sidebar URL bar's own listeners remain
  win.dispatchWinEvent({ type: "keydown", key: "Escape", preventDefault() {} });
  equal(win.document.documentElement.getAttribute("breeze-floating-urlbar"), null);

  // Listeners attached before detach
  ok(win._progressListeners.size > 0);
  ok(win._tabContainer.listenerCount("TabSelect") > 0);
  ok(win._winTarget.listenerCount("unload") > 0);

  // Detach removes DOM and cleanly tears down all listeners
  detachSidebarUrlBarController(win);
  equal(win.document.getElementById("breeze-sidebar-urlbar"), null);
  equal(win.document.getElementById("breeze-top-window-bar"), null);
  equal(topMinBtn.listenerCount("click"), 0);
  equal(topMaxBtn.listenerCount("click"), 0);
  equal(topCloseBtn.listenerCount("click"), 0);
  const callsBeforeDeadClick = win._winCalls.length;
  clickEl(topMinBtn);
  equal(win._winCalls.length, callsBeforeDeadClick, "No lingering top bar click listeners");
  equal(win._progressListeners.size, 0);
  equal(win._tabContainer.listenerCount("TabSelect"), 0);
  equal(win._winTarget.listenerCount("unload"), 0);

  // Calling detach again is a safe no-op
  detachSidebarUrlBarController(win);

  resetTestPrefs();
});

add_task(async function test_attach_without_sidebar_container() {
  const root = makeMockElement("html");
  const win = {
    document: {
      documentElement: root,
      createElement: (tag) => makeMockElement(tag),
      createElementNS: (_ns, tag) => makeMockElement(tag),
      getElementById: (id) => findById(root, id),
    },
    addEventListener: () => {},
  };
  attachSidebarUrlBarController(win);
  equal(win.document.getElementById("breeze-sidebar-urlbar"), null);
  equal(win.document.getElementById("breeze-top-window-bar"), null);
});

add_task(async function test_attach_removes_stale_top_window_bar() {
  const win = makeMockWindow("https://example.com");
  const stale = makeMockElement("div", "breeze-top-window-bar");
  stale.setAttribute("data-stale", "true");
  win.document.documentElement.appendChild(stale);

  attachSidebarUrlBarController(win);
  const mounted = win.document.getElementById("breeze-top-window-bar");
  ok(Boolean(mounted), "Fresh top hover window bar should be mounted");
  equal(mounted.getAttribute("data-stale"), null, "Stale top bar should be replaced");

  detachSidebarUrlBarController(win);
  equal(win.document.getElementById("breeze-top-window-bar"), null);
});
