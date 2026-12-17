/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BreezeAbout — Dynamic `about:breeze` & `about:breeze-welcome` XPCOM registration
 * and App Menu ("Breeze Settings") entry controller.
 *
 * Security & Anti-Zen Guarantees:
 *  - Registers nsIAboutModule factories dynamically at runtime (zero C++ patches).
 *  - Strictly chrome-only flags: ALLOW_SCRIPT | IS_SECURE_CHROME_UI (never
 *    URI_SAFE_FOR_UNTRUSTED_CONTENT, never URI_MUST_LOAD_IN_CHILD).
 *  - App Menu entry uses WeakMap<Window, State> + AbortController cleanup (0 ghost windows).
 */

import { BreezeLogger } from "./BreezePrefs.sys.mjs";

export const ABOUT_BREEZE_URI = "about:breeze";
export const ABOUT_WELCOME_URI = "about:breeze-welcome";
export const BREEZE_PREFERENCES_CHROME_URI = "chrome://breeze/content/breeze-preferences.xhtml";
export const BREEZE_WELCOME_CHROME_URI = "chrome://breeze/content/breeze-welcome.xhtml";

const ABOUT_CONTRACT_PREFIX = "@mozilla.org/network/protocol/about;1?what=";
const APP_MENU_BUTTON_ID = "appMenu-breeze-settings-button";
const APP_MENU_SETTINGS_BUTTON_ID = "appMenu-settings-button";
const APP_MENU_MAIN_VIEW_ID = "appMenu-mainView";
const ACTIVATION_DEDUPE_WINDOW_MS = 100;

const ABOUT_PAGE_SPECS = Object.freeze([
  Object.freeze({
    name: "breeze",
    uuid: "{8b4f7c10-5c3e-4d2a-9a1b-3f6e8d2c1a01}",
    className: "Breeze Preferences About Module",
    contractID: `${ABOUT_CONTRACT_PREFIX}breeze`,
    chromeUri: BREEZE_PREFERENCES_CHROME_URI,
  }),
  Object.freeze({
    name: "breeze-welcome",
    uuid: "{8b4f7c10-5c3e-4d2a-9a1b-3f6e8d2c1a02}",
    className: "Breeze Welcome About Module",
    contractID: `${ABOUT_CONTRACT_PREFIX}breeze-welcome`,
    chromeUri: BREEZE_WELCOME_CHROME_URI,
  }),
]);

const registeredFactories = new Map();
const appMenuControllers = new WeakMap();

function getComponentRegistrar() {
  if (typeof Components === "undefined" || !Components.manager || typeof Ci === "undefined") {
    return null;
  }
  try {
    return Components.manager.QueryInterface(Ci.nsIComponentRegistrar);
  } catch {
    return null;
  }
}

function createAboutModuleFactory(targetChromeUri) {
  const qi =
    typeof ChromeUtils !== "undefined" && typeof ChromeUtils?.generateQI === "function"
      ? ChromeUtils.generateQI(["nsIAboutModule", "nsIFactory"])
      : function fallbackQueryInterface() {
          return this;
        };

  return {
    getURIFlags() {
      return Ci.nsIAboutModule.ALLOW_SCRIPT | (Ci.nsIAboutModule.IS_SECURE_CHROME_UI || 0);
    },

    newChannel(aURI, aLoadInfo) {
      const targetUri = Services.io.newURI(targetChromeUri);
      const channel = Services.io.newChannelFromURIWithLoadInfo(targetUri, aLoadInfo);
      channel.originalURI = aURI;
      return channel;
    },

    getChromeURI() {
      return Services.io.newURI(targetChromeUri);
    },

    createInstance(iid) {
      return this.QueryInterface(iid);
    },

    QueryInterface: qi,
  };
}

/**
 * Idempotently registers `about:breeze` and `about:breeze-welcome` XPCOM modules.
 */
export function registerAboutPages() {
  const registered = [];
  const alreadyRegistered = [];
  const registrar = getComponentRegistrar();
  if (!registrar) {
    return { registered, alreadyRegistered };
  }

  for (const spec of ABOUT_PAGE_SPECS) {
    if (registrar.isContractIDRegistered(spec.contractID)) {
      alreadyRegistered.push(spec.contractID);
      continue;
    }

    const cid = typeof Components?.ID === "function" ? Components.ID(spec.uuid) : spec.uuid;
    const factory = createAboutModuleFactory(spec.chromeUri);
    registrar.registerFactory(cid, spec.className, spec.contractID, factory);
    registeredFactories.set(spec.contractID, { cid, factory });
    registered.push(spec.contractID);
  }

  return { registered, alreadyRegistered };
}

/**
 * Unregisters any `about:breeze*` factories previously registered by this module.
 */
export function unregisterAboutPages() {
  const unregistered = [];
  const registrar = getComponentRegistrar();
  if (!registrar) {
    registeredFactories.clear();
    return unregistered;
  }

  for (const [contractID, entry] of registeredFactories.entries()) {
    try {
      registrar.unregisterFactory(entry.cid, entry.factory);
      unregistered.push(contractID);
    } catch (err) {
      BreezeLogger.error(`Failed to unregister ${contractID}:`, err);
    }
    registeredFactories.delete(contractID);
  }

  return unregistered;
}

/**
 * Returns true when `@mozilla.org/network/protocol/about;1?what=<name>` is registered.
 */
export function isAboutPageRegistered(name) {
  if (!name || typeof name !== "string") return false;
  const registrar = getComponentRegistrar();
  if (!registrar) return false;
  return registrar.isContractIDRegistered(`${ABOUT_CONTRACT_PREFIX}${name}`);
}

function findInTreeById(node, id) {
  if (!node) return null;
  if (node.id === id) return node;
  if (typeof node.querySelector === "function") {
    const direct = node.querySelector(`#${id}`);
    if (direct) return direct;
  }
  const children = node.children;
  if (children && typeof children.length === "number") {
    for (let i = 0; i < children.length; i++) {
      const hit = findInTreeById(children[i], id);
      if (hit) return hit;
    }
  }
  return null;
}

function findAppMenuNode(mainView, doc, id) {
  return findInTreeById(mainView, id) || doc?.getElementById?.(id) || null;
}

/**
 * Injects "Breeze Settings" immediately before `#appMenu-settings-button` in the
 * browser App Menu (`#appMenu-mainView`) with AbortController lifecycle cleanup.
 */
export function attachAppMenuEntry(win, openSettingsFn) {
  if (!win || appMenuControllers.has(win)) return;
  const doc = win.document;
  if (!doc) return;

  const ac = new AbortController();
  const resolveMainView = () =>
    win.PanelMultiView?.getViewNode?.(doc, APP_MENU_MAIN_VIEW_ID) ||
    doc.getElementById?.(APP_MENU_MAIN_VIEW_ID) ||
    null;

  let lastActivationTime = 0;
  let lastActivationType = null;

  const onActivate = (ev) => {
    const eventType = ev?.type || "command";
    if (eventType === "click" && typeof ev?.button === "number" && ev.button !== 0) {
      return;
    }
    const now = Date.now();
    if (
      lastActivationType &&
      lastActivationType !== eventType &&
      now - lastActivationTime < ACTIVATION_DEDUPE_WINDOW_MS
    ) {
      lastActivationType = null;
      return;
    }
    lastActivationType = eventType;
    lastActivationTime = now;

    try {
      win.PanelUI?.hide?.();
    } catch {
      // ignore
    }
    if (typeof openSettingsFn === "function") {
      openSettingsFn(win);
    }
  };

  const ensureButton = () => {
    const mainView = resolveMainView();
    const existing = findAppMenuNode(mainView, doc, APP_MENU_BUTTON_ID);
    if (existing) return existing;

    const settingsBtn = findAppMenuNode(mainView, doc, APP_MENU_SETTINGS_BUTTON_ID);
    if (!settingsBtn) return null;

    const btn =
      typeof doc.createXULElement === "function"
        ? doc.createXULElement("toolbarbutton")
        : doc.createElement("toolbarbutton");
    btn.id = APP_MENU_BUTTON_ID;
    btn.className = "subviewbutton";
    btn.setAttribute("label", "Breeze Settings");
    btn.addEventListener("command", onActivate, { signal: ac.signal });
    btn.addEventListener("click", onActivate, { signal: ac.signal });

    const parent = settingsBtn.parentNode;
    if (parent && typeof parent.insertBefore === "function") {
      parent.insertBefore(btn, settingsBtn);
    } else if (typeof settingsBtn.before === "function") {
      settingsBtn.before(btn);
    } else if (parent && typeof parent.appendChild === "function") {
      parent.appendChild(btn);
    }

    return btn;
  };

  ensureButton();

  const mainView = resolveMainView();
  if (mainView && typeof mainView.addEventListener === "function") {
    mainView.addEventListener("ViewShowing", ensureButton, { signal: ac.signal });
  }

  const cleanup = () => {
    if (!appMenuControllers.has(win)) return;
    ac.abort();
    try {
      const mv = resolveMainView();
      findAppMenuNode(mv, doc, APP_MENU_BUTTON_ID)?.remove?.();
    } catch {
      // ignore
    }
    appMenuControllers.delete(win);
  };

  if (typeof win.addEventListener === "function") {
    win.addEventListener("unload", cleanup, { once: true, signal: ac.signal });
  }

  appMenuControllers.set(win, { ac, cleanup });
}

export function detachAppMenuEntry(win) {
  appMenuControllers.get(win)?.cleanup();
}
