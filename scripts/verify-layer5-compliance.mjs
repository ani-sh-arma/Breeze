#!/usr/bin/env node
/**
 * Layer 5 — Web Standards, Chrome/Content Security Isolation & Ubuntu 26.04 Packaging Conformance
 *
 * Verifies:
 *  1. Untrusted web content has ZERO access to Gecko privileged APIs (ChromeUtils, Services, Ci, Cc,
 *     Components.classes, Components.utils, BreezePrefs, BreezeCurtain, BreezeDusk) even while
 *     BreezeCurtain & BreezeDusk JSWindowActors are actively running on the page!
 *  2. Runtime security invariants: Fission site isolation, Linux content sandbox >= 4, HTTPS-Only,
 *     W3C GPC, Total Cookie Protection (dFPI), ETP Strict, TLS 1.2+ floor.
 *  3. Ubuntu 26.04 AppArmor profile (abi/4.0 + userns) and Freedesktop .desktop entry (`desktop-file-validate`).
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROJECT_ROOT } from './lib/breeze-prefs-parser.mjs';
import { launchGeckoBiDi } from './lib/gecko-bidi.mjs';

export async function runLayer5() {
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

  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><head><title>Isolation Probe</title></head><body><div id="ad">OK</div></body></html>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/`;

  const gecko = await launchGeckoBiDi({ name: 'layer5-compliance', applyBreezePrefs: true });
  try {
    const moduleBase = await gecko.registerBreezeModules();
    const modSpec = (name) => JSON.stringify(`${moduleBase}${name}`);

    await runCheck('Content-to-Chrome Isolation (with active Curtain rule & Dusk darkening): untrusted page has zero privileged APIs & cannot fetch chrome://', async () => {
      await gecko.navigate(gecko.contentContext, url);

      await gecko.chromeEval(`(async () => {
        const curtain = ChromeUtils.importESModule(${modSpec('BreezeCurtainParent.sys.mjs')});
        const dusk = ChromeUtils.importESModule(${modSpec('BreezeDuskParent.sys.mjs')});
        curtain.registerCurtainActor(${JSON.stringify(moduleBase)});
        dusk.registerDuskActor(${JSON.stringify(moduleBase)});
        curtain.hideSelectorOnCurrentSite(window, "#ad", "Ad Probe");
        await dusk.toggleDuskForTab(window);
        return true;
      })()`, { awaitPromise: true });

      const raw = await gecko.contentEval(
        gecko.contentContext,
        `(async () => {
          let chromeFetchBlocked = false;
          try {
            await fetch("chrome://breeze/content/breeze-preferences.xhtml");
          } catch {
            chromeFetchBlocked = true;
          }
          return JSON.stringify({
            ChromeUtils: typeof globalThis.ChromeUtils,
            Services: typeof globalThis.Services,
            Ci: typeof globalThis.Ci,
            Cc: typeof globalThis.Cc,
            ComponentsClasses: typeof (globalThis.Components && globalThis.Components.classes),
            ComponentsUtils: typeof (globalThis.Components && globalThis.Components.utils),
            BreezePrefs: typeof globalThis.BreezePrefs,
            BreezeCurtain: typeof globalThis.BreezeCurtain,
            BreezeDusk: typeof globalThis.BreezeDusk,
            isSecureContext: globalThis.isSecureContext,
            adDisplay: getComputedStyle(document.getElementById("ad")).display,
            duskActive: getComputedStyle(document.documentElement).filter.includes("invert("),
            chromeFetchBlocked,
          });
        })()`,
        { awaitPromise: true }
      );
      const res = JSON.parse(raw);
      assert.equal(res.ChromeUtils, 'undefined');
      assert.equal(res.Services, 'undefined');
      assert.equal(res.Ci, 'undefined');
      assert.equal(res.Cc, 'undefined');
      assert.equal(res.ComponentsClasses, 'undefined');
      assert.equal(res.ComponentsUtils, 'undefined');
      assert.equal(res.BreezePrefs, 'undefined');
      assert.equal(res.BreezeCurtain, 'undefined');
      assert.equal(res.BreezeDusk, 'undefined');
      assert.equal(res.isSecureContext, true, '127.0.0.1 loopback must be a W3C Secure Context');
      assert.equal(res.adDisplay, 'none', 'Curtain must be actively hiding #ad on probed page');
      assert.equal(res.duskActive, true, 'Dusk must be actively darkening probed page');
      assert.equal(res.chromeFetchBlocked, true, 'Untrusted content must not be able to fetch chrome:// URLs');
      return res;
    });

    await runCheck('Runtime Security Invariants: Fission, Linux Content Sandbox >= 4, narrowed whitelist, HTTPS-Only, dFPI, ETP Strict, TLS >= 1.2', async () => {
      const raw = await gecko.chromeEval(`JSON.stringify({
        fission: Services.prefs.getBoolPref("fission.autostart", false),
        sandboxLevel: Services.prefs.getIntPref("security.sandbox.content.level", 0),
        readWhitelist: Services.prefs.getStringPref("security.sandbox.content.read_path_whitelist", ""),
        httpsOnly: Services.prefs.getBoolPref("dom.security.https_only_mode", false),
        gpc: Services.prefs.getBoolPref("privacy.globalprivacycontrol.enabled", false),
        cookieBehavior: Services.prefs.getIntPref("network.cookie.cookieBehavior", -1),
        etpCategory: Services.prefs.getStringPref("browser.contentblocking.category", ""),
        tlsMin: Services.prefs.getIntPref("security.tls.version.min", 0),
      })`);
      const res = JSON.parse(raw);
      assert.equal(res.fission, true);
      assert.ok(res.sandboxLevel >= 4, `Content sandbox level (${res.sandboxLevel}) must be >= 4`);
      if (gecko.mode === 'built-breeze') {
        assert.equal(res.readWhitelist, '', 'Built Breeze must have empty content read_path_whitelist');
      } else {
        const entries = res.readWhitelist.split(',').map((s) => s.trim()).filter(Boolean);
        assert.equal(entries.length, 2, `Expected strictly 2 child actor paths in whitelist, got: ${res.readWhitelist}`);
        assert.ok(entries.every((e) => e.endsWith('Child.sys.mjs')), `Directory wildcard disallowed in whitelist: ${res.readWhitelist}`);
      }
      assert.equal(res.httpsOnly, true);
      assert.equal(res.gpc, true);
      assert.equal(res.cookieBehavior, 5);
      assert.equal(res.etpCategory, 'strict');
      assert.ok(res.tlsMin >= 3);
      return res;
    });
  } finally {
    await gecko.close();
    await new Promise((r) => server.close(r));
  }

  await runCheck('Ubuntu 26.04 AppArmor ABI 4.0 (userns) & Freedesktop .desktop validation', () => {
    const apparmorPath = path.join(PROJECT_ROOT, 'packaging', 'ubuntu26', 'breeze-browser.apparmor');
    const desktopPath = path.join(PROJECT_ROOT, 'packaging', 'ubuntu26', 'breeze-browser.desktop');

    const apparmor = fs.readFileSync(apparmorPath, 'utf8');
    assert.match(apparmor, /abi <abi\/4\.0>,/);
    assert.match(apparmor, /\buserns,/);
    assert.match(apparmor, /\/opt\/breeze-browser\/.*breeze\b/);

    const aaCheck = spawnSync('apparmor_parser', ['-p', apparmorPath], { encoding: 'utf8' });
    assert.equal(aaCheck.status, 0, `apparmor_parser -p failed:\n${aaCheck.stdout}\n${aaCheck.stderr}`);

    const desktop = fs.readFileSync(desktopPath, 'utf8');
    assert.match(desktop, /^\[Desktop Entry\]/m);
    assert.match(desktop, /^Exec=\/opt\/breeze-browser\/breeze %U$/m);
    assert.match(desktop, /^Categories=.*WebBrowser;/m);
    assert.match(desktop, /x-scheme-handler\/http;x-scheme-handler\/https;/);
    assert.match(desktop, /--new-window/);
    assert.match(desktop, /--private-window/);

    const validate = spawnSync('desktop-file-validate', [desktopPath], { encoding: 'utf8' });
    assert.equal(
      validate.status,
      0,
      `desktop-file-validate failed:\n${validate.stdout}\n${validate.stderr}`
    );

    return { apparmorAbi: '4.0', userns: true, apparmorParser: 'passed', desktopFileValidate: 'passed' };
  });

  await runCheck('Cross-platform macOS & Windows branding/packaging dry-run conformance', () => {
    const macRes = spawnSync(
      'node',
      [path.join(PROJECT_ROOT, 'scripts', 'package-gecko-macos.mjs'), '--dry-run-stage'],
      { cwd: PROJECT_ROOT, encoding: 'utf8' }
    );
    assert.equal(macRes.status, 0, `macOS dry-run failed:\n${macRes.stdout}\n${macRes.stderr}`);
    const macReport = JSON.parse(macRes.stdout);
    assert.equal(macReport.ok, true);

    const winRes = spawnSync(
      'node',
      [path.join(PROJECT_ROOT, 'scripts', 'package-gecko-windows.mjs'), '--dry-run-stage'],
      { cwd: PROJECT_ROOT, encoding: 'utf8' }
    );
    assert.equal(winRes.status, 0, `Windows dry-run failed:\n${winRes.stdout}\n${winRes.stderr}`);
    const winReport = JSON.parse(winRes.stdout);
    assert.equal(winReport.ok, true);

    return {
      macosIcons: macReport.icons.length,
      windowsIcons: winReport.icons.length,
      windowsTiles: winReport.tiles.length,
      windowsBmps: winReport.bmps.length,
    };
  });

  return {
    layer: 5,
    name: 'Web Standards, Security Isolation & Ubuntu 26.04 Packaging Conformance',
    ok: checks.every((c) => c.ok),
    durationMs: Math.round(performance.now() - t0),
    checks,
  };
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  const report = await runLayer5();
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.ok ? 0 : 1);
}
