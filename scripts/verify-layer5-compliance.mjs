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
    await gecko.registerBreezeModules();

    await runCheck('Content-to-Chrome Isolation (with BreezeCurtain & BreezeDusk JSWindowActors active): untrusted page has zero privileged APIs', async () => {
      await gecko.chromeEval(`(() => {
        const curtain = ChromeUtils.importESModule("resource://breeze-overlay/BreezeCurtainParent.sys.mjs");
        const dusk = ChromeUtils.importESModule("resource://breeze-overlay/BreezeDuskParent.sys.mjs");
        curtain.registerCurtainActor("resource://breeze-overlay/");
        dusk.registerDuskActor("resource://breeze-overlay/");
        return true;
      })()`);

      await gecko.navigate(gecko.contentContext, url);
      const raw = await gecko.contentEval(
        gecko.contentContext,
        `JSON.stringify({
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
        })`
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
      return res;
    });

    await runCheck('Runtime Security Invariants: Fission, Linux Content Sandbox >= 4, HTTPS-Only, dFPI, ETP Strict, TLS >= 1.2', async () => {
      const raw = await gecko.chromeEval(`JSON.stringify({
        fission: Services.prefs.getBoolPref("fission.autostart", false),
        sandboxLevel: Services.prefs.getIntPref("security.sandbox.content.level", 0),
        httpsOnly: Services.prefs.getBoolPref("dom.security.https_only_mode", false),
        gpc: Services.prefs.getBoolPref("privacy.globalprivacycontrol.enabled", false),
        cookieBehavior: Services.prefs.getIntPref("network.cookie.cookieBehavior", -1),
        etpCategory: Services.prefs.getStringPref("browser.contentblocking.category", ""),
        tlsMin: Services.prefs.getIntPref("security.tls.version.min", 0),
      })`);
      const res = JSON.parse(raw);
      assert.equal(res.fission, true);
      assert.ok(res.sandboxLevel >= 4, `Content sandbox level (${res.sandboxLevel}) must be >= 4`);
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

    const desktop = fs.readFileSync(desktopPath, 'utf8');
    assert.match(desktop, /^\[Desktop Entry\]/m);
    assert.match(desktop, /^Categories=.*WebBrowser;/m);
    assert.match(desktop, /x-scheme-handler\/http;x-scheme-handler\/https;/);

    const validate = spawnSync('desktop-file-validate', [desktopPath], { encoding: 'utf8' });
    assert.equal(
      validate.status,
      0,
      `desktop-file-validate failed:\n${validate.stdout}\n${validate.stderr}`
    );

    return { apparmorAbi: '4.0', userns: true, desktopFileValidate: 'passed' };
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
