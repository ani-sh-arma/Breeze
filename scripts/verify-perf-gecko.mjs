#!/usr/bin/env node
/**
 * Layer 4 — Performance, Memory, Tab-Sleep Savings & Ghost-Window Gate (25-50s)
 *
 * Runs head-to-head measurement on the host:
 *  1. Stock Firefox baseline: startup firstPaint, 1-tab idle PSS/RSS, idle CPU%.
 *  2. Breeze (built binary or Breeze Anti-Zen prefs):
 *     - Startup firstPaint vs Stock baseline.
 *     - 1-tab idle PSS <= Stock + 25 MB.
 *     - Idle CPU: total-system CPU < 1.0% AND single-core CPU <= max(stock + 1.0%, 4.0%)
 *       (immediately catches Zen-style looping chrome animations which burn 12%-80% single-core).
 *     - Multi-tab sleep test: open 13 memory-bearing fixture tabs -> discard 12 background tabs
 *       via native `gBrowser.discardBrowser(tab, true)` -> assert >= 35% PSS reduction!
 *     - Ghost windows == 0 after forced GC/CC.
 * Saves baseline report to `build/verify-gecko/perf-baseline.json`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROJECT_ROOT } from './lib/breeze-prefs-parser.mjs';
import { launchGeckoBiDi } from './lib/gecko-bidi.mjs';

const CPU_COUNT = Math.max(1, os.cpus().length);

function startHeavyFixtureServer() {
  const server = http.createServer((req, res) => {
    const id = (req.url || '/0').slice(1);
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    // Realistic ~12 MB JS heap + DOM per tab (typical modern SPA tab) to measure real discard reclamation
    res.end(`<!doctype html><html><head><title>Tab ${id}</title></head><body>
      <h1>Breeze Memory Fixture ${id}</h1>
      <div id="grid"></div>
      <script>
        window.__payload = new Uint8Array(12 * 1024 * 1024);
        for (let i = 0; i < window.__payload.length; i += 4096) window.__payload[i] = (i & 255);
        const frag = document.createDocumentFragment();
        for (let i = 0; i < 400; i++) {
          const d = document.createElement('div');
          d.textContent = 'row-' + i + '-' + ${JSON.stringify(id)};
          frag.appendChild(d);
        }
        document.getElementById('grid').appendChild(frag);
      </script>
    </body></html>`);
  });

  return new Promise((resolve) => {
    server.listen(0, '0.0.0.0', () => {
      resolve({
        port: server.address().port,
        url: `http://127.0.0.1:${server.address().port}`,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

async function getStartupMetrics(gecko) {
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

export async function runLayer4() {
  const t0 = performance.now();
  const checks = [];
  const fixture = await startHeavyFixtureServer();
  const reportData = { hostCpuCount: CPU_COUNT };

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

  try {
    // 1. Stock Firefox Baseline
    const stock = await launchGeckoBiDi({
      name: 'layer4-stock',
      applyBreezePrefs: false,
      binaryOverride: 'firefox',
    });
    try {
      await stock.navigate(stock.contentContext, `${fixture.url}/idle`);
      await new Promise((r) => setTimeout(r, 2000));
      const startup = await getStartupMetrics(stock);
      const idleCpu = await stock.sampleCpu(4000);
      reportData.stockBaseline = {
        app: stock.appInfo,
        startup,
        idle1TabPssMB: idleCpu.pssMB,
        idle1TabRssMB: idleCpu.rssMB,
        processCount: idleCpu.processCount,
        idleSingleCoreCpuPercent: idleCpu.cpuPercent,
        idleSystemCpuPercent: Math.round((idleCpu.cpuPercent / CPU_COUNT) * 100) / 100,
      };
    } finally {
      await stock.close();
    }

    // 2. Breeze Measurement
    const breeze = await launchGeckoBiDi({ name: 'layer4-breeze', applyBreezePrefs: true });
    try {
      await breeze.navigate(breeze.contentContext, `${fixture.url}/idle`);
      await new Promise((r) => setTimeout(r, 2000));
      const startup = await getStartupMetrics(breeze);
      const idleCpu = await breeze.sampleCpu(4000);
      const systemCpuPct = Math.round((idleCpu.cpuPercent / CPU_COUNT) * 100) / 100;

      reportData.breeze = {
        mode: breeze.mode,
        app: breeze.appInfo,
        startup,
        idle1TabPssMB: idleCpu.pssMB,
        idle1TabRssMB: idleCpu.rssMB,
        processCount: idleCpu.processCount,
        idleSingleCoreCpuPercent: idleCpu.cpuPercent,
        idleSystemCpuPercent: systemCpuPct,
      };

      await runCheck('Breeze 1-tab idle PSS <= Stock Firefox + 25 MB', () => {
        const diff = Math.round((idleCpu.pssMB - reportData.stockBaseline.idle1TabPssMB) * 10) / 10;
        assert.ok(
          idleCpu.pssMB <= reportData.stockBaseline.idle1TabPssMB + 25,
          `Breeze 1-tab PSS (${idleCpu.pssMB} MB) exceeded Stock (${reportData.stockBaseline.idle1TabPssMB} MB) + 25 MB`
        );
        return { breezePssMB: idleCpu.pssMB, stockPssMB: reportData.stockBaseline.idle1TabPssMB, deltaMB: diff };
      });

      await runCheck('Breeze idle CPU burn < 1.0% total-system & within Anti-Zen single-core ceiling', () => {
        const singleCoreCap = Math.max(reportData.stockBaseline.idleSingleCoreCpuPercent + 1.0, 4.0);
        assert.ok(
          systemCpuPct < 1.0 && idleCpu.cpuPercent <= singleCoreCap,
          `Idle CPU exceeded ceiling (system=${systemCpuPct}%, singleCore=${idleCpu.cpuPercent}%, cap=${singleCoreCap}%)`
        );
        return {
          systemCpuPct,
          singleCoreCpuPct: idleCpu.cpuPercent,
          stockSingleCoreCpuPct: reportData.stockBaseline.idleSingleCoreCpuPercent,
        };
      });

      await runCheck('Multi-tab sleep via gBrowser.discardBrowser reduces PSS by >= 35%', async () => {
        // Open 12 additional tabs (13 total) on distinct loopback IPs so Fission isolates each tab realistically
        const basePort = fixture.port;
        await breeze.chromeEval(`(async () => {
          const tabs = [];
          for (let i = 1; i <= 12; i++) {
            const url = "http://127.0.0." + (i + 1) + ":${basePort}/tab-" + i;
            const tab = gBrowser.addTrustedTab(url, { inBackground: false });
            tabs.push(tab);
            await new Promise((r) => setTimeout(r, 250));
          }
          window.__breezeBenchTabs = tabs;
          return tabs.length;
        })()`, { awaitPromise: true });

        await new Promise((r) => setTimeout(r, 1500));
        const activeTabs = breeze.getMetrics();

        // Switch back to tab 0 and discard all 12 background tabs
        await breeze.chromeEval(`(async () => {
          gBrowser.selectedTab = gBrowser.tabs[0];
          for (const tab of window.__breezeBenchTabs || []) {
            gBrowser.discardBrowser(tab, true);
          }
          for (let i = 0; i < 3; i++) {
            Cu.forceGC();
            Cu.forceCC();
            await new Promise((r) => setTimeout(r, 200));
          }
          return true;
        })()`, { awaitPromise: true });

        await new Promise((r) => setTimeout(r, 1800));
        const afterSleep = breeze.getMetrics();
        const savedMB = Math.round((activeTabs.totalPssMB - afterSleep.totalPssMB) * 10) / 10;
        const reductionPct = Math.round(((savedMB / activeTabs.totalPssMB) * 100) * 10) / 10;

        reportData.breeze.multiTabSleep = {
          tabCount: 13,
          discardedCount: 12,
          activeTabsPssMB: activeTabs.totalPssMB,
          activeTabsProcs: activeTabs.processCount,
          afterSleepPssMB: afterSleep.totalPssMB,
          afterSleepProcs: afterSleep.processCount,
          savedMB,
          reductionPct,
        };

        assert.ok(
          reductionPct >= 35,
          `Tab sleep PSS reduction (${reductionPct}%) was below 35% gate (before=${activeTabs.totalPssMB} MB, after=${afterSleep.totalPssMB} MB)`
        );
        return reportData.breeze.multiTabSleep;
      });

      await runCheck('Post-benchmark ghost window count === 0', async () => {
        const ghost = await breeze.chromeEval(`(() => {
          Cu.forceGC();
          Cu.forceCC();
          return Cc["@mozilla.org/memory-reporter-manager;1"].getService(Ci.nsIMemoryReporterManager).ghostWindows;
        })()`);
        reportData.breeze.ghostWindows = ghost;
        assert.equal(ghost, 0, `Expected 0 ghost windows, found ${ghost}`);
        return { ghostWindows: ghost };
      });
    } finally {
      await breeze.close();
    }
  } finally {
    await fixture.close();
  }

  const outDir = path.join(PROJECT_ROOT, 'build', 'verify-gecko');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'perf-baseline.json'), `${JSON.stringify(reportData, null, 2)}\n`, 'utf8');

  return {
    layer: 4,
    name: 'Performance, Memory, Tab-Sleep & Ghost-Window Gate',
    ok: checks.every((c) => c.ok),
    durationMs: Math.round(performance.now() - t0),
    baselineFile: 'build/verify-gecko/perf-baseline.json',
    metrics: reportData,
    checks,
  };
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  const report = await runLayer4();
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.ok ? 0 : 1);
}
