/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const {
  ABOUT_BREEZE_URI,
  ABOUT_WELCOME_URI,
  BREEZE_PREFERENCES_CHROME_URI,
  BREEZE_WELCOME_CHROME_URI,
  registerAboutPages,
  unregisterAboutPages,
  isAboutPageRegistered,
  attachAppMenuEntry,
  detachAppMenuEntry,
} = ChromeUtils.importESModule("resource:///modules/breeze/BreezeAbout.sys.mjs");
const {
  BREEZE_SHORTCUTS,
  isMacPlatform,
  parseShortcutCombo,
  formatShortcutCombo,
  resolveEffectiveShortcuts,
  detectShortcutConflicts,
} = ChromeUtils.importESModule("resource:///modules/breeze/BreezeShortcuts.sys.mjs");

function makeMockNode(tagName, id = "") {
  const attrs = new Map();
  const children = [];
  const listeners = new Map();

  const node = {
    tagName,
    get id() {
      return attrs.get("id") || "";
    },
    set id(v) {
      if (v) attrs.set("id", String(v));
      else attrs.delete("id");
    },
    className: "",
    parentNode: null,
    children,
    setAttribute(k, v) {
      attrs.set(k, String(v));
    },
    getAttribute(k) {
      return attrs.has(k) ? attrs.get(k) : null;
    },
    appendChild(child) {
      if (child.parentNode && child.parentNode !== node) {
        child.remove();
      }
      child.parentNode = node;
      children.push(child);
      return child;
    },
    insertBefore(newNode, refNode) {
      if (newNode.parentNode && newNode.parentNode !== node) {
        newNode.remove();
      }
      newNode.parentNode = node;
      const idx = children.indexOf(refNode);
      if (idx >= 0) {
        children.splice(idx, 0, newNode);
      } else {
        children.push(newNode);
      }
      return newNode;
    },
    remove() {
      if (!node.parentNode) return;
      const idx = node.parentNode.children.indexOf(node);
      if (idx >= 0) {
        node.parentNode.children.splice(idx, 1);
      }
      node.parentNode = null;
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
  if (id) node.id = id;
  return node;
}

function findNodeById(node, targetId) {
  if (!node) return null;
  if (node.id === targetId) return node;
  for (const child of node.children) {
    const hit = findNodeById(child, targetId);
    if (hit) return hit;
  }
  return null;
}

registerCleanupFunction(() => {
  unregisterAboutPages();
});

add_task(async function test_phase7_cross_platform_accel_shortcuts() {
  Assert.equal(isMacPlatform("Darwin"), true);
  Assert.equal(isMacPlatform("Linux"), false);
  Assert.equal(isMacPlatform("WINNT"), false);

  const linuxAccel = parseShortcutCombo("Accel+K", { isMac: false });
  Assert.deepEqual(linuxAccel, { ctrl: true, alt: false, shift: false, meta: false, key: "k" });
  Assert.equal(formatShortcutCombo(linuxAccel, { isMac: false }), "Ctrl+K");

  const macAccel = parseShortcutCombo("Accel+K", { isMac: true });
  Assert.deepEqual(macAccel, { ctrl: false, alt: false, shift: false, meta: true, key: "k" });
  Assert.equal(formatShortcutCombo(macAccel, { isMac: true }), "Cmd+K");

  const cmdOrCtrlMac = parseShortcutCombo("CmdOrCtrl+Shift+C", { isMac: true });
  Assert.deepEqual(cmdOrCtrlMac, { ctrl: false, alt: false, shift: true, meta: true, key: "c" });
  Assert.equal(formatShortcutCombo(cmdOrCtrlMac, { isMac: true }), "Shift+Cmd+C");

  const superLinux = parseShortcutCombo("Super+K", { isMac: false });
  Assert.equal(formatShortcutCombo(superLinux, { isMac: false }), "Super+K");

  Assert.deepEqual(
    detectShortcutConflicts({}, { isMac: false }),
    [],
    "Zero default shortcut conflicts on Linux/Windows"
  );
  Assert.deepEqual(
    detectShortcutConflicts({}, { isMac: true }),
    [],
    "Zero default shortcut conflicts on macOS"
  );

  const byId = new Map(BREEZE_SHORTCUTS.map((cmd) => [cmd.id, cmd]));
  Assert.equal(byId.get("view.floatingUrlBar")?.defaultCombo, "Alt+E");
  Assert.equal(byId.get("view.compactToolbar")?.defaultCombo, "Accel+Alt+T");
  Assert.ok(byId.has("view.sidebarWidth"), "view.sidebarWidth command exists");
  Assert.equal(byId.get("view.sidebarWidth")?.defaultCombo, null);
  for (let i = 1; i <= 9; i++) {
    Assert.equal(byId.get(`spaces.jump${i}`)?.defaultCombo, `Accel+Alt+${i}`);
  }

  const macEffective = resolveEffectiveShortcuts({}, { isMac: true });
  Assert.equal(macEffective.get("tabs.search")?.meta, true);
  Assert.equal(macEffective.get("tabs.search")?.ctrl, false);
  Assert.equal(macEffective.get("view.compactToolbar")?.meta, true);
  Assert.equal(macEffective.get("view.compactToolbar")?.alt, true);
  Assert.equal(macEffective.get("view.compactToolbar")?.key, "t");
});

add_task(async function test_phase7_about_pages_registration_and_security_flags() {
  unregisterAboutPages();

  const first = registerAboutPages();
  Assert.ok(
    first.registered.includes("@mozilla.org/network/protocol/about;1?what=breeze") ||
      first.alreadyRegistered.includes("@mozilla.org/network/protocol/about;1?what=breeze")
  );
  Assert.ok(
    first.registered.includes("@mozilla.org/network/protocol/about;1?what=breeze-welcome") ||
      first.alreadyRegistered.includes("@mozilla.org/network/protocol/about;1?what=breeze-welcome")
  );
  Assert.equal(isAboutPageRegistered("breeze"), true);
  Assert.equal(isAboutPageRegistered("breeze-welcome"), true);

  // Idempotent second call must not re-register
  const second = registerAboutPages();
  Assert.deepEqual(second.registered, []);
  Assert.equal(second.alreadyRegistered.length, 2);

  for (const [contractID, aboutSpec, chromeSpec] of [
    [
      "@mozilla.org/network/protocol/about;1?what=breeze",
      ABOUT_BREEZE_URI,
      BREEZE_PREFERENCES_CHROME_URI,
    ],
    [
      "@mozilla.org/network/protocol/about;1?what=breeze-welcome",
      ABOUT_WELCOME_URI,
      BREEZE_WELCOME_CHROME_URI,
    ],
  ]) {
    const aboutModule = Cc[contractID].getService(Ci.nsIAboutModule);
    const uri = Services.io.newURI(aboutSpec);
    const flags = aboutModule.getURIFlags(uri);

    Assert.notEqual(
      flags & Ci.nsIAboutModule.ALLOW_SCRIPT,
      0,
      `${aboutSpec} must allow chrome script`
    );
    Assert.equal(
      flags & Ci.nsIAboutModule.URI_SAFE_FOR_UNTRUSTED_CONTENT,
      0,
      `${aboutSpec} must NEVER set URI_SAFE_FOR_UNTRUSTED_CONTENT`
    );
    Assert.equal(
      flags & Ci.nsIAboutModule.URI_MUST_LOAD_IN_CHILD,
      0,
      `${aboutSpec} must NEVER set URI_MUST_LOAD_IN_CHILD`
    );
    if (Ci.nsIAboutModule.IS_SECURE_CHROME_UI) {
      Assert.notEqual(
        flags & Ci.nsIAboutModule.IS_SECURE_CHROME_UI,
        0,
        `${aboutSpec} should set IS_SECURE_CHROME_UI`
      );
    }
    Assert.equal(aboutModule.getChromeURI(uri).spec, chromeSpec);
  }

  unregisterAboutPages();
  Assert.equal(isAboutPageRegistered("breeze"), false);
  Assert.equal(isAboutPageRegistered("breeze-welcome"), false);
});

add_task(async function test_phase7_app_menu_entry_lifecycle_and_dedupe() {
  const root = makeMockNode("html");
  const mainView = makeMockNode("panelview", "appMenu-mainView");
  const body = makeMockNode("vbox");
  const settingsBtn = makeMockNode("toolbarbutton", "appMenu-settings-button");
  body.appendChild(settingsBtn);
  mainView.appendChild(body);
  root.appendChild(mainView);

  const winTarget = makeMockNode("window");
  let panelHideCalls = 0;
  let openSettingsCalls = 0;
  const win = {
    PanelUI: {
      hide() {
        panelHideCalls++;
      },
    },
    PanelMultiView: {
      getViewNode(_doc, id) {
        return findNodeById(root, id);
      },
    },
    document: {
      documentElement: root,
      createXULElement: (tag) => makeMockNode(tag),
      createElement: (tag) => makeMockNode(tag),
      getElementById: (id) => findNodeById(root, id),
    },
    addEventListener: (type, fn, opts) => winTarget.addEventListener(type, fn, opts),
  };

  attachAppMenuEntry(win, () => {
    openSettingsCalls++;
  });

  const breezeBtn = findNodeById(mainView, "appMenu-breeze-settings-button");
  Assert.ok(breezeBtn, "Breeze Settings button inserted into appMenu-mainView");
  Assert.equal(breezeBtn.className, "subviewbutton");
  Assert.equal(breezeBtn.getAttribute("label"), "Breeze Settings");
  Assert.equal(body.children[0], breezeBtn, "Inserted immediately before #appMenu-settings-button");
  Assert.equal(body.children[1], settingsBtn);

  // Paired click + command activation must fire once
  breezeBtn.dispatchEvent({ type: "click", button: 0 });
  breezeBtn.dispatchEvent({ type: "command" });
  Assert.equal(panelHideCalls, 1);
  Assert.equal(openSettingsCalls, 1);

  detachAppMenuEntry(win);
  Assert.equal(findNodeById(mainView, "appMenu-breeze-settings-button"), null);
});
