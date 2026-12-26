#!/usr/bin/env node
/**
 * Breeze Compositor, Frame-Pacing & Metamorphic Soak Evaluation Suite
 * (Anti-Zen Wave C — Worker C2)
 *
 * Launches 1 local http://127.0.0.1:0 fixture server and 1 sequential Gecko BiDi
 * session (14 GiB RAM safe) and runs 4 checks:
 *
 *   1. Zero-Idle-Repaint & Refresh-Driver Silence Gate:
 *      On /idle-static (unfocused, no JS timers/animations), tests both `docked`
 *      (`always-show`) and `compact-zen-hidden` (`expand-on-hover`). Settles
 *      1200ms, listens for chrome `MozAfterPaint` (cleaned up via AbortController),
 *      samples `window.windowUtils?.refreshDriverHasPendingTick` every 250ms over
 *      a 2000ms quiet window (8 samples). Asserts `idleChromePaints === 0` and
 *      `pendingTickCount < 4`.
 *
 *   2. Heavy SPA Scroll & Mid-Scroll Compact-Zen Reveal Frame-Pacing:
 *      On /heavy-spa (1,500-row virtualized-style feed, sticky header, CSS grid,
 *      subtle <canvas> frame draw), runs a 1400ms content `requestAnimationFrame`
 *      delta sampler scrolling `window.scrollBy(0, 28)` per frame while mid-scroll
 *      triggering `revealFloatingSidebar` and `hideFloatingSidebar`. Computes
 *      `totalFrames`, `p50FrameMs`, `p95FrameMs`, `maxFrameMs`, `severeJankPct`
 *      (% frames > 66ms). Asserts `totalFrames >= 12` and `severeJankPct <= 25`.
 *
 *   3. Metamorphic Invariance (Layout Roundtrip + 5-Theme Roundtrip + 5-Window Soak):
 *      - Layout Invariance: 2 tabs (1 pinned, 1 scrolled to scrollY=300); cycles
 *        `docked -> compact-zen -> top-strip -> docked`; asserts identical tab state
 *        and `|scrollYAfter - scrollYBefore| <= 2`.
 *      - 5-Theme Roundtrip: cycles `github -> ocean-slate -> tokyo-night -> nord ->
 *        rose-pine -> github`; asserts `#tabbrowser-tabpanels` size drift <= 1px
 *        and 0 new console errors.
 *      - 5-Window Open/Close Leak Soak: opens & closes 5 consecutive ChromeWindows
 *        (opening/closing Floating URL Bar and Site Card in each), forces 3x GC/CC,
 *        asserts `ghostWindows === 0`.
 *
 *   4. Graphics & Compositor Diagnostic (`Troubleshoot.snapshot()`):
 *      Imports `resource://gre/modules/Troubleshoot.sys.mjs`, snapshots graphics
 *      state, extracts `{ windowProtocol, compositor, hardwareVideoDecoding,
 *      webrenderStatus, numTotalWindows }`, asserts snapshot succeeds,
 *      `compositor` is present, and flags unexpected graphics failure logs.
 *
 * Outputs structured JSON `{ ok, durationMs, checks, summary, ... }` to stdout
 * and optional `--json-out=<path>`, exiting 0 on pass or 1 on fail.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchGeckoBiDi } from './lib/gecko-bidi.mjs';

const THEME_ROUNDTRIP_SEQUENCE = [
  'github',
  'ocean-slate',
  'tokyo-night',
  'nord',
  'rose-pine',
  'github',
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

const BENIGN_GFX_FAILURE_PATTERNS = [
  /RenderCompositorSWGL/i,
  /headless/i,
  /no display/i,
  /software webrender/i,
  /CanCreateUserNamespace/i,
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

function round1(n) {
  return Math.round(n * 10) / 10;
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)
  );
  return round1(sorted[idx]);
}

function scanOutputLogForErrors(rawLog) {
  const lines = String(rawLog || '').split(/\r?\n/);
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
  return {
    totalLines: lines.length,
    errorCount: errors.length,
    errors,
  };
}

function startFixtureServer() {
  const idleStaticHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Breeze — Idle Static Fixture</title>
    <style>
      :root { color-scheme: dark light; }
      body {
        margin: 0;
        padding: 48px 56px;
        font-family: system-ui, -apple-system, sans-serif;
        background: #0d1117;
        color: #e6edf3;
        line-height: 1.6;
      }
      main {
        max-width: 680px;
        background: #161b22;
        border: 1px solid #30363d;
        border-radius: 10px;
        padding: 24px 28px;
      }
      p { color: #8b949e; margin: 12px 0 0; }
    </style>
  </head>
  <body>
    <main>
      <h1>Idle Static Compositor Fixture</h1>
      <p>No timers, no CSS animations, no transitions, no autofocused inputs.</p>
    </main>
  </body>
</html>`;

  const heavySpaHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Breeze — Heavy SPA Feed Fixture</title>
    <style>
      * { box-sizing: border-box; }
      body {
        margin: 0;
        font-family: system-ui, -apple-system, sans-serif;
        background: #0d1117;
        color: #e6edf3;
      }
      header {
        position: sticky;
        top: 0;
        z-index: 10;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 16px;
        padding: 12px 24px;
        background: #161b22;
        border-bottom: 1px solid #30363d;
      }
      header h1 {
        margin: 0;
        font-size: 16px;
        font-weight: 600;
      }
      #spark {
        width: 160px;
        height: 28px;
        border: 1px solid #30363d;
        border-radius: 4px;
        background: #090d13;
      }
      .layout {
        display: grid;
        grid-template-columns: 220px minmax(0, 1fr);
        gap: 16px;
        padding: 16px 24px 48px;
      }
      aside {
        position: sticky;
        top: 68px;
        align-self: start;
        background: #161b22;
        border: 1px solid #30363d;
        border-radius: 8px;
        padding: 14px;
        font-size: 13px;
        color: #8b949e;
      }
      #feed {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        grid-auto-rows: 78px;
        gap: 10px;
      }
      .row {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 12px 14px;
        background: #161b22;
        border: 1px solid #21262d;
        border-radius: 8px;
        contain: layout style paint;
      }
      .row-head {
        display: flex;
        justify-content: space-between;
        font-size: 12px;
        color: #8b949e;
      }
      .row-title {
        font-size: 14px;
        font-weight: 600;
        color: #e6edf3;
      }
      .row-body {
        font-size: 12px;
        color: #8b949e;
        line-height: 1.45;
      }
      .badge {
        display: inline-block;
        padding: 1px 6px;
        border-radius: 4px;
        background: rgba(47, 129, 247, 0.16);
        color: #58a6ff;
        font-size: 11px;
      }
    </style>
  </head>
  <body>
    <header>
      <h1>Heavy SPA Feed (1,500 virtualized-style rows)</h1>
      <canvas id="spark" width="160" height="28"></canvas>
    </header>
    <div class="layout">
      <aside>
        <strong>Sticky Sidebar</strong>
        <p>CSS grid + sticky header + 1,500 contained rows + subtle canvas sparkline drawn during scroll pacing.</p>
      </aside>
      <section id="feed" aria-label="Feed"></section>
    </div>
    <script>
      const ROW_COUNT = 1500;
      const feed = document.getElementById('feed');
      const frag = document.createDocumentFragment();
      for (let i = 0; i < ROW_COUNT; i++) {
        const card = document.createElement('article');
        card.className = 'row';
        card.dataset.index = String(i);

        const head = document.createElement('div');
        head.className = 'row-head';
        const idxLabel = document.createElement('span');
        idxLabel.textContent = 'Item #' + (i + 1);
        const badge = document.createElement('span');
        badge.className = 'badge';
        badge.textContent = i % 3 === 0 ? 'perf' : i % 3 === 1 ? 'gfx' : 'ipc';
        head.appendChild(idxLabel);
        head.appendChild(badge);

        const title = document.createElement('div');
        title.className = 'row-title';
        title.textContent = 'Feed entry ' + (i + 1) + ' — compositor layer check';

        const body = document.createElement('div');
        body.className = 'row-body';
        body.textContent = 'Static card content simulating a dense modern SPA timeline row without idle timers.';

        card.appendChild(head);
        card.appendChild(title);
        card.appendChild(body);
        frag.appendChild(card);
      }
      feed.appendChild(frag);

      const canvas = document.getElementById('spark');
      const ctx = canvas.getContext('2d');
      window.__breezeHeavySpaDraw = function drawSpark(ts) {
        if (!ctx) return;
        const w = canvas.width;
        const h = canvas.height;
        const phase = (ts || 0) * 0.008;
        ctx.clearRect(0, 0, w, h);
        ctx.strokeStyle = '#2f81f7';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        for (let x = 0; x <= w; x += 8) {
          const y = h / 2 + Math.sin(x * 0.09 + phase) * 8;
          if (x === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      };
      window.__breezeHeavySpaDraw(0);
    </script>
  </body>
</html>`;

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    if (reqUrl.pathname === '/heavy-spa') {
      res.end(heavySpaHtml);
      return;
    }
    res.end(idleStaticHtml);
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

async function waitForDelayedStartup(gecko, timeoutMs = 6000) {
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

async function findContentContextByUrl(gecko, urlSubstr) {
  const tree = await gecko.send('browsingContext.getTree', {});
  const stack = [...(tree.contexts || [])];
  while (stack.length > 0) {
    const ctx = stack.shift();
    if (ctx.url && ctx.url.includes(urlSubstr)) {
      return ctx.context;
    }
    if (Array.isArray(ctx.children)) {
      stack.push(...ctx.children);
    }
  }
  return null;
}

export async function runCompositorEval() {
  const t0 = performance.now();
  const checks = [];
  const idleRepaint = {};
  let framePacing = null;
  const metamorphic = {
    layoutRoundtrip: null,
    themeRoundtrip: null,
    windowLeakSoak: null,
  };
  let graphics = null;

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
    name: 'eval-compositor',
    applyBreezePrefs: true,
    loadBreezeOverlayCss: true,
    extraPrefs: {
      'breeze.onboarding.completed': true,
      'breeze.onboarding.suppressAutoOpen': true,
      'remote.prefs.recommended': false,
    },
  });

  try {
    const moduleBase = await gecko.registerBreezeModules();
    const modSpec = (name) => JSON.stringify(`${moduleBase}${name}`);
    const idleUrl = `${fixture.url}/idle-static`;
    const heavySpaUrl = `${fixture.url}/heavy-spa`;

    await gecko.navigate(gecko.contentContext, idleUrl);
    await waitForDelayedStartup(gecko, 6000);

    // Attach Breeze controllers to the primary chrome window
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
        await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(() => setTimeout(r, 150))));
        return true;
      })()`,
      { awaitPromise: true }
    );

    // =========================================================================
    // Check 1 — Zero-Idle-Repaint & Refresh-Driver Silence Gate
    // =========================================================================
    const idleStates = [
      {
        label: 'docked',
        verticalTabs: true,
        compactToolbar: false,
        sidebarVisibility: 'always-show',
      },
      {
        label: 'compact-zen-hidden',
        verticalTabs: true,
        compactToolbar: true,
        sidebarVisibility: 'expand-on-hover',
      },
    ];

    for (const st of idleStates) {
      await runCheck(`Check 1: Zero-idle-repaint & refresh-driver silence [${st.label}]`, async () => {
        // Ensure content side has no focused element (no blinking text caret)
        await gecko.contentEval(
          gecko.contentContext,
          '(() => { try { document.activeElement?.blur?.(); } catch {} return true; })()'
        );

        const raw = await gecko.chromeEval(
          `(async () => {
            const layoutMod = ChromeUtils.importESModule(${modSpec('BreezeLayout.sys.mjs')});
            Services.prefs.setBoolPref("sidebar.verticalTabs", ${JSON.stringify(st.verticalTabs)});
            Services.prefs.setBoolPref("breeze.ui.compactToolbar", ${JSON.stringify(st.compactToolbar)});
            Services.prefs.setStringPref("sidebar.visibility", ${JSON.stringify(st.sidebarVisibility)});
            Services.prefs.setBoolPref("sidebar.position_start", true);
            layoutMod.syncLayoutAttributes(window);
            layoutMod.hideFloatingSidebar(window, { immediate: true });

            try {
              window.document.activeElement?.blur?.();
            } catch {}
            try {
              Services.focus.clearFocus(window);
            } catch {}

            // Settle 1200ms so initial layout/transitions completely finish
            await new Promise((r) => setTimeout(r, 1200));

            const ac = new AbortController();
            const paintEvents = [];
            let idleChromePaints = 0;
            const startMs = performance.now();

            window.addEventListener(
              "MozAfterPaint",
              (ev) => {
                idleChromePaints++;
                if (paintEvents.length < 10) {
                  let rect = null;
                  try {
                    const br = ev.boundingClientRect;
                    if (br) {
                      rect = {
                        x: Math.round(br.x),
                        y: Math.round(br.y),
                        width: Math.round(br.width),
                        height: Math.round(br.height),
                      };
                    }
                  } catch {}
                  paintEvents.push({
                    offsetMs: Math.round(performance.now() - startMs),
                    rectCount: ev.clientRects?.length ?? null,
                    isTransaction: Boolean(ev.isTransaction),
                    boundingClientRect: rect,
                  });
                }
              },
              { signal: ac.signal }
            );

            const samples = [];
            let pendingTickCount = 0;
            try {
              for (let i = 0; i < 8; i++) {
                await new Promise((r) => setTimeout(r, 250));
                const hasPendingTick = Boolean(window.windowUtils?.refreshDriverHasPendingTick);
                if (hasPendingTick) pendingTickCount++;
                samples.push({
                  sampleIndex: i + 1,
                  offsetMs: Math.round(performance.now() - startMs),
                  hasPendingTick,
                  paintsSoFar: idleChromePaints,
                });
              }
            } finally {
              ac.abort();
            }

            return JSON.stringify({
              state: ${JSON.stringify(st.label)},
              settleMs: 1200,
              windowMs: 2000,
              idleChromePaints,
              paintEvents,
              pendingTickCount,
              pendingTickQuiet: pendingTickCount <= 1,
              sampleCount: samples.length,
              samples,
              listenerCleanedUp: ac.signal.aborted,
            });
          })()`,
          { awaitPromise: true }
        );

        const result = JSON.parse(raw);
        idleRepaint[st.label] = result;

        assert.equal(
          result.idleChromePaints,
          0,
          `[${st.label}] Expected 0 idle chrome MozAfterPaint events over 2000ms, got ${result.idleChromePaints}: ${JSON.stringify(result.paintEvents)}`
        );
        assert.ok(
          result.pendingTickCount < 4,
          `[${st.label}] Refresh driver stayed hot at idle (${result.pendingTickCount}/8 samples had refreshDriverHasPendingTick=true): ${JSON.stringify(result.samples)}`
        );

        return {
          idleChromePaints: result.idleChromePaints,
          pendingTickCount: result.pendingTickCount,
          pendingTickQuiet: result.pendingTickQuiet,
          sampleCount: result.sampleCount,
          listenerCleanedUp: result.listenerCleanedUp,
        };
      });
    }

    // =========================================================================
    // Check 2 — Heavy SPA Scroll & Mid-Scroll Compact-Zen Reveal Frame-Pacing
    // =========================================================================
    await runCheck('Check 2: Heavy SPA scroll & mid-scroll Compact-Zen reveal frame-pacing', async () => {
      await gecko.navigate(gecko.contentContext, heavySpaUrl);

      await gecko.chromeEval(
        `(async () => {
          const layoutMod = ChromeUtils.importESModule(${modSpec('BreezeLayout.sys.mjs')});
          Services.prefs.setBoolPref("sidebar.verticalTabs", true);
          Services.prefs.setBoolPref("breeze.ui.compactToolbar", true);
          Services.prefs.setStringPref("sidebar.visibility", "expand-on-hover");
          Services.prefs.setBoolPref("sidebar.position_start", true);
          layoutMod.syncLayoutAttributes(window);
          layoutMod.hideFloatingSidebar(window, { immediate: true });
          await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(() => setTimeout(r, 250))));
          return true;
        })()`,
        { awaitPromise: true }
      );

      const spaCtx = (await findContentContextByUrl(gecko, '/heavy-spa')) || gecko.contentContext;

      // Start the 1400ms rAF scroll sampler asynchronously inside content so chrome
      // can trigger reveal/hide mid-scroll with zero concurrent BiDi script.evaluate calls.
      await gecko.contentEval(
        spaCtx,
        `(() => {
          window.scrollTo(0, 0);
          const deltas = [];
          let rafCallbacks = 0;
          let lastTs = null;
          let finished = false;
          const tStart = performance.now();

          window.__breezeScrollDonePromise = new Promise((resolve) => {
            const finish = (timedOut = false) => {
              if (finished) return;
              finished = true;
              resolve({
                deltas,
                rafCallbacks,
                elapsedMs: Math.round(performance.now() - tStart),
                finalScrollY: Math.round(window.scrollY || 0),
                timedOut,
              });
            };
            const safetyTimer = setTimeout(() => finish(true), 3000);
            function step(ts) {
              if (finished) return;
              rafCallbacks++;
              if (lastTs !== null) {
                deltas.push(ts - lastTs);
              }
              lastTs = ts;
              window.scrollBy(0, 28);
              if (typeof window.__breezeHeavySpaDraw === 'function') {
                window.__breezeHeavySpaDraw(ts);
              }
              if (ts - tStart >= 1400) {
                clearTimeout(safetyTimer);
                finish(false);
                return;
              }
              window.requestAnimationFrame(step);
            }
            window.requestAnimationFrame(step);
          });
          return true;
        })()`
      );

      // Mid-scroll Compact-Zen sidebar reveal & hide
      await new Promise((r) => setTimeout(r, 400));
      const revealState = await gecko.chromeEval(`(() => {
        const layoutMod = ChromeUtils.importESModule(${modSpec('BreezeLayout.sys.mjs')});
        layoutMod.revealFloatingSidebar(window);
        return Boolean(layoutMod.isFloatingSidebarRevealed(window));
      })()`);

      await new Promise((r) => setTimeout(r, 450));
      const hideState = await gecko.chromeEval(
        `(async () => {
          const layoutMod = ChromeUtils.importESModule(${modSpec('BreezeLayout.sys.mjs')});
          layoutMod.hideFloatingSidebar(window, { immediate: false });
          await new Promise((r) => setTimeout(r, 260));
          return Boolean(layoutMod.isFloatingSidebarRevealed(window));
        })()`,
        { awaitPromise: true }
      );

      const scrollData = await gecko.contentEval(
        spaCtx,
        'window.__breezeScrollDonePromise.then((res) => JSON.stringify(res))',
        { awaitPromise: true }
      );
      const rawScroll = JSON.parse(scrollData);
      const deltas = Array.isArray(rawScroll.deltas) ? rawScroll.deltas : [];
      const sorted = [...deltas].sort((a, b) => a - b);
      const totalFrames = deltas.length;
      const severeJankCount = deltas.filter((d) => d > 66).length;
      const severeJankPct = totalFrames > 0 ? round1((severeJankCount / totalFrames) * 100) : 100;

      framePacing = {
        totalFrames,
        rafCallbacks: rawScroll.rafCallbacks,
        elapsedMs: rawScroll.elapsedMs,
        finalScrollY: rawScroll.finalScrollY,
        timedOut: Boolean(rawScroll.timedOut),
        p50FrameMs: percentile(sorted, 50),
        p95FrameMs: percentile(sorted, 95),
        maxFrameMs: sorted.length ? round1(sorted[sorted.length - 1]) : 0,
        severeJankCount,
        severeJankPct,
        sidebarRevealedMidScroll: Boolean(revealState),
        sidebarRevealedAfterHide: Boolean(hideState),
      };

      assert.equal(
        framePacing.sidebarRevealedMidScroll,
        true,
        'Expected Compact-Zen sidebar to reveal during mid-scroll trigger'
      );
      assert.equal(
        framePacing.sidebarRevealedAfterHide,
        false,
        'Expected Compact-Zen sidebar to collapse after hideFloatingSidebar'
      );
      assert.ok(
        framePacing.finalScrollY > 0,
        `Expected /heavy-spa scrollY to advance during pacing loop, got ${framePacing.finalScrollY}`
      );
      assert.ok(
        framePacing.totalFrames >= 12,
        `Expected >= 12 frame delta samples during 1400ms scroll, got ${framePacing.totalFrames}`
      );
      assert.ok(
        framePacing.severeJankPct <= 25,
        `Severe frame jank (>66ms) exceeded 25%: ${framePacing.severeJankPct}% (${framePacing.severeJankCount}/${framePacing.totalFrames})`
      );

      return framePacing;
    });

    // =========================================================================
    // Check 3a — Metamorphic Layout Invariance Roundtrip
    // =========================================================================
    await runCheck('Check 3a: Metamorphic layout roundtrip (docked -> compact-zen -> top-strip -> docked)', async () => {
      // Restore docked mode and navigate primary tab to /idle-static
      await gecko.navigate(gecko.contentContext, idleUrl);
      await gecko.chromeEval(
        `(async () => {
          const layoutMod = ChromeUtils.importESModule(${modSpec('BreezeLayout.sys.mjs')});
          Services.prefs.setBoolPref("sidebar.verticalTabs", true);
          Services.prefs.setBoolPref("breeze.ui.compactToolbar", false);
          Services.prefs.setStringPref("sidebar.visibility", "always-show");
          layoutMod.syncLayoutAttributes(window);
          layoutMod.hideFloatingSidebar(window, { immediate: true });

          const tab1 = window.gBrowser.tabs[0];
          if (!tab1.pinned) window.gBrowser.pinTab(tab1);

          const tab2 = window.gBrowser.addTrustedTab(${JSON.stringify(heavySpaUrl)});
          window.gBrowser.selectedTab = tab2;
          await new Promise((resolve) => {
            const deadline = Date.now() + 6000;
            const tick = () => {
              const busy = Boolean(tab2.hasAttribute?.("busy"));
              const spec = tab2.linkedBrowser?.currentURI?.spec || "";
              if ((!busy && spec.includes("/heavy-spa")) || Date.now() >= deadline) {
                resolve();
                return;
              }
              setTimeout(tick, 50);
            };
            tick();
          });
          await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(() => setTimeout(r, 150))));
          return true;
        })()`,
        { awaitPromise: true }
      );

      const tab2Ctx = await findContentContextByUrl(gecko, '/heavy-spa');
      assert.ok(tab2Ctx, 'Could not find BiDi content context for /heavy-spa tab');

      // Scroll tab 2 precisely to scrollY = 300
      const scrollSet = await gecko.contentEval(
        tab2Ctx,
        `(async () => {
          window.scrollTo({ top: 300, behavior: 'instant' });
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 100))));
          return Math.round(window.scrollY || 0);
        })()`,
        { awaitPromise: true }
      );
      assert.ok(
        Math.abs(scrollSet - 300) <= 2,
        `Expected initial /heavy-spa scrollY ~ 300, got ${scrollSet}`
      );

      const takeSnapshot = async () => {
        const tabRaw = await gecko.chromeEval(`(() => {
          const tabs = Array.from(window.gBrowser?.tabs || []);
          return JSON.stringify({
            tabCount: tabs.length,
            urls: tabs.map((t) => t.linkedBrowser?.currentURI?.spec || ""),
            pinnedFlags: tabs.map((t) => Boolean(t.pinned)),
            activeUrl: window.gBrowser?.selectedTab?.linkedBrowser?.currentURI?.spec || "",
          });
        })()`);
        const snap = JSON.parse(tabRaw);
        const scrollY = await gecko.contentEval(tab2Ctx, 'Math.round(window.scrollY || 0)');
        return { ...snap, scrollY };
      };

      const before = await takeSnapshot();
      const cycleModes = [
        { name: 'compact-zen', verticalTabs: true, compactToolbar: true, sidebarVisibility: 'expand-on-hover' },
        { name: 'top-strip', verticalTabs: false, compactToolbar: false, sidebarVisibility: 'always-show' },
        { name: 'docked', verticalTabs: true, compactToolbar: false, sidebarVisibility: 'always-show' },
      ];
      const visited = [];

      for (const mode of cycleModes) {
        await gecko.chromeEval(
          `(async () => {
            const layoutMod = ChromeUtils.importESModule(${modSpec('BreezeLayout.sys.mjs')});
            Services.prefs.setBoolPref("sidebar.verticalTabs", ${JSON.stringify(mode.verticalTabs)});
            Services.prefs.setBoolPref("breeze.ui.compactToolbar", ${JSON.stringify(mode.compactToolbar)});
            Services.prefs.setStringPref("sidebar.visibility", ${JSON.stringify(mode.sidebarVisibility)});
            layoutMod.syncLayoutAttributes(window);
            if (${JSON.stringify(mode.name === 'compact-zen')}) {
              layoutMod.revealFloatingSidebar(window);
              await new Promise((r) => window.requestAnimationFrame(() => setTimeout(r, 120)));
              layoutMod.hideFloatingSidebar(window, { immediate: true });
            } else {
              layoutMod.hideFloatingSidebar(window, { immediate: true });
            }
            await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(() => setTimeout(r, 160))));
            return true;
          })()`,
          { awaitPromise: true }
        );
        visited.push(mode.name);
      }

      const after = await takeSnapshot();
      const scrollDriftPx = Math.abs(after.scrollY - before.scrollY);
      metamorphic.layoutRoundtrip = { before, after, visited, scrollDriftPx };

      // Cleanup tab2 & unpin tab1 so remaining checks start from 1 clean tab
      await gecko.chromeEval(`(() => {
        const tabs = Array.from(window.gBrowser?.tabs || []);
        for (const t of tabs) {
          if (t.linkedBrowser?.currentURI?.spec?.includes("/heavy-spa")) {
            window.gBrowser.removeTab(t);
          } else if (t.pinned) {
            window.gBrowser.unpinTab(t);
          }
        }
        return true;
      })()`);

      assert.equal(after.tabCount, before.tabCount, `Tab count drifted: ${before.tabCount} -> ${after.tabCount}`);
      assert.deepEqual(after.urls, before.urls, `Tab URLs drifted: ${JSON.stringify(before.urls)} -> ${JSON.stringify(after.urls)}`);
      assert.deepEqual(
        after.pinnedFlags,
        before.pinnedFlags,
        `Pinned flags drifted: ${JSON.stringify(before.pinnedFlags)} -> ${JSON.stringify(after.pinnedFlags)}`
      );
      assert.equal(
        after.activeUrl,
        before.activeUrl,
        `Active tab URL drifted: ${before.activeUrl} -> ${after.activeUrl}`
      );
      assert.ok(
        scrollDriftPx <= 2,
        `Scroll position drifted by ${scrollDriftPx}px across layout roundtrip (${before.scrollY} -> ${after.scrollY})`
      );

      return metamorphic.layoutRoundtrip;
    });

    // =========================================================================
    // Check 3b — Metamorphic 5-Theme Roundtrip
    // =========================================================================
    await runCheck('Check 3b: Metamorphic 5-theme roundtrip (viewport stability & zero console errors)', async () => {
      const errorsBefore = scanOutputLogForErrors(gecko.getOutputLog());
      const raw = await gecko.chromeEval(
        `(async () => {
          const themesMod = ChromeUtils.importESModule(${modSpec('BreezeThemes.sys.mjs')});
          const layoutMod = ChromeUtils.importESModule(${modSpec('BreezeLayout.sys.mjs')});
          Services.prefs.setBoolPref("sidebar.verticalTabs", true);
          Services.prefs.setBoolPref("breeze.ui.compactToolbar", false);
          Services.prefs.setStringPref("sidebar.visibility", "always-show");
          layoutMod.syncLayoutAttributes(window);

          const tabpanels = window.document.getElementById("tabbrowser-tabpanels");
          if (!tabpanels) {
            throw new Error("Missing #tabbrowser-tabpanels element");
          }

          const sequence = ${JSON.stringify(THEME_ROUNDTRIP_SEQUENCE)};
          const steps = [];
          for (const themeId of sequence) {
            Services.prefs.setStringPref("breeze.theme.id", themeId);
            themesMod.applyThemeToWindow(window, { themeId, look: "dark" });
            await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(() => setTimeout(r, 90))));
            const rect = tabpanels.getBoundingClientRect();
            steps.push({
              themeId,
              appliedAttr: window.document.documentElement.getAttribute("breeze-theme"),
              width: Math.round(rect.width * 10) / 10,
              height: Math.round(rect.height * 10) / 10,
            });
          }
          return JSON.stringify(steps);
        })()`,
        { awaitPromise: true }
      );

      const steps = JSON.parse(raw);
      const baseline = steps[0];
      let maxWidthDriftPx = 0;
      let maxHeightDriftPx = 0;
      const mismatchedThemes = [];

      for (const s of steps) {
        maxWidthDriftPx = Math.max(maxWidthDriftPx, round1(Math.abs(s.width - baseline.width)));
        maxHeightDriftPx = Math.max(maxHeightDriftPx, round1(Math.abs(s.height - baseline.height)));
        if (s.appliedAttr !== s.themeId) {
          mismatchedThemes.push({ expected: s.themeId, actual: s.appliedAttr });
        }
      }

      const errorsAfter = scanOutputLogForErrors(gecko.getOutputLog());
      const newErrors = errorsAfter.errors.slice(errorsBefore.errorCount);

      metamorphic.themeRoundtrip = {
        sequence: THEME_ROUNDTRIP_SEQUENCE,
        baseline: { width: baseline.width, height: baseline.height },
        maxWidthDriftPx,
        maxHeightDriftPx,
        mismatchedThemes,
        newConsoleErrors: newErrors.length,
        errorSamples: newErrors.slice(0, 10),
        steps,
      };

      assert.equal(
        mismatchedThemes.length,
        0,
        `Theme attribute mismatch during roundtrip: ${JSON.stringify(mismatchedThemes)}`
      );
      assert.ok(
        maxWidthDriftPx <= 1 && maxHeightDriftPx <= 1,
        `#tabbrowser-tabpanels drifted during 5-theme roundtrip (maxΔW=${maxWidthDriftPx}px, maxΔH=${maxHeightDriftPx}px)`
      );
      assert.equal(
        newErrors.length,
        0,
        `Console error(s) emitted during 5-theme roundtrip: ${JSON.stringify(newErrors.slice(0, 5))}`
      );

      return {
        themesCycled: THEME_ROUNDTRIP_SEQUENCE.length,
        baseline: metamorphic.themeRoundtrip.baseline,
        maxWidthDriftPx,
        maxHeightDriftPx,
        newConsoleErrors: newErrors.length,
      };
    });

    // =========================================================================
    // Check 3c — 5-Window Open/Close Leak Soak (ghostWindows === 0)
    // =========================================================================
    await runCheck('Check 3c: 5-window open/close leak soak (ghostWindows === 0)', async () => {
      // Run one chromeEval per window so each stays comfortably under BiDi's 20s command timeout.
      const iterations = [];
      for (let i = 0; i < 5; i++) {
        const iterRaw = await gecko.chromeEval(
          `(async () => {
            const initMod = ChromeUtils.importESModule(${modSpec('BreezeInit.sys.mjs')});
            const layoutMod = ChromeUtils.importESModule(${modSpec('BreezeLayout.sys.mjs')});
            const siteCardMod = ChromeUtils.importESModule(${modSpec('BreezeSiteCard.sys.mjs')});

            const win = OpenBrowserWindow();
            let urlBarOpened = false;
            let siteCardOpened = false;
            try {
              await new Promise((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error("Timed out waiting for soak window " + ${i})), 8000);
                const finish = () => {
                  clearTimeout(timer);
                  resolve();
                };
                if (win.document.readyState === "complete") finish();
                else win.addEventListener("load", finish, { once: true });
              });

              if (win.gBrowserInit && !win.gBrowserInit.delayedStartupFinished) {
                await new Promise((resolve) => {
                  const timer = setTimeout(() => {
                    try {
                      Services.obs.removeObserver(obs, "browser-delayed-startup-finished");
                    } catch {}
                    resolve();
                  }, 5000);
                  const obs = {
                    observe(subject) {
                      if (subject !== win && subject?.wrappedJSObject !== win) return;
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

              initMod.initBreezeWindow(win);
              await new Promise((r) => ChromeUtils.idleDispatch(() => setTimeout(r, 80)));

              urlBarOpened = Boolean(layoutMod.openFloatingUrlBar(win, { initialValue: "" }));
              await new Promise((r) => setTimeout(r, 40));
              layoutMod.closeFloatingUrlBar(win);

              siteCardOpened = Boolean(siteCardMod.openSiteCard(win));
              await new Promise((r) => setTimeout(r, 40));
              siteCardMod.closeSiteCard(win);
            } finally {
              if (!win.closed) {
                const unloaded = new Promise((resolve) => {
                  const timer = setTimeout(resolve, 4000);
                  win.addEventListener(
                    "unload",
                    () => {
                      clearTimeout(timer);
                      resolve();
                    },
                    { once: true }
                  );
                });
                win.close();
                await unloaded;
              }
            }

            await new Promise((r) => setTimeout(r, 80));
            return JSON.stringify({
              index: ${i + 1},
              urlBarOpened,
              siteCardOpened,
              closed: Boolean(win.closed),
            });
          })()`,
          { awaitPromise: true }
        );
        iterations.push(JSON.parse(iterRaw));
      }

      // Force 3x GC/CC before reading ghostWindows
      const ghostWindows = await gecko.chromeEval(
        `(async () => {
          await new Promise((r) => setTimeout(r, 250));
          for (let g = 0; g < 3; g++) {
            Cu.forceGC();
            Cu.forceCC();
            await new Promise((r) => setTimeout(r, 150));
          }
          return Cc["@mozilla.org/memory-reporter-manager;1"]
            .getService(Ci.nsIMemoryReporterManager)
            .ghostWindows;
        })()`,
        { awaitPromise: true }
      );

      const result = {
        windowsCompleted: iterations.length,
        iterations,
        ghostWindows,
      };
      metamorphic.windowLeakSoak = result;

      assert.equal(result.windowsCompleted, 5, `Expected 5 soak windows, completed ${result.windowsCompleted}`);
      for (const it of result.iterations) {
        assert.equal(it.closed, true, `Soak window ${it.index} failed to close cleanly`);
      }
      assert.equal(
        result.ghostWindows,
        0,
        `Expected 0 ghost windows after 5-window soak + 3x GC/CC, found ${result.ghostWindows}`
      );

      return result;
    });

    // =========================================================================
    // Check 4 — Graphics & Compositor Diagnostic (Troubleshoot.snapshot())
    // =========================================================================
    await runCheck('Check 4: Graphics & compositor diagnostic (Troubleshoot.snapshot())', async () => {
      const raw = await gecko.chromeEval(
        `(async () => {
          const { Troubleshoot } = ChromeUtils.importESModule("resource://gre/modules/Troubleshoot.sys.mjs");
          const snapshot = await Promise.race([
            Troubleshoot.snapshot(),
            new Promise((_, reject) => setTimeout(() => reject(new Error("Troubleshoot.snapshot() timed out")), 10000)),
          ]);

          let gfxInfo = null;
          try {
            gfxInfo = Cc["@mozilla.org/gfx/info;1"].getService(Ci.nsIGfxInfo);
          } catch {}

          const gfx = snapshot?.graphics || {};
          const features = Array.isArray(gfx.featureLog?.features) ? gfx.featureLog.features : [];
          const findFeature = (name) => features.find((f) => f && f.name === name) || null;

          const webrenderFeat = findFeature("WEBRENDER");
          const hwVideoFeat =
            findFeature("HARDWARE_VIDEO_DECODING") ||
            findFeature("HW_DECODED_VIDEO_ZERO_COPY") ||
            findFeature("DMABUF_VIDEO_DECODE") ||
            null;

          let windowProtocol = gfx.windowProtocol || null;
          if (!windowProtocol && gfxInfo) {
            try {
              windowProtocol = gfxInfo.windowProtocol || null;
            } catch {}
          }

          const compositor = gfx.compositor || gfx.windowLayerManagerType || null;
          const failures = Array.isArray(gfx.failures) ? gfx.failures : [];
          const failureLog = Array.isArray(gfx.failureLog) ? gfx.failureLog : [];

          return JSON.stringify({
            snapshotSucceeded: Boolean(snapshot && typeof snapshot === "object"),
            windowProtocol,
            compositor,
            hardwareVideoDecoding: hwVideoFeat ? hwVideoFeat.status || "unknown" : null,
            webrenderStatus: webrenderFeat ? webrenderFeat.status || "unknown" : null,
            numTotalWindows: gfx.numTotalWindows ?? null,
            failures,
            failureLog,
          });
        })()`,
        { awaitPromise: true }
      );

      const parsed = JSON.parse(raw);
      const allFailureLines = [
        ...parsed.failures.map((f) => String(f)),
        ...parsed.failureLog.map((f) => String(f)),
      ];
      const unexpectedFailures = allFailureLines.filter(
        (line) => !BENIGN_GFX_FAILURE_PATTERNS.some((re) => re.test(line))
      );

      graphics = {
        snapshotSucceeded: parsed.snapshotSucceeded,
        windowProtocol: parsed.windowProtocol,
        compositor: parsed.compositor,
        hardwareVideoDecoding: parsed.hardwareVideoDecoding,
        webrenderStatus: parsed.webrenderStatus,
        numTotalWindows: parsed.numTotalWindows,
        failureCount: allFailureLines.length,
        unexpectedFailures,
      };

      assert.equal(graphics.snapshotSucceeded, true, 'Troubleshoot.snapshot() returned empty result');
      assert.ok(
        typeof graphics.compositor === 'string' && graphics.compositor.trim().length > 0,
        `Expected graphics.compositor to be populated, got ${JSON.stringify(graphics.compositor)}`
      );
      assert.equal(
        unexpectedFailures.length,
        0,
        `Unexpected graphics failure log(s) detected: ${JSON.stringify(unexpectedFailures.slice(0, 8))}`
      );

      return graphics;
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
      idlePaintsDocked: idleRepaint.docked?.idleChromePaints ?? null,
      idlePaintsCompactZen: idleRepaint['compact-zen-hidden']?.idleChromePaints ?? null,
      scrollTotalFrames: framePacing?.totalFrames ?? null,
      scrollP95FrameMs: framePacing?.p95FrameMs ?? null,
      scrollSevereJankPct: framePacing?.severeJankPct ?? null,
      layoutScrollDriftPx: metamorphic.layoutRoundtrip?.scrollDriftPx ?? null,
      themeMaxViewportDriftPx: metamorphic.themeRoundtrip
        ? Math.max(metamorphic.themeRoundtrip.maxWidthDriftPx, metamorphic.themeRoundtrip.maxHeightDriftPx)
        : null,
      soakGhostWindows: metamorphic.windowLeakSoak?.ghostWindows ?? null,
      compositor: graphics?.compositor ?? null,
      webrenderStatus: graphics?.webrenderStatus ?? null,
    },
    idleRepaint,
    framePacing,
    metamorphic,
    graphics,
  };
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  const { jsonOut } = parseArgs(process.argv.slice(2));
  const report = await runCompositorEval();
  const payload = `${JSON.stringify(report, null, 2)}\n`;
  if (jsonOut) {
    fs.mkdirSync(path.dirname(path.resolve(jsonOut)), { recursive: true });
    fs.writeFileSync(path.resolve(jsonOut), payload, 'utf8');
  }
  process.stdout.write(payload);
  process.exit(report.ok ? 0 : 1);
}
