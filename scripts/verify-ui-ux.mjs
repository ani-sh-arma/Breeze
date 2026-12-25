#!/usr/bin/env node
/**
 * Daily-Driver Automated UI Geometry, Interaction & Visual Screenshot Verification
 *
 * Launches the compiled Breeze Artifact Binary (falling back cleanly via launchGeckoBiDi),
 * serves a local http://127.0.0.1:0 fixture page, verifies 10 daily-driver UI/logic checks
 * plus PNG visual integrity with exact computed DOM geometry assertions and real BiDi inputs,
 * and captures inspectable chrome PNG screenshots under build/verify-gecko/ui-*.png:
 *   1.  ui-normal-sidebar-polish.png
 *   2.  ui-compact-zen-hidden.png
 *   3.  ui-compact-zen-hover-revealed.png
 *   4.  ui-floating-urlbar-suggestions.png
 *   5.  ui-floating-urlbar-after-click.png
 *   6.  ui-compact-zen-light.png
 *   7.  ui-sidebar-gear-opens-settings.png
 *   8.  ui-newtab-dark.png
 *   9.  ui-newtab-search-typing.png
 *   10. ui-newtab-light.png
 *
 * Writes structured JSON report to build/verify-gecko/ui-ux-report.json.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROJECT_ROOT } from './lib/breeze-prefs-parser.mjs';
import { launchGeckoBiDi } from './lib/gecko-bidi.mjs';
import { decodePng } from './lib/png-inspector.mjs';

const SHOTS_DIR = path.join(PROJECT_ROOT, 'build', 'verify-gecko');
const REPORT_PATH = path.join(SHOTS_DIR, 'ui-ux-report.json');
const MIN_PNG_BYTES = 10 * 1024;

function startFixtureServer() {
  const server = http.createServer((req, res) => {
    const urlPath = req.url || '/';
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    if (urlPath.startsWith('/target-suggestion')) {
      res.end(`<!doctype html><html><head><title>Breeze Target Suggestion Fixture</title></head>
        <body style="font-family:Inter,system-ui,-apple-system,sans-serif;background:#0d1117;color:#e6edf3;padding:56px 64px;max-width:740px;margin:0 auto;line-height:1.68;">
          <h1 style="margin:0 0 12px;font-size:28px;font-weight:650;">Target Suggestion Reached</h1>
          <p style="color:#c9d1d9;font-size:15px;">Deterministic history suggestion click navigation verified.</p>
        </body></html>`);
      return;
    }
    if (urlPath.startsWith('/article')) {
      res.end(`<!doctype html><html><head><title>Breeze — Calm Daily-Driver Browser</title><style>
        :root { --bg: #0d1117; --fg: #e6edf3; --muted: #8b949e; --body: #c9d1d9; --card: #161b22; --border: #30363d; }
        @media (prefers-color-scheme: light) {
          :root { --bg: #ffffff; --fg: #1f2328; --muted: #656d76; --body: #424a53; --card: #f6f8fa; --border: #d0d7de; }
        }
        body { font-family: Inter, system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--fg); padding: 56px 64px; max-width: 740px; margin: 0 auto; line-height: 1.68; }
      </style></head>
        <body>
          <div style="font-size:11px;letter-spacing:0.09em;text-transform:uppercase;color:var(--muted);margin-bottom:12px;">Breeze Browser · Phase 9 · Gecko 162</div>
          <h1 style="margin:0 0 16px;font-size:30px;font-weight:650;letter-spacing:-0.02em;">Zero Bloat, Crisp Daily-Driver Geometry</h1>
          <p style="color:var(--body);font-size:15.5px;margin:0 0 18px;">Single-toolbar vertical sidebar, true zero-strip Compact Zen auto-hide, edge hover reveal, centered floating URL modal with suggestions below, and live !bang resolution.</p>
          <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin-top:28px;">
            <div style="background:var(--card);border:1px solid var(--border);border-radius:10px;padding:14px 16px;">
              <div style="font-size:11px;color:var(--muted);margin-bottom:4px;">Sidebar Strip</div>
              <div style="font-size:20px;font-weight:600;color:#2da44e;">0 px</div>
            </div>
            <div style="background:var(--card);border:1px solid var(--border);border-radius:10px;padding:14px 16px;">
              <div style="font-size:11px;color:var(--muted);margin-bottom:4px;">!Bangs</div>
              <div style="font-size:20px;font-weight:600;color:#0969da;">50 Live</div>
            </div>
            <div style="background:var(--card);border:1px solid var(--border);border-radius:10px;padding:14px 16px;">
              <div style="font-size:11px;color:var(--muted);margin-bottom:4px;">Ghost Windows</div>
              <div style="font-size:20px;font-weight:600;color:var(--fg);">0</div>
            </div>
          </div>
        </body></html>`);
      return;
    }
    res.end('<!doctype html><html><head><title>Breeze UI Fixture</title></head><body style="background:#0d1117;color:#e6edf3;"><h1>Breeze</h1></body></html>');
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

function roundRect(r) {
  return {
    left: Math.round(r.left * 10) / 10,
    top: Math.round(r.top * 10) / 10,
    right: Math.round(r.right * 10) / 10,
    bottom: Math.round(r.bottom * 10) / 10,
    width: Math.round(r.width * 10) / 10,
    height: Math.round(r.height * 10) / 10,
  };
}

function inspectPngIntegrity(filePath) {
  assert.ok(fs.existsSync(filePath), `Expected screenshot to exist: ${filePath}`);
  const stat = fs.statSync(filePath);
  assert.ok(
    stat.size > MIN_PNG_BYTES,
    `Screenshot ${path.basename(filePath)} is too small (${stat.size} bytes <= ${MIN_PNG_BYTES})`
  );
  const decoded = decodePng(fs.readFileSync(filePath));
  const stepX = Math.max(1, Math.floor(decoded.width / 50));
  const stepY = Math.max(1, Math.floor(decoded.height / 50));
  let count = 0;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let sumSqR = 0;
  let sumSqG = 0;
  let sumSqB = 0;
  for (let y = 0; y < decoded.height; y += stepY) {
    for (let x = 0; x < decoded.width; x += stepX) {
      const idx = (y * decoded.width + x) * decoded.bpp;
      const r = decoded.pixels[idx];
      const g = decoded.pixels[idx + 1];
      const b = decoded.pixels[idx + 2];
      sumR += r;
      sumG += g;
      sumB += b;
      sumSqR += r * r;
      sumSqG += g * g;
      sumSqB += b * b;
      count++;
    }
  }
  assert.ok(count > 0, `Screenshot ${path.basename(filePath)} yielded 0 sampled pixels`);
  const varR = sumSqR / count - (sumR / count) ** 2;
  const varG = sumSqG / count - (sumG / count) ** 2;
  const varB = sumSqB / count - (sumB / count) ** 2;
  const variance = Math.round(((varR + varG + varB) / 3) * 100) / 100;
  assert.ok(
    variance >= 10,
    `Screenshot ${path.basename(filePath)} appears blank/near-uniform (pixel variance=${variance} < 10)`
  );
  return {
    file: path.relative(PROJECT_ROOT, filePath),
    bytes: stat.size,
    width: decoded.width,
    height: decoded.height,
    variance,
    samples: count,
  };
}

async function bidiClickPoint(gecko, context, x, y) {
  await gecko.send('input.performActions', {
    context,
    actions: [
      {
        type: 'pointer',
        id: 'mouse',
        parameters: { pointerType: 'mouse' },
        actions: [
          { type: 'pointerMove', x: Math.round(x), y: Math.round(y), duration: 0, origin: 'viewport' },
          { type: 'pointerDown', button: 0 },
          { type: 'pointerUp', button: 0 },
        ],
      },
    ],
  });
}

async function bidiTypeText(gecko, context, text) {
  const actions = [];
  for (const ch of text) {
    actions.push({ type: 'keyDown', value: ch });
    actions.push({ type: 'keyUp', value: ch });
  }
  await gecko.send('input.performActions', {
    context,
    actions: [{ type: 'key', id: 'keyboard', actions }],
  });
}

async function bidiPressKey(gecko, context, keyValue, { ctrl = false } = {}) {
  const actions = [];
  if (ctrl) actions.push({ type: 'keyDown', value: '\uE009' });
  actions.push({ type: 'keyDown', value: keyValue });
  actions.push({ type: 'keyUp', value: keyValue });
  if (ctrl) actions.push({ type: 'keyUp', value: '\uE009' });
  await gecko.send('input.performActions', {
    context,
    actions: [{ type: 'key', id: 'keyboard', actions }],
  });
}

async function getActiveContentContext(gecko, expectedUrlPrefix = null) {
  const tree = await gecko.send('browsingContext.getTree', {});
  const contexts = tree.contexts || [];
  if (expectedUrlPrefix) {
    const match = contexts.find((c) => typeof c.url === 'string' && c.url.startsWith(expectedUrlPrefix));
    if (match) return match.context;
  }
  return contexts[contexts.length - 1]?.context || gecko.contentContext;
}

async function waitForChromeUrl(gecko, expected, { prefix = false, timeoutMs = 5000 } = {}) {
  const raw = await gecko.chromeEval(`(async () => {
    const expected = ${JSON.stringify(expected)};
    const prefix = ${JSON.stringify(prefix)};
    const deadline = Date.now() + ${timeoutMs};
    while (Date.now() < deadline) {
      const spec = window.gBrowser?.currentURI?.spec || "";
      const busy = Boolean(window.gBrowser?.selectedTab?.hasAttribute?.("busy"));
      const matched = prefix ? spec.startsWith(expected) : spec === expected;
      if (matched && !busy) {
        return JSON.stringify({ matched: true, spec, busy });
      }
      await new Promise((r) => setTimeout(r, 40));
    }
    return JSON.stringify({
      matched: false,
      spec: window.gBrowser?.currentURI?.spec || "",
      busy: Boolean(window.gBrowser?.selectedTab?.hasAttribute?.("busy")),
    });
  })()`, { awaitPromise: true });
  return JSON.parse(raw);
}

const DISPATCH_MOVE_HELPER = `
  function dispatchMove(x, y) {
    if (typeof window.PointerEvent === "function") {
      window.dispatchEvent(new window.PointerEvent("pointermove", { bubbles: true, clientX: x, clientY: y, pointerType: "mouse" }));
    }
    window.dispatchEvent(new window.MouseEvent("mousemove", { bubbles: true, clientX: x, clientY: y }));
  }
`;

export async function runUiUxVerification() {
  const t0 = performance.now();
  const checks = [];
  const screenshots = [];
  const pngValidation = [];
  fs.mkdirSync(SHOTS_DIR, { recursive: true });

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

  async function saveShot(gecko, filename) {
    const outPath = path.join(SHOTS_DIR, filename);
    await gecko.captureScreenshot(gecko.chromeContext, outPath);
    const relPath = path.relative(PROJECT_ROOT, outPath);
    screenshots.push(relPath);
    return relPath;
  }

  const fixture = await startFixtureServer();
  const gecko = await launchGeckoBiDi({
    name: 'ui-ux-verify',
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

    // Navigate active content tab to a real local HTTP article so shield/site-card have a host
    await gecko.navigate(gecko.contentContext, `${fixture.url}/article`);

    // Ensure delayed startup has completed and Breeze chrome controllers are attached
    await gecko.chromeEval(`(async () => {
      if (window.gBrowserInit && !window.gBrowserInit.delayedStartupFinished) {
        await new Promise((resolve) => {
          const obs = {
            observe(subject) {
              if (subject !== window && subject?.wrappedJSObject !== window) return;
              try {
                Services.obs.removeObserver(obs, "browser-delayed-startup-finished");
              } catch {}
              resolve();
            },
          };
          Services.obs.addObserver(obs, "browser-delayed-startup-finished");
          setTimeout(() => {
            try {
              Services.obs.removeObserver(obs, "browser-delayed-startup-finished");
            } catch {}
            resolve();
          }, 4000);
        });
      }
      const themesMod = ChromeUtils.importESModule(${modSpec('BreezeThemes.sys.mjs')});
      const layoutMod = ChromeUtils.importESModule(${modSpec('BreezeLayout.sys.mjs')});
      const spacesMod = ChromeUtils.importESModule(${modSpec('BreezeSpaces.sys.mjs')});
      const shieldMod = ChromeUtils.importESModule(${modSpec('BreezeShield.sys.mjs')});
      const aboutMod = ChromeUtils.importESModule(${modSpec('BreezeAbout.sys.mjs')});
      aboutMod.registerAboutPages?.();
      themesMod.attachThemeController(window);
      layoutMod.attachLayoutController(window);
      spacesMod.attachSpacesController(window);
      shieldMod.attachShieldController(window);
      Services.prefs.setStringPref("breeze.theme.look", "dark");
      themesMod.applyThemeToWindow(window, { themeId: "github", look: "dark" });
      await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(() => setTimeout(r, 150))));
      return true;
    })()`, { awaitPromise: true });

    // Check 1 — Normal Vertical Sidebar Single-Toolbar & Spacing Geometry
    await runCheck('Check 1: Normal vertical sidebar single-toolbar & spacing geometry', async () => {
      const raw = await gecko.chromeEval(`(async () => {
        const layoutMod = ChromeUtils.importESModule(${modSpec('BreezeLayout.sys.mjs')});
        Services.prefs.setBoolPref("sidebar.verticalTabs", true);
        Services.prefs.setBoolPref("breeze.ui.sidebarUrlBar", true);
        Services.prefs.setBoolPref("breeze.ui.compactToolbar", false);
        Services.prefs.setStringPref("sidebar.visibility", "always-show");
        layoutMod.syncLayoutAttributes(window);
        if (typeof layoutMod.hideFloatingSidebar === "function") {
          layoutMod.hideFloatingSidebar(window, { immediate: true });
        }
        await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(() => setTimeout(r, 150))));

        const doc = window.document;
        const rectOf = (el) => {
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
        };
        const sidebar = doc.getElementById("sidebar-container");
        const urlBar = doc.getElementById("breeze-sidebar-urlbar");
        const toolbox = doc.getElementById("navigator-toolbox");
        const pinned = doc.getElementById("pinned-tabs-container");
        const header = doc.getElementById("breeze-space-header");
        const dock = doc.getElementById("breeze-space-dock");

        const sbStyle = sidebar ? window.getComputedStyle(sidebar) : null;
        const sidebarMain = doc.querySelector("sidebar-main");
        const overflowBtn = sidebarMain?.shadowRoot?.querySelector("moz-button.more-tools-button") || null;
        const overflowBtnVisible = (() => {
          if (!overflowBtn) return false;
          const r = overflowBtn.getBoundingClientRect();
          const cs = window.getComputedStyle(overflowBtn);
          return !overflowBtn.hidden && r.width > 0 && r.height > 0 && cs.display !== "none" && cs.visibility !== "hidden";
        })();
        return JSON.stringify({
          sidebarFound: Boolean(sidebar),
          urlBarFound: Boolean(urlBar),
          urlBarInSidebar: Boolean(sidebar && urlBar && sidebar.contains(urlBar)),
          toolboxFound: Boolean(toolbox),
          pinnedFound: Boolean(pinned),
          pinnedTabCount: pinned ? pinned.querySelectorAll("tab").length : 0,
          headerFound: Boolean(header),
          dockFound: Boolean(dock),
          overflowBtnVisible,
          sbRect: rectOf(sidebar),
          urlBarRect: rectOf(urlBar),
          toolboxRect: rectOf(toolbox),
          pinnedRect: rectOf(pinned),
          headerRect: rectOf(header),
          dockRect: rectOf(dock),
          backdropFilter: sbStyle ? (sbStyle.backdropFilter || "") : "",
        });
      })()`, { awaitPromise: true });

      const data = JSON.parse(raw);
      assert.ok(data.sidebarFound, '#sidebar-container must exist');
      assert.ok(data.urlBarFound, '#breeze-sidebar-urlbar must exist');
      assert.ok(data.urlBarInSidebar, '#breeze-sidebar-urlbar must be mounted inside #sidebar-container');
      assert.ok(data.toolboxFound, '#navigator-toolbox must exist');
      assert.ok(data.headerFound, '#breeze-space-header must exist');
      assert.ok(data.dockFound, '#breeze-space-dock must exist');
      assert.equal(
        data.overflowBtnVisible,
        false,
        'Expected NO stray >> overflow chevron in docked sidebar-main shadow DOM'
      );

      assert.ok(
        data.urlBarRect.width >= 150,
        `Expected #breeze-sidebar-urlbar width >= 150, got ${data.urlBarRect.width}`
      );
      assert.ok(
        data.urlBarRect.left >= data.sbRect.left - 1 && data.urlBarRect.right <= data.sbRect.right + 1,
        `Expected #breeze-sidebar-urlbar (${JSON.stringify(roundRect(data.urlBarRect))}) inside #sidebar-container (${JSON.stringify(roundRect(data.sbRect))})`
      );
      assert.ok(
        data.toolboxRect.height <= 2,
        `Expected #navigator-toolbox height <= 2 (no redundant top toolbar), got ${data.toolboxRect.height}`
      );
      if (data.pinnedFound && data.pinnedTabCount === 0) {
        assert.ok(
          data.pinnedRect.height <= 2,
          `Expected empty #pinned-tabs-container height <= 2 (zero gap bug), got ${data.pinnedRect.height}`
        );
      }
      assert.ok(
        data.urlBarRect.bottom <= data.headerRect.top + 1,
        `Vertical overlap between #breeze-sidebar-urlbar (bottom=${data.urlBarRect.bottom}) and #breeze-space-header (top=${data.headerRect.top})`
      );
      assert.ok(
        data.headerRect.bottom <= data.dockRect.top + 1,
        `Vertical overlap between #breeze-space-header (bottom=${data.headerRect.bottom}) and #breeze-space-dock (top=${data.dockRect.top})`
      );
      assert.ok(
        data.backdropFilter === 'none' || data.backdropFilter === '',
        `Anti-Zen violation: #sidebar-container backdropFilter must be "none" or empty, got ${JSON.stringify(data.backdropFilter)}`
      );

      const screenshot = await saveShot(gecko, 'ui-normal-sidebar-polish.png');
      return {
        screenshot,
        sbRect: roundRect(data.sbRect),
        urlBarRect: roundRect(data.urlBarRect),
        toolboxHeight: Math.round(data.toolboxRect.height * 10) / 10,
        pinnedTabCount: data.pinnedTabCount,
        pinnedHeight: data.pinnedRect ? Math.round(data.pinnedRect.height * 10) / 10 : null,
        headerRect: roundRect(data.headerRect),
        dockRect: roundRect(data.dockRect),
        backdropFilter: data.backdropFilter,
      };
    });

    // Check 2 — Compact Zen True Zero-Strip Check
    await runCheck('Check 2: Compact Zen true zero-strip check', async () => {
      const raw = await gecko.chromeEval(`(async () => {
        const layoutMod = ChromeUtils.importESModule(${modSpec('BreezeLayout.sys.mjs')});
        Services.prefs.setBoolPref("breeze.ui.compactToolbar", true);
        Services.prefs.setStringPref("sidebar.visibility", "expand-on-hover");
        Services.prefs.setBoolPref("breeze.ui.sidebarUrlBar", true);
        layoutMod.syncLayoutAttributes(window);
        layoutMod.hideFloatingSidebar(window, { immediate: true });
        await new Promise((r) => window.requestAnimationFrame(() => setTimeout(r, 180)));

        const root = window.document.documentElement;
        const sb = window.document.getElementById("sidebar-container");
        const panels = window.document.getElementById("tabbrowser-tabpanels");
        const sbRect = sb ? sb.getBoundingClientRect() : null;
        const panelsRect = panels ? panels.getBoundingClientRect() : null;
        const sbOpacity = sb ? window.getComputedStyle(sb).opacity : "";
        return JSON.stringify({
          floatingAttr: root.getAttribute("breeze-floating-sidebar"),
          revealedAttr: root.getAttribute("breeze-sidebar-revealed"),
          sbFound: Boolean(sb),
          panelsFound: Boolean(panels),
          sbOpacity,
          sbRect: sbRect ? { left: sbRect.left, top: sbRect.top, right: sbRect.right, bottom: sbRect.bottom, width: sbRect.width, height: sbRect.height } : null,
          panelsRect: panelsRect ? { left: panelsRect.left, top: panelsRect.top, right: panelsRect.right, bottom: panelsRect.bottom, width: panelsRect.width, height: panelsRect.height } : null,
        });
      })()`, { awaitPromise: true });

      const data = JSON.parse(raw);
      assert.ok(data.sbFound, '#sidebar-container must exist');
      assert.ok(data.panelsFound, '#tabbrowser-tabpanels must exist');
      assert.equal(
        data.floatingAttr,
        'true',
        `Expected breeze-floating-sidebar="true", got ${JSON.stringify(data.floatingAttr)}`
      );
      assert.notEqual(
        data.revealedAttr,
        'true',
        `Expected breeze-sidebar-revealed !== "true" when hidden, got ${JSON.stringify(data.revealedAttr)}`
      );
      const zeroStrip = data.sbRect.right <= 2 || data.sbOpacity === '0' || data.sbRect.width === 0;
      assert.ok(
        zeroStrip,
        `Expected zero visible sidebar strip when hidden, got sbRect=${JSON.stringify(roundRect(data.sbRect))} opacity=${JSON.stringify(data.sbOpacity)}`
      );
      assert.ok(
        data.panelsRect.left <= 2 && data.panelsRect.top <= 2,
        `Expected #tabbrowser-tabpanels at viewport edges (left<=2, top<=2), got ${JSON.stringify(roundRect(data.panelsRect))}`
      );

      const screenshot = await saveShot(gecko, 'ui-compact-zen-hidden.png');
      return {
        screenshot,
        floatingAttr: data.floatingAttr,
        revealedAttr: data.revealedAttr,
        sbOpacity: data.sbOpacity,
        sbRect: roundRect(data.sbRect),
        panelsRect: roundRect(data.panelsRect),
      };
    });

    // Check 3 — Edge-Trigger Hover Reveal at clientX = 0 & Auto-Hide
    await runCheck('Check 3: Edge-trigger hover reveal at clientX=0 & auto-hide', async () => {
      const revealRaw = await gecko.chromeEval(`(async () => {
        ${DISPATCH_MOVE_HELPER}
        const edge = window.document.getElementById("breeze-sidebar-hover-edge");
        const edgeRect = edge ? edge.getBoundingClientRect() : null;
        dispatchMove(0, 220);
        await new Promise((r) => window.requestAnimationFrame(() => setTimeout(r, 260)));

        const root = window.document.documentElement;
        const sb = window.document.getElementById("sidebar-container");
        const sbRect = sb ? sb.getBoundingClientRect() : null;
        const sbOpacity = sb ? window.getComputedStyle(sb).opacity : "";
        return JSON.stringify({
          edgeFound: Boolean(edge),
          edgeRect: edgeRect ? { left: edgeRect.left, top: edgeRect.top, right: edgeRect.right, bottom: edgeRect.bottom, width: edgeRect.width, height: edgeRect.height } : null,
          revealedAttr: root.getAttribute("breeze-sidebar-revealed"),
          sbOpacity,
          sbRect: sbRect ? { left: sbRect.left, top: sbRect.top, right: sbRect.right, bottom: sbRect.bottom, width: sbRect.width, height: sbRect.height } : null,
        });
      })()`, { awaitPromise: true });

      const reveal = JSON.parse(revealRaw);
      assert.ok(reveal.edgeFound, '#breeze-sidebar-hover-edge must exist');
      assert.ok(
        reveal.edgeRect.left <= 1 && reveal.edgeRect.width >= 3 && reveal.edgeRect.width <= 6,
        `Expected #breeze-sidebar-hover-edge at left<=1 with non-blocking width 3..6px, got ${JSON.stringify(roundRect(reveal.edgeRect))}`
      );
      assert.equal(
        reveal.revealedAttr,
        'true',
        `Expected breeze-sidebar-revealed="true" after clientX=0 pointermove/mousemove, got ${JSON.stringify(reveal.revealedAttr)}`
      );
      assert.ok(
        reveal.sbRect.left >= -2 && reveal.sbRect.right >= 180,
        `Expected revealed #sidebar-container left>=-2 and right>=180, got ${JSON.stringify(roundRect(reveal.sbRect))}`
      );
      assert.equal(
        reveal.sbOpacity,
        '1',
        `Expected revealed #sidebar-container opacity === "1", got ${JSON.stringify(reveal.sbOpacity)}`
      );

      const screenshot = await saveShot(gecko, 'ui-compact-zen-hover-revealed.png');

      const hideRaw = await gecko.chromeEval(`(async () => {
        ${DISPATCH_MOVE_HELPER}
        dispatchMove(700, 220);
        await new Promise((r) => setTimeout(r, 350));
        return JSON.stringify({
          revealedAttr: window.document.documentElement.getAttribute("breeze-sidebar-revealed"),
        });
      })()`, { awaitPromise: true });

      const hide = JSON.parse(hideRaw);
      assert.notEqual(
        hide.revealedAttr,
        'true',
        `Expected breeze-sidebar-revealed !== "true" after moving pointer to clientX=700, got ${JSON.stringify(hide.revealedAttr)}`
      );

      return {
        screenshot,
        edgeRect: roundRect(reveal.edgeRect),
        revealedSbRect: roundRect(reveal.sbRect),
        revealedOpacity: reveal.sbOpacity,
        afterHideAttr: hide.revealedAttr,
      };
    });

    // Check 4 — Floating #urlbar Single-Frame Seam Audit, Real .urlbarView-row Click & Enter Submit
    await runCheck('Check 4: Floating #urlbar seam audit, real .urlbarView-row click & Enter submit', async () => {
      const suggestionUrl = `${fixture.url}/target-suggestion`;
      const enterUrl = `${fixture.url}/article?submitted=enter`;

      try {
        // Visit /target-suggestion once and deterministically ensure it exists in Places history
        await gecko.navigate(gecko.contentContext, suggestionUrl);
        await gecko.chromeEval(`(async () => {
          try {
            const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
            await PlacesUtils.history.insert({
              url: ${JSON.stringify(suggestionUrl)},
              title: "Breeze Target Suggestion Fixture",
              visits: [{ date: new Date() }],
            });
          } catch {}
          return true;
        })()`, { awaitPromise: true });
        await gecko.navigate(gecko.contentContext, `${fixture.url}/article`);

        const raw = await gecko.chromeEval(`(async () => {
          ${DISPATCH_MOVE_HELPER}
          dispatchMove(0, 220);
          await new Promise((r) => window.requestAnimationFrame(() => setTimeout(r, 150)));

          const trigger = window.document.getElementById("breeze-sidebar-url-trigger");
          if (!trigger) {
            return JSON.stringify({ error: "Missing #breeze-sidebar-url-trigger" });
          }
          trigger.click();
          await new Promise((r) => window.requestAnimationFrame(() => setTimeout(r, 120)));

          const root = window.document.documentElement;
          const floatingAttr = root.getAttribute("breeze-floating-urlbar");
          const sidebarUrlbarAttr = root.getAttribute("breeze-sidebar-urlbar");
          const urlbar = window.document.getElementById("urlbar");
          const bgEl = urlbar?.querySelector(".urlbar-background") || null;
          const inputContainer = window.document.getElementById("urlbar-input-container") || urlbar?.querySelector(".urlbar-input-container") || null;
          const inputEl = window.gURLBar?.inputField || window.document.getElementById("urlbar-input") || urlbar;
          const rect = urlbar ? urlbar.getBoundingClientRect() : null;

          if (window.gURLBar) {
            window.gURLBar.value = "target-suggestion";
            window.gURLBar.inputField?.dispatchEvent(new window.Event("input", { bubbles: true }));
            window.gURLBar.startQuery({ searchString: "target-suggestion", allowAutofill: false });
          }

          const deadline = Date.now() + 1500;
          let finalView = null;
          let viewRect = null;
          let rowCount = 0;
          let targetRowRect = null;
          while (Date.now() < deadline) {
            finalView = urlbar?.querySelector(".urlbarView") || window.document.querySelector(".urlbarView");
            if (finalView) {
              viewRect = finalView.getBoundingClientRect();
              const rows = Array.from(finalView.querySelectorAll(".urlbarView-row"));
              rowCount = rows.length;
              const matchRow = rows.find((row) => {
                const urlText = (row.querySelector(".urlbarView-url")?.textContent || "").toLowerCase();
                const fullText = (row.textContent || "").toLowerCase();
                return urlText.includes("/target-suggestion") || (fullText.includes("breeze target suggestion") && urlText.includes("127.0.0.1"));
              });
              if (matchRow && viewRect.height >= 30) {
                const mr = matchRow.getBoundingClientRect();
                if (mr.width > 20 && mr.height > 12) {
                  targetRowRect = { left: mr.left, top: mr.top, right: mr.right, bottom: mr.bottom, width: mr.width, height: mr.height };
                  break;
                }
              }
            }
            await new Promise((r) => setTimeout(r, 40));
          }
          await new Promise((r) => window.requestAnimationFrame(() => r()));

          const toObj = (r) => r ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height } : null;
          const bgRect = bgEl ? bgEl.getBoundingClientRect() : null;
          const finalViewRect = finalView ? finalView.getBoundingClientRect() : viewRect;
          const finalInputRect = (inputContainer || inputEl || urlbar)?.getBoundingClientRect() || rect;

          const viewBgEl = urlbar?.querySelector(".urlbarView-background") || window.document.querySelector(".urlbarView-background");
          const shieldInUrlbar = urlbar?.querySelector("#breeze-shield-indicator") || null;

          const bgCs = bgEl ? window.getComputedStyle(bgEl) : null;
          const inputCs = inputContainer ? window.getComputedStyle(inputContainer) : null;
          const viewBgCs = viewBgEl ? window.getComputedStyle(viewBgEl) : null;
          const shieldCs = shieldInUrlbar ? window.getComputedStyle(shieldInUrlbar) : null;
          const shieldRect = shieldInUrlbar ? shieldInUrlbar.getBoundingClientRect() : null;

          return JSON.stringify({
            floatingAttr,
            sidebarUrlbarAttr,
            innerWidth: window.innerWidth,
            innerHeight: window.innerHeight,
            urlbarRect: toObj(rect),
            bgRect: toObj(bgRect),
            inputRect: toObj(finalInputRect),
            viewFound: Boolean(finalView),
            viewRect: toObj(finalViewRect),
            rowCount,
            targetRowRect,
            seam: {
              viewBgHidden: !viewBgEl || viewBgCs.display === "none" || viewBgCs.visibility === "hidden",
              viewBgDisplay: viewBgCs ? viewBgCs.display : null,
              inputBorderTopWidth: inputCs ? parseFloat(inputCs.borderTopWidth) : null,
              inputBorderBottomLeftRadius: inputCs ? parseFloat(inputCs.borderBottomLeftRadius) : null,
              bgBorderBottomLeftRadius: bgCs ? parseFloat(bgCs.borderBottomLeftRadius) : null,
              bgBorderBottomRightRadius: bgCs ? parseFloat(bgCs.borderBottomRightRadius) : null,
              bgBorderBottomWidth: bgCs ? parseFloat(bgCs.borderBottomWidth) : null,
              bgOutlineStyle: bgCs ? bgCs.outlineStyle : null,
              bgOutlineWidth: bgCs ? parseFloat(bgCs.outlineWidth) : null,
              shieldInUrlbarHidden:
                !shieldInUrlbar ||
                shieldCs.display === "none" ||
                shieldCs.visibility === "hidden" ||
                shieldRect.width === 0 ||
                shieldRect.height === 0,
            },
          });
        })()`, { awaitPromise: true });

        const data = JSON.parse(raw);
        assert.ok(!data.error, data.error);
        assert.equal(
          data.floatingAttr,
          'true',
          `Expected breeze-floating-urlbar="true" after trigger click, got ${JSON.stringify(data.floatingAttr)}`
        );
        const centerX = (data.urlbarRect.left + data.urlbarRect.right) / 2;
        const centerOffset = Math.abs(centerX - data.innerWidth / 2);
        assert.ok(
          centerOffset <= 36,
          `Expected floating #urlbar horizontally centered (offset<=36px), got offset=${centerOffset.toFixed(1)}px (${JSON.stringify(roundRect(data.urlbarRect))} in ${data.innerWidth}px)`
        );
        assert.ok(
          data.urlbarRect.top >= 40 && data.urlbarRect.top <= data.innerHeight * 0.42,
          `Expected floating #urlbar top in [40, ${Math.round(data.innerHeight * 0.42)}], got ${data.urlbarRect.top}`
        );
        assert.ok(data.viewFound && data.viewRect, '.urlbarView must exist');
        assert.ok(
          data.viewRect.height >= 30 && data.rowCount >= 1,
          `Expected .urlbarView height >= 30 and rowCount >= 1 after query, got height=${data.viewRect.height} rows=${data.rowCount}`
        );
        assert.ok(
          data.viewRect.top >= data.inputRect.bottom - 8,
          `Expected .urlbarView directly below URL bar (viewTop=${data.viewRect.top} >= inputBottom-8=${data.inputRect.bottom - 8})`
        );

        // Single-frame / zero double-rounded seam assertions
        assert.equal(
          data.seam.viewBgHidden,
          true,
          `Expected .urlbarView-background hidden when floating, got display=${data.seam.viewBgDisplay}`
        );
        assert.equal(
          data.seam.inputBorderTopWidth,
          0,
          `Expected .urlbar-input-container borderTopWidth === 0, got ${data.seam.inputBorderTopWidth}`
        );
        assert.equal(
          data.seam.inputBorderBottomLeftRadius,
          0,
          `Expected .urlbar-input-container borderBottomLeftRadius === 0, got ${data.seam.inputBorderBottomLeftRadius}`
        );
        assert.equal(
          data.seam.bgBorderBottomLeftRadius,
          0,
          `Expected .urlbar-background borderBottomLeftRadius === 0, got ${data.seam.bgBorderBottomLeftRadius}`
        );
        assert.equal(
          data.seam.bgBorderBottomRightRadius,
          0,
          `Expected .urlbar-background borderBottomRightRadius === 0, got ${data.seam.bgBorderBottomRightRadius}`
        );
        assert.equal(
          data.seam.bgBorderBottomWidth,
          0,
          `Expected .urlbar-background borderBottomWidth === 0, got ${data.seam.bgBorderBottomWidth}`
        );
        assert.ok(
          data.seam.bgOutlineStyle === 'none' || data.seam.bgOutlineWidth === 0,
          `Expected .urlbar-background outline none/0, got style=${data.seam.bgOutlineStyle} width=${data.seam.bgOutlineWidth}`
        );
        assert.ok(data.bgRect, '.urlbar-background rect must exist');
        assert.ok(
          Math.abs(data.viewRect.left - data.bgRect.left) <= 2 &&
            Math.abs(data.viewRect.right - data.bgRect.right) <= 2,
          `Expected .urlbarView horizontally aligned with .urlbar-background (view=${JSON.stringify(roundRect(data.viewRect))}, bg=${JSON.stringify(roundRect(data.bgRect))})`
        );
        if (data.sidebarUrlbarAttr === 'true') {
          assert.equal(
            data.seam.shieldInUrlbarHidden,
            true,
            'Expected #urlbar #breeze-shield-indicator hidden when breeze-sidebar-urlbar="true"'
          );
        }

        const suggestionsShot = await saveShot(gecko, 'ui-floating-urlbar-suggestions.png');

        // Re-read live row rect right after screenshot (network search suggestions can shift rows)
        const freshRowRectRaw = await gecko.chromeEval(`(() => {
          const rows = Array.from(window.document.querySelectorAll("#urlbar .urlbarView-row"));
          const hit = rows.find((r) => (r.textContent || "").includes("Breeze Target Suggestion Fixture")) ||
            rows.find((r) => (r.textContent || "").includes("target-suggestion") && !r.hasAttribute("type-search"));
          if (!hit) return null;
          const b = hit.getBoundingClientRect();
          return JSON.stringify({ left: b.left, top: b.top, right: b.right, bottom: b.bottom });
        })()`);
        const liveTargetRect = freshRowRectRaw ? JSON.parse(freshRowRectRaw) : data.targetRowRect;

        // Real .urlbarView-row suggestion click journey via BiDi pointer actions (NOT row.click())
        assert.ok(
          liveTargetRect,
          `Expected a .urlbarView-row matching "target-suggestion" (rowCount=${data.rowCount})`
        );
        const rowCx = (liveTargetRect.left + liveTargetRect.right) / 2;
        const rowCy = (liveTargetRect.top + liveTargetRect.bottom) / 2;
        await bidiClickPoint(gecko, gecko.chromeContext, rowCx, rowCy);

        const navAfterClick = await waitForChromeUrl(gecko, suggestionUrl, { timeoutMs: 5000 });
        assert.equal(
          navAfterClick.matched,
          true,
          `Real pointer click on .urlbarView-row must navigate to ${suggestionUrl}, got ${navAfterClick.spec}`
        );

        const postClickState = JSON.parse(await gecko.chromeEval(`(async () => {
          const deadline = Date.now() + 2500;
          while (Date.now() < deadline) {
            const tab = window.gBrowser.selectedTab;
            if (!tab?.hasAttribute("busy") && !tab?.hasAttribute("progress")) break;
            await new Promise((r) => setTimeout(r, 40));
          }
          await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(() => setTimeout(r, 220))));
          return JSON.stringify({
            floatingAttr: window.document.documentElement.getAttribute("breeze-floating-urlbar"),
            backdropExists: Boolean(window.document.getElementById("breeze-floating-urlbar-backdrop")),
            sidebarLabel: (window.document.getElementById("breeze-sidebar-url-label")?.textContent || "").trim(),
          });
        })()`, { awaitPromise: true }));

        assert.notEqual(
          postClickState.floatingAttr,
          'true',
          `Expected breeze-floating-urlbar dismissed after row click, got ${JSON.stringify(postClickState.floatingAttr)}`
        );
        assert.equal(
          postClickState.backdropExists,
          false,
          'Expected #breeze-floating-urlbar-backdrop removed after row click'
        );
        assert.ok(
          postClickState.sidebarLabel.length > 0 &&
            postClickState.sidebarLabel !== 'Search or enter address',
          `Expected #breeze-sidebar-url-label updated after navigation, got ${JSON.stringify(postClickState.sidebarLabel)}`
        );

        const afterClickShot = await saveShot(gecko, 'ui-floating-urlbar-after-click.png');

        // URL Enter submission journey
        await gecko.chromeEval(`(async () => {
          ${DISPATCH_MOVE_HELPER}
          dispatchMove(0, 220);
          await new Promise((r) => window.requestAnimationFrame(() => setTimeout(r, 150)));
          const trigger = window.document.getElementById("breeze-sidebar-url-trigger");
          if (trigger) trigger.click();
          await new Promise((r) => window.requestAnimationFrame(() => setTimeout(r, 120)));
          if (window.gURLBar) {
            window.gURLBar.focus();
            window.gURLBar.value = ${JSON.stringify(enterUrl)};
            window.gURLBar.inputField?.dispatchEvent(new window.Event("input", { bubbles: true }));
          }
          await new Promise((r) => window.requestAnimationFrame(() => setTimeout(r, 60)));
          return true;
        })()`, { awaitPromise: true });

        await bidiPressKey(gecko, gecko.chromeContext, '\uE007');
        const navAfterEnter = await waitForChromeUrl(gecko, enterUrl, { timeoutMs: 5000 });
        assert.equal(
          navAfterEnter.matched,
          true,
          `Real Enter submission must navigate to ${enterUrl}, got ${navAfterEnter.spec}`
        );

        const postEnterState = JSON.parse(await gecko.chromeEval(`(async () => {
          await new Promise((r) => setTimeout(r, 100));
          return JSON.stringify({
            floatingAttr: window.document.documentElement.getAttribute("breeze-floating-urlbar"),
            backdropExists: Boolean(window.document.getElementById("breeze-floating-urlbar-backdrop")),
          });
        })()`, { awaitPromise: true }));

        assert.notEqual(
          postEnterState.floatingAttr,
          'true',
          `Expected breeze-floating-urlbar dismissed after Enter submit, got ${JSON.stringify(postEnterState.floatingAttr)}`
        );
        assert.equal(
          postEnterState.backdropExists,
          false,
          'Expected #breeze-floating-urlbar-backdrop removed after Enter submit'
        );

        return {
          suggestionsShot,
          afterClickShot,
          centerOffsetPx: Math.round(centerOffset * 10) / 10,
          urlbarRect: roundRect(data.urlbarRect),
          bgRect: roundRect(data.bgRect),
          viewRect: roundRect(data.viewRect),
          rowCount: data.rowCount,
          seam: data.seam,
          rowClickSpec: navAfterClick.spec,
          sidebarLabelAfterClick: postClickState.sidebarLabel,
          enterSubmitSpec: navAfterEnter.spec,
        };
      } finally {
        await gecko.chromeEval(`(() => {
          const layoutMod = ChromeUtils.importESModule(${modSpec('BreezeLayout.sys.mjs')});
          layoutMod.closeFloatingUrlBar?.(window);
          return true;
        })()`).catch(() => {});
      }
    });

    // Check 5 — Top 50 !Bangs Live URL Bar Badge & Resolution
    await runCheck('Check 5: Top 50 !Bangs live URL bar badge & resolution', async () => {
      try {
        const raw = await gecko.chromeEval(`(async () => {
          const bangsMod = ChromeUtils.importESModule(${modSpec('BreezeBangs.sys.mjs')});
          const layoutMod = ChromeUtils.importESModule(${modSpec('BreezeLayout.sys.mjs')});

          const count = bangsMod.BREEZE_BANGS.length;
          const yt = bangsMod.parseBangQuery("!yt lofi beats");
          const g = bangsMod.parseBangQuery("rust traits !g");
          const gh = bangsMod.parseBangQuery("!gh");

          layoutMod.openFloatingUrlBar(window);
          await new Promise((r) => window.requestAnimationFrame(() => setTimeout(r, 80)));
          const input = window.gURLBar.inputField;
          input.value = "!yt lofi";
          input.dispatchEvent(new window.Event("input", { bubbles: true }));
          await new Promise((r) => window.requestAnimationFrame(() => setTimeout(r, 80)));

          const badge = window.document.getElementById("breeze-urlbar-bang-badge");
          return JSON.stringify({
            count,
            ytUrl: yt?.url || null,
            gUrl: g?.url || null,
            ghUrl: gh?.url || null,
            badgeFound: Boolean(badge),
            badgeHidden: badge ? Boolean(badge.hidden) : true,
            badgeText: badge ? (badge.textContent || "").trim() : "",
          });
        })()`, { awaitPromise: true });

        const data = JSON.parse(raw);
        assert.equal(data.count, 50, `Expected BREEZE_BANGS.length === 50, got ${data.count}`);
        assert.ok(
          data.ytUrl && data.ytUrl.startsWith('https://www.youtube.com/results?search_query='),
          `Unexpected !yt resolution: ${JSON.stringify(data.ytUrl)}`
        );
        assert.ok(
          data.gUrl && data.gUrl.startsWith('https://www.google.com/search?q='),
          `Unexpected !g resolution: ${JSON.stringify(data.gUrl)}`
        );
        assert.equal(
          data.ghUrl,
          'https://github.com/',
          `Unexpected !gh resolution: ${JSON.stringify(data.ghUrl)}`
        );
        assert.ok(data.badgeFound, '#breeze-urlbar-bang-badge must exist');
        assert.equal(data.badgeHidden, false, 'Expected #breeze-urlbar-bang-badge to be visible for "!yt lofi"');
        assert.ok(
          data.badgeText.includes('YouTube'),
          `Expected #breeze-urlbar-bang-badge text to include "YouTube", got ${JSON.stringify(data.badgeText)}`
        );

        return data;
      } finally {
        await gecko.chromeEval(`(() => {
          const layoutMod = ChromeUtils.importESModule(${modSpec('BreezeLayout.sys.mjs')});
          layoutMod.closeFloatingUrlBar?.(window);
          return true;
        })()`).catch(() => {});
      }
    });

    // Check 6 — Daily-Driver Interactive Controls & Light Theme Visual Check
    await runCheck('Check 6: Daily-driver shield site card & light theme visual check', async () => {
      try {
        const cardRaw = await gecko.chromeEval(`(async () => {
          ${DISPATCH_MOVE_HELPER}
          const siteCardMod = ChromeUtils.importESModule(${modSpec('BreezeSiteCard.sys.mjs')});
          dispatchMove(0, 220);
          await new Promise((r) => window.requestAnimationFrame(() => setTimeout(r, 180)));

          const shieldBtn = window.document.getElementById("breeze-sb-shield");
          if (!shieldBtn) {
            return JSON.stringify({ error: "Missing #breeze-sb-shield" });
          }
          shieldBtn.click();
          await new Promise((r) => window.requestAnimationFrame(() => setTimeout(r, 150)));

          const card = window.document.getElementById("breeze-site-card");
          const cardRect = card ? card.getBoundingClientRect() : null;
          const isOpen = siteCardMod.isSiteCardOpen(window);
          siteCardMod.closeSiteCard(window);

          return JSON.stringify({
            isOpen,
            cardFound: Boolean(card),
            innerWidth: window.innerWidth,
            innerHeight: window.innerHeight,
            cardRect: cardRect ? { left: cardRect.left, top: cardRect.top, right: cardRect.right, bottom: cardRect.bottom, width: cardRect.width, height: cardRect.height } : null,
          });
        })()`, { awaitPromise: true });

        const card = JSON.parse(cardRaw);
        assert.ok(!card.error, card.error);
        assert.ok(card.cardFound, '#breeze-site-card must exist after clicking #breeze-sb-shield');
        assert.equal(card.isOpen, true, 'Expected BreezeSiteCard to be open after clicking #breeze-sb-shield');
        assert.ok(
          card.cardRect.right <= card.innerWidth + 2 &&
            card.cardRect.bottom <= card.innerHeight + 2 &&
            card.cardRect.width > 200,
          `Expected #breeze-site-card inside viewport bounds with width>200, got ${JSON.stringify(roundRect(card.cardRect))} in ${card.innerWidth}x${card.innerHeight}`
        );

        // Switch to light theme, reveal sidebar, capture screenshot
        const lookAttr = await gecko.chromeEval(`(async () => {
          ${DISPATCH_MOVE_HELPER}
          Services.prefs.setStringPref("breeze.theme.look", "light");
          await new Promise((r) => window.requestAnimationFrame(() => setTimeout(r, 180)));
          dispatchMove(0, 220);
          await new Promise((r) => window.requestAnimationFrame(() => setTimeout(r, 180)));
          return window.document.documentElement.getAttribute("breeze-look");
        })()`, { awaitPromise: true });

        const screenshot = await saveShot(gecko, 'ui-compact-zen-light.png');
        return {
          screenshot,
          cardRect: roundRect(card.cardRect),
          lookAttr,
        };
      } finally {
        await gecko.chromeEval(`(async () => {
          const siteCardMod = ChromeUtils.importESModule(${modSpec('BreezeSiteCard.sys.mjs')});
          siteCardMod.closeSiteCard?.(window);
          Services.prefs.setStringPref("breeze.theme.look", "dark");
          await new Promise((r) => setTimeout(r, 120));
          return true;
        })()`, { awaitPromise: true }).catch(() => {});
      }
    });

    // Check 8 — Single Settings Gear & Unified about:breeze Journey
    await runCheck('Check 8: Single settings gear & unified about:breeze journey', async () => {
      const baseTabCount = await gecko.chromeEval('window.gBrowser.tabs.length');

      try {
        // Show normal sidebar so both native shadowRoot gear and Breeze dock gear can be measured accurately
        const gearData = JSON.parse(await gecko.chromeEval(`(async () => {
          const layoutMod = ChromeUtils.importESModule(${modSpec('BreezeLayout.sys.mjs')});
          Services.prefs.setBoolPref("breeze.ui.compactToolbar", false);
          Services.prefs.setStringPref("sidebar.visibility", "always-show");
          layoutMod.syncLayoutAttributes(window);
          await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(() => setTimeout(r, 150))));

          const isHidden = (el) => {
            if (!el) return true;
            const cs = window.getComputedStyle(el);
            const r = el.getBoundingClientRect();
            return Boolean(el.hidden) || r.width === 0 || r.height === 0 || cs.display === "none" || cs.visibility === "hidden";
          };

          const sidebarMain = window.document.querySelector("sidebar-main");
          const shadowRootExists = Boolean(sidebarMain && sidebarMain.shadowRoot);
          const nativeGear = shadowRootExists
            ? sidebarMain.shadowRoot.querySelector('moz-button[view="viewCustomizeSidebar"]')
            : null;
          const nativeGearHidden = isHidden(nativeGear);

          const dockGear = window.document.querySelector('#breeze-space-dock [data-action="open-settings"]');
          if (!dockGear) {
            return JSON.stringify({ shadowRootExists, nativeGearHidden, dockGearFound: false });
          }
          dockGear.click();
          return JSON.stringify({
            shadowRootExists,
            nativeGearFound: Boolean(nativeGear),
            nativeGearHidden,
            dockGearFound: true,
          });
        })()`, { awaitPromise: true }));

        assert.equal(gearData.shadowRootExists, true, 'sidebar-main.shadowRoot must exist');
        assert.equal(
          gearData.nativeGearHidden,
          true,
          'Native moz-button[view="viewCustomizeSidebar"] inside sidebar-main.shadowRoot must not be visible'
        );
        assert.equal(gearData.dockGearFound, true, '#breeze-space-dock [data-action="open-settings"] must exist');

        const loaded = await waitForChromeUrl(gecko, 'about:breeze', { prefix: true, timeoutMs: 6000 });
        assert.equal(
          loaded.matched,
          true,
          `Expected dock gear to open about:breeze, got ${loaded.spec}`
        );
        assert.ok(
          !loaded.spec.startsWith('about:preferences') && !loaded.spec.startsWith('chrome://'),
          `Dock gear must open about:breeze (never about:preferences or chrome://), got ${loaded.spec}`
        );

        const settingsDetail = JSON.parse(await gecko.chromeEval(`(async () => {
          const isHidden = (el) => {
            if (!el) return true;
            const cs = window.getComputedStyle(el);
            const r = el.getBoundingClientRect();
            return Boolean(el.hidden) || r.width === 0 || r.height === 0 || cs.display === "none" || cs.visibility === "hidden";
          };
          const sbBox = window.document.getElementById("sidebar-box");
          const sidebarBoxHidden = isHidden(sbBox);

          const tab = window.gBrowser.selectedTab;
          const deadline = Date.now() + 5000;
          let doc = null;
          while (Date.now() < deadline) {
            doc = tab.linkedBrowser?.contentDocument;
            if (doc && doc.readyState === "complete" && doc.querySelectorAll(".theme-card").length > 0) {
              break;
            }
            await new Promise((r) => setTimeout(r, 60));
          }
          const themeCardCount = doc ? doc.querySelectorAll(".theme-card").length : 0;
          const hasLegacyNativePrefsBtn = Boolean(doc && doc.getElementById("open-native-prefs-btn"));

          // Navigate to #general unified settings section
          const generalBtn =
            doc?.getElementById("general") ||
            doc?.querySelector('.rail-item[data-category="general"]') ||
            doc?.querySelector('[data-category="general"]');
          if (generalBtn) {
            generalBtn.click();
            await new Promise((r) => setTimeout(r, 120));
          }
          const defaultSearchSelect = doc?.getElementById("breeze-default-search-select") || null;
          const bodyText = (doc?.body?.textContent || "").toLowerCase();
          const hasStartupSection = bodyText.includes("startup");
          const hasDownloadsSection = bodyText.includes("download");
          const hasDrmSection = bodyText.includes("drm") || bodyText.includes("widevine") || bodyText.includes("protected content");
          const hasBangsSection = bodyText.includes("bang");
          const hasImportSection = bodyText.includes("import");

          // Verify real control persistence inside about:breeze (#general -> browser.urlbar.suggest.history)
          const histToggle = doc?.getElementById("pref-urlbar-suggest-history");
          let prefPersisted = false;
          if (histToggle) {
            const origVal = Services.prefs.getBoolPref("browser.urlbar.suggest.history", true);
            histToggle.click();
            await new Promise((r) => setTimeout(r, 60));
            const toggledVal = Services.prefs.getBoolPref("browser.urlbar.suggest.history", true);
            prefPersisted = toggledVal !== origVal;
            // Restore original value
            histToggle.click();
            await new Promise((r) => setTimeout(r, 60));
          }

          return JSON.stringify({
            spec: window.gBrowser.currentURI?.spec || "",
            sidebarBoxHidden,
            themeCardCount,
            hasLegacyNativePrefsBtn,
            generalNavFound: Boolean(generalBtn),
            defaultSearchSelectFound: Boolean(defaultSearchSelect),
            prefPersisted,
            sections: {
              startup: hasStartupSection,
              downloads: hasDownloadsSection,
              drm: hasDrmSection,
              bangs: hasBangsSection,
              import: hasImportSection,
            },
          });
        })()`, { awaitPromise: true }));

        assert.equal(settingsDetail.sidebarBoxHidden, true, '#sidebar-box must stay hidden when clicking Breeze dock gear');
        assert.equal(settingsDetail.themeCardCount, 5, `Expected 5 .theme-card items in about:breeze, got ${settingsDetail.themeCardCount}`);
        assert.equal(
          settingsDetail.hasLegacyNativePrefsBtn,
          false,
          'Legacy #open-native-prefs-btn must NOT exist in unified about:breeze'
        );
        assert.equal(
          settingsDetail.defaultSearchSelectFound,
          true,
          'Expected #breeze-default-search-select inside unified about:breeze #general settings'
        );
        assert.equal(
          settingsDetail.prefPersisted,
          true,
          'Toggling #pref-urlbar-suggest-history in about:breeze must persist to Services.prefs'
        );
        assert.ok(
          settingsDetail.sections.startup &&
            settingsDetail.sections.downloads &&
            settingsDetail.sections.drm &&
            settingsDetail.sections.bangs &&
            settingsDetail.sections.import,
          `Expected startup/downloads/DRM/bangs/import sections in about:breeze #general, got ${JSON.stringify(settingsDetail.sections)}`
        );

        const screenshot = await saveShot(gecko, 'ui-sidebar-gear-opens-settings.png');

        // Test openPreferences("panePrivacy") intercept -> about:breeze#shield
        await gecko.chromeEval('window.openPreferences("panePrivacy"); true;');
        const privacyRes = await waitForChromeUrl(gecko, 'about:breeze#shield', { prefix: true, timeoutMs: 4000 });
        assert.equal(
          privacyRes.matched,
          true,
          `Expected openPreferences("panePrivacy") to route to about:breeze#shield, got ${privacyRes.spec}`
        );
        assert.ok(
          !privacyRes.spec.startsWith('about:preferences'),
          `openPreferences must NEVER open about:preferences, got ${privacyRes.spec}`
        );

        // Test SidebarController.toggle("viewCustomizeSidebar") intercept -> about:breeze#appearance
        await gecko.chromeEval('window.SidebarController?.toggle?.("viewCustomizeSidebar"); true;');
        const customizeRes = await waitForChromeUrl(gecko, 'about:breeze#appearance', { prefix: true, timeoutMs: 4000 });
        assert.equal(
          customizeRes.matched,
          true,
          `Expected SidebarController.toggle("viewCustomizeSidebar") to route to about:breeze#appearance, got ${customizeRes.spec}`
        );
        const sbBoxStillHidden = await gecko.chromeEval(`(() => {
          const sbBox = window.document.getElementById("sidebar-box");
          if (!sbBox) return true;
          const cs = window.getComputedStyle(sbBox);
          const r = sbBox.getBoundingClientRect();
          return Boolean(sbBox.hidden) || r.width === 0 || r.height === 0 || cs.display === "none" || cs.visibility === "hidden";
        })()`);
        assert.equal(sbBoxStillHidden, true, '#sidebar-box must remain hidden after SidebarController.toggle("viewCustomizeSidebar")');

        return {
          screenshot,
          gearData,
          settingsDetail,
          privacyInterceptSpec: privacyRes.spec,
          customizeInterceptSpec: customizeRes.spec,
        };
      } finally {
        await gecko.chromeEval(`(() => {
          while (window.gBrowser.tabs.length > ${baseTabCount}) {
            const last = window.gBrowser.tabs[window.gBrowser.tabs.length - 1];
            if (last && !last.closing) window.gBrowser.removeTab(last);
            else break;
          }
          const sbBox = window.document.getElementById("sidebar-box");
          if (sbBox && !sbBox.hidden) {
            window.SidebarController?.hide?.();
          }
          return true;
        })()`).catch(() => {});
      }
    });

    // Check 9 — about:newtab Search Box Rendering, Real Typing Handoff & Enter Navigation
    await runCheck('Check 9: about:newtab search rendering, real typing handoff & Enter navigation', async () => {
      const targetFromNewTab = `${fixture.url}/article?from=newtab`;

      try {
        await gecko.chromeEval(`(async () => {
          const layoutMod = ChromeUtils.importESModule(${modSpec('BreezeLayout.sys.mjs')});
          Services.prefs.setStringPref("breeze.theme.look", "dark");
          Services.prefs.setBoolPref("breeze.ui.compactToolbar", false);
          Services.prefs.setStringPref("sidebar.visibility", "always-show");
          layoutMod.syncLayoutAttributes(window);
          layoutMod.closeFloatingUrlBar?.(window);
          await new Promise((r) => window.requestAnimationFrame(() => setTimeout(r, 120)));
          return true;
        })()`, { awaitPromise: true });

        await gecko.navigate(gecko.contentContext, 'about:newtab');
        const tabContext = await getActiveContentContext(gecko, 'about:newtab');

        const searchBtnInfo = JSON.parse(await gecko.contentEval(tabContext, `(async () => {
          const deadline = Date.now() + 5000;
          let el = null;
          while (Date.now() < deadline) {
            const handoffHost = document.querySelector("content-search-handoff-ui");
            el =
              handoffHost?.shadowRoot?.querySelector(".search-handoff-button") ||
              handoffHost ||
              document.querySelector(".search-handoff-button") ||
              document.querySelector(".search-wrapper input");
            if (el) {
              const r = el.getBoundingClientRect();
              const cs = getComputedStyle(el);
              if (r.width >= 200 && r.height >= 32 && cs.display !== "none" && cs.visibility !== "hidden") {
                return JSON.stringify({
                  found: true,
                  selector: handoffHost ? "content-search-handoff-ui" : (el.classList?.contains("search-handoff-button") ? ".search-handoff-button" : ".search-wrapper input"),
                  rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height },
                  display: cs.display,
                  visibility: cs.visibility,
                });
              }
            }
            await new Promise((r) => setTimeout(r, 50));
          }
          const r = el ? el.getBoundingClientRect() : null;
          const cs = el ? getComputedStyle(el) : null;
          return JSON.stringify({
            found: Boolean(el),
            rect: r ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height } : null,
            display: cs ? cs.display : null,
            visibility: cs ? cs.visibility : null,
          });
        })()`, { awaitPromise: true }));

        assert.equal(searchBtnInfo.found, true, 'about:newtab search button/input must exist');
        assert.ok(
          searchBtnInfo.rect &&
            searchBtnInfo.rect.width >= 200 &&
            searchBtnInfo.rect.height >= 32 &&
            searchBtnInfo.display !== 'none' &&
            searchBtnInfo.visibility !== 'hidden',
          `Expected visible about:newtab search box (>=200x32), got ${JSON.stringify(searchBtnInfo)}`
        );

        const darkShot = await saveShot(gecko, 'ui-newtab-dark.png');

        // Real BiDi click on the search handoff button at its center in content context
        const cx = (searchBtnInfo.rect.left + searchBtnInfo.rect.right) / 2;
        const cy = (searchBtnInfo.rect.top + searchBtnInfo.rect.bottom) / 2;
        await bidiClickPoint(gecko, tabContext, cx, cy);
        await gecko.chromeEval('new Promise((r) => setTimeout(r, 150))', { awaitPromise: true });

        // Send real keystrokes "breeze search" via BiDi keyboard actions
        await bidiTypeText(gecko, gecko.chromeContext, 'breeze search');
        await gecko.chromeEval('new Promise((r) => window.requestAnimationFrame(() => setTimeout(r, 120)))', { awaitPromise: true });

        const typingState = JSON.parse(await gecko.chromeEval(`(() => {
          const urlbar = window.document.getElementById("urlbar");
          const cs = urlbar ? window.getComputedStyle(urlbar) : null;
          return JSON.stringify({
            floatingAttr: window.document.documentElement.getAttribute("breeze-floating-urlbar"),
            urlbarVisibility: cs ? cs.visibility : null,
            value: window.gURLBar?.value || "",
          });
        })()`));

        assert.equal(
          typingState.floatingAttr,
          'true',
          `Expected breeze-floating-urlbar="true" after clicking about:newtab search & typing, got ${JSON.stringify(typingState.floatingAttr)}`
        );
        assert.equal(
          typingState.urlbarVisibility,
          'visible',
          `Expected #urlbar visibility === "visible" during newtab handoff typing, got ${JSON.stringify(typingState.urlbarVisibility)}`
        );
        assert.ok(
          typingState.value.includes('breeze search'),
          `Expected gURLBar.value to contain "breeze search", got ${JSON.stringify(typingState.value)}`
        );

        const typingShot = await saveShot(gecko, 'ui-newtab-search-typing.png');

        // Dismiss via Escape, assert handoff resets cleanly, then click about:newtab search a SECOND time!
        await bidiPressKey(gecko, gecko.chromeContext, '\uE00C');
        await gecko.chromeEval('new Promise((r) => setTimeout(r, 150))', { awaitPromise: true });
        const afterEscapeAttr = await gecko.chromeEval(
          'window.document.documentElement.getAttribute("breeze-floating-urlbar")'
        );
        assert.notEqual(
          afterEscapeAttr,
          'true',
          `Expected Escape to dismiss floating URL bar during about:newtab search, got ${JSON.stringify(afterEscapeAttr)}`
        );

        // Second click on about:newtab search handoff button & real typing + Enter navigation
        await bidiClickPoint(gecko, tabContext, cx, cy);
        await gecko.chromeEval('new Promise((r) => setTimeout(r, 150))', { awaitPromise: true });
        await bidiPressKey(gecko, gecko.chromeContext, 'a', { ctrl: true });
        await bidiPressKey(gecko, gecko.chromeContext, '\uE003');
        await bidiTypeText(gecko, gecko.chromeContext, targetFromNewTab);
        const secondHandoffOpen = await gecko.chromeEval(
          'window.document.documentElement.getAttribute("breeze-floating-urlbar")'
        );
        assert.equal(
          secondHandoffOpen,
          'true',
          `Second click on about:newtab search after Escape must re-open floating URL bar, got ${JSON.stringify(secondHandoffOpen)}`
        );
        await bidiPressKey(gecko, gecko.chromeContext, '\uE007');

        const navRes = await waitForChromeUrl(gecko, targetFromNewTab, { timeoutMs: 5000 });
        assert.equal(
          navRes.matched,
          true,
          `Expected Enter from newtab search handoff to navigate to ${targetFromNewTab}, got ${navRes.spec}`
        );

        await gecko.chromeEval('new Promise((r) => setTimeout(r, 80))', { awaitPromise: true });
        const afterEnterAttr = await gecko.chromeEval(
          'window.document.documentElement.getAttribute("breeze-floating-urlbar")'
        );
        assert.notEqual(
          afterEnterAttr,
          'true',
          `Expected breeze-floating-urlbar dismissed after Enter navigation, got ${JSON.stringify(afterEnterAttr)}`
        );

        // Light theme about:newtab screenshot
        await gecko.chromeEval(`(async () => {
          Services.prefs.setStringPref("breeze.theme.look", "light");
          await new Promise((r) => window.requestAnimationFrame(() => setTimeout(r, 150)));
          return true;
        })()`, { awaitPromise: true });
        await gecko.navigate(tabContext, 'about:newtab');
        await gecko.contentEval(tabContext, `(async () => {
          const deadline = Date.now() + 4000;
          while (Date.now() < deadline) {
            const handoffHost = document.querySelector("content-search-handoff-ui");
            const el =
              handoffHost?.shadowRoot?.querySelector(".search-handoff-button") ||
              handoffHost ||
              document.querySelector(".search-handoff-button") ||
              document.querySelector(".search-wrapper input");
            if (el) break;
            await new Promise((r) => setTimeout(r, 40));
          }
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 150))));
          return true;
        })()`, { awaitPromise: true });
        const lightShot = await saveShot(gecko, 'ui-newtab-light.png');

        return {
          darkShot,
          typingShot,
          lightShot,
          searchBtnInfo,
          typingState,
          navigatedUrl: navRes.spec,
        };
      } finally {
        await gecko.chromeEval(`(async () => {
          const layoutMod = ChromeUtils.importESModule(${modSpec('BreezeLayout.sys.mjs')});
          layoutMod.closeFloatingUrlBar?.(window);
          Services.prefs.setStringPref("breeze.theme.look", "dark");
          await new Promise((r) => setTimeout(r, 100));
          return true;
        })()`, { awaitPromise: true }).catch(() => {});
      }
    });

    // Check 10 — Sidebar Daily-Driver Controls (#breeze-sb-shield Toggle, Back/Forward, New Tab, Menu/Downloads)
    await runCheck('Check 10: Sidebar daily-driver controls (shield toggle, menu/downloads, back/forward, new tab)', async () => {
      const step1Url = `${fixture.url}/article`;
      const step2Url = `${fixture.url}/article?step=2`;
      const baseTabCount = await gecko.chromeEval('window.gBrowser.tabs.length');

      try {
        await gecko.chromeEval(`(async () => {
          const layoutMod = ChromeUtils.importESModule(${modSpec('BreezeLayout.sys.mjs')});
          Services.prefs.setBoolPref("breeze.ui.compactToolbar", false);
          Services.prefs.setStringPref("sidebar.visibility", "always-show");
          layoutMod.syncLayoutAttributes(window);
          await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(() => setTimeout(r, 150))));
          return true;
        })()`, { awaitPromise: true });

        await gecko.navigate(gecko.contentContext, step1Url);

        // 1. #breeze-sb-shield toggle open + close
        const shieldToggle = JSON.parse(await gecko.chromeEval(`(async () => {
          const siteCardMod = ChromeUtils.importESModule(${modSpec('BreezeSiteCard.sys.mjs')});
          const shieldBtn = window.document.getElementById("breeze-sb-shield");
          if (!shieldBtn) return JSON.stringify({ error: "Missing #breeze-sb-shield" });

          // Ensure closed first
          siteCardMod.closeSiteCard?.(window);
          await new Promise((r) => setTimeout(r, 60));

          shieldBtn.click();
          await new Promise((r) => window.requestAnimationFrame(() => setTimeout(r, 140)));
          const afterFirstOpen = Boolean(siteCardMod.isSiteCardOpen(window) && window.document.getElementById("breeze-site-card"));
          const ariaExpandedOpen = shieldBtn.getAttribute("aria-expanded");

          shieldBtn.click();
          await new Promise((r) => window.requestAnimationFrame(() => setTimeout(r, 140)));
          const afterSecondClosed = !siteCardMod.isSiteCardOpen(window) && !window.document.getElementById("breeze-site-card");
          const ariaExpandedClosed = shieldBtn.getAttribute("aria-expanded");

          return JSON.stringify({
            afterFirstOpen,
            ariaExpandedOpen,
            afterSecondClosed,
            ariaExpandedClosed,
          });
        })()`, { awaitPromise: true }));

        assert.ok(!shieldToggle.error, shieldToggle.error);
        assert.equal(shieldToggle.afterFirstOpen, true, 'First click on #breeze-sb-shield must open #breeze-site-card');
        assert.equal(
          shieldToggle.ariaExpandedOpen,
          'true',
          `Expected #breeze-sb-shield aria-expanded="true" when open, got ${JSON.stringify(shieldToggle.ariaExpandedOpen)}`
        );
        assert.equal(
          shieldToggle.afterSecondClosed,
          true,
          'Second click on #breeze-sb-shield must CLOSE #breeze-site-card'
        );

        // 2. #breeze-sb-menu and #breeze-sb-downloads visible inside #breeze-sidebar-urlbar
        const barButtons = JSON.parse(await gecko.chromeEval(`(() => {
          const isVisible = (el) => {
            if (!el) return false;
            const cs = window.getComputedStyle(el);
            const r = el.getBoundingClientRect();
            return !el.hidden && r.width > 0 && r.height > 0 && cs.display !== "none" && cs.visibility !== "hidden";
          };
          const bar = window.document.getElementById("breeze-sidebar-urlbar");
          const menu = window.document.getElementById("breeze-sb-menu");
          const downloads = window.document.getElementById("breeze-sb-downloads");
          return JSON.stringify({
            barFound: Boolean(bar),
            menuFound: Boolean(menu),
            menuInBar: Boolean(bar && menu && bar.contains(menu)),
            menuVisible: isVisible(menu),
            downloadsFound: Boolean(downloads),
            downloadsInBar: Boolean(bar && downloads && bar.contains(downloads)),
            downloadsVisible: isVisible(downloads),
          });
        })()`));

        assert.equal(barButtons.barFound, true, '#breeze-sidebar-urlbar must exist');
        assert.equal(barButtons.menuFound && barButtons.menuInBar && barButtons.menuVisible, true, '#breeze-sb-menu must exist and be visible inside #breeze-sidebar-urlbar');
        assert.equal(barButtons.downloadsFound && barButtons.downloadsInBar && barButtons.downloadsVisible, true, '#breeze-sb-downloads must exist and be visible inside #breeze-sidebar-urlbar');

        // 2b. Actually click #breeze-sb-menu and verify #appMenu-popup opens visibly near the sidebar (not off-screen!)
        const menuPopupRes = JSON.parse(await gecko.chromeEval(`(async () => {
          const menuBtn = window.document.getElementById("breeze-sb-menu");
          const panel = window.PanelUI?.panel || window.document.getElementById("appMenu-popup");
          if (!menuBtn || !panel) return JSON.stringify({ error: "Missing menu button or appMenu-popup" });
          menuBtn.click();
          const deadline = Date.now() + 2500;
          while (Date.now() < deadline) {
            if (panel.state === "open") break;
            await new Promise((r) => setTimeout(r, 40));
          }
          await new Promise((r) => window.requestAnimationFrame(() => setTimeout(r, 80)));
          const r = panel.getBoundingClientRect();
          const stateOpen = panel.state;
          const hasBreezeSettings = Boolean(window.document.getElementById("appMenu-breeze-settings-button"));
          const nativeSettingsHidden = Boolean(window.document.getElementById("appMenu-settings-button")?.hidden);
          window.PanelUI?.hide?.();
          await new Promise((r) => setTimeout(r, 80));
          return JSON.stringify({
            stateOpen,
            rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height },
            hasBreezeSettings,
            nativeSettingsHidden,
          });
        })()`, { awaitPromise: true }));

        assert.ok(!menuPopupRes.error, menuPopupRes.error);
        assert.equal(menuPopupRes.stateOpen, 'open', `Expected #appMenu-popup to open on #breeze-sb-menu click, got state=${menuPopupRes.stateOpen}`);
        assert.ok(
          menuPopupRes.rect.width >= 150 && menuPopupRes.rect.height >= 150 && menuPopupRes.rect.left >= 0 && menuPopupRes.rect.left <= 360,
          `Expected #appMenu-popup anchored visibly near sidebar, got ${JSON.stringify(roundRect(menuPopupRes.rect))}`
        );
        assert.equal(menuPopupRes.hasBreezeSettings, true, 'App Menu must include #appMenu-breeze-settings-button');
        assert.equal(menuPopupRes.nativeSettingsHidden, true, 'Duplicate #appMenu-settings-button must be hidden in App Menu');

        // 2c. Click #breeze-sb-pin twice and verify docked -> floating -> docked round-trip
        const pinToggleRes = JSON.parse(await gecko.chromeEval(`(async () => {
          const pinBtn = window.document.getElementById("breeze-sb-pin");
          if (!pinBtn) return JSON.stringify({ error: "Missing #breeze-sb-pin" });
          const root = window.document.documentElement;
          const initialPinned = pinBtn.getAttribute("aria-pressed");
          pinBtn.click();
          await new Promise((r) => window.requestAnimationFrame(() => setTimeout(r, 100)));
          const afterFirstFloating = root.getAttribute("breeze-floating-sidebar");
          const afterFirstPinned = pinBtn.getAttribute("aria-pressed");
          pinBtn.click();
          await new Promise((r) => window.requestAnimationFrame(() => setTimeout(r, 100)));
          const afterSecondFloating = root.getAttribute("breeze-floating-sidebar");
          const afterSecondPinned = pinBtn.getAttribute("aria-pressed");
          return JSON.stringify({ initialPinned, afterFirstFloating, afterFirstPinned, afterSecondFloating, afterSecondPinned });
        })()`, { awaitPromise: true }));

        assert.ok(!pinToggleRes.error, pinToggleRes.error);
        assert.equal(pinToggleRes.initialPinned, 'true', 'Initially docked sidebar must have #breeze-sb-pin aria-pressed="true"');
        assert.equal(pinToggleRes.afterFirstFloating, 'true', 'First click on #breeze-sb-pin must enable floating Compact Zen mode');
        assert.equal(pinToggleRes.afterFirstPinned, 'false', 'Floating sidebar must have #breeze-sb-pin aria-pressed="false"');
        assert.notEqual(pinToggleRes.afterSecondFloating, 'true', 'Second click on #breeze-sb-pin must restore docked sidebar');
        assert.equal(pinToggleRes.afterSecondPinned, 'true', 'Restored docked sidebar must have #breeze-sb-pin aria-pressed="true"');

        // 3. Back / Forward navigation via #breeze-sb-back and #breeze-sb-forward
        await gecko.navigate(gecko.contentContext, step2Url);
        await gecko.chromeEval(`(() => {
          const btn = window.document.getElementById("breeze-sb-back");
          if (!btn) throw new Error("Missing #breeze-sb-back");
          btn.click();
          return true;
        })()`);
        const backRes = await waitForChromeUrl(gecko, step1Url, { timeoutMs: 4000 });
        assert.equal(backRes.matched, true, `Expected #breeze-sb-back to return to ${step1Url}, got ${backRes.spec}`);

        await gecko.chromeEval(`(() => {
          const btn = window.document.getElementById("breeze-sb-forward");
          if (!btn) throw new Error("Missing #breeze-sb-forward");
          btn.click();
          return true;
        })()`);
        const forwardRes = await waitForChromeUrl(gecko, step2Url, { timeoutMs: 4000 });
        assert.equal(forwardRes.matched, true, `Expected #breeze-sb-forward to return to ${step2Url}, got ${forwardRes.spec}`);

        // 4. New Tab via #tabs-newtab-button
        const newTabRes = JSON.parse(await gecko.chromeEval(`(async () => {
          const before = window.gBrowser.tabs.length;
          const btn = window.document.getElementById("tabs-newtab-button");
          if (!btn) return JSON.stringify({ error: "Missing #tabs-newtab-button" });
          btn.click();
          const deadline = Date.now() + 4000;
          while (Date.now() < deadline) {
            const label = (window.document.getElementById("breeze-sidebar-url-label")?.textContent || "").trim();
            if (window.gBrowser.tabs.length === before + 1 && label === "Search or enter address") {
              return JSON.stringify({ before, after: window.gBrowser.tabs.length, label });
            }
            await new Promise((r) => setTimeout(r, 40));
          }
          return JSON.stringify({
            before,
            after: window.gBrowser.tabs.length,
            label: (window.document.getElementById("breeze-sidebar-url-label")?.textContent || "").trim(),
          });
        })()`, { awaitPromise: true }));

        assert.ok(!newTabRes.error, newTabRes.error);
        assert.equal(newTabRes.after, newTabRes.before + 1, `Expected tab count ${newTabRes.before + 1}, got ${newTabRes.after}`);
        assert.equal(
          newTabRes.label,
          'Search or enter address',
          `Expected #breeze-sidebar-url-label to show "Search or enter address" on new tab, got ${JSON.stringify(newTabRes.label)}`
        );

        return {
          shieldToggle,
          barButtons,
          backSpec: backRes.spec,
          forwardSpec: forwardRes.spec,
          newTabRes,
        };
      } finally {
        await gecko.chromeEval(`(() => {
          const siteCardMod = ChromeUtils.importESModule(${modSpec('BreezeSiteCard.sys.mjs')});
          siteCardMod.closeSiteCard?.(window);
          while (window.gBrowser.tabs.length > ${baseTabCount}) {
            const last = window.gBrowser.tabs[window.gBrowser.tabs.length - 1];
            if (last && !last.closing) window.gBrowser.removeTab(last);
            else break;
          }
          return true;
        })()`).catch(() => {});
      }
    });

    // Check 7 — Zero Ghost Windows Gate (run after all daily-driver journeys)
    await runCheck('Check 7: Zero ghost windows gate', async () => {
      const ghostWindows = await gecko.chromeEval(`(async () => {
        for (let i = 0; i < 3; i++) {
          Cu.forceGC();
          Cu.forceCC();
          await new Promise((r) => setTimeout(r, 120));
        }
        return Cc["@mozilla.org/memory-reporter-manager;1"]
          .getService(Ci.nsIMemoryReporterManager)
          .ghostWindows;
      })()`, { awaitPromise: true });

      assert.equal(ghostWindows, 0, `Expected 0 ghost windows, found ${ghostWindows}`);
      return { ghostWindows };
    });

    // PNG Inspector Validation across every captured build/verify-gecko/ui-*.png
    await runCheck('PNG Visual Integrity Validation (exists, >10KB, non-zero pixel variance)', async () => {
      const expectedFiles = screenshots.map((rel) => path.join(PROJECT_ROOT, rel));
      assert.ok(expectedFiles.length >= 10, `Expected at least 10 captured ui-*.png screenshots, got ${expectedFiles.length}`);
      for (const filePath of expectedFiles) {
        const result = inspectPngIntegrity(filePath);
        pngValidation.push(result);
      }
      return { count: pngValidation.length, pngValidation };
    });
  } finally {
    await gecko.close();
    await fixture.close();
  }

  const report = {
    ok: checks.every((c) => c.ok),
    durationMs: Math.round(performance.now() - t0),
    mode: gecko.mode,
    screenshots,
    pngValidation,
    checks,
  };
  fs.writeFileSync(REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  return report;
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  const report = await runUiUxVerification();
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.ok ? 0 : 1);
}
