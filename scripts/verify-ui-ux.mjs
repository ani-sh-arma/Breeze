#!/usr/bin/env node
/**
 * Phase 9 Task 9E — Automated UI Geometry, Interaction & Visual Screenshot Verification
 *
 * Launches the compiled Breeze Artifact Binary (falling back cleanly via launchGeckoBiDi),
 * serves a local http://127.0.0.1:0 fixture page, verifies 7 daily-driver UI/logic checks
 * with exact computed DOM geometry assertions, and captures 5 inspectable chrome PNG screenshots:
 *   1. build/verify-gecko/ui-normal-sidebar-polish.png
 *   2. build/verify-gecko/ui-compact-zen-hidden.png
 *   3. build/verify-gecko/ui-compact-zen-hover-revealed.png
 *   4. build/verify-gecko/ui-floating-urlbar-suggestions.png
 *   5. build/verify-gecko/ui-compact-zen-light.png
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

const SHOTS_DIR = path.join(PROJECT_ROOT, 'build', 'verify-gecko');
const REPORT_PATH = path.join(SHOTS_DIR, 'ui-ux-report.json');

function startFixtureServer() {
  const server = http.createServer((req, res) => {
    const urlPath = req.url || '/';
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    if (urlPath.startsWith('/article')) {
      res.end(`<!doctype html><html><head><title>Breeze — Calm Daily-Driver Browser</title></head>
        <body style="font-family:Inter,system-ui,-apple-system,sans-serif;background:#0d1117;color:#e6edf3;padding:56px 64px;max-width:740px;margin:0 auto;line-height:1.68;">
          <div style="font-size:11px;letter-spacing:0.09em;text-transform:uppercase;color:#8b949e;margin-bottom:12px;">Breeze Browser · Phase 9 · Gecko 162</div>
          <h1 style="margin:0 0 16px;font-size:30px;font-weight:650;letter-spacing:-0.02em;">Zero Bloat, Crisp Daily-Driver Geometry</h1>
          <p style="color:#c9d1d9;font-size:15.5px;margin:0 0 18px;">Single-toolbar vertical sidebar, true zero-strip Compact Zen auto-hide, edge hover reveal, centered floating URL modal with suggestions below, and live !bang resolution.</p>
          <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin-top:28px;">
            <div style="background:#161b22;border:1px solid #30363d;border-radius:10px;padding:14px 16px;">
              <div style="font-size:11px;color:#8b949e;margin-bottom:4px;">Sidebar Strip</div>
              <div style="font-size:20px;font-weight:600;color:#3fb950;">0 px</div>
            </div>
            <div style="background:#161b22;border:1px solid #30363d;border-radius:10px;padding:14px 16px;">
              <div style="font-size:11px;color:#8b949e;margin-bottom:4px;">!Bangs</div>
              <div style="font-size:20px;font-weight:600;color:#2f81f7;">50 Live</div>
            </div>
            <div style="background:#161b22;border:1px solid #30363d;border-radius:10px;padding:14px 16px;">
              <div style="font-size:11px;color:#8b949e;margin-bottom:4px;">Ghost Windows</div>
              <div style="font-size:20px;font-weight:600;color:#e6edf3;">0</div>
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

export async function runUiUxVerification() {
  const t0 = performance.now();
  const checks = [];
  const screenshots = [];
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
        return JSON.stringify({
          sidebarFound: Boolean(sidebar),
          urlBarFound: Boolean(urlBar),
          urlBarInSidebar: Boolean(sidebar && urlBar && sidebar.contains(urlBar)),
          toolboxFound: Boolean(toolbox),
          pinnedFound: Boolean(pinned),
          pinnedTabCount: pinned ? pinned.querySelectorAll("tab").length : 0,
          headerFound: Boolean(header),
          dockFound: Boolean(dock),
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
        const edge = window.document.getElementById("breeze-sidebar-hover-edge");
        const edgeRect = edge ? edge.getBoundingClientRect() : null;
        window.dispatchEvent(new window.MouseEvent("mousemove", { bubbles: true, clientX: 0, clientY: 220 }));
        await new Promise((r) => window.requestAnimationFrame(() => setTimeout(r, 180)));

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
        reveal.edgeRect.left <= 1 && reveal.edgeRect.width >= 8,
        `Expected #breeze-sidebar-hover-edge at left<=1 with width>=8, got ${JSON.stringify(roundRect(reveal.edgeRect))}`
      );
      assert.equal(
        reveal.revealedAttr,
        'true',
        `Expected breeze-sidebar-revealed="true" after clientX=0 mousemove, got ${JSON.stringify(reveal.revealedAttr)}`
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
        window.dispatchEvent(new window.MouseEvent("mousemove", { bubbles: true, clientX: 700, clientY: 220 }));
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

    // Check 4 — Sidebar URL Click -> Centered Floating URL Modal + Suggestions Below
    await runCheck('Check 4: Sidebar URL click -> centered floating URL modal + suggestions below', async () => {
      try {
        const raw = await gecko.chromeEval(`(async () => {
          window.dispatchEvent(new window.MouseEvent("mousemove", { bubbles: true, clientX: 0, clientY: 220 }));
          await new Promise((r) => window.requestAnimationFrame(() => setTimeout(r, 150)));

          const trigger = window.document.getElementById("breeze-sidebar-url-trigger");
          if (!trigger) {
            return JSON.stringify({ error: "Missing #breeze-sidebar-url-trigger" });
          }
          trigger.click();
          await new Promise((r) => window.requestAnimationFrame(() => setTimeout(r, 120)));

          const root = window.document.documentElement;
          const floatingAttr = root.getAttribute("breeze-floating-urlbar");
          const urlbar = window.document.getElementById("urlbar");
          const inputEl = window.gURLBar?.inputField || window.document.getElementById("urlbar-input") || urlbar;
          const rect = urlbar ? urlbar.getBoundingClientRect() : null;
          const inputRectBefore = inputEl ? inputEl.getBoundingClientRect() : rect;

          if (window.gURLBar) {
            window.gURLBar.value = "breeze";
            window.gURLBar.startQuery({ allowAutofill: false });
          }

          const view = urlbar?.querySelector(".urlbarView") || window.document.querySelector(".urlbarView");
          const deadline = Date.now() + 800;
          let viewRect = view ? view.getBoundingClientRect() : null;
          let rowCount = view ? view.querySelectorAll(".urlbarView-row").length : 0;
          while (Date.now() < deadline) {
            const currentView = urlbar?.querySelector(".urlbarView") || window.document.querySelector(".urlbarView");
            if (currentView) {
              viewRect = currentView.getBoundingClientRect();
              rowCount = currentView.querySelectorAll(".urlbarView-row").length;
              if (viewRect.height >= 30 && rowCount > 0) {
                break;
              }
            }
            await new Promise((r) => setTimeout(r, 40));
          }
          await new Promise((r) => window.requestAnimationFrame(() => r()));

          const finalView = urlbar?.querySelector(".urlbarView") || window.document.querySelector(".urlbarView");
          const finalViewRect = finalView ? finalView.getBoundingClientRect() : viewRect;
          const finalInputRect = (window.document.getElementById("urlbar-input-container") || inputEl || urlbar)?.getBoundingClientRect() || inputRectBefore;
          const finalRowCount = finalView ? finalView.querySelectorAll(".urlbarView-row").length : rowCount;

          const toObj = (r) => r ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height } : null;
          return JSON.stringify({
            floatingAttr,
            innerWidth: window.innerWidth,
            innerHeight: window.innerHeight,
            urlbarRect: toObj(rect),
            inputRect: toObj(finalInputRect),
            viewFound: Boolean(finalView),
            viewRect: toObj(finalViewRect),
            rowCount: finalRowCount,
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
          data.viewRect.height >= 30,
          `Expected .urlbarView height >= 30 after query, got ${data.viewRect.height} (rows=${data.rowCount})`
        );
        assert.ok(
          data.viewRect.top >= data.inputRect.bottom - 8,
          `Expected .urlbarView directly below URL bar (viewTop=${data.viewRect.top} >= inputBottom-8=${data.inputRect.bottom - 8})`
        );

        const screenshot = await saveShot(gecko, 'ui-floating-urlbar-suggestions.png');

        const closeRaw = await gecko.chromeEval(`(async () => {
          const target = window.gURLBar?.inputField || window.document.activeElement || window;
          target.dispatchEvent(new window.KeyboardEvent("keydown", {
            key: "Escape",
            code: "Escape",
            keyCode: 27,
            bubbles: true,
            cancelable: true,
          }));
          await new Promise((r) => setTimeout(r, 100));
          return JSON.stringify({
            floatingAttr: window.document.documentElement.getAttribute("breeze-floating-urlbar"),
          });
        })()`, { awaitPromise: true });
        const closed = JSON.parse(closeRaw);
        assert.notEqual(
          closed.floatingAttr,
          'true',
          `Expected breeze-floating-urlbar removed after Escape, got ${JSON.stringify(closed.floatingAttr)}`
        );

        return {
          screenshot,
          centerOffsetPx: Math.round(centerOffset * 10) / 10,
          urlbarRect: roundRect(data.urlbarRect),
          inputRect: roundRect(data.inputRect),
          viewRect: roundRect(data.viewRect),
          rowCount: data.rowCount,
          afterEscapeAttr: closed.floatingAttr,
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
          const siteCardMod = ChromeUtils.importESModule(${modSpec('BreezeSiteCard.sys.mjs')});
          window.dispatchEvent(new window.MouseEvent("mousemove", { bubbles: true, clientX: 0, clientY: 220 }));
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
          Services.prefs.setStringPref("breeze.theme.look", "light");
          await new Promise((r) => window.requestAnimationFrame(() => setTimeout(r, 180)));
          window.dispatchEvent(new window.MouseEvent("mousemove", { bubbles: true, clientX: 0, clientY: 220 }));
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

    // Check 7 — Zero Ghost Windows Gate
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
  } finally {
    await gecko.close();
    await fixture.close();
  }

  const report = {
    ok: checks.every((c) => c.ok),
    durationMs: Math.round(performance.now() - t0),
    mode: gecko.mode,
    screenshots,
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
