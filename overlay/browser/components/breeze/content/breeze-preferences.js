/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Breeze Native Settings Controller (chrome://breeze/content/breeze-preferences.xhtml)
 *
 * Security & Anti-Zen Guarantees:
 *  - ZERO innerHTML / outerHTML — all DOM elements constructed with safe DOM APIs.
 *  - Zero polling; updates reactively on user actions and pref notifications.
 *  - Per-render AbortControllers (`navAc`, `sectionAc`) prevent detached DOM listener retention.
 */

const SVG_NS = "http://www.w3.org/2000/svg";

function importBreezeModule(filename) {
  const bases = ["resource:///modules/breeze/", "resource://breeze-overlay/"];
  for (const base of bases) {
    try {
      return ChromeUtils.importESModule(`${base}${filename}`);
    } catch {
      // try fallback mapping
    }
  }
  throw new Error(`Unable to load Breeze module: ${filename}`);
}

const ThemesMod = importBreezeModule("BreezeThemes.sys.mjs");
const LayoutMod = importBreezeModule("BreezeLayout.sys.mjs");
const SpacesMod = importBreezeModule("BreezeSpaces.sys.mjs");
const SleepMod = importBreezeModule("BreezeTabSleep.sys.mjs");
const ShieldMod = importBreezeModule("BreezeShield.sys.mjs");
const CurtainMod = importBreezeModule("BreezeCurtainParent.sys.mjs");
const DuskMod = importBreezeModule("BreezeDuskParent.sys.mjs");
const ShortcutsMod = importBreezeModule("BreezeShortcuts.sys.mjs");
const OnboardingMod = importBreezeModule("BreezeOnboarding.sys.mjs");
const ArchiveMod = importBreezeModule("BreezeTabArchive.sys.mjs");
const UpdaterMod = importBreezeModule("BreezeUpdater.sys.mjs");
const BangsMod = importBreezeModule("BreezeBangs.sys.mjs");

const CATEGORIES = [
  {
    id: "appearance",
    label: "Appearance",
    title: "Appearance & Layout",
    subtitle: "Solid-surface palettes, crisp geometry, and zero-blur WebRender chrome.",
    icon: ["M8 2.2a5.8 5.8 0 1 0 5.8 5.8A4.2 4.2 0 0 1 8 2.2z"],
  },
  {
    id: "spaces",
    label: "Spaces",
    title: "Spaces & Containers",
    subtitle: "Organize tabs into isolated Firefox Container workspaces.",
    icon: ["M2.5 3.5h4.5v4.5H2.5z", "M9 3.5h4.5v4.5H9z", "M2.5 10h4.5v4.5H2.5z", "M9 10h4.5v4.5H9z"],
  },
  {
    id: "sleep",
    label: "Tab Sleep",
    title: "Tab Sleep & Memory",
    subtitle: "Reclaim RAM from inactive tabs natively via Gecko tab discarding.",
    icon: ["M11.5 9.8A4.8 4.8 0 1 1 6.2 4.5a3.7 3.7 0 0 0 5.3 5.3z"],
  },
  {
    id: "shield",
    label: "Privacy Shield",
    title: "Breeze Shield & Privacy",
    subtitle: "Native Enhanced Tracking Protection Strict, query stripping, GPC, and HTTPS-Only.",
    icon: ["M8 2.2L13 4.2v3.7c0 3.1-2.1 5.1-5 6.1-2.9-1-5-3-5-6.1V4.2L8 2.2z"],
  },
  {
    id: "tools",
    label: "Dusk & Curtain",
    title: "Dusk Darkener & Element Curtain",
    subtitle: "Per-site smart darkening and persisted CSS element zaps.",
    icon: ["M2.5 8h11", "M8 2.5v11", "M4.5 4.5l7 7"],
  },
  {
    id: "shortcuts",
    label: "Shortcuts",
    title: "Keyboard Shortcuts",
    subtitle: "Customizable zero-conflict ergonomics across navigation, Spaces, Shield, Dusk, and Curtain.",
    icon: ["M2.2 4.5h11.6v7H2.2z", "M4.5 7h1", "M7.5 7h1", "M10.5 7h1", "M5.5 9.5h5"],
  },
];

let activeCategory = "appearance";
let capturingCommandId = null;
let statusTimer = null;
const pageAc = new AbortController();
let navAc = new AbortController();
let sectionAc = new AbortController();

function getTopChromeWin() {
  try {
    return window.browsingContext?.topChromeWindow || null;
  } catch {
    return null;
  }
}

function flashSaved(msg = "Saved") {
  const pill = document.getElementById("settings-status-pill");
  if (!pill) return;
  pill.textContent = msg;
  pill.classList.add("visible");
  if (statusTimer) clearTimeout(statusTimer);
  statusTimer = setTimeout(() => pill.classList.remove("visible"), 1400);
}

function el(tag, attrs = {}, text = null) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined) continue;
    if (k === "class") node.className = v;
    else if (k === "checked") node.checked = Boolean(v);
    else if (k === "disabled") node.disabled = Boolean(v);
    else node.setAttribute(k, String(v));
  }
  if (text !== null) node.textContent = text;
  return node;
}

function buildSvg(paths) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "15");
  svg.setAttribute("height", "15");
  svg.setAttribute("aria-hidden", "true");
  for (const d of paths) {
    const p = document.createElementNS(SVG_NS, "path");
    p.setAttribute("d", d);
    p.setAttribute("fill", "none");
    p.setAttribute("stroke", "currentColor");
    p.setAttribute("stroke-width", "1.45");
    p.setAttribute("stroke-linecap", "round");
    p.setAttribute("stroke-linejoin", "round");
    svg.appendChild(p);
  }
  return svg;
}

function syncSettingsTheme() {
  const themeId = Services.prefs.getStringPref("breeze.theme.id", ThemesMod.DEFAULT_THEME_ID);
  const look = Services.prefs.getStringPref("breeze.theme.look", "dark");
  const systemDark = window.matchMedia?.("(prefers-color-scheme: dark)")?.matches ?? true;
  const resolved = ThemesMod.resolveThemeTokens(themeId, look, systemDark);
  const props = ThemesMod.buildThemeCssProperties(resolved);
  const root = document.documentElement;
  root.setAttribute("breeze-theme", resolved.id);
  root.setAttribute("breeze-look", resolved.look);
  root.setAttribute(
    "breeze-reduce-animations",
    Services.prefs.getBoolPref("breeze.ui.reduceAnimations", false) ? "true" : "false"
  );
  for (const [key, val] of Object.entries(props)) {
    root.style.setProperty(key, val);
  }
}

function buildToggleRow(title, desc, checked, onChange, testId = null) {
  const row = el("div", { class: "setting-row" });
  const copy = el("div", { class: "setting-copy" });
  copy.appendChild(el("span", { class: "setting-label" }, title));
  copy.appendChild(el("span", { class: "setting-desc" }, desc));

  const toggle = el("input", {
    type: "checkbox",
    class: "switch",
    checked,
    "aria-label": title,
    ...(testId ? { id: testId } : {}),
  });
  toggle.addEventListener(
    "change",
    () => {
      onChange(toggle.checked);
      flashSaved();
    },
    { signal: sectionAc.signal }
  );

  row.appendChild(copy);
  row.appendChild(toggle);
  return row;
}

function buildSegmentedRow(title, desc, options, activeVal, onSelect) {
  const row = el("div", { class: "setting-row" });
  const copy = el("div", { class: "setting-copy" });
  copy.appendChild(el("span", { class: "setting-label" }, title));
  copy.appendChild(el("span", { class: "setting-desc" }, desc));

  const seg = el("div", { class: "segmented", role: "radiogroup", "aria-label": title });
  for (const opt of options) {
    const btn = el(
      "button",
      {
        type: "button",
        class: opt.value === activeVal ? "seg-btn active" : "seg-btn",
        "data-value": opt.value,
      },
      opt.label
    );
    btn.addEventListener(
      "click",
      () => {
        onSelect(opt.value);
        flashSaved();
        renderActiveSection();
      },
      { signal: sectionAc.signal }
    );
    seg.appendChild(btn);
  }
  row.appendChild(copy);
  row.appendChild(seg);
  return row;
}

function formatKeyEventAsCombo(ev) {
  const raw = String(ev.key || "");
  if (["Control", "Shift", "Alt", "Meta", "Super"].includes(raw)) return null;
  let keyPart = "";
  const isFn = /^F([1-9]|1[0-9]|2[0-4])$/i.test(raw);
  if (isFn) {
    keyPart = raw.toUpperCase();
  } else if (raw === "ArrowLeft") keyPart = "Left";
  else if (raw === "ArrowRight") keyPart = "Right";
  else if (raw === "ArrowUp") keyPart = "Up";
  else if (raw === "ArrowDown") keyPart = "Down";
  else if (raw === "PageUp") keyPart = "PageUp";
  else if (raw === "PageDown") keyPart = "PageDown";
  else if (raw === "Delete") keyPart = "Delete";
  else if (raw.length === 1) {
    keyPart = raw === " " ? "Space" : raw.toUpperCase();
  } else if (ev.code?.startsWith("Key") && ev.code.length === 4) {
    keyPart = ev.code.slice(3).toUpperCase();
  } else if (ev.code?.startsWith("Digit") && ev.code.length === 6) {
    keyPart = ev.code.slice(5);
  }
  if (!keyPart) return null;

  const mods = [];
  if (ev.ctrlKey) mods.push("Ctrl");
  if (ev.altKey) mods.push("Alt");
  if (ev.shiftKey) mods.push("Shift");
  if (ev.metaKey) mods.push("Super");
  if (mods.length === 0 && !isFn) return null;
  const candidate = [...mods, keyPart].join("+");
  const parsed = ShortcutsMod.parseShortcutCombo(candidate);
  return parsed ? ShortcutsMod.formatShortcutCombo(parsed) : null;
}

/* ==========================================================================
 * Section Builders
 * ========================================================================== */

function buildAppearanceSection() {
  const wrap = el("div", { class: "settings-sections" });

  // Theme swatches card
  const paletteCard = el("section", { class: "settings-card" });
  paletteCard.appendChild(el("h3", { class: "card-heading" }, "Colour Palette"));

  const currentTheme = Services.prefs.getStringPref("breeze.theme.id", ThemesMod.DEFAULT_THEME_ID);
  const currentLook = Services.prefs.getStringPref("breeze.theme.look", "dark");
  const systemDark = window.matchMedia?.("(prefers-color-scheme: dark)")?.matches ?? true;
  const effectiveLook = currentLook === "light" ? "light" : currentLook === "dark" ? "dark" : systemDark ? "dark" : "light";

  const grid = el("div", { class: "theme-grid", id: "breeze-theme-grid" });
  for (const themeId of ThemesMod.BREEZE_THEME_IDS) {
    const def = ThemesMod.BREEZE_THEMES[themeId];
    const tok = def[effectiveLook];
    const card = el("button", {
      type: "button",
      class: themeId === currentTheme ? "theme-card active" : "theme-card",
      "data-theme-id": themeId,
    });

    const preview = el("div", { class: "theme-preview" });
    const rail = el("div", { class: "theme-preview-rail" });
    rail.style.backgroundColor = tok.sidebarBg;
    const stage = el("div", { class: "theme-preview-stage" });
    stage.style.backgroundColor = tok.ground;
    const dot = el("div", { class: "theme-preview-dot" });
    dot.style.backgroundColor = tok.accent;
    stage.appendChild(dot);
    preview.appendChild(rail);
    preview.appendChild(stage);

    card.appendChild(preview);
    card.appendChild(el("span", { class: "theme-card-name" }, def.name));

    card.addEventListener(
      "click",
      () => {
        Services.prefs.setStringPref("breeze.theme.id", themeId);
        syncSettingsTheme();
        flashSaved(`${def.name} applied`);
        renderActiveSection();
      },
      { signal: sectionAc.signal }
    );
    grid.appendChild(card);
  }
  paletteCard.appendChild(grid);

  paletteCard.appendChild(
    buildSegmentedRow(
      "Look",
      "Syncs chrome and web prefers-color-scheme with zero white new-tab flash.",
      [
        { value: "dark", label: "Dark" },
        { value: "light", label: "Light" },
        { value: "system", label: "System" },
      ],
      currentLook,
      (val) => {
        Services.prefs.setStringPref("breeze.theme.look", val);
        const override = val === "dark" ? 0 : val === "light" ? 1 : 2;
        Services.prefs.setIntPref("layout.css.prefers-color-scheme.content-override", override);
        syncSettingsTheme();
      }
    )
  );
  wrap.appendChild(paletteCard);

  // Layout card
  const layoutCard = el("section", { class: "settings-card" });
  layoutCard.appendChild(el("h3", { class: "card-heading" }, "Chrome & Geometry"));

  layoutCard.appendChild(
    buildToggleRow(
      "Vertical Tab Sidebar",
      "Use native Firefox vertical tabs in the left sidebar (Ctrl+Alt+S).",
      Services.prefs.getBoolPref("sidebar.verticalTabs", true),
      (checked) => {
        const cur = Services.prefs.getBoolPref("sidebar.verticalTabs", true);
        if (checked !== cur) {
          LayoutMod.toggleSidebarVsTopStrip(getTopChromeWin());
        }
      },
      "pref-vertical-tabs"
    )
  );

  layoutCard.appendChild(
    buildToggleRow(
      "Floating Auto-Hide Sidebar",
      "Expand sidebar smoothly on pointer hover (Ctrl+Shift+E).",
      Services.prefs.getStringPref("sidebar.visibility", "always-show") === "expand-on-hover",
      (checked) => {
        const next = checked ? "expand-on-hover" : "always-show";
        Services.prefs.setStringPref("sidebar.visibility", next);
        Services.prefs.setStringPref("breeze.sidebar.lastVisibility", next);
      },
      "pref-floating-sidebar"
    )
  );

  layoutCard.appendChild(
    buildToggleRow(
      "Roomy Tab Spacing",
      "Increase tab row padding slightly for relaxed scanning.",
      Services.prefs.getBoolPref("breeze.ui.roomyTabs", false),
      (checked) => {
        Services.prefs.setBoolPref("breeze.ui.roomyTabs", checked);
      },
      "pref-roomy-tabs"
    )
  );

  layoutCard.appendChild(
    buildToggleRow(
      "Sidebar URL Bar (Single Toolbar)",
      "Embed navigation buttons and the URL pill inside the vertical sidebar, opening a centered floating bar on click.",
      Services.prefs.getBoolPref("breeze.ui.sidebarUrlBar", true),
      (checked) => {
        Services.prefs.setBoolPref("breeze.ui.sidebarUrlBar", checked);
        LayoutMod.syncLayoutAttributes(getTopChromeWin());
      },
      "pref-sidebar-urlbar"
    )
  );

  layoutCard.appendChild(
    buildToggleRow(
      "Compact Zen Mode (Zero-Strip Floating)",
      "Hide the sidebar completely offscreen until you hover the window edge (0px idle strip, Ctrl+Alt+T).",
      Services.prefs.getBoolPref("breeze.ui.compactToolbar", false),
      (checked) => {
        Services.prefs.setBoolPref("breeze.ui.compactToolbar", checked);
        LayoutMod.syncLayoutAttributes(getTopChromeWin());
      },
      "pref-compact-toolbar"
    )
  );

  layoutCard.appendChild(
    buildToggleRow(
      "Top 50 Search !Bangs",
      `Jump straight to Google (!g), YouTube (!yt), GitHub (!gh), MDN (!mdn), Wikipedia (!w) & ${BangsMod.BREEZE_BANGS.length - 5} more in the URL bar and Command Bar.`,
      Services.prefs.getBoolPref("breeze.bangs.enabled", true),
      (checked) => {
        Services.prefs.setBoolPref("breeze.bangs.enabled", checked);
      },
      "pref-bangs-enabled"
    )
  );

  layoutCard.appendChild(
    buildSegmentedRow(
      "Sidebar Width",
      "Fixed width preset for the expanded vertical sidebar.",
      [
        { value: "s", label: "S (190px)" },
        { value: "m", label: "M (240px)" },
        { value: "l", label: "L (300px)" },
      ],
      LayoutMod.normalizeSidebarWidthPreset(Services.prefs.getStringPref("breeze.ui.sidebarWidth", "m")),
      (val) => {
        LayoutMod.setSidebarWidthPreset(val, getTopChromeWin());
      }
    )
  );

  layoutCard.appendChild(
    buildToggleRow(
      "Fold Sidebar to Icon Rail",
      "Collapse the expanded sidebar into a slim icon rail instead of hiding it completely.",
      Services.prefs.getBoolPref("breeze.ui.foldToRail", true),
      (checked) => {
        Services.prefs.setBoolPref("breeze.ui.foldToRail", checked);
      },
      "pref-fold-to-rail"
    )
  );

  layoutCard.appendChild(
    buildToggleRow(
      "Essentials Icon Grid",
      "Display pinned vertical tabs as a compact icon tile grid across all Spaces.",
      Services.prefs.getBoolPref("breeze.ui.essentialsGrid", true),
      (checked) => {
        Services.prefs.setBoolPref("breeze.ui.essentialsGrid", checked);
      },
      "pref-essentials-grid"
    )
  );

  layoutCard.appendChild(
    buildToggleRow(
      "Action Toast Confirmations",
      "Show brief non-animated notifications for Shield, Dusk, Keep Awake, and tab actions.",
      Services.prefs.getBoolPref("breeze.ui.showToasts", true),
      (checked) => {
        Services.prefs.setBoolPref("breeze.ui.showToasts", checked);
      },
      "pref-show-toasts"
    )
  );

  layoutCard.appendChild(
    buildToggleRow(
      "Reduce Animations",
      "Disable all chrome transitions immediately for crisp zero-latency interaction.",
      Services.prefs.getBoolPref("breeze.ui.reduceAnimations", false),
      (checked) => {
        Services.prefs.setBoolPref("breeze.ui.reduceAnimations", checked);
        syncSettingsTheme();
      },
      "pref-reduce-animations"
    )
  );

  layoutCard.appendChild(
    buildToggleRow(
      "Link Peek (Shift+Click)",
      "Preview http/https links in a crisp solid-surface modal before opening a tab.",
      Services.prefs.getBoolPref("breeze.ui.linkPeek", true),
      (checked) => {
        Services.prefs.setBoolPref("breeze.ui.linkPeek", checked);
      },
      "pref-link-peek"
    )
  );

  layoutCard.appendChild(
    buildToggleRow(
      "Alt+Click Split View",
      "Open Alt+Clicked links directly beside the current tab in native Split View.",
      Services.prefs.getBoolPref("breeze.ui.altClickSplit", true),
      (checked) => {
        Services.prefs.setBoolPref("breeze.ui.altClickSplit", checked);
      },
      "pref-alt-click-split"
    )
  );

  layoutCard.appendChild(
    buildToggleRow(
      "Check for Breeze Updates",
      "Periodically check GitHub Releases (once per 24 hours, zero telemetry) for new Breeze builds.",
      Services.prefs.getBoolPref("breeze.updates.checkEnabled", true),
      (checked) => {
        Services.prefs.setBoolPref("breeze.updates.checkEnabled", checked);
      },
      "pref-updates-check"
    )
  );

  const updateRow = el("div", { class: "setting-row" });
  const updateCopy = el("div", { class: "setting-copy" });
  updateCopy.appendChild(el("span", { class: "setting-label" }, "Software Updates"));
  const updateDesc = el(
    "span",
    { class: "setting-desc", id: "pref-update-status-desc" },
    "Check GitHub Releases manually for newer Ubuntu .deb / AppImage releases."
  );
  updateCopy.appendChild(updateDesc);
  const updateBtn = el(
    "button",
    { type: "button", class: "btn-subtle", id: "pref-check-updates-btn" },
    "Check Now"
  );
  updateBtn.addEventListener(
    "click",
    async () => {
      updateBtn.disabled = true;
      updateDesc.textContent = "Checking GitHub Releases…";
      try {
        const res = await UpdaterMod.checkForUpdates({ force: true, ignoreAutomation: true });
        if (!res.ok) {
          updateDesc.textContent = `Update check unavailable (${res.error || "offline"}).`;
        } else if (res.updateAvailable) {
          updateDesc.textContent = `Update available: ${res.latestVersion}`;
          UpdaterMod.showUpdateBanner(getTopChromeWin(), res);
        } else {
          updateDesc.textContent = `Breeze is up to date (${res.currentVersion || "current"}).`;
        }
      } catch {
        updateDesc.textContent = "Update check failed.";
      } finally {
        updateBtn.disabled = false;
      }
    },
    { signal: sectionAc.signal }
  );
  updateRow.appendChild(updateCopy);
  updateRow.appendChild(updateBtn);
  layoutCard.appendChild(updateRow);

  const welcomeRow = el("div", { class: "setting-row" });
  const welcomeCopy = el("div", { class: "setting-copy" });
  welcomeCopy.appendChild(el("span", { class: "setting-label" }, "First-Run Setup"));
  welcomeCopy.appendChild(
    el("span", { class: "setting-desc" }, "Re-open the welcome screen to pick a preset or import browser data.")
  );
  const welcomeBtn = el(
    "button",
    { type: "button", class: "btn-subtle", id: "pref-reopen-welcome-btn" },
    "Open Welcome Screen"
  );
  welcomeBtn.addEventListener(
    "click",
    () => {
      OnboardingMod.openOnboarding(getTopChromeWin());
    },
    { signal: sectionAc.signal }
  );
  welcomeRow.appendChild(welcomeCopy);
  welcomeRow.appendChild(welcomeBtn);
  layoutCard.appendChild(welcomeRow);

  wrap.appendChild(layoutCard);
  return wrap;
}

function buildSpacesSection() {
  const wrap = el("div", { class: "settings-sections" });

  const optCard = el("section", { class: "settings-card" });
  optCard.appendChild(el("h3", { class: "card-heading" }, "Workspace Behaviour"));
  optCard.appendChild(
    buildToggleRow(
      "Enable Breeze Spaces",
      "Group tabs into isolated Firefox Container workspaces with sidebar dock.",
      Services.prefs.getBoolPref("breeze.spaces.enabled", true),
      (checked) => Services.prefs.setBoolPref("breeze.spaces.enabled", checked),
      "pref-spaces-enabled"
    )
  );
  optCard.appendChild(
    buildToggleRow(
      "Space Accent Stripe",
      "Display a subtle 2px solid accent stripe along the sidebar edge for the active Space.",
      Services.prefs.getBoolPref("breeze.spaces.differentiator", true),
      (checked) => Services.prefs.setBoolPref("breeze.spaces.differentiator", checked)
    )
  );
  wrap.appendChild(optCard);

  const listCard = el("section", { class: "settings-card" });
  listCard.appendChild(el("h3", { class: "card-heading" }, "Your Spaces"));

  const spaces = SpacesMod.loadSpaces();
  const listEl = el("div", { class: "item-list", id: "breeze-spaces-list" });
  spaces.forEach((sp, idx) => {
    const row = el("div", { class: "list-row", "data-space-id": sp.id });
    const left = el("div", { class: "list-row-left" });
    const dot = el("span", { class: "space-dot-swatch" });
    dot.style.backgroundColor = SpacesMod.getSpaceAccentHex(sp);
    left.appendChild(dot);
    left.appendChild(el("strong", {}, sp.name));
    left.appendChild(
      el(
        "span",
        { class: "badge-muted" },
        sp.id === SpacesMod.DEFAULT_SPACE_ID
          ? "Default"
          : sp.sharesSignIns
            ? "Shared Sign-ins"
            : "Isolated Container"
      )
    );
    row.appendChild(left);

    const actions = el("div", { class: "space-actions" });
    const upBtn = el(
      "button",
      {
        type: "button",
        class: "btn-mini btn-icon-mini",
        "data-action": "move-space-up",
        "aria-label": `Move ${sp.name} up`,
        disabled: idx === 0,
      },
      "↑"
    );
    upBtn.addEventListener(
      "click",
      () => {
        if (SpacesMod.reorderSpace(sp.id, -1, getTopChromeWin())) {
          flashSaved("Space order updated");
          renderActiveSection();
        }
      },
      { signal: sectionAc.signal }
    );
    actions.appendChild(upBtn);

    const downBtn = el(
      "button",
      {
        type: "button",
        class: "btn-mini btn-icon-mini",
        "data-action": "move-space-down",
        "aria-label": `Move ${sp.name} down`,
        disabled: idx === spaces.length - 1,
      },
      "↓"
    );
    downBtn.addEventListener(
      "click",
      () => {
        if (SpacesMod.reorderSpace(sp.id, 1, getTopChromeWin())) {
          flashSaved("Space order updated");
          renderActiveSection();
        }
      },
      { signal: sectionAc.signal }
    );
    actions.appendChild(downBtn);

    if (sp.id !== SpacesMod.DEFAULT_SPACE_ID) {
      const renameBtn = el("button", { type: "button", class: "btn-mini" }, "Rename");
      renameBtn.addEventListener(
        "click",
        () => {
          const input = el("input", {
            type: "text",
            class: "text-input",
            value: sp.name,
            maxlength: "40",
            "aria-label": `Rename ${sp.name}`,
          });
          const saveBtn = el("button", { type: "button", class: "btn-mini" }, "Save");
          const commitRename = () => {
            const nextName = input.value.trim();
            if (nextName) {
              SpacesMod.updateSpace(getTopChromeWin(), sp.id, { name: nextName });
              flashSaved(`Renamed to ${nextName}`);
            }
            renderActiveSection();
          };
          saveBtn.addEventListener("click", commitRename, { signal: sectionAc.signal });
          input.addEventListener(
            "keydown",
            (ev) => {
              if (ev.key === "Enter") {
                ev.preventDefault();
                commitRename();
              } else if (ev.key === "Escape") {
                renderActiveSection();
              }
            },
            { signal: sectionAc.signal }
          );
          left.replaceChildren(dot, input);
          actions.replaceChildren(saveBtn);
          input.focus();
          input.select();
        },
        { signal: sectionAc.signal }
      );
      actions.appendChild(renameBtn);

      const delBtn = el("button", { type: "button", class: "btn-danger" }, "Delete");
      delBtn.addEventListener(
        "click",
        () => {
          if (SpacesMod.deleteSpace(sp.id, getTopChromeWin())) {
            flashSaved(`Removed ${sp.name}`);
            renderActiveSection();
          }
        },
        { signal: sectionAc.signal }
      );
      actions.appendChild(delBtn);
    }
    row.appendChild(actions);
    listEl.appendChild(row);
  });
  listCard.appendChild(listEl);

  const form = el("form", { class: "inline-form", id: "breeze-add-space-form" });
  const nameInput = el("input", {
    type: "text",
    class: "text-input",
    id: "space-name-input",
    placeholder: "New Space name (e.g. Work)",
    maxlength: "40",
  });
  const colourSelect = el("select", { class: "select-input", id: "space-colour-select", "aria-label": "Space colour" });
  const colourNames = ["Slate", "Ocean Blue", "Emerald", "Amber", "Coral", "Iris"];
  colourNames.forEach((label, idx) => {
    colourSelect.appendChild(el("option", { value: String(idx) }, label));
  });
  colourSelect.value = "1";

  const sharedLabel = el("label", { class: "inline-check" });
  const sharedCheck = el("input", { type: "checkbox", id: "space-shared-check" });
  sharedLabel.appendChild(sharedCheck);
  sharedLabel.appendChild(el("span", {}, "Share sign-ins"));

  const addBtn = el("button", { type: "submit", class: "btn-primary" }, "Add Space");
  form.appendChild(nameInput);
  form.appendChild(colourSelect);
  form.appendChild(sharedLabel);
  form.appendChild(addBtn);
  form.addEventListener(
    "submit",
    (ev) => {
      ev.preventDefault();
      const name = nameInput.value.trim();
      if (!name) return;
      const parsed = Number.parseInt(colourSelect.value, 10);
      const colour = Number.isNaN(parsed) ? 1 : parsed;
      const sharesSignIns = Boolean(sharedCheck.checked);
      const res = SpacesMod.createSpaceRecord(SpacesMod.loadSpaces(), {
        name,
        colour,
        sharesSignIns,
      });
      SpacesMod.saveSpaces(res.list);
      flashSaved(`Created ${res.space.name}`);
      renderActiveSection();
    },
    { signal: sectionAc.signal }
  );
  listCard.appendChild(form);
  wrap.appendChild(listCard);
  return wrap;
}

function buildSleepSection() {
  const wrap = el("div", { class: "settings-sections" });
  const card = el("section", { class: "settings-card" });
  card.appendChild(el("h3", { class: "card-heading" }, "Memory Saver"));

  const pace = Services.prefs.getStringPref("breeze.sleep.pace", "normal");
  card.appendChild(
    buildSegmentedRow(
      "Sleep Pace",
      "Discard inactive background tabs to free RAM while keeping audio, PiP, and Split View awake.",
      [
        { value: "never", label: "Never" },
        { value: "sooner", label: "10 min" },
        { value: "normal", label: "30 min" },
        { value: "later", label: "2 hours" },
      ],
      pace,
      (val) => Services.prefs.setStringPref("breeze.sleep.pace", val)
    )
  );

  card.appendChild(
    buildToggleRow(
      "Dim Sleeping Tabs",
      "Softly fade unloaded tabs in the sidebar for clear RAM status.",
      Services.prefs.getBoolPref("breeze.sleep.dimSleepingTabs", true),
      (checked) => {
        Services.prefs.setBoolPref("breeze.sleep.dimSleepingTabs", checked);
        Services.prefs.setBoolPref("browser.tabs.fadeOutUnloadedTabs", checked);
        Services.prefs.setBoolPref("browser.tabs.fadeOutExplicitlyUnloadedTabs", checked);
      }
    )
  );

  card.appendChild(
    buildToggleRow(
      "Lazy Background Tabs",
      "Keep restored session tabs unloaded until you focus them.",
      Services.prefs.getBoolPref("breeze.sleep.lazyBackgroundTabs", true),
      (checked) => {
        Services.prefs.setBoolPref("breeze.sleep.lazyBackgroundTabs", checked);
        Services.prefs.setBoolPref("browser.sessionstore.restore_on_demand", checked);
      }
    )
  );

  const lifeRow = el("div", { class: "setting-row" });
  const lifeCopy = el("div", { class: "setting-copy" });
  lifeCopy.appendChild(el("span", { class: "setting-label" }, "Auto-Close Ancient Tabs"));
  lifeCopy.appendChild(
    el("span", { class: "setting-desc" }, "Optionally close unpinned tabs untouched for hours (0 = Off).")
  );
  const lifeSelect = el("select", { class: "select-input", "aria-label": "Tab auto-close hours" });
  const presetOpts = [
    { value: "0", label: "Never" },
    { value: "12", label: "12 hours" },
    { value: "24", label: "24 hours" },
    { value: "72", label: "3 days" },
    { value: "168", label: "7 days" },
    { value: "720", label: "30 days" },
  ];
  const curLifeStr = String(Services.prefs.getIntPref("breeze.sleep.tabLifeHours", 0));
  if (!presetOpts.some((o) => o.value === curLifeStr)) {
    presetOpts.push({ value: curLifeStr, label: `${curLifeStr} hours (Custom)` });
  }
  for (const opt of presetOpts) {
    lifeSelect.appendChild(el("option", { value: opt.value }, opt.label));
  }
  lifeSelect.value = curLifeStr;
  lifeSelect.addEventListener(
    "change",
    () => {
      const parsed = Number.parseInt(lifeSelect.value, 10);
      Services.prefs.setIntPref("breeze.sleep.tabLifeHours", Number.isNaN(parsed) ? 0 : parsed);
      flashSaved();
    },
    { signal: sectionAc.signal }
  );
  lifeRow.appendChild(lifeCopy);
  lifeRow.appendChild(lifeSelect);
  card.appendChild(lifeRow);
  wrap.appendChild(card);

  // Keep Awake Hosts card
  const hostCard = el("section", { class: "settings-card" });
  hostCard.appendChild(el("h3", { class: "card-heading" }, "Keep Awake Sites (Alt+K)"));
  const hosts = SleepMod.parseKeepAwakeHosts(
    Services.prefs.getStringPref("breeze.sleep.keepAwakeHosts", "")
  );
  const chips = el("div", { class: "chip-list" });
  if (hosts.length === 0) {
    chips.appendChild(el("span", { class: "empty-note" }, "No sites exempted from tab sleep."));
  } else {
    for (const host of hosts) {
      const chip = el("span", { class: "chip" }, host);
      const rm = el("button", { type: "button", class: "chip-remove", "aria-label": `Remove ${host}` }, "×");
      rm.addEventListener(
        "click",
        () => {
          const next = hosts.filter((h) => h !== host);
          Services.prefs.setStringPref("breeze.sleep.keepAwakeHosts", SleepMod.serializeKeepAwakeHosts(next));
          flashSaved();
          renderActiveSection();
        },
        { signal: sectionAc.signal }
      );
      chip.appendChild(rm);
      chips.appendChild(chip);
    }
  }
  hostCard.appendChild(chips);

  const form = el("form", { class: "inline-form" });
  const input = el("input", {
    type: "text",
    class: "text-input",
    placeholder: "e.g. music.youtube.com or *.local",
  });
  form.appendChild(input);
  form.appendChild(el("button", { type: "submit", class: "btn-primary" }, "Keep Awake"));
  form.addEventListener(
    "submit",
    (ev) => {
      ev.preventDefault();
      const parsedEntry = SleepMod.parseKeepAwakeHosts(input.value);
      if (parsedEntry.length === 0) {
        return;
      }
      const added = SleepMod.parseKeepAwakeHosts([...hosts, ...parsedEntry]);
      Services.prefs.setStringPref("breeze.sleep.keepAwakeHosts", SleepMod.serializeKeepAwakeHosts(added));
      flashSaved();
      renderActiveSection();
    },
    { signal: sectionAc.signal }
  );
  hostCard.appendChild(form);
  wrap.appendChild(hostCard);

  // Recoverable Tab Archive card (tabLifeHours auto-closed tabs)
  const archiveCard = el("section", { class: "settings-card", id: "breeze-tab-archive-card" });
  archiveCard.appendChild(el("h3", { class: "card-heading" }, "Archived Tabs (Auto-Closed)"));
  const archived = ArchiveMod.loadArchivedTabs();
  const archiveList = el("div", { class: "item-list", id: "breeze-tab-archive-list" });
  if (archived.length === 0) {
    archiveList.appendChild(
      el("span", { class: "empty-note" }, "No archived tabs yet. Tabs expired by Auto-Close appear here.")
    );
  } else {
    archived.forEach((entry, idx) => {
      const row = el("div", { class: "list-row", "data-archive-url": entry.url });
      const left = el("div", { class: "list-row-left" });
      left.appendChild(el("span", { class: "setting-label" }, entry.title || entry.host));
      left.appendChild(el("span", { class: "badge-muted" }, entry.host));
      row.appendChild(left);

      const actions = el("div", { class: "space-actions" });
      const restoreBtn = el(
        "button",
        { type: "button", class: "btn-mini", "data-action": "restore-archived" },
        "Restore"
      );
      restoreBtn.addEventListener(
        "click",
        () => {
          const res = ArchiveMod.restoreArchivedTab(getTopChromeWin(), idx);
          if (res.restored) {
            flashSaved("Tab restored");
            renderActiveSection();
          }
        },
        { signal: sectionAc.signal }
      );
      const rmBtn = el(
        "button",
        { type: "button", class: "btn-mini", "aria-label": `Remove ${entry.host}` },
        "×"
      );
      rmBtn.addEventListener(
        "click",
        () => {
          ArchiveMod.removeArchivedTab(idx);
          flashSaved("Removed from archive");
          renderActiveSection();
        },
        { signal: sectionAc.signal }
      );
      actions.appendChild(restoreBtn);
      actions.appendChild(rmBtn);
      row.appendChild(actions);
      archiveList.appendChild(row);
    });
  }
  archiveCard.appendChild(archiveList);

  if (archived.length > 0) {
    const clearArchiveBtn = el(
      "button",
      { type: "button", class: "btn-danger", id: "breeze-clear-archive-btn" },
      "Clear Archive"
    );
    clearArchiveBtn.addEventListener(
      "click",
      () => {
        ArchiveMod.clearArchivedTabs();
        flashSaved("Tab archive cleared");
        renderActiveSection();
      },
      { signal: sectionAc.signal }
    );
    archiveCard.appendChild(clearArchiveBtn);
  }
  wrap.appendChild(archiveCard);
  return wrap;
}

function buildShieldSection() {
  const wrap = el("div", { class: "settings-sections" });
  const cfg = ShieldMod.readShieldConfig();

  const card = el("section", { class: "settings-card" });
  card.appendChild(el("h3", { class: "card-heading" }, "Native Gecko Privacy Protection"));

  card.appendChild(
    buildToggleRow(
      "Breeze Shield (ETP Strict)",
      "Block third-party trackers, fingerprinters, cryptominers, and social trackers in Gecko's native C++/Rust network stack.",
      cfg.enabled,
      (checked) => ShieldMod.applyShieldGlobalConfig({ enabled: checked }),
      "pref-shield-enabled"
    )
  );
  card.appendChild(
    buildToggleRow(
      "Strip Tracking Query Parameters",
      "Automatically remove fbclid, gclid, utm_*, and similar click IDs during navigation.",
      cfg.stripClickIds,
      (checked) => ShieldMod.applyShieldGlobalConfig({ stripClickIds: checked })
    )
  );
  card.appendChild(
    buildToggleRow(
      "Send Global Privacy Control (GPC)",
      "Signal websites not to sell or share your personal data.",
      cfg.sendGpc,
      (checked) => ShieldMod.applyShieldGlobalConfig({ sendGpc: checked })
    )
  );
  card.appendChild(
    buildToggleRow(
      "HTTPS-Only Mode",
      "Automatically upgrade all connections to encrypted HTTPS.",
      cfg.httpsOnly,
      (checked) => ShieldMod.applyShieldGlobalConfig({ httpsOnly: checked })
    )
  );
  wrap.appendChild(card);

  const pausedCard = el("section", { class: "settings-card" });
  pausedCard.appendChild(el("h3", { class: "card-heading" }, "Paused Sites"));
  const chips = el("div", { class: "chip-list" });
  if (cfg.pausedHosts.length === 0) {
    chips.appendChild(el("span", { class: "empty-note" }, "Shield is active on all websites."));
  } else {
    for (const host of cfg.pausedHosts) {
      const chip = el("span", { class: "chip" }, host);
      const rm = el("button", { type: "button", class: "chip-remove", "aria-label": `Resume Shield on ${host}` }, "×");
      rm.addEventListener(
        "click",
        () => {
          ShieldMod.setHostShieldPaused(host, false, { win: getTopChromeWin() });
          flashSaved(`Resumed on ${host}`);
          renderActiveSection();
        },
        { signal: sectionAc.signal }
      );
      chip.appendChild(rm);
      chips.appendChild(chip);
    }
  }
  pausedCard.appendChild(chips);
  wrap.appendChild(pausedCard);
  return wrap;
}

function buildToolsSection() {
  const wrap = el("div", { class: "settings-sections" });
  const dusk = DuskMod.readDuskConfig();

  const duskCard = el("section", { class: "settings-card" });
  duskCard.appendChild(el("h3", { class: "card-heading" }, "Dusk — Smart Page Darkener (Ctrl+Shift+D)"));

  duskCard.appendChild(
    buildToggleRow(
      "Auto-Darken Light Websites",
      "Automatically darken bright pages when Breeze is in Dark look; skips sites that are already natively dark.",
      dusk.enabled,
      (checked) => Services.prefs.setBoolPref("breeze.dusk.enabled", checked),
      "pref-dusk-enabled"
    )
  );

  duskCard.appendChild(
    buildSegmentedRow(
      "Darkening Style",
      "Choose soft low-glare contrast or classic high-contrast filter.",
      [
        { value: "colours", label: "Soft Colours" },
        { value: "filter", label: "Classic Filter" },
      ],
      dusk.mode,
      (val) => Services.prefs.setStringPref("breeze.dusk.mode", val)
    )
  );

  const duskEntries = Object.entries(dusk.sites);
  const duskList = el("div", { class: "item-list", id: "breeze-dusk-sites-list" });
  if (duskEntries.length === 0) {
    duskList.appendChild(el("span", { class: "empty-note" }, "No per-site Dusk overrides saved yet."));
  } else {
    for (const [host, state] of duskEntries) {
      const row = el("div", { class: "list-row", "data-dusk-host": host });
      const left = el("div", { class: "list-row-left" });
      left.appendChild(el("strong", {}, host));
      left.appendChild(el("span", { class: "badge-muted" }, state ? "Always Darken" : "Never Darken"));
      row.appendChild(left);

      const actions = el("div", { class: "space-actions" });
      const toggleBtn = el(
        "button",
        { type: "button", class: "btn-mini", "data-action": "toggle-dusk-site" },
        state ? "Set Off" : "Set On"
      );
      toggleBtn.addEventListener(
        "click",
        () => {
          const updated = DuskMod.setDuskSiteOverride(DuskMod.readDuskConfig().sites, host, !state);
          DuskMod.saveDuskSites(updated.sites);
          DuskMod.broadcastDuskToOpenTabs();
          flashSaved(`${host} ${!state ? "darkened" : "excluded"}`);
          renderActiveSection();
        },
        { signal: sectionAc.signal }
      );
      actions.appendChild(toggleBtn);

      const rm = el(
        "button",
        { type: "button", class: "btn-mini", "data-action": "remove-dusk-site", "aria-label": `Clear Dusk override for ${host}` },
        "Remove"
      );
      rm.addEventListener(
        "click",
        () => {
          const updated = DuskMod.setDuskSiteOverride(DuskMod.readDuskConfig().sites, host, null);
          DuskMod.saveDuskSites(updated.sites);
          DuskMod.broadcastDuskToOpenTabs();
          flashSaved(`Cleared ${host}`);
          renderActiveSection();
        },
        { signal: sectionAc.signal }
      );
      actions.appendChild(rm);
      row.appendChild(actions);
      duskList.appendChild(row);
    }
  }
  duskCard.appendChild(duskList);

  const duskForm = el("form", { class: "inline-form", id: "breeze-add-dusk-site-form" });
  const duskHostInput = el("input", {
    type: "text",
    class: "text-input",
    id: "dusk-host-input",
    placeholder: "e.g. docs.example.com",
    "aria-label": "Dusk website host",
  });
  const duskStateSelect = el("select", {
    class: "select-input",
    id: "dusk-state-select",
    "aria-label": "Dusk override state",
  });
  duskStateSelect.appendChild(el("option", { value: "true" }, "Always Darken (On)"));
  duskStateSelect.appendChild(el("option", { value: "false" }, "Never Darken (Off)"));
  duskForm.appendChild(duskHostInput);
  duskForm.appendChild(duskStateSelect);
  duskForm.appendChild(el("button", { type: "submit", class: "btn-primary" }, "Save Rule"));

  const duskErrEl = el("div", { class: "form-error-note", id: "dusk-form-error", role: "alert" });
  duskErrEl.hidden = true;

  duskForm.addEventListener(
    "submit",
    (ev) => {
      ev.preventDefault();
      const normalizedHost = DuskMod.normalizeDuskHost(duskHostInput.value);
      if (!normalizedHost) {
        duskErrEl.textContent = "Enter a valid http/https hostname.";
        duskErrEl.hidden = false;
        return;
      }
      duskErrEl.hidden = true;
      duskErrEl.textContent = "";
      const desiredState = duskStateSelect.value !== "false";
      const updated = DuskMod.setDuskSiteOverride(DuskMod.readDuskConfig().sites, normalizedHost, desiredState);
      DuskMod.saveDuskSites(updated.sites);
      DuskMod.broadcastDuskToOpenTabs();
      flashSaved("Dusk rule saved");
      renderActiveSection();
    },
    { signal: sectionAc.signal }
  );
  duskCard.appendChild(duskForm);
  duskCard.appendChild(duskErrEl);
  wrap.appendChild(duskCard);

  // Element Curtain rules card
  const curtainCard = el("section", { class: "settings-card" });
  curtainCard.appendChild(el("h3", { class: "card-heading" }, "Element Curtain — Hidden Elements (Ctrl+Shift+H / U)"));
  const store = CurtainMod.loadCurtainStore();
  const hosts = Object.keys(store);
  const listEl = el("div", { class: "item-list", id: "breeze-curtain-rules-list" });
  if (hosts.length === 0) {
    listEl.appendChild(
      el("span", { class: "empty-note" }, "No hidden elements saved. Press Ctrl+Shift+H on any website to zap clutter.")
    );
  } else {
    for (const host of hosts) {
      const rules = store[host];
      const group = el("div", { class: "rule-group", "data-curtain-host": host });
      const groupHead = el("div", { class: "rule-group-head" });
      const left = el("div", { class: "list-row-left" });
      left.appendChild(el("strong", {}, host));
      left.appendChild(el("span", { class: "badge-muted" }, `${rules.length} hidden`));
      groupHead.appendChild(left);

      const clearBtn = el(
        "button",
        { type: "button", class: "btn-danger", "data-action": "clear-curtain-host" },
        "Restore All"
      );
      clearBtn.addEventListener(
        "click",
        () => {
          CurtainMod.clearVeilsForHost(host, getTopChromeWin());
          flashSaved(`Restored ${host}`);
          renderActiveSection();
        },
        { signal: sectionAc.signal }
      );
      groupHead.appendChild(clearBtn);
      group.appendChild(groupHead);

      const itemsWrap = el("div", { class: "rule-items" });
      for (const rule of rules) {
        const itemRow = el("div", { class: "rule-item", "data-selector": rule.selector });
        const meta = el("div", { class: "rule-item-meta" });
        meta.appendChild(el("span", { class: "setting-label" }, rule.label || "Element"));
        meta.appendChild(el("code", { class: "rule-selector-code" }, rule.selector));

        const rmBtn = el(
          "button",
          {
            type: "button",
            class: "btn-mini",
            "data-action": "remove-curtain-rule",
            "aria-label": `Remove ${rule.selector} on ${host}`,
          },
          "Remove"
        );
        rmBtn.addEventListener(
          "click",
          () => {
            CurtainMod.unhideSelectorForHost(host, rule.selector, getTopChromeWin());
            flashSaved(`Removed rule on ${host}`);
            renderActiveSection();
          },
          { signal: sectionAc.signal }
        );
        itemRow.appendChild(meta);
        itemRow.appendChild(rmBtn);
        itemsWrap.appendChild(itemRow);
      }
      group.appendChild(itemsWrap);
      listEl.appendChild(group);
    }
  }
  curtainCard.appendChild(listEl);

  const curtainForm = el("form", { class: "inline-form", id: "breeze-add-curtain-rule-form" });
  const curtainHostInput = el("input", {
    type: "text",
    class: "text-input",
    id: "curtain-host-input",
    placeholder: "Site (e.g. example.com)",
    "aria-label": "Curtain website host",
  });
  const curtainSelectorInput = el("input", {
    type: "text",
    class: "text-input",
    id: "curtain-selector-input",
    placeholder: "CSS selector (e.g. #cookie-banner)",
    maxlength: "256",
    "aria-label": "Curtain CSS selector",
  });
  const curtainLabelInput = el("input", {
    type: "text",
    class: "text-input",
    id: "curtain-label-input",
    placeholder: "Label (optional)",
    maxlength: "48",
    "aria-label": "Curtain rule label",
  });
  curtainForm.appendChild(curtainHostInput);
  curtainForm.appendChild(curtainSelectorInput);
  curtainForm.appendChild(curtainLabelInput);
  curtainForm.appendChild(el("button", { type: "submit", class: "btn-primary" }, "Hide Selector"));

  const curtainErrEl = el("div", { class: "form-error-note", id: "curtain-form-error", role: "alert" });
  curtainErrEl.hidden = true;

  curtainForm.addEventListener(
    "submit",
    (ev) => {
      ev.preventDefault();
      const res = CurtainMod.addVeilRule(CurtainMod.loadCurtainStore(), curtainHostInput.value, {
        selector: curtainSelectorInput.value,
        label: curtainLabelInput.value,
      });
      if (!res.added) {
        const messages = {
          "invalid-host": "Enter a valid http/https hostname (e.g. example.com).",
          "unsafe-selector": "Unsafe or invalid CSS selector rejected (no @rules, url(), braces, or root selectors).",
          duplicate: "That selector is already hidden on this site.",
          "host-limit": "Maximum rules per site reached.",
          "store-limit": "Maximum stored sites reached.",
        };
        curtainErrEl.textContent = messages[res.reason] || "Unable to add Curtain rule.";
        curtainErrEl.hidden = false;
        return;
      }
      curtainErrEl.hidden = true;
      curtainErrEl.textContent = "";
      const saved = CurtainMod.saveCurtainStore(res.store);
      CurtainMod.broadcastCurtainCssForHost(res.host, saved);
      flashSaved("Curtain rule saved");
      renderActiveSection();
    },
    { signal: sectionAc.signal }
  );
  curtainCard.appendChild(curtainForm);
  curtainCard.appendChild(curtainErrEl);
  wrap.appendChild(curtainCard);
  return wrap;
}

function buildShortcutsSection() {
  const wrap = el("div", { class: "settings-sections" });
  const card = el("section", { class: "settings-card" });
  card.appendChild(el("h3", { class: "card-heading" }, "Active Breeze Shortcuts"));

  const overrides = ShortcutsMod.loadShortcutOverrides();
  const effective = ShortcutsMod.resolveEffectiveShortcuts(overrides);
  const conflicts = ShortcutsMod.detectShortcutConflicts(overrides);

  if (conflicts.length > 0) {
    const banner = el(
      "div",
      { class: "conflict-banner", id: "breeze-shortcut-conflicts", role: "alert" },
      `Shortcut conflict detected on ${conflicts[0].combo} (${conflicts[0].commands.join(" vs ")}).`
    );
    card.appendChild(banner);
  }

  const saveOverrides = (nextOverrides, msg) => {
    Services.prefs.setStringPref("breeze.shortcuts.overrides", JSON.stringify(nextOverrides));
    capturingCommandId = null;
    flashSaved(msg);
    renderActiveSection();
  };

  if (capturingCommandId) {
    const onCaptureKey = (ev) => {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      if (ev.key === "Escape") {
        capturingCommandId = null;
        renderActiveSection();
        return;
      }
      const combo = formatKeyEventAsCombo(ev);
      if (!combo) return;
      const next = { ...overrides, [capturingCommandId]: combo };
      saveOverrides(next, `Bound to ${combo}`);
    };
    window.addEventListener("keydown", onCaptureKey, { capture: true, signal: sectionAc.signal });
  }

  const table = el("table", { class: "shortcut-table" });
  const tbody = el("tbody");

  for (const cmd of ShortcutsMod.BREEZE_SHORTCUTS) {
    const tr = el("tr", { "data-command-id": cmd.id });
    tr.appendChild(el("td", {}, cmd.title));
    const parsed = effective.get(cmd.id);
    const comboText = parsed ? ShortcutsMod.formatShortcutCombo(parsed) : "Unassigned";
    const keyTd = el("td");
    const controls = el("div", { class: "shortcut-controls" });
    controls.appendChild(el("kbd", { class: "keycap" }, comboText));

    const isRecording = capturingCommandId === cmd.id;
    const rebindBtn = el(
      "button",
      {
        type: "button",
        class: isRecording ? "btn-mini recording" : "btn-mini",
        "data-action": "rebind-shortcut",
      },
      isRecording ? "Press keys…" : "Rebind"
    );
    rebindBtn.addEventListener(
      "click",
      () => {
        capturingCommandId = isRecording ? null : cmd.id;
        renderActiveSection();
      },
      { signal: sectionAc.signal }
    );
    controls.appendChild(rebindBtn);

    const clearBtn = el(
      "button",
      { type: "button", class: "btn-mini", "data-action": "clear-shortcut" },
      "Clear"
    );
    clearBtn.addEventListener(
      "click",
      () => {
        const next = { ...overrides, [cmd.id]: null };
        saveOverrides(next, `Cleared ${cmd.title}`);
      },
      { signal: sectionAc.signal }
    );
    controls.appendChild(clearBtn);

    if (Object.prototype.hasOwnProperty.call(overrides, cmd.id)) {
      const resetBtn = el(
        "button",
        { type: "button", class: "btn-mini", "data-action": "reset-shortcut" },
        "Reset"
      );
      resetBtn.addEventListener(
        "click",
        () => {
          const next = { ...overrides };
          delete next[cmd.id];
          saveOverrides(next, `Reset ${cmd.title}`);
        },
        { signal: sectionAc.signal }
      );
      controls.appendChild(resetBtn);
    }

    keyTd.appendChild(controls);
    tr.appendChild(keyTd);
    tbody.appendChild(tr);
  }

  table.appendChild(tbody);
  card.appendChild(table);
  wrap.appendChild(card);
  return wrap;
}

function renderNav() {
  const nav = document.getElementById("settings-nav");
  if (!nav) return;
  navAc.abort();
  navAc = new AbortController();
  nav.replaceChildren();

  for (const cat of CATEGORIES) {
    const btn = el("button", {
      type: "button",
      class: cat.id === activeCategory ? "rail-item active" : "rail-item",
      "data-category": cat.id,
    });
    const iconSpan = el("span", { class: "rail-item-icon" });
    iconSpan.appendChild(buildSvg(cat.icon));
    btn.appendChild(iconSpan);
    btn.appendChild(el("span", {}, cat.label));
    btn.addEventListener(
      "click",
      () => {
        capturingCommandId = null;
        activeCategory = cat.id;
        renderNav();
        renderActiveSection();
      },
      { signal: navAc.signal }
    );
    nav.appendChild(btn);
  }
}

function renderActiveSection() {
  const cat = CATEGORIES.find((c) => c.id === activeCategory) || CATEGORIES[0];
  const titleEl = document.getElementById("section-title");
  const subEl = document.getElementById("section-subtitle");
  const hostEl = document.getElementById("settings-sections");
  if (!hostEl) return;

  if (titleEl) titleEl.textContent = cat.title;
  if (subEl) subEl.textContent = cat.subtitle;

  sectionAc.abort();
  sectionAc = new AbortController();
  hostEl.replaceChildren();

  let content = null;
  switch (cat.id) {
    case "appearance":
      content = buildAppearanceSection();
      break;
    case "spaces":
      content = buildSpacesSection();
      break;
    case "sleep":
      content = buildSleepSection();
      break;
    case "shield":
      content = buildShieldSection();
      break;
    case "tools":
      content = buildToolsSection();
      break;
    case "shortcuts":
      content = buildShortcutsSection();
      break;
    default:
      content = buildAppearanceSection();
  }
  hostEl.appendChild(content);
}

function initSettingsPage() {
  syncSettingsTheme();
  renderNav();
  renderActiveSection();

  const nativeBtn = document.getElementById("open-native-prefs-btn");
  if (nativeBtn) {
    nativeBtn.addEventListener(
      "click",
      () => {
        try {
          const topWin = getTopChromeWin();
          if (topWin?.openPreferences) topWin.openPreferences();
          else window.location.href = "about:preferences";
        } catch {
          window.location.href = "about:preferences";
        }
      },
      { signal: pageAc.signal }
    );
  }

  let rendering = false;
  const prefObserver = {
    observe(_s, _t, data) {
      syncSettingsTheme();
      if (rendering || capturingCommandId) return;
      if (data && data.startsWith("breeze.")) {
        rendering = true;
        try {
          renderActiveSection();
        } finally {
          rendering = false;
        }
      }
    },
  };
  Services.prefs.addObserver("breeze.", prefObserver);

  window.addEventListener(
    "unload",
    () => {
      pageAc.abort();
      navAc.abort();
      sectionAc.abort();
      if (statusTimer) {
        clearTimeout(statusTimer);
        statusTimer = null;
      }
      try {
        Services.prefs.removeObserver("breeze.", prefObserver);
      } catch {
        // ignore
      }
    },
    { once: true }
  );
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initSettingsPage, { once: true });
} else {
  initSettingsPage();
}
