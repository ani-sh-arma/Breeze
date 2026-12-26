/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BreezeSpaces — Container-Backed Workspaces Engine & Zen-Style Sidebar Space Dock.
 *
 * Ports Breeze's legacy Spaces feature (src/main/spaces.ts) directly onto native
 * Firefox primitives:
 *  - ContextualIdentityService (Firefox Containers) for true C++ OriginAttributes
 *    cookie/localStorage/IndexedDB isolation per Space (with `sharesSignIns` option).
 *  - Native `gBrowser.hideTab()` / `gBrowser.showTab()` + `addTab` container inheritance.
 *  - Native `SessionStore` tab/window values with restart-safe restoration & partitioning.
 *
 * Anti-Zen & Security Guarantees:
 *  - ZERO `innerHTML` / `outerHTML` — all DOM & SVG icons built via safe DOM APIs.
 *  - WeakMap window registry + WeakRef tab bookmarks + AbortController teardown
 *    (strictly 0 ghost windows across unlimited space switches & window lifecycles).
 */

import { attachFocusTrap } from "./BreezeFocusTrap.sys.mjs";

export const DEFAULT_SPACE_ID = "00000000-0000-0000-0000-000000000001";

export const SPACE_COLORS = Object.freeze([
  "#737885", // 0: neutral slate
  "#4285f5", // 1: ocean blue
  "#33a873", // 2: emerald green
  "#f59e33", // 3: amber orange
  "#e65466", // 4: coral red
  "#9e66e6", // 5: iris violet
]);

const CONTAINER_COLOR_MAP = Object.freeze([
  "toolbar",
  "blue",
  "green",
  "orange",
  "red",
  "purple",
]);

export const SPACE_ICONS = Object.freeze([
  "home",
  "briefcase",
  "terminal",
  "code",
  "sparkles",
  "book",
  "music",
  "globe",
  "folder",
  "heart",
]);

const CONTAINER_ICON_MAP = Object.freeze({
  home: "fingerprint",
  briefcase: "briefcase",
  terminal: "chill",
  code: "circle",
  sparkles: "fruit",
  book: "vacation",
  music: "chill",
  globe: "circle",
  folder: "briefcase",
  heart: "pet",
});

// Minimalist Lucide-inspired 16x16 SVG strokes (rendered via safe createElementNS)
const SPACE_ICON_PATHS = Object.freeze({
  home: ["M2.5 7.5L8 3l5.5 4.5", "M4 6.5v6.5h8V6.5"],
  briefcase: ["M2.5 5.5h11v7.5h-11z", "M5.5 5.5V4a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v1.5"],
  terminal: ["M3 5l3.5 3L3 11", "M8 11h5"],
  code: ["M5.5 4.5L2.5 8l3 3.5", "M10.5 4.5L13.5 8l-3 3.5"],
  sparkles: ["M8 2.5l1.3 3.7L13 7.5l-3.7 1.3L8 12.5l-1.3-3.7L3 7.5l3.7-1.3z"],
  book: ["M3 3.5h4a1.5 1.5 0 0 1 1 1.5v8.5H3z", "M13 3.5H9a1.5 1.5 0 0 0-1 1.5v8.5h5z"],
  music: ["M6 12V4.5l7-1.5v7.5", "M4.5 12a1.5 1.5 0 1 0 1.5 0", "M11.5 10.5a1.5 1.5 0 1 0 1.5 0"],
  globe: ["M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11z", "M2.5 8h11", "M8 2.5a8.5 8.5 0 0 1 0 11", "M8 2.5a8.5 8.5 0 0 0 0 11"],
  folder: ["M2.5 4.5h4l1.5 1.5h5.5v6.5h-11z"],
  heart: ["M8 13s-5-3.2-5-6.5A2.7 2.7 0 0 1 8 4.8a2.7 2.7 0 0 1 5 1.7C13 9.8 8 13 8 13z"],
  plus: ["M8 3.5v9", "M3.5 8h9"],
  settings: [
    "M8 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4z",
    "M13.5 8a5.5 5.5 0 0 0-.1-1l1.2-.9-1.1-1.9-1.4.4a5.4 5.4 0 0 0-1.7-1L10.1 2H7.9l-.3 1.6a5.4 5.4 0 0 0-1.7 1l-1.4-.4-1.1 1.9 1.2.9a5.5 5.5 0 0 0 0 2l-1.2.9 1.1 1.9 1.4-.4a5.4 5.4 0 0 0 1.7 1l.3 1.6h2.2l.3-1.6a5.4 5.4 0 0 0 1.7-1l1.4.4 1.1-1.9-1.2-.9c.1-.3.1-.7.1-1z",
  ],
});

const SVG_NS = "http://www.w3.org/2000/svg";
const TAB_SPACE_VALUE_KEY = "breeze-space-id";
const WIN_SPACE_VALUE_KEY = "breeze-active-space";
const PIN_HOME_URL_KEY = "breeze-pin-home-url";

export const TAB_DROP_TYPE = "application/x-moz-tabbrowser-tab";

function isHttpOrHttpsUrl(raw) {
  if (typeof raw !== "string" || !raw.trim()) return false;
  try {
    const u = new URL(raw);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

const MODULE_BASE = new URL("./", import.meta.url).href;
const lazy = {};
if (typeof ChromeUtils !== "undefined" && typeof ChromeUtils.defineESModuleGetters === "function") {
  ChromeUtils.defineESModuleGetters(lazy, {
    ContextualIdentityService: "moz-src:///toolkit/components/contextualidentity/ContextualIdentityService.sys.mjs",
    PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
    openBreezePreferences: `${MODULE_BASE}BreezeInit.sys.mjs`,
  });
}

export function createDefaultSpace() {
  return {
    id: DEFAULT_SPACE_ID,
    name: "Personal",
    colour: 0,
    icon: "home",
    sharesSignIns: false,
    userContextId: 0,
  };
}

export function getSpaceAccentHex(space) {
  const idx = Number.isInteger(space?.colour)
    ? Math.max(0, Math.min(SPACE_COLORS.length - 1, space.colour))
    : 0;
  return SPACE_COLORS[idx];
}

export function normalizeSpacesList(raw) {
  let arr = [];
  if (Array.isArray(raw)) {
    arr = raw;
  } else if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) arr = parsed;
    } catch {
      arr = [];
    }
  }

  const seen = new Set();
  const clean = [];
  for (const item of arr) {
    if (!item || typeof item !== "object") continue;
    const id = String(item.id || "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const colour = Number.isInteger(item.colour)
      ? Math.max(0, Math.min(SPACE_COLORS.length - 1, item.colour))
      : 0;
    const icon = SPACE_ICONS.includes(item.icon) ? item.icon : "home";
    const sharesSignIns = Boolean(item.sharesSignIns);
    const userContextId =
      Number.isInteger(item.userContextId) && item.userContextId >= 0
        ? item.userContextId
        : 0;
    clean.push({
      id,
      name: String(item.name || "Space").trim().slice(0, 40) || "Space",
      colour,
      icon,
      sharesSignIns,
      userContextId: id === DEFAULT_SPACE_ID || sharesSignIns ? 0 : userContextId,
    });
  }

  if (clean.length === 0) {
    clean.push(createDefaultSpace());
  }
  return clean;
}

function generateSpaceId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `space-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function createSpaceRecord(list, opts = {}) {
  const normalized = normalizeSpacesList(list);
  const nextColour =
    Number.isInteger(opts.colour)
      ? Math.max(0, Math.min(SPACE_COLORS.length - 1, opts.colour))
      : (normalized.length % (SPACE_COLORS.length - 1)) + 1;
  const icon = SPACE_ICONS.includes(opts.icon) ? opts.icon : "briefcase";
  const sharesSignIns = Boolean(opts.sharesSignIns);
  const rawCid = Number.isInteger(opts.userContextId) && opts.userContextId >= 0 ? opts.userContextId : 0;
  const id = opts.id || generateSpaceId();
  const space = {
    id,
    name: String(opts.name || `Space ${normalized.length + 1}`).trim().slice(0, 40) || "Space",
    colour: nextColour,
    icon,
    sharesSignIns,
    userContextId: id === DEFAULT_SPACE_ID || sharesSignIns ? 0 : rawCid,
  };
  return { space, list: [...normalized, space] };
}

export function updateSpaceRecord(list, id, patch = {}) {
  const normalized = normalizeSpacesList(list);
  const idx = normalized.findIndex((s) => s.id === id);
  if (idx < 0) return { space: null, list: normalized };
  const existing = normalized[idx];
  const next = {
    ...existing,
    name:
      patch.name !== undefined
        ? String(patch.name).trim().slice(0, 40) || existing.name
        : existing.name,
    colour:
      Number.isInteger(patch.colour)
        ? Math.max(0, Math.min(SPACE_COLORS.length - 1, patch.colour))
        : existing.colour,
    icon: SPACE_ICONS.includes(patch.icon) ? patch.icon : existing.icon,
    sharesSignIns:
      patch.sharesSignIns !== undefined ? Boolean(patch.sharesSignIns) : existing.sharesSignIns,
    userContextId:
      Number.isInteger(patch.userContextId) && patch.userContextId >= 0
        ? patch.userContextId
        : existing.userContextId,
  };
  if (next.id === DEFAULT_SPACE_ID || next.sharesSignIns) next.userContextId = 0;
  const updated = normalized.slice();
  updated[idx] = next;
  return { space: next, list: updated };
}

export function deleteSpaceRecord(list, id) {
  const normalized = normalizeSpacesList(list);
  if (id === DEFAULT_SPACE_ID || normalized.length <= 1) {
    return { deleted: false, list: normalized };
  }
  const filtered = normalized.filter((s) => s.id !== id);
  if (filtered.length === normalized.length) {
    return { deleted: false, list: normalized };
  }
  return { deleted: true, list: filtered };
}

export function moveSpaceRecord(list, id, delta) {
  const normalized = normalizeSpacesList(list);
  const idx = normalized.findIndex((s) => s.id === id);
  const target = idx + (delta < 0 ? -1 : 1);
  if (idx < 0 || target < 0 || target >= normalized.length) {
    return { moved: false, list: normalized };
  }
  const copy = normalized.slice();
  [copy[idx], copy[target]] = [copy[target], copy[idx]];
  return { moved: true, list: copy };
}

export function cycleSpaceId(list, currentId, delta = 1) {
  const normalized = normalizeSpacesList(list);
  const len = normalized.length;
  if (len === 0) return DEFAULT_SPACE_ID;
  const idx = normalized.findIndex((s) => s.id === currentId);
  const start = idx >= 0 ? idx : 0;
  const nextIdx = (((start + delta) % len) + len) % len;
  return normalized[nextIdx].id;
}

export function getSpaceIdByIndex(list, oneBasedIndex) {
  const normalized = normalizeSpacesList(list);
  if (
    !Number.isInteger(oneBasedIndex) ||
    oneBasedIndex < 1 ||
    oneBasedIndex > normalized.length
  ) {
    return null;
  }
  return normalized[oneBasedIndex - 1].id;
}

/**
 * Ensures an isolated Space has a backing Firefox Container (`userContextId`).
 * Spaces with `sharesSignIns: true` or the default Personal Space stay on `userContextId = 0`.
 */
export function ensureSpaceContainer(space, contextualIdentityService) {
  if (!space || space.sharesSignIns || space.id === DEFAULT_SPACE_ID) {
    return 0;
  }
  if (!contextualIdentityService) {
    return space.userContextId || 0;
  }

  const containerColor = CONTAINER_COLOR_MAP[space.colour] || "blue";
  const containerIcon = CONTAINER_ICON_MAP[space.icon] || "briefcase";

  if (space.userContextId > 0) {
    const existing = contextualIdentityService.getPublicIdentityFromId?.(space.userContextId);
    if (existing) {
      const expectedName = `Breeze: ${space.name}`;
      if (
        typeof contextualIdentityService.update === "function" &&
        existing.name !== expectedName
      ) {
        try {
          contextualIdentityService.update(
            space.userContextId,
            expectedName,
            containerIcon,
            containerColor
          );
        } catch {
          // Non-fatal if container update is unavailable
        }
      }
      return space.userContextId;
    }
  }

  try {
    const created = contextualIdentityService.create(
      `Breeze: ${space.name}`,
      containerIcon,
      containerColor
    );
    return created?.userContextId || 0;
  } catch {
    return 0;
  }
}

function removeSpaceContainer(userContextId, contextualIdentityService) {
  if (!Number.isInteger(userContextId) || userContextId <= 0 || !contextualIdentityService) {
    return false;
  }
  try {
    if (typeof contextualIdentityService.remove === "function") {
      contextualIdentityService.remove(userContextId);
      return true;
    }
  } catch {
    // ignore
  }
  return false;
}

// ============================================================================
// Pref Persistence Helpers
// ============================================================================

let cachedSpacesRaw = null;
let cachedSpacesList = null;

function invalidateSpacesCache() {
  cachedSpacesRaw = null;
  cachedSpacesList = null;
}

export function isSpacesEnabled(prefsBranch = typeof Services !== "undefined" ? Services.prefs : null) {
  if (!prefsBranch) return true;
  return prefsBranch.getBoolPref("breeze.spaces.enabled", true);
}

export function loadSpaces(prefsBranch = typeof Services !== "undefined" ? Services.prefs : null) {
  if (!prefsBranch) return [createDefaultSpace()];
  const raw = prefsBranch.getStringPref("breeze.spaces.list", "");
  const isDefaultBranch = typeof Services !== "undefined" && prefsBranch === Services.prefs;
  if (isDefaultBranch && cachedSpacesList !== null && raw === cachedSpacesRaw) {
    return cachedSpacesList.slice();
  }
  const normalized = normalizeSpacesList(raw);
  if (isDefaultBranch) {
    cachedSpacesRaw = raw;
    cachedSpacesList = normalized;
  }
  return normalized.slice();
}

export function saveSpaces(list, prefsBranch = typeof Services !== "undefined" ? Services.prefs : null) {
  const normalized = normalizeSpacesList(list);
  if (prefsBranch) {
    const serialized = JSON.stringify(normalized);
    prefsBranch.setStringPref("breeze.spaces.list", serialized);
    if (typeof Services !== "undefined" && prefsBranch === Services.prefs) {
      cachedSpacesRaw = serialized;
      cachedSpacesList = normalized;
    } else {
      invalidateSpacesCache();
    }
  }
  return normalized;
}

// ============================================================================
// Live Gecko Chrome Controller + Safe DOM Zen-Style Space Dock
// ============================================================================

const windowStates = new WeakMap();
const spaceMenuControllers = new WeakMap();

function openBreezeSettings(win) {
  if (!win) return;
  try {
    if (typeof lazy.openBreezePreferences === "function") {
      lazy.openBreezePreferences(win);
      return;
    }
  } catch {
    // fallback below
  }
  let uri = "chrome://breeze/content/breeze-preferences.xhtml";
  try {
    if (
      typeof Components !== "undefined" &&
      typeof Ci !== "undefined" &&
      Components.manager
        ?.QueryInterface?.(Ci.nsIComponentRegistrar)
        ?.isContractIDRegistered?.("@mozilla.org/network/protocol/about;1?what=breeze")
    ) {
      uri = "about:breeze";
    }
  } catch {
    // keep chrome:// fallback
  }
  if (typeof win?.switchToTabHavingURI === "function") {
    win.switchToTabHavingURI(uri, true);
    return;
  }
  if (win?.gBrowser && typeof win.gBrowser.addTrustedTab === "function") {
    const tab = win.gBrowser.addTrustedTab(uri);
    win.gBrowser.selectedTab = tab;
  }
}

export function closeSpaceContextMenu(win) {
  const prev = spaceMenuControllers.get(win);
  if (prev) {
    prev.ac.abort();
    spaceMenuControllers.delete(win);
  }
  try {
    win?.document?.getElementById("breeze-space-menu")?.remove();
  } catch {
    // ignore
  }
}

export function openSpaceContextMenu(win, spaceId) {
  const doc = win?.document;
  if (!doc?.documentElement || !spaceId) return false;

  const spaces = loadSpaces();
  const space = spaces.find((s) => s.id === spaceId);
  if (!space) return false;

  closeSpaceContextMenu(win);

  try {
    if (typeof win.dispatchEvent === "function" && typeof win.CustomEvent === "function") {
      win.dispatchEvent(new win.CustomEvent("breeze:overlay-opening", { detail: { overlay: "space-menu" } }));
    }
  } catch {
    // ignore
  }

  const ac = new AbortController();
  if (typeof win.addEventListener === "function") {
    win.addEventListener(
      "breeze:overlay-opening",
      (ev) => {
        if (ev?.detail?.overlay !== "space-menu") {
          closeSpaceContextMenu(win);
        }
      },
      { signal: ac.signal }
    );
  }
  let draftColour = Number.isInteger(space.colour) ? space.colour : 0;
  let draftIcon = SPACE_ICONS.includes(space.icon) ? space.icon : "home";

  const panel = doc.createElement("div");
  panel.id = "breeze-space-menu";
  panel.className = "breeze-floating-card breeze-space-menu";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", `Edit ${space.name}`);
  panel.setAttribute("data-space-id", space.id);

  const head = doc.createElement("div");
  head.className = "breeze-card-head";
  head.appendChild(
    Object.assign(doc.createElement("span"), {
      className: "breeze-card-title",
      textContent: `Edit Space · ${space.name}`,
    })
  );
  const closeBtn = doc.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "breeze-card-close";
  closeBtn.setAttribute("aria-label", "Close Space Editor");
  closeBtn.textContent = "×";
  closeBtn.addEventListener("click", () => closeSpaceContextMenu(win), { signal: ac.signal });
  head.appendChild(closeBtn);
  panel.appendChild(head);

  const body = doc.createElement("div");
  body.className = "breeze-space-menu-body";

  const nameLabel = doc.createElement("label");
  nameLabel.className = "breeze-space-menu-label";
  nameLabel.textContent = "Name";
  const nameInput = doc.createElement("input");
  nameInput.id = "breeze-space-menu-name";
  nameInput.className = "breeze-space-menu-input";
  nameInput.type = "text";
  nameInput.maxLength = 40;
  nameInput.value = space.name;
  nameLabel.appendChild(nameInput);
  body.appendChild(nameLabel);

  const colourLabel = doc.createElement("div");
  colourLabel.className = "breeze-space-menu-label";
  colourLabel.textContent = "Accent";
  const swatches = doc.createElement("div");
  swatches.className = "breeze-space-swatches";
  const swatchBtns = [];
  SPACE_COLORS.forEach((hex, idx) => {
    const sw = doc.createElement("button");
    sw.type = "button";
    sw.className = "breeze-space-swatch";
    sw.setAttribute("data-colour", String(idx));
    sw.setAttribute("aria-label", `Colour ${idx}`);
    sw.setAttribute("aria-pressed", idx === draftColour ? "true" : "false");
    const fill = doc.createElement("span");
    fill.className = "breeze-space-swatch-fill";
    fill.style.backgroundColor = hex;
    sw.appendChild(fill);
    sw.addEventListener(
      "click",
      () => {
        draftColour = idx;
        for (const b of swatchBtns) {
          b.setAttribute("aria-pressed", b === sw ? "true" : "false");
        }
      },
      { signal: ac.signal }
    );
    swatchBtns.push(sw);
    swatches.appendChild(sw);
  });
  colourLabel.appendChild(swatches);
  body.appendChild(colourLabel);

  const iconLabel = doc.createElement("div");
  iconLabel.className = "breeze-space-menu-label";
  iconLabel.textContent = "Icon";
  const iconGrid = doc.createElement("div");
  iconGrid.className = "breeze-space-icons";
  const iconBtns = [];
  for (const ic of SPACE_ICONS) {
    const ib = doc.createElement("button");
    ib.type = "button";
    ib.className = "breeze-space-icon-btn";
    ib.setAttribute("data-icon", ic);
    ib.setAttribute("aria-label", ic);
    ib.setAttribute("aria-pressed", ic === draftIcon ? "true" : "false");
    ib.appendChild(buildSvgIcon(doc, ic));
    ib.addEventListener(
      "click",
      () => {
        draftIcon = ic;
        for (const b of iconBtns) {
          b.setAttribute("aria-pressed", b === ib ? "true" : "false");
        }
      },
      { signal: ac.signal }
    );
    iconBtns.push(ib);
    iconGrid.appendChild(ib);
  }
  iconLabel.appendChild(iconGrid);
  body.appendChild(iconLabel);

  let sharedCheck = null;
  if (space.id !== DEFAULT_SPACE_ID) {
    const sharedWrap = doc.createElement("label");
    sharedWrap.className = "breeze-space-menu-check";
    sharedCheck = doc.createElement("input");
    sharedCheck.id = "breeze-space-menu-shared";
    sharedCheck.type = "checkbox";
    sharedCheck.checked = Boolean(space.sharesSignIns);
    sharedWrap.appendChild(sharedCheck);
    sharedWrap.appendChild(Object.assign(doc.createElement("span"), { textContent: "Share sign-ins with Personal" }));
    body.appendChild(sharedWrap);
  }

  panel.appendChild(body);

  const foot = doc.createElement("div");
  foot.className = "breeze-card-foot breeze-space-menu-foot";

  const saveBtn = doc.createElement("button");
  saveBtn.id = "breeze-space-menu-save";
  saveBtn.type = "button";
  saveBtn.className = "breeze-card-action";
  saveBtn.textContent = "Save";
  const commitEdits = () => {
    const nextName = nameInput.value.trim() || space.name;
    const patch = { name: nextName, colour: draftColour, icon: draftIcon };
    if (sharedCheck) patch.sharesSignIns = Boolean(sharedCheck.checked);
    updateSpace(win, space.id, patch);
    renderSpaceChrome(win);
    closeSpaceContextMenu(win);
  };
  saveBtn.addEventListener("click", commitEdits, { signal: ac.signal });
  foot.appendChild(saveBtn);

  if (space.id !== DEFAULT_SPACE_ID) {
    const delBtn = doc.createElement("button");
    delBtn.id = "breeze-space-menu-delete";
    delBtn.type = "button";
    delBtn.className = "breeze-card-danger";
    delBtn.textContent = "Delete Space";
    delBtn.addEventListener(
      "click",
      () => {
        deleteSpace(space.id, win);
        closeSpaceContextMenu(win);
      },
      { signal: ac.signal }
    );
    foot.appendChild(delBtn);
  }

  panel.appendChild(foot);
  doc.documentElement.appendChild(panel);

  nameInput.addEventListener(
    "keydown",
    (ev) => {
      if (ev.isComposing) return;
      if (ev.key === "Enter") {
        ev.preventDefault();
        commitEdits();
      }
    },
    { signal: ac.signal }
  );

  win.addEventListener(
    "keydown",
    (ev) => {
      if (ev.isComposing) return;
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        closeSpaceContextMenu(win);
      }
    },
    { capture: true, signal: ac.signal }
  );
  win.addEventListener(
    "mousedown",
    (ev) => {
      if (!panel.contains(ev.target)) {
        closeSpaceContextMenu(win);
      }
    },
    { capture: true, signal: ac.signal }
  );
  win.gBrowser?.tabContainer?.addEventListener("TabSelect", () => closeSpaceContextMenu(win), {
    signal: ac.signal,
  });
  win.addEventListener("unload", () => closeSpaceContextMenu(win), { once: true, signal: ac.signal });

  spaceMenuControllers.set(win, { ac, panel });
  try {
    attachFocusTrap(panel, { win, signal: ac.signal, initialFocus: nameInput });
  } catch {
    try {
      nameInput.focus();
    } catch {
      // ignore
    }
  }
  return true;
}

function isPrivateWin(win) {
  if (!win) return false;
  try {
    return Boolean(lazy.PrivateBrowsingUtils?.isWindowPrivate?.(win));
  } catch {
    return false;
  }
}

function getContextualIdentityService(win) {
  if (win?.ContextualIdentityService) return win.ContextualIdentityService;
  if (typeof ContextualIdentityService !== "undefined") return ContextualIdentityService;
  try {
    return lazy.ContextualIdentityService || null;
  } catch {
    return null;
  }
}

function buildSvgIcon(doc, iconName) {
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "14");
  svg.setAttribute("height", "14");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("breeze-space-svg");

  const paths = SPACE_ICON_PATHS[iconName] || SPACE_ICON_PATHS.home;
  for (const d of paths) {
    const pathEl = doc.createElementNS(SVG_NS, "path");
    pathEl.setAttribute("d", d);
    pathEl.setAttribute("fill", "none");
    pathEl.setAttribute("stroke", "currentColor");
    pathEl.setAttribute("stroke-width", "1.5");
    pathEl.setAttribute("stroke-linecap", "round");
    pathEl.setAttribute("stroke-linejoin", "round");
    svg.appendChild(pathEl);
  }
  return svg;
}

function readSessionTabValue(win, tab, key) {
  const ss = win?.SessionStore;
  if (!ss || !tab) return "";
  try {
    if (typeof ss.getCustomTabValue === "function") {
      return ss.getCustomTabValue(tab, key) || "";
    }
    if (typeof ss.getTabValue === "function") {
      return ss.getTabValue(tab, key) || "";
    }
  } catch {
    // ignore
  }
  return "";
}

function writeSessionTabValue(win, tab, key, value) {
  const ss = win?.SessionStore;
  if (!ss || !tab) return;
  try {
    if (typeof ss.setCustomTabValue === "function") {
      ss.setCustomTabValue(tab, key, value);
    } else if (typeof ss.setTabValue === "function") {
      ss.setTabValue(tab, key, value);
    }
  } catch {
    // ignore
  }
}

function deleteSessionTabValue(win, tab, key) {
  const ss = win?.SessionStore;
  if (!ss || !tab) return;
  try {
    if (typeof ss.deleteCustomTabValue === "function") {
      ss.deleteCustomTabValue(tab, key);
    } else if (typeof ss.deleteTabValue === "function") {
      ss.deleteTabValue(tab, key);
    }
  } catch {
    // ignore
  }
}

function readSessionWindowValue(win, key) {
  const ss = win?.SessionStore;
  if (!ss) return "";
  try {
    if (typeof ss.getCustomWindowValue === "function") {
      return ss.getCustomWindowValue(win, key) || "";
    }
    if (typeof ss.getWindowValue === "function") {
      return ss.getWindowValue(win, key) || "";
    }
  } catch {
    // ignore
  }
  return "";
}

function writeSessionWindowValue(win, key, value) {
  const ss = win?.SessionStore;
  if (!ss) return;
  try {
    if (typeof ss.setCustomWindowValue === "function") {
      ss.setCustomWindowValue(win, key, value);
    } else if (typeof ss.setWindowValue === "function") {
      ss.setWindowValue(win, key, value);
    }
  } catch {
    // ignore
  }
}

export function getTabSpaceId(win, tab, fallbackSpaceId = DEFAULT_SPACE_ID) {
  if (!tab) return fallbackSpaceId;
  const attr = tab.getAttribute?.(TAB_SPACE_VALUE_KEY);
  if (attr) return attr;
  const extVal = tab.__SS_extdata?.[TAB_SPACE_VALUE_KEY];
  if (extVal) {
    tab.setAttribute?.(TAB_SPACE_VALUE_KEY, extVal);
    return extVal;
  }
  const val = readSessionTabValue(win, tab, TAB_SPACE_VALUE_KEY);
  if (val) {
    tab.setAttribute?.(TAB_SPACE_VALUE_KEY, val);
    return val;
  }
  return fallbackSpaceId;
}

export function setTabSpaceId(win, tab, spaceId) {
  if (!tab || !spaceId) return;
  tab.setAttribute?.(TAB_SPACE_VALUE_KEY, spaceId);
  if (!isPrivateWin(win)) {
    writeSessionTabValue(win, tab, TAB_SPACE_VALUE_KEY, spaceId);
  }
}

function applySpaceAccentToWindow(win, space) {
  const root = win?.document?.documentElement;
  if (!root || !space) return;
  const accent = getSpaceAccentHex(space);
  const useDiff =
    typeof Services === "undefined" ||
    Services.prefs.getBoolPref("breeze.spaces.differentiator", true);

  root.setAttribute("breeze-space-id", space.id);
  root.setAttribute("breeze-space-colour", String(space.colour));
  root.style.setProperty("--breeze-space-accent", useDiff && space.colour > 0 ? accent : "transparent");
  root.style.setProperty("--breeze-space-pip", accent);
}

function clearSpaceChrome(win) {
  const doc = win?.document;
  if (!doc) return;
  doc.getElementById("breeze-space-header")?.remove();
  doc.getElementById("breeze-space-dock")?.remove();
  const root = doc.documentElement;
  if (root) {
    root.removeAttribute("breeze-space-id");
    root.removeAttribute("breeze-space-colour");
    root.style.setProperty("--breeze-space-accent", "transparent");
  }
}

function computeVisibleTabCount(win) {
  let count = 0;
  for (const tab of win?.gBrowser?.tabs || []) {
    if (!tab.hidden && !tab.closing) count++;
  }
  return count;
}

function updateSpaceCountBadge(win) {
  const countPill = win?.document?.querySelector("#breeze-space-header .breeze-space-tab-count");
  if (countPill) {
    countPill.textContent = String(computeVisibleTabCount(win));
  }
}

function renderSpaceChrome(win) {
  const state = windowStates.get(win);
  if (!state) return;

  if (!isSpacesEnabled() || state.isPrivate) {
    clearSpaceChrome(win);
    return;
  }

  const doc = win.document;
  const sidebarContainer = doc.getElementById("sidebar-container");
  if (!sidebarContainer) return;

  const spaces = loadSpaces();
  const activeSpace = spaces.find((s) => s.id === state.activeSpaceId) || spaces[0];
  state.activeSpaceId = activeSpace.id;

  applySpaceAccentToWindow(win, activeSpace);
  const visibleCount = computeVisibleTabCount(win);

  // 1. Sleek Zen-style Space Header at top of #sidebar-container (below #breeze-sidebar-urlbar if present)
  let header = doc.getElementById("breeze-space-header");
  if (!header) {
    header = doc.createElement("div");
    header.id = "breeze-space-header";
    header.className = "breeze-space-header";
    const sbUrlBar = doc.getElementById("breeze-sidebar-urlbar");
    if (sbUrlBar && sbUrlBar.parentNode === sidebarContainer && typeof sbUrlBar.after === "function") {
      sbUrlBar.after(header);
    } else {
      sidebarContainer.prepend(header);
    }
  }
  const badge = doc.createElement("div");
  badge.className = "breeze-space-header-main";

  const iconWrap = doc.createElement("span");
  iconWrap.className = "breeze-space-header-icon";
  iconWrap.appendChild(buildSvgIcon(doc, activeSpace.icon));

  const titleEl = doc.createElement("span");
  titleEl.className = "breeze-space-header-title";
  titleEl.textContent = activeSpace.name;

  const pip = doc.createElement("span");
  pip.className = "breeze-space-header-pip";
  pip.style.backgroundColor = getSpaceAccentHex(activeSpace);

  badge.appendChild(iconWrap);
  badge.appendChild(titleEl);
  badge.appendChild(pip);

  const countPill = doc.createElement("span");
  countPill.className = "breeze-space-tab-count";
  countPill.textContent = String(visibleCount);

  header.replaceChildren(badge, countPill);

  // 2. Sleek Zen-style Space Dock at bottom of #sidebar-container
  // Strict ARIA structure: ONLY role="tab" buttons live inside role="tablist"; New Space is sibling.
  let dock = doc.getElementById("breeze-space-dock");
  if (!dock) {
    dock = doc.createElement("div");
    dock.id = "breeze-space-dock";
    dock.className = "breeze-space-dock";
    dock.addEventListener(
      "keydown",
      (ev) => {
        if (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight") return;
        const tabBtns = Array.from(dock.querySelectorAll('.breeze-space-tablist [role="tab"]'));
        const curIdx = tabBtns.indexOf(doc.activeElement);
        if (curIdx < 0 || tabBtns.length <= 1) return;
        ev.preventDefault();
        const nextIdx =
          ev.key === "ArrowRight"
            ? (curIdx + 1) % tabBtns.length
            : (curIdx - 1 + tabBtns.length) % tabBtns.length;
        tabBtns[nextIdx]?.focus();
      },
      { signal: state.ac.signal }
    );
    sidebarContainer.appendChild(dock);
  }

  const tablist = doc.createElement("div");
  tablist.className = "breeze-space-tablist";
  tablist.setAttribute("role", "tablist");
  tablist.setAttribute("aria-label", "Breeze Spaces");

  for (let idx = 0; idx < spaces.length; idx++) {
    const space = spaces[idx];
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = "breeze-space-dot";
    const isActive = space.id === activeSpace.id;
    if (isActive) {
      btn.classList.add("active");
    }
    btn.setAttribute("role", "tab");
    btn.setAttribute("aria-selected", isActive ? "true" : "false");
    btn.setAttribute("tabindex", isActive ? "0" : "-1");
    btn.setAttribute("data-space-id", space.id);
    btn.setAttribute("data-space-index", String(idx + 1));
    btn.setAttribute("title", idx < 9 ? `${space.name} (Alt+${idx + 1})` : space.name);
    btn.setAttribute("aria-label", space.name);

    btn.appendChild(buildSvgIcon(doc, space.icon));

    const dotPip = doc.createElement("span");
    dotPip.className = "breeze-space-dot-pip";
    dotPip.style.backgroundColor = getSpaceAccentHex(space);
    btn.appendChild(dotPip);

    tablist.appendChild(btn);
  }

  const addBtn = doc.createElement("button");
  addBtn.type = "button";
  addBtn.className = "breeze-space-dot breeze-space-add";
  addBtn.setAttribute("data-action", "add-space");
  addBtn.setAttribute("title", "New Space");
  addBtn.setAttribute("aria-label", "New Space");
  addBtn.appendChild(buildSvgIcon(doc, "plus"));

  const settingsBtn = doc.createElement("button");
  settingsBtn.type = "button";
  settingsBtn.className = "breeze-space-util breeze-space-settings";
  settingsBtn.setAttribute("data-action", "open-settings");
  settingsBtn.setAttribute("title", "Breeze Settings (Ctrl+,)");
  settingsBtn.setAttribute("aria-label", "Breeze Settings");
  settingsBtn.appendChild(buildSvgIcon(doc, "settings"));

  dock.replaceChildren(tablist, addBtn, settingsBtn);
}

function partitionWindowTabs(win, activeSpaceId) {
  if (!win?.gBrowser) return;
  for (const tab of win.gBrowser.tabs) {
    if (tab.pinned) {
      if (tab.hidden && typeof win.gBrowser.showTab === "function") {
        win.gBrowser.showTab(tab);
      }
      continue;
    }
    const sid = getTabSpaceId(win, tab, DEFAULT_SPACE_ID);
    if (sid === activeSpaceId || tab === win.gBrowser.selectedTab) {
      if (tab.hidden && typeof win.gBrowser.showTab === "function") {
        win.gBrowser.showTab(tab);
      }
    } else if (!tab.hidden && typeof win.gBrowser.hideTab === "function") {
      win.gBrowser.hideTab(tab);
    }
  }
}

function unhideAllWindowTabs(win) {
  if (!win?.gBrowser) return;
  for (const tab of win.gBrowser.tabs) {
    if (tab.hidden && typeof win.gBrowser.showTab === "function") {
      win.gBrowser.showTab(tab);
    }
  }
}

export function openTabInSpace(win, space, url = "about:newtab") {
  if (!win?.gBrowser) return null;
  const state = windowStates.get(win);
  const isPriv = isPrivateWin(win);
  const cis = getContextualIdentityService(win);
  const userContextId = isPriv ? 0 : ensureSpaceContainer(space, cis);

  let tab = null;
  const triggeringPrincipal =
    typeof Services !== "undefined" ? Services.scriptSecurityManager.getSystemPrincipal() : undefined;

  if (typeof win.gBrowser.addTab === "function") {
    const prevExplicit = state ? state.explicitSpaceId : undefined;
    if (state) state.explicitSpaceId = space.id;
    try {
      tab = win.gBrowser.addTab(url, {
        userContextId,
        triggeringPrincipal,
        skipAnimation: true,
      });
    } finally {
      if (state) state.explicitSpaceId = prevExplicit;
    }
  }
  if (tab) {
    setTabSpaceId(win, tab, space.id);
  }
  return tab;
}

export function switchSpace(win, targetSpaceId, { preserveSelectedTab = false, forceCreateNewTab = false } = {}) {
  const state = windowStates.get(win);
  if (!state || !win?.gBrowser || state.isPrivate || !isSpacesEnabled()) return null;

  state.switching = true;
  try {
    let spaces = loadSpaces();
    const idx = spaces.findIndex((s) => s.id === targetSpaceId);
    if (idx < 0) return null;

    let targetSpace = spaces[idx];
    const cis = getContextualIdentityService(win);
    const resolvedContextId = ensureSpaceContainer(targetSpace, cis);
    if (resolvedContextId !== targetSpace.userContextId) {
      const res = updateSpaceRecord(spaces, targetSpace.id, { userContextId: resolvedContextId });
      spaces = saveSpaces(res.list);
      targetSpace = res.space || targetSpace;
    }

    if (win.gBrowser.selectedTab) {
      state.lastTabBySpace.set(state.activeSpaceId, new WeakRef(win.gBrowser.selectedTab));
    }

    state.activeSpaceId = targetSpace.id;
    if (!state.isPrivate) {
      writeSessionWindowValue(win, WIN_SPACE_VALUE_KEY, targetSpace.id);
    }

    const targetTabs = [];
    const otherTabs = [];
    for (const tab of win.gBrowser.tabs) {
      if (tab.closing) continue;
      if (tab.pinned) {
        targetTabs.push(tab);
        continue;
      }
      const sid = getTabSpaceId(win, tab, DEFAULT_SPACE_ID);
      if (sid === targetSpace.id) {
        targetTabs.push(tab);
      } else {
        otherTabs.push(tab);
      }
    }

    for (const tab of targetTabs) {
      if (tab.hidden && typeof win.gBrowser.showTab === "function") {
        win.gBrowser.showTab(tab);
      }
    }

    const hasUnpinnedInTarget = targetTabs.some((t) => !t.pinned);
    if (!preserveSelectedTab) {
      let nextSelected = state.lastTabBySpace.get(targetSpace.id)?.deref() || null;
      if (!nextSelected || nextSelected.closing || !targetTabs.includes(nextSelected)) {
        nextSelected = targetTabs.find((t) => !t.pinned) || null;
      }
      if (!hasUnpinnedInTarget || forceCreateNewTab || !nextSelected) {
        nextSelected = openTabInSpace(win, targetSpace, "about:newtab");
      }
      if (nextSelected && win.gBrowser.selectedTab !== nextSelected) {
        win.gBrowser.selectedTab = nextSelected;
      }
    }

    for (const tab of otherTabs) {
      if (tab === win.gBrowser.selectedTab) continue;
      if (!tab.hidden && typeof win.gBrowser.hideTab === "function") {
        win.gBrowser.hideTab(tab);
      }
    }

    renderSpaceChrome(win);
    return spaces.find((s) => s.id === targetSpace.id) || targetSpace;
  } finally {
    state.switching = false;
  }
}

export function cycleSpace(win, delta = 1) {
  const state = windowStates.get(win);
  if (!state || state.isPrivate || !isSpacesEnabled()) return null;
  const spaces = loadSpaces();
  if (spaces.length <= 1) return spaces[0] || null;
  const nextId = cycleSpaceId(spaces, state.activeSpaceId, delta);
  return switchSpace(win, nextId);
}

export function switchSpaceByIndex(win, oneBasedIndex) {
  const state = windowStates.get(win);
  if (!state || state.isPrivate || !isSpacesEnabled()) return null;
  const id = getSpaceIdByIndex(loadSpaces(), oneBasedIndex);
  if (!id) return null;
  return switchSpace(win, id);
}

export function moveTabToSpace(win, tab, targetSpaceId) {
  if (!win?.gBrowser || !tab || tab.closing || !targetSpaceId) {
    return { moved: false, reason: "invalid" };
  }
  if (tab.pinned) {
    return { moved: false, reason: "pinned" };
  }
  const spaces = loadSpaces();
  const targetSpace = spaces.find((s) => s.id === targetSpaceId);
  if (!targetSpace) {
    return { moved: false, reason: "unknown-space" };
  }
  if (getTabSpaceId(win, tab, DEFAULT_SPACE_ID) === targetSpace.id) {
    return { moved: false, reason: "same-space", space: targetSpace };
  }

  setTabSpaceId(win, tab, targetSpace.id);

  // Keep native Split View companion tabs together in the same Space
  if (tab.splitview && win.gBrowser?.tabs) {
    for (const sibling of win.gBrowser.tabs) {
      if (sibling && sibling !== tab && !sibling.closing && sibling.splitview === tab.splitview) {
        setTabSpaceId(win, sibling, targetSpace.id);
      }
    }
  }

  const state = windowStates.get(win);
  if (state && targetSpace.id !== state.activeSpaceId) {
    if (tab === win.gBrowser.selectedTab) {
      const activeSpace = spaces.find((s) => s.id === state.activeSpaceId) || spaces[0];
      let nextTab = Array.from(win.gBrowser.tabs || []).find(
        (t) =>
          t !== tab &&
          !t.closing &&
          !t.pinned &&
          !t.hidden &&
          getTabSpaceId(win, t, DEFAULT_SPACE_ID) === state.activeSpaceId
      );
      if (!nextTab) {
        nextTab = openTabInSpace(win, activeSpace, "about:newtab");
      }
      if (nextTab) {
        win.gBrowser.selectedTab = nextTab;
      }
    }
    if (!tab.hidden) {
      win.gBrowser.hideTab?.(tab);
    }
  } else if (tab.hidden) {
    win.gBrowser.showTab?.(tab);
  }

  updateSpaceCountBadge(win);
  renderSpaceChrome(win);
  return { moved: true, tabSpaceId: targetSpace.id, space: targetSpace };
}

export function syncEssentialsAttribute(
  win,
  prefsBranch = typeof Services !== "undefined" ? Services.prefs : null
) {
  const root = win?.document?.documentElement;
  if (!root) return false;
  const enabled = prefsBranch ? prefsBranch.getBoolPref("breeze.ui.essentialsGrid", true) : true;
  root.setAttribute("breeze-essentials-grid", enabled ? "true" : "false");
  return enabled;
}

export function returnPinnedTabHome(
  win,
  tab,
  prefsBranch = typeof Services !== "undefined" ? Services.prefs : null
) {
  if (!tab?.pinned || !prefsBranch?.getBoolPref?.("breeze.tabs.pinsGoHome", false)) {
    return false;
  }
  let homeUrl =
    tab.getAttribute?.(PIN_HOME_URL_KEY) || tab.__SS_extdata?.[PIN_HOME_URL_KEY] || "";
  if (!homeUrl) {
    homeUrl = readSessionTabValue(win, tab, PIN_HOME_URL_KEY);
  }
  if (!isHttpOrHttpsUrl(homeUrl)) {
    return false;
  }
  const currentUrl = tab.linkedBrowser?.currentURI?.spec || "";
  if (currentUrl === homeUrl) {
    return false;
  }
  const triggeringPrincipal =
    typeof Services !== "undefined"
      ? Services.scriptSecurityManager.getSystemPrincipal()
      : undefined;
  if (typeof tab.linkedBrowser?.loadURI === "function" && typeof Services !== "undefined") {
    tab.linkedBrowser.loadURI(Services.io.newURI(homeUrl), {
      triggeringPrincipal,
    });
    return true;
  }
  if (typeof win?.openLinkIn === "function") {
    win.openLinkIn(homeUrl, "current", {
      targetBrowser: tab.linkedBrowser,
      triggeringPrincipal,
    });
    return true;
  }
  return false;
}

export function createAndSwitchSpace(win, opts = {}) {
  const spaces = loadSpaces();
  const { space, list } = createSpaceRecord(spaces, opts);
  const cis = getContextualIdentityService(win);
  if (!isPrivateWin(win)) {
    space.userContextId = ensureSpaceContainer(space, cis);
  }
  saveSpaces(list);
  return switchSpace(win, space.id, { forceCreateNewTab: true });
}

export function updateSpace(win, id, patch = {}) {
  const spaces = loadSpaces();
  const prev = spaces.find((s) => s.id === id);
  if (!prev) return null;
  const res = updateSpaceRecord(spaces, id, patch);
  if (!res.space) return null;

  const cis = getContextualIdentityService(win);
  // If toggling sharesSignIns from false -> true, remove orphaned container
  if (!prev.sharesSignIns && res.space.sharesSignIns && prev.userContextId > 0) {
    removeSpaceContainer(prev.userContextId, cis);
  } else if (!res.space.sharesSignIns && res.space.id !== DEFAULT_SPACE_ID) {
    const cid = ensureSpaceContainer(res.space, cis);
    if (cid !== res.space.userContextId) {
      const updatedRes = updateSpaceRecord(res.list, id, { userContextId: cid });
      saveSpaces(updatedRes.list);
      return updatedRes.space;
    }
  }
  saveSpaces(res.list);
  return res.space;
}

/**
 * Safely deletes a non-default Space across ALL open windows:
 * migrates any tabs tagged with `spaceId` to DEFAULT_SPACE_ID, switches away
 * from `spaceId`, removes its backing Firefox Container, and persists the list.
 */
export function deleteSpace(spaceId, win = null) {
  const spaces = loadSpaces();
  const victim = spaces.find((s) => s.id === spaceId);
  const res = deleteSpaceRecord(spaces, spaceId);
  if (!res.deleted) return false;

  saveSpaces(res.list);

  // Reconcile all open browser windows so zero orphan/hidden zombie tabs remain
  const wins = [];
  if (typeof Services !== "undefined" && Services.wm?.getEnumerator) {
    const enumWins = Services.wm.getEnumerator("navigator:browser");
    while (enumWins.hasMoreElements()) {
      wins.push(enumWins.getNext());
    }
  } else if (win) {
    wins.push(win);
  }

  let cis = getContextualIdentityService(win);
  for (const w of wins) {
    if (!cis) cis = getContextualIdentityService(w);
    const st = windowStates.get(w);
    for (const tab of w.gBrowser?.tabs || []) {
      if (getTabSpaceId(w, tab, null) === spaceId) {
        setTabSpaceId(w, tab, DEFAULT_SPACE_ID);
        if (tab.hidden && (!st || st.activeSpaceId === DEFAULT_SPACE_ID)) {
          w.gBrowser.showTab?.(tab);
        }
      }
    }
    if (st) {
      if (st.activeSpaceId === spaceId) {
        switchSpace(w, DEFAULT_SPACE_ID);
      } else {
        renderSpaceChrome(w);
      }
    }
  }

  if (victim?.userContextId > 0) {
    removeSpaceContainer(victim.userContextId, cis);
  }
  return true;
}

export function reorderSpace(spaceId, delta, win = null) {
  const res = moveSpaceRecord(loadSpaces(), spaceId, delta);
  if (!res.moved) return false;
  saveSpaces(res.list);
  if (win && windowStates.has(win)) {
    renderSpaceChrome(win);
  }
  return true;
}

export function getActiveSpace(win) {
  const state = windowStates.get(win);
  const spaces = loadSpaces();
  if (!state) return spaces[0];
  return spaces.find((s) => s.id === state.activeSpaceId) || spaces[0];
}

export function attachSpacesController(win) {
  if (!win || windowStates.has(win)) return;

  const ac = new AbortController();
  const priv = isPrivateWin(win);
  let spaces = loadSpaces();
  if (
    typeof Services !== "undefined" &&
    !Services.prefs.getStringPref("breeze.spaces.list", "").trim()
  ) {
    spaces = saveSpaces(spaces);
  }

  let initialSpaceId = spaces[0].id;
  if (!priv) {
    const savedWinSpace = readSessionWindowValue(win, WIN_SPACE_VALUE_KEY);
    if (savedWinSpace && spaces.some((s) => s.id === savedWinSpace)) {
      initialSpaceId = savedWinSpace;
    }
  }

  const state = {
    ac,
    isPrivate: priv,
    activeSpaceId: initialSpaceId,
    explicitSpaceId: undefined,
    switching: false,
    disabled: false,
    origAddTab: null,
    lastTabBySpace: new Map(),
    cleanup: null,
  };
  windowStates.set(win, state);

  // Wrap gBrowser.addTab so Ctrl+T, '+', links & bookmarks automatically inherit active Space Container
  if (!priv && typeof win.gBrowser?.addTab === "function") {
    const origAddTab = win.gBrowser.addTab.bind(win.gBrowser);
    state.origAddTab = win.gBrowser.addTab;
    win.gBrowser.addTab = (uriString, options = {}) => {
      if (
        !state.disabled &&
        !state.isPrivate &&
        isSpacesEnabled() &&
        options?.userContextId === undefined
      ) {
        const active = loadSpaces().find((s) => s.id === state.activeSpaceId);
        if (active && !active.sharesSignIns && active.id !== DEFAULT_SPACE_ID) {
          const cis = getContextualIdentityService(win);
          const cid = ensureSpaceContainer(active, cis);
          if (cid > 0) {
            options = { ...options, userContextId: cid };
          }
        }
      }
      return origAddTab(uriString, options);
    };
  }

  const reconcileRestoredWindow = () => {
    if (state.disabled || state.isPrivate || !isSpacesEnabled()) return;
    const currentSpaces = loadSpaces();
    try {
      const restoredWinSpace = readSessionWindowValue(win, WIN_SPACE_VALUE_KEY);
      if (restoredWinSpace && currentSpaces.some((s) => s.id === restoredWinSpace)) {
        state.activeSpaceId = restoredWinSpace;
      }
    } catch {
      // ignore
    }
    for (const tab of win.gBrowser?.tabs || []) {
      const existing = getTabSpaceId(win, tab, null);
      if (!existing) {
        setTabSpaceId(win, tab, state.activeSpaceId);
      }
    }
    partitionWindowTabs(win, state.activeSpaceId);
    renderSpaceChrome(win);
  };

  if (!priv) {
    reconcileRestoredWindow();
  }
  syncEssentialsAttribute(win);

  const hasDraggedTab = (ev) => {
    const dt = ev?.dataTransfer;
    if (!dt) return false;
    if (Array.from(dt.types || []).includes(TAB_DROP_TYPE)) {
      return true;
    }
    if (typeof dt.mozGetDataAt === "function") {
      try {
        return Boolean(dt.mozGetDataAt(TAB_DROP_TYPE, 0));
      } catch {
        return false;
      }
    }
    return false;
  };

  // Event delegation on #sidebar-container for Space Dock clicks, right-click & tab drop
  const sidebarContainer = win.document?.getElementById("sidebar-container");
  if (sidebarContainer) {
    const clearDropTargets = () => {
      for (const el of sidebarContainer.querySelectorAll?.(".breeze-space-drop-target") || []) {
        el.classList?.remove("breeze-space-drop-target");
      }
    };

    sidebarContainer.addEventListener(
      "click",
      (ev) => {
        if (!isSpacesEnabled() || state.isPrivate) return;
        const utilBtn = ev.target?.closest?.(".breeze-space-util");
        if (utilBtn?.getAttribute("data-action") === "open-settings") {
          openBreezeSettings(win);
          return;
        }
        const btn = ev.target?.closest?.(".breeze-space-dot");
        if (!btn) return;
        if (btn.getAttribute("data-action") === "add-space") {
          createAndSwitchSpace(win);
          return;
        }
        const sid = btn.getAttribute("data-space-id");
        if (sid) switchSpace(win, sid);
      },
      { signal: ac.signal }
    );
    sidebarContainer.addEventListener(
      "contextmenu",
      (ev) => {
        if (!isSpacesEnabled() || state.isPrivate) return;
        const btn = ev.target?.closest?.(".breeze-space-dot[data-space-id]");
        const sid = btn?.getAttribute("data-space-id");
        if (!sid) return;
        ev.preventDefault();
        openSpaceContextMenu(win, sid);
      },
      { signal: ac.signal }
    );
    sidebarContainer.addEventListener(
      "dragover",
      (ev) => {
        if (!isSpacesEnabled() || state.isPrivate || !hasDraggedTab(ev)) return;
        const btn = ev.target?.closest?.(".breeze-space-dot[data-space-id]");
        if (!btn) {
          clearDropTargets();
          return;
        }
        ev.preventDefault();
        if (ev.dataTransfer) {
          ev.dataTransfer.dropEffect = "move";
        }
        clearDropTargets();
        btn.classList?.add("breeze-space-drop-target");
      },
      { signal: ac.signal }
    );
    sidebarContainer.addEventListener(
      "dragleave",
      (ev) => {
        const btn = ev.target?.closest?.(".breeze-space-dot[data-space-id]");
        if (!btn) return;
        if (!ev.relatedTarget || !btn.contains?.(ev.relatedTarget)) {
          btn.classList?.remove("breeze-space-drop-target");
        }
      },
      { signal: ac.signal }
    );
    sidebarContainer.addEventListener(
      "drop",
      (ev) => {
        clearDropTargets();
        const btn = ev.target?.closest?.(".breeze-space-dot[data-space-id]");
        const sid = btn?.getAttribute?.("data-space-id");
        if (!sid || !isSpacesEnabled() || state.isPrivate) return;
        let draggedTab = null;
        try {
          draggedTab = ev.dataTransfer?.mozGetDataAt?.(TAB_DROP_TYPE, 0) || null;
        } catch {
          draggedTab = null;
        }
        if (
          !draggedTab ||
          (draggedTab.ownerGlobal && draggedTab.ownerGlobal !== win) ||
          draggedTab.pinned
        ) {
          return;
        }
        ev.preventDefault();
        moveTabToSpace(win, draggedTab, sid);
      },
      { signal: ac.signal }
    );
  }

  win.addEventListener("SSWindowStateReady", reconcileRestoredWindow, { signal: ac.signal });

  const tabContainer = win.gBrowser?.tabContainer;
  if (tabContainer) {
    tabContainer.addEventListener(
      "TabOpen",
      (ev) => {
        if (state.isPrivate || !isSpacesEnabled()) return;
        const tab = ev?.target;
        if (tab) {
          const existing = getTabSpaceId(win, tab, null);
          if (!existing) {
            const targetSid = state.explicitSpaceId || state.activeSpaceId;
            setTabSpaceId(win, tab, targetSid);
          }
        }
        updateSpaceCountBadge(win);
      },
      { signal: ac.signal }
    );

    tabContainer.addEventListener(
      "SSTabRestored",
      (ev) => {
        if (state.isPrivate || !isSpacesEnabled()) return;
        const tab = ev?.target;
        if (tab) {
          const sid = getTabSpaceId(win, tab, state.activeSpaceId);
          setTabSpaceId(win, tab, sid);
          partitionWindowTabs(win, state.activeSpaceId);
        }
        updateSpaceCountBadge(win);
      },
      { signal: ac.signal }
    );

    tabContainer.addEventListener(
      "TabClose",
      (ev) => {
        if (state.isPrivate || !isSpacesEnabled() || state.switching) {
          updateSpaceCountBadge(win);
          return;
        }
        const closingTab = ev?.target;
        if (closingTab && !closingTab.pinned && !win.closed) {
          const activeSpaces = loadSpaces();
          const active = activeSpaces.find((s) => s.id === state.activeSpaceId) || activeSpaces[0];
          const remainingVisibleUnpinned = Array.from(win.gBrowser?.tabs || []).filter(
            (t) =>
              t !== closingTab &&
              !t.closing &&
              !t.pinned &&
              !t.hidden &&
              getTabSpaceId(win, t, DEFAULT_SPACE_ID) === active.id
          );
          const hasHiddenOtherSpaces = Array.from(win.gBrowser?.tabs || []).some(
            (t) => t !== closingTab && !t.closing && t.hidden
          );
          if (remainingVisibleUnpinned.length === 0 && hasHiddenOtherSpaces) {
            const prevSwitching = state.switching;
            state.switching = true;
            try {
              const newTab = openTabInSpace(win, active, "about:newtab");
              if (newTab && win.gBrowser) {
                win.gBrowser.selectedTab = newTab;
              }
            } finally {
              state.switching = prevSwitching;
            }
          }
        }
        updateSpaceCountBadge(win);
      },
      { signal: ac.signal }
    );

    tabContainer.addEventListener(
      "TabSelect",
      (ev) => {
        if (state.isPrivate || !isSpacesEnabled() || state.switching) return;
        const tab = ev?.target;
        if (!tab || tab.pinned) return;
        const tabSid = getTabSpaceId(win, tab, null);
        if (tabSid && tabSid !== state.activeSpaceId) {
          const spacesNow = loadSpaces();
          if (spacesNow.some((s) => s.id === tabSid)) {
            switchSpace(win, tabSid, { preserveSelectedTab: true });
          }
        }
      },
      { signal: ac.signal }
    );

    tabContainer.addEventListener(
      "TabPinned",
      (ev) => {
        const tab = ev?.target;
        if (!tab) return;
        const url = tab.linkedBrowser?.currentURI?.spec || "";
        if (isHttpOrHttpsUrl(url)) {
          tab.setAttribute?.(PIN_HOME_URL_KEY, url);
          if (!state.isPrivate) {
            writeSessionTabValue(win, tab, PIN_HOME_URL_KEY, url);
          }
        }
      },
      { signal: ac.signal }
    );

    tabContainer.addEventListener(
      "TabUnpinned",
      (ev) => {
        const tab = ev?.target;
        if (!tab) return;
        tab.removeAttribute?.(PIN_HOME_URL_KEY);
        deleteSessionTabValue(win, tab, PIN_HOME_URL_KEY);
      },
      { signal: ac.signal }
    );
  }

  const prefObserver = {
    observe(_s, _t, data) {
      if (data === "breeze.spaces.list") {
        invalidateSpacesCache();
        if (!state.switching && isSpacesEnabled()) {
          const latestSpaces = loadSpaces();
          if (latestSpaces.length > 0 && !latestSpaces.some((s) => s.id === state.activeSpaceId)) {
            switchSpace(win, latestSpaces[0].id);
            return;
          }
        }
      }
      if (state.switching) return;
      if (data === "breeze.spaces.enabled") {
        if (!isSpacesEnabled()) {
          unhideAllWindowTabs(win);
          clearSpaceChrome(win);
          return;
        }
        partitionWindowTabs(win, state.activeSpaceId);
      }
      renderSpaceChrome(win);
    },
  };
  const essentialsObserver = {
    observe() {
      syncEssentialsAttribute(win);
    },
  };
  if (typeof Services !== "undefined") {
    Services.prefs.addObserver("breeze.spaces.", prefObserver);
    Services.prefs.addObserver("breeze.ui.essentialsGrid", essentialsObserver);
  }

  const cleanup = () => {
    if (!windowStates.has(win)) return;
    state.disabled = true;
    ac.abort();
    if (state.origAddTab && win.gBrowser) {
      try {
        win.gBrowser.addTab = state.origAddTab;
      } catch {
        // ignore
      }
    }
    if (typeof Services !== "undefined") {
      try {
        Services.prefs.removeObserver("breeze.spaces.", prefObserver);
      } catch {
        // ignore
      }
      try {
        Services.prefs.removeObserver("breeze.ui.essentialsGrid", essentialsObserver);
      } catch {
        // ignore
      }
    }
    clearSpaceChrome(win);
    try {
      win.document?.documentElement?.removeAttribute("breeze-essentials-grid");
    } catch {
      // ignore
    }
    closeSpaceContextMenu(win);
    state.lastTabBySpace.clear();
    windowStates.delete(win);
  };
  state.cleanup = cleanup;

  win.addEventListener("unload", cleanup, { once: true, signal: ac.signal });
}

export function detachSpacesController(win) {
  windowStates.get(win)?.cleanup();
}
