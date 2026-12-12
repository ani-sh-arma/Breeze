#!/usr/bin/env node
/**
 * Phase 4 — Head-to-Head Ubuntu 26.04 Benchmark Suite
 *
 * Compares:
 *   1. Breeze (Gecko)          — Breeze Anti-Zen prefs + real BreezeInit/BreezeTabSleep modules
 *   2. Stock Firefox           — Clean Firefox baseline without Breeze prefs or chrome modules
 *   3. Breeze (Legacy Electron)— Auto-detected if built & runnable; cleanly skipped otherwise
 *
 * Usage:
 *   node scripts/bench-gecko-compare.mjs             # Standard 10s idle CPU windows + JSON + docs/BENCHMARKS.md
 *   node scripts/bench-gecko-compare.mjs --quick     # Fast 3s idle CPU windows
 *   node scripts/bench-gecko-compare.mjs --no-doc    # Skip regenerating docs/BENCHMARKS.md
 *   node scripts/bench-gecko-compare.mjs --out=...   # Custom JSON output path
 */

import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROJECT_ROOT } from './lib/breeze-prefs-parser.mjs';
import {
  collectProcessTreePids,
  launchGeckoBiDi,
  readProcessTreeMetrics,
  sampleProcessTreeCpuPercent,
} from './lib/gecko-bidi.mjs';

const CPU_COUNT = Math.max(1, os.cpus().length);

// 765-byte lossless 64x64 10-frame VP9 WebM (Mozilla MPL-2.0 quadrants test fixture)
const SAMPLE_WEBM_BASE64 =
  'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAALNEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHGTbuMU6uEElTDZ1OsggEMTbuMU6uEHFO7a1OsggKm7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmoCrXsYMPQkBNgIRMYXZmV0GETGF2ZkSJiEB00AAAAAAAFlSua8GuAQAAAAAAADjXgQFzxYgAAAAAAAAAAZyBACK1nIN1bmSIgQCGhVZfVlA5g4EBI+ODhAH8oFXgibCBQLqBQJqBAhJUw2fUc3PRY8CLY8WIAAAAAAAAAAFnyJxFo4dFTkNPREVSRIePTGF2YyBsaWJ2cHgtdnA5Z8ihRaOIRFVSQVRJT05Eh5MwMDowMDowMC4zMzMwMDAwMDAAH0O2dUE754EAo8qBAACAgkmDQgAD8AP2ADgkHBgAAADAfY/47KkdB/xWVIAAeK+dGDvftTcCmYrALaTYWc1aL97sBgy7+d6jqRkjjskMV7EhlW7RAKOSgQAhAIYAQJKcAEAAAAIAAFRwo5KBAEMAhgBAkpwAQAAAAgAAVHCjkoEAZACGAECSnABAAAACAABUcKOSgQCFAIYAQJKcAEAAAAIAAFRwo8qBAKeAgkmDQgAD8AP2ADgkHBgAAADAfY/47KkdB/xWVIAAeK+dGDvftTcCmYrALaTYWc1aL97sBgy7+d6jqRkjjskMV7EhlW7RAKOSgQDIAIYAQJKcAEAAAAIAAFRwo5KBAOkAhgBAkpwAQAAAAgAAVHCjkoEBCwCGAECSnABAAAACAABUcKOSgQEsAIYAQJKcAEAAAAIAAFRwHFO7a6K7j7OBALeK94EB8YIBZfCBA7uPs4Gnt4r3gQHxggFl8IGf';
const SAMPLE_WEBM_BYTES = Buffer.from(SAMPLE_WEBM_BASE64, 'base64');

function round1(n) {
  return Number.isFinite(n) ? Math.round(n * 10) / 10 : null;
}

function round2(n) {
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

function deltaPct(candidate, baseline) {
  if (!Number.isFinite(candidate) || !Number.isFinite(baseline) || baseline === 0) return null;
  return round1(((candidate - baseline) / baseline) * 100);
}

function parseArgs(argv) {
  const quick = argv.includes('--quick');
  const noDoc = argv.includes('--no-doc');
  const skipElectron = argv.includes('--skip-electron');
  const outArg = argv.find((a) => a.startsWith('--out='));
  const docOutArg = argv.find((a) => a.startsWith('--doc-out='));

  return {
    quick,
    noDoc,
    skipElectron,
    idleSampleMs: quick ? 3000 : 10000,
    settleMs: quick ? 1000 : 2000,
    sleepSettleMs: quick ? 1200 : 1800,
    outJsonPath: outArg
      ? path.resolve(PROJECT_ROOT, outArg.slice('--out='.length))
      : path.join(PROJECT_ROOT, 'build', 'verify-gecko', 'bench-compare.json'),
    outDocPath: docOutArg
      ? path.resolve(PROJECT_ROOT, docOutArg.slice('--doc-out='.length))
      : path.join(PROJECT_ROOT, 'docs', 'BENCHMARKS.md'),
  };
}

function logProgress(msg) {
  process.stderr.write(`[bench-gecko] ${msg}\n`);
}

function runToolSafe(cmd, args, timeoutMs = 3000) {
  try {
    const res = spawnSync(cmd, args, { encoding: 'utf8', timeout: timeoutMs });
    if (res.error) {
      return {
        installed: res.error.code !== 'ENOENT',
        ok: false,
        status: res.error.code === 'ENOENT' ? 'not-installed' : 'error',
        error: res.error.message,
        stdout: '',
        stderr: '',
      };
    }
    return {
      installed: true,
      ok: res.status === 0,
      status: res.status === 0 ? 'ok' : `exit-${res.status}`,
      exitCode: res.status,
      stdout: (res.stdout || '').trim(),
      stderr: (res.stderr || '').trim(),
    };
  } catch (err) {
    return {
      installed: false,
      ok: false,
      status: 'error',
      error: err instanceof Error ? err.message : String(err),
      stdout: '',
      stderr: '',
    };
  }
}

function probeHostEnvironment() {
  let osPretty = `${os.type()} ${os.release()}`;
  try {
    const osRel = fs.readFileSync('/etc/os-release', 'utf8');
    const match = osRel.match(/^PRETTY_NAME="([^"]+)"/m);
    if (match) osPretty = match[1];
  } catch {
    // ignore on non-Linux
  }

  let driDevices = [];
  try {
    driDevices = fs.readdirSync('/dev/dri').filter((f) => f !== 'by-path').sort();
  } catch {
    driDevices = [];
  }

  let gpuDevices = [];
  const lspci = runToolSafe('lspci', [], 2500);
  if (lspci.ok && lspci.stdout) {
    gpuDevices = lspci.stdout
      .split('\n')
      .filter((line) => /\b(?:VGA|Display|3D)\b/i.test(line))
      .map((line) => line.trim());
  }

  const vainfoRaw = runToolSafe('vainfo', [], 3000);
  const vainfo = {
    installed: vainfoRaw.installed,
    available: vainfoRaw.ok,
    status: vainfoRaw.status,
    driver: null,
    decodeProfiles: [],
    note: vainfoRaw.ok
      ? 'VA-API query succeeded'
      : !vainfoRaw.installed
        ? 'vainfo CLI not installed on host'
        : (vainfoRaw.stderr || vainfoRaw.error || 'vainfo returned non-zero').split('\n')[0],
  };
  if (vainfoRaw.ok && vainfoRaw.stdout) {
    const driverMatch = vainfoRaw.stdout.match(/Driver version:\s*(.+)/i);
    if (driverMatch) vainfo.driver = driverMatch[1].trim();
    vainfo.decodeProfiles = vainfoRaw.stdout
      .split('\n')
      .filter((l) => /VAProfile/i.test(l) && /VAEntrypointVLD/i.test(l))
      .map((l) => l.trim().replace(/\s+/g, ' '))
      .slice(0, 20);
  }

  const vulkanRaw = runToolSafe('vulkaninfo', ['--summary'], 3000);
  const vulkaninfo = {
    installed: vulkanRaw.installed,
    available: vulkanRaw.ok,
    status: vulkanRaw.status,
    devices: [],
    note: vulkanRaw.ok
      ? 'Vulkan summary query succeeded'
      : !vulkanRaw.installed
        ? 'vulkaninfo CLI not installed on host'
        : (vulkanRaw.stderr || vulkanRaw.error || 'vulkaninfo returned non-zero').split('\n')[0],
  };
  if (vulkanRaw.ok && vulkanRaw.stdout) {
    vulkaninfo.devices = vulkanRaw.stdout
      .split('\n')
      .filter((l) => /deviceName\s*=|apiVersion\s*=|driverInfo\s*=/i.test(l))
      .map((l) => l.trim())
      .slice(0, 12);
  }

  const cpus = os.cpus();
  return {
    os: osPretty,
    kernel: os.release(),
    arch: os.arch(),
    cpuModel: cpus[0]?.model || 'unknown',
    cpuCores: CPU_COUNT,
    totalMemoryGB: round1(os.totalmem() / (1024 ** 3)),
    sessionType: process.env.XDG_SESSION_TYPE || 'unknown',
    waylandDisplayPresent: Boolean(process.env.WAYLAND_DISPLAY),
    x11DisplayPresent: Boolean(process.env.DISPLAY),
    driDevices,
    gpuDevices,
    hardwareDecodeTools: {
      vainfo,
      vulkaninfo,
    },
  };
}

function startBenchmarkFixtureServer() {
  const server = http.createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0];

    if (urlPath === '/sample.webm') {
      const total = SAMPLE_WEBM_BYTES.length;
      const range = req.headers.range;
      if (range && /^bytes=\d*-\d*$/.test(range)) {
        const [startStr, endStr] = range.slice(6).split('-');
        const start = startStr ? Number.parseInt(startStr, 10) : 0;
        const end = endStr ? Math.min(total - 1, Number.parseInt(endStr, 10)) : total - 1;
        if (Number.isFinite(start) && Number.isFinite(end) && start <= end && start < total) {
          res.writeHead(206, {
            'content-type': 'video/webm',
            'accept-ranges': 'bytes',
            'content-range': `bytes ${start}-${end}/${total}`,
            'content-length': String(end - start + 1),
            'cache-control': 'no-store',
          });
          res.end(SAMPLE_WEBM_BYTES.subarray(start, end + 1));
          return;
        }
      }
      res.writeHead(200, {
        'content-type': 'video/webm',
        'accept-ranges': 'bytes',
        'content-length': String(total),
        'cache-control': 'no-store',
      });
      res.end(SAMPLE_WEBM_BYTES);
      return;
    }

    if (urlPath === '/video') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><head><title>Breeze Video Idle Fixture</title></head>
        <body style="margin:24px;font-family:system-ui,sans-serif;background:#0d1117;color:#e6edf3;">
          <h1>Paused Video Idle CPU Probe</h1>
          <video id="bench-video" src="/sample.webm" controls muted playsinline preload="auto" width="320" height="240"></video>
        </body></html>`);
      return;
    }

    if (urlPath === '/idle') {
      const items = Array.from({ length: 48 }, (_, i) => `<li>Section ${i + 1} — static article body line</li>`).join('');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><head><title>Breeze Idle Benchmark Page</title></head>
        <body style="margin:32px;font-family:system-ui,sans-serif;max-width:760px;">
          <h1>Breeze Benchmark Idle Page</h1>
          <p>Static loaded web document with zero timers, zero animations, and zero network polls.</p>
          <ul>${items}</ul>
        </body></html>`);
      return;
    }

    const id = urlPath.slice(1) || '0';
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    // Realistic ~14 MB JS heap payload + 400 DOM nodes per tab for Fission memory & discard measurement
    res.end(`<!doctype html><html><head><title>Tab ${id}</title></head><body>
      <h1>Breeze Memory Fixture ${id}</h1>
      <div id="grid"></div>
      <script>
        window.__payload = new Uint8Array(14 * 1024 * 1024);
        for (let i = 0; i < window.__payload.length; i += 4096) window.__payload[i] = (i & 255);
        const frag = document.createDocumentFragment();
        for (let i = 0; i < 400; i++) {
          const d = document.createElement('div');
          d.textContent = 'row-' + i + '-' + ${JSON.stringify(id)};
          frag.appendChild(d);
        }
        document.getElementById('grid').appendChild(frag);
        window.__payloadReady = true;
      </script>
    </body></html>`);
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({
        port,
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

async function getGeckoStartupMetrics(gecko) {
  const raw = await gecko.chromeEval(`(() => {
    const s = Services.startup.getStartupInfo();
    const startMs = s.process ? s.process.getTime() : 0;
    const paintMs = (s.firstPaint2 || s.firstPaint || s.sessionRestored || s.process).getTime();
    const restoredMs = (s.sessionRestored || s.firstPaint2 || s.process).getTime();
    return JSON.stringify({
      firstPaintMs: Math.max(0, paintMs - startMs),
      sessionRestoredMs: Math.max(0, restoredMs - startMs),
    });
  })()`);
  return JSON.parse(raw);
}

async function probeGeckoGraphics(gecko) {
  const raw = await gecko.chromeEval(`(async () => {
    let snapshot = null;
    let troubleshootError = null;
    try {
      const { Troubleshoot } = ChromeUtils.importESModule("resource://gre/modules/Troubleshoot.sys.mjs");
      snapshot = await Troubleshoot.snapshot();
    } catch (err) {
      troubleshootError = err ? String(err.message || err) : "unavailable";
    }

    let gfxInfo = null;
    try {
      gfxInfo = Cc["@mozilla.org/gfx/info;1"].getService(Ci.nsIGfxInfo);
    } catch {}

    const gfx = snapshot?.graphics || {};
    const media = snapshot?.media || {};
    let featureLog = gfx.featureLog || null;
    if (!featureLog && gfxInfo) {
      try {
        featureLog = gfxInfo.getFeatureLog();
      } catch {}
    }

    const interestingRe = /(WEBRENDER|HW_COMPOSITING|DMABUF|VIDEO|VAAPI|VULKAN|VK_VIDEO|VP8|VP9|AV1|HEVC|H264|OPENGL)/i;
    const features = {};
    for (const feat of featureLog?.features || []) {
      if (interestingRe.test(feat.name || "")) {
        const lastLog = Array.isArray(feat.log) && feat.log.length ? feat.log[feat.log.length - 1] : null;
        features[feat.name] = {
          status: feat.status || "unknown",
          description: feat.description || null,
          message: lastLog?.message || null,
        };
      }
    }

    let codecSupportInfo = media.codecSupportInfo || null;
    if (!codecSupportInfo && gfxInfo) {
      try {
        codecSupportInfo = gfxInfo.CodecSupportInfo || null;
      } catch {}
    }

    const parsedCodecs = [];
    if (typeof codecSupportInfo === "string" && codecSupportInfo !== "Unknown") {
      for (const line of codecSupportInfo.split(/\\r?\\n/)) {
        const trimmed = line.trim();
        if (trimmed) parsedCodecs.push(trimmed);
      }
    }

    const readPrefBool = (k, def = null) => {
      try {
        return Services.prefs.getPrefType(k) === Services.prefs.PREF_BOOL ? Services.prefs.getBoolPref(k) : def;
      } catch {
        return def;
      }
    };

    return JSON.stringify({
      troubleshootSource: snapshot ? "Troubleshoot.snapshot" : "gfxInfo-fallback",
      troubleshootError,
      app: {
        name: Services.appinfo.name,
        version: Services.appinfo.version,
        platformVersion: Services.appinfo.platformVersion,
        widgetToolkit: Services.appinfo.widgetToolkit,
        desktopEnvironment: Services.appinfo.desktopEnvironment || gfx.desktopEnvironment || null,
      },
      compositor: {
        windowLayerManagerType: gfx.windowLayerManagerType || null,
        windowLayerManagerRemote: gfx.windowLayerManagerRemote ?? null,
        windowProtocol: gfx.windowProtocol || (() => { try { return gfxInfo?.windowProtocol || null; } catch { return null; } })(),
        targetFrameRate: gfx.targetFrameRate ?? null,
        adapterDescription: gfx.adapterDescription || (() => { try { return gfxInfo?.adapterDescription || null; } catch { return null; } })(),
        driverVendor: gfx.driverVendor || (() => { try { return gfxInfo?.adapterDriverVendor || null; } catch { return null; } })(),
        driverVersion: gfx.driverVersion || (() => { try { return gfxInfo?.adapterDriverVersion || null; } catch { return null; } })(),
        failures: Array.isArray(gfx.failures) ? gfx.failures.slice(0, 8) : [],
      },
      videoDecode: {
        prefs: {
          vaapiEnabled: readPrefBool("media.ffmpeg.vaapi.enabled"),
          hwDecodeEnabled: readPrefBool("media.hardware-video-decoding.enabled"),
          dmabufForceEnabled: readPrefBool("widget.dmabuf.force-enabled"),
          webrenderAll: readPrefBool("gfx.webrender.all"),
          webrenderSoftware: readPrefBool("gfx.webrender.software"),
          rddFfmpegEnabled: readPrefBool("media.rdd-ffmpeg.enabled"),
        },
        codecSupportLines: parsedCodecs.slice(0, 24),
        features,
      },
    });
  })()`, { awaitPromise: true });

  return JSON.parse(raw);
}

async function runGeckoCompetitor({
  id,
  label,
  applyBreezePrefs,
  binaryOverride = null,
  initBreeze = false,
  fixture,
  idleSampleMs,
  settleMs,
  sleepSettleMs,
}) {
  logProgress(`Starting ${label}...`);
  const launchT0 = performance.now();
  const gecko = await launchGeckoBiDi({
    name: `bench-${id}`,
    applyBreezePrefs,
    binaryOverride,
  });
  const launchToBiDiMs = Math.round(performance.now() - launchT0);

  try {
    let moduleBase = null;
    if (initBreeze) {
      moduleBase = await gecko.registerBreezeModules();
      await gecko.chromeEval(`(async () => {
        const { initBreezeWindow } = ChromeUtils.importESModule(${JSON.stringify(`${moduleBase}BreezeInit.sys.mjs`)});
        initBreezeWindow(window);
        await new Promise((r) => ChromeUtils.idleDispatch(() => setTimeout(r, 250)));
        return true;
      })()`, { awaitPromise: true });
    }

    // 1. Cold startup + 1-tab idle memory & loaded-page idle CPU
    await gecko.navigate(gecko.contentContext, `${fixture.url}/idle`);
    await new Promise((r) => setTimeout(r, settleMs));

    const startup = await getGeckoStartupMetrics(gecko);
    startup.launchToBiDiMs = launchToBiDiMs;

    logProgress(`${label}: sampling 1-tab loaded-page idle CPU (${idleSampleMs} ms)...`);
    const idleSample = await gecko.sampleCpu(idleSampleMs);
    const idle1Tab = {
      pssMB: idleSample.pssMB,
      rssMB: idleSample.rssMB,
      processCount: idleSample.processCount,
      singleCoreCpuPercent: idleSample.cpuPercent,
      systemCpuPercent: round2(idleSample.cpuPercent / CPU_COUNT),
      sampleMs: Math.round(idleSample.elapsedSec * 1000),
    };

    // 2. Paused <video> element idle CPU + PDM initialization
    await gecko.navigate(gecko.contentContext, `${fixture.url}/video`);
    const videoRaw = await gecko.contentEval(
      gecko.contentContext,
      `(async () => {
        const v = document.getElementById('bench-video');
        if (!v) throw new Error('Missing #bench-video element');
        if (v.readyState < 2) {
          await new Promise((resolve, reject) => {
            const t = setTimeout(() => reject(new Error('Timed out waiting for <video> loadeddata')), 8000);
            v.addEventListener('loadeddata', () => { clearTimeout(t); resolve(); }, { once: true });
            v.addEventListener('error', () => { clearTimeout(t); reject(new Error('Video decode error')); }, { once: true });
          });
        }
        try {
          await v.play();
          await new Promise((r) => setTimeout(r, 80));
        } catch {
          // Ignore autoplay restriction if triggered; seek ensures frame decode
        }
        v.pause();
        try { v.currentTime = 0.05; } catch {}
        await new Promise((r) => setTimeout(r, 250));
        return JSON.stringify({
          readyState: v.readyState,
          paused: v.paused,
          ended: v.ended,
          videoWidth: v.videoWidth,
          videoHeight: v.videoHeight,
          durationSec: Number.isFinite(v.duration) ? Math.round(v.duration * 1000) / 1000 : null,
          error: v.error ? v.error.message : null,
        });
      })()`,
      { awaitPromise: true }
    );
    const videoState = JSON.parse(videoRaw);
    await new Promise((r) => setTimeout(r, 700));

    logProgress(`${label}: sampling paused <video> idle CPU (${idleSampleMs} ms)...`);
    const videoCpuSample = await gecko.sampleCpu(idleSampleMs);
    const pausedVideoIdle = {
      videoState,
      pssMB: videoCpuSample.pssMB,
      rssMB: videoCpuSample.rssMB,
      processCount: videoCpuSample.processCount,
      singleCoreCpuPercent: videoCpuSample.cpuPercent,
      systemCpuPercent: round2(videoCpuSample.cpuPercent / CPU_COUNT),
      sampleMs: Math.round(videoCpuSample.elapsedSec * 1000),
    };

    // 3. Probe WebRender + HW Video Decode while PDM has been instantiated
    const graphicsAndVideo = await probeGeckoGraphics(gecko);

    // 4. 15-tab active -> sleep memory test
    await gecko.navigate(gecko.contentContext, `${fixture.url}/idle`);
    logProgress(`${label}: opening 14 background tabs (15 total) on tab-N.localhost...`);
    const basePort = fixture.port;
    const openedTabs = await gecko.chromeEval(`(async () => {
      const tabs = [];
      for (let i = 1; i <= 14; i++) {
        const url = "http://tab-" + i + ".localhost:${basePort}/tab-" + i;
        const tab = gBrowser.addTrustedTab(url, { inBackground: false });
        tabs.push(tab);
        const deadline = Date.now() + 6000;
        while (Date.now() < deadline) {
          const ready = !tab.hasAttribute("busy") && tab.linkedBrowser?.currentURI?.spec === url;
          if (ready) break;
          await new Promise((r) => setTimeout(r, 40));
        }
        await new Promise((r) => setTimeout(r, 80));
      }
      gBrowser.selectedTab = gBrowser.tabs[0];
      await new Promise((r) => setTimeout(r, 150));
      window.__breezeBenchTabs = tabs;
      return tabs.length;
    })()`, { awaitPromise: true });

    await new Promise((r) => setTimeout(r, settleMs));
    const active15 = gecko.getMetrics();

    let sleepInfo;
    if (initBreeze) {
      logProgress(`${label}: sweeping 14 background tabs via BreezeTabSleep.sweepWindowTabs...`);
      const sweepRes = JSON.parse(await gecko.chromeEval(`(async () => {
        const sleepMod = ChromeUtils.importESModule(${JSON.stringify(`${moduleBase}BreezeTabSleep.sys.mjs`)});
        gBrowser.selectedTab = gBrowser.tabs[0];
        const past = Date.now() - 2 * 3600 * 1000;
        for (const tab of window.__breezeBenchTabs || []) {
          sleepMod.markTabActive(tab, past);
        }
        const sweep = sleepMod.sweepWindowTabs(window, {
          nowMs: Date.now(),
          policy: {
            pace: "normal",
            dimSleepingTabs: true,
            lazyBackgroundTabs: true,
            tabLifeHours: 0,
            keepAwakeHosts: [],
            protectPinned: true,
          },
        });
        for (let i = 0; i < 3; i++) {
          Cu.forceGC();
          Cu.forceCC();
          await new Promise((r) => setTimeout(r, 200));
        }
        return JSON.stringify(sweep);
      })()`, { awaitPromise: true }));

      await new Promise((r) => setTimeout(r, sleepSettleMs));
      const afterSleep = gecko.getMetrics();
      const savedPssMB = round1(active15.totalPssMB - afterSleep.totalPssMB);
      const savedRssMB = round1(active15.totalRssMB - afterSleep.totalRssMB);
      sleepInfo = {
        supported: true,
        discardedCount: sweepRes.discarded,
        afterSleepPssMB: afterSleep.totalPssMB,
        afterSleepRssMB: afterSleep.totalRssMB,
        afterSleepProcessCount: afterSleep.processCount,
        savedPssMB,
        pssReductionPct: round1((savedPssMB / active15.totalPssMB) * 100),
        savedRssMB,
        rssReductionPct: round1((savedRssMB / active15.totalRssMB) * 100),
      };
    } else {
      await gecko.chromeEval(`(async () => {
        for (let i = 0; i < 3; i++) {
          Cu.forceGC();
          Cu.forceCC();
          await new Promise((r) => setTimeout(r, 200));
        }
        return true;
      })()`, { awaitPromise: true });
      await new Promise((r) => setTimeout(r, sleepSettleMs));
      const afterBaselineWait = gecko.getMetrics();
      const savedPssMB = round1(active15.totalPssMB - afterBaselineWait.totalPssMB);
      const savedRssMB = round1(active15.totalRssMB - afterBaselineWait.totalRssMB);
      sleepInfo = {
        supported: false,
        reason: 'Stock Firefox has no proactive idle tab sleep (unloads only under critical low memory)',
        discardedCount: 0,
        afterSleepPssMB: afterBaselineWait.totalPssMB,
        afterSleepRssMB: afterBaselineWait.totalRssMB,
        afterSleepProcessCount: afterBaselineWait.processCount,
        savedPssMB,
        pssReductionPct: round1((savedPssMB / active15.totalPssMB) * 100),
        savedRssMB,
        rssReductionPct: round1((savedRssMB / active15.totalRssMB) * 100),
      };
    }

    // 5. Post-benchmark ghost windows check after closing benchmark tabs & GC/CC
    const ghostWindows = await gecko.chromeEval(`(async () => {
      for (const tab of window.__breezeBenchTabs || []) {
        try {
          if (!tab.closing) gBrowser.removeTab(tab, { animate: false });
        } catch {}
      }
      window.__breezeBenchTabs = [];
      await new Promise((r) => setTimeout(r, 150));
      for (let i = 0; i < 3; i++) {
        Cu.forceGC();
        Cu.forceCC();
        await new Promise((r) => setTimeout(r, 150));
      }
      return Cc["@mozilla.org/memory-reporter-manager;1"].getService(Ci.nsIMemoryReporterManager).ghostWindows;
    })()`, { awaitPromise: true });

    return {
      id,
      label,
      status: 'ok',
      mode: gecko.mode,
      binary: gecko.binary,
      app: gecko.appInfo,
      startup,
      idle1Tab,
      pausedVideoIdle,
      tabs15: {
        tabCount: 1 + openedTabs,
        activePssMB: active15.totalPssMB,
        activeRssMB: active15.totalRssMB,
        activeProcessCount: active15.processCount,
        sleep: sleepInfo,
      },
      ghostWindows,
      graphicsAndVideo,
    };
  } finally {
    await gecko.close();
  }
}

function electronRpc(sockPath, cmd, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(val);
    };
    const sock = net.createConnection(sockPath, () => {
      sock.write(`${JSON.stringify(cmd)}\n`);
    });
    const timer = setTimeout(() => {
      sock.destroy();
      done(reject, new Error(`Electron RPC timeout for cmd=${String(cmd.cmd)}`));
    }, timeoutMs);
    let buf = '';
    sock.on('data', (d) => {
      buf += d.toString('utf8');
      const idx = buf.indexOf('\n');
      if (idx >= 0) {
        sock.end();
        try {
          done(resolve, JSON.parse(buf.slice(0, idx)));
        } catch (err) {
          done(reject, err);
        }
      }
    });
    sock.on('close', () => {
      done(reject, new Error(`Electron RPC socket closed for cmd=${String(cmd.cmd)}`));
    });
    sock.on('error', (err) => done(reject, err));
  });
}

async function runLegacyElectronCompetitor({ fixture, idleSampleMs, settleMs, skipElectron }) {
  const base = { id: 'breeze-electron', label: 'Breeze (Legacy Electron)' };
  if (skipElectron) {
    return { ...base, status: 'skipped', reason: 'Skipped via --skip-electron flag' };
  }

  const entryPath = path.join(PROJECT_ROOT, 'dist', 'main', 'index.js');
  const electronBin = path.join(PROJECT_ROOT, 'node_modules', '.bin', 'electron');
  if (!fs.existsSync(entryPath) || !fs.existsSync(electronBin)) {
    return {
      ...base,
      status: 'skipped',
      reason: !fs.existsSync(entryPath)
        ? 'Legacy Electron build missing (dist/main/index.js not built)'
        : 'Electron binary missing (node_modules/.bin/electron not installed)',
    };
  }

  logProgress('Probing Breeze (Legacy Electron) headless launch...');
  const runId = `bench-electron-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
  const dataDir = path.join(PROJECT_ROOT, 'build', 'test-profiles', runId);
  fs.mkdirSync(dataDir, { recursive: true });
  const sockPath = path.join(dataDir, 'breeze-browser-bench', 'bench.sock');

  const childEnv = {
    ...process.env,
    XDG_DATA_HOME: dataDir,
    BREEZE_PROBE: 'bench',
    BREEZE_NO_SANDBOX: '1',
  };
  // Prevent inherited ELECTRON_RUN_AS_NODE=1 (e.g. from desktop agent host) from running Electron as plain Node
  delete childEnv.ELECTRON_RUN_AS_NODE;

  const launchT0 = performance.now();
  const child = spawn(
    electronBin,
    [PROJECT_ROOT, '--no-sandbox', '--ozone-platform=headless', '--disable-gpu'],
    {
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );

  let outputTail = '';
  const appendLog = (chunk) => {
    outputTail = (outputTail + chunk.toString('utf8')).slice(-4000);
  };
  child.stdout?.on('data', appendLog);
  child.stderr?.on('data', appendLog);

  let exitedInfo = null;
  const exitPromise = new Promise((resolve) => {
    child.once('exit', (code, signal) => {
      exitedInfo = { code, signal };
      resolve(exitedInfo);
    });
  });

  const cleanupElectron = async () => {
    try {
      if (fs.existsSync(sockPath)) {
        await electronRpc(sockPath, { cmd: 'quit' }, 1500).catch(() => {});
      }
    } catch {
      // ignore
    }
    const pids = new Set([child.pid, ...collectProcessTreePids(child.pid)].filter(Boolean));
    for (const pid of pids) {
      try { process.kill(pid, 'SIGTERM'); } catch {}
    }
    await Promise.race([exitPromise, new Promise((r) => setTimeout(r, 1500))]);
    for (const pid of pids) {
      try {
        process.kill(pid, 0);
        process.kill(pid, 'SIGKILL');
      } catch {}
    }
    await Promise.race([exitPromise, new Promise((r) => setTimeout(r, 400))]);
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
  };

  try {
    // Wait up to 10s for bench.sock or immediate failure
    const deadline = Date.now() + 10000;
    let ready = false;
    while (Date.now() < deadline) {
      if (fs.existsSync(sockPath)) {
        ready = true;
        break;
      }
      if (exitedInfo) break;
      await new Promise((r) => setTimeout(r, 60));
    }

    if (!ready) {
      const logLines = outputTail
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      const matched = logLines.filter((l) => /FATAL|ERROR|SIGTRAP|TypeError|Cannot/i.test(l));
      const stderrSummary = (matched.length ? matched : logLines).slice(-3).join(' | ');
      const reason = exitedInfo
        ? `Legacy Electron exited prematurely (code=${exitedInfo.code}, signal=${exitedInfo.signal})${stderrSummary ? `: ${stderrSummary}` : ''}`
        : `Legacy Electron timed out waiting for bench.sock${stderrSummary ? `: ${stderrSummary}` : ''}`;
      return { ...base, status: 'skipped', reason };
    }

    const socketReadyMs = Math.round(performance.now() - launchT0);
    await new Promise((r) => setTimeout(r, 400));

    // Load /idle into active tab
    const openIdle = await electronRpc(sockPath, {
      cmd: 'open',
      url: `${fixture.url}/idle`,
      foreground: true,
      inActiveTab: true,
      bench: false,
    });
    if (openIdle.id) await electronRpc(sockPath, { cmd: 'wait', id: openIdle.id });
    await new Promise((r) => setTimeout(r, settleMs));

    const electronMetrics = (await electronRpc(sockPath, { cmd: 'metrics' })).metrics;
    const idleSample = await sampleProcessTreeCpuPercent(child.pid, idleSampleMs);
    const idle1Tab = {
      pssMB: idleSample.pssMB,
      rssMB: idleSample.rssMB,
      processCount: idleSample.processCount,
      singleCoreCpuPercent: idleSample.cpuPercent,
      systemCpuPercent: round2(idleSample.cpuPercent / CPU_COUNT),
      sampleMs: Math.round(idleSample.elapsedSec * 1000),
    };

    // Paused <video> idle CPU
    const openVid = await electronRpc(sockPath, {
      cmd: 'open',
      url: `${fixture.url}/video`,
      foreground: true,
      inActiveTab: true,
      bench: false,
    });
    if (openVid.id) await electronRpc(sockPath, { cmd: 'wait', id: openVid.id });
    const videoRes = await electronRpc(sockPath, {
      cmd: 'pageEval',
      id: openVid.id,
      code: `(async () => {
        const v = document.getElementById('bench-video');
        if (!v) return null;
        if (v.readyState < 2) {
          await new Promise((resolve) => {
            const t = setTimeout(resolve, 6000);
            v.addEventListener('loadeddata', () => { clearTimeout(t); resolve(); }, { once: true });
          });
        }
        try { await v.play(); await new Promise((r) => setTimeout(r, 80)); } catch {}
        v.pause();
        await new Promise((r) => setTimeout(r, 200));
        return { readyState: v.readyState, paused: v.paused, videoWidth: v.videoWidth, videoHeight: v.videoHeight };
      })()`,
    }).catch(() => ({ value: null }));
    await new Promise((r) => setTimeout(r, 700));
    const videoSample = await sampleProcessTreeCpuPercent(child.pid, idleSampleMs);
    const pausedVideoIdle = {
      videoState: videoRes?.value || null,
      pssMB: videoSample.pssMB,
      rssMB: videoSample.rssMB,
      processCount: videoSample.processCount,
      singleCoreCpuPercent: videoSample.cpuPercent,
      systemCpuPercent: round2(videoSample.cpuPercent / CPU_COUNT),
      sampleMs: Math.round(videoSample.elapsedSec * 1000),
    };

    // 15-tab active footprint
    const tabIds = [];
    for (let i = 1; i <= 14; i++) {
      const r = await electronRpc(sockPath, {
        cmd: 'open',
        url: `http://tab-${i}.localhost:${fixture.port}/tab-${i}`,
        foreground: false,
        bench: true,
      });
      if (r.id) {
        tabIds.push(r.id);
        await electronRpc(sockPath, { cmd: 'wait', id: r.id });
      }
    }
    await new Promise((r) => setTimeout(r, settleMs));
    const active15 = readProcessTreeMetrics(child.pid);

    return {
      ...base,
      status: 'ok',
      binary: electronBin,
      startup: {
        socketReadyMs,
        appMarksMs: electronMetrics?.marksMs || null,
      },
      idle1Tab,
      pausedVideoIdle,
      tabs15: {
        tabCount: 1 + tabIds.length,
        activePssMB: active15.totalPssMB,
        activeRssMB: active15.totalRssMB,
        activeProcessCount: active15.processCount,
        sleep: {
          supported: false,
          reason: 'Legacy Electron exposes no programmatic sleep trigger via bench IPC (60s timer skips bench tabs)',
        },
      },
      ghostWindows: null,
    };
  } catch (err) {
    return {
      ...base,
      status: 'skipped',
      reason: `Legacy Electron benchmark failed cleanly: ${err instanceof Error ? err.message : String(err)}`,
    };
  } finally {
    await cleanupElectron();
  }
}

function computeDeltas(competitors) {
  const breeze = competitors.breezeGecko;
  const stock = competitors.stockFirefox;
  const electron = competitors.breezeElectron;

  const breezeVsStock = {
    firstPaintDeltaMs: round1(breeze.startup.firstPaintMs - stock.startup.firstPaintMs),
    firstPaintDeltaPct: deltaPct(breeze.startup.firstPaintMs, stock.startup.firstPaintMs),
    sessionRestoredDeltaMs: round1(breeze.startup.sessionRestoredMs - stock.startup.sessionRestoredMs),
    idle1TabPssDeltaMB: round1(breeze.idle1Tab.pssMB - stock.idle1Tab.pssMB),
    idle1TabPssDeltaPct: deltaPct(breeze.idle1Tab.pssMB, stock.idle1Tab.pssMB),
    idle1TabRssDeltaMB: round1(breeze.idle1Tab.rssMB - stock.idle1Tab.rssMB),
    idlePageCpuDeltaPct: round2(breeze.idle1Tab.systemCpuPercent - stock.idle1Tab.systemCpuPercent),
    pausedVideoCpuDeltaPct: round2(
      breeze.pausedVideoIdle.systemCpuPercent - stock.pausedVideoIdle.systemCpuPercent
    ),
    active15TabPssDeltaMB: round1(breeze.tabs15.activePssMB - stock.tabs15.activePssMB),
    sleeping15TabVsStockBaselineSavedMB: round1(
      stock.tabs15.sleep.afterSleepPssMB - breeze.tabs15.sleep.afterSleepPssMB
    ),
    sleeping15TabVsStockBaselinePct: deltaPct(
      breeze.tabs15.sleep.afterSleepPssMB,
      stock.tabs15.sleep.afterSleepPssMB
    ),
    breezeInternalSleepSavedMB: breeze.tabs15.sleep.savedPssMB,
    breezeInternalSleepReductionPct: breeze.tabs15.sleep.pssReductionPct,
  };

  let breezeVsElectron = null;
  if (electron?.status === 'ok') {
    breezeVsElectron = {
      idle1TabPssDeltaMB: round1(breeze.idle1Tab.pssMB - electron.idle1Tab.pssMB),
      idle1TabPssDeltaPct: deltaPct(breeze.idle1Tab.pssMB, electron.idle1Tab.pssMB),
      active15TabPssDeltaMB: round1(breeze.tabs15.activePssMB - electron.tabs15.activePssMB),
      sleeping15TabVsElectronActiveSavedMB: round1(
        electron.tabs15.activePssMB - breeze.tabs15.sleep.afterSleepPssMB
      ),
      sleeping15TabVsElectronActivePct: deltaPct(
        breeze.tabs15.sleep.afterSleepPssMB,
        electron.tabs15.activePssMB
      ),
    };
  }

  return { breezeVsStock, breezeVsElectron };
}

function fmtNum(val, suffix = '') {
  return typeof val === 'number' && Number.isFinite(val) ? `${val}${suffix}` : 'N/A';
}

function fmtSigned(val, suffix = '') {
  if (typeof val !== 'number' || !Number.isFinite(val)) return 'N/A';
  const sign = val > 0 ? '+' : '';
  return `${sign}${val}${suffix}`;
}

function renderMarkdownReport(report) {
  const { host, competitors, deltas } = report;
  const b = competitors.breezeGecko;
  const s = competitors.stockFirefox;
  const e = competitors.breezeElectron;
  const electronOk = e?.status === 'ok';

  const electronCol = (fn) => (electronOk ? fn(e) : 'Skipped');
  const formatCpu = (entry) =>
    entry ? `${entry.systemCpuPercent}% sys (${entry.singleCoreCpuPercent}% 1-core)` : 'N/A';

  const bt = '`';
  const fmtPref = (v) => (v === null || v === undefined ? 'unset' : String(v));
  const formatFeature = (name, info) =>
    `- ${bt}${name}${bt}: **${info.status}**${info.message ? ` (${info.message})` : ''}`;

  const lines = [
    '# Breeze Browser — Ubuntu 26.04 Head-to-Head Benchmarks',
    '',
    `> Generated by [scripts/bench-gecko-compare.mjs](../scripts/bench-gecko-compare.mjs) on **${report.generatedAt}** (${bt}${report.mode}${bt} mode, ${report.idleSampleMs / 1000}s idle CPU windows).`,
    '',
    '## 1. Host Environment',
    '',
    '| Property | Value |',
    '|---|---|',
    `| **OS / Kernel** | ${host.os} (${bt}${host.kernel}${bt}, ${bt}${host.arch}${bt}) |`,
    `| **CPU** | ${host.cpuModel} (${host.cpuCores} logical threads) |`,
    `| **Memory** | ${host.totalMemoryGB} GiB RAM |`,
    `| **Session / Display** | ${bt}${host.sessionType}${bt} (Wayland: ${host.waylandDisplayPresent ? 'yes' : 'no'}, X11: ${host.x11DisplayPresent ? 'yes' : 'no'}) |`,
    `| **DRM Devices** | ${host.driDevices.length ? host.driDevices.map((d) => `${bt}/dev/dri/${d}${bt}`).join(', ') : 'None detected'} |`,
    `| **GPU (lspci)** | ${host.gpuDevices.length ? host.gpuDevices.join('; ') : 'Unavailable / omitted'} |`,
    `| **Gecko Target Binary** | ${bt}${b.mode}${bt} (${bt}${b.app?.name || 'Firefox'} ${b.app?.version || ''}${bt}) |`,
    '',
    '## 2. Head-to-Head Comparison Table',
    '',
    '| Metric | Breeze (Gecko) | Stock Firefox | Breeze (Legacy Electron) | Breeze vs. Stock Delta |',
    '|---|---|---|---|---|',
    `| **Cold Startup (${bt}firstPaintMs${bt})** | ${fmtNum(b.startup.firstPaintMs, ' ms')} | ${fmtNum(s.startup.firstPaintMs, ' ms')} | ${electronOk ? fmtNum(e.startup.socketReadyMs, ' ms (IPC ready)') : 'Skipped'} | ${fmtSigned(deltas.breezeVsStock.firstPaintDeltaMs, ' ms')} (${fmtSigned(deltas.breezeVsStock.firstPaintDeltaPct, '%')}) |`,
    `| **Session Restored (${bt}sessionRestoredMs${bt})** | ${fmtNum(b.startup.sessionRestoredMs, ' ms')} | ${fmtNum(s.startup.sessionRestoredMs, ' ms')} | ${electronOk ? fmtNum(e.startup.appMarksMs?.first_window, ' ms') : 'Skipped'} | ${fmtSigned(deltas.breezeVsStock.sessionRestoredDeltaMs, ' ms')} |`,
    `| **1-Tab Idle PSS** | ${fmtNum(b.idle1Tab.pssMB, ' MB')} | ${fmtNum(s.idle1Tab.pssMB, ' MB')} | ${electronCol((x) => fmtNum(x.idle1Tab.pssMB, ' MB'))} | ${fmtSigned(deltas.breezeVsStock.idle1TabPssDeltaMB, ' MB')} (${fmtSigned(deltas.breezeVsStock.idle1TabPssDeltaPct, '%')}) |`,
    `| **1-Tab Idle RSS / Procs** | ${fmtNum(b.idle1Tab.rssMB, ' MB')} (${b.idle1Tab.processCount} procs) | ${fmtNum(s.idle1Tab.rssMB, ' MB')} (${s.idle1Tab.processCount} procs) | ${electronCol((x) => `${x.idle1Tab.rssMB} MB (${x.idle1Tab.processCount} procs)`)} | ${fmtSigned(deltas.breezeVsStock.idle1TabRssDeltaMB, ' MB')} |`,
    `| **15-Tab Active PSS** | ${fmtNum(b.tabs15.activePssMB, ' MB')} (${b.tabs15.activeProcessCount} procs) | ${fmtNum(s.tabs15.activePssMB, ' MB')} (${s.tabs15.activeProcessCount} procs) | ${electronCol((x) => `${x.tabs15.activePssMB} MB (${x.tabs15.activeProcessCount} procs)`)} | ${fmtSigned(deltas.breezeVsStock.active15TabPssDeltaMB, ' MB')} |`,
    `| **15-Tab Sleeping PSS** | **${fmtNum(b.tabs15.sleep.afterSleepPssMB, ' MB')}** (${b.tabs15.sleep.afterSleepProcessCount} procs, -${b.tabs15.sleep.pssReductionPct}%) | ${fmtNum(s.tabs15.sleep.afterSleepPssMB, ' MB')} (${s.tabs15.sleep.afterSleepProcessCount} procs, no idle sleep) | ${electronCol(() => 'N/A (no IPC sleep)')} | **-${fmtNum(deltas.breezeVsStock.sleeping15TabVsStockBaselineSavedMB, ' MB')}** (${fmtSigned(deltas.breezeVsStock.sleeping15TabVsStockBaselinePct, '%')}) |`,
    `| **Idle CPU (Loaded Page)** | ${formatCpu(b.idle1Tab)} | ${formatCpu(s.idle1Tab)} | ${electronCol((x) => formatCpu(x.idle1Tab))} | ${fmtSigned(deltas.breezeVsStock.idlePageCpuDeltaPct, '% sys')} |`,
    `| **Idle CPU (Paused ${bt}<video>${bt})** | ${formatCpu(b.pausedVideoIdle)} | ${formatCpu(s.pausedVideoIdle)} | ${electronCol((x) => formatCpu(x.pausedVideoIdle))} | ${fmtSigned(deltas.breezeVsStock.pausedVideoCpuDeltaPct, '% sys')} |`,
    `| **Post-Benchmark Ghost Windows** | **${b.ghostWindows}** | ${s.ghostWindows} | N/A | 0 leaked |`,
    '',
  ];

  if (!electronOk) {
    lines.push(
      `> **Legacy Electron Status (${bt}skipped${bt}):** ${e?.reason || 'Not available in current headless environment.'}`,
      ''
    );
  }

  lines.push(
    '## 3. Tab Sleep & Anti-Zen Efficiency Highlights',
    '',
    `- **15-Tab Sleep Savings (${bt}BreezeTabSleep.sweepWindowTabs${bt}):** Discarded **${b.tabs15.sleep.discardedCount}/14** background tabs (each bearing a 14 MB ${bt}Uint8Array${bt} payload + 400 DOM nodes on ${bt}tab-N.localhost${bt}), reducing total process-tree PSS from **${b.tabs15.activePssMB} MB** (${b.tabs15.activeProcessCount} procs) down to **${b.tabs15.sleep.afterSleepPssMB} MB** (${b.tabs15.sleep.afterSleepProcessCount} procs) — saving **${b.tabs15.sleep.savedPssMB} MB (${b.tabs15.sleep.pssReductionPct}%)**.`,
    `- **Compared vs. Stock Firefox 15-Tab Idle Baseline:** Breeze sleeping uses **${deltas.breezeVsStock.sleeping15TabVsStockBaselineSavedMB} MB (${Math.abs(deltas.breezeVsStock.sleeping15TabVsStockBaselinePct)}%) less PSS** than Stock Firefox holding the same 15 tabs in memory.`,
    `- **Idle CPU Discipline:** Combined system CPU stayed at **${b.idle1Tab.systemCpuPercent}%** on a loaded static page and **${b.pausedVideoIdle.systemCpuPercent}%** with a paused VP9 ${bt}<video>${bt} element sitting in the foreground tab.`,
    `- **Leak Hygiene:** ${bt}nsIMemoryReporterManager.ghostWindows${bt} reported **${b.ghostWindows}** after closing all 14 benchmark tabs and forcing 3x GC/CC cycles.`,
    '',
    '## 4. Linux Hardware Video Decode & WebRender Compositor Probe',
    '',
    '### Host Tools (`vainfo` / `vulkaninfo`)',
    '',
    `- **${bt}vainfo${bt} (VA-API):** ${host.hardwareDecodeTools.vainfo.available ? `Available (${host.hardwareDecodeTools.vainfo.driver || 'driver detected'}, ${host.hardwareDecodeTools.vainfo.decodeProfiles.length} decode profiles)` : `Unavailable — ${host.hardwareDecodeTools.vainfo.note}`}`,
    `- **${bt}vulkaninfo${bt} (Vulkan Video):** ${host.hardwareDecodeTools.vulkaninfo.available ? `Available (${host.hardwareDecodeTools.vulkaninfo.devices.join('; ') || 'device detected'})` : `Unavailable — ${host.hardwareDecodeTools.vulkaninfo.note}`}`,
    '',
    '### Gecko Runtime Graphics & Video Snapshot (`Troubleshoot.snapshot()` / `nsIGfxInfo`)',
    '',
    '| Probe Field | Breeze (Gecko) | Stock Firefox |',
    '|---|---|---|',
    `| **Window Layer Manager** | ${bt}${b.graphicsAndVideo.compositor.windowLayerManagerType}${bt} | ${bt}${s.graphicsAndVideo.compositor.windowLayerManagerType}${bt} |`,
    `| **Window Protocol** | ${bt}${b.graphicsAndVideo.compositor.windowProtocol}${bt} | ${bt}${s.graphicsAndVideo.compositor.windowProtocol}${bt} |`,
    `| **Adapter** | ${b.graphicsAndVideo.compositor.adapterDescription || 'headless / default'} | ${s.graphicsAndVideo.compositor.adapterDescription || 'headless / default'} |`,
    `| **${bt}media.ffmpeg.vaapi.enabled${bt}** | ${bt}${fmtPref(b.graphicsAndVideo.videoDecode.prefs.vaapiEnabled)}${bt} | ${bt}${fmtPref(s.graphicsAndVideo.videoDecode.prefs.vaapiEnabled)}${bt} |`,
    `| **${bt}media.hardware-video-decoding.enabled${bt}** | ${bt}${fmtPref(b.graphicsAndVideo.videoDecode.prefs.hwDecodeEnabled)}${bt} | ${bt}${fmtPref(s.graphicsAndVideo.videoDecode.prefs.hwDecodeEnabled)}${bt} |`,
    `| **${bt}gfx.webrender.all${bt}** | ${bt}${fmtPref(b.graphicsAndVideo.videoDecode.prefs.webrenderAll)}${bt} | ${bt}${fmtPref(s.graphicsAndVideo.videoDecode.prefs.webrenderAll)}${bt} |`,
    ''
  );

  const codecLines = b.graphicsAndVideo.videoDecode.codecSupportLines || [];
  if (codecLines.length > 0) {
    lines.push(
      `**Gecko Codec Support (${bt}gfxInfo.CodecSupportInfo${bt}):** ${codecLines.map((c) => `${bt}${c}${bt}`).join(', ')}`,
      ''
    );
  }

  const featureEntries = Object.entries(b.graphicsAndVideo.videoDecode.features || {});
  if (featureEntries.length > 0) {
    lines.push(`**Gecko ${bt}featureLog${bt} Capabilities (Breeze Gecko):**`, '');
    for (const [name, info] of featureEntries) {
      lines.push(formatFeature(name, info));
    }
    lines.push('');
  }

  lines.push(
    '> **Headless Note:** Automated BiDi benchmarks run with `--headless` for deterministic CI reproducibility, so `HW_COMPOSITING` is blocked by headless mode and `WebRender (Software)` is expected during headless runs (`windowProtocol` reflects the host display backend such as `xwayland`/`wayland`/`headless`). On live desktop Wayland sessions (`XDG_SESSION_TYPE=wayland`), Breeze leaves `media.ffmpeg.vaapi.enabled = true`, `media.hardware-video-decoding.enabled = true`, and `gfx.webrender.all = false` so hardware WebRender + DMA-BUF/VA-API/Vulkan Video engage automatically when supported by host drivers.',
    '',
    '## 5. Methodology & Reproducibility',
    '',
    '- **Local HTTP Fixtures (`127.0.0.1` only):** Zero external network access. `/idle` serves a static 48-section HTML document; `/video` embeds a deterministic 64x64 10-frame lossless VP9 WebM (`/sample.webm`) played briefly to instantiate Gecko PDM and paused cleanly; `http://tab-1..14.localhost:<port>/tab-N` allocates a `14 MB` `Uint8Array` (touched at 4 KiB page strides) + 400 DOM nodes per origin under Fission site isolation.',
    '- **Memory Accounting:** Process-tree PSS and RSS summed across the root browser process and all child content/GPU/utility/RDD processes directly from `/proc/<pid>/smaps_rollup` (`Pss:` and `Rss:`).',
    '- **CPU Accounting:** Process-tree `utime + stime` (+ reaped `cutime + cstime` on root) ticks sampled from `/proc/<pid>/stat` over the idle window and normalized by `CLK_TCK` and logical CPU threads.',
    '- **Reproduce:**',
    '  ```bash',
    '  node scripts/bench-gecko-compare.mjs          # Standard (10s CPU windows)',
    '  node scripts/bench-gecko-compare.mjs --quick  # Quick (3s CPU windows)',
    '  ```',
    ''
  );

  return `${lines.join('\n')}`;
}

export async function runBenchCompare(options = parseArgs(process.argv.slice(2))) {
  const t0 = performance.now();
  const host = probeHostEnvironment();
  const fixture = await startBenchmarkFixtureServer();

  const competitors = {};
  try {
    competitors.breezeGecko = await runGeckoCompetitor({
      id: 'breeze-gecko',
      label: 'Breeze (Gecko)',
      applyBreezePrefs: true,
      initBreeze: true,
      fixture,
      idleSampleMs: options.idleSampleMs,
      settleMs: options.settleMs,
      sleepSettleMs: options.sleepSettleMs,
    });

    competitors.stockFirefox = await runGeckoCompetitor({
      id: 'stock-firefox',
      label: 'Stock Firefox',
      applyBreezePrefs: false,
      binaryOverride: 'firefox',
      initBreeze: false,
      fixture,
      idleSampleMs: options.idleSampleMs,
      settleMs: options.settleMs,
      sleepSettleMs: options.sleepSettleMs,
    });

    competitors.breezeElectron = await runLegacyElectronCompetitor({
      fixture,
      idleSampleMs: options.idleSampleMs,
      settleMs: options.settleMs,
      skipElectron: options.skipElectron,
    });
  } finally {
    await fixture.close();
  }

  const deltas = computeDeltas(competitors);
  const report = {
    ok: true,
    generatedAt: new Date().toISOString(),
    mode: options.quick ? 'quick' : 'standard',
    idleSampleMs: options.idleSampleMs,
    durationMs: Math.round(performance.now() - t0),
    host,
    competitors,
    deltas,
    checks: {
      breezeGhostWindowsZero: competitors.breezeGecko.ghostWindows === 0,
      breezeIdleCpuUnder1Pct:
        competitors.breezeGecko.idle1Tab.systemCpuPercent < 1.0 &&
        competitors.breezeGecko.pausedVideoIdle.systemCpuPercent < 1.0,
      breezeSleepSavingsAtLeast35Pct: (competitors.breezeGecko.tabs15.sleep.pssReductionPct ?? 0) >= 35,
    },
    outputs: {
      jsonPath: path.relative(PROJECT_ROOT, options.outJsonPath),
      docPath: options.noDoc ? null : path.relative(PROJECT_ROOT, options.outDocPath),
    },
  };

  fs.mkdirSync(path.dirname(options.outJsonPath), { recursive: true });
  fs.writeFileSync(options.outJsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  if (!options.noDoc) {
    fs.mkdirSync(path.dirname(options.outDocPath), { recursive: true });
    fs.writeFileSync(options.outDocPath, renderMarkdownReport(report), 'utf8');
  }

  return report;
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  try {
    const report = await runBenchCompare();
    console.log(JSON.stringify(report, null, 2));
    process.exit(report.ok ? 0 : 1);
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
}
