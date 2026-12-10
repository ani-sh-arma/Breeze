/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BreezeCurtainParent — Hardened Parent Actor & Rule Manager for Element Zapper (Ctrl+Shift+H)
 * and Hidden Elements Unveil Panel (Ctrl+Shift+U).
 *
 * Security Guarantees (firefox-chrome-security):
 *  - ZERO trust of content-process messages: every hostname and CSS selector is strictly
 *    validated/sanitized in the parent before persistence or CSS generation.
 *  - Selectors capped at <= 256 chars; rejects @import, url(, expression(, braces, semicolons,
 *    comments, newlines, </style, unbalanced quotes, and destructive root selectors.
 *  - ZERO `innerHTML` / `outerHTML` — Unveil panel built strictly with safe DOM APIs.
 *  - WeakMap window state + AbortController cleanup (0 ghost windows).
 */

export const CURTAIN_MAX_SELECTOR_LEN = 256;
export const CURTAIN_MAX_RULES_PER_HOST = 64;
export const CURTAIN_MAX_HOSTS = 256;

const FORBIDDEN_SELECTOR_RE =
  /[{};\0\r\n]|\/\*|\*\/|@import|expression\s*\(|url\s*\(|<\/style/i;
const ROOT_SELECTORS = new Set(["*", "html", "body", ":root", "head"]);

/**
 * Normalizes an HTTP/HTTPS URL or host into a bare lowercase hostname without `www.`.
 */
export function normalizeCurtainHost(rawUrlOrHost) {
  if (!rawUrlOrHost || typeof rawUrlOrHost !== "string") return "";
  const trimmed = rawUrlOrHost.trim().toLowerCase();
  if (!trimmed) return "";

  let host = trimmed;
  if (trimmed.includes("://")) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
      host = parsed.hostname.toLowerCase();
    } catch {
      return "";
    }
  } else if (/^[a-z][a-z0-9+.-]*:(?!\d+(?:\/|$))/i.test(trimmed)) {
    return "";
  } else {
    host = trimmed.split("/")[0].split(":")[0];
  }

  host = host.replace(/^www\./, "");
  if (!host || host.length > 253 || /[\s\0\r\n/\\<>'"`@;{}]/.test(host)) {
    return "";
  }
  return host;
}

/**
 * Strict parent-side CSS selector validator rejecting CSS injection, data exfiltration,
 * style-tag breakout, oversized payloads, and destructive root selectors.
 */
export function isSafeCurtainSelector(selector) {
  if (typeof selector !== "string") return false;
  const trimmed = selector.trim();
  if (!trimmed || trimmed.length > CURTAIN_MAX_SELECTOR_LEN) return false;
  if (FORBIDDEN_SELECTOR_RE.test(trimmed)) return false;

  const lower = trimmed.toLowerCase();
  if (ROOT_SELECTORS.has(lower)) return false;

  // Reject unbalanced quotes or parentheses or brackets
  const singleQuotes = (trimmed.match(/'/g) || []).length;
  const doubleQuotes = (trimmed.match(/"/g) || []).length;
  if (singleQuotes % 2 !== 0 || doubleQuotes % 2 !== 0) return false;

  let parenDepth = 0;
  let bracketDepth = 0;
  for (const ch of trimmed) {
    if (ch === "(") parenDepth++;
    else if (ch === ")") parenDepth--;
    else if (ch === "[") bracketDepth++;
    else if (ch === "]") bracketDepth--;
    if (parenDepth < 0 || bracketDepth < 0) return false;
  }
  if (parenDepth !== 0 || bracketDepth !== 0) return false;

  return true;
}

export function sanitizeCurtainLabel(rawLabel, fallback = "Element") {
  const clean = String(rawLabel || "")
    .replace(/[\0\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 48);
  return clean || fallback;
}

export function parseCurtainStore(raw) {
  let obj = {};
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    obj = raw;
  } else if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        obj = parsed;
      }
    } catch {
      obj = {};
    }
  }

  const clean = {};
  let hostCount = 0;
  for (const [rawHost, rules] of Object.entries(obj)) {
    if (hostCount >= CURTAIN_MAX_HOSTS) break;
    const host = normalizeCurtainHost(rawHost);
    if (!host || !Array.isArray(rules)) continue;
    const seen = new Set();
    const cleanRules = [];
    for (const rule of rules) {
      if (cleanRules.length >= CURTAIN_MAX_RULES_PER_HOST) break;
      const sel = typeof rule?.selector === "string" ? rule.selector.trim() : "";
      if (!isSafeCurtainSelector(sel) || seen.has(sel)) continue;
      seen.add(sel);
      cleanRules.push({
        selector: sel,
        label: sanitizeCurtainLabel(rule.label, sel.slice(0, 32)),
        note: sanitizeCurtainLabel(rule.note, "").slice(0, 24),
      });
    }
    if (cleanRules.length > 0) {
      clean[host] = cleanRules;
      hostCount++;
    }
  }
  return clean;
}

export function loadCurtainStore(prefsBranch = typeof Services !== "undefined" ? Services.prefs : null) {
  if (!prefsBranch) return {};
  return parseCurtainStore(prefsBranch.getStringPref("breeze.curtain.rules", "{}"));
}

export function saveCurtainStore(store, prefsBranch = typeof Services !== "undefined" ? Services.prefs : null) {
  const clean = parseCurtainStore(store);
  if (prefsBranch) {
    prefsBranch.setStringPref("breeze.curtain.rules", JSON.stringify(clean));
  }
  return clean;
}

export function addVeilRule(store, rawHost, veil) {
  const host = normalizeCurtainHost(rawHost);
  const selector = typeof veil?.selector === "string" ? veil.selector.trim() : "";
  if (!host || !isSafeCurtainSelector(selector)) {
    return { added: false, store: parseCurtainStore(store), reason: !host ? "invalid-host" : "unsafe-selector" };
  }
  const next = parseCurtainStore(store);
  const list = next[host] ? next[host].slice() : [];
  if (list.some((r) => r.selector === selector)) {
    return { added: false, store: next, reason: "duplicate" };
  }
  if (list.length >= CURTAIN_MAX_RULES_PER_HOST) {
    return { added: false, store: next, reason: "host-limit" };
  }
  if (!next[host] && Object.keys(next).length >= CURTAIN_MAX_HOSTS) {
    return { added: false, store: next, reason: "store-limit" };
  }
  const entry = {
    selector,
    label: sanitizeCurtainLabel(veil.label, selector.slice(0, 32)),
    note: sanitizeCurtainLabel(veil.note, "").slice(0, 24),
  };
  list.push(entry);
  next[host] = list;
  return { added: true, host, rule: entry, store: next };
}

export function removeVeilRule(store, rawHost, selector) {
  const host = normalizeCurtainHost(rawHost);
  const next = parseCurtainStore(store);
  if (!host || !next[host]) return { removed: false, store: next };
  const filtered = next[host].filter((r) => r.selector !== selector);
  if (filtered.length === next[host].length) return { removed: false, store: next };
  if (filtered.length === 0) delete next[host];
  else next[host] = filtered;
  return { removed: true, host, store: next };
}

export function clearHostVeils(store, rawHost) {
  const host = normalizeCurtainHost(rawHost);
  const next = parseCurtainStore(store);
  if (!host || !next[host]) return { cleared: false, store: next };
  delete next[host];
  return { cleared: true, host, store: next };
}

export function buildCurtainCssForHost(store, rawHostOrUrl) {
  const host = normalizeCurtainHost(rawHostOrUrl);
  if (!host) return "";
  const clean = parseCurtainStore(store);
  const list = clean[host] || [];
  if (list.length === 0) return "";
  return list
    .filter((r) => isSafeCurtainSelector(r.selector))
    .map((r) => `${r.selector} { display: none !important; }`)
    .join("\n");
}

// ============================================================================
// Gecko JSWindowActorParent
// ============================================================================

const ActorParentBase =
  typeof JSWindowActorParent !== "undefined" ? JSWindowActorParent : class {};

export class BreezeCurtainParent extends ActorParentBase {
  receiveMessage(message) {
    const rawUrl =
      this.manager?.documentURI?.spec ||
      this.browsingContext?.currentWindowGlobal?.documentURI?.spec ||
      this.browsingContext?.currentURI?.spec ||
      "";
    const host = normalizeCurtainHost(rawUrl);

    if (message.name === "BreezeCurtain:GetCss") {
      if (!host) return { css: "" };
      const store = loadCurtainStore();
      return { css: buildCurtainCssForHost(store, host) };
    }

    if (message.name === "BreezeCurtain:Picked") {
      if (!host) return { ok: false, reason: "invalid-host" };
      const data = message.data && typeof message.data === "object" ? message.data : {};
      const res = addVeilRule(loadCurtainStore(), host, {
        selector: data.selector,
        label: data.label,
        note: data.note,
      });
      if (!res.added && res.reason !== "duplicate") {
        return { ok: false, reason: res.reason };
      }
      saveCurtainStore(res.store);
      const css = buildCurtainCssForHost(res.store, host);
      try {
        this.sendAsyncMessage("BreezeCurtain:ApplyCss", { css });
      } catch {
        // ignore if tab navigated away
      }
      return { ok: true, host, css };
    }

    return null;
  }
}

// ============================================================================
// Registration & Chrome Window Helpers (Picker + Safe DOM Unveil Panel)
// ============================================================================

let curtainActorRegistered = false;

export function registerCurtainActor(moduleBaseUri = "resource:///modules/breeze/") {
  if (curtainActorRegistered || typeof ChromeUtils === "undefined" || !ChromeUtils.registerWindowActor) {
    return false;
  }
  const base = moduleBaseUri.endsWith("/") ? moduleBaseUri : `${moduleBaseUri}/`;
  try {
    ChromeUtils.registerWindowActor("BreezeCurtain", {
      parent: {
        esModuleURI: `${base}BreezeCurtainParent.sys.mjs`,
      },
      child: {
        esModuleURI: `${base}BreezeCurtainChild.sys.mjs`,
        events: {
          DOMContentLoaded: {},
        },
      },
      matches: ["http://*/*", "https://*/*"],
      allFrames: false,
      safeForUntrustedWebProcess: true,
    });
    curtainActorRegistered = true;
    return true;
  } catch {
    curtainActorRegistered = true;
    return false;
  }
}

export function unregisterCurtainActor() {
  if (!curtainActorRegistered || typeof ChromeUtils === "undefined" || !ChromeUtils.unregisterWindowActor) {
    return;
  }
  try {
    ChromeUtils.unregisterWindowActor("BreezeCurtain");
  } catch {
    // ignore
  }
  curtainActorRegistered = false;
}

function getSelectedCurtainActor(win) {
  const wgp = win?.gBrowser?.selectedBrowser?.browsingContext?.currentWindowGlobal;
  if (!wgp || typeof wgp.getActor !== "function") return null;
  try {
    return wgp.getActor("BreezeCurtain");
  } catch {
    return null;
  }
}

export async function pushCurtainCssToSelectedTab(win) {
  const url = win?.gBrowser?.selectedBrowser?.currentURI?.spec || "";
  const host = normalizeCurtainHost(url);
  if (!host) return false;
  const actor = getSelectedCurtainActor(win);
  if (!actor) return false;
  const css = buildCurtainCssForHost(loadCurtainStore(), host);
  actor.sendAsyncMessage("BreezeCurtain:ApplyCss", { css });
  return true;
}

export function hideSelectorOnCurrentSite(win, selector, label = "") {
  const url = win?.gBrowser?.selectedBrowser?.currentURI?.spec || "";
  const host = normalizeCurtainHost(url);
  if (!host) return { ok: false, reason: "invalid-host" };
  const res = addVeilRule(loadCurtainStore(), host, { selector, label });
  if (!res.added && res.reason !== "duplicate") {
    return { ok: false, reason: res.reason };
  }
  saveCurtainStore(res.store);
  pushCurtainCssToSelectedTab(win);
  return { ok: true, host, rules: res.store[host] || [] };
}

export function unhideSelectorOnCurrentSite(win, selector) {
  const url = win?.gBrowser?.selectedBrowser?.currentURI?.spec || "";
  const host = normalizeCurtainHost(url);
  if (!host) return { ok: false, reason: "invalid-host" };
  const res = removeVeilRule(loadCurtainStore(), host, selector);
  saveCurtainStore(res.store);
  pushCurtainCssToSelectedTab(win);
  return { ok: true, host, removed: res.removed, rules: res.store[host] || [] };
}

export function clearCurrentSiteVeils(win) {
  const url = win?.gBrowser?.selectedBrowser?.currentURI?.spec || "";
  const host = normalizeCurtainHost(url);
  if (!host) return { ok: false, reason: "invalid-host" };
  const res = clearHostVeils(loadCurtainStore(), host);
  saveCurtainStore(res.store);
  pushCurtainCssToSelectedTab(win);
  return { ok: true, host, cleared: res.cleared };
}

export function startElementPicker(win) {
  const actor = getSelectedCurtainActor(win);
  if (!actor) return false;
  actor.sendAsyncMessage("BreezeCurtain:StartPicker", {});
  return true;
}

export function stopElementPicker(win) {
  const actor = getSelectedCurtainActor(win);
  if (!actor) return false;
  actor.sendAsyncMessage("BreezeCurtain:StopPicker", {});
  return true;
}

const unveilControllers = new WeakMap();

export function closeUnveilPanel(win) {
  const ctrl = unveilControllers.get(win);
  if (ctrl) {
    ctrl.ac.abort();
    unveilControllers.delete(win);
  }
  win?.document?.getElementById("breeze-unveil-panel")?.remove();
}

/**
 * Opens/toggles a sleek, solid-surface floating Unveil card (`Ctrl+Shift+U`)
 * listing all Curtain rules active on the current host with one-click Restore.
 */
export function toggleUnveilPanel(win) {
  if (!win?.document) return false;
  const existing = win.document.getElementById("breeze-unveil-panel");
  if (existing) {
    closeUnveilPanel(win);
    return false;
  }

  const doc = win.document;
  const url = win.gBrowser?.selectedBrowser?.currentURI?.spec || "";
  const host = normalizeCurtainHost(url);
  const store = loadCurtainStore();
  const rules = host ? store[host] || [] : [];

  const ac = new AbortController();
  const panel = doc.createElement("div");
  panel.id = "breeze-unveil-panel";
  panel.className = "breeze-floating-card";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "Hidden Elements on This Site");

  const header = doc.createElement("div");
  header.className = "breeze-card-head";
  const title = doc.createElement("span");
  title.className = "breeze-card-title";
  title.textContent = host ? `Hidden on ${host}` : "Hidden Elements";
  const closeBtn = doc.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "breeze-card-close";
  closeBtn.textContent = "×";
  closeBtn.setAttribute("aria-label", "Close");
  closeBtn.addEventListener("click", () => closeUnveilPanel(win), { signal: ac.signal });
  header.appendChild(title);
  header.appendChild(closeBtn);
  panel.appendChild(header);

  const listEl = doc.createElement("div");
  listEl.className = "breeze-card-list";

  if (!host || rules.length === 0) {
    const empty = doc.createElement("div");
    empty.className = "breeze-card-empty";
    empty.textContent = host
      ? "No hidden elements on this site. Press Ctrl+Shift+H to zap clutter."
      : "Open an http/https page to hide elements.";
    listEl.appendChild(empty);
  } else {
    for (const rule of rules) {
      const row = doc.createElement("div");
      row.className = "breeze-card-row";

      const meta = doc.createElement("div");
      meta.className = "breeze-card-meta";
      const lbl = doc.createElement("div");
      lbl.className = "breeze-card-label";
      lbl.textContent = rule.label;
      const sel = doc.createElement("div");
      sel.className = "breeze-card-sub";
      sel.textContent = rule.selector;
      meta.appendChild(lbl);
      meta.appendChild(sel);

      const restoreBtn = doc.createElement("button");
      restoreBtn.type = "button";
      restoreBtn.className = "breeze-card-action";
      restoreBtn.textContent = "Restore";
      restoreBtn.addEventListener(
        "click",
        () => {
          unhideSelectorOnCurrentSite(win, rule.selector);
          closeUnveilPanel(win);
          toggleUnveilPanel(win);
        },
        { signal: ac.signal }
      );

      row.appendChild(meta);
      row.appendChild(restoreBtn);
      listEl.appendChild(row);
    }
  }
  panel.appendChild(listEl);

  if (host && rules.length > 0) {
    const foot = doc.createElement("div");
    foot.className = "breeze-card-foot";
    const clearBtn = doc.createElement("button");
    clearBtn.type = "button";
    clearBtn.className = "breeze-card-danger";
    clearBtn.textContent = "Restore All";
    clearBtn.addEventListener(
      "click",
      () => {
        clearCurrentSiteVeils(win);
        closeUnveilPanel(win);
      },
      { signal: ac.signal }
    );
    foot.appendChild(clearBtn);
    panel.appendChild(foot);
  }

  doc.documentElement.appendChild(panel);
  win.addEventListener("unload", () => closeUnveilPanel(win), { once: true, signal: ac.signal });
  unveilControllers.set(win, { ac });
  return true;
}
