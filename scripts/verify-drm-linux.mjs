#!/usr/bin/env node
/**
 * Breeze Linux Widevine DRM & EME Playback Verification Harness
 *
 * Verifies:
 *   A. Chrome-scope EME & Widevine GMP prefs + AddonManager readiness for gmp-widevinecdm
 *   B. Content-scope W3C Secure Context on 127.0.0.1, EME API exposure,
 *      ClearKey end-to-end CDM pipeline (requestMediaKeySystemAccess + createMediaKeys),
 *      and Widevine CDM EME access readiness (non-fatal unless --require-widevine-cdm)
 *
 * Flags:
 *   --require-widevine-cdm  Fail if com.widevine.alpha EME access is not granted
 *   --json                  Emit structured JSON summary to stdout (default behavior)
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { PROJECT_ROOT } from './lib/breeze-prefs-parser.mjs';
import { launchGeckoBiDi } from './lib/gecko-bidi.mjs';

const FIXTURE_HTML =
  '<!doctype html><html><head><meta charset="utf-8"><title>Breeze DRM/EME Probe</title></head><body>OK</body></html>';

function closeServer(server) {
  return new Promise((resolve) => {
    if (!server || !server.listening) {
      resolve();
      return;
    }
    server.close(() => resolve());
  });
}

async function main() {
  const t0 = performance.now();
  const requireWidevineCdm = process.argv.includes('--require-widevine-cdm');
  const jsonFlag = process.argv.includes('--json');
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

  let server = null;
  let gecko = null;
  let chromeProbe = null;
  let contentProbe = null;
  let runtimeMode = null;
  let runtimeBinary = null;
  let runtimeApp = null;

  const onSig = () => {
    Promise.resolve()
      .then(() => gecko?.close())
      .catch(() => {})
      .then(() => closeServer(server))
      .finally(() => process.exit(130));
  };
  process.once('SIGINT', onSig);
  process.once('SIGTERM', onSig);

  try {
    server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(FIXTURE_HTML);
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const port = server.address().port;
    const url = `http://127.0.0.1:${port}/`;

    gecko = await launchGeckoBiDi({
      name: 'phase8-drm-linux',
      applyBreezePrefs: true,
      headless: true,
      timeoutMs: 25000,
    });
    runtimeMode = gecko.mode;
    runtimeBinary = gecko.binary;
    runtimeApp = gecko.appInfo;

    const chromeRaw = await gecko.chromeEval(
      `(async () => {
        const readPref = (name) => {
          const exists = Services.prefs.getPrefType(name) !== Services.prefs.PREF_INVALID;
          const value = exists ? Services.prefs.getBoolPref(name, false) : null;
          return { exists, value };
        };

        const prefs = {
          "media.eme.enabled": readPref("media.eme.enabled"),
          "media.gmp-widevinecdm.enabled": readPref("media.gmp-widevinecdm.enabled"),
          "media.gmp-widevinecdm.visible": readPref("media.gmp-widevinecdm.visible"),
          "media.gmp-provider.enabled": readPref("media.gmp-provider.enabled"),
        };

        const widevineAddon = {
          found: false,
          isActive: false,
          userDisabled: null,
          version: null,
          name: null,
          error: null,
        };
        try {
          const { AddonManager } = ChromeUtils.importESModule(
            "resource://gre/modules/AddonManager.sys.mjs"
          );
          const addon = await Promise.race([
            AddonManager.getAddonByID("gmp-widevinecdm"),
            new Promise((_, reject) =>
              setTimeout(() => reject(new Error("AddonManager.getAddonByID timed out")), 5000)
            ),
          ]);
          if (addon) {
            widevineAddon.found = true;
            widevineAddon.isActive = Boolean(addon.isActive);
            widevineAddon.userDisabled = Boolean(addon.userDisabled);
            widevineAddon.version = addon.version ?? null;
            widevineAddon.name = addon.name ?? null;
          }
        } catch (err) {
          widevineAddon.error = err?.message || String(err);
        }

        return JSON.stringify({
          app: {
            name: Services.appinfo.name,
            version: Services.appinfo.version,
          },
          prefs,
          widevineAddon,
        });
      })()`,
      { awaitPromise: true }
    );
    chromeProbe = JSON.parse(chromeRaw);

    await gecko.navigate(gecko.contentContext, url);

    const contentRaw = await gecko.contentEval(
      gecko.contentContext,
      `(async () => {
        const isSecureContext = Boolean(globalThis.isSecureContext);
        const emeApiExposed = typeof navigator.requestMediaKeySystemAccess === "function";

        const clearKey = {
          clearKeyEmeOk: false,
          keySystem: null,
          mediaKeysCreated: false,
          errorName: null,
          errorMessage: null,
        };
        const widevine = {
          widevineAccessGranted: false,
          keySystem: null,
          errorName: null,
          errorMessage: null,
        };

        if (emeApiExposed) {
          try {
            const access = await navigator.requestMediaKeySystemAccess("org.w3.clearkey", [
              {
                initDataTypes: ["cenc", "keyids", "webm"],
                videoCapabilities: [
                  { contentType: 'video/mp4; codecs="avc1.42E01E"' },
                  { contentType: 'video/webm; codecs="vp8"' },
                ],
              },
            ]);
            clearKey.keySystem = access.keySystem || "org.w3.clearkey";
            const mediaKeys = await access.createMediaKeys();
            clearKey.mediaKeysCreated = Boolean(mediaKeys);
            clearKey.clearKeyEmeOk = clearKey.mediaKeysCreated;
          } catch (err) {
            clearKey.errorName = err?.name || "Error";
            clearKey.errorMessage = err?.message || String(err);
          }

          try {
            const access = await navigator.requestMediaKeySystemAccess("com.widevine.alpha", [
              {
                initDataTypes: ["cenc"],
                videoCapabilities: [
                  { contentType: 'video/mp4; codecs="avc1.42E01E"' },
                ],
              },
            ]);
            widevine.widevineAccessGranted = true;
            widevine.keySystem = access.keySystem || "com.widevine.alpha";
          } catch (err) {
            widevine.errorName = err?.name || "Error";
            widevine.errorMessage = err?.message || String(err);
          }
        }

        return JSON.stringify({
          origin: location.origin,
          isSecureContext,
          emeApiExposed,
          clearKey,
          widevine,
        });
      })()`,
      { awaitPromise: true }
    );
    contentProbe = JSON.parse(contentRaw);

    await runCheck('Chrome EME & Widevine GMP prefs enabled', () => {
      assert.equal(
        chromeProbe.prefs['media.eme.enabled'].value,
        true,
        'media.eme.enabled must be true'
      );
      assert.equal(
        chromeProbe.prefs['media.gmp-widevinecdm.enabled'].value,
        true,
        'media.gmp-widevinecdm.enabled must be true'
      );
      return {
        prefs: chromeProbe.prefs,
        widevineAddon: chromeProbe.widevineAddon,
      };
    });

    await runCheck('W3C Secure Context & EME API exposed on 127.0.0.1', () => {
      assert.equal(
        contentProbe.isSecureContext,
        true,
        '127.0.0.1 loopback must be a W3C Secure Context'
      );
      assert.equal(
        contentProbe.emeApiExposed,
        true,
        'navigator.requestMediaKeySystemAccess must be exposed'
      );
      return {
        origin: contentProbe.origin,
        isSecureContext: contentProbe.isSecureContext,
        emeApiExposed: contentProbe.emeApiExposed,
      };
    });

    await runCheck('ClearKey EME end-to-end (requestMediaKeySystemAccess + createMediaKeys)', () => {
      assert.equal(
        contentProbe.clearKey.clearKeyEmeOk,
        true,
        `ClearKey EME failed: ${contentProbe.clearKey.errorName || 'unknown'}: ${contentProbe.clearKey.errorMessage || 'no mediaKeys'}`
      );
      return contentProbe.clearKey;
    });

    await runCheck('Widevine CDM EME readiness', () => {
      if (requireWidevineCdm) {
        assert.equal(
          contentProbe.widevine.widevineAccessGranted,
          true,
          `Widevine CDM access required but not granted: ${contentProbe.widevine.errorName || 'unknown'}: ${contentProbe.widevine.errorMessage || ''}`
        );
      }
      return {
        required: requireWidevineCdm,
        ready: contentProbe.widevine.widevineAccessGranted,
        widevine: contentProbe.widevine,
        addon: chromeProbe.widevineAddon,
      };
    });
  } finally {
    process.removeListener('SIGINT', onSig);
    process.removeListener('SIGTERM', onSig);
    await gecko?.close();
    await closeServer(server);
  }

  const report = {
    ok: checks.every((c) => c.ok),
    requireWidevineCdm,
    json: jsonFlag,
    durationMs: Math.round(performance.now() - t0),
    mode: runtimeMode,
    binary: runtimeBinary,
    app: runtimeApp,
    chromeProbe,
    contentProbe,
    checks,
  };

  const outDir = path.join(PROJECT_ROOT, 'build', 'verify-gecko');
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, 'drm-linux.json');
  fs.writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.ok ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
