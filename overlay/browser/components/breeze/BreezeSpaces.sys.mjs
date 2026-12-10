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
 *  - Native `gBrowser.hideTab()` / `gBrowser.showTab()` for zero-overhead tab filtering.
 *  - Native `SessionStore.setTabValue()` / `setWindowValue()` for crash-safe persistence.
 *
 * Anti-Zen & Security Guarantees:
 *  - ZERO `innerHTML` / `outerHTML` — all DOM & SVG icons built via safe DOM APIs.
 *  - WeakMap window registry + WeakRef tab bookmarks + AbortController teardown
 *    (strictly 0 ghost windows across unlimited space switches & window lifecycles).
 */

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
});

const SVG_NS = "http://www.w3.org/2000/svg";
const TAB_SPACE_VALUE_KEY = "breeze-space-id";
const WIN_SPACE_VALUE_KEY = "breeze-active-space";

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
      userContextId: sharesSignIns ? 0 : userContextId,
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
  const space = {
    id: opts.id || generateSpaceId(),
    name: String(opts.name || `Space ${normalized.length + 1}`).trim().slice(0, 40) || "Space",
    colour: nextColour,
    icon,
    sharesSignIns,
    userContextId: sharesSignIns ? 0 : Number.isInteger(opts.userContextId) ? opts.userContextId : 0,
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
  if (next.sharesSignIns) next.userContextId = 0;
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
  if (normalized.length === 0) return DEFAULT_SPACE_ID;
  const idx = normalized.findIndex((s) => s.id === currentId);
  const start = idx >= 0 ? idx : 0;
  const nextIdx = (start + delta + normalized.length) % normalized.length;
  return normalized[nextIdx].id;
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

  if (space.userContextId > 0) {
    const existing = contextualIdentityService.getPublicIdentityFromId?.(space.userContextId);
    if (existing) return space.userContextId;
  }

  const containerColor = CONTAINER_COLOR_MAP[space.colour] || "blue";
  const containerIcon = CONTAINER_ICON_MAP[space.icon] || "briefcase";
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

// ============================================================================
// Pref Persistence Helpers
// ============================================================================

export function loadSpaces(prefsBranch = typeof Services !== "undefined" ? Services.prefs : null) {
  if (!prefsBranch) return [createDefaultSpace()];
  const raw = prefsBranch.getStringPref("breeze.spaces.list", "");
  return normalizeSpacesList(raw);
}

export function saveSpaces(list, prefsBranch = typeof Services !== "undefined" ? Services.prefs : null) {
  const normalized = normalizeSpacesList(list);
  if (prefsBranch) {
    prefsBranch.setStringPref("breeze.spaces.list", JSON.stringify(normalized));
  }
  return normalized;
}

// ============================================================================
// Live Gecko Chrome Controller + Safe DOM Zen-Style Space Dock
// ============================================================================

const windowStates = new WeakMap();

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

export function getTabSpaceId(win, tab, fallbackSpaceId = DEFAULT_SPACE_ID) {
  if (!tab) return fallbackSpaceId;
  const attr = tab.getAttribute?.(TAB_SPACE_VALUE_KEY);
  if (attr) return attr;
  if (typeof win?.SessionStore?.getTabValue === "function") {
    try {
      const val = win.SessionStore.getTabValue(tab, TAB_SPACE_VALUE_KEY);
      if (val) {
        tab.setAttribute(TAB_SPACE_VALUE_KEY, val);
        return val;
      }
    } catch {
      // ignore
    }
  }
  return fallbackSpaceId;
}

export function setTabSpaceId(win, tab, spaceId) {
  if (!tab || !spaceId) return;
  tab.setAttribute?.(TAB_SPACE_VALUE_KEY, spaceId);
  if (typeof win?.SessionStore?.setTabValue === "function") {
    try {
      win.SessionStore.setTabValue(tab, TAB_SPACE_VALUE_KEY, spaceId);
    } catch {
      // ignore
    }
  }
}

function getContextualIdentityService(win) {
  if (win?.ContextualIdentityService) return win.ContextualIdentityService;
  if (typeof ContextualIdentityService !== "undefined") return ContextualIdentityService;
  return null;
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

function renderSpaceChrome(win) {
  const state = windowStates.get(win);
  if (!state) return;
  const doc = win.document;
  const sidebarContainer = doc.getElementById("sidebar-container");
  if (!sidebarContainer) return;

  const spaces = loadSpaces();
  const activeSpace = spaces.find((s) => s.id === state.activeSpaceId) || spaces[0];
  state.activeSpaceId = activeSpace.id;

  applySpaceAccentToWindow(win, activeSpace);

  // Count visible tabs in active space
  let visibleCount = 0;
  for (const tab of win.gBrowser?.tabs || []) {
    if (!tab.hidden) visibleCount++;
  }

  // 1. Sleek Zen-style Space Header at top of #sidebar-container
  let header = doc.getElementById("breeze-space-header");
  if (!header) {
    header = doc.createElement("div");
    header.id = "breeze-space-header";
    header.className = "breeze-space-header";
    sidebarContainer.prepend(header);
  }
  const headerChildren = [];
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
  headerChildren.push(badge);

  const countPill = doc.createElement("span");
  countPill.className = "breeze-space-tab-count";
  countPill.textContent = String(visibleCount);
  headerChildren.push(countPill);

  header.replaceChildren(...headerChildren);

  // 2. Sleek Zen-style Space Dock at bottom of #sidebar-container
  let dock = doc.getElementById("breeze-space-dock");
  if (!dock) {
    dock = doc.createElement("div");
    dock.id = "breeze-space-dock";
    dock.className = "breeze-space-dock";
    dock.setAttribute("role", "tablist");
    dock.setAttribute("aria-label", "Breeze Spaces");
    sidebarContainer.appendChild(dock);
  }

  const dockButtons = [];
  for (const space of spaces) {
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = "breeze-space-dot";
    if (space.id === activeSpace.id) {
      btn.classList.add("active");
      btn.setAttribute("aria-selected", "true");
    } else {
      btn.setAttribute("aria-selected", "false");
    }
    btn.setAttribute("role", "tab");
    btn.setAttribute("data-space-id", space.id);
    btn.setAttribute("title", space.name);
    btn.setAttribute("aria-label", space.name);

    btn.appendChild(buildSvgIcon(doc, space.icon));

    const dotPip = doc.createElement("span");
    dotPip.className = "breeze-space-dot-pip";
    dotPip.style.backgroundColor = getSpaceAccentHex(space);
    btn.appendChild(dotPip);

    dockButtons.push(btn);
  }

  const addBtn = doc.createElement("button");
  addBtn.type = "button";
  addBtn.className = "breeze-space-dot breeze-space-add";
  addBtn.setAttribute("data-action", "add-space");
  addBtn.setAttribute("title", "New Space");
  addBtn.setAttribute("aria-label", "New Space");
  addBtn.appendChild(buildSvgIcon(doc, "plus"));
  dockButtons.push(addBtn);

  dock.replaceChildren(...dockButtons);
}

export function openTabInSpace(win, space, url = "about:newtab") {
  if (!win?.gBrowser) return null;
  const cis = getContextualIdentityService(win);
  const userContextId = ensureSpaceContainer(space, cis);

  let tab = null;
  const triggeringPrincipal =
    typeof Services !== "undefined" ? Services.scriptSecurityManager.getSystemPrincipal() : undefined;

  if (typeof win.gBrowser.addTab === "function") {
    tab = win.gBrowser.addTab(url, {
      userContextId,
      triggeringPrincipal,
      skipAnimation: true,
    });
  }
  if (tab) {
    setTabSpaceId(win, tab, space.id);
  }
  return tab;
}

export function switchSpace(win, targetSpaceId) {
  const state = windowStates.get(win);
  if (!state || !win?.gBrowser) return null;

  let spaces = loadSpaces();
  const idx = spaces.findIndex((s) => s.id === targetSpaceId);
  if (idx < 0) return null;

  const targetSpace = spaces[idx];
  const cis = getContextualIdentityService(win);
  const resolvedContextId = ensureSpaceContainer(targetSpace, cis);
  if (resolvedContextId !== targetSpace.userContextId) {
    const res = updateSpaceRecord(spaces, targetSpace.id, { userContextId: resolvedContextId });
    spaces = saveSpaces(res.list);
  }

  // Remember currently selected tab for outgoing space
  if (win.gBrowser.selectedTab) {
    state.lastTabBySpace.set(state.activeSpaceId, new WeakRef(win.gBrowser.selectedTab));
  }

  state.activeSpaceId = targetSpace.id;
  if (typeof win.SessionStore?.setWindowValue === "function") {
    try {
      win.SessionStore.setWindowValue(win, WIN_SPACE_VALUE_KEY, targetSpace.id);
    } catch {
      // ignore
    }
  }

  // Partition tabs: show tabs in target space (and pinned tabs), hide others
  const targetTabs = [];
  const otherTabs = [];
  for (const tab of win.gBrowser.tabs) {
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

  // Show target tabs first so Firefox always has a visible tab to focus
  for (const tab of targetTabs) {
    if (tab.hidden && typeof win.gBrowser.showTab === "function") {
      win.gBrowser.showTab(tab);
    }
  }

  // Pick or create a tab to focus in target space before hiding outgoing tabs
  let nextSelected = state.lastTabBySpace.get(targetSpace.id)?.deref() || null;
  if (!nextSelected || nextSelected.closing || !targetTabs.includes(nextSelected)) {
    nextSelected = targetTabs.find((t) => !t.pinned) || targetTabs[0] || null;
  }
  if (!nextSelected) {
    nextSelected = openTabInSpace(win, targetSpace, "about:newtab");
  }
  if (nextSelected && win.gBrowser.selectedTab !== nextSelected) {
    win.gBrowser.selectedTab = nextSelected;
  }

  // Now hide tabs belonging to other spaces
  for (const tab of otherTabs) {
    if (tab === win.gBrowser.selectedTab) continue;
    if (!tab.hidden && typeof win.gBrowser.hideTab === "function") {
      win.gBrowser.hideTab(tab);
    }
  }

  renderSpaceChrome(win);
  return spaces.find((s) => s.id === targetSpace.id) || targetSpace;
}

export function cycleSpace(win, delta = 1) {
  const state = windowStates.get(win);
  if (!state) return null;
  const spaces = loadSpaces();
  if (spaces.length <= 1) return spaces[0] || null;
  const nextId = cycleSpaceId(spaces, state.activeSpaceId, delta);
  return switchSpace(win, nextId);
}

export function createAndSwitchSpace(win, opts = {}) {
  const spaces = loadSpaces();
  const { space, list } = createSpaceRecord(spaces, opts);
  const cis = getContextualIdentityService(win);
  space.userContextId = ensureSpaceContainer(space, cis);
  saveSpaces(list);
  return switchSpace(win, space.id);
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
  let spaces = loadSpaces();
  if (
    typeof Services !== "undefined" &&
    !Services.prefs.getStringPref("breeze.spaces.list", "").trim()
  ) {
    spaces = saveSpaces(spaces);
  }

  let initialSpaceId = spaces[0].id;
  if (typeof win.SessionStore?.getWindowValue === "function") {
    try {
      const savedWinSpace = win.SessionStore.getWindowValue(win, WIN_SPACE_VALUE_KEY);
      if (savedWinSpace && spaces.some((s) => s.id === savedWinSpace)) {
        initialSpaceId = savedWinSpace;
      }
    } catch {
      // ignore
    }
  }

  const state = {
    ac,
    activeSpaceId: initialSpaceId,
    lastTabBySpace: new Map(),
    cleanup: null,
  };
  windowStates.set(win, state);

  // Tag untagged existing tabs with active space
  for (const tab of win.gBrowser?.tabs || []) {
    if (!tab.getAttribute(TAB_SPACE_VALUE_KEY)) {
      setTabSpaceId(win, tab, initialSpaceId);
    }
  }

  renderSpaceChrome(win);

  // Event delegation on #sidebar-container for Space Dock clicks (single listener!)
  const sidebarContainer = win.document.getElementById("sidebar-container");
  if (sidebarContainer) {
    sidebarContainer.addEventListener(
      "click",
      (ev) => {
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
  }

  const tabContainer = win.gBrowser?.tabContainer;
  if (tabContainer) {
    tabContainer.addEventListener(
      "TabOpen",
      (ev) => {
        const tab = ev?.target;
        if (tab && !tab.getAttribute(TAB_SPACE_VALUE_KEY)) {
          setTabSpaceId(win, tab, state.activeSpaceId);
        }
        renderSpaceChrome(win);
      },
      { signal: ac.signal }
    );
    tabContainer.addEventListener(
      "TabClose",
      () => {
        renderSpaceChrome(win);
      },
      { signal: ac.signal }
    );
  }

  const prefObserver = {
    observe() {
      renderSpaceChrome(win);
    },
  };
  if (typeof Services !== "undefined") {
    Services.prefs.addObserver("breeze.spaces.", prefObserver);
  }

  const cleanup = () => {
    ac.abort();
    if (typeof Services !== "undefined") {
      try {
        Services.prefs.removeObserver("breeze.spaces.", prefObserver);
      } catch {
        // ignore
      }
    }
    win.document?.getElementById("breeze-space-header")?.remove();
    win.document?.getElementById("breeze-space-dock")?.remove();
    state.lastTabBySpace.clear();
    windowStates.delete(win);
  };
  state.cleanup = cleanup;

  win.addEventListener("unload", cleanup, { once: true, signal: ac.signal });
}

export function detachSpacesController(win) {
  windowStates.get(win)?.cleanup();
}
