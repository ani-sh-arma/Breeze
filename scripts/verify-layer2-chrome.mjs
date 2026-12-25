#!/usr/bin/env node
/**
 * Layer 2 — Privileged Chrome UI, Theme, Layout Geometry, Phase 2 Spaces & Tab Sleep,
 * and Phase 3 Shield, Curtain/Dusk JSWindowActors & Native Settings Verification
 *
 * Loads Breeze's REAL production `.sys.mjs` overlay modules via `resource://breeze-overlay/`
 * and `chrome://breeze/content/` inside live Gecko chrome context (moz:scope="chrome"):
 *  1. Runtime Services.prefs satisfy all Anti-Zen invariants.
 *  2. Native Gecko primitives: Vertical Tabs, Split View, Containers, Tab Discard.
 *  3. Phase 1 Theme Engine: all 5 themes × light/dark (10 variants) paint exact computed RGBs.
 *  4. Phase 1 Layout Geometry Audit: non-overlapping rects across Vertical Left, Right & Top Strip.
 *  5. Phase 2 Live Spaces Engine (BreezeSpaces.sys.mjs): Zen Space Dock + Containers + hideTab/showTab.
 *  6. Phase 2 Live Tab Sleep Engine (BreezeTabSleep.sys.mjs): discards idle tabs, dims UI, honors keepAwakeHosts.
 *  7. Phase 3 Live BreezeShield (BreezeShield.sys.mjs): #breeze-shield-indicator + ContentBlockingAllowList toggle.
 *  8. Phase 3 Live BreezeCurtain JSWindowActor: hides #cookie-banner in real content tab, survives reload,
 *     rejects malicious CSS/XSS selector, opens & renders #breeze-unveil-panel, and restores cleanly.
 *  9. Phase 3 Live BreezeDusk JSWindowActor: darkens light page and SKIPS natively dark page.
 * 10. Phase 3 Native Breeze Settings (chrome://breeze/content/breeze-preferences.xhtml): strict CSP, 0 inline scripts,
 *     renders all 5 palettes, switches theme pref live, navigates all 6 categories.
 * 11. Live Anti-Zen DOM Audit across ALL chrome nodes: 0 backdrop-filter, 0 infinite animations, 0 viewport clip-masks.
 * 12. Leak Stress Gate: 20 Space switches + 5 window open/close cycles with all Phase 1–3 controllers === 0 ghost windows.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROJECT_ROOT, ANTI_ZEN_PREF_POLICY } from './lib/breeze-prefs-parser.mjs';
import { launchGeckoBiDi } from './lib/gecko-bidi.mjs';
import {
  BREEZE_THEME_IDS,
  resolveThemeTokens,
} from '../overlay/browser/components/breeze/BreezeThemes.sys.mjs';

function hexToRgbTuple(hex) {
  const clean = hex.replace('#', '');
  const n = Number.parseInt(clean, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function parseComputedRgb(cssColor) {
  const m = String(cssColor || '').match(/rgba?\(\s*([\d.]+),\s*([\d.]+),\s*([\d.]+)/);
  if (m) return [Math.round(Number(m[1])), Math.round(Number(m[2])), Math.round(Number(m[3]))];
  const srgb = String(cssColor || '').match(/color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/);
  if (srgb) return [Math.round(Number(srgb[1]) * 255), Math.round(Number(srgb[2]) * 255), Math.round(Number(srgb[3]) * 255)];
  return null;
}

function startLocalTabServer() {
  const server = http.createServer((req, res) => {
    const u = req.url || '/';
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    if (u === '/light-page') {
      res.end(`<!doctype html><html><head><title>Light Page</title></head>
        <body style="margin:0;background:#ffffff;color:#111111;font-family:sans-serif;">
          <div id="cookie-banner" style="height:80px;background:#ffcc00;">COOKIE BANNER</div>
          <main style="padding:32px;"><h1>Bright Page</h1><p>Content</p></main>
        </body></html>`);
      return;
    }
    if (u === '/dark-page') {
      res.end(`<!doctype html><html><head><title>Dark Page</title></head>
        <body style="margin:0;background:#0d1117;color:#e6edf3;font-family:sans-serif;">
          <main style="padding:32px;"><h1>Already Dark Page</h1><p>Native dark</p></main>
        </body></html>`);
      return;
    }
    res.end(`<!doctype html><html><head><title>Tab ${u}</title></head><body>OK ${u}</body></html>`);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({
        idleUrl: `http://127.0.0.1:${port}/sleep-me`,
        awakeUrl: `http://localhost:${port}/stay-awake`,
        lightUrl: `http://127.0.0.1:${port}/light-page`,
        darkUrl: `http://localhost:${port}/dark-page`,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

export async function runLayer2({ strict = process.argv.includes('--strict') } = {}) {
  const t0 = performance.now();
  const checks = [];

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

  const localSrv = await startLocalTabServer();
  const gecko = await launchGeckoBiDi({ name: 'layer2-chrome', applyBreezePrefs: true, loadBreezeOverlayCss: true });
  try {
    const moduleBase = await gecko.registerBreezeModules();
    const modSpec = (name) => JSON.stringify(`${moduleBase}${name}`);

    await runCheck('Runtime Services.prefs match all Anti-Zen exact & numeric ceiling invariants', async () => {
      const policyJson = JSON.stringify(ANTI_ZEN_PREF_POLICY);
      const raw = await gecko.chromeEval(`(() => {
        const policy = ${policyJson};
        const violations = [];
        for (const [k, exp] of Object.entries(policy.exact)) {
          const act = typeof exp === "boolean"
            ? Services.prefs.getBoolPref(k, !exp)
            : typeof exp === "number"
              ? Services.prefs.getIntPref(k, -999999)
              : Services.prefs.getStringPref(k, "");
          if (act !== exp) violations.push({ key: k, expected: exp, actual: act });
        }
        for (const [k, max] of Object.entries(policy.maxInt)) {
          const act = Services.prefs.getIntPref(k, max + 1);
          if (act > max) violations.push({ key: k, expected: "<= " + max, actual: act });
        }
        for (const [k, min] of Object.entries(policy.minInt)) {
          const act = Services.prefs.getIntPref(k, min - 1);
          if (act < min) violations.push({ key: k, expected: ">= " + min, actual: act });
        }
        return JSON.stringify({ violations, checked: Object.keys(policy.exact).length + Object.keys(policy.maxInt).length + Object.keys(policy.minInt).length });
      })()`);
      const res = JSON.parse(raw);
      assert.deepEqual(res.violations, [], `Runtime pref violations: ${JSON.stringify(res.violations)}`);
      return { checked: res.checked, app: gecko.appInfo };
    });

    await runCheck('Native Gecko primitives ready: Vertical Tabs, Split View, Containers, Tab Discard', async () => {
      const raw = await gecko.chromeEval(`(async () => {
        const cis = globalThis.ContextualIdentityService
          || ChromeUtils.importESModule("moz-src:///toolkit/components/contextualidentity/ContextualIdentityService.sys.mjs").ContextualIdentityService;
        const identities = cis.getPublicIdentities();
        const verticalTabsEl = document.getElementById("vertical-tabs") || document.querySelector("sidebar-main");
        const tab = gBrowser.addTrustedTab(${JSON.stringify(localSrv.idleUrl)}, { inBackground: true });
        await new Promise((r) => setTimeout(r, 300));
        const beforeDiscard = Boolean(tab.linkedPanel);
        gBrowser.discardBrowser(tab, true);
        const afterDiscard = tab.linkedPanel === null && tab.hasAttribute("pending");
        gBrowser.removeTab(tab);
        return JSON.stringify({
          verticalTabsPref: Services.prefs.getBoolPref("sidebar.verticalTabs"),
          splitViewPref: Services.prefs.getBoolPref("browser.tabs.splitView.enabled"),
          tabGroupsPref: Services.prefs.getBoolPref("browser.tabs.groups.enabled"),
          verticalTabsElPresent: Boolean(verticalTabsEl),
          containersCount: identities.length,
          beforeDiscard,
          afterDiscard,
        });
      })()`, { awaitPromise: true });
      const res = JSON.parse(raw);
      assert.equal(res.verticalTabsPref, true);
      assert.equal(res.splitViewPref, true);
      assert.equal(res.tabGroupsPref, true);
      assert.equal(res.verticalTabsElPresent, true);
      assert.ok(res.containersCount >= 1);
      assert.equal(res.beforeDiscard, true);
      assert.equal(res.afterDiscard, true);
      return res;
    });

    await runCheck('Phase 1 Theme Engine (live BreezeThemes.sys.mjs): all 10 variants paint exact computed RGBs', async () => {
      const verified = [];
      for (const id of BREEZE_THEME_IDS) {
        for (const look of ['dark', 'light']) {
          const resolved = resolveThemeTokens(id, look);
          const raw = await gecko.chromeEval(`(() => {
            const { applyThemeToWindow } = ChromeUtils.importESModule(${modSpec('BreezeThemes.sys.mjs')});
            applyThemeToWindow(window, { themeId: ${JSON.stringify(id)}, look: ${JSON.stringify(look)} });
            const navBg = getComputedStyle(document.getElementById("nav-bar")).backgroundColor;
            const sidebarEl = document.querySelector("sidebar-main") || document.getElementById("vertical-tabs");
            const sidebarBg = getComputedStyle(sidebarEl).backgroundColor;
            const urlEl = document.querySelector("#urlbar .urlbar-background");
            const urlBg = urlEl ? getComputedStyle(urlEl).backgroundColor : "";
            return JSON.stringify({ navBg, sidebarBg, urlBg });
          })()`);
          const res = JSON.parse(raw);
          assert.deepEqual(parseComputedRgb(res.navBg), hexToRgbTuple(resolved.tokens.frame), `${id}/${look} #nav-bar bg mismatch: ${res.navBg}`);
          assert.deepEqual(parseComputedRgb(res.sidebarBg), hexToRgbTuple(resolved.tokens.sidebarBg), `${id}/${look} sidebar bg mismatch: ${res.sidebarBg}`);
          assert.deepEqual(parseComputedRgb(res.urlBg), hexToRgbTuple(resolved.tokens.urlBg), `${id}/${look} urlbar bg mismatch: ${res.urlBg}`);
          verified.push(`${id}:${look}`);
        }
      }
      await gecko.chromeEval(`(() => {
        const { applyThemeToWindow } = ChromeUtils.importESModule(${modSpec('BreezeThemes.sys.mjs')});
        applyThemeToWindow(window, { themeId: "github", look: "dark" });
        return true;
      })()`);
      return { variantsVerified: verified.length, variants: verified };
    });

    await runCheck('Phase 1 BreezeInit.initBreezeWindow & live keydown shortcut dispatch (idempotent, zero duplicates)', async () => {
      const raw = await gecko.chromeEval(`(async () => {
        const { initBreezeWindow } = ChromeUtils.importESModule(${modSpec('BreezeInit.sys.mjs')});
        const win2 = OpenBrowserWindow();
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("Timed out waiting for second window load")), 8000);
          const done = () => {
            clearTimeout(timer);
            setTimeout(resolve, 120);
          };
          if (win2.document.readyState === "complete") done();
          else win2.addEventListener("load", done, { once: true });
        });

        initBreezeWindow(win2);
        await new Promise((r) => ChromeUtils.idleDispatch(() => setTimeout(r, 80)));
        initBreezeWindow(win2);
        await new Promise((r) => setTimeout(r, 50));

        const tablists = win2.document.querySelectorAll('#breeze-space-dock [role="tablist"]').length;
        const shieldButtons = win2.document.querySelectorAll("#breeze-shield-indicator").length;
        const hasKeyset = Boolean(win2.document.getElementById("breeze-keyset"));
        const themeAttr = win2.document.documentElement.getAttribute("breeze-theme");

        const beforeVertical = Services.prefs.getBoolPref("sidebar.verticalTabs", true);
        const evToggle = new win2.KeyboardEvent("keydown", {
          key: "s",
          code: "KeyS",
          ctrlKey: true,
          altKey: true,
          bubbles: true,
          cancelable: true,
        });
        win2.dispatchEvent(evToggle);
        const afterFirstDispatch = Services.prefs.getBoolPref("sidebar.verticalTabs", true);

        const evRestore = new win2.KeyboardEvent("keydown", {
          key: "s",
          code: "KeyS",
          ctrlKey: true,
          altKey: true,
          bubbles: true,
          cancelable: true,
        });
        win2.dispatchEvent(evRestore);
        const afterRestoreDispatch = Services.prefs.getBoolPref("sidebar.verticalTabs", true);

        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("Timed out closing second window")), 6000);
          win2.addEventListener("unload", () => { clearTimeout(timer); setTimeout(resolve, 80); }, { once: true });
          win2.close();
        });

        return JSON.stringify({
          tablists,
          shieldButtons,
          hasKeyset,
          themeAttr,
          beforeVertical,
          afterFirstDispatch,
          afterRestoreDispatch,
        });
      })()`, { awaitPromise: true });

      const res = JSON.parse(raw);
      assert.equal(res.tablists, 1);
      assert.equal(res.shieldButtons, 1);
      assert.equal(res.hasKeyset, true);
      assert.ok(Boolean(res.themeAttr));
      assert.equal(res.afterFirstDispatch, !res.beforeVertical);
      assert.equal(res.afterRestoreDispatch, res.beforeVertical);
      return res;
    });

    await runCheck('Phase 2 Live Spaces Engine (BreezeSpaces.sys.mjs): Dock geometry, Containers, gBrowser.addTab inheritance, deleteSpace & disable toggle', async () => {
      const raw = await gecko.chromeEval(`(async () => {
        const spacesMod = ChromeUtils.importESModule(${modSpec('BreezeSpaces.sys.mjs')});
        spacesMod.attachSpacesController(window);
        await new Promise((r) => setTimeout(r, 120));

        const personalId = spacesMod.DEFAULT_SPACE_ID;
        const work = spacesMod.createAndSwitchSpace(window, { name: "Work", colour: 1, icon: "briefcase" });
        const dev = spacesMod.createAndSwitchSpace(window, { name: "Dev", colour: 2, icon: "terminal" });
        const shared = spacesMod.createAndSwitchSpace(window, { name: "Reading", colour: 3, icon: "book", sharesSignIns: true });

        spacesMod.switchSpace(window, work.id);
        await new Promise((r) => setTimeout(r, 150));

        // Verify native gBrowser.addTab without explicit userContextId inherits active Space container!
        const inheritedTab = gBrowser.addTab(${JSON.stringify(localSrv.idleUrl)}, {
          triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
          inBackground: true,
        });
        const inheritedCid = Number(inheritedTab.getAttribute("usercontextid") || "0");
        const inheritedSpaceId = spacesMod.getTabSpaceId(window, inheritedTab);
        gBrowser.removeTab(inheritedTab);

        const scRect = document.getElementById("sidebar-container").getBoundingClientRect();
        const headerRect = document.getElementById("breeze-space-header").getBoundingClientRect();
        const sbRect = document.querySelector("sidebar-main").getBoundingClientRect();
        const dockRect = document.getElementById("breeze-space-dock").getBoundingClientRect();
        const stageRect = document.getElementById("tabbrowser-tabpanels").getBoundingClientRect();

        const visibleTabsInWork = Array.from(gBrowser.tabs).filter((t) => !t.hidden);
        const hiddenTabsInWork = Array.from(gBrowser.tabs).filter((t) => t.hidden);
        const allVisibleBelongToWork = visibleTabsInWork.every(
          (t) => t.pinned || spacesMod.getTabSpaceId(window, t) === work.id
        );
        const dockButtons = document.querySelectorAll("#breeze-space-dock .breeze-space-dot").length;
        const activeTitle = document.querySelector("#breeze-space-header .breeze-space-header-title")?.textContent;
        const spaceAccent = getComputedStyle(document.documentElement).getPropertyValue("--breeze-space-accent").trim();

        const cycledNext = spacesMod.cycleSpace(window, 1);
        const cycledPrev = spacesMod.cycleSpace(window, -1);

        // Disable Spaces live and confirm Dock removes & all tabs become visible, then re-enable
        Services.prefs.setBoolPref("breeze.spaces.enabled", false);
        await new Promise((r) => setTimeout(r, 80));
        const dockRemovedWhenDisabled = document.getElementById("breeze-space-dock") === null;
        const hiddenTabsWhenDisabled = Array.from(gBrowser.tabs).filter((t) => t.hidden).length;
        Services.prefs.setBoolPref("breeze.spaces.enabled", true);
        await new Promise((r) => setTimeout(r, 80));
        const dockRestoredWhenEnabled = document.getElementById("breeze-space-dock") !== null;

        // Delete Dev space and verify cleanup (deleteSpace takes spaceId first, win second)
        const delRes = spacesMod.deleteSpace(dev.id, window);
        const remainingIds = spacesMod.loadSpaces().map((s) => s.id);

        // Switch back to Personal Space so gecko.contentContext is the active selected tab
        spacesMod.switchSpace(window, personalId);

        return JSON.stringify({
          personalId,
          workCid: work.userContextId,
          devCid: dev.userContextId,
          sharedCid: shared.userContextId,
          inheritedCid,
          inheritedSpaceId,
          visibleCount: visibleTabsInWork.length,
          hiddenCount: hiddenTabsInWork.length,
          allVisibleBelongToWork,
          dockButtons,
          activeTitle,
          spaceAccent,
          cycledNextId: cycledNext?.id,
          cycledPrevId: cycledPrev?.id,
          dockRemovedWhenDisabled,
          dockRestoredWhenEnabled,
          hiddenTabsWhenDisabled,
          deletedDev: delRes === true && !remainingIds.includes(dev.id),
          workId: work.id,
          devId: dev.id,
          rects: {
            sc: { top: Math.round(scRect.top), bottom: Math.round(scRect.bottom), right: Math.round(scRect.right) },
            header: { top: Math.round(headerRect.top), bottom: Math.round(headerRect.bottom), h: Math.round(headerRect.height) },
            sb: { top: Math.round(sbRect.top), bottom: Math.round(sbRect.bottom), h: Math.round(sbRect.height) },
            dock: { top: Math.round(dockRect.top), bottom: Math.round(dockRect.bottom), h: Math.round(dockRect.height) },
            stage: { left: Math.round(stageRect.left), w: Math.round(stageRect.width) },
          },
          ih: window.innerHeight,
        });
      })()`, { awaitPromise: true });

      const res = JSON.parse(raw);
      assert.ok(res.workCid > 0);
      assert.ok(res.devCid > 0 && res.devCid !== res.workCid);
      assert.equal(res.sharedCid, 0);
      assert.equal(res.inheritedCid, res.workCid);
      assert.equal(res.inheritedSpaceId, res.workId);
      assert.ok(res.visibleCount >= 1 && res.hiddenCount >= 2);
      assert.equal(res.allVisibleBelongToWork, true);
      assert.equal(res.dockButtons, 5);
      assert.equal(res.activeTitle, 'Work');
      assert.equal(res.spaceAccent, '#4285f5');
      assert.equal(res.cycledNextId, res.devId);
      assert.equal(res.cycledPrevId, res.workId);
      assert.equal(res.dockRemovedWhenDisabled, true);
      assert.equal(res.dockRestoredWhenEnabled, true);
      assert.equal(res.hiddenTabsWhenDisabled, 0);
      assert.equal(res.deletedDev, true);
      assert.ok(res.rects.sb.top >= res.rects.header.bottom - 1);
      assert.ok(res.rects.dock.top >= res.rects.sb.bottom - 1);
      assert.ok(res.rects.dock.bottom <= res.ih + 1);
      assert.ok(res.rects.stage.left >= res.rects.sc.right - 1);
      return res;
    });

    await runCheck('Phase 2 Live Tab Sleep Engine (BreezeTabSleep.sys.mjs): discards idle tabs, dims UI, honors keepAwakeHosts & wakes on TabSelect', async () => {
      const raw = await gecko.chromeEval(`(async () => {
        const sleepMod = ChromeUtils.importESModule(${modSpec('BreezeTabSleep.sys.mjs')});
        sleepMod.attachTabSleepController(window);

        async function openLoadedBgTab(url) {
          const tab = gBrowser.addTrustedTab(url, { inBackground: true });
          await new Promise((resolve, reject) => {
            let done = false;
            const listener = {
              onStateChange(webProgress, req, flags) {
                if ((flags & Ci.nsIWebProgressListener.STATE_STOP) && webProgress.isTopLevel) {
                  finish();
                }
              },
              QueryInterface: ChromeUtils.generateQI(["nsIWebProgressListener", "nsISupportsWeakReference"]),
            };
            const timer = setTimeout(() => {
              if (!done) {
                done = true;
                try { tab.linkedBrowser.removeProgressListener(listener); } catch {}
                reject(new Error("Timed out loading background tab: " + url));
              }
            }, 6000);
            function finish() {
              if (done) return;
              done = true;
              clearTimeout(timer);
              try { tab.linkedBrowser.removeProgressListener(listener); } catch {}
              resolve();
            }
            tab.linkedBrowser.addProgressListener(listener);
            if (!tab.hasAttribute("busy") && tab.linkedBrowser?.currentURI?.spec === url) {
              setTimeout(finish, 80);
            }
          });
          // Wait until busy attribute clears completely before sweeping
          const busyDeadline = Date.now() + 2500;
          while (tab.hasAttribute("busy") && Date.now() < busyDeadline) {
            await new Promise((r) => setTimeout(r, 25));
          }
          return tab;
        }

        const prevSelected = gBrowser.selectedTab;
        const idleTab = await openLoadedBgTab(${JSON.stringify(localSrv.idleUrl)});
        const awakeTab = await openLoadedBgTab(${JSON.stringify(localSrv.awakeUrl)});

        const past = Date.now() - 45 * 60_000;
        sleepMod.markTabActive(idleTab, past);
        sleepMod.markTabActive(awakeTab, past);

        const sweep = sleepMod.sweepWindowTabs(window, {
          nowMs: Date.now(),
          policy: {
            pace: "normal",
            dimSleepingTabs: true,
            lazyBackgroundTabs: true,
            tabLifeHours: 0,
            keepAwakeHosts: ["localhost"],
            protectPinned: true,
          },
        });

        const idleDiscarded = idleTab.linkedPanel === null && idleTab.hasAttribute("pending") && idleTab.getAttribute("breeze-sleeping") === "true";
        const idleLabel = idleTab.querySelector(".tab-label-container") || idleTab;
        const idleOpacity = Number.parseFloat(getComputedStyle(idleLabel).opacity);
        const awakeStillLoaded = Boolean(awakeTab.linkedPanel) && !awakeTab.hasAttribute("pending");

        // Selecting discarded tab wakes it and clears breeze-sleeping attribute via TabSelect listener
        gBrowser.selectedTab = idleTab;
        await new Promise((r) => setTimeout(r, 200));
        const wokeOnSelect = Boolean(idleTab.linkedPanel) && !idleTab.hasAttribute("breeze-sleeping");
        gBrowser.selectedTab = prevSelected;

        const t1 = sleepMod.toggleKeepAwakeForTab(window, awakeTab);
        const t2 = sleepMod.toggleKeepAwakeForTab(window, awakeTab);

        gBrowser.removeTab(idleTab);
        gBrowser.removeTab(awakeTab);
        return JSON.stringify({ sweep, idleDiscarded, idleOpacity, awakeStillLoaded, wokeOnSelect, toggleOn: t1, toggleOff: t2 });
      })()`, { awaitPromise: true });

      const res = JSON.parse(raw);
      assert.ok(res.sweep.discarded >= 1);
      assert.ok((res.sweep.skipped['keep-awake-host'] || 0) >= 1, `Expected keep-awake-host skip, got ${JSON.stringify(res.sweep.skipped)}`);
      assert.equal(res.idleDiscarded, true);
      assert.ok(res.idleOpacity <= 0.52);
      assert.equal(res.awakeStillLoaded, true);
      assert.equal(res.wokeOnSelect, true);
      assert.equal(res.toggleOn.keptAwake, true);
      assert.equal(res.toggleOff.keptAwake, false);
      return res;
    });

    await runCheck('Phase 3 Live BreezeShield: #breeze-shield-indicator & ContentBlockingAllowList per-site pause/resume', async () => {
      await gecko.navigate(gecko.contentContext, localSrv.lightUrl);
      const raw = await gecko.chromeEval(`(async () => {
        const shieldMod = ChromeUtils.importESModule(${modSpec('BreezeShield.sys.mjs')});
        shieldMod.attachShieldController(window);
        shieldMod.updateShieldIndicator(window);
        const btn = document.getElementById("breeze-shield-indicator");
        const initialState = btn?.getAttribute("data-shield-state");

        const pauseRes = shieldMod.toggleShieldForTab(window);
        const pausedState = btn?.getAttribute("data-shield-state");
        const cbalAfterPause = globalThis.ContentBlockingAllowList?.includes?.(gBrowser.selectedBrowser) ?? null;

        const resumeRes = shieldMod.toggleShieldForTab(window);
        const resumedState = btn?.getAttribute("data-shield-state");
        const cbalAfterResume = globalThis.ContentBlockingAllowList?.includes?.(gBrowser.selectedBrowser) ?? null;

        return JSON.stringify({
          mounted: Boolean(btn),
          initialState,
          pauseRes,
          pausedState,
          cbalAfterPause,
          resumeRes,
          resumedState,
          cbalAfterResume,
        });
      })()`, { awaitPromise: true });

      const res = JSON.parse(raw);
      assert.equal(res.mounted, true);
      assert.equal(res.initialState, 'active');
      assert.equal(res.pauseRes.paused, true);
      assert.equal(res.pausedState, 'paused');
      assert.equal(res.cbalAfterPause, true, 'Native ContentBlockingAllowList must include paused tab');
      assert.equal(res.resumeRes.paused, false);
      assert.equal(res.resumedState, 'active');
      assert.equal(res.cbalAfterResume, false, 'Native ContentBlockingAllowList must remove resumed tab');
      return res;
    });

    await runCheck('Phase 3 Live BreezeCurtain JSWindowActor: hides #cookie-banner, blocks unsolicited & CSS injection IPC & Unveil panel restores', async () => {
      await gecko.navigate(gecko.contentContext, localSrv.lightUrl);
      const beforeDisplay = await gecko.contentEval(
        gecko.contentContext,
        'getComputedStyle(document.getElementById("cookie-banner")).display'
      );
      assert.equal(beforeDisplay, 'block');

      const hideMeta = JSON.parse(await gecko.chromeEval(`(async () => {
        const curtainMod = ChromeUtils.importESModule(${modSpec('BreezeCurtainParent.sys.mjs')});
        curtainMod.registerCurtainActor(${JSON.stringify(moduleBase)});
        const actor = gBrowser.selectedBrowser.browsingContext.currentWindowGlobal.getActor("BreezeCurtain");
        const unsolicited = actor.receiveMessage({
          name: "BreezeCurtain:Picked",
          data: { selector: "#cookie-banner", label: "Unsolicited" },
        });
        curtainMod.authorizePickerForWindow(window);
        const authorizedPick = actor.receiveMessage({
          name: "BreezeCurtain:Picked",
          data: { selector: "#cookie-banner", label: "Cookie Banner" },
        });

        const bad = curtainMod.hideSelectorOnCurrentSite(window, "#x { background: url(https://evil.test) }");
        const panelOpened = curtainMod.toggleUnveilPanel(window);
        const panelEl = document.getElementById("breeze-unveil-panel");
        const panelRows = panelEl ? panelEl.querySelectorAll(".breeze-card-row").length : 0;
        const panelBackdrop = panelEl ? getComputedStyle(panelEl).backdropFilter : "";
        curtainMod.closeUnveilPanel(window);
        await new Promise((r) => setTimeout(r, 150));
        return JSON.stringify({ unsolicited, authorizedPick, bad, panelOpened, panelRows, panelBackdrop });
      })()`, { awaitPromise: true }));

      assert.equal(hideMeta.unsolicited.ok, false);
      assert.equal(hideMeta.unsolicited.reason, 'picker-not-active');
      assert.equal(hideMeta.authorizedPick.ok, true);
      assert.equal(hideMeta.bad.ok, false);
      assert.equal(hideMeta.bad.reason, 'unsafe-selector');
      assert.equal(hideMeta.panelOpened, true);
      assert.equal(hideMeta.panelRows, 1);
      assert.equal(hideMeta.panelBackdrop, 'none');

      const hiddenDisplay = await gecko.contentEval(
        gecko.contentContext,
        'getComputedStyle(document.getElementById("cookie-banner")).display'
      );
      assert.equal(hiddenDisplay, 'none', 'Curtain must hide #cookie-banner immediately');

      // Reload the page and prove DOMContentLoaded JSWindowActor re-applies persisted rule!
      await gecko.navigate(gecko.contentContext, localSrv.lightUrl);
      await new Promise((r) => setTimeout(r, 200));
      const afterReloadDisplay = await gecko.contentEval(
        gecko.contentContext,
        'getComputedStyle(document.getElementById("cookie-banner")).display'
      );
      assert.equal(afterReloadDisplay, 'none', 'Curtain veil must persist automatically across reload');

      // Unveil & confirm restored
      await gecko.chromeEval(`(async () => {
        const curtainMod = ChromeUtils.importESModule(${modSpec('BreezeCurtainParent.sys.mjs')});
        curtainMod.clearCurrentSiteVeils(window);
        await new Promise((r) => setTimeout(r, 150));
        return true;
      })()`, { awaitPromise: true });
      const restoredDisplay = await gecko.contentEval(
        gecko.contentContext,
        'getComputedStyle(document.getElementById("cookie-banner")).display'
      );
      assert.equal(restoredDisplay, 'block', 'Restored element must become visible again');

      return { beforeDisplay, hiddenDisplay, afterReloadDisplay, restoredDisplay, maliciousBlocked: true, unsolicitedIpcRejected: true };
    });

    await runCheck('Phase 3 Live BreezeDusk JSWindowActor: darkens light page & skips natively dark page', async () => {
      await gecko.chromeEval(`(() => {
        const duskMod = ChromeUtils.importESModule(${modSpec('BreezeDuskParent.sys.mjs')});
        duskMod.registerDuskActor(${JSON.stringify(moduleBase)});
        return true;
      })()`);

      // 1. Light page should be darkened
      await gecko.navigate(gecko.contentContext, localSrv.lightUrl);
      const lightToggle = JSON.parse(await gecko.chromeEval(`(async () => {
        const duskMod = ChromeUtils.importESModule(${modSpec('BreezeDuskParent.sys.mjs')});
        const res = await duskMod.toggleDuskForTab(window);
        return JSON.stringify(res);
      })()`, { awaitPromise: true }));
      assert.equal(lightToggle.enabled, true);
      assert.equal(lightToggle.applied, true, 'Dusk must apply to bright white page');

      const lightHasStyle = await gecko.contentEval(
        gecko.contentContext,
        'getComputedStyle(document.documentElement).filter.includes("invert(")'
      );
      assert.equal(lightHasStyle, true);

      // Clean up light override
      await gecko.chromeEval(`(async () => {
        const duskMod = ChromeUtils.importESModule(${modSpec('BreezeDuskParent.sys.mjs')});
        await duskMod.toggleDuskForTab(window);
        return true;
      })()`, { awaitPromise: true });

      // 2. Natively dark page MUST be skipped by Dusk!
      await gecko.navigate(gecko.contentContext, localSrv.darkUrl);
      const darkToggle = JSON.parse(await gecko.chromeEval(`(async () => {
        const duskMod = ChromeUtils.importESModule(${modSpec('BreezeDuskParent.sys.mjs')});
        const res = await duskMod.toggleDuskForTab(window);
        return JSON.stringify(res);
      })()`, { awaitPromise: true }));
      assert.equal(darkToggle.enabled, true);
      assert.equal(darkToggle.applied, false, 'Dusk MUST skip natively dark page to avoid double-inversion');

      const darkHasStyle = await gecko.contentEval(
        gecko.contentContext,
        'getComputedStyle(document.documentElement).filter.includes("invert(")'
      );
      assert.equal(darkHasStyle, false);

      // Clean up dark override
      await gecko.chromeEval(`(async () => {
        const duskMod = ChromeUtils.importESModule(${modSpec('BreezeDuskParent.sys.mjs')});
        await duskMod.toggleDuskForTab(window);
        return true;
      })()`, { awaitPromise: true });

      return { lightApplied: lightToggle.applied, nativeDarkSkipped: !darkToggle.applied };
    });

    await runCheck('Phase 3 Native Breeze Settings (chrome://breeze/content/breeze-preferences.xhtml): strict CSP, Slate 0 Space & interactive Shortcut Rebinding', async () => {
      const raw = await gecko.chromeEval(`(async () => {
        const spacesMod = ChromeUtils.importESModule(${modSpec('BreezeSpaces.sys.mjs')});
        const tab = gBrowser.addTrustedTab("chrome://breeze/content/breeze-preferences.xhtml");
        gBrowser.selectedTab = tab;
        await new Promise((resolve, reject) => {
          const deadline = Date.now() + 6000;
          const check = () => {
            const doc = tab.linkedBrowser.contentDocument;
            if (doc && doc.readyState === "complete" && doc.querySelectorAll(".theme-card").length === 5) {
              resolve();
            } else if (Date.now() >= deadline) {
              reject(new Error("Timed out waiting for Breeze Settings document"));
            } else {
              setTimeout(check, 60);
            }
          };
          setTimeout(check, 60);
        });

        const doc = tab.linkedBrowser.contentDocument;
        const win = doc.defaultView;
        const metaCsp = doc.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute("content") || "";
        const themeCards = doc.querySelectorAll(".theme-card").length;
        const navItems = Array.from(doc.querySelectorAll(".rail-item")).map((b) => b.getAttribute("data-category"));
        const inlineScripts = Array.from(doc.querySelectorAll("script")).filter((s) => !s.src && s.textContent.trim()).length;

        doc.querySelector('.theme-card[data-theme-id="tokyo-night"]')?.click();
        const themeAfterClick = Services.prefs.getStringPref("breeze.theme.id", "");

        // Test creating a Space with Slate (0) colour + Space Reordering via Settings UI
        doc.querySelector('.rail-item[data-category="spaces"]')?.click();
        await new Promise((r) => setTimeout(r, 60));
        const spaceInput = doc.getElementById("space-name-input");
        const spaceColour = doc.getElementById("space-colour-select");
        spaceInput.value = "Slate Test";
        spaceColour.value = "0";
        doc.querySelector('#breeze-add-space-form button[type="submit"]').click();
        await new Promise((r) => setTimeout(r, 60));
        const slateSpace = spacesMod.loadSpaces().find((s) => s.name === "Slate Test");
        const beforeOrder = spacesMod.loadSpaces().map((s) => s.id);
        let movedUpId = null;
        if (slateSpace) {
          doc.querySelector('#breeze-spaces-list .list-row[data-space-id="' + slateSpace.id + '"] button[data-action="move-space-up"]')?.click();
          await new Promise((r) => setTimeout(r, 60));
          const afterOrder = spacesMod.loadSpaces().map((s) => s.id);
          movedUpId = afterOrder[beforeOrder.length - 2];
          spacesMod.deleteSpace(slateSpace.id, window);
        }

        // Test Dusk & Curtain rule management in Tools section (add, toggle, unsafe rejection, individual remove)
        doc.querySelector('.rail-item[data-category="tools"]')?.click();
        await new Promise((r) => setTimeout(r, 60));
        doc.getElementById("dusk-host-input").value = "https://www.example.org/docs";
        doc.getElementById("dusk-state-select").value = "true";
        doc.querySelector('#breeze-add-dusk-site-form button[type="submit"]').click();
        await new Promise((r) => setTimeout(r, 60));
        const duskRowAdded = Boolean(doc.querySelector('#breeze-dusk-sites-list .list-row[data-dusk-host="example.org"]'));
        doc.querySelector('#breeze-dusk-sites-list .list-row[data-dusk-host="example.org"] button[data-action="toggle-dusk-site"]')?.click();
        await new Promise((r) => setTimeout(r, 60));
        const duskToggledOff = JSON.parse(Services.prefs.getStringPref("breeze.dusk.sites", "{}"))["example.org"] === false;
        doc.querySelector('#breeze-dusk-sites-list .list-row[data-dusk-host="example.org"] button[data-action="remove-dusk-site"]')?.click();
        await new Promise((r) => setTimeout(r, 60));
        const duskRemoved = doc.querySelector('#breeze-dusk-sites-list .list-row[data-dusk-host="example.org"]') === null;

        // Unsafe selector rejected in Curtain form
        doc.getElementById("curtain-host-input").value = "example.org";
        doc.getElementById("curtain-selector-input").value = "div { background: url(https://evil.test) }";
        doc.querySelector('#breeze-add-curtain-rule-form button[type="submit"]').click();
        await new Promise((r) => setTimeout(r, 40));
        const curtainErrVisible = !doc.getElementById("curtain-form-error").hidden;

        // Valid selector added + individually removed via UI
        doc.getElementById("curtain-host-input").value = "example.org";
        doc.getElementById("curtain-selector-input").value = "#promo-bar";
        doc.getElementById("curtain-label-input").value = "Promo Bar";
        doc.querySelector('#breeze-add-curtain-rule-form button[type="submit"]').click();
        await new Promise((r) => setTimeout(r, 60));
        const curtainAdded = Boolean(doc.querySelector('#breeze-curtain-rules-list .rule-item[data-selector="#promo-bar"]'));
        doc.querySelector('#breeze-curtain-rules-list .rule-item[data-selector="#promo-bar"] button[data-action="remove-curtain-rule"]')?.click();
        await new Promise((r) => setTimeout(r, 60));
        const curtainRemoved = doc.querySelector('#breeze-curtain-rules-list .rule-item[data-selector="#promo-bar"]') === null;

        // Test interactive Shortcut Rebind + Reset
        doc.querySelector('.rail-item[data-category="shortcuts"]')?.click();
        await new Promise((r) => setTimeout(r, 60));
        const shortcutRows = doc.querySelectorAll(".shortcut-table tr").length;
        doc.querySelector('.shortcut-table tr[data-command-id="view.fold"] button[data-action="rebind-shortcut"]')?.click();
        await new Promise((r) => setTimeout(r, 40));
        win.dispatchEvent(new win.KeyboardEvent("keydown", {
          key: "Y",
          code: "KeyY",
          ctrlKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }));
        await new Promise((r) => setTimeout(r, 60));
        const overridesAfterRebind = JSON.parse(Services.prefs.getStringPref("breeze.shortcuts.overrides", "{}"));
        doc.querySelector('.shortcut-table tr[data-command-id="view.fold"] button[data-action="reset-shortcut"]')?.click();
        await new Promise((r) => setTimeout(r, 60));
        const overridesAfterReset = JSON.parse(Services.prefs.getStringPref("breeze.shortcuts.overrides", "{}"));

        Services.prefs.setStringPref("breeze.theme.id", "github");
        Services.prefs.setStringPref("breeze.theme.look", "dark");
        gBrowser.removeTab(tab);

        return JSON.stringify({
          hasStrictCsp: metaCsp.includes("object-src 'none'") && metaCsp.includes("base-uri 'none'") && metaCsp.includes("form-action 'none'"),
          themeCards,
          navItems,
          inlineScripts,
          themeAfterClick,
          slateColour: slateSpace?.colour,
          reorderedSpaceMatch: movedUpId === slateSpace?.id,
          duskRowAdded,
          duskToggledOff,
          duskRemoved,
          curtainErrVisible,
          curtainAdded,
          curtainRemoved,
          shortcutRows,
          reboundFold: overridesAfterRebind["view.fold"],
          resetFoldHasKey: Object.prototype.hasOwnProperty.call(overridesAfterReset, "view.fold"),
        });
      })()`, { awaitPromise: true });

      const res = JSON.parse(raw);
      assert.equal(res.hasStrictCsp, true);
      assert.equal(res.themeCards, 5);
      assert.deepEqual(res.navItems, [
        'appearance',
        'general',
        'spaces',
        'sleep',
        'shield',
        'tools',
        'bangs',
        'shortcuts',
      ]);
      assert.equal(res.inlineScripts, 0);
      assert.equal(res.themeAfterClick, 'tokyo-night');
      assert.equal(res.slateColour, 0);
      assert.equal(res.reorderedSpaceMatch, true);
      assert.equal(res.duskRowAdded, true);
      assert.equal(res.duskToggledOff, true);
      assert.equal(res.duskRemoved, true);
      assert.equal(res.curtainErrVisible, true);
      assert.equal(res.curtainAdded, true);
      assert.equal(res.curtainRemoved, true);
      assert.ok(res.shortcutRows >= 21, `Expected >= 21 shortcut rows, found ${res.shortcutRows}`);
      assert.equal(res.reboundFold, 'Ctrl+Shift+Y');
      assert.equal(res.resetFoldHasKey, false);
      return res;
    });

    await runCheck('Phase 1 Layout Geometry Audit: non-overlapping rects across Vertical Sidebar Left, Right & Top Strip', async () => {
      const leftRaw = await gecko.chromeEval(`(() => {
        const nav = document.getElementById("navigator-toolbox").getBoundingClientRect();
        const sb = document.querySelector("sidebar-main").getBoundingClientRect();
        const stage = document.getElementById("tabbrowser-tabpanels").getBoundingClientRect();
        const url = document.getElementById("urlbar").getBoundingClientRect();
        const sbUrlBar = document.getElementById("breeze-sidebar-urlbar")?.getBoundingClientRect() || null;
        const sbUrlTrigger = document.getElementById("breeze-sidebar-url-trigger")?.getBoundingClientRect() || null;
        const sidebarUrlBarMode = document.documentElement.getAttribute("breeze-sidebar-urlbar") === "true";
        return JSON.stringify({ nav, sb, stage, url, sbUrlBar, sbUrlTrigger, sidebarUrlBarMode, iw: window.innerWidth, ih: window.innerHeight });
      })()`);
      const left = JSON.parse(leftRaw);
      if (left.sidebarUrlBarMode) {
        assert.ok(left.nav.height <= 2, `Expected collapsed 0px top toolbox in sidebar URL bar mode, got ${left.nav.height}`);
        assert.ok(left.sbUrlBar && left.sbUrlBar.height >= 40, 'Sidebar URL bar must be visible inside vertical sidebar');
        assert.ok(left.sbUrlTrigger && left.sbUrlTrigger.width >= 100, 'Sidebar URL trigger pill must be visible');
      } else {
        assert.ok(left.nav.height >= 28 && left.nav.height <= 64);
        assert.ok(left.url.width >= 300 && left.url.height >= 24);
      }
      assert.ok(left.sb.width >= 160 && left.sb.width <= 360);
      assert.ok(left.stage.left >= left.sb.right - 1);
      assert.ok(left.stage.top >= left.nav.bottom - 1);
      assert.ok(left.stage.right <= left.iw + 1);

      const topRaw = await gecko.chromeEval(`(async () => {
        const { toggleSidebarVsTopStrip } = ChromeUtils.importESModule(${modSpec('BreezeLayout.sys.mjs')});
        toggleSidebarVsTopStrip(window);
        await new Promise((r) => setTimeout(r, 250));
        const nav = document.getElementById("navigator-toolbox").getBoundingClientRect();
        const stage = document.getElementById("tabbrowser-tabpanels").getBoundingClientRect();
        toggleSidebarVsTopStrip(window);
        await new Promise((r) => setTimeout(r, 250));
        return JSON.stringify({ nav, stage, iw: window.innerWidth });
      })()`, { awaitPromise: true });
      const top = JSON.parse(topRaw);
      assert.ok(top.stage.left <= 2);
      assert.ok(top.stage.width >= top.iw - 4);
      assert.ok(top.stage.top >= top.nav.bottom - 1);

      const rightRaw = await gecko.chromeEval(`(async () => {
        Services.prefs.setBoolPref("sidebar.position_start", false);
        await new Promise((r) => setTimeout(r, 250));
        const sb = document.querySelector("sidebar-main").getBoundingClientRect();
        const stage = document.getElementById("tabbrowser-tabpanels").getBoundingClientRect();
        Services.prefs.setBoolPref("sidebar.position_start", true);
        await new Promise((r) => setTimeout(r, 200));
        return JSON.stringify({ sb, stage });
      })()`, { awaitPromise: true });
      const right = JSON.parse(rightRaw);
      assert.ok(right.sb.left >= right.stage.right - 1);

      return {
        verticalLeft: { navH: Math.round(left.nav.height), sbW: Math.round(left.sb.width), stageW: Math.round(left.stage.width) },
        topStrip: { navH: Math.round(top.nav.height), stageX: Math.round(top.stage.left), stageW: Math.round(top.stage.width) },
        verticalRight: { stageRight: Math.round(right.stage.right), sbLeft: Math.round(right.sb.left) },
      };
    });

    await runCheck('Live Anti-Zen DOM Audit (incl. Shadow DOM, Space Dock & Shield): 0 backdrop-filter, 0 infinite anims, 0 viewport clip-masks', async () => {
      const raw = await gecko.chromeEval(`(() => {
        const regions = [
          document.getElementById("navigator-toolbox"),
          document.getElementById("sidebar-container"),
          document.getElementById("tabbrowser-tabpanels"),
        ].filter(Boolean);

        const backdropViolations = [];
        const animViolations = [];
        const visited = new Set();
        const stack = [...regions];
        let inspected = 0;
        let shadowRootsTraversed = 0;

        function isInBusyContext(el) {
          let cur = el;
          while (cur) {
            if (cur.closest && cur.closest("[busy],[progress]")) return true;
            const root = cur.getRootNode ? cur.getRootNode() : null;
            cur = root && root.host ? root.host : null;
          }
          return false;
        }

        function isInShadow(el) {
          const root = el.getRootNode ? el.getRootNode() : null;
          return Boolean(root && root.nodeType === Node.DOCUMENT_FRAGMENT_NODE && root.host);
        }

        while (stack.length > 0) {
          const el = stack.pop();
          if (!el || visited.has(el)) continue;
          visited.add(el);

          if (el.children) {
            for (const child of el.children) {
              stack.push(child);
            }
          }
          if (el.shadowRoot) {
            shadowRootsTraversed++;
            for (const sChild of el.shadowRoot.children) {
              stack.push(sChild);
            }
          }

          inspected++;
          const cs = getComputedStyle(el);
          if (cs.backdropFilter && cs.backdropFilter !== "none") {
            backdropViolations.push({ tag: el.tagName, id: el.id, inShadow: isInShadow(el), val: cs.backdropFilter });
          }
          if (cs.animationIterationCount === "infinite" && cs.animationName !== "none" && !isInBusyContext(el)) {
            animViolations.push({ tag: el.tagName, id: el.id, inShadow: isInShadow(el), name: cs.animationName });
          }
        }
        const stageCs = getComputedStyle(document.getElementById("tabbrowser-tabpanels"));
        return JSON.stringify({
          inspected,
          shadowRootsTraversed,
          backdropViolations,
          animViolations,
          stageRadius: stageCs.borderRadius,
          stageClip: stageCs.clipPath,
        });
      })()`);
      const res = JSON.parse(raw);
      assert.ok(res.inspected >= 80);
      assert.ok(res.shadowRootsTraversed >= 1, `Expected at least 1 shadowRoot traversed (e.g. sidebar-main), got ${res.shadowRootsTraversed}`);
      assert.deepEqual(res.backdropViolations, []);
      assert.deepEqual(res.animViolations, []);
      assert.equal(res.stageRadius, '0px');
      assert.equal(res.stageClip, 'none');
      return res;
    });

    await runCheck('Phase 5 Polish: promo dismissed, Dock Settings/Quick Menu & Ctrl+K Command Bar', async () => {
      const raw = await gecko.chromeEval(`(async () => {
        const { initBreezeWindow } = ChromeUtils.importESModule(${modSpec('BreezeInit.sys.mjs')});
        const spacesMod = ChromeUtils.importESModule(${modSpec('BreezeSpaces.sys.mjs')});
        initBreezeWindow(window);
        await new Promise((r) => ChromeUtils.idleDispatch(() => setTimeout(r, 120)));

        const promoPrefDismissed = Services.prefs.getBoolPref("sidebar.verticalTabs.dragToPinPromo.dismissed", false);
        const promoElementCount = document.querySelectorAll(".pinned-tabs-promo").length;
        const hasDockSettingsBtn = Boolean(document.querySelector('#breeze-space-dock [data-action="open-settings"]'));

        // Right-click Space Dock Quick Editor: rename + delete temporary Space
        const tempSpace = spacesMod.createAndSwitchSpace(window, { name: "Menu Test", colour: 1, icon: "code" });
        const menuOpened = spacesMod.openSpaceContextMenu(window, tempSpace.id);
        const menuEl = document.getElementById("breeze-space-menu");
        const menuBackdrop = menuEl ? getComputedStyle(menuEl).backdropFilter : "";
        document.getElementById("breeze-space-menu-name").value = "Menu Renamed";
        document.getElementById("breeze-space-menu-save").click();
        await new Promise((r) => setTimeout(r, 60));
        const renamedSpace = spacesMod.loadSpaces().find((s) => s.id === tempSpace.id);
        const closedAfterSave = document.getElementById("breeze-space-menu") === null;

        spacesMod.openSpaceContextMenu(window, tempSpace.id);
        document.getElementById("breeze-space-menu-delete").click();
        await new Promise((r) => setTimeout(r, 60));
        const deletedViaMenu = !spacesMod.loadSpaces().some((s) => s.id === tempSpace.id);

        // Live Ctrl+K Command Bar dispatch, filter, Space switch & Escape close
        window.dispatchEvent(new window.KeyboardEvent("keydown", {
          key: "k",
          code: "KeyK",
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }));
        await new Promise((r) => setTimeout(r, 80));

        const cmdBackdrop = document.getElementById("breeze-command-backdrop");
        const cmdBar = document.getElementById("breeze-command-bar");
        const cmdBackdropFilter = cmdBackdrop ? getComputedStyle(cmdBackdrop).backdropFilter : "";
        const cmdBarBackdropFilter = cmdBar ? getComputedStyle(cmdBar).backdropFilter : "";
        const initialRows = document.querySelectorAll("#breeze-command-list .breeze-cmd-row").length;

        const cmdInput = document.getElementById("breeze-command-input");
        cmdInput.value = "Switch to Space: Reading";
        cmdInput.dispatchEvent(new window.Event("input", { bubbles: true }));
        const filteredRows = document.querySelectorAll("#breeze-command-list .breeze-cmd-row").length;
        const firstEntryId = document.querySelector("#breeze-command-list .breeze-cmd-row")?.getAttribute("data-entry-id");

        window.dispatchEvent(new window.KeyboardEvent("keydown", {
          key: "Enter",
          code: "Enter",
          bubbles: true,
          cancelable: true,
        }));
        await new Promise((r) => setTimeout(r, 100));
        const activeTitleAfterCmd = document.querySelector("#breeze-space-header .breeze-space-header-title")?.textContent;
        const closedAfterExec = document.getElementById("breeze-command-bar") === null;

        // Re-open with Ctrl+K and close with Escape
        window.dispatchEvent(new window.KeyboardEvent("keydown", {
          key: "k",
          code: "KeyK",
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }));
        await new Promise((r) => setTimeout(r, 60));
        const reopened = Boolean(document.getElementById("breeze-command-bar"));
        window.dispatchEvent(new window.KeyboardEvent("keydown", {
          key: "Escape",
          code: "Escape",
          bubbles: true,
          cancelable: true,
        }));
        await new Promise((r) => setTimeout(r, 60));
        const closedAfterEsc = document.getElementById("breeze-command-bar") === null;

        spacesMod.switchSpace(window, spacesMod.DEFAULT_SPACE_ID);

        return JSON.stringify({
          promoPrefDismissed,
          promoElementCount,
          hasDockSettingsBtn,
          menuOpened,
          menuBackdrop,
          renamedName: renamedSpace?.name,
          closedAfterSave,
          deletedViaMenu,
          cmdBackdropFilter,
          cmdBarBackdropFilter,
          initialRows,
          filteredRows,
          firstEntryId,
          activeTitleAfterCmd,
          closedAfterExec,
          reopened,
          closedAfterEsc,
        });
      })()`, { awaitPromise: true });

      const res = JSON.parse(raw);
      assert.equal(res.promoPrefDismissed, true);
      assert.equal(res.promoElementCount, 0);
      assert.equal(res.hasDockSettingsBtn, true);
      assert.equal(res.menuOpened, true);
      assert.equal(res.menuBackdrop, 'none');
      assert.equal(res.renamedName, 'Menu Renamed');
      assert.equal(res.closedAfterSave, true);
      assert.equal(res.deletedViaMenu, true);
      assert.equal(res.cmdBackdropFilter, 'none');
      assert.equal(res.cmdBarBackdropFilter, 'none');
      assert.ok(res.initialRows >= 5);
      assert.equal(res.filteredRows, 1);
      assert.ok(String(res.firstEntryId || '').startsWith('space:'));
      assert.equal(res.activeTitleAfterCmd, 'Reading');
      assert.equal(res.closedAfterExec, true);
      assert.equal(res.reopened, true);
      assert.equal(res.closedAfterEsc, true);
      return res;
    });

    await runCheck('Phase 3 Leak Stress Gate: 20 Space switches + 5 window cycles (Themes + Spaces + Sleep + Shield + Unveil) === 0 ghost windows', async () => {
      const raw = await gecko.chromeEval(`(async () => {
        const spacesMod = ChromeUtils.importESModule(${modSpec('BreezeSpaces.sys.mjs')});
        const sleepMod = ChromeUtils.importESModule(${modSpec('BreezeTabSleep.sys.mjs')});
        const themesMod = ChromeUtils.importESModule(${modSpec('BreezeThemes.sys.mjs')});
        const shieldMod = ChromeUtils.importESModule(${modSpec('BreezeShield.sys.mjs')});
        const curtainMod = ChromeUtils.importESModule(${modSpec('BreezeCurtainParent.sys.mjs')});

        for (let s = 0; s < 20; s++) {
          spacesMod.cycleSpace(window, 1);
        }

        for (let i = 0; i < 5; i++) {
          const win = OpenBrowserWindow();
          await new Promise((resolve) => {
            if (win.document.readyState === "complete") {
              setTimeout(resolve, 200);
            } else {
              win.addEventListener("load", () => setTimeout(resolve, 200), { once: true });
            }
          });
          themesMod.attachThemeController(win);
          spacesMod.attachSpacesController(win);
          sleepMod.attachTabSleepController(win);
          shieldMod.attachShieldController(win);
          curtainMod.toggleUnveilPanel(win);
          spacesMod.cycleSpace(win, 1);
          await new Promise((resolve) => {
            win.addEventListener("unload", () => setTimeout(resolve, 120), { once: true });
            win.close();
          });
        }

        for (let i = 0; i < 4; i++) {
          Cu.forceGC();
          Cu.forceCC();
          await new Promise((r) => setTimeout(r, 150));
        }
        const mgr = Cc["@mozilla.org/memory-reporter-manager;1"].getService(Ci.nsIMemoryReporterManager);
        return JSON.stringify({ spaceSwitches: 20, windowCycles: 5, ghostWindows: mgr.ghostWindows });
      })()`, { awaitPromise: true });
      const res = JSON.parse(raw);
      assert.equal(res.ghostWindows, 0, `Expected 0 ghost windows, found ${res.ghostWindows}`);
      return res;
    });
  } finally {
    await gecko.close();
    await localSrv.close();
  }

  const engineMach = path.join(PROJECT_ROOT, 'engine', 'mach');
  const artifactObj = path.join(PROJECT_ROOT, 'engine', 'obj-breeze-artifact');
  const artifactBin = path.join(artifactObj, 'dist', 'bin', 'breeze');
  const testFilesManifest = path.join(artifactObj, '_build_manifests', 'install', '_test_files');
  const artifactReady =
    fs.existsSync(engineMach) && fs.existsSync(artifactBin) && fs.existsSync(testFilesManifest);
  if (artifactReady) {
    await runCheck('Native Gecko ./mach mochitest --headless browser/components/breeze/test/browser/', () => {
      const res = spawnSync(
        './mach',
        ['mochitest', '--headless', '--setpref=dom.security.https_only_mode=false', 'browser/components/breeze/test/browser/'],
        { cwd: path.join(PROJECT_ROOT, 'engine'), encoding: 'utf8' }
      );
      assert.equal(res.status, 0, `mach mochitest failed:\n${res.stdout}\n${res.stderr}`);
      return { executed: true };
    });
  } else {
    checks.push({
      name: 'Native Gecko ./mach mochitest (deferred until engine/ built)',
      ok: !strict,
      skipped: true,
      detail: strict
        ? 'FAILED in --strict mode: build engine/ obj-breeze-artifact before claiming full in-tree mochitest parity'
        : 'Live BiDi chrome + Phase 1–3 modules verified directly on Firefox 162; build engine/ for in-tree mochitests',
    });
  }

  return {
    layer: 2,
    name: 'Privileged Chrome UI, Theme, Geometry, Spaces, Sleep, Shield, Actors & Settings Verification',
    ok: checks.every((c) => c.ok),
    mode: gecko.mode,
    durationMs: Math.round(performance.now() - t0),
    checks,
  };
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  const report = await runLayer2();
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.ok ? 0 : 1);
}
