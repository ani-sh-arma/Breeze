#!/usr/bin/env node
/**
 * Breeze Curated Web Platform Tests (./mach wpt) Conformance Subset Runner
 *
 * Usage:
 *   node scripts/verify-wpt-subset.mjs --list     # Validate & list curated WPT test paths in engine/
 *   node scripts/verify-wpt-subset.mjs [--strict] # Run `./mach wpt` when obj-breeze-artifact is ready
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const ENGINE_DIR = path.join(PROJECT_ROOT, 'engine');
const ARTIFACT_OBJ = path.join(ENGINE_DIR, 'obj-breeze-artifact');
const ARTIFACT_BIN = path.join(ARTIFACT_OBJ, 'dist', 'bin', 'breeze');
const TEST_FILES_MANIFEST = path.join(ARTIFACT_OBJ, '_build_manifests', 'install', '_test_files');

export const BREEZE_WPT_SUBSETS = Object.freeze([
  'testing/web-platform/tests/gpc/navigator-globalPrivacyControl.https.html',
  'testing/web-platform/tests/gpc/sec-gpc.https.html',
  'testing/web-platform/tests/fetch/api/cors/cors-basic.any.js',
  'testing/web-platform/tests/fetch/api/cors/cors-preflight.any.js',
  'testing/web-platform/tests/referrer-policy/generic/multiple-headers.html',
  'testing/web-platform/tests/storage-access-api/hasStorageAccess.sub.https.window.js',
  'testing/web-platform/tests/webauthn/isuserverifyingplatformauthenticatoravailable.https.html',
]);

function parseRawWptLog(jsonlPath) {
  if (!fs.existsSync(jsonlPath)) {
    return { totalTests: 0, passed: 0, unexpectedFailures: [], rawLogPresent: false };
  }
  const lines = fs.readFileSync(jsonlPath, 'utf8').split(/\r?\n/).filter(Boolean);
  let totalTests = 0;
  let passed = 0;
  const unexpectedFailures = [];

  for (const line of lines) {
    let evt;
    try {
      evt = JSON.parse(line);
    } catch {
      continue;
    }
    if (evt.action === 'test_end' || evt.action === 'test_status') {
      if (evt.action === 'test_end') totalTests++;
      const isUnexpected = Boolean(evt.expected && evt.status && evt.status !== evt.expected);
      if (isUnexpected) {
        unexpectedFailures.push({
          test: evt.test || null,
          subtest: evt.subtest || null,
          status: evt.status,
          expected: evt.expected,
          message: evt.message || null,
        });
      } else if (evt.action === 'test_end') {
        passed++;
      }
    }
  }

  return {
    totalTests,
    passed,
    unexpectedFailures,
    rawLogPresent: true,
  };
}

function main() {
  const listMode = process.argv.includes('--list') || process.argv.includes('--dry-run');
  const strict = process.argv.includes('--strict');
  const enginePresent = fs.existsSync(path.join(ENGINE_DIR, 'mach'));

  if (listMode) {
    const missing = [];
    if (enginePresent) {
      for (const rel of BREEZE_WPT_SUBSETS) {
        if (!fs.existsSync(path.join(ENGINE_DIR, rel))) {
          missing.push(rel);
        }
      }
    }
    const ok = missing.length === 0;
    console.log(
      JSON.stringify(
        {
          ok,
          mode: 'list',
          enginePresent,
          verifiedCount: BREEZE_WPT_SUBSETS.length - missing.length,
          missing,
          subsets: BREEZE_WPT_SUBSETS,
        },
        null,
        2
      )
    );
    process.exit(ok ? 0 : 1);
  }

  for (const rel of BREEZE_WPT_SUBSETS) {
    if (enginePresent && !fs.existsSync(path.join(ENGINE_DIR, rel))) {
      console.log(
        JSON.stringify(
          {
            ok: false,
            error: `Missing WPT subset file in engine/: ${rel}`,
          },
          null,
          2
        )
      );
      process.exit(1);
    }
  }

  const objReady =
    enginePresent && fs.existsSync(ARTIFACT_BIN) && fs.existsSync(TEST_FILES_MANIFEST);
  if (!objReady) {
    const report = {
      ok: !strict,
      skipped: true,
      strict,
      reason: enginePresent
        ? 'Artifact objdir (dist/bin/breeze & _test_files manifest) not built yet — run `npm run gecko:build` (requires GNU make)'
        : 'engine/ checkout is not present — run `npm run gecko:fetch && npm run gecko:build`',
      subsets: BREEZE_WPT_SUBSETS,
    };
    console.log(JSON.stringify(report, null, 2));
    process.exit(report.ok ? 0 : 1);
  }

  const outDir = path.join(PROJECT_ROOT, 'build', 'verify-gecko');
  fs.mkdirSync(outDir, { recursive: true });
  const rawLogPath = path.join(outDir, 'wpt-raw.jsonl');
  const summaryPath = path.join(outDir, 'wpt-summary.json');
  fs.rmSync(rawLogPath, { force: true });

  const res = spawnSync(
    './mach',
    [
      'wpt',
      '--headless',
      '--no-pause',
      '--setpref=dom.security.https_only_mode=false',
      `--log-raw=${rawLogPath}`,
      ...BREEZE_WPT_SUBSETS,
    ],
    {
      cwd: ENGINE_DIR,
      encoding: 'utf8',
    }
  );

  const parsed = parseRawWptLog(rawLogPath);
  const ok = res.status === 0 && parsed.unexpectedFailures.length === 0;
  const summary = {
    ok,
    exitStatus: res.status,
    totalTests: parsed.totalTests,
    passed: parsed.passed,
    unexpectedCount: parsed.unexpectedFailures.length,
    unexpectedFailures: parsed.unexpectedFailures,
    rawLogPresent: parsed.rawLogPresent,
    subsets: BREEZE_WPT_SUBSETS,
  };
  fs.writeFileSync(summaryPath, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify(summary, null, 2));
  if (!ok && res.stderr) {
    console.error(res.stderr);
  }
  assert.equal(ok, true);
}

main();
