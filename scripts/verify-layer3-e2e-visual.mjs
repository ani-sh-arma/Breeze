#!/usr/bin/env node
/**
 * Layer 3 — End-to-End Black-Box & Rendered-Pixel Visual UI Verification (15-45s)
 *
 * Exercises live Gecko against local HTTP fixtures via WebDriver BiDi (chrome + content)
 * with Breeze's REAL production Phase 1–3 chrome modules attached:
 *  1. W3C GPC: verifies `Sec-GPC: 1` request header and `navigator.globalPrivacyControl === true`.
 *  2. Same-Origin / CORS enforcement across two distinct local origins (127.0.0.1 vs 127.0.0.2).
 *  3. Phase 2 Spaces Cookie & localStorage Isolation across Personal, isolated Work Container & Shared.
 *  4. Rendered-Pixel Visual UI Verification across Zen-Grade Phase 1–3 Chrome, Space Dock,
 *     5 Themes, Space Accent, Top Strip, Dark New Tab, Phase 3 Curtain + Dusk Pixel Darkening,
 *     and Native Breeze Settings (Dark & Light).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROJECT_ROOT } from './lib/breeze-prefs-parser.mjs';
import { launchGeckoBiDi } from './lib/gecko-bidi.mjs';
import { decodePng, hexToRgb, rgbDistance, sampleRegionMedianRgb } from './lib/png-inspector.mjs';
import { resolveThemeTokens } from '../overlay/browser/components/breeze/BreezeThemes.sys.mjs';

function startFixtureServers() {
  const seenHeaders = [];

  const primary = http.createServer((req, res) => {
    const urlPath = req.url || '/';
    seenHeaders.push({ url: urlPath, headers: req.headers });

    if (urlPath.startsWith('/article')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><head><title>Breeze — Zen Minimalism, Zero Bloat</title></head>
        <body style="font-family:Inter,system-ui,-apple-system,sans-serif;background:#0d1117;color:#e6edf3;padding:56px 64px;max-width:740px;margin:0 auto;line-height:1.68;">
          <div style="font-size:11px;letter-spacing:0.09em;text-transform:uppercase;color:#8b949e;margin-bottom:12px;">Breeze Browser · Phase 3 · Gecko 162</div>
          <h1 style="margin:0 0 16px;font-size:30px;font-weight:650;letter-spacing:-0.02em;">Immaculate Minimalism, Zero WebRender Bloat</h1>
          <p style="color:#c9d1d9;font-size:15.5px;margin:0 0 18px;">Zen-grade calm proportions, Container-backed Spaces, low-RAM Tab Sleep, Native Privacy Shield, Element Curtain, Dusk Smart Darkener, and Native Settings — with zero backdrop-filter blurs and zero idle CPU burn.</p>
          <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin-top:28px;">
            <div style="background:#161b22;border:1px solid #30363d;border-radius:10px;padding:14px 16px;">
              <div style="font-size:11px;color:#8b949e;margin-bottom:4px;">Idle CPU</div>
              <div style="font-size:20px;font-weight:600;color:#3fb950;">&lt; 0.3%</div>
            </div>
            <div style="background:#161b22;border:1px solid #30363d;border-radius:10px;padding:14px 16px;">
              <div style="font-size:11px;color:#8b949e;margin-bottom:4px;">Tab Sleep Savings</div>
              <div style="font-size:20px;font-weight:600;color:#2f81f7;">-36% PSS</div>
            </div>
            <div style="background:#161b22;border:1px solid #30363d;border-radius:10px;padding:14px 16px;">
              <div style="font-size:11px;color:#8b949e;margin-bottom:4px;">Ghost Windows</div>
              <div style="font-size:20px;font-weight:600;color:#e6edf3;">0</div>
            </div>
          </div>
        </body></html>`);
      return;
    }

    if (urlPath.startsWith('/bright-news')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><head><title>Bright Daily — Light Site</title></head>
        <body style="margin:0;background:#ffffff;color:#111827;font-family:Inter,system-ui,sans-serif;">
          <div id="cookie-banner" style="background:#fef08a;color:#713f12;padding:24px 32px;font-weight:600;border-bottom:2px solid #eab308;">
            ANNOYING COOKIE POPUP — ZAP ME WITH BREEZE CURTAIN
          </div>
          <main style="padding:48px 56px;max-width:700px;">
            <h1 style="margin:0 0 12px;font-size:28px;">Bright Legacy Documentation</h1>
            <p style="font-size:15px;line-height:1.65;color:#374151;">This page has a stark #ffffff light background and an intrusive top banner. Breeze Curtain removes the banner permanently and Breeze Dusk gently darkens the canvas.</p>
          </main>
        </body></html>`);
      return;
    }

    if (urlPath.startsWith('/set-state')) {
      const qs = new URL(urlPath, 'http://127.0.0.1').searchParams;
      const val = qs.get('v') || 'space_secret';
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'set-cookie': `breeze_space_token=${val}; Path=/`,
      });
      res.end(`<!doctype html><html><head><title>Set State</title></head><body>
        <script>localStorage.setItem('breeze_ls_token', ${JSON.stringify(val)});</script>OK
      </body></html>`);
      return;
    }

    if (urlPath.startsWith('/read-state')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><head><title>Read State</title></head><body>
        <pre id="cookie">${req.headers.cookie || ''}</pre>
        <pre id="ls"></pre>
        <script>document.getElementById('ls').textContent = localStorage.getItem('breeze_ls_token') || '';</script>
      </body></html>`);
      return;
    }

    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><head><title>Breeze Home Fixture</title></head><body><h1>Breeze</h1></body></html>');
  });

  const secondary = http.createServer((req, res) => {
    const urlPath = req.url || '/';
    if (urlPath.startsWith('/cors-open')) {
      res.writeHead(200, {
        'content-type': 'application/json',
        'access-control-allow-origin': '*',
      });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ secret: true }));
  });

  return Promise.all([
    new Promise((r) => primary.listen(0, '127.0.0.1', () => r(primary))),
    new Promise((r) => secondary.listen(0, '127.0.0.2', () => r(secondary))),
  ]).then(([p, s]) => ({
    primary: p,
    secondary: s,
    primaryUrl: `http://127.0.0.1:${p.address().port}`,
    secondaryUrl: `http://127.0.0.2:${s.address().port}`,
    seenHeaders,
    close: () => Promise.all([new Promise((r) => p.close(r)), new Promise((r) => s.close(r))]),
  }));
}

async function applyLiveTheme(gecko, moduleBase, themeId, look) {
  const resolved = resolveThemeTokens(themeId, look);
  await gecko.chromeEval(`(() => {
    const { applyThemeToWindow } = ChromeUtils.importESModule(${JSON.stringify(`${moduleBase}BreezeThemes.sys.mjs`)});
    applyThemeToWindow(window, { themeId: ${JSON.stringify(themeId)}, look: ${JSON.stringify(look)} });
    return true;
  })()`);
  await new Promise((r) => setTimeout(r, 180));
  return resolved;
}

export async function runLayer3() {
  const t0 = performance.now();
  const checks = [];
  const shotsDir = path.join(PROJECT_ROOT, 'build', 'verify-gecko');
  fs.mkdirSync(shotsDir, { recursive: true });

  async function runCheck(name, fn) {
    const c0 = performance.now();
    try {
      const detail = await fn();
      checks.push({ name, ok: true, durationMs: Math.round(performance.now() - c0), detail: detail ?? null });
    } catch (err) {
      checks.push({
        name,
        ok: false,
        durationMs: Math.round(performance.now() - c0),
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const fixtures = await startFixtureServers();
  const gecko = await launchGeckoBiDi({ name: 'layer3-e2e', applyBreezePrefs: true, loadBreezeOverlayCss: true });

  try {
    const moduleBase = await gecko.registerBreezeModules();
    const modSpec = (name) => JSON.stringify(`${moduleBase}${name}`);

    await runCheck('W3C GPC: Sec-GPC header sent and navigator.globalPrivacyControl === true', async () => {
      await gecko.navigate(gecko.contentContext, `${fixtures.primaryUrl}/`);
      const domGpc = await gecko.contentEval(gecko.contentContext, 'navigator.globalPrivacyControl');
      assert.equal(domGpc, true);
      const req = fixtures.seenHeaders.find((h) => h.url === '/');
      assert.ok(req);
      assert.equal(req.headers['sec-gpc'], '1');
      return { secGpcHeader: req.headers['sec-gpc'], domGpc };
    });

    await runCheck('CORS standard enforcement: allows Access-Control-Allow-Origin * and blocks cross-site closed origin', async () => {
      const raw = await gecko.contentEval(
        gecko.contentContext,
        `(async () => {
          const openRes = await fetch(${JSON.stringify(`${fixtures.secondaryUrl}/cors-open`)});
          const openJson = await openRes.json();
          let closedBlocked = false;
          try {
            await fetch(${JSON.stringify(`${fixtures.secondaryUrl}/cors-closed`)});
          } catch {
            closedBlocked = true;
          }
          return JSON.stringify({ openOk: openJson.ok, closedBlocked });
        })()`,
        { awaitPromise: true }
      );
      const res = JSON.parse(raw);
      assert.equal(res.openOk, true);
      assert.equal(res.closedBlocked, true);
      return res;
    });

    await runCheck('Phase 2 BreezeSpaces Container Isolation: isolated Work Space cookies never leak to Personal, while sharesSignIns shares intentionally', async () => {
      const setPersonalUrl = `${fixtures.primaryUrl}/set-state?v=personal_token`;
      const setWorkUrl = `${fixtures.primaryUrl}/set-state?v=work_secret_token`;
      const readUrl = `${fixtures.primaryUrl}/read-state`;

      const raw = await gecko.chromeEval(`(async () => {
        const spacesMod = ChromeUtils.importESModule(${modSpec('BreezeSpaces.sys.mjs')});
        spacesMod.attachSpacesController(window);

        const personal = spacesMod.loadSpaces()[0];
        const work = spacesMod.createAndSwitchSpace(window, { name: "Work", colour: 1, icon: "briefcase" });
        const dev = spacesMod.createAndSwitchSpace(window, { name: "Dev", colour: 2, icon: "terminal" });
        const shared = spacesMod.createAndSwitchSpace(window, { name: "Reading", colour: 3, icon: "book", sharesSignIns: true });

        async function openAndWait(space, url) {
          const tab = spacesMod.openTabInSpace(window, space, url);
          gBrowser.selectedTab = tab;
          await new Promise((resolve, reject) => {
            let settled = false;
            const listener = {
              onStateChange(webProgress, req, flags) {
                if ((flags & Ci.nsIWebProgressListener.STATE_STOP) && webProgress.isTopLevel && !settled) {
                  settled = true;
                  clearTimeout(timer);
                  try { tab.linkedBrowser.removeProgressListener(listener); } catch {}
                  resolve();
                }
              },
              QueryInterface: ChromeUtils.generateQI(["nsIWebProgressListener", "nsISupportsWeakReference"]),
            };
            const timer = setTimeout(() => {
              if (!settled) {
                settled = true;
                try { tab.linkedBrowser.removeProgressListener(listener); } catch {}
                reject(new Error("Timed out loading tab in Space: " + url));
              }
            }, 6000);
            tab.linkedBrowser.addProgressListener(listener);
          });
          return tab;
        }

        const tP = await openAndWait(personal, ${JSON.stringify(setPersonalUrl)});
        const tW = await openAndWait(work, ${JSON.stringify(setWorkUrl)});
        gBrowser.removeTab(tP);
        gBrowser.removeTab(tW);

        const rWork = await openAndWait(work, ${JSON.stringify(readUrl)});
        const rPersonal = await openAndWait(personal, ${JSON.stringify(readUrl)});
        const rShared = await openAndWait(shared, ${JSON.stringify(readUrl)});
        gBrowser.removeTab(rWork);
        gBrowser.removeTab(rPersonal);
        gBrowser.removeTab(rShared);

        spacesMod.switchSpace(window, personal.id);
        return JSON.stringify({ workCid: work.userContextId, devCid: dev.userContextId, sharedCid: shared.userContextId });
      })()`, { awaitPromise: true });

      const meta = JSON.parse(raw);
      const reads = fixtures.seenHeaders.filter((h) => h.url === '/read-state');
      assert.ok(reads.length >= 3);
      const workCookie = reads[reads.length - 3].headers.cookie || '';
      const personalCookie = reads[reads.length - 2].headers.cookie || '';
      const sharedCookie = reads[reads.length - 1].headers.cookie || '';

      assert.match(workCookie, /breeze_space_token=work_secret_token/);
      assert.equal(workCookie.includes('personal_token'), false);
      assert.match(personalCookie, /breeze_space_token=personal_token/);
      assert.equal(personalCookie.includes('work_secret_token'), false);
      assert.match(sharedCookie, /breeze_space_token=personal_token/);
      assert.equal(sharedCookie.includes('work_secret_token'), false);

      return { ...meta, workIsolated: true, personalIsolated: true, sharedSharesPersonal: true };
    });

    await runCheck('Phase 1–3 Zen-Grade Rendered-Pixel Visual Audit: 5 Themes, Space Dock, Curtain+Dusk Darkening & Native Settings', async () => {
      await gecko.navigate(gecko.contentContext, `${fixtures.primaryUrl}/article`);
      await new Promise((r) => setTimeout(r, 250));

      // Attach TabSleep, Shield & Curtain/Dusk actors
      await gecko.chromeEval(`(async () => {
        const sleepMod = ChromeUtils.importESModule(${modSpec('BreezeTabSleep.sys.mjs')});
        const shieldMod = ChromeUtils.importESModule(${modSpec('BreezeShield.sys.mjs')});
        const curtainMod = ChromeUtils.importESModule(${modSpec('BreezeCurtainParent.sys.mjs')});
        const duskMod = ChromeUtils.importESModule(${modSpec('BreezeDuskParent.sys.mjs')});
        curtainMod.registerCurtainActor(${JSON.stringify(moduleBase)});
        duskMod.registerDuskActor(${JSON.stringify(moduleBase)});
        sleepMod.attachTabSleepController(window);
        shieldMod.attachShieldController(window);
        const bgTab = gBrowser.addTrustedTab(${JSON.stringify(`${fixtures.primaryUrl}/`)}, { inBackground: true });
        await new Promise((r) => setTimeout(r, 250));
        sleepMod.sleepTabNow(window, bgTab);
        return true;
      })()`, { awaitPromise: true });

      const captures = [
        { file: 'phase1-github-dark.png', theme: 'github', look: 'dark' },
        { file: 'phase1-github-light.png', theme: 'github', look: 'light' },
        { file: 'phase1-tokyo-night-dark.png', theme: 'tokyo-night', look: 'dark' },
        { file: 'phase1-nord-dark.png', theme: 'nord', look: 'dark' },
        { file: 'phase1-rose-pine-dark.png', theme: 'rose-pine', look: 'dark' },
      ];

      const visualAudit = {};

      for (const cap of captures) {
        const resolved = await applyLiveTheme(gecko, moduleBase, cap.theme, cap.look);
        const outPath = path.join(shotsDir, cap.file);
        const buf = await gecko.captureScreenshot(gecko.chromeContext, outPath);
        const decoded = decodePng(buf);
        assert.equal(decoded.width, 1280);
        assert.equal(decoded.height, 800);

        const sidebarSample = sampleRegionMedianRgb(decoded, { x: 24, y: 300, w: 180, h: 360 });
        const expectedSidebarRgb = hexToRgb(resolved.tokens.sidebarBg);
        const sidebarDist = Math.round(rgbDistance(sidebarSample.rgb, expectedSidebarRgb) * 10) / 10;

        assert.ok(sidebarDist <= 18, `${cap.file}: sidebar RGB ${JSON.stringify(sidebarSample.rgb)} vs ${resolved.tokens.sidebarBg} (dist=${sidebarDist})`);
        visualAudit[cap.file] = {
          size: `${decoded.width}x${decoded.height}`,
          bytes: buf.length,
          sidebarActualRgb: sidebarSample.rgb,
          sidebarExpectedHex: resolved.tokens.sidebarBg,
          sidebarRgbDist: sidebarDist,
          sidebarLuma: sidebarSample.luma,
        };
      }

      assert.ok(visualAudit['phase1-github-light.png'].sidebarLuma - visualAudit['phase1-github-dark.png'].sidebarLuma >= 180);

      // Phase 2 Work Space screenshot (ocean-blue #4285f5 2px accent bar)
      await applyLiveTheme(gecko, moduleBase, 'github', 'dark');
      await gecko.chromeEval(`(async () => {
        const spacesMod = ChromeUtils.importESModule(${modSpec('BreezeSpaces.sys.mjs')});
        const work = spacesMod.loadSpaces().find((s) => s.name === "Work");
        if (work) {
          spacesMod.switchSpace(window, work.id);
          const tab = spacesMod.openTabInSpace(window, work, ${JSON.stringify(`${fixtures.primaryUrl}/article`)});
          gBrowser.selectedTab = tab;
        }
        await new Promise((r) => setTimeout(r, 300));
        return true;
      })()`, { awaitPromise: true });
      const workShotPath = path.join(shotsDir, 'phase2-work-space-dark.png');
      const workDecoded = decodePng(await gecko.captureScreenshot(gecko.chromeContext, workShotPath));
      const accentSample = sampleRegionMedianRgb(workDecoded, { x: 0, y: 200, w: 2, h: 400 });
      const accentDist = Math.round(rgbDistance(accentSample.rgb, hexToRgb('#4285f5')) * 10) / 10;
      assert.ok(accentDist <= 24, `Work accent bar should paint #4285f5, got ${JSON.stringify(accentSample.rgb)}`);
      visualAudit['phase2-work-space-dark.png'] = {
        accentStripeRgb: accentSample.rgb,
        expectedAccentHex: '#4285f5',
        accentRgbDist: accentDist,
      };

      // Phase 3 Curtain + Dusk Pixel Verification on bright #ffffff page!
      await gecko.chromeEval(`(async () => {
        const spacesMod = ChromeUtils.importESModule(${modSpec('BreezeSpaces.sys.mjs')});
        spacesMod.switchSpace(window, spacesMod.DEFAULT_SPACE_ID);
        return true;
      })()`, { awaitPromise: true });
      await gecko.navigate(gecko.contentContext, `${fixtures.primaryUrl}/bright-news`);
      await new Promise((r) => setTimeout(r, 200));

      const beforeBrightDecoded = decodePng(await gecko.captureScreenshot(gecko.chromeContext));
      const beforePageSample = sampleRegionMedianRgb(beforeBrightDecoded, { x: 520, y: 460, w: 400, h: 220 });
      assert.ok(beforePageSample.luma >= 230, `Raw bright page should have high luma >= 230 (got ${beforePageSample.luma})`);

      // Zap #cookie-banner via Curtain + enable Dusk + open Unveil card for visual verification!
      await gecko.chromeEval(`(async () => {
        const curtainMod = ChromeUtils.importESModule(${modSpec('BreezeCurtainParent.sys.mjs')});
        const duskMod = ChromeUtils.importESModule(${modSpec('BreezeDuskParent.sys.mjs')});
        curtainMod.hideSelectorOnCurrentSite(window, "#cookie-banner", "Cookie Banner");
        await duskMod.toggleDuskForTab(window);
        curtainMod.toggleUnveilPanel(window);
        await new Promise((r) => setTimeout(r, 250));
        return true;
      })()`, { awaitPromise: true });

      const duskShotPath = path.join(shotsDir, 'phase3-curtain-dusk.png');
      const duskDecoded = decodePng(await gecko.captureScreenshot(gecko.chromeContext, duskShotPath));
      const afterPageSample = sampleRegionMedianRgb(duskDecoded, { x: 520, y: 460, w: 320, h: 220 });
      assert.ok(
        afterPageSample.luma <= 65,
        `Dusk must dramatically darken white page (before=${beforePageSample.luma}, after=${afterPageSample.luma})`
      );
      visualAudit['phase3-curtain-dusk.png'] = {
        beforeLuma: beforePageSample.luma,
        afterLuma: afterPageSample.luma,
        afterPageRgb: afterPageSample.rgb,
      };

      // Clean up Unveil panel, Curtain, Dusk
      await gecko.chromeEval(`(async () => {
        const curtainMod = ChromeUtils.importESModule(${modSpec('BreezeCurtainParent.sys.mjs')});
        const duskMod = ChromeUtils.importESModule(${modSpec('BreezeDuskParent.sys.mjs')});
        curtainMod.closeUnveilPanel(window);
        curtainMod.clearCurrentSiteVeils(window);
        await duskMod.toggleDuskForTab(window);
        return true;
      })()`, { awaitPromise: true });

      // Phase 3 Native Breeze Settings screenshots (Dark + Light)
      await gecko.chromeEval(`(async () => {
        const tab = gBrowser.addTrustedTab("chrome://breeze/content/breeze-preferences.xhtml");
        gBrowser.selectedTab = tab;
        await new Promise((resolve, reject) => {
          const deadline = Date.now() + 6000;
          const check = () => {
            const doc = tab.linkedBrowser.contentDocument;
            if (doc && doc.readyState === "complete" && doc.querySelectorAll(".theme-card").length === 5) {
              resolve();
            } else if (Date.now() >= deadline) {
              reject(new Error("Timed out waiting for Settings screenshot render"));
            } else {
              setTimeout(check, 60);
            }
          };
          setTimeout(check, 60);
        });
        await new Promise((r) => setTimeout(r, 200));
        return true;
      })()`, { awaitPromise: true });

      const settingsDarkPath = path.join(shotsDir, 'phase3-settings-dark.png');
      const settingsDarkDecoded = decodePng(await gecko.captureScreenshot(gecko.chromeContext, settingsDarkPath));
      const settingsDarkCanvas = sampleRegionMedianRgb(settingsDarkDecoded, { x: 960, y: 500, w: 260, h: 240 });
      assert.ok(settingsDarkCanvas.luma <= 35, `Dark Settings canvas must stay dark (luma=${settingsDarkCanvas.luma})`);
      visualAudit['phase3-settings-dark.png'] = {
        canvasRgb: settingsDarkCanvas.rgb,
        canvasLuma: settingsDarkCanvas.luma,
      };

      // Switch to GitHub Light and verify Settings updates live in pixels!
      await applyLiveTheme(gecko, moduleBase, 'github', 'light');
      await gecko.chromeEval(`(async () => {
        Services.prefs.setStringPref("breeze.theme.look", "light");
        await new Promise((r) => setTimeout(r, 250));
        return true;
      })()`, { awaitPromise: true });
      const settingsLightPath = path.join(shotsDir, 'phase3-settings-light.png');
      const settingsLightDecoded = decodePng(await gecko.captureScreenshot(gecko.chromeContext, settingsLightPath));
      const settingsLightCanvas = sampleRegionMedianRgb(settingsLightDecoded, { x: 960, y: 500, w: 260, h: 240 });
      assert.ok(settingsLightCanvas.luma >= 230, `Light Settings canvas must switch to bright white (luma=${settingsLightCanvas.luma})`);
      visualAudit['phase3-settings-light.png'] = {
        canvasRgb: settingsLightCanvas.rgb,
        canvasLuma: settingsLightCanvas.luma,
      };

      // Restore GitHub Dark, close Settings tab, and load dark /article in active tab for Top-Strip screenshot
      await applyLiveTheme(gecko, moduleBase, 'github', 'dark');
      await gecko.chromeEval(`(async () => {
        Services.prefs.setStringPref("breeze.theme.look", "dark");
        gBrowser.removeTab(gBrowser.selectedTab);
        const browser = gBrowser.selectedBrowser;
        await new Promise((resolve, reject) => {
          let settled = false;
          const listener = {
            onStateChange(webProgress, req, flags) {
              if ((flags & Ci.nsIWebProgressListener.STATE_STOP) && webProgress.isTopLevel && !settled) {
                settled = true;
                clearTimeout(timer);
                try { browser.removeProgressListener(listener); } catch {}
                resolve();
              }
            },
            QueryInterface: ChromeUtils.generateQI(["nsIWebProgressListener", "nsISupportsWeakReference"]),
          };
          const timer = setTimeout(() => {
            if (!settled) {
              settled = true;
              try { browser.removeProgressListener(listener); } catch {}
              reject(new Error("Timed out reloading /article for Top Strip screenshot"));
            }
          }, 6000);
          browser.addProgressListener(listener);
          browser.loadURI(Services.io.newURI(${JSON.stringify(`${fixtures.primaryUrl}/article`)}), {
            triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
          });
        });
        const { toggleSidebarVsTopStrip } = ChromeUtils.importESModule(${modSpec('BreezeLayout.sys.mjs')});
        toggleSidebarVsTopStrip(window);
        await new Promise((r) => setTimeout(r, 300));
        return true;
      })()`, { awaitPromise: true });
      const topPath = path.join(shotsDir, 'phase1-top-strip-dark.png');
      const topDecoded = decodePng(await gecko.captureScreenshot(gecko.chromeContext, topPath));
      const leftStageSample = sampleRegionMedianRgb(topDecoded, { x: 10, y: 260, w: 160, h: 300 });
      const topDist = Math.round(rgbDistance(leftStageSample.rgb, hexToRgb('#0d1117')) * 10) / 10;
      assert.ok(topDist <= 18, `phase1-top-strip-dark.png: left stage RGB ${JSON.stringify(leftStageSample.rgb)} vs #0d1117 (dist=${topDist})`);
      visualAudit['phase1-top-strip-dark.png'] = { leftRegionRgb: leftStageSample.rgb, expectedPageBg: '#0d1117', rgbDist: topDist };

      // Minimalist about:newtab Dark
      await gecko.chromeEval(`(async () => {
        const { toggleSidebarVsTopStrip } = ChromeUtils.importESModule(${modSpec('BreezeLayout.sys.mjs')});
        toggleSidebarVsTopStrip(window);
        gBrowser.selectedBrowser.loadURI(Services.io.newURI("about:newtab"), {
          triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
        });
        await new Promise((r) => setTimeout(r, 400));
        return true;
      })()`, { awaitPromise: true });
      const newtabPath = path.join(shotsDir, 'phase1-newtab-dark.png');
      const newtabDecoded = decodePng(await gecko.captureScreenshot(gecko.chromeContext, newtabPath));
      const newtabCanvasSample = sampleRegionMedianRgb(newtabDecoded, { x: 400, y: 450, w: 480, h: 250 });
      assert.ok(newtabCanvasSample.luma < 45);
      visualAudit['phase1-newtab-dark.png'] = { canvasRgb: newtabCanvasSample.rgb, canvasLuma: newtabCanvasSample.luma };

      // Phase 5 Quick Command Bar (Ctrl+K) visual screenshot on GitHub Dark
      await gecko.chromeEval(`(async () => {
        const cmdMod = ChromeUtils.importESModule(${modSpec('BreezeCommandBar.sys.mjs')});
        cmdMod.openCommandBar(window);
        await new Promise((r) => setTimeout(r, 180));
        return true;
      })()`, { awaitPromise: true });
      const cmdPath = path.join(shotsDir, 'phase5-command-bar.png');
      const cmdDecoded = decodePng(await gecko.captureScreenshot(gecko.chromeContext, cmdPath));
      assert.equal(cmdDecoded.width, 1280);
      assert.equal(cmdDecoded.height, 800);
      const cmdCardSample = sampleRegionMedianRgb(cmdDecoded, { x: 460, y: 180, w: 360, h: 160 });
      visualAudit['phase5-command-bar.png'] = {
        size: `${cmdDecoded.width}x${cmdDecoded.height}`,
        cardRgb: cmdCardSample.rgb,
        cardLuma: cmdCardSample.luma,
      };
      await gecko.chromeEval(`(() => {
        const cmdMod = ChromeUtils.importESModule(${modSpec('BreezeCommandBar.sys.mjs')});
        cmdMod.closeCommandBar(window);
        return true;
      })()`);

      return visualAudit;
    });
  } finally {
    await gecko.close();
    await fixtures.close();
  }

  return {
    layer: 3,
    name: 'End-to-End Black-Box & Rendered-Pixel Visual Verification',
    ok: checks.every((c) => c.ok),
    mode: gecko.mode,
    durationMs: Math.round(performance.now() - t0),
    checks,
  };
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  const report = await runLayer3();
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.ok ? 0 : 1);
}
