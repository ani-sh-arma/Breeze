/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { BreezeLinkPeekChild, classifyLinkClick } = ChromeUtils.importESModule(
  "resource:///modules/breeze/BreezeLinkPeekChild.sys.mjs"
);

const {
  PEEK_MAX_URL_LEN,
  BreezeLinkPeekParent,
  validatePeekUrl,
  openInSplitView,
  isLinkPeekOpen,
  openLinkPeek,
  closeLinkPeek,
} = ChromeUtils.importESModule(
  "resource:///modules/breeze/BreezeLinkPeekParent.sys.mjs"
);

function makeMockElement(tagName = "div", id = "") {
  const attrs = new Map();
  const classes = new Set();
  const children = [];
  const listeners = new Map();
  const removedOrder = [];

  const el = {
    tagName,
    localName: String(tagName).toLowerCase(),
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
    textContent: "",
    type: "",
    href: "",
    isContentEditable: false,
    _removedOrder: removedOrder,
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
    remove() {
      removedOrder.push(el.id || el.tagName);
      if (el._onRemove) el._onRemove(el.id || el.tagName);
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
          () => {
            listeners.get(type)?.delete(entry);
          },
          { once: true }
        );
      }
    },
    dispatchEvent(ev = {}) {
      const set = listeners.get(ev.type);
      if (!set) return true;
      for (const entry of Array.from(set)) {
        if (entry.once) set.delete(entry);
        entry.fn({
          target: el,
          preventDefault() {
            this.defaultPrevented = true;
          },
          stopPropagation() {
            this.propagationStopped = true;
          },
          ...ev,
        });
      }
      return true;
    },
    click() {
      el.dispatchEvent({ type: "click" });
    },
    listenerCount(type) {
      return listeners.get(type)?.size || 0;
    },
    findById(targetId) {
      if (el.id === targetId) return el;
      for (const c of children) {
        const found = c.findById?.(targetId);
        if (found) return found;
      }
      return null;
    },
    findByClass(cls) {
      if (classes.has(cls)) return el;
      for (const c of children) {
        const found = c.findByClass?.(cls);
        if (found) return found;
      }
      return null;
    },
  };
  if (id) el.id = id;
  return el;
}

function makeMockWindow({ withXulBrowser = false, splitViewEnabled = true } = {}) {
  const root = makeMockElement("window", "main-window");
  const removeLog = [];
  const webTabs = [];
  const splitCalls = [];
  const loadCalls = [];
  const tabContainer = makeMockElement("tabs", "tabbrowser-tabs");
  const activeTab = { id: "tab-active", splitview: null };

  const doc = {
    documentElement: root,
    createElementNS(_ns, tag) {
      const el = makeMockElement(tag);
      el._onRemove = (name) => removeLog.push(name);
      return el;
    },
    createElement(tag) {
      const el = makeMockElement(tag);
      el._onRemove = (name) => removeLog.push(name);
      return el;
    },
    getElementById(id) {
      return root.findById(id);
    },
  };

  if (withXulBrowser) {
    doc.createXULElement = (tag) => {
      const el = makeMockElement(tag);
      el._onRemove = (name) => removeLog.push(name);
      el.loadURI = (uri, opts) => {
        loadCalls.push({ spec: uri?.spec || String(uri), opts });
      };
      return el;
    };
  }

  const winListeners = new Map();
  const win = {
    document: doc,
    gBrowser: {
      selectedTab: activeTab,
      tabContainer,
      addWebTab(url, opts) {
        const tab = { id: `tab-${webTabs.length + 1}`, url, opts };
        webTabs.push(tab);
        return tab;
      },
      addTabSplitView(tabs) {
        splitCalls.push(tabs);
        return { tabs };
      },
    },
    addEventListener(type, fn, opts = {}) {
      if (opts?.signal?.aborted) return;
      if (!winListeners.has(type)) {
        winListeners.set(type, new Set());
      }
      const entry = { fn, once: Boolean(opts?.once) };
      winListeners.get(type).add(entry);
      if (opts?.signal) {
        opts.signal.addEventListener(
          "abort",
          () => {
            winListeners.get(type)?.delete(entry);
          },
          { once: true }
        );
      }
    },
    dispatchEvent(ev = {}) {
      const set = winListeners.get(ev.type);
      if (!set) return;
      for (const entry of Array.from(set)) {
        if (entry.once) set.delete(entry);
        entry.fn({
          preventDefault() {
            this.defaultPrevented = true;
          },
          stopPropagation() {
            this.propagationStopped = true;
          },
          ...ev,
        });
      }
    },
    listenerCount(type) {
      return winListeners.get(type)?.size || 0;
    },
  };

  const prefsBranch = {
    getBoolPref(name, fallback) {
      if (name === "browser.tabs.splitView.enabled") return splitViewEnabled;
      return fallback;
    },
  };

  return {
    win,
    root,
    tabContainer,
    activeTab,
    webTabs,
    splitCalls,
    loadCalls,
    removeLog,
    prefsBranch,
  };
}

add_task(function test_validate_peek_url() {
  Assert.equal(PEEK_MAX_URL_LEN, 2048);
  Assert.equal(
    validatePeekUrl("https://example.com/docs?a=1#top"),
    "https://example.com/docs?a=1#top"
  );
  Assert.equal(
    validatePeekUrl("  http://Example.ORG/path  "),
    "http://example.org/path"
  );

  const rejected = [
    "",
    "   ",
    null,
    undefined,
    12345,
    {},
    "javascript:alert(1)",
    "file:///etc/passwd",
    "chrome://browser/content/browser.xhtml",
    "about:preferences",
    "data:text/html,<script>alert(1)</script>",
    "blob:https://example.com/abc",
    "ftp://example.com/file",
    "https://example.com/\0null",
    "https://example.com/\nnewline",
    "https://example.com/\r\nheader",
    "https://example.com/\ttab",
    "https://example.com/\u001fctrl",
    "https://example.com/\u007fdel",
    `https://example.com/${"a".repeat(PEEK_MAX_URL_LEN)}`,
  ];
  for (const bad of rejected) {
    Assert.equal(validatePeekUrl(bad), "", `Rejected invalid URL: ${String(bad).slice(0, 40)}`);
  }
});

add_task(function test_classify_link_click() {
  const anchor = makeMockElement("A");
  anchor.href = "https://example.com/article";
  const innerSpan = makeMockElement("SPAN");
  anchor.appendChild(innerSpan);

  // Shift+Click -> peek
  Assert.deepEqual(
    classifyLinkClick({
      button: 0,
      shiftKey: true,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      defaultPrevented: false,
      composedPath: () => [innerSpan, anchor],
    }),
    { action: "peek", url: "https://example.com/article" }
  );

  // Alt+Click -> split (parentNode fallback)
  Assert.deepEqual(
    classifyLinkClick({
      button: 0,
      shiftKey: false,
      altKey: true,
      ctrlKey: false,
      metaKey: false,
      defaultPrevented: false,
      target: innerSpan,
    }),
    { action: "split", url: "https://example.com/article" }
  );

  // Normal / conflicting / prevented / non-primary clicks -> null
  Assert.equal(classifyLinkClick({ button: 0, target: anchor }), null);
  Assert.equal(classifyLinkClick({ button: 0, shiftKey: true, altKey: true, target: anchor }), null);
  Assert.equal(classifyLinkClick({ button: 0, shiftKey: true, ctrlKey: true, target: anchor }), null);
  Assert.equal(classifyLinkClick({ button: 0, shiftKey: true, metaKey: true, target: anchor }), null);
  Assert.equal(classifyLinkClick({ button: 1, shiftKey: true, target: anchor }), null);
  Assert.equal(classifyLinkClick({ button: 0, shiftKey: true, defaultPrevented: true, target: anchor }), null);

  // Editable target or ancestor -> null
  const input = makeMockElement("INPUT");
  anchor.appendChild(input);
  Assert.equal(classifyLinkClick({ button: 0, shiftKey: true, composedPath: () => [input, anchor] }), null);

  const textarea = makeMockElement("TEXTAREA");
  Assert.equal(classifyLinkClick({ button: 0, shiftKey: true, composedPath: () => [textarea, anchor] }), null);

  const select = makeMockElement("SELECT");
  Assert.equal(classifyLinkClick({ button: 0, shiftKey: true, composedPath: () => [select, anchor] }), null);

  const editableHost = makeMockElement("DIV");
  editableHost.isContentEditable = true;
  const nestedAnchor = makeMockElement("A");
  nestedAnchor.href = "https://example.com/in-editor";
  editableHost.appendChild(nestedAnchor);
  Assert.equal(
    classifyLinkClick({ button: 0, shiftKey: true, composedPath: () => [nestedAnchor, editableHost] }),
    null
  );

  // Download attribute -> null
  const dlAnchor = makeMockElement("A");
  dlAnchor.href = "https://example.com/file.zip";
  dlAnchor.setAttribute("download", "");
  Assert.equal(classifyLinkClick({ button: 0, shiftKey: true, target: dlAnchor }), null);

  // Disallowed schemes -> null
  for (const badHref of ["javascript:alert(1)", "file:///etc/passwd", "about:config", "data:text/plain,hi"]) {
    const badAnchor = makeMockElement("A");
    badAnchor.href = badHref;
    Assert.equal(classifyLinkClick({ button: 0, shiftKey: true, target: badAnchor }), null);
  }

  // Child actor handleEvent dispatches async message and suppresses default click
  const sent = [];
  const child = new BreezeLinkPeekChild();
  child.sendAsyncMessage = (name, data) => sent.push({ name, data });
  let prevented = false;
  let stopped = false;
  child.handleEvent({
    type: "click",
    button: 0,
    shiftKey: true,
    target: anchor,
    preventDefault() {
      prevented = true;
    },
    stopPropagation() {
      stopped = true;
    },
  });
  Assert.ok(prevented, "preventDefault called on peek click");
  Assert.ok(stopped, "stopPropagation called on peek click");
  Assert.deepEqual(sent, [
    { name: "BreezeLinkPeek:Action", data: { action: "peek", url: "https://example.com/article" } },
  ]);
});

add_task(function test_open_close_link_peek_and_xul_browser() {
  const { win, root, tabContainer, loadCalls, removeLog } = makeMockWindow({ withXulBrowser: true });

  Assert.equal(openLinkPeek(win, "javascript:alert(1)"), false);
  Assert.equal(isLinkPeekOpen(win), false);

  Assert.equal(openLinkPeek(win, "https://example.com/peek"), true);
  Assert.equal(isLinkPeekOpen(win), true);

  const backdrop = root.findById("breeze-peek-backdrop");
  const card = root.findById("breeze-peek-card");
  const urlEl = card.findByClass("breeze-peek-url");
  const browser = root.findById("breeze-peek-browser");

  Assert.ok(backdrop, "Backdrop created");
  Assert.equal(card.getAttribute("role"), "dialog");
  Assert.equal(card.getAttribute("aria-modal"), "true");
  Assert.equal(urlEl.textContent, "https://example.com/peek");
  Assert.equal(browser.getAttribute("type"), "content");
  Assert.equal(browser.getAttribute("remote"), "true");
  Assert.equal(browser.getAttribute("disableglobalhistory"), "true");
  Assert.equal(browser.getAttribute("maychangeremoteness"), "true");
  Assert.equal(loadCalls.length, 1);
  Assert.equal(loadCalls[0].spec, "https://example.com/peek");
  Assert.ok(
    loadCalls[0].opts.triggeringPrincipal.isNullPrincipal,
    "Peek browser must load with Null Principal"
  );

  // Clicking inside card keeps peek open
  card.dispatchEvent({ type: "click", target: card });
  Assert.equal(isLinkPeekOpen(win), true);

  // Escape closes peek and removes <browser> before backdrop
  win.dispatchEvent({ type: "keydown", key: "Escape" });
  Assert.equal(isLinkPeekOpen(win), false);
  Assert.equal(root.findById("breeze-peek-backdrop"), null);
  Assert.equal(win.listenerCount("keydown"), 0);
  Assert.equal(win.listenerCount("unload"), 0);
  Assert.equal(tabContainer.listenerCount("TabSelect"), 0);
  Assert.equal(removeLog[0], "breeze-peek-browser", "browser removed first");
  Assert.equal(removeLog[1], "breeze-peek-backdrop", "backdrop removed second");

  // Backdrop mousedown closes peek (click alone does not dismiss on text-selection release)
  Assert.equal(openLinkPeek(win, "https://example.com/two"), true);
  const peekBackdrop = root.findById("breeze-peek-backdrop");
  peekBackdrop.dispatchEvent({ type: "click", target: peekBackdrop });
  Assert.equal(isLinkPeekOpen(win), true);
  peekBackdrop.dispatchEvent({ type: "mousedown", target: peekBackdrop });
  Assert.equal(isLinkPeekOpen(win), false);

  // TabSelect closes peek
  Assert.equal(openLinkPeek(win, "https://example.com/three"), true);
  tabContainer.dispatchEvent({ type: "TabSelect" });
  Assert.equal(isLinkPeekOpen(win), false);

  // Unload closes peek
  Assert.equal(openLinkPeek(win, "https://example.com/four"), true);
  win.dispatchEvent({ type: "unload" });
  Assert.equal(isLinkPeekOpen(win), false);

  // Non-XUL mock placeholder + Open in Tab / Split View buttons
  const mock = makeMockWindow({ withXulBrowser: false });
  Assert.equal(openLinkPeek(mock.win, "https://example.com/placeholder"), true);
  Assert.equal(
    mock.root.findById("breeze-peek-browser").getAttribute("data-peek-url"),
    "https://example.com/placeholder"
  );
  mock.root.findById("breeze-peek-open-tab").click();
  Assert.equal(isLinkPeekOpen(mock.win), false);
  Assert.equal(mock.webTabs.length, 1);
  Assert.ok(
    mock.webTabs[0].opts.triggeringPrincipal.isNullPrincipal,
    "Open in Tab must use Null Principal"
  );

  Assert.equal(openLinkPeek(mock.win, "https://example.com/from-peek-split"), true);
  mock.root.findById("breeze-peek-open-split").click();
  Assert.equal(isLinkPeekOpen(mock.win), false);
  Assert.equal(mock.splitCalls.length, 1);
});

add_task(function test_open_in_split_view_and_unattached_parent_safety() {
  const { win, activeTab, webTabs, splitCalls, prefsBranch } = makeMockWindow({
    splitViewEnabled: true,
  });

  const invalidRes = openInSplitView(win, "chrome://browser/content/browser.xhtml", { prefsBranch });
  Assert.equal(invalidRes.ok, false);
  Assert.equal(invalidRes.reason, "invalid-url");

  const splitRes = openInSplitView(win, "https://example.com/split", { prefsBranch });
  Assert.deepEqual(splitRes, { ok: true, split: true, url: "https://example.com/split" });
  Assert.equal(webTabs.length, 1);
  Assert.ok(
    webTabs[0].opts.triggeringPrincipal.isNullPrincipal,
    "Split view tab must use Null Principal"
  );
  Assert.equal(splitCalls.length, 1);
  Assert.equal(splitCalls[0][0], activeTab);
  Assert.equal(splitCalls[0][1], webTabs[0]);

  // Disabled split view falls back to normal tab selection
  const disabledMock = makeMockWindow({ splitViewEnabled: false });
  const fallbackRes = openInSplitView(disabledMock.win, "https://example.com/tab-only", {
    prefsBranch: disabledMock.prefsBranch,
  });
  Assert.deepEqual(fallbackRes, { ok: true, split: false, url: "https://example.com/tab-only" });
  Assert.equal(disabledMock.splitCalls.length, 0);
  Assert.equal(disabledMock.win.gBrowser.selectedTab, disabledMock.webTabs[0]);

  // Unattached BreezeLinkPeekParent must not throw InvalidStateError
  const parent = new BreezeLinkPeekParent();
  Assert.deepEqual(
    parent.receiveMessage({
      name: "BreezeLinkPeek:Action",
      data: { action: "peek", url: "javascript:alert(1)" },
    }),
    { ok: false, reason: "invalid-url" }
  );
  Assert.deepEqual(
    parent.receiveMessage({
      name: "BreezeLinkPeek:Action",
      data: { action: "bogus", url: "https://example.com/" },
    }),
    { ok: false, reason: "invalid-action" }
  );
  Assert.deepEqual(
    parent.receiveMessage({
      name: "BreezeLinkPeek:Action",
      data: { action: "peek", url: "https://example.com/safe" },
    }),
    { ok: false, reason: "no-window" }
  );
  Assert.equal(parent.receiveMessage({ name: "Other:Message", data: {} }), null);
});
