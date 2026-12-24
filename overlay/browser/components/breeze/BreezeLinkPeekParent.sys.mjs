/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BreezeLinkPeekParent — Hardened Parent Actor & Peek Modal / Split View Launcher.
 *
 * Security & Anti-Zen Guarantees:
 *  - Strict parent-side untrusted IPC validation for `action` and `url`
 *    (only `http:` / `https:`, bounded length, zero control characters).
 *  - All web loads (peek `<browser>` and new split/full tabs) strictly use
 *    `Services.scriptSecurityManager.createNullPrincipal({})` — NEVER System Principal.
 *  - ZERO `innerHTML` / `outerHTML` — modal built strictly with safe DOM APIs.
 *  - ZERO `backdrop-filter`, ZERO infinite animations.
 *  - WeakMap window state + AbortController cleanup, removing `<browser>` before
 *    container removal (0 ghost windows).
 */

import { attachFocusTrap } from "./BreezeFocusTrap.sys.mjs";

export const PEEK_MAX_URL_LEN = 2048;

const XHTML_NS = "http://www.w3.org/1999/xhtml";
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const BACKDROP_ID = "breeze-peek-backdrop";
const CARD_ID = "breeze-peek-card";
const BROWSER_ID = "breeze-peek-browser";

const peekStates = new WeakMap();

const ActorParentBase =
  typeof JSWindowActorParent !== "undefined" ? JSWindowActorParent : class {};

function safeActorManager(actor) {
  try {
    return actor.manager || null;
  } catch {
    return null;
  }
}

function safeActorBrowsingContext(actor) {
  try {
    return actor.browsingContext || null;
  } catch {
    return null;
  }
}

function getBoolPrefSafe(prefName, fallback, prefsBranch = null) {
  const branch =
    prefsBranch || (typeof Services !== "undefined" ? Services.prefs : null);
  if (!branch || typeof branch.getBoolPref !== "function") {
    return fallback;
  }
  try {
    return branch.getBoolPref(prefName, fallback);
  } catch {
    return fallback;
  }
}

function createNullPrincipal() {
  if (
    typeof Services !== "undefined" &&
    typeof Services.scriptSecurityManager?.createNullPrincipal === "function"
  ) {
    return Services.scriptSecurityManager.createNullPrincipal({});
  }
  return null;
}

function createHtmlEl(doc, tag) {
  return typeof doc.createElementNS === "function"
    ? doc.createElementNS(XHTML_NS, tag)
    : doc.createElement(tag);
}

/**
 * Strictly validates an untrusted URL from content IPC for Link Peek or Split View.
 * Returns normalized `parsed.href` for valid `http:`/`https:` URLs, or `""` otherwise.
 */
export function validatePeekUrl(rawUrl) {
  if (typeof rawUrl !== "string") {
    return "";
  }
  if (rawUrl.length === 0 || rawUrl.length > PEEK_MAX_URL_LEN) {
    return "";
  }
  if (CONTROL_CHAR_RE.test(rawUrl)) {
    return "";
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > PEEK_MAX_URL_LEN) {
    return "";
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return "";
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return "";
  }
  if (parsed.href.length > PEEK_MAX_URL_LEN) {
    return "";
  }
  return parsed.href;
}

function openWebTab(win, url) {
  const gBrowser = win?.gBrowser;
  if (!gBrowser) {
    return null;
  }
  const nullPrincipal = createNullPrincipal();
  const opts = {
    triggeringPrincipal: nullPrincipal,
    inBackground: false,
  };
  if (typeof gBrowser.addWebTab === "function") {
    return gBrowser.addWebTab(url, opts);
  }
  if (typeof gBrowser.addTab === "function") {
    return gBrowser.addTab(url, opts);
  }
  return null;
}

/**
 * Opens a validated HTTP(S) URL in a new tab using Null Principal and joins it
 * with the active tab in native Firefox Split View when enabled and available.
 */
export function openInSplitView(
  win,
  rawUrl,
  { prefsBranch = typeof Services !== "undefined" ? Services.prefs : null } = {}
) {
  const url = validatePeekUrl(rawUrl);
  if (!url) {
    return { ok: false, reason: "invalid-url" };
  }
  const gBrowser = win?.gBrowser;
  if (!gBrowser) {
    return { ok: false, reason: "no-window" };
  }

  const activeTab = gBrowser.selectedTab || null;
  const newTab = openWebTab(win, url);
  if (!newTab) {
    return { ok: false, reason: "no-tab-api" };
  }

  const splitEnabled = getBoolPrefSafe(
    "browser.tabs.splitView.enabled",
    true,
    prefsBranch
  );
  if (
    splitEnabled &&
    activeTab &&
    !activeTab.splitview &&
    typeof gBrowser.addTabSplitView === "function"
  ) {
    try {
      gBrowser.addTabSplitView([activeTab, newTab]);
      return { ok: true, split: true, url };
    } catch {
      // Fall through to normal tab selection.
    }
  }

  try {
    gBrowser.selectedTab = newTab;
  } catch {
    // ignore mock read-only selectedTab
  }
  return { ok: true, split: false, url };
}

export function isLinkPeekOpen(win) {
  return Boolean(win && peekStates.has(win));
}

export function closeLinkPeek(win) {
  if (!win) {
    return false;
  }
  const state = peekStates.get(win);
  if (!state) {
    return false;
  }
  peekStates.delete(win);
  try {
    state.ac.abort();
  } catch {
    // ignore
  }
  try {
    // Explicitly remove <browser> first so Gecko tears down its remote frame loader.
    state.browser?.remove?.();
  } catch {
    // ignore
  }
  try {
    state.backdrop?.remove?.();
  } catch {
    // ignore
  }
  return true;
}

export function openLinkPeek(win, rawUrl, sourceTab = null) {
  const url = validatePeekUrl(rawUrl);
  if (!url) {
    return false;
  }
  const doc = win?.document;
  const root = doc?.documentElement;
  if (!doc || !root) {
    return false;
  }

  closeLinkPeek(win);
  try {
    doc.getElementById?.(BACKDROP_ID)?.remove?.();
  } catch {
    // ignore
  }

  const parsed = new URL(url);
  const ac = new AbortController();

  const backdrop = createHtmlEl(doc, "div");
  backdrop.id = BACKDROP_ID;
  backdrop.className = "breeze-peek-backdrop";

  const card = createHtmlEl(doc, "div");
  card.id = CARD_ID;
  card.className = "breeze-peek-card";
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-modal", "true");
  card.setAttribute("aria-label", "Link Peek");

  const head = createHtmlEl(doc, "div");
  head.className = "breeze-peek-head";

  const urlSpan = createHtmlEl(doc, "span");
  urlSpan.className = "breeze-peek-url";
  urlSpan.setAttribute("data-peek-host", parsed.host);
  urlSpan.setAttribute("title", url);
  urlSpan.textContent = url;

  const actions = createHtmlEl(doc, "div");
  actions.className = "breeze-peek-actions";

  const openTabBtn = createHtmlEl(doc, "button");
  openTabBtn.id = "breeze-peek-open-tab";
  openTabBtn.className = "breeze-peek-btn";
  openTabBtn.type = "button";
  openTabBtn.textContent = "Open in Tab";

  const openSplitBtn = createHtmlEl(doc, "button");
  openSplitBtn.id = "breeze-peek-open-split";
  openSplitBtn.className = "breeze-peek-btn";
  openSplitBtn.type = "button";
  openSplitBtn.textContent = "Split View";

  const closeBtn = createHtmlEl(doc, "button");
  closeBtn.id = "breeze-peek-close";
  closeBtn.className = "breeze-peek-btn breeze-peek-close";
  closeBtn.type = "button";
  closeBtn.setAttribute("aria-label", "Close Link Peek");
  closeBtn.textContent = "×";

  actions.appendChild(openTabBtn);
  actions.appendChild(openSplitBtn);
  actions.appendChild(closeBtn);
  head.appendChild(urlSpan);
  head.appendChild(actions);

  const stage = createHtmlEl(doc, "div");
  stage.className = "breeze-peek-stage";

  let browser;
  const isXulChrome = typeof doc.createXULElement === "function";
  const tabForContainer = sourceTab || win?.gBrowser?.selectedTab || null;
  const rawCid = Number.isInteger(tabForContainer?.userContextId)
    ? tabForContainer.userContextId
    : Number.parseInt(tabForContainer?.getAttribute?.("usercontextid") || "0", 10);
  const cid = Number.isInteger(rawCid) && rawCid > 0 ? rawCid : 0;
  if (isXulChrome) {
    browser = doc.createXULElement("browser");
    browser.id = BROWSER_ID;
    browser.className = "breeze-peek-browser";
    browser.setAttribute("type", "content");
    browser.setAttribute("remote", "true");
    browser.setAttribute("disableglobalhistory", "true");
    browser.setAttribute("maychangeremoteness", "true");
    browser.setAttribute("flex", "1");
    if (cid > 0) {
      browser.setAttribute("usercontextid", String(cid));
    }
  } else {
    browser = createHtmlEl(doc, "div");
    browser.id = BROWSER_ID;
    browser.className = "breeze-peek-browser";
    browser.setAttribute("data-peek-url", url);
    if (cid > 0) {
      browser.setAttribute("usercontextid", String(cid));
    }
  }

  stage.appendChild(browser);
  card.appendChild(head);
  card.appendChild(stage);
  backdrop.appendChild(card);
  root.appendChild(backdrop);

  if (
    isXulChrome &&
    typeof browser.loadURI === "function" &&
    typeof Services !== "undefined" &&
    typeof Services.io?.newURI === "function"
  ) {
    try {
      browser.loadURI(Services.io.newURI(url), {
        triggeringPrincipal: createNullPrincipal(),
      });
    } catch {
      // ignore if frame loader unavailable
    }
  }

  openTabBtn.addEventListener(
    "click",
    () => {
      const tab = openWebTab(win, url);
      if (tab && win.gBrowser) {
        try {
          win.gBrowser.selectedTab = tab;
        } catch {
          // ignore
        }
      }
      closeLinkPeek(win);
    },
    { signal: ac.signal }
  );

  openSplitBtn.addEventListener(
    "click",
    () => {
      openInSplitView(win, url);
      closeLinkPeek(win);
    },
    { signal: ac.signal }
  );

  closeBtn.addEventListener(
    "click",
    () => {
      closeLinkPeek(win);
    },
    { signal: ac.signal }
  );

  backdrop.addEventListener(
    "mousedown",
    (ev) => {
      if (ev?.target === backdrop) {
        closeLinkPeek(win);
      }
    },
    { signal: ac.signal }
  );

  if (typeof win.addEventListener === "function") {
    win.addEventListener(
      "keydown",
      (ev) => {
        if (ev?.key === "Escape") {
          ev.preventDefault?.();
          ev.stopPropagation?.();
          closeLinkPeek(win);
        }
      },
      { capture: true, signal: ac.signal }
    );
    win.addEventListener(
      "unload",
      () => {
        closeLinkPeek(win);
      },
      { once: true, signal: ac.signal }
    );
  }

  const tabContainer = win.gBrowser?.tabContainer;
  if (typeof tabContainer?.addEventListener === "function") {
    tabContainer.addEventListener(
      "TabSelect",
      () => {
        closeLinkPeek(win);
      },
      { signal: ac.signal }
    );
  }

  peekStates.set(win, { ac, backdrop, browser, url });
  try {
    attachFocusTrap(card, { win, signal: ac.signal, initialFocus: closeBtn });
  } catch {
    // ignore in minimal mock DOMs
  }
  return true;
}

export class BreezeLinkPeekParent extends ActorParentBase {
  receiveMessage(message) {
    if (message?.name === "BreezeLinkPeek:Escape") {
      // Touch manager safely (unattached JSWindowActorParent throws InvalidStateError).
      safeActorManager(this);
      const bc = safeActorBrowsingContext(this);
      const isPeekEmbedder =
        bc?.embedderElement?.id === BROWSER_ID ||
        bc?.top?.embedderElement?.id === BROWSER_ID;
      if (!isPeekEmbedder) {
        return { ok: false, reason: "not-peek-browser" };
      }
      const topWin = bc?.topChromeWindow || null;
      if (!topWin) {
        return { ok: false, reason: "no-window" };
      }
      return { ok: closeLinkPeek(topWin), action: "escape" };
    }

    if (message?.name !== "BreezeLinkPeek:Action") {
      return null;
    }

    const data =
      message.data && typeof message.data === "object" ? message.data : {};
    const action = data.action;
    if (action !== "peek" && action !== "split") {
      return { ok: false, reason: "invalid-action" };
    }

    const url = validatePeekUrl(data.url);
    if (!url) {
      return { ok: false, reason: "invalid-url" };
    }

    if (action === "peek" && !getBoolPrefSafe("breeze.ui.linkPeek", true)) {
      return { ok: false, reason: "disabled" };
    }
    if (
      action === "split" &&
      !getBoolPrefSafe("breeze.ui.altClickSplit", true)
    ) {
      return { ok: false, reason: "disabled" };
    }

    // Touch manager safely (unattached JSWindowActorParent throws InvalidStateError).
    safeActorManager(this);
    const bc = safeActorBrowsingContext(this);
    const topWin = bc?.topChromeWindow || null;
    if (!topWin) {
      return { ok: false, reason: "no-window" };
    }

    if (action === "peek") {
      const embedderEl = bc?.top?.embedderElement || bc?.embedderElement || null;
      const sourceTab =
        (embedderEl && topWin.gBrowser?.getTabForBrowser?.(embedderEl)) ||
        topWin.gBrowser?.selectedTab ||
        null;
      const opened = openLinkPeek(topWin, url, sourceTab);
      return { ok: opened, action: "peek", url };
    }

    const splitRes = openInSplitView(topWin, url);
    return { ...splitRes, action: "split" };
  }
}

let linkPeekActorRegistered = false;
let linkPeekShutdownObserver = null;

export function registerLinkPeekActor(
  moduleBaseUri = "resource:///modules/breeze/"
) {
  if (
    linkPeekActorRegistered ||
    typeof ChromeUtils === "undefined" ||
    !ChromeUtils.registerWindowActor
  ) {
    return false;
  }
  const base = moduleBaseUri.endsWith("/")
    ? moduleBaseUri
    : `${moduleBaseUri}/`;
  try {
    ChromeUtils.registerWindowActor("BreezeLinkPeek", {
      parent: {
        esModuleURI: `${base}BreezeLinkPeekParent.sys.mjs`,
      },
      child: {
        esModuleURI: `${base}BreezeLinkPeekChild.sys.mjs`,
        events: {
          click: { capture: true },
          keydown: { capture: true },
        },
      },
      matches: ["http://*/*", "https://*/*"],
      allFrames: true,
      safeForUntrustedWebProcess: true,
    });
    linkPeekActorRegistered = true;

    if (typeof Services !== "undefined" && !linkPeekShutdownObserver) {
      linkPeekShutdownObserver = {
        observe(_s, topic) {
          if (topic === "quit-application") {
            unregisterLinkPeekActor();
          }
        },
      };
      Services.obs?.addObserver(linkPeekShutdownObserver, "quit-application");
    }
    return true;
  } catch {
    linkPeekActorRegistered = true;
    return false;
  }
}

export function unregisterLinkPeekActor() {
  if (typeof Services !== "undefined" && linkPeekShutdownObserver) {
    try {
      Services.obs?.removeObserver(
        linkPeekShutdownObserver,
        "quit-application"
      );
    } catch {
      // ignore
    }
    linkPeekShutdownObserver = null;
  }
  if (
    !linkPeekActorRegistered ||
    typeof ChromeUtils === "undefined" ||
    !ChromeUtils.unregisterWindowActor
  ) {
    return;
  }
  try {
    ChromeUtils.unregisterWindowActor("BreezeLinkPeek");
  } catch {
    // ignore
  }
  linkPeekActorRegistered = false;
}
