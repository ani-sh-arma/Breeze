/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Breeze Native Settings Controller (chrome://breeze/content/breeze-preferences.xhtml)
 *
 * Security & Anti-Zen Guarantees:
 *  - ZERO innerHTML / outerHTML — all DOM elements constructed with safe DOM APIs.
 *  - Zero polling; updates reactively on user actions and pref notifications.
 *  - AbortController cleanup on page unload.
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
const SpacesMod = importBreezeModule("BreezeSpaces.sys.mjs");
const SleepMod = importBreezeModule("BreezeTabSleep.sys.mjs");
const ShieldMod = importBreezeModule("BreezeShield.sys.mjs");
const CurtainMod = importBreezeModule("BreezeCurtainParent.sys.mjs");
const DuskMod = importBreezeModule("BreezeDuskParent.sys.mjs");
const ShortcutsMod = importBreezeModule("BreezeShortcuts.sys.mjs");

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
    subtitle: "Zero-conflict Linux ergonomics across navigation, Spaces, Shield, Dusk, and Curtain.",
    icon: ["M2.2 4.5h11.6v7H2.2z", "M4.5 7h1", "M7.5 7h1", "M10.5 7h1", "M5.5 9.5h5"],
  },
];

let activeCategory = "appearance";
let statusTimer = null;
const pageAc = new AbortController();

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
    { signal: pageAc.signal }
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
      { signal: pageAc.signal }
    );
    seg.appendChild(btn);
  }
  row.appendChild(copy);
  row.appendChild(seg);
  return row;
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
      { signal: pageAc.signal }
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
        Services.prefs.setBoolPref("sidebar.verticalTabs", checked);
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
        Services.prefs.setStringPref("sidebar.visibility", checked ? "expand-on-hover" : "always-show");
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
      (checked) => Services.prefs.setBoolPref("breeze.spaces.enabled", checked)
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
  for (const sp of spaces) {
    const row = el("div", { class: "list-row" });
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

    if (sp.id !== SpacesMod.DEFAULT_SPACE_ID) {
      const delBtn = el("button", { type: "button", class: "btn-danger" }, "Delete");
      delBtn.addEventListener(
        "click",
        () => {
          const res = SpacesMod.deleteSpaceRecord(SpacesMod.loadSpaces(), sp.id);
          if (res.deleted) {
            SpacesMod.saveSpaces(res.list);
            flashSaved(`Removed ${sp.name}`);
            renderActiveSection();
          }
        },
        { signal: pageAc.signal }
      );
      row.appendChild(delBtn);
    }
    listEl.appendChild(row);
  }
  listCard.appendChild(listEl);

  const form = el("form", { class: "inline-form" });
  const nameInput = el("input", {
    type: "text",
    class: "text-input",
    placeholder: "New Space name (e.g. Work)",
    maxlength: "40",
  });
  const colourSelect = el("select", { class: "select-input", "aria-label": "Space colour" });
  const colourNames = ["Slate", "Ocean Blue", "Emerald", "Amber", "Coral", "Iris"];
  colourNames.forEach((label, idx) => {
    colourSelect.appendChild(el("option", { value: String(idx) }, label));
  });
  colourSelect.value = "1";

  const addBtn = el("button", { type: "submit", class: "btn-primary" }, "Add Space");
  form.appendChild(nameInput);
  form.appendChild(colourSelect);
  form.appendChild(addBtn);
  form.addEventListener(
    "submit",
    (ev) => {
      ev.preventDefault();
      const name = nameInput.value.trim();
      if (!name) return;
      const colour = Number.parseInt(colourSelect.value, 10) || 1;
      const res = SpacesMod.createSpaceRecord(SpacesMod.loadSpaces(), { name, colour });
      SpacesMod.saveSpaces(res.list);
      flashSaved(`Created ${res.space.name}`);
      renderActiveSection();
    },
    { signal: pageAc.signal }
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
  for (const opt of [
    { value: "0", label: "Never" },
    { value: "12", label: "12 hours" },
    { value: "24", label: "24 hours" },
    { value: "72", label: "3 days" },
    { value: "168", label: "7 days" },
  ]) {
    lifeSelect.appendChild(el("option", { value: opt.value }, opt.label));
  }
  lifeSelect.value = String(Services.prefs.getIntPref("breeze.sleep.tabLifeHours", 0));
  lifeSelect.addEventListener(
    "change",
    () => {
      Services.prefs.setIntPref("breeze.sleep.tabLifeHours", Number.parseInt(lifeSelect.value, 10) || 0);
      flashSaved();
    },
    { signal: pageAc.signal }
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
        { signal: pageAc.signal }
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
      const added = SleepMod.parseKeepAwakeHosts([...hosts, input.value]);
      Services.prefs.setStringPref("breeze.sleep.keepAwakeHosts", SleepMod.serializeKeepAwakeHosts(added));
      flashSaved();
      renderActiveSection();
    },
    { signal: pageAc.signal }
  );
  hostCard.appendChild(form);
  wrap.appendChild(hostCard);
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
          ShieldMod.setHostShieldPaused(host, false);
          flashSaved(`Resumed on ${host}`);
          renderActiveSection();
        },
        { signal: pageAc.signal }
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
  const duskChips = el("div", { class: "chip-list" });
  if (duskEntries.length === 0) {
    duskChips.appendChild(el("span", { class: "empty-note" }, "No per-site Dusk overrides saved yet."));
  } else {
    for (const [host, state] of duskEntries) {
      const chip = el("span", { class: "chip" }, `${host} (${state ? "On" : "Off"})`);
      const rm = el("button", { type: "button", class: "chip-remove", "aria-label": `Clear Dusk override for ${host}` }, "×");
      rm.addEventListener(
        "click",
        () => {
          const updated = DuskMod.setDuskSiteOverride(DuskMod.readDuskConfig().sites, host, null);
          DuskMod.saveDuskSites(updated.sites);
          flashSaved();
          renderActiveSection();
        },
        { signal: pageAc.signal }
      );
      chip.appendChild(rm);
      duskChips.appendChild(chip);
    }
  }
  duskCard.appendChild(duskChips);
  wrap.appendChild(duskCard);

  // Element Curtain rules card
  const curtainCard = el("section", { class: "settings-card" });
  curtainCard.appendChild(el("h3", { class: "card-heading" }, "Element Curtain — Hidden Elements (Ctrl+Shift+H / U)"));
  const store = CurtainMod.loadCurtainStore();
  const hosts = Object.keys(store);
  const listEl = el("div", { class: "item-list" });
  if (hosts.length === 0) {
    listEl.appendChild(
      el("span", { class: "empty-note" }, "No hidden elements saved. Press Ctrl+Shift+H on any website to zap clutter.")
    );
  } else {
    for (const host of hosts) {
      const rules = store[host];
      const row = el("div", { class: "list-row" });
      const left = el("div", { class: "list-row-left" });
      left.appendChild(el("strong", {}, host));
      left.appendChild(el("span", { class: "badge-muted" }, `${rules.length} hidden`));
      row.appendChild(left);

      const clearBtn = el("button", { type: "button", class: "btn-danger" }, "Restore All");
      clearBtn.addEventListener(
        "click",
        () => {
          const res = CurtainMod.clearHostVeils(CurtainMod.loadCurtainStore(), host);
          CurtainMod.saveCurtainStore(res.store);
          flashSaved(`Restored ${host}`);
          renderActiveSection();
        },
        { signal: pageAc.signal }
      );
      row.appendChild(clearBtn);
      listEl.appendChild(row);
    }
  }
  curtainCard.appendChild(listEl);
  wrap.appendChild(curtainCard);
  return wrap;
}

function buildShortcutsSection() {
  const wrap = el("div", { class: "settings-sections" });
  const card = el("section", { class: "settings-card" });
  card.appendChild(el("h3", { class: "card-heading" }, "Active Breeze Shortcuts"));

  const overrides = ShortcutsMod.loadShortcutOverrides();
  const effective = ShortcutsMod.resolveEffectiveShortcuts(overrides);
  const table = el("table", { class: "shortcut-table" });
  const tbody = el("tbody");

  for (const cmd of ShortcutsMod.BREEZE_SHORTCUTS) {
    const tr = el("tr");
    tr.appendChild(el("td", {}, cmd.title));
    const parsed = effective.get(cmd.id);
    const comboText = parsed ? ShortcutsMod.formatShortcutCombo(parsed) : "Unassigned";
    const keyTd = el("td");
    keyTd.appendChild(el("kbd", { class: "keycap" }, comboText));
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
        activeCategory = cat.id;
        renderNav();
        renderActiveSection();
      },
      { signal: pageAc.signal }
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
          const topWin = window.browsingContext?.topChromeWindow;
          if (topWin?.openPreferences) topWin.openPreferences();
          else window.location.href = "about:preferences";
        } catch {
          window.location.href = "about:preferences";
        }
      },
      { signal: pageAc.signal }
    );
  }

  const prefObserver = {
    observe() {
      syncSettingsTheme();
    },
  };
  Services.prefs.addObserver("breeze.theme.", prefObserver);
  Services.prefs.addObserver("breeze.ui.reduceAnimations", prefObserver);

  window.addEventListener(
    "unload",
    () => {
      pageAc.abort();
      try {
        Services.prefs.removeObserver("breeze.theme.", prefObserver);
        Services.prefs.removeObserver("breeze.ui.reduceAnimations", prefObserver);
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
