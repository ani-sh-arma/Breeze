#!/usr/bin/env node
/**
 * Breeze Chrome DOM X-Ray + Fresh-Eyes Zero-Console Gate
 * (Pillars 2 & 4 of the Next-Gen Eval Framework)
 *
 * Stage A — Fresh-Eyes Cold-Boot, Zero-Console-Error & Zero-Bloat Gate:
 *   Launches Breeze with a 100% untouched fresh profile (`rawFreshProfile: true`,
 *   `applyBreezePrefs: false`, `startUrl: null`) governed solely by built defaults
 *   from `breeze-prefs.js`. Asserts:
 *     1. No duplicate Welcome tabs (`welcomeTabs.length <= 1`, total tabs `<= 2`).
 *     2. Zero-Console-Error budget on `gecko.getOutputLog()` (ignoring benign
 *        headless lines such as `CanCreateUserNamespace`, `RenderCompositorSWGL`,
 *        and `You are running in headless mode`).
 *     3. Zero-Bloat DOM probe: no AI chat / synced tabs buttons in
 *        `<sidebar-main>.shadowRoot`, and no "Firefox Suggest" label or Mozilla
 *        default shortcuts (NDTV, Reddit, YouTube) in empty-query floating `#urlbar`.
 *
 * Stage B — Multi-State Chrome DOM X-Ray:
 *   Starts a local http://127.0.0.1:0 fixture server with 2 pages (active + inactive
 *   tabs), launches 1 Breeze BiDi session, sweeps all 5 layout/theme states:
 *     - dark-docked
 *     - light-docked
 *     - dark-compact-revealed
 *     - light-compact-revealed
 *     - top-strip-dark
 *   In each state runs:
 *     1. Pairwise bounding-box collision matrix (> 1.5px overlap in both X & Y).
 *     2. True rendered computed contrast audit (WCAG AA alpha-composited walk).
 *     3. Hit-test raycast audit (`document.elementFromPoint`), plus right-side
 *        scrollbar gutter clearance check in hidden compact mode for both
 *        `sidebar.position_start=true` and `sidebar.position_start=false`.
 *   Verifies 0 ghost windows via `nsIMemoryReporterManager` before closing.
 *
 * Outputs structured JSON `{ ok, durationMs, freshEyes, xrayMatrix, checks, summary }`
 * to stdout (and optional `--json-out=<path>`) and exits 0 on pass or 1 on fail.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchGeckoBiDi } from './lib/gecko-bidi.mjs';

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

const BLOAT_SIDEBAR_TOKENS = [
  'viewaichatsidebar',
  'aichat',
  'viewtabssidebar',
  'syncedtabs',
];

const DEFAULT_MOZILLA_SHORTCUT_PATTERNS = [
  /\bNDTV\b/i,
  /\bReddit\b/i,
  /\bYouTube\b/i,
  /\bWikipedia\b/i,
  /\bAmazon\b/i,
  /\bFacebook\b/i,
  /\bBing\b/i,
];

const XRAY_STATES = [
  {
    name: 'dark-docked',
    look: 'dark',
    verticalTabs: true,
    compactToolbar: false,
    sidebarVisibility: 'always-show',
    revealSidebar: false,
    positionStart: true,
    sidebarWidth: 'm',
  },
  {
    name: 'light-docked',
    look: 'light',
    verticalTabs: true,
    compactToolbar: false,
    sidebarVisibility: 'always-show',
    revealSidebar: false,
    positionStart: true,
    sidebarWidth: 'm',
  },
  {
    name: 'dark-right-docked',
    look: 'dark',
    verticalTabs: true,
    compactToolbar: false,
    sidebarVisibility: 'always-show',
    revealSidebar: false,
    positionStart: false,
    sidebarWidth: 'm',
  },
  {
    name: 'dark-narrow-s',
    look: 'dark',
    verticalTabs: true,
    compactToolbar: false,
    sidebarVisibility: 'always-show',
    revealSidebar: false,
    positionStart: true,
    sidebarWidth: 's',
  },
  {
    name: 'dark-compact-revealed',
    look: 'dark',
    verticalTabs: true,
    compactToolbar: true,
    sidebarVisibility: 'expand-on-hover',
    revealSidebar: true,
    positionStart: true,
    sidebarWidth: 'm',
  },
  {
    name: 'light-compact-revealed',
    look: 'light',
    verticalTabs: true,
    compactToolbar: true,
    sidebarVisibility: 'expand-on-hover',
    revealSidebar: true,
    positionStart: true,
    sidebarWidth: 'm',
  },
  {
    name: 'top-strip-dark',
    look: 'dark',
    verticalTabs: false,
    compactToolbar: false,
    sidebarVisibility: 'always-show',
    revealSidebar: false,
    positionStart: true,
    sidebarWidth: 'm',
  },
];

function parseArgs(argv) {
  let jsonOut = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--json-out=')) {
      jsonOut = arg.slice('--json-out='.length).trim() || null;
    } else if (arg === '--json-out' && i + 1 < argv.length) {
      jsonOut = argv[++i].trim() || null;
    }
  }
  return { jsonOut };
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
        min-height: 1600px;
      }
      .card {
        max-width: 680px;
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
          'Breeze — Secondary Reference Tab',
          'Secondary Reference Tab',
          'Inactive tab fixture for contrast and bounding-box collision verification.'
        )
      );
      return;
    }
    res.end(
      renderPage(
        'Breeze — Calm Daily-Driver Browser',
        'Calm Daily-Driver Browser',
        'Primary active tab fixture for Chrome DOM X-Ray evaluation.'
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

function scanOutputLogForErrors(rawLog) {
  const lines = String(rawLog || '').split(/\r?\n/);
  const consoleErrors = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (IGNORE_CONSOLE_PATTERNS.some((re) => re.test(line))) continue;
    for (const { key, regex } of ERROR_CONSOLE_PATTERNS) {
      if (regex.test(line)) {
        consoleErrors.push({ pattern: key, line: line.slice(0, 400) });
        break;
      }
    }
  }
  return {
    totalLines: lines.length,
    errorCount: consoleErrors.length,
    errors: consoleErrors.slice(0, 50),
  };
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

function buildXrayProbeScript({ stateName, look, isVertical }) {
  return `(async () => {
    const STATE_NAME = ${JSON.stringify(stateName)};
    const LOOK = ${JSON.stringify(look)};
    const IS_VERTICAL = ${JSON.stringify(isVertical)};
    const OVERLAP_THRESHOLD = 1.5;
    const FALLBACK_CANVAS = LOOK === "light" ? [255, 255, 255] : [13, 17, 23];

    const doc = window.document;
    const round1 = (n) => Math.round(n * 10) / 10;
    const round2 = (n) => Math.round(n * 100) / 100;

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
      const root = typeof node.getRootNode === "function" ? node.getRootNode() : null;
      if (root && root.host) return root.host;
      return null;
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

    function roundRect(r) {
      return {
        left: round1(r.left),
        top: round1(r.top),
        right: round1(r.right),
        bottom: round1(r.bottom),
        width: round1(r.width),
        height: round1(r.height),
      };
    }

    function parseCssColor(raw) {
      if (!raw || typeof raw !== "string") return null;
      const s = raw.trim().toLowerCase();
      if (s === "transparent") return { r: 0, g: 0, b: 0, a: 0 };

      let m = s.match(/^rgba?\\(([^)]+)\\)$/);
      if (m) {
        const parts = m[1].replace(/\\//g, " ").split(/[\\s,]+/).filter(Boolean);
        if (parts.length < 3) return null;
        const parseCh = (v) => (v.endsWith("%") ? (parseFloat(v) / 100) * 255 : parseFloat(v));
        const r = Math.max(0, Math.min(255, parseCh(parts[0])));
        const g = Math.max(0, Math.min(255, parseCh(parts[1])));
        const b = Math.max(0, Math.min(255, parseCh(parts[2])));
        let a = 1;
        if (parts.length >= 4) {
          a = parts[3].endsWith("%") ? parseFloat(parts[3]) / 100 : parseFloat(parts[3]);
          a = Math.max(0, Math.min(1, Number.isFinite(a) ? a : 1));
        }
        return { r, g, b, a };
      }

      m = s.match(/^color\\(\\s*srgb\\s+([^)]+)\\)$/);
      if (m) {
        const parts = m[1].replace(/\\//g, " ").split(/[\\s,]+/).filter(Boolean);
        if (parts.length < 3) return null;
        const parseUnit = (v) => (v.endsWith("%") ? parseFloat(v) / 100 : parseFloat(v));
        const r = Math.max(0, Math.min(255, parseUnit(parts[0]) * 255));
        const g = Math.max(0, Math.min(255, parseUnit(parts[1]) * 255));
        const b = Math.max(0, Math.min(255, parseUnit(parts[2]) * 255));
        let a = 1;
        if (parts.length >= 4) {
          a = parts[3].endsWith("%") ? parseFloat(parts[3]) / 100 : parseFloat(parts[3]);
          a = Math.max(0, Math.min(1, Number.isFinite(a) ? a : 1));
        }
        return { r, g, b, a };
      }

      if (s.startsWith("#")) {
        const hex = s.slice(1);
        if (hex.length === 3 || hex.length === 4) {
          const r = parseInt(hex[0] + hex[0], 16);
          const g = parseInt(hex[1] + hex[1], 16);
          const b = parseInt(hex[2] + hex[2], 16);
          const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1;
          return { r, g, b, a };
        }
        if (hex.length === 6 || hex.length === 8) {
          const r = parseInt(hex.slice(0, 2), 16);
          const g = parseInt(hex.slice(2, 4), 16);
          const b = parseInt(hex.slice(4, 6), 16);
          const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
          return { r, g, b, a };
        }
      }

      return null;
    }

    function compositeOver(top, bottom) {
      const a = Math.max(0, Math.min(1, top.a));
      const inv = 1 - a;
      return {
        r: top.r * a + bottom.r * inv,
        g: top.g * a + bottom.g * inv,
        b: top.b * a + bottom.b * inv,
        a: 1,
      };
    }

    function relativeLuminance(rgb) {
      const toLinear = (ch) => {
        const s = Math.max(0, Math.min(255, ch)) / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      };
      return 0.2126 * toLinear(rgb.r) + 0.7152 * toLinear(rgb.g) + 0.0722 * toLinear(rgb.b);
    }

    function resolveThemeBaseCanvas() {
      const root = doc.documentElement;
      const fallback = { r: FALLBACK_CANVAS[0], g: FALLBACK_CANVAS[1], b: FALLBACK_CANVAS[2], a: 1 };
      const candidates = [
        { source: "#navigator-toolbox.backgroundColor", raw: doc.getElementById("navigator-toolbox") ? window.getComputedStyle(doc.getElementById("navigator-toolbox")).backgroundColor : "" },
        { source: ":root.backgroundColor", raw: root ? window.getComputedStyle(root).backgroundColor : "" },
        { source: ":root.--lwt-accent-color", raw: root ? window.getComputedStyle(root).getPropertyValue("--lwt-accent-color") : "" },
        { source: ":root.--toolbar-bgcolor", raw: root ? window.getComputedStyle(root).getPropertyValue("--toolbar-bgcolor") : "" },
        { source: ":root.--sidebar-background-color", raw: root ? window.getComputedStyle(root).getPropertyValue("--sidebar-background-color") : "" },
      ];
      for (const c of candidates) {
        const parsed = parseCssColor(c.raw);
        if (parsed && parsed.a > 0) {
          const rgb = parsed.a >= 0.99 ? { ...parsed, a: 1 } : compositeOver(parsed, fallback);
          return { canvas: rgb, source: c.source };
        }
      }
      return { canvas: fallback, source: "fallback:" + LOOK };
    }

    const themeCanvasInfo = resolveThemeBaseCanvas();
    const BASE_CANVAS = themeCanvasInfo.canvas;

    function walkBackground(el) {
      const chain = [];
      let cur = el;
      while (cur && cur.nodeType === 1) {
        chain.push(cur);
        cur = getParentAcrossShadow(cur);
      }
      chain.reverse(); // root -> leaf

      let bg = { r: BASE_CANVAS.r, g: BASE_CANVAS.g, b: BASE_CANVAS.b, a: 1 };
      let opaqueBgIndex = -1;
      for (let i = 0; i < chain.length; i++) {
        const node = chain[i];
        const cs = window.getComputedStyle(node);
        const parsedBg = parseCssColor(cs.backgroundColor);
        if (parsedBg && parsedBg.a > 0) {
          const nodeOp = Number.parseFloat(cs.opacity);
          const effectiveBg = {
            r: parsedBg.r,
            g: parsedBg.g,
            b: parsedBg.b,
            a: parsedBg.a * (Number.isFinite(nodeOp) ? Math.max(0, Math.min(1, nodeOp)) : 1),
          };
          bg = compositeOver(effectiveBg, bg);
          if (effectiveBg.a >= 0.99) {
            opaqueBgIndex = i;
          }
        }
      }

      let fgOpacity = 1;
      for (let i = opaqueBgIndex + 1; i < chain.length; i++) {
        const op = Number.parseFloat(window.getComputedStyle(chain[i]).opacity);
        if (Number.isFinite(op)) {
          fgOpacity *= Math.max(0, Math.min(1, op));
        }
      }
      return { bg, fgOpacity };
    }

    function computeContrast(el, rawFgOverride = null, extraAlpha = 1) {
      const { bg, fgOpacity } = walkBackground(el);
      const rawFgString = rawFgOverride || window.getComputedStyle(el).color;
      const rawFg = parseCssColor(rawFgString) || { r: 255, g: 255, b: 255, a: 1 };
      const fg = compositeOver(
        { r: rawFg.r, g: rawFg.g, b: rawFg.b, a: rawFg.a * fgOpacity * extraAlpha },
        bg
      );

      const l1 = relativeLuminance(fg);
      const l2 = relativeLuminance(bg);
      const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);

      return {
        ratio: round2(ratio),
        fg: [Math.round(fg.r), Math.round(fg.g), Math.round(fg.b)],
        bg: [Math.round(bg.r), Math.round(bg.g), Math.round(bg.b)],
        rawFgColor: rawFgString,
        fgOpacity: round2(fgOpacity * extraAlpha),
      };
    }

    function resolveSvgPaint(svgEl) {
      const shapes = Array.from(svgEl.querySelectorAll("path, circle, rect, line, polyline, polygon"));
      const nodesToCheck = shapes.length > 0 ? shapes : [svgEl];
      const svgColor = window.getComputedStyle(svgEl).color;

      for (const node of nodesToCheck) {
        const cs = window.getComputedStyle(node);
        const strokeRaw = (cs.stroke || "").trim();
        const strokeOp = Number.parseFloat(cs.strokeOpacity);
        const sAlpha = Number.isFinite(strokeOp) ? Math.max(0, Math.min(1, strokeOp)) : 1;
        if (strokeRaw && strokeRaw !== "none" && sAlpha > 0) {
          const resolved = strokeRaw.toLowerCase() === "currentcolor" ? (cs.color || svgColor) : strokeRaw;
          const parsed = parseCssColor(resolved);
          if (parsed && parsed.a * sAlpha > 0.01) {
            return { color: resolved, alpha: sAlpha, channel: "stroke" };
          }
        }
        const fillRaw = (cs.fill || "").trim();
        const fillOp = Number.parseFloat(cs.fillOpacity);
        const fAlpha = Number.isFinite(fillOp) ? Math.max(0, Math.min(1, fillOp)) : 1;
        if (fillRaw && fillRaw !== "none" && fAlpha > 0) {
          const resolved = fillRaw.toLowerCase() === "currentcolor" ? (cs.color || svgColor) : fillRaw;
          const parsed = parseCssColor(resolved);
          if (parsed && parsed.a * fAlpha > 0.01) {
            return { color: resolved, alpha: fAlpha, channel: "fill" };
          }
        }
      }
      return { color: svgColor, alpha: 1, channel: "color" };
    }

    function checkPairwiseCollisions(scopeLabel, elements, skipNested = true) {
      const visible = elements.filter((el) => el && isTrulyVisible(el));
      const found = [];
      for (let i = 0; i < visible.length; i++) {
        for (let j = i + 1; j < visible.length; j++) {
          const aEl = visible[i];
          const bEl = visible[j];
          if (skipNested && (aEl.contains(bEl) || bEl.contains(aEl))) continue;
          const a = rectOf(aEl);
          const b = rectOf(bEl);
          const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
          const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          if (overlapX > OVERLAP_THRESHOLD && overlapY > OVERLAP_THRESHOLD) {
            found.push({
              scope: scopeLabel,
              a: describeEl(aEl),
              b: describeEl(bEl),
              overlapX: round1(overlapX),
              overlapY: round1(overlapY),
              aRect: roundRect(a),
              bRect: roundRect(b),
            });
          }
        }
      }
      return { pairCount: (visible.length * (visible.length - 1)) / 2, visibleCount: visible.length, collisions: found };
    }

    // -----------------------------------------------------------------------
    // 1. Pairwise Bounding-Box Collision Matrix
    // -----------------------------------------------------------------------
    const collisions = [];
    const collisionScopes = [];
    let totalCollisionPairsChecked = 0;

    const recordCollisionScope = (scopeLabel, elements, skipNested = true) => {
      const res = checkPairwiseCollisions(scopeLabel, elements, skipNested);
      totalCollisionPairsChecked += res.pairCount;
      collisionScopes.push({
        scope: scopeLabel,
        visibleCount: res.visibleCount,
        pairCount: res.pairCount,
        collisionCount: res.collisions.length,
      });
      collisions.push(...res.collisions);
    };

    const tabs = Array.from(doc.querySelectorAll(".tabbrowser-tab")).filter((t) => isTrulyVisible(t));
    const tabSubSelectors = [".tab-icon-stack", ".tab-label-container", ".tab-close-button", ".tab-context-line"];
    for (let idx = 0; idx < tabs.length; idx++) {
      const tab = tabs[idx];
      const parts = [];
      for (const sel of tabSubSelectors) {
        const el = tab.querySelector(sel);
        if (el) parts.push(el);
      }
      const isSelected = tab.selected || tab.hasAttribute("selected");
      recordCollisionScope(
        "tab[" + idx + (isSelected ? ":selected" : ":inactive") + "]",
        parts,
        true
      );
    }

    if (IS_VERTICAL) {
      const sbUrlbar = doc.getElementById("breeze-sidebar-urlbar");
      if (sbUrlbar && isTrulyVisible(sbUrlbar)) {
        const sbRows = Array.from(
          sbUrlbar.querySelectorAll(":scope > .breeze-sb-nav-row, :scope > .breeze-sb-url-row, :scope > .breeze-sb-ext-strip, :scope > .breeze-sb-private-badge")
        );
        if (sbRows.length > 1) {
          recordCollisionScope("#breeze-sidebar-urlbar:rows", sbRows, true);
        }

        const navRow = sbUrlbar.querySelector(".breeze-sb-nav-row");
        if (navRow && isTrulyVisible(navRow)) {
          const navBtns = Array.from(navRow.querySelectorAll(":scope > button"));
          recordCollisionScope("#breeze-sidebar-urlbar .breeze-sb-nav-row", navBtns, true);
        }

        const urlRow = sbUrlbar.querySelector(".breeze-sb-url-row");
        if (urlRow && isTrulyVisible(urlRow)) {
          const urlBtns = Array.from(urlRow.querySelectorAll(":scope > button"));
          recordCollisionScope("#breeze-sidebar-urlbar .breeze-sb-url-row", urlBtns, true);
        }

        const extStrip = sbUrlbar.querySelector("#breeze-sb-ext-strip");
        if (extStrip && isTrulyVisible(extStrip)) {
          const extBtns = Array.from(extStrip.querySelectorAll(":scope > button"));
          if (extBtns.length > 1) {
            recordCollisionScope("#breeze-sidebar-urlbar #breeze-sb-ext-strip", extBtns, true);
          }
        }
      }

      const spaceHeader = doc.getElementById("breeze-space-header");
      if (spaceHeader && isTrulyVisible(spaceHeader)) {
        const headerControls = Array.from(spaceHeader.querySelectorAll(":scope > .breeze-space-header-main, :scope > .breeze-space-tab-count"));
        if (headerControls.length > 1) {
          recordCollisionScope("#breeze-space-header", headerControls, true);
        }
        const headerMain = spaceHeader.querySelector(".breeze-space-header-main");
        if (headerMain && isTrulyVisible(headerMain)) {
          const mainParts = Array.from(headerMain.querySelectorAll(":scope > span"));
          if (mainParts.length > 1) {
            recordCollisionScope("#breeze-space-header .breeze-space-header-main", mainParts, true);
          }
        }
      }

      const spaceDock = doc.getElementById("breeze-space-dock");
      if (spaceDock && isTrulyVisible(spaceDock)) {
        const dockBtns = Array.from(spaceDock.querySelectorAll(".breeze-space-tablist > button, :scope > button"));
        recordCollisionScope("#breeze-space-dock", dockBtns, true);
      }
    }

    const topBar = doc.getElementById("breeze-top-window-bar");
    if (topBar && isTrulyVisible(topBar)) {
      const topBarSections = Array.from(topBar.querySelectorAll(":scope > .breeze-top-bar-drag, :scope > .breeze-top-bar-controls"));
      if (topBarSections.length > 1) {
        recordCollisionScope("#breeze-top-window-bar", topBarSections, true);
      }
      const topBarBtns = Array.from(topBar.querySelectorAll(".breeze-top-bar-controls > button"));
      if (topBarBtns.length > 1) {
        recordCollisionScope("#breeze-top-window-bar .breeze-top-bar-controls", topBarBtns, true);
      }
    }

    // -----------------------------------------------------------------------
    // 2. True Rendered Computed Contrast Audit (WCAG AA + SVG UI Icons >= 3.0)
    // -----------------------------------------------------------------------
    const contrastResults = [];
    const contrastViolations = [];
    let svgIconsChecked = 0;

    const checkContrastTarget = (label, el, minRatio) => {
      if (!el || !isTrulyVisible(el)) return;
      const text = (el.textContent || "").trim();
      const metrics = computeContrast(el);
      const passed = metrics.ratio >= minRatio;
      const entry = {
        kind: "text",
        target: label,
        text: text.slice(0, 60),
        minRatio,
        ratio: metrics.ratio,
        fg: metrics.fg,
        bg: metrics.bg,
        fgOpacity: metrics.fgOpacity,
        ok: passed,
      };
      contrastResults.push(entry);
      if (!passed) {
        contrastViolations.push(entry);
      }
    };

    const checkSvgIconContrast = (label, svgEl, minRatio = 3.0) => {
      if (!svgEl || !isTrulyVisible(svgEl)) return;
      const paint = resolveSvgPaint(svgEl);
      const metrics = computeContrast(svgEl, paint.color, paint.alpha);
      const passed = metrics.ratio >= minRatio;
      svgIconsChecked++;
      const entry = {
        kind: "svg-icon",
        channel: paint.channel,
        target: label,
        minRatio,
        ratio: metrics.ratio,
        fg: metrics.fg,
        bg: metrics.bg,
        fgOpacity: metrics.fgOpacity,
        ok: passed,
      };
      contrastResults.push(entry);
      if (!passed) {
        contrastViolations.push(entry);
      }
    };

    for (let idx = 0; idx < tabs.length; idx++) {
      const tab = tabs[idx];
      const labelEl = tab.querySelector(".tab-label");
      if (!labelEl) continue;
      const isSelected = tab.selected || tab.hasAttribute("selected");
      checkContrastTarget(
        isSelected ? "tab-label:selected[" + idx + "]" : "tab-label:inactive[" + idx + "]",
        labelEl,
        isSelected ? 4.5 : 3.5
      );
    }

    if (IS_VERTICAL) {
      checkContrastTarget(
        "#breeze-sidebar-url-label",
        doc.getElementById("breeze-sidebar-url-label"),
        4.5
      );
      checkContrastTarget(
        "#breeze-space-header .breeze-space-header-title",
        doc.querySelector("#breeze-space-header .breeze-space-header-title"),
        4.5
      );
      checkContrastTarget(
        "#breeze-space-header .breeze-space-tab-count",
        doc.querySelector("#breeze-space-header .breeze-space-tab-count"),
        4.5
      );

      const sbUrlbarForIcons = doc.getElementById("breeze-sidebar-urlbar");
      if (sbUrlbarForIcons && isTrulyVisible(sbUrlbarForIcons)) {
        const svgs = Array.from(sbUrlbarForIcons.querySelectorAll("button svg, #breeze-sb-url-icon svg"));
        for (const svg of svgs) {
          const owner = svg.closest("button, #breeze-sb-url-icon") || svg;
          if (!isTrulyVisible(owner)) continue;
          // Skip disabled buttons whose faded opacity intentionally indicates unavailable history action
          if (owner.disabled || owner.getAttribute("disabled") === "true" || owner.getAttribute("aria-disabled") === "true") {
            continue;
          }
          checkSvgIconContrast("icon:" + describeEl(owner), svg, 3.0);
        }
      }

      const spaceDockForIcons = doc.getElementById("breeze-space-dock");
      if (spaceDockForIcons && isTrulyVisible(spaceDockForIcons)) {
        const svgs = Array.from(spaceDockForIcons.querySelectorAll("button svg"));
        for (const svg of svgs) {
          const owner = svg.closest("button") || svg;
          if (!isTrulyVisible(owner)) continue;
          checkSvgIconContrast("icon:" + describeEl(owner), svg, 3.0);
        }
      }
    } else {
      // Top-strip mode: audit visible native chrome input/button text so contrast floor is meaningful
      const urlbarInput = doc.getElementById("urlbar-input");
      if (urlbarInput && isTrulyVisible(urlbarInput)) {
        checkContrastTarget("#urlbar-input", urlbarInput, 4.5);
      }
      for (const sel of ["#back-button", "#forward-button", "#reload-button", "#PanelUI-menu-button", "#tabs-newtab-button"]) {
        const el = doc.querySelector(sel);
        if (!el || !isTrulyVisible(el) || el.disabled || el.getAttribute("disabled") === "true") continue;
        checkContrastTarget(sel, el, 3.0);
      }
    }

    if (topBar && isTrulyVisible(topBar)) {
      checkContrastTarget(
        "#breeze-top-bar-title",
        doc.getElementById("breeze-top-bar-title"),
        4.5
      );
      for (const svg of Array.from(topBar.querySelectorAll("button svg"))) {
        const owner = svg.closest("button") || svg;
        if (!isTrulyVisible(owner)) continue;
        checkSvgIconContrast("icon:" + describeEl(owner), svg, 3.0);
      }
    }

    // -----------------------------------------------------------------------
    // 3. Hit-Test Raycast Audit (document.elementFromPoint)
    // -----------------------------------------------------------------------
    const raycastResults = [];
    const raycastViolations = [];

    const targets = [];
    if (IS_VERTICAL) {
      const sbUrlbar = doc.getElementById("breeze-sidebar-urlbar");
      const spaceDock = doc.getElementById("breeze-space-dock");
      if (sbUrlbar && isTrulyVisible(sbUrlbar)) {
        targets.push(...Array.from(sbUrlbar.querySelectorAll("button")));
      }
      if (spaceDock && isTrulyVisible(spaceDock)) {
        targets.push(...Array.from(spaceDock.querySelectorAll("button")));
      }
    } else {
      for (const sel of [
        "#back-button",
        "#forward-button",
        "#reload-button",
        "#PanelUI-menu-button",
        "#tabs-newtab-button",
        "#sidebar-button",
      ]) {
        const el = doc.querySelector(sel);
        if (el && isTrulyVisible(el)) targets.push(el);
      }
      for (const tab of tabs) {
        const closeBtn = tab.querySelector(".tab-close-button");
        if (closeBtn && isTrulyVisible(closeBtn)) targets.push(closeBtn);
      }
    }
    if (topBar && isTrulyVisible(topBar)) {
      targets.push(...Array.from(topBar.querySelectorAll("button")));
    }

    for (const btn of targets) {
      if (!isTrulyVisible(btn)) continue;
      const r = rectOf(btn);
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      if (cx < 0 || cy < 0 || cx >= window.innerWidth || cy >= window.innerHeight) {
        continue;
      }
      const hit = doc.elementFromPoint(cx, cy);
      const hitOk = Boolean(hit && (hit === btn || btn.contains(hit)));
      const entry = {
        button: describeEl(btn),
        point: { x: round1(cx), y: round1(cy) },
        hit: describeEl(hit),
        ok: hitOk,
      };
      raycastResults.push(entry);
      if (!hitOk) {
        raycastViolations.push(entry);
      }
    }

    return JSON.stringify({
      state: STATE_NAME,
      look: LOOK,
      verticalTabs: IS_VERTICAL,
      visibleTabCount: tabs.length,
      innerSize: { width: window.innerWidth, height: window.innerHeight },
      collisionPairsChecked: totalCollisionPairsChecked,
      contrastNodesChecked: contrastResults.length,
      svgIconsChecked,
      raycastButtonsChecked: raycastResults.length,
      collisions: {
        scopes: collisionScopes,
        pairsChecked: totalCollisionPairsChecked,
        count: collisions.length,
        violations: collisions,
      },
      contrast: {
        baseCanvas: [Math.round(BASE_CANVAS.r), Math.round(BASE_CANVAS.g), Math.round(BASE_CANVAS.b)],
        baseCanvasSource: themeCanvasInfo.source,
        checkedCount: contrastResults.length,
        svgIconsChecked,
        violationCount: contrastViolations.length,
        results: contrastResults,
        violations: contrastViolations,
      },
      raycast: {
        probedCount: raycastResults.length,
        violationCount: raycastViolations.length,
        violations: raycastViolations,
      },
    });
  })()`;
}

export async function runDomXrayEval() {
  const t0 = performance.now();
  const checks = [];
  const freshEyes = {
    tabCount: null,
    welcomeTabCount: null,
    welcomeSuppressionReasons: [],
    onboardingStatus: null,
    tabs: [],
    consoleAudit: null,
    sidebarBloatButtons: [],
    urlbarGroupLabels: [],
    urlbarBloatRows: [],
  };
  const xrayMatrix = {
    states: {},
    scrollbarGutterCheck: {},
    ghostWindows: null,
  };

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

  // =========================================================================
  // Stage A — Fresh-Eyes Cold-Boot, Zero-Console-Error & Zero-Bloat Gate
  // =========================================================================
  const freshGecko = await launchGeckoBiDi({
    name: 'eval-fresh',
    rawFreshProfile: true,
    applyBreezePrefs: false,
    startUrl: null,
  });

  try {
    await waitForDelayedStartup(freshGecko, 5000);
    await new Promise((r) => setTimeout(r, 800));

    // A.1 Tab count & no duplicate Welcome tabs
    await runCheck('Stage A1: Fresh-eyes tab count & no duplicate Welcome tabs', async () => {
      const raw = await freshGecko.chromeEval(`(() => {
        const tabs = Array.from(window.gBrowser?.tabs || []).map((t) => ({
          url: t.linkedBrowser?.currentURI?.spec || "",
          label: t.label || "",
          selected: Boolean(t.selected),
        }));
        let mozHeadlessExists = false;
        let mozHeadlessValue = "";
        try {
          mozHeadlessExists = Boolean(Services.env?.exists?.("MOZ_HEADLESS"));
          mozHeadlessValue = Services.env?.get?.("MOZ_HEADLESS") || "";
        } catch {}
        let suppressPref = false;
        let completedPref = false;
        try {
          suppressPref = Services.prefs.getBoolPref("breeze.onboarding.suppressAutoOpen", false);
          completedPref = Services.prefs.getBoolPref("breeze.onboarding.completed", false);
        } catch {}
        const isInAutomation = typeof Cu !== "undefined" && Boolean(Cu.isInAutomation);
        return JSON.stringify({
          tabs,
          onboardingStatus: {
            isInAutomation,
            mozHeadlessExists,
            mozHeadlessValue,
            suppressPref,
            completedPref,
          },
        });
      })()`);
      const parsed = JSON.parse(raw);
      const tabs = parsed.tabs;
      const onboardingStatus = parsed.onboardingStatus;
      const welcomeTabs = tabs.filter((t) => {
        const u = String(t.url || '').toLowerCase();
        return u.startsWith('about:breeze-welcome') || u.includes('breeze-welcome');
      });

      const suppressionReasons = [];
      if (onboardingStatus.isInAutomation) suppressionReasons.push('Cu.isInAutomation');
      if (onboardingStatus.mozHeadlessExists || onboardingStatus.mozHeadlessValue) {
        suppressionReasons.push('MOZ_HEADLESS');
      }
      if (onboardingStatus.suppressPref) {
        suppressionReasons.push('breeze.onboarding.suppressAutoOpen');
      }
      if (onboardingStatus.completedPref) {
        suppressionReasons.push('breeze.onboarding.completed');
      }

      freshEyes.tabs = tabs;
      freshEyes.tabCount = tabs.length;
      freshEyes.welcomeTabCount = welcomeTabs.length;
      freshEyes.onboardingStatus = onboardingStatus;
      freshEyes.welcomeSuppressionReasons = suppressionReasons;

      assert.ok(
        welcomeTabs.length <= 1,
        `Expected <= 1 Welcome tab on fresh boot, found ${welcomeTabs.length}: ${JSON.stringify(welcomeTabs)}`
      );
      assert.ok(
        tabs.length <= 2,
        `Expected <= 2 initial tabs on fresh boot, found ${tabs.length}: ${JSON.stringify(tabs)}`
      );
      return {
        tabCount: tabs.length,
        welcomeTabCount: welcomeTabs.length,
        welcomeSuppressionReasons: suppressionReasons,
        onboardingStatus,
        tabs,
      };
    });

    // A.2 Zero-Console-Error Budget
    await runCheck('Stage A2: Zero-console-error budget on cold boot', async () => {
      const audit = scanOutputLogForErrors(freshGecko.getOutputLog());
      freshEyes.consoleAudit = audit;
      assert.equal(
        audit.errorCount,
        0,
        `Found ${audit.errorCount} console error(s) on fresh cold boot: ${JSON.stringify(audit.errors.slice(0, 10))}`
      );
      return audit;
    });

    // A.3 Zero Bloat DOM Probe (sidebar-main + empty floating #urlbar)
    await runCheck('Stage A3: Zero-bloat DOM probe (sidebar tools & empty #urlbar)', async () => {
      const moduleBase = await freshGecko.registerBreezeModules();
      const layoutSpec = JSON.stringify(`${moduleBase}BreezeLayout.sys.mjs`);

      // Sidebar-main shadow DOM tool button check
      const sbRaw = await freshGecko.chromeEval(`(() => {
        const sbMain = window.document.querySelector("sidebar-main");
        const sr = sbMain?.shadowRoot || null;
        if (!sr) return JSON.stringify({ hasShadowRoot: false, items: [] });

        const collected = [];
        const walk = (root) => {
          const els = root.querySelectorAll("moz-button, button, [view], [data-tool-id], [toolname]");
          for (const el of els) {
            const view = el.getAttribute("view") || el.dataset?.view || "";
            const toolName = el.getAttribute("toolname") || el.dataset?.toolId || "";
            const id = el.id || "";
            const aria = el.getAttribute("aria-label") || "";
            const title = el.getAttribute("title") || "";
            const text = (el.textContent || "").trim().slice(0, 80);
            collected.push({ tag: el.tagName.toLowerCase(), id, view, toolName, aria, title, text });
            if (el.shadowRoot) walk(el.shadowRoot);
          }
        };
        walk(sr);
        return JSON.stringify({ hasShadowRoot: true, items: collected });
      })()`);
      const sbData = JSON.parse(sbRaw);
      const sidebarBloat = sbData.items.filter((item) => {
        const hay = `${item.id} ${item.view} ${item.toolName} ${item.aria} ${item.title} ${item.text}`.toLowerCase();
        return BLOAT_SIDEBAR_TOKENS.some((tok) => hay.includes(tok));
      });
      freshEyes.sidebarBloatButtons = sidebarBloat;

      // Floating #urlbar empty-query probe
      const urlbarRaw = await freshGecko.chromeEval(
        `(async () => {
          const layoutMod = ChromeUtils.importESModule(${layoutSpec});
          const opened = layoutMod.openFloatingUrlBar(window, { initialValue: "" });
          if (window.gURLBar) {
            window.gURLBar.value = "";
            window.gURLBar.inputField?.dispatchEvent(new window.Event("input", { bubbles: true }));
            window.gURLBar.startQuery({ searchString: "", allowAutofill: false });
          }
          await new Promise((r) => setTimeout(r, 350));

          const urlbar = window.document.getElementById("urlbar");
          const view = urlbar?.querySelector(".urlbarView") || window.document.querySelector(".urlbarView");
          const groupLabels = Array.from(view?.querySelectorAll(".urlbarView-group-label") || []).map((el) =>
            (el.textContent || "").trim()
          );
          const rows = Array.from(view?.querySelectorAll(".urlbarView-row") || []).map((row) => ({
            type: row.getAttribute("type") || "",
            title: (row.querySelector(".urlbarView-title")?.textContent || "").trim(),
            url: (row.querySelector(".urlbarView-url")?.textContent || "").trim(),
            text: (row.textContent || "").trim().slice(0, 120),
          }));

          try {
            layoutMod.closeFloatingUrlBar(window);
          } catch {}
          try {
            window.gURLBar?.view?.close?.();
          } catch {}

          return JSON.stringify({ opened, groupLabels, rows });
        })()`,
        { awaitPromise: true }
      );
      const urlbarData = JSON.parse(urlbarRaw);
      freshEyes.urlbarGroupLabels = urlbarData.groupLabels;

      const hasFirefoxSuggestLabel = urlbarData.groupLabels.some((lbl) =>
        lbl.toLowerCase().includes('firefox suggest')
      );
      const bloatRows = urlbarData.rows.filter((row) => {
        const hay = `${row.title} ${row.url} ${row.text}`;
        return DEFAULT_MOZILLA_SHORTCUT_PATTERNS.some((re) => re.test(hay));
      });
      freshEyes.urlbarBloatRows = bloatRows;

      assert.equal(
        sidebarBloat.length,
        0,
        `Found forbidden bloat sidebar button(s): ${JSON.stringify(sidebarBloat)}`
      );
      assert.equal(
        hasFirefoxSuggestLabel,
        false,
        `Found "Firefox Suggest" group label in empty #urlbar: ${JSON.stringify(urlbarData.groupLabels)}`
      );
      assert.equal(
        bloatRows.length,
        0,
        `Found Mozilla default shortcut row(s) in empty #urlbar: ${JSON.stringify(bloatRows)}`
      );

      return {
        sidebarHasShadowRoot: sbData.hasShadowRoot,
        sidebarItemCount: sbData.items.length,
        sidebarBloatCount: sidebarBloat.length,
        urlbarGroupLabels: urlbarData.groupLabels,
        urlbarRowCount: urlbarData.rows.length,
        urlbarBloatCount: bloatRows.length,
      };
    });
  } finally {
    await freshGecko.close();
  }

  // =========================================================================
  // Stage B — Multi-State Chrome DOM X-Ray
  // =========================================================================
  const fixture = await startFixtureServer();
  const xrayGecko = await launchGeckoBiDi({
    name: 'eval-xray',
    applyBreezePrefs: true,
    loadBreezeOverlayCss: true,
    extraPrefs: {
      'breeze.onboarding.completed': true,
      'breeze.onboarding.suppressAutoOpen': true,
      'remote.prefs.recommended': false,
    },
  });

  try {
    const moduleBase = await xrayGecko.registerBreezeModules();
    const modSpec = (name) => JSON.stringify(`${moduleBase}${name}`);
    const primaryUrl = `${fixture.url}/primary`;
    const secondaryUrl = `${fixture.url}/secondary`;

    // Load primary tab & open a secondary inactive tab so both active and inactive tabs are tested
    await xrayGecko.navigate(xrayGecko.contentContext, primaryUrl);
    await waitForDelayedStartup(xrayGecko, 5000);

    await xrayGecko.chromeEval(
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
        await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(() => setTimeout(r, 150))));
        return true;
      })()`,
      { awaitPromise: true }
    );

    for (const st of XRAY_STATES) {
      await runCheck(`Stage B [${st.name}]: Collisions, Contrast & Hit-Test Raycast`, async () => {
        await xrayGecko.chromeEval(
          `(async () => {
            const themesMod = ChromeUtils.importESModule(${modSpec('BreezeThemes.sys.mjs')});
            const layoutMod = ChromeUtils.importESModule(${modSpec('BreezeLayout.sys.mjs')});
            Services.prefs.setStringPref("breeze.theme.look", ${JSON.stringify(st.look)});
            Services.prefs.setBoolPref("sidebar.verticalTabs", ${JSON.stringify(st.verticalTabs)});
            Services.prefs.setBoolPref("breeze.ui.compactToolbar", ${JSON.stringify(st.compactToolbar)});
            Services.prefs.setStringPref("sidebar.visibility", ${JSON.stringify(st.sidebarVisibility)});
            Services.prefs.setBoolPref("sidebar.position_start", ${JSON.stringify(st.positionStart)});
            Services.prefs.setStringPref("breeze.ui.sidebarWidth", ${JSON.stringify(st.sidebarWidth || 'm')});
            Services.prefs.setBoolPref("breeze.ui.sidebarUrlBar", true);
            themesMod.applyThemeToWindow(window, { themeId: "github", look: ${JSON.stringify(st.look)} });
            layoutMod.syncLayoutAttributes(window);
            if (${JSON.stringify(st.revealSidebar)}) {
              layoutMod.revealFloatingSidebar(window);
            } else {
              layoutMod.hideFloatingSidebar(window, { immediate: true });
            }
            await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(() => setTimeout(r, 220))));
            return true;
          })()`,
          { awaitPromise: true }
        );

        const raw = await xrayGecko.chromeEval(
          buildXrayProbeScript({ stateName: st.name, look: st.look, isVertical: st.verticalTabs }),
          { awaitPromise: true }
        );
        const result = JSON.parse(raw);
        xrayMatrix.states[st.name] = result;

        assert.ok(
          result.collisionPairsChecked > 0,
          `[${st.name}] Element-count floor failed: expected collisionPairsChecked > 0, got ${result.collisionPairsChecked} (possible renamed/hidden selector)`
        );
        assert.ok(
          result.contrastNodesChecked >= 3,
          `[${st.name}] Element-count floor failed: expected contrastNodesChecked >= 3, got ${result.contrastNodesChecked} (possible renamed/hidden selector)`
        );
        assert.ok(
          result.raycastButtonsChecked >= 3,
          `[${st.name}] Element-count floor failed: expected raycastButtonsChecked >= 3, got ${result.raycastButtonsChecked} (possible renamed/hidden selector)`
        );
        assert.equal(
          result.collisions.count,
          0,
          `[${st.name}] Found ${result.collisions.count} bounding-box collision(s): ${JSON.stringify(result.collisions.violations)}`
        );
        assert.equal(
          result.contrast.violationCount,
          0,
          `[${st.name}] Found ${result.contrast.violationCount} WCAG contrast violation(s): ${JSON.stringify(result.contrast.violations)}`
        );
        assert.equal(
          result.raycast.violationCount,
          0,
          `[${st.name}] Found ${result.raycast.violationCount} occluded button(s): ${JSON.stringify(result.raycast.violations)}`
        );

        // Immediately after dark-compact-revealed, verify right-side scrollbar gutter clearance
        // when hidden in BOTH sidebar.position_start=true and sidebar.position_start=false.
        if (st.name === 'dark-compact-revealed') {
          const gutterRaw = await xrayGecko.chromeEval(
            `(async () => {
              const layoutMod = ChromeUtils.importESModule(${modSpec('BreezeLayout.sys.mjs')});
              const probeGutter = async (posStart) => {
                Services.prefs.setBoolPref("sidebar.position_start", posStart);
                layoutMod.syncLayoutAttributes(window);
                layoutMod.hideFloatingSidebar(window, { immediate: true });
                await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(() => setTimeout(r, 120))));
                const x = window.innerWidth - 8;
                const ys = [200, 400, 600].filter((y) => y < window.innerHeight);
                const points = ys.map((y) => {
                  const hit = window.document.elementFromPoint(x, y);
                  const hitHoverEdge = Boolean(
                    hit && (hit.id === "breeze-sidebar-hover-edge" || hit.closest?.("#breeze-sidebar-hover-edge"))
                  );
                  return {
                    x,
                    y,
                    hitId: hit?.id || null,
                    hitTag: hit ? hit.tagName.toLowerCase() : null,
                    hitHoverEdge,
                  };
                });
                return { positionStart: posStart, points, ok: points.every((p) => !p.hitHoverEdge) };
              };

              const startSide = await probeGutter(true);
              const endSide = await probeGutter(false);
              // Restore default start position
              Services.prefs.setBoolPref("sidebar.position_start", true);
              layoutMod.syncLayoutAttributes(window);
              return JSON.stringify({ startSide, endSide });
            })()`,
            { awaitPromise: true }
          );
          const gutter = JSON.parse(gutterRaw);
          xrayMatrix.scrollbarGutterCheck = gutter;

          assert.equal(
            gutter.startSide.ok,
            true,
            `Scrollbar gutter hit #breeze-sidebar-hover-edge with position_start=true: ${JSON.stringify(gutter.startSide.points)}`
          );
          assert.equal(
            gutter.endSide.ok,
            true,
            `Scrollbar gutter hit #breeze-sidebar-hover-edge with position_start=false: ${JSON.stringify(gutter.endSide.points)}`
          );
        }

        return {
          visibleTabCount: result.visibleTabCount,
          collisionPairsChecked: result.collisionPairsChecked,
          collisionCount: result.collisions.count,
          contrastNodesChecked: result.contrastNodesChecked,
          contrastChecked: result.contrast.checkedCount,
          svgIconsChecked: result.svgIconsChecked,
          contrastViolations: result.contrast.violationCount,
          baseCanvasSource: result.contrast.baseCanvasSource,
          raycastButtonsChecked: result.raycastButtonsChecked,
          raycastProbed: result.raycast.probedCount,
          raycastViolations: result.raycast.violationCount,
        };
      });
    }

    // Zero ghost windows gate before closing Stage B
    await runCheck('Stage B [cleanup]: Zero ghost windows gate', async () => {
      const ghostWindows = await xrayGecko.chromeEval(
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
      xrayMatrix.ghostWindows = ghostWindows;
      assert.equal(ghostWindows, 0, `Expected 0 ghost windows, found ${ghostWindows}`);
      return { ghostWindows };
    });
  } finally {
    await xrayGecko.close();
    await fixture.close();
  }

  const passed = checks.filter((c) => c.ok).length;
  const failed = checks.length - passed;
  return {
    ok: failed === 0,
    durationMs: Math.round(performance.now() - t0),
    freshEyes,
    xrayMatrix,
    checks,
    summary: {
      totalChecks: checks.length,
      passed,
      failed,
      freshConsoleErrors: freshEyes.consoleAudit?.errorCount ?? null,
      freshTabCount: freshEyes.tabCount,
      freshWelcomeTabCount: freshEyes.welcomeTabCount,
      statesSwept: Object.keys(xrayMatrix.states).length,
      totalCollisions: Object.values(xrayMatrix.states).reduce((sum, s) => sum + (s.collisions?.count || 0), 0),
      totalContrastViolations: Object.values(xrayMatrix.states).reduce(
        (sum, s) => sum + (s.contrast?.violationCount || 0),
        0
      ),
      totalRaycastViolations: Object.values(xrayMatrix.states).reduce(
        (sum, s) => sum + (s.raycast?.violationCount || 0),
        0
      ),
      ghostWindows: xrayMatrix.ghostWindows,
    },
  };
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  const { jsonOut } = parseArgs(process.argv.slice(2));
  const report = await runDomXrayEval();
  const payload = `${JSON.stringify(report, null, 2)}\n`;
  if (jsonOut) {
    fs.mkdirSync(path.dirname(path.resolve(jsonOut)), { recursive: true });
    fs.writeFileSync(path.resolve(jsonOut), payload, 'utf8');
  }
  process.stdout.write(payload);
  process.exit(report.ok ? 0 : 1);
}
