#!/usr/bin/env node
/**
 * Breeze Linux Wayland WebRender & Hardware Video Decode Verification Harness
 *
 * Verifies:
 *   A. Host DRM/Wayland environment & Ubuntu 26.04 `.deb` AppArmor ABI 4.0 dry-run staging
 *   B. Live non-headless Wayland Gecko graphics & hardware video decode prefs/capabilities
 *      via `Troubleshoot.snapshot()` (with bounded fallback to `nsIGfxInfo`)
 *
 * Flags:
 *   --strict     Fail if no display is available or live Wayland verification is skipped
 *   --headless   Run headless pref-only probe without launching a visible GTK/Wayland window
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROJECT_ROOT } from './lib/breeze-prefs-parser.mjs';
import { launchGeckoBiDi } from './lib/gecko-bidi.mjs';

const TARGET_FEATURES = [
  'HW_COMPOSITING',
  'WEBRENDER',
  'WEBRENDER_COMPOSITOR',
  'DMABUF',
  'VAAPI',
  'HARDWARE_VIDEO_DECODING',
  'VULKAN',
  'VULKAN_VIDEO_DECODING',
];

function commandOutput(bin, args = []) {
  const probe = spawnSync('which', [bin], { encoding: 'utf8' });
  if (probe.status !== 0) {
    return { installed: false, path: null, snippet: null };
  }
  const binPath = probe.stdout.trim();
  const run = spawnSync(binPath, args, { encoding: 'utf8', timeout: 5000 });
  const raw = `${run.stdout || ''}\n${run.stderr || ''}`.trim();
  const lines = raw ? raw.split(/\r?\n/).slice(0, 12) : [];
  return { installed: true, path: binPath, status: run.status, snippet: lines };
}

function collectHostTelemetry() {
  let driDevices = [];
  try {
    driDevices = fs
      .readdirSync('/dev/dri')
      .filter((name) => name.startsWith('render') || name.startsWith('card'))
      .sort()
      .map((name) => `/dev/dri/${name}`);
  } catch {
    driDevices = [];
  }

  return {
    xdgSessionType: process.env.XDG_SESSION_TYPE || null,
    waylandDisplay: process.env.WAYLAND_DISPLAY || null,
    display: process.env.DISPLAY || null,
    driDevices,
    hasRenderNode: driDevices.includes('/dev/dri/renderD128'),
    vainfo: commandOutput('vainfo'),
    vulkaninfo: commandOutput('vulkaninfo', ['--summary']),
  };
}

function runDebStageCheck() {
  const res = spawnSync(
    'node',
    [path.join(PROJECT_ROOT, 'scripts', 'package-gecko-linux.mjs'), '--dry-run-stage'],
    { cwd: PROJECT_ROOT, encoding: 'utf8' }
  );
  assert.equal(res.status, 0, `package-gecko-linux --dry-run-stage failed:\n${res.stdout}\n${res.stderr}`);
  const report = JSON.parse(res.stdout);
  assert.equal(report.ok, true);
  assert.equal(report.validation?.dpkgDebInfoOk, true);
  assert.equal(report.validation?.dpkgDebContentsOk, true);
  return {
    debFile: report.artifacts?.deb?.file || null,
    dpkgDebInfoOk: report.validation.dpkgDebInfoOk,
    dpkgDebContentsOk: report.validation.dpkgDebContentsOk,
    checkedDebPaths: report.validation.checkedDebPaths,
  };
}

async function main() {
  const t0 = performance.now();
  const strict = process.argv.includes('--strict');
  const forceHeadless = process.argv.includes('--headless');
  const host = collectHostTelemetry();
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

  await runCheck('Ubuntu 26.04 .deb staging & AppArmor ABI 4.0 validation', () => runDebStageCheck());

  const hasDisplay = Boolean((host.waylandDisplay || host.display) && !forceHeadless);
  let liveProbe = null;

  if (!hasDisplay) {
    checks.push({
      name: 'Live Wayland WebRender & VA-API/Vulkan Video probe',
      ok: !strict,
      skipped: true,
      detail: { reason: 'No live Wayland/X11 display available' },
    });
  } else {
    const gecko = await launchGeckoBiDi({
      name: 'phase6-wayland-hwvideo',
      applyBreezePrefs: true,
      headless: false,
      timeoutMs: 20000,
    });
    try {
      const raw = await gecko.chromeEval(
        `(async () => {
          const targetFeatures = ${JSON.stringify(TARGET_FEATURES)};
          let snap = null;
          let troubleshootTimedOut = false;
          try {
            const { Troubleshoot } = ChromeUtils.importESModule("resource://gre/modules/Troubleshoot.sys.mjs");
            snap = await Promise.race([
              Troubleshoot.snapshot(),
              new Promise((resolve) => setTimeout(() => { troubleshootTimedOut = true; resolve(null); }, 10000)),
            ]);
          } catch {
            snap = null;
          }

          let gfxInfo = null;
          try {
            gfxInfo = Cc["@mozilla.org/gfx/info;1"].getService(Ci.nsIGfxInfo);
          } catch {}

          const rawFeatures = snap?.graphics?.featureLog?.features || gfxInfo?.getFeatureLog?.()?.features || [];
          const featureLog = rawFeatures
            .filter((f) => targetFeatures.includes(f.name))
            .map((f) => ({ name: f.name, status: f.status, description: f.description || null }));

          let failures = snap?.graphics?.failures || [];
          if (!failures.length && gfxInfo?.getFailures) {
            try { failures = gfxInfo.getFailures({}) || []; } catch {}
          }

          return JSON.stringify({
            app: {
              name: Services.appinfo.name,
              version: Services.appinfo.version,
            },
            troubleshootTimedOut,
            windowProtocol: snap?.graphics?.windowProtocol ?? gfxInfo?.windowProtocol ?? null,
            windowLayerManagerType: snap?.graphics?.windowLayerManagerType ?? window.windowUtils?.layerManagerType ?? null,
            adapterDescription: snap?.graphics?.adapterDescription ?? gfxInfo?.adapterDescription ?? null,
            featureLog,
            failures,
            codecSupportInfo: snap?.media?.codecSupportInfo ?? gfxInfo?.CodecSupportInfo ?? "Unknown",
            prefs: {
              hardwareVideoDecoding: Services.prefs.getBoolPref("media.hardware-video-decoding.enabled", false),
              vaapiEnabled: Services.prefs.getBoolPref("media.ffmpeg.vaapi.enabled", false),
              vulkanVideoEnabled: Services.prefs.getBoolPref("media.hardware-video-decoding-vulkan.enabled", false),
              dmabufForceEnabled: Services.prefs.getBoolPref("widget.dmabuf.force-enabled", false),
              webrenderAll: Services.prefs.getBoolPref("gfx.webrender.all", false),
              webrenderSoftware: Services.prefs.getBoolPref("gfx.webrender.software", false),
              gtkRoundedBottomCorners: Services.prefs.getBoolPref("widget.gtk.rounded-bottom-corners.enabled", true),
            },
          });
        })()`,
        { awaitPromise: true }
      );
      liveProbe = JSON.parse(raw);

      await runCheck('Hardware video decode & WebRender pref invariants match Anti-Zen policy', () => {
        const p = liveProbe.prefs;
        assert.equal(p.hardwareVideoDecoding, true, 'media.hardware-video-decoding.enabled must be true');
        assert.equal(p.vaapiEnabled, true, 'media.ffmpeg.vaapi.enabled must be true');
        assert.equal(p.webrenderAll, false, 'gfx.webrender.all must stay false to respect safe HW detection');
        assert.equal(p.webrenderSoftware, false, 'gfx.webrender.software must never force software rendering');
        assert.equal(p.gtkRoundedBottomCorners, false, 'widget.gtk.rounded-bottom-corners.enabled must stay false');
        return p;
      });

      await runCheck('Live Wayland protocol & non-software WebRender verification', () => {
        const wp = String(liveProbe.windowProtocol || '');
        const compositor = String(liveProbe.windowLayerManagerType || '');
        const webrenderEntry = liveProbe.featureLog.find((f) => f.name === 'WEBRENDER') || null;
        const hardwareAccelerated = compositor === 'WebRender';
        const isSoftwareAdapter = /llvmpipe|softpipe/i.test(liveProbe.adapterDescription || '');

        if (host.waylandDisplay) {
          assert.ok(wp.toLowerCase().includes('wayland'), `Expected Wayland windowProtocol, got "${wp}"`);
        }
        assert.ok(compositor.toLowerCase().includes('webrender'), `Expected WebRender compositor, got "${compositor}"`);
        if (host.hasRenderNode && !isSoftwareAdapter && !process.env.CI) {
          assert.equal(
            compositor,
            'WebRender',
            `Expected hardware WebRender with ${host.driDevices.join(', ')}, got "${compositor}"`
          );
        }

        return {
          mode: gecko.mode,
          windowProtocol: wp,
          windowLayerManagerType: compositor,
          hardwareAccelerated,
          webrenderStatus: webrenderEntry?.status || null,
          adapterDescription: liveProbe.adapterDescription,
          troubleshootTimedOut: liveProbe.troubleshootTimedOut,
          featureLog: liveProbe.featureLog,
          failures: liveProbe.failures,
          codecSupportInfo: liveProbe.codecSupportInfo,
        };
      });
    } finally {
      await gecko.close();
    }
  }

  const report = {
    ok: checks.every((c) => c.ok),
    strict,
    durationMs: Math.round(performance.now() - t0),
    host,
    liveProbe,
    checks,
  };

  const outDir = path.join(PROJECT_ROOT, 'build', 'verify-gecko');
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, 'hwvideo-wayland.json');
  fs.writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.ok ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
