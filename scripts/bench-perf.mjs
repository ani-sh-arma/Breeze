#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_DIR = path.resolve(__dirname, '..');

function rpc(sockPath, cmd) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection(sockPath, () => {
      sock.write(`${JSON.stringify(cmd)}\n`);
    });
    let buf = '';
    sock.on('data', (d) => {
      buf += d.toString('utf8');
      const idx = buf.indexOf('\n');
      if (idx >= 0) {
        sock.end();
        resolve(JSON.parse(buf.slice(0, idx)));
      }
    });
    sock.on('error', reject);
  });
}

async function waitForFile(p, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(p)) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out waiting for ${p}`);
}

const server = http.createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end('<!doctype html><html><head><title>Bench Page</title></head><body><h1>Bench</h1><p>Breeze performance benchmark page</p></body></html>');
});

await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'breeze-bench-'));
const sockPath = path.join(dataDir, 'breeze-browser-bench', 'bench.sock');
const electronBin = path.join(PROJECT_DIR, 'node_modules', '.bin', 'electron');

const t0 = performance.now();
const child = spawn(electronBin, [PROJECT_DIR, '--no-sandbox', '--ozone-platform=headless', '--disable-gpu'], {
  env: {
    ...process.env,
    XDG_DATA_HOME: dataDir,
    BREEZE_PROBE: 'bench',
    BREEZE_NO_SANDBOX: '1',
  },
  stdio: ['ignore', 'ignore', 'ignore'],
});

try {
  await waitForFile(sockPath);
  const socketReadyMs = Math.round(performance.now() - t0);
  await new Promise((r) => setTimeout(r, 400));

  const baseline = (await rpc(sockPath, { cmd: 'metrics' })).metrics;

  const tSuite = performance.now();
  const openedIds = [];
  for (let i = 0; i < 8; i++) {
    const r = await rpc(sockPath, {
      cmd: 'open',
      url: `http://127.0.0.1:${port}/tab-${i}`,
      foreground: i === 0,
    });
    openedIds.push(r.id);
    await rpc(sockPath, { cmd: 'wait', id: r.id });
  }
  const open8TabsMs = Math.round(performance.now() - tSuite);

  const tSwitch = performance.now();
  for (const id of openedIds) {
    await rpc(sockPath, { cmd: 'action', name: 'tab:select', payload: { id } });
  }
  const switch8TabsMs = Math.round((performance.now() - tSwitch) * 10) / 10;

  const tSwitcher = performance.now();
  for (let i = 0; i < 4; i++) {
    await rpc(sockPath, { cmd: 'action', name: 'command:run', payload: { id: 'tabs.recentSwitcher' } });
  }
  await rpc(sockPath, { cmd: 'action', name: 'switcher:select' });
  const switcherCycleMs = Math.round((performance.now() - tSwitcher) * 10) / 10;

  await new Promise((r) => setTimeout(r, 500));
  const loaded = (await rpc(sockPath, { cmd: 'metrics' })).metrics;

  const summary = {
    coldStartSocketMs: socketReadyMs,
    appMarksMs: loaded.marksMs,
    baselineWorkingSetMB: baseline.totalWorkingSetMB,
    baselineProcesses: baseline.processCount,
    openAndLoad8TabsMs: open8TabsMs,
    switch8TabsTotalMs: switch8TabsMs,
    avgTabSwitchMs: Math.round((switch8TabsMs / openedIds.length) * 100) / 100,
    switcher4StepMs: switcherCycleMs,
    loadedWorkingSetMB: loaded.totalWorkingSetMB,
    loadedProcesses: loaded.processCount,
    totalCpuPercent: loaded.totalCpuPercent,
    mainEventLoopP95Ms: loaded.eventLoop.p95Ms,
    mainEventLoopMaxMs: loaded.eventLoop.maxMs,
    processes: loaded.processes,
  };

  const outPath = path.join(os.tmpdir(), 'breeze-perf-report.json');
  fs.writeFileSync(outPath, JSON.stringify(summary, null, 2));

  console.log('\nBreeze Browser Performance & Resource Report');
  console.log('==========================================');
  console.log(`Cold startup to bench IPC : ${summary.coldStartSocketMs} ms`);
  console.log(`Baseline RAM (${summary.baselineProcesses} procs)   : ${summary.baselineWorkingSetMB} MB`);
  console.log(`Loaded 8 tabs RAM (${summary.loadedProcesses} prcs): ${summary.loadedWorkingSetMB} MB`);
  console.log(`Open + load 8 tabs        : ${summary.openAndLoad8TabsMs} ms`);
  console.log(`Avg tab switch latency    : ${summary.avgTabSwitchMs} ms`);
  console.log(`Ctrl+Tab 4-step cycle     : ${summary.switcher4StepMs} ms`);
  console.log(`Event loop p95 / max      : ${summary.mainEventLoopP95Ms} / ${summary.mainEventLoopMaxMs} ms`);
  console.log(`CPU utilisation sample    : ${summary.totalCpuPercent}%`);
  console.log(`Full JSON saved to        : ${outPath}\n`);

  await rpc(sockPath, { cmd: 'quit' });
} finally {
  server.close();
  setTimeout(() => {
    try { child.kill('SIGKILL'); } catch {}
  }, 1500);
}
