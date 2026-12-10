/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BreezeShortcuts — Declarative Linux keyboard shortcut registry & window handler.
 * Ported from Breeze's canonical src/shared/shortcuts.ts definitions.
 *
 * Anti-Zen Guarantees:
 *  - Single AbortController-scoped keydown listener per ChromeWindow (zero leaks).
 *  - Zero polling; reacts only to actual user modifier keypresses.
 */

export const BREEZE_SHORTCUTS = Object.freeze([
  // Phase 1: View, Layout & Core Tab ergonomics
  { id: "view.fold", title: "Toggle Sidebar / Tab Bar", defaultCombo: "Ctrl+B" },
  { id: "view.sidebar", title: "Switch Sidebar / Top Tab Strip", defaultCombo: "Ctrl+Alt+S" },
  { id: "view.floatingSidebar", title: "Toggle Floating Auto-Hide Sidebar", defaultCombo: "Ctrl+Shift+E" },
  { id: "tabs.split", title: "Split Current Page", defaultCombo: "Ctrl+Alt+N" },
  { id: "tabs.separateSplit", title: "Separate Split Tabs", defaultCombo: null },
  { id: "view.reader", title: "Reading Mode", defaultCombo: "Alt+R" },
  { id: "tabs.copyAddress", title: "Copy Current Tab Link", defaultCombo: "Ctrl+Shift+C" },
  { id: "edit.copyCleanLink", title: "Copy Clean Link (No Trackers)", defaultCombo: "Ctrl+Alt+C" },
  { id: "tabs.duplicate", title: "Duplicate Tab", defaultCombo: "Ctrl+Alt+D" },
  { id: "tabs.pin", title: "Pin / Unpin Tab", defaultCombo: "Ctrl+Alt+P" },
  { id: "tabs.mute", title: "Mute / Unmute Tab", defaultCombo: "Ctrl+M" },
  // Phase 2: Spaces & Tab Sleep ergonomics
  { id: "tabs.keepAwake", title: "Keep Site Awake (Exempt from Tab Sleep)", defaultCombo: "Alt+K" },
  { id: "spaces.next", title: "Next Space", defaultCombo: "Ctrl+Alt+Right" },
  { id: "spaces.previous", title: "Previous Space", defaultCombo: "Ctrl+Alt+Left" },
  { id: "spaces.nextAlt", title: "Next Space (Alt+S)", defaultCombo: "Alt+S" },
  { id: "spaces.previousAlt", title: "Previous Space (Alt+A)", defaultCombo: "Alt+A" },
  // Phase 3: Privacy Shield, Dusk, Element Curtain & Native Settings
  { id: "view.dusk", title: "Toggle Dusk Darkening on Current Site", defaultCombo: "Ctrl+Shift+D" },
  { id: "view.hide", title: "Hide an Element on Page (Curtain)", defaultCombo: "Ctrl+Shift+H" },
  { id: "view.unveil", title: "Manage Hidden Elements (Unveil)", defaultCombo: "Ctrl+Shift+U" },
  { id: "privacy.toggleShield", title: "Pause / Resume Breeze Shield on Site", defaultCombo: "Alt+Shift+S" },
  { id: "app.settings", title: "Open Breeze Settings", defaultCombo: "Ctrl+," },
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
});

function normalizeKeyToken(rawKey) {
  const low = String(rawKey || "").trim().toLowerCase();
  return KEY_ALIASES[low] || low;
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
 * Parses a human combo like "Ctrl+Alt+Right" into a canonical descriptor.
 */
export function parseShortcutCombo(combo) {
  if (!combo || typeof combo !== "string") return null;
  const parts = combo
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;

  let ctrl = false;
  let alt = false;
  let shift = false;
  let meta = false;
  let key = "";

  for (const part of parts) {
    const low = part.toLowerCase();
    if (low === "ctrl" || low === "control") ctrl = true;
    else if (low === "alt" || low === "option") alt = true;
    else if (low === "shift") shift = true;
    else if (low === "meta" || low === "super" || low === "cmd") meta = true;
    else key = normalizeKeyToken(low);
  }

  if (!key) return null;
  return { ctrl, alt, shift, meta, key };
}

export function formatShortcutCombo(parsed) {
  if (!parsed || !parsed.key) return null;
  const parts = [];
  if (parsed.ctrl) parts.push("Ctrl");
  if (parsed.alt) parts.push("Alt");
  if (parsed.shift) parts.push("Shift");
  if (parsed.meta) parts.push("Meta");
  const k = parsed.key;
  parts.push(k.length === 1 ? k.toUpperCase() : k.charAt(0).toUpperCase() + k.slice(1));
  return parts.join("+");
}

export function resolveEffectiveShortcuts(overrides = {}) {
  const map = new Map();
  for (const cmd of BREEZE_SHORTCUTS) {
    const raw = Object.prototype.hasOwnProperty.call(overrides, cmd.id)
      ? overrides[cmd.id]
      : cmd.defaultCombo;
    const parsed = parseShortcutCombo(raw);
    if (parsed) {
      map.set(cmd.id, parsed);
    }
  }
  return map;
}

export function detectShortcutConflicts(overrides = {}) {
  const effective = resolveEffectiveShortcuts(overrides);
  const bySignature = new Map();
  const conflicts = [];

  for (const [id, parsed] of effective.entries()) {
    const sig = formatShortcutCombo(parsed);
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
  return (
    Boolean(event.ctrlKey) === parsed.ctrl &&
    Boolean(event.altKey) === parsed.alt &&
    Boolean(event.shiftKey) === parsed.shift &&
    Boolean(event.metaKey) === parsed.meta &&
    evKey === parsed.key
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

export function attachShortcutsController(win, handlers) {
  if (!win || shortcutControllers.has(win)) return;

  const ac = new AbortController();
  let activeMap = resolveEffectiveShortcuts(
    typeof Services !== "undefined" ? loadShortcutOverrides(Services.prefs) : {}
  );

  const prefObserver = {
    observe() {
      if (typeof Services !== "undefined") {
        activeMap = resolveEffectiveShortcuts(loadShortcutOverrides(Services.prefs));
      }
    },
  };

  if (typeof Services !== "undefined") {
    Services.prefs.addObserver("breeze.shortcuts.overrides", prefObserver);
  }

  const onKeyDown = (event) => {
    // Fast-path skip: ignore unmodified typing completely
    if (!event.ctrlKey && !event.altKey && !event.metaKey) return;
    if (event.repeat) return;

    for (const [id, parsed] of activeMap.entries()) {
      if (!matchesKeyEvent(event, parsed)) continue;
      const fn = handlers[id];
      if (typeof fn === "function") {
        event.preventDefault();
        event.stopPropagation();
        fn(win);
        return;
      }
    }
  };

  win.addEventListener("keydown", onKeyDown, { capture: true, signal: ac.signal });

  const cleanup = () => {
    ac.abort();
    if (typeof Services !== "undefined") {
      try {
        Services.prefs.removeObserver("breeze.shortcuts.overrides", prefObserver);
      } catch {
        // ignore
      }
    }
    shortcutControllers.delete(win);
  };

  win.addEventListener("unload", cleanup, { once: true, signal: ac.signal });
  shortcutControllers.set(win, { ac, cleanup });
}

export function detachShortcutsController(win) {
  shortcutControllers.get(win)?.cleanup();
}
