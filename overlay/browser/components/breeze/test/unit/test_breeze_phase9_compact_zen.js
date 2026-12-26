/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const {
  SIDEBAR_HOVER_EDGE_PX,
  SIDEBAR_REVEAL_DELAY_MS,
  SIDEBAR_HIDE_DELAY_MS,
  SIDEBAR_WIDTH_PRESETS,
  getLayoutState,
  syncLayoutAttributes,
  isFloatingSidebarRevealed,
  revealFloatingSidebar,
  hideFloatingSidebar,
  toggleSidebarUrlBar,
  openFloatingUrlBar,
  closeFloatingUrlBar,
  isFloatingUrlBarOpen,
  attachLayoutController,
  detachLayoutController,
} = ChromeUtils.importESModule("resource:///modules/breeze/BreezeLayout.sys.mjs");

const TEST_PREFS = [
  "sidebar.verticalTabs",
  "sidebar.position_start",
  "sidebar.visibility",
  "breeze.sidebar.lastVisibility",
  "breeze.ui.compactToolbar",
  "breeze.ui.sidebarWidth",
  "breeze.ui.foldToRail",
  "breeze.ui.sidebarRail",
  "breeze.ui.sidebarUrlBar",
];

const activeMockWindows = new Set();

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
    style: {
      setProperty: (k, v) => styles.set(k, String(v)),
      getPropertyValue: (k) => styles.get(k) || "",
      removeProperty: (k) => styles.delete(k),
    },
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
    remove() {
      if (!el.parentNode) return;
      const idx = el.parentNode.children.indexOf(el);
      if (idx >= 0) {
        el.parentNode.children.splice(idx, 1);
      }
      el.parentNode = null;
    },
    contains(target) {
      if (!target) return false;
      if (target === el) return true;
      for (const child of children) {
        if (child.contains?.(target)) return true;
      }
      return false;
    },
    closest(selector) {
      if (selector === "#urlbar" && el.id === "urlbar") return el;
      return el.parentNode?.closest?.(selector) || null;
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

function makeFakeTimers() {
  let nextId = 1;
  const timers = new Map();
  return {
    setTimeout(fn, delay) {
      const id = nextId++;
      timers.set(id, { fn, delay });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    get pendingCount() {
      return timers.size;
    },
    flushAll() {
      for (const [id, entry] of Array.from(timers.entries())) {
        timers.delete(id);
        entry.fn();
      }
    },
  };
}

function makeMockWindow({ innerWidth = 1280, sidebarController } = {}) {
  const root = makeMockElement("html");
  root.clientWidth = innerWidth;

  const toolbox = makeMockElement("toolbox", "navigator-toolbox");
  const urlbar = makeMockElement("hbox", "urlbar");
  const urlbarInput = makeMockElement("input", "urlbar-input");
  urlbar.appendChild(urlbarInput);
  toolbox.appendChild(urlbar);
  root.appendChild(toolbox);

  const sidebarContainer = makeMockElement("box", "sidebar-container");
  const sidebarMain = makeMockElement("sidebar-main", "sidebar-main");
  sidebarMain.expanded = false;
  sidebarContainer.appendChild(sidebarMain);
  root.appendChild(sidebarContainer);

  const winTarget = makeMockElement("window");
  const timers = makeFakeTimers();

  let focusCalls = 0;
  let selectCalls = 0;
  let blurCalls = 0;
  let viewCloseCalls = 0;
  const startQueryCalls = [];

  const win = {
    closed: false,
    innerWidth,
    SidebarController: sidebarController,
    sidebarContainer,
    sidebarMain,
    timers,
    setTimeout: (fn, ms) => timers.setTimeout(fn, ms),
    clearTimeout: (id) => timers.clearTimeout(id),
    document: {
      documentElement: root,
      createElement: (tag) => makeMockElement(tag),
      createElementNS: (_ns, tag) => makeMockElement(tag),
      getElementById: (id) => findById(root, id),
      querySelector: (sel) => (sel === "sidebar-main" ? sidebarMain : null),
    },
    gURLBar: {
      inputField: urlbarInput,
      view: {
        close() {
          viewCloseCalls++;
        },
      },
      focus() {
        focusCalls++;
      },
      select() {
        selectCalls++;
      },
      blur() {
        blurCalls++;
      },
      startQuery(opts) {
        startQueryCalls.push(opts);
      },
      get focusCalls() {
        return focusCalls;
      },
      get selectCalls() {
        return selectCalls;
      },
      get blurCalls() {
        return blurCalls;
      },
      get viewCloseCalls() {
        return viewCloseCalls;
      },
      get startQueryCalls() {
        return startQueryCalls;
      },
    },
    winTarget,
    addEventListener: (type, fn, opts) => winTarget.addEventListener(type, fn, opts),
    dispatchEvent: (ev) => winTarget.dispatchEvent(ev),
    dispatchUnload: () => {
      if (win.closed) return;
      winTarget.dispatchEvent({ type: "unload", target: win });
      win.closed = true;
      activeMockWindows.delete(win);
    },
  };
  activeMockWindows.add(win);
  return win;
}

function resetTestPrefs() {
  for (const pref of TEST_PREFS) {
    Services.prefs.clearUserPref(pref);
  }
}

registerCleanupFunction(() => {
  for (const win of Array.from(activeMockWindows)) {
    detachLayoutController(win);
    win.dispatchUnload();
  }
  resetTestPrefs();
});

add_task(function test_floating_sidebar_state_and_attributes() {
  resetTestPrefs();
  Assert.equal(SIDEBAR_HOVER_EDGE_PX, 4);
  Assert.ok(SIDEBAR_REVEAL_DELAY_MS > 0, "Hover intent delay enabled");
  Assert.equal(SIDEBAR_HIDE_DELAY_MS, 180);

  const sidebarController = {
    _state: { launcherVisible: true, launcherExpanded: false },
  };
  const win = makeMockWindow({ sidebarController });
  const root = win.document.documentElement;

  Services.prefs.setBoolPref("sidebar.verticalTabs", true);
  Services.prefs.setBoolPref("breeze.ui.compactToolbar", false);
  Services.prefs.setStringPref("sidebar.visibility", "always-show");
  Services.prefs.setBoolPref("breeze.ui.sidebarUrlBar", true);

  syncLayoutAttributes(win);
  Assert.equal(root.getAttribute("breeze-floating-sidebar"), "false");
  Assert.equal(root.getAttribute("breeze-sidebar-urlbar"), "true");
  Assert.equal(getLayoutState().floatingSidebar, false);
  Assert.equal(getLayoutState().sidebarUrlBar, true);
  Assert.equal(sidebarController._state.launcherExpanded, false);

  // Compact Zen mode enables floating sidebar and forces launcherExpanded = true
  Services.prefs.setBoolPref("breeze.ui.compactToolbar", true);
  syncLayoutAttributes(win);
  Assert.equal(root.getAttribute("breeze-floating-sidebar"), "true");
  Assert.equal(getLayoutState().floatingSidebar, true);
  Assert.equal(sidebarController._state.launcherExpanded, true);
  Assert.equal(root.getAttribute("breeze-sidebar-rail"), "false");

  // Reveal and then disable floating mode -> revealed attribute cleared
  Assert.equal(revealFloatingSidebar(win), true);
  Assert.equal(isFloatingSidebarRevealed(win), true);
  Services.prefs.setBoolPref("breeze.ui.compactToolbar", false);
  Services.prefs.setStringPref("sidebar.visibility", "expand-on-hover");
  syncLayoutAttributes(win);
  Assert.equal(root.getAttribute("breeze-floating-sidebar"), "true");
  Assert.equal(getLayoutState().floatingSidebar, true);

  // Horizontal tabs disables floating sidebar and sidebar urlbar
  Services.prefs.setBoolPref("sidebar.verticalTabs", false);
  syncLayoutAttributes(win);
  Assert.equal(root.getAttribute("breeze-floating-sidebar"), "false");
  Assert.equal(root.getAttribute("breeze-sidebar-urlbar"), "false");
  Assert.equal(isFloatingSidebarRevealed(win), false);

  // toggleSidebarUrlBar toggles pref and attribute
  Services.prefs.setBoolPref("sidebar.verticalTabs", true);
  Assert.equal(toggleSidebarUrlBar(win), false);
  Assert.equal(root.getAttribute("breeze-sidebar-urlbar"), "false");
  Assert.equal(toggleSidebarUrlBar(win), true);
  Assert.equal(root.getAttribute("breeze-sidebar-urlbar"), "true");

  win.dispatchUnload();
});

add_task(function test_edge_hover_reveal_hide_and_overlay_guards() {
  resetTestPrefs();
  Services.prefs.setBoolPref("sidebar.verticalTabs", true);
  Services.prefs.setBoolPref("sidebar.position_start", true);
  Services.prefs.setBoolPref("breeze.ui.compactToolbar", true);
  Services.prefs.setStringPref("breeze.ui.sidebarWidth", "m");

  const sidebarController = {
    _state: { launcherVisible: true, launcherExpanded: false },
  };
  const win = makeMockWindow({ innerWidth: 1280, sidebarController });
  const root = win.document.documentElement;

  attachLayoutController(win);
  const edge = win.document.getElementById("breeze-sidebar-hover-edge");
  Assert.ok(edge, "Edge hover trigger injected");
  Assert.equal(edge.getAttribute("aria-hidden"), "true");

  // Exact left edge (clientX: 0) schedules reveal after hover-intent delay
  win.dispatchEvent({ type: "mousemove", clientX: 0 });
  Assert.equal(win.timers.pendingCount, 1);
  win.timers.flushAll();
  Assert.equal(isFloatingSidebarRevealed(win), true);
  Assert.equal(root.getAttribute("breeze-sidebar-revealed"), "true");
  Assert.equal(sidebarController._state.launcherExpanded, true);
  Assert.equal(win.sidebarMain.expanded, true);

  // Immediate hide works synchronously
  Assert.equal(hideFloatingSidebar(win, { immediate: true }), true);
  Assert.equal(isFloatingSidebarRevealed(win), false);

  // Near left edge (clientX: 3 <= 4) schedules reveal
  win.dispatchEvent({ type: "mousemove", clientX: 3 });
  win.timers.flushAll();
  Assert.equal(isFloatingSidebarRevealed(win), true);

  // Moving away to clientX: 500 schedules delayed hide
  win.dispatchEvent({ type: "mousemove", clientX: 500 });
  Assert.equal(isFloatingSidebarRevealed(win), true);
  Assert.equal(win.timers.pendingCount, 1);

  // Moving back inside sidebar hysteresis zone cancels pending hide timer
  const sbWidth = SIDEBAR_WIDTH_PRESETS.m;
  win.dispatchEvent({ type: "mousemove", clientX: sbWidth + 10 });
  Assert.equal(win.timers.pendingCount, 0);
  Assert.equal(isFloatingSidebarRevealed(win), true);

  // Sidebar container mouseleave schedules hide; mouseenter/focusin cancels
  win.sidebarContainer.dispatchEvent({ type: "mouseleave" });
  Assert.equal(win.timers.pendingCount, 1);
  win.sidebarContainer.dispatchEvent({ type: "mouseenter" });
  Assert.equal(win.timers.pendingCount, 0);
  win.sidebarContainer.dispatchEvent({ type: "mouseleave" });
  Assert.equal(win.timers.pendingCount, 1);
  win.sidebarContainer.dispatchEvent({ type: "focusin" });
  Assert.equal(win.timers.pendingCount, 0);

  // Moving away and flushing timer hides sidebar
  win.dispatchEvent({ type: "mousemove", clientX: 500 });
  Assert.equal(win.timers.pendingCount, 1);
  win.timers.flushAll();
  Assert.equal(isFloatingSidebarRevealed(win), false);

  // Edge element pointerenter schedules reveal; dragover reveals immediately
  edge.dispatchEvent({ type: "pointerenter" });
  win.timers.flushAll();
  Assert.equal(isFloatingSidebarRevealed(win), true);

  // Fullscreen blocks hover reveal and hides on entering fullscreen
  hideFloatingSidebar(win, { immediate: true });
  root.setAttribute("inDOMFullscreen", "true");
  win.dispatchEvent({ type: "mousemove", clientX: 0 });
  win.timers.flushAll();
  Assert.equal(isFloatingSidebarRevealed(win), false, "DOM fullscreen suppresses edge reveal");
  root.removeAttribute("inDOMFullscreen");
  revealFloatingSidebar(win);
  Assert.equal(isFloatingSidebarRevealed(win), true);
  root.setAttribute("inFullscreen", "true");
  win.dispatchEvent({ type: "fullscreen" });
  Assert.equal(isFloatingSidebarRevealed(win), false, "Entering fullscreen immediately hides sidebar");
  root.removeAttribute("inFullscreen");

  // Re-reveal for overlay guard checks
  revealFloatingSidebar(win);
  Assert.equal(isFloatingSidebarRevealed(win), true);

  // Floating URL bar blocks non-immediate hide
  openFloatingUrlBar(win);
  Assert.equal(hideFloatingSidebar(win), false);
  win.dispatchEvent({ type: "mousemove", clientX: 500 });
  Assert.equal(isFloatingSidebarRevealed(win), true);
  closeFloatingUrlBar(win);

  // Blocking overlay element also prevents hide after timer expires
  const spaceMenu = makeMockElement("div", "breeze-space-menu");
  root.appendChild(spaceMenu);
  win.dispatchEvent({ type: "mousemove", clientX: 500 });
  win.timers.flushAll();
  Assert.equal(isFloatingSidebarRevealed(win), true);
  spaceMenu.remove();

  // Once overlay is gone, moving away + flushing timer hides sidebar
  win.dispatchEvent({ type: "mousemove", clientX: 500 });
  win.timers.flushAll();
  Assert.equal(isFloatingSidebarRevealed(win), false);

  detachLayoutController(win);
  win.dispatchUnload();
});

add_task(function test_right_side_edge_trigger() {
  resetTestPrefs();
  Services.prefs.setBoolPref("sidebar.verticalTabs", true);
  Services.prefs.setBoolPref("sidebar.position_start", false);
  Services.prefs.setStringPref("sidebar.visibility", "expand-on-hover");
  Services.prefs.setStringPref("breeze.ui.sidebarWidth", "m");

  const win = makeMockWindow({ innerWidth: 1200 });
  attachLayoutController(win);

  // Exact right edge
  win.dispatchEvent({ type: "mousemove", clientX: win.innerWidth });
  win.timers.flushAll();
  Assert.equal(isFloatingSidebarRevealed(win), true);

  hideFloatingSidebar(win, { immediate: true });
  Assert.equal(isFloatingSidebarRevealed(win), false);

  // 3px inside right edge (within 4px hover zone, outside scrollbar clicks)
  win.dispatchEvent({ type: "mousemove", clientX: win.innerWidth - 3 });
  win.timers.flushAll();
  Assert.equal(isFloatingSidebarRevealed(win), true);

  // Moving inside sidebar keeps timer clear; moving far left hides after delay
  win.dispatchEvent({ type: "mousemove", clientX: 500 });
  Assert.equal(win.timers.pendingCount, 1);
  win.dispatchEvent({ type: "mousemove", clientX: win.innerWidth - 100 });
  Assert.equal(win.timers.pendingCount, 0);
  win.dispatchEvent({ type: "mousemove", clientX: 500 });
  win.timers.flushAll();
  Assert.equal(isFloatingSidebarRevealed(win), false);

  detachLayoutController(win);
  win.dispatchUnload();
});

add_task(function test_floating_urlbar_query_enter_escape_accel_l_and_detach() {
  resetTestPrefs();
  Services.prefs.setBoolPref("sidebar.verticalTabs", true);
  Services.prefs.setBoolPref("breeze.ui.compactToolbar", true);
  Services.prefs.setBoolPref("breeze.ui.sidebarUrlBar", true);

  const win = makeMockWindow();
  const root = win.document.documentElement;
  attachLayoutController(win);

  // Accel+L opens floating URL bar and triggers startQuery
  let prevented = false;
  let stopped = false;
  win.dispatchEvent({
    type: "keydown",
    ctrlKey: true,
    altKey: false,
    shiftKey: false,
    key: "l",
    preventDefault: () => {
      prevented = true;
    },
    stopPropagation: () => {
      stopped = true;
    },
  });
  Assert.ok(prevented, "Accel+L calls preventDefault");
  Assert.ok(stopped, "Accel+L calls stopPropagation");
  Assert.equal(isFloatingUrlBarOpen(win), true);
  Assert.equal(win.gURLBar.focusCalls, 1);
  Assert.equal(win.gURLBar.selectCalls, 1);
  Assert.equal(win.gURLBar.startQueryCalls.length, 1);
  Assert.deepEqual(win.gURLBar.startQueryCalls[0], { allowAutofill: false });

  // Escape closes floating URL bar, view, and blurs input
  win.dispatchEvent({
    type: "keydown",
    key: "Escape",
    preventDefault: () => {},
  });
  Assert.equal(isFloatingUrlBarOpen(win), false);
  Assert.equal(win.gURLBar.viewCloseCalls, 1);
  Assert.equal(win.gURLBar.blurCalls, 1);

  // Enter submits and schedules clean close
  Assert.equal(openFloatingUrlBar(win), true);
  Assert.equal(win.gURLBar.startQueryCalls.length, 2);
  win.gURLBar.inputField.dispatchEvent({
    type: "keydown",
    key: "Enter",
    defaultPrevented: false,
  });
  Assert.equal(isFloatingUrlBarOpen(win), true);
  win.timers.flushAll();
  Assert.equal(isFloatingUrlBarOpen(win), false);
  Assert.equal(win.gURLBar.viewCloseCalls, 2);
  Assert.equal(win.gURLBar.blurCalls, 2);

  // Reveal sidebar, schedule hide, open URL bar, then detach must clean everything up
  revealFloatingSidebar(win);
  win.dispatchEvent({ type: "mousemove", clientX: 500 });
  Assert.equal(isFloatingSidebarRevealed(win), true);
  Assert.equal(openFloatingUrlBar(win), true);
  const edge = win.document.getElementById("breeze-sidebar-hover-edge");
  const backdrop = win.document.getElementById("breeze-floating-urlbar-backdrop");

  detachLayoutController(win);

  Assert.equal(win.timers.pendingCount, 0, "Pending hide timer cleared on detach");
  Assert.equal(win.document.getElementById("breeze-sidebar-hover-edge"), null);
  Assert.equal(win.document.getElementById("breeze-floating-urlbar-backdrop"), null);
  Assert.equal(isFloatingUrlBarOpen(win), false);
  Assert.ok(!root.hasAttribute("breeze-sidebar-revealed"));
  Assert.ok(!root.hasAttribute("breeze-floating-sidebar"));
  Assert.ok(!root.hasAttribute("breeze-sidebar-urlbar"));
  Assert.ok(!root.hasAttribute("breeze-floating-urlbar"));
  Assert.equal(win.winTarget.listenerCount(), 0, "Zero lingering window listeners");
  Assert.equal(edge.listenerCount(), 0, "Zero lingering edge listeners");
  Assert.equal(win.sidebarContainer.listenerCount(), 0, "Zero lingering sidebarContainer listeners");
  Assert.equal(backdrop.listenerCount(), 0, "Zero lingering backdrop listeners");
  Assert.equal(win.gURLBar.inputField.listenerCount(), 0, "Zero lingering inputField listeners");

  win.dispatchUnload();
});

add_task(function test_floating_sidebar_continuous_motion_does_not_reset_hide_timer() {
  resetTestPrefs();
  Services.prefs.setBoolPref("sidebar.verticalTabs", true);
  Services.prefs.setBoolPref("sidebar.position_start", true);
  Services.prefs.setBoolPref("breeze.ui.compactToolbar", true);
  Services.prefs.setStringPref("breeze.ui.sidebarWidth", "m");

  const win = makeMockWindow({ innerWidth: 1280 });
  const scheduledIds = [];
  const clearedIds = [];
  const origSetTimeout = win.setTimeout;
  const origClearTimeout = win.clearTimeout;
  win.setTimeout = (fn, ms) => {
    const id = origSetTimeout(fn, ms);
    scheduledIds.push(id);
    return id;
  };
  win.clearTimeout = (id) => {
    clearedIds.push(id);
    origClearTimeout(id);
  };

  attachLayoutController(win);
  revealFloatingSidebar(win);
  Assert.equal(isFloatingSidebarRevealed(win), true);

  for (const clientX of [400, 450, 500, 560, 620]) {
    win.dispatchEvent({ type: "mousemove", clientX });
  }

  Assert.equal(
    scheduledIds.length,
    1,
    "Continuous mousemove outside sidebar schedules the hide timer only once"
  );
  Assert.equal(
    clearedIds.length,
    0,
    "Continuous mousemove outside sidebar does not cancel or replace the hide timer"
  );
  Assert.equal(win.timers.pendingCount, 1, "Single pending hide timer remains armed");
  Assert.equal(
    isFloatingSidebarRevealed(win),
    true,
    "Sidebar stays revealed until hide timer fires"
  );

  win.timers.flushAll();
  Assert.equal(isFloatingSidebarRevealed(win), false, "Sidebar hides cleanly after timer fires");
  Assert.equal(win.timers.pendingCount, 0);

  detachLayoutController(win);
  win.dispatchUnload();
});

add_task(function test_floating_urlbar_newtab_search_hide_sheet_lifecycle() {
  resetTestPrefs();
  Services.prefs.setBoolPref("sidebar.verticalTabs", true);
  Services.prefs.setBoolPref("breeze.ui.compactToolbar", true);
  Services.prefs.setBoolPref("breeze.ui.sidebarUrlBar", true);

  const expectedCss =
    '@-moz-document url("about:newtab"), url("about:home") { .search-wrapper .search-inner-wrapper { visibility: hidden !important; pointer-events: none !important; } }';
  let sss = null;
  let sheetUri = null;
  try {
    sss = Cc["@mozilla.org/content/style-sheet-service;1"].getService(
      Ci.nsIStyleSheetService
    );
    sheetUri = Services.io.newURI(
      `data:text/css;charset=utf-8,${encodeURIComponent(expectedCss)}`
    );
  } catch {
    // Minimal mock environment without nsIStyleSheetService
  }

  const win1 = makeMockWindow();
  const win2 = makeMockWindow();
  attachLayoutController(win1);
  attachLayoutController(win2);

  if (sss && sheetUri) {
    Assert.equal(
      sss.sheetRegistered(sheetUri, sss.USER_SHEET),
      false,
      "New tab search hide sheet is not registered initially"
    );
  }

  Assert.equal(openFloatingUrlBar(win1), true);
  Assert.equal(isFloatingUrlBarOpen(win1), true);
  if (sss && sheetUri) {
    Assert.equal(
      sss.sheetRegistered(sheetUri, sss.USER_SHEET),
      true,
      "New tab search hide sheet registers when floating URL bar opens"
    );
  }

  // Opening on second window keeps sheet registered; closing first window preserves it
  Assert.equal(openFloatingUrlBar(win2), true);
  Assert.equal(closeFloatingUrlBar(win1), true);
  Assert.equal(closeFloatingUrlBar(win1), false, "Double close is a safe no-op");
  if (sss && sheetUri) {
    Assert.equal(
      sss.sheetRegistered(sheetUri, sss.USER_SHEET),
      true,
      "Sheet stays registered while second window floating URL bar is open"
    );
  }

  // Closing last window unregisters sheet cleanly
  Assert.equal(closeFloatingUrlBar(win2), true);
  if (sss && sheetUri) {
    Assert.equal(
      sss.sheetRegistered(sheetUri, sss.USER_SHEET),
      false,
      "Sheet unregisters when last floating URL bar closes"
    );
  }

  // Detaching while open also cleans up state and unregisters sheet
  Assert.equal(openFloatingUrlBar(win1), true);
  detachLayoutController(win1);
  Assert.equal(isFloatingUrlBarOpen(win1), false);
  if (sss && sheetUri) {
    Assert.equal(
      sss.sheetRegistered(sheetUri, sss.USER_SHEET),
      false,
      "Sheet unregisters when layout controller detaches"
    );
  }

  detachLayoutController(win2);
  win1.dispatchUnload();
  win2.dispatchUnload();
});
