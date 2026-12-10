#!/usr/bin/env node
/**
 * Unified Six-Layer Autonomous Agent Verification Runner (`npm run verify:gecko`)
 *
 * Usage:
 *   node scripts/verify-all-gecko.mjs               # Runs Layers 0..5
 *   node scripts/verify-all-gecko.mjs --layers=0,1  # Runs selected layers only
 */

import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_ROOT } from './lib/breeze-prefs-parser.mjs';
import { runStaticAudit } from './audit-anti-zen.mjs';
import { runLayer1 } from './verify-layer1-unit.mjs';
import { runLayer2 } from './verify-layer2-chrome.mjs';
import { runLayer3 } from './verify-layer3-e2e-visual.mjs';
import { runLayer4 } from './verify-perf-gecko.mjs';
import { runLayer5 } from './verify-layer5-compliance.mjs';

const RUNNERS = new Map([
  [0, () => Promise.resolve(runStaticAudit())],
  [1, runLayer1],
  [2, runLayer2],
  [3, runLayer3],
  [4, runLayer4],
  [5, runLayer5],
]);

const layersArg = process.argv.find((a) => a.startsWith('--layers='));
const selected = layersArg
  ? layersArg
      .slice('--layers='.length)
      .split(',')
      .map((s) => Number.parseInt(s.trim(), 10))
      .filter((n) => RUNNERS.has(n))
  : [0, 1, 2, 3, 4, 5];

const t0 = performance.now();
const results = [];

for (const layerNum of selected) {
  const fn = RUNNERS.get(layerNum);
  console.log(`\n=== Running Layer ${layerNum} ===`);
  const res = await fn();
  results.push(res);
  const badge = res.ok ? 'PASS' : 'FAIL';
  console.log(`[Layer ${layerNum}] ${badge} — ${res.name} (${res.durationMs} ms)`);
  if (!res.ok) {
    const failed = (res.issues || []).concat((res.checks || []).filter((c) => !c.ok));
    console.error(JSON.stringify(failed, null, 2));
  }
}

const summary = {
  ok: results.every((r) => r.ok),
  totalDurationMs: Math.round(performance.now() - t0),
  layersRun: selected,
  layers: results,
};

const outDir = path.join(PROJECT_ROOT, 'build', 'verify-gecko');
fs.mkdirSync(outDir, { recursive: true });
const summaryPath = path.join(outDir, 'summary.json');
fs.writeFileSync(summaryPath, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');

console.log(`\n=== Breeze 6-Layer Verification: ${summary.ok ? 'ALL PASSED' : 'FAILED'} (${summary.totalDurationMs} ms) ===`);
console.log(`Summary written to ${path.relative(PROJECT_ROOT, summaryPath)}`);
process.exit(summary.ok ? 0 : 1);
