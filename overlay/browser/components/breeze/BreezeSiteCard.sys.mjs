/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BreezeSiteCard — Unified solid-surface per-site control card anchored to the
 * URL-bar Shield indicator (`#breeze-shield-indicator`).
 *
 * Surfaces per-site controls for Privacy Shield, Dusk Darkening, Element Curtain,
 * Tab Sleep Keep-Awake, Site Permissions, and Breeze Settings using native Gecko
 * primitives and safe DOM APIs.
 *
 * Anti-Zen & Security Guarantees:
 *  - ZERO `innerHTML` / `outerHTML` — built purely with safe XHTML DOM APIs + `textContent`.
 *  - WeakMap window state + AbortController cleanup (0 ghost windows).
 */

import { normalizeHttpHost } from "./BreezeHostUtils.sys.mjs";
import { attachFocusTrap } from "./BreezeFocusTrap.sys.mjs";
import { formatBreezeString } from "./BreezeL10n.sys.mjs";

const XHTML_NS = "http://www.w3.org/1999/xhtml";
const MODULE_BASE = new URL("./", import.meta.url).href;
const BREEZE_PREFERENCES_FALLBACK_URI = "chrome://breeze/content/breeze-preferences.xhtml";

const lazy = {};
if (typeof ChromeUtils !== "undefined" && typeof ChromeUtils.defineESModuleGetters === "function") {
  ChromeUtils.defineESModuleGetters(lazy, {
    getShieldStatusForUrl: `${MODULE_BASE}BreezeShield.sys.mjs`,
    toggleShieldForTab: `${MODULE_BASE}BreezeShield.sys.mjs`,
    readDuskConfig: `${MODULE_BASE}BreezeDuskParent.sys.mjs`,
    isDuskWantedForUrl: `${MODULE_BASE}BreezeDuskParent.sys.mjs`,
    toggleDuskForTab: `${MODULE_BASE}BreezeDuskParent.sys.mjs`,
    loadCurtainStore: `${MODULE_BASE}BreezeCurtainParent.sys.mjs`,
    normalizeCurtainHost: `${MODULE_BASE}BreezeCurtainParent.sys.mjs`,
    startElementPicker: `${MODULE_BASE}BreezeCurtainParent.sys.mjs`,
    toggleUnveilPanel: `${MODULE_BASE}BreezeCurtainParent.sys.mjs`,
    readSleepPolicy: `${MODULE_BASE}BreezeTabSleep.sys.mjs`,
    isHostKeptAwake: `${MODULE_BASE}BreezeTabSleep.sys.mjs`,
    toggleKeepAwakeForTab: `${MODULE_BASE}BreezeTabSleep.sys.mjs`,
    showToast: `${MODULE_BASE}BreezeToast.sys.mjs`,
    openBreezePreferences: `${MODULE_BASE}BreezeInit.sys.mjs`,
  });
}

export const INSPECTED_PERMISSIONS = Object.freeze([
  { type: "camera", label: "Camera" },
  { type: "microphone", label: "Microphone" },
  { type: "geo", label: "Location" },
  { type: "desktop-notification", label: "Notifications" },
  { type: "autoplay-media", label: "Autoplay" },
]);

const siteCardControllers = new WeakMap();

function createHtmlEl(doc, tag) {
  return typeof doc.createElementNS === "function"
    ? doc.createElementNS(XHTML_NS, tag)
    : doc.createElement(tag);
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

function nodeContains(container, target) {
  if (!container || !target) return false;
  if (container === target) return true;
  if (typeof container.contains === "function") {
    return container.contains(target);
  }
  let cur = target;
  while (cur) {
    if (cur === container) return true;
    cur = cur.parentNode || null;
  }
  return false;
}

function setIndicatorExpanded(win, expanded) {
  const value = expanded ? "true" : "false";
  for (const id of ["breeze-shield-indicator", "breeze-sb-shield"]) {
    try {
      const indicator = win?.document?.getElementById(id);
      if (indicator) {
        indicator.setAttribute("aria-expanded", value);
      }
    } catch {
      // ignore
    }
  }
}

function isWindowChromeDark(win) {
  const attr = win?.document?.documentElement?.getAttribute?.("breeze-look");
  if (attr === "light") return false;
  if (attr === "dark") return true;
  if (typeof Services !== "undefined") {
    const look = Services.prefs.getStringPref("breeze.theme.look", "dark");
    if (look === "light") return false;
    if (look === "dark") return true;
  }
  if (typeof win?.matchMedia === "function") {
    return win.matchMedia("(prefers-color-scheme: dark)").matches;
  }
  return true;
}

function resolveBreezeSettingsUri() {
  if (
    typeof Cc !== "undefined" &&
    "@mozilla.org/network/protocol/about;1?what=breeze" in Cc
  ) {
    return "about:breeze";
  }
  return BREEZE_PREFERENCES_FALLBACK_URI;
}

function openTabUri(win, uri) {
  if (!win || !uri) return;
  if (typeof win.switchToTabHavingURI === "function") {
    win.switchToTabHavingURI(uri, true);
    return;
  }
  if (win.gBrowser && typeof win.gBrowser.addTrustedTab === "function") {
    const tab = win.gBrowser.addTrustedTab(uri);
    win.gBrowser.selectedTab = tab;
  }
}

/**
 * Inspects non-default site permissions for `http:` / `https:` URLs.
 */
export function getSitePermissionsSummary(
  url,
  permsService = typeof Services !== "undefined" ? Services.perms : null,
  ssm = typeof Services !== "undefined" ? Services.scriptSecurityManager : null,
  io = typeof Services !== "undefined" ? Services.io : null
) {
  if (!url || typeof url !== "string" || !permsService || !ssm || !io) {
    return [];
  }
  let parsed;
  try {
    parsed = new URL(url.trim());
  } catch {
    return [];
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return [];
  }

  let principal = null;
  try {
    const uri = io.newURI(parsed.href);
    principal = ssm.createContentPrincipal(uri, {});
  } catch {
    return [];
  }
  if (!principal) return [];

  const allowAction = permsService.ALLOW_ACTION ?? 1;
  const denyAction = permsService.DENY_ACTION ?? 2;
  const summary = [];

  for (const entry of INSPECTED_PERMISSIONS) {
    try {
      const action = permsService.testExactPermissionFromPrincipal(principal, entry.type);
      if (action === allowAction) {
        summary.push({ type: entry.type, label: entry.label, state: "Allowed" });
      } else if (action === denyAction) {
        summary.push({ type: entry.type, label: entry.label, state: "Blocked" });
      }
    } catch {
      // ignore unsupported permission types
    }
  }
  return summary;
}

export function isSiteCardOpen(win) {
  if (!win) return false;
  if (siteCardControllers.has(win)) return true;
  try {
    return Boolean(win.document?.getElementById("breeze-site-card"));
  } catch {
    return false;
  }
}

export function closeSiteCard(win) {
  if (!win) return;
  const ctrl = siteCardControllers.get(win);
  if (ctrl) {
    ctrl.abortRender?.();
    ctrl.ac.abort();
    siteCardControllers.delete(win);
  }
  try {
    win?.document?.getElementById("breeze-site-card")?.remove();
  } catch {
    // ignore
  }
  setIndicatorExpanded(win, false);
}

function buildControlRow(doc, { control, labelText, statusText, statusTone = "muted", buttons = [] }) {
  const row = createHtmlEl(doc, "div");
  row.className = "breeze-card-row breeze-site-row";
  row.setAttribute("data-control", control);

  const meta = createHtmlEl(doc, "div");
  meta.className = "breeze-card-meta";

  const lbl = createHtmlEl(doc, "div");
  lbl.className = "breeze-card-label";
  lbl.textContent = labelText;
  meta.appendChild(lbl);

  if (statusText !== undefined && statusText !== null) {
    const sub = createHtmlEl(doc, "div");
    sub.className = "breeze-site-status";
    sub.setAttribute("data-tone", statusTone);
    sub.textContent = statusText;
    meta.appendChild(sub);
  }

  row.appendChild(meta);

  if (buttons.length === 1) {
    row.appendChild(buttons[0]);
  } else if (buttons.length > 1) {
    const actions = createHtmlEl(doc, "div");
    actions.className = "breeze-site-actions";
    for (const b of buttons) {
      actions.appendChild(b);
    }
    row.appendChild(actions);
  }

  return row;
}

function makeActionButton(doc, { id, label, disabled = false, onClick, signal }) {
  const btn = createHtmlEl(doc, "button");
  btn.id = id;
  btn.type = "button";
  btn.className = "breeze-card-action";
  btn.textContent = label;
  btn.disabled = Boolean(disabled);
  btn.addEventListener("click", onClick, { signal: signal });
  return btn;
}

export function openSiteCard(win) {
  const doc = win?.document;
  if (!doc?.documentElement || win?.closed) return false;

  closeSiteCard(win);

  try {
    if (typeof win.dispatchEvent === "function" && typeof win.CustomEvent === "function") {
      win.dispatchEvent(new win.CustomEvent("breeze:overlay-opening", { detail: { overlay: "site-card" } }));
    }
  } catch {
    // ignore
  }

  const ac = new AbortController();
  if (typeof win.addEventListener === "function") {
    win.addEventListener(
      "breeze:overlay-opening",
      (ev) => {
        if (ev?.detail?.overlay !== "site-card") {
          closeSiteCard(win);
        }
      },
      { signal: ac.signal }
    );
  }
  let renderAc = null;

  const card = createHtmlEl(doc, "div");
  card.id = "breeze-site-card";
  card.className = "breeze-floating-card breeze-site-card";
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-modal", "true");
  card.setAttribute("aria-label", formatBreezeString("breeze-sitecard-title"));

  const header = createHtmlEl(doc, "div");
  header.className = "breeze-card-head";

  const titleEl = createHtmlEl(doc, "span");
  titleEl.className = "breeze-card-title";

  const closeBtn = createHtmlEl(doc, "button");
  closeBtn.id = "breeze-site-card-close";
  closeBtn.type = "button";
  closeBtn.className = "breeze-card-close";
  closeBtn.textContent = "×";
  closeBtn.setAttribute("aria-label", formatBreezeString("breeze-sitecard-close"));
  closeBtn.addEventListener("click", () => closeSiteCard(win), { signal: ac.signal });

  header.appendChild(titleEl);
  header.appendChild(closeBtn);
  card.appendChild(header);

  const listEl = createHtmlEl(doc, "div");
  listEl.className = "breeze-card-list";
  card.appendChild(listEl);

  const foot = createHtmlEl(doc, "div");
  foot.className = "breeze-card-foot";
  const settingsBtn = createHtmlEl(doc, "button");
  settingsBtn.id = "breeze-site-card-settings-btn";
  settingsBtn.type = "button";
  settingsBtn.className = "breeze-card-action breeze-site-settings-btn";
  settingsBtn.textContent = formatBreezeString("breeze-sitecard-settings");
  settingsBtn.addEventListener(
    "click",
    () => {
      closeSiteCard(win);
      openTabUri(win, resolveBreezeSettingsUri());
    },
    { signal: ac.signal }
  );
  foot.appendChild(settingsBtn);
  card.appendChild(foot);

  const renderCard = () => {
    if (renderAc) {
      renderAc.abort();
    }
    renderAc = new AbortController();
    const signal = renderAc.signal;

    const tab = win.gBrowser?.selectedTab || null;
    const browser = tab?.linkedBrowser || win.gBrowser?.selectedBrowser || null;
    const url = browser?.currentURI?.spec || "";
    const host = normalizeHttpHost(url, { stripWww: true });
    const applicable = Boolean(host);

    titleEl.textContent = host || formatBreezeString("breeze-sitecard-internal");

    const rows = [];

    // 1. Privacy Shield
    let shieldStatus = {
      applicable,
      host,
      active: applicable,
      paused: false,
      config: { enabled: true },
    };
    try {
      if (typeof lazy.getShieldStatusForUrl === "function") {
        shieldStatus = lazy.getShieldStatusForUrl(url, undefined, browser, win);
      }
    } catch {
      // keep fallback
    }
    const shieldGlobalEnabled = Boolean(shieldStatus.config?.enabled);
    const shieldApplicable = Boolean(shieldStatus.applicable);
    let shieldStatusText = "Not applicable";
    let shieldTone = "muted";
    if (shieldApplicable) {
      if (!shieldGlobalEnabled) {
        shieldStatusText = "Off";
        shieldTone = "muted";
      } else if (shieldStatus.paused) {
        shieldStatusText = "Paused";
        shieldTone = "unsafe";
      } else {
        shieldStatusText = "Active";
        shieldTone = "safe";
      }
    }
    const shieldBtn = makeActionButton(doc, {
      id: "breeze-site-card-shield-btn",
      label: shieldStatus.paused ? "Resume" : "Pause",
      disabled: !shieldApplicable || !shieldGlobalEnabled,
      signal,
      onClick: () => {
        try {
          const res = lazy.toggleShieldForTab?.(win, tab);
          const targetHost = res?.host || shieldStatus.host || host;
          if (res?.paused) {
            lazy.showToast?.(win, `Shield paused on ${targetHost}`, { tone: "warn" });
          } else {
            lazy.showToast?.(win, `Shield resumed on ${targetHost}`, { tone: "success" });
          }
        } catch {
          // ignore
        }
        if (isSiteCardOpen(win)) renderCard();
      },
    });
    rows.push(
      buildControlRow(doc, {
        control: "shield",
        labelText: formatBreezeString("breeze-sitecard-shield"),
        statusText: shieldStatusText,
        statusTone: shieldTone,
        buttons: [shieldBtn],
      })
    );

    // 2. Dusk Darkening
    let duskOn = false;
    try {
      if (applicable && typeof lazy.readDuskConfig === "function" && typeof lazy.isDuskWantedForUrl === "function") {
        const duskConfig = lazy.readDuskConfig();
        duskOn = Boolean(lazy.isDuskWantedForUrl(url, duskConfig, isWindowChromeDark(win)));
      }
    } catch {
      duskOn = false;
    }
    const duskBtn = makeActionButton(doc, {
      id: "breeze-site-card-dusk-btn",
      label: duskOn ? "Turn Off" : "Turn On",
      disabled: !applicable,
      signal,
      onClick: async () => {
        try {
          const res = await Promise.resolve(lazy.toggleDuskForTab?.(win, tab));
          const targetHost = res?.host || host;
          if (res?.enabled) {
            lazy.showToast?.(win, `Dusk enabled on ${targetHost}`, { tone: "info" });
          } else {
            lazy.showToast?.(win, `Dusk disabled on ${targetHost}`, { tone: "info" });
          }
        } catch {
          // ignore
        }
        if (isSiteCardOpen(win)) renderCard();
      },
    });
    rows.push(
      buildControlRow(doc, {
        control: "dusk",
        labelText: formatBreezeString("breeze-sitecard-dusk"),
        statusText: !applicable ? "Not applicable" : duskOn ? "On" : "Off",
        statusTone: !applicable ? "muted" : duskOn ? "safe" : "muted",
        buttons: [duskBtn],
      })
    );

    // 3. Element Curtain
    let curtainHost = host;
    let curtainCount = 0;
    try {
      if (typeof lazy.normalizeCurtainHost === "function") {
        curtainHost = lazy.normalizeCurtainHost(url) || host;
      }
      if (curtainHost && typeof lazy.loadCurtainStore === "function") {
        const store = lazy.loadCurtainStore();
        curtainCount = Array.isArray(store?.[curtainHost]) ? store[curtainHost].length : 0;
      }
    } catch {
      curtainCount = 0;
    }
    const curtainApplicable = Boolean(curtainHost);
    const curtainButtons = [
      makeActionButton(doc, {
        id: "breeze-site-card-curtain-hide-btn",
        label: formatBreezeString("breeze-sitecard-hide"),
        disabled: !curtainApplicable,
        signal,
        onClick: () => {
          closeSiteCard(win);
          try {
            lazy.startElementPicker?.(win);
          } catch {
            // ignore
          }
        },
      }),
    ];
    if (curtainApplicable && curtainCount > 0) {
      curtainButtons.push(
        makeActionButton(doc, {
          id: "breeze-site-card-curtain-unveil-btn",
          label: formatBreezeString("breeze-sitecard-unveil"),
          disabled: false,
          signal,
          onClick: () => {
            closeSiteCard(win);
            try {
              lazy.toggleUnveilPanel?.(win);
            } catch {
              // ignore
            }
          },
        })
      );
    }
    rows.push(
      buildControlRow(doc, {
        control: "curtain",
        labelText: formatBreezeString("breeze-sitecard-curtain"),
        statusText: !curtainApplicable
          ? "Not applicable"
          : curtainCount > 0
            ? `${curtainCount} hidden`
            : "None hidden",
        statusTone: !curtainApplicable ? "muted" : curtainCount > 0 ? "safe" : "muted",
        buttons: curtainButtons,
      })
    );

    // 4. Keep Awake
    let keptAwake = false;
    try {
      if (applicable && typeof lazy.readSleepPolicy === "function" && typeof lazy.isHostKeptAwake === "function") {
        const policy = lazy.readSleepPolicy();
        keptAwake = Boolean(lazy.isHostKeptAwake(url, policy?.keepAwakeHosts));
      }
    } catch {
      keptAwake = false;
    }
    const awakeBtn = makeActionButton(doc, {
      id: "breeze-site-card-awake-btn",
      label: keptAwake ? "Allow Sleep" : "Keep Awake",
      disabled: !applicable,
      signal,
      onClick: () => {
        try {
          const res = lazy.toggleKeepAwakeForTab?.(win, tab);
          const targetHost = res?.host || host;
          if (res?.keptAwake) {
            lazy.showToast?.(win, `${targetHost} kept awake`, { tone: "success" });
          } else {
            lazy.showToast?.(win, `${targetHost} can sleep normally`, { tone: "info" });
          }
        } catch {
          // ignore
        }
        if (isSiteCardOpen(win)) renderCard();
      },
    });
    rows.push(
      buildControlRow(doc, {
        control: "keep-awake",
        labelText: formatBreezeString("breeze-sitecard-awake"),
        statusText: !applicable ? "Not applicable" : keptAwake ? "Kept awake" : "Normal",
        statusTone: !applicable ? "muted" : keptAwake ? "safe" : "muted",
        buttons: [awakeBtn],
      })
    );

    // 5. Permissions
    const permsSummary = getSitePermissionsSummary(url);
    const permsBtn = makeActionButton(doc, {
      id: "breeze-site-card-perms-btn",
      label: formatBreezeString("breeze-sitecard-manage"),
      disabled: false,
      signal,
      onClick: () => {
        closeSiteCard(win);
        if (typeof win.BrowserCommands?.pageInfo === "function") {
          win.BrowserCommands.pageInfo(null, "permTab");
        } else if (typeof lazy.openBreezePreferences === "function") {
          lazy.openBreezePreferences(win, "shield");
        } else {
          openTabUri(win, `${resolveBreezeSettingsUri()}#shield`);
        }
      },
    });
    const permsRow = buildControlRow(doc, {
      control: "permissions",
      labelText: formatBreezeString("breeze-sitecard-permissions"),
      statusText: permsSummary.length === 0 ? "Default permissions" : null,
      statusTone: "muted",
      buttons: [permsBtn],
    });
    if (permsSummary.length > 0) {
      const meta = permsRow.children[0];
      const pillList = createHtmlEl(doc, "div");
      pillList.className = "breeze-site-perm-list";
      for (const perm of permsSummary) {
        const pill = createHtmlEl(doc, "span");
        pill.className = "breeze-site-perm-pill";
        pill.setAttribute("data-perm-type", perm.type);
        pill.setAttribute("data-perm-state", perm.state === "Allowed" ? "allowed" : "blocked");
        pill.textContent = `${perm.label}: ${perm.state}`;
        pillList.appendChild(pill);
      }
      meta.appendChild(pillList);
    }
    rows.push(permsRow);

    replaceChildrenSafe(listEl, ...rows);
  };

  renderCard();
  doc.documentElement.appendChild(card);

  attachFocusTrap(card, { win, signal: ac.signal, initialFocus: closeBtn });

  win.addEventListener(
    "keydown",
    (ev) => {
      if (ev.key === "Escape") {
        ev.preventDefault?.();
        ev.stopPropagation?.();
        closeSiteCard(win);
      }
    },
    { capture: true, signal: ac.signal }
  );

  win.addEventListener(
    "mousedown",
    (ev) => {
      const target = ev?.target;
      const path = typeof ev?.composedPath === "function" ? ev.composedPath() : null;
      const indicator = doc.getElementById("breeze-shield-indicator");
      const sbShield = doc.getElementById("breeze-sb-shield");
      const hitInside = (el) =>
        Boolean(el && (nodeContains(el, target) || (Array.isArray(path) && path.includes(el))));
      if (hitInside(card) || hitInside(indicator) || hitInside(sbShield)) {
        return;
      }
      closeSiteCard(win);
    },
    { capture: true, signal: ac.signal }
  );

  win.gBrowser?.tabContainer?.addEventListener(
    "TabSelect",
    () => closeSiteCard(win),
    { signal: ac.signal }
  );

  win.addEventListener("unload", () => closeSiteCard(win), {
    once: true,
    signal: ac.signal,
  });

  siteCardControllers.set(win, {
    ac,
    abortRender: () => renderAc?.abort(),
  });
  setIndicatorExpanded(win, true);

  return true;
}

export function toggleSiteCard(win) {
  if (!win) return false;
  if (isSiteCardOpen(win)) {
    closeSiteCard(win);
    return false;
  }
  return openSiteCard(win);
}
