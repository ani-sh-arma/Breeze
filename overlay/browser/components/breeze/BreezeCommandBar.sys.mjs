/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BreezeCommandBar — Fast solid-surface Ctrl+K Quick Command Bar for switching
 * across open tabs (in any Space, including Sleeping tabs), switching Spaces,
 * and running Breeze actions.
 *
 * Anti-Zen & Security Guarantees:
 *  - ZERO `backdrop-filter` or `infinite` animations (flat matte backdrop + solid card).
 *  - ZERO `innerHTML` — built purely via DOM APIs (`createElement` / `textContent`).
 *  - WeakMap per-window state + AbortController signal on every listener (0 ghost windows).
 */

import { attachFocusTrap } from "./BreezeFocusTrap.sys.mjs";
import { formatBreezeString } from "./BreezeL10n.sys.mjs";
import { isBangsEnabled, parseBangQuery, searchBangs } from "./BreezeBangs.sys.mjs";

const MODULE_BASE = new URL("./", import.meta.url).href;

const lazy = {};
const urlbarLazy = {};
if (typeof ChromeUtils !== "undefined" && typeof ChromeUtils.defineESModuleGetters === "function") {
  ChromeUtils.defineESModuleGetters(lazy, {
    loadSpaces: `${MODULE_BASE}BreezeSpaces.sys.mjs`,
    getTabSpaceId: `${MODULE_BASE}BreezeSpaces.sys.mjs`,
    switchSpace: `${MODULE_BASE}BreezeSpaces.sys.mjs`,
    isSpacesEnabled: `${MODULE_BASE}BreezeSpaces.sys.mjs`,
    getSpaceAccentHex: `${MODULE_BASE}BreezeSpaces.sys.mjs`,
    DEFAULT_SPACE_ID: `${MODULE_BASE}BreezeSpaces.sys.mjs`,
    sweepWindowTabs: `${MODULE_BASE}BreezeTabSleep.sys.mjs`,
    toggleKeepAwakeForTab: `${MODULE_BASE}BreezeTabSleep.sys.mjs`,
    loadArchivedTabs: `${MODULE_BASE}BreezeTabArchive.sys.mjs`,
    restoreArchivedTab: `${MODULE_BASE}BreezeTabArchive.sys.mjs`,
    toggleShieldForTab: `${MODULE_BASE}BreezeShield.sys.mjs`,
    toggleSidebarFold: `${MODULE_BASE}BreezeLayout.sys.mjs`,
    toggleSidebarVsTopStrip: `${MODULE_BASE}BreezeLayout.sys.mjs`,
    toggleFloatingSidebar: `${MODULE_BASE}BreezeLayout.sys.mjs`,
    toggleCompactToolbar: `${MODULE_BASE}BreezeLayout.sys.mjs`,
    cycleSidebarWidthPreset: `${MODULE_BASE}BreezeLayout.sys.mjs`,
    splitCurrentTab: `${MODULE_BASE}BreezeLayout.sys.mjs`,
    toggleReaderMode: `${MODULE_BASE}BreezeLayout.sys.mjs`,
    openFloatingUrlBar: `${MODULE_BASE}BreezeLayout.sys.mjs`,
    closeFloatingUrlBar: `${MODULE_BASE}BreezeLayout.sys.mjs`,
    isFloatingUrlBarOpen: `${MODULE_BASE}BreezeLayout.sys.mjs`,
    Sanitizer: "resource:///modules/Sanitizer.sys.mjs",
    startElementPicker: `${MODULE_BASE}BreezeCurtainParent.sys.mjs`,
    toggleUnveilPanel: `${MODULE_BASE}BreezeCurtainParent.sys.mjs`,
    toggleDuskForTab: `${MODULE_BASE}BreezeDuskParent.sys.mjs`,
    openBreezePreferences: `${MODULE_BASE}BreezeInit.sys.mjs`,
    normalizeHttpHost: `${MODULE_BASE}BreezeHostUtils.sys.mjs`,
  });
  try {
    ChromeUtils.defineESModuleGetters(urlbarLazy, {
      UrlbarProvider: "moz-src:///browser/components/urlbar/UrlbarUtils.sys.mjs",
      ProvidersManager: "moz-src:///browser/components/urlbar/UrlbarProvidersManager.sys.mjs",
      UrlbarResult: "chrome://browser/content/urlbar/UrlbarResult.mjs",
      UrlbarShared: "chrome://browser/content/urlbar/UrlbarShared.mjs",
    });
  } catch {
    // Minimal unit/Node harness without ProvidersManager
  }
}

const commandBarControllers = new WeakMap();
let registeredUrlbarProvider = null;

function openBangUrl(targetWin, url, { inNewTab = false } = {}) {
  const where = inNewTab ? "tab" : "current";
  if (typeof targetWin?.openWebLinkIn === "function") {
    targetWin.openWebLinkIn(url, where);
    return true;
  }
  if (typeof targetWin?.openTrustedLinkIn === "function") {
    targetWin.openTrustedLinkIn(url, where);
    return true;
  }
  if (typeof Services !== "undefined") {
    const triggeringPrincipal = Services.scriptSecurityManager.createNullPrincipal({});
    if (inNewTab && typeof targetWin?.gBrowser?.addTab === "function") {
      const tab = targetWin.gBrowser.addTab(url, { triggeringPrincipal, inBackground: false });
      if (tab) targetWin.gBrowser.selectedTab = tab;
      return true;
    }
    if (typeof targetWin?.gBrowser?.loadURI === "function") {
      targetWin.gBrowser.loadURI(Services.io.newURI(url), { triggeringPrincipal });
      return true;
    }
  }
  return false;
}

function buildBangCommandEntries(rawQuery) {
  if (!isBangsEnabled()) return [];
  const trimmed = String(rawQuery || "").trim();
  if (!trimmed) return [];

  const entries = [];
  const seenTags = new Set();
  const parsed = parseBangQuery(trimmed);

  const toEntry = (bang, q, url) => ({
    id: `bang:${bang.tag}`,
    kind: "bang",
    section: "Bangs",
    title: q ? `Search ${bang.name} for "${q}"` : `Open ${bang.name}`,
    subtitle: `!${bang.tag} → ${url}`,
    keywords: `bang !${bang.tag} ${bang.aliases.join(" ")} ${bang.name}`,
    badge: "Bang",
    run: (targetWin, opts) => openBangUrl(targetWin, url, opts),
  });

  if (parsed) {
    seenTags.add(parsed.tag);
    entries.push(toEntry(parsed.bang, parsed.query, parsed.url));
  }

  if (trimmed.startsWith("!")) {
    const firstToken = trimmed.split(/\s+/, 1)[0];
    const queryAfter = trimmed.slice(firstToken.length).trim();
    const matches = searchBangs(firstToken, 6);
    for (const bang of matches) {
      if (seenTags.has(bang.tag)) continue;
      seenTags.add(bang.tag);
      const url = queryAfter
        ? bang.template.replace("{query}", () => encodeURIComponent(queryAfter))
        : bang.homeUrl;
      entries.push(toEntry(bang, queryAfter, url));
      if (entries.length >= 6) break;
    }
  }

  return entries;
}

/**
 * Deterministically filters and ranks Command Bar entries against a search query.
 * Exported as a pure function for Layer 1 unit tests and in-tree xpcshell tests.
 */
export function filterCommandEntries(query, entries, limit = 12) {
  if (!Array.isArray(entries)) return [];
  const cap = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 12;
  const q = String(query || "").trim().toLowerCase();
  if (!q) return entries.slice(0, cap);

  const tokens = q.split(/\s+/).filter(Boolean);
  const scored = [];

  for (let idx = 0; idx < entries.length; idx++) {
    const item = entries[idx];
    if (!item || typeof item !== "object") continue;

    const title = String(item.title || "").toLowerCase();
    const subtitle = String(item.subtitle || "").toLowerCase();
    const section = String(item.section || "").toLowerCase();
    const keywords = String(item.keywords || "").toLowerCase();
    const haystack = `${title} ${subtitle} ${section} ${keywords}`;

    let matchedAll = true;
    for (const tok of tokens) {
      if (!haystack.includes(tok)) {
        matchedAll = false;
        break;
      }
    }
    if (!matchedAll) continue;

    let score = 0;
    if (title === q) score += 1000;
    else if (title.startsWith(q)) score += 500;
    else if (title.includes(q)) score += 120;

    const words = title.split(/[^a-z0-9]+/).filter(Boolean);
    for (const tok of tokens) {
      if (words.some((w) => w.startsWith(tok))) score += 250;
      else if (title.includes(tok)) score += 40;
      else if (subtitle.includes(tok)) score += 15;
      else score += 5;
    }

    scored.push({ item, score, idx });
  }

  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  return scored.slice(0, cap).map((s) => s.item);
}

/**
 * Builds searchable entries for all open tabs (across Spaces), Spaces, and Breeze Actions.
 */
export function buildCommandEntries(win) {
  const entries = [];
  let spaces = [];
  let spacesById = new Map();
  let spacesEnabled = false;

  try {
    spacesEnabled = Boolean(lazy.isSpacesEnabled?.());
    spaces = lazy.loadSpaces?.() || [];
    spacesById = new Map(spaces.map((s) => [s.id, s]));
  } catch {
    spaces = [];
  }

  // 1. Open tabs across all Spaces
  for (const tab of win?.gBrowser?.tabs || []) {
    if (!tab || tab.closing) continue;
    const url = tab.linkedBrowser?.currentURI?.spec || tab.getAttribute?.("breeze-url") || "";
    const host = lazy.normalizeHttpHost?.(url) || url;
    const defaultSid = lazy.DEFAULT_SPACE_ID || "00000000-0000-0000-0000-000000000001";
    const sid = spacesEnabled ? lazy.getTabSpaceId?.(win, tab, defaultSid) || defaultSid : defaultSid;
    const space = spacesById.get(sid) || null;
    const sleeping =
      !tab.linkedPanel ||
      tab.hasAttribute?.("pending") ||
      tab.getAttribute?.("breeze-sleeping") === "true";

    const title = tab.label || host || "New Tab";
    const subParts = [host || url || "Tab"];
    if (spacesEnabled && space) subParts.push(space.name);
    if (sleeping) subParts.push("Sleeping");

    entries.push({
      id: `tab:${entries.length}`,
      section: "Tabs",
      title,
      subtitle: subParts.join(" · "),
      keywords: `tab ${url} ${space?.name || ""} ${sleeping ? "sleeping discarded" : "active"}`,
      badge: sleeping ? "Sleeping" : spacesEnabled && space ? space.name : "Tab",
      accent: spacesEnabled && space ? lazy.getSpaceAccentHex?.(space) || "" : "",
      run: (targetWin) => {
        // Select target tab BEFORE switchSpace so departing tab from old Space is hidden cleanly (no Space tab-bleed)
        if (targetWin?.gBrowser) {
          if (tab.hidden && typeof targetWin.gBrowser.showTab === "function") {
            targetWin.gBrowser.showTab(tab);
          }
          targetWin.gBrowser.selectedTab = tab;
        }
        if (spacesEnabled && sid) {
          try {
            lazy.switchSpace?.(targetWin, sid, { preserveSelectedTab: true });
          } catch {
            // ignore
          }
        }
        tab.linkedBrowser?.focus?.();
      },
    });
  }

  // 2. Spaces
  if (spacesEnabled) {
    for (const space of spaces) {
      entries.push({
        id: `space:${space.id}`,
        section: "Spaces",
        title: `Switch to Space: ${space.name}`,
        subtitle: space.sharesSignIns ? "Shared session Space" : "Isolated container Space",
        keywords: `space workspace switch ${space.name}`,
        badge: "Space",
        accent: lazy.getSpaceAccentHex?.(space) || "",
        run: (targetWin) => lazy.switchSpace?.(targetWin, space.id),
      });
    }
  }

  // 2b. Archived (auto-closed) Tabs — searchable & 1-click restorable from unified modal
  try {
    const archived = lazy.loadArchivedTabs?.() || [];
    for (const item of archived.slice(0, 10)) {
      entries.push({
        id: `archive:${item.url}`,
        section: "Archived",
        title: `Restore: ${item.title || item.host}`,
        subtitle: item.url,
        keywords: `archive closed restore ${item.title} ${item.host} ${item.url}`,
        badge: "Archived",
        accent: "",
        run: (targetWin) => lazy.restoreArchivedTab?.(targetWin, item.url),
      });
    }
  } catch {
    // ignore if archive module unavailable in minimal unit mocks
  }

  // 3. Built-in Breeze Actions
  const actions = [
    {
      id: "action:dusk",
      title: "Toggle Dusk Darkening on Current Site",
      subtitle: "Smart per-site darkening",
      keywords: "dusk dark mode night",
      badge: "Ctrl+Shift+D",
      run: (w) => Promise.resolve(lazy.toggleDuskForTab?.(w)).catch(() => {}),
    },
    {
      id: "action:curtain-pick",
      title: "Hide Element on Page (Curtain)",
      subtitle: "Launch interactive element zapper",
      keywords: "curtain zapper hide ad cookie",
      badge: "Ctrl+Shift+H",
      run: (w) => lazy.startElementPicker?.(w),
    },
    {
      id: "action:curtain-unveil",
      title: "Manage Hidden Elements (Unveil)",
      subtitle: "Inspect or restore veiled selectors",
      keywords: "curtain unveil restore",
      badge: "Ctrl+Shift+U",
      run: (w) => lazy.toggleUnveilPanel?.(w),
    },
    {
      id: "action:shield",
      title: "Pause / Resume Privacy Shield on Site",
      subtitle: "Toggle ETP allowlist for current host",
      keywords: "shield privacy etp tracker pause",
      badge: "Alt+Shift+S",
      run: (w) => lazy.toggleShieldForTab?.(w),
    },
    {
      id: "action:split",
      title: "Split Current Tab",
      subtitle: "Open side-by-side Split View",
      keywords: "split view tile pane",
      badge: "Ctrl+Alt+N",
      run: (w) => lazy.splitCurrentTab?.(w),
    },
    {
      id: "action:reader",
      title: "Toggle Reading Mode",
      subtitle: "Clean article reader view",
      keywords: "reader mode article",
      badge: "Alt+R",
      run: (w) => lazy.toggleReaderMode?.(w),
    },
    {
      id: "action:sidebar-fold",
      title: "Toggle Sidebar Fold",
      subtitle: "Collapse or expand sidebar launcher",
      keywords: "sidebar fold collapse hide",
      badge: "Ctrl+B",
      run: (w) => lazy.toggleSidebarFold?.(w),
    },
    {
      id: "action:top-strip",
      title: "Switch Sidebar / Top Tab Strip",
      subtitle: "Toggle vertical sidebar vs horizontal tab strip",
      keywords: "layout vertical top strip",
      badge: "Ctrl+Alt+S",
      run: (w) => lazy.toggleSidebarVsTopStrip?.(w),
    },
    {
      id: "action:floating-sidebar",
      title: "Toggle Floating Auto-Hide Sidebar",
      subtitle: "Expand sidebar on hover",
      keywords: "floating compact auto hide sidebar",
      badge: "Ctrl+Shift+E",
      run: () => lazy.toggleFloatingSidebar?.(),
    },
    {
      id: "action:compact-mode",
      title: "Toggle Compact Mode",
      subtitle: "Auto-hide top toolbar and float sidebar",
      keywords: "compact zen floating sidebar",
      badge: "Layout",
      run: (w) => lazy.toggleCompactToolbar?.(w),
    },
    {
      id: "action:sidebar-width",
      title: "Cycle Sidebar Width",
      subtitle: "Switch sidebar preset between S, M, and L",
      keywords: "sidebar width s m l resize",
      badge: "Layout",
      run: (w) => lazy.cycleSidebarWidthPreset?.(w),
    },
    {
      id: "action:downloads",
      title: "Downloads",
      subtitle: "View recent downloads (about:downloads)",
      keywords: "downloads files",
      badge: "Ctrl+J",
      run: (w) => {
        if (typeof w?.BrowserCommands?.downloadsUI === "function") {
          w.BrowserCommands.downloadsUI();
        } else {
          w?.openTrustedLinkIn?.("about:downloads", "tab");
        }
      },
    },
    {
      id: "action:addons",
      title: "Extensions & Add-ons",
      subtitle: "Manage extensions, plugins, and themes",
      keywords: "extensions addons plugins themes",
      badge: "Ctrl+Shift+A",
      run: (w) => {
        if (typeof w?.BrowserAddonUI?.openAddonsMgr === "function") {
          w.BrowserAddonUI.openAddonsMgr();
        } else {
          w?.openTrustedLinkIn?.("about:addons", "tab");
        }
      },
    },
    {
      id: "action:bookmarks",
      title: "Bookmarks Library",
      subtitle: "Open all bookmarks organizer",
      keywords: "bookmarks library",
      badge: "Ctrl+Shift+O",
      run: (w) => w?.PlacesCommandHook?.showPlacesOrganizer?.("AllBookmarks"),
    },
    {
      id: "action:history",
      title: "History",
      subtitle: "Browse recent history",
      keywords: "history recent",
      badge: "Ctrl+H",
      run: (w) => w?.PlacesCommandHook?.showPlacesOrganizer?.("History"),
    },
    {
      id: "action:private-window",
      title: "New Private Window",
      subtitle: "Open an incognito browsing window",
      keywords: "private incognito window",
      badge: "Ctrl+Shift+P",
      run: (w) => w?.OpenBrowserWindow?.({ private: true }),
    },
    {
      id: "action:clear-data",
      title: "Clear Browsing Data",
      subtitle: "Clear history, cookies, and cache",
      keywords: "clear history cookies cache sanitize",
      badge: "Privacy",
      run: (w) => Promise.resolve(lazy.Sanitizer?.showUI?.(w)).catch(() => {}),
    },
    {
      id: "action:keep-awake",
      title: "Keep Current Site Awake (Exempt from Sleep)",
      subtitle: "Protect active site from background discard",
      keywords: "sleep awake host exempt ram",
      badge: "Alt+K",
      run: (w) => lazy.toggleKeepAwakeForTab?.(w),
    },
    {
      id: "action:sleep-sweep",
      title: "Sleep Idle Background Tabs Now",
      subtitle: "Run immediate Tab Sleep sweep",
      keywords: "sleep discard ram free memory sweep",
      badge: "Tab Sleep",
      run: (w) => lazy.sweepWindowTabs?.(w, { nowMs: Date.now() }),
    },
    {
      id: "action:settings",
      title: "Open Breeze Settings",
      subtitle: "Themes, Spaces, Tab Sleep, Shield & Shortcuts",
      keywords: "settings preferences options config",
      badge: "Ctrl+,",
      run: (w) => lazy.openBreezePreferences?.(w),
    },
    {
      id: "action:passwords",
      title: "Open Passwords Manager",
      subtitle: "View saved logins (about:logins)",
      keywords: "passwords logins credentials vault",
      badge: "Ctrl+Alt+L",
      run: (w) => {
        if (typeof w?.switchToTabHavingURI === "function") {
          w.switchToTabHavingURI("about:logins", true);
        } else if (w?.gBrowser?.addTrustedTab) {
          const t = w.gBrowser.addTrustedTab("about:logins");
          w.gBrowser.selectedTab = t;
        }
      },
    },
  ];

  for (const act of actions) {
    entries.push({ ...act, section: "Actions" });
  }

  return entries;
}

export function closeCommandBar(win) {
  const prev = commandBarControllers.get(win);
  if (prev) {
    prev.ac.abort();
    commandBarControllers.delete(win);
  }
  try {
    win?.document?.getElementById("breeze-command-backdrop")?.remove();
  } catch {
    // ignore
  }
}

export function openCommandBar(win) {
  const doc = win?.document;
  if (!doc?.documentElement) return false;

  try {
    lazy.closeFloatingUrlBar?.(win);
  } catch {
    // ignore
  }
  closeCommandBar(win);

  const ac = new AbortController();
  const allEntries = buildCommandEntries(win);
  const computeFiltered = (rawQuery) => {
    const bangEntries = buildBangCommandEntries(rawQuery);
    const baseMatches = filterCommandEntries(rawQuery, allEntries, 14);
    if (bangEntries.length === 0) return baseMatches;
    return [...bangEntries, ...baseMatches].slice(0, 14);
  };
  let filtered = computeFiltered("");
  let selectedIdx = 0;

  const backdrop = doc.createElement("div");
  backdrop.id = "breeze-command-backdrop";
  backdrop.className = "breeze-command-backdrop";

  const dialog = doc.createElement("div");
  dialog.id = "breeze-command-bar";
  dialog.className = "breeze-command-bar";
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-label", formatBreezeString("breeze-cmd-title"));

  const inputWrap = doc.createElement("div");
  inputWrap.className = "breeze-cmd-head";

  const input = doc.createElement("input");
  input.id = "breeze-command-input";
  input.className = "breeze-cmd-input";
  input.type = "search";
  input.setAttribute("placeholder", formatBreezeString("breeze-cmd-placeholder"));
  input.setAttribute("aria-label", "Search open tabs, Spaces, and Breeze actions");
  input.setAttribute("autocomplete", "off");
  inputWrap.appendChild(input);

  const hint = doc.createElement("kbd");
  hint.className = "breeze-cmd-esc";
  hint.textContent = formatBreezeString("breeze-cmd-esc");
  inputWrap.appendChild(hint);

  const list = doc.createElement("div");
  list.id = "breeze-command-list";
  list.className = "breeze-cmd-list";
  list.setAttribute("role", "listbox");

  dialog.appendChild(inputWrap);
  dialog.appendChild(list);
  backdrop.appendChild(dialog);
  doc.documentElement.appendChild(backdrop);

  const runSelected = (idx = selectedIdx, opts = {}) => {
    const entry = filtered[idx];
    if (!entry) return false;
    closeCommandBar(win);
    try {
      entry.run?.(win, opts);
    } catch {
      // keep chrome responsive
    }
    return true;
  };

  const renderRows = () => {
    const nodes = [];
    if (filtered.length === 0) {
      const empty = doc.createElement("div");
      empty.className = "breeze-cmd-empty";
      empty.textContent = formatBreezeString("breeze-cmd-empty");
      nodes.push(empty);
    } else {
      filtered.forEach((entry, idx) => {
        const row = doc.createElement("button");
        row.type = "button";
        row.className = "breeze-cmd-row";
        row.setAttribute("role", "option");
        row.setAttribute("data-index", String(idx));
        row.setAttribute("data-entry-id", entry.id);
        row.setAttribute("aria-selected", idx === selectedIdx ? "true" : "false");

        const main = doc.createElement("div");
        main.className = "breeze-cmd-main";

        if (entry.accent) {
          const pip = doc.createElement("span");
          pip.className = "breeze-cmd-pip";
          pip.style.backgroundColor = entry.accent;
          main.appendChild(pip);
        }

        const copy = doc.createElement("div");
        copy.className = "breeze-cmd-copy";

        const titleEl = doc.createElement("div");
        titleEl.className = "breeze-cmd-title";
        titleEl.textContent = entry.title;
        copy.appendChild(titleEl);

        if (entry.subtitle) {
          const subEl = doc.createElement("div");
          subEl.className = "breeze-cmd-sub";
          subEl.textContent = entry.subtitle;
          copy.appendChild(subEl);
        }

        main.appendChild(copy);
        row.appendChild(main);

        if (entry.badge) {
          const badgeEl = doc.createElement("span");
          badgeEl.className = "breeze-cmd-badge";
          badgeEl.textContent = entry.badge;
          row.appendChild(badgeEl);
        }

        nodes.push(row);
      });
    }
    list.replaceChildren(...nodes);
  };

  renderRows();

  input.addEventListener(
    "input",
    () => {
      filtered = computeFiltered(input.value);
      selectedIdx = 0;
      renderRows();
    },
    { signal: ac.signal }
  );

  list.addEventListener(
    "click",
    (ev) => {
      const row = ev.target?.closest?.(".breeze-cmd-row");
      if (!row) return;
      const idx = Number.parseInt(row.getAttribute("data-index") || "0", 10);
      runSelected(Number.isFinite(idx) ? idx : 0);
    },
    { signal: ac.signal }
  );

  backdrop.addEventListener(
    "mousedown",
    (ev) => {
      if (!dialog.contains(ev.target)) {
        closeCommandBar(win);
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
        ev.stopImmediatePropagation();
        closeCommandBar(win);
        return;
      }
      if (ev.key === "ArrowDown" && filtered.length > 0) {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        const prevRow = list.querySelector('[aria-selected="true"]');
        prevRow?.setAttribute?.("aria-selected", "false");
        selectedIdx = (selectedIdx + 1) % filtered.length;
        const nextRow = list.querySelector(`.breeze-cmd-row[data-index="${selectedIdx}"]`);
        if (nextRow) {
          nextRow.setAttribute("aria-selected", "true");
          nextRow.scrollIntoView?.({ block: "nearest" });
        } else {
          renderRows();
        }
        return;
      }
      if (ev.key === "ArrowUp" && filtered.length > 0) {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        const prevRow = list.querySelector('[aria-selected="true"]');
        prevRow?.setAttribute?.("aria-selected", "false");
        selectedIdx = (selectedIdx - 1 + filtered.length) % filtered.length;
        const nextRow = list.querySelector(`.breeze-cmd-row[data-index="${selectedIdx}"]`);
        if (nextRow) {
          nextRow.setAttribute("aria-selected", "true");
          nextRow.scrollIntoView?.({ block: "nearest" });
        } else {
          renderRows();
        }
        return;
      }
      if (ev.key === "Enter" && filtered.length > 0) {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        runSelected(selectedIdx, {
          inNewTab: Boolean(ev.ctrlKey || ev.metaKey || ev.shiftKey),
        });
      }
    },
    { capture: true, signal: ac.signal }
  );

  win.addEventListener("unload", () => closeCommandBar(win), { once: true, signal: ac.signal });
  commandBarControllers.set(win, { ac, backdrop });

  attachFocusTrap(dialog, { win, signal: ac.signal, initialFocus: input });
  return true;
}

export function toggleCommandBar(win) {
  if (win?.document?.getElementById("breeze-command-bar")) {
    closeCommandBar(win);
    return false;
  }
  return openCommandBar(win);
}

/**
 * Registers the native Firefox 162 UrlbarProvider so URLs, search, !bangs,
 * open tabs, Spaces, Archived Tabs, and Breeze commands all live in ONE
 * unified floating modal (`#urlbar`).
 *
 * - Typing `>` enters full Command / Space / Tab / Archive mode.
 * - Normal typing (`>= 2` chars, not URL/bang) quietly surfaces up to 2
 *   strong matching Breeze Spaces or Actions alongside native Firefox results.
 */
export function registerBreezeUrlbarProvider() {
  if (registeredUrlbarProvider) return true;
  let BaseProvider;
  let ManagerClass;
  let ResultClass;
  let Shared;
  try {
    BaseProvider = urlbarLazy.UrlbarProvider;
    ManagerClass = urlbarLazy.ProvidersManager;
    ResultClass = urlbarLazy.UrlbarResult;
    Shared = urlbarLazy.UrlbarShared;
  } catch {
    return false;
  }
  const manager =
    typeof ManagerClass?.getInstanceForSap === "function"
      ? ManagerClass.getInstanceForSap("urlbar")
      : ManagerClass;
  if (!BaseProvider || !manager || !ResultClass || !Shared) {
    return false;
  }

  const pendingRuns = new Map();

  class BreezeUnifiedUrlbarProvider extends BaseProvider {
    get name() {
      return "BreezeUnifiedCommands";
    }

    get type() {
      return Shared.PROVIDER_TYPE.PROFILE;
    }

    async isActive(queryContext) {
      if (queryContext?.searchMode?.source === Shared.RESULT_SOURCE.ACTIONS) {
        return true;
      }
      const raw = String(queryContext?.searchString || "");
      const trimmed = raw.trim();
      if (!trimmed) return false;
      if (trimmed.startsWith(">")) return true;
      if (trimmed.length < 2) return false;
      if (
        trimmed.startsWith("!") ||
        /^(?:https?:\/\/|about:|file:|moz-extension:|www\.)/i.test(trimmed)
      ) {
        return false;
      }
      return true;
    }

    async startQuery(queryContext, addCallback, controller) {
      const inActionsMode = queryContext?.searchMode?.source === Shared.RESULT_SOURCE.ACTIONS;
      const raw = String(queryContext?.searchString || "").trim();
      const win =
        controller?.browserWindow ||
        (typeof Services !== "undefined"
          ? Services.wm?.getMostRecentWindow?.("navigator:browser")
          : null);
      if (!win) return;

      const isCommandMode = inActionsMode || raw.startsWith(">");
      const subQuery = raw.startsWith(">") ? raw.slice(1).trim() : raw;
      const allEntries = buildCommandEntries(win);

      let matches;
      if (isCommandMode) {
        matches = filterCommandEntries(subQuery, allEntries, 8);
      } else {
        const spaceAndActionEntries = allEntries.filter(
          (e) => e.section === "Spaces" || e.section === "Actions"
        );
        const low = subQuery.toLowerCase();
        matches = filterCommandEntries(subQuery, spaceAndActionEntries, 6)
          .filter((e) => {
            const titleLow = String(e.title || "").toLowerCase();
            const kwLow = String(e.keywords || "").toLowerCase();
            return (
              titleLow.includes(low) ||
              kwLow.split(/\s+/).some((w) => w.startsWith(low))
            );
          })
          .slice(0, 2);
      }

      if (!matches.length) return;
      pendingRuns.clear();

      matches.forEach((entry, idx) => {
        const runKey = `${entry.id}:${idx}`;
        pendingRuns.set(runKey, entry);
        const result = new ResultClass({
          type: Shared.RESULT_TYPE.DYNAMIC,
          source: inActionsMode ? Shared.RESULT_SOURCE.ACTIONS : Shared.RESULT_SOURCE.OTHER_LOCAL,
          suggestedIndex: isCommandMode ? idx : 1 + idx,
          payload: {
            dynamicType: "breezeCommand",
            runKey,
            title: entry.title || "",
            subtitle: entry.subtitle || "",
            badge: entry.badge || entry.section || "",
            accent: entry.accent || "",
          },
        });
        addCallback(this, result);
      });
    }

    getViewTemplate() {
      return {
        children: [
          {
            tag: "span",
            classList: ["breeze-urlbar-cmd-row"],
            children: [
              {
                name: "pip",
                tag: "span",
                classList: ["breeze-urlbar-cmd-pip"],
              },
              {
                tag: "span",
                classList: ["breeze-urlbar-cmd-copy"],
                children: [
                  { name: "title", tag: "span", classList: ["breeze-urlbar-cmd-title"] },
                  { name: "subtitle", tag: "span", classList: ["breeze-urlbar-cmd-sub"] },
                ],
              },
              {
                name: "badge",
                tag: "span",
                classList: ["breeze-urlbar-cmd-badge"],
              },
            ],
          },
        ],
      };
    }

    getViewUpdate(result) {
      const p = result?.payload || {};
      return {
        pip: {
          style: {
            display: p.accent ? "inline-block" : "none",
            backgroundColor: p.accent || "transparent",
          },
        },
        title: { textContent: p.title || "" },
        subtitle: { textContent: p.subtitle || "" },
        badge: {
          textContent: p.badge || "",
          style: { display: p.badge ? "inline-flex" : "none" },
        },
      };
    }

    onEngagement(_queryContext, controller, details) {
      const runKey = details?.result?.payload?.runKey;
      const entry = runKey ? pendingRuns.get(runKey) : null;
      const win =
        controller?.browserWindow ||
        (typeof Services !== "undefined"
          ? Services.wm?.getMostRecentWindow?.("navigator:browser")
          : null);
      if (entry && win) {
        try {
          lazy.closeFloatingUrlBar?.(win);
        } catch {
          // ignore
        }
        try {
          entry.run?.(win);
        } catch {
          // keep chrome responsive
        }
      }
    }
  }

  try {
    const provider = new BreezeUnifiedUrlbarProvider();
    manager.registerProvider(provider);
    registeredUrlbarProvider = provider;
    return true;
  } catch {
    return false;
  }
}

export function unregisterBreezeUrlbarProvider() {
  if (!registeredUrlbarProvider) return;
  try {
    const ManagerClass = urlbarLazy.ProvidersManager;
    const manager =
      typeof ManagerClass?.getInstanceForSap === "function"
        ? ManagerClass.getInstanceForSap("urlbar")
        : ManagerClass;
    manager?.unregisterProvider?.(registeredUrlbarProvider);
  } catch {
    // ignore
  }
  registeredUrlbarProvider = null;
}

/**
 * Opens the single unified floating modal in Command (`> `) mode when native
 * `#urlbar` + `BreezeUnifiedCommands` provider is active, falling back cleanly
 * to the standalone Command Bar in minimal unit harnesses.
 */
export function toggleUnifiedCommandModal(win) {
  if (!win) return false;
  if (registeredUrlbarProvider && win.gURLBar && typeof lazy.openFloatingUrlBar === "function") {
    const curVal = String(win.gURLBar.value || "").trim();
    if (lazy.isFloatingUrlBarOpen?.(win) && curVal.startsWith(">")) {
      lazy.closeFloatingUrlBar?.(win);
      return false;
    }
    return lazy.openFloatingUrlBar(win, {
      initialValue: "> ",
      skipSelect: true,
    });
  }
  return toggleCommandBar(win);
}
