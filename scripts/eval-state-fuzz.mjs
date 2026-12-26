#!/usr/bin/env node
/**
 * Breeze Pairwise Config Sweep & Seeded Stateful Chrome Fuzzer
 *
 * Launches 1 single sequential Gecko BiDi session (14 GiB RAM safe) against a
 * local http://127.0.0.1:0 fixture server and executes:
 *
 *   Check 1 — Pairwise Configuration Sweep:
 *     Covers 100% of all 2-wise pairs across:
 *       theme (5) × look (2) × layout (3) × sidebarSide (2) ×
 *       sidebarWidth (3) × roomyTabs (2) × devPixelsPerPx (2)
 *     Proves 100% pair coverage via `verifyPairwiseCoverage`, applies each
 *     config, audits theme/look attributes, console error deltas, pairwise
 *     bounding-box collisions (> 1.5px overlap in X & Y) with mandatory
 *     checkedCount > 0 floor, and usable content viewport size (>= 400×300).
 *     Also runs a narrow-window check (900×640 via window.resizeTo when
 *     supported) and resets `layout.css.devPixelsPerPx` to `-1` in `finally`.
 *
 *   Check 2 — Seeded Stateful Action-Sequence Fuzzer + Delta-Debugging Shrinker:
 *     Creates 2 Spaces (`Personal`, `FuzzWork`) and 2 tabs, executes `--steps`
 *     (default 20) seeded pseudo-random chrome actions, and checks universal
 *     invariants after EVERY step:
 *       1. `gBrowser.visibleTabs.length >= 1`
 *       2. Mutual-exclusion overlay check (`openOverlays.length <= 1` among
 *          floating URL bar, site card, and space menu)
 *       3. When floating URL bar is closed, `#breeze-floating-urlbar-backdrop`
 *          does not intercept pointer events and viewport center is not occluded
 *          by a Breeze overlay
 *       4. Zero uncaught chrome console errors delta
 *     On failure at step `k`, runs a binary-chop / 1-minimal delta-debugging
 *     shrinker to output `minimalRepro: [...]`.
 *
 *   Check 3 — Zero Ghost Windows after closing overlays/auxiliary tabs + GC/CC.
 *
 * CLI:
 *   node scripts/eval-state-fuzz.mjs [--json-out=<path>] [--seed=<int>]
 *                                    [--steps=<int>] [--max-configs=<int>]
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchGeckoBiDi } from './lib/gecko-bidi.mjs';
import {
  createSeededRng,
  generatePairwise,
  verifyPairwiseCoverage,
} from './lib/pairwise.mjs';

export const PAIRWISE_DIMENSIONS = [
  { name: 'theme', values: ['github', 'ocean-slate', 'tokyo-night', 'nord', 'rose-pine'] },
  { name: 'look', values: ['dark', 'light'] },
  { name: 'layout', values: ['docked', 'compact-zen', 'top-strip'] },
  { name: 'sidebarSide', values: ['left', 'right'] },
  { name: 'sidebarWidth', values: ['s', 'm', 'l'] },
  { name: 'roomyTabs', values: [false, true] },
  { name: 'devPixelsPerPx', values: ['1.0', '1.25'] },
];

export const FUZZ_ACTIONS = [
  'openFloatingUrlbar',
  'closeFloatingUrlbar',
  'toggleCompactZen',
  'revealSidebar',
  'hideSidebar',
  'switchNextSpace',
  'newTab',
  'closeExtraTab',
  'togglePinTab',
  'openSiteCard',
  'closeSiteCard',
  'openSpaceMenu',
  'closeSpaceMenu',
  'toggleLook',
];

const IGNORE_CONSOLE_PATTERNS = [
  /CanCreateUserNamespace/i,
  /RenderCompositorSWGL/i,
  /You are running in headless mode/i,
];

const ERROR_CONSOLE_PATTERNS = [
  { key: 'InvalidStateError', regex: /InvalidStateError/ },
  { key: 'TypeError', regex: /TypeError:/ },
  { key: 'ReferenceError', regex: /ReferenceError:/ },
  { key: 'SyntaxError', regex: /SyntaxError:/ },
  { key: 'NS_ERROR', regex: /NS_ERROR_/ },
  { key: 'SecurityError', regex: /SecurityError/ },
  { key: 'DOMException', regex: /DOMException/ },
  { key: 'Uncaught', regex: /\bUncaught\b/ },
  { key: 'ContentSecurityPolicy', regex: /Content-Security-Policy/i },
  { key: 'MissingTranslation', regex: /Missing translation/i },
  { key: 'L10nError', regex: /\bL10n\b.*(?:error|fail|missing)|Fluent.*(?:error|fail|missing)/i },
  { key: 'JSWindowActorParent', regex: /JSWindowActorParent/ },
  { key: 'BreezeInitFailed', regex: /BreezeInit failed/ },
  { key: 'BreezeFailed', regex: /Breeze.*failed/i },
];

const OVERLAP_THRESHOLD_PX = 1.5;
const MIN_VIEWPORT_WIDTH_PX = 400;
const MIN_VIEWPORT_HEIGHT_PX = 300;
const MAX_SHRINK_REPLAYS = 40;

function parseArgs(argv) {
  let jsonOut = null;
  let seed = 42;
  let steps = 20;
  let maxConfigs = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--json-out=')) {
      jsonOut = arg.slice('--json-out='.length).trim() || null;
    } else if (arg === '--json-out' && i + 1 < argv.length) {
      jsonOut = argv[++i].trim() || null;
    } else if (arg.startsWith('--seed=')) {
      const n = Number.parseInt(arg.slice('--seed='.length), 10);
      if (Number.isFinite(n)) seed = n;
    } else if (arg === '--seed' && i + 1 < argv.length) {
      const n = Number.parseInt(argv[++i], 10);
      if (Number.isFinite(n)) seed = n;
    } else if (arg.startsWith('--steps=')) {
      const n = Number.parseInt(arg.slice('--steps='.length), 10);
      if (Number.isFinite(n) && n >= 0) steps = n;
    } else if (arg === '--steps' && i + 1 < argv.length) {
      const n = Number.parseInt(argv[++i], 10);
      if (Number.isFinite(n) && n >= 0) steps = n;
    } else if (arg.startsWith('--max-configs=')) {
      const n = Number.parseInt(arg.slice('--max-configs='.length), 10);
      if (Number.isFinite(n) && n > 0) maxConfigs = n;
    } else if (arg === '--max-configs' && i + 1 < argv.length) {
      const n = Number.parseInt(argv[++i], 10);
      if (Number.isFinite(n) && n > 0) maxConfigs = n;
    }
  }

  return { jsonOut, seed, steps, maxConfigs };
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
        padding: 40px 48px;
        font-family: Inter, system-ui, -apple-system, sans-serif;
        background: var(--bg);
        color: var(--fg);
        min-height: 1200px;
      }
      .card {
        max-width: 640px;
        background: var(--card);
        border: 1px solid var(--border);
        border-radius: 10px;
        padding: 20px 24px;
      }
      p { color: var(--muted); }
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
          'Breeze Fuzz — Secondary Tab',
          'Secondary Tab',
          'Fixture page for pairwise layout sweep and stateful chrome fuzzing.'
        )
      );
      return;
    }
    res.end(
      renderPage(
        'Breeze Fuzz — Primary Tab',
        'Primary Tab',
        'Fixture page for pairwise layout sweep and stateful chrome fuzzing.'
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

function scanOutputLinesForErrors(rawChunk) {
  const lines = String(rawChunk || '').split(/\r?\n/);
  const errors = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (IGNORE_CONSOLE_PATTERNS.some((re) => re.test(line))) continue;
    for (const { key, regex } of ERROR_CONSOLE_PATTERNS) {
      if (regex.test(line)) {
        errors.push({ pattern: key, line: line.slice(0, 400) });
        break;
      }
    }
  }
  return errors;
}

function createLogDeltaTracker(gecko) {
  let prevLen = 0;
  let prevTail = '';

  const snapshot = () => {
    const log = gecko.getOutputLog() || '';
    prevLen = log.length;
    prevTail = log.slice(-256);
  };

  const drainErrors = () => {
    const log = gecko.getOutputLog() || '';
    let delta = '';
    if (log.length >= prevLen && (prevTail === '' || log.slice(prevLen - prevTail.length, prevLen) === prevTail)) {
      delta = log.slice(prevLen);
    } else if (prevTail) {
      const idx = log.lastIndexOf(prevTail);
      delta = idx !== -1 ? log.slice(idx + prevTail.length) : log;
    } else {
      delta = log;
    }
    prevLen = log.length;
    prevTail = log.slice(-256);
    return scanOutputLinesForErrors(delta);
  };

  return { snapshot, drainErrors };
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

function layoutPrefsFor(layoutName) {
  if (layoutName === 'compact-zen') {
    return {
      verticalTabs: true,
      compactToolbar: true,
      sidebarVisibility: 'expand-on-hover',
      revealSidebar: true,
    };
  }
  if (layoutName === 'top-strip') {
    return {
      verticalTabs: false,
      compactToolbar: false,
      sidebarVisibility: 'always-show',
      revealSidebar: false,
    };
  }
  return {
    verticalTabs: true,
    compactToolbar: false,
    sidebarVisibility: 'always-show',
    revealSidebar: false,
  };
}

function buildPairwiseProbeScript({ modSpecBase, config }) {
  const layoutState = layoutPrefsFor(config.layout);
  return `(async () => {
    const CONFIG = ${JSON.stringify(config)};
    const LAYOUT = ${JSON.stringify(layoutState)};
    const OVERLAP_THRESHOLD = ${OVERLAP_THRESHOLD_PX};
    const themesMod = ChromeUtils.importESModule(${JSON.stringify(`${modSpecBase}BreezeThemes.sys.mjs`)});
    const layoutMod = ChromeUtils.importESModule(${JSON.stringify(`${modSpecBase}BreezeLayout.sys.mjs`)});
    const doc = window.document;
    const root = doc.documentElement;
    const round1 = (n) => Math.round(n * 10) / 10;

    Services.prefs.setStringPref("breeze.theme.id", CONFIG.theme);
    Services.prefs.setStringPref("breeze.theme.look", CONFIG.look);
    Services.prefs.setBoolPref("breeze.ui.roomyTabs", Boolean(CONFIG.roomyTabs));
    Services.prefs.setBoolPref("sidebar.verticalTabs", LAYOUT.verticalTabs);
    Services.prefs.setBoolPref("breeze.ui.compactToolbar", LAYOUT.compactToolbar);
    Services.prefs.setStringPref("sidebar.visibility", LAYOUT.sidebarVisibility);
    Services.prefs.setBoolPref("sidebar.position_start", CONFIG.sidebarSide === "left");
    Services.prefs.setStringPref("breeze.ui.sidebarWidth", CONFIG.sidebarWidth);
    Services.prefs.setBoolPref("breeze.ui.sidebarUrlBar", true);
    Services.prefs.setStringPref("layout.css.devPixelsPerPx", String(CONFIG.devPixelsPerPx));

    themesMod.applyThemeToWindow(window, {
      themeId: CONFIG.theme,
      look: CONFIG.look,
      roomyTabs: Boolean(CONFIG.roomyTabs),
    });
    layoutMod.syncLayoutAttributes(window);
    if (LAYOUT.revealSidebar) {
      layoutMod.revealFloatingSidebar(window);
    } else {
      layoutMod.hideFloatingSidebar(window, { immediate: true });
    }

    await new Promise((r) =>
      window.requestAnimationFrame(() => window.requestAnimationFrame(() => setTimeout(r, 140)))
    );

    const appliedTheme = root.getAttribute("breeze-theme");
    const appliedLook = root.getAttribute("breeze-look");
    const appliedRoomy = root.getAttribute("breeze-roomy-tabs");

    function describeEl(el) {
      if (!el) return "null";
      const tag = (el.tagName || el.nodeName || "node").toLowerCase();
      const id = el.id ? "#" + el.id : "";
      const cls =
        typeof el.className === "string" && el.className.trim()
          ? "." + el.className.trim().split(/\\s+/).slice(0, 3).join(".")
          : "";
      return tag + id + cls;
    }

    function getParentAcrossShadow(node) {
      if (!node) return null;
      if (node.parentElement) return node.parentElement;
      const rootNode = typeof node.getRootNode === "function" ? node.getRootNode() : null;
      return rootNode && rootNode.host ? rootNode.host : null;
    }

    function isTrulyVisible(el) {
      if (!el || typeof el.getBoundingClientRect !== "function") return false;
      const r = el.getBoundingClientRect();
      if (!(r.width > 0 && r.height > 0)) return false;
      let cur = el;
      let effectiveOpacity = 1;
      while (cur && cur.nodeType === 1) {
        const cs = window.getComputedStyle(cur);
        if (cs.display === "none" || cs.visibility === "hidden" || cs.visibility === "collapse") {
          return false;
        }
        const op = Number.parseFloat(cs.opacity);
        if (Number.isFinite(op)) {
          if (op === 0) return false;
          effectiveOpacity *= op;
          if (effectiveOpacity <= 0.01) return false;
        }
        cur = getParentAcrossShadow(cur);
      }
      return true;
    }

    function rectOf(el) {
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    }

    const collisions = [];
    let checkedCount = 0;
    let pairCount = 0;

    function auditScope(scopeLabel, elements) {
      const visible = elements.filter((el) => el && isTrulyVisible(el));
      checkedCount += visible.length;
      for (let i = 0; i < visible.length; i++) {
        for (let j = i + 1; j < visible.length; j++) {
          const aEl = visible[i];
          const bEl = visible[j];
          if (aEl.contains(bEl) || bEl.contains(aEl)) continue;
          pairCount += 1;
          const a = rectOf(aEl);
          const b = rectOf(bEl);
          const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
          const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          if (overlapX > OVERLAP_THRESHOLD && overlapY > OVERLAP_THRESHOLD) {
            collisions.push({
              scope: scopeLabel,
              a: describeEl(aEl),
              b: describeEl(bEl),
              overlapX: round1(overlapX),
              overlapY: round1(overlapY),
            });
          }
        }
      }
    }

    const tabs = Array.from(doc.querySelectorAll(".tabbrowser-tab")).filter((t) => isTrulyVisible(t));
    const tabSubSelectors = [".tab-icon-stack", ".tab-label-container", ".tab-close-button", ".tab-context-line"];
    for (let idx = 0; idx < tabs.length; idx++) {
      const parts = tabSubSelectors.map((sel) => tabs[idx].querySelector(sel)).filter(Boolean);
      auditScope("tab[" + idx + "]", parts);
    }

    if (LAYOUT.verticalTabs) {
      const sbUrlbar = doc.getElementById("breeze-sidebar-urlbar");
      if (sbUrlbar && isTrulyVisible(sbUrlbar)) {
        auditScope(
          "#breeze-sidebar-urlbar:rows",
          Array.from(
            sbUrlbar.querySelectorAll(
              ":scope > .breeze-sb-nav-row, :scope > .breeze-sb-url-row, :scope > .breeze-sb-ext-strip, :scope > .breeze-sb-private-badge"
            )
          )
        );
        const navRow = sbUrlbar.querySelector(".breeze-sb-nav-row");
        if (navRow && isTrulyVisible(navRow)) {
          auditScope(
            "#breeze-sidebar-urlbar .breeze-sb-nav-row",
            Array.from(navRow.querySelectorAll(":scope > button"))
          );
        }
        const urlRow = sbUrlbar.querySelector(".breeze-sb-url-row");
        if (urlRow && isTrulyVisible(urlRow)) {
          auditScope(
            ".breeze-sb-url-row",
            Array.from(urlRow.querySelectorAll(":scope > button"))
          );
        }
        const extStrip = sbUrlbar.querySelector("#breeze-sb-ext-strip");
        if (extStrip && isTrulyVisible(extStrip)) {
          auditScope(
            "#breeze-sb-ext-strip",
            Array.from(extStrip.querySelectorAll(":scope > button"))
          );
        }
      }

      const spaceHeader = doc.getElementById("breeze-space-header");
      if (spaceHeader && isTrulyVisible(spaceHeader)) {
        auditScope(
          "#breeze-space-header",
          Array.from(spaceHeader.querySelectorAll(":scope > .breeze-space-header-main, :scope > .breeze-space-tab-count"))
        );
        const headerMain = spaceHeader.querySelector(".breeze-space-header-main");
        if (headerMain && isTrulyVisible(headerMain)) {
          auditScope(
            "#breeze-space-header .breeze-space-header-main",
            Array.from(headerMain.querySelectorAll(":scope > span"))
          );
        }
      }

      const spaceDock = doc.getElementById("breeze-space-dock");
      if (spaceDock && isTrulyVisible(spaceDock)) {
        auditScope(
          "#breeze-space-dock",
          Array.from(spaceDock.querySelectorAll(".breeze-space-tablist > button, :scope > button"))
        );
      }
    } else {
      const urlbarInput = doc.getElementById("urlbar");
      const toolbarControls = Array.from(
        doc.querySelectorAll("#back-button, #forward-button, #reload-button, #PanelUI-menu-button")
      );
      if (urlbarInput) toolbarControls.push(urlbarInput);
      auditScope("#nav-bar:top-strip", toolbarControls);
    }

    const tabpanels = doc.getElementById("tabbrowser-tabpanels");
    const tpRect = tabpanels ? rectOf(tabpanels) : { width: 0, height: 0 };

    return JSON.stringify({
      appliedTheme,
      appliedLook,
      appliedRoomy,
      checkedCount,
      pairCount,
      collisionCount: collisions.length,
      collisions,
      viewport: {
        width: round1(tpRect.width),
        height: round1(tpRect.height),
      },
      innerSize: {
        width: window.innerWidth,
        height: window.innerHeight,
      },
    });
  })()`;
}

function buildNarrowWindowProbeScript({ modSpecBase }) {
  return `(async () => {
    const themesMod = ChromeUtils.importESModule(${JSON.stringify(`${modSpecBase}BreezeThemes.sys.mjs`)});
    const layoutMod = ChromeUtils.importESModule(${JSON.stringify(`${modSpecBase}BreezeLayout.sys.mjs`)});
    const origOuterW = window.outerWidth;
    const origOuterH = window.outerHeight;

    Services.prefs.setStringPref("layout.css.devPixelsPerPx", "1.0");
    Services.prefs.setStringPref("breeze.theme.id", "github");
    Services.prefs.setStringPref("breeze.theme.look", "dark");
    Services.prefs.setBoolPref("sidebar.verticalTabs", true);
    Services.prefs.setBoolPref("breeze.ui.compactToolbar", false);
    Services.prefs.setStringPref("sidebar.visibility", "always-show");
    Services.prefs.setBoolPref("sidebar.position_start", true);
    Services.prefs.setStringPref("breeze.ui.sidebarWidth", "m");
    themesMod.applyThemeToWindow(window, { themeId: "github", look: "dark", roomyTabs: false });
    layoutMod.syncLayoutAttributes(window);
    layoutMod.hideFloatingSidebar(window, { immediate: true });

    let resizeSupported = true;
    try {
      window.resizeTo(900, 640);
    } catch {
      resizeSupported = false;
    }

    await new Promise((r) =>
      window.requestAnimationFrame(() => window.requestAnimationFrame(() => setTimeout(r, 180)))
    );

    const doc = window.document;
    const round1 = (n) => Math.round(n * 10) / 10;
    const isVisible = (el) => {
      if (!el || typeof el.getBoundingClientRect !== "function") return false;
      const r = el.getBoundingClientRect();
      if (!(r.width > 0 && r.height > 0)) return false;
      const cs = window.getComputedStyle(el);
      return cs.display !== "none" && cs.visibility !== "hidden" && cs.opacity !== "0";
    };

    const collisions = [];
    let checkedCount = 0;
    let pairCount = 0;
    const checkGroup = (scope, els) => {
      const vis = els.filter(isVisible);
      checkedCount += vis.length;
      for (let i = 0; i < vis.length; i++) {
        for (let j = i + 1; j < vis.length; j++) {
          if (vis[i].contains(vis[j]) || vis[j].contains(vis[i])) continue;
          pairCount += 1;
          const a = vis[i].getBoundingClientRect();
          const b = vis[j].getBoundingClientRect();
          const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
          const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          if (ox > ${OVERLAP_THRESHOLD_PX} && oy > ${OVERLAP_THRESHOLD_PX}) {
            collisions.push({
              scope,
              a: vis[i].id || vis[i].className || vis[i].tagName,
              b: vis[j].id || vis[j].className || vis[j].tagName,
              overlapX: round1(ox),
              overlapY: round1(oy),
            });
          }
        }
      }
    };

    const sbUrlbar = doc.getElementById("breeze-sidebar-urlbar");
    if (sbUrlbar) {
      const urlRow = sbUrlbar.querySelector(".breeze-sb-url-row");
      if (urlRow) checkGroup(".breeze-sb-url-row", Array.from(urlRow.querySelectorAll(":scope > button")));
      const navRow = sbUrlbar.querySelector(".breeze-sb-nav-row");
      if (navRow) checkGroup(".breeze-sb-nav-row", Array.from(navRow.querySelectorAll(":scope > button")));
    }
    const spaceDock = doc.getElementById("breeze-space-dock");
    if (spaceDock) {
      checkGroup("#breeze-space-dock", Array.from(spaceDock.querySelectorAll(".breeze-space-tablist > button, :scope > button")));
    }
    for (const [idx, tab] of Array.from(doc.querySelectorAll(".tabbrowser-tab")).filter(isVisible).entries()) {
      checkGroup("tab[" + idx + "]", Array.from(tab.querySelectorAll(".tab-icon-stack, .tab-label-container, .tab-close-button, .tab-context-line")));
    }

    const tabpanels = doc.getElementById("tabbrowser-tabpanels");
    const tpRect = tabpanels ? tabpanels.getBoundingClientRect() : { width: 0, height: 0 };
    const result = {
      resizeSupported,
      targetSize: { width: 900, height: 640 },
      actualInnerSize: { width: window.innerWidth, height: window.innerHeight },
      actualOuterSize: { width: window.outerWidth, height: window.outerHeight },
      viewport: { width: round1(tpRect.width), height: round1(tpRect.height) },
      checkedCount,
      pairCount,
      collisionCount: collisions.length,
      collisions,
    };

    try {
      window.resizeTo(origOuterW, origOuterH);
    } catch {}
    await new Promise((r) => setTimeout(r, 80));

    return JSON.stringify(result);
  })()`;
}

function buildResetFuzzStateScript({ modSpecBase, primaryUrl, secondaryUrl, personalSpaceId }) {
  return `(async () => {
    const themesMod = ChromeUtils.importESModule(${JSON.stringify(`${modSpecBase}BreezeThemes.sys.mjs`)});
    const layoutMod = ChromeUtils.importESModule(${JSON.stringify(`${modSpecBase}BreezeLayout.sys.mjs`)});
    const spacesMod = ChromeUtils.importESModule(${JSON.stringify(`${modSpecBase}BreezeSpaces.sys.mjs`)});
    const siteCardMod = ChromeUtils.importESModule(${JSON.stringify(`${modSpecBase}BreezeSiteCard.sys.mjs`)});

    try { layoutMod.closeFloatingUrlBar(window); } catch {}
    try { siteCardMod.closeSiteCard(window); } catch {}
    try { spacesMod.closeSpaceContextMenu(window); } catch {}
    try { window.document.getElementById("breeze-command-backdrop")?.remove?.(); } catch {}
    try { window.document.getElementById("breeze-unveil-panel")?.remove?.(); } catch {}
    try { window.gURLBar?.view?.close?.(); } catch {}

    Services.prefs.setStringPref("breeze.theme.id", "github");
    Services.prefs.setStringPref("breeze.theme.look", "dark");
    Services.prefs.setBoolPref("breeze.ui.roomyTabs", false);
    Services.prefs.setBoolPref("sidebar.verticalTabs", true);
    Services.prefs.setBoolPref("breeze.ui.compactToolbar", false);
    Services.prefs.setStringPref("sidebar.visibility", "always-show");
    Services.prefs.setBoolPref("sidebar.position_start", true);
    Services.prefs.setStringPref("breeze.ui.sidebarWidth", "m");
    Services.prefs.setStringPref("layout.css.devPixelsPerPx", "-1");

    themesMod.applyThemeToWindow(window, { themeId: "github", look: "dark", roomyTabs: false });
    layoutMod.syncLayoutAttributes(window);
    layoutMod.hideFloatingSidebar(window, { immediate: true });

    if (${JSON.stringify(Boolean(personalSpaceId))}) {
      try {
        spacesMod.switchSpace(window, ${JSON.stringify(personalSpaceId)}, { preserveSelectedTab: false });
      } catch {}
    }

    // Unpin any pinned tabs and reset to 2 known tabs in the active space
    for (const tab of Array.from(window.gBrowser.tabs)) {
      if (tab.pinned) {
        try { window.gBrowser.unpinTab(tab); } catch {}
      }
    }

    const tabs = Array.from(window.gBrowser.tabs);
    while (tabs.length > 2) {
      const victim = tabs.pop();
      try { window.gBrowser.removeTab(victim); } catch {}
    }
    while (window.gBrowser.tabs.length < 2) {
      window.gBrowser.addTrustedTab(${JSON.stringify(secondaryUrl)});
    }
    if (window.gBrowser.tabs[0]) {
      window.gBrowser.selectedTab = window.gBrowser.tabs[0];
      const curSpec = window.gBrowser.tabs[0].linkedBrowser?.currentURI?.spec || "";
      if (curSpec !== ${JSON.stringify(primaryUrl)}) {
        try {
          window.gBrowser.tabs[0].linkedBrowser.loadURI(Services.io.newURI(${JSON.stringify(primaryUrl)}), {
            triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
          });
        } catch {}
      }
    }

    await new Promise((r) =>
      window.requestAnimationFrame(() => window.requestAnimationFrame(() => setTimeout(r, 80)))
    );
    return true;
  })()`;
}

function buildFuzzActionScript({ modSpecBase, action }) {
  return `(async () => {
    const ACTION = ${JSON.stringify(action)};
    const themesMod = ChromeUtils.importESModule(${JSON.stringify(`${modSpecBase}BreezeThemes.sys.mjs`)});
    const layoutMod = ChromeUtils.importESModule(${JSON.stringify(`${modSpecBase}BreezeLayout.sys.mjs`)});
    const spacesMod = ChromeUtils.importESModule(${JSON.stringify(`${modSpecBase}BreezeSpaces.sys.mjs`)});
    const siteCardMod = ChromeUtils.importESModule(${JSON.stringify(`${modSpecBase}BreezeSiteCard.sys.mjs`)});
    const doc = window.document;

    let actionNote = "";
    switch (ACTION) {
      case "openFloatingUrlbar":
        layoutMod.openFloatingUrlBar(window, { skipQuery: true });
        break;
      case "closeFloatingUrlbar":
        layoutMod.closeFloatingUrlBar(window);
        break;
      case "toggleCompactZen": {
        const nextCompact = !Services.prefs.getBoolPref("breeze.ui.compactToolbar", false);
        Services.prefs.setBoolPref("sidebar.verticalTabs", true);
        Services.prefs.setBoolPref("breeze.ui.compactToolbar", nextCompact);
        Services.prefs.setStringPref("sidebar.visibility", nextCompact ? "expand-on-hover" : "always-show");
        layoutMod.syncLayoutAttributes(window);
        actionNote = nextCompact ? "compact-zen" : "docked";
        break;
      }
      case "revealSidebar":
        layoutMod.revealFloatingSidebar(window);
        break;
      case "hideSidebar":
        layoutMod.hideFloatingSidebar(window, { immediate: true });
        break;
      case "switchNextSpace":
        spacesMod.cycleSpace(window, 1);
        break;
      case "newTab": {
        if (window.gBrowser.tabs.length < 6) {
          const t = window.gBrowser.addTrustedTab("about:blank");
          window.gBrowser.selectedTab = t;
          actionNote = "opened";
        } else {
          actionNote = "capped-at-6";
        }
        break;
      }
      case "closeExtraTab": {
        const vis = Array.from(window.gBrowser.visibleTabs || []);
        if (vis.length > 1) {
          const candidate = [...vis].reverse().find((t) => !t.pinned) || vis[vis.length - 1];
          window.gBrowser.removeTab(candidate);
          actionNote = "closed";
        } else {
          actionNote = "kept-last-tab";
        }
        break;
      }
      case "togglePinTab": {
        const tab = window.gBrowser.selectedTab;
        if (tab) {
          if (tab.pinned) {
            window.gBrowser.unpinTab(tab);
            actionNote = "unpinned";
          } else {
            window.gBrowser.pinTab(tab);
            actionNote = "pinned";
          }
        }
        break;
      }
      case "openSiteCard":
        siteCardMod.openSiteCard(window);
        break;
      case "closeSiteCard":
        siteCardMod.closeSiteCard(window);
        break;
      case "openSpaceMenu": {
        const active = spacesMod.getActiveSpace?.(window) || spacesMod.loadSpaces?.()?.[0] || null;
        if (active?.id) {
          spacesMod.openSpaceContextMenu(window, active.id);
          actionNote = active.name || active.id;
        }
        break;
      }
      case "closeSpaceMenu":
        spacesMod.closeSpaceContextMenu(window);
        break;
      case "toggleLook": {
        const cur = Services.prefs.getStringPref("breeze.theme.look", "dark");
        const next = cur === "dark" ? "light" : "dark";
        Services.prefs.setStringPref("breeze.theme.look", next);
        themesMod.applyThemeToWindow(window, { look: next });
        actionNote = next;
        break;
      }
      default:
        throw new Error("Unknown fuzz action: " + ACTION);
    }

    await new Promise((r) =>
      window.requestAnimationFrame(() => window.requestAnimationFrame(() => setTimeout(r, 40)))
    );

    // Universal Invariants Snapshot
    const isRendered = (el) => {
      if (!el || !el.isConnected) return false;
      const r = el.getBoundingClientRect();
      if (!(r.width > 0 && r.height > 0)) return false;
      const cs = window.getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden" || cs.visibility === "collapse") return false;
      const op = Number.parseFloat(cs.opacity);
      return !(Number.isFinite(op) && op <= 0.01);
    };

    const backdrop = doc.getElementById("breeze-floating-urlbar-backdrop");
    const backdropStyle = backdrop ? window.getComputedStyle(backdrop) : null;
    const backdropIntercepts = Boolean(
      backdrop &&
        isRendered(backdrop) &&
        backdropStyle &&
        backdropStyle.pointerEvents !== "none"
    );

    const floatingUrlbarOpen = Boolean(
      layoutMod.isFloatingUrlBarOpen?.(window) ||
        isRendered(backdrop) ||
        doc.documentElement.getAttribute("breeze-floating-urlbar") === "true"
    );
    const siteCardEl = doc.getElementById("breeze-site-card");
    const siteCardOpen = Boolean(siteCardMod.isSiteCardOpen?.(window) || isRendered(siteCardEl));
    const spaceMenuEl = doc.getElementById("breeze-space-menu");
    const spaceMenuOpen = Boolean(isRendered(spaceMenuEl));

    const openOverlays = [];
    if (floatingUrlbarOpen) openOverlays.push("floatingUrlbar");
    if (siteCardOpen) openOverlays.push("siteCard");
    if (spaceMenuOpen) openOverlays.push("spaceMenu");

    const tabpanels = doc.getElementById("tabbrowser-tabpanels");
    let centerHit = null;
    let centerOccludedByOverlay = false;
    if (tabpanels) {
      const r = tabpanels.getBoundingClientRect();
      const cx = Math.max(0, Math.min(window.innerWidth - 1, r.left + r.width / 2));
      const cy = Math.max(0, Math.min(window.innerHeight - 1, r.top + r.height / 2));
      const hit = doc.elementFromPoint(cx, cy);
      centerHit = hit
        ? (hit.id ? "#" + hit.id : hit.tagName.toLowerCase())
        : null;
      const overlaySelector =
        "#breeze-floating-urlbar-backdrop, #breeze-site-card, #breeze-space-menu, #breeze-command-backdrop, #breeze-unveil-panel, #breeze-sidebar-hover-edge";
      centerOccludedByOverlay = Boolean(
        hit && (hit.matches?.(overlaySelector) || hit.closest?.(overlaySelector))
      );
    }

    const visibleTabCount = window.gBrowser?.visibleTabs?.length ?? 0;

    return JSON.stringify({
      action: ACTION,
      note: actionNote,
      visibleTabCount,
      floatingUrlbarOpen,
      siteCardOpen,
      spaceMenuOpen,
      openOverlays,
      backdropPresent: Boolean(backdrop),
      backdropIntercepts,
      centerHit,
      centerOccludedByOverlay,
    });
  })()`;
}

function evaluateFuzzInvariants(snap, consoleErrors) {
  const violations = [];
  if (snap.visibleTabCount < 1) {
    violations.push(`visibleTabs=${snap.visibleTabCount} (< 1)`);
  }
  if (snap.openOverlays.length > 1) {
    violations.push(`mutualExclusion violated: openOverlays=${JSON.stringify(snap.openOverlays)}`);
  }
  if (!snap.floatingUrlbarOpen) {
    if (snap.backdropIntercepts) {
      violations.push('backdropInterceptsPointerEvents while floatingUrlbarOpen=false');
    }
    if (snap.centerOccludedByOverlay) {
      violations.push(`viewportCenter occluded by Breeze overlay (hit=${snap.centerHit}) while floatingUrlbarOpen=false`);
    }
  }
  if (consoleErrors.length > 0) {
    violations.push(`consoleErrors delta=${consoleErrors.length}: ${consoleErrors[0].line}`);
  }
  return violations;
}

/**
 * Binary-chop + 1-minimal delta-debugging shrinker.
 */
async function shrinkFailingTrace(trace, testSequence, maxReplays = MAX_SHRINK_REPLAYS) {
  let replays = 0;
  let current = [...trace];

  const trySeq = async (seq) => {
    if (seq.length === 0 || replays >= maxReplays) return false;
    replays += 1;
    return testSequence(seq);
  };

  // Phase 1: Binary-chop shortest failing prefix (when failure is monotonic)
  let lo = 1;
  let hi = current.length;
  let shortestPrefix = current.length;
  while (lo < hi && replays < maxReplays) {
    const mid = Math.floor((lo + hi) / 2);
    const failed = await trySeq(current.slice(0, mid));
    if (failed) {
      shortestPrefix = mid;
      hi = mid;
    } else {
      lo = mid + 1;
    }
  }
  if (shortestPrefix < current.length) {
    current = current.slice(0, shortestPrefix);
  }

  // Phase 2: Delta-debugging (chunk removal down to chunk size 1)
  let chunkSize = Math.max(1, Math.floor(current.length / 2));
  while (current.length > 1 && chunkSize >= 1 && replays < maxReplays) {
    let reduced = false;
    for (let start = 0; start < current.length && replays < maxReplays; start += chunkSize) {
      const candidate = [...current.slice(0, start), ...current.slice(start + chunkSize)];
      if (candidate.length === 0) continue;
      if (await trySeq(candidate)) {
        current = candidate;
        reduced = true;
        break;
      }
    }
    if (!reduced) {
      if (chunkSize === 1) break;
      chunkSize = Math.max(1, Math.floor(chunkSize / 2));
    }
  }

  return { minimalRepro: current, shrinkReplays: replays, shrunkFromLength: trace.length };
}

export async function runStateFuzzEval({
  seed = 42,
  steps = 20,
  maxConfigs = null,
} = {}) {
  const t0 = performance.now();
  const checks = [];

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

  const allConfigs = generatePairwise(PAIRWISE_DIMENSIONS);
  const coverage = verifyPairwiseCoverage(PAIRWISE_DIMENSIONS, allConfigs);
  const configsToRun =
    maxConfigs && maxConfigs > 0 ? allConfigs.slice(0, maxConfigs) : allConfigs;

  const pairwiseReport = {
    dimensions: PAIRWISE_DIMENSIONS,
    totalGenerated: allConfigs.length,
    configsExecuted: 0,
    coverage,
    cappedByMaxConfigs: Boolean(maxConfigs && maxConfigs < allConfigs.length),
    failures: [],
    narrowWindow: null,
    results: [],
  };

  const stateFuzzReport = {
    seed,
    requestedSteps: steps,
    actionsExecuted: 0,
    trace: [],
    failure: null,
    minimalRepro: null,
    shrinkReplays: 0,
    shrunkFromLength: 0,
  };

  let ghostWindows = null;

  const fixture = await startFixtureServer();
  const gecko = await launchGeckoBiDi({
    name: 'eval-state-fuzz',
    applyBreezePrefs: true,
    loadBreezeOverlayCss: true,
    extraPrefs: {
      'breeze.onboarding.completed': true,
      'breeze.onboarding.suppressAutoOpen': true,
      'remote.prefs.recommended': false,
    },
  });

  const logTracker = createLogDeltaTracker(gecko);

  try {
    const moduleBase = await gecko.registerBreezeModules();
    const modSpec = (name) => JSON.stringify(`${moduleBase}${name}`);
    const primaryUrl = `${fixture.url}/primary`;
    const secondaryUrl = `${fixture.url}/secondary`;

    await gecko.navigate(gecko.contentContext, primaryUrl);
    await waitForDelayedStartup(gecko, 5000);

    // Attach controllers & open secondary tab once
    const setupRaw = await gecko.chromeEval(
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
            if (!secondaryTab.hasAttribute?.("busy") || Date.now() >= deadline) {
              resolve();
              return;
            }
            setTimeout(tick, 50);
          };
          tick();
        });
        window.gBrowser.selectedTab = primaryTab;
        await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(() => setTimeout(r, 120))));
        return JSON.stringify({ ready: true });
      })()`,
      { awaitPromise: true }
    );
    JSON.parse(setupRaw);
    logTracker.snapshot();

    // =======================================================================
    // Check 1 — Pairwise Configuration Sweep
    // =======================================================================
    await runCheck('Check 1: Pairwise coverage self-verification === 100%', async () => {
      assert.equal(coverage.ok, true, `Pairwise coverage incomplete: ${JSON.stringify(coverage)}`);
      assert.equal(coverage.coveragePct, 100, `Expected 100% coverage, got ${coverage.coveragePct}%`);
      return {
        totalConfigs: allConfigs.length,
        totalPairs: coverage.totalPairs,
        coveredPairs: coverage.coveredPairs,
        coveragePct: coverage.coveragePct,
      };
    });

    await runCheck(`Check 1: Pairwise config sweep (${configsToRun.length} configs)`, async () => {
      try {
        for (let idx = 0; idx < configsToRun.length; idx++) {
          const cfg = configsToRun[idx];
          logTracker.snapshot();
          const raw = await gecko.chromeEval(
            buildPairwiseProbeScript({ modSpecBase: moduleBase, config: cfg }),
            { awaitPromise: true }
          );
          const consoleErrors = logTracker.drainErrors();
          const res = JSON.parse(raw);
          pairwiseReport.configsExecuted += 1;

          const errors = [];
          if (res.appliedTheme !== cfg.theme) {
            errors.push(`breeze-theme=${res.appliedTheme} !== ${cfg.theme}`);
          }
          if (res.appliedLook !== cfg.look) {
            errors.push(`breeze-look=${res.appliedLook} !== ${cfg.look}`);
          }
          if (res.checkedCount <= 0) {
            errors.push(`checkedCount=${res.checkedCount} (expected > 0)`);
          }
          if (res.collisionCount > 0) {
            errors.push(`collisions=${res.collisionCount}: ${JSON.stringify(res.collisions)}`);
          }
          if (res.viewport.width < MIN_VIEWPORT_WIDTH_PX || res.viewport.height < MIN_VIEWPORT_HEIGHT_PX) {
            errors.push(
              `viewport too small: ${res.viewport.width}x${res.viewport.height} (min ${MIN_VIEWPORT_WIDTH_PX}x${MIN_VIEWPORT_HEIGHT_PX})`
            );
          }
          if (consoleErrors.length > 0) {
            errors.push(`consoleErrors delta=${consoleErrors.length}: ${consoleErrors[0].line}`);
          }

          pairwiseReport.results.push({
            index: idx,
            config: cfg,
            appliedTheme: res.appliedTheme,
            appliedLook: res.appliedLook,
            checkedCount: res.checkedCount,
            pairCount: res.pairCount,
            collisionCount: res.collisionCount,
            viewport: res.viewport,
            consoleErrorCount: consoleErrors.length,
            ok: errors.length === 0,
            ...(errors.length > 0 ? { errors } : {}),
          });

          if (errors.length > 0) {
            pairwiseReport.failures.push({ index: idx, config: cfg, errors });
          }
        }

        // Narrow-window check (900x640)
        logTracker.snapshot();
        const narrowRaw = await gecko.chromeEval(
          buildNarrowWindowProbeScript({ modSpecBase: moduleBase }),
          { awaitPromise: true }
        );
        const narrowConsoleErrors = logTracker.drainErrors();
        const narrow = JSON.parse(narrowRaw);
        narrow.consoleErrorCount = narrowConsoleErrors.length;
        pairwiseReport.narrowWindow = narrow;

        const narrowErrors = [];
        if (narrow.checkedCount <= 0) {
          narrowErrors.push(`narrow checkedCount=${narrow.checkedCount} (expected > 0)`);
        }
        if (narrow.collisionCount > 0) {
          narrowErrors.push(`narrow collisions=${narrow.collisionCount}: ${JSON.stringify(narrow.collisions)}`);
        }
        if (narrow.viewport.width < MIN_VIEWPORT_WIDTH_PX || narrow.viewport.height < MIN_VIEWPORT_HEIGHT_PX) {
          narrowErrors.push(`narrow viewport too small: ${narrow.viewport.width}x${narrow.viewport.height}`);
        }
        if (narrowConsoleErrors.length > 0) {
          narrowErrors.push(`narrow consoleErrors delta=${narrowConsoleErrors.length}`);
        }
        if (narrowErrors.length > 0) {
          pairwiseReport.failures.push({ index: 'narrow-900x640', config: { window: '900x640' }, errors: narrowErrors });
        }
      } finally {
        await gecko.chromeEval(
          `(() => {
            try { Services.prefs.setStringPref("layout.css.devPixelsPerPx", "-1"); } catch {}
            return true;
          })()`
        ).catch(() => {});
      }

      assert.equal(
        pairwiseReport.failures.length,
        0,
        `Pairwise sweep failed on ${pairwiseReport.failures.length} config(s): ${JSON.stringify(pairwiseReport.failures.slice(0, 5))}`
      );

      return {
        configsExecuted: pairwiseReport.configsExecuted,
        totalFailures: pairwiseReport.failures.length,
        narrowWindow: pairwiseReport.narrowWindow,
      };
    });

    // =======================================================================
    // Check 2 — Seeded Stateful Action-Sequence Fuzzer + Shrinker
    // =======================================================================
    await runCheck(`Check 2: Seeded stateful fuzzer (seed=${seed}, steps=${steps})`, async () => {
      // Set up 2 Spaces: Personal (default) + FuzzWork
      const spaceSetupRaw = await gecko.chromeEval(
        `(async () => {
          const spacesMod = ChromeUtils.importESModule(${modSpec('BreezeSpaces.sys.mjs')});
          const existing = spacesMod.loadSpaces();
          let personal = existing[0] || spacesMod.createDefaultSpace();
          let fuzzWork = existing.find((s) => s.name === "FuzzWork");
          if (!fuzzWork) {
            spacesMod.createAndSwitchSpace(window, { name: "FuzzWork", colour: 1, icon: "briefcase" });
            fuzzWork = spacesMod.loadSpaces().find((s) => s.name === "FuzzWork");
          }
          spacesMod.switchSpace(window, personal.id, { preserveSelectedTab: false });
          return JSON.stringify({
            personalSpaceId: personal.id,
            fuzzWorkSpaceId: fuzzWork?.id || null,
            spaceCount: spacesMod.loadSpaces().length,
          });
        })()`,
        { awaitPromise: true }
      );
      const spaceSetup = JSON.parse(spaceSetupRaw);

      await gecko.chromeEval(
        buildResetFuzzStateScript({
          modSpecBase: moduleBase,
          primaryUrl,
          secondaryUrl,
          personalSpaceId: spaceSetup.personalSpaceId,
        }),
        { awaitPromise: true }
      );

      const rng = createSeededRng(seed);
      const sequence = [];
      for (let i = 0; i < steps; i++) {
        const idx = Math.floor(rng() * FUZZ_ACTIONS.length);
        sequence.push(FUZZ_ACTIONS[idx]);
      }

      const resetState = async () => {
        await gecko.chromeEval(
          buildResetFuzzStateScript({
            modSpecBase: moduleBase,
            primaryUrl,
            secondaryUrl,
            personalSpaceId: spaceSetup.personalSpaceId,
          }),
          { awaitPromise: true }
        );
        logTracker.snapshot();
      };

      const replayAndCheckFailure = async (seq) => {
        await resetState();
        for (const action of seq) {
          logTracker.snapshot();
          const raw = await gecko.chromeEval(
            buildFuzzActionScript({ modSpecBase: moduleBase, action }),
            { awaitPromise: true }
          );
          const errs = logTracker.drainErrors();
          const snap = JSON.parse(raw);
          const violations = evaluateFuzzInvariants(snap, errs);
          if (violations.length > 0) return true;
        }
        return false;
      };

      logTracker.snapshot();
      let firstFailure = null;
      const executedActions = [];

      for (let stepIdx = 0; stepIdx < sequence.length; stepIdx++) {
        const action = sequence[stepIdx];
        executedActions.push(action);
        logTracker.snapshot();
        const raw = await gecko.chromeEval(
          buildFuzzActionScript({ modSpecBase: moduleBase, action }),
          { awaitPromise: true }
        );
        const consoleErrors = logTracker.drainErrors();
        const snap = JSON.parse(raw);
        const violations = evaluateFuzzInvariants(snap, consoleErrors);
        stateFuzzReport.actionsExecuted += 1;
        stateFuzzReport.trace.push({
          step: stepIdx,
          action,
          note: snap.note,
          visibleTabCount: snap.visibleTabCount,
          openOverlays: snap.openOverlays,
          backdropIntercepts: snap.backdropIntercepts,
          centerOccludedByOverlay: snap.centerOccludedByOverlay,
          consoleErrorCount: consoleErrors.length,
          ok: violations.length === 0,
          ...(violations.length > 0 ? { violations } : {}),
        });

        if (violations.length > 0) {
          firstFailure = {
            step: stepIdx,
            action,
            violations,
            snapshot: snap,
            consoleErrors,
          };
          break;
        }
      }

      if (firstFailure) {
        const shrunk = await shrinkFailingTrace(executedActions, replayAndCheckFailure);
        stateFuzzReport.failure = firstFailure;
        stateFuzzReport.minimalRepro = shrunk.minimalRepro;
        stateFuzzReport.shrinkReplays = shrunk.shrinkReplays;
        stateFuzzReport.shrunkFromLength = shrunk.shrunkFromLength;

        assert.fail(
          `Invariant failed at step ${firstFailure.step} (${firstFailure.action}): ${firstFailure.violations.join('; ')} | minimalRepro=${JSON.stringify(shrunk.minimalRepro)}`
        );
      }

      return {
        spaceCount: spaceSetup.spaceCount,
        actionsExecuted: stateFuzzReport.actionsExecuted,
        passedAllSteps: true,
      };
    });

    // =======================================================================
    // Check 3 — Zero Ghost Windows Gate
    // =======================================================================
    await runCheck('Check 3: Zero ghost windows gate', async () => {
      ghostWindows = await gecko.chromeEval(
        `(async () => {
          const layoutMod = ChromeUtils.importESModule(${modSpec('BreezeLayout.sys.mjs')});
          const spacesMod = ChromeUtils.importESModule(${modSpec('BreezeSpaces.sys.mjs')});
          const siteCardMod = ChromeUtils.importESModule(${modSpec('BreezeSiteCard.sys.mjs')});
          try { layoutMod.closeFloatingUrlBar(window); } catch {}
          try { siteCardMod.closeSiteCard(window); } catch {}
          try { spacesMod.closeSpaceContextMenu(window); } catch {}
          try { Services.prefs.setStringPref("layout.css.devPixelsPerPx", "-1"); } catch {}

          const tabs = Array.from(window.gBrowser.tabs);
          while (tabs.length > 1) {
            const t = tabs.pop();
            try {
              if (t.pinned) window.gBrowser.unpinTab(t);
              window.gBrowser.removeTab(t);
            } catch {}
          }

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

  const passed = checks.filter((c) => c.ok).length;
  const failed = checks.length - passed;
  return {
    ok: failed === 0,
    durationMs: Math.round(performance.now() - t0),
    seed,
    pairwise: pairwiseReport,
    stateFuzz: stateFuzzReport,
    checks,
    summary: {
      totalChecks: checks.length,
      passed,
      failed,
      pairwiseConfigsGenerated: allConfigs.length,
      pairwiseConfigsExecuted: pairwiseReport.configsExecuted,
      pairwiseCoveragePct: coverage.coveragePct,
      pairwiseFailures: pairwiseReport.failures.length,
      fuzzActionsExecuted: stateFuzzReport.actionsExecuted,
      fuzzFailed: Boolean(stateFuzzReport.failure),
      minimalReproLength: stateFuzzReport.minimalRepro ? stateFuzzReport.minimalRepro.length : null,
      ghostWindows,
    },
  };
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  const { jsonOut, seed, steps, maxConfigs } = parseArgs(process.argv.slice(2));
  const report = await runStateFuzzEval({ seed, steps, maxConfigs });
  const payload = `${JSON.stringify(report, null, 2)}\n`;
  if (jsonOut) {
    fs.mkdirSync(path.dirname(path.resolve(jsonOut)), { recursive: true });
    fs.writeFileSync(path.resolve(jsonOut), payload, 'utf8');
  }
  process.stdout.write(payload);
  process.exit(report.ok ? 0 : 1);
}
