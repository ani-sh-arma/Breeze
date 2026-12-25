/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Breeze Minimal First-Run Onboarding Controller (chrome://breeze/content/breeze-welcome.xhtml)
 *
 * Security & Anti-Zen Guarantees:
 *  - ZERO innerHTML / outerHTML — all DOM constructed via createElement / createElementNS / textContent.
 *  - Zero polling; reacts solely to user interactions and pref notifications.
 *  - All listeners bound with { signal: pageAc.signal } or { once: true } and aborted on unload.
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
const OnboardingMod = importBreezeModule("BreezeOnboarding.sys.mjs");

const LOOK_OPTIONS = [
  { value: "dark", label: "Dark" },
  { value: "light", label: "Light" },
  { value: "system", label: "System" },
];

const LAYOUT_PRESETS = [
  {
    id: "vertical",
    label: "Vertical",
    desc: "Native sidebar tabs on the left.",
  },
  {
    id: "compact",
    label: "Compact Zen",
    desc: "Vertical tabs with a slim toolbar.",
  },
  {
    id: "top",
    label: "Top Strip",
    desc: "Classic horizontal top tab bar.",
  },
];

const pageAc = new AbortController();

function el(tag, attrs = {}, text = null) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined) continue;
    if (k === "class") node.className = v;
    else if (k === "disabled") node.disabled = Boolean(v);
    else node.setAttribute(k, String(v));
  }
  if (text !== null) node.textContent = text;
  return node;
}

function svgRect(x, y, width, height, rx, fill, opacity = null) {
  const rect = document.createElementNS(SVG_NS, "rect");
  rect.setAttribute("x", String(x));
  rect.setAttribute("y", String(y));
  rect.setAttribute("width", String(width));
  rect.setAttribute("height", String(height));
  if (rx) rect.setAttribute("rx", String(rx));
  rect.setAttribute("fill", fill);
  if (opacity !== null) rect.setAttribute("opacity", String(opacity));
  return rect;
}

function buildLayoutThumbnailSvg(presetId) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 120 54");
  svg.setAttribute("aria-hidden", "true");

  if (presetId === "top") {
    // Top horizontal tab strip + clean canvas
    svg.appendChild(svgRect(8, 7, 104, 10, 3, "currentColor", "0.26"));
    svg.appendChild(svgRect(12, 9.5, 24, 5, 2, "currentColor", "0.9"));
    svg.appendChild(svgRect(40, 9.5, 20, 5, 2, "currentColor", "0.42"));
    svg.appendChild(svgRect(8, 21, 104, 26, 4, "currentColor", "0.1"));
  } else if (presetId === "compact") {
    // Narrow vertical sidebar + single slim top bar + expanded canvas
    svg.appendChild(svgRect(8, 7, 22, 40, 4, "currentColor", "0.26"));
    svg.appendChild(svgRect(11, 12, 16, 4, 2, "currentColor", "0.9"));
    svg.appendChild(svgRect(11, 19, 16, 4, 2, "currentColor", "0.42"));
    svg.appendChild(svgRect(11, 26, 16, 4, 2, "currentColor", "0.42"));
    svg.appendChild(svgRect(34, 7, 78, 6, 2.5, "currentColor", "0.2"));
    svg.appendChild(svgRect(34, 16, 78, 31, 4, "currentColor", "0.1"));
  } else {
    // Standard vertical sidebar + toolbar + canvas
    svg.appendChild(svgRect(8, 7, 28, 40, 4, "currentColor", "0.26"));
    svg.appendChild(svgRect(12, 12, 20, 4.5, 2, "currentColor", "0.9"));
    svg.appendChild(svgRect(12, 20, 20, 4.5, 2, "currentColor", "0.45"));
    svg.appendChild(svgRect(12, 28, 20, 4.5, 2, "currentColor", "0.45"));
    svg.appendChild(svgRect(40, 7, 72, 9, 3, "currentColor", "0.22"));
    svg.appendChild(svgRect(40, 20, 72, 27, 4, "currentColor", "0.1"));
  }

  return svg;
}

function getTopChromeWin() {
  try {
    return window.browsingContext?.topChromeWindow || null;
  } catch {
    return null;
  }
}

function getEffectiveLook() {
  const look = Services.prefs.getStringPref("breeze.theme.look", "dark");
  const systemDark =
    window.matchMedia?.("(prefers-color-scheme: dark)")?.matches ?? true;
  if (look === "light") return "light";
  if (look === "dark") return "dark";
  return systemDark ? "dark" : "light";
}

function getActiveLayoutPreset() {
  const vertical = Services.prefs.getBoolPref("sidebar.verticalTabs", true);
  if (!vertical) return "top";
  const compact = Services.prefs.getBoolPref("breeze.ui.compactToolbar", false);
  return compact ? "compact" : "vertical";
}

function syncWelcomeTheme() {
  const themeId = Services.prefs.getStringPref(
    "breeze.theme.id",
    ThemesMod.DEFAULT_THEME_ID
  );
  const look = Services.prefs.getStringPref("breeze.theme.look", "dark");
  const systemDark =
    window.matchMedia?.("(prefers-color-scheme: dark)")?.matches ?? true;
  const resolved = ThemesMod.resolveThemeTokens(themeId, look, systemDark);
  const props = ThemesMod.buildThemeCssProperties(resolved);
  const root = document.documentElement;

  root.setAttribute("breeze-theme", resolved.id);
  root.setAttribute("breeze-look", resolved.look);
  root.setAttribute(
    "breeze-reduce-animations",
    Services.prefs.getBoolPref("breeze.ui.reduceAnimations", false)
      ? "true"
      : "false"
  );
  root.style.colorScheme = resolved.look;

  for (const [key, val] of Object.entries(props)) {
    root.style.setProperty(key, val);
  }
}

function syncSelectionState() {
  const activeThemeId = Services.prefs.getStringPref(
    "breeze.theme.id",
    ThemesMod.DEFAULT_THEME_ID
  );
  const activeLook = Services.prefs.getStringPref("breeze.theme.look", "dark");
  const effectiveLook = getEffectiveLook();
  const activePreset = getActiveLayoutPreset();

  for (const card of document.querySelectorAll(".theme-card[data-theme-id]")) {
    const id = card.getAttribute("data-theme-id");
    const isActive = id === activeThemeId;
    card.classList.toggle("active", isActive);
    card.setAttribute("aria-pressed", isActive ? "true" : "false");

    const def = ThemesMod.BREEZE_THEMES[id];
    if (def) {
      const tok = def[effectiveLook];
      const rail = card.querySelector(".theme-preview-rail");
      const stage = card.querySelector(".theme-preview-stage");
      const dot = card.querySelector(".theme-preview-dot");
      if (rail) rail.style.backgroundColor = tok.sidebarBg;
      if (stage) stage.style.backgroundColor = tok.ground;
      if (dot) dot.style.backgroundColor = tok.accent;
    }
  }

  for (const btn of document.querySelectorAll(".seg-btn[data-look]")) {
    const isActive = btn.getAttribute("data-look") === activeLook;
    btn.classList.toggle("active", isActive);
    btn.setAttribute("aria-pressed", isActive ? "true" : "false");
  }

  for (const card of document.querySelectorAll(".layout-card[data-layout-preset]")) {
    const isActive = card.getAttribute("data-layout-preset") === activePreset;
    card.classList.toggle("active", isActive);
    card.setAttribute("aria-pressed", isActive ? "true" : "false");
  }
}

function openExternalTab(url) {
  const topWin = getTopChromeWin();
  try {
    if (typeof topWin?.openTrustedLinkIn === "function") {
      topWin.openTrustedLinkIn(url, "tab");
      return true;
    }
  } catch {
    // Fall through
  }
  try {
    if (typeof topWin?.gBrowser?.addWebTab === "function") {
      topWin.gBrowser.addWebTab(url, {
        triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({}),
        inBackground: false,
      });
      return true;
    }
  } catch {
    // Fall through
  }
  try {
    window.open(url, "_blank", "noopener");
    return true;
  } catch {
    return false;
  }
}

function finishOnboarding() {
  OnboardingMod.markOnboardingCompleted();
  const topWin = getTopChromeWin();
  try {
    const tabs = topWin?.gBrowser?.tabs;
    if (tabs && tabs.length > 1) {
      const embedder = window.browsingContext?.embedderElement;
      const tab = embedder ? topWin.gBrowser.getTabForBrowser?.(embedder) : null;
      if (tab) {
        topWin.gBrowser.removeTab(tab);
        return;
      }
    }
  } catch {
    // Fall through to about:newtab navigation
  }
  try {
    window.location.href = "about:newtab";
  } catch {
    // Ignore navigation errors in restricted contexts
  }
}

function buildWelcomePage() {
  const root = document.getElementById("breeze-welcome-root");
  if (!root) return;
  root.replaceChildren();

  const card = el("div", { class: "welcome-card" });

  // Header
  const header = el("header", { class: "welcome-header" });
  const brand = el("div", { class: "welcome-brand" });
  brand.appendChild(
    el("img", {
      class: "welcome-mark",
      src: "chrome://branding/content/about-logo.svg",
      width: "36",
      height: "36",
      alt: "",
    })
  );
  const brandCopy = el("div");
  brandCopy.appendChild(el("h1", { class: "welcome-title" }, "Welcome to Breeze"));
  brandCopy.appendChild(
    el(
      "p",
      { class: "welcome-subtitle" },
      "Calm, fast, privacy-first browsing on native Gecko."
    )
  );
  brand.appendChild(brandCopy);
  header.appendChild(brand);
  card.appendChild(header);

  // Theme Palette + Look
  const themeSection = el("section", {
    class: "welcome-section",
    "aria-label": "Theme Palette and Look",
  });
  const themeHead = el("div", { class: "welcome-section-head" });
  themeHead.appendChild(el("h2", { class: "section-kicker" }, "Theme & Look"));

  const lookSeg = el("div", {
    class: "segmented",
    role: "group",
    "aria-label": "Appearance Look",
  });
  for (const opt of LOOK_OPTIONS) {
    const btn = el(
      "button",
      {
        type: "button",
        class: "seg-btn",
        "data-look": opt.value,
        "aria-pressed": "false",
      },
      opt.label
    );
    btn.addEventListener(
      "click",
      () => {
        Services.prefs.setStringPref("breeze.theme.look", opt.value);
        const override = opt.value === "dark" ? 0 : opt.value === "light" ? 1 : 2;
        try {
          Services.prefs.setIntPref(
            "layout.css.prefers-color-scheme.content-override",
            override
          );
        } catch {
          // ignore
        }
        syncWelcomeTheme();
        syncSelectionState();
      },
      { signal: pageAc.signal }
    );
    lookSeg.appendChild(btn);
  }
  themeHead.appendChild(lookSeg);
  themeSection.appendChild(themeHead);

  const themeGrid = el("div", { class: "theme-grid", id: "welcome-theme-grid" });
  for (const def of Object.values(ThemesMod.BREEZE_THEMES)) {
    const btn = el("button", {
      type: "button",
      class: "theme-card",
      "data-theme-id": def.id,
      "aria-pressed": "false",
    });
    const preview = el("div", { class: "theme-preview" });
    preview.appendChild(el("div", { class: "theme-preview-rail" }));
    const stage = el("div", { class: "theme-preview-stage" });
    stage.appendChild(el("div", { class: "theme-preview-dot" }));
    preview.appendChild(stage);
    btn.appendChild(preview);
    btn.appendChild(el("span", { class: "theme-card-name" }, def.name));

    btn.addEventListener(
      "click",
      () => {
        Services.prefs.setStringPref("breeze.theme.id", def.id);
        syncWelcomeTheme();
        syncSelectionState();
      },
      { signal: pageAc.signal }
    );
    themeGrid.appendChild(btn);
  }
  themeSection.appendChild(themeGrid);
  card.appendChild(themeSection);

  // Layout Picker
  const layoutSection = el("section", {
    class: "welcome-section",
    "aria-label": "Tab Layout",
  });
  layoutSection.appendChild(el("h2", { class: "section-kicker" }, "Layout"));
  const layoutGrid = el("div", { class: "layout-grid", id: "welcome-layout-grid" });
  for (const preset of LAYOUT_PRESETS) {
    const btn = el("button", {
      type: "button",
      class: "layout-card",
      "data-layout-preset": preset.id,
      "aria-pressed": "false",
    });
    const thumb = el("div", { class: "layout-thumb" });
    thumb.appendChild(buildLayoutThumbnailSvg(preset.id));
    btn.appendChild(thumb);

    const copy = el("div", { class: "layout-copy" });
    copy.appendChild(el("span", { class: "layout-name" }, preset.label));
    copy.appendChild(el("span", { class: "layout-desc" }, preset.desc));
    btn.appendChild(copy);

    btn.addEventListener(
      "click",
      () => {
        OnboardingMod.applyOnboardingLayoutPreset(preset.id);
        syncSelectionState();
      },
      { signal: pageAc.signal }
    );
    layoutGrid.appendChild(btn);
  }
  layoutSection.appendChild(layoutGrid);
  card.appendChild(layoutSection);

  // Optional Setup
  const setupSection = el("section", {
    class: "welcome-section",
    "aria-label": "Optional Setup",
  });
  setupSection.appendChild(el("h2", { class: "section-kicker" }, "Optional Setup"));
  const setupRow = el("div", { class: "setup-actions" });
  const statusEl = el("p", {
    id: "welcome-setup-status",
    class: "setup-status",
    "aria-live": "polite",
  });

  const importBtn = el(
    "button",
    {
      id: "welcome-import-btn",
      type: "button",
      class: "btn-setup",
    },
    "Import from Chrome / Firefox / Brave…"
  );
  importBtn.addEventListener(
    "click",
    () => {
      const ok = OnboardingMod.launchBrowserImport(getTopChromeWin());
      statusEl.textContent = ok
        ? "Browser import wizard opened."
        : "Browser import wizard is unavailable in this environment.";
    },
    { signal: pageAc.signal }
  );

  const ublockBtn = el(
    "button",
    {
      id: "welcome-ublock-btn",
      type: "button",
      class: "btn-setup",
    },
    "Get uBlock Origin (Optional)"
  );
  ublockBtn.addEventListener(
    "click",
    () => {
      const opened = openExternalTab(OnboardingMod.UBLOCK_ORIGIN_AMO_URL);
      statusEl.textContent = opened
        ? "Opened uBlock Origin add-on page in a new tab."
        : "Unable to open add-on page.";
    },
    { signal: pageAc.signal }
  );

  setupRow.appendChild(importBtn);
  setupRow.appendChild(ublockBtn);
  setupSection.appendChild(setupRow);
  setupSection.appendChild(statusEl);
  card.appendChild(setupSection);

  // Footer
  const footer = el("footer", { class: "welcome-footer" });
  const skipBtn = el(
    "button",
    {
      id: "welcome-skip-btn",
      type: "button",
      class: "btn-subtle",
    },
    "Skip"
  );
  skipBtn.addEventListener("click", finishOnboarding, { signal: pageAc.signal });

  const finishBtn = el(
    "button",
    {
      id: "welcome-finish-btn",
      type: "button",
      class: "btn-primary",
    },
    "Start Browsing"
  );
  finishBtn.addEventListener("click", finishOnboarding, { signal: pageAc.signal });

  footer.appendChild(skipBtn);
  footer.appendChild(finishBtn);
  card.appendChild(footer);

  root.appendChild(card);
}

function initWelcomePage() {
  buildWelcomePage();
  syncWelcomeTheme();
  syncSelectionState();

  const prefObserver = {
    observe(_s, _t, data) {
      if (data && (data.startsWith("breeze.theme.") || data === "breeze.ui.reduceAnimations")) {
        syncWelcomeTheme();
      }
      syncSelectionState();
    },
  };
  Services.prefs.addObserver("breeze.", prefObserver);
  Services.prefs.addObserver("sidebar.verticalTabs", prefObserver);

  const mql = window.matchMedia?.("(prefers-color-scheme: dark)");
  if (mql) {
    mql.addEventListener(
      "change",
      () => {
        syncWelcomeTheme();
        syncSelectionState();
      },
      { signal: pageAc.signal }
    );
  }

  window.addEventListener(
    "unload",
    () => {
      pageAc.abort();
      try {
        Services.prefs.removeObserver("breeze.", prefObserver);
        Services.prefs.removeObserver("sidebar.verticalTabs", prefObserver);
      } catch {
        // ignore
      }
    },
    { once: true }
  );
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initWelcomePage, { once: true });
} else {
  initWelcomePage();
}
