/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const {
  DEFAULT_SPACE_ID,
  TAB_DROP_TYPE,
  createSpaceRecord,
  saveSpaces,
  getSpaceIdByIndex,
  switchSpaceByIndex,
  moveTabToSpace,
  returnPinnedTabHome,
  attachSpacesController,
  detachSpacesController,
  getTabSpaceId,
  setTabSpaceId,
  getActiveSpace,
} = ChromeUtils.importESModule("resource:///modules/breeze/BreezeSpaces.sys.mjs");

const activeMockWindows = new Set();

function matchesSimpleSelector(el, selector) {
  if (!el) return false;
  if (selector === ".breeze-space-dot[data-space-id]") {
    return el.classList.contains("breeze-space-dot") && el.hasAttribute("data-space-id");
  }
  if (selector === ".breeze-space-dot") {
    return el.classList.contains("breeze-space-dot");
  }
  if (selector === ".breeze-space-drop-target") {
    return el.classList.contains("breeze-space-drop-target");
  }
  if (selector === ".breeze-space-util") {
    return el.classList.contains("breeze-space-util");
  }
  if (selector === "#breeze-space-header .breeze-space-tab-count") {
    return el.classList.contains("breeze-space-tab-count");
  }
  if (selector === '.breeze-space-tablist [role="tab"]') {
    return el.getAttribute("role") === "tab";
  }
  return false;
}

function makeMockElement(tagName = "div", id = "") {
  const attrs = new Map();
  const classes = new Set();
  const styles = new Map();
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
    textContent: "",
    type: "",
    style: {
      backgroundColor: "",
      setProperty: (k, v) => styles.set(k, String(v)),
      getPropertyValue: (k) => styles.get(k) || "",
      removeProperty: (k) => styles.delete(k),
    },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    hasAttribute: (k) => attrs.has(k),
    removeAttribute: (k) => attrs.delete(k),
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === el) return true;
        cur = cur.parentNode;
      }
      return false;
    },
    closest(selector) {
      let cur = el;
      while (cur) {
        if (matchesSimpleSelector(cur, selector)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    appendChild(child) {
      if (child.parentNode && child.parentNode !== el) {
        child.remove();
      }
      child.parentNode = el;
      children.push(child);
      return child;
    },
    prepend(child) {
      if (child.parentNode && child.parentNode !== el) {
        child.remove();
      }
      child.parentNode = el;
      children.unshift(child);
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
    querySelectorAll(selector) {
      const out = [];
      const walk = (node) => {
        for (const child of node.children) {
          if (matchesSimpleSelector(child, selector)) {
            out.push(child);
          }
          walk(child);
        }
      };
      walk(el);
      return out;
    },
    querySelector(selector) {
      return el.querySelectorAll(selector)[0] || null;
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
        if (entry.once) {
          set.delete(entry);
        }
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

function makeMockTab(win, { url = "https://example.org/", pinned = false, spaceId = null } = {}) {
  const attrs = new Map();
  const loadURICalls = [];
  const tab = {
    pinned,
    hidden: false,
    closing: false,
    ownerGlobal: win,
    __SS_extdata: {},
    linkedBrowser: {
      currentURI: { spec: url },
      loadURI(uri, options) {
        loadURICalls.push({ spec: uri.spec, options });
        tab.linkedBrowser.currentURI = { spec: uri.spec };
      },
      _loadURICalls: loadURICalls,
    },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    hasAttribute: (k) => attrs.has(k),
    removeAttribute: (k) => attrs.delete(k),
  };
  if (spaceId) {
    setTabSpaceId(win, tab, spaceId);
  }
  return tab;
}

function makeMockWindow() {
  const root = makeMockElement("html");
  root.appendChild(makeMockElement("vbox", "sidebar-container"));
  const tabContainer = makeMockElement("tabs", "tabbrowser-tabs");
  const winTarget = makeMockElement("window");
  const sessionStoreTabValues = new WeakMap();
  const sessionStoreWinValues = new Map();

  const win = {
    closed: false,
    ContextualIdentityService: {
      create(name, icon, color) {
        return { userContextId: 77, name, icon, color };
      },
      getPublicIdentityFromId(id) {
        return id === 77 ? { userContextId: 77, name: "Breeze: Work" } : null;
      },
      remove() {},
    },
    SessionStore: {
      getCustomWindowValue: (_w, k) => sessionStoreWinValues.get(k) || "",
      setCustomWindowValue: (_w, k, v) => sessionStoreWinValues.set(k, String(v)),
      getCustomTabValue: (tab, k) => sessionStoreTabValues.get(tab)?.get(k) || "",
      setCustomTabValue(tab, k, v) {
        if (!sessionStoreTabValues.has(tab)) {
          sessionStoreTabValues.set(tab, new Map());
        }
        sessionStoreTabValues.get(tab).set(k, String(v));
      },
      deleteCustomTabValue(tab, k) {
        sessionStoreTabValues.get(tab)?.delete(k);
      },
    },
    document: {
      documentElement: root,
      createElement: (tag) => makeMockElement(tag),
      createElementNS: (_ns, tag) => makeMockElement(tag),
      getElementById: (id) => findById(root, id),
      querySelector: (selector) => root.querySelector(selector),
      querySelectorAll: (selector) => root.querySelectorAll(selector),
    },
    gBrowser: {
      tabs: [],
      selectedTab: null,
      tabContainer,
      hideTab(tab) {
        tab.hidden = true;
      },
      showTab(tab) {
        tab.hidden = false;
      },
      addTab(url) {
        const t = makeMockTab(win, { url });
        win.gBrowser.tabs.push(t);
        return t;
      },
    },
    addEventListener: (type, fn, opts) => winTarget.addEventListener(type, fn, opts),
    dispatchUnload() {
      if (win.closed) return;
      winTarget.dispatchEvent({ type: "unload", target: win });
      win.closed = true;
      activeMockWindows.delete(win);
    },
  };
  win.wrappedJSObject = win;
  activeMockWindows.add(win);
  return win;
}

registerCleanupFunction(() => {
  for (const win of Array.from(activeMockWindows)) {
    win.dispatchUnload();
  }
  for (const pref of [
    "breeze.spaces.list",
    "breeze.spaces.enabled",
    "breeze.ui.essentialsGrid",
    "breeze.tabs.pinsGoHome",
  ]) {
    Services.prefs.clearUserPref(pref);
  }
});

add_task(function test_getSpaceIdByIndex() {
  const { space: work, list } = createSpaceRecord([], {
    id: "space-work",
    name: "Work",
  });
  const { space: research, list: list3 } = createSpaceRecord(list, {
    id: "space-research",
    name: "Research",
  });

  Assert.equal(getSpaceIdByIndex(list3, 1), DEFAULT_SPACE_ID, "Index 1 returns default space");
  Assert.equal(getSpaceIdByIndex(list3, 2), work.id, "Index 2 returns second space");
  Assert.equal(getSpaceIdByIndex(list3, 3), research.id, "Index 3 returns third space");

  Assert.equal(getSpaceIdByIndex(list3, 0), null, "Index 0 returns null");
  Assert.equal(getSpaceIdByIndex(list3, -1), null, "Negative index returns null");
  Assert.equal(getSpaceIdByIndex(list3, 4), null, "Out-of-range index returns null");
  Assert.equal(getSpaceIdByIndex(list3, 1.5), null, "Non-integer float returns null");
  Assert.equal(getSpaceIdByIndex(list3, Number.NaN), null, "NaN returns null");
  Assert.equal(getSpaceIdByIndex(list3, "1"), null, "String index returns null");
  Assert.equal(getSpaceIdByIndex(list3, null), null, "null index returns null");
});

add_task(function test_switchSpaceByIndex_and_essentials_attr() {
  const { space: work, list } = createSpaceRecord([], {
    id: "space-work",
    name: "Work",
  });
  saveSpaces(list);

  const win = makeMockWindow();
  const t1 = win.gBrowser.addTab("https://example.org/1");
  win.gBrowser.selectedTab = t1;

  // Unattached window must safely return null
  Assert.equal(switchSpaceByIndex(win, 1), null, "Unattached window returns null");

  attachSpacesController(win);

  const root = win.document.documentElement;
  Assert.equal(
    root.getAttribute("breeze-essentials-grid"),
    "true",
    "breeze-essentials-grid defaults to true"
  );
  Services.prefs.setBoolPref("breeze.ui.essentialsGrid", false);
  Assert.equal(
    root.getAttribute("breeze-essentials-grid"),
    "false",
    "Observer updates breeze-essentials-grid to false"
  );
  Services.prefs.setBoolPref("breeze.ui.essentialsGrid", true);
  Assert.equal(
    root.getAttribute("breeze-essentials-grid"),
    "true",
    "Observer restores breeze-essentials-grid to true"
  );

  const dots = win.document.querySelectorAll(".breeze-space-dot[data-space-id]");
  Assert.equal(dots.length, 2, "Two space dots rendered");
  Assert.equal(dots[0].getAttribute("data-space-index"), "1");
  Assert.equal(dots[0].getAttribute("title"), "Personal (Alt+1)");
  Assert.equal(dots[1].getAttribute("data-space-index"), "2");
  Assert.equal(dots[1].getAttribute("title"), "Work (Alt+2)");

  const switched = switchSpaceByIndex(win, 2);
  Assert.equal(switched?.id, work.id, "switchSpaceByIndex(win, 2) activates Work");
  Assert.equal(getActiveSpace(win).id, work.id);

  Assert.equal(switchSpaceByIndex(win, 99), null, "Out-of-range switchSpaceByIndex returns null");
  Assert.equal(getActiveSpace(win).id, work.id, "Active space unchanged on invalid index");

  const back = switchSpaceByIndex(win, 1);
  Assert.equal(back?.id, DEFAULT_SPACE_ID, "switchSpaceByIndex(win, 1) activates Personal");
  Assert.equal(getActiveSpace(win).id, DEFAULT_SPACE_ID);

  detachSpacesController(win);
  Assert.ok(
    !root.hasAttribute("breeze-essentials-grid"),
    "breeze-essentials-grid removed on detach/cleanup"
  );
});

add_task(function test_moveTabToSpace_and_drag_drop() {
  const { space: work, list } = createSpaceRecord([], {
    id: "space-work",
    name: "Work",
  });
  saveSpaces(list);

  const win = makeMockWindow();
  const pinnedTab = makeMockTab(win, { url: "https://mail.example.org/", pinned: true });
  const tabA = makeMockTab(win, { url: "https://example.org/a", spaceId: DEFAULT_SPACE_ID });
  const tabB = makeMockTab(win, { url: "https://example.org/b", spaceId: DEFAULT_SPACE_ID });
  win.gBrowser.tabs.push(pinnedTab, tabA, tabB);
  win.gBrowser.selectedTab = tabA;

  attachSpacesController(win);

  // Reject pinned tab
  const pinnedRes = moveTabToSpace(win, pinnedTab, work.id);
  Assert.ok(!pinnedRes.moved, "Pinned tab cannot be moved between spaces");

  // Reject same-space move
  const sameRes = moveTabToSpace(win, tabA, DEFAULT_SPACE_ID);
  Assert.ok(!sameRes.moved);
  Assert.equal(sameRes.reason, "same-space");

  // Move non-selected tab to Work -> tagged & hidden
  const moveB = moveTabToSpace(win, tabB, work.id);
  Assert.ok(moveB.moved, "Non-selected tab moved to Work");
  Assert.equal(moveB.tabSpaceId, work.id);
  Assert.equal(getTabSpaceId(win, tabB), work.id);
  Assert.ok(tabB.hidden, "Moved tab in inactive space is hidden");
  Assert.equal(win.gBrowser.selectedTab, tabA, "Selected tab stays tabA");

  // Move the last active unpinned tab (tabA) to Work -> creates/selects replacement in Personal, hides tabA
  const moveA = moveTabToSpace(win, tabA, work.id);
  Assert.ok(moveA.moved, "Selected last tab moved to Work");
  Assert.equal(getTabSpaceId(win, tabA), work.id);
  Assert.ok(tabA.hidden, "Previously selected moved tab is hidden");
  Assert.notEqual(
    win.gBrowser.selectedTab,
    tabA,
    "A replacement tab in Personal is selected before hiding tabA"
  );
  Assert.equal(
    getTabSpaceId(win, win.gBrowser.selectedTab),
    DEFAULT_SPACE_ID,
    "Replacement selected tab belongs to active Personal space"
  );

  // Drag-and-drop onto Work space dot
  const sidebarContainer = win.document.getElementById("sidebar-container");
  const workDot = sidebarContainer
    .querySelectorAll(".breeze-space-dot[data-space-id]")
    .find((b) => b.getAttribute("data-space-id") === work.id);
  Assert.ok(workDot, "Work space dot exists in sidebarContainer");

  const draggedTab = win.gBrowser.selectedTab;
  let dragoverPrevented = false;
  const dragoverTransfer = {
    types: [TAB_DROP_TYPE],
    dropEffect: "none",
  };
  sidebarContainer.dispatchEvent({
    type: "dragover",
    target: workDot,
    dataTransfer: dragoverTransfer,
    preventDefault() {
      dragoverPrevented = true;
    },
  });
  Assert.ok(dragoverPrevented, "dragover prevents default for dragged tab");
  Assert.equal(dragoverTransfer.dropEffect, "move");
  Assert.ok(
    workDot.classList.contains("breeze-space-drop-target"),
    "dragover highlights target space dot"
  );

  sidebarContainer.dispatchEvent({
    type: "dragleave",
    target: workDot,
    relatedTarget: sidebarContainer,
  });
  Assert.ok(
    !workDot.classList.contains("breeze-space-drop-target"),
    "dragleave clears drop highlight"
  );

  let dropPrevented = false;
  sidebarContainer.dispatchEvent({
    type: "drop",
    target: workDot,
    dataTransfer: {
      types: [TAB_DROP_TYPE],
      mozGetDataAt: (t) => (t === TAB_DROP_TYPE ? draggedTab : null),
    },
    preventDefault() {
      dropPrevented = true;
    },
  });
  Assert.ok(dropPrevented, "drop prevents default");
  Assert.equal(getTabSpaceId(win, draggedTab), work.id, "Dropped tab moved to Work space");
  Assert.ok(!workDot.classList.contains("breeze-space-drop-target"));

  detachSpacesController(win);
});

add_task(function test_pin_home_url_and_returnPinnedTabHome() {
  const win = makeMockWindow();
  const tab = makeMockTab(win, { url: "https://example.org/home", pinned: false });
  win.gBrowser.tabs.push(tab);
  win.gBrowser.selectedTab = tab;

  attachSpacesController(win);

  const tabContainer = win.gBrowser.tabContainer;

  // Non-pinned tab is ignored even if pref is true
  Services.prefs.setBoolPref("breeze.tabs.pinsGoHome", true);
  Assert.ok(
    !returnPinnedTabHome(win, tab, Services.prefs),
    "Non-pinned tab ignored by returnPinnedTabHome"
  );

  // Pin tab -> saves breeze-pin-home-url
  tab.pinned = true;
  tabContainer.dispatchEvent({ type: "TabPinned", target: tab });
  Assert.equal(tab.getAttribute("breeze-pin-home-url"), "https://example.org/home");
  Assert.equal(
    win.SessionStore.getCustomTabValue(tab, "breeze-pin-home-url"),
    "https://example.org/home"
  );

  // Navigate away
  tab.linkedBrowser.currentURI = { spec: "https://example.org/article/42" };

  // Pref false -> ignored
  Services.prefs.setBoolPref("breeze.tabs.pinsGoHome", false);
  Assert.ok(
    !returnPinnedTabHome(win, tab, Services.prefs),
    "Ignored when breeze.tabs.pinsGoHome is false"
  );
  Assert.equal(tab.linkedBrowser._loadURICalls.length, 0);

  // Disallowed URI schemes (javascript: / file:) -> ignored
  Services.prefs.setBoolPref("breeze.tabs.pinsGoHome", true);
  for (const unsafeUrl of ["javascript:alert(1)", "file:///etc/passwd"]) {
    tab.setAttribute("breeze-pin-home-url", unsafeUrl);
    Assert.ok(
      !returnPinnedTabHome(win, tab, Services.prefs),
      `Unsafe URI scheme rejected: ${unsafeUrl}`
    );
  }
  Assert.equal(tab.linkedBrowser._loadURICalls.length, 0);

  // Valid http/https URL different from current -> calls loadURI
  tab.setAttribute("breeze-pin-home-url", "https://example.org/home");
  Assert.ok(
    returnPinnedTabHome(win, tab, Services.prefs),
    "Valid pinned tab returns home when URL differs"
  );
  Assert.equal(tab.linkedBrowser._loadURICalls.length, 1);
  Assert.equal(tab.linkedBrowser._loadURICalls[0].spec, "https://example.org/home");
  Assert.ok(
    tab.linkedBrowser._loadURICalls[0].options?.triggeringPrincipal,
    "loadURI called with system triggeringPrincipal"
  );

  // Same URL as home -> returns false without reloading
  Assert.ok(
    !returnPinnedTabHome(win, tab, Services.prefs),
    "Already at home URL returns false"
  );
  Assert.equal(tab.linkedBrowser._loadURICalls.length, 1);

  // Unpin -> clears saved home URL
  tab.pinned = false;
  tabContainer.dispatchEvent({ type: "TabUnpinned", target: tab });
  Assert.ok(!tab.hasAttribute("breeze-pin-home-url"));
  Assert.equal(win.SessionStore.getCustomTabValue(tab, "breeze-pin-home-url"), "");

  detachSpacesController(win);
});
