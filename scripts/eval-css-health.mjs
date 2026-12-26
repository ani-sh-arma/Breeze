#!/usr/bin/env node
/**
 * Breeze Live CSSOM & InspectorUtils Cascade Health Evaluator
 *
 * Starts 1 local http://127.0.0.1:0 fixture server and launches 1 single
 * sequential Gecko BiDi session (14 GiB RAM safe) to run 3 live CSSOM &
 * InspectorUtils cascade health checks:
 *
 *   1. Check 1 — Runtime Computed Anti-Zen Style Audit (Live Chrome):
 *      Sweeps 3 layout modes (docked, compact-zen revealed, top-strip) across
 *      visible chrome elements (#navigator-toolbox, #sidebar-main,
 *      #breeze-sidebar-urlbar, #breeze-space-header, #breeze-space-dock,
 *      #breeze-top-window-bar, #urlbar, .tabbrowser-tab, plus all visible
 *      [id^="breeze-"] and [class*="breeze-"] elements; asserts auditedNodes >= 15).
 *      Verifies computed backdropFilter === "none" on 100% of visible chrome, and
 *      on Breeze-owned elements: zero transitionDuration > 150ms, zero banned
 *      non-composited transitionProperty values when duration > 0, and zero
 *      animationIterationCount === "infinite" on idle elements (excluding
 *      [busy] / [progress]).
 *
 *   2. Check 2 — CSSOM Parse & InspectorUtils Cascade Winner Audit:
 *      Walks document.styleSheets to locate breeze-chrome.css (or userChrome.css
 *      in system-firefox mode), recursively counts rules across @media/@supports
 *      blocks (asserting ruleCount >= 50), verifies zero orphaned #breeze-* ID
 *      selectors against the union of live chrome DOM IDs and static IDs declared
 *      in overlay/browser/components/breeze/, and uses
 *      InspectorUtils.getCSSStyleRules(el) on key targets to prove at least 1
 *      Breeze stylesheet rule matches and contributes active styling to each.
 *
 *   3. Check 3 — about:breeze & about:breeze-welcome Live Stylesheet Health:
 *      Opens about:breeze and about:breeze-welcome sequentially, verifies
 *      breeze-preferences.css and breeze-welcome.css loaded via
 *      contentDocument.styleSheets (ruleCount >= 20), asserts zero
 *      backdropFilter !== "none" on visible elements, closes tabs, forces
 *      3x GC/CC, and asserts ghostWindows === 0.
 *
 * Outputs structured JSON { ok, durationMs, checks, summary } to stdout and
 * optional --json-out=<path>. Exits 0 on pass, 1 on fail.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROJECT_ROOT } from './lib/breeze-prefs-parser.mjs';
import { launchGeckoBiDi } from './lib/gecko-bidi.mjs';

const OVERLAY_BREEZE_DIR = path.join(PROJECT_ROOT, 'overlay', 'browser', 'components', 'breeze');

const LAYOUT_MODES = [
  {
    name: 'docked',
    verticalTabs: true,
    compactToolbar: false,
    sidebarVisibility: 'always-show',
    revealSidebar: false,
  },
  {
    name: 'compact-zen',
    verticalTabs: true,
    compactToolbar: true,
    sidebarVisibility: 'expand-on-hover',
    revealSidebar: true,
  },
  {
    name: 'top-strip',
    verticalTabs: false,
    compactToolbar: false,
    sidebarVisibility: 'always-show',
    revealSidebar: false,
  },
];

const CASCADE_TARGETS = [
  '#breeze-sidebar-urlbar',
  '#breeze-space-header',
  '#breeze-space-dock',
  '.tabbrowser-tab[selected]',
  '#urlbar',
];

const ABOUT_PAGES = [
  {
    uri: 'about:breeze',
    expectedCss: 'breeze-preferences.css',
    minRules: 20,
    readySelector: '#breeze-settings-shell',
  },
  {
    uri: 'about:breeze-welcome',
    expectedCss: 'breeze-welcome.css',
    minRules: 20,
    readySelector: '#breeze-welcome-root',
  },
];

const BANNED_TRANSITION_PROPS = [
  'width',
  'height',
  'margin',
  'margin-top',
  'margin-right',
  'margin-bottom',
  'margin-left',
  'margin-inline',
  'margin-inline-start',
  'margin-inline-end',
  'margin-block',
  'margin-block-start',
  'margin-block-end',
  'padding',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'padding-inline',
  'padding-inline-start',
  'padding-inline-end',
  'padding-block',
  'padding-block-start',
  'padding-block-end',
  'left',
  'top',
  'right',
  'bottom',
  'box-shadow',
  'filter',
  'all',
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
  const html = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Breeze — CSS Health Fixture</title>
    <style>
      body {
        margin: 0;
        padding: 48px;
        font-family: Inter, system-ui, sans-serif;
        background: #0d1117;
        color: #e6edf3;
      }
      main { max-width: 680px; }
    </style>
  </head>
  <body>
    <main>
      <h1>Breeze CSS Health Fixture</h1>
      <p>Local fixture page for live CSSOM and InspectorUtils cascade verification.</p>
    </main>
  </body>
</html>`;

  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(html);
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

function collectStaticOverlayBreezeIds(rootDir) {
  const ids = new Set();
  const skipExts = new Set(['.css', '.png', '.jpg', '.jpeg', '.webp', '.svg', '.ico', '.woff2', '.toml']);

  const walk = (dir) => {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'test') continue;
        walk(fullPath);
        continue;
      }
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (skipExts.has(ext)) continue;

      let content = '';
      try {
        content = fs.readFileSync(fullPath, 'utf8');
      } catch {
        continue;
      }

      // Capture string-quoted IDs/selectors (e.g. "breeze-space-dock", "#breeze-toast-container")
      // and XHTML/HTML id="breeze-..." attributes.
      const literalMatches = content.match(/["'`]#?(breeze-[a-zA-Z0-9_-]+)["'`]/g);
      if (literalMatches) {
        for (const m of literalMatches) {
          const clean = m.slice(1, -1).replace(/^#/, '');
          ids.add(clean);
        }
      }
      const attrMatches = content.match(/\bid\s*=\s*["'](breeze-[a-zA-Z0-9_-]+)["']/g);
      if (attrMatches) {
        for (const m of attrMatches) {
          const inner = m.match(/["'](breeze-[a-zA-Z0-9_-]+)["']/);
          if (inner) ids.add(inner[1]);
        }
      }
      // Also catch template-prefixed/dynamic ID refs like `breeze-${...}` skipped above,
      // plus bare #breeze-* tokens inside CSS-in-JS strings or inline template markup.
      const inlineAttrMatches = content.match(/id=(breeze-[a-zA-Z0-9_-]+)/g);
      if (inlineAttrMatches) {
        for (const m of inlineAttrMatches) {
          ids.add(m.slice(3));
        }
      }
    }
  };

  walk(rootDir);
  return Array.from(ids).sort();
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

function buildRuntimeAntiZenProbeScript(modeName) {
  return `(() => {
    const MODE_NAME = ${JSON.stringify(modeName)};
    const BANNED_PROPS = new Set(${JSON.stringify(BANNED_TRANSITION_PROPS)});
    const doc = window.document;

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
      return root && root.host ? root.host : null;
    }

    function isTrulyVisible(el) {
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
        if (Number.isFinite(op) && op === 0) return false;
        cur = getParentAcrossShadow(cur);
      }
      return true;
    }

    function isBreezeOwned(el) {
      if (!el) return false;
      if (typeof el.id === "string" && el.id.startsWith("breeze-")) return true;
      if (el.classList && el.classList.length > 0) {
        for (const cls of el.classList) {
          if (cls.includes("breeze-")) return true;
        }
      }
      return false;
    }

    function isBusyOrProgress(el) {
      let cur = el;
      while (cur && cur.nodeType === 1) {
        if (cur.hasAttribute("busy")) {
          const val = (cur.getAttribute("busy") || "").toLowerCase();
          if (val !== "false") return true;
        }
        if (cur.hasAttribute("progress")) {
          const val = (cur.getAttribute("progress") || "").toLowerCase();
          if (val !== "false") return true;
        }
        cur = getParentAcrossShadow(cur);
      }
      return false;
    }

    function parseDurationMs(raw) {
      const s = String(raw || "").trim().toLowerCase();
      if (!s) return 0;
      const m = s.match(/^([+-]?(?:\\d+\\.?\\d*|\\.\\d+))(ms|s)$/);
      if (!m) return 0;
      const n = Number.parseFloat(m[1]);
      if (!Number.isFinite(n)) return 0;
      return m[2] === "s" ? n * 1000 : n;
    }

    function readBackdropFilter(cs) {
      const bf = String(cs.backdropFilter || "").trim();
      if (bf && bf.toLowerCase() !== "none") return bf;
      const wbf = String(cs.webkitBackdropFilter || "").trim();
      if (wbf && wbf.toLowerCase() !== "none") return wbf;
      return null;
    }

    const selectors = [
      "#navigator-toolbox",
      "#sidebar-main",
      "sidebar-main",
      "#breeze-sidebar-urlbar",
      "#breeze-space-header",
      "#breeze-space-dock",
      "#breeze-top-window-bar",
      "#urlbar",
      ".tabbrowser-tab",
      '[id^="breeze-"]',
      '[class*="breeze-"]',
    ];

    const seen = new Set();
    const breezeDomIds = new Set();
    for (const el of doc.querySelectorAll('[id^="breeze-"]')) {
      if (el.id) breezeDomIds.add(el.id);
    }

    for (const sel of selectors) {
      for (const el of doc.querySelectorAll(sel)) {
        seen.add(el);
      }
    }

    const visibleElements = Array.from(seen).filter((el) => isTrulyVisible(el));
    let breezeOwnedCount = 0;

    const backdropFilterViolations = [];
    const transitionDurationViolations = [];
    const transitionPropertyViolations = [];
    const infiniteAnimationViolations = [];
    const auditedSamples = [];

    for (const el of visibleElements) {
      const cs = window.getComputedStyle(el);
      const desc = describeEl(el);
      const owned = isBreezeOwned(el);
      if (owned) breezeOwnedCount++;
      if (auditedSamples.length < 25) auditedSamples.push(desc);

      const bf = readBackdropFilter(cs);
      if (bf) {
        backdropFilterViolations.push({ mode: MODE_NAME, element: desc, backdropFilter: bf });
      }

      if (owned) {
        const durations = String(cs.transitionDuration || "")
          .split(",")
          .map((s) => parseDurationMs(s));
        const properties = String(cs.transitionProperty || "")
          .split(",")
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean);

        const maxDur = durations.length > 0 ? Math.max(...durations) : 0;
        if (maxDur > 150.5) {
          transitionDurationViolations.push({
            mode: MODE_NAME,
            element: desc,
            transitionDuration: cs.transitionDuration,
            transitionProperty: cs.transitionProperty,
            maxDurationMs: Math.round(maxDur * 10) / 10,
          });
        }

        const pairCount = Math.max(properties.length, durations.length);
        for (let i = 0; i < pairCount; i++) {
          const prop = properties.length > 0 ? properties[i % properties.length] : "none";
          const dur = durations.length > 0 ? durations[i % durations.length] : 0;
          if (dur > 0 && BANNED_PROPS.has(prop)) {
            transitionPropertyViolations.push({
              mode: MODE_NAME,
              element: desc,
              property: prop,
              durationMs: Math.round(dur * 10) / 10,
              transitionProperty: cs.transitionProperty,
              transitionDuration: cs.transitionDuration,
            });
          }
        }

        const animNames = String(cs.animationName || "")
          .split(",")
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean);
        const animCounts = String(cs.animationIterationCount || "")
          .split(",")
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean);
        const animPairCount = Math.max(animNames.length, animCounts.length);
        const busy = isBusyOrProgress(el);
        if (!busy) {
          for (let i = 0; i < animPairCount; i++) {
            const name = animNames.length > 0 ? animNames[i % animNames.length] : "none";
            const iter = animCounts.length > 0 ? animCounts[i % animCounts.length] : "1";
            if (name && name !== "none" && iter === "infinite") {
              infiniteAnimationViolations.push({
                mode: MODE_NAME,
                element: desc,
                animationName: name,
                animationIterationCount: iter,
              });
            }
          }
        }
      }
    }

    return JSON.stringify({
      mode: MODE_NAME,
      auditedNodes: visibleElements.length,
      breezeOwnedNodes: breezeOwnedCount,
      breezeDomIds: Array.from(breezeDomIds).sort(),
      backdropFilterViolations,
      transitionDurationViolations,
      transitionPropertyViolations,
      infiniteAnimationViolations,
      auditedSamples,
    });
  })()`;
}

function buildCssomAndCascadeProbeScript({ isBuiltBreeze, liveChromeIds, staticOverlayIds, targets }) {
  return `(() => {
    const IS_BUILT_BREEZE = ${JSON.stringify(isBuiltBreeze)};
    const LIVE_IDS = new Set(${JSON.stringify(liveChromeIds)});
    const STATIC_IDS = new Set(${JSON.stringify(staticOverlayIds)});
    const TARGET_SELECTORS = ${JSON.stringify(targets)};

    const doc = window.document;
    const sheets = Array.from(doc.styleSheets || []);
    const allSheetHrefs = sheets.map((s) => s.href || "<inline>");

    let breezeSheet = sheets.find((s) => /breeze-chrome\\.css(?:\\?|$|#)/i.test(s.href || ""));
    let matchedVia = breezeSheet ? "breeze-chrome.css" : null;
    if (!breezeSheet && !IS_BUILT_BREEZE) {
      breezeSheet = sheets.find((s) => /userChrome\\.css(?:\\?|$|#)/i.test(s.href || ""));
      if (breezeSheet) matchedVia = "userChrome.css";
    }

    let topLevelRuleCount = 0;
    let totalRuleCount = 0;
    let styleRuleCount = 0;
    let mediaRuleCount = 0;
    let supportsRuleCount = 0;
    let importRuleCount = 0;
    let parseErrors = [];
    const cssBreezeIds = new Set();
    const breezeSheetSet = new Set();

    function walkRuleList(ruleList) {
      if (!ruleList) return;
      for (const rule of ruleList) {
        totalRuleCount++;
        const ctorName = rule?.constructor?.name || "";
        if (rule.type === 1 || typeof rule.selectorText === "string") {
          styleRuleCount++;
          const matches = String(rule.selectorText || "").match(/#breeze-[a-zA-Z0-9_-]+/g);
          if (matches) {
            for (const m of matches) cssBreezeIds.add(m.slice(1));
          }
        } else if (rule.type === 4 || ctorName === "CSSMediaRule") {
          mediaRuleCount++;
        } else if (rule.type === 12 || ctorName === "CSSSupportsRule") {
          supportsRuleCount++;
        } else if (rule.type === 3 || ctorName === "CSSImportRule") {
          importRuleCount++;
          if (rule.styleSheet && !breezeSheetSet.has(rule.styleSheet)) {
            breezeSheetSet.add(rule.styleSheet);
            try {
              walkRuleList(rule.styleSheet.cssRules);
            } catch (err) {
              parseErrors.push("import:" + (rule.href || "unknown") + ":" + String(err));
            }
          }
        }

        if (rule.cssRules && rule.cssRules.length > 0) {
          try {
            walkRuleList(rule.cssRules);
          } catch (err) {
            parseErrors.push("nested:" + String(err));
          }
        }
      }
    }

    if (breezeSheet) {
      breezeSheetSet.add(breezeSheet);
      try {
        const topRules = breezeSheet.cssRules;
        topLevelRuleCount = topRules ? topRules.length : 0;
        walkRuleList(topRules);
      } catch (err) {
        parseErrors.push("root:" + String(err));
      }
    }

    const referencedIds = Array.from(cssBreezeIds).sort();
    const orphanedSelectors = [];
    for (const id of referencedIds) {
      if (!LIVE_IDS.has(id) && !STATIC_IDS.has(id)) {
        orphanedSelectors.push("#" + id);
      }
    }

    // InspectorUtils cascade winner audit on key Breeze chrome targets (FF 162+ uses getMatchingCSSRules)
    const getRulesFn =
      typeof InspectorUtils?.getMatchingCSSRules === "function"
        ? (node) => InspectorUtils.getMatchingCSSRules(node)
        : typeof InspectorUtils?.getCSSStyleRules === "function"
          ? (node) => InspectorUtils.getCSSStyleRules(node)
          : null;
    const inspectorUtilsAvailable = Boolean(getRulesFn);
    const cascadeTargets = [];
    if (inspectorUtilsAvailable && breezeSheet) {
      const breezeHref = breezeSheet.href || "";
      for (const sel of TARGET_SELECTORS) {
        const el = doc.querySelector(sel);
        if (!el) {
          cascadeTargets.push({
            selector: sel,
            exists: false,
            visible: false,
            totalMatchedRules: 0,
            breezeMatchedRules: 0,
            activePropertyCount: 0,
            sampleBreezeSelectors: [],
            sampleActiveProperties: [],
          });
          continue;
        }
        const rect = el.getBoundingClientRect();
        const cs = window.getComputedStyle(el);
        const visible =
          rect.width > 0 &&
          rect.height > 0 &&
          cs.display !== "none" &&
          cs.visibility !== "hidden" &&
          cs.visibility !== "collapse";

        let matchedRules = [];
        try {
          matchedRules = Array.from(getRulesFn(el) || []).map((entry) => entry?.rule || entry);
        } catch (err) {
          parseErrors.push("InspectorUtils(" + sel + "):" + String(err));
        }

        const breezeMatches = matchedRules.filter((rule) => {
          const ps = rule?.parentStyleSheet;
          if (!ps) return false;
          if (breezeSheetSet.has(ps)) return true;
          const href = ps.href || "";
          if (breezeHref && href === breezeHref) return true;
          return /breeze-chrome\\.css(?:\\?|$|#)/i.test(href) || (!IS_BUILT_BREEZE && /userChrome\\.css(?:\\?|$|#)/i.test(href));
        });

        const activeProps = new Set();
        const sampleSelectors = [];
        for (const rule of breezeMatches) {
          if (sampleSelectors.length < 4 && rule.selectorText) {
            sampleSelectors.push(rule.selectorText);
          }
          const style = rule.style;
          if (style && typeof style.length === "number") {
            for (let i = 0; i < style.length; i++) {
              const prop = style.item(i);
              if (prop) activeProps.add(prop);
            }
          }
        }

        cascadeTargets.push({
          selector: sel,
          exists: true,
          visible,
          totalMatchedRules: matchedRules.length,
          breezeMatchedRules: breezeMatches.length,
          activePropertyCount: activeProps.size,
          sampleBreezeSelectors: sampleSelectors,
          sampleActiveProperties: Array.from(activeProps).slice(0, 8),
        });
      }
    }

    return JSON.stringify({
      sheetFound: Boolean(breezeSheet),
      matchedVia,
      sheetHref: breezeSheet?.href || null,
      totalDocumentSheets: sheets.length,
      documentSheetSample: allSheetHrefs.slice(0, 12),
      topLevelRuleCount,
      totalRuleCount,
      styleRuleCount,
      mediaRuleCount,
      supportsRuleCount,
      importRuleCount,
      parseErrors,
      referencedBreezeIdCount: referencedIds.length,
      referencedBreezeIds: referencedIds,
      liveChromeIdCount: LIVE_IDS.size,
      staticOverlayIdCount: STATIC_IDS.size,
      orphanedSelectors,
      inspectorUtilsAvailable,
      cascadeTargets,
    });
  })()`;
}

export async function runCssHealthEval() {
  const t0 = performance.now();
  const checks = [];
  const staticOverlayIds = collectStaticOverlayBreezeIds(OVERLAY_BREEZE_DIR);

  let modeSummaries = [];
  let cssomReport = null;
  let aboutReports = [];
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
    name: 'eval-css-health',
    applyBreezePrefs: true,
    loadBreezeOverlayCss: true,
    extraPrefs: {
      'breeze.onboarding.completed': true,
      'breeze.onboarding.suppressAutoOpen': true,
      'remote.prefs.recommended': false,
    },
  });

  try {
    const isBuiltBreeze = gecko.mode === 'built-breeze';
    const moduleBase = await gecko.registerBreezeModules();
    const modSpec = (file) => JSON.stringify(`${moduleBase}${file}`);

    await gecko.navigate(gecko.contentContext, `${fixture.url}/primary`);
    await waitForDelayedStartup(gecko, 5000);

    await gecko.chromeEval(
      `(async () => {
        const themesMod = ChromeUtils.importESModule(${modSpec('BreezeThemes.sys.mjs')});
        const layoutMod = ChromeUtils.importESModule(${modSpec('BreezeLayout.sys.mjs')});
        const spacesMod = ChromeUtils.importESModule(${modSpec('BreezeSpaces.sys.mjs')});
        const shieldMod = ChromeUtils.importESModule(${modSpec('BreezeShield.sys.mjs')});
        const sbUrlbarMod = ChromeUtils.importESModule(${modSpec('BreezeSidebarUrlBar.sys.mjs')});
        const aboutMod = ChromeUtils.importESModule(${modSpec('BreezeAbout.sys.mjs')});
        aboutMod.registerAboutPages?.();
        themesMod.attachThemeController(window);
        layoutMod.attachLayoutController(window);
        spacesMod.attachSpacesController(window);
        shieldMod.attachShieldController(window);
        sbUrlbarMod.attachSidebarUrlBarController?.(window);
        await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(() => setTimeout(r, 150))));
        return true;
      })()`,
      { awaitPromise: true }
    );

    const liveChromeIdsUnion = new Set();

    // -----------------------------------------------------------------------
    // Check 1 — Runtime Computed Anti-Zen Style Audit (Live Chrome)
    // -----------------------------------------------------------------------
    await runCheck('Check 1: Runtime computed Anti-Zen style audit across 3 layout modes', async () => {
      const results = [];
      for (const mode of LAYOUT_MODES) {
        await gecko.chromeEval(
          `(async () => {
            const themesMod = ChromeUtils.importESModule(${modSpec('BreezeThemes.sys.mjs')});
            const layoutMod = ChromeUtils.importESModule(${modSpec('BreezeLayout.sys.mjs')});
            Services.prefs.setStringPref("breeze.theme.look", "dark");
            Services.prefs.setBoolPref("sidebar.verticalTabs", ${JSON.stringify(mode.verticalTabs)});
            Services.prefs.setBoolPref("breeze.ui.compactToolbar", ${JSON.stringify(mode.compactToolbar)});
            Services.prefs.setStringPref("sidebar.visibility", ${JSON.stringify(mode.sidebarVisibility)});
            Services.prefs.setBoolPref("sidebar.position_start", true);
            Services.prefs.setBoolPref("breeze.ui.sidebarUrlBar", true);
            themesMod.applyThemeToWindow(window, { themeId: "github", look: "dark" });
            layoutMod.syncLayoutAttributes(window);
            if (${JSON.stringify(mode.revealSidebar)}) {
              layoutMod.revealFloatingSidebar(window);
            } else {
              layoutMod.hideFloatingSidebar(window, { immediate: true });
            }
            await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(() => setTimeout(r, 200))));
            return true;
          })()`,
          { awaitPromise: true }
        );

        const raw = await gecko.chromeEval(buildRuntimeAntiZenProbeScript(mode.name));
        const res = JSON.parse(raw);
        for (const id of res.breezeDomIds || []) liveChromeIdsUnion.add(id);
        results.push(res);
      }

      modeSummaries = results.map((r) => ({
        mode: r.mode,
        auditedNodes: r.auditedNodes,
        breezeOwnedNodes: r.breezeOwnedNodes,
        backdropFilterViolations: r.backdropFilterViolations.length,
        transitionDurationViolations: r.transitionDurationViolations.length,
        transitionPropertyViolations: r.transitionPropertyViolations.length,
        infiniteAnimationViolations: r.infiniteAnimationViolations.length,
      }));

      const totalAuditedNodes = results.reduce((sum, r) => sum + r.auditedNodes, 0);
      const dockedNodes = results.find((r) => r.mode === 'docked')?.auditedNodes ?? 0;
      const backdropFilterViolations = results.flatMap((r) => r.backdropFilterViolations);
      const transitionDurationViolations = results.flatMap((r) => r.transitionDurationViolations);
      const transitionPropertyViolations = results.flatMap((r) => r.transitionPropertyViolations);
      const infiniteAnimationViolations = results.flatMap((r) => r.infiniteAnimationViolations);

      assert.ok(
        dockedNodes >= 15,
        `Expected >= 15 visible audited nodes in docked mode, got ${dockedNodes}`
      );
      assert.ok(
        totalAuditedNodes >= 15,
        `Expected >= 15 total visible audited nodes across modes, got ${totalAuditedNodes}`
      );
      assert.equal(
        backdropFilterViolations.length,
        0,
        `Found ${backdropFilterViolations.length} computed backdrop-filter violation(s): ${JSON.stringify(backdropFilterViolations)}`
      );
      assert.equal(
        transitionDurationViolations.length,
        0,
        `Found ${transitionDurationViolations.length} transition-duration > 150ms violation(s): ${JSON.stringify(transitionDurationViolations)}`
      );
      assert.equal(
        transitionPropertyViolations.length,
        0,
        `Found ${transitionPropertyViolations.length} banned non-composited transition-property violation(s): ${JSON.stringify(transitionPropertyViolations)}`
      );
      assert.equal(
        infiniteAnimationViolations.length,
        0,
        `Found ${infiniteAnimationViolations.length} idle infinite animation violation(s): ${JSON.stringify(infiniteAnimationViolations)}`
      );

      return {
        totalAuditedNodes,
        dockedAuditedNodes: dockedNodes,
        liveChromeIdCount: liveChromeIdsUnion.size,
        modes: modeSummaries,
      };
    });

    // -----------------------------------------------------------------------
    // Check 2 — CSSOM Parse & InspectorUtils Cascade Winner Audit
    // -----------------------------------------------------------------------
    await runCheck('Check 2: CSSOM parse, orphan #breeze-* IDs & InspectorUtils cascade audit', async () => {
      // Restore docked vertical mode so all cascade targets are attached & laid out
      await gecko.chromeEval(
        `(async () => {
          const layoutMod = ChromeUtils.importESModule(${modSpec('BreezeLayout.sys.mjs')});
          Services.prefs.setBoolPref("sidebar.verticalTabs", true);
          Services.prefs.setBoolPref("breeze.ui.compactToolbar", false);
          Services.prefs.setStringPref("sidebar.visibility", "always-show");
          Services.prefs.setBoolPref("sidebar.position_start", true);
          Services.prefs.setBoolPref("breeze.ui.sidebarUrlBar", true);
          layoutMod.syncLayoutAttributes(window);
          layoutMod.hideFloatingSidebar(window, { immediate: true });
          await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(() => setTimeout(r, 180))));
          return true;
        })()`,
        { awaitPromise: true }
      );

      const raw = await gecko.chromeEval(
        buildCssomAndCascadeProbeScript({
          isBuiltBreeze,
          liveChromeIds: Array.from(liveChromeIdsUnion).sort(),
          staticOverlayIds,
          targets: CASCADE_TARGETS,
        })
      );
      cssomReport = JSON.parse(raw);

      assert.equal(
        cssomReport.sheetFound,
        true,
        `Could not locate Breeze chrome stylesheet in document.styleSheets (checked: ${JSON.stringify(cssomReport.documentSheetSample)})`
      );
      assert.ok(
        cssomReport.styleRuleCount >= 50,
        `Expected >= 50 parsed CSS style rules in ${cssomReport.matchedVia}, got ${cssomReport.styleRuleCount}`
      );
      assert.equal(
        cssomReport.orphanedSelectors.length,
        0,
        `Found ${cssomReport.orphanedSelectors.length} orphaned #breeze-* CSS selector(s): ${JSON.stringify(cssomReport.orphanedSelectors)}`
      );
      assert.equal(
        cssomReport.inspectorUtilsAvailable,
        true,
        'InspectorUtils.getCSSStyleRules is unavailable in Gecko chrome scope'
      );

      const missingTargets = cssomReport.cascadeTargets.filter((t) => !t.exists);
      assert.equal(
        missingTargets.length,
        0,
        `Missing cascade target element(s) in docked mode: ${JSON.stringify(missingTargets.map((t) => t.selector))}`
      );

      const unmatchedTargets = cssomReport.cascadeTargets.filter(
        (t) => t.breezeMatchedRules < 1 || t.activePropertyCount < 1
      );
      assert.equal(
        unmatchedTargets.length,
        0,
        `Cascade target(s) without active Breeze stylesheet rules: ${JSON.stringify(unmatchedTargets)}`
      );

      return {
        matchedVia: cssomReport.matchedVia,
        sheetHref: cssomReport.sheetHref,
        topLevelRuleCount: cssomReport.topLevelRuleCount,
        totalRuleCount: cssomReport.totalRuleCount,
        styleRuleCount: cssomReport.styleRuleCount,
        mediaRuleCount: cssomReport.mediaRuleCount,
        supportsRuleCount: cssomReport.supportsRuleCount,
        referencedBreezeIdCount: cssomReport.referencedBreezeIdCount,
        orphanedSelectors: cssomReport.orphanedSelectors,
        inspectorUtilsAvailable: cssomReport.inspectorUtilsAvailable,
        cascadeTargets: cssomReport.cascadeTargets,
        parseErrors: cssomReport.parseErrors,
      };
    });

    // -----------------------------------------------------------------------
    // Check 3 — about:breeze & about:breeze-welcome Live Stylesheet Health
    // -----------------------------------------------------------------------
    await runCheck('Check 3: about:breeze & about:breeze-welcome stylesheet health & 0 ghost windows', async () => {
      const results = [];
      for (const page of ABOUT_PAGES) {
        const raw = await gecko.chromeEval(
          `(async () => {
            const URI = ${JSON.stringify(page.uri)};
            const EXPECTED_CSS = ${JSON.stringify(page.expectedCss)};
            const READY_SEL = ${JSON.stringify(page.readySelector)};

            const tab = window.gBrowser.addTrustedTab(URI, { inBackground: false });
            try {
              const deadline = Date.now() + 8000;
              let cdoc = null;
              let targetSheet = null;
              while (Date.now() < deadline) {
                const browser = tab.linkedBrowser;
                cdoc = browser?.contentDocument || null;
                if (cdoc && cdoc.readyState === "complete" && cdoc.querySelector(READY_SEL)) {
                  const sheets = Array.from(cdoc.styleSheets || []);
                  targetSheet = sheets.find((s) => (s.href || "").toLowerCase().includes(EXPECTED_CSS.toLowerCase()));
                  if (targetSheet) break;
                }
                await new Promise((r) => setTimeout(r, 60));
              }

              if (!cdoc) {
                return JSON.stringify({ uri: URI, error: "contentDocument unavailable", loaded: false });
              }

              const sheets = Array.from(cdoc.styleSheets || []);
              const sheetHrefs = sheets.map((s) => s.href || "<inline>");
              if (!targetSheet) {
                targetSheet = sheets.find((s) => (s.href || "").toLowerCase().includes(EXPECTED_CSS.toLowerCase()));
              }

              let topLevelRuleCount = 0;
              let totalRuleCount = 0;
              let styleRuleCount = 0;
              const walkRules = (list) => {
                if (!list) return;
                for (const rule of list) {
                  totalRuleCount++;
                  if (rule.type === 1 || typeof rule.selectorText === "string") {
                    styleRuleCount++;
                  }
                  if (rule.cssRules && rule.cssRules.length > 0) {
                    walkRules(rule.cssRules);
                  }
                }
              };
              if (targetSheet) {
                const top = targetSheet.cssRules;
                topLevelRuleCount = top ? top.length : 0;
                walkRules(top);
              }

              const cwin = cdoc.defaultView;
              let visibleElementCount = 0;
              const backdropFilterViolations = [];
              if (cwin) {
                for (const el of cdoc.querySelectorAll("*")) {
                  const r = el.getBoundingClientRect();
                  if (!(r.width > 0 && r.height > 0)) continue;
                  const cs = cwin.getComputedStyle(el);
                  if (cs.display === "none" || cs.visibility === "hidden" || cs.visibility === "collapse") continue;
                  visibleElementCount++;
                  const bf = String(cs.backdropFilter || "").trim();
                  const wbf = String(cs.webkitBackdropFilter || "").trim();
                  if ((bf && bf.toLowerCase() !== "none") || (wbf && wbf.toLowerCase() !== "none")) {
                    backdropFilterViolations.push({
                      element: el.tagName.toLowerCase() + (el.id ? "#" + el.id : ""),
                      backdropFilter: bf || wbf,
                    });
                  }
                }
              }

              return JSON.stringify({
                uri: URI,
                loaded: true,
                readyState: cdoc.readyState,
                readySelectorFound: Boolean(cdoc.querySelector(READY_SEL)),
                sheetFound: Boolean(targetSheet),
                sheetHref: targetSheet?.href || null,
                sheetHrefs,
                topLevelRuleCount,
                totalRuleCount,
                styleRuleCount,
                visibleElementCount,
                backdropFilterViolations,
              });
            } finally {
              try {
                window.gBrowser.removeTab(tab);
              } catch {}
            }
          })()`,
          { awaitPromise: true }
        );
        const pageRes = JSON.parse(raw);
        results.push(pageRes);
      }

      aboutReports = results;

      for (let i = 0; i < ABOUT_PAGES.length; i++) {
        const spec = ABOUT_PAGES[i];
        const res = results[i];
        assert.equal(res.loaded, true, `[${spec.uri}] failed to load: ${res.error || 'unknown error'}`);
        assert.equal(
          res.sheetFound,
          true,
          `[${spec.uri}] did not load ${spec.expectedCss} (sheets: ${JSON.stringify(res.sheetHrefs)})`
        );
        assert.ok(
          res.styleRuleCount >= spec.minRules,
          `[${spec.uri}] expected >= ${spec.minRules} style rules in ${spec.expectedCss}, got ${res.styleRuleCount}`
        );
        assert.equal(
          res.backdropFilterViolations.length,
          0,
          `[${spec.uri}] found ${res.backdropFilterViolations.length} backdrop-filter violation(s): ${JSON.stringify(res.backdropFilterViolations)}`
        );
      }

      // 3x GC/CC ghost-window gate after closing about:* tabs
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
      assert.equal(ghostWindows, 0, `Expected 0 ghost windows after closing about:* tabs, got ${ghostWindows}`);

      return {
        pages: results.map((r) => ({
          uri: r.uri,
          sheetFound: r.sheetFound,
          sheetHref: r.sheetHref,
          styleRuleCount: r.styleRuleCount,
          totalRuleCount: r.totalRuleCount,
          visibleElementCount: r.visibleElementCount,
          backdropFilterViolations: r.backdropFilterViolations.length,
        })),
        ghostWindows,
      };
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
    checks,
    summary: {
      totalChecks: checks.length,
      passed,
      failed,
      modesSwept: modeSummaries.length,
      breezeChromeStyleRules: cssomReport?.styleRuleCount ?? null,
      breezeChromeTotalRules: cssomReport?.totalRuleCount ?? null,
      referencedBreezeIds: cssomReport?.referencedBreezeIdCount ?? null,
      orphanedSelectors: cssomReport?.orphanedSelectors?.length ?? null,
      cascadeTargetsVerified: cssomReport?.cascadeTargets?.filter(
        (t) => t.exists && t.breezeMatchedRules >= 1 && t.activePropertyCount >= 1
      ).length ?? null,
      aboutPagesChecked: aboutReports.length,
      ghostWindows,
    },
  };
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  const { jsonOut } = parseArgs(process.argv.slice(2));
  const report = await runCssHealthEval();
  const payload = `${JSON.stringify(report, null, 2)}\n`;
  if (jsonOut) {
    fs.mkdirSync(path.dirname(path.resolve(jsonOut)), { recursive: true });
    fs.writeFileSync(path.resolve(jsonOut), payload, 'utf8');
  }
  process.stdout.write(payload);
  process.exit(report.ok ? 0 : 1);
}
