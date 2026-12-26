#!/usr/bin/env node
/**
 * Next-Gen Evaluation Framework — Pillars 1 & 5
 *
 * 60 Hz Human Trajectory Fuzzer, Real Editor/Fullscreen/Popup Guards,
 * Unified Modal Latency & Cold-Boot Process-Restart Persistence Harness.
 *
 * Implements 6 real-world evaluation checks:
 *   1. 60 Hz Continuous-Motion Floating Sidebar Exit & Hover-Intent Jitter
 *   2. Fullscreen Video/DOM Guard (Sidebar + Top Hover Bar Suppressed)
 *   3. Content-Editor Keyboard Isolation (Alt+A / Alt+S inside <input>)
 *   4. Real OAuth Popup Window Isolation (breeze-popup-window chrome stripping)
 *   5. Unified Floating Modal (Ctrl+K / `> `) + about:newtab Search-Box Hide + Latency Benchmark
 *   6. Cold-Boot Process-Restart SessionStore Persistence Roundtrip (2 separate Gecko processes)
 *
 * Note: Launches Gecko instances strictly sequentially (never concurrently) to respect
 * the 14 GiB host RAM constraint.
 *
 * Usage:
 *   node scripts/eval-human-motion-and-roundtrip.mjs [--json-out=<path>]
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROJECT_ROOT } from './lib/breeze-prefs-parser.mjs';
import { launchGeckoBiDi } from './lib/gecko-bidi.mjs';

const DEFAULT_SPACE_ID = '00000000-0000-0000-0000-000000000001';
const WIN_SPACE_VALUE_KEY = 'breeze-active-space';
const TAB_SPACE_VALUE_KEY = 'breeze-space-id';
const PIN_HOME_URL_KEY = 'breeze-pin-home-url';
const OPEN_FLOATING_URLBAR_P95_CEILING_MS = 60;

function parseArgs(argv) {
  let jsonOut = null;
  let strictTransport = process.env.BREEZE_EVAL_STRICT_TRANSPORT === '1';
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--json-out=')) {
      jsonOut = arg.slice('--json-out='.length).trim() || null;
    } else if (arg === '--json-out' && i + 1 < argv.length) {
      jsonOut = argv[++i].trim() || null;
    } else if (arg === '--strict-transport') {
      strictTransport = true;
    }
  }
  return { jsonOut, strictTransport };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length) - 1;
  const idx = Math.max(0, Math.min(sorted.length - 1, rank));
  return Math.round(sorted[idx] * 100) / 100;
}

function startFixtureServer() {
  const server = http.createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0];
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });

    if (urlPath === '/fullscreen') {
      res.end(`<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Breeze Fullscreen Fixture</title>
  <style>
    html, body { margin: 0; padding: 32px; background: #0d1117; color: #e6edf3; font-family: system-ui, sans-serif; }
    button { padding: 14px 22px; font-size: 16px; border-radius: 8px; border: 1px solid #30363d; background: #238636; color: #fff; cursor: pointer; }
  </style>
</head>
<body>
  <h1>Fullscreen Guard Fixture</h1>
  <button id="fs-btn" type="button">Enter Fullscreen</button>
  <div id="fs-status">normal</div>
  <script>
    const status = document.getElementById("fs-status");
    document.getElementById("fs-btn").addEventListener("click", () => {
      const p = document.documentElement.requestFullscreen?.();
      if (p && typeof p.catch === "function") p.catch((e) => { status.textContent = "err:" + e.message; });
    });
    document.addEventListener("fullscreenchange", () => {
      status.textContent = document.fullscreenElement ? "fullscreen" : "normal";
    });
  </script>
</body>
</html>`);
      return;
    }

    if (urlPath === '/editor') {
      res.end(`<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Breeze Editor Isolation Fixture</title>
  <style>
    body { margin: 0; padding: 40px; background: #0d1117; color: #e6edf3; font-family: system-ui, sans-serif; }
    #ed { width: 340px; height: 40px; padding: 6px 12px; font-size: 16px; border-radius: 6px; border: 1px solid #30363d; background: #161b22; color: #e6edf3; }
  </style>
</head>
<body>
  <h1>Editor Isolation Fixture</h1>
  <input id="ed" type="text" autocomplete="off" spellcheck="false" />
  <script>
    window.__keyLog = [];
    document.addEventListener("keydown", (ev) => {
      window.__keyLog.push({
        key: ev.key,
        code: ev.code,
        altKey: ev.altKey,
        ctrlKey: ev.ctrlKey,
        shiftKey: ev.shiftKey,
        metaKey: ev.metaKey,
        defaultPrevented: ev.defaultPrevented,
        targetId: ev.target && ev.target.id ? ev.target.id : ev.target?.tagName || "",
      });
    }, true);
  </script>
</body>
</html>`);
      return;
    }

    if (urlPath === '/popup-opener') {
      res.end(`<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Breeze OAuth Opener Fixture</title>
  <style>
    body { margin: 0; padding: 40px; background: #0d1117; color: #e6edf3; font-family: system-ui, sans-serif; }
    button { padding: 14px 22px; font-size: 16px; border-radius: 8px; border: 1px solid #30363d; background: #1f6feb; color: #fff; cursor: pointer; }
  </style>
</head>
<body>
  <h1>OAuth Popup Opener</h1>
  <button id="open-popup-btn" type="button">Open OAuth Popup</button>
  <div id="popup-status">idle</div>
  <script>
    window.__popupRef = null;
    document.getElementById("open-popup-btn").addEventListener("click", () => {
      const ref = window.open("/oauth-popup", "breeze_oauth_test", "popup=yes,width=520,height=600");
      window.__popupRef = ref;
      document.getElementById("popup-status").textContent = ref ? "opened" : "blocked";
    });
  </script>
</body>
</html>`);
      return;
    }

    if (urlPath === '/oauth-popup') {
      res.end(`<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>OAuth Test Popup</title>
  <style>
    body { margin: 0; padding: 28px; background: #0d1117; color: #e6edf3; font-family: system-ui, sans-serif; }
  </style>
</head>
<body>
  <h2>OAuth Sign-In</h2>
  <p>Popup window isolation fixture.</p>
</body>
</html>`);
      return;
    }

    if (urlPath === '/personal-home') {
      res.end(`<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Personal Pinned Home</title>
  <style>
    body { margin: 0; padding: 40px; background: #0d1117; color: #e6edf3; font-family: system-ui, sans-serif; }
  </style>
</head>
<body>
  <h1>Personal Pinned Home</h1>
  <p>Pinned tab URL + Personal Space SessionStore persistence fixture.</p>
</body>
</html>`);
      return;
    }

    if (urlPath === '/work-doc') {
      res.end(`<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>EvalWork Persisted Document</title>
  <style>
    body { margin: 0; padding: 40px; background: #0d1117; color: #e6edf3; font-family: system-ui, sans-serif; }
  </style>
</head>
<body>
  <h1>EvalWork Document</h1>
  <p>SessionStore cold-boot process-restart persistence fixture.</p>
</body>
</html>`);
      return;
    }

    res.end(`<!doctype html>
<html>
<head><meta charset="utf-8" /><title>Breeze Eval Fixture</title></head>
<body style="background:#0d1117;color:#e6edf3;font-family:system-ui,sans-serif;padding:40px;">
  <h1>Breeze Eval</h1>
</body>
</html>`);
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

    // If running built Breeze, let BreezeInit's idleDispatch deferred attach finish first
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
    const shortcutsMod = ChromeUtils.importESModule(${modSpec('BreezeShortcuts.sys.mjs')});
    const aboutMod = ChromeUtils.importESModule(${modSpec('BreezeAbout.sys.mjs')});

    aboutMod.registerAboutPages?.();
    cmdMod.registerBreezeUrlbarProvider?.();
    themesMod.attachThemeController?.(window);
    layoutMod.attachLayoutController?.(window);
    spacesMod.attachSpacesController?.(window);
    sidebarUrlBarMod.attachSidebarUrlBarController?.(window);
    shieldMod.attachShieldController?.(window);
    if (!${isBuiltBreeze}) {
      shortcutsMod.attachShortcutsController?.(window, {
        "spaces.nextAlt": (win) => spacesMod.cycleSpace?.(win, 1),
        "spaces.previousAlt": (win) => spacesMod.cycleSpace?.(win, -1),
        "tabs.search": (win) => cmdMod.toggleUnifiedCommandModal?.(win),
      });
    }
    await new Promise((r) =>
      window.requestAnimationFrame(() => window.requestAnimationFrame(() => setTimeout(r, 120)))
    );
    return true;
  })()`, { awaitPromise: true });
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

async function dispatchChromePointerMove(gecko, x, y) {
  const raw = await gecko.chromeEval(`(() => {
    const x = ${Math.round(x)};
    const y = ${Math.round(y)};
    const hit = window.document.elementFromPoint(x, y);
    const target = hit || window;
    if (typeof window.PointerEvent === "function") {
      target.dispatchEvent(new window.PointerEvent("pointermove", {
        bubbles: true,
        cancelable: true,
        composed: true,
        clientX: x,
        clientY: y,
        pointerType: "mouse",
      }));
    }
    target.dispatchEvent(new window.MouseEvent("mousemove", {
      bubbles: true,
      cancelable: true,
      composed: true,
      clientX: x,
      clientY: y,
    }));
    return JSON.stringify({
      targetId: hit?.id || null,
      targetTag: hit ? hit.tagName.toLowerCase() : "window",
    });
  })()`);
  return JSON.parse(raw);
}

async function detectChromeBiDiPointerSupport(gecko) {
  await gecko.chromeEval(`(() => {
    window.__breezeEvalMoveCount = 0;
    window.__breezeEvalMoveListener = () => { window.__breezeEvalMoveCount++; };
    window.addEventListener("pointermove", window.__breezeEvalMoveListener, { capture: true });
    return true;
  })()`);
  let count = 0;
  let error = null;
  try {
    await bidiPointerMove(gecko, gecko.chromeContext, 460, 220, 0);
    await sleep(60);
    count = await gecko.chromeEval('window.__breezeEvalMoveCount || 0');
  } catch (err) {
    count = 0;
    error = err instanceof Error ? err.message : String(err);
  } finally {
    await gecko.chromeEval(`(() => {
      if (window.__breezeEvalMoveListener) {
        window.removeEventListener("pointermove", window.__breezeEvalMoveListener, { capture: true });
      }
      delete window.__breezeEvalMoveListener;
      delete window.__breezeEvalMoveCount;
      return true;
    })()`).catch(() => {});
  }
  return { supported: count > 0, eventCount: count, error };
}

async function waitForChromeUrl(gecko, matchSubstring, timeoutMs = 6000) {
  const raw = await gecko.chromeEval(`(async () => {
    const needle = ${JSON.stringify(matchSubstring)};
    const deadline = Date.now() + ${timeoutMs};
    while (Date.now() < deadline) {
      const spec = window.gBrowser?.currentURI?.spec || "";
      const busy = Boolean(window.gBrowser?.selectedTab?.hasAttribute?.("busy"));
      if (spec.includes(needle) && !busy) {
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

export async function runEvalHumanMotionAndRoundtrip({ strictTransport = false } = {}) {
  const t0 = performance.now();
  const checks = [];
  const latencyMs = {
    openFloatingUrlBarP50: null,
    openFloatingUrlBarP95: null,
    openFloatingUrlBarTrials: [],
  };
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

  // Phase A — Checks 1–5 share a single Gecko instance
  const gecko = await launchGeckoBiDi({
    name: 'eval-motion',
    applyBreezePrefs: true,
    loadBreezeOverlayCss: true,
    extraPrefs: {
      'breeze.onboarding.completed': true,
      'breeze.onboarding.suppressAutoOpen': true,
      'remote.prefs.recommended': false,
      'browser.newtabpage.activity-stream.testing.shouldInitializeFeeds': true,
      'dom.disable_open_during_load': false,
      'full-screen-api.warning.timeout': 0,
      'full-screen-api.transition-duration.enter': '0 0',
      'full-screen-api.transition-duration.leave': '0 0',
    },
  });

  try {
    mode = gecko.mode;
    const isBuiltBreeze = gecko.mode === 'built-breeze';
    const moduleBase = await gecko.registerBreezeModules();
    const modSpec = (name) => JSON.stringify(`${moduleBase}${name}`);

    await ensureBreezeReady(gecko, moduleBase, { isBuiltBreeze });
    await gecko.navigate(await getSelectedContentContext(gecko), `${fixture.url}/`);

    const pointerProbe = await detectChromeBiDiPointerSupport(gecko);
    const bidiMovesChrome = pointerProbe.supported;
    const pointerTransport = bidiMovesChrome ? 'bidi-pointer' : 'chrome-event-fallback';
    const moveChromePointer = async (x, y) => {
      if (bidiMovesChrome) {
        await bidiPointerMove(gecko, gecko.chromeContext, x, y, 0);
        return null;
      }
      return dispatchChromePointerMove(gecko, x, y);
    };

    // Check 1 — 60 Hz Continuous-Motion Floating Sidebar Exit & Hover-Intent Jitter
    await runCheck('Check 1: 60 Hz continuous-motion floating sidebar exit & hover-intent jitter', async () => {
      if (strictTransport && !bidiMovesChrome) {
        throw new Error(
          `--strict-transport failed: WebDriver BiDi pointerMove did not reach chrome window (eventCount=${pointerProbe.eventCount}, error=${pointerProbe.error || 'none'})`
        );
      }

      await gecko.chromeEval(`(async () => {
        const layoutMod = ChromeUtils.importESModule(${modSpec('BreezeLayout.sys.mjs')});
        const cmdMod = ChromeUtils.importESModule(${modSpec('BreezeCommandBar.sys.mjs')});
        const siteCardMod = ChromeUtils.importESModule(${modSpec('BreezeSiteCard.sys.mjs')});
        const spacesMod = ChromeUtils.importESModule(${modSpec('BreezeSpaces.sys.mjs')});
        cmdMod.closeCommandBar?.(window);
        siteCardMod.closeSiteCard?.(window);
        spacesMod.closeSpaceContextMenu?.(window);
        layoutMod.closeFloatingUrlBar?.(window);

        Services.prefs.setBoolPref("breeze.ui.compactToolbar", true);
        Services.prefs.setBoolPref("sidebar.verticalTabs", true);
        Services.prefs.setBoolPref("sidebar.position_start", true);
        Services.prefs.setStringPref("sidebar.visibility", "expand-on-hover");
        layoutMod.syncLayoutAttributes(window);
        layoutMod.hideFloatingSidebar(window, { immediate: true });
        await new Promise((r) =>
          window.requestAnimationFrame(() => window.requestAnimationFrame(() => setTimeout(r, 120)))
        );
        return true;
      })()`, { awaitPromise: true });

      const readRevealed = () =>
        gecko.chromeEval('window.document.documentElement.getAttribute("breeze-sidebar-revealed")');

      // Verify actual hover-edge hit-test at (1, 220) and clear miss at (400, 220)
      const hoverEdgeProbeRaw = await gecko.chromeEval(`JSON.stringify({
        edgeExists: Boolean(window.document.getElementById("breeze-sidebar-hover-edge")),
        hitAtStart: (() => {
          const el = window.document.elementFromPoint(1, 220);
          return el ? { id: el.id || null, tag: el.tagName.toLowerCase() } : null;
        })(),
        hitOutside: (() => {
          const el = window.document.elementFromPoint(400, 220);
          return el ? { id: el.id || null, tag: el.tagName.toLowerCase() } : null;
        })(),
      })`);
      const hoverEdgeProbe = JSON.parse(hoverEdgeProbeRaw);
      assert.equal(hoverEdgeProbe.edgeExists, true, '#breeze-sidebar-hover-edge must exist in DOM');
      assert.equal(
        hoverEdgeProbe.hitAtStart?.id,
        'breeze-sidebar-hover-edge',
        `Expected elementFromPoint(1, 220) to hit #breeze-sidebar-hover-edge, got ${JSON.stringify(hoverEdgeProbe.hitAtStart)}`
      );
      assert.notEqual(
        hoverEdgeProbe.hitOutside?.id,
        'breeze-sidebar-hover-edge',
        `Expected elementFromPoint(400, 220) NOT to hit #breeze-sidebar-hover-edge, got ${JSON.stringify(hoverEdgeProbe.hitOutside)}`
      );

      // 1a. Jitter false-trigger check: brush x=1, immediately leave to x=400 after 20ms (< 60ms intent delay)
      await moveChromePointer(1, 220);
      await sleep(20);
      await moveChromePointer(400, 220);
      await sleep(150);
      const jitterRevealed = await readRevealed();
      assert.notEqual(
        jitterRevealed,
        'true',
        `Hover-intent jitter false-trigger: brief x=1 brush for 20ms must NOT reveal sidebar (got ${JSON.stringify(jitterRevealed)})`
      );

      // 1b. Intentional reveal check: move to x=0 and dwell 220ms
      await moveChromePointer(0, 220);
      await sleep(220);
      const revealedAfterDwell = await readRevealed();
      assert.equal(
        revealedAfterDwell,
        'true',
        `Expected breeze-sidebar-revealed="true" after dwelling at x=0 for 220ms (got ${JSON.stringify(revealedAfterDwell)})`
      );

      // 1c. Continuous-motion exit sweep: NEVER pause, 35ms spacing across x=320..760
      const sweepXs = [320, 360, 400, 440, 480, 520, 560, 600, 640, 680, 720, 760];
      const sweepTimeline = [];
      let firstHiddenAtX = null;
      for (let i = 0; i < sweepXs.length; i++) {
        const x = sweepXs[i];
        await moveChromePointer(x, 220);
        const state = await readRevealed();
        sweepTimeline.push({ x, revealed: state === 'true' });
        if (firstHiddenAtX === null && state !== 'true') {
          firstHiddenAtX = x;
        }
        if (i < sweepXs.length - 1) {
          await sleep(35);
        }
      }

      const revealedAtEnd = await readRevealed();
      assert.notEqual(
        revealedAtEnd,
        'true',
        `Continuous-motion exit bug: sidebar stayed revealed after non-stop sweep across x=320..760 (timeline=${JSON.stringify(sweepTimeline)})`
      );

      return {
        pointerTransport,
        pointerTransportDegraded: !bidiMovesChrome,
        pointerProbeError: pointerProbe.error,
        hoverEdgeProbe,
        jitterRevealed,
        revealedAfterDwell,
        revealedAtEnd,
        firstHiddenAtX,
        sweepTimeline,
      };
    });

    // Check 2 — Fullscreen Video/DOM Guard (Sidebar + Top Hover Bar Suppressed)
    await runCheck('Check 2: Fullscreen Video/DOM guard suppresses sidebar & top hover bar', async () => {
      const fsUrl = `${fixture.url}/fullscreen`;
      let contentCtx = await getSelectedContentContext(gecko);
      await gecko.navigate(contentCtx, fsUrl);
      contentCtx = await getSelectedContentContext(gecko, fsUrl);

      // Ensure Compact Zen + hidden state before entering fullscreen
      await gecko.chromeEval(`(async () => {
        const layoutMod = ChromeUtils.importESModule(${modSpec('BreezeLayout.sys.mjs')});
        Services.prefs.setBoolPref("breeze.ui.compactToolbar", true);
        Services.prefs.setBoolPref("sidebar.verticalTabs", true);
        Services.prefs.setBoolPref("sidebar.position_start", true);
        Services.prefs.setStringPref("sidebar.visibility", "expand-on-hover");
        Services.prefs.setStringPref("full-screen-api.transition-duration.enter", "0 0");
        Services.prefs.setStringPref("full-screen-api.transition-duration.leave", "0 0");
        Services.prefs.setIntPref("full-screen-api.warning.timeout", 0);
        layoutMod.syncLayoutAttributes(window);
        layoutMod.hideFloatingSidebar(window, { immediate: true });
        window.focus();
        window.gBrowser?.selectedBrowser?.focus?.();
        await new Promise((r) => window.requestAnimationFrame(() => setTimeout(r, 80)));
        return true;
      })()`, { awaitPromise: true });

      await gecko.send('browsingContext.activate', { context: contentCtx }).catch(() => {});

      const btnRectRaw = await gecko.contentEval(contentCtx, `(() => {
        const btn = document.getElementById("fs-btn");
        if (!btn) return null;
        const r = btn.getBoundingClientRect();
        return JSON.stringify({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
      })()`);
      assert.ok(btnRectRaw, 'Missing #fs-btn in /fullscreen fixture');
      const btnRect = JSON.parse(btnRectRaw);

      const fullscreenTrigger = 'bidi-click';

      try {
        await bidiClickPoint(
          gecko,
          contentCtx,
          (btnRect.left + btnRect.right) / 2,
          (btnRect.top + btnRect.bottom) / 2
        );

        const entered = await gecko.chromeEval(`(async () => {
          const deadline = Date.now() + 2500;
          const root = window.document.documentElement;
          while (Date.now() < deadline) {
            if (root.hasAttribute("inDOMFullscreen") || root.hasAttribute("inFullscreen") || window.fullScreen) {
              return true;
            }
            await new Promise((r) => setTimeout(r, 40));
          }
          return false;
        })()`, { awaitPromise: true });

        if (!entered) {
          const fsStatus = await gecko.contentEval(
            contentCtx,
            'document.getElementById("fs-status")?.textContent || "missing"'
          ).catch(() => 'unavailable');
          assert.fail(
            `Real BiDi click on #fs-btn did not enter fullscreen within 2500ms (#fs-status=${JSON.stringify(fsStatus)}). Refusing to fake inDOMFullscreen.`
          );
        }

        await sleep(120);
        await moveChromePointer(0, 220);
        await sleep(120);
        await moveChromePointer(640, 1);
        await sleep(220);

        const stateRaw = await gecko.chromeEval(`(() => {
          const doc = window.document;
          const root = doc.documentElement;
          const edge = doc.getElementById("breeze-sidebar-hover-edge");
          const topBar = doc.getElementById("breeze-top-window-bar");
          return JSON.stringify({
            inDOMFullscreen: root.hasAttribute("inDOMFullscreen"),
            inFullscreen: root.hasAttribute("inFullscreen"),
            fullScreen: Boolean(window.fullScreen),
            revealedAttr: root.getAttribute("breeze-sidebar-revealed"),
            edgeFound: Boolean(edge),
            edgeDisplay: edge ? window.getComputedStyle(edge).display : null,
            topBarFound: Boolean(topBar),
            topBarDisplay: topBar ? window.getComputedStyle(topBar).display : null,
          });
        })()`);
        const state = JSON.parse(stateRaw);

        assert.notEqual(
          state.revealedAttr,
          'true',
          `Fullscreen guard failed: sidebar must NOT reveal in fullscreen (got ${JSON.stringify(state.revealedAttr)})`
        );
        assert.equal(
          state.edgeFound,
          true,
          '#breeze-sidebar-hover-edge must exist in DOM'
        );
        assert.equal(
          state.edgeDisplay,
          'none',
          `Expected #breeze-sidebar-hover-edge display: none in fullscreen, got ${JSON.stringify(state.edgeDisplay)}`
        );
        assert.equal(
          state.topBarFound,
          true,
          '#breeze-top-window-bar must exist in DOM'
        );
        assert.equal(
          state.topBarDisplay,
          'none',
          `Expected #breeze-top-window-bar display: none in fullscreen, got ${JSON.stringify(state.topBarDisplay)}`
        );

        return { fullscreenTrigger, pointerTransport, ...state };
      } finally {
        await gecko.contentEval(contentCtx, `(async () => {
          if (document.fullscreenElement) {
            await document.exitFullscreen().catch(() => {});
          }
          return true;
        })()`, { awaitPromise: true }).catch(() => {});
        await gecko.chromeEval(`(async () => {
          const deadline = Date.now() + 2000;
          const root = window.document.documentElement;
          while (Date.now() < deadline) {
            if (!root.hasAttribute("inDOMFullscreen") && !root.hasAttribute("inFullscreen")) return true;
            await new Promise((r) => setTimeout(r, 40));
          }
          return false;
        })()`, { awaitPromise: true }).catch(() => {});
      }
    });

    // Check 3 — Content-Editor Keyboard Isolation
    await runCheck('Check 3: Content-editor keyboard isolation (Alt+A / Alt+S)', async () => {
      const edUrl = `${fixture.url}/editor`;
      let tempSpaceId = null;

      try {
        // Ensure a second Space exists so Alt+A / Alt+S would genuinely switch if unisolated
        const setupRaw = await gecko.chromeEval(`(() => {
          const spacesMod = ChromeUtils.importESModule(${modSpec('BreezeSpaces.sys.mjs')});
          Services.prefs.setBoolPref("breeze.spaces.enabled", true);
          let spaces = spacesMod.loadSpaces();
          let tempId = null;
          if (spaces.length < 2) {
            const created = spacesMod.createAndSwitchSpace(window, {
              name: "EvalIsoTemp",
              colour: 3,
              sharesSignIns: true,
            });
            tempId = created?.id || null;
          }
          spacesMod.switchSpace(window, ${JSON.stringify(DEFAULT_SPACE_ID)});
          const active = spacesMod.getActiveSpace(window);
          return JSON.stringify({
            tempId,
            spaceCount: spacesMod.loadSpaces().length,
            activeSpaceId: active?.id || null,
            activeSpaceName: active?.name || null,
          });
        })()`);
        const setup = JSON.parse(setupRaw);
        tempSpaceId = setup.tempId;
        assert.ok(setup.spaceCount >= 2, `Expected >= 2 Spaces for isolation test, got ${setup.spaceCount}`);
        assert.equal(setup.activeSpaceId, DEFAULT_SPACE_ID, 'Must start in Personal space');

        let contentCtx = await getSelectedContentContext(gecko);
        await gecko.navigate(contentCtx, edUrl);
        contentCtx = await getSelectedContentContext(gecko, edUrl);

        const edRectRaw = await gecko.contentEval(contentCtx, `(() => {
          const ed = document.getElementById("ed");
          if (!ed) return null;
          const r = ed.getBoundingClientRect();
          return JSON.stringify({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
        })()`);
        assert.ok(edRectRaw, 'Missing #ed input in /editor fixture');
        const edRect = JSON.parse(edRectRaw);

        await bidiClickPoint(
          gecko,
          contentCtx,
          (edRect.left + edRect.right) / 2,
          (edRect.top + edRect.bottom) / 2
        );
        await bidiTypeText(gecko, contentCtx, 'hello');
        await sleep(60);
        await bidiPressKey(gecko, contentCtx, 'a', { alt: true });
        await sleep(60);
        await bidiPressKey(gecko, contentCtx, 's', { alt: true });
        await sleep(120);

        const contentStateRaw = await gecko.contentEval(contentCtx, `JSON.stringify({
          activeElementId: document.activeElement?.id || null,
          value: document.getElementById("ed")?.value ?? null,
          keyLog: window.__keyLog || [],
        })`);
        const contentState = JSON.parse(contentStateRaw);

        const activeAfterRaw = await gecko.chromeEval(`(() => {
          const spacesMod = ChromeUtils.importESModule(${modSpec('BreezeSpaces.sys.mjs')});
          const active = spacesMod.getActiveSpace(window);
          return JSON.stringify({
            id: active?.id || null,
            name: active?.name || null,
          });
        })()`);
        const activeAfter = JSON.parse(activeAfterRaw);

        assert.equal(
          activeAfter.id,
          DEFAULT_SPACE_ID,
          `Alt+A/Alt+S inside content <input> must NOT switch away from Personal (switched to ${JSON.stringify(activeAfter)})`
        );
        assert.equal(
          contentState.activeElementId,
          'ed',
          `Expected #ed to retain focus after Alt+A / Alt+S, got ${JSON.stringify(contentState.activeElementId)}`
        );
        assert.equal(
          contentState.value,
          'hello',
          `Expected #ed value to remain "hello", got ${JSON.stringify(contentState.value)}`
        );

        // Positive control: blur <input>, focus non-editable chrome, and verify real BiDi Alt+S DOES switch Spaces
        await gecko.contentEval(contentCtx, 'document.getElementById("ed")?.blur(); true;');
        const focusedTargetRaw = await gecko.chromeEval(`(() => {
          const candidates = [
            window.document.querySelector("#breeze-space-dock .breeze-space-dot.active"),
            window.document.getElementById("breeze-sb-pin"),
            window.document.getElementById("breeze-sidebar-url-trigger"),
          ].filter(Boolean);
          const btn = candidates.find((el) => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
          });
          if (btn) {
            btn.focus();
            return JSON.stringify({ id: btn.id || null, tag: btn.tagName.toLowerCase(), addedTabIndex: false });
          }
          const header = window.document.getElementById("breeze-space-header") || window.document.documentElement;
          const hadTabIndex = header.hasAttribute("tabindex");
          if (!hadTabIndex) header.setAttribute("tabindex", "-1");
          header.focus();
          return JSON.stringify({ id: header.id || null, tag: header.tagName.toLowerCase(), addedTabIndex: !hadTabIndex });
        })()`);
        const focusedTarget = JSON.parse(focusedTargetRaw);
        try {
          await sleep(60);
          await bidiPressKey(gecko, gecko.chromeContext, 's', { alt: true });
          await sleep(160);
        } finally {
          if (focusedTarget.addedTabIndex && focusedTarget.id) {
            await gecko.chromeEval(
              `window.document.getElementById(${JSON.stringify(focusedTarget.id)})?.removeAttribute("tabindex"); true;`
            ).catch(() => {});
          }
        }

        const activeAfterPositiveRaw = await gecko.chromeEval(`(() => {
          const spacesMod = ChromeUtils.importESModule(${modSpec('BreezeSpaces.sys.mjs')});
          const active = spacesMod.getActiveSpace(window);
          return JSON.stringify({
            id: active?.id || null,
            name: active?.name || null,
          });
        })()`);
        const activeAfterPositive = JSON.parse(activeAfterPositiveRaw);
        assert.notEqual(
          activeAfterPositive.id,
          DEFAULT_SPACE_ID,
          `Positive control failed: Alt+S on non-editable chrome (${JSON.stringify(focusedTarget)}) must switch away from Personal space`
        );

        return {
          spaceCount: setup.spaceCount,
          activeAfter,
          activeElementId: contentState.activeElementId,
          value: contentState.value,
          keyEventsCaptured: contentState.keyLog.length,
          positiveControl: {
            focusedTarget,
            activeBefore: DEFAULT_SPACE_ID,
            activeAfter: activeAfterPositive,
          },
        };
      } finally {
        if (tempSpaceId) {
          await gecko.chromeEval(`(() => {
            const spacesMod = ChromeUtils.importESModule(${modSpec('BreezeSpaces.sys.mjs')});
            spacesMod.switchSpace(window, ${JSON.stringify(DEFAULT_SPACE_ID)});
            spacesMod.deleteSpace(${JSON.stringify(tempSpaceId)}, window);
            return true;
          })()`).catch(() => {});
        }
      }
    });

    // Check 4 — Real OAuth Popup Window Isolation
    await runCheck('Check 4: Real OAuth popup window isolation', async () => {
      const openerUrl = `${fixture.url}/popup-opener`;
      let contentCtx = await getSelectedContentContext(gecko);
      await gecko.navigate(contentCtx, openerUrl);
      contentCtx = await getSelectedContentContext(gecko, openerUrl);

      const btnRectRaw = await gecko.contentEval(contentCtx, `(() => {
        const btn = document.getElementById("open-popup-btn");
        if (!btn) return null;
        const r = btn.getBoundingClientRect();
        return JSON.stringify({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
      })()`);
      assert.ok(btnRectRaw, 'Missing #open-popup-btn in /popup-opener fixture');
      const btnRect = JSON.parse(btnRectRaw);

      await bidiClickPoint(
        gecko,
        contentCtx,
        (btnRect.left + btnRect.right) / 2,
        (btnRect.top + btnRect.bottom) / 2
      );

      const popupRaw = await gecko.chromeEval(`(async () => {
        const deadline = Date.now() + 4500;
        let popupWin = null;
        while (Date.now() < deadline) {
          const en = Services.wm.getEnumerator("navigator:browser");
          while (en.hasMoreElements()) {
            const w = en.getNext();
            if (w !== window && !w.closed) {
              popupWin = w;
              break;
            }
          }
          if (popupWin) break;
          await new Promise((r) => setTimeout(r, 50));
        }
        if (!popupWin) {
          return JSON.stringify({ found: false });
        }

        // Wait for popup init & delayed startup attributes to settle
        const attrDeadline = Date.now() + 2500;
        while (Date.now() < attrDeadline) {
          if (
            popupWin.document?.readyState === "complete" &&
            popupWin.document?.documentElement?.getAttribute("breeze-popup-window") === "true"
          ) {
            break;
          }
          await new Promise((r) => setTimeout(r, 50));
        }
        await new Promise((r) => setTimeout(r, 150));

        const doc = popupWin.document;
        const result = {
          found: true,
          popupAttr: doc?.documentElement?.getAttribute("breeze-popup-window") ?? null,
          isPopupWindowFlag: Boolean(popupWin.gBrowserInit?.isPopupWindow),
          hasSidebarUrlbar: doc?.getElementById("breeze-sidebar-urlbar") !== null,
          hasSpaceDock: doc?.getElementById("breeze-space-dock") !== null,
          hasTopWindowBar: doc?.getElementById("breeze-top-window-bar") !== null,
          popupHref: popupWin.gBrowser?.currentURI?.spec || "",
        };

        try {
          popupWin.close();
        } catch {}
        const closeDeadline = Date.now() + 1500;
        while (Date.now() < closeDeadline && !popupWin.closed) {
          await new Promise((r) => setTimeout(r, 40));
        }
        result.closedCleanly = Boolean(popupWin.closed);
        return JSON.stringify(result);
      })()`, { awaitPromise: true });

      const popup = JSON.parse(popupRaw);
      assert.equal(popup.found, true, 'Expected real OAuth popup window to open from window.open()');
      assert.equal(
        popup.popupAttr,
        'true',
        `Expected popup window breeze-popup-window="true", got ${JSON.stringify(popup.popupAttr)}`
      );
      assert.equal(popup.hasSidebarUrlbar, false, 'Popup window must NOT mount #breeze-sidebar-urlbar');
      assert.equal(popup.hasSpaceDock, false, 'Popup window must NOT mount #breeze-space-dock');
      assert.equal(popup.hasTopWindowBar, false, 'Popup window must NOT mount #breeze-top-window-bar');
      assert.equal(popup.closedCleanly, true, 'Popup window should close cleanly');

      return popup;
    });

    // Check 5 — Unified Floating Modal (Ctrl+K / `> `) + about:newtab Search-Box Hide + Latency
    await runCheck('Check 5: Unified floating modal (`> `), about:newtab search hide & latency benchmark', async () => {
      let contentCtx = await getSelectedContentContext(gecko);
      await gecko.navigate(contentCtx, 'about:newtab');
      contentCtx = await getSelectedContentContext(gecko, 'about:newtab');

      // Ensure about:newtab search wrapper is rendered & visible before opening modal
      const initialSearchRaw = await gecko.contentEval(contentCtx, `(async () => {
        const findInner = () =>
          document.querySelector(".search-wrapper .search-inner-wrapper");
        const deadline = Date.now() + 5000;
        let el = findInner();
        while (!el && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 50));
          el = findInner();
        }
        if (!el) return JSON.stringify({ found: false });
        return JSON.stringify({
          found: true,
          visibility: getComputedStyle(el).visibility,
        });
      })()`, { awaitPromise: true });
      const initialSearch = JSON.parse(initialSearchRaw);
      assert.equal(initialSearch.found, true, 'Expected .search-wrapper .search-inner-wrapper on about:newtab');
      assert.equal(
        initialSearch.visibility,
        'visible',
        `Expected about:newtab search wrapper visible initially, got ${JSON.stringify(initialSearch.visibility)}`
      );

      // Micro-benchmark: 5 trials of openFloatingUrlBar open-to-focus latency
      const trials = [];
      for (let i = 0; i < 5; i++) {
        await gecko.chromeEval(`(async () => {
          const layoutMod = ChromeUtils.importESModule(${modSpec('BreezeLayout.sys.mjs')});
          const cmdMod = ChromeUtils.importESModule(${modSpec('BreezeCommandBar.sys.mjs')});
          layoutMod.closeFloatingUrlBar?.(window);
          cmdMod.closeCommandBar?.(window);
          await new Promise((r) => setTimeout(r, 60));
          return true;
        })()`, { awaitPromise: true });

        const trialMs = await gecko.chromeEval(`(async () => {
          const layoutMod = ChromeUtils.importESModule(${modSpec('BreezeLayout.sys.mjs')});
          const urlbar = window.document.getElementById("urlbar");
          const t0 = performance.now();
          layoutMod.openFloatingUrlBar(window, { initialValue: "> ", skipSelect: true });
          const deadline = performance.now() + 1000;
          while (performance.now() < deadline) {
            const active = window.document.activeElement;
            if (
              window.document.documentElement.getAttribute("breeze-floating-urlbar") === "true" &&
              ((window.gURLBar?.inputField && active === window.gURLBar.inputField) ||
                (urlbar && active && urlbar.contains(active)))
            ) {
              return Math.round((performance.now() - t0) * 100) / 100;
            }
            await new Promise((r) => window.requestAnimationFrame(r));
          }
          throw new Error("Timed out waiting for floating #urlbar focus");
        })()`, { awaitPromise: true });

        trials.push(trialMs);
      }

      latencyMs.openFloatingUrlBarTrials = trials;
      latencyMs.openFloatingUrlBarP50 = percentile(trials, 50);
      latencyMs.openFloatingUrlBarP95 = percentile(trials, 95);

      assert.ok(
        typeof latencyMs.openFloatingUrlBarP95 === 'number' &&
          latencyMs.openFloatingUrlBarP95 <= OPEN_FLOATING_URLBAR_P95_CEILING_MS,
        `openFloatingUrlBar P95 latency regression: ${latencyMs.openFloatingUrlBarP95}ms exceeds ceiling ${OPEN_FLOATING_URLBAR_P95_CEILING_MS}ms (trials=${JSON.stringify(trials)})`
      );

      // Close, focus non-editable chrome, and trigger the unified modal via real BiDi Ctrl+K keystroke
      const ctrlKFocusRaw = await gecko.chromeEval(`(async () => {
        const layoutMod = ChromeUtils.importESModule(${modSpec('BreezeLayout.sys.mjs')});
        const cmdMod = ChromeUtils.importESModule(${modSpec('BreezeCommandBar.sys.mjs')});
        cmdMod.registerBreezeUrlbarProvider?.();
        layoutMod.closeFloatingUrlBar?.(window);
        cmdMod.closeCommandBar?.(window);
        await new Promise((r) => setTimeout(r, 60));
        const rootEl = window.document.documentElement;
        const candidates = [
          window.document.getElementById("breeze-sb-pin"),
          window.document.getElementById("breeze-sidebar-url-trigger"),
        ].filter(Boolean);
        const visibleBtn = candidates.find((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && r.left >= 0 && r.right <= window.innerWidth;
        });
        if (visibleBtn) {
          visibleBtn.focus();
          return JSON.stringify({ addedRootTabIndex: false });
        }
        const hadTabIndex = rootEl.hasAttribute("tabindex");
        if (!hadTabIndex) rootEl.setAttribute("tabindex", "-1");
        rootEl.focus();
        return JSON.stringify({ addedRootTabIndex: !hadTabIndex });
      })()`, { awaitPromise: true });
      const ctrlKFocus = JSON.parse(ctrlKFocusRaw);

      try {
        await bidiPressKey(gecko, gecko.chromeContext, 'k', { ctrl: true });
      } finally {
        if (ctrlKFocus.addedRootTabIndex) {
          await gecko.chromeEval(
            'window.document.documentElement.removeAttribute("tabindex"); true;'
          ).catch(() => {});
        }
      }

      const modalRaw = await gecko.chromeEval(`(async () => {
        const deadline = Date.now() + 2500;
        const urlbar = window.document.getElementById("urlbar");
        let totalRows = 0;
        let dynamicRows = 0;
        while (Date.now() < deadline) {
          const rows = Array.from(urlbar?.querySelectorAll(".urlbarView-row") || []);
          totalRows = rows.length;
          dynamicRows = rows.filter((r) =>
            Boolean(r.querySelector(".breeze-urlbar-cmd-row")) ||
            r.getAttribute("dynamicType") === "breezeCommand"
          ).length;
          if (dynamicRows >= 1) break;
          await new Promise((r) => setTimeout(r, 40));
        }
        return JSON.stringify({
          floatingAttr: window.document.documentElement.getAttribute("breeze-floating-urlbar"),
          hasStandaloneCommandBar: window.document.getElementById("breeze-command-bar") !== null,
          urlbarValue: window.gURLBar?.value ?? null,
          totalRows,
          dynamicRows,
        });
      })()`, { awaitPromise: true });
      const modal = JSON.parse(modalRaw);

      assert.equal(
        modal.floatingAttr,
        'true',
        `Expected real BiDi Ctrl+K to open unified modal (breeze-floating-urlbar="true"), got ${JSON.stringify(modal.floatingAttr)}`
      );
      assert.equal(
        modal.hasStandaloneCommandBar,
        false,
        'Expected #breeze-command-bar === null (single unified modal only)'
      );
      assert.ok(
        modal.dynamicRows >= 1,
        `Expected BreezeUnifiedCommands dynamic rows inside #urlbar .urlbarView-row for "> ", got dynamicRows=${modal.dynamicRows} totalRows=${modal.totalRows} value=${JSON.stringify(modal.urlbarValue)}`
      );

      // Verify about:newtab search-box is hidden while floating modal is open
      const hiddenWhileOpen = await gecko.contentEval(contentCtx, `(async () => {
        const el = document.querySelector(".search-wrapper .search-inner-wrapper");
        const deadline = Date.now() + 1000;
        while (el && Date.now() < deadline) {
          const v = getComputedStyle(el).visibility;
          if (v === "hidden") return v;
          await new Promise((r) => setTimeout(r, 30));
        }
        return el ? getComputedStyle(el).visibility : null;
      })()`, { awaitPromise: true });
      assert.equal(
        hiddenWhileOpen,
        'hidden',
        `Expected about:newtab .search-wrapper .search-inner-wrapper visibility === "hidden" while floating modal is open, got ${JSON.stringify(hiddenWhileOpen)}`
      );

      // Close via Escape
      await bidiPressKey(gecko, gecko.chromeContext, '\uE00C');
      await sleep(200);

      const afterEscAttr = await gecko.chromeEval(
        'window.document.documentElement.getAttribute("breeze-floating-urlbar")'
      );
      assert.notEqual(
        afterEscAttr,
        'true',
        `Expected Escape to close unified floating modal, got ${JSON.stringify(afterEscAttr)}`
      );

      const restoredAfterEsc = await gecko.contentEval(contentCtx, `(async () => {
        const el = document.querySelector(".search-wrapper .search-inner-wrapper");
        const deadline = Date.now() + 1000;
        while (el && Date.now() < deadline) {
          const v = getComputedStyle(el).visibility;
          if (v === "visible") return v;
          await new Promise((r) => setTimeout(r, 30));
        }
        return el ? getComputedStyle(el).visibility : null;
      })()`, { awaitPromise: true });
      assert.equal(
        restoredAfterEsc,
        'visible',
        `Expected about:newtab .search-wrapper .search-inner-wrapper visibility === "visible" after Escape, got ${JSON.stringify(restoredAfterEsc)}`
      );

      return {
        triggerMode: 'bidi-ctrl-k',
        modal,
        hiddenWhileOpen,
        restoredAfterEsc,
        latencyP50Ms: latencyMs.openFloatingUrlBarP50,
        latencyP95Ms: latencyMs.openFloatingUrlBarP95,
        latencyP95CeilingMs: OPEN_FLOATING_URLBAR_P95_CEILING_MS,
        latencyTrialsMs: trials,
      };
    });
  } finally {
    // Always shut down Phase A Gecko BEFORE launching Check 6's Process 1
    await gecko.close();
  }

  // Phase B — Check 6: Cold-Boot Process-Restart SessionStore Persistence Roundtrip
  await runCheck('Check 6: Cold-boot process-restart SessionStore persistence roundtrip', async () => {
    const roundtripId = `${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
    const roundtripProfileDir = path.join(
      PROJECT_ROOT,
      'build',
      'test-profiles',
      `eval-roundtrip-${roundtripId}`
    );
    const personalHomeUrl = `${fixture.url}/personal-home`;
    const workDocUrl = `${fixture.url}/work-doc`;
    const isBuiltBreeze = mode === 'built-breeze';
    let evalWorkId = null;

    try {
      // Process 1
      const gecko1 = await launchGeckoBiDi({
        name: 'eval-roundtrip-p1',
        profileDirOverride: roundtripProfileDir,
        keepProfileOnClose: true,
        applyBreezePrefs: true,
        loadBreezeOverlayCss: !isBuiltBreeze,
        extraPrefs: {
          'browser.startup.page': 3,
          'browser.sessionstore.resume_from_crash': true,
          'breeze.onboarding.suppressAutoOpen': true,
          'breeze.onboarding.completed': true,
          'remote.prefs.recommended': false,
        },
      });

      try {
        const moduleBase1 = await gecko1.registerBreezeModules();
        const modSpec1 = (name) => JSON.stringify(`${moduleBase1}${name}`);
        await ensureBreezeReady(gecko1, moduleBase1, { isBuiltBreeze });

        // Navigate initial Personal tab to /personal-home, pin it via native gBrowser.pinTab(),
        // then create & switch to "EvalWork" Space (relying solely on normal BreezeSpaces persistence).
        const initCtx = await getSelectedContentContext(gecko1);
        await gecko1.navigate(initCtx, personalHomeUrl);
        const homeRes = await waitForChromeUrl(gecko1, '/personal-home', 6000);
        assert.equal(homeRes.matched, true, `Expected /personal-home loaded in Process 1, got ${homeRes.spec}`);

        const p1SetupRaw = await gecko1.chromeEval(`(async () => {
          const spacesMod = ChromeUtils.importESModule(${modSpec1('BreezeSpaces.sys.mjs')});
          Services.prefs.setBoolPref("breeze.spaces.enabled", true);
          const initialTab = window.gBrowser.selectedTab;
          if (!initialTab.pinned) {
            window.gBrowser.pinTab(initialTab);
          }
          const initialSpaceId = spacesMod.getTabSpaceId(window, initialTab, null);

          const created = spacesMod.createAndSwitchSpace(window, {
            name: "EvalWork",
            colour: 2,
            sharesSignIns: false,
          });
          if (!created?.id) {
            throw new Error("createAndSwitchSpace returned null/missing id");
          }
          await new Promise((r) => setTimeout(r, 80));
          return JSON.stringify({
            evalWorkId: created.id,
            personalPinned: Boolean(initialTab.pinned),
            initialSpaceId,
            activeTabCount: window.gBrowser.tabs.length,
          });
        })()`, { awaitPromise: true });
        const p1Setup = JSON.parse(p1SetupRaw);
        evalWorkId = p1Setup.evalWorkId;
        assert.ok(evalWorkId, 'Expected valid EvalWork space ID');
        assert.equal(p1Setup.personalPinned, true, 'Expected Personal tab to be pinned');
        assert.equal(
          p1Setup.initialSpaceId,
          DEFAULT_SPACE_ID,
          `Expected initial pinned tab to naturally belong to Personal (${DEFAULT_SPACE_ID}), got ${JSON.stringify(p1Setup.initialSpaceId)}`
        );

        const workCtx = await getSelectedContentContext(gecko1, 'about:newtab');
        await gecko1.navigate(workCtx, workDocUrl);
        const navRes = await waitForChromeUrl(gecko1, '/work-doc', 6000);
        assert.equal(navRes.matched, true, `Expected /work-doc loaded in Process 1, got ${navRes.spec}`);

        // Verify normal BreezeSpaces APIs already persisted SessionStore values (do NOT overwrite before quit)
        // and flush SessionStore state & prefs cleanly to disk.
        const p1PersistedRaw = await gecko1.chromeEval(`(async () => {
          const ss = window.SessionStore;
          const workTab = window.gBrowser.selectedTab;
          const persistedWinSpace =
            typeof ss?.getCustomWindowValue === "function"
              ? ss.getCustomWindowValue(window, ${JSON.stringify(WIN_SPACE_VALUE_KEY)})
              : null;
          const persistedWorkTabSpace =
            typeof ss?.getCustomTabValue === "function"
              ? ss.getCustomTabValue(workTab, ${JSON.stringify(TAB_SPACE_VALUE_KEY)})
              : null;
          if (typeof ss?.getBrowserState === "function") {
            ss.getBrowserState();
          }
          try {
            const { SessionSaver } = ChromeUtils.importESModule(
              "moz-src:///browser/components/sessionstore/SessionSaver.sys.mjs"
            );
            SessionSaver.run();
          } catch {}
          Services.prefs.savePrefFile(null);
          await new Promise((r) => setTimeout(r, 800));
          return JSON.stringify({ persistedWinSpace, persistedWorkTabSpace });
        })()`, { awaitPromise: true });
        const p1Persisted = JSON.parse(p1PersistedRaw);
        assert.equal(
          p1Persisted.persistedWinSpace,
          evalWorkId,
          `Expected createAndSwitchSpace to persist WIN_SPACE_VALUE_KEY === "${evalWorkId}", got ${JSON.stringify(p1Persisted.persistedWinSpace)}`
        );
        assert.equal(
          p1Persisted.persistedWorkTabSpace,
          evalWorkId,
          `Expected openTabInSpace to persist TAB_SPACE_VALUE_KEY === "${evalWorkId}", got ${JSON.stringify(p1Persisted.persistedWorkTabSpace)}`
        );
        // Trigger clean application shutdown so Firefox writes sessionstore.jsonlz4 cleanly
        await gecko1.chromeEval(`(() => {
          try {
            Services.startup.quit(Ci.nsIAppStartup.eAttemptQuit);
          } catch {}
          return true;
        })()`).catch(() => {});
        await sleep(1200);
      } finally {
        await gecko1.close();
      }

      // Remove user.js written for Process 1 so Process 2 boots strictly from persisted prefs.js
      // (prevents default user_pref("breeze.spaces.list", "") from wiping saved Spaces!).
      const userJsPath = path.join(roundtripProfileDir, 'user.js');
      try {
        if (fs.existsSync(userJsPath)) fs.unlinkSync(userJsPath);
      } catch {
        // ignore
      }

      // Process 2 — Exact same profileDir, cold boot session restore (startUrl: null so FF restores session!)
      const gecko2 = await launchGeckoBiDi({
        name: 'eval-roundtrip-p2',
        profileDirOverride: roundtripProfileDir,
        keepProfileOnClose: false,
        applyBreezePrefs: false,
        loadBreezeOverlayCss: false,
        startUrl: null,
        extraPrefs: {
          'browser.startup.page': 3,
          'browser.sessionstore.resume_from_crash': true,
          'breeze.onboarding.suppressAutoOpen': true,
          'breeze.onboarding.completed': true,
          'remote.prefs.recommended': false,
        },
      });

      try {
        const moduleBase2 = await gecko2.registerBreezeModules();
        const modSpec2 = (name) => JSON.stringify(`${moduleBase2}${name}`);

        await gecko2.chromeEval(`(async () => {
          if (window.SessionStore?.promiseAllWindowsRestored) {
            await Promise.race([
              window.SessionStore.promiseAllWindowsRestored,
              new Promise((r) => setTimeout(r, 8000)),
            ]);
          }
          await new Promise((r) => setTimeout(r, 250));
          return true;
        })()`, { awaitPromise: true });

        await ensureBreezeReady(gecko2, moduleBase2, { isBuiltBreeze });

        const p2Raw = await gecko2.chromeEval(`(() => {
          const spacesMod = ChromeUtils.importESModule(${modSpec2('BreezeSpaces.sys.mjs')});
          const spaces = spacesMod.loadSpaces();
          const evalWork = spaces.find((s) => s.name === "EvalWork") || null;
          const ss = window.SessionStore;
          const restoredWinSpace =
            typeof ss?.getCustomWindowValue === "function"
              ? ss.getCustomWindowValue(window, ${JSON.stringify(WIN_SPACE_VALUE_KEY)})
              : null;

          const tabs = Array.from(window.gBrowser?.tabs || []).map((tab) => {
            let ssSpaceId = null;
            let pinHomeUrl = null;
            try {
              ssSpaceId =
                typeof ss?.getCustomTabValue === "function"
                  ? ss.getCustomTabValue(tab, ${JSON.stringify(TAB_SPACE_VALUE_KEY)})
                  : null;
              pinHomeUrl =
                typeof ss?.getCustomTabValue === "function"
                  ? ss.getCustomTabValue(tab, ${JSON.stringify(PIN_HOME_URL_KEY)})
                  : null;
            } catch {}
            return {
              url: tab.linkedBrowser?.currentURI?.spec || "",
              pinned: Boolean(tab.pinned),
              ssSpaceId: ssSpaceId || "",
              pinHomeUrl: pinHomeUrl || "",
              attrSpaceId: tab.getAttribute(${JSON.stringify(TAB_SPACE_VALUE_KEY)}) || "",
            };
          });

          return JSON.stringify({
            spaceCount: spaces.length,
            spaceNames: spaces.map((s) => s.name),
            evalWork,
            restoredWinSpace,
            tabs,
          });
        })()`);
        const p2 = JSON.parse(p2Raw);

        assert.ok(
          p2.evalWork && p2.evalWork.id === evalWorkId,
          `Expected "EvalWork" space (${evalWorkId}) to persist across restart, got spaces=${JSON.stringify(p2.spaceNames)}`
        );
        assert.equal(
          p2.restoredWinSpace,
          evalWorkId,
          `Expected SessionStore.getCustomWindowValue("${WIN_SPACE_VALUE_KEY}") === "${evalWorkId}", got ${JSON.stringify(p2.restoredWinSpace)}`
        );
        const workTab = p2.tabs.find(
          (t) => t.ssSpaceId === evalWorkId && t.url.includes('/work-doc')
        );
        assert.ok(
          workTab,
          `Expected restored tab with SessionStore.getCustomTabValue("${TAB_SPACE_VALUE_KEY}") === "${evalWorkId}" and url containing "/work-doc", got tabs=${JSON.stringify(p2.tabs)}`
        );
        const pinnedPersonalTab = p2.tabs.find(
          (t) =>
            t.pinned === true &&
            t.url.includes('/personal-home') &&
            t.ssSpaceId === DEFAULT_SPACE_ID
        );
        assert.ok(
          pinnedPersonalTab,
          `Expected restored pinned tab with pinned===true, url containing "/personal-home", and Personal Space assignment (${DEFAULT_SPACE_ID}), got tabs=${JSON.stringify(p2.tabs)}`
        );

        return {
          evalWorkId,
          restoredWinSpace: p2.restoredWinSpace,
          restoredWorkTab: workTab,
          restoredPinnedPersonalTab: pinnedPersonalTab,
          pinnedTabRestored: Boolean(pinnedPersonalTab),
          tabCount: p2.tabs.length,
          spaceNames: p2.spaceNames,
        };
      } finally {
        await gecko2.close();
      }
    } finally {
      try {
        fs.rmSync(roundtripProfileDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  });

  await fixture.close();

  return {
    ok: checks.every((c) => c.ok),
    durationMs: Math.round(performance.now() - t0),
    mode,
    checks,
    latencyMs,
  };
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  const { jsonOut, strictTransport } = parseArgs(process.argv.slice(2));
  const report = await runEvalHumanMotionAndRoundtrip({ strictTransport });
  const payload = `${JSON.stringify(report, null, 2)}\n`;
  if (jsonOut) {
    fs.mkdirSync(path.dirname(path.resolve(jsonOut)), { recursive: true });
    fs.writeFileSync(path.resolve(jsonOut), payload, 'utf8');
  }
  process.stdout.write(payload);
  process.exit(report.ok ? 0 : 1);
}
