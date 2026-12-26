#!/usr/bin/env node
/**
 * Chrome Mutation Testing — "Testing the Tests"
 *
 * Injects 10 targeted browser-specific mutants one at a time, runs the
 * corresponding fast Node verifier (audit-anti-zen, eval-ff-contracts, or
 * hook-pretool-breeze), asserts the verifier kills the mutant, and restores
 * exact original bytes verified by SHA-256.
 *
 * Usage:
 *   node scripts/eval-mutate.mjs [--json-out=<path>]
 *
 * Exit code: 0 iff mutationScorePct === 100 && allFilesRestoredCleanly === true.
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');

const FILES = {
  css: 'overlay/browser/components/breeze/content/breeze-chrome.css',
  toast: 'overlay/browser/components/breeze/BreezeToast.sys.mjs',
  prefs: 'overlay/browser/app/profile/breeze-prefs.js',
};

const VERIFIERS = {
  audit: 'scripts/audit-anti-zen.mjs',
  contracts: 'scripts/eval-ff-contracts.mjs',
  hook: 'scripts/hook-pretool-breeze.mjs',
};

function parseArgs(argv) {
  let jsonOut = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--json-out=')) {
      jsonOut = arg.slice('--json-out='.length);
    } else if (arg === '--json-out' && i + 1 < argv.length) {
      jsonOut = argv[++i];
    }
  }
  return { jsonOut };
}

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function replaceExactOnce(text, search, replacement, mutantId) {
  const idx = text.indexOf(search);
  if (idx === -1) {
    throw new Error(`Mutant "${mutantId}" anchor not found: ${search}`);
  }
  if (text.indexOf(search, idx + search.length) !== -1) {
    throw new Error(`Mutant "${mutantId}" anchor matched more than once: ${search}`);
  }
  return text.slice(0, idx) + replacement + text.slice(idx + search.length);
}

const MUTANTS = [
  {
    id: 'css-backdrop-filter',
    kind: 'file',
    target: FILES.css,
    verifier: VERIFIERS.audit,
    expectedRule: 'anti-zen/no-backdrop-filter',
    description: 'Inject backdrop-filter: blur(10px); into breeze-chrome.css',
    mutate: (text) =>
      `${text}\n/* breeze-mutant: css-backdrop-filter */\n#nav-bar { backdrop-filter: blur(10px); }\n`,
  },
  {
    id: 'css-infinite-animation',
    kind: 'file',
    target: FILES.css,
    verifier: VERIFIERS.audit,
    expectedRule: 'anti-zen/no-infinite-chrome-animation',
    description: 'Inject always-visible animation-iteration-count: infinite; into breeze-chrome.css',
    mutate: (text) =>
      `${text}\n/* breeze-mutant: css-infinite-animation */\n#nav-bar { animation-iteration-count: infinite; }\n`,
  },
  {
    id: 'js-optional-chain-listener-leak',
    kind: 'file',
    target: FILES.toast,
    verifier: VERIFIERS.audit,
    expectedRule: 'anti-zen/listener-lifecycle-signal',
    description: 'Inject win?.addEventListener?.("resize", () => {}); without { signal } in BreezeToast.sys.mjs',
    mutate: (text) =>
      `${text}\n// breeze-mutant: js-optional-chain-listener-leak\nexport function _breezeMutantListenerLeak(win) { win?.addEventListener?.("resize", () => {}); }\n`,
  },
  {
    id: 'js-optional-chain-innerhtml',
    kind: 'file',
    target: FILES.toast,
    verifier: VERIFIERS.audit,
    expectedRule: 'security/no-innerhtml',
    description: 'Inject el?.innerHTML = "<b>x</b>"; in BreezeToast.sys.mjs',
    mutate: (text) =>
      `${text}\n// breeze-mutant: js-optional-chain-innerhtml\nexport function _breezeMutantInnerHtml(el) { el?.innerHTML = "<b>x</b>"; }\n`,
  },
  {
    id: 'js-hot-polling-expr',
    kind: 'file',
    target: FILES.toast,
    verifier: VERIFIERS.audit,
    expectedRule: 'anti-zen/no-hot-polling',
    description: 'Inject setInterval(() => {}, 1000 * 2); in BreezeToast.sys.mjs',
    mutate: (text) =>
      `${text}\n// breeze-mutant: js-hot-polling-expr\nexport function _breezeMutantHotPoll() { setInterval(() => {}, 1000 * 2); }\n`,
  },
  {
    id: 'pref-disable-disk-cache',
    kind: 'file',
    target: FILES.prefs,
    verifier: VERIFIERS.audit,
    expectedRule: 'anti-zen/pref-policy',
    description: 'Flip pref("browser.cache.disk.enable", true); to false in breeze-prefs.js',
    mutate: (text) =>
      replaceExactOnce(
        text,
        'pref("browser.cache.disk.enable", true);',
        'pref("browser.cache.disk.enable", false);',
        'pref-disable-disk-cache'
      ),
  },
  {
    id: 'pref-memory-cache-bloat',
    kind: 'file',
    target: FILES.prefs,
    verifier: VERIFIERS.audit,
    expectedRule: 'anti-zen/pref-policy',
    description: 'Mutate media.memory_cache_max_size to 262144 in breeze-prefs.js',
    mutate: (text) =>
      replaceExactOnce(
        text,
        'pref("media.memory_cache_max_size", 65536);',
        'pref("media.memory_cache_max_size", 262144);',
        'pref-memory-cache-bloat'
      ),
  },
  {
    id: 'contract-dead-ff162-api',
    kind: 'file',
    target: FILES.toast,
    verifier: VERIFIERS.contracts,
    expectedRule: 'ff-contracts/api',
    description: 'Inject SessionStore.getTabValue(tab, "breeze-mutant"); in BreezeToast.sys.mjs',
    mutate: (text) =>
      `${text}\n// breeze-mutant: contract-dead-ff162-api\nexport function _breezeMutantDeadApi(tab) { SessionStore.getTabValue(tab, "breeze-mutant"); }\n`,
  },
  {
    id: 'contract-dead-upstream-pref',
    kind: 'file',
    target: FILES.prefs,
    verifier: VERIFIERS.contracts,
    expectedRule: 'ff-contracts/pref',
    description: 'Inject pref("browser.breeze.nonexistent_upstream_mutant", true); in breeze-prefs.js',
    mutate: (text) =>
      `${text}\n// breeze-mutant: contract-dead-upstream-pref\npref("browser.breeze.nonexistent_upstream_mutant", true);\n`,
  },
  {
    id: 'hook-pretool-sandbox-eval',
    kind: 'hook-stdin',
    target: FILES.toast,
    verifier: VERIFIERS.hook,
    expectedRule: 'hook/no-eval-in-sandbox',
    description: 'Pipe synthetic edit_file payload with Cu.evalInSandbox("1", sandbox) into hook-pretool-breeze.mjs',
    buildPayload: () =>
      JSON.stringify({
        toolCall: {
          name: 'edit_file',
          args: {
            Path: path.join(PROJECT_ROOT, FILES.toast),
            Target: 'return true;',
            Replacement: 'Cu.evalInSandbox("1", sandbox);\nreturn true;',
          },
        },
      }),
  },
];

let activeDirty = null;
const restoreErrors = [];

function restoreActiveSync() {
  if (!activeDirty) return true;
  const { absPath, relPath, originalBytes, originalHash } = activeDirty;
  try {
    fs.writeFileSync(absPath, originalBytes);
    const verifiedBytes = fs.readFileSync(absPath);
    const verifiedHash = sha256(verifiedBytes);
    if (verifiedHash !== originalHash) {
      restoreErrors.push(
        `SHA-256 mismatch restoring ${relPath}: expected ${originalHash}, got ${verifiedHash}`
      );
      return false;
    }
    activeDirty = null;
    return true;
  } catch (err) {
    restoreErrors.push(`Failed restoring ${relPath}: ${err.message}`);
    return false;
  }
}

function installEmergencyHandlers() {
  const onExit = () => {
    if (activeDirty) {
      restoreActiveSync();
    }
  };
  const onSignal = (signal, code) => {
    restoreActiveSync();
    if (restoreErrors.length > 0) {
      process.stderr.write(`${restoreErrors.join('\n')}\n`);
    }
    process.stderr.write(`eval-mutate interrupted by ${signal}; emergency restore attempted.\n`);
    process.exit(code);
  };
  process.on('exit', onExit);
  process.on('SIGINT', () => onSignal('SIGINT', 130));
  process.on('SIGTERM', () => onSignal('SIGTERM', 143));
}

function parseJsonSafe(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function evaluateVerifierOutput(mutant, proc) {
  const exitCode = proc.status ?? -1;
  const parsed = parseJsonSafe((proc.stdout || '').trim());

  if (mutant.kind === 'hook-stdin') {
    const decision = parsed?.decision || null;
    const killed = decision === 'deny';
    return {
      killed,
      exitCode,
      decision,
      matchedRules: killed ? ['hook/deny'] : [],
      detail: parsed?.reason || (proc.stderr || proc.stdout || '').trim().slice(0, 240),
    };
  }

  if (mutant.verifier === VERIFIERS.audit) {
    const issues = Array.isArray(parsed?.issues) ? parsed.issues : [];
    const rules = [...new Set(issues.map((i) => i.rule).filter(Boolean))];
    const killed = exitCode !== 0 && parsed?.ok === false && issues.length > 0;
    const detail = issues
      .map((i) => `${i.rule} (${i.file}:${i.line})`)
      .slice(0, 3)
      .join('; ');
    return {
      killed,
      exitCode,
      matchedRules: rules,
      detail: detail || (proc.stderr || '').trim().slice(0, 240),
    };
  }

  if (mutant.verifier === VERIFIERS.contracts) {
    const apiFailures = parsed?.checks?.apiContracts?.failures || [];
    const prefFailures = parsed?.checks?.prefContracts?.failures || [];
    const cssFailures = parsed?.checks?.cssTokenContracts?.failures || [];
    const rules = [];
    if (apiFailures.length > 0) rules.push('ff-contracts/api');
    if (prefFailures.length > 0) rules.push('ff-contracts/pref');
    if (cssFailures.length > 0) rules.push('ff-contracts/css');
    const killed = exitCode !== 0 && parsed?.ok === false && rules.length > 0;
    const parts = [];
    if (apiFailures.length > 0) {
      parts.push(`api: ${apiFailures[0].accessor} (${apiFailures[0].file}:${apiFailures[0].line})`);
    }
    if (prefFailures.length > 0) {
      parts.push(`pref: ${prefFailures[0].key} (line ${prefFailures[0].line})`);
    }
    if (cssFailures.length > 0) {
      parts.push(`css: ${cssFailures[0].token}`);
    }
    return {
      killed,
      exitCode,
      matchedRules: rules,
      detail: parts.join('; ') || (proc.stderr || '').trim().slice(0, 240),
    };
  }

  return {
    killed: exitCode !== 0,
    exitCode,
    matchedRules: [],
    detail: (proc.stderr || '').trim().slice(0, 240),
  };
}

function main() {
  const totalStart = performance.now();
  const { jsonOut } = parseArgs(process.argv.slice(2));
  installEmergencyHandlers();

  // Snapshot original bytes + SHA-256 for every file mutated by any mutant.
  const snapshots = new Map();
  for (const mutant of MUTANTS) {
    if (mutant.kind !== 'file' || snapshots.has(mutant.target)) continue;
    const absPath = path.join(PROJECT_ROOT, mutant.target);
    const originalBytes = fs.readFileSync(absPath);
    snapshots.set(mutant.target, {
      relPath: mutant.target,
      absPath,
      originalBytes,
      originalHash: sha256(originalBytes),
    });
  }

  const results = [];

  for (const mutant of MUTANTS) {
    const mStart = performance.now();
    const verifierAbs = path.join(PROJECT_ROOT, mutant.verifier);
    let outcome;
    let restoredCleanly = true;

    if (mutant.kind === 'hook-stdin') {
      const payload = mutant.buildPayload();
      const proc = spawnSync(process.execPath, [verifierAbs], {
        cwd: PROJECT_ROOT,
        input: payload,
        encoding: 'utf8',
        timeout: 15000,
      });
      if (proc.error) {
        outcome = {
          killed: false,
          exitCode: -1,
          matchedRules: [],
          detail: `Verifier spawn error: ${proc.error.message}`,
        };
      } else {
        outcome = evaluateVerifierOutput(mutant, proc);
      }
    } else {
      const snap = snapshots.get(mutant.target);
      const originalText = snap.originalBytes.toString('utf8');
      let mutatedText;
      try {
        mutatedText = mutant.mutate(originalText);
      } catch (err) {
        results.push({
          id: mutant.id,
          target: mutant.target,
          verifier: mutant.verifier,
          status: 'SURVIVED',
          killed: false,
          restoredCleanly: true,
          durationMs: Math.round(performance.now() - mStart),
          detail: err.message,
        });
        continue;
      }

      if (mutatedText === originalText) {
        results.push({
          id: mutant.id,
          target: mutant.target,
          verifier: mutant.verifier,
          status: 'SURVIVED',
          killed: false,
          restoredCleanly: true,
          durationMs: Math.round(performance.now() - mStart),
          detail: 'Mutation produced identical bytes (no-op)',
        });
        continue;
      }

      try {
        activeDirty = snap;
        fs.writeFileSync(snap.absPath, Buffer.from(mutatedText, 'utf8'));
        const proc = spawnSync(process.execPath, [verifierAbs], {
          cwd: PROJECT_ROOT,
          encoding: 'utf8',
          timeout: 15000,
          maxBuffer: 8 * 1024 * 1024,
        });
        if (proc.error) {
          outcome = {
            killed: false,
            exitCode: -1,
            matchedRules: [],
            detail: `Verifier spawn error: ${proc.error.message}`,
          };
        } else {
          outcome = evaluateVerifierOutput(mutant, proc);
        }
      } finally {
        restoredCleanly = restoreActiveSync();
      }
    }

    results.push({
      id: mutant.id,
      target: mutant.target,
      verifier: mutant.verifier,
      status: outcome.killed ? 'KILLED' : 'SURVIVED',
      killed: outcome.killed,
      exitCode: outcome.exitCode,
      matchedRules: outcome.matchedRules,
      restoredCleanly,
      durationMs: Math.round(performance.now() - mStart),
      detail: outcome.detail,
    });
  }

  // Final integrity assertion across every file target.
  let allFilesRestoredCleanly = restoreErrors.length === 0;
  for (const snap of snapshots.values()) {
    const currentHash = sha256(fs.readFileSync(snap.absPath));
    if (currentHash !== snap.originalHash) {
      allFilesRestoredCleanly = false;
      restoreErrors.push(
        `Post-run SHA-256 mismatch on ${snap.relPath}: expected ${snap.originalHash}, got ${currentHash}`
      );
    }
  }

  const totalMutants = results.length;
  const killed = results.filter((r) => r.killed).length;
  const survived = totalMutants - killed;
  const mutationScorePct =
    totalMutants === 0 ? 0 : Math.round((killed / totalMutants) * 10000) / 100;
  const ok = mutationScorePct === 100 && allFilesRestoredCleanly === true;

  const report = {
    ok,
    durationMs: Math.round(performance.now() - totalStart),
    totalMutants,
    killed,
    survived,
    mutationScorePct,
    allFilesRestoredCleanly,
    ...(restoreErrors.length > 0 ? { restoreErrors } : {}),
    mutants: results,
  };

  const json = JSON.stringify(report, null, 2);
  if (jsonOut) {
    const outAbs = path.resolve(jsonOut);
    fs.mkdirSync(path.dirname(outAbs), { recursive: true });
    fs.writeFileSync(outAbs, `${json}\n`, 'utf8');
  }

  console.log(json);
  process.exit(ok ? 0 : 1);
}

main();
