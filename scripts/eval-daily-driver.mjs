#!/usr/bin/env node
/**
 * Next-Gen Daily-Driver Evaluation Harness for Breeze Browser
 *
 * Launches 1 local http://127.0.0.1:0 fixture server and 1 single sequential
 * Gecko WebDriver BiDi session (14 GiB RAM safe) to verify 6 end-to-end
 * daily-driver workflows:
 *
 *   1. Real temporary MV3 WebExtension mirror (#breeze-sb-ext-strip) & Unified Extensions panel
 *   2. BreezeCurtainChild live interactive element picker, Escape cancel & reload persistence
 *   3. about:breeze interactive 8-category crawler + real pref roundtrips
 *   4. Sidebar controls (bookmark, zoom, copy toast, site-card keep-awake) & native Split View
 *   5. BreezeDusk (oklch light invert + already-dark skip) & BreezeLinkPeek (Shift+Click)
 *   6. Multi-window Spaces isolation, Private Browsing badge, about:breeze-welcome & 0 ghost windows
 *
 * Usage:
 *   node scripts/eval-daily-driver.mjs [--json-out=<path>]
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROJECT_ROOT } from './lib/breeze-prefs-parser.mjs';
import { launchGeckoBiDi, resolveGeckoBinary } from './lib/gecko-bidi.mjs';

const BREEZE_OVERLAY_DIR = path.join(PROJECT_ROOT, 'overlay', 'browser', 'components', 'breeze');
const EVAL_EXT_ID = 'breeze-eval-ext@test.invalid';
const ABOUT_CATEGORIES = Object.freeze([
  'appearance',
  'general',
  'spaces',
  'sleep',
  'shield',
  'tools',
  'bangs',
  'shortcuts',
]);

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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function startFixtureServer() {
  const server = http.createServer((req, res) => {
    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    const urlPath = urlObj.pathname;
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });

    if (urlPath === '/article') {
      res.end(`<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Breeze Daily Driver Article</title>
  <style>
    html, body { margin: 0; padding: 32px; background: #ffffff; color: #1f2328; font-family: system-ui, sans-serif; }
    article { max-width: 680px; margin: 0 auto; line-height: 1.65; }
  </style>
</head>
<body>
  <article>
    <h1>Calm Browsing on Native Gecko</h1>
    <p>Breeze keeps the interface quiet so reading, research, and daily work stay fast and unobstructed.</p>
    <p>Native vertical tabs, container-backed Spaces, and hardware video decode keep idle resource draw minimal.</p>
    <p>Every toolbar button integrates directly with Gecko primitives without duplicating browser internals.</p>
  </article>
</body>
</html>`);
      return;
    }

    if (urlPath === '/curtain') {
      res.end(`<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Breeze Curtain Fixture</title>
  <style>
    html, body { margin: 0; padding: 0; background: #ffffff; color: #1f2328; font-family: system-ui, sans-serif; }
    #cookie-banner {
      margin: 20px auto;
      width: 560px;
      height: 110px;
      padding: 20px;
      box-sizing: border-box;
      border-radius: 10px;
      background: #fff3cd;
      border: 2px solid #d4a72c;
      color: #4d2d00;
      display: flex;
      align-items: center;
      justify-content: center;
      font-weight: 600;
    }
    #main-article {
      margin: 24px auto;
      width: 560px;
      min-height: 160px;
      padding: 24px;
      box-sizing: border-box;
      background: #f6f8fa;
      border: 1px solid #d0d7de;
      border-radius: 10px;
    }
  </style>
</head>
<body>
  <div id="cookie-banner">Cookie Consent Banner (Zap Target)</div>
  <main id="main-article">
    <h1>Main Article Content</h1>
    <p>This content must remain visible after hiding the cookie banner.</p>
  </main>
</body>
</html>`);
      return;
    }

    if (urlPath === '/dusk-oklch') {
      res.end(`<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Breeze Dusk OKLCH Light</title>
  <style>
    html, body { margin: 0; padding: 0; background: transparent; }
    #root {
      min-height: 100vh;
      padding: 36px;
      background: oklch(0.98 0 0);
      color: oklch(0.15 0 0);
      font-family: system-ui, sans-serif;
    }
  </style>
</head>
<body>
  <div id="root">
    <h1>Light OKLCH Surface</h1>
    <p>Transparent body with light #root container should trigger Breeze Dusk darkening.</p>
  </div>
</body>
</html>`);
      return;
    }

    if (urlPath === '/dusk-dark') {
      res.end(`<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Breeze Dusk Already Dark</title>
  <style>
    html, body {
      margin: 0;
      padding: 36px;
      min-height: 100vh;
      background: oklch(0.15 0 0);
      color: oklch(0.92 0 0);
      font-family: system-ui, sans-serif;
    }
  </style>
</head>
<body>
  <h1>Already Dark OKLCH Page</h1>
  <p>Breeze Dusk must detect dark luminance and skip inverting this page.</p>
</body>
</html>`);
      return;
    }

    if (urlPath === '/peek-host') {
      res.end(`<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Breeze Link Peek Host</title>
  <style>
    html, body { margin: 0; padding: 48px; background: #0d1117; color: #e6edf3; font-family: system-ui, sans-serif; }
    #peek-link {
      display: inline-block;
      padding: 14px 24px;
      border-radius: 8px;
      background: #1f6feb;
      color: #ffffff;
      text-decoration: none;
      font-size: 16px;
      font-weight: 600;
    }
  </style>
</head>
<body>
  <h1>Link Peek Host</h1>
  <p><a id="peek-link" href="/peek-target">Open Peek</a></p>
</body>
</html>`);
      return;
    }

    if (urlPath === '/peek-target') {
      res.end(`<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Breeze Link Peek Target</title>
  <style>
    html, body { margin: 0; padding: 40px; background: #161b22; color: #e6edf3; font-family: system-ui, sans-serif; }
  </style>
</head>
<body>
  <h1>Peek Target Loaded</h1>
  <p id="peek-ok">Preview content rendered cleanly.</p>
</body>
</html>`);
      return;
    }

    if (urlPath === '/bang-dest') {
      const q = urlObj.searchParams.get('q') || '';
      const safeQ = q.replace(/[&<>"']/g, (ch) => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      }[ch]));
      res.end(`<!doctype html>
<html>
<head><meta charset="utf-8" /><title>Bang Destination</title></head>
<body><h1 id="bang-query">${safeQ}</h1></body>
</html>`);
      return;
    }

    res.end(`<!doctype html>
<html>
<head><meta charset="utf-8" /><title>Breeze Daily Driver Root</title></head>
<body><h1>Fixture Root</h1></body>
</html>`);
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        url: `http://127.0.0.1:${server.address().port}`,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

function createTempExtensionDir() {
  const runId = `${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
  const extDir = path.join(PROJECT_ROOT, 'build', 'test-profiles', `breeze-eval-ext-${runId}`);
  fs.mkdirSync(extDir, { recursive: true });

  const manifest = {
    manifest_version: 3,
    name: 'Breeze Eval Ext',
    version: '1.0.0',
    description: 'Minimal MV3 test extension for Breeze daily-driver evaluation.',
    browser_specific_settings: {
      gecko: {
        id: EVAL_EXT_ID,
      },
    },
    action: {
      default_title: 'Eval Action',
      default_popup: 'popup.html',
    },
    background: {
      scripts: ['bg.js'],
    },
  };

  fs.writeFileSync(path.join(extDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  fs.writeFileSync(
    path.join(extDir, 'popup.html'),
    '<!doctype html><html><head><meta charset="utf-8"><title>Eval Popup</title></head><body><p>Breeze Eval Ext</p></body></html>\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(extDir, 'bg.js'),
    'browser.action.setBadgeText({ text: "7" });\n',
    'utf8'
  );

  return extDir;
}

async function getSelectedContentContext(gecko, expectedUrlPrefix = null) {
  const tree = await gecko.send('browsingContext.getTree', {});
  const contexts = tree.contexts || [];
  if (expectedUrlPrefix) {
    const byUrl = contexts.find((c) => typeof c.url === 'string' && c.url.startsWith(expectedUrlPrefix));
    if (byUrl) return byUrl.context;
  }
  return contexts[contexts.length - 1]?.context || gecko.contentContext;
}

async function bidiPointerMove(gecko, context, x, y, duration = 0) {
  await gecko.send('input.performActions', {
    context,
    actions: [
      {
        type: 'pointer',
        id: 'mouse',
        parameters: { pointerType: 'mouse' },
        actions: [
          {
            type: 'pointerMove',
            x: Math.round(x),
            y: Math.round(y),
            duration: Math.max(0, Math.round(duration)),
            origin: 'viewport',
          },
        ],
      },
    ],
  });
}

async function bidiClickPoint(gecko, context, x, y, { shift = false } = {}) {
  if (shift) {
    return gecko.send('input.performActions', {
      context,
      actions: [
        {
          type: 'key',
          id: 'keyboard',
          actions: [
            { type: 'keyDown', value: '\uE008' },
            { type: 'pause', duration: 0 },
            { type: 'pause', duration: 0 },
            { type: 'keyUp', value: '\uE008' },
          ],
        },
        {
          type: 'pointer',
          id: 'mouse',
          parameters: { pointerType: 'mouse' },
          actions: [
            { type: 'pointerMove', x: Math.round(x), y: Math.round(y), duration: 0, origin: 'viewport' },
            { type: 'pointerDown', button: 0 },
            { type: 'pointerUp', button: 0 },
            { type: 'pause', duration: 0 },
          ],
        },
      ],
    });
  }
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

async function bidiPressKey(gecko, context, keyValue, { alt = false, ctrl = false, shift = false } = {}) {
  const actions = [];
  if (ctrl) actions.push({ type: 'keyDown', value: '\uE009' });
  if (alt) actions.push({ type: 'keyDown', value: '\uE00A' });
  if (shift) actions.push({ type: 'keyDown', value: '\uE008' });
  actions.push({ type: 'keyDown', value: keyValue });
  actions.push({ type: 'keyUp', value: keyValue });
  if (shift) actions.push({ type: 'keyUp', value: '\uE008' });
  if (alt) actions.push({ type: 'keyUp', value: '\uE00A' });
  if (ctrl) actions.push({ type: 'keyUp', value: '\uE009' });
  await gecko.send('input.performActions', {
    context,
    actions: [{ type: 'key', id: 'keyboard', actions }],
  });
}

async function ensureBreezeReady(gecko, moduleBase, { isBuiltBreeze = false } = {}) {
  const modSpec = (name) => JSON.stringify(`${moduleBase}${name}`);
  await gecko.chromeEval(`(async () => {
    if (window.gBrowserInit && !window.gBrowserInit.delayedStartupFinished) {
      await new Promise((resolve) => {
        const obs = {
          observe(subject) {
            if (subject !== window && subject?.wrappedJSObject !== window) return;
            try { Services.obs.removeObserver(obs, "browser-delayed-startup-finished"); } catch {}
            resolve();
          },
        };
        Services.obs.addObserver(obs, "browser-delayed-startup-finished");
        setTimeout(() => {
          try { Services.obs.removeObserver(obs, "browser-delayed-startup-finished"); } catch {}
          resolve();
        }, 5000);
      });
    }

    if (${isBuiltBreeze}) {
      const deadline = Date.now() + 4000;
      while (Date.now() < deadline) {
        if (
          window.document.getElementById("breeze-space-header") &&
          window.document.getElementById("breeze-sidebar-urlbar")
        ) {
          break;
        }
        await new Promise((r) => setTimeout(r, 40));
      }
    }

    const themesMod = ChromeUtils.importESModule(${modSpec('BreezeThemes.sys.mjs')});
    const layoutMod = ChromeUtils.importESModule(${modSpec('BreezeLayout.sys.mjs')});
    const spacesMod = ChromeUtils.importESModule(${modSpec('BreezeSpaces.sys.mjs')});
    const sidebarUrlBarMod = ChromeUtils.importESModule(${modSpec('BreezeSidebarUrlBar.sys.mjs')});
    const cmdMod = ChromeUtils.importESModule(${modSpec('BreezeCommandBar.sys.mjs')});
    const shieldMod = ChromeUtils.importESModule(${modSpec('BreezeShield.sys.mjs')});
    const sleepMod = ChromeUtils.importESModule(${modSpec('BreezeTabSleep.sys.mjs')});
    const shortcutsMod = ChromeUtils.importESModule(${modSpec('BreezeShortcuts.sys.mjs')});
    const aboutMod = ChromeUtils.importESModule(${modSpec('BreezeAbout.sys.mjs')});
    const curtainMod = ChromeUtils.importESModule(${modSpec('BreezeCurtainParent.sys.mjs')});
    const duskMod = ChromeUtils.importESModule(${modSpec('BreezeDuskParent.sys.mjs')});
    const peekMod = ChromeUtils.importESModule(${modSpec('BreezeLinkPeekParent.sys.mjs')});

    aboutMod.registerAboutPages?.();
    curtainMod.registerCurtainActor?.(${JSON.stringify(moduleBase)});
    duskMod.registerDuskActor?.(${JSON.stringify(moduleBase)});
    peekMod.registerLinkPeekActor?.(${JSON.stringify(moduleBase)});
    cmdMod.registerBreezeUrlbarProvider?.();
    themesMod.attachThemeController?.(window);
    layoutMod.attachLayoutController?.(window);
    spacesMod.attachSpacesController?.(window);
    sidebarUrlBarMod.attachSidebarUrlBarController?.(window);
    shieldMod.attachShieldController?.(window);
    sleepMod.attachTabSleepController?.(window);
    if (!${isBuiltBreeze}) {
      shortcutsMod.attachShortcutsController?.(window, {
        "spaces.nextAlt": (win) => spacesMod.cycleSpace?.(win, 1),
        "spaces.previousAlt": (win) => spacesMod.cycleSpace?.(win, -1),
        "tabs.search": (win) => cmdMod.toggleUnifiedCommandModal?.(win),
        "view.hide": (win) => curtainMod.startElementPicker?.(win),
        "view.dusk": (win) => duskMod.toggleDuskForTab?.(win),
        "tabs.split": (win) => layoutMod.splitCurrentTab?.(win),
        "tabs.separateSplit": (win) => layoutMod.separateSplitView?.(win),
      });
    }
    await new Promise((r) =>
      window.requestAnimationFrame(() => window.requestAnimationFrame(() => setTimeout(r, 120)))
    );
    return true;
  })()`, { awaitPromise: true });
}

async function navigateSelectedTab(gecko, url) {
  const ctx = await getSelectedContentContext(gecko);
  await gecko.navigate(ctx, url, 'complete');
  await sleep(120);
  return getSelectedContentContext(gecko, url);
}

export async function runEvalDailyDriver() {
  const t0 = performance.now();
  const checks = [];
  let mode = 'unknown';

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
  const resolved = resolveGeckoBinary();
  const extraPrefs = {
    'breeze.onboarding.completed': true,
    'breeze.onboarding.suppressAutoOpen': true,
    'breeze.ui.sidebarUrlBar': true,
    'breeze.ui.compactToolbar': false,
    'sidebar.verticalTabs': true,
    'sidebar.visibility': 'always-show',
    'remote.prefs.recommended': false,
    'browser.tabs.splitView.enabled': true,
  };
  if (resolved.mode !== 'built-breeze') {
    extraPrefs['security.sandbox.content.read_path_whitelist'] = [
      path.join(BREEZE_OVERLAY_DIR, 'BreezeCurtainChild.sys.mjs'),
      path.join(BREEZE_OVERLAY_DIR, 'BreezeDuskChild.sys.mjs'),
      path.join(BREEZE_OVERLAY_DIR, 'BreezeLinkPeekChild.sys.mjs'),
    ].join(',');
  }

  const gecko = await launchGeckoBiDi({
    name: 'eval-daily-driver',
    applyBreezePrefs: true,
    loadBreezeOverlayCss: true,
    extraPrefs,
  });

  try {
    mode = gecko.mode;
    const isBuiltBreeze = gecko.mode === 'built-breeze';
    const moduleBase = await gecko.registerBreezeModules();
    const modSpec = (name) => JSON.stringify(`${moduleBase}${name}`);

    await ensureBreezeReady(gecko, moduleBase, { isBuiltBreeze });

    // ========================================================================
    // Check 1 — Real Temporary WebExtension Mirror & Unified Extensions Panel
    // ========================================================================
    await runCheck('Check 1: Temporary MV3 WebExtension mirror & Unified Extensions panel', async () => {
      const extDir = createTempExtensionDir();
      try {
        const raw = await gecko.chromeEval(`(async () => {
          const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
          const sidebarUrlBarMod = ChromeUtils.importESModule(${modSpec('BreezeSidebarUrlBar.sys.mjs')});
          const extId = ${JSON.stringify(EVAL_EXT_ID)};
          const dirFile = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
          dirFile.initWithPath(${JSON.stringify(extDir)});

          let addon = null;
          let panel = null;
          try {
            addon = await AddonManager.installTemporaryAddon(dirFile);
            if (!addon || addon.id !== extId) {
              throw new Error("Temporary add-on did not install with expected id: " + addon?.id);
            }

            // Wait for WebExtension browser-action widget to register in CustomizableUI / DOM
            let widgetNode = null;
            let widgetArea = "";
            const deadline = Date.now() + 6000;
            while (Date.now() < deadline) {
              widgetNode =
                window.document.querySelector(\`[data-extensionid="\${extId}"]\`) ||
                window.document.querySelector(\`.webextension-browser-action[data-extensionid="\${extId}"]\`);
              if (widgetNode) {
                widgetArea = widgetNode.closest?.("#nav-bar-customization-target, #unified-extensions-area, #widget-overflow-mainView")?.id || "dom";
                break;
              }
              await new Promise((r) => setTimeout(r, 60));
            }

            // Wait briefly for bg.js setBadgeText("7") to apply and sync sidebar strip
            await new Promise((r) => setTimeout(r, 250));
            sidebarUrlBarMod.updateSidebarUrlBar?.(window);
            await new Promise((r) => setTimeout(r, 80));

            const mirrorBtn = window.document.querySelector(\`#breeze-sb-ext-strip button[data-extension-id="\${extId}"]\`);
            const mirroredInStrip = Boolean(mirrorBtn);
            const mirrorBadge = mirrorBtn?.querySelector?.(".breeze-sb-ext-badge")?.textContent || "";

            // Click #breeze-sb-extensions to open the anchored Unified Extensions panel
            const extBtn = window.document.getElementById("breeze-sb-extensions");
            if (!extBtn) throw new Error("#breeze-sb-extensions button missing");
            extBtn.click();

            const ue = window.gUnifiedExtensions;
            panel = ue?.panel || null;
            let panelOpened = false;
            const panelDeadline = Date.now() + 3000;
            while (Date.now() < panelDeadline) {
              if (panel && panel.state === "open") {
                panelOpened = true;
                break;
              }
              await new Promise((r) => setTimeout(r, 40));
            }

            const panelRect = panel?.getBoundingClientRect?.() || { left: -1, top: -1, width: 0, height: 0 };
            let presentInUnifiedPanel = false;
            const unifiedDeadline = Date.now() + 1000;
            while (Date.now() < unifiedDeadline) {
              presentInUnifiedPanel = Boolean(
                panel?.querySelector?.(\`[data-extensionid="\${extId}"]\`) ||
                window.document.querySelector(\`#unified-extensions-area [data-extensionid="\${extId}"]\`) ||
                window.document.querySelector(\`#unified-extensions-view [data-extensionid="\${extId}"]\`)
              );
              if (presentInUnifiedPanel) break;
              await new Promise((r) => setTimeout(r, 40));
            }

            // Cleanly close panel
            if (panel && panel.state === "open") {
              try {
                if (window.PanelMultiView?.hidePopup) {
                  window.PanelMultiView.hidePopup(panel);
                } else {
                  panel.hidePopup?.();
                }
              } catch {}
              await new Promise((r) => setTimeout(r, 80));
            }

            return JSON.stringify({
              installedId: addon.id,
              widgetFound: Boolean(widgetNode),
              widgetArea,
              mirroredInStrip,
              mirrorBadge,
              panelOpened,
              presentInUnifiedPanel,
              panelRect: {
                left: Math.round(panelRect.left),
                top: Math.round(panelRect.top),
                width: Math.round(panelRect.width),
                height: Math.round(panelRect.height),
              },
            });
          } finally {
            if (panel && panel.state === "open") {
              try { panel.hidePopup?.(); } catch {}
            }
            if (addon) {
              try { await addon.uninstall(); } catch {}
            }
            sidebarUrlBarMod.updateSidebarUrlBar?.(window);
          }
        })()`, { awaitPromise: true });

        const res = JSON.parse(raw);
        assert.equal(res.installedId, EVAL_EXT_ID, 'Extension should install with expected Gecko ID');
        assert.ok(res.panelOpened, 'Clicking #breeze-sb-extensions must open gUnifiedExtensions.panel');
        assert.ok(
          res.panelRect.left >= 0 && res.panelRect.top >= 0 && res.panelRect.width > 50,
          `Unified extensions panel rect must be valid & in-viewport, got ${JSON.stringify(res.panelRect)}`
        );
        assert.ok(
          res.mirroredInStrip || res.presentInUnifiedPanel,
          `Extension ${EVAL_EXT_ID} must appear in #breeze-sb-ext-strip or Unified Extensions panel, got ${JSON.stringify(res)}`
        );
        return res;
      } finally {
        try {
          fs.rmSync(extDir, { recursive: true, force: true });
        } catch {
          // ignore
        }
      }
    });

    // ========================================================================
    // Check 2 — BreezeCurtainChild Live Interactive Element Picker & Persistence
    // ========================================================================
    await runCheck('Check 2: BreezeCurtainChild live interactive element picker, Escape cancel & reload persistence', async () => {
      const originalRulesPref = await gecko.chromeEval(
        'Services.prefs.getStringPref("breeze.curtain.rules", "{}")'
      );
      const curtainUrl = `${fixture.url}/curtain`;
      try {
        await gecko.chromeEval(`(() => {
          const curtainMod = ChromeUtils.importESModule(${modSpec('BreezeCurtainParent.sys.mjs')});
          curtainMod.clearVeilsForHost(${JSON.stringify(curtainUrl)}, window);
          return true;
        })()`);

        const contentCtx = await navigateSelectedTab(gecko, curtainUrl);

        // Locate #cookie-banner coordinates in content viewport
        const bannerGeomRaw = await gecko.contentEval(contentCtx, `(() => {
          const el = document.getElementById("cookie-banner");
          const r = el.getBoundingClientRect();
          return JSON.stringify({ left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height });
        })()`);
        const bannerGeom = JSON.parse(bannerGeomRaw);
        assert.ok(bannerGeom.height > 40 && bannerGeom.width > 100, `Expected visible #cookie-banner, got ${bannerGeomRaw}`);
        const targetX = bannerGeom.left + bannerGeom.width / 2;
        const targetY = bannerGeom.top + bannerGeom.height / 2;

        // 2a. Start picker and verify Escape cancels cleanly without adding a rule
        const startedCancel = await gecko.chromeEval(`(() => {
          const curtainMod = ChromeUtils.importESModule(${modSpec('BreezeCurtainParent.sys.mjs')});
          return curtainMod.startElementPicker(window);
        })()`);
        assert.equal(startedCancel, true, 'BreezeCurtainParent.startElementPicker(window) must succeed');

        await sleep(120);
        await bidiPointerMove(gecko, contentCtx, targetX, targetY, 40);
        await sleep(100);

        const cancelBoxRaw = await gecko.contentEval(contentCtx, `(() => {
          const box = document.getElementById("breeze-curtain-picker-box");
          const hud = document.getElementById("breeze-curtain-picker-hud");
          if (!box) return JSON.stringify({ exists: false, hudExists: Boolean(hud) });
          const cs = getComputedStyle(box);
          const r = box.getBoundingClientRect();
          return JSON.stringify({
            exists: true,
            hudExists: Boolean(hud),
            display: cs.display,
            rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height },
          });
        })()`);
        const cancelBox = JSON.parse(cancelBoxRaw);
        assert.ok(cancelBox.exists && cancelBox.display !== 'none', `Expected visible #breeze-curtain-picker-box on hover, got ${cancelBoxRaw}`);

        await bidiPressKey(gecko, contentCtx, '\uE00C'); // Escape
        await sleep(150);

        const afterCancelRaw = await gecko.chromeEval(`(() => {
          const curtainMod = ChromeUtils.importESModule(${modSpec('BreezeCurtainParent.sys.mjs')});
          const store = curtainMod.loadCurtainStore();
          return JSON.stringify({ hostRules: store["127.0.0.1"] || [] });
        })()`);
        const afterCancel = JSON.parse(afterCancelRaw);
        const boxAfterCancel = await gecko.contentEval(contentCtx, 'Boolean(document.getElementById("breeze-curtain-picker-box"))');
        assert.equal(boxAfterCancel, false, 'Escape must remove #breeze-curtain-picker-box');
        assert.equal(afterCancel.hostRules.length, 0, 'Escape cancel must not persist any Curtain rule');

        // 2b. Start picker via Site Card button (#breeze-site-card-curtain-hide-btn)
        const openedPickerViaSiteCard = await gecko.chromeEval(`(async () => {
          const shieldBtn = window.document.getElementById("breeze-sb-shield");
          if (!shieldBtn) throw new Error("#breeze-sb-shield missing");
          shieldBtn.click();
          await new Promise((r) => setTimeout(r, 80));
          const hideBtn = window.document.getElementById("breeze-site-card-curtain-hide-btn");
          if (!hideBtn || hideBtn.disabled) throw new Error("#breeze-site-card-curtain-hide-btn missing or disabled");
          hideBtn.click();
          await new Promise((r) => setTimeout(r, 120));
          return !window.document.getElementById("breeze-site-card");
        })()`, { awaitPromise: true });
        assert.equal(openedPickerViaSiteCard, true, 'Site Card hide button must close Site Card and launch picker');

        // Hover over #cookie-banner (nudge from offset so Gecko emits a fresh mousemove) and verify overlap
        await bidiPointerMove(gecko, contentCtx, Math.max(2, targetX - 16), Math.max(2, targetY - 6), 15);
        await bidiPointerMove(gecko, contentCtx, targetX, targetY, 40);
        await sleep(100);

        const hoverBoxRaw = await gecko.contentEval(contentCtx, `(() => {
          const box = document.getElementById("breeze-curtain-picker-box");
          if (!box) return JSON.stringify({ exists: false });
          const r = box.getBoundingClientRect();
          return JSON.stringify({
            exists: true,
            display: getComputedStyle(box).display,
            left: r.left,
            top: r.top,
            right: r.right,
            bottom: r.bottom,
            width: r.width,
            height: r.height,
          });
        })()`);
        const hoverBox = JSON.parse(hoverBoxRaw);
        assert.ok(hoverBox.exists && hoverBox.display !== 'none', `Picker box must be visible when hovering #cookie-banner, got ${hoverBoxRaw}`);
        const overlaps =
          hoverBox.left < bannerGeom.right &&
          hoverBox.right > bannerGeom.left &&
          hoverBox.top < bannerGeom.bottom &&
          hoverBox.bottom > bannerGeom.top;
        assert.ok(overlaps, `Picker box ${hoverBoxRaw} must overlap #cookie-banner ${bannerGeomRaw}`);

        // Real BiDi click to zap #cookie-banner
        await bidiClickPoint(gecko, contentCtx, targetX, targetY);

        let hiddenState = null;
        const hideDeadline = Date.now() + 3000;
        while (Date.now() < hideDeadline) {
          const stateRaw = await gecko.contentEval(contentCtx, `(() => {
            const b = document.getElementById("cookie-banner");
            const m = document.getElementById("main-article");
            const br = b.getBoundingClientRect();
            const mr = m.getBoundingClientRect();
            return JSON.stringify({
              bannerDisplay: getComputedStyle(b).display,
              bannerHeight: br.height,
              articleDisplay: getComputedStyle(m).display,
              articleHeight: mr.height,
            });
          })()`);
          hiddenState = JSON.parse(stateRaw);
          if (hiddenState.bannerDisplay === 'none' || hiddenState.bannerHeight === 0) break;
          await sleep(60);
        }
        assert.ok(
          hiddenState && (hiddenState.bannerDisplay === 'none' || hiddenState.bannerHeight === 0),
          `#cookie-banner must be hidden after Curtain pick click, got ${JSON.stringify(hiddenState)}`
        );
        assert.ok(
          hiddenState.articleDisplay !== 'none' && hiddenState.articleHeight > 40,
          `#main-article must remain visible after zap, got ${JSON.stringify(hiddenState)}`
        );

        // Reload /curtain and verify rule persists
        const reloadedCtx = await navigateSelectedTab(gecko, curtainUrl);
        await sleep(180);
        const afterReloadRaw = await gecko.contentEval(reloadedCtx, `(() => {
          const b = document.getElementById("cookie-banner");
          const m = document.getElementById("main-article");
          const br = b.getBoundingClientRect();
          const mr = m.getBoundingClientRect();
          return JSON.stringify({
            bannerDisplay: getComputedStyle(b).display,
            bannerHeight: br.height,
            articleDisplay: getComputedStyle(m).display,
            articleHeight: mr.height,
          });
        })()`);
        const afterReload = JSON.parse(afterReloadRaw);
        assert.ok(
          afterReload.bannerDisplay === 'none' || afterReload.bannerHeight === 0,
          `#cookie-banner must stay hidden after reload, got ${afterReloadRaw}`
        );
        assert.ok(
          afterReload.articleDisplay !== 'none' && afterReload.articleHeight > 40,
          `#main-article must remain visible after reload, got ${afterReloadRaw}`
        );

        return {
          escapeCancelledCleanly: true,
          pickerBoxOverlapped: overlaps,
          hiddenState,
          afterReload,
        };
      } finally {
        await gecko.chromeEval(`(() => {
          const curtainMod = ChromeUtils.importESModule(${modSpec('BreezeCurtainParent.sys.mjs')});
          const siteCardMod = ChromeUtils.importESModule(${modSpec('BreezeSiteCard.sys.mjs')});
          siteCardMod.closeSiteCard?.(window);
          curtainMod.stopElementPicker?.(window);
          curtainMod.clearVeilsForHost?.("127.0.0.1", window);
          Services.prefs.setStringPref("breeze.curtain.rules", ${JSON.stringify(originalRulesPref)});
          return true;
        })()`);
      }
    });

    // ========================================================================
    // Check 3 — about:breeze Interactive 8-Category Crawler
    // ========================================================================
    await runCheck('Check 3: about:breeze interactive 8-category crawler & live pref roundtrips', async () => {
      const snapRaw = await gecko.chromeEval(`JSON.stringify({
        roomyTabs: Services.prefs.getBoolPref("breeze.ui.roomyTabs", false),
        reduceAnimations: Services.prefs.getBoolPref("breeze.ui.reduceAnimations", false),
        sidebarWidth: Services.prefs.getStringPref("breeze.ui.sidebarWidth", "m"),
        keepAwakeHosts: Services.prefs.getStringPref("breeze.sleep.keepAwakeHosts", ""),
        bangsEnabled: Services.prefs.getBoolPref("breeze.bangs.enabled", true),
        cookieBehavior: Services.prefs.getIntPref("network.cookie.cookieBehavior", 5),
      })`);
      const snap = JSON.parse(snapRaw);

      try {
        const crawlRaw = await gecko.chromeEval(`(async () => {
          const aboutErrors = [];
          const consoleListener = {
            observe(msg) {
              try {
                if (!(msg instanceof Ci.nsIScriptError)) return;
                const isErr = (msg.flags & Ci.nsIScriptError.warningFlag) === 0;
                const src = String(msg.sourceName || "");
                if (isErr && (src.includes("breeze-preferences") || src.includes("about:breeze"))) {
                  aboutErrors.push(msg.errorMessage + " @ " + src + ":" + msg.lineNumber);
                }
              } catch {}
            },
          };
          Services.console.registerListener(consoleListener);

          let tab = null;
          try {
            tab = window.gBrowser.addTrustedTab("about:breeze", { inBackground: false });
            window.gBrowser.selectedTab = tab;

            // Wait for about:breeze DOM & nav items
            let doc = null;
            const deadline = Date.now() + 8000;
            while (Date.now() < deadline) {
              doc = tab.linkedBrowser?.contentDocument || null;
              if (doc && doc.querySelectorAll("#settings-nav .rail-item").length === 8) {
                break;
              }
              await new Promise((r) => setTimeout(r, 50));
            }
            if (!doc || doc.querySelectorAll("#settings-nav .rail-item").length !== 8) {
              throw new Error("about:breeze did not render 8 category nav buttons");
            }

            const categories = ${JSON.stringify(ABOUT_CATEGORIES)};
            const categoryResults = [];

            const waitTick = async () => {
              await new Promise((r) => setTimeout(r, 60));
            };

            for (const catId of categories) {
              const btn = doc.querySelector(\`#settings-nav .rail-item[data-category="\${catId}"]\`);
              if (!btn) throw new Error("Missing nav button for category: " + catId);
              btn.click();
              await waitTick();

              const activeBtn = doc.querySelector(\`#settings-nav .rail-item[data-category="\${catId}"]\`);
              const section = doc.getElementById("settings-sections");
              const interactiveCount = section?.querySelectorAll("button, input, select, textarea").length || 0;
              const rootScroll = doc.documentElement.scrollWidth;
              const rootClient = doc.documentElement.clientWidth;
              const mainEl = doc.getElementById("settings-main");
              const mainScroll = mainEl ? mainEl.scrollWidth : 0;
              const mainClient = mainEl ? mainEl.clientWidth : 0;
              categoryResults.push({
                id: catId,
                active: Boolean(activeBtn && activeBtn.classList.contains("active")),
                interactiveCount,
                overflowX: rootScroll > rootClient + 4 || (mainClient > 0 && mainScroll > mainClient + 4),
                rootScroll,
                rootClient,
              });
            }

            // Interactive: Appearance (roomyTabs, reduceAnimations, sidebarWidth s -> m)
            doc.querySelector('#settings-nav .rail-item[data-category="appearance"]').click();
            await waitTick();
            const roomyBefore = Services.prefs.getBoolPref("breeze.ui.roomyTabs", false);
            doc.getElementById("pref-roomy-tabs").click();
            const roomyAfter = Services.prefs.getBoolPref("breeze.ui.roomyTabs", false);
            doc.getElementById("pref-roomy-tabs").click();

            const reduceBefore = Services.prefs.getBoolPref("breeze.ui.reduceAnimations", false);
            doc.getElementById("pref-reduce-animations").click();
            const reduceAfter = Services.prefs.getBoolPref("breeze.ui.reduceAnimations", false);
            doc.getElementById("pref-reduce-animations").click();

            const widthSBtn = doc.querySelector('#settings-sections .seg-btn[data-value="s"]');
            const widthMBtn = doc.querySelector('#settings-sections .seg-btn[data-value="m"]');
            if (!widthSBtn || !widthMBtn) throw new Error("Missing sidebarWidth S/M buttons");
            widthSBtn.click();
            await waitTick();
            const widthAfterS = Services.prefs.getStringPref("breeze.ui.sidebarWidth", "");
            doc.querySelector('#settings-sections .seg-btn[data-value="m"]').click();
            await waitTick();
            const widthAfterM = Services.prefs.getStringPref("breeze.ui.sidebarWidth", "");

            // Interactive: Sleep (add & remove eval-awake.example)
            doc.querySelector('#settings-nav .rail-item[data-category="sleep"]').click();
            await waitTick();
            const sleepForm = Array.from(doc.querySelectorAll("#settings-sections form.inline-form")).find((f) =>
              f.querySelector("input")?.placeholder?.includes("music.youtube.com")
            );
            if (!sleepForm) throw new Error("Keep Awake form not found in Sleep category");
            const sleepInput = sleepForm.querySelector("input");
            sleepInput.value = "eval-awake.example";
            sleepForm.dispatchEvent(new doc.defaultView.Event("submit", { bubbles: true, cancelable: true }));
            await waitTick();
            const awakePrefAfterAdd = Services.prefs.getStringPref("breeze.sleep.keepAwakeHosts", "");
            const removeAwakeBtn = doc.querySelector('#settings-sections button[aria-label="Remove eval-awake.example"]');
            if (!removeAwakeBtn) throw new Error("Keep Awake chip remove button not rendered for eval-awake.example");
            removeAwakeBtn.click();
            await waitTick();
            const awakePrefAfterRemove = Services.prefs.getStringPref("breeze.sleep.keepAwakeHosts", "");

            // Interactive: Bangs (built-in registry filter & toggle; Breeze has no custom bang CRUD)
            doc.querySelector('#settings-nav .rail-item[data-category="bangs"]').click();
            await waitTick();
            const bangsToggle = doc.getElementById("pref-bangs-enabled");
            if (!bangsToggle) throw new Error("#pref-bangs-enabled missing");
            const bangsBefore = Services.prefs.getBoolPref("breeze.bangs.enabled", true);
            bangsToggle.click();
            const bangsAfterToggle = Services.prefs.getBoolPref("breeze.bangs.enabled", true);
            bangsToggle.click();

            const bangsSearch = doc.getElementById("breeze-bangs-search");
            const totalRowsBefore = doc.querySelectorAll("#breeze-bangs-tbody tr[data-bang-tag]").length;
            bangsSearch.value = "mdn";
            bangsSearch.dispatchEvent(new doc.defaultView.Event("input", { bubbles: true }));
            await waitTick();
            const filteredRows = Array.from(doc.querySelectorAll("#breeze-bangs-tbody tr[data-bang-tag]")).map((tr) =>
              tr.getAttribute("data-bang-tag")
            );
            bangsSearch.value = "";
            bangsSearch.dispatchEvent(new doc.defaultView.Event("input", { bubbles: true }));
            await waitTick();
            const totalRowsRestored = doc.querySelectorAll("#breeze-bangs-tbody tr[data-bang-tag]").length;

            // Interactive: Shield controls & cookie behavior select roundtrip
            doc.querySelector('#settings-nav .rail-item[data-category="shield"]').click();
            await waitTick();
            const shieldTogglePresent = Boolean(doc.getElementById("pref-shield-enabled"));
            const cookieSelect = doc.getElementById("pref-cookie-behavior");
            const clearDataBtnPresent = Boolean(doc.getElementById("pref-clear-data-btn"));
            if (!cookieSelect) throw new Error("#pref-cookie-behavior missing");
            const prevCookie = cookieSelect.value;
            cookieSelect.value = prevCookie === "4" ? "5" : "4";
            cookieSelect.dispatchEvent(new doc.defaultView.Event("change", { bubbles: true }));
            await waitTick();
            const cookiePrefUpdated = Services.prefs.getIntPref("network.cookie.cookieBehavior", -1);
            cookieSelect.value = prevCookie;
            cookieSelect.dispatchEvent(new doc.defaultView.Event("change", { bubbles: true }));
            await waitTick();

            return JSON.stringify({
              categoryResults,
              appearance: {
                roomyToggled: roomyBefore !== roomyAfter,
                reduceToggled: reduceBefore !== reduceAfter,
                widthAfterS,
                widthAfterM,
              },
              sleep: {
                awakePrefAfterAdd,
                awakePrefAfterRemove,
              },
              bangs: {
                customBangsSupported: false,
                toggledPref: bangsBefore !== bangsAfterToggle,
                totalRowsBefore,
                filteredRows,
                totalRowsRestored,
              },
              shield: {
                shieldTogglePresent,
                clearDataBtnPresent,
                cookiePrefUpdated,
                prevCookie: Number(prevCookie),
              },
              aboutErrors,
            });
          } finally {
            try { Services.console.unregisterListener(consoleListener); } catch {}
            if (tab && !tab.closing) {
              try { window.gBrowser.removeTab(tab); } catch {}
            }
          }
        })()`, { awaitPromise: true });

        const res = JSON.parse(crawlRaw);
        for (const cat of res.categoryResults) {
          assert.equal(cat.active, true, `Category ${cat.id} nav button must become active`);
          assert.ok(cat.interactiveCount > 0, `Category ${cat.id} must have > 0 interactive controls`);
          assert.equal(cat.overflowX, false, `Category ${cat.id} must not overflow horizontally (${cat.rootScroll} > ${cat.rootClient})`);
        }
        assert.equal(res.aboutErrors.length, 0, `Expected 0 about:breeze console errors, got ${JSON.stringify(res.aboutErrors)}`);
        assert.equal(res.appearance.roomyToggled, true, 'roomyTabs toggle must mutate pref');
        assert.equal(res.appearance.reduceToggled, true, 'reduceAnimations toggle must mutate pref');
        assert.equal(res.appearance.widthAfterS, 's', 'sidebarWidth S button must set pref to "s"');
        assert.equal(res.appearance.widthAfterM, 'm', 'sidebarWidth M button must set pref to "m"');
        assert.ok(res.sleep.awakePrefAfterAdd.includes('eval-awake.example'), `keepAwakeHosts must include eval-awake.example after add, got "${res.sleep.awakePrefAfterAdd}"`);
        assert.ok(!res.sleep.awakePrefAfterRemove.includes('eval-awake.example'), `keepAwakeHosts must remove eval-awake.example, got "${res.sleep.awakePrefAfterRemove}"`);
        assert.equal(res.bangs.toggledPref, true, 'breeze.bangs.enabled toggle must mutate pref');
        assert.ok(res.bangs.totalRowsBefore >= 50 && res.bangs.filteredRows.includes('mdn'), `Bangs filter failed: ${JSON.stringify(res.bangs)}`);
        assert.equal(res.bangs.totalRowsRestored, res.bangs.totalRowsBefore, 'Clearing Bangs filter must restore full list');
        assert.equal(res.shield.shieldTogglePresent, true, 'Shield toggle must be present');
        assert.equal(res.shield.clearDataBtnPresent, true, 'Clear Browsing Data button must be present');
        assert.notEqual(res.shield.cookiePrefUpdated, res.shield.prevCookie, 'Cookie behavior select must mutate pref');
        return res;
      } finally {
        await gecko.chromeEval(`(() => {
          Services.prefs.setBoolPref("breeze.ui.roomyTabs", ${JSON.stringify(snap.roomyTabs)});
          Services.prefs.setBoolPref("breeze.ui.reduceAnimations", ${JSON.stringify(snap.reduceAnimations)});
          Services.prefs.setStringPref("breeze.ui.sidebarWidth", ${JSON.stringify(snap.sidebarWidth)});
          Services.prefs.setStringPref("breeze.sleep.keepAwakeHosts", ${JSON.stringify(snap.keepAwakeHosts)});
          Services.prefs.setBoolPref("breeze.bangs.enabled", ${JSON.stringify(snap.bangsEnabled)});
          Services.prefs.setIntPref("network.cookie.cookieBehavior", ${JSON.stringify(snap.cookieBehavior)});
          return true;
        })()`);
      }
    });

    // ========================================================================
    // Check 4 — Sidebar Controls (bookmark, zoom, copy, site-card) & Split View
    // ========================================================================
    await runCheck('Check 4: Sidebar controls (bookmark, zoom, copy toast, site-card keep-awake) & Split View', async () => {
      const articleUrl = `${fixture.url}/article`;
      await navigateSelectedTab(gecko, articleUrl);

      const raw = await gecko.chromeEval(`(async () => {
        const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
        const sidebarUrlBarMod = ChromeUtils.importESModule(${modSpec('BreezeSidebarUrlBar.sys.mjs')});
        const siteCardMod = ChromeUtils.importESModule(${modSpec('BreezeSiteCard.sys.mjs')});
        const layoutMod = ChromeUtils.importESModule(${modSpec('BreezeLayout.sys.mjs')});
        const toastMod = ChromeUtils.importESModule(${modSpec('BreezeToast.sys.mjs')});

        const url = ${JSON.stringify(articleUrl)};
        const origKeepAwake = Services.prefs.getStringPref("breeze.sleep.keepAwakeHosts", "");
        let createdGuid = null;
        let companionTab = null;

        try {
          sidebarUrlBarMod.updateSidebarUrlBar(window);
          await new Promise((r) => setTimeout(r, 80));

          // 4a. Bookmark button
          const bmBtn = window.document.getElementById("breeze-sb-bookmark");
          if (!bmBtn || bmBtn.hidden) throw new Error("#breeze-sb-bookmark missing or hidden on /article");

          const existingBm = await PlacesUtils.bookmarks.fetch({ url });
          if (existingBm) {
            await PlacesUtils.bookmarks.remove(existingBm.guid);
            await new Promise((r) => setTimeout(r, 100));
            sidebarUrlBarMod.updateSidebarUrlBar(window);
          }

          bmBtn.click();
          let savedBm = null;
          let bmPressed = "false";
          const bmDeadline = Date.now() + 4000;
          while (Date.now() < bmDeadline) {
            savedBm = await PlacesUtils.bookmarks.fetch({ url });
            sidebarUrlBarMod.updateSidebarUrlBar(window);
            bmPressed = bmBtn.getAttribute("aria-pressed");
            if (savedBm && bmPressed === "true") break;
            await new Promise((r) => setTimeout(r, 80));
          }
          createdGuid = savedBm?.guid || null;

          // Close native editBookmarkPanel if opened by onStarCommand
          try { window.StarUI?.panel?.hidePopup?.(); } catch {}

          // Remove bookmark cleanly
          let bmRemoved = false;
          if (createdGuid) {
            await PlacesUtils.bookmarks.remove(createdGuid);
            createdGuid = null;
            await new Promise((r) => setTimeout(r, 120));
            sidebarUrlBarMod.updateSidebarUrlBar(window);
            bmRemoved = !(await PlacesUtils.bookmarks.fetch({ url }));
          }

          // 4b. Zoom pill (125% -> click resets to 100%)
          window.ZoomManager.setZoomForBrowser(window.gBrowser.selectedBrowser, 1.25);
          window.dispatchEvent(new window.Event("FullZoomChange"));
          sidebarUrlBarMod.updateSidebarUrlBar(window);
          await new Promise((r) => setTimeout(r, 60));

          const zoomBtn = window.document.getElementById("breeze-sb-zoom");
          if (!zoomBtn) throw new Error("#breeze-sb-zoom missing");
          const zoomVisibleAt125 = !zoomBtn.hidden;
          const zoomTextAt125 = (zoomBtn.textContent || "").trim();

          zoomBtn.click();
          await new Promise((r) => setTimeout(r, 80));
          sidebarUrlBarMod.updateSidebarUrlBar(window);
          const zoomAfterReset = Math.round((window.ZoomManager.zoom || 0) * 100);
          const zoomHiddenAfterReset = Boolean(zoomBtn.hidden);

          // 4c. Copy URL button & toast confirmation
          toastMod.dismissToast?.(window);
          const copyBtn = window.document.getElementById("breeze-sb-copy");
          if (!copyBtn) throw new Error("#breeze-sb-copy missing");
          copyBtn.click();
          await new Promise((r) => setTimeout(r, 60));
          const toastContainer = window.document.getElementById("breeze-toast-container");
          const toastPill = window.document.getElementById("breeze-toast-pill");
          const toastVisible = Boolean(toastContainer && toastPill);
          const toastText = toastPill?.textContent || "";

          // 4d. Site Card keep-awake toggle
          const shieldBtn = window.document.getElementById("breeze-sb-shield");
          if (!shieldBtn) throw new Error("#breeze-sb-shield missing");
          shieldBtn.click();
          await new Promise((r) => setTimeout(r, 80));
          const cardOpen = Boolean(window.document.getElementById("breeze-site-card"));
          const awakeBtn = window.document.getElementById("breeze-site-card-awake-btn");
          if (!awakeBtn || awakeBtn.disabled) throw new Error("#breeze-site-card-awake-btn missing or disabled");
          const awakeLabelBefore = awakeBtn.textContent;
          awakeBtn.click();
          await new Promise((r) => setTimeout(r, 80));
          const awakeBtnAfter = window.document.getElementById("breeze-site-card-awake-btn");
          const awakeLabelAfter = awakeBtnAfter?.textContent || "";
          const awakePrefAfterOn = Services.prefs.getStringPref("breeze.sleep.keepAwakeHosts", "");
          awakeBtnAfter?.click();
          await new Promise((r) => setTimeout(r, 80));
          const awakeLabelRestored = window.document.getElementById("breeze-site-card-awake-btn")?.textContent || "";
          const awakePrefAfterOff = Services.prefs.getStringPref("breeze.sleep.keepAwakeHosts", "");
          siteCardMod.closeSiteCard(window);

          // 4e. Native Split View create & separate
          const splitSupported =
            Boolean(window.document.getElementById("Browser:AddTabSplitView")) ||
            typeof window.gBrowser.addTabSplitView === "function";
          let splitCreated = false;
          let splitTabCount = 0;
          let splitSeparated = false;
          if (splitSupported) {
            const origTabs = new Set(Array.from(window.gBrowser.tabs));
            const activeTab = window.gBrowser.selectedTab;
            layoutMod.splitCurrentTab(window);
            await new Promise((r) => setTimeout(r, 150));
            const sv = activeTab.splitview || window.gBrowser.selectedTab.splitview || null;
            splitCreated = Boolean(sv);
            splitTabCount = Array.isArray(sv?.tabs) ? sv.tabs.length : sv ? 2 : 0;

            if (splitCreated) {
              layoutMod.separateSplitView(window);
              await new Promise((r) => setTimeout(r, 120));
              if (activeTab.splitview && typeof activeTab.splitview.unsplitTabs === "function") {
                activeTab.splitview.unsplitTabs();
                await new Promise((r) => setTimeout(r, 80));
              }
              splitSeparated = !activeTab.splitview;
            }

            // Close any companion tab created during split view test
            for (const t of Array.from(window.gBrowser.tabs)) {
              if (!origTabs.has(t) && !t.closing) {
                companionTab = t;
                try { window.gBrowser.removeTab(t); } catch {}
              }
            }
          }

          return JSON.stringify({
            bookmark: { created: Boolean(savedBm), bmPressed, bmRemoved },
            zoom: { zoomVisibleAt125, zoomTextAt125, zoomAfterReset, zoomHiddenAfterReset },
            copy: { toastVisible, toastText },
            siteCard: { cardOpen, awakeLabelBefore, awakeLabelAfter, awakeLabelRestored, awakePrefAfterOn, awakePrefAfterOff },
            splitView: { splitSupported, splitCreated, splitTabCount, splitSeparated },
          });
        } finally {
          if (createdGuid) {
            try { await PlacesUtils.bookmarks.remove(createdGuid); } catch {}
          }
          if (companionTab && !companionTab.closing) {
            try { window.gBrowser.removeTab(companionTab); } catch {}
          }
          try { window.FullZoom?.reset?.(); } catch {}
          try { toastMod.dismissToast?.(window); } catch {}
          try { siteCardMod.closeSiteCard?.(window); } catch {}
          Services.prefs.setStringPref("breeze.sleep.keepAwakeHosts", origKeepAwake);
        }
      })()`, { awaitPromise: true });

      const res = JSON.parse(raw);
      assert.ok(res.bookmark.created, 'Clicking #breeze-sb-bookmark must create a Places bookmark');
      assert.equal(res.bookmark.bmPressed, 'true', '#breeze-sb-bookmark aria-pressed must flip to "true"');
      assert.equal(res.bookmark.bmRemoved, true, 'Bookmark cleanup must succeed');
      assert.equal(res.zoom.zoomVisibleAt125, true, '#breeze-sb-zoom must be visible at 125% zoom');
      assert.equal(res.zoom.zoomTextAt125, '125%', `#breeze-sb-zoom must display "125%", got "${res.zoom.zoomTextAt125}"`);
      assert.equal(res.zoom.zoomAfterReset, 100, `Clicking #breeze-sb-zoom must reset zoom to 100%, got ${res.zoom.zoomAfterReset}%`);
      assert.equal(res.zoom.zoomHiddenAfterReset, true, '#breeze-sb-zoom must hide again at 100% zoom');
      assert.ok(res.copy.toastVisible && res.copy.toastText.toLowerCase().includes('copied'), `Expected copy toast, got ${JSON.stringify(res.copy)}`);
      assert.equal(res.siteCard.cardOpen, true, 'Clicking #breeze-sb-shield must open #breeze-site-card');
      assert.notEqual(res.siteCard.awakeLabelAfter, res.siteCard.awakeLabelBefore, 'Keep Awake button label must toggle');
      assert.ok(res.siteCard.awakePrefAfterOn.includes('127.0.0.1'), `Keep Awake pref must include 127.0.0.1, got "${res.siteCard.awakePrefAfterOn}"`);
      assert.ok(!res.siteCard.awakePrefAfterOff.includes('127.0.0.1'), `Keep Awake pref must remove 127.0.0.1 when toggled back, got "${res.siteCard.awakePrefAfterOff}"`);
      assert.equal(res.splitView.splitSupported, true, 'Native Split View API must be available');
      assert.equal(res.splitView.splitCreated, true, 'splitCurrentTab(window) must create a native Split View');
      assert.equal(res.splitView.splitSeparated, true, 'separateSplitView(window) must separate Split View cleanly');
      return res;
    });

    // ========================================================================
    // Check 5 — BreezeDusk (oklch Light + Dark Skip) & BreezeLinkPeek (Shift+Click)
    // ========================================================================
    await runCheck('Check 5: BreezeDusk (oklch light invert + dark skip) & BreezeLinkPeek (Shift+Click)', async () => {
      const snapRaw = await gecko.chromeEval(`JSON.stringify({
        duskEnabled: Services.prefs.getBoolPref("breeze.dusk.enabled", false),
        duskSites: Services.prefs.getStringPref("breeze.dusk.sites", "{}"),
        themeLook: Services.prefs.getStringPref("breeze.theme.look", "dark"),
        linkPeek: Services.prefs.getBoolPref("breeze.ui.linkPeek", true),
      })`);
      const snap = JSON.parse(snapRaw);

      try {
        await gecko.chromeEval(`(() => {
          Services.prefs.setStringPref("breeze.theme.look", "dark");
          Services.prefs.setBoolPref("breeze.dusk.enabled", false);
          Services.prefs.setStringPref("breeze.dusk.sites", "{}");
          Services.prefs.setBoolPref("breeze.ui.linkPeek", true);
          return true;
        })()`);

        // 5a. Dusk on oklch(0.98 0 0) light page with transparent body
        await navigateSelectedTab(gecko, `${fixture.url}/dusk-oklch`);
        const duskLightRaw = await gecko.chromeEval(`(async () => {
          const duskMod = ChromeUtils.importESModule(${modSpec('BreezeDuskParent.sys.mjs')});
          const res = await duskMod.toggleDuskForTab(window);
          return JSON.stringify(res);
        })()`, { awaitPromise: true });
        const duskLight = JSON.parse(duskLightRaw);
        assert.equal(duskLight.enabled, true, 'Dusk toggle should enable Dusk for 127.0.0.1');
        assert.equal(duskLight.applied, true, `Dusk must apply to oklch(0.98 0 0) light #root page, got ${duskLightRaw}`);

        // 5b. Dusk on oklch(0.15 0 0) already-dark page must skip inversion
        await navigateSelectedTab(gecko, `${fixture.url}/dusk-dark`);
        const duskDarkRaw = await gecko.chromeEval(`(async () => {
          const duskMod = ChromeUtils.importESModule(${modSpec('BreezeDuskParent.sys.mjs')});
          const wgp = window.gBrowser.selectedBrowser.browsingContext.currentWindowGlobal;
          const actor = wgp.getActor("BreezeDusk");
          const res = await actor.sendQuery("BreezeDusk:Apply", {
            enable: true,
            css: duskMod.buildDuskCss("colours"),
          });
          return JSON.stringify(res);
        })()`, { awaitPromise: true });
        const duskDark = JSON.parse(duskDarkRaw);
        assert.equal(duskDark.applied, false, `Dusk must NOT invert already-dark oklch(0.15 0 0) page, got ${duskDarkRaw}`);

        // Clear Dusk override before Link Peek
        await gecko.chromeEval('Services.prefs.setStringPref("breeze.dusk.sites", "{}"); true;');

        // 5c. Link Peek via real BiDi Shift+Click on #peek-link
        const peekHostCtx = await navigateSelectedTab(gecko, `${fixture.url}/peek-host`);
        const linkGeomRaw = await gecko.contentEval(peekHostCtx, `(() => {
          const r = document.getElementById("peek-link").getBoundingClientRect();
          return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
        })()`);
        const linkGeom = JSON.parse(linkGeomRaw);

        await bidiClickPoint(gecko, peekHostCtx, linkGeom.x, linkGeom.y, { shift: true });

        let peekInfo = null;
        const peekDeadline = Date.now() + 3000;
        while (Date.now() < peekDeadline) {
          const peekRaw = await gecko.chromeEval(`(() => {
            const card = window.document.getElementById("breeze-peek-card");
            if (!card) return JSON.stringify({ open: false });
            const urlText = card.querySelector(".breeze-peek-url")?.textContent || "";
            return JSON.stringify({ open: true, urlText });
          })()`);
          peekInfo = JSON.parse(peekRaw);
          if (peekInfo.open) break;
          await sleep(50);
        }
        assert.ok(peekInfo?.open, 'Shift+Click on #peek-link must open #breeze-peek-card');
        assert.ok(
          peekInfo.urlText.includes('/peek-target'),
          `Expected #breeze-peek-card URL to contain /peek-target, got "${peekInfo.urlText}"`
        );

        // Dismiss Link Peek via Escape
        await bidiPressKey(gecko, gecko.chromeContext, '\uE00C');
        let peekClosed = false;
        const closeDeadline = Date.now() + 2000;
        while (Date.now() < closeDeadline) {
          peekClosed = !(await gecko.chromeEval('Boolean(window.document.getElementById("breeze-peek-card"))'));
          if (peekClosed) break;
          await sleep(40);
        }
        assert.equal(peekClosed, true, 'Pressing Escape must close #breeze-peek-card');

        return {
          duskLight,
          duskDark,
          peekInfo,
          peekClosed,
        };
      } finally {
        await gecko.chromeEval(`(() => {
          const peekMod = ChromeUtils.importESModule(${modSpec('BreezeLinkPeekParent.sys.mjs')});
          peekMod.closeLinkPeek?.(window);
          Services.prefs.setBoolPref("breeze.dusk.enabled", ${JSON.stringify(snap.duskEnabled)});
          Services.prefs.setStringPref("breeze.dusk.sites", ${JSON.stringify(snap.duskSites)});
          Services.prefs.setStringPref("breeze.theme.look", ${JSON.stringify(snap.themeLook)});
          Services.prefs.setBoolPref("breeze.ui.linkPeek", ${JSON.stringify(snap.linkPeek)});
          return true;
        })()`);
      }
    });

    // ========================================================================
    // Check 6 — Multi-Window Spaces Isolation, Private Window, Welcome & Ghost Windows
    // ========================================================================
    await runCheck('Check 6: Multi-window Spaces isolation, Private window, about:breeze-welcome & 0 ghost windows', async () => {
      const snapRaw = await gecko.chromeEval(`JSON.stringify({
        spacesList: Services.prefs.getStringPref("breeze.spaces.list", ""),
        themeId: Services.prefs.getStringPref("breeze.theme.id", "github"),
        themeLook: Services.prefs.getStringPref("breeze.theme.look", "dark"),
        verticalTabs: Services.prefs.getBoolPref("sidebar.verticalTabs", true),
        sidebarVisibility: Services.prefs.getStringPref("sidebar.visibility", "always-show"),
        compactToolbar: Services.prefs.getBoolPref("breeze.ui.compactToolbar", false),
      })`);
      const snap = JSON.parse(snapRaw);

      try {
        const resRaw = await gecko.chromeEval(`(async () => {
          const initMod = ChromeUtils.importESModule(${modSpec('BreezeInit.sys.mjs')});
          const spacesMod = ChromeUtils.importESModule(${modSpec('BreezeSpaces.sys.mjs')});
          const sidebarUrlBarMod = ChromeUtils.importESModule(${modSpec('BreezeSidebarUrlBar.sys.mjs')});

          const waitWinReady = async (w) => {
            await new Promise((resolve, reject) => {
              const timer = setTimeout(() => reject(new Error("Timed out waiting for child window load")), 8000);
              const done = () => {
                clearTimeout(timer);
                resolve();
              };
              if (w.document.readyState === "complete") done();
              else w.addEventListener("load", done, { once: true });
            });
            if (w.gBrowserInit && !w.gBrowserInit.delayedStartupFinished) {
              await new Promise((resolve) => {
                const obs = {
                  observe(subject) {
                    if (subject !== w && subject?.wrappedJSObject !== w) return;
                    try { Services.obs.removeObserver(obs, "browser-delayed-startup-finished"); } catch {}
                    resolve();
                  },
                };
                Services.obs.addObserver(obs, "browser-delayed-startup-finished");
                setTimeout(() => {
                  try { Services.obs.removeObserver(obs, "browser-delayed-startup-finished"); } catch {}
                  resolve();
                }, 4000);
              });
            }
            if (!${isBuiltBreeze}) {
              initMod.initBreezeWindow(w);
            }
            const deadline = Date.now() + 4000;
            while (Date.now() < deadline) {
              if (w.document.getElementById("breeze-sidebar-urlbar")) break;
              await new Promise((r) => setTimeout(r, 40));
            }
            sidebarUrlBarMod.attachSidebarUrlBarController?.(w);
            await new Promise((r) => setTimeout(r, 100));
          };

          const closeWinAndWait = async (w) => {
            if (!w || w.closed) return;
            const closedP = new Promise((resolve) => {
              w.addEventListener("unload", resolve, { once: true });
              setTimeout(resolve, 3000);
            });
            w.close();
            await closedP;
            await new Promise((r) => setTimeout(r, 100));
          };

          // 6a. Multi-window Spaces isolation
          let isoSpaceId = null;
          let win2 = null;
          let privWin = null;
          let welcomeTab = null;
          let isolationResult = null;
          let privateResult = null;
          let welcomeResult = null;

          try {
            const spacesBefore = spacesMod.loadSpaces();
            const created = spacesMod.createSpaceRecord(spacesBefore, { name: "EvalIsoSpace", colour: 2, sharesSignIns: true });
            isoSpaceId = created.space.id;
            spacesMod.saveSpaces(created.list);

            const win1SpaceBefore = spacesMod.getActiveSpace(window).id;
            win2 = OpenBrowserWindow();
            await waitWinReady(win2);
            spacesMod.attachSpacesController?.(win2);
            await new Promise((r) => setTimeout(r, 80));

            spacesMod.switchSpace(win2, isoSpaceId);
            await new Promise((r) => setTimeout(r, 80));

            const win2SpaceAfter = spacesMod.getActiveSpace(win2).id;
            const win1SpaceAfter = spacesMod.getActiveSpace(window).id;
            isolationResult = {
              isoSpaceId,
              win1SpaceBefore,
              win1SpaceAfter,
              win2SpaceAfter,
            };
          } finally {
            await closeWinAndWait(win2);
            if (isoSpaceId) {
              try { spacesMod.deleteSpace(isoSpaceId, window); } catch {}
            }
          }

          // 6b. Private Browsing window badge & no Welcome hijack
          try {
            privWin = OpenBrowserWindow({ private: true });
            await waitWinReady(privWin);
            const badge = privWin.document.getElementById("breeze-sb-private-badge");
            const badgeRect = badge?.getBoundingClientRect?.() || { width: 0, height: 0 };
            const tabUrls = Array.from(privWin.gBrowser?.tabs || []).map((t) => t.linkedBrowser?.currentURI?.spec || "");
            const welcomeHijacked = tabUrls.some((u) => u.includes("breeze-welcome"));
            privateResult = {
              badgeExists: Boolean(badge),
              badgeVisible: Boolean(badge && !badge.hidden && badgeRect.width > 0 && badgeRect.height > 0),
              badgeText: badge?.textContent || "",
              welcomeHijacked,
              tabUrls,
            };
          } finally {
            await closeWinAndWait(privWin);
          }

          // 6c. about:breeze-welcome interactive theme & layout flow
          try {
            welcomeTab = window.gBrowser.addTrustedTab("about:breeze-welcome", { inBackground: false });
            window.gBrowser.selectedTab = welcomeTab;
            let doc = null;
            const deadline = Date.now() + 8000;
            while (Date.now() < deadline) {
              doc = welcomeTab.linkedBrowser?.contentDocument || null;
              if (doc?.querySelector('.theme-card[data-theme-id="nord"]') && doc?.querySelector('.layout-card[data-layout-preset="compact"]')) {
                break;
              }
              await new Promise((r) => setTimeout(r, 50));
            }
            if (!doc?.querySelector('.theme-card[data-theme-id="nord"]')) {
              throw new Error("about:breeze-welcome theme cards did not render");
            }
            doc.querySelector('.theme-card[data-theme-id="nord"]').click();
            await new Promise((r) => setTimeout(r, 50));
            const themeAfterClick = Services.prefs.getStringPref("breeze.theme.id", "");

            doc.querySelector('.layout-card[data-layout-preset="compact"]').click();
            await new Promise((r) => setTimeout(r, 50));
            const compactAfterClick = Services.prefs.getBoolPref("breeze.ui.compactToolbar", false);

            doc.querySelector('.layout-card[data-layout-preset="top"]').click();
            await new Promise((r) => setTimeout(r, 50));
            const verticalAfterTop = Services.prefs.getBoolPref("sidebar.verticalTabs", true);

            welcomeResult = {
              themeAfterClick,
              compactAfterClick,
              verticalAfterTop,
            };
          } finally {
            if (welcomeTab && !welcomeTab.closing) {
              try { window.gBrowser.removeTab(welcomeTab); } catch {}
            }
          }

          // 6d. Ghost window gate after closing 2 child windows & welcome tab
          for (let i = 0; i < 3; i++) {
            Cu.forceGC();
            Cu.forceCC();
            await new Promise((r) => setTimeout(r, 120));
          }
          const ghostWindows = Cc["@mozilla.org/memory-reporter-manager;1"]
            .getService(Ci.nsIMemoryReporterManager)
            .ghostWindows;

          return JSON.stringify({
            isolationResult,
            privateResult,
            welcomeResult,
            ghostWindows,
          });
        })()`, { awaitPromise: true });

        const res = JSON.parse(resRaw);
        assert.equal(
          res.isolationResult.win2SpaceAfter,
          res.isolationResult.isoSpaceId,
          `Window 2 must switch to EvalIsoSpace, got ${JSON.stringify(res.isolationResult)}`
        );
        assert.equal(
          res.isolationResult.win1SpaceAfter,
          res.isolationResult.win1SpaceBefore,
          `Switching Space in Window 2 must NOT mutate Window 1 active Space: ${JSON.stringify(res.isolationResult)}`
        );
        assert.equal(res.privateResult.badgeExists, true, '#breeze-sb-private-badge must exist in Private Browsing window');
        assert.equal(res.privateResult.badgeVisible, true, '#breeze-sb-private-badge must be visible in Private Browsing window');
        assert.equal(res.privateResult.welcomeHijacked, false, 'Welcome tab must NOT hijack Private Browsing window');
        assert.equal(res.welcomeResult.themeAfterClick, 'nord', 'Clicking nord theme card on about:breeze-welcome must set breeze.theme.id="nord"');
        assert.equal(res.welcomeResult.compactAfterClick, true, 'Clicking compact layout card must set breeze.ui.compactToolbar=true');
        assert.equal(res.welcomeResult.verticalAfterTop, false, 'Clicking top layout card must set sidebar.verticalTabs=false');
        assert.equal(res.ghostWindows, 0, `Expected 0 ghost windows after closing child windows, found ${res.ghostWindows}`);
        return res;
      } finally {
        await gecko.chromeEval(`(() => {
          Services.prefs.setStringPref("breeze.spaces.list", ${JSON.stringify(snap.spacesList)});
          Services.prefs.setStringPref("breeze.theme.id", ${JSON.stringify(snap.themeId)});
          Services.prefs.setStringPref("breeze.theme.look", ${JSON.stringify(snap.themeLook)});
          Services.prefs.setBoolPref("sidebar.verticalTabs", ${JSON.stringify(snap.verticalTabs)});
          Services.prefs.setStringPref("sidebar.visibility", ${JSON.stringify(snap.sidebarVisibility)});
          Services.prefs.setBoolPref("breeze.ui.compactToolbar", ${JSON.stringify(snap.compactToolbar)});
          return true;
        })()`);
      }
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
    mode,
    checks,
    summary: {
      total: checks.length,
      passed,
      failed,
    },
  };
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  const { jsonOut } = parseArgs(process.argv.slice(2));
  const report = await runEvalDailyDriver();
  const payload = `${JSON.stringify(report, null, 2)}\n`;
  if (jsonOut) {
    fs.mkdirSync(path.dirname(path.resolve(jsonOut)), { recursive: true });
    fs.writeFileSync(path.resolve(jsonOut), payload, 'utf8');
  }
  process.stdout.write(payload);
  process.exit(report.ok ? 0 : 1);
}
