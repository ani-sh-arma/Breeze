/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BreezeShortcuts — Declarative Linux keyboard shortcut registry, `<keyset id="breeze-keyset">`
 * builder & AbortController-scoped window handler.
 * Ported from Breeze's canonical src/shared/shortcuts.ts definitions.
 *
 * Anti-Zen Guarantees:
 *  - Single AbortController-scoped keydown listener per ChromeWindow (zero leaks).
 *  - Skips IME composition, AltGr, already-handled events, and text editors where appropriate.
 */

export const BREEZE_SHORTCUTS = Object.freeze([
  // Phase 1: View, Layout & Core Tab ergonomics
  { id: "view.fold", section: "View", title: "Toggle Sidebar / Tab Bar", defaultCombo: "Accel+B" },
  { id: "view.sidebar", section: "View", title: "Switch Sidebar / Top Tab Strip", defaultCombo: "Accel+Alt+S" },
  { id: "view.floatingSidebar", section: "View", title: "Toggle Floating Auto-Hide Sidebar", defaultCombo: "Accel+Shift+E" },
  { id: "view.sidebarSide", section: "View", title: "Switch Sidebar Left / Right", defaultCombo: "Alt+Shift+B" },
  { id: "tabs.split", section: "Tabs", title: "Split Current Page", defaultCombo: "Accel+Alt+N" },
  { id: "tabs.separateSplit", section: "Tabs", title: "Separate Split Tabs", defaultCombo: null },
  { id: "view.reader", section: "View", title: "Reading Mode", defaultCombo: "Alt+R" },
  { id: "tabs.copyAddress", section: "Tabs", title: "Copy Current Tab Link", defaultCombo: "Alt+Shift+C" },
  { id: "edit.copyCleanLink", section: "Tabs", title: "Copy Clean Link (No Trackers)", defaultCombo: "Accel+Alt+C" },
  { id: "tabs.duplicate", section: "Tabs", title: "Duplicate Tab", defaultCombo: "Accel+Alt+D" },
  { id: "tabs.pin", section: "Tabs", title: "Pin / Unpin Tab", defaultCombo: "Accel+Alt+P" },
  { id: "tabs.mute", section: "Tabs", title: "Mute / Unmute Tab", defaultCombo: "Alt+Shift+M" },
  // Phase 2: Spaces & Tab Sleep ergonomics
  { id: "tabs.keepAwake", section: "Tabs", title: "Keep Site Awake (Exempt from Tab Sleep)", defaultCombo: "Alt+K" },
  { id: "spaces.next", section: "Spaces", title: "Next Space", defaultCombo: "Accel+Alt+Right" },
  { id: "spaces.previous", section: "Spaces", title: "Previous Space", defaultCombo: "Accel+Alt+Left" },
  { id: "spaces.nextAlt", section: "Spaces", title: "Next Space (Alt+S)", defaultCombo: "Alt+S" },
  { id: "spaces.previousAlt", section: "Spaces", title: "Previous Space (Alt+A)", defaultCombo: "Alt+A" },
  // Phase 3: Privacy Shield, Dusk, Element Curtain & Native Settings
  { id: "view.dusk", section: "Tools", title: "Toggle Dusk Darkening on Current Site", defaultCombo: "Alt+Shift+D" },
  { id: "view.hide", section: "Tools", title: "Hide an Element on Page (Curtain)", defaultCombo: "Alt+Shift+H" },
  { id: "view.unveil", section: "Tools", title: "Manage Hidden Elements (Unveil)", defaultCombo: "Alt+Shift+U" },
  { id: "privacy.toggleShield", section: "Tools", title: "Pause / Resume Breeze Shield on Site", defaultCombo: "Alt+Shift+S" },
  { id: "app.passwords", section: "General", title: "Open Passwords Manager", defaultCombo: "Accel+Alt+L" },
  { id: "tabs.search", section: "General", title: "Unified Command & Tab Search", defaultCombo: "Accel+K" },
  { id: "app.settings", section: "General", title: "Open Breeze Settings", defaultCombo: "Accel+," },
  // Phase 7: Floating URL Bar, Compact Toolbar, Sidebar Width & Direct Space Jumps
  { id: "view.floatingUrlBar", section: "View", title: "Toggle Floating Address Bar", defaultCombo: "Alt+E" },
  { id: "view.compactToolbar", section: "View", title: "Toggle Compact Auto-Hide Toolbar", defaultCombo: "Accel+Alt+T" },
  { id: "view.sidebarWidth", section: "View", title: "Cycle Sidebar Width (S / M / L)", defaultCombo: null },
  { id: "spaces.jump1", section: "Spaces", title: "Switch to Space 1", defaultCombo: "Accel+Alt+1" },
  { id: "spaces.jump2", section: "Spaces", title: "Switch to Space 2", defaultCombo: "Accel+Alt+2" },
  { id: "spaces.jump3", section: "Spaces", title: "Switch to Space 3", defaultCombo: "Accel+Alt+3" },
  { id: "spaces.jump4", section: "Spaces", title: "Switch to Space 4", defaultCombo: "Accel+Alt+4" },
  { id: "spaces.jump5", section: "Spaces", title: "Switch to Space 5", defaultCombo: "Accel+Alt+5" },
  { id: "spaces.jump6", section: "Spaces", title: "Switch to Space 6", defaultCombo: "Accel+Alt+6" },
  { id: "spaces.jump7", section: "Spaces", title: "Switch to Space 7", defaultCombo: "Accel+Alt+7" },
  { id: "spaces.jump8", section: "Spaces", title: "Switch to Space 8", defaultCombo: "Accel+Alt+8" },
  { id: "spaces.jump9", section: "Spaces", title: "Switch to Space 9", defaultCombo: "Accel+Alt+9" },
]);

// Backwards-compatible alias for Phase 1 tests
export const BREEZE_PHASE1_SHORTCUTS = BREEZE_SHORTCUTS;

const KEY_ALIASES = Object.freeze({
  arrowleft: "left",
  arrowright: "right",
  arrowup: "up",
  arrowdown: "down",
  " ": "space",
  esc: "escape",
  return: "enter",
  "+": "=",
  plus: "=",
  minus: "-",
  _: "-",
});

const FUNCTION_KEY_RE = /^f([1-9]|1[0-9]|2[0-4])$/i;
const VALID_MODIFIER_TOKENS = new Set([
  "ctrl",
  "control",
  "alt",
  "option",
  "shift",
  "meta",
  "super",
  "cmd",
  "accel",
  "cmdorctrl",
]);

export function isMacPlatform(osOverride = null) {
  const os = osOverride ?? (typeof Services !== "undefined" ? Services.appinfo?.OS : "");
  return os === "Darwin";
}

function normalizeKeyToken(rawKey) {
  const low = String(rawKey || "").trim().toLowerCase();
  return KEY_ALIASES[low] || low;
}

function normalizeCodeToken(rawCode) {
  if (!rawCode || typeof rawCode !== "string") return "";
  if (rawCode.startsWith("Key") && rawCode.length === 4) {
    return rawCode.slice(3).toLowerCase();
  }
  if (rawCode.startsWith("Digit") && rawCode.length === 6) {
    return rawCode.slice(5);
  }
  switch (rawCode) {
    case "Comma":
      return ",";
    case "Period":
      return ".";
    case "Slash":
      return "/";
    case "Minus":
      return "-";
    case "Equal":
      return "=";
    case "BracketLeft":
      return "[";
    case "BracketRight":
      return "]";
    case "Backquote":
      return "`";
    case "ArrowLeft":
      return "left";
    case "ArrowRight":
      return "right";
    case "ArrowUp":
      return "up";
    case "ArrowDown":
      return "down";
    case "PageUp":
      return "pageup";
    case "PageDown":
      return "pagedown";
    default:
      return "";
  }
}

const TRACKING_QUERY_PARAMS = new Set([
  "fbclid",
  "gclid",
  "gbraid",
  "wbraid",
  "dclid",
  "msclkid",
  "yclid",
  "mc_cid",
  "mc_eid",
  "igshid",
  "si",
  "ref_src",
  "ref_url",
  "spm",
  "_hsenc",
  "_hsmi",
  "vero_id",
  "oly_enc_id",
  "oly_anon_id",
]);

/**
 * Strips known click-tracking query parameters while preserving functional URL parameters.
 * Ports Breeze's `edit.copyCleanLink` (`Ctrl+Alt+C`).
 */
export function stripTrackingParams(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return "";
  try {
    const parsed = new URL(rawUrl);
    for (const key of Array.from(parsed.searchParams.keys())) {
      const low = key.toLowerCase();
      if (low.startsWith("utm_") || TRACKING_QUERY_PARAMS.has(low)) {
        parsed.searchParams.delete(key);
      }
    }
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

/**
 * Parses a human combo like "Ctrl+Alt+Right" or "Ctrl++" into a canonical descriptor.
 * Rejects unrecognized modifier tokens (e.g. "Foo+Bar" -> null).
 */
export function parseShortcutCombo(combo, { isMac = isMacPlatform() } = {}) {
  if (!combo || typeof combo !== "string") return null;
  const normalized = combo.trim().replace(/\+\s*\+$/, "+plus");
  const parts = normalized
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;

  let ctrl = false;
  let alt = false;
  let shift = false;
  let meta = false;

  for (let i = 0; i < parts.length - 1; i++) {
    const low = parts[i].toLowerCase();
    if (!VALID_MODIFIER_TOKENS.has(low)) {
      return null;
    }
    if (low === "ctrl" || low === "control") ctrl = true;
    else if (low === "alt" || low === "option") alt = true;
    else if (low === "shift") shift = true;
    else if (low === "meta" || low === "super" || low === "cmd") meta = true;
    else if (low === "accel" || low === "cmdorctrl") {
      if (isMac) meta = true;
      else ctrl = true;
    }
  }

  const lastLow = parts[parts.length - 1].toLowerCase();
  if (VALID_MODIFIER_TOKENS.has(lastLow)) {
    return null;
  }
  const key = normalizeKeyToken(lastLow);
  if (!key) return null;
  return { ctrl, alt, shift, meta, key };
}

export function formatShortcutCombo(parsed, { isMac = isMacPlatform() } = {}) {
  if (!parsed || !parsed.key) return null;
  const parts = [];
  if (parsed.ctrl) parts.push("Ctrl");
  if (parsed.alt) parts.push("Alt");
  if (parsed.shift) parts.push("Shift");
  if (parsed.meta) parts.push(isMac ? "Cmd" : "Super");
  const k = parsed.key;
  let displayKey;
  if (k.length === 1) {
    displayKey = k.toUpperCase();
  } else if (k === "pagedown") {
    displayKey = "PageDown";
  } else if (k === "pageup") {
    displayKey = "PageUp";
  } else if (FUNCTION_KEY_RE.test(k)) {
    displayKey = k.toUpperCase();
  } else {
    displayKey = k.charAt(0).toUpperCase() + k.slice(1);
  }
  parts.push(displayKey);
  return parts.join("+");
}

export function resolveEffectiveShortcuts(overrides = {}, opts = {}) {
  const map = new Map();
  for (const cmd of BREEZE_SHORTCUTS) {
    const raw = Object.prototype.hasOwnProperty.call(overrides, cmd.id)
      ? overrides[cmd.id]
      : cmd.defaultCombo;
    const parsed = parseShortcutCombo(raw, opts);
    if (parsed) {
      map.set(cmd.id, parsed);
    }
  }
  return map;
}

export function detectShortcutConflicts(overrides = {}, opts = {}) {
  const effective = resolveEffectiveShortcuts(overrides, opts);
  const bySignature = new Map();
  const conflicts = [];

  for (const [id, parsed] of effective.entries()) {
    const sig = formatShortcutCombo(parsed, opts);
    if (bySignature.has(sig)) {
      conflicts.push({ combo: sig, commands: [bySignature.get(sig), id] });
    } else {
      bySignature.set(sig, id);
    }
  }
  return conflicts;
}

export function matchesKeyEvent(event, parsed) {
  if (!event || !parsed) return false;
  const evKey = normalizeKeyToken(event.key);
  const isPrintableLetter = typeof event.key === "string" && event.key.length === 1 && /[a-z]/i.test(event.key);
  const evCode = isPrintableLetter ? "" : normalizeCodeToken(event.code);
  const keyMatched = evKey === parsed.key || (evCode && evCode === parsed.key);
  if (!keyMatched) return false;

  const implicitPlusShift =
    !parsed.shift && parsed.key === "=" && Boolean(event.shiftKey) && String(event.key) === "+";

  return (
    Boolean(event.ctrlKey) === parsed.ctrl &&
    Boolean(event.altKey) === parsed.alt &&
    (Boolean(event.shiftKey) === parsed.shift || implicitPlusShift) &&
    Boolean(event.metaKey) === parsed.meta
  );
}

const shortcutControllers = new WeakMap();

export function loadShortcutOverrides(prefsBranch = Services.prefs) {
  try {
    const raw = prefsBranch.getStringPref("breeze.shortcuts.overrides", "{}");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function isEditableEventTarget(event) {
  const target = event?.composedPath?.()[0] ?? event?.target;
  if (!target || typeof target !== "object") return false;
  const tag = String(target.tagName || target.localName || "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  if (target.id === "urlbar-input") return true;
  return Boolean(target.isContentEditable);
}

function isRemoteContentBrowserTarget(event) {
  const target = event?.composedPath?.()[0] ?? event?.target;
  if (!target || typeof target !== "object") return false;
  const tag = String(target.tagName || target.localName || "").toUpperCase();
  return tag === "BROWSER";
}

function shouldSkipEditableCombo(parsed) {
  // Inside text inputs/editors, never hijack single-modifier Ctrl+<key> (like Ctrl+B bold)
  // or Alt+<key> (accesskey/diacritic) or unmodified function keys without Ctrl+Alt/Ctrl+Shift.
  const modifierCount =
    (parsed.ctrl ? 1 : 0) + (parsed.alt ? 1 : 0) + (parsed.meta ? 1 : 0);
  if (modifierCount === 0) return true;
  if (modifierCount === 1 && !parsed.shift && parsed.key !== ",") {
    return true;
  }
  return false;
}

function toXulModifiers(parsed) {
  const mods = [];
  if (parsed.ctrl) mods.push("control");
  if (parsed.alt) mods.push("alt");
  if (parsed.shift) mods.push("shift");
  if (parsed.meta) mods.push("meta");
  return mods.join(",");
}

function syncDeclarativeKeyset(win, activeMap) {
  const doc = win?.document;
  if (!doc?.documentElement || typeof doc.createElement !== "function") return;
  try {
    let keyset = doc.getElementById("breeze-keyset");
    if (!keyset) {
      keyset =
        typeof doc.createXULElement === "function"
          ? doc.createXULElement("keyset")
          : doc.createElement("keyset");
      keyset.id = "breeze-keyset";
      doc.documentElement.appendChild(keyset);
    }
    const keys = [];
    for (const [id, parsed] of activeMap.entries()) {
      const keyEl =
        typeof doc.createXULElement === "function"
          ? doc.createXULElement("key")
          : doc.createElement("key");
      keyEl.id = `breeze-key-${id.replace(/\./g, "-")}`;
      keyEl.setAttribute("modifiers", toXulModifiers(parsed));
      keyEl.setAttribute("data-breeze-command", id);
      if (parsed.key.length === 1) {
        keyEl.setAttribute("key", parsed.key.toUpperCase());
      } else {
        keyEl.setAttribute("keycode", `VK_${parsed.key.toUpperCase()}`);
      }
      keys.push(keyEl);
    }
    keyset.replaceChildren(...keys);
  } catch {
    // Non-XUL mock windows in unit tests don't require DOM keyset
  }
}

export function attachShortcutsController(win, handlers) {
  if (!win || shortcutControllers.has(win)) return;

  const ac = new AbortController();
  let activeMap = resolveEffectiveShortcuts(
    typeof Services !== "undefined" ? loadShortcutOverrides(Services.prefs) : {}
  );
  syncDeclarativeKeyset(win, activeMap);

  const prefObserver = {
    observe() {
      if (typeof Services !== "undefined") {
        activeMap = resolveEffectiveShortcuts(loadShortcutOverrides(Services.prefs));
        syncDeclarativeKeyset(win, activeMap);
      }
    },
  };

  if (typeof Services !== "undefined") {
    Services.prefs.addObserver("breeze.shortcuts.overrides", prefObserver);
  }

  const onKeyDown = (event) => {
    if (event.defaultPrevented || event.repeat || event.isComposing) return;
    if (typeof event.getModifierState === "function" && event.getModifierState("AltGraph")) {
      return;
    }
    const hasPrimaryMod = event.ctrlKey || event.altKey || event.metaKey;
    if (!hasPrimaryMod && !FUNCTION_KEY_RE.test(String(event.key || ""))) {
      return;
    }

    const editable = isEditableEventTarget(event);
    const inWebContent = isRemoteContentBrowserTarget(event);
    const spacesEnabled =
      typeof Services !== "undefined"
        ? Services.prefs.getBoolPref("breeze.spaces.enabled", true)
        : true;

    for (const [id, parsed] of activeMap.entries()) {
      if (!matchesKeyEvent(event, parsed)) continue;
      if (editable && shouldSkipEditableCombo(parsed)) continue;
      // Don't hijack single-modifier Alt+<letter> (e.g. Alt+A/S/E/R/K) when focused in web page content
      if (inWebContent && parsed.alt && !parsed.ctrl && !parsed.shift && !parsed.meta) {
        continue;
      }
      if (!spacesEnabled && id.startsWith("spaces.")) continue;

      const fn = handlers[id];
      if (typeof fn === "function") {
        const result = fn(win);
        if (result !== false && result !== null) {
          event.preventDefault();
          event.stopPropagation();
        }
        return;
      }
    }
  };

  win.addEventListener("keydown", onKeyDown, { capture: true, signal: ac.signal });

  const cleanup = () => {
    if (!shortcutControllers.has(win)) return;
    ac.abort();
    if (typeof Services !== "undefined") {
      try {
        Services.prefs.removeObserver("breeze.shortcuts.overrides", prefObserver);
      } catch {
        // ignore
      }
    }
    try {
      win.document?.getElementById("breeze-keyset")?.remove();
    } catch {
      // ignore
    }
    shortcutControllers.delete(win);
  };

  win.addEventListener("unload", cleanup, { once: true, signal: ac.signal });
  shortcutControllers.set(win, { ac, cleanup });
}

export function detachShortcutsController(win) {
  shortcutControllers.get(win)?.cleanup();
}
