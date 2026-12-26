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
const HIDE_NATIVE_CUSTOMIZE_STYLE_ID = "breeze-hide-native-customize-style";
const HIDE_NATIVE_CUSTOMIZE_CSS = [
  'moz-button[view="viewCustomizeSidebar"], .bottom-actions, #sidebar-tools-and-extensions-splitter, .overflow-button { display: none !important; }',
  '.buttons-wrapper { min-height: 0 !important; padding-block: 4px !important; justify-content: center !important; align-items: center !important; }',
  '.tools-and-extensions { padding-block: 4px !important; justify-content: center !important; align-items: center !important; }',
].join(" ");
const XHTML_NS = "http://www.w3.org/1999/xhtml";
const ACTIVATION_DEDUPE_WINDOW_MS = 100;

const PREFERENCE_PANE_SECTION_MAP = Object.freeze({
  paneprivacy: "shield",
  privacy: "shield",
  panesearch: "general",
  search: "general",
  panegeneral: "general",
  general: "general",
  panehome: "general",
  panesync: "general",
  panemorefrommozilla: "general",
  appearance: "appearance",
  customize: "appearance",
  spaces: "spaces",
  sleep: "sleep",
  tools: "tools",
  dusk: "tools",
  curtain: "tools",
  bangs: "bangs",
  shortcuts: "shortcuts",
});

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
const settingsInterceptors = new WeakMap();

/**
 * Maps Firefox `openPreferences(paneID)` pane identifiers to Breeze settings
 * section hash IDs. Strips any leading `#` and returns `""` if unknown/empty.
 */
export function mapPreferencePaneToSection(paneID) {
  if (typeof paneID !== "string") return "";
  const key = paneID.trim().replace(/^#/, "").toLowerCase();
  if (!key) return "";
  return PREFERENCE_PANE_SECTION_MAP[key] || "";
}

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
  let didHideNativeSettings = false;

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
    const settingsBtn = findAppMenuNode(mainView, doc, APP_MENU_SETTINGS_BUTTON_ID);
    const existing = findAppMenuNode(mainView, doc, APP_MENU_BUTTON_ID);
    if (existing) {
      if (settingsBtn && !settingsBtn.hidden) {
        settingsBtn.hidden = true;
        didHideNativeSettings = true;
      }
      return existing;
    }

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

    if (!settingsBtn.hidden) {
      settingsBtn.hidden = true;
      didHideNativeSettings = true;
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
      if (didHideNativeSettings) {
        const settingsBtn = findAppMenuNode(mv, doc, APP_MENU_SETTINGS_BUTTON_ID);
        if (settingsBtn) {
          settingsBtn.hidden = false;
        }
        didHideNativeSettings = false;
      }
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

/**
 * Unifies all Firefox settings entrypoints in a browser window onto Breeze Settings:
 *  1. Wraps `win.openPreferences` to route mapped panes to `openSettingsFn(win, section)`.
 *  2. Wraps `win.SidebarController.show` / `.toggle` to redirect `viewCustomizeSidebar`
 *     to `openSettingsFn(win, "appearance")` while passing all other sidebar views through.
 *  3. Injects a shadow-DOM `<style>` into `<sidebar-main>` to hide Firefox's duplicate
 *     customize gear button (`.bottom-actions` / `moz-button[view="viewCustomizeSidebar"]`).
 * Restores all wrapped methods and removes injected nodes on `detachSettingsInterceptors` / `unload`.
 */
export function attachSettingsInterceptors(win, openSettingsFn) {
  if (!win || settingsInterceptors.has(win)) return;
  const doc = win.document;
  const ac = new AbortController();

  const state = {
    ac,
    origOpenPreferences: null,
    wrappedOpenPreferences: false,
    origSidebarShow: null,
    wrappedSidebarShow: false,
    origSidebarToggle: null,
    wrappedSidebarToggle: false,
    origBottomActions: null,
    clearedBottomActions: false,
    cleanup: null,
  };

  // 1. Intercept win.openPreferences
  if (typeof win.openPreferences === "function") {
    state.origOpenPreferences = win.openPreferences;
    state.wrappedOpenPreferences = true;
    win.openPreferences = function breezeOpenPreferences(paneID, ..._rest) {
      const section = mapPreferencePaneToSection(paneID);
      if (typeof openSettingsFn === "function") {
        return openSettingsFn(win, section);
      }
      return undefined;
    };
  }

  // 2. Intercept SidebarController.show / .toggle for viewCustomizeSidebar
  const sidebarCtrl = win.SidebarController;
  if (sidebarCtrl && typeof sidebarCtrl === "object") {
    const handleCustomizeSidebar = () => {
      const sidebarBox = doc?.getElementById?.("sidebar-box");
      if (
        sidebarCtrl.currentID === "viewCustomizeSidebar" ||
        (sidebarBox &&
          !sidebarBox.hidden &&
          sidebarBox.getAttribute?.("sidebarcommand") === "viewCustomizeSidebar")
      ) {
        try {
          sidebarCtrl.hide?.();
        } catch {
          // ignore
        }
      }
      if (typeof openSettingsFn === "function") {
        openSettingsFn(win, "appearance");
      }
      return Promise.resolve();
    };

    if (typeof sidebarCtrl.show === "function") {
      state.origSidebarShow = sidebarCtrl.show;
      state.wrappedSidebarShow = true;
      sidebarCtrl.show = function breezeSidebarShow(commandID, ...rest) {
        if (commandID === "viewCustomizeSidebar") {
          return handleCustomizeSidebar();
        }
        return state.origSidebarShow.call(this || sidebarCtrl, commandID, ...rest);
      };
    }

    if (typeof sidebarCtrl.toggle === "function") {
      state.origSidebarToggle = sidebarCtrl.toggle;
      state.wrappedSidebarToggle = true;
      sidebarCtrl.toggle = function breezeSidebarToggle(commandID, ...rest) {
        if (commandID === "viewCustomizeSidebar") {
          return handleCustomizeSidebar();
        }
        return state.origSidebarToggle.call(this || sidebarCtrl, commandID, ...rest);
      };
    }
  }

  // 3. Hide duplicate native customize gear inside <sidebar-main> shadow DOM
  //    and clear bottomActions so IntersectionObserver never trips a bogus `>>` overflow chevron.
  const injectHideCustomizeStyle = () => {
    if (ac.signal.aborted || !settingsInterceptors.has(win)) return false;
    const sidebarMain = doc?.querySelector?.("sidebar-main");
    if (sidebarMain && Array.isArray(sidebarMain.bottomActions) && sidebarMain.bottomActions.length > 0) {
      if (!state.clearedBottomActions) {
        state.origBottomActions = sidebarMain.bottomActions.slice();
        state.clearedBottomActions = true;
      }
      try {
        sidebarMain.bottomActions = [];
        sidebarMain.shouldShowOverflowButton = false;
        sidebarMain.requestUpdate?.();
      } catch {
        // ignore
      }
    }
    const sr = sidebarMain?.shadowRoot;
    if (!sr) return false;
    try {
      const nativeCustomizeBtn = sr.querySelector?.('moz-button[view="viewCustomizeSidebar"]');
      if (nativeCustomizeBtn && sidebarMain?._toolsIntersectionObserver?.unobserve) {
        sidebarMain._toolsIntersectionObserver.unobserve(nativeCustomizeBtn);
      }
    } catch {
      // ignore
    }
    const existing =
      sr.getElementById?.(HIDE_NATIVE_CUSTOMIZE_STYLE_ID) ||
      sr.querySelector?.(`#${HIDE_NATIVE_CUSTOMIZE_STYLE_ID}`);
    if (existing) return true;
    const style =
      typeof doc.createElementNS === "function"
        ? doc.createElementNS(XHTML_NS, "style")
        : doc.createElement("style");
    style.id = HIDE_NATIVE_CUSTOMIZE_STYLE_ID;
    style.textContent = HIDE_NATIVE_CUSTOMIZE_CSS;
    sr.appendChild(style);
    return true;
  };

  const cleanup = () => {
    const rec = settingsInterceptors.get(win);
    if (!rec) return;
    settingsInterceptors.delete(win);
    ac.abort();

    if (rec.wrappedOpenPreferences) {
      try {
        win.openPreferences = rec.origOpenPreferences;
      } catch {
        // ignore
      }
      rec.origOpenPreferences = null;
      rec.wrappedOpenPreferences = false;
    }

    const ctrl = win.SidebarController;
    if (ctrl && typeof ctrl === "object") {
      if (rec.wrappedSidebarShow) {
        try {
          ctrl.show = rec.origSidebarShow;
        } catch {
          // ignore
        }
        rec.origSidebarShow = null;
        rec.wrappedSidebarShow = false;
      }
      if (rec.wrappedSidebarToggle) {
        try {
          ctrl.toggle = rec.origSidebarToggle;
        } catch {
          // ignore
        }
        rec.origSidebarToggle = null;
        rec.wrappedSidebarToggle = false;
      }
    }

    try {
      const sidebarMain = doc?.querySelector?.("sidebar-main");
      if (rec.clearedBottomActions && sidebarMain && Array.isArray(rec.origBottomActions)) {
        sidebarMain.bottomActions = rec.origBottomActions;
        sidebarMain.requestUpdate?.();
        rec.origBottomActions = null;
        rec.clearedBottomActions = false;
      }
      const sr = sidebarMain?.shadowRoot;
      const style =
        sr?.getElementById?.(HIDE_NATIVE_CUSTOMIZE_STYLE_ID) ||
        sr?.querySelector?.(`#${HIDE_NATIVE_CUSTOMIZE_STYLE_ID}`);
      style?.remove?.();
    } catch {
      // ignore
    }
  };
  state.cleanup = cleanup;

  if (typeof win.addEventListener === "function") {
    win.addEventListener("unload", cleanup, { once: true, signal: ac.signal });
  }

  settingsInterceptors.set(win, state);

  if (doc && !injectHideCustomizeStyle()) {
    const retryOnce = () => {
      if (ac.signal.aborted || !settingsInterceptors.has(win)) return;
      injectHideCustomizeStyle();
    };
    if (typeof win.requestAnimationFrame === "function") {
      win.requestAnimationFrame(retryOnce);
    } else if (typeof ChromeUtils !== "undefined" && typeof ChromeUtils?.idleDispatch === "function") {
      ChromeUtils.idleDispatch(retryOnce);
    }
  }
}

export function detachSettingsInterceptors(win) {
  settingsInterceptors.get(win)?.cleanup();
}
