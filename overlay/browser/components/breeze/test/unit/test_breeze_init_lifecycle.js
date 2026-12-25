/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { initBreezeWindow } = ChromeUtils.importESModule(
  "resource:///modules/breeze/BreezeInit.sys.mjs"
);

const DELAYED_STARTUP_TOPIC = "browser-delayed-startup-finished";

const activeMockWindows = new Set();

function getObservers(topic) {
  return [...Services.obs.enumerateObservers(topic)].map((o) => o?.wrappedJSObject || o);
}

function flushIdleDispatch() {
  return new Promise((resolve) => ChromeUtils.idleDispatch(resolve));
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
    maxLength: 0,
    style: {
      colorScheme: "",
      backgroundColor: "",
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
    querySelector: () => null,
    querySelectorAll: () => [],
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

function makeMockWindow({ gBrowserInit } = {}) {
  const root = makeMockElement("html");
  root.appendChild(makeMockElement("vbox", "sidebar-container"));
  root.appendChild(makeMockElement("hbox", "page-action-buttons"));

  const tabContainer = makeMockElement("tabs", "tabbrowser-tabs");
  const winTarget = makeMockElement("window");

  const win = {
    closed: false,
    document: {
      documentElement: root,
      createElement: (tag) => makeMockElement(tag),
      createElementNS: (_ns, tag) => makeMockElement(tag),
      createXULElement: (tag) => makeMockElement(tag),
      getElementById: (id) => findById(root, id),
      querySelector: () => null,
    },
    gBrowser: {
      tabs: [],
      selectedTab: null,
      selectedBrowser: { currentURI: { spec: "https://example.org/" } },
      tabContainer,
      addTab: () => ({}),
    },
    addEventListener: (type, fn, opts) => winTarget.addEventListener(type, fn, opts),
    dispatchUnload: () => {
      if (win.closed) return;
      winTarget.dispatchEvent({ type: "unload", target: win });
      win.closed = true;
      activeMockWindows.delete(win);
    },
  };
  if (gBrowserInit !== undefined) {
    win.gBrowserInit = gBrowserInit;
  }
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
    "layout.css.prefers-color-scheme.content-override",
    "browser.sessionstore.restore_on_demand",
    "browser.tabs.fadeOutUnloadedTabs",
    "browser.tabs.fadeOutExplicitlyUnloadedTabs",
  ]) {
    Services.prefs.clearUserPref(pref);
  }
});

add_task(async function test_breeze_init_waits_for_delayed_startup() {
  const beforeSet = new Set(getObservers(DELAYED_STARTUP_TOPIC));
  const win = makeMockWindow({ gBrowserInit: { delayedStartupFinished: false } });
  const otherWin = makeMockWindow({ gBrowserInit: { delayedStartupFinished: false } });
  const root = win.document.documentElement;

  initBreezeWindow(win);

  // Theme & Layout attach synchronously on first call
  Assert.ok(root.hasAttribute("breeze-theme"), "Theme attaches synchronously");
  Assert.ok(root.hasAttribute("breeze-look"), "Look attaches synchronously");
  Assert.ok(root.hasAttribute("breeze-tabs-layout"), "Layout attaches synchronously");
  Assert.ok(root.hasAttribute("breeze-sidebar-side"), "Sidebar side attaches synchronously");

  // Secondary controllers wait for browser-delayed-startup-finished
  const added = getObservers(DELAYED_STARTUP_TOPIC).filter((o) => !beforeSet.has(o));
  Assert.equal(
    added.length,
    1,
    "Delayed startup observer registered while delayedStartupFinished is false"
  );
  const breezeObs = added[0];
  Assert.equal(win.document.getElementById("breeze-space-dock"), null);
  Assert.equal(win.document.getElementById("breeze-shield-indicator"), null);
  Assert.equal(win.document.getElementById("breeze-keyset"), null);
  Assert.ok(!root.hasAttribute("breeze-dim-sleeping"));

  // Notification for another window must be ignored
  Services.obs.notifyObservers(otherWin, DELAYED_STARTUP_TOPIC);
  await flushIdleDispatch();
  Assert.ok(
    getObservers(DELAYED_STARTUP_TOPIC).includes(breezeObs),
    "Breeze observer remains registered after wrong-subject notification"
  );
  Assert.equal(win.document.getElementById("breeze-space-dock"), null);
  Assert.equal(win.document.getElementById("breeze-shield-indicator"), null);
  Assert.equal(win.document.getElementById("breeze-keyset"), null);

  // Matching notification unregisters observer and schedules deferred attach via idleDispatch
  Services.obs.notifyObservers(win, DELAYED_STARTUP_TOPIC);
  Assert.ok(
    !getObservers(DELAYED_STARTUP_TOPIC).includes(breezeObs),
    "Observer removed once matching browser-delayed-startup-finished fires"
  );
  Assert.equal(
    win.document.getElementById("breeze-space-dock"),
    null,
    "Deferred attach waits for idleDispatch turn"
  );

  await flushIdleDispatch();
  Assert.ok(win.document.getElementById("breeze-space-dock"), "Spaces dock attached");
  Assert.ok(win.document.getElementById("breeze-shield-indicator"), "Shield indicator attached");
  Assert.ok(win.document.getElementById("breeze-keyset"), "Shortcuts keyset attached");
  Assert.ok(root.hasAttribute("breeze-dim-sleeping"), "TabSleep attrs attached");

  win.dispatchUnload();
  otherWin.dispatchUnload();
  Assert.equal(win.document.getElementById("breeze-space-dock"), null);
  Assert.equal(win.document.getElementById("breeze-shield-indicator"), null);
  Assert.equal(win.document.getElementById("breeze-keyset"), null);
});

add_task(async function test_breeze_init_early_unload_before_delayed_startup() {
  const beforeSet = new Set(getObservers(DELAYED_STARTUP_TOPIC));
  const win = makeMockWindow({ gBrowserInit: { delayedStartupFinished: false } });
  const root = win.document.documentElement;

  initBreezeWindow(win);
  const added = getObservers(DELAYED_STARTUP_TOPIC).filter((o) => !beforeSet.has(o));
  Assert.equal(added.length, 1);
  const breezeObs = added[0];
  Assert.ok(root.hasAttribute("breeze-theme"));

  win.dispatchUnload();
  Assert.ok(
    !getObservers(DELAYED_STARTUP_TOPIC).includes(breezeObs),
    "Unload before delayed startup removes observer cleanly"
  );

  // Late notification after unload must not attach anything
  Services.obs.notifyObservers(win, DELAYED_STARTUP_TOPIC);
  await flushIdleDispatch();
  Assert.equal(win.document.getElementById("breeze-space-dock"), null);
  Assert.equal(win.document.getElementById("breeze-shield-indicator"), null);
  Assert.equal(win.document.getElementById("breeze-keyset"), null);
  Assert.ok(!root.hasAttribute("breeze-dim-sleeping"));
});

add_task(async function test_breeze_init_immediate_when_delayed_startup_finished_or_missing() {
  for (const gBrowserInit of [{ delayedStartupFinished: true }, undefined]) {
    const beforeSet = new Set(getObservers(DELAYED_STARTUP_TOPIC));
    const win = makeMockWindow({ gBrowserInit });
    const root = win.document.documentElement;

    initBreezeWindow(win);
    Assert.ok(root.hasAttribute("breeze-theme"));
    Assert.ok(root.hasAttribute("breeze-tabs-layout"));
    Assert.equal(
      getObservers(DELAYED_STARTUP_TOPIC).filter((o) => !beforeSet.has(o)).length,
      0,
      "No delayed startup observer registered when already finished or gBrowserInit missing"
    );
    Assert.equal(win.document.getElementById("breeze-space-dock"), null);

    await flushIdleDispatch();
    Assert.ok(win.document.getElementById("breeze-space-dock"), "Spaces dock attached via idleDispatch");
    Assert.ok(win.document.getElementById("breeze-shield-indicator"), "Shield attached via idleDispatch");
    Assert.ok(win.document.getElementById("breeze-keyset"), "Shortcuts attached via idleDispatch");
    Assert.ok(root.hasAttribute("breeze-dim-sleeping"), "TabSleep attached via idleDispatch");

    win.dispatchUnload();
  }
});

add_task(async function test_breeze_init_skips_chrome_controllers_on_popup_windows() {
  const win = makeMockWindow({ gBrowserInit: { isPopupWindow: true, delayedStartupFinished: true } });
  const root = win.document.documentElement;
  root.setAttribute("popup-window", "true");

  initBreezeWindow(win);
  await flushIdleDispatch();

  Assert.equal(root.getAttribute("breeze-popup-window"), "true");
  Assert.ok(root.hasAttribute("breeze-theme"), "Popup still receives theme tokens");
  Assert.ok(!root.hasAttribute("breeze-tabs-layout"), "Popup skips BreezeLayout overrides");
  Assert.equal(win.document.getElementById("breeze-space-dock"), null, "Popup skips Spaces dock");
  Assert.equal(win.document.getElementById("breeze-keyset"), null, "Popup skips BreezeShortcuts");

  win.dispatchUnload();
});
