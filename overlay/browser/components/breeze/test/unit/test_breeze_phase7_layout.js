/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const {
  SIDEBAR_WIDTH_PRESETS,
  normalizeSidebarWidthPreset,
  getLayoutState,
  syncLayoutAttributes,
  toggleCompactToolbar,
  setSidebarWidthPreset,
  cycleSidebarWidthPreset,
  toggleSidebarFold,
  openFloatingUrlBar,
  closeFloatingUrlBar,
  toggleFloatingUrlBar,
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

function makeMockWindow({ sidebarController } = {}) {
  const root = makeMockElement("html");
  const toolbox = makeMockElement("toolbox", "navigator-toolbox");
  const urlbar = makeMockElement("hbox", "urlbar");
  const urlbarInput = makeMockElement("input", "urlbar-input");
  const urlbarChild = makeMockElement("div", "urlbar-go-button");
  urlbar.appendChild(urlbarInput);
  urlbar.appendChild(urlbarChild);
  toolbox.appendChild(urlbar);
  root.appendChild(toolbox);

  const outsideEl = makeMockElement("div", "outside-target");
  root.appendChild(outsideEl);

  const winTarget = makeMockElement("window");
  let focusCalls = 0;
  let selectCalls = 0;

  const win = {
    closed: false,
    SidebarController: sidebarController,
    document: {
      documentElement: root,
      createElement: (tag) => makeMockElement(tag),
      createElementNS: (_ns, tag) => makeMockElement(tag),
      getElementById: (id) => findById(root, id),
    },
    gURLBar: {
      inputField: urlbarInput,
      focus: () => {
        focusCalls++;
      },
      select: () => {
        selectCalls++;
      },
      get focusCalls() {
        return focusCalls;
      },
      get selectCalls() {
        return selectCalls;
      },
    },
    urlbarChild,
    outsideEl,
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

add_task(function test_sidebar_width_presets_and_compact_toolbar() {
  resetTestPrefs();
  Assert.deepEqual(SIDEBAR_WIDTH_PRESETS, { s: 190, m: 240, l: 300 });
  Assert.ok(Object.isFrozen(SIDEBAR_WIDTH_PRESETS));

  Assert.equal(normalizeSidebarWidthPreset("s"), "s");
  Assert.equal(normalizeSidebarWidthPreset(" M "), "m");
  Assert.equal(normalizeSidebarWidthPreset("L"), "l");
  Assert.equal(normalizeSidebarWidthPreset("xl"), "m");
  Assert.equal(normalizeSidebarWidthPreset(null), "m");

  const win = makeMockWindow();
  const root = win.document.documentElement;

  Services.prefs.setBoolPref("sidebar.verticalTabs", true);
  Services.prefs.setBoolPref("sidebar.position_start", true);
  Services.prefs.setStringPref("sidebar.visibility", "always-show");

  syncLayoutAttributes(win);
  Assert.equal(root.getAttribute("breeze-compact-toolbar"), "false");
  Assert.equal(root.getAttribute("breeze-sidebar-width"), "m");
  Assert.equal(root.style.getPropertyValue("--breeze-sidebar-width"), "240px");
  Assert.equal(root.getAttribute("breeze-sidebar-rail"), "false");

  Assert.equal(setSidebarWidthPreset("s", win), "s");
  Assert.equal(root.getAttribute("breeze-sidebar-width"), "s");
  Assert.equal(root.style.getPropertyValue("--breeze-sidebar-width"), "190px");

  Assert.equal(cycleSidebarWidthPreset(win), "m");
  Assert.equal(root.style.getPropertyValue("--breeze-sidebar-width"), "240px");
  Assert.equal(cycleSidebarWidthPreset(win), "l");
  Assert.equal(root.style.getPropertyValue("--breeze-sidebar-width"), "300px");
  Assert.equal(cycleSidebarWidthPreset(win), "s");
  Assert.equal(root.style.getPropertyValue("--breeze-sidebar-width"), "190px");

  Assert.equal(toggleCompactToolbar(win), true);
  Assert.equal(root.getAttribute("breeze-compact-toolbar"), "true");
  Assert.equal(toggleCompactToolbar(win), false);
  Assert.equal(root.getAttribute("breeze-compact-toolbar"), "false");

  const state = getLayoutState();
  Assert.equal(state.compactToolbar, false);
  Assert.equal(state.sidebarWidth, "s");
  Assert.equal(state.foldToRail, true);
  Assert.equal(state.sidebarRail, false);

  win.dispatchUnload();
});

add_task(function test_toggle_sidebar_fold_rail_and_hide_modes() {
  resetTestPrefs();
  Services.prefs.setBoolPref("sidebar.verticalTabs", true);
  Services.prefs.setStringPref("sidebar.visibility", "always-show");

  let toolbarButtonUpdates = 0;
  let toolbarClicks = 0;
  const sidebarController = {
    _state: { launcherVisible: true, launcherExpanded: true },
    updateToolbarButton() {
      toolbarButtonUpdates++;
    },
    handleToolbarButtonClick() {
      toolbarClicks++;
      sidebarController._state.launcherVisible = !sidebarController._state.launcherVisible;
    },
  };
  const win = makeMockWindow({ sidebarController });
  const root = win.document.documentElement;

  // foldToRail = true (default): folds to compact icon rail instead of hiding completely
  Services.prefs.setBoolPref("breeze.ui.foldToRail", true);
  Assert.equal(toggleSidebarFold(win), "rail");
  Assert.equal(sidebarController._state.launcherExpanded, false);
  Assert.equal(toolbarButtonUpdates, 1);
  Assert.equal(Services.prefs.getBoolPref("breeze.ui.sidebarRail"), true);
  Assert.equal(root.getAttribute("breeze-sidebar-rail"), "true");

  Assert.equal(toggleSidebarFold(win), "always-show");
  Assert.equal(sidebarController._state.launcherExpanded, true);
  Assert.equal(toolbarButtonUpdates, 2);
  Assert.equal(Services.prefs.getBoolPref("breeze.ui.sidebarRail"), false);
  Assert.equal(root.getAttribute("breeze-sidebar-rail"), "false");

  // foldToRail = false: falls back to hide-sidebar <-> always-show
  Services.prefs.setBoolPref("breeze.ui.foldToRail", false);
  Assert.equal(toggleSidebarFold(win), "hide-sidebar");
  Assert.equal(Services.prefs.getStringPref("sidebar.visibility"), "hide-sidebar");
  Assert.equal(toolbarClicks, 1);

  Assert.equal(toggleSidebarFold(win), "always-show");
  Assert.equal(Services.prefs.getStringPref("sidebar.visibility"), "always-show");
  Assert.equal(toolbarClicks, 2);

  // Horizontal top tabs: returns current visibility without folding
  Services.prefs.setBoolPref("sidebar.verticalTabs", false);
  Services.prefs.setStringPref("sidebar.visibility", "hide-sidebar");
  Assert.equal(toggleSidebarFold(win), "hide-sidebar");

  win.dispatchUnload();
});

add_task(async function test_floating_urlbar_and_detach_cleanup() {
  resetTestPrefs();
  const win = makeMockWindow();
  const root = win.document.documentElement;

  attachLayoutController(win);
  Assert.equal(isFloatingUrlBarOpen(win), false);

  // Open via toggleFloatingUrlBar
  Assert.equal(toggleFloatingUrlBar(win), true);
  Assert.equal(isFloatingUrlBarOpen(win), true);
  Assert.equal(root.getAttribute("breeze-floating-urlbar"), "true");
  Assert.equal(win.gURLBar.focusCalls, 1);
  Assert.equal(win.gURLBar.selectCalls, 1);

  const backdrop = win.document.getElementById("breeze-floating-urlbar-backdrop");
  Assert.ok(backdrop, "Backdrop element injected");
  Assert.equal(root.children[0], backdrop, "Backdrop inserted before #navigator-toolbox");

  // Blur to element inside #urlbar must NOT close floating URL bar
  win.gURLBar.inputField.dispatchEvent({ type: "blur", relatedTarget: win.urlbarChild });
  Assert.equal(isFloatingUrlBarOpen(win), true);

  // Blur to element outside #urlbar closes floating URL bar after deferred click-safe delay
  win.gURLBar.inputField.dispatchEvent({ type: "blur", relatedTarget: win.outsideEl });
  await new Promise((resolve) => {
    const timer = Cc["@mozilla.org/timer;1"].createInstance(Ci.nsITimer);
    timer.initWithCallback(resolve, 100, Ci.nsITimer.TYPE_ONE_SHOT);
  });
  Assert.equal(isFloatingUrlBarOpen(win), false);
  Assert.ok(!root.hasAttribute("breeze-floating-urlbar"));
  Assert.equal(win.document.getElementById("breeze-floating-urlbar-backdrop"), null);

  // Escape closes and calls preventDefault
  Assert.equal(openFloatingUrlBar(win), true);
  let prevented = false;
  win.dispatchEvent({
    type: "keydown",
    key: "Escape",
    preventDefault: () => {
      prevented = true;
    },
  });
  Assert.ok(prevented, "Escape calls preventDefault()");
  Assert.equal(isFloatingUrlBarOpen(win), false);

  // Backdrop mousedown closes
  Assert.equal(openFloatingUrlBar(win), true);
  const backdrop2 = win.document.getElementById("breeze-floating-urlbar-backdrop");
  backdrop2.dispatchEvent({ type: "mousedown", preventDefault: () => {} });
  Assert.equal(isFloatingUrlBarOpen(win), false);

  // Pref observer reacts while attached
  Services.prefs.setBoolPref("breeze.ui.compactToolbar", true);
  Assert.equal(root.getAttribute("breeze-compact-toolbar"), "true");
  Services.prefs.setStringPref("breeze.ui.sidebarWidth", "l");
  Assert.equal(root.getAttribute("breeze-sidebar-width"), "l");
  Assert.equal(root.style.getPropertyValue("--breeze-sidebar-width"), "300px");

  // Open again, then detachLayoutController must close floating URL bar and clear listeners/observers
  Assert.equal(toggleFloatingUrlBar(win), true);
  Assert.equal(isFloatingUrlBarOpen(win), true);
  const backdrop3 = win.document.getElementById("breeze-floating-urlbar-backdrop");

  detachLayoutController(win);

  Assert.equal(isFloatingUrlBarOpen(win), false);
  Assert.ok(!root.hasAttribute("breeze-floating-urlbar"));
  Assert.equal(win.document.getElementById("breeze-floating-urlbar-backdrop"), null);
  Assert.equal(win.winTarget.listenerCount(), 0, "Zero lingering window listeners after detach");
  Assert.equal(backdrop3.listenerCount(), 0, "Zero lingering backdrop listeners after detach");
  Assert.equal(
    win.gURLBar.inputField.listenerCount(),
    0,
    "Zero lingering urlbar inputField listeners after detach"
  );

  // Detach cleans up layout attributes and pref changes after detach must not mutate detached window
  Assert.equal(root.getAttribute("breeze-compact-toolbar"), null);
  Services.prefs.setBoolPref("breeze.ui.compactToolbar", true);
  Assert.equal(root.getAttribute("breeze-compact-toolbar"), null);
  Services.prefs.setBoolPref("breeze.ui.compactToolbar", false);
  Assert.equal(root.getAttribute("breeze-compact-toolbar"), null);

  win.dispatchUnload();
});
