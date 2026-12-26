#!/usr/bin/env node
/**
 * Breeze Visual Regression, Set-of-Marks (SoM) & Structural Layout Eval
 *
 * Captures 5 standardized chrome states in ONE sequential WebDriver BiDi session
 * (14 GiB RAM safe) and produces:
 *   - Clean PNG screenshots (`build/verify-gecko/visual-current/<state>.png`)
 *   - Structural Layout Tree Snapshots (`build/verify-gecko/visual-current/<state>.layout.json`)
 *   - Temporary Set-of-Marks (SoM) overlays (`build/verify-gecko/visual-som/<state>-som.png`
 *     + `<state>-som.json` mapping tag numbers to chrome/UI element metadata)
 *   - Optional pixel diff heatmaps (`build/verify-gecko/visual-diff/<state>-diff.png`)
 *     and layout rect drift checks against golden baselines in `docs/visual-baselines/`
 *   - VLM Critic Manifest (`build/verify-gecko/visual-som/vlm-critic-manifest.json`)
 *     bundling artifacts + an Analyze-then-Judge prompt rubric for vision reviewers.
 *
 * CLI flags:
 *   --json-out=<path>        Write structured JSON report to <path>
 *   --update-baselines       Seed/overwrite golden PNGs + .layout.json in docs/visual-baselines/
 *   --ssim-min=<float>       Minimum acceptable 8x8 block luminance SSIM (default: 0.985)
 *   --max-rect-drift=<px>    Maximum acceptable bounding-rect drift in px (default: 3)
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROJECT_ROOT } from './lib/breeze-prefs-parser.mjs';
import { launchGeckoBiDi } from './lib/gecko-bidi.mjs';
import { decodePng, computeImageVariance, comparePngBuffers } from './lib/png-diff.mjs';

const CURRENT_DIR = path.join(PROJECT_ROOT, 'build', 'verify-gecko', 'visual-current');
const SOM_DIR = path.join(PROJECT_ROOT, 'build', 'verify-gecko', 'visual-som');
const DIFF_DIR = path.join(PROJECT_ROOT, 'build', 'verify-gecko', 'visual-diff');
const BASELINES_DIR = path.join(PROJECT_ROOT, 'docs', 'visual-baselines');
const MANIFEST_PATH = path.join(SOM_DIR, 'vlm-critic-manifest.json');

const LAYOUT_SELECTORS = [
  '#navigator-toolbox',
  '#sidebar-box',
  '#sidebar-main',
  '#breeze-sidebar-urlbar',
  '#breeze-sidebar-url-label',
  '#breeze-space-header',
  '#breeze-space-dock',
  '#breeze-space-dock [data-action="open-settings"]',
  '#breeze-space-dock [data-action="new-space"]',
  '#breeze-top-window-bar',
  '#urlbar',
  '#tabbrowser-tabpanels',
  '.tabbrowser-tab[selected]',
];

const VISUAL_STATES = [
  {
    name: 'dark-docked',
    description: 'Dark theme (github) with vertical tabs docked on left over primary fixture page',
    look: 'dark',
    verticalTabs: true,
    compactToolbar: false,
    sidebarVisibility: 'always-show',
    revealSidebar: false,
    kind: 'fixture',
  },
  {
    name: 'light-docked',
    description: 'Light theme (github) with vertical tabs docked on left over primary fixture page',
    look: 'light',
    verticalTabs: true,
    compactToolbar: false,
    sidebarVisibility: 'always-show',
    revealSidebar: false,
    kind: 'fixture',
  },
  {
    name: 'dark-compact-revealed',
    description: 'Dark theme Compact Zen mode with floating sidebar hover-revealed',
    look: 'dark',
    verticalTabs: true,
    compactToolbar: true,
    sidebarVisibility: 'expand-on-hover',
    revealSidebar: true,
    kind: 'fixture',
  },
  {
    name: 'floating-urlbar-newtab',
    description: 'about:newtab with centered floating #urlbar command modal open',
    look: 'dark',
    verticalTabs: true,
    compactToolbar: false,
    sidebarVisibility: 'always-show',
    revealSidebar: false,
    kind: 'floating-urlbar-newtab',
  },
  {
    name: 'about-breeze-appearance',
    description: 'Unified about:breeze#appearance settings pane in dark theme',
    look: 'dark',
    verticalTabs: true,
    compactToolbar: false,
    sidebarVisibility: 'always-show',
    revealSidebar: false,
    kind: 'about-breeze-appearance',
  },
];

const VLM_CRITIC_RUBRIC = {
  protocol: 'analyze-then-judge',
  instructions: [
    'Step 1 (Analyze): Using the clean PNG and SoM PNG side by side, enumerate key regions by numeric SoM badge ID [N] and describe observed alignment, spacing, contrast, icon sharpness, and surface flatness.',
    'Step 2 (Diff Check): If a diff heatmap PNG is present, classify every bright magenta cluster as either an intended visual change, benign font-antialias jitter, or an unintended regression.',
    'Step 3 (Anti-Zen Compliance): Confirm zero frosted blur surfaces, zero decorative glow/shadow halos, clean crisp borders, and calm visual hierarchy.',
    'Step 4 (Judge): Score each criterion 1-5 and output a concise verdict (PASS | WARN | FAIL) citing exact SoM tag IDs [N] for every issue found.',
  ],
  criteria: [
    { id: 'layout-hierarchy', label: 'Clear visual hierarchy, breathing room, and alignment', passMin: 4 },
    { id: 'contrast-legibility', label: 'Crisp foreground/background legibility for labels and icons', passMin: 4 },
    { id: 'zero-clipping-overlap', label: 'No clipped text, duplicate controls, or overlapping hit targets', passMin: 5 },
    { id: 'anti-zen-minimalism', label: 'Solid flat surfaces, restrained chrome, calm density', passMin: 4 },
    { id: 'affordance-clarity', label: 'Interactive controls marked [N] look clickable and properly sized', passMin: 4 },
  ],
};

function parseArgs(argv) {
  let jsonOut = null;
  let updateBaselines = false;
  let ssimMin = 0.985;
  let maxRectDrift = 3;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--json-out=')) {
      jsonOut = arg.slice('--json-out='.length).trim() || null;
    } else if (arg === '--json-out' && i + 1 < argv.length) {
      jsonOut = argv[++i].trim() || null;
    } else if (arg === '--update-baselines') {
      updateBaselines = true;
    } else if (arg.startsWith('--ssim-min=')) {
      const parsed = Number.parseFloat(arg.slice('--ssim-min='.length));
      if (Number.isFinite(parsed)) ssimMin = parsed;
    } else if (arg === '--ssim-min' && i + 1 < argv.length) {
      const parsed = Number.parseFloat(argv[++i]);
      if (Number.isFinite(parsed)) ssimMin = parsed;
    } else if (arg.startsWith('--max-rect-drift=')) {
      const parsed = Number.parseFloat(arg.slice('--max-rect-drift='.length));
      if (Number.isFinite(parsed)) maxRectDrift = parsed;
    } else if (arg === '--max-rect-drift' && i + 1 < argv.length) {
      const parsed = Number.parseFloat(argv[++i]);
      if (Number.isFinite(parsed)) maxRectDrift = parsed;
    }
  }

  return { jsonOut, updateBaselines, ssimMin, maxRectDrift };
}

function rel(absPath) {
  return absPath ? path.relative(PROJECT_ROOT, absPath) : null;
}

function startFixtureServer() {
  const renderPage = (title, heading, subtitle) => `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>${title}</title>
    <style>
      :root { --bg: #0d1117; --fg: #e6edf3; --muted: #8b949e; --card: #161b22; --border: #30363d; }
      @media (prefers-color-scheme: light) {
        :root { --bg: #ffffff; --fg: #1f2328; --muted: #656d76; --card: #f6f8fa; --border: #d0d7de; }
      }
      body {
        margin: 0;
        padding: 48px 56px;
        font-family: Inter, system-ui, -apple-system, sans-serif;
        background: var(--bg);
        color: var(--fg);
        line-height: 1.65;
        min-height: 1400px;
      }
      .card {
        max-width: 680px;
        background: var(--card);
        border: 1px solid var(--border);
        border-radius: 10px;
        padding: 20px 24px;
      }
      h1 { margin: 0 0 8px; font-size: 22px; }
      p { margin: 0; color: var(--muted); }
    </style>
  </head>
  <body>
    <div class="card">
      <h1>${heading}</h1>
      <p>${subtitle}</p>
    </div>
  </body>
</html>`;

  const server = http.createServer((req, res) => {
    const urlPath = req.url || '/';
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    if (urlPath.startsWith('/secondary')) {
      res.end(
        renderPage(
          'Breeze — Secondary Reference Tab',
          'Secondary Reference Tab',
          'Inactive tab fixture for deterministic visual baseline capture.'
        )
      );
      return;
    }
    res.end(
      renderPage(
        'Breeze — Visual Baseline Fixture',
        'Visual Baseline Fixture',
        'Primary deterministic page for Set-of-Marks and pixel regression evaluation.'
      )
    );
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        server,
        url: `http://127.0.0.1:${server.address().port}`,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

async function captureChromePng(gecko, outFile) {
  if (typeof gecko.captureChromeScreenshot === 'function') {
    return gecko.captureChromeScreenshot(outFile);
  }
  return gecko.captureScreenshot(gecko.chromeContext, outFile);
}

async function waitForDelayedStartup(gecko, timeoutMs = 5000) {
  await gecko.chromeEval(
    `(async () => {
      if (window.gBrowserInit && !window.gBrowserInit.delayedStartupFinished) {
        await new Promise((resolve) => {
          const timer = setTimeout(() => {
            try {
              Services.obs.removeObserver(obs, "browser-delayed-startup-finished");
            } catch {}
            resolve();
          }, ${timeoutMs});
          const obs = {
            observe(subject) {
              if (subject !== window && subject?.wrappedJSObject !== window) return;
              clearTimeout(timer);
              try {
                Services.obs.removeObserver(obs, "browser-delayed-startup-finished");
              } catch {}
              resolve();
            },
          };
          Services.obs.addObserver(obs, "browser-delayed-startup-finished");
        });
      }
      return Boolean(window.gBrowserInit?.delayedStartupFinished);
    })()`,
    { awaitPromise: true }
  );
}

async function waitForBrowserPaint(gecko, settleMs = 240) {
  await gecko.chromeEval(
    `(async () => {
      await new Promise((resolve) => {
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(() => setTimeout(resolve, ${settleMs}));
        });
      });
      return true;
    })()`,
    { awaitPromise: true }
  );
}

async function waitForSelectedUrl(gecko, expectedPrefix, timeoutMs = 6000) {
  const raw = await gecko.chromeEval(
    `(async () => {
      const prefix = ${JSON.stringify(expectedPrefix)};
      const deadline = Date.now() + ${timeoutMs};
      while (Date.now() < deadline) {
        const spec = window.gBrowser?.currentURI?.spec || "";
        const busy = Boolean(window.gBrowser?.selectedTab?.hasAttribute?.("busy"));
        if (spec.startsWith(prefix) && !busy) {
          return JSON.stringify({ matched: true, spec });
        }
        await new Promise((r) => setTimeout(r, 60));
      }
      return JSON.stringify({ matched: false, spec: window.gBrowser?.currentURI?.spec || "" });
    })()`,
    { awaitPromise: true }
  );
  return JSON.parse(raw);
}

function buildLayoutSnapshotScript(stateName) {
  return `(() => {
    const doc = window.document;
    const selectors = ${JSON.stringify(LAYOUT_SELECTORS)};
    const r1 = (n) => Math.round(n * 10) / 10;

    function isVisible(el) {
      if (!el || typeof el.getBoundingClientRect !== "function") return false;
      const r = el.getBoundingClientRect();
      if (!(r.width > 0 && r.height > 0)) return false;
      let cur = el;
      while (cur && cur.nodeType === 1) {
        const cs = window.getComputedStyle(cur);
        if (cs.display === "none" || cs.visibility === "hidden" || cs.visibility === "collapse") {
          return false;
        }
        const op = Number.parseFloat(cs.opacity);
        if (Number.isFinite(op) && op <= 0.01) return false;
        cur = cur.parentElement;
      }
      return true;
    }

    const nodes = [];
    for (const selector of selectors) {
      const el = doc.querySelector(selector);
      if (!el || !isVisible(el)) continue;
      const rect = el.getBoundingClientRect();
      const cs = window.getComputedStyle(el);
      nodes.push({
        selector,
        id: el.id || null,
        tag: (el.tagName || "").toLowerCase(),
        rect: [r1(rect.x), r1(rect.y), r1(rect.width), r1(rect.height)],
        color: cs.color || "",
        bg: cs.backgroundColor || "",
      });
    }

    return JSON.stringify({
      state: ${JSON.stringify(stateName)},
      viewport: { width: window.innerWidth, height: window.innerHeight },
      nodes,
    });
  })()`;
}

function buildInjectSomScript({ includeContentMarks = false, maxMarks = 30 }) {
  return `(() => {
    const doc = window.document;
    const MAX_MARKS = ${JSON.stringify(maxMarks)};
    const INCLUDE_CONTENT = ${JSON.stringify(includeContentMarks)};
    const OVERLAY_ID = "breeze-som-overlay";

    const prev = doc.getElementById(OVERLAY_ID);
    if (prev) prev.remove();

    const r1 = (n) => Math.round(n * 10) / 10;

    function isVisibleInDoc(el, ownerWin) {
      if (!el || typeof el.getBoundingClientRect !== "function") return false;
      const r = el.getBoundingClientRect();
      if (!(r.width >= 6 && r.height >= 6)) return false;
      let cur = el;
      while (cur && cur.nodeType === 1) {
        const cs = ownerWin.getComputedStyle(cur);
        if (cs.display === "none" || cs.visibility === "hidden" || cs.visibility === "collapse") {
          return false;
        }
        const op = Number.parseFloat(cs.opacity);
        if (Number.isFinite(op) && op <= 0.01) return false;
        cur = cur.parentElement;
      }
      return true;
    }

    function buildSelector(el, prefix = "") {
      if (el.id) return prefix + "#" + el.id;
      const action = el.getAttribute?.("data-action");
      if (action) return prefix + el.tagName.toLowerCase() + '[data-action="' + action + '"]';
      const cls =
        typeof el.className === "string" && el.className.trim()
          ? "." + el.className.trim().split(/\\s+/).slice(0, 2).join(".")
          : "";
      return prefix + (el.tagName || "node").toLowerCase() + cls;
    }

    function buildLabel(el) {
      const candidates = [
        el.getAttribute?.("aria-label"),
        el.getAttribute?.("title"),
        el.getAttribute?.("tooltiptext"),
        el.getAttribute?.("label"),
        el.getAttribute?.("data-action"),
        el.textContent,
        el.id,
      ];
      for (const raw of candidates) {
        const text = String(raw || "").replace(/\\s+/g, " ").trim();
        if (text) return text.slice(0, 64);
      }
      return (el.tagName || "el").toLowerCase();
    }

    const candidates = [];
    const seen = new Set();

    function addCandidate(el, ownerWin, offsetX = 0, offsetY = 0, selectorPrefix = "") {
      if (!el || seen.has(el) || candidates.length >= MAX_MARKS) return;
      if (!isVisibleInDoc(el, ownerWin)) return;
      const r = el.getBoundingClientRect();
      const x = r.left + offsetX;
      const y = r.top + offsetY;
      if (x + r.width <= 0 || y + r.height <= 0 || x >= window.innerWidth || y >= window.innerHeight) {
        return;
      }
      seen.add(el);
      candidates.push({
        id: el.id || null,
        selector: buildSelector(el, selectorPrefix),
        label: buildLabel(el),
        rect: [r1(x), r1(y), r1(r.width), r1(r.height)],
      });
    }

    // Priority chrome interactive elements (covers docked, compact-revealed, and modal states).
    const chromeSelectors = [
      "#breeze-sidebar-urlbar button",
      "#breeze-sidebar-urlbar #breeze-sidebar-url-label",
      "#breeze-space-header .breeze-space-header-main",
      "#breeze-space-dock button",
      ".tabbrowser-tab",
      "#breeze-top-window-bar button",
      "#urlbar-input",
      "#urlbar .urlbarView-row",
      "#PanelUI-menu-button",
      "#back-button",
      "#forward-button",
      "#reload-button",
      "#tabs-newtab-button",
    ];
    for (const sel of chromeSelectors) {
      if (candidates.length >= MAX_MARKS) break;
      for (const el of doc.querySelectorAll(sel)) {
        if (candidates.length >= MAX_MARKS) break;
        addCandidate(el, window, 0, 0, "");
      }
    }

    // For internal about:breeze / about:newtab states, include visible interactive controls
    // translated by the active <browser> frame bounds so VLM critics can reference them directly.
    if (INCLUDE_CONTENT && candidates.length < MAX_MARKS) {
      const browserEl = window.gBrowser?.selectedBrowser;
      const contentDoc = browserEl?.contentDocument;
      const contentWin = browserEl?.contentWindow;
      if (browserEl && contentDoc && contentWin) {
        const bRect = browserEl.getBoundingClientRect();
        const contentSelectors = [
          ".rail-item",
          ".theme-card",
          "button",
          "input",
          "select",
          "a[href]",
        ];
        for (const sel of contentSelectors) {
          if (candidates.length >= MAX_MARKS) break;
          for (const el of contentDoc.querySelectorAll(sel)) {
            if (candidates.length >= MAX_MARKS) break;
            addCandidate(el, contentWin, bRect.left, bRect.top, "content:");
          }
        }
      }
    }

    // Build non-interactive overlay using pure DOM APIs (no raw HTML parsing).
    const overlay = doc.createElement("div");
    overlay.id = OVERLAY_ID;
    overlay.style.position = "fixed";
    overlay.style.left = "0";
    overlay.style.top = "0";
    overlay.style.width = "100vw";
    overlay.style.height = "100vh";
    overlay.style.pointerEvents = "none";
    overlay.style.zIndex = "2147483647";
    overlay.style.overflow = "hidden";

    const map = {};
    for (let i = 0; i < candidates.length; i++) {
      const tagNumber = i + 1;
      const item = candidates[i];
      map[String(tagNumber)] = item;

      const [x, y, w, h] = item.rect;

      const outline = doc.createElement("div");
      outline.style.position = "fixed";
      outline.style.left = x + "px";
      outline.style.top = y + "px";
      outline.style.width = w + "px";
      outline.style.height = h + "px";
      outline.style.border = "1.5px solid #ff00cc";
      outline.style.boxSizing = "border-box";
      outline.style.pointerEvents = "none";
      overlay.appendChild(outline);

      const badge = doc.createElement("div");
      badge.textContent = String(tagNumber);
      badge.style.position = "fixed";
      badge.style.left = Math.max(0, Math.min(window.innerWidth - 20, x)) + "px";
      badge.style.top = Math.max(0, Math.min(window.innerHeight - 16, y)) + "px";
      badge.style.minWidth = "16px";
      badge.style.height = "15px";
      badge.style.padding = "0 3px";
      badge.style.background = "#d100a8";
      badge.style.color = "#ffffff";
      badge.style.fontFamily = "monospace";
      badge.style.fontSize = "10px";
      badge.style.fontWeight = "700";
      badge.style.lineHeight = "15px";
      badge.style.textAlign = "center";
      badge.style.borderRadius = "3px";
      badge.style.border = "1px solid #ffffff";
      badge.style.boxSizing = "border-box";
      badge.style.pointerEvents = "none";
      overlay.appendChild(badge);
    }

    const host = doc.documentElement || doc.body;
    host.appendChild(overlay);

    return JSON.stringify({
      markCount: candidates.length,
      map,
    });
  })()`;
}

function compareLayoutSnapshots(baselineLayout, currentLayout, maxRectDrift) {
  const baseBySel = new Map((baselineLayout?.nodes || []).map((n) => [n.selector, n]));
  const currBySel = new Map((currentLayout?.nodes || []).map((n) => [n.selector, n]));
  const drifts = [];
  const added = [];

  for (const [selector, baseNode] of baseBySel) {
    const currNode = currBySel.get(selector);
    if (!currNode) {
      drifts.push({
        selector,
        kind: 'missing',
        baselineRect: baseNode.rect,
        currentRect: null,
        maxDelta: null,
      });
      continue;
    }
    const deltas = baseNode.rect.map((v, i) => Math.abs((currNode.rect[i] ?? 0) - v));
    const maxDelta = Math.round(Math.max(...deltas) * 10) / 10;
    if (maxDelta > maxRectDrift) {
      drifts.push({
        selector,
        kind: 'moved-or-resized',
        baselineRect: baseNode.rect,
        currentRect: currNode.rect,
        deltas: deltas.map((d) => Math.round(d * 10) / 10),
        maxDelta,
      });
    }
  }

  for (const selector of currBySel.keys()) {
    if (!baseBySel.has(selector)) added.push(selector);
  }

  return {
    comparedNodes: baseBySel.size,
    driftCount: drifts.length,
    drifts,
    addedSelectors: added,
  };
}

export async function runVisualSomEval({
  updateBaselines = false,
  ssimMin = 0.985,
  maxRectDrift = 3,
} = {}) {
  const t0 = performance.now();
  fs.mkdirSync(CURRENT_DIR, { recursive: true });
  fs.mkdirSync(SOM_DIR, { recursive: true });
  fs.mkdirSync(DIFF_DIR, { recursive: true });
  if (updateBaselines) {
    fs.mkdirSync(BASELINES_DIR, { recursive: true });
  }

  const checks = [];
  const stateReports = [];
  let ghostWindows = null;

  async function runCheck(name, fn) {
    const c0 = performance.now();
    try {
      const detail = await fn();
      checks.push({
        name,
        ok: true,
        durationMs: Math.round(performance.now() - c0),
        detail: detail ?? null,
      });
    } catch (err) {
      checks.push({
        name,
        ok: false,
        durationMs: Math.round(performance.now() - c0),
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const fixture = await startFixtureServer();
  const gecko = await launchGeckoBiDi({
    name: 'eval-visual-som',
    applyBreezePrefs: true,
    loadBreezeOverlayCss: true,
    extraPrefs: {
      'breeze.onboarding.completed': true,
      'breeze.onboarding.suppressAutoOpen': true,
      'remote.prefs.recommended': false,
      'browser.newtabpage.activity-stream.testing.shouldInitializeFeeds': true,
    },
  });

  try {
    const moduleBase = await gecko.registerBreezeModules();
    const modSpec = (name) => JSON.stringify(`${moduleBase}${name}`);
    const primaryUrl = `${fixture.url}/primary`;
    const secondaryUrl = `${fixture.url}/secondary`;

    await gecko.navigate(gecko.contentContext, primaryUrl);
    await waitForDelayedStartup(gecko, 5000);

    // Attach Breeze chrome controllers once and add a deterministic secondary tab.
    await gecko.chromeEval(
      `(async () => {
        const themesMod = ChromeUtils.importESModule(${modSpec('BreezeThemes.sys.mjs')});
        const layoutMod = ChromeUtils.importESModule(${modSpec('BreezeLayout.sys.mjs')});
        const spacesMod = ChromeUtils.importESModule(${modSpec('BreezeSpaces.sys.mjs')});
        const shieldMod = ChromeUtils.importESModule(${modSpec('BreezeShield.sys.mjs')});
        const sbUrlbarMod = ChromeUtils.importESModule(${modSpec('BreezeSidebarUrlBar.sys.mjs')});
        themesMod.attachThemeController(window);
        layoutMod.attachLayoutController(window);
        spacesMod.attachSpacesController(window);
        shieldMod.attachShieldController(window);
        sbUrlbarMod.attachSidebarUrlBarController?.(window);

        const primaryTab = window.gBrowser.selectedTab;
        const secondaryTab = window.gBrowser.addTrustedTab(${JSON.stringify(secondaryUrl)});
        await new Promise((resolve) => {
          const deadline = Date.now() + 4000;
          const tick = () => {
            const busy = Boolean(secondaryTab.hasAttribute?.("busy"));
            const title = secondaryTab.label || "";
            if ((!busy && title.includes("Secondary Reference")) || Date.now() >= deadline) {
              resolve();
              return;
            }
            setTimeout(tick, 50);
          };
          tick();
        });
        window.gBrowser.selectedTab = primaryTab;
        return true;
      })()`,
      { awaitPromise: true }
    );
    await waitForBrowserPaint(gecko, 220);

    for (const st of VISUAL_STATES) {
      await runCheck(`State [${st.name}]: capture, SoM overlay, layout snapshot & baseline diff`, async () => {
        const cleanPngPath = path.join(CURRENT_DIR, `${st.name}.png`);
        const layoutJsonPath = path.join(CURRENT_DIR, `${st.name}.layout.json`);
        const somPngPath = path.join(SOM_DIR, `${st.name}-som.png`);
        const somJsonPath = path.join(SOM_DIR, `${st.name}-som.json`);
        const diffPngPath = path.join(DIFF_DIR, `${st.name}-diff.png`);
        const baselinePngPath = path.join(BASELINES_DIR, `${st.name}.png`);
        const baselineLayoutPath = path.join(BASELINES_DIR, `${st.name}.layout.json`);

        // Ensure clean state before configuring the target visual state.
        await gecko.chromeEval(`(() => {
          const layoutMod = ChromeUtils.importESModule(${modSpec('BreezeLayout.sys.mjs')});
          try { layoutMod.closeFloatingUrlBar?.(window); } catch {}
          try { window.gURLBar?.view?.close?.(); } catch {}
          try { window.document.getElementById("breeze-som-overlay")?.remove(); } catch {}
          return true;
        })()`);

        // Apply base theme & layout prefs for this state.
        await gecko.chromeEval(
          `(async () => {
            const themesMod = ChromeUtils.importESModule(${modSpec('BreezeThemes.sys.mjs')});
            const layoutMod = ChromeUtils.importESModule(${modSpec('BreezeLayout.sys.mjs')});
            Services.prefs.setStringPref("breeze.theme.look", ${JSON.stringify(st.look)});
            Services.prefs.setBoolPref("sidebar.verticalTabs", ${JSON.stringify(st.verticalTabs)});
            Services.prefs.setBoolPref("breeze.ui.compactToolbar", ${JSON.stringify(st.compactToolbar)});
            Services.prefs.setStringPref("sidebar.visibility", ${JSON.stringify(st.sidebarVisibility)});
            Services.prefs.setBoolPref("sidebar.position_start", true);
            Services.prefs.setStringPref("breeze.ui.sidebarWidth", "m");
            Services.prefs.setBoolPref("breeze.ui.sidebarUrlBar", true);
            themesMod.applyThemeToWindow(window, { themeId: "github", look: ${JSON.stringify(st.look)} });
            layoutMod.syncLayoutAttributes(window);
            if (${JSON.stringify(st.revealSidebar)}) {
              layoutMod.revealFloatingSidebar(window);
            } else {
              layoutMod.hideFloatingSidebar(window, { immediate: true });
            }
            return true;
          })()`,
          { awaitPromise: true }
        );

        let includeContentMarks = false;
        if (st.kind === 'fixture') {
          await gecko.navigate(gecko.contentContext, primaryUrl);
          await waitForSelectedUrl(gecko, primaryUrl, 5000);
          await waitForBrowserPaint(gecko, 220);
        } else if (st.kind === 'floating-urlbar-newtab') {
          includeContentMarks = true;
          await gecko.navigate(gecko.contentContext, 'about:newtab');
          await waitForSelectedUrl(gecko, 'about:newtab', 5000);
          await gecko.chromeEval(
            `(async () => {
              const layoutMod = ChromeUtils.importESModule(${modSpec('BreezeLayout.sys.mjs')});
              layoutMod.openFloatingUrlBar(window, { initialValue: "" });
              if (window.gURLBar) {
                window.gURLBar.value = "";
                window.gURLBar.inputField?.dispatchEvent(new window.Event("input", { bubbles: true }));
                window.gURLBar.startQuery?.({ searchString: "", allowAutofill: false });
              }
              await new Promise((r) => setTimeout(r, 220));
              return true;
            })()`,
            { awaitPromise: true }
          );
          await waitForBrowserPaint(gecko, 180);
        } else if (st.kind === 'about-breeze-appearance') {
          includeContentMarks = true;
          await gecko.navigate(gecko.contentContext, 'about:breeze#appearance');
          await waitForSelectedUrl(gecko, 'about:breeze', 6000);
          await gecko.chromeEval(
            `(async () => {
              const deadline = Date.now() + 5000;
              while (Date.now() < deadline) {
                const doc = window.gBrowser?.selectedBrowser?.contentDocument;
                if (doc && doc.readyState === "complete" && doc.querySelectorAll(".theme-card").length > 0) {
                  break;
                }
                await new Promise((r) => setTimeout(r, 60));
              }
              return true;
            })()`,
            { awaitPromise: true }
          );
          await waitForBrowserPaint(gecko, 220);
        }

        // 1. Clean chrome PNG screenshot + non-blank variance check.
        const cleanBuf = await captureChromePng(gecko, cleanPngPath);
        const decodedClean = decodePng(cleanBuf);
        const variance = computeImageVariance(decodedClean.rgba);
        assert.ok(
          variance > 1,
          `[${st.name}] Clean screenshot appears blank/solid-color (variance=${variance})`
        );

        // 2. Structural Layout Tree Snapshot.
        const layoutRaw = await gecko.chromeEval(buildLayoutSnapshotScript(st.name));
        const layoutSnapshot = JSON.parse(layoutRaw);
        fs.writeFileSync(layoutJsonPath, `${JSON.stringify(layoutSnapshot, null, 2)}\n`, 'utf8');

        // 3. Temporary Set-of-Marks (SoM) overlay capture with guaranteed removal in finally.
        let somData = null;
        try {
          const somRaw = await gecko.chromeEval(
            buildInjectSomScript({ includeContentMarks, maxMarks: 30 })
          );
          somData = JSON.parse(somRaw);
          await waitForBrowserPaint(gecko, 120);
          await captureChromePng(gecko, somPngPath);
          fs.writeFileSync(somJsonPath, `${JSON.stringify(somData, null, 2)}\n`, 'utf8');
        } finally {
          await gecko.chromeEval(`(() => {
            window.document.getElementById("breeze-som-overlay")?.remove();
            return !window.document.getElementById("breeze-som-overlay");
          })()`);
        }

        assert.ok(
          somData && somData.markCount >= 5,
          `[${st.name}] Expected >= 5 SoM marks, got ${somData?.markCount ?? 0}`
        );

        // Close floating URL bar modal right after capturing its state.
        if (st.kind === 'floating-urlbar-newtab') {
          await gecko.chromeEval(`(() => {
            const layoutMod = ChromeUtils.importESModule(${modSpec('BreezeLayout.sys.mjs')});
            try { layoutMod.closeFloatingUrlBar?.(window); } catch {}
            try { window.gURLBar?.view?.close?.(); } catch {}
            return true;
          })()`).catch(() => {});
        }

        // 4. Baseline seed OR visual + structural regression comparison.
        let baselineStatus = 'uninitialized';
        let diffWritten = false;
        let pixelDiff = null;
        let layoutDiff = null;

        if (updateBaselines) {
          fs.copyFileSync(cleanPngPath, baselinePngPath);
          fs.copyFileSync(layoutJsonPath, baselineLayoutPath);
          baselineStatus = 'updated';
        } else if (fs.existsSync(baselinePngPath)) {
          const baselineBuf = fs.readFileSync(baselinePngPath);
          const cmp = comparePngBuffers(baselineBuf, cleanBuf, { channelTolerance: 10 });
          pixelDiff = {
            width: cmp.width,
            height: cmp.height,
            sizeMismatch: cmp.sizeMismatch,
            diffPixelCount: cmp.diffPixelCount,
            diffPct: cmp.diffPct,
            meanAbsDelta: cmp.meanAbsDelta,
            blockSsim: cmp.blockSsim,
          };

          if (cmp.diffPixelCount > 0) {
            fs.writeFileSync(diffPngPath, cmp.diffPngBuffer);
            diffWritten = true;
          }

          if (fs.existsSync(baselineLayoutPath)) {
            const baselineLayout = JSON.parse(fs.readFileSync(baselineLayoutPath, 'utf8'));
            layoutDiff = compareLayoutSnapshots(baselineLayout, layoutSnapshot, maxRectDrift);
          }

          const ssimPass = !cmp.sizeMismatch && cmp.blockSsim >= ssimMin;
          const layoutPass = !layoutDiff || layoutDiff.driftCount === 0;
          baselineStatus = ssimPass && layoutPass ? 'matched' : 'regressed';

          assert.equal(
            cmp.sizeMismatch,
            false,
            `[${st.name}] Screenshot dimensions changed vs baseline (diff=${cmp.width}x${cmp.height})`
          );
          assert.ok(
            cmp.blockSsim >= ssimMin,
            `[${st.name}] Block SSIM ${cmp.blockSsim} < threshold ${ssimMin} (diffPct=${cmp.diffPct}%, diffPng=${rel(diffPngPath)})`
          );
          assert.equal(
            layoutDiff?.driftCount ?? 0,
            0,
            `[${st.name}] Layout rect drift > ${maxRectDrift}px detected: ${JSON.stringify(layoutDiff?.drifts)}`
          );
        }

        const report = {
          state: st.name,
          description: st.description,
          dimensions: { width: decodedClean.width, height: decodedClean.height },
          imageVariance: variance,
          layoutNodeCount: layoutSnapshot.nodes.length,
          somMarkCount: somData.markCount,
          baselineStatus,
          cleanPng: rel(cleanPngPath),
          layoutJson: rel(layoutJsonPath),
          somPng: rel(somPngPath),
          somMapJson: rel(somJsonPath),
          diffPng: diffWritten ? rel(diffPngPath) : null,
          baselinePng: fs.existsSync(baselinePngPath) ? rel(baselinePngPath) : null,
          metrics: {
            pixelDiff,
            layoutDiff,
          },
        };
        stateReports.push(report);
        return report;
      });
    }

    // Zero ghost windows gate before closing.
    await runCheck('Cleanup: Zero ghost windows gate', async () => {
      ghostWindows = await gecko.chromeEval(
        `(async () => {
          for (let i = 0; i < 3; i++) {
            Cu.forceGC();
            Cu.forceCC();
            await new Promise((r) => setTimeout(r, 120));
          }
          return Cc["@mozilla.org/memory-reporter-manager;1"]
            .getService(Ci.nsIMemoryReporterManager)
            .ghostWindows;
        })()`,
        { awaitPromise: true }
      );
      assert.equal(ghostWindows, 0, `Expected 0 ghost windows, found ${ghostWindows}`);
      return { ghostWindows };
    });
  } finally {
    await gecko.close();
    await fixture.close();
  }

  const manifest = {
    generatedAt: new Date().toISOString(),
    baselineMode: updateBaselines ? 'update' : 'compare',
    ssimMin,
    maxRectDrift,
    rubric: VLM_CRITIC_RUBRIC,
    states: stateReports,
  };
  fs.writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  const passed = checks.filter((c) => c.ok).length;
  const failed = checks.length - passed;
  return {
    ok: failed === 0,
    durationMs: Math.round(performance.now() - t0),
    baselineMode: updateBaselines ? 'update' : 'compare',
    states: stateReports,
    manifestPath: rel(MANIFEST_PATH),
    checks,
    summary: {
      totalChecks: checks.length,
      passed,
      failed,
      statesCaptured: stateReports.length,
      baselinesUpdated: stateReports.filter((s) => s.baselineStatus === 'updated').length,
      baselinesMatched: stateReports.filter((s) => s.baselineStatus === 'matched').length,
      baselinesUninitialized: stateReports.filter((s) => s.baselineStatus === 'uninitialized').length,
      baselinesRegressed: stateReports.filter((s) => s.baselineStatus === 'regressed').length,
      ghostWindows,
    },
  };
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  const opts = parseArgs(process.argv.slice(2));
  const report = await runVisualSomEval(opts);
  const payload = `${JSON.stringify(report, null, 2)}\n`;
  if (opts.jsonOut) {
    fs.mkdirSync(path.dirname(path.resolve(opts.jsonOut)), { recursive: true });
    fs.writeFileSync(path.resolve(opts.jsonOut), payload, 'utf8');
  }
  process.stdout.write(payload);
  process.exit(report.ok ? 0 : 1);
}
