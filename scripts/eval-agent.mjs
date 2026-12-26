#!/usr/bin/env node
/**
 * Unified Breeze Autonomous Evaluation Agent Runner (`npm run eval:agent`)
 *
 * Orchestrates the Next-Gen Evaluation Framework strictly sequentially
 * (never launches two Gecko instances concurrently):
 *   1. scripts/audit-anti-zen.mjs                  (Layer 0: Anti-Zen & Security)
 *   2. scripts/eval-ff-contracts.mjs               (FF 162 API/Pref/CSS Contract Guard)
 *   3. scripts/eval-dom-xray.mjs                   (Fresh-Eyes + Chrome DOM X-Ray)
 *   4. scripts/eval-human-motion-and-roundtrip.mjs (60 Hz Motion, Guards & Restart Roundtrip)
 *
 * Usage:
 *   node scripts/eval-agent.mjs [--scope=fast|motion|full]
 *
 * Outputs:
 *   - build/verify-gecko/agent-scorecard.json
 *   - build/verify-gecko/eval-history.jsonl (appended 1-line trend record)
 *   - Concise JSON scorecard to stdout
 *
 * Exit code: 0 on PASS, 1 on FAIL.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeVerificationReceipt, RECEIPT_PATH } from './eval-impact-router.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(PROJECT_ROOT, 'build', 'verify-gecko');
const SCORECARD_PATH = path.join(OUT_DIR, 'agent-scorecard.json');
const HISTORY_PATH = path.join(OUT_DIR, 'eval-history.jsonl');

const SUITE_DEFS = {
  layer0: {
    id: 'layer0',
    label: 'Layer 0 Anti-Zen & Security Audit',
    script: 'scripts/audit-anti-zen.mjs',
    timeoutMs: 60_000,
  },
  contracts: {
    id: 'contracts',
    label: 'FF 162 API/Pref/CSS Contract Guard',
    script: 'scripts/eval-ff-contracts.mjs',
    timeoutMs: 120_000,
  },
  xray: {
    id: 'xray',
    label: 'Fresh-Eyes & Chrome DOM X-Ray',
    script: 'scripts/eval-dom-xray.mjs',
    timeoutMs: 240_000,
  },
  motion: {
    id: 'motion',
    label: '60 Hz Motion, Guards & Process-Restart Roundtrip',
    script: 'scripts/eval-human-motion-and-roundtrip.mjs',
    timeoutMs: 300_000,
  },
  a11y: {
    id: 'a11y',
    label: 'A11y, Focus Trap, Keyset & Reduced-Motion Audit',
    script: 'scripts/eval-a11y-keys.mjs',
    timeoutMs: 180_000,
  },
  stateFuzz: {
    id: 'stateFuzz',
    label: 'Pairwise Config Matrix & Shrinking State-Machine Fuzzer',
    script: 'scripts/eval-state-fuzz.mjs',
    timeoutMs: 240_000,
  },
  dailyDriver: {
    id: 'dailyDriver',
    label: 'Daily-Driver E2E (.xpi, Curtain, about:breeze, Dusk, LinkPeek, Multi-Window)',
    script: 'scripts/eval-daily-driver.mjs',
    timeoutMs: 300_000,
  },
  cssHealth: {
    id: 'cssHealth',
    label: 'Live CSSOM Anti-Zen & InspectorUtils Cascade Health',
    script: 'scripts/eval-css-health.mjs',
    timeoutMs: 180_000,
  },
  compositor: {
    id: 'compositor',
    label: 'Compositor Zero-Idle-Repaint, Scroll Frame-Pacing & Soak',
    script: 'scripts/eval-compositor.mjs',
    timeoutMs: 240_000,
  },
  visual: {
    id: 'visual',
    label: 'Visual Baseline SSIM, Structural Layout Diff & Set-of-Marks Capture',
    script: 'scripts/eval-visual-som.mjs',
    timeoutMs: 240_000,
  },
  mutate: {
    id: 'mutate',
    label: 'Chrome Mutation Testing (10-Mutant Kill Score)',
    script: 'scripts/eval-mutate.mjs',
    timeoutMs: 120_000,
  },
};

const SCOPES = {
  fast: ['layer0', 'contracts', 'xray'],
  motion: ['motion'],
  full: ['layer0', 'contracts', 'xray', 'motion'],
  fuzz: ['stateFuzz', 'a11y'],
  daily: ['dailyDriver', 'a11y'],
  visual: ['visual', 'cssHealth'],
  deep: [
    'layer0',
    'contracts',
    'xray',
    'motion',
    'a11y',
    'stateFuzz',
    'dailyDriver',
    'cssHealth',
    'compositor',
    'visual',
    'mutate',
  ],
};

function parseScopeArg(argv) {
  let scope = 'full';
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--scope=')) {
      scope = arg.slice('--scope='.length).trim().toLowerCase();
    } else if (arg === '--scope' && i + 1 < argv.length) {
      scope = argv[++i].trim().toLowerCase();
    }
  }
  if (!Object.hasOwn(SCOPES, scope)) {
    throw new Error(
      `Invalid --scope="${scope}". Expected one of: ${Object.keys(SCOPES).join(', ')}.`
    );
  }
  return scope;
}

function tryParseJson(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    // Fallback when non-JSON log lines wrap a JSON payload.
    const firstBrace = trimmed.indexOf('{');
    const lastBrace = trimmed.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      try {
        return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function runSuite(suiteDef, tmpDir) {
  const scriptPath = path.join(PROJECT_ROOT, suiteDef.script);
  const tmpJson = path.join(tmpDir, `${suiteDef.id}.json`);
  const t0 = performance.now();

  if (!fs.existsSync(scriptPath)) {
    return {
      id: suiteDef.id,
      label: suiteDef.label,
      script: suiteDef.script,
      ok: false,
      exitCode: null,
      signal: null,
      durationMs: Math.round(performance.now() - t0),
      source: 'missing',
      data: { ok: false, error: `Script not found: ${suiteDef.script}` },
      stderrTail: '',
    };
  }

  const proc = spawnSync(
    process.execPath,
    [scriptPath, `--json-out=${tmpJson}`],
    {
      cwd: PROJECT_ROOT,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      timeout: suiteDef.timeoutMs,
      env: { ...process.env },
    }
  );

  const durationMs = Math.round(performance.now() - t0);
  let data = null;
  let source = 'none';

  if (fs.existsSync(tmpJson)) {
    try {
      const fileText = fs.readFileSync(tmpJson, 'utf8');
      data = tryParseJson(fileText);
      if (data) source = 'json-out';
    } catch {
      // Fall through to stdout parsing.
    }
  }

  if (!data) {
    data = tryParseJson(proc.stdout);
    if (data) source = 'stdout';
  }

  const stderrTail = (proc.stderr || '').trim().split('\n').slice(-10).join('\n');
  const spawnError = proc.error ? proc.error.message : null;
  const ok = Boolean(proc.status === 0 && !spawnError && data && data.ok === true);

  if (!data) {
    data = {
      ok: false,
      error: spawnError || `Failed to parse JSON output (exit=${proc.status}, signal=${proc.signal})`,
    };
  } else if (spawnError && !data.error) {
    data.error = spawnError;
  }

  return {
    id: suiteDef.id,
    label: suiteDef.label,
    script: suiteDef.script,
    ok,
    exitCode: proc.status,
    signal: proc.signal,
    durationMs: typeof data.durationMs === 'number' ? data.durationMs : durationMs,
    wallDurationMs: durationMs,
    source,
    data,
    stderrTail,
  };
}

function summarizeFailedChecks(checks) {
  if (!Array.isArray(checks)) return [];
  return checks
    .filter((c) => c && c.ok === false)
    .map((c) => ({
      name: c.name || 'unnamed-check',
      error: c.error || c.message || 'failed',
    }));
}

function computeScorecard(results) {
  let score = 100;
  let hardFailCount = 0;
  const deductions = [];
  const suiteSummaries = {};
  let latencyMs = null;

  const byId = new Map(results.map((r) => [r.id, r]));

  // 1. Layer 0 Anti-Zen & Security Audit (-25 flat on any failure)
  const layer0 = byId.get('layer0');
  if (layer0) {
    const issues = Array.isArray(layer0.data?.issues) ? layer0.data.issues : [];
    const issueCount = issues.length || (layer0.ok ? 0 : 1);
    if (!layer0.ok) {
      hardFailCount += issueCount;
      score -= 25;
      deductions.push({
        category: 'layer0-anti-zen-security',
        points: 25,
        count: issueCount,
        reason: layer0.data?.error || `${issueCount} Layer 0 Anti-Zen/Security issue(s)`,
      });
    }
    suiteSummaries.layer0 = {
      ok: layer0.ok,
      durationMs: layer0.durationMs,
      stats: layer0.data?.stats || null,
      issueCount: issues.length,
      sampleIssues: issues.slice(0, 5),
      ...(layer0.data?.error ? { error: layer0.data.error } : {}),
    };
  }

  // 2. FF 162 API/Pref/CSS Contract Guard (-20 per failure, capped at -25)
  const contracts = byId.get('contracts');
  if (contracts) {
    const sum = contracts.data?.summary || {};
    const apiFailures = Number(sum.apiFailures || 0);
    const prefFailures = Number(sum.prefFailures || 0);
    const cssTokenFailures = Number(sum.cssTokenFailures || 0);
    const totalContractFailures = apiFailures + prefFailures + cssTokenFailures;
    const failedCount = totalContractFailures || (contracts.ok ? 0 : 1);

    if (!contracts.ok) {
      hardFailCount += failedCount;
      const penalty = Math.min(25, failedCount * 20);
      score -= penalty;
      deductions.push({
        category: 'ff-contracts',
        points: penalty,
        count: failedCount,
        reason:
          contracts.data?.error ||
          `Dead FF 162 contract(s): api=${apiFailures}, pref=${prefFailures}, css=${cssTokenFailures}`,
      });
    }

    suiteSummaries.contracts = {
      ok: contracts.ok,
      durationMs: contracts.durationMs,
      summary: contracts.data?.summary || null,
      ...(contracts.data?.error ? { error: contracts.data.error } : {}),
    };
  }

  // 3. Fresh-Eyes Zero-Console / Duplicate Welcome / Bloat (-20)
  //    & DOM X-Ray Collision / Contrast / Raycast / Scrollbar Gutter (-15)
  const xray = byId.get('xray');
  if (xray) {
    const data = xray.data || {};
    const sum = data.summary || {};
    const checks = Array.isArray(data.checks) ? data.checks : [];
    const failedChecks = summarizeFailedChecks(checks);

    const stageAFailed = failedChecks.filter((c) => /^Stage A/i.test(c.name));
    const stageBFailed = failedChecks.filter((c) => /^Stage B/i.test(c.name));

    const freshConsoleErrors = Number(sum.freshConsoleErrors || 0);
    const freshWelcomeTabs = Number(sum.freshWelcomeTabCount || 0);
    const sidebarBloatCount = Array.isArray(data.freshEyes?.sidebarBloatButtons)
      ? data.freshEyes.sidebarBloatButtons.length
      : 0;
    const urlbarBloatCount = Array.isArray(data.freshEyes?.urlbarBloat)
      ? data.freshEyes.urlbarBloat.length
      : 0;

    const hasFreshFailure =
      stageAFailed.length > 0 ||
      freshConsoleErrors > 0 ||
      freshWelcomeTabs > 1 ||
      sidebarBloatCount > 0 ||
      urlbarBloatCount > 0;

    const totalCollisions = Number(sum.totalCollisions || 0);
    const totalContrastViolations = Number(sum.totalContrastViolations || 0);
    const totalRaycastViolations = Number(sum.totalRaycastViolations || 0);
    const gutter = data.xrayMatrix?.scrollbarGutterCheck;
    const gutterFailed = Boolean(
      gutter && (gutter.startSide?.ok === false || gutter.endSide?.ok === false)
    );
    const ghostWindows = Number(sum.ghostWindows || 0);

    const hasXrayFailure =
      stageBFailed.length > 0 ||
      totalCollisions > 0 ||
      totalContrastViolations > 0 ||
      totalRaycastViolations > 0 ||
      gutterFailed ||
      ghostWindows > 0;

    if (hasFreshFailure) {
      const count = Math.max(
        stageAFailed.length,
        freshConsoleErrors + (freshWelcomeTabs > 1 ? 1 : 0) + sidebarBloatCount + urlbarBloatCount,
        1
      );
      hardFailCount += stageAFailed.length || 1;
      score -= 20;
      deductions.push({
        category: 'fresh-eyes-console-bloat',
        points: 20,
        count,
        reason: `Fresh-Eyes failure: consoleErrors=${freshConsoleErrors}, welcomeTabs=${freshWelcomeTabs}, stageAFailed=${stageAFailed.length}`,
      });
    }

    if (hasXrayFailure) {
      const count = Math.max(
        stageBFailed.length,
        totalCollisions + totalContrastViolations + totalRaycastViolations + (gutterFailed ? 1 : 0) + (ghostWindows > 0 ? 1 : 0),
        1
      );
      hardFailCount += stageBFailed.length || 1;
      score -= 15;
      deductions.push({
        category: 'dom-xray-geometry-contrast-raycast',
        points: 15,
        count,
        reason: `DOM X-Ray failure: collisions=${totalCollisions}, contrast=${totalContrastViolations}, raycast=${totalRaycastViolations}, gutterFailed=${gutterFailed}, ghostWindows=${ghostWindows}`,
      });
    }

    // Fallback if script exited non-zero / crashed without categorized check failures.
    if (!xray.ok && !hasFreshFailure && !hasXrayFailure) {
      hardFailCount += 1;
      score -= 20;
      deductions.push({
        category: 'fresh-eyes-or-xray-error',
        points: 20,
        count: 1,
        reason: data.error || `eval-dom-xray failed (exit=${xray.exitCode})`,
      });
    }

    suiteSummaries.xray = {
      ok: xray.ok,
      durationMs: xray.durationMs,
      summary: data.summary || null,
      failedChecks,
      ...(data.error ? { error: data.error } : {}),
    };
  }

  // 4. 60 Hz Motion, Guards, Unified Modal & Process-Restart Roundtrip (-20)
  const motion = byId.get('motion');
  if (motion) {
    const data = motion.data || {};
    const failedChecks = summarizeFailedChecks(data.checks);
    if (data.latencyMs && typeof data.latencyMs === 'object') {
      latencyMs = data.latencyMs;
    }

    if (!motion.ok) {
      const count = failedChecks.length || 1;
      hardFailCount += count;
      score -= 20;
      deductions.push({
        category: 'motion-guards-roundtrip',
        points: 20,
        count,
        reason:
          data.error ||
          `${count} motion/guard/roundtrip check(s) failed: ${failedChecks.map((c) => c.name).join('; ')}`,
      });
    }

    suiteSummaries.motion = {
      ok: motion.ok,
      durationMs: motion.durationMs,
      mode: data.mode || null,
      totalChecks: Array.isArray(data.checks) ? data.checks.length : 0,
      passedChecks: Array.isArray(data.checks) ? data.checks.filter((c) => c.ok).length : 0,
      failedChecks,
      latencyMs,
      ...(data.error ? { error: data.error } : {}),
    };
  }

  // 5. Wave B & Wave C Extended Suites (-15 each on failure)
  const extendedSuiteIds = [
    'a11y',
    'stateFuzz',
    'dailyDriver',
    'cssHealth',
    'compositor',
    'visual',
    'mutate',
  ];
  for (const extId of extendedSuiteIds) {
    const ext = byId.get(extId);
    if (!ext) continue;
    const data = ext.data || {};
    const failedChecks = summarizeFailedChecks(data.checks);
    if (!ext.ok) {
      const count = failedChecks.length || (data.survived ? Number(data.survived) : 1);
      hardFailCount += count;
      score -= 15;
      deductions.push({
        category: extId,
        points: 15,
        count,
        reason:
          data.error ||
          (failedChecks.length
            ? `${count} ${extId} check(s) failed: ${failedChecks.map((c) => c.name).join('; ')}`
            : `${ext.label} failed (exit=${ext.exitCode})`),
      });
    }
    suiteSummaries[extId] = {
      ok: ext.ok,
      durationMs: ext.durationMs,
      summary: data.summary || (extId === 'mutate' ? {
        totalMutants: data.totalMutants,
        killed: data.killed,
        survived: data.survived,
        mutationScorePct: data.mutationScorePct,
      } : null),
      failedChecks,
      ...(data.error ? { error: data.error } : {}),
    };
  }

  const readinessScore = Math.max(0, Math.min(100, Math.round(score)));
  const allSuitesOk = results.every((r) => r.ok);
  const ok = allSuitesOk && hardFailCount === 0;
  const verdict = ok ? 'PASS' : 'FAIL';

  return {
    ok,
    verdict,
    readinessScore,
    hardFailCount,
    deductions,
    latencyMs,
    suites: suiteSummaries,
  };
}

function main() {
  let scope;
  try {
    scope = parseScopeArg(process.argv.slice(2));
  } catch (err) {
    console.log(JSON.stringify({ ok: false, verdict: 'FAIL', error: err.message }, null, 2));
    process.exit(1);
  }

  const selectedIds = SCOPES[scope];
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const tmpDir = fs.mkdtempSync(path.join(OUT_DIR, '.tmp-eval-agent-'));
  const t0 = performance.now();
  const results = [];

  try {
    for (const id of selectedIds) {
      results.push(runSuite(SUITE_DEFS[id], tmpDir));
    }
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors for temp JSON files.
    }
  }

  const durationMs = Math.round(performance.now() - t0);
  const timestamp = new Date().toISOString();
  const scored = computeScorecard(results);

  let receipt = null;
  if (scored.verdict === 'PASS' && scored.hardFailCount === 0) {
    receipt = writeVerificationReceipt({
      scope,
      passedSuites: selectedIds,
      readinessScore: scored.readinessScore,
      timestamp,
      ok: true,
      staged: false,
      mergeExisting: true,
    });
  }

  const scorecard = {
    timestamp,
    scope,
    ok: scored.ok,
    verdict: scored.verdict,
    readinessScore: scored.readinessScore,
    durationMs,
    hardFailCount: scored.hardFailCount,
    latencyMs: scored.latencyMs,
    suitesRun: selectedIds,
    deductions: scored.deductions,
    suites: scored.suites,
    ...(receipt ? { receipt: { treeHash: receipt.treeHash, passedSuites: receipt.passedSuites } } : {}),
    artifacts: {
      scorecard: path.relative(PROJECT_ROOT, SCORECARD_PATH),
      history: path.relative(PROJECT_ROOT, HISTORY_PATH),
      receipt: path.relative(PROJECT_ROOT, RECEIPT_PATH),
    },
  };

  fs.writeFileSync(SCORECARD_PATH, `${JSON.stringify(scorecard, null, 2)}\n`, 'utf8');

  const historyEntry = {
    timestamp,
    scope,
    readinessScore: scorecard.readinessScore,
    verdict: scorecard.verdict,
    durationMs,
    hardFailCount: scorecard.hardFailCount,
    latencyMs: scorecard.latencyMs,
  };
  fs.appendFileSync(HISTORY_PATH, `${JSON.stringify(historyEntry)}\n`, 'utf8');

  console.log(JSON.stringify(scorecard, null, 2));
  process.exit(scorecard.ok ? 0 : 1);
}

main();
