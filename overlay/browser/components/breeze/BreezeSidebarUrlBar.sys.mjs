/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BreezeSidebarUrlBar — Zen-style integrated top sidebar navigation & URL pill.
 *
 * Mounts cleanly at the very top of `#sidebar-container` (above `#breeze-space-header`)
 * with Back / Forward / Reload, Shield site-card trigger, Compact Zen Mode pin toggle,
 * a compact URL/search pill that summons the floating `#urlbar` modal, and a copy-URL button.
 *
 * Anti-Zen & Security Guarantees:
 *  - ZERO `innerHTML` / `outerHTML` — built purely with safe XHTML/SVG DOM APIs + `textContent`.
 *  - WeakMap per-window state + AbortController & observer teardown (0 ghost windows).
 *  - Zero polling loops; updates strictly on tab/navigation/pref events.
 */

const XHTML_NS = "http://www.w3.org/1999/xhtml";
const SVG_NS = "http://www.w3.org/2000/svg";
const MODULE_BASE = new URL("./", import.meta.url).href;

const PLACEHOLDER_LABEL = "Search or enter address";
const PLACEHOLDER_SPECS = new Set([
  "",
  "about:newtab",
  "about:home",
  "about:blank",
  "about:privatebrowsing",
]);

const SETTINGS_SPECS = new Set([
  "about:breeze",
  "chrome://breeze/content/breeze-preferences.xhtml",
]);

const WELCOME_SPECS = new Set([
  "about:breeze-welcome",
  "chrome://breeze/content/breeze-welcome.xhtml",
]);

const ICON_PATHS = Object.freeze({
  back: ["M10 3.2L5.2 8l4.8 4.8"],
  forward: ["M6 3.2L10.8 8 6 12.8"],
  reload: [
    "M12.6 8a4.6 4.6 0 1 1-1.35-3.25",
    "M12.6 3.2v2.4h-2.4",
  ],
  shield: ["M8 2.2L13 4.2v3.7c0 3.1-2.1 5.1-5 6.1-2.9-1-5-3-5-6.1V4.2L8 2.2z"],
  pin: [
    "M5.5 2.5h5",
    "M6.5 2.5v3.5l-2 2.2v1.3h7V8.2l-2-2.2V2.5",
    "M8 9.5v4",
  ],
  copy: [
    "M5.5 5.5h7v7h-7z",
    "M3.5 10.5v-7h7",
  ],
  lock: [
    "M4.5 7.5h7v5.5h-7z",
    "M5.8 7.5V5.6a2.2 2.2 0 1 1 4.4 0v1.9",
  ],
  search: [
    "M7 11.2a4.2 4.2 0 1 0 0-8.4 4.2 4.2 0 0 0 0 8.4z",
    "M10.2 10.2l3 3",
  ],
  globe: [
    "M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11z",
    "M2.5 8h11",
    "M8 2.5a8.5 8.5 0 0 1 0 11",
    "M8 2.5a8.5 8.5 0 0 0 0 11",
  ],
  downloads: [
    "M8 2.8v6.9",
    "M5.3 7.2L8 9.9l2.7-2.7",
    "M3.2 11.4v1.4h9.6v-1.4",
  ],
  menu: [
    "M3 4.5h10",
    "M3 8h10",
    "M3 11.5h10",
  ],
  winMin: ["M3.5 8.5h9"],
  winMax: ["M3.5 3.5h9v9h-9z"],
  winClose: [
    "M4 4l8 8",
    "M12 4l-8 8",
  ],
});

const lazy = {};
const pbuLazy = {};
if (typeof ChromeUtils !== "undefined" && typeof ChromeUtils.defineESModuleGetters === "function") {
  ChromeUtils.defineESModuleGetters(lazy, {
    openFloatingUrlBar: `${MODULE_BASE}BreezeLayout.sys.mjs`,
    toggleSidebarPin: `${MODULE_BASE}BreezeLayout.sys.mjs`,
    getShieldStatusForUrl: `${MODULE_BASE}BreezeShield.sys.mjs`,
    toggleSiteCard: `${MODULE_BASE}BreezeSiteCard.sys.mjs`,
    showToast: `${MODULE_BASE}BreezeToast.sys.mjs`,
  });
  try {
    ChromeUtils.defineESModuleGetters(pbuLazy, {
      PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
      PanelMultiView: "moz-src:///browser/components/customizableui/PanelMultiView.sys.mjs",
    });
  } catch {
    // ignore in restricted/mock environments
  }
}

const sidebarUrlBarControllers = new WeakMap();

function createHtmlEl(doc, tag) {
  return typeof doc.createElementNS === "function"
    ? doc.createElementNS(XHTML_NS, tag)
    : doc.createElement(tag);
}

function createSvgEl(doc, tag) {
  return typeof doc.createElementNS === "function"
    ? doc.createElementNS(SVG_NS, tag)
    : doc.createElement(tag);
}

function buildSvgIcon(doc, iconName, className, size = 14) {
  const svg = createSvgEl(doc, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("aria-hidden", "true");
  if (className) {
    svg.classList.add(className);
  }
  const paths = ICON_PATHS[iconName] || ICON_PATHS.globe;
  for (const d of paths) {
    const pathEl = createSvgEl(doc, "path");
    pathEl.setAttribute("d", d);
    pathEl.setAttribute("fill", "none");
    pathEl.setAttribute("stroke", "currentColor");
    pathEl.setAttribute("stroke-width", "1.45");
    pathEl.setAttribute("stroke-linecap", "round");
    pathEl.setAttribute("stroke-linejoin", "round");
    svg.appendChild(pathEl);
  }
  return svg;
}

function replaceChildrenSafe(parent, ...nodes) {
  if (typeof parent.replaceChildren === "function") {
    parent.replaceChildren(...nodes);
    return;
  }
  while (parent.firstChild) {
    parent.firstChild.remove();
  }
  for (const node of nodes) {
    parent.appendChild(node);
  }
}

/**
 * Formats a raw browser URI spec and optional page title into a compact,
 * human-readable sidebar URL pill descriptor.
 */
export function formatSidebarUrlLabel(rawSpec, title = "") {
  const spec = typeof rawSpec === "string" ? rawSpec.trim() : "";
  const trimmedTitle = typeof title === "string" ? title.trim() : "";
  const lowerBase = spec.toLowerCase().split(/[?#]/, 1)[0];

  if (PLACEHOLDER_SPECS.has(lowerBase)) {
    return {
      label: PLACEHOLDER_LABEL,
      isPlaceholder: true,
      isSecure: false,
      host: "",
      fullUrl: "",
    };
  }

  if (SETTINGS_SPECS.has(lowerBase)) {
    return {
      label: "Breeze Settings",
      isPlaceholder: false,
      isSecure: true,
      host: "about:breeze",
      fullUrl: spec,
    };
  }

  if (WELCOME_SPECS.has(lowerBase)) {
    return {
      label: "Welcome to Breeze",
      isPlaceholder: false,
      isSecure: true,
      host: "about:breeze-welcome",
      fullUrl: spec,
    };
  }

  let parsed;
  try {
    parsed = new URL(spec);
  } catch {
    return {
      label: trimmedTitle || spec,
      isPlaceholder: false,
      isSecure: false,
      host: "",
      fullUrl: spec,
    };
  }

  if (parsed.protocol === "http:" || parsed.protocol === "https:") {
    const hostname = parsed.hostname;
    const bareHost =
      hostname.startsWith("www.") && hostname.split(".").length > 2
        ? hostname.slice(4)
        : hostname;
    return {
      label: bareHost || parsed.host,
      isPlaceholder: false,
      isSecure: parsed.protocol === "https:",
      host: bareHost,
      fullUrl: parsed.href,
    };
  }

  if (
    parsed.protocol === "about:" ||
    parsed.protocol === "file:" ||
    parsed.protocol === "moz-extension:"
  ) {
    const scheme = parsed.protocol.replace(/:$/, "");
    return {
      label: trimmedTitle || spec,
      isPlaceholder: false,
      isSecure: false,
      host: parsed.hostname || scheme,
      fullUrl: spec,
    };
  }

  return {
    label: trimmedTitle || parsed.protocol || spec,
    isPlaceholder: false,
    isSecure: false,
    host: parsed.hostname || "",
    fullUrl: parsed.href,
  };
}

function getShieldStatusSafe(rawSpec, browser, win) {
  try {
    if (typeof lazy.getShieldStatusForUrl === "function") {
      return lazy.getShieldStatusForUrl(rawSpec, undefined, browser, win);
    }
  } catch {
    // ignore if BreezeShield is unavailable
  }
  return null;
}

function isSidebarPinned() {
  if (typeof Services === "undefined" || !Services.prefs) return true;
  try {
    const compactToolbar = Services.prefs.getBoolPref("breeze.ui.compactToolbar", false);
    const sidebarVisibility = Services.prefs.getStringPref("sidebar.visibility", "always-show");
    return !(compactToolbar || sidebarVisibility === "expand-on-hover");
  } catch {
    return true;
  }
}

function isWindowPrivateSafe(win) {
  try {
    return Boolean(pbuLazy.PrivateBrowsingUtils?.isWindowPrivate?.(win));
  } catch {
    return false;
  }
}

/**
 * Synchronizes `#breeze-sidebar-urlbar` UI elements with the active tab and prefs.
 */
export function updateSidebarUrlBar(win) {
  const doc = win?.document;
  if (!doc || !doc.getElementById("breeze-sidebar-urlbar")) return;

  const browser = win.gBrowser?.selectedBrowser || null;
  const rawSpec = browser?.currentURI?.spec || win.gBrowser?.currentURI?.spec || "";
  const title = browser?.contentTitle || win.gBrowser?.selectedTab?.label || "";
  const info = formatSidebarUrlLabel(rawSpec, title);

  const labelEl = doc.getElementById("breeze-sidebar-url-label");
  if (labelEl) {
    labelEl.textContent = info.label;
  }

  const triggerBtn = doc.getElementById("breeze-sidebar-url-trigger");
  if (triggerBtn) {
    triggerBtn.setAttribute("data-placeholder", info.isPlaceholder ? "true" : "false");
    triggerBtn.setAttribute("data-secure", info.isSecure ? "true" : "false");
    triggerBtn.setAttribute("title", info.fullUrl || info.label);
  }

  const iconSlot = doc.getElementById("breeze-sb-url-icon");
  if (iconSlot) {
    const nextIcon = info.isPlaceholder ? "search" : info.isSecure ? "lock" : "globe";
    if (iconSlot.getAttribute("data-icon") !== nextIcon) {
      iconSlot.setAttribute("data-icon", nextIcon);
      replaceChildrenSafe(iconSlot, buildSvgIcon(doc, nextIcon, "breeze-sb-url-svg", 12));
    }
  }

  const backBtn = doc.getElementById("breeze-sb-back");
  if (backBtn) {
    backBtn.disabled = !win.gBrowser?.canGoBack;
  }

  const forwardBtn = doc.getElementById("breeze-sb-forward");
  if (forwardBtn) {
    forwardBtn.disabled = !win.gBrowser?.canGoForward;
  }

  const shieldBtn = doc.getElementById("breeze-sb-shield");
  if (shieldBtn) {
    const status = getShieldStatusSafe(rawSpec, browser, win);
    let stateAttr;
    let titleText;
    let ariaText;

    if (!status || !status.applicable) {
      const enabled = status ? Boolean(status.config?.enabled) : true;
      stateAttr = "internal";
      titleText = enabled
        ? "Breeze Site Controls — Shield Active"
        : "Breeze Site Controls — Shield Off";
      ariaText = enabled
        ? "Breeze Site Controls (Shield Active)"
        : "Breeze Site Controls (Shield Off)";
    } else if (!status.config?.enabled) {
      stateAttr = "disabled";
      titleText = "Breeze Site Controls — Shield is Off (Enable in Breeze Settings)";
      ariaText = "Breeze Site Controls (Shield Off)";
    } else if (status.paused) {
      stateAttr = "paused";
      titleText = `Breeze Site Controls — Shield Paused on ${status.host}`;
      ariaText = "Breeze Site Controls (Shield Paused)";
    } else {
      stateAttr = "active";
      titleText = `Breeze Site Controls — Shield Active on ${status.host}`;
      ariaText = "Breeze Site Controls (Shield Active)";
    }

    shieldBtn.setAttribute("data-shield-state", stateAttr);
    shieldBtn.setAttribute("title", titleText);
    shieldBtn.setAttribute("aria-label", ariaText);
  }

  const pinBtn = doc.getElementById("breeze-sb-pin");
  if (pinBtn) {
    const pinned = isSidebarPinned();
    pinBtn.setAttribute("aria-pressed", pinned ? "true" : "false");
    pinBtn.setAttribute(
      "title",
      pinned ? "Unpin sidebar (Compact Zen)" : "Pin sidebar open"
    );
  }
}

function makeNavButton(doc, { id, className, ariaLabel, title, iconName }) {
  const btn = createHtmlEl(doc, "button");
  btn.id = id;
  btn.type = "button";
  btn.className = className;
  btn.setAttribute("aria-label", ariaLabel);
  btn.setAttribute("title", title);
  btn.appendChild(buildSvgIcon(doc, iconName, "breeze-sb-icon-svg", 13));
  return btn;
}

/**
 * Mounts `#breeze-sidebar-urlbar` at the top of `#sidebar-container` and wires
 * event/navigation/pref listeners with full AbortController cleanup.
 */
export function attachSidebarUrlBarController(win) {
  if (!win || sidebarUrlBarControllers.has(win)) return;
  const doc = win.document;
  const sidebarContainer = doc?.getElementById?.("sidebar-container");
  if (!sidebarContainer) return;

  doc.getElementById?.("breeze-sidebar-urlbar")?.remove?.();

  const ac = new AbortController();

  const wrap = createHtmlEl(doc, "div");
  wrap.id = "breeze-sidebar-urlbar";
  wrap.className = "breeze-sidebar-urlbar";

  // Row 0: Custom titlebar window controls (shown via CSS only when :root[customtitlebar] is set)
  const windowRow = createHtmlEl(doc, "div");
  windowRow.className = "breeze-sb-window-row";

  const winDrag = createHtmlEl(doc, "div");
  winDrag.className = "breeze-sb-window-drag";

  const winMinBtn = makeNavButton(doc, {
    id: "breeze-sb-win-min",
    className: "breeze-sb-win-btn",
    ariaLabel: "Minimize",
    title: "Minimize",
    iconName: "winMin",
  });
  winMinBtn.addEventListener(
    "click",
    (ev) => {
      ev.preventDefault?.();
      ev.stopPropagation?.();
      win.minimize?.();
    },
    { signal: ac.signal }
  );

  const winMaxBtn = makeNavButton(doc, {
    id: "breeze-sb-win-max",
    className: "breeze-sb-win-btn",
    ariaLabel: "Maximize or restore",
    title: "Maximize or restore",
    iconName: "winMax",
  });
  winMaxBtn.addEventListener(
    "click",
    (ev) => {
      ev.preventDefault?.();
      ev.stopPropagation?.();
      if (win.STATE_MAXIMIZED !== undefined && win.windowState === win.STATE_MAXIMIZED) {
        win.restore?.();
      } else {
        win.maximize?.();
      }
    },
    { signal: ac.signal }
  );

  const winCloseBtn = makeNavButton(doc, {
    id: "breeze-sb-win-close",
    className: "breeze-sb-win-btn breeze-sb-win-close",
    ariaLabel: "Close window",
    title: "Close window",
    iconName: "winClose",
  });
  winCloseBtn.addEventListener(
    "click",
    (ev) => {
      ev.preventDefault?.();
      ev.stopPropagation?.();
      if (typeof win.BrowserCommands?.tryToCloseWindow === "function") {
        win.BrowserCommands.tryToCloseWindow();
      } else {
        win.close?.();
      }
    },
    { signal: ac.signal }
  );

  windowRow.appendChild(winDrag);
  windowRow.appendChild(winMinBtn);
  windowRow.appendChild(winMaxBtn);
  windowRow.appendChild(winCloseBtn);
  wrap.appendChild(windowRow);

  // Private window indicator badge (only in Private Browsing windows)
  if (isWindowPrivateSafe(win)) {
    const privateBadge = createHtmlEl(doc, "span");
    privateBadge.id = "breeze-sb-private-badge";
    privateBadge.className = "breeze-sb-private-badge";
    privateBadge.setAttribute("role", "status");
    privateBadge.setAttribute("aria-label", "Private Browsing window");
    privateBadge.textContent = "Private";
    wrap.appendChild(privateBadge);
  }

  // Row 1: Navigation, Shield, Downloads, Pin, and App Menu controls
  const navRow = createHtmlEl(doc, "div");
  navRow.className = "breeze-sb-nav-row";

  const backBtn = makeNavButton(doc, {
    id: "breeze-sb-back",
    className: "breeze-sb-nav-btn",
    ariaLabel: "Back",
    title: "Back",
    iconName: "back",
  });
  backBtn.addEventListener(
    "click",
    (ev) => {
      ev.preventDefault?.();
      ev.stopPropagation?.();
      if (typeof win.BrowserCommands?.back === "function") {
        win.BrowserCommands.back();
      } else {
        win.gBrowser?.goBack?.();
      }
    },
    { signal: ac.signal }
  );

  const forwardBtn = makeNavButton(doc, {
    id: "breeze-sb-forward",
    className: "breeze-sb-nav-btn",
    ariaLabel: "Forward",
    title: "Forward",
    iconName: "forward",
  });
  forwardBtn.addEventListener(
    "click",
    (ev) => {
      ev.preventDefault?.();
      ev.stopPropagation?.();
      if (typeof win.BrowserCommands?.forward === "function") {
        win.BrowserCommands.forward();
      } else {
        win.gBrowser?.goForward?.();
      }
    },
    { signal: ac.signal }
  );

  const reloadBtn = makeNavButton(doc, {
    id: "breeze-sb-reload",
    className: "breeze-sb-nav-btn",
    ariaLabel: "Reload",
    title: "Reload",
    iconName: "reload",
  });
  reloadBtn.addEventListener(
    "click",
    (ev) => {
      ev.preventDefault?.();
      ev.stopPropagation?.();
      if (typeof win.BrowserCommands?.reload === "function") {
        win.BrowserCommands.reload();
      } else {
        win.gBrowser?.reload?.();
      }
    },
    { signal: ac.signal }
  );

  const spacer = createHtmlEl(doc, "div");
  spacer.className = "breeze-sb-spacer breeze-sb-nav-spacer";

  const shieldBtn = makeNavButton(doc, {
    id: "breeze-sb-shield",
    className: "breeze-sb-nav-btn breeze-sb-shield-btn",
    ariaLabel: "Breeze Site Controls",
    title: "Breeze Site Controls",
    iconName: "shield",
  });
  shieldBtn.setAttribute("aria-haspopup", "dialog");
  shieldBtn.addEventListener(
    "click",
    (ev) => {
      ev.preventDefault?.();
      ev.stopPropagation?.();
      try {
        lazy.toggleSiteCard?.(win);
      } catch {
        // ignore if SiteCard module is unavailable
      }
    },
    { signal: ac.signal }
  );

  const downloadsBtn = makeNavButton(doc, {
    id: "breeze-sb-downloads",
    className: "breeze-sb-nav-btn breeze-sb-downloads-btn",
    ariaLabel: "Downloads",
    title: "Downloads (Ctrl+J)",
    iconName: "downloads",
  });
  downloadsBtn.addEventListener(
    "click",
    (ev) => {
      ev.preventDefault?.();
      ev.stopPropagation?.();
      if (typeof win.BrowserCommands?.downloadsUI === "function") {
        win.BrowserCommands.downloadsUI();
      } else if (typeof win.openTrustedLinkIn === "function") {
        win.openTrustedLinkIn("about:downloads", "tab");
      }
    },
    { signal: ac.signal }
  );

  const initialPinned = isSidebarPinned();
  const pinBtn = makeNavButton(doc, {
    id: "breeze-sb-pin",
    className: "breeze-sb-nav-btn breeze-sb-pin-btn",
    ariaLabel: "Pin sidebar open",
    title: initialPinned ? "Unpin sidebar (Compact Zen)" : "Pin sidebar open",
    iconName: "pin",
  });
  pinBtn.setAttribute("aria-pressed", initialPinned ? "true" : "false");
  pinBtn.addEventListener(
    "click",
    (ev) => {
      ev.preventDefault?.();
      ev.stopPropagation?.();
      try {
        lazy.toggleSidebarPin?.(win);
      } catch {
        // ignore if Layout module is unavailable
      }
      updateSidebarUrlBar(win);
    },
    { signal: ac.signal }
  );

  const menuBtn = makeNavButton(doc, {
    id: "breeze-sb-menu",
    className: "breeze-sb-nav-btn breeze-sb-menu-btn",
    ariaLabel: "Menu",
    title: "Menu",
    iconName: "menu",
  });
  menuBtn.addEventListener(
    "click",
    (ev) => {
      ev.preventDefault?.();
      ev.stopPropagation?.();
      const panelUI = win.PanelUI;
      if (panelUI?.panel && typeof panelUI.ensureReady === "function") {
        if (panelUI.panel.state === "open") {
          panelUI.hide?.();
          return;
        }
        panelUI
          .ensureReady()
          .then(() => {
            if (
              panelUI.panel.state !== "open" &&
              !doc.documentElement.hasAttribute("customizing")
            ) {
              panelUI._ensureShortcutsShown?.();
              panelUI._ensureEventListenersAdded?.();
              const pmv = pbuLazy.PanelMultiView || win.PanelMultiView;
              if (pmv && typeof pmv.openPopup === "function") {
                return pmv.openPopup(panelUI.panel, menuBtn, {
                  position: "bottomleft topleft",
                  triggerEvent: ev,
                });
              }
              return panelUI.show?.(ev);
            }
            return undefined;
          })
          .catch(() => {});
      } else if (typeof panelUI?.show === "function") {
        panelUI.show(ev);
      } else if (typeof win.switchToTabHavingURI === "function") {
        win.switchToTabHavingURI("about:breeze", true);
      } else if (typeof win.openTrustedLinkIn === "function") {
        win.openTrustedLinkIn("about:breeze", "tab");
      }
    },
    { signal: ac.signal }
  );

  navRow.appendChild(backBtn);
  navRow.appendChild(forwardBtn);
  navRow.appendChild(reloadBtn);
  navRow.appendChild(spacer);
  navRow.appendChild(shieldBtn);
  navRow.appendChild(downloadsBtn);
  navRow.appendChild(pinBtn);
  navRow.appendChild(menuBtn);

  // Row 2: URL pill trigger & copy URL button
  const urlRow = createHtmlEl(doc, "div");
  urlRow.className = "breeze-sb-url-row";

  const triggerBtn = createHtmlEl(doc, "button");
  triggerBtn.id = "breeze-sidebar-url-trigger";
  triggerBtn.className = "breeze-sb-url-pill";
  triggerBtn.type = "button";
  triggerBtn.setAttribute("aria-label", "Edit address or search");

  const urlIcon = createHtmlEl(doc, "span");
  urlIcon.id = "breeze-sb-url-icon";
  urlIcon.className = "breeze-sb-url-icon";
  urlIcon.setAttribute("aria-hidden", "true");
  urlIcon.setAttribute("data-icon", "search");
  urlIcon.appendChild(buildSvgIcon(doc, "search", "breeze-sb-url-svg", 12));

  const urlLabel = createHtmlEl(doc, "span");
  urlLabel.id = "breeze-sidebar-url-label";
  urlLabel.className = "breeze-sb-url-label";

  triggerBtn.appendChild(urlIcon);
  triggerBtn.appendChild(urlLabel);
  triggerBtn.addEventListener(
    "click",
    (ev) => {
      ev.preventDefault?.();
      ev.stopPropagation?.();
      try {
        lazy.openFloatingUrlBar?.(win);
      } catch {
        // ignore if Layout module is unavailable
      }
    },
    { signal: ac.signal }
  );

  const copyBtn = makeNavButton(doc, {
    id: "breeze-sb-copy",
    className: "breeze-sb-copy-btn",
    ariaLabel: "Copy current URL",
    title: "Copy current URL",
    iconName: "copy",
  });
  copyBtn.addEventListener(
    "click",
    (ev) => {
      ev.preventDefault?.();
      ev.stopPropagation?.();
      const spec =
        win.gBrowser?.currentURI?.spec ||
        win.gBrowser?.selectedBrowser?.currentURI?.spec ||
        "";
      if (!spec) return;
      if (typeof Cc !== "undefined" && typeof Ci !== "undefined") {
        try {
          Cc["@mozilla.org/widget/clipboardhelper;1"]
            .getService(Ci.nsIClipboardHelper)
            .copyString(spec);
        } catch {
          // ignore if clipboard helper is unavailable
        }
      }
      try {
        lazy.showToast?.(win, "URL copied", { tone: "success" });
      } catch {
        // ignore if Toast module is unavailable
      }
    },
    { signal: ac.signal }
  );

  urlRow.appendChild(triggerBtn);
  urlRow.appendChild(copyBtn);

  wrap.appendChild(navRow);
  wrap.appendChild(urlRow);

  if (typeof sidebarContainer.prepend === "function") {
    sidebarContainer.prepend(wrap);
  } else if (typeof sidebarContainer.insertBefore === "function") {
    sidebarContainer.insertBefore(wrap, sidebarContainer.firstChild || null);
  } else {
    sidebarContainer.appendChild?.(wrap);
  }

  const tabContainer = win.gBrowser?.tabContainer;
  if (tabContainer && typeof tabContainer.addEventListener === "function") {
    tabContainer.addEventListener("TabSelect", () => updateSidebarUrlBar(win), {
      signal: ac.signal,
    });
  }

  const stateMask =
    typeof Ci !== "undefined" && Ci.nsIWebProgressListener
      ? Ci.nsIWebProgressListener.STATE_START | Ci.nsIWebProgressListener.STATE_STOP
      : 0;
  const progressListener = {
    onLocationChange(aWebProgress) {
      if (aWebProgress && !aWebProgress.isTopLevel) return;
      updateSidebarUrlBar(win);
    },
    onStateChange(aWebProgress, _aRequest, aStateFlags) {
      if (aWebProgress && !aWebProgress.isTopLevel) return;
      if (stateMask && typeof aStateFlags === "number" && (aStateFlags & stateMask) === 0) {
        return;
      }
      updateSidebarUrlBar(win);
    },
  };
  if (win.gBrowser && typeof win.gBrowser.addProgressListener === "function") {
    try {
      win.gBrowser.addProgressListener(progressListener);
    } catch {
      // ignore if unsupported in mock env
    }
  }

  const prefObserver = {
    observe() {
      updateSidebarUrlBar(win);
    },
  };
  if (typeof Services !== "undefined" && Services.prefs) {
    Services.prefs.addObserver("breeze.shield.", prefObserver);
    Services.prefs.addObserver("breeze.ui.compactToolbar", prefObserver);
    Services.prefs.addObserver("sidebar.visibility", prefObserver);
  }

  const cleanup = () => {
    const state = sidebarUrlBarControllers.get(win);
    if (!state) return;
    sidebarUrlBarControllers.delete(win);
    state.ac.abort();
    if (win.gBrowser && typeof win.gBrowser.removeProgressListener === "function") {
      try {
        win.gBrowser.removeProgressListener(state.progressListener);
      } catch {
        // ignore
      }
    }
    if (typeof Services !== "undefined" && Services.prefs) {
      try {
        Services.prefs.removeObserver("breeze.shield.", state.prefObserver);
      } catch {
        // ignore
      }
      try {
        Services.prefs.removeObserver("breeze.ui.compactToolbar", state.prefObserver);
      } catch {
        // ignore
      }
      try {
        Services.prefs.removeObserver("sidebar.visibility", state.prefObserver);
      } catch {
        // ignore
      }
    }
    doc.getElementById?.("breeze-sidebar-urlbar")?.remove?.();
  };

  sidebarUrlBarControllers.set(win, { ac, progressListener, prefObserver, cleanup });
  win.addEventListener("unload", cleanup, { once: true, signal: ac.signal });

  updateSidebarUrlBar(win);
}

/**
 * Tears down `#breeze-sidebar-urlbar` and all attached listeners/observers for `win`.
 */
export function detachSidebarUrlBarController(win) {
  sidebarUrlBarControllers.get(win)?.cleanup();
}
