/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BreezeCurtainParent — Hardened Parent Actor & Rule Manager for Element Zapper (Ctrl+Shift+H)
 * and Hidden Elements Unveil Panel (Ctrl+Shift+U).
 *
 * Security Guarantees (firefox-chrome-security):
 *  - Parent-side picker session gate (`WeakSet<WindowGlobalParent>`): unsolicited
 *    `BreezeCurtain:Picked` IPC from content is strictly rejected.
 *  - Pre-validation type/length checks BEFORE `.trim()` / `.replace()` prevent DoS.
 *  - Strict CSS selector validator unescapes CSS hex/char escapes, rejects commas,
 *    `@`-rules, `url()`, `expression()`, quotes, stack-mismatched delimiters, and root selectors.
 *  - In-memory store cache + 64 KiB serialized cap prevents Gecko pref overflow.
 *  - ZERO `innerHTML` / `outerHTML` — Unveil panel built strictly with safe XHTML DOM APIs.
 *  - WeakMap window state + AbortController cleanup (0 ghost windows).
 */

import { normalizeHttpHost } from "./BreezeHostUtils.sys.mjs";
import { attachFocusTrap } from "./BreezeFocusTrap.sys.mjs";
import { formatBreezeString } from "./BreezeL10n.sys.mjs";

export const CURTAIN_MAX_SELECTOR_LEN = 256;
export const CURTAIN_MAX_RULES_PER_HOST = 64;
export const CURTAIN_MAX_HOSTS = 256;
export const CURTAIN_MAX_STORE_BYTES = 65536;

const XHTML_NS = "http://www.w3.org/1999/xhtml";
const FORBIDDEN_SELECTOR_RE =
  /[{};,@\0\r\n<]|\/\*|\*\/|-moz-binding|expression\s*\(|url\s*\(|:\/\/|<\/style/i;
const ROOT_SELECTORS = new Set(["*", "html", "body", ":root", "head"]);

/**
 * Normalizes an HTTP/HTTPS URL or host into a bare lowercase hostname without `www.`.
 */
export function normalizeCurtainHost(rawUrlOrHost) {
  return normalizeHttpHost(rawUrlOrHost, { stripWww: true });
}

function unescapeCssText(str) {
  return str
    .replace(/\\([0-9a-fA-F]{1,6})\s?/g, (_m, hex) => {
      const code = Number.parseInt(hex, 16);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return "\ufffd";
      return String.fromCodePoint(code);
    })
    .replace(/\\([^\r\n])/g, "$1");
}

function splitTopLevelCombinators(sel) {
  const segments = [];
  let current = "";
  let paren = 0;
  let bracket = 0;
  let escaped = false;

  for (let i = 0; i < sel.length; i++) {
    const ch = sel[i];
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      current += ch;
      escaped = true;
      continue;
    }
    if (ch === "(") paren++;
    else if (ch === ")") paren--;
    else if (ch === "[") bracket++;
    else if (ch === "]") bracket--;

    if (paren === 0 && bracket === 0 && (ch === ">" || ch === "+" || ch === "~" || /\s/.test(ch))) {
      if (current.trim()) segments.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim()) segments.push(current.trim());
  return segments;
}

function isDangerousSubject(compound) {
  if (!compound) return true;
  const unescaped = unescapeCssText(compound).trim().toLowerCase();
  if (ROOT_SELECTORS.has(unescaped)) return true;
  // Block root-targeted selectors like body:not(#x), html.dark, *[data-x], :is(body), :where(html)
  const baseToken = unescaped.split(/[:.\[#]/)[0];
  if (baseToken === "*" || ROOT_SELECTORS.has(baseToken)) {
    return true;
  }
  if (/^:(?:is|where|has|not)\(([^)]+)\)/.test(unescaped)) {
    const inner = unescaped.replace(/^:(?:is|where|has|not)\(([^)]+)\).*$/, "$1").trim();
    if (ROOT_SELECTORS.has(inner) || ROOT_SELECTORS.has(inner.split(/[:.\[#\s>]/)[0])) {
      return true;
    }
  }
  return false;
}

/**
 * Strict parent-side CSS selector validator rejecting CSS injection, data exfiltration,
 * CSS escapes (`\75 rl(`, `\62 ody`), multi-selector lists (`div, body`), mismatched delimiters,
 * oversized payloads, and destructive root selectors (`body > *`, `html *`, etc.).
 */
export function isSafeCurtainSelector(selector) {
  if (typeof selector !== "string") return false;
  if (selector.length > CURTAIN_MAX_SELECTOR_LEN + 64) return false;
  const trimmed = selector.trim();
  if (!trimmed || trimmed.length > CURTAIN_MAX_SELECTOR_LEN) return false;

  const unescaped = unescapeCssText(trimmed);
  if (FORBIDDEN_SELECTOR_RE.test(trimmed) || FORBIDDEN_SELECTOR_RE.test(unescaped)) {
    return false;
  }
  if (trimmed.includes("`")) return false;
  // Disallow dangling trailing backslash
  if (/(^|[^\\])(?:\\\\)*\\$/.test(trimmed)) return false;

  // Explicit state-machine delimiter & quote validator:
  // - Quotes only allowed inside `[...]` attribute selectors, no `\` escapes inside quotes
  // - Rejects interleaved nesting like `div([)]` and unclosed strings/parens/brackets
  const stack = [];
  let inQuote = null;
  let escaped = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (inQuote) {
      if (ch === "\\") return false;
      if (ch === inQuote) inQuote = null;
      continue;
    }
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === '"' || ch === "'") {
      if (!stack.includes("]")) return false;
      inQuote = ch;
      continue;
    }
    if (ch === "(") stack.push(")");
    else if (ch === "[") stack.push("]");
    else if (ch === ")" || ch === "]") {
      if (stack.pop() !== ch) return false;
    }
  }
  if (inQuote || escaped || stack.length !== 0) return false;

  const segments = splitTopLevelCombinators(trimmed);
  if (segments.length === 0) return false;
  if (isDangerousSubject(segments[segments.length - 1])) return false;

  const unescapedSegments = splitTopLevelCombinators(unescaped);
  if (unescapedSegments.length === 0) return false;
  if (isDangerousSubject(unescapedSegments[unescapedSegments.length - 1])) return false;

  return true;
}

export function sanitizeCurtainLabel(rawLabel, fallback = "Element") {
  if (typeof rawLabel !== "string") return fallback;
  if (rawLabel.length > 512) {
    rawLabel = rawLabel.slice(0, 512);
  }
  const clean = rawLabel
    .replace(/[\0\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 48);
  return clean || fallback;
}

let cachedPrefRaw = null;
let cachedParsedStore = null;

export function parseCurtainStore(raw) {
  let obj = {};
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    obj = raw;
  } else if (typeof raw === "string" && raw.trim()) {
    if (raw.length > CURTAIN_MAX_STORE_BYTES * 2) return {};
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
  const raw = prefsBranch.getStringPref("breeze.curtain.rules", "{}");
  if (typeof Services !== "undefined" && prefsBranch === Services.prefs && raw === cachedPrefRaw && cachedParsedStore) {
    return cachedParsedStore;
  }
  const parsed = parseCurtainStore(raw);
  if (typeof Services !== "undefined" && prefsBranch === Services.prefs) {
    cachedPrefRaw = raw;
    cachedParsedStore = parsed;
  }
  return parsed;
}

export function saveCurtainStore(store, prefsBranch = typeof Services !== "undefined" ? Services.prefs : null) {
  const clean = parseCurtainStore(store);
  let serialized = JSON.stringify(clean);
  if (serialized.length > CURTAIN_MAX_STORE_BYTES) {
    // Enforce serialized byte budget by evicting oldest hosts
    for (const oldHost of Object.keys(clean)) {
      if (serialized.length <= CURTAIN_MAX_STORE_BYTES) break;
      delete clean[oldHost];
      serialized = JSON.stringify(clean);
    }
  }
  if (prefsBranch) {
    prefsBranch.setStringPref("breeze.curtain.rules", serialized);
    if (typeof Services !== "undefined" && prefsBranch === Services.prefs) {
      cachedPrefRaw = serialized;
      cachedParsedStore = clean;
    }
  }
  return clean;
}

export function addVeilRule(store, rawHost, veil) {
  if (typeof veil?.selector !== "string" || veil.selector.length > CURTAIN_MAX_SELECTOR_LEN + 64) {
    return { added: false, store: parseCurtainStore(store), reason: "unsafe-selector" };
  }
  const host = normalizeCurtainHost(rawHost);
  const selector = veil.selector.trim();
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
    label: sanitizeCurtainLabel(typeof veil.label === "string" ? veil.label : "", selector.slice(0, 32)),
    note: sanitizeCurtainLabel(typeof veil.note === "string" ? veil.note : "", "").slice(0, 24),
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
  const list = store?.[host];
  if (!Array.isArray(list) || list.length === 0) return "";
  return list
    .filter((r) => isSafeCurtainSelector(r.selector))
    .map((r) => `${r.selector} { display: none !important; }`)
    .join("\n");
}

// Parent-side authorized picker sessions keyed by WindowGlobalParent (strict IPC boundary!)
const activePickerGlobals = new WeakSet();
const activePickerWinListeners = new WeakMap();

function disarmPickerWindowEscape(win) {
  const prevAc = activePickerWinListeners.get(win);
  if (prevAc) {
    prevAc.abort();
    activePickerWinListeners.delete(win);
  }
}

export function authorizePickerForWindow(win) {
  const wgp = win?.gBrowser?.selectedBrowser?.browsingContext?.currentWindowGlobal;
  if (!wgp) return null;
  activePickerGlobals.add(wgp);
  return wgp;
}

// ============================================================================
// Gecko JSWindowActorParent
// ============================================================================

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

export class BreezeCurtainParent extends ActorParentBase {
  didDestroy() {
    const manager = safeActorManager(this);
    if (manager) {
      activePickerGlobals.delete(manager);
    }
  }

  receiveMessage(message) {
    const manager = safeActorManager(this);
    const bc = safeActorBrowsingContext(this);
    const rawUrl =
      manager?.documentURI?.spec ||
      bc?.currentWindowGlobal?.documentURI?.spec ||
      bc?.currentURI?.spec ||
      "";
    const host = normalizeCurtainHost(rawUrl);

    if (message.name === "BreezeCurtain:GetCss") {
      if (!host) return { css: "" };
      const store = loadCurtainStore();
      return { css: buildCurtainCssForHost(store, host) };
    }

    if (message.name === "BreezeCurtain:PickerStopped") {
      if (manager) activePickerGlobals.delete(manager);
      const topWin = bc?.topChromeWindow;
      if (topWin) disarmPickerWindowEscape(topWin);
      return { ok: true };
    }

    if (message.name === "BreezeCurtain:Picked") {
      // Strictly reject unsolicited pick IPC if startElementPicker() was NOT invoked by user/chrome!
      if (!manager || !activePickerGlobals.has(manager)) {
        return { ok: false, reason: "picker-not-active" };
      }
      activePickerGlobals.delete(manager);
      const topWin = bc?.topChromeWindow;
      if (topWin) disarmPickerWindowEscape(topWin);

      if (!host) return { ok: false, reason: "invalid-host" };
      const data = message.data && typeof message.data === "object" ? message.data : {};
      if (
        typeof data.selector !== "string" ||
        data.selector.length > CURTAIN_MAX_SELECTOR_LEN + 64 ||
        (data.label !== undefined && typeof data.label !== "string") ||
        (data.note !== undefined && typeof data.note !== "string") ||
        (typeof data.label === "string" && data.label.length > 512) ||
        (typeof data.note === "string" && data.note.length > 256)
      ) {
        return { ok: false, reason: "invalid-payload" };
      }

      const res = addVeilRule(loadCurtainStore(), host, {
        selector: data.selector,
        label: data.label,
        note: data.note,
      });
      if (!res.added && res.reason !== "duplicate") {
        return { ok: false, reason: res.reason };
      }
      const saved = saveCurtainStore(res.store);
      broadcastCurtainCssForHost(host, saved);
      return { ok: true, host, css: buildCurtainCssForHost(saved, host) };
    }

    return null;
  }
}

// ============================================================================
// Registration & Chrome Window Helpers (Broadcast + Picker + Unveil Panel)
// ============================================================================

let curtainActorRegistered = false;
let curtainPrefObserver = null;
let curtainShutdownObserver = null;

export function broadcastCurtainCssForHost(targetHost = null, storeOverride = null) {
  if (typeof Services === "undefined" || !Services.wm?.getEnumerator) return 0;
  const store = storeOverride || loadCurtainStore();
  const normalizedTarget = targetHost ? normalizeCurtainHost(targetHost) : null;
  let pushed = 0;

  const enumWins = Services.wm.getEnumerator("navigator:browser");
  while (enumWins.hasMoreElements()) {
    const win = enumWins.getNext();
    for (const tab of win?.gBrowser?.tabs || []) {
      const browser = tab?.linkedBrowser;
      const tabHost = normalizeCurtainHost(browser?.currentURI?.spec || "");
      if (!tabHost) continue;
      if (normalizedTarget && tabHost !== normalizedTarget) continue;
      const wgp = browser?.browsingContext?.currentWindowGlobal;
      if (!wgp || typeof wgp.getActor !== "function") continue;
      try {
        const actor = wgp.getActor("BreezeCurtain");
        const css = buildCurtainCssForHost(store, tabHost);
        actor.sendAsyncMessage("BreezeCurtain:ApplyCss", { css });
        pushed++;
      } catch {
        // ignore pending/discarded browsers
      }
    }
  }
  return pushed;
}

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
          pageshow: {},
        },
      },
      matches: ["http://*/*", "https://*/*"],
      allFrames: false,
      safeForUntrustedWebProcess: true,
    });
    curtainActorRegistered = true;

    if (typeof Services !== "undefined" && !curtainPrefObserver) {
      curtainPrefObserver = {
        observe() {
          cachedPrefRaw = null;
          cachedParsedStore = null;
          broadcastCurtainCssForHost(null);
        },
      };
      Services.prefs.addObserver("breeze.curtain.rules", curtainPrefObserver);
      curtainShutdownObserver = {
        observe(_s, topic) {
          if (topic === "quit-application") {
            unregisterCurtainActor();
          }
        },
      };
      Services.obs?.addObserver(curtainShutdownObserver, "quit-application");
    }
    return true;
  } catch {
    curtainActorRegistered = true;
    return false;
  }
}

export function unregisterCurtainActor() {
  if (typeof Services !== "undefined") {
    if (curtainPrefObserver) {
      try {
        Services.prefs.removeObserver("breeze.curtain.rules", curtainPrefObserver);
      } catch {}
      curtainPrefObserver = null;
    }
    if (curtainShutdownObserver) {
      try {
        Services.obs?.removeObserver(curtainShutdownObserver, "quit-application");
      } catch {}
      curtainShutdownObserver = null;
    }
  }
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

export function pushCurtainCssToSelectedTab(win) {
  const url = win?.gBrowser?.selectedBrowser?.currentURI?.spec || "";
  const host = normalizeCurtainHost(url);
  if (!host) return false;
  const actor = getSelectedCurtainActor(win);
  if (!actor) return false;
  const css = buildCurtainCssForHost(loadCurtainStore(), host);
  try {
    actor.sendAsyncMessage("BreezeCurtain:ApplyCss", { css });
    return true;
  } catch {
    return false;
  }
}

export function hideSelectorOnCurrentSite(win, selector, label = "") {
  const url = win?.gBrowser?.selectedBrowser?.currentURI?.spec || "";
  const host = normalizeCurtainHost(url);
  if (!host) return { ok: false, reason: "invalid-host" };
  const res = addVeilRule(loadCurtainStore(), host, { selector, label });
  if (!res.added && res.reason !== "duplicate") {
    return { ok: false, reason: res.reason };
  }
  const saved = saveCurtainStore(res.store);
  pushCurtainCssToSelectedTab(win);
  broadcastCurtainCssForHost(host, saved);
  return { ok: true, host, rules: saved[host] || [] };
}

export function unhideSelectorForHost(host, selector, win = null) {
  const normalized = normalizeCurtainHost(host);
  if (!normalized) return { ok: false, reason: "invalid-host" };
  const res = removeVeilRule(loadCurtainStore(), normalized, selector);
  const saved = saveCurtainStore(res.store);
  if (win) pushCurtainCssToSelectedTab(win);
  broadcastCurtainCssForHost(normalized, saved);
  return { ok: true, host: normalized, removed: res.removed, rules: saved[normalized] || [] };
}

export function unhideSelectorOnCurrentSite(win, selector) {
  const url = win?.gBrowser?.selectedBrowser?.currentURI?.spec || "";
  return unhideSelectorForHost(url, selector, win);
}

export function clearVeilsForHost(host, win = null) {
  const normalized = normalizeCurtainHost(host);
  if (!normalized) return { ok: false, reason: "invalid-host" };
  const res = clearHostVeils(loadCurtainStore(), normalized);
  const saved = saveCurtainStore(res.store);
  if (win) pushCurtainCssToSelectedTab(win);
  broadcastCurtainCssForHost(normalized, saved);
  return { ok: true, host: normalized, cleared: res.cleared };
}

export function clearCurrentSiteVeils(win) {
  const url = win?.gBrowser?.selectedBrowser?.currentURI?.spec || "";
  return clearVeilsForHost(url, win);
}

export function startElementPicker(win) {
  const actor = getSelectedCurtainActor(win);
  if (!actor) return false;
  const wgp = authorizePickerForWindow(win);
  if (!wgp) return false;

  disarmPickerWindowEscape(win);
  const ac = new AbortController();
  win.addEventListener(
    "keydown",
    (ev) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        stopElementPicker(win);
      }
    },
    { capture: true, signal: ac.signal }
  );
  win.addEventListener("unload", () => disarmPickerWindowEscape(win), { once: true, signal: ac.signal });
  activePickerWinListeners.set(win, ac);

  try {
    win.gBrowser?.selectedBrowser?.focus?.();
    actor.sendAsyncMessage("BreezeCurtain:StartPicker", {});
    return true;
  } catch {
    activePickerGlobals.delete(wgp);
    disarmPickerWindowEscape(win);
    return false;
  }
}

export function stopElementPicker(win) {
  disarmPickerWindowEscape(win);
  const wgp = win?.gBrowser?.selectedBrowser?.browsingContext?.currentWindowGlobal;
  if (wgp) activePickerGlobals.delete(wgp);
  const actor = getSelectedCurtainActor(win);
  if (!actor) return false;
  try {
    actor.sendAsyncMessage("BreezeCurtain:StopPicker", {});
    return true;
  } catch {
    return false;
  }
}

const unveilControllers = new WeakMap();

export function closeUnveilPanel(win) {
  const ctrl = unveilControllers.get(win);
  if (ctrl) {
    if (ctrl.prefObserver && typeof Services !== "undefined") {
      try {
        Services.prefs.removeObserver("breeze.curtain.rules", ctrl.prefObserver);
      } catch {}
    }
    ctrl.renderAc?.abort();
    ctrl.ac.abort();
    unveilControllers.delete(win);
  }
  win?.document?.getElementById("breeze-unveil-panel")?.remove();
}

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

function renderUnveilPanelBody(win, panel) {
  const ctrl = unveilControllers.get(win);
  const doc = win?.document;
  if (!ctrl || !doc || !panel) return;

  ctrl.renderAc?.abort();
  const renderAc = new AbortController();
  ctrl.renderAc = renderAc;

  const { panelHost, listEl, footEl, closeBtn } = ctrl;
  const store = loadCurtainStore();
  const rules = panelHost ? store[panelHost] || [] : [];

  const activeInsideList = Boolean(
    listEl && doc.activeElement && listEl.contains?.(doc.activeElement)
  );
  const activeInsideFoot = Boolean(
    footEl && doc.activeElement && footEl.contains?.(doc.activeElement)
  );

  const rowNodes = [];
  let firstRestoreBtn = null;

  if (!panelHost || rules.length === 0) {
    const empty = createHtmlEl(doc, "div");
    empty.className = "breeze-card-empty";
    empty.textContent = panelHost
      ? formatBreezeString("breeze-unveil-empty")
      : formatBreezeString("breeze-unveil-empty-internal");
    rowNodes.push(empty);
  } else {
    for (const rule of rules) {
      const row = createHtmlEl(doc, "div");
      row.className = "breeze-card-row";

      const meta = createHtmlEl(doc, "div");
      meta.className = "breeze-card-meta";
      const lbl = createHtmlEl(doc, "div");
      lbl.className = "breeze-card-label";
      lbl.textContent = rule.label;
      const sel = createHtmlEl(doc, "div");
      sel.className = "breeze-card-sub";
      sel.textContent = rule.selector;
      meta.appendChild(lbl);
      meta.appendChild(sel);

      const restoreBtn = createHtmlEl(doc, "button");
      restoreBtn.type = "button";
      restoreBtn.className = "breeze-card-action";
      restoreBtn.textContent = formatBreezeString("breeze-unveil-restore");
      restoreBtn.addEventListener(
        "click",
        () => {
          ctrl.selfMutating = true;
          try {
            unhideSelectorForHost(panelHost, rule.selector, win);
          } finally {
            ctrl.selfMutating = false;
          }
          renderUnveilPanelBody(win, panel);
        },
        { signal: renderAc.signal }
      );
      if (!firstRestoreBtn) firstRestoreBtn = restoreBtn;

      row.appendChild(meta);
      row.appendChild(restoreBtn);
      rowNodes.push(row);
    }
  }
  replaceChildrenSafe(listEl, ...rowNodes);

  if (panelHost && rules.length > 0) {
    const clearBtn = createHtmlEl(doc, "button");
    clearBtn.type = "button";
    clearBtn.className = "breeze-card-danger";
    clearBtn.textContent = formatBreezeString("breeze-unveil-clear-all");
    clearBtn.addEventListener(
      "click",
      () => {
        ctrl.selfMutating = true;
        try {
          clearVeilsForHost(panelHost, win);
        } finally {
          ctrl.selfMutating = false;
        }
        closeUnveilPanel(win);
      },
      { signal: renderAc.signal }
    );
    replaceChildrenSafe(footEl, clearBtn);
    if (!footEl.parentNode) {
      panel.appendChild(footEl);
    }
  } else {
    replaceChildrenSafe(footEl);
    footEl.remove?.();
  }

  if (activeInsideList || activeInsideFoot) {
    try {
      (firstRestoreBtn || closeBtn)?.focus?.();
    } catch {
      // ignore
    }
  }
}

/**
 * Opens/toggles a sleek, solid-surface floating Unveil card (`Ctrl+Shift+U`)
 * capturing the explicit `panelHost` so Restore / Restore All can never affect another tab.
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
  const panelHost = normalizeCurtainHost(url);

  const ac = new AbortController();
  const panel = createHtmlEl(doc, "div");
  panel.id = "breeze-unveil-panel";
  panel.className = "breeze-floating-card";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-modal", "true");
  panel.setAttribute("aria-label", formatBreezeString("breeze-unveil-title"));

  const header = createHtmlEl(doc, "div");
  header.className = "breeze-card-head";
  const title = createHtmlEl(doc, "span");
  title.className = "breeze-card-title";
  title.textContent = panelHost
    ? formatBreezeString("breeze-unveil-title-host", { host: panelHost })
    : formatBreezeString("breeze-unveil-title");
  const closeBtn = createHtmlEl(doc, "button");
  closeBtn.type = "button";
  closeBtn.className = "breeze-card-close";
  closeBtn.textContent = "×";
  closeBtn.setAttribute("aria-label", formatBreezeString("breeze-unveil-close"));
  closeBtn.addEventListener("click", () => closeUnveilPanel(win), { signal: ac.signal });
  header.appendChild(title);
  header.appendChild(closeBtn);
  panel.appendChild(header);

  const listEl = createHtmlEl(doc, "div");
  listEl.className = "breeze-card-list";
  panel.appendChild(listEl);

  const footEl = createHtmlEl(doc, "div");
  footEl.className = "breeze-card-foot";

  const prefObserver = {
    observe() {
      const ctrl = unveilControllers.get(win);
      if (!ctrl || ctrl.selfMutating) return;
      // Re-render rows in-place so dialog & focus trap stay intact
      renderUnveilPanelBody(win, panel);
    },
  };

  unveilControllers.set(win, {
    ac,
    renderAc: null,
    prefObserver,
    panelHost,
    listEl,
    footEl,
    closeBtn,
    selfMutating: false,
  });

  renderUnveilPanelBody(win, panel);
  doc.documentElement.appendChild(panel);

  attachFocusTrap(panel, { win, signal: ac.signal, initialFocus: closeBtn });

  // Close cleanly on Escape, outside click, tab switch, or window unload
  win.addEventListener(
    "keydown",
    (ev) => {
      if (ev.key === "Escape") {
        if (ev.isComposing) return;
        ev.preventDefault();
        ev.stopPropagation();
        closeUnveilPanel(win);
      }
    },
    { capture: true, signal: ac.signal }
  );
  win.addEventListener(
    "mousedown",
    (ev) => {
      if (!panel.contains(ev.target)) {
        closeUnveilPanel(win);
      }
    },
    { capture: true, signal: ac.signal }
  );
  win.gBrowser?.tabContainer?.addEventListener("TabSelect", () => closeUnveilPanel(win), {
    signal: ac.signal,
  });

  if (typeof Services !== "undefined") {
    Services.prefs.addObserver("breeze.curtain.rules", prefObserver);
  }

  win.addEventListener("unload", () => closeUnveilPanel(win), { once: true, signal: ac.signal });
  return true;
}
